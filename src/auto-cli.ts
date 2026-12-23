import { allOpen } from "./batch.js";
import {
  waitForResume,
  waitBetweenStages,
  diagnostic,
} from "./worker-controls.js";
import { cleanup } from "./fork-policy.js";
import { decide } from "./decisions.js";
import { revision } from "./fork-policy.js";
import { Ledger, atomicJSON } from "./ledger.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { checkpoint, execute } from "./autonomous.js";
import { discover } from "./discovery.js";
import {
  buildCandidate,
  dir,
  ensureBase,
  event,
  limits,
  liveIssues,
  liveBacklog,
  root,
} from "./fork-run.js";
import { checkAccount, existing, publish, recover } from "./fork-publish.js";
import { verifyBaseline } from "./verification-cache.js";
import { verifyCore } from "./fork-verify.js";
import { fork } from "./scout.js";
import { type Issue } from "./triage.js";
import type { Shift } from "./monitor.js";

const [id, ...flags] = process.argv.slice(2);
if (
  !id ||
  !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id) ||
  !["", "--draft", "--draft --watch"].includes(flags.join(" "))
)
  throw Error("Use fork:auto -- <shift-id> [--draft [--watch]]");
const live = flags.includes("--draft");
const readShift = (): Shift =>
  JSON.parse(readFileSync(join("runs", "night-" + id, "shift.json"), "utf8"));
const end = Math.min(Date.now() + limits.minutes * 60000, readShift().end);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const ledger = new Ledger(dir);
const names = () => readdirSync(dir);
const count = (pattern: RegExp) =>
  names().filter((n) => pattern.test(n)).length;
const remaining = () => ledger.remaining(limits);
const ready = (i: Issue) => existsSync(join(dir, i.key, "verified.json"));
const claimed = (i: Issue) => ledger.claimed(i);
const cap = Math.min(limits.tasks, 2);
function check() {
  if (Date.now() >= end || count(/^failure-/) >= limits.failures)
    throw Error("Time or failure limit reached");
  ensureBase();
}
async function cycle(s: Shift) {
  const { index, open } = checkpoint(s, Date.now());
  check();
  event(
    "scout",
    "working",
    "Monitor " + id + " · cycle " + (index + 1) + " · refreshing SonarQube",
  );
  const { issues, analysis } = await liveBacklog(end);
  const drafts = new Map<string, number>();
  const occupied = new Set<string>();
  for (const i of issues) {
    if (!cleanup(i)) continue;
    if (ready(i)) {
      const pr = recover(i, ledger);
      if (pr) {
        occupied.add(i.file);
        drafts.set(i.key, pr.number);
      }
    } else {
      if (ledger.get(i)?.sha || existsSync(join(dir, i.key, "draft.json")))
        throw Error("Missing verified receipt");
      if (existing(i).length) occupied.add(i.file);
    }
  }
  const calls = remaining(),
    slots = Math.max(0, cap - ledger.claims);
  const { selected, rows, counts } = decide(issues, {
    calls,
    slots,
    cap,
    open,
    occupied,
    inspect: (i) => ({
      claimed: claimed(i),
      verified: ready(i),
      proposal: existsSync(join(dir, i.key, "line.txt")),
      failed: ledger.get(i)?.phase === "failed",
      draft: drafts.get(i.key),
      pending: ["line.txt.pending", "critic.txt.pending"].some((name) =>
        existsSync(join(dir, i.key, name)),
      ),
    }),
  });
  const at = new Date().toISOString();
  const summary = {
    at,
    revision,
    analysis,
    shift: id,
    cycle: index + 1,
    mode: live ? "worker" : "preview",
    replayVersion: 1,
    replayInput: {
      issues,
      open: [...open],
      occupied: [...occupied],
      cap,
      states: Object.fromEntries(
        issues.map((i) => [
          i.key,
          {
            claimed: claimed(i),
            verified: ready(i),
            proposal: existsSync(join(dir, i.key, "line.txt")),
            failed: ledger.get(i)?.phase === "failed",
            draft: drafts.get(i.key),
            pending: ["line.txt.pending", "critic.txt.pending"].some((name) =>
              existsSync(join(dir, i.key, name)),
            ),
          },
        ]),
      ),
    },
    counts,
    calls,
    slots,
    rows,
  };
  const history = join(dir, "decisions");
  mkdirSync(history, { recursive: true, mode: 0o700 });
  atomicJSON(join(history, Date.now() + ".json"), summary);
  atomicJSON(join(dir, "decisions.json"), summary);
  event(
    "triager",
    "completed",
    rows.length +
      " findings · " +
      counts.review +
      " need review · " +
      counts.excluded +
      " excluded · " +
      counts.draft +
      " findings in drafts",
  );
  if (!selected.length) {
    event(
      "planner",
      "completed",
      counts.blocked
        ? counts.blocked +
            " blocked · " +
            slots +
            " new task slots · " +
            calls +
            " model calls available"
        : "No new eligible tasks",
    );
    return index;
  }
  const work = join(dir, "auto", id + "-" + index + "-" + Date.now());
  const report = await discover(
    work,
    cap,
    async () => selected,
    undefined,
    fork,
  );
  event(
    "planner",
    "completed",
    report.tasks.map((t) => cleanup(t.issue)?.subject).join(", ") +
      " · " +
      (live ? "autonomous draft queue" : "preview only"),
  );
  if (!live) return index;
  let before: ReturnType<typeof verifyCore> | undefined;
  await execute(
    report.tasks.map((t) => t.issue),
    {
      check: async () => {
        await waitForResume(dir, end);
        check();
      },
      ready,
      remaining,
      hasProposal: (i) => existsSync(join(dir, i.key, "line.txt")),
      current: async () => {
        const latest = checkpoint(readShift(), Date.now());
        return (await liveIssues(end)).filter((i) => allOpen(i, latest.open));
      },
      build(issue) {
        if (!before) {
          event("verifier", "working", "Checking clean fork baseline");
          before = verifyBaseline(
            root,
            join(work, "baseline"),
            end,
            (message) => event("verifier", "cache", message),
          );
          event(
            "verifier",
            "passed",
            before.passed +
              " baseline tests passed · " +
              before.cases +
              " parsing cases",
          );
        }
        check();
        claim(issue);
        try {
          buildCandidate(issue, before, end, ledger, () =>
            waitBetweenStages(dir, end),
          );
        } catch (e) {
          if (ledger.get(issue)?.phase === "building")
            ledger.record(issue, "failed");
          writeFileSync(join(dir, "failure-" + Date.now()), issue.key);
          event(
            "verifier",
            "stopped",
            "Candidate blocked · " + diagnostic(e),
            issue.key,
          );
          throw e;
        }
      },
      publish(issue) {
        claim(issue);
        checkAccount();
        publish(issue, ledger, end);
      },
    },
  );
  return index;
}
function claim(i: Issue) {
  ledger.claim(i, cap);
}
const pidFile = join(dir, "worker.pid");
try {
  if (live) writeFileSync(pidFile, String(process.pid));
  checkAccount();
  let index = -1;
  do {
    if (live) await waitForResume(dir, end);
    const s = readShift();
    if (s.id !== id) throw Error("Wrong shift");
    if (s.cycles.filter((c) => c.ended).at(-1)?.index !== index)
      index = await cycle(s);
    if (
      !flags.includes("--watch") ||
      remaining() < 2 ||
      ledger.claims >= cap ||
      Date.now() + 120000 >= end
    )
      break;
    await wait(5000);
  } while (Date.now() < end);
  event(
    "reporter",
    "completed",
    live
      ? "Autonomous pass finished · drafts require human review"
      : "Preview finished · no model calls or GitHub writes",
  );
} catch (e) {
  event("reporter", "stopped", "Autonomous pass stopped · " + diagnostic(e));
  throw e;
} finally {
  try {
    if (live) rmSync(pidFile, { force: true });
  } finally {
    ledger.close();
  }
}
