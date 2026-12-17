import { inventory, type Batch } from "./inventory.js";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  appendFileSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { discover } from "./discovery.js";
import { fork, project, scout } from "./scout.js";
import { base, repo, target } from "./playground.js";
import { checkGate } from "./gate.js";
import {
  limitedRead,
  recordOutcome,
  type Policy,
  type Breakers,
} from "./night-policy.js";
import { dashboard } from "./morning.js";

export type Snapshot = {
  key: string;
  revision: string;
  gate: string;
  open: string[];
  effort: number;
  priorities: string[];
  batch?: Batch;
  skipped: string[];
  queue: string[];
  deferred: string[];
};
export type Cycle = {
  index: number;
  started: string;
  ended?: string;
  projects: Snapshot[];
  draft?: string;
  batch?: Batch;
  notes: string[];
  errors: string[];
};
export type Shift = {
  id: string;
  policy: Policy;
  start: number;
  end: number;
  reads: number;
  retries: number;
  resumes: number;
  breakers: Breakers;
  status: "running" | "finished" | "budget reached";
  cycles: Cycle[];
};
const iso = () => new Date().toISOString();
const projectKeys = [fork, target, project];
function atomic(path: string, text: string) {
  writeFileSync(path + ".tmp", text, { mode: 0o600, flush: true });
  renameSync(path + ".tmp", path);
}
export function startShift(
  id: string,
  policy: Policy,
  now = Date.now(),
): Shift {
  return {
    id,
    policy,
    start: now,
    end: now + policy.minutes * 60000,
    reads: 0,
    retries: 0,
    resumes: 0,
    breakers: {},
    status: "running",
    cycles: [],
  };
}

async function json(get: typeof fetch, url: string) {
  return (await get(url)).json();
}
async function snapshot(
  dir: string,
  key: string,
  limit: number,
  get: typeof fetch,
  scanBatch: (revision: string) => Promise<Batch | undefined>,
): Promise<Snapshot> {
  const api = "https://sonarcloud.io/api/";
  const latest = async () =>
    (await json(get, api + "project_analyses/search?project=" + key + "&ps=1"))
      .analyses?.[0];
  const analysis = await latest();
  if (!analysis?.key || !/^[a-f0-9]{40}$/.test(analysis.revision))
    throw Error("Missing analysis revision");
  const gate = (
    await json(
      get,
      api +
        "qualitygates/project_status?analysisId=" +
        encodeURIComponent(analysis.key),
    )
  ).projectStatus?.status;
  if (typeof gate !== "string") throw Error("Missing main gate");
  const issues = await scout(get, key);
  if ((await latest())?.key !== analysis.key)
    throw Error("Analysis changed during read");
  const batch = key === fork ? await scanBatch(analysis.revision) : undefined;
  const paths = new Set(batch?.files.map((f) => f.path));
  const focus = key === fork ? issues.filter((i) => paths.has(i.file)) : issues;
  const report = await discover(
    join(dir, key + "-" + analysis.key.replace(/[^a-z0-9_-]/gi, "")),
    limit,
    async () => focus,
    undefined,
    key,
  );
  return {
    key,
    revision: analysis.revision,
    batch,
    gate,
    open: issues.map((i) => i.key),
    effort: issues.reduce((sum, i) => sum + i.effort, 0),
    priorities: focus
      .filter((i) => i.kind === "CODE_SMELL")
      .sort((a, b) => b.effort - a.effort || a.key.localeCompare(b.key))
      .slice(0, limit)
      .map(
        (i) => i.rule + " · " + i.effort + " min · " + i.file + ":" + i.line,
      ),
    skipped: report.skipped.map((s) => s.key + " · " + s.reason),
    queue: report.tasks.map((t) => t.issue.key),
    deferred: report.deferred,
  };
}

export async function inspectDraft(get: typeof fetch) {
  const pr = await json(
    get,
    "https://api.github.com/repos/" + repo + "/pulls/1",
  );
  if (
    pr.number !== 1 ||
    pr.base?.ref !== "main" ||
    !/^[0-9a-f]{40}$/.test(pr.head?.sha)
  )
    throw Error("Unexpected PR metadata");
  const phase = pr.merged
    ? "merged"
    : pr.state === "closed"
      ? "closed"
      : pr.draft
        ? "draft"
        : "ready for review";
  const gate = await checkGate(
    "https://github.com/" + repo + "/pull/1",
    pr.head.sha,
    get,
  );
  return (
    phase +
    " · " +
    pr.head.sha.slice(0, 9) +
    " · PR gate " +
    gate.state +
    " · " +
    gate.detail
  );
}

export async function runCycle(
  dir: string,
  state: Shift,
  save: () => void,
  log: (event: string, detail: string) => void,
  request = fetch,
) {
  const index = state.cycles.length;
  const cycle: Cycle = {
    index,
    started: iso(),
    projects: [],
    notes: [],
    errors: [],
  };
  state.cycles.push(cycle);
  save();
  log("cycle-start", String(index));
  const get = limitedRead(
    state.policy,
    state,
    state.end,
    save,
    (msg) => log("retry", msg),
    request,
  );
  async function check(key: string, action: () => Promise<void>) {
    if (state.breakers[key]?.until > index) {
      cycle.notes.push(key + " paused after repeated failures");
      return;
    }
    try {
      await action();
      recordOutcome(state.breakers, key, true, index, state.policy);
    } catch (e) {
      const message =
        e instanceof Error &&
        /^(HTTP \d{3}|fetch failed|Read budget exhausted|Missing analysis revision|Missing main gate|Analysis changed during read|Unexpected PR metadata)$/.test(
          e.message,
        )
          ? e.message
          : "check failed; inspect local diagnostics";
      cycle.errors.push(key + ": " + message);
      recordOutcome(state.breakers, key, false, index, state.policy);
    }
    save();
  }
  for (const key of projectKeys) {
    await check(key, async () => {
      const result = await snapshot(
        join(dir, "checks", String(index)),
        key,
        state.policy.maxTasks,
        get,
        async (revision) => {
          const completed = state.cycles.flatMap((c) =>
            c.ended && c.batch ? [c.batch] : [],
          );
          const batch = await inventory(
            get,
            revision,
            completed,
            Math.ceil(state.policy.minutes / state.policy.interval),
          );
          return batch;
        },
      );
      if (result.batch) {
        cycle.batch = result.batch;
        delete result.batch;
        cycle.notes.push(
          "date-fns · " +
            cycle.batch.files.length +
            " files reviewed in batch " +
            cycle.batch.page,
        );
      }
      cycle.projects.push(result);
      if (key === target && result.revision !== base)
        cycle.notes.push(
          "Playground baseline changed. Review before running the fixer.",
        );
    });
  }
  await check("github", async () => {
    cycle.draft = await inspectDraft(get);
  });
  const previous = state.cycles.at(-2);
  if (previous && !previous.ended)
    cycle.notes.push("Previous check interrupted.");
  if (
    previous &&
    JSON.stringify(previous.projects) === JSON.stringify(cycle.projects) &&
    previous.draft === cycle.draft &&
    !cycle.errors.length &&
    !cycle.notes.length
  )
    cycle.notes.push("No change to findings, gates or draft.");
  cycle.ended = iso();
  save();
  log("cycle-end", JSON.stringify(cycle));
}

export async function monitor(dir: string, id: string, policy: Policy) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "shift.json");
  const existing = existsSync(path);
  const state: Shift = existing
    ? JSON.parse(readFileSync(path, "utf8"))
    : startShift(id, policy);
  if (
    state.id !== id ||
    JSON.stringify(state.policy) !== JSON.stringify(policy)
  )
    throw Error("Run settings changed");
  const save = () => atomic(path, JSON.stringify(state, null, 2) + "\n");
  const render = () => atomic(join(dir, "morning.html"), dashboard(state));
  const log = (event: string, detail: string) =>
    appendFileSync(
      join(dir, "events.jsonl"),
      JSON.stringify({
        at: iso(),
        runId: id,
        event,
        detail,
        reads: state.reads,
      }) + "\n",
      { mode: 0o600 },
    );
  if (state.status !== "running") {
    render();
    return;
  }
  if (existing) state.resumes++;
  save();
  render();
  log(existing ? "resume" : "start", new Date(state.end).toISOString());
  while (Date.now() < state.end && state.reads < policy.maxReads) {
    const previous = state.cycles.at(-1);
    if (previous?.ended) {
      const next = Math.min(
        Date.parse(previous.started) + policy.interval * 60000,
        state.end,
      );
      if (next > Date.now()) {
        await wait(next - Date.now());
        continue;
      }
    }
    await runCycle(dir, state, save, log);
    render();
  }
  state.status = state.reads >= policy.maxReads ? "budget reached" : "finished";
  save();
  render();
  log("end", state.status);
}
