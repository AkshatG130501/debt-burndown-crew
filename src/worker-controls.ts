import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { forkRepo, revision } from "./fork-policy.js";

const prefix = forkRepo + ":" + revision + ":";
export const paused = (dir: string) => existsSync(join(dir, "worker.paused"));
export async function waitForResume(dir: string, end: number) {
  while (paused(dir)) {
    if (Date.now() >= end) throw Error("Paused worker reached its deadline");
    await wait(500);
  }
  if (Date.now() >= end) throw Error("Worker deadline reached");
}
export function workerStatus(dir: string) {
  const path = join(dir, "worker.pid");
  if (!existsSync(path)) return "Idle";
  try {
    const pid = Number(readFileSync(path, "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 1) return "Interrupted";
    process.kill(pid, 0);
    return "Running";
  } catch {
    return "Interrupted";
  }
}
export function controls(dir: string, action: string, key = "") {
  if (!["pause", "resume", "retry"].includes(action))
    throw Error("Unknown action");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "worker.paused");
  if (action === "pause")
    writeFileSync(path, new Date().toISOString(), { mode: 0o600 });
  if (action === "resume" && paused(dir)) unlinkSync(path);
  if (action !== "retry") return;
  if (!/^[\w-]+$/.test(key) || !existsSync(join(dir, "ledger.sqlite")))
    throw Error("Invalid task");
  const db = new DatabaseSync(join(dir, "ledger.sqlite"));
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = db
      .prepare(
        "UPDATE tasks SET phase='queued',updated=? WHERE id=? AND phase='failed' AND sha IS NULL AND pr IS NULL AND EXISTS(SELECT 1 FROM claims WHERE key=?)",
      )
      .run(new Date().toISOString(), prefix + key, key);
    if (result.changes !== 1)
      throw Error("Task is not a failed autonomous build");
    db.prepare("INSERT INTO history(id,phase,at) VALUES(?,?,?)").run(
      prefix + key,
      "queued",
      new Date().toISOString(),
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export function readWorker(dir: string, maxCallCents: number) {
  const status = workerStatus(dir);
  const state = { paused: paused(dir), status };
  const path = join(dir, "ledger.sqlite");
  if (!existsSync(path))
    return { ...state, tasks: [], history: [], calls: 0, reserved: 0 };
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("BEGIN");
    const tasks = db
      .prepare(
        "SELECT substr(id,?) AS key,phase,attempts,updated,pr,EXISTS(SELECT 1 FROM claims WHERE key=substr(id,?)) AS managed FROM tasks WHERE id GLOB ? ORDER BY updated DESC",
      )
      .all(prefix.length + 1, prefix.length + 1, prefix + "*");
    const history = db
      .prepare(
        "SELECT substr(id,?) AS key,phase,at FROM history WHERE id GLOB ? ORDER BY seq DESC LIMIT 300",
      )
      .all(prefix.length + 1, prefix + "*");
    const spend = db
      .prepare(
        "SELECT count(*) AS calls,coalesce(sum(coalesce(cents,?)),0) AS reserved FROM charges",
      )
      .get(maxCallCents);
    return {
      ...state,
      tasks,
      history,
      calls: Number(spend?.calls),
      reserved: Number(spend?.reserved),
    };
  } finally {
    db.close();
  }
}

// Candidate verification uses synchronous child processes in a dedicated CLI.
// The dashboard remains in a separate process while the worker waits here.
export function waitBetweenStages(dir: string, end: number) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  while (paused(dir)) {
    if (Date.now() >= end) throw Error("Paused worker reached its deadline");
    Atomics.wait(signal, 0, 0, 250);
  }
  if (Date.now() >= end) throw Error("Worker deadline reached");
}

export function diagnostic(e: unknown) {
  const message = e instanceof Error ? e.message : "";
  if (
    /^(Verification failed: (types|install|suite)\.log|Missing coverage|Coverage regression|Test set or outcomes changed|Direct behavior changed|Unexpected worktree edit|Branch collision|Review rejected|Tirion invocation failed|Insufficient time for model call|Paused worker reached its deadline|Worker deadline reached|Finding changed|Stale SonarQube baseline|Time or failure limit reached|Insufficient proposal and review budget|HTTP \d{3})$/.test(
      message,
    )
  )
    return message;
  return "Inspect the local worker log";
}
