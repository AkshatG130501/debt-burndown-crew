import { githubCLI } from "./executables.js";
import { evidence, parseVerdict } from "./critic.js";
import { Ledger } from "./ledger.js";
import { reconcile } from "./recovery.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  branchFor,
  cleanup,
  forkRepo,
  forkUrl,
  revision,
} from "./fork-policy.js";
import { approvedTree, dir, root, event } from "./fork-run.js";
import type { Issue } from "./triage.js";
import { git } from "./playground.js";

function api(path: string, ...flags: string[]) {
  const result = execFileSync(githubCLI, ["api", path, ...flags], {
    encoding: "utf8",
    timeout: 45000,
  });
  return JSON.parse(result);
}
const endpoint = "repos/" + forkRepo;
const local = (name: string) => readFileSync(join(dir, name), "utf8");
export function verifyReceipt(issue: Issue) {
  const result = JSON.parse(local(issue.key + "/verified.json"));
  const branch = branchFor(issue);
  const sha = git(root, "rev-parse", "refs/heads/" + branch);
  if (
    result.sha !== sha ||
    result.revision !== revision ||
    result.branch !== branch ||
    result.verdict !== "APPROVE" ||
    JSON.stringify(result.issue) !== JSON.stringify(issue) ||
    git(root, "rev-list", "--parents", "-n", "1", sha) !==
      sha + " " + revision ||
    git(root, "diff", "--name-only", revision, sha) !== issue.file ||
    git(root, "diff", "--numstat", revision, sha) !==
      (issue.members ? "4\t4\t" : "1\t1\t") + issue.file ||
    git(root, "diff", "--summary", revision, sha)
  )
    throw Error("Unexpected commit or receipt");
  const show = (id: string) =>
    execFileSync("/usr/bin/git", ["show", id + ":" + issue.file], {
      cwd: root,
      encoding: "utf8",
    });
  const before = show(revision),
    after = show(sha);
  approvedTree(issue, before, after);
  const saved = local(issue.key + "/critic.txt");
  if (saved === "APPROVE") {
    // Reconcile legacy drafts only. A legacy approval cannot authorize a new PR.
    if (result.reviewDigest) throw Error("Review evidence changed");
  } else {
    const context = result.contextDigest
      ? JSON.parse(local(issue.key + "/context.json"))
      : undefined;
    if (context && context.digest !== result.contextDigest)
      throw Error("Context evidence changed");
    const facts = evidence(issue, before, after, result, context);
    if (
      result.reviewDigest !== facts.digest ||
      parseVerdict(saved, facts) !== result.rationale
    )
      throw Error("Review evidence changed");
  }
  return {
    branch,
    sha,
    legacy: saved === "APPROVE",
    passed: result.passed,
    pending: result.pending,
    cases: result.cases ?? 33,
  };
}
export function publish(issue: Issue, ledger: Ledger, deadline = Infinity) {
  const rule = cleanup(issue);
  if (!rule) throw Error("Unsupported task");
  const title = "Use Number." + rule.symbol + " for " + rule.subject;
  const { branch, sha, passed, pending, cases, legacy } = verifyReceipt(issue);

  if (api(endpoint + "/commits/main").sha !== revision)
    throw Error("Fork main advanced");
  const prs = existing(issue);
  if (reconcile(ledger, issue, sha, prs)) return;
  if (legacy) throw Error("Legacy approval cannot publish a new PR");
  let pr = prs[0];
  if (!pr) {
    const ref = "refs/heads/" + branch;
    const remote = git(root, "ls-remote", forkUrl, ref);
    if (remote && remote.split(/\s/)[0] !== sha)
      throw Error("Remote branch collision");
    if (Date.now() >= deadline) throw Error("Publication deadline");
    if (!remote) {
      ledger.record(issue, "pushing", sha);
      git(
        root,
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        "push",
        forkUrl,
        sha + ":" + ref,
      );
    }
    if (api(endpoint + "/commits/" + branch).sha !== sha)
      throw Error("Remote head mismatch");
    ledger.record(issue, "pushed", sha);
    const body = [
      title + ". The original arguments are unchanged.",
      "SonarQube Cloud reported typescript:S7773 in " +
        issue.file +
        " on main.\n" +
        (issue.members ?? [issue])
          .map(
            (m) =>
              "- [Line " +
              m.line +
              "](https://sonarcloud.io/project/issues?id=AkshatG130501_date-fns&issues=" +
              m.key +
              ")",
          )
          .join("\n"),
      "Omega coordinated the task. Tirion proposed the edit and approved it in a separate review session.",
      "Local verification on " +
        sha +
        " matched the original main revision " +
        revision +
        ". Core Vitest results: " +
        passed +
        " passed, " +
        pending +
        " pending, zero failures. The tested modules passed strict type checks and the coverage comparison. All " +
        cases +
        " direct behavior checks matched the baseline.",
      "Draft for review in the fork only. SonarQube has not confirmed resolution on this candidate. No automatic merge.",
    ].join("\n\n");
    if (
      Date.now() >= deadline ||
      api(endpoint + "/commits/main").sha !== revision
    )
      throw Error("Deadline or base changed before draft");
    ledger.record(issue, "creating", sha);
    pr = api(
      endpoint + "/pulls",
      "--method",
      "POST",
      "-f",
      "title=" + title,
      "-f",
      "body=" + body,
      "-f",
      "base=main",
      "-f",
      "head=" + branch,
      "-F",
      "draft=true",
    );
  }
  reconcile(ledger, issue, sha, [pr]);
  event("publisher", "draft", pr.html_url, issue.key);
}

export function checkAccount() {
  if (
    api("user").login !== forkRepo.split("/")[0] ||
    api(endpoint).parent?.full_name !== "date-fns/date-fns"
  )
    throw Error("Wrong account or repository");
}
export function existing(issue: Issue) {
  const branch = branchFor(issue);
  return api(
    endpoint +
      "/pulls?state=all&head=" +
      encodeURIComponent(forkRepo.split("/")[0] + ":" + branch),
  );
}

export function recover(issue: Issue, ledger: Ledger) {
  const { sha } = verifyReceipt(issue);
  const record = reconcile(ledger, issue, sha, existing(issue));
  if (!record && !ledger.get(issue)?.sha) ledger.record(issue, "verified", sha);
  return record;
}
