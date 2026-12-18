import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  allOpen,
  batchOf,
  batchLines,
  groupFindings,
  parserFile,
  patchBatch,
  validBatch,
} from "../src/batch.js";
import { analyzeModule, impact } from "../src/intelligence.js";
import { branchFor, cleanup, verifyReplacement } from "../src/fork-policy.js";
import { decide } from "../src/decisions.js";
import { execute } from "../src/autonomous.js";
import { discover } from "../src/discovery.js";
import { fork } from "../src/scout.js";
import { approvedTree } from "../src/fork-run.js";

const members = [35, 59, 60, 61].map((line) => ({
  file: parserFile,
  line,
  key: "finding-" + line,
  rule: "typescript:S7773",
  severity: "MINOR",
  message: "Prefer `Number.parseInt` over `parseInt`.",
  kind: "CODE_SMELL",
  effort: 2,
}));
const batch = batchOf(members)!;
const lines = Array(64).fill("");
lines[32] = "export function parseNumericPattern(matchResult: string[]){";
lines[33] = "return {";
lines[34] = "    value: parseInt(matchResult[0], 10),";
lines[35] = "}; }";
lines[57] = "export function parseTimezonePattern(matchResult: string[]){";
["hours", "minutes", "seconds"].forEach((name, n) => {
  const v = [2, 3, 5][n];
  lines[58 + n] =
    "  const " +
    name +
    " = matchResult[" +
    v +
    "] ? parseInt(matchResult[" +
    v +
    "], 10) : 0;";
});
lines[62] = "}";
const source = lines.join("\n");
const proposal = batchLines(batch, source)
  .map((c) => c.after)
  .join("\n");
const open = new Set(members.map((m) => m.key));
const inspect = () => ({
  verified: false,
  failed: false,
  claimed: false,
  proposal: false,
  pending: false,
});
const context = {
  open,
  occupied: new Set<string>(),
  slots: 1,
  cap: 2,
  calls: 2,
  inspect,
};
const info = {
  ...analyzeModule(parserFile, source),
  tests: ["pkgs/core/src/parse/test.ts"],
  file: parserFile,
};

test("reverse import traversal includes transitive tests once and terminates on cycles", () => {
  const graph = new Map([
    ["a", ["b"]],
    ["b", ["a"]],
    ["parse/test.ts", ["b", "a"]],
    ["other/test.ts", []],
  ]);
  const result = impact(graph, "a");
  assert.equal(result.affected, 2);
  assert.deepEqual(result.tests, ["parse/test.ts"]);
});
test("batch identity survives sorting but incomplete, duplicate and mixed findings fail closed", () => {
  assert.deepEqual(batchOf([...members].reverse()), batch);
  assert.ok(validBatch(batch));
  assert.equal(batch.effort, 8);
  assert.equal(cleanup(members[0]), undefined);
  assert.match(branchFor(batch), /^crew\/parse-helpers-batch-/);
  for (const change of [
    { key: members[0].key },
    { file: "other.ts" },
    { rule: "typescript:S1128" },
    { line: 59 },
    { kind: "BUG" },
    { message: "Other" },
  ]) {
    assert.equal(
      batchOf([...members.slice(0, 3), { ...members[3], ...change }]),
      undefined,
    );
  }
  assert.equal(batchOf(members.slice(1)), undefined);
  assert.equal(validBatch({ ...batch, key: "stale" }), false);
});
test("only a matching AST with a linked parser test enables grouping", () => {
  assert.deepEqual(groupFindings(members, { info, source }), [batch]);
  const shadow = analyzeModule(parserFile, "const Number = {};\n");
  assert.ok(shadow.shadowed);
  for (const change of [
    { tests: [] },
    { shadowed: true },
    { calls: info.calls.slice(1) },
  ])
    assert.deepEqual(
      groupFindings(members, { info: { ...info, ...change }, source }),
      members,
    );
});
test("one atomic replacement preserves indentation, radix, order and all unrelated code", () => {
  const after = verifyReplacement(batch, source, proposal);
  approvedTree(batch, source, after);
  for (const bad of [
    proposal.replace("10", "16"),
    proposal.split("\n").reverse().join("\n"),
    proposal.split("\n").slice(1).join("\n"),
    proposal + "\nextra",
  ])
    assert.throws(() => patchBatch(batch, source, bad));
  assert.throws(() => approvedTree(batch, source, after + "\n"));
  assert.throws(() =>
    patchBatch(batch, source.replace("hours", "days"), proposal),
  );
});
test("four decisions share one slot, proposal, review and publication in Omega", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "batch-omega-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = decide([batch], context);
  assert.equal(result.selected.length, 1);
  assert.equal(result.rows.length, 4);
  assert.equal(result.counts.selected, 4);
  assert.equal(decide([batch], { ...context, calls: 1 }).counts.blocked, 4);
  const report = await discover(
    dir,
    1,
    async () => result.selected,
    undefined,
    fork,
  );
  assert.equal(report.tasks.length, 1);
  assert.deepEqual(report.tasks[0].issue, batch);
  const actions: string[] = [];
  await execute(
    report.tasks.map((t) => t.issue),
    {
      check() {},
      current: async () => [batch],
      ready: () => false,
      remaining: () => 2,
      build: (i) => actions.push(i.key),
      publish: (i) => actions.push(branchFor(i)),
    },
  );
  assert.deepEqual(actions, [batch.key, branchFor(batch)]);
});
test("a missing member blocks all four, including after verification", async () => {
  const stale = new Set([...open].slice(1));
  assert.equal(allOpen(batch, stale), false);
  assert.equal(decide([batch], { ...context, open: stale }).counts.blocked, 4);
  let built = false,
    published = false;
  await assert.rejects(
    execute([batch], {
      check() {},
      current: async () => (built ? members.slice(1) : [batch]),
      ready: () => false,
      remaining: () => 2,
      build() {
        built = true;
      },
      publish() {
        published = true;
      },
    }),
  );
  assert.equal(published, false);
});
