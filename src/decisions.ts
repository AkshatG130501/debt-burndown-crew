import { allOpen, validBatch } from "./batch.js";
import { cleanup } from "./fork-policy.js";
import { compareIssues, triage, type Issue } from "./triage.js";

export type Context = {
  open: Set<string>;
  occupied: Set<string>;
  slots: number;
  calls: number;
  cap: number;
  inspect: (issue: Issue) => {
    claimed: boolean;
    verified: boolean;
    proposal: boolean;
    failed: boolean;
    pending: boolean;
    draft?: number;
  };
};
type Disposition = "selected" | "blocked" | "draft" | "review" | "excluded";
export type Decision = Pick<
  Issue,
  "file" | "key" | "severity" | "rule" | "line" | "effort" | "message"
> & {
  batch?: string;
  status: Disposition;
  reason: string;
  calls?: number;
  draft?: number;
};

export function decide(issues: Issue[], context: Context) {
  if (issues.some((i) => i.members && !validBatch(i)))
    throw Error("Invalid batch");
  const ids = issues.flatMap((i) => [
    i.key,
    ...(i.members ?? []).map((m) => m.key),
  ]);
  if (new Set(ids).size !== ids.length) throw Error("Duplicate finding");
  const skipped = new Map(
    triage(issues, false, true).skipped.map((s) => [s.key, s.reason]),
  );
  const rows: Decision[] = [];
  const selected: Issue[] = [];
  const eligible: {
    issue: Issue;
    state: ReturnType<Context["inspect"]>;
    calls: number;
  }[] = [];
  const files = new Set<string>();
  function record(
    i: Issue,
    status: Disposition,
    reason: string,
    calls?: number,
    draft?: number,
  ) {
    for (const member of i.members ?? [i]) {
      const { file, key, severity, rule, line, effort, message } = member;
      rows.push({
        file,
        key,
        severity,
        rule,
        line,
        effort,
        message,
        status,
        reason: i.members ? "Shared batch · " + reason : reason,
        batch: i.members ? i.key : undefined,
        calls,
        draft,
      });
    }
  }
  for (const i of issues) {
    const reason = skipped.get(i.key);
    if (reason) {
      if (reason.startsWith("Human review:"))
        record(i, "review", reason.slice(13).trim());
      else record(i, "excluded", reason);
      continue;
    }
    if (!cleanup(i)) {
      record(
        i,
        "review",
        "Inspection allowed. No approved automatic edit for this location.",
      );
      continue;
    }
    if (!allOpen(i, context.open)) {
      record(i, "blocked", "Awaiting confirmation from the monitor");
      continue;
    }
    const state = context.inspect(i);
    if (state.draft) {
      record(
        i,
        "draft",
        "Verified commit already has a draft on the fork",
        0,
        state.draft,
      );
      continue;
    }
    if (context.occupied.has(i.file)) {
      record(i, "blocked", "Another pull request covers this branch or file");
      continue;
    }
    if (state.pending || state.failed) {
      record(
        i,
        "review",
        state.pending
          ? "Unconfirmed model response. Inspect saved evidence."
          : "Build failed. Review diagnostics before retrying.",
      );
      continue;
    }
    eligible.push({
      issue: i,
      state,
      calls: state.verified ? 0 : state.proposal ? 1 : 2,
    });
  }
  // Finish interrupted work first. A verified patch needs no new model calls.
  eligible.sort(
    (a, b) =>
      Number(b.state.claimed) - Number(a.state.claimed) ||
      a.calls - b.calls ||
      compareIssues(a.issue, b.issue),
  );
  let { slots, calls } = context;
  for (const { issue: i, state, calls: cost } of eligible) {
    const blockers = [];
    if (files.has(i.file)) blockers.push("File already scheduled");
    if (selected.length >= context.cap) blockers.push("Pass limit reached");
    if (!state.claimed && slots <= 0) blockers.push("Task limit reached");
    if (cost > calls)
      blockers.push(
        "Needs " +
          cost +
          " model call" +
          (cost === 1 ? "" : "s") +
          " · " +
          calls +
          " available",
      );
    if (blockers.length) {
      record(i, "blocked", blockers.join(". "), cost);
      continue;
    }
    files.add(i.file);
    if (!state.claimed) slots--;
    calls -= cost;
    selected.push(i);
    record(
      i,
      "selected",
      state.verified
        ? "Resume verified commit"
        : state.proposal
          ? "Resume saved proposal"
          : i.members
            ? "All four lines fit the shared budget"
            : "Approved one-line edit within budget",
      cost,
    );
  }
  const order: Disposition[] = [
    "selected",
    "blocked",
    "draft",
    "review",
    "excluded",
  ];
  rows.sort(
    (a, b) =>
      order.indexOf(a.status) - order.indexOf(b.status) ||
      a.reason.localeCompare(b.reason) ||
      b.effort - a.effort ||
      a.file.localeCompare(b.file),
  );
  const counts = Object.fromEntries(
    order.map((status) => [
      status,
      rows.filter((r) => r.status === status).length,
    ]),
  );
  return { rows, counts, selected };
}
