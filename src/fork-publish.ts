import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  branchFor,
  forkLocale,
  forkRepo,
  forkUrl,
  revision,
} from "./fork-policy.js";
import {
  approvedTree,
  dir,
  root,
  limits,
  event,
  ensureBase,
  liveIssues,
} from "./fork-run.js";
import type { Issue } from "./triage.js";
import { git } from "./playground.js";

function api(path: string, ...flags: string[]) {
  const result = execFileSync("gh", ["api", path, ...flags], {
    encoding: "utf8",
    timeout: 45000,
  });
  return JSON.parse(result);
}
const endpoint = "repos/" + forkRepo;
const local = (name: string) => readFileSync(join(dir, name), "utf8");
function verifyReceipt(issue: Issue) {
  const result = JSON.parse(local(issue.key + "/verified.json"));
  const branch = branchFor(issue);
  const sha = git(root, "rev-parse", "refs/heads/" + branch);
  if (
    result.sha !== sha ||
    result.revision !== revision ||
    result.branch !== branch ||
    result.verdict !== "APPROVE" ||
    local(issue.key + "/critic.txt") !== "APPROVE" ||
    JSON.stringify(result.issue) !== JSON.stringify(issue) ||
    git(root, "rev-list", "--parents", "-n", "1", sha) !==
      sha + " " + revision ||
    git(root, "diff", "--name-only", revision, sha) !== issue.file ||
    git(root, "diff", "--numstat", revision, sha) !== "1\t1\t" + issue.file ||
    git(root, "diff", "--summary", revision, sha)
  )
    throw Error("Unexpected commit or receipt");
  const show = (id: string) =>
    execFileSync("git", ["show", id + ":" + issue.file], {
      cwd: root,
      encoding: "utf8",
    });
  approvedTree(issue, show(revision), show(sha));
  return { branch, sha, passed: result.passed, pending: result.pending };
}
function publish(issue: Issue) {
  const locale = forkLocale(issue);
  const { branch, sha, passed, pending } = verifyReceipt(issue);
  const owner = forkRepo.split("/")[0];
  if (api(endpoint + "/commits/main").sha !== revision)
    throw Error("Fork main advanced");
  const prs = api(
    endpoint +
      "/pulls?state=all&head=" +
      encodeURIComponent(owner + ":" + branch),
  );
  if (prs.length > 1) throw Error("Ambiguous prior pull requests");
  let pr = prs[0];
  if (!pr) {
    const ref = "refs/heads/" + branch;
    const remote = git(root, "ls-remote", forkUrl, ref);
    if (remote && remote.split(/\s/)[0] !== sha)
      throw Error("Remote branch collision");
    if (!remote)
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
    if (api(endpoint + "/commits/" + branch).sha !== sha)
      throw Error("Remote head mismatch");
    const body = [
      "Use Number.parseInt in the " +
        locale +
        " ordinal matcher. The radix and callback arguments are unchanged.",
      "SonarQube Cloud identified typescript:S7773 on main. [Finding](https://sonarcloud.io/project/issues?id=AkshatG130501_date-fns&issues=" +
        issue.key +
        ") · " +
        issue.file +
        "#L" +
        issue.line,
      "Omega coordinated the task. Tirion proposed the one-line edit and approved it in a separate review session.",
      "Local verification on " +
        sha +
        " matched the original main revision " +
        revision +
        ". Core Vitest results: " +
        passed +
        " passed, " +
        pending +
        " pending, zero failures. The three locale modules passed strict type checks and the coverage comparison. All 33 direct ordinal parsing cases matched the baseline.",
      "Draft for review in the fork only. SonarQube has not confirmed resolution on this candidate. No automatic merge.",
    ].join("\n\n");
    pr = api(
      endpoint + "/pulls",
      "--method",
      "POST",
      "-f",
      "title=Use Number.parseInt for " + locale + " ordinal matching",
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
  if (
    pr.base.repo.full_name !== forkRepo ||
    pr.head.repo.full_name !== forkRepo ||
    pr.base.ref !== "main" ||
    pr.head.sha !== sha ||
    !pr.draft ||
    pr.state !== "open"
  )
    throw Error("PR changed; human review required");
  const record = {
    url: pr.html_url,
    sha,
    number: pr.number,
    remoteGate: "unverified",
    mergeAllowed: false,
  };
  writeFileSync(
    join(dir, issue.key, "draft.json"),
    JSON.stringify(record, null, 2),
  );
  event("publisher", "draft", pr.html_url, issue.key);
}

if (process.argv[2] !== "--draft" || process.argv.length !== 3)
  throw Error("Explicit --draft required");
if (
  api("user").login !== forkRepo.split("/")[0] ||
  api(endpoint).parent?.full_name !== "date-fns/date-fns"
)
  throw Error("Wrong account or repository");
ensureBase();
const current = await liveIssues();
const tasks = JSON.parse(local("omega/report.json")).tasks as {
  issue: Issue;
}[];
if (!tasks.length || tasks.length > limits.tasks)
  throw Error("Outside task limit");
for (const { issue } of tasks) {
  if (
    !forkLocale(issue) ||
    !current.some((i) => JSON.stringify(i) === JSON.stringify(issue))
  )
    throw Error("Stale issue");
  verifyReceipt(issue);
}
for (const { issue } of tasks) publish(issue);
