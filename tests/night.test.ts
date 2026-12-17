import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retryRead } from "../src/retry.js";
import {
  defaults,
  parsePolicy,
  limitedRead,
  recordOutcome,
  type Breakers,
} from "../src/night-policy.js";
import { startShift, runCycle, monitor } from "../src/monitor.js";
import { dashboard } from "../src/morning.js";
import { checkPatch } from "../src/patch.js";

test("strict scheduling bounds and unknown config rejected", () => {
  for (const policy of [
    { interval: 0 },
    { retries: 6 },
    { minutes: 1 },
    { maxReads: 0 },
    { maxTasks: 2.5 },
    { publish: true },
  ])
    assert.throws(() => parsePolicy(policy));
  assert.deepEqual(parsePolicy({}), defaults);
});
test("transient errors back off within deadline; permanent errors never repeat", async () => {
  let time = 0,
    n = 0;
  const delays: number[] = [];
  const clock = () => time;
  const sleep = async (ms: number) => {
    time += ms;
  };
  const read = async () => {
    if (++n < 3) throw Error("HTTP 503");
    return 10;
  };
  assert.equal(
    await retryRead(read, 3, 3500, (_, ms) => delays.push(ms), clock, sleep),
    10,
  );
  assert.deepEqual(delays, [1000, 2000]);
  for (const err of ["HTTP 403", "HTTP 400", "invalid data", "HTTP 429"]) {
    await assert.rejects(
      retryRead(
        async () => {
          throw Error(err);
        },
        2,
        3500,
        () => assert.fail(),
        clock,
        sleep,
      ),
      new RegExp(err),
    );
  }
});
test("monitor enforces read-only destinations and charges failed reads before execution", async () => {
  const state = { reads: 0, retries: 0 };
  let persisted = 0;
  const get = limitedRead(
    { ...defaults, maxReads: 1, retries: 0 },
    state,
    Date.now() + 30000,
    () => {
      persisted = state.reads;
    },
    () => {},
    async () => {
      assert.equal(persisted, 1);
      return new Response("", { status: 503 });
    },
  );
  await assert.rejects(get("https://example.org"), /Unexpected/);
  await assert.rejects(
    get("https://api.github.com", { method: "POST" }),
    /Unexpected/,
  );
  await assert.rejects(get("https://api.github.com"), /503/);
  await assert.rejects(get("https://api.github.com"), /exhausted/);
});
test("failure cooldown is scoped and clears on success", () => {
  const b: Breakers = {};
  recordOutcome(b, "a", false, 0, defaults);
  recordOutcome(b, "a", false, 1, defaults);
  assert.equal(b.a.until, 5);
  assert.equal(b.b, undefined);
  recordOutcome(b, "a", true, 5, defaults);
  assert.equal(b.a, undefined);
});
test("monitor persists and resumes the same window without repeating a finished run", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "monitor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = startShift("night", defaults, Date.now() - 400 * 60000);
  const file = join(dir, "shift.json");
  writeFileSync(file, JSON.stringify(state));
  await monitor(dir, "night", defaults);
  await monitor(dir, "night", defaults);
  const final = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(final.resumes, 1);
  assert.equal(final.reads, 0);
  assert.equal(final.end, state.end);
  await assert.rejects(
    monitor(dir, "night", { ...defaults, interval: 1 }),
    /settings changed/,
  );
});
test("dashboard escapes project text, does not count repeated issues and records an unavailable PR gate", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "monitor-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = startShift("demo", defaults);
  const get: typeof fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/component_tree"))
      return Response.json({
        paging: { total: 1, pageSize: 1, pageIndex: 1 },
        components: [
          {
            path: "pkgs/core/src/helper.ts",
            measures: [{ metric: "ncloc", value: "54" }],
          },
        ],
      });
    if (u.pathname.endsWith("/pulls/1"))
      return Response.json({
        number: 1,
        base: { ref: "main" },
        head: { sha: "a".repeat(40) },
        draft: true,
      });
    if (u.pathname.endsWith("/list"))
      return Response.json({ pullRequests: [] });
    if (u.pathname.endsWith("/project_status"))
      return Response.json({ projectStatus: { status: "OK" } });
    if (u.pathname.includes("project_analyses"))
      return Response.json({
        analyses: [{ revision: "b".repeat(40), key: "123" }],
      });
    const project = u.searchParams.get("componentKeys");
    return Response.json({
      paging: {
        pageIndex: 1,
        pageSize: Number(u.searchParams.get("ps")),
        total: 1,
      },
      issues: [
        {
          key: project + "<svg>",
          project,
          component: project + ":src/a.ts",
          type: "CODE_SMELL",
          severity: "MINOR",
          rule: "typescript:S7772",
          line: 1,
          message: "builtin",
        },
      ],
    });
  };
  for (let n = 0; n < 2; n++)
    await runCycle(
      dir,
      state,
      () => {},
      () => {},
      get,
    );
  assert.deepEqual(state.cycles[1].errors, []);
  assert.equal(state.cycles[1].projects.length, 3);
  const html = dashboard(state);
  assert.ok(!html.includes("<svg>") && html.includes("&lt;svg&gt;"));
  assert.match(html, /3<\/strong>Distinct findings/);
  assert.match(html, /PR gate unavailable/);
});
test("S7772 only prefixes the approved builtin, leaving syntax and whitespace unchanged", () => {
  const issue = {
    key: "x",
    file: "src/helpers.ts",
    rule: "typescript:S7772",
    line: 1,
    severity: "MAJOR",
    effort: 2,
    kind: "CODE_SMELL",
    message: "builtin",
  };
  const source = "import { join } from 'path';\n";
  const patch = source.replace("path", "node:path");
  assert.equal(checkPatch(source, issue, patch), patch);
  for (const bad of [
    source.replace("path", "pkg"),
    "import 'path';",
    "const x=import('path');",
    source.replace("path", "./path"),
  ])
    assert.throws(() =>
      checkPatch(bad, issue, bad.replace("path", "node:path")),
    );
  assert.throws(() => checkPatch(source, issue, patch + "extra"));
});

import { triage } from "../src/triage.js";
import { inventory } from "../src/inventory.js";

test("date-fns triage preserves monorepo paths and escalates coercion changes", () => {
  const issue = {
    key: "fork",
    file: "pkgs/core/src/example/helper.ts",
    rule: "typescript:S7773",
    line: 3,
    severity: "MINOR",
    effort: 2,
    kind: "CODE_SMELL",
    message: "Prefer \x60Number.NaN\x60 over \x60NaN\x60.",
  };
  assert.deepEqual(triage([issue], false, true).eligible, [issue]);
  assert.equal(triage([issue]).eligible.length, 0);
  assert.match(
    triage([{ ...issue, message: "Prefer Number.isNaN" }], false, true)
      .skipped[0].reason,
    /coercion/,
  );
  assert.equal(
    triage([{ ...issue, file: "pkgs/core/src/example/index.ts" }], false, true)
      .eligible.length,
    0,
  );
});

test("inventory handles final partial page, restart, and revision changes", async () => {
  const get: typeof fetch = async (url) => {
    const q = new URL(String(url));
    if (q.pathname.endsWith("search"))
      return Response.json({ analyses: [{ revision: "a" }] });
    const p = Number(q.searchParams.get("p")),
      size = Number(q.searchParams.get("ps"));
    const components = ["a", "b", "c"]
      .slice((p - 1) * size, p * size)
      .map((path) => ({ path, measures: [] }));
    return Response.json({
      paging: { total: 3, pageIndex: p, pageSize: size },
      components,
    });
  };
  const first = await inventory(get, "a", [], 2);
  assert.equal(first?.files.length, 2);
  const next = await inventory(get, "a", [first!], 2);
  assert.equal(next?.files[0].path, "c");
  assert.equal(await inventory(get, "a", [first!, next!], 2), undefined);
  await assert.rejects(inventory(get, "b", [first!], 2), /changed/);
});
