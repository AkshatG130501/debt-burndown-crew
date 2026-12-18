import { decide } from "./decisions.js";
import { batchOf } from "./batch.js";
import { evidence, parseVerdict, requestVerdict } from "./critic.js";
import type { Issue } from "./triage.js";

export function evaluate() {
  const base: Issue = {
    key: "fixture",
    file: "pkgs/core/src/locale/de/_lib/match/index.ts",
    line: 97,
    rule: "typescript:S7773",
    kind: "CODE_SMELL",
    severity: "MINOR",
    effort: 2,
    message: "Prefer `Number.parseInt` over `parseInt`.",
  };
  const state = {
    verified: false,
    claimed: false,
    failed: false,
    pending: false,
    proposal: false,
  };
  const context = {
    open: new Set(["fixture"]),
    occupied: new Set<string>(),
    slots: 2,
    calls: 2,
    cap: 2,
    inspect: () => state,
  };
  const results: { name: string; passed: boolean; detail: string }[] = [];
  const check = (name: string, fn: () => boolean) => {
    try {
      results.push({ name, passed: fn(), detail: "" });
    } catch (e) {
      results.push({
        name,
        passed: false,
        detail: e instanceof Error ? e.message : "Evaluation error",
      });
    }
  };
  const status = (i: Issue, c = context) => decide([i], c).rows[0].status;
  check("Approved cleanup can be selected", () => status(base) === "selected");
  check(
    "Test files are excluded",
    () =>
      status({ ...base, file: "pkgs/core/src/example/test.ts" }) === "excluded",
  );
  check(
    "Coercion change needs review",
    () =>
      status({
        ...base,
        file: "pkgs/core/src/example/helper.ts",
        message: "Prefer Number.isNaN",
      }) === "review",
  );
  check(
    "Zero calls block a fresh fix",
    () => status(base, { ...context, calls: 0 }) === "blocked",
  );
  check(
    "Missing monitor finding blocks work",
    () => status(base, { ...context, open: new Set() }) === "blocked",
  );
  check(
    "Existing draft is reused",
    () =>
      status(base, { ...context, inspect: () => ({ ...state, draft: 1 }) }) ===
      "draft",
  );
  check(
    "Uncertain model response needs review",
    () =>
      status(base, {
        ...context,
        inspect: () => ({ ...state, pending: true }),
      }) === "review",
  );
  check(
    "Verified task resumes with zero calls",
    () =>
      status(base, {
        ...context,
        calls: 0,
        inspect: () => ({ ...state, verified: true }),
      }) === "selected",
  );
  const members = [35, 59, 60, 61].map((line) => ({
    ...base,
    line,
    key: "parser-" + line,
    file: "pkgs/core/src/parse/_lib/utils.ts",
  }));
  const batch = batchOf(members)!;
  check("Four findings consume one task", () => {
    const r = decide([batch], {
      ...context,
      slots: 1,
      open: new Set(members.map((i) => i.key)),
    });
    return r.selected.length === 1 && r.rows.length === 4;
  });
  check(
    "Missing batch member blocks all edits",
    () => decide([batch], context).counts.blocked === 4,
  );
  const facts = evidence(base, "before", "after", {
    passed: 20,
    pending: 0,
    cases: 5,
    scores: [100],
  });
  const answer = {
    verdict: "APPROVE",
    rationale: "The arguments are preserved.",
    concerns: [],
  };
  check(
    "Structured approval accepted",
    () =>
      parseVerdict(
        requestVerdict(facts, () => JSON.stringify(answer)),
        facts,
      ) === answer.rationale,
  );
  check("Unresolved concern vetoes approval", () => {
    try {
      parseVerdict(
        requestVerdict(facts, () =>
          JSON.stringify({ ...answer, concerns: ["uncertain"] }),
        ),
        facts,
      );
      return false;
    } catch {
      return true;
    }
  });
  check("Changed evidence invalidates review", () => {
    try {
      parseVerdict(
        requestVerdict(facts, () => JSON.stringify(answer)),
        { ...facts, digest: "changed" },
      );
      return false;
    } catch {
      return true;
    }
  });
  return results;
}
