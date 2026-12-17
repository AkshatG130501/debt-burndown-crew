import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { forkRepo, revision, branchFor } from "./fork-policy.js";
import type { Issue } from "./triage.js";

export type Phase =
  | "queued"
  | "building"
  | "failed"
  | "verified"
  | "pushing"
  | "pushed"
  | "creating"
  | "draft";
type Task = {
  phase: Phase;
  sha: string | null;
  pr: number | null;
  attempts: number;
};
const id = (issue: Issue) => [forkRepo, revision, issue.key].join(":");
export function atomicJSON(path: string, value: unknown) {
  writeFileSync(path + ".tmp", JSON.stringify(value, null, 2) + "\n", {
    flush: true,
    mode: 0o600,
  });
  renameSync(path + ".tmp", path);
}

// A separate connection holds the process lock so progress commits remain durable.
export class Ledger {
  private lock: DatabaseSync;
  private db: DatabaseSync;
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const old = join(dir, "auto.lock");
    if (existsSync(old)) {
      const pid = Number(readFileSync(old, "utf8"));
      if (!Number.isSafeInteger(pid) || pid < 1)
        throw Error("Invalid legacy worker lock");
      try {
        process.kill(pid, 0);
        throw Error("Legacy worker still active");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
    }
    this.lock = new DatabaseSync(join(dir, "worker-lock.sqlite"));
    try {
      this.lock.exec("BEGIN IMMEDIATE");
    } catch {
      this.lock.close();
      throw Error("Another fork worker is active");
    }
    try {
      this.db = new DatabaseSync(join(dir, "ledger.sqlite"));
      this.db.exec(`
   PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,branch TEXT NOT NULL UNIQUE,phase TEXT NOT NULL,sha TEXT,pr INTEGER UNIQUE,attempts INTEGER NOT NULL DEFAULT 0,updated TEXT);
   CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY,id TEXT,phase TEXT,at TEXT);
   CREATE TABLE IF NOT EXISTS charges(slot INTEGER PRIMARY KEY,cents INTEGER);
   CREATE TABLE IF NOT EXISTS claims(key TEXT PRIMARY KEY);
   `);
      for (const name of readdirSync(dir)) {
        if (/^request-\d+$/.test(name))
          this.db
            .prepare("INSERT OR IGNORE INTO charges(slot) VALUES (?)")
            .run(Number(name.slice(8)));
        if (/^auto-task-[\w-]+$/.test(name))
          this.db
            .prepare("INSERT OR IGNORE INTO claims VALUES (?)")
            .run(name.slice(10));
      }
    } catch (e) {
      this.lock.close();
      throw e;
    }
  }
  close() {
    try {
      this.db.close();
    } finally {
      this.lock.close();
    }
  }
  get(i: Issue) {
    return this.db.prepare("SELECT * FROM tasks WHERE id=?").get(id(i)) as
      | Task
      | undefined;
  }
  record(i: Issue, phase: Phase, sha?: string, pr?: number) {
    const branch = branchFor(i);
    const prior = this.get(i);
    if (prior?.sha && sha && prior.sha !== sha)
      throw Error("Candidate SHA changed");
    if (prior?.pr && prior.pr !== pr)
      throw Error("Recorded draft cannot be replaced");
    if (prior?.phase === "creating" && phase !== "draft")
      throw Error("Unconfirmed PR creation requires reconciliation");
    if (phase === "draft" && (!sha || !pr))
      throw Error("Missing draft identity");
    if (
      prior?.phase === phase &&
      prior.sha === (sha ?? null) &&
      prior.pr === (pr ?? null) &&
      phase !== "building"
    )
      return;
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO tasks VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
   phase=excluded.phase,sha=COALESCE(excluded.sha,tasks.sha),pr=COALESCE(excluded.pr,tasks.pr),attempts=tasks.attempts+excluded.attempts,updated=excluded.updated`,
        )
        .run(
          id(i),
          branch,
          phase,
          sha ?? null,
          pr ?? null,
          phase === "building" ? 1 : 0,
          now,
        );
      this.db
        .prepare("INSERT INTO history(id,phase,at) VALUES(?,?,?)")
        .run(id(i), phase, now);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  claimed(i: Issue) {
    return !!this.db.prepare("SELECT 1 FROM claims WHERE key=?").get(i.key);
  }
  get claims() {
    return Number(this.db.prepare("SELECT count(*) AS n FROM claims").get()?.n);
  }
  claim(i: Issue, cap: number) {
    if (this.claimed(i)) return;
    if (this.claims >= cap) throw Error("Autonomous task limit reached");
    this.db.prepare("INSERT INTO claims VALUES (?)").run(i.key);
  }
  get calls() {
    return Number(
      this.db.prepare("SELECT count(*) AS n FROM charges").get()?.n,
    );
  }
  remaining(limits: Budget) {
    const { modelCalls, spendCents, maxCallCents } = limits;
    if (!maxCallCents) return 0;
    const used = Number(
      this.db
        .prepare(
          "SELECT COALESCE(sum(COALESCE(cents,?)),0) AS spent FROM charges",
        )
        .get(maxCallCents)?.spent,
    );
    return Math.max(
      0,
      Math.min(
        modelCalls - this.calls,
        Math.floor((spendCents - used) / maxCallCents),
      ),
    );
  }
  reserve(limits: Budget) {
    if (this.remaining(limits) < 1)
      throw Error("Model request or spend limit reached");
    const slot = Number(
      this.db.prepare("SELECT coalesce(max(slot),0)+1 AS n FROM charges").get()
        ?.n,
    );
    this.db
      .prepare("INSERT INTO charges VALUES (?,?)")
      .run(slot, limits.maxCallCents);
    writeFileSync(join(this.dir, "request-" + slot), new Date().toISOString(), {
      flag: "wx",
      flush: true,
    });
  }
}
type Budget = { modelCalls: number; spendCents: number; maxCallCents: number };
