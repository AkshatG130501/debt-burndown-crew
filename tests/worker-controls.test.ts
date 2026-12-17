import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.js";
import {
  controls,
  workerStatus,
  readWorker,
  paused,
  waitForResume,
  waitBetweenStages,
  diagnostic,
} from "../src/worker-controls.js";
import { usage } from "../src/usage.js";

function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "worker-control-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("pausing prevents advancement until resume and cannot extend a deadline", async (t) => {
  const dir = fixture(t);
  assert.equal(workerStatus(dir), "Idle");
  writeFileSync(join(dir, "worker.pid"), String(process.pid));
  assert.equal(workerStatus(dir), "Running");
  controls(dir, "pause");
  assert.ok(paused(dir));
  assert.throws(() => waitBetweenStages(dir, Date.now() - 1));
  await assert.rejects(waitForResume(dir, Date.now() - 1));
  let advanced = false;
  const done = waitForResume(dir, Date.now() + 3000).then(() => {
    advanced = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(advanced, false);
  controls(dir, "resume");
  await done;
  assert.ok(advanced);
  assert.throws(() => controls(dir, "publish"));
});
test("retry queues a failed managed task exactly once without changing budgets or drafts", (t) => {
  const dir = fixture(t);
  const db = new Ledger(dir);
  const i = {
    key: "demo",
    kind: "CODE_SMELL",
    rule: "typescript:S7773",
    file: "pkgs/core/src/locale/de/_lib/match/index.ts",
    line: 97,
    severity: "MINOR",
    effort: 2,
    message: "Prefer `Number.parseInt` over `parseInt`.",
  };
  try {
    db.record(i, "building");
    db.record(i, "failed");
    assert.throws(() => controls(dir, "retry", i.key));
    db.claim(i, 2);
    controls(dir, "retry", i.key);
    assert.equal(db.get(i)?.phase, "queued");
    assert.throws(() => controls(dir, "retry", i.key));
    db.record(i, "draft", "b".repeat(40), 5);
    assert.throws(() => controls(dir, "retry", i.key));
    const s = readWorker(dir, 0);
    assert.equal(s.history.length, 4);
    assert.equal(s.calls, 0);
    assert.equal(db.claims, 1);
    assert.equal(db.get(i)?.pr, 5);
  } finally {
    db.close();
  }
});
test("count recorded sessions once across logs and omit raw messages", (t) => {
  const root = fixture(t);
  const sample =
    "tirion: completed in 2s, no tool calls, model, 1,500 input and 36 output tokens, $0.03, session sess_123";
  mkdirSync(join(root, "fork-pilot"));
  writeFileSync(join(root, "auto-live.log"), sample);
  writeFileSync(
    join(root, "fork-pilot", "usage.log"),
    sample + "\n" + sample.replace("123", "456"),
  );
  assert.deepEqual(usage(root), {
    input: 3000,
    output: 72,
    cents: 6,
    reported: 2,
  });
  assert.equal(diagnostic(Error("Review rejected")), "Review rejected");
  assert.ok(!diagnostic(Error("private message")).includes("private"));
});
