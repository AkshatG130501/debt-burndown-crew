import {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { scout, fork } from "./scout.js";
import { discover } from "./discovery.js";
import { git, isolated, once } from "./playground.js";
import { tirion, review } from "./tirion.js";
import {
  forkLocale,
  verifyReplacement,
  branchFor,
  revision,
  forkUrl,
  parseLimits,
} from "./fork-policy.js";
import { compare, install, pilot, verifyCore } from "./fork-verify.js";
import type { Issue } from "./triage.js";

export const root = resolve("../date-fns");
export const dir = join(pilot, revision);
export const limits = parseLimits(
  JSON.parse(readFileSync("fork-limits.json", "utf8")),
);
export function event(
  agent: string,
  status: string,
  message: string,
  issueId?: string,
) {
  appendFileSync(
    join(dir, "activity.jsonl"),
    JSON.stringify({
      timestamp: new Date().toISOString(),
      runId: revision,
      agent,
      status,
      issueId,
      message,
    }) + "\n",
    { mode: 0o600 },
  );
  console.log(agent, status, message);
}
export function ensureBase() {
  if (
    git(root, "remote", "get-url", "origin") !== forkUrl ||
    git(root, "remote", "get-url", "--push", "origin") !== forkUrl ||
    git(root, "rev-parse", "HEAD") !== revision ||
    git(root, "status", "--porcelain") ||
    git(root, "ls-remote", forkUrl, "refs/heads/main").split(/\s/)[0] !==
      revision
  )
    throw Error("Fork base, remote or clean checkout required");
}
export async function liveIssues() {
  const url =
    "https://sonarcloud.io/api/project_analyses/search?project=" +
    fork +
    "&branch=main&ps=1";
  async function head() {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!r.ok) throw Error("Could not verify fork analysis");
    const a = (await r.json()).analyses?.[0];
    if (!a?.key || a.revision !== revision)
      throw Error("Stale SonarQube baseline");
    return a.key;
  }
  const analysis = await head();
  const issues = (await scout(fetch, fork)).filter((i) => forkLocale(i));
  if (analysis !== (await head())) throw Error("Analysis changed");
  return issues;
}

export function approvedTree(issue: Issue, source: string, newSource: string) {
  const replacement = newSource.split("\n")[issue.line - 1]?.trim();
  if (
    !replacement ||
    verifyReplacement(issue, source, replacement) !== newSource
  )
    throw Error("Candidate contains additional edits");
}
function reserve(deadline: number, prompt: string) {
  if (Date.now() + 120000 > deadline)
    throw Error("Insufficient time for model call");
  for (let i = 1; i <= limits.modelCalls; i++) {
    const marker = join(dir, "request-" + i);
    if (existsSync(marker)) continue;
    writeFileSync(marker, new Date().toISOString(), { flag: "wx" });
    return tirion(prompt);
  }
  throw Error("Model request budget exhausted");
}

export function buildCandidate(
  issue: Issue,
  before: ReturnType<typeof verifyCore>,
  end: number,
) {
  const branch = branchFor(issue);
  const path = join(dir, issue.key);
  mkdirSync(path, { recursive: true });
  const log = (agent: string, status: string, message: string) =>
    event(agent, status, message, issue.key);
  const model = (prompt: string) => reserve(end, prompt);
  return isolated(root, revision, (cwd) => {
    const file = join(cwd, issue.file);
    const source = readFileSync(file, "utf8");
    if (
      source !== git(root, "show", revision + ":" + issue.file) + "\n" &&
      source !== git(root, "show", revision + ":" + issue.file)
    )
      throw Error("Unexpected file content");
    log("fixer", "working", issue.file);
    const line = source.split("\n")[issue.line - 1].trim();
    const replacement = once(path, "line.txt", () =>
      model(
        "Fix TypeScript S7773 in this one line by using Number.parseInt instead of global parseInt. Preserve arguments, punctuation and formatting. Return exactly the one trimmed source line, no markdown or prose.\n" +
          line,
      ),
    );
    const updated = verifyReplacement(issue, source, replacement);
    writeFileSync(file, updated);
    log(
      "verifier",
      "working",
      "Install frozen dependencies with scripts disabled and run core checks",
    );
    install(cwd, path, end);
    const after = verifyCore(cwd, path, end);
    compare(before, after);
    git(cwd, "diff", "--check");
    if (git(cwd, "status", "--porcelain") !== "M " + issue.file)
      throw Error("Unexpected worktree edit");
    approvedTree(issue, source, readFileSync(file, "utf8"));
    log(
      "verifier",
      "passed",
      after.passed +
        " passed; " +
        after.pending +
        " pending; coverage preserved; " +
        after.cases +
        " matching cases",
    );
    log("critic", "working", "Separate Tirion review");
    const verdict = once(path, "critic.txt", () =>
      review(source, updated, model),
    );
    if (verdict !== "APPROVE") throw Error("Review rejected");
    if (Date.now() >= end) throw Error("Deadline exceeded");
    git(cwd, "add", "--", issue.file);
    if (git(cwd, "branch", "--list", branch)) {
      if (
        git(cwd, "rev-parse", branch + "^") !== revision ||
        git(cwd, "diff", "--cached", branch)
      )
        throw Error("Branch collision");
    } else {
      git(
        cwd,
        "commit",
        "-qm",
        "Use Number.parseInt in " + forkLocale(issue) + " ordinal matching",
      );
      git(cwd, "branch", branch, "HEAD");
    }
    const sha = git(cwd, "rev-parse", branch);
    const result = {
      issue,
      branch,
      sha,
      revision,
      passed: after.passed,
      pending: after.pending,
      scores: after.scores,
      cases: after.cases,
      verdict,
    };
    writeFileSync(join(path, "verified.json"), JSON.stringify(result, null, 2));
    log("critic", "approved", branch + " " + sha);
    return result;
  });
}

export async function run() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const end = Date.now() + limits.minutes * 60000;
  ensureBase();
  event("scout", "working", "Verify current fork findings");
  const issues = await liveIssues();
  if (!issues.length) throw Error("No eligible issues");
  event(
    "triager",
    "completed",
    issues.length + " matching private locale helpers",
  );
  const before = verifyCore(root, join(dir, "baseline"), end);
  ensureBase();
  event(
    "verifier",
    "passed",
    "Baseline " + before.passed + " passing / " + before.pending + " pending",
  );
  const report = await discover(
    join(dir, "omega"),
    limits.tasks,
    async () => issues,
    undefined,
    fork,
    async (report) => {
      event("planner", "completed", report.tasks.length + " isolated tasks");
      for (const { issue } of report.tasks) {
        if (
          Date.now() >= end ||
          readdirSync(dir).filter((f) => f.startsWith("failure-")).length >=
            limits.failures
        )
          throw Error("Pilot paused at failure or time limit");
        if (!issues.some((i) => JSON.stringify(i) === JSON.stringify(issue)))
          throw Error("Stale task");
        const receipt = join(dir, issue.key, "verified.json");
        if (existsSync(receipt)) continue;
        try {
          buildCandidate(issue, before, end);
        } catch (e) {
          writeFileSync(join(dir, "failure-" + Date.now()), issue.key);
          event(
            "verifier",
            "stopped",
            "No publication. Check local diagnostics for " + issue.key,
            issue.key,
          );
          throw e;
        }
      }
    },
  );
  event(
    "reporter",
    "completed",
    report.tasks.length + " local candidates. Draft publication is separate.",
  );
}
