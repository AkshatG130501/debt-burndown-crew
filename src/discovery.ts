import {
  FileOmegaDurableTaskJournalStore,
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  tool,
  jsonObjectSchema,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type JsonObject,
} from "@future-agi/omega-core";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { fork, project as defaultProject, scout } from "./scout.js";
import { triage, plan, type Issue } from "./triage.js";

export type Report = ReturnType<typeof plan> & {
  total: number;
  skipped: ReturnType<typeof triage>["skipped"];
  project: string;
  branch: string;
  version: string;
  limit: number;
};

function graph(withFixer: boolean) {
  const stages = ["scout", "triager", "planner"];
  if (withFixer) stages.push("fixer");
  const ids = ["input", ...stages, "report"];
  const workflow: AgentWorkflow = {
    id: withFixer ? "debt-fix-v1" : "debt-discovery-v1",
    name: "Debt discovery",
    entryNodeIds: ["input"],
    outputNodeId: "report",
    nodes: [
      { id: "input", kind: "input" },
      ...stages.map((id) => ({
        id,
        kind: "tool" as const,
        config: { tool: id },
      })),
      { id: "report", kind: "output" },
    ],
    edges: ids.slice(1).map((target, i) => ({
      id: "to-" + target,
      source: ids[i],
      target,
      kind: "next",
    })),
  };

  return workflow;
}

function save(file: string, value: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
    flush: true,
  });
  renameSync(file + ".tmp", file);
}

export async function discover(
  dir: string,
  limit = 3,
  load: () => Promise<Issue[]> = scout,
  onSaved?: (stage: string) => void,
  project = defaultProject,
  fix?: (report: Report) => Promise<void>,
): Promise<Report> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw Error("Invalid task limit");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const workflow = graph(Boolean(fix));
  const input = { project, branch: "main", limit, version: workflow.id };
  const file = join(dir, "checkpoint.json");
  const report = join(dir, "report.json");
  const log = (event: string, stage?: string) =>
    appendFileSync(
      join(dir, "events.jsonl"),
      JSON.stringify({
        runId: basename(dir),
        at: new Date().toISOString(),
        event,
        stage,
      }) + "\n",
      { mode: 0o600 },
    );
  const saved = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : undefined;
  if (saved && JSON.stringify(saved.input) !== JSON.stringify(input))
    throw Error("Run settings changed");
  if (saved && existsSync(report))
    return JSON.parse(readFileSync(report, "utf8"));
  const tools = new ToolRegistry();
  function register(
    name: string,
    execute: (args: JsonObject) => Promise<unknown>,
  ) {
    tools.register(
      tool({
        name,
        description:
          name === "fixer"
            ? "Prepare isolated local candidate"
            : "Read-only debt discovery: " + name,
        annotations: {
          readOnly: name !== "fixer",
          destructive: false,
          idempotent: true,
          risk: "low",
        },
        inputSchema: jsonObjectSchema({}, { additionalProperties: true }),
        async execute(args) {
          log("started", name);
          // Omega passes the previous tool result as an envelope.
          if (name !== "scout" && args.ok !== true)
            throw Error("Missing upstream tool result");
          const output = await execute(
            name === "scout" ? args : (args.content as JsonObject),
          );
          log("finished", name);
          return output as JsonObject;
        },
      }),
    );
  }
  register("scout", async () => ({ issues: await load() }));
  register("triager", async (args) =>
    triage(
      args.issues as unknown as Issue[],
      project === "AkshatG130501_debt-burndown-playground",
      project === fork,
    ),
  );
  register("planner", async (args) => {
    const { eligible, skipped } = args as unknown as ReturnType<typeof triage>;
    return {
      ...input,
      total: eligible.length + skipped.length,
      skipped,
      ...plan(eligible, limit),
    };
  });
  if (fix)
    register("fixer", async (report) => {
      await fix(report as unknown as Report);
      return report;
    });
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    journal: {
      store: new FileOmegaDurableTaskJournalStore(join(dir, "journal.json")),
      runId: basename(dir),
    },
    onCheckpoint(checkpoint: AgentWorkflowCheckpoint) {
      if (
        checkpoint.phase !== "after_superstep" ||
        !checkpoint.nextNodeIds.length
      )
        return;
      save(file, { input, checkpoint });
      const stage = checkpoint.completedNodeIds.at(-1);
      log("checkpoint", stage);
      if (stage) onSaved?.(stage);
    },
  });
  log(saved ? "resuming" : "starting");
  const result = saved
    ? await runner.resume(workflow, { input }, { checkpoint: saved.checkpoint })
    : await runner.run(workflow, { input });
  if (result.status !== "succeeded") {
    log("failed");
    throw Error(
      "Discovery failed: " +
        JSON.stringify(result.steps.at(-1)?.error ?? result.statusReason),
    );
  }
  const output = (result.output as JsonObject).content as unknown as Report;
  if (
    !output ||
    !Array.isArray(output.tasks) ||
    output.total !==
      output.tasks.length + output.deferred.length + output.skipped.length
  )
    throw Error("Invalid planner output");
  save(report, output);
  log("complete");
  return output;
}
