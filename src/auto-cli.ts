import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { candidates, checkpoint, execute } from "./autonomous.js";
import { discover } from "./discovery.js";
import {
  buildCandidate,
  dir,
  ensureBase,
  event,
  limits,
  liveIssues,
  root,
} from "./fork-run.js";
import { checkAccount, existing, publish } from "./fork-publish.js";
import { verifyCore } from "./fork-verify.js";
import { fork } from "./scout.js";
import { plan, triage, type Issue } from "./triage.js";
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
const lock = join(dir, "auto.lock");
writeFileSync(lock, String(process.pid), { flag: "wx" });
const names = () => readdirSync(dir);
const count = (pattern: RegExp) =>
  names().filter((n) => pattern.test(n)).length;
const remaining = () => limits.modelCalls - count(/^request-\d+$/);
const ready = (i: Issue) => existsSync(join(dir, i.key, "verified.json"));
const claimed = (i: Issue) => existsSync(join(dir, "auto-task-" + i.key));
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
  const issues = await liveIssues();
  const occupied = new Set<string>();
  for (const i of issues) {
    if (
      existsSync(join(dir, i.key, "draft.json")) ||
      (existing(i).length && !ready(i))
    )
      occupied.add(i.file);
  }
  const queue = candidates(issues, open, occupied);
  const slots = Math.max(0, cap - count(/^auto-task-/));
  const retry = queue.filter(claimed);
  const fresh = queue.filter((i) => !claimed(i));
  const available = triage(fresh, false, true).eligible;
  const selected = retry.concat(
    slots ? plan(available, slots).tasks.map((t) => t.issue) : [],
  );
  event(
    "triager",
    "completed",
    queue.length +
      " eligible · " +
      occupied.size +
      " previously handled · " +
      remaining() +
      " model requests left",
  );
  if (!selected.length) {
    event(
      "planner",
      "completed",
      queue.length ? "Autonomous task limit reached" : "No new eligible tasks",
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
    report.tasks.map((t) => t.issue.file.split("/")[4]).join(", ") +
      " · " +
      (live ? "autonomous draft queue" : "preview only"),
  );
  if (!live) return index;
  let before: ReturnType<typeof verifyCore> | undefined;
  await execute(
    report.tasks.map((t) => t.issue),
    {
      check,
      ready,
      remaining,
      hasProposal: (i) => existsSync(join(dir, i.key, "line.txt")),
      current: async () => {
        const latest = checkpoint(readShift(), Date.now());
        return (await liveIssues()).filter((i) => latest.open.has(i.key));
      },
      build(issue) {
        if (!before) {
          event("verifier", "working", "Checking clean fork baseline");
          before = verifyCore(root, join(work, "baseline"), end);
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
          buildCandidate(issue, before, end);
        } catch (e) {
          writeFileSync(join(dir, "failure-" + Date.now()), issue.key);
          event(
            "verifier",
            "stopped",
            "Candidate blocked before publication",
            issue.key,
          );
          throw e;
        }
      },
      publish(issue) {
        claim(issue);
        checkAccount();
        publish(issue, end);
      },
    },
  );
  return index;
}
function claim(i: Issue) {
  if (claimed(i)) return;
  if (count(/^auto-task-/) >= cap) throw Error("Autonomous task limit reached");
  writeFileSync(join(dir, "auto-task-" + i.key), i.file, { flag: "wx" });
}
try {
  checkAccount();
  let index = -1;
  do {
    const s = readShift();
    if (s.id !== id) throw Error("Wrong shift");
    if (s.cycles.filter((c) => c.ended).at(-1)?.index !== index)
      index = await cycle(s);
    if (
      !flags.includes("--watch") ||
      remaining() < 2 ||
      count(/^auto-task-/) >= cap ||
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
  event(
    "reporter",
    "stopped",
    "Autonomous pass paused · inspect local terminal",
  );
  throw e;
} finally {
  unlinkSync(lock);
}
