import test from "node:test";
import assert from "node:assert/strict";
import { summarize, snapshot } from "../src/dashboard.js";
import type { Shift, Cycle } from "../src/monitor.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { revision } from "../src/fork-policy.js";
const start = Date.UTC(2026, 11, 17);
const cycle = (index: number, revision = "a"): Cycle => ({
  index,
  started: new Date(start + index * 600000).toISOString(),
  ended: new Date(start + index * 600000 + 1000).toISOString(),
  errors: [],
  notes: [],
  projects: [],
  batch: {
    revision,
    total: 12,
    page: 1,
    size: 1,
    files: [{ path: revision, cognitive: null, duplication: null, lines: 1 }],
  },
});
const shift: Shift = {
  id: "demo",
  start,
  end: start + 3600000,
  status: "running",
  reads: 10,
  retries: 0,
  resumes: 0,
  breakers: {},
  cycles: [cycle(0)],
  policy: {
    minutes: 60,
    interval: 10,
    maxReads: 100,
    retries: 2,
    failureLimit: 2,
    cooldown: 3,
    maxTasks: 3,
  },
};
test("dashboard distinguishes waiting, checking, overdue and finished shifts", () => {
  assert.equal(summarize(shift, start + 3000).next, start + 600000);
  assert.equal(summarize(shift, start + 700000).status, "stale");
  assert.equal(
    summarize(
      { ...shift, cycles: [{ ...cycle(0), ended: undefined }] },
      start + 100,
    ).status,
    "checking",
  );
  assert.equal(
    summarize({ ...shift, status: "finished" }, shift.end).status,
    "finished",
  );
});
test("file totals exclude interrupted, repeated and old batches", () => {
  const s = summarize(
    {
      ...shift,
      cycles: [
        cycle(0),
        cycle(1, "b"),
        cycle(2, "b"),
        { ...cycle(3), ended: undefined },
      ],
    },
    start + 1800001,
  );
  assert.equal(s.completed, 3);
  assert.equal(s.files, 1);
  assert.equal(s.revision, "b");
});
test("missing runs and incomplete log writes do not break the feed or expose unrelated fields", () => {
  const root = mkdtempSync(join(tmpdir(), "dashboard-test-"));
  try {
    assert.equal(snapshot(root).shift, null);
    const dir = join(root, "fork-pilot", revision);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "activity.jsonl"),
      JSON.stringify({
        timestamp: new Date(start),
        agent: "critic",
        message: "Review",
        status: "working",
        privateField: "omit",
      }) + "\n{",
    );
    const events = snapshot(root).events;
    assert.equal(events.length, 1);
    assert.ok(!JSON.stringify(events).includes("omit"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
