import test from "node:test";
import assert from "node:assert/strict";
import {
  forkLocale,
  branchFor,
  verifyReplacement,
  parseLimits,
} from "../src/fork-policy.js";
import { compare } from "../src/fork-verify.js";
import { triage, plan, type Issue } from "../src/triage.js";

const issue: Issue = {
  key: "abc-123",
  kind: "CODE_SMELL",
  rule: "typescript:S7773",
  file: "pkgs/core/src/locale/fr/_lib/match/index.ts",
  line: 2,
  severity: "MINOR",
  effort: 2,
  message: "Prefer \x60Number.parseInt\x60 over \x60parseInt\x60.",
};
test("only reviewed private matchers enter the fork queue", () => {
  const tasks = ["en-US", "es", "fr"].map((locale) => ({
    ...issue,
    key: locale,
    file: issue.file.replace("/fr/", "/" + locale + "/"),
  }));
  assert.deepEqual(triage(tasks, true, false).eligible, []);
  const eligible = triage(tasks, false, true).eligible;
  assert.equal(plan(eligible, 3).tasks.length, 3);
  assert.equal(new Set(eligible.map(branchFor)).size, 3);
  for (const bad of [
    { kind: "BUG" },
    { message: "Prefer Number.isNaN" },
    { line: 0 },
    { key: "../../branch" },
    { file: issue.file.replace("/fr/", "/fr/../") },
    { file: issue.file.replace("/_lib/match", "") },
    { file: issue.file.replace("index.ts", "test.ts") },
  ]) {
    assert.equal(forkLocale({ ...issue, ...bad }), undefined);
  }
});

test("Tirion may only qualify the single parseInt call, preserving arguments, indentation and CRLF", () => {
  for (const line of [
    "return parseInt(value, 10);",
    "valueCallback: (value) => parseInt(value),",
    "valueCallback: (value) => parseInt(value, 10),",
  ]) {
    const input = "before\r\n    " + line + "\r\nafter";
    const replacement = line.replace("parseInt", "Number.parseInt");
    assert.equal(
      verifyReplacement(issue, input, replacement),
      input.replace("parseInt", "Number.parseInt"),
    );
    for (const extra of [
      line,
      replacement + "\n",
      replacement + " // other",
      replacement.replace("value", "data"),
      "return Number.parseInt(value, 16);",
    ])
      assert.throws(() => verifyReplacement(issue, input, extra));
    assert.throws(() =>
      verifyReplacement({ ...issue, line: 3 }, input, replacement),
    );
  }
});
test("fork budget rejects excessive tasks, model calls, invalid durations and unknown settings", () => {
  for (const value of [
    { tasks: 4 },
    { minutes: 0 },
    { modelCalls: 11 },
    { modelCalls: -1 },
    { tasks: 2.5 },
    { merge: true },
    { failures: 0 },
  ])
    assert.throws(() => parseLimits(value));
  assert.equal(parseLimits({ modelCalls: 0 }).modelCalls, 0);
});
test("a missing test, lower coverage or changed behavior blocks the candidate", () => {
  const before = {
    outcomes: ["a", "b"],
    scores: [90, 100],
    examples: "ok",
    cases: 1,
    passed: 2,
    pending: 0,
  };
  compare(before, { ...before, scores: [100, 100] });
  for (const delta of [
    { outcomes: ["a"] },
    { scores: [89, 100] },
    { scores: [90] },
    { examples: "changed" },
  ])
    assert.throws(() => compare(before, { ...before, ...delta }));
});
