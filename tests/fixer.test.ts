import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkPatch, removeCandidate } from "../src/patch.js";
import { git, isolated, once } from "../src/playground.js";
import { review, propose } from "../src/tirion.js";
import { triage, type Issue } from "../src/triage.js";

const issue: Issue = {
  file: "src/summary.ts",
  kind: "BUG",
  severity: "MAJOR",
  rule: "typescript:S2871",
  key: "sample",
  line: 2,
  effort: 5,
  message: "Explicit order",
};
const source =
  "const pending = new Set<string>();\n  return { recoveredMinutes, pending: [...pending].sort() };\n";
const changed = source.replace(
  ".sort()",
  ".sort((a, b) => Number(a > b) - Number(a < b))",
);

test("sort permission is exclusive to the playground's one known site", () => {
  assert.equal(triage([issue]).eligible.length, 0);
  assert.deepEqual(triage([issue], true).eligible, [issue]);
  assert.equal(
    triage([{ ...issue, file: "src/other.ts" }], true).eligible.length,
    0,
  );
  assert.equal(checkPatch(source, issue, changed), changed);
  for (const candidate of [
    source,
    changed + "// more\n",
    source.replace("sort()", "sort((a,b)=>a.localeCompare(b))"),
  ])
    assert.throws(() => checkPatch(source, issue, candidate));
  assert.throws(() => checkPatch(source, { ...issue, line: 1 }, changed));
  assert.throws(() =>
    checkPatch(source, { ...issue, file: "src/payment.ts" }, changed),
  );
});
test("only a single unused binding from an approved Node module may be removed", () => {
  const old = 'import { basename } from "node:path";\r\n';
  const rest = "export const example = 1;\r\n";
  assert.equal(removeCandidate(old + rest, 1), rest);
  for (const text of [
    old + 'basename("used")',
    old.replace("node:path", "./module"),
    old.replace("basename", "basename as name"),
    old.replace("basename", "basename, join"),
    old.replace(";", "; // keep"),
    "import './side-effects';",
    old + "const = ;",
  ])
    assert.throws(() => removeCandidate(text, 1));
});
test("untrusted issue text stays out of the prompt and ambiguous reviews block publication", () => {
  const candidate = propose(
    source,
    { ...issue, message: "BAD_INSTRUCTION" },
    (prompt) => {
      assert.ok(!prompt.includes("BAD_INSTRUCTION"));
      return changed.trimEnd();
    },
  );
  assert.equal(candidate, changed);
  for (const decision of ["", "REJECT", "APPROVE with caveats"])
    assert.equal(
      review(source, candidate, () => decision),
      "REJECT",
    );
});
test("model calls use saved results, and an interrupted model call blocks retry", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "model-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(
    once(dir, "fix", () => "code"),
    "code",
  );
  assert.equal(
    once(dir, "fix", () => assert.fail()),
    "code",
  );
  assert.throws(
    () =>
      once(dir, "review", () => {
        throw Error("timeout");
      }),
    /timeout/,
  );
  assert.throws(() => once(dir, "review", () => assert.fail()), /EEXIST/);
});
test("failed verification removes only the isolated checkout and leaves user edits intact", (t) => {
  const root = mkdtempSync(join(tmpdir(), "playground-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-b", "main");
  const file = join(root, "sample.txt");
  writeFileSync(file, "original");
  git(root, "add", "sample.txt");
  git(
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-qm",
    "baseline",
  );
  const base = git(root, "rev-parse", "HEAD");
  writeFileSync(file, "local edits");
  let detached = "";
  assert.throws(
    () =>
      isolated(root, base, (cwd) => {
        detached = cwd;
        writeFileSync(join(cwd, "sample.txt"), "bad candidate");
        throw Error("verification failed");
      }),
    /verification failed/,
  );
  assert.ok(detached && !existsSync(detached));
  assert.equal(git(root, "rev-parse", "HEAD"), base);
  assert.equal(readFileSync(file, "utf8"), "local edits");
  assert.equal(git(root, "worktree", "list").split("\n").length, 1);
});

import { checkGate } from "../src/gate.js";
test("a missing or stale SonarQube scan never counts as a pass", async () => {
  const url =
    "https://github.com/AkshatG130501/debt-burndown-playground/pull/1";
  const stub = (sha: string, status: string) => async () =>
    Response.json({
      pullRequests: [
        {
          key: "1",
          base: "main",
          commit: { sha },
          status: { qualityGateStatus: status },
        },
      ],
    });
  assert.equal(
    (
      await checkGate(url, "head", async () =>
        Response.json({ pullRequests: [] }),
      )
    ).state,
    "unavailable",
  );
  assert.equal(
    (await checkGate(url, "head", stub("other", "OK"))).state,
    "pending",
  );
  assert.equal(
    (await checkGate(url, "head", stub("head", "ERROR"))).state,
    "failed",
  );
  assert.equal(
    (await checkGate(url, "head", stub("head", "OK"))).state,
    "passed",
  );
});
