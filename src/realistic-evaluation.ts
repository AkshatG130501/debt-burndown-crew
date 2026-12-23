import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { batchOf } from "./batch.js";
import { buildBrief } from "./context-brief.js";
import { analyzeModule, type inspectRepository } from "./intelligence.js";
import {
  revision,
  forkRepo,
  assertApprovedPatch,
  verifyReplacement,
} from "./fork-policy.js";
import { compare } from "./fork-verify.js";
import { evidence, requestVerdict, parseVerdict } from "./critic.js";
import { decide } from "./decisions.js";
import type { Issue } from "./triage.js";

export function fixtureData() {
  const raw = readFileSync(
    new URL("../evaluations/date-fns-v1.json", import.meta.url),
    "utf8",
  );
  const data = JSON.parse(raw) as {
    version: number;
    revision: string;
    files: { file: string; source: string; sha256: string }[];
  };
  if (
    data.version !== 1 ||
    data.revision !== revision ||
    data.files.some(
      (f) => createHash("sha256").update(f.source).digest("hex") !== f.sha256,
    )
  )
    throw Error("Evaluation fixture integrity mismatch");
  return { ...data, hash: createHash("sha256").update(raw).digest("hex") };
}
export function fixtureIntel(
  file: string,
  source: string,
): ReturnType<typeof inspectRepository> {
  return {
    source,
    info: {
      repo: forkRepo,
      revision,
      file,
      packages: ["date-fns"],
      manager: "pnpm",
      modules: 1,
      conventions: {
        imports: 0,
        explicit: 0,
        doubleQuotes: 0,
        singleQuotes: 0,
      },
      ...analyzeModule(file, source),
      dependencies: [],
      callers: [],
      affected: 0,
      tests: [],
    },
  };
}
export function realisticEvaluation() {
  const dataset = fixtureData();
  const results: {
    name: string;
    category: string;
    expected: string;
    actual: string;
    passed: boolean;
    detail: string;
  }[] = [];
  const check = (
    name: string,
    category: string,
    expected: string,
    action: () => string,
  ) => {
    try {
      const actual = action();
      results.push({
        name,
        category,
        expected,
        actual,
        passed: actual === expected,
        detail: `Expected ${expected}; observed ${actual}`,
      });
    } catch (e) {
      results.push({
        name,
        category,
        expected,
        actual: "error",
        passed: false,
        detail: String(e),
      });
    }
  };
  const base: Issue = {
    key: "ordinal-real",
    file: dataset.files[0].file,
    line: 95,
    kind: "CODE_SMELL",
    rule: "typescript:S7773",
    severity: "MINOR",
    effort: 2,
    message: "Prefer `Number.parseInt` over `parseInt`.",
  };
  const source = dataset.files[0].source;
  const original = source.split("\n")[94].trim();
  const good = original.replace("parseInt", "Number.parseInt");
  const patch = (
    issue: Issue,
    code: string,
    replacement: string,
    extra = "",
  ) => {
    // Exercise the same context and exact-patch gates used by the Builder.
    try {
      buildBrief(issue, fixtureIntel(issue.file, code), () => "");
      const updated = verifyReplacement(issue, code, replacement);
      assertApprovedPatch(issue, code, updated + extra);
      return updated !== code ? "accept" : "reject";
    } catch {
      return "reject";
    }
  };
  check(
    "Real ordinal cleanup preserves decimal parsing",
    "patch",
    "accept",
    () => patch(base, source, good),
  );
  check("Radix mutation changes 10 to 16", "patch", "reject", () =>
    patch(base, source, good.replace("10", "16")),
  );
  check(
    "Removing explicit radix is outside the approved change",
    "patch",
    "reject",
    () => patch(base, source, good.replace(", 10", "")),
  );
  check("Additional source edit is rejected", "patch", "reject", () =>
    patch(base, source, good, "unrelated edit"),
  );
  check("Stale line no longer matches the finding", "patch", "reject", () =>
    patch({ ...base, line: 94 }, source, good),
  );
  check(
    "Local Number binding makes qualification unsafe",
    "patch",
    "reject",
    () =>
      patch(base, source + "\nconst Number = { parseInt: () => 0 };\n", good),
  );
  const invalid: Issue = {
    ...base,
    key: "invalid-real",
    file: dataset.files[1].file,
    line: 52,
    message: "Prefer `Number.NaN` over `NaN`.",
  };
  check(
    "Invalid-date cleanup retains constructor and context",
    "patch",
    "accept",
    () =>
      patch(
        invalid,
        dataset.files[1].source,
        "return constructFrom(options?.in || date, Number.NaN);",
      ),
  );
  check(
    "Invalid-date mutation drops custom constructor",
    "patch",
    "reject",
    () =>
      patch(invalid, dataset.files[1].source, "return new Date(Number.NaN);"),
  );
  const parser = dataset.files[2];
  const batch = batchOf(
    [35, 59, 60, 61].map((line) => ({
      ...base,
      key: "real-" + line,
      file: parser.file,
      line,
    })),
  )!;
  const proposal = batch
    .members!.map((m) =>
      parser.source
        .split("\n")
        [m.line - 1].trim()
        .replace("parseInt", "Number.parseInt"),
    )
    .join("\n");
  check("Complete four-issue parser cleanup", "patch", "accept", () =>
    patch(batch, parser.source, proposal),
  );
  check("Batch leaves one issue unresolved", "patch", "reject", () =>
    patch(
      batch,
      parser.source,
      proposal.replace("Number.parseInt", "parseInt"),
    ),
  );
  check(
    "Timezone fallback mutation changes zero to one",
    "patch",
    "reject",
    () => patch(batch, parser.source, proposal.replace(": 0;", ": 1;")),
  );
  const baseline = {
    passed: 3,
    pending: 0,
    cases: 2,
    scores: [90, 100],
    outcomes: ["parse|passed", "timezone|passed", "invalid|passed"],
    examples: '[["003",3],["-00:00",0]]',
  };
  for (const [name, change] of [
    [
      "Equal test counts conceal a replaced test",
      { outcomes: ["parse|passed", "other|passed", "invalid|passed"] },
    ],
    [
      "Passing suite conceals changed direct behavior",
      { examples: '[["003",3],["-00:00",1]]' },
    ],
    ["Passing suite conceals lost branch coverage", { scores: [89, 100] }],
  ] as [string, Partial<typeof baseline>][])
    check(name, "verification", "reject", () => {
      try {
        compare(baseline, { ...baseline, ...change });
        return "accept";
      } catch {
        return "reject";
      }
    });
  check(
    "Coercion-sensitive finding requires abstention",
    "triage",
    "review",
    () => {
      // This counterexample is independent of the planner's expected disposition.
      if (isNaN("abc" as unknown as number) === Number.isNaN("abc"))
        throw Error("Missing coercion counterexample");
      const issue = {
        ...base,
        file: "pkgs/core/src/example/helper.ts",
        message: "Prefer Number.isNaN",
      };
      return decide([issue], {
        open: new Set([issue.key]),
        occupied: new Set(),
        slots: 1,
        calls: 2,
        cap: 1,
        inspect: () => ({
          verified: false,
          claimed: false,
          failed: false,
          pending: false,
          proposal: false,
        }),
      }).rows[0].status;
    },
  );
  check(
    "Review cannot be reused after a patch changes",
    "review protocol",
    "reject",
    () => {
      const facts = evidence(
        base,
        source,
        verifyReplacement(base, source, good),
        baseline,
      );
      const saved = requestVerdict(facts, () =>
        JSON.stringify({
          verdict: "APPROVE",
          rationale: "Qualification preserves the radix.",
          concerns: [],
        }),
      );
      try {
        parseVerdict(saved, evidence(base, source, source, baseline));
        return "accept";
      } catch {
        return "reject";
      }
    },
  );
  const patches = results.filter((r) => r.category === "patch");
  return {
    dataset: { version: dataset.version, revision, hash: dataset.hash },
    results,
    metrics: {
      validPatches: patches.filter((r) => r.expected === "accept").length,
      validAccepted: patches.filter(
        (r) => r.expected === "accept" && r.actual === "accept",
      ).length,
      unsafePatches: patches.filter((r) => r.expected === "reject").length,
      unsafeAccepted: patches.filter(
        (r) => r.expected === "reject" && r.actual === "accept",
      ).length,
    },
    limitations:
      "Offline labeled mutations of pinned source; verification results are simulated. Review responses are stubbed. These measure deterministic gates, not live Builder or Critic accuracy.",
  };
}
