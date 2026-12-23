import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { Script } from "node:vm";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { realisticEvaluation } from "../src/realistic-evaluation.js";
const tick = () => new Promise((r) => setTimeout(r, 15));
test("dashboard renders evidence, filters decisions and handles worker and network failures", async () => {
  const dom = new JSDOM(readFileSync("dashboard/index.html", "utf8"), {
    url: "http://127.0.0.1:4173",
    runScripts: "outside-only",
  });
  const w = dom.window as any,
    doc = w.document;
  w.scrollTo = () => {};
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.AbortSignal = AbortSignal;
  const now = Date.now(),
    stamp = new Date(now).toISOString();
  const rows = Array.from({ length: 15 }, (_, n) => ({
    key: "issue" + n,
    file: "src/helper.ts",
    line: n + 1,
    status: n % 2 ? "review" : "selected",
    reason: "Scope checked",
    message: "Qualify parsing",
    severity: "MINOR",
    rule: "S7773",
    effort: 2,
    draft: n === 0 ? 1 : undefined,
  }));
  const plan = {
    analysis: "a",
    revision: "abc",
    mode: "worker",
    cycle: 1,
    rows,
    counts: { selected: 8, review: 7 },
  };
  const realistic = realisticEvaluation();
  let state: any = {
    repo: "AkshatG130501/date-fns",
    calls: 2,
    limit: 10,
    shift: {
      id: "demo",
      status: "waiting",
      start: now - 10000,
      end: now + 10000,
      next: now + 5000,
      interval: 10,
      files: 2,
      total: 10,
      completed: 1,
      reads: 3,
      limit: 10,
      projects: [{ key: "a_date-fns", open: 15, gate: "OK" }],
    },
    events: [
      {
        agent: "verifier",
        status: "passed",
        timestamp: stamp,
        message: "verified",
        issueId: "issue0",
      },
      {
        agent: "monitor",
        status: "working",
        timestamp: stamp,
        message: "poll",
      },
      {
        agent: "critic",
        status: "stopped",
        timestamp: stamp,
        message: "review",
      },
    ],
    drafts: [
      {
        key: "issue0",
        number: 1,
        locale: "de",
        subject: "German ordinal",
        sha: "abcdef",
        file: "src/helper.ts",
        line: 1,
        symbol: "parseInt",
        rule: "S7773",
        passed: 3,
        pending: 0,
        cases: 2,
        rationale: "Preserves radix",
        diff: { before: "parseInt(v)", after: "Number.parseInt(v)" },
      },
    ],
    worker: {
      paused: false,
      status: "Running",
      reserved: 1,
      tasks: [{ key: "failed", phase: "failed", attempts: 1, managed: true }],
      history: [{ key: "issue0", phase: "verified", at: stamp }],
    },
    usage: { reported: 2, input: 10, output: 5, cents: 2 },
    limits: { spendCents: 10, maxCallCents: 1 },
    decisionRuns: [String(now), String(now - 1000)],
    repository: {
      revision: "abc",
      file: "src/helper.ts",
      modules: 2,
      callers: ["src/caller.ts"],
      affected: 1,
      tests: ["src/test.ts"],
      dependencies: ["src/dep.ts"],
      calls: [{ line: 1, owner: "parse" }],
      coverage: [90, 90, 90, 90],
      packages: ["core"],
      manager: "pnpm",
      conventions: { explicit: 1, imports: 1, doubleQuotes: 1 },
    },
    batch: {
      changes: [
        { line: 1, before: "parseInt(v)", after: "Number.parseInt(v)" },
      ],
      issue: { members: [{ key: "issue0", line: 1 }] },
      passed: 3,
      pending: 0,
      cases: 2,
      at: stamp,
      baselineCoverage: [90, 90, 90, 90],
      coverage: [90, 90, 90, 90],
    },
    evaluation: {
      at: stamp,
      commit: "abcdef",
      dirty: false,
      passed: realistic.results.length,
      cases: realistic.results,
      realistic,
      calls: 0,
      total: 15,
      changed: [],
      limitations: realistic.limitations,
      input: "fixture",
      inputHash: "abcdef",
      counts: { selected: 8 },
      originalCounts: { selected: 8 },
    },
  };
  let fail = false;
  const posts: string[] = [];
  w.fetch = async (url: string, options: any = {}) => {
    if (fail) throw Error("offline");
    if (options.method === "POST") {
      posts.push(url);
      return { ok: true };
    }
    return {
      ok: true,
      text: async () => JSON.stringify(state),
      json: async () =>
        url === "/api/activity"
          ? structuredClone(state)
          : url.endsWith(String(now))
            ? plan
            : { ...plan, rows: rows.map((r) => ({ ...r, status: "blocked" })) },
    };
  };
  const run = (code: string) =>
    new Script(code).runInContext(dom.getInternalVMContext());
  const click = (selector: string) => {
    const el = doc.querySelector(selector);
    assert.ok(el, selector);
    el.click();
  };
  try {
    new Script(readFileSync("dashboard/app.js", "utf8"), {
      filename: resolve("dashboard/app.js"),
    }).runInContext(dom.getInternalVMContext());
    await tick();
    run("draw()");
    assert.match(doc.getElementById("sync").textContent, /Synced/);
    for (const view of [
      "workflow",
      "activity",
      "pulls",
      "repository",
      "evaluation",
      "decisions",
    ]) {
      w.location.hash = view;
      await tick();
    }
    assert.match(doc.getElementById("range").textContent, /of 15/);
    click("#next");
    assert.match(doc.getElementById("range").textContent, /13/);
    click("#prev");
    click('[data-group="review"]');
    assert.match(doc.getElementById("range").textContent, /of 7/);
    doc.getElementById("find").value = "missing";
    doc.getElementById("find").dispatchEvent(new w.Event("input"));
    assert.match(doc.getElementById("results").textContent, /No findings/);
    click("#onlyChanges");
    assert.match(doc.getElementById("range").textContent, /of 15/);
    await run('sendControl({dataset:{action:"pause"}})');
    await run('sendControl({dataset:{action:"resume"}})');
    await run('sendControl({dataset:{action:"retry/failed"}})');
    assert.equal(posts.length, 3);
    w.location.hash = "workflow";
    await tick();
    click('[data-task="issue0"]');
    w.location.hash = "pulls";
    await tick();
    click('[data-pr="0"]');
    assert.equal(doc.querySelector("dialog").open, true);
    click("#close");
    w.location.hash = "activity";
    await tick();
    click('[data-event="1"]');
    assert.match(doc.getElementById("detail").textContent, /monitor/i);
    click("#close");
    fail = true;
    await run("refresh()");
    assert.match(doc.getElementById("sync").textContent, /Disconnected/);
    await run('sendControl({dataset:{action:"pause"}})');
    assert.match(doc.getElementById("notice").textContent, /Could not confirm/);
    await run("loadDecisions(true)");
    assert.match(doc.getElementById("scope").textContent, /unavailable/);
    fail = false;
    state = {
      ...state,
      shift: null,
      drafts: [],
      events: [],
      repository: null,
      evaluation: null,
      decisionRuns: [],
      worker: { ...state.worker, tasks: [], history: [] },
    };
    await run("refresh()");
    for (const view of [
      "overview",
      "repository",
      "evaluation",
      "decisions",
      "workflow",
    ]) {
      w.location.hash = view;
      await tick();
    }
    assert.match(doc.getElementById("hero").textContent, /No overnight/);
  } finally {
    dom.window.close();
  }
});
