import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { discover } from "../src/discovery.js";
import { scout, project } from "../src/scout.js";
import { plan, triage, type Issue } from "../src/triage.js";

const sample: Issue = {
  key: "A",
  file: "src/view.ts",
  line: 3,
  rule: "typescript:S1128",
  severity: "MINOR",
  effort: 5,
  kind: "CODE_SMELL",
  message: "Unused import",
};
const row = {
  ...sample,
  component: project + ":" + sample.file,
  project,
  type: sample.kind,
  effort: "1h5min",
};
function page(issues: unknown[], total = issues.length, pageIndex = 1) {
  return Response.json({ issues, paging: { pageIndex, pageSize: 100, total } });
}

test("Scout reads every page, normalizes effort and sends no credentials", async () => {
  let count = 0;
  const issues = await scout(async (url, opts) => {
    const params = new URL(String(url)).searchParams;
    assert.equal(params.get("componentKeys"), project);
    assert.equal(params.get("p"), String(++count));
    assert.equal(params.get("branch"), "main");
    assert.equal(opts?.headers, undefined);
    return count === 1
      ? page(
          Array.from({ length: 100 }, (_, i) => ({ ...row, key: String(i) })),
          101,
        )
      : page([row], 101, 2);
  });
  assert.equal(issues.length, 101);
  assert.deepEqual(issues.at(-1), { ...sample, effort: 65 });
});
test("Scout refuses incomplete or inconsistent snapshots", async () => {
  await assert.rejects(
    scout(async () => new Response(null, { status: 429 })),
    /429/,
  );
  await assert.rejects(
    scout(async () => page([], 2)),
    /Incomplete/,
  );
  await assert.rejects(
    scout(async () => page([row, row])),
    /Duplicate/,
  );
  await assert.rejects(
    scout(async () => page([{ ...row, project: "other" }])),
    /Unexpected/,
  );
  await assert.rejects(
    scout(async () => page([{ ...row, rule: null }])),
    /Missing/,
  );
  assert.deepEqual(await scout(async () => page([])), []);
});
test("Triager never queues restricted paths, non-allowlisted rules or ambiguous data", () => {
  const blocked = [
    "src/../x.ts",
    "/src/x.ts",
    "src/.hidden/x.ts",
    "src/api/user.ts",
    "src/index.ts",
    "src/auth/x.ts",
    "src/payment.ts",
    "src/a.d.ts",
    "src/__tests__/a.ts",
    "src/a.spec.ts",
    "src/secret.ts",
    "src/config/x.ts",
    "src/generated/model.ts",
    "src/migrations/up.ts",
    "src/a.js",
    "src/security/a.ts",
    "src/a\\b.ts",
  ].map((file) => ({ ...sample, file }));
  blocked.push(
    { ...sample, kind: "VULNERABILITY" },
    { ...sample, rule: "other" },
    { ...sample, line: 0 },
  );
  const result = triage([...blocked, sample]);
  assert.deepEqual(result.eligible, [sample]);
  assert.equal(result.skipped.length, blocked.length);
  assert.ok(result.skipped.every((s) => s.reason));
});
test("Planner prioritizes severity, then effort and key, limits tasks and avoids file overlap", () => {
  const inputs = [
    sample,
    { ...sample, key: "B", severity: "MAJOR" },
    { ...sample, key: "D", file: "src/d.ts", effort: 15 },
    { ...sample, key: "C", file: "src/c.ts", effort: 15 },
  ];
  const result = plan(inputs, 2);
  assert.deepEqual(
    result.tasks.map((t) => t.id),
    ["inspect:B", "inspect:C"],
  );
  assert.deepEqual(result.deferred, ["D", "A"]);
  assert.deepEqual(plan(inputs.reverse(), 2), result);
  assert.equal(plan(inputs, 50).tasks.length, 3);
  for (const n of [0, 1.5, 51]) assert.throws(() => plan(inputs, n));
});
test("Omega resumes after a killed process without fetching the completed Scout snapshot twice", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `
    import { discover } from './src/discovery.ts';
    await discover(process.argv[1], 3, async()=>[${JSON.stringify(sample)}], stage=>{
      if(stage==="scout") process.kill(process.pid,"SIGKILL");
    });
  `,
      dir,
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  assert.equal(child.signal, "SIGKILL", child.stderr);
  const never = async (): Promise<Issue[]> => {
    throw Error("Repeated scout");
  };
  const report = await discover(dir, 3, never);
  assert.deepEqual(report.tasks, [{ id: "inspect:A", issue: sample }]);
  assert.deepEqual(await discover(dir, 3, never), report);
  await assert.rejects(discover(dir, 4, never), /settings changed/);
  const events = readFileSync(join(dir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    events.filter((e) => e.event === "started").map((e) => e.stage),
    ["scout", "triager", "planner"],
  );
});

test("A failed page never produces a successful empty report", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "crew-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(
    discover(dir, 3, async () => {
      throw Error("Unavailable");
    }),
    /Discovery failed/,
  );
  assert.throws(() => readFileSync(join(dir, "report.json")), /ENOENT/);
  const recovered = await discover(dir, 3, async () => [sample]);
  assert.equal(recovered.tasks[0].id, "inspect:A");
});
