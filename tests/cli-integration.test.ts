import test, { mock } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { revision, assertApprovedPatch } from "../src/fork-policy.js";
import { fixtureData, fixtureIntel } from "../src/realistic-evaluation.js";
import { batchOf } from "../src/batch.js";
import { fork } from "../src/scout.js";
const project = process.cwd(),
  temp = mkdtempSync(join(tmpdir(), "crew-cli-")),
  dir = join(temp, "runs/fork-pilot", revision),
  root = join(temp, "checkout");
const data = fixtureData(),
  policy = JSON.parse(readFileSync("shift.json", "utf8"));
const single = {
  key: "cli-issue",
  file: data.files[0].file,
  line: 95,
  kind: "CODE_SMELL",
  rule: "typescript:S7773",
  severity: "MINOR",
  effort: 2,
  message: "Prefer `Number.parseInt` over `parseInt`.",
};
const batch = batchOf(
  [35, 59, 60, 61].map((line) => ({
    ...single,
    key: "batch-" + line,
    file: data.files[2].file,
    line,
  })),
)!;
let issues = [single];
const actions: string[] = [];
const verified = {
  passed: 3,
  pending: 0,
  cases: 2,
  scores: [100, 100, 100, 100],
  outcomes: ["case|passed"],
  examples: "[[1],[2]]",
};
const intel = fixtureIntel(batch.file, data.files[2].source);
intel.info.tests = ["pkgs/core/src/parse/test.ts"];
const register = (name: string, exports: Record<string, unknown>) =>
  mock.module(pathToFileURL(join(project, "src", name + ".ts")).href, {
    namedExports: exports,
  });
register("fork-run", {
  dir,
  root,
  limits: {
    tasks: 2,
    modelCalls: 10,
    minutes: 15,
    failures: 2,
    spendCents: 100,
    maxCallCents: 1,
    readRetries: 0,
  },
  ensureBase: () => actions.push("base"),
  event: (...args: any[]) => actions.push(args[0] + ":" + args[1]),
  liveIssues: async () => issues,
  liveBacklog: async () => ({ issues, analysis: "a", intel }),
  approvedTree: assertApprovedPatch,
  buildCandidate: (i: any, b: any, _end: any, ledger: any, boundary: any) => {
    assert.equal(b.passed, 3);
    boundary?.();
    actions.push("build");
    mkdirSync(join(dir, i.key), { recursive: true });
    writeFileSync(
      join(dir, i.key, "verified.json"),
      JSON.stringify({ issue: i }),
    );
    ledger.record(i, "verified", "abc");
  },
  run: async () => actions.push("manual-run"),
});
register("fork-publish", {
  checkAccount: () => actions.push("account"),
  existing: () => [],
  recover: () => undefined,
  verifyReceipt: () => actions.push("receipt"),
  publish: () => actions.push("publish"),
});
register("fork-verify", {
  pilot: join(temp, "runs/fork-pilot"),
  verifyCore: () => verified,
  install: () => actions.push("install"),
  compare: (a: any, b: any) => assert.deepEqual(a, b),
});
register("verification-cache", {
  verifyBaseline: () => {
    actions.push("baseline");
    return verified;
  },
});
register("intelligence", { inspectRepository: () => intel });
register("playground", {
  isolated: (_root: any, _rev: any, fn: any) => {
    mkdirSync(join(root, batch.file, ".."), { recursive: true });
    writeFileSync(join(root, batch.file), data.files[2].source);
    return fn(root);
  },
  git: (_cwd: any, ...args: string[]) =>
    args[0] === "status"
      ? "M " + batch.file
      : args.includes("--numstat")
        ? "4\t4\t" + batch.file
        : "",
});
register("discovery", {
  discover: async (
    path: string,
    _cap: any,
    load: any,
    _d: any,
    _target: any,
    callback: any,
  ) => {
    const report = {
      tasks: (load ? await load() : issues).map((issue: any) => ({ issue })),
    };
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "report.json"), JSON.stringify(report));
    await callback?.(report);
    return report;
  },
});
register("monitor", { monitor: async () => actions.push("monitor") });
let sequence = 0;
const cli = async (name: string, args: string[] = []) => {
  process.argv = [process.execPath, "cli", ...args];
  await import(
    pathToFileURL(join(project, "src", name + ".ts")).href +
      "?case=" +
      sequence++
  );
};
test("CLI commands preserve planning, verification, publication and recovery boundaries", async () => {
  const previous = process.argv;
  process.chdir(temp);
  mkdirSync(dir, { recursive: true });
  try {
    const now = Date.now();
    const shift = {
      id: "cli",
      end: now + 600000,
      status: "running",
      policy: { interval: 10 },
      cycles: [
        {
          index: 0,
          ended: new Date(now).toISOString(),
          errors: [],
          projects: [{ key: fork, revision, open: [single.key] }],
        },
      ],
    };
    mkdirSync("runs/night-cli", { recursive: true });
    writeFileSync("runs/night-cli/shift.json", JSON.stringify(shift));
    await cli("auto-cli", ["cli"]);
    assert.ok(!actions.includes("build"));
    assert.ok(!actions.includes("publish"));
    const plan = JSON.parse(readFileSync(join(dir, "decisions.json"), "utf8"));
    assert.equal(plan.rows[0].status, "selected");
    await cli("auto-cli", ["cli", "--draft"]);
    assert.ok(actions.indexOf("baseline") < actions.indexOf("build"));
    assert.ok(actions.indexOf("build") < actions.indexOf("publish"));
    assert.ok(!existsSync(join(dir, "worker.pid")));
    mkdirSync(join(dir, "omega"), { recursive: true });
    writeFileSync(
      join(dir, "omega/report.json"),
      JSON.stringify({ tasks: [{ issue: single }] }),
    );
    await cli("fork-publish-cli", ["--draft"]);
    assert.ok(actions.includes("receipt"));
    await cli("recover-cli");
    await cli("fork-cli");
    assert.ok(actions.includes("manual-run"));
    await cli("intel-cli");
    assert.equal(
      JSON.parse(
        readFileSync(join(dir, "intelligence/repository.json"), "utf8"),
      ).passed,
      3,
    );
    issues = [batch];
    await cli("batch-cli");
    assert.equal(
      JSON.parse(readFileSync(join(dir, "intelligence/batch.json"), "utf8"))
        .issue.members.length,
      4,
    );
    await cli("cli", ["preview", "1"]);
    assert.ok(existsSync("runs/preview/report.json"));
    writeFileSync("shift.json", JSON.stringify(policy));
    await cli("night", ["local"]);
    assert.ok(actions.includes("monitor"));
    assert.ok(!existsSync("runs/night-local/owner.pid"));
    for (const [name, args] of [
      ["auto-cli", ["../../bad"]],
      ["fork-publish-cli", []],
      ["night", ["bad", "../secret.json"]],
      ["cli", ["../bad"]],
    ] as [string, string[]][])
      await assert.rejects(cli(name, args));
    execFileSync("/usr/bin/git", ["init", "-q"]);
    writeFileSync("fixture.txt", "fixture");
    execFileSync("/usr/bin/git", ["add", "fixture.txt"]);
    execFileSync("/usr/bin/git", [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "fixture",
    ]);
    await cli("eval-cli");
    const evaluation = JSON.parse(
      readFileSync(join(dir, "intelligence/evaluation.json"), "utf8"),
    );
    assert.equal(evaluation.passed, 29);
    assert.equal(evaluation.changed.length, 0);
    await cli("fixture-eval-cli");
  } finally {
    process.chdir(project);
    process.argv = previous;
    rmSync(temp, { recursive: true, force: true });
  }
});
