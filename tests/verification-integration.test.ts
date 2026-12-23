import test, { mock } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { revision } from "../src/fork-policy.js";

const project = process.cwd(),
  temp = mkdtempSync(join(tmpdir(), "crew-verify-")),
  root = join(temp, "repo"),
  core = join(root, "pkgs/core");
const fixture = JSON.parse(readFileSync("evaluations/date-fns-v1.json", "utf8"))
  .files[2];
const modules = [
  ...["en-US", "es", "fr", "de", "it"].map(
    (l) => "src/locale/" + l + "/_lib/match/index.ts",
  ),
  "src/_lib/tp/index.ts",
  "src/parse/_lib/utils.ts",
];
const sources = new Map([
  ["package.json", '{"name":"fixture"}'],
  ["pkgs/core/package.json", '{"name":"core"}'],
  [fixture.file, fixture.source],
  [
    "pkgs/core/src/parse/test.ts",
    'import { parseNumericPattern } from "./_lib/utils.ts";',
  ],
  ["pnpm-lock.yaml", "lock"],
]);
let suites = 0,
  fail = false,
  dirty = false;
const commands: string[][] = [];
const cp = await import("node:child_process");
mock.module("node:child_process", {
  namedExports: {
    ...cp,
    execFileSync: (bin: string, args: string[], options: any = {}) => {
      if (bin === "/usr/bin/git") {
        if (args[0] === "rev-parse") return revision;
        if (args[0] === "status") return dirty ? "M package.json" : "";
        if (args[0] === "ls-files")
          return [...sources.keys()].join("\0") + "\0";
        if (args[0] === "ls-tree")
          return Buffer.from([...sources.keys()].join("\0") + "\0");
        if (args[0] === "cat-file")
          return Buffer.concat(
            options.input
              .trim()
              .split("\n")
              .map((ref: string) => {
                const code = sources.get(ref.split(":")[1])!;
                return Buffer.from(
                  `hash blob ${Buffer.byteLength(code)}\n${code}\n`,
                );
              }),
          );
        throw Error("Unexpected git call");
      }
      assert.ok(!options.env.PATH.includes("node_modules/.bin"));
      commands.push([bin, ...args]);
      if (fail)
        throw Object.assign(Error("compiler"), { stderr: "diagnostic" });
      if (bin.endsWith("vitest")) {
        suites++;
        const report = args
            .find((a) => a.startsWith("--outputFile="))!
            .slice(13),
          coverage = args
            .find((a) => a.startsWith("--coverage.reportsDirectory="))!
            .split("=")[1];
        mkdirSync(coverage, { recursive: true });
        writeFileSync(
          report,
          JSON.stringify({
            success: true,
            numFailedTests: 0,
            numPassedTests: 1,
            numPendingTests: 0,
            snapshot: { failure: false },
            testResults: [
              {
                name: join(options.cwd, "src/parse/test.ts"),
                assertionResults: [
                  { fullName: "preserves parsing", status: "passed" },
                ],
              },
            ],
          }),
        );
        writeFileSync(
          join(coverage, "coverage-summary.json"),
          JSON.stringify(
            Object.fromEntries(
              modules.map((file) => [
                join(options.cwd, file),
                Object.fromEntries(
                  ["lines", "functions", "branches", "statements"].map((k) => [
                    k,
                    { pct: 100 },
                  ]),
                ),
              ]),
            ),
          ),
        );
      }
      return args.includes("--input-type=module") ? '[["003",3]]' : "passed";
    },
  },
});
test("verifier enforces command profiles, retains diagnostics and reuses only identical baselines", async () => {
  process.chdir(temp);
  mkdirSync(core, { recursive: true });
  for (const [file, content] of sources) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  mkdirSync(join(root, "node_modules"), { recursive: true });
  writeFileSync(join(root, "node_modules/installed.js"), "first");
  try {
    const verify = await import("../src/fork-verify.js"),
      cache = await import("../src/verification-cache.js"),
      intel = await import("../src/intelligence.js");
    const information = intel.inspectRepository(root);
    assert.equal(information.info.tests.length, 1);
    assert.equal(information.info.calls.length, 4);
    assert.equal(information.info.manager, "pnpm");
    const out = join(temp, "evidence");
    mkdirSync(out);
    verify.install(root, out, Date.now() + 60000);
    assert.ok(commands[0].includes("--ignore-scripts"));
    assert.ok(commands[0].includes("--frozen-lockfile"));
    const first = cache.verifyBaseline(root, out, Date.now() + 60000);
    const second = cache.verifyBaseline(root, out, Date.now() + 60000);
    assert.deepEqual(first, second);
    assert.equal(suites, 1);
    assert.equal(first.scores.length, 28);
    assert.ok(commands.some((args) => args.includes("--strict")));
    assert.ok(commands.some((args) => args.includes("--maxWorkers=2")));
    writeFileSync(join(root, "node_modules/installed.js"), "other");
    cache.verifyBaseline(root, out, Date.now() + 60000);
    assert.equal(suites, 2);
    dirty = true;
    assert.throws(
      () => cache.baselineIdentity(root, Date.now() + 60000),
      /clean pinned/,
    );
    dirty = false;
    fail = true;
    assert.throws(
      () => verify.verifyCore(root, out, Date.now() + 60000),
      /types.log/,
    );
    assert.match(readFileSync(join(out, "types.log"), "utf8"), /diagnostic/);
    assert.throws(
      () => verify.verifyCore(root, out, Date.now() - 1),
      /deadline/,
    );
  } finally {
    process.chdir(project);
    rmSync(temp, { recursive: true, force: true });
  }
});
