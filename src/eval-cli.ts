import { replayPlan } from "./replay.js";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realisticEvaluation } from "./realistic-evaluation.js";
import { evaluate } from "./evaluation.js";
import { decide } from "./decisions.js";
import { revision } from "./fork-policy.js";
import type { Issue } from "./triage.js";
const dir = join("runs", "fork-pilot", revision);
const archive = join(dir, "decisions");
const requested = process.argv[2];
if (requested && !/^\d{13}\.json$/.test(requested))
  throw Error("Use a saved snapshot filename");
const input =
  requested ??
  readdirSync(archive)
    .filter((n) => /^\d{13}\.json$/.test(n))
    .sort((a, b) => a.localeCompare(b, "en"))
    .at(-1);
if (!input) throw Error("No saved decisions to replay");
const raw = readFileSync(join(archive, input), "utf8"),
  saved = JSON.parse(raw);
if (saved.revision !== revision) throw Error("Snapshot revision mismatch");
const replay = replayPlan(saved);
const previous = new Map(saved.rows.map((r: any) => [r.key, r]));
const changed = replay.rows
  .filter((r) => (previous.get(r.key) as any)?.status !== r.status)
  .map((r) => ({
    key: r.key,
    file: r.file,
    before: (previous.get(r.key) as any).status,
    after: r.status,
  }));
const realistic = realisticEvaluation();
const cases = [...evaluate(), ...realistic.results];
const report = {
  revision,
  at: new Date().toISOString(),
  commit: execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  dirty: !!execFileSync("/usr/bin/git", ["status", "--porcelain"], {
    encoding: "utf8",
  }).trim(),
  input,
  inputHash: createHash("sha256").update(raw).digest("hex"),
  analysis: saved.analysis,
  counts: replay.counts,
  originalCounts: saved.counts,
  total: saved.rows.length,
  changed,
  cases,
  realistic,
  passed: cases.filter((c) => c.passed).length,
  calls: 0,
  limitations:
    replay.mode === "captured"
      ? "Replay uses captured task state, batch members and budgets. Live model quality is not evaluated."
      : "Legacy approximation reconstructs code-smell findings and draft references. Missing task state and live model quality are not evaluated.",
};
const out = join(dir, "intelligence");
mkdirSync(out, { recursive: true });
const path = join(out, "evaluation.json");
writeFileSync(path + ".tmp", JSON.stringify(report, null, 2));
const { renameSync } = await import("node:fs");
renameSync(path + ".tmp", path);
mkdirSync(join(out, "evaluations"), { recursive: true });
writeFileSync(
  join(out, "evaluations", Date.now() + ".json"),
  JSON.stringify(report, null, 2),
);
console.log(
  report.passed +
    "/" +
    cases.length +
    " scenario checks; " +
    saved.rows.length +
    " findings replayed; " +
    changed.length +
    " dispositions changed",
);
if (report.passed !== cases.length) process.exitCode = 1;
