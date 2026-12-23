import test, { mock } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { fixtureData, fixtureIntel } from "../src/realistic-evaluation.js";
import { buildBrief } from "../src/context-brief.js";
import { revision, forkRepo, forkUrl, branchFor } from "../src/fork-policy.js";
import { Ledger } from "../src/ledger.js";
const project = process.cwd(),
  temp = mkdtempSync(join(tmpdir(), "crew-build-")),
  checkout = join(temp, "checkout"),
  fixture = fixtureData().files[0];
const issue = {
  key: "build-test",
  file: fixture.file,
  line: 95,
  kind: "CODE_SMELL",
  rule: "typescript:S7773",
  severity: "MINOR",
  effort: 2,
  message: "Prefer `Number.parseInt` over `parseInt`.",
};
const brief = buildBrief(
  issue,
  fixtureIntel(issue.file, fixture.source),
  () => "",
);
const updated = fixture.source.replace(
  "parseInt(value, 10)",
  "Number.parseInt(value, 10)",
);
const result = {
  passed: 3,
  pending: 0,
  cases: 1,
  scores: [100],
  outcomes: ["passed"],
  examples: "[[1]]",
};
const sha = "b".repeat(40),
  actions: string[] = [];
let prs: any[] = [];
const reg = (name: string, exports: Record<string, unknown>) =>
  mock.module(pathToFileURL(join(project, "src", name + ".ts")).href, {
    namedExports: exports,
  });
const playground = await import("../src/playground.js");
reg("playground", {
  ...playground,
  isolated: (_r: any, _v: any, fn: any) => {
    mkdirSync(join(checkout, issue.file, ".."), { recursive: true });
    writeFileSync(join(checkout, issue.file), fixture.source);
    return fn(checkout);
  },
  git: (cwd: string, ...args: string[]) => {
    if (args[0] === "remote") return forkUrl;
    if (args[0] === "status") return cwd === checkout ? "M " + issue.file : "";
    if (args[0] === "show") return fixture.source.trimEnd();
    if (args[0] === "ls-remote")
      return args.includes("refs/heads/main")
        ? revision + " refs/heads/main"
        : "";
    if (args[0] === "rev-parse")
      return args[1] === "HEAD" || args[1]?.endsWith("^") ? revision : sha;
    if (args[0] === "rev-list") return sha + " " + revision;
    if (args.includes("--name-only")) return issue.file;
    if (args.includes("--numstat")) return "1\t1\t" + issue.file;
    if (args.includes("push")) actions.push("push");
    return "";
  },
});
const tirion = await import("../src/tirion.js");
reg("tirion", {
  ...tirion,
  tirion: (prompt: string) => {
    actions.push("model");
    assert.match(prompt, /untrusted/);
    return prompt.startsWith("Review")
      ? JSON.stringify({
          verdict: "APPROVE",
          rationale: "Preserves arguments and behavior.",
          concerns: [],
        })
      : "valueCallback: (value) => Number.parseInt(value, 10),";
  },
});
reg("context-brief", {
  buildBrief,
  contextBrief: () => brief,
  briefPrompt: (await import("../src/context-brief.js")).briefPrompt,
  validateBrief: (await import("../src/context-brief.js")).validateBrief,
});
reg("fork-verify", {
  pilot: join(temp, "runs/fork-pilot"),
  verifyCore: () => {
    actions.push("verify");
    return result;
  },
  install: () => actions.push("install"),
  compare: (a: any, b: any) => assert.deepEqual(a, b),
});
reg("verification-cache", { verifyBaseline: () => result });
const scout = await import("../src/scout.js");
reg("scout", { ...scout, scout: async () => [issue] });
reg("intelligence", {
  ...(await import("../src/intelligence.js")),
  inspectRepository: () => fixtureIntel(issue.file, fixture.source),
});
const cp = await import("node:child_process");
mock.module("node:child_process", {
  namedExports: {
    ...cp,
    execFileSync: (bin: string, args: string[]) => {
      if (bin === "/usr/bin/git" && args[0] === "show")
        return args[1].startsWith(revision) ? fixture.source : updated;
      assert.ok(bin.endsWith("/gh"), "Unexpected subprocess: " + bin);
      const path = args[1];
      if (path === "user") return JSON.stringify({ login: "AkshatG130501" });
      if (path === "repos/" + forkRepo)
        return JSON.stringify({ parent: { full_name: "date-fns/date-fns" } });
      if (path.includes("/commits/"))
        return JSON.stringify({ sha: path.endsWith("/main") ? revision : sha });
      if (path.includes("/pulls?")) return JSON.stringify(prs);
      if (path.endsWith("/pulls") && args.includes("POST")) {
        actions.push("publish");
        prs = [
          {
            number: 1,
            draft: true,
            state: "open",
            html_url: "https://github.com/" + forkRepo + "/pull/1",
            base: { repo: { full_name: forkRepo }, ref: "main", sha: revision },
            head: { repo: { full_name: forkRepo }, ref: branchFor(issue), sha },
          },
        ];
        return JSON.stringify(prs[0]);
      }
      throw Error("Unexpected GitHub command");
    },
  },
});
test("candidate is context-reviewed, verified, published once and rejects tampered receipts", async () => {
  const fetchOriginal = globalThis.fetch;
  process.chdir(temp);
  writeFileSync(
    "fork-limits.json",
    JSON.stringify({
      tasks: 2,
      modelCalls: 10,
      minutes: 15,
      failures: 2,
      spendCents: 100,
      maxCallCents: 1,
      readRetries: 0,
    }),
  );
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ analyses: [{ key: "analysis", revision }] }));
  let ledger: Ledger | undefined;
  try {
    const run = await import("../src/fork-run.js");
    mkdirSync(run.dir, { recursive: true });
    ledger = new Ledger(run.dir);
    run.ensureBase();
    assert.equal((await run.liveBacklog()).analysis, "analysis");
    const receipt = run.buildCandidate(
      issue,
      result,
      Date.now() + 600000,
      ledger,
    );
    assert.equal(receipt.contextDigest, brief.digest);
    assert.equal(ledger.calls, 2);
    assert.equal(ledger.get(issue)?.phase, "verified");
    const publish = await import("../src/fork-publish.js");
    publish.checkAccount();
    assert.equal(publish.verifyReceipt(issue).sha, sha);
    publish.publish(issue, ledger);
    assert.equal(ledger.get(issue)?.phase, "draft");
    assert.equal(actions.filter((x) => x === "publish").length, 1);
    publish.publish(issue, ledger);
    assert.equal(actions.filter((x) => x === "publish").length, 1);
    assert.equal(publish.recover(issue, ledger)?.number, 1);
    const path = join(run.dir, issue.key, "context.json");
    writeFileSync(path, JSON.stringify({ ...brief, invariants: [] }));
    assert.throws(
      () => publish.verifyReceipt(issue),
      /Context evidence changed/,
    );
    writeFileSync(path, JSON.stringify(brief));
    await run.run(ledger);
    assert.equal(actions.filter((x) => x === "model").length, 2);
  } finally {
    ledger?.close();
    globalThis.fetch = fetchOriginal;
    process.chdir(project);
    rmSync(temp, { recursive: true, force: true });
  }
});
