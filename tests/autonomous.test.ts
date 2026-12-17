import test from "node:test";
import assert from "node:assert/strict";
import {
  candidates,
  checkpoint,
  execute,
  type Hooks,
} from "../src/autonomous.js";
import { revision, verifyReplacement } from "../src/fork-policy.js";
import type { Shift } from "../src/monitor.js";
import { fork } from "../src/scout.js";
const tasks = ["de", "it"].map((key) => ({
  key,
  kind: "CODE_SMELL",
  rule: "typescript:S7773",
  severity: "MINOR",
  effort: 2,
  message: "Prefer `Number.parseInt` over `parseInt`.",
  line: 1,
  file: "pkgs/core/src/locale/" + key + "/_lib/match/index.ts",
}));
const now = Date.now();
const shift = {
  status: "running",
  policy: { interval: 10 },
  end: now + 900000,
  cycles: [
    {
      index: 5,
      ended: new Date(now).toISOString(),
      errors: [],
      projects: [{ key: fork, revision, open: ["it", "de"] }],
    },
  ],
} as unknown as Shift;
test("require a fresh, successful monitor observation on fork main", () => {
  assert.equal(checkpoint(shift, now).index, 5);
  assert.throws(() => checkpoint(shift, now + 700000));
  assert.throws(() => checkpoint({ ...shift, status: "finished" }, now));
  for (const changed of [
    { errors: ["timeout"] },
    { projects: [] },
    { projects: [{ key: fork, revision: "old" }] },
  ]) {
    assert.throws(() =>
      checkpoint(
        { ...shift, cycles: [{ ...shift.cycles[0], ...changed }] } as Shift,
        now,
      ),
    );
  }
});
test("only open, supported, previously unhandled files enter the queue", () => {
  const open = checkpoint(shift, now).open;
  assert.deepEqual(
    candidates(tasks, open, new Set([tasks[0].file])),
    tasks.slice(1),
  );
  assert.deepEqual(candidates(tasks, new Set(), new Set()), []);
  assert.deepEqual(
    candidates(
      tasks.map((i) => ({ ...i, rule: "typescript:S8786" })),
      open,
      new Set(),
    ),
    [],
  );
  for (const i of tasks) {
    const input =
      i.key === "de"
        ? "valueCallback: (value) => parseInt(value),"
        : "valueCallback: (value) => parseInt(value, 10),";
    const output = input.replace("parseInt", "Number.parseInt");
    assert.equal(verifyReplacement(i, input, output), output);
  }
});
function fixture() {
  const log: string[] = [];
  const hooks: Hooks = {
    check() {},
    current: async () => tasks,
    ready: () => false,
    remaining: () => 4,
    build: (i) => log.push("build " + i.key),
    publish: (i) => log.push("draft " + i.key),
  };
  return { log, hooks };
}
test("draft each verified candidate before starting the next one", async () => {
  const { hooks, log } = fixture();
  await execute(tasks, hooks);
  assert.deepEqual(log, ["build de", "draft de", "build it", "draft it"]);
});
test("no writes after review failure, issue drift, exhausted budget or duplicate task", async () => {
  for (const override of [
    {
      build() {
        throw Error("veto");
      },
    },
    { remaining: () => 1 },
    { current: async () => [] },
    {
      check() {
        throw Error("base changed");
      },
    },
  ]) {
    const { hooks, log } = fixture();
    await assert.rejects(execute(tasks, { ...hooks, ...override }));
    assert.deepEqual(log, []);
  }
  const { hooks, log } = fixture();
  await assert.rejects(execute([tasks[0], tasks[0]], hooks));
  await assert.rejects(
    execute(tasks, {
      ...hooks,
      current: async () => (log.length ? [] : tasks),
    }),
  );
  assert.deepEqual(log, ["build de"]);
});
test("resume a verified candidate without paying for a second model call", async () => {
  const { hooks, log } = fixture();
  await execute(tasks.slice(0, 1), {
    ...hooks,
    ready: () => true,
    remaining: () => 0,
  });
  assert.deepEqual(log, ["draft de"]);
});
test("saved proposal can finish with only the review call left", async () => {
  const { hooks, log } = fixture();
  await execute(tasks.slice(1), {
    ...hooks,
    hasProposal: () => true,
    remaining: () => 1,
  });
  assert.deepEqual(log, ["build it", "draft it"]);
});
test("the second task waits for a successful first publication and its own budget", async () => {
  const { hooks, log } = fixture();
  await assert.rejects(
    execute(tasks, {
      ...hooks,
      publish() {
        throw Error("Remote mismatch");
      },
    }),
  );
  assert.deepEqual(log, ["build de"]);
  log.length = 0;
  await assert.rejects(
    execute(tasks, { ...hooks, remaining: () => (log.length ? 0 : 2) }),
  );
  assert.deepEqual(log, ["build de", "draft de"]);
});
