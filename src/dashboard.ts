import { usage } from "./usage.js";
import { readWorker } from "./worker-controls.js";
import { execFileSync } from "node:child_process";
import { verifyReplacement, parseLimits } from "./fork-policy.js";
import type { Issue } from "./triage.js";
const diffs = new Map<string, { before: string; after: string }>();
function diff(issue: Issue, sha: string) {
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  const key = sha + ":" + issue.file + ":" + issue.line;
  if (diffs.has(key)) return diffs.get(key);
  try {
    const read = (ref: string) =>
      execFileSync("/usr/bin/git", ["show", ref + ":" + issue.file], {
        cwd: "../date-fns",
        encoding: "utf8",
        timeout: 2500,
        stdio: ["ignore", "pipe", "ignore"],
      });
    const source = read(revision),
      updated = read(sha);
    const readLines = (text: string) =>
      (issue.members ?? [issue])
        .map((m) => text.split("\n")[m.line - 1].trim())
        .join("\n");
    const before = readLines(source),
      after = readLines(updated);
    if (verifyReplacement(issue, source, after) !== updated) return null;
    const result = { before, after };
    diffs.set(key, result);
    return result;
  } catch {
    return null;
  }
}
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Shift } from "./monitor.js";
import { forkRepo, revision, cleanup } from "./fork-policy.js";

export function summarize(s: Shift, now = Date.now()) {
  const last = s.cycles.at(-1);
  const interval = s.policy.interval * 60000;
  const next = last ? Date.parse(last.started) + interval : s.start;
  const completed = s.cycles.filter((c) => c.ended);
  const latest = completed.at(-1);
  const batch = latest?.batch;
  const files = new Set(
    completed.flatMap((c) =>
      c.batch?.revision === batch?.revision
        ? (c.batch?.files.map((f) => f.path) ?? [])
        : [],
    ),
  );
  const status =
    s.status !== "running"
      ? s.status
      : now >= s.end || now > next + 60000
        ? "stale"
        : now < s.start
          ? "scheduled"
          : last && !last.ended
            ? "checking"
            : "waiting";
  return {
    id: s.id,
    status,
    next: status === "waiting" && next < s.end ? next : null,
    end: s.end,
    start: s.start,
    interval: s.policy.interval,
    reads: s.reads,
    limit: s.policy.maxReads,
    completed: completed.length,
    last: latest?.ended,
    files: files.size,
    total: batch?.total,
    revision: batch?.revision,
    projects:
      latest?.projects.map((p) => ({
        key: p.key,
        gate: p.gate,
        open: p.open.length,
      })) ?? [],
    events: s.cycles.map((c) => ({
      timestamp: c.ended ?? c.started,
      agent: "monitor",
      status: c.errors.length
        ? "error"
        : c.ended
          ? "completed"
          : c === last && status === "checking"
            ? "working"
            : "incomplete",
      message:
        "Cycle " +
        (c.index + 1) +
        (c.ended
          ? " · " +
            (c.batch
              ? c.batch.files.length + " files inspected"
              : "No file batch") +
            " · " +
            c.projects.length +
            " projects checked"
          : " · Started") +
        (c.errors.length ? " · " + c.errors.length + " errors" : ""),
    })),
  };
}
const read = (path: string) => readFileSync(path, "utf8");
export function snapshot(root = "runs") {
  const shifts = (existsSync(root) ? readdirSync(root) : [])
    .filter(
      (n) =>
        /^night-[\w-]+$/.test(n) && existsSync(join(root, n, "shift.json")),
    )
    .map((n) => JSON.parse(read(join(root, n, "shift.json"))) as Shift)
    .sort((a, b) => b.start - a.start);
  const shift = shifts.length ? summarize(shifts[0]) : null;
  const dir = join(root, "fork-pilot", revision);
  const names = existsSync(dir) ? readdirSync(dir) : [];
  const drafts = names
    .filter(
      (n) => /^[\w-]+$/.test(n) && existsSync(join(dir, n, "verified.json")),
    )
    .flatMap((key) => {
      const info = JSON.parse(read(join(dir, key, "verified.json")));
      const rule = cleanup(info.issue);
      if (
        !rule ||
        info.issue.key !== key ||
        info.revision !== revision ||
        info.verdict !== "APPROVE"
      )
        return [];
      const path = join(dir, key, "draft.json");
      const pr = existsSync(path) ? JSON.parse(read(path)) : null;
      const number =
        pr && pr.sha === info.sha && Number.isSafeInteger(pr.number)
          ? pr.number
          : null;
      return [
        {
          key,
          locale:
            !info.issue.members && rule.symbol === "parseInt"
              ? rule.subject.split(" ")[0]
              : undefined,
          subject: rule.subject,
          symbol: rule.symbol,
          number,
          file: info.issue.file,
          line: info.issue.line,
          members: info.issue.members?.map((m: Issue) => ({
            line: m.line,
            key: m.key,
          })),
          rule: info.issue.rule,
          sha: info.sha,
          diff: diff(info.issue, info.sha),
          passed: info.passed,
          pending: info.pending,
          rationale:
            typeof info.rationale === "string" ? info.rationale : undefined,
          cases: info.cases,
        },
      ];
    })
    .sort((a, b) => a.number - b.number);
  const events = names.includes("activity.jsonl")
    ? read(join(dir, "activity.jsonl"))
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          try {
            const { timestamp, agent, status, message, issueId } =
              JSON.parse(line);
            if (
              !Number.isFinite(Date.parse(timestamp)) ||
              ![agent, status, message].every((v) => typeof v === "string")
            )
              return [];
            return [{ timestamp, agent, status, message, issueId }];
          } catch {
            return [];
          }
        })
    : [];
  const limits = parseLimits(JSON.parse(read("fork-limits.json")));
  const worker = readWorker(dir, limits.maxCallCents);
  function intel(name: string) {
    const file = join(dir, "intelligence", name + ".json");
    if (!existsSync(file)) return null;
    const saved = JSON.parse(read(file));
    return saved.revision === revision ? saved : null;
  }
  return {
    evaluation: intel("evaluation"),
    repository: intel("repository"),
    batch: intel("batch"),
    decisionRuns: names.includes("decisions")
      ? readdirSync(join(dir, "decisions"))
          .filter((n) => /^\d{13}\.json$/.test(n))
          .sort((a, b) => a.localeCompare(b, "en"))
          .reverse()
          .slice(0, 50)
          .map((n) => n.slice(0, -5))
      : [],
    worker,
    usage: usage(root),
    limits,
    shift,
    repo: forkRepo,
    drafts,
    events: [...events, ...(shift?.events ?? [])].sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
    ),
    calls: Math.max(
      worker.calls,
      names.filter((n) => /^request-\d+$/.test(n)).length,
    ),
    limit: limits.modelCalls,
  };
}
