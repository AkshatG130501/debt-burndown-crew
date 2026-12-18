import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../src/decisions.js";
import { evidence, requestVerdict, parseVerdict } from "../src/critic.js";

const issues = ["fr", "de", "it"].map((key) => ({
  key,
  kind: "CODE_SMELL",
  file: "pkgs/core/src/locale/" + key + "/_lib/match/index.ts",
  line: 95,
  rule: "typescript:S7773",
  severity: "MINOR",
  message: "Prefer `Number.parseInt` over `parseInt`.",
  effort: 2,
}));
const state = {
  proposal: false,
  verified: false,
  claimed: false,
  pending: false,
  failed: false,
};
const context = {
  open: new Set(issues.map((i) => i.key)),
  cap: 2,
  slots: 2,
  calls: 2,
  occupied: new Set<string>(),
  inspect: () => state,
};
test("scope exclusions precede coercion review and each finding receives exactly one decision", () => {
  const input = ["test.ts", "index.tp.ts", "index.ts", "helper.ts"].map(
    (file) => ({
      ...issues[0],
      file: "pkgs/core/src/example/" + file,
      key: file,
      message: "Prefer Number.isNaN",
    }),
  );
  const d = decide(input, context);
  assert.equal(d.rows.length, 4);
  assert.equal(d.counts.excluded, 3);
  assert.equal(d.counts.review, 1);
  assert.match(d.rows[0].reason, /coercion/);
  assert.equal(d.selected.length, 0);
  assert.throws(() => decide([...input, input[0]], context));
});
test("the planner allocates each model call only once and gives verified work priority", () => {
  const { selected, counts } = decide(issues, context);
  assert.equal(selected.length, 1);
  assert.equal(counts.blocked, 2);
  const resumed = decide(issues, {
    ...context,
    calls: 1,
    slots: 1,
    inspect: (i) => ({
      ...state,
      claimed: i.key === "fr",
      verified: i.key === "fr",
      proposal: i.key === "it",
    }),
  });
  assert.deepEqual(
    resumed.selected.map((i) => i.key),
    ["fr", "it"],
  );
  const zero = decide(issues, { ...context, calls: 0, slots: 0 });
  assert.equal(zero.selected.length, 0);
  assert.match(zero.rows[0].reason, /Task limit.*Needs 2/);
});
test("a draft, unresolved model response and failed review never enter a new batch", () => {
  const result = decide(issues, {
    ...context,
    inspect: (i) => ({
      ...state,
      draft: i.key === "fr" ? 1 : undefined,
      pending: i.key === "it",
      failed: i.key === "de",
    }),
  });
  assert.equal(result.counts.draft, 1);
  assert.equal(result.counts.review, 2);
  assert.deepEqual(result.selected, []);
});
test("critic requires an explanation tied to the candidate, issue and local verification", () => {
  const stats = { passed: 12, pending: 1, cases: 3, scores: [80, 95] };
  const facts = evidence(issues[0], "before", "after", stats);
  const answer = {
    verdict: "APPROVE",
    rationale: "Only the global function was qualified.",
    concerns: [],
  };
  const saved = requestVerdict(facts, (prompt) => {
    assert.ok(prompt.includes("Remote analysis is unverified"));
    assert.ok(prompt.includes('"passed":12'));
    return JSON.stringify(answer);
  });
  assert.equal(parseVerdict(saved, facts), answer.rationale);
  for (const bad of [
    { verdict: "REJECT" },
    { rationale: "" },
    { concerns: ["Unclear behavior"] },
    { unknown: "extra" },
  ]) {
    const response = requestVerdict(facts, () =>
      JSON.stringify({ ...answer, ...bad }),
    );
    assert.throws(() => parseVerdict(response, facts));
  }
  for (const changed of [
    evidence(issues[0], "before", "another", stats),
    evidence(issues[1], "before", "after", stats),
    evidence(issues[0], "before", "after", { ...stats, passed: 13 }),
  ])
    assert.throws(() => parseVerdict(saved, changed));
  assert.throws(() => parseVerdict("APPROVE", facts));
});
