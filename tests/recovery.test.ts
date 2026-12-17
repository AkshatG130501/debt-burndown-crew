import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.js";
import { reconcile } from "../src/recovery.js";
import {
  branchFor,
  forkRepo,
  revision,
  parseLimits,
  cleanup,
  verifyReplacement,
} from "../src/fork-policy.js";
const issue = {
  key: "de-test",
  kind: "CODE_SMELL",
  rule: "typescript:S7773",
  file: "pkgs/core/src/locale/de/_lib/match/index.ts",
  severity: "MINOR",
  line: 97,
  effort: 2,
  message: "Prefer `Number.parseInt` over `parseInt`.",
};
const sha = "a".repeat(40);
const repo = { full_name: forkRepo };
const pr = {
  number: 7,
  draft: true,
  state: "open",
  base: { repo, ref: "main", sha: revision },
  head: { repo, ref: branchFor(issue), sha },
};
const limits = parseLimits({ modelCalls: 5, maxCallCents: 8, spendCents: 16 });
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "crew-test-"));
  mkdirSync(join(dir, issue.key));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
for (const stage of ["building", "creating"]) {
  test(
    "SIGKILL during " + stage + " releases ownership and preserves intent",
    (t) => {
      const dir = fixture(t);
      const child = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "-e",
          `
 import {Ledger} from "./src/ledger.ts";
 const db=new Ledger(${JSON.stringify(dir)});
 const issue=${JSON.stringify(issue)};
 db.claim(issue,2);
 db.record(issue,"building");
 db.reserve(${JSON.stringify(limits)});
 if("${stage}"==="creating"){
   db.record(issue,"verified","${sha}");
   db.record(issue,"creating","${sha}");
 }
 process.kill(process.pid,"SIGKILL");
 `,
        ],
        { timeout: 10000 },
      );
      assert.equal(child.signal, "SIGKILL", String(child.stderr));
      const db = new Ledger(dir);
      try {
        assert.equal(db.get(issue)?.phase, stage);
        assert.equal(db.remaining(limits), 1);
        assert.equal(db.claims, 1);
        assert.throws(() => new Ledger(dir), /active/);
        if (stage === "creating") {
          assert.throws(() => reconcile(db, issue, sha, []), /Unconfirmed/);
          assert.equal(reconcile(db, issue, sha, [pr])?.number, 7);
          const receipt = join(dir, issue.key, "draft.json");
          assert.equal(JSON.parse(readFileSync(receipt, "utf8")).sha, sha);
          rmSync(receipt);
          assert.throws(() => reconcile(db, issue, sha, []), /Unconfirmed/);
          assert.equal(reconcile(db, issue, sha, [pr])?.number, 7);
          assert.equal(db.get(issue)?.phase, "draft");
          assert.equal(db.calls, 1);
        } else {
          db.record(issue, "building");
          assert.equal(db.get(issue)?.attempts, 2);
          db.claim(issue, 2);
          assert.equal(db.claims, 1);
        }
      } finally {
        db.close();
      }
    },
  );
}
test("foreign, closed, changed, duplicate or promoted PRs block reconciliation", (t) => {
  const db = new Ledger(fixture(t));
  try {
    for (const change of [
      { state: "closed" },
      { draft: false },
      { head: { ...pr.head, sha: revision } },
      { base: { ...pr.base, repo: { full_name: "date-fns/date-fns" } } },
      { head: { ...pr.head, ref: "main" } },
    ]) {
      assert.throws(() => reconcile(db, issue, sha, [{ ...pr, ...change }]));
    }
    assert.throws(() => reconcile(db, issue, sha, [pr, pr]));
    assert.equal(db.get(issue), undefined);
  } finally {
    db.close();
  }
});
test("legacy calls and claims survive marker loss, zero or insufficient funds block spending", (t) => {
  const dir = fixture(t);
  writeFileSync(join(dir, "request-1"), "old");
  writeFileSync(join(dir, "auto-task-" + issue.key), issue.file);
  let db = new Ledger(dir);
  assert.equal(db.remaining(limits), 1);
  db.reserve(limits);
  db.close();
  rmSync(join(dir, "request-1"));
  db = new Ledger(dir);
  try {
    assert.equal(db.calls, 2);
    assert.throws(() => db.reserve(limits));
    assert.throws(() => db.reserve(parseLimits({})));
    assert.throws(() => db.claim({ ...issue, key: "another" }, 1));
    assert.throws(() => parseLimits({ spendCents: -1 }));
    assert.throws(() => parseLimits({ readRetries: 4 }));
  } finally {
    db.close();
  }
});

test("invalid-date cleanup permits only the exact private NaN argument", () => {
  const candidate = {
    ...issue,
    file: "pkgs/core/src/_lib/tp/index.ts",
    line: 52,
    message: "Prefer `Number.NaN` over `NaN`.",
  };
  const line = "return constructFrom(options?.in || date, NaN);";
  const proposed = line.replace("NaN", "Number.NaN");
  const source = "\n".repeat(51) + "  " + line + "\n";
  assert.equal(
    verifyReplacement(candidate, source, proposed),
    source.replace("NaN", "Number.NaN"),
  );
  for (const change of [
    { file: "pkgs/core/src/_lib/other/index.ts" },
    { line: 53 },
    { rule: "typescript:S8786" },
    { message: issue.message },
  ]) {
    assert.equal(cleanup({ ...candidate, ...change }), undefined);
  }
  assert.throws(() =>
    verifyReplacement(candidate, source, proposed.replace("||", "??")),
  );
  assert.throws(() =>
    verifyReplacement(candidate, source.replace("NaN", "value"), proposed),
  );
});
