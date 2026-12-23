import { githubCLI } from "./executables.js";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPatch } from "./patch.js";
import { propose, review, type Model } from "./tirion.js";
import type { Issue } from "./triage.js";

export const repo = "AkshatG130501/debt-burndown-playground";
export const target = repo.replace("/", "_");
// This is the reviewed sample revision. Never run tests from an arbitrary target.
export const base = "ee477337b2646df769bb59538f2aa60a564438ad";
export const root = resolve("../debt-burndown-playground");
const url = "https://github.com/" + repo + ".git";
const file = "src/summary.ts";
const cleanEnv = { PATH: process.env.PATH, LANG: "C", NO_COLOR: "1" };
export function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "/usr/bin/git",
    ["-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
      encoding: "utf8",
      timeout: 45000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}

export async function verifyBase() {
  if (
    git(root, "remote", "get-url", "origin") !== url ||
    git(root, "remote", "get-url", "--push", "origin") !== url ||
    git(root, "rev-parse", "refs/heads/main") !== base ||
    git(root, "ls-remote", url, "refs/heads/main").split(/\s/)[0] !== base
  )
    throw Error("Playground main or remote changed; review the target again");
  const res = await fetch(
    "https://sonarcloud.io/api/project_analyses/search?project=" +
      target +
      "&ps=1",
    { signal: AbortSignal.timeout(15000), redirect: "error" },
  );
  if (!res.ok || (await res.json()).analyses?.[0]?.revision !== base)
    throw Error("No matching SonarQube baseline");
}

export function isolated<T>(
  repoDir: string,
  revision: string,
  work: (cwd: string) => T,
) {
  const parent = mkdtempSync(join(tmpdir(), "burndown-"));
  const cwd = join(parent, "checkout");
  try {
    git(repoDir, "worktree", "add", "--detach", cwd, revision);
    try {
      return work(cwd);
    } finally {
      git(repoDir, "worktree", "remove", "--force", cwd);
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

export function verify(cwd: string) {
  const run = (args: string[]) =>
    execFileSync(process.execPath, args, {
      cwd,
      encoding: "utf8",
      env: cleanEnv,
      timeout: 30000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  run([
    resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--noEmit",
    "--skipLibCheck",
    "--module",
    "NodeNext",
    "--target",
    "ES2022",
    "--types",
    "node",
    "--typeRoots",
    resolve("node_modules/@types"),
    file,
  ]);
  const results = run([
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-include=" + file,
    "--test-coverage-lines=100",
    "--test-coverage-branches=100",
    "--test-coverage-functions=100",
    "tests/summary.test.mjs",
  ]);
  if (!/summary\.ts\s*\|\s*100\.00/.test(results))
    throw Error("Missing coverage evidence");
  run([
    "--input-type=module",
    "-e",
    `
    import assert from 'node:assert/strict';
    import {summarize} from './src/summary.ts';
    const values=['z','Z','a10','a2','é','é','A','a','_','0','😀','\uE000',''];
    const rows=values.map(file=>({file,status:'pending',minutes:1}));
    assert.deepEqual(summarize(rows).pending,[...values].sort((a, b) => a.localeCompare(b, "en")));
  `,
  ]);
  return results;
}

// A crashed model call has unknown cost. Do not repeat it without inspection.
export function once(dir: string, name: string, generate: () => string) {
  const path = join(dir, name);
  if (existsSync(path)) return readFileSync(path, "utf8");
  writeFileSync(path + ".pending", "review before retry", {
    flag: "wx",
    mode: 0o600,
  });
  const value = generate();
  writeFileSync(path + ".pending", value, { mode: 0o600, flush: true });
  renameSync(path + ".pending", path);
  return value;
}

export function build(issue: Issue, model: Model, dir: string) {
  if (!/^[\w-]{1,80}$/.test(issue.key) || issue.file !== file)
    throw Error("Unexpected target");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const branch = "crew/" + base.slice(0, 10) + "-" + issue.key;
  const evidence = (name: string, data: string) =>
    writeFileSync(join(dir, name), data, { mode: 0o600 });
  return isolated(root, base, (cwd) => {
    const path = join(cwd, file);
    const source = readFileSync(path, "utf8");
    evidence("baseline.txt", verify(cwd));
    const proposal = once(dir, "proposal.txt", () =>
      propose(source, issue, model),
    );
    writeFileSync(path, checkPatch(source, issue, proposal));
    evidence("candidate.txt", verify(cwd));
    git(cwd, "diff", "--check");
    if (git(cwd, "status", "--porcelain") !== "M " + file)
      throw Error("Unexpected file changes");
    evidence("change.patch", git(cwd, "diff", "--", file) + "\n");
    const verdict = once(dir, "review.txt", () =>
      review(source, proposal, model),
    );
    if (verdict !== "APPROVE") throw Error("Missing approval");
    git(cwd, "add", "--", file);
    const existing = git(cwd, "branch", "--list", branch);
    if (existing) {
      if (
        git(cwd, "rev-parse", branch + "^") !== base ||
        git(cwd, "diff", "--cached", branch)
      )
        throw Error("Branch already exists with different changes");
    } else {
      git(
        cwd,
        "commit",
        "-qm",
        "Address " + issue.rule + " (" + issue.key + ")",
      );
      git(cwd, "branch", branch, "HEAD");
    }
    return {
      branch,
      sha: git(cwd, "rev-parse", branch),
      base,
      issue: issue.key,
      rule: issue.rule,
    };
  });
}

export function publish(result: ReturnType<typeof build>) {
  const { branch, sha, issue } = result;
  const gh = (...args: string[]) =>
    execFileSync(githubCLI, args, {
      cwd: root,
      encoding: "utf8",
      timeout: 45000,
    }).trim();
  if (gh("api", "user", "--jq", ".login") !== repo.split("/")[0])
    throw Error("Wrong GitHub account");
  const prior = JSON.parse(
    gh(
      "pr",
      "list",
      "--repo",
      repo,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      "url,headRefOid,state,baseRefName",
    ),
  );
  if (prior.length) {
    if (
      prior.length !== 1 ||
      prior[0].state !== "OPEN" ||
      prior[0].headRefOid !== sha ||
      prior[0].baseRefName !== "main"
    )
      throw Error("Prior PR requires human review");
    return prior[0].url;
  }
  git(root, "push", url, sha + ":refs/heads/" + branch);
  return gh(
    "pr",
    "create",
    "--repo",
    repo,
    "--base",
    "main",
    "--head",
    branch,
    "--draft",
    "--title",
    "Address " + result.rule + " in review summary",
    "--body",
    [
      "Addresses SonarQube finding " +
        issue +
        " in the TypeScript summary sample.",
      "Tirion proposed the edit. Local checks passed on the baseline and candidate, including strict TypeScript, all three tests, full line/branch/function coverage and a mixed Unicode ordering check. A separate Tirion review approved the patch.",
      "Candidate " +
        sha +
        ". Draft only. Confirm the SonarQube analysis and finding resolution before human approval. No automatic merge.",
    ].join("\n\n"),
  );
}
