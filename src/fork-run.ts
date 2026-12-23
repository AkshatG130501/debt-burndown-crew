import { contextBrief, briefPrompt } from "./context-brief.js";
import { verifyBaseline } from "./verification-cache.js";
import { batchLines, groupFindings } from "./batch.js";
import { inspectRepository } from "./intelligence.js";
import { Ledger, atomicJSON } from "./ledger.js";
import { retryRead } from "./retry.js";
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
import { evidence, parseVerdict, requestVerdict } from "./critic.js";
import { tirion } from "./tirion.js";
import {
  assertApprovedPatch,
  cleanup,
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
export async function liveBacklog(deadline = Date.now() + 120000) {
  const request: typeof fetch = (url, options) =>
    retryRead(
      async () => {
        const response = await fetch(url, {
          ...options,
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(15000, deadline - Date.now())),
          ),
        });
        if (!response.ok) throw Error("HTTP " + response.status);
        return response;
      },
      limits.readRetries,
      deadline,
      (attempt, delay) =>
        event(
          "scout",
          "retry",
          "Sonar read retry " + attempt + " in " + delay + " ms",
        ),
    );
  const url =
    "https://sonarcloud.io/api/project_analyses/search?project=" +
    fork +
    "&branch=main&ps=1";
  async function head() {
    const r = await request(url, {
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
  const issues = await scout(request, fork);
  if (analysis !== (await head())) throw Error("Analysis changed");
  const intel = inspectRepository(root);
  return { issues: groupFindings(issues, intel), analysis, intel };
}
export async function liveIssues(deadline?: number) {
  return (await liveBacklog(deadline)).issues.filter((i) => cleanup(i));
}

export function proposalLines(issue: Issue, source: string) {
  const lines = source.split("\n");
  return (issue.members ?? [issue])
    .map((i) => lines[i.line - 1]?.trim())
    .join("\n");
}
export function approvedTree(issue: Issue, source: string, newSource: string) {
  assertApprovedPatch(issue, source, newSource);
}
function reserve(deadline: number, prompt: string, ledger: Ledger) {
  if (Date.now() + 120000 > deadline)
    throw Error("Insufficient time for model call");
  ledger.reserve(limits);
  return tirion(prompt, (line) =>
    appendFileSync(join(pilot, "usage.log"), line + "\n", { mode: 0o600 }),
  );
}

export function buildCandidate(
  issue: Issue,
  before: ReturnType<typeof verifyCore>,
  end: number,
  ledger: Ledger,
  boundary: () => void = () => {},
) {
  const rule = cleanup(issue);
  if (!rule) throw Error("Unsupported task");
  ledger.record(issue, "building");
  const branch = branchFor(issue);
  const path = join(dir, issue.key);
  mkdirSync(path, { recursive: true });
  const log = (agent: string, status: string, message: string) =>
    event(agent, status, message, issue.key);
  const model = (prompt: string) => reserve(end, prompt, ledger);
  const brief = contextBrief(root, issue);
  atomicJSON(join(path, "context.json"), brief);
  log(
    "intelligence",
    "completed",
    `${brief.callerCount} importing modules · ${brief.testCount} linked tests · context ${brief.digest.slice(0, 12)}`,
  );
  return isolated(root, revision, (cwd) => {
    const file = join(cwd, issue.file);
    const source = readFileSync(file, "utf8");
    if (
      source !== git(root, "show", revision + ":" + issue.file) + "\n" &&
      source !== git(root, "show", revision + ":" + issue.file)
    )
      throw Error("Unexpected file content");
    boundary();
    log("fixer", "working", issue.file);
    const line = proposalLines(issue, source);
    if (issue.members) batchLines(issue, source);
    const replacement = once(path, "line.txt", () =>
      model(
        briefPrompt(brief) +
          (issue.members
            ? "Qualify each global parseInt with Number.parseInt. Preserve all arguments and punctuation. Return exactly the four trimmed source lines in order, separated by newlines, without markdown or commentary.\n" +
              line
            : "Fix TypeScript S7773 in this one line by using Number." +
              rule.symbol +
              " instead of global " +
              rule.symbol +
              ". Preserve arguments, punctuation and formatting. Return exactly the one trimmed source line, no markdown or prose.\n" +
              line),
      ),
    );
    const updated = verifyReplacement(issue, source, replacement);
    writeFileSync(file, updated);
    boundary();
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
    boundary();
    log("critic", "working", "Separate Tirion review");
    const facts = evidence(issue, source, updated, after, brief);
    const saved = once(path, "critic.txt", () => requestVerdict(facts, model));
    const rationale = parseVerdict(saved, facts);
    const verdict = "APPROVE";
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
        "Use Number." + rule.symbol + " for " + rule.subject,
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
      rationale,
      reviewDigest: facts.digest,
      contextDigest: brief.digest,
    };
    atomicJSON(join(path, "verified.json"), result);
    ledger.record(issue, "verified", sha);
    log("critic", "approved", branch + " " + sha);
    return result;
  });
}

export async function run(ledger: Ledger) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const end = Date.now() + limits.minutes * 60000;
  ensureBase();
  event("scout", "working", "Verify current fork findings");
  const issues = await liveIssues();
  if (!issues.length) throw Error("No eligible issues");
  event("triager", "completed", issues.length + " matching private helpers");
  const before = verifyBaseline(root, join(dir, "baseline"), end, (message) =>
    event("verifier", "cache", message),
  );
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
          buildCandidate(issue, before, end, ledger);
        } catch (e) {
          if (ledger.get(issue)?.phase === "building")
            ledger.record(issue, "failed");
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
