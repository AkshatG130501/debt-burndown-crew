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
            rule.symbol === "parseInt" ? rule.subject.split(" ")[0] : undefined,
          subject: rule.subject,
          symbol: rule.symbol,
          number,
          file: info.issue.file,
          line: info.issue.line,
          rule: info.issue.rule,
          sha: info.sha,
          passed: info.passed,
          pending: info.pending,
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
  return {
    shift,
    repo: forkRepo,
    drafts,
    events: [...events, ...(shift?.events ?? [])].sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
    ),
    calls: names.filter((n) => /^request-\d+$/.test(n)).length,
    limit: JSON.parse(read("fork-limits.json")).modelCalls,
  };
}
