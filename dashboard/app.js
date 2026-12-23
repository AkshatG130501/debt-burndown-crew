let chosen;
const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const paths = {
  moon: "M19 15A10 10 0 0 1 9 4a9 9 0 1 0 10 11ZM17 2v6m-3-3h6m1 4v4m-2-2h4",
  refresh: "M20 11a8 8 0 1 0-2 7M20 4v7h-7",
  branch: "M6 3v12m0 0a3 3 0 1 0 .01 0M18 3a3 3 0 1 0 .01 0M18 9q0 7-10 8",
  publisher:
    "M5 3a2 2 0 1 0 .01 0M5 17a2 2 0 1 0 .01 0M5 7v10M19 17a2 2 0 1 0 .01 0M19 17V9q0-4-4-4h-4m3-3-3 3 3 3",
  monitor: "M2 12h5l3-8 4 16 3-8h5",
  critic: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8 12l3 3 5-6",
  verifier: "M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M8 12l3 3 5-6",
  fixer: "M7 6l-6 6 6 6m10-12 6 6-6 6M14 4l-4 16",
  scout: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6",
  files: "M3 5h7l2 3h9v12H3ZM3 10h18",
  issues: "M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M12 8v5m0 3v.1",
  next: "M9 6l6 6-6 6",
  calls: "M13 2 4 14h7l-1 8 10-13h-8Z",
};
const icon = (k) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k] || paths.files}"/></svg>`;
function landscape() {
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
  return `<svg aria-hidden="true" viewBox="0 0 800 160" preserveAspectRatio="xMaxYMid slice"><defs>
 <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#272351"/><stop offset=".64" stop-color="#7354b1"/><stop offset="1" stop-color="#e4a0bd"/></linearGradient>
 <linearGradient id="fade"><stop stop-color="#241f3e"/><stop offset=".52" stop-color="#241f3e" stop-opacity="0"/></linearGradient>
 <radialGradient id="halo"><stop stop-color="#fff2eb" stop-opacity=".5"/><stop offset="1" stop-color="#c296ff" stop-opacity="0"/></radialGradient></defs>
 <rect width="800" height="160" fill="url(#sky)"/><circle cx="602" cy="59" r="108" fill="url(#halo)"/>
 ${many(95, (i) => `<circle cx="${(i * 271) % 800}" cy="${(i * i * 7) % 94}" r="${i % 7 === 0 ? 1.25 : 0.65}" fill="#f4daff" opacity=".76"/>`)}
 <circle cx="602" cy="59" r="29" fill="#fff2df"/>
 <path d="M0 65L304 56 420 98 470 76 526 104 562 86 606 104 695 61 800 101V160H0" fill="#8063b4"/>
 <path d="M0 80L312 59 366 81 397 70 468 110 501 94 577 126 644 95 679 89 739 51 800 71V160H0" fill="#4e408b"/>
 <path d="M0 90L292 79 398 97 465 125 530 111 575 129 658 113 766 80 800 90V160H0" fill="#352e69"/>
 <path d="M0 80Q330 89 499 147Q623 156 800 92V160H0" fill="#201d43"/>
 ${many(110, (i) => {
   let x = 195 + i * 5.6,
     h = 9 + ((i * 31) % 17) + Math.pow(Math.max(0, x - 544) / 260, 4) * 48;
   return `<path transform="translate(${x} ${157 - Math.abs(x - 540) * 0.19}) scale(${h / 40})" d="M0-40l-6 16h3l-6 13h4L-12 2H12L5-11h4L3-24h3Z" fill="#191831"/>`;
 })}
 <path d="M0 81L525 154 800 101V160H0" fill="#191831"/><rect width="800" height="160" fill="url(#fade)"/></svg>`;
}
const time = (t, seconds = false) =>
  new Date(t).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
    hour12: false,
  });
const num = (n) => (n == null ? "—" : Number(n).toLocaleString());
const empty = (t) => `<p class="empty">${t}</p>`;
let data, view, previous;
$("brand").insertAdjacentHTML("afterbegin", icon("moon"));
$("refresh").innerHTML = icon("refresh");
function hero(s) {
  if (!s) return empty("No overnight run recorded yet.");
  const fresh = ["waiting", "checking"].includes(s.status);
  const desc = {
    checking: "Checking projects now",
    waiting: s.next
      ? "Next check at " + time(s.next)
      : "Final interval before shift end",
    stale: "Update overdue · Check the local runner",
    finished: "Shift completed",
    scheduled: "Scheduled for " + time(s.start),
    "budget reached": "Read budget reached",
  };
  const stats = [
    ["files", "Files inspected", s.files, s.total],
    [
      "issues",
      "Open findings",
      s.projects.find((p) => p.key.endsWith("_date-fns"))?.open,
    ],
    ["refresh", "Cycles completed", s.completed],
    ["calls", "Fixer model calls", data.calls, data.limit],
  ];
  return `<div class="sky">${landscape()}<div class="heroTitle"><h2>Overnight monitor</h2><span class="tag ${fresh ? "" : "dim"}">${fresh ? "Running" : esc(s.status)}</span></div>
 <p>${esc(desc[s.status])} · Every ${num(s.interval)} min</p><p>Read-only · ${time(s.start)} – ${time(s.end)} local time</p></div>
 <div class="stats">${stats.map(([k, label, n, total]) => `<div class="stat"><b>${icon(k)}${label}</b><strong>${num(n)}${total ? " <span>/ " + num(total) + "</span>" : ""}</strong></div>`).join("")}</div>`;
}
const agentName = (a) => a.charAt(0).toUpperCase() + a.slice(1);
function eventText(e) {
  const d = data.drafts.find((x) => x.key === e.issueId);
  if (e.agent === "verifier" && e.status === "passed" && d?.cases)
    return (
      num(d.passed) +
      " passed · " +
      num(d.pending) +
      " pending · " +
      num(d.cases) +
      " matching cases"
    );
  if (e.agent === "publisher" && d?.number)
    return (
      "Opened draft PR #" +
      d.number +
      " · " +
      (d.subject ?? d.locale + " ordinal matching")
    );
  if (e.agent === "critic" && d && e.status === "approved")
    return (
      "Approved " +
      (d.subject ?? d.locale + " ordinal matching") +
      " fix · " +
      d.sha.slice(0, 7)
    );
  return e.message;
}
function feed() {
  const rows = data.events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => !$("filter").value || e.agent === $("filter").value);
  $("events").innerHTML =
    rows
      .slice(0, view === "overview" ? 6 : rows.length)
      .map(
        ({ e, i }) =>
          `<button class="entry" data-event="${i}"><span class="icon ${esc(e.agent)}">${icon(e.agent)}</span><span class="copy"><b>${esc(e.agent)}</b><small class="${esc(e.status)}">${esc(e.status)}</small><p>${esc(eventText(e))}</p></span><time>${time(e.timestamp, true)}</time></button>`,
      )
      .join("") || empty("No activity recorded.");
}
function draw() {
  view = [
    "activity",
    "pulls",
    "workflow",
    "decisions",
    "repository",
    "evaluation",
  ].includes(location.hash.slice(1))
    ? location.hash.slice(1)
    : "overview";
  document.body.className = view;
  document
    .querySelectorAll("nav a")
    .forEach((a) => a.classList.toggle("active", a.hash === "#" + view));
  document.querySelector("h1").textContent = {
    overview: "Agent activity",
    activity: "Activity log",
    workflow: "Fix workflow",
    repository: "Repository intelligence",
    evaluation: "Agent Evaluation Lab",
    decisions: "Triage decisions",
    pulls: "Pull requests",
  }[view];
  $("feed").querySelector("h2").textContent =
    view === "activity" ? "All events" : "Recent activity";
  $("pulls").querySelector("h2").textContent =
    view === "pulls" ? "Recorded fixes" : "Pull requests";
  if (!data) return;
  for (const d of data.drafts) {
    if (d.locale)
      d.subject =
        new Intl.DisplayNames(["en"], { type: "language" }).of(d.locale) +
        " ordinal matching";
  }
  $("repo").innerHTML = icon("branch") + esc(data.repo);
  $("repo").href = "https://github.com/" + data.repo;
  $("hero").innerHTML = hero(data.shift);
  renderFlow();
  if (view === "repository") renderRepository();
  if (view === "evaluation") renderLab();
  if (view === "decisions") void loadDecisions();
  const selected = $("filter").value;
  $("filter").innerHTML =
    '<option value="">All agents</option>' +
    [...new Set(data.events.map((e) => e.agent))]
      .sort((a, b) => a.localeCompare(b, "en"))
      .map((a) => `<option value="${esc(a)}">${esc(agentName(a))}</option>`)
      .join("");
  $("filter").value = selected;
  feed();
  $("count").textContent =
    data.drafts.filter((d) => d.number).length + " drafts";
  $("drafts").innerHTML =
    data.drafts
      .map(
        (d, i) =>
          `<button class="pr" data-pr="${i}"><span class="icon">${icon("publisher")}</span><span class="copy"><b>${esc(d.subject ?? d.locale + " ordinal matching")}</b><p>${d.number ? "#" + d.number + " · " : ""}${num(d.passed)} tests passed</p></span><span class="badge">${d.number ? "Draft" : "Local"}</span>${icon("next")}</button>`,
      )
      .join("") || empty("No verified fixes recorded.");
  $("gates").innerHTML =
    data.shift?.projects
      .map(
        (p) =>
          `<a class="gate" target="_blank" rel="noreferrer" href="https://sonarcloud.io/dashboard?id=${encodeURIComponent(p.key)}">${esc(p.key.split("_").at(-1))}<span class="${p.gate === "OK" ? "pass" : p.gate === "ERROR" ? "fail" : ""}">${p.gate === "OK" ? "Passed" : p.gate === "ERROR" ? "Failed" : "Unverified"}</span></a>`,
      )
      .join("") || empty("No gate snapshots.");
}
const dialog = document.querySelector("dialog");
$("close").onclick = () => dialog.close();
document.querySelector("main").onclick = (ev) => {
  const action = ev.target.closest("[data-action]");
  if (action) {
    void sendControl(action);
    return;
  }
  const task = ev.target.closest("[data-task]");
  if (task) {
    chosen = task.dataset.task;
    renderFlow();
    return;
  }
  const stage = ev.target.closest("[data-stage]");
  if (stage) {
    $("filter").value = stage.dataset.stage;
    location.hash = "activity";
    feed();
    return;
  }
  const row = ev.target.closest("[data-event],[data-pr]");
  if (!row) return;
  const e = data.events[row.dataset.event],
    d =
      data.drafts[row.dataset.pr] ||
      data.drafts.find((x) => x.key === e?.issueId);
  $("detail").innerHTML =
    (e
      ? `<h2>${esc(agentName(e.agent))} · ${esc(e.status)}</h2><small>${new Date(e.timestamp).toLocaleString()}</small><p>${esc(e.agent === "verifier" ? eventText(e) : e.message)}</p>`
      : "") +
    (e?.agent === "monitor" && data.shift
      ? `<p>Current shift · ${esc(data.shift.id)}<br>${num(data.shift.reads)} of ${num(data.shift.limit)} network reads used</p><p>Omega checks SonarQube findings, file metrics and quality gates on this Mac. The monitor cannot edit files or open PRs. The autonomous worker reads completed cycles and runs Tirion separately.</p>`
      : "") +
    (d
      ? `<h2>${esc(d.subject ?? d.locale + " ordinal matching")}</h2><p>${esc(d.rule)} · Replace ${esc(d.symbol ?? "parseInt")} with Number.${esc(d.symbol ?? "parseInt")}</p><p>${esc(d.file)}#L${num(d.line)}</p><p>${num(d.passed)} tests passed · ${num(d.pending)} pending<br>${d.cases ? num(d.cases) + " behavior checks matched<br>" : ""}Tirion review approved · ${esc(d.sha.slice(0, 7))}<br>PR quality gate unverified</p>${d.number ? `<a target="_blank" rel="noreferrer" href="https://github.com/${data.repo}/pull/${d.number}">View PR #${d.number} on GitHub ↗</a>` : ""}${(d.members ?? [d]).map((m) => finding(m)).join("")}`
      : "");
  if (d) $("detail").insertAdjacentHTML("beforeend", evidence(d));
  dialog.showModal();
};
$("filter").onchange = feed;
window.onhashchange = () => {
  draw();
  window.scrollTo(0, 0);
};
async function refresh() {
  if ($("refresh").disabled) return;
  $("refresh").disabled = true;
  try {
    const response = await fetch("/api/activity", {
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) throw Error();
    const raw = await response.text();
    if (raw !== previous) {
      data = JSON.parse(raw);
      draw();
      previous = raw;
    }
    $("sync").textContent = "Synced " + time(Date.now(), true);
    $("sync").className = "ok";
    $("error").textContent = "";
  } catch {
    $("sync").textContent = "Disconnected";
    $("sync").className = "";
    $("error").textContent =
      "Local data unavailable. " +
      (data ? "Showing the last snapshot. " : "") +
      "Retrying automatically.";
  } finally {
    $("refresh").disabled = false;
  }
}
$("refresh").onclick = refresh;
void refresh();
setInterval(refresh, 5000);

function evidence(d) {
  const rows = data.events.filter((e) => e.issueId === d.key).reverse();
  const timeline = rows
    .map(
      (e) =>
        `<li><time>${time(e.timestamp, true)}</time><b>${esc(agentName(e.agent))}</b><span>${esc(e.status)}</span></li>`,
    )
    .join("");
  return `<div class="proof">${d.rationale ? `<h3>Critic rationale</h3><p class="explain">${esc(d.rationale)}</p>` : ""}<h3>Code change · ${d.members ? "lines " + d.members.map((m) => num(m.line)).join(", ") : "line " + num(d.line)}</h3>${d.diff ? `<pre><code class="minus">− ${esc(d.diff.before)}</code><code class="plus">+ ${esc(d.diff.after)}</code></pre>` : empty("Diff unavailable in the local checkout.")}<h3>Task timeline</h3><ol>${timeline || empty("No task events saved.")}</ol></div>`;
}
function renderFlow() {
  const { worker: w, usage: u, limits: l } = data;
  const stages = [
    "scout",
    "triager",
    "planner",
    "fixer",
    "verifier",
    "critic",
    "publisher",
  ];
  const label = w.paused ? "Pause requested" : w.status;
  const budget =
    data.calls >= data.limit
      ? "Call limit reached"
      : !l.spendCents || !l.maxCallCents
        ? "Paid calls disabled"
        : w.reserved + l.maxCallCents > l.spendCents
          ? "Spend limit reached"
          : "Within budget";
  const cents = (n) => "$" + (n / 100).toFixed(2);
  const track = stages
    .map((k) => {
      const e = data.events.find((x) => x.agent === k);
      const current =
        e &&
        w.status === "Running" &&
        e.status === "working" &&
        data.events.find((x) => stages.includes(x.agent)) === e;
      return `<button class="stage ${current ? "current" : ""}" data-stage="${k}" ${e ? "" : "disabled"}><span class="icon ${k}">${icon(k)}</span><span><b>${agentName(k)}</b><small>${e ? time(e.timestamp, true) : "No events"}</small></span></button>`;
    })
    .join("");
  $("flow").innerHTML =
    `<div class="flowhead"><h2>Autonomous fixer</h2><span class="badge">${w.paused && w.status !== "Running" ? "Paused" : label}</span><small>${budget}</small>${view === "overview" ? '<a href="#workflow">Inspect workflow →</a>' : `<button class="control" data-action="${w.paused ? "resume" : "pause"}">${w.paused ? "Resume worker" : "Pause worker"}</button>`}</div>
 <div class="stages">${track}</div>
 ${view === "workflow" ? `<div class="explain">Each stage shows its latest local event. Select one to inspect the log. ${w.paused ? "The worker waits at its next checkpoint. The deadline still applies." : "Pausing takes effect between steps."} Resuming an idle worker permits the next run. The monitor stays independent.</div>` : ""}`;
  if (view !== "workflow") return;
  const tasks = [...data.drafts].sort((a, b) => b.number - a.number);
  let active = tasks.find((d) => d.key === chosen) ?? tasks[0];
  const taskList = tasks
    .map(
      (d) =>
        `<button class="task ${d === active ? "chosen" : ""}" aria-pressed="${d === active}" data-task="${esc(d.key)}"><span class="icon">${icon("publisher")}</span><span class="copy"><b>${esc(d.subject)}</b><p>${d.number ? "Draft #" + d.number : "Local"} · ${esc(d.sha.slice(0, 7))}</p></span></button>`,
    )
    .join("");
  const diagnostics = w.tasks
    .filter((t) => t.phase !== "draft")
    .map(
      (t) =>
        `<div class="diagnosis"><b>${esc(t.key)} · ${esc(t.phase)}</b><p>${num(t.attempts)} attempts · ${esc({ failed: "Build stopped. Inspect the verification evidence before retrying.", creating: "PR result uncertain. Run fork:recover to reconcile GitHub.", queued: "Retry queued for the next authorized worker pass.", pushing: "Check the remote branch before resuming." }[t.phase] ?? "Waiting for the next verified step.")}</p>${t.phase === "failed" && t.managed ? `<button class="control" data-action="retry/${esc(t.key)}">Queue retry</button>` : ""}</div>`,
    )
    .join("");
  const history = [
    ...w.history.map((h) => ({
      timestamp: h.at,
      message:
        (tasks.find((d) => d.key === h.key)?.subject ?? h.key) +
        " · " +
        h.phase,
    })),
    ...data.events.filter(
      (e) =>
        e.agent === "recovery" ||
        ["retry", "error", "stopped", "incomplete"].includes(e.status),
    ),
  ].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  $("workbench").innerHTML =
    `<article class="usage"><div class="row"><h2>Tirion usage</h2><small>${num(u.reported)} recorded sessions</small></div><div class="stats">
 ${[
   ["Model calls", num(data.calls) + " / " + num(data.limit)],
   [
     "Input / output tokens",
     u.reported ? num(u.input) + " / " + num(u.output) : "Unknown",
   ],
   ["Reported cost", u.reported ? cents(u.cents) : "Unknown"],
   ["Reserved / limit", cents(w.reserved) + " / " + cents(l.spendCents)],
 ]
   .map(([a, b]) => `<div class="stat"><b>${a}</b><strong>${b}</strong></div>`)
   .join("")}
 </div><div class="explain">Costs come from local Tirion completion logs. Reservations use the configured per-call ceiling. ${l.spendCents && l.maxCallCents ? "" : "New paid calls are disabled."}</div></article>
 <div class="inspection"><article><div class="row"><h2>Verified tasks</h2><span class="badge">${tasks.length}</span></div>${taskList || empty("No verified tasks yet.")}</article>
 <article class="taskDetail">${active ? `<div class="row"><h2>${esc(active.subject)}</h2>${active.number ? `<a href="https://github.com/${data.repo}/pull/${active.number}" target="_blank" rel="noreferrer">PR #${active.number} ↗</a>` : ""}</div><p class="path">${esc(active.file)} · ${esc(active.sha.slice(0, 7))}</p>${evidence(active)}` : empty("Waiting for local verification.")}</article></div>
 <article><div class="row"><h2>Recovery & diagnostics</h2><small>${w.tasks.length} ledger tasks</small></div>${diagnostics || '<div class="explain">No outstanding ledger failures.</div>'}<div class="history">${history.map((e) => `<div><time>${new Date(e.timestamp).toLocaleString()}</time><span>${esc(e.message)}</span></div>`).join("")}</div></article>`;
}
async function sendControl(button) {
  const action = button.dataset.action;
  button.disabled = true;
  try {
    const response = await fetch("/api/worker/" + action, {
      method: "POST",
      headers: { "X-Night-Shift": "worker" },
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) throw Error();
    $("notice").textContent =
      action === "pause"
        ? "Pause saved for the next checkpoint."
        : action === "resume"
          ? "Pause cleared. No new process was launched."
          : "Retry queued. All worker limits still apply.";
    previous = null;
    await refresh();
  } catch {
    $("notice").textContent =
      "Could not confirm this change. Refresh to check the worker state.";
  } finally {
    button.disabled = false;
  }
}

const categories = {
  all: "All findings",
  selected: "Selected",
  blocked: "Blocked",
  draft: "Drafted",
  review: "Human review",
  excluded: "Excluded",
};
let report,
  group = "all",
  page = 0,
  lastSnapshot,
  loading;
const perPage = 12;
let changes = new Map(),
  onlyChanges = false;
async function loadDecisions(changed = false) {
  const ids = data.decisionRuns ?? [];
  if (!ids.length) {
    $("scope").textContent =
      "No preview recorded. Run fork:auto in preview mode to capture decisions.";
    return;
  }
  const id = ids.includes($("runs").value) ? $("runs").value : ids[0];
  $("runs").innerHTML = ids
    .map(
      (v, i) =>
        `<option value="${v}">${i === 0 ? "Latest · " : ""}${new Date(Number(v)).toLocaleString()}</option>`,
    )
    .join("");
  $("runs").value = id;
  if (!changed && id === lastSnapshot && report) return;
  const request = (loading = Symbol());
  $("scope").textContent = "Loading snapshot…";
  report = null;
  changes.clear();
  onlyChanges = false;
  $("delta").innerHTML = "";
  $("results").innerHTML = $("totals").innerHTML = $("range").textContent = "";
  try {
    const response = await fetch("/api/decisions/" + id, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error();
    const saved = await response.json();
    const priorId = ids[ids.indexOf(id) + 1];
    const prior = priorId
      ? await fetch("/api/decisions/" + priorId, {
          signal: AbortSignal.timeout(3000),
        })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)
      : null;
    if (request !== loading) return;
    if (
      prior &&
      prior.analysis === saved.analysis &&
      prior.revision === saved.revision
    ) {
      const previousStates = new Map(prior.rows.map((r) => [r.key, r.status]));
      for (const r of saved.rows) {
        const prev = previousStates.get(r.key);
        if (prev && prev !== r.status) changes.set(r.key, prev);
      }
      $("delta").innerHTML =
        `<span>Compared with the previous plan on this analysis · <b>${num(changes.size)} decisions changed</b></span>${changes.size ? '<label><input type="checkbox" id="onlyChanges"> Show changes only</label>' : ""}`;
    }
    report = saved;
    lastSnapshot = id;
    page = 0;
    $("scope").textContent =
      (saved.mode === "worker" ? "Worker plan" : "Read-only preview") +
      " · Cycle " +
      saved.cycle +
      " · main @ " +
      saved.revision.slice(0, 7);
    const reasons = [...new Set(report.rows.map((i) => i.reason))];
    $("reason").innerHTML =
      '<option value="">All reasons</option>' +
      reasons.map((r) => `<option>${esc(r)}</option>`).join("");
    renderDecisions();
  } catch {
    if (request === loading)
      $("scope").textContent = "Snapshot unavailable. Refresh to retry.";
  }
}
function renderDecisions() {
  if (!report) return;
  $("totals").innerHTML = Object.entries(categories)
    .map(
      ([k, v]) =>
        `<button aria-pressed="${group === k}" class="bucket ${k}" data-group="${k}"><small>${v}</small><strong>${num(k === "all" ? report.rows.length : report.counts[k])}</strong></button>`,
    )
    .join("");
  const query = $("find").value.trim().toLowerCase();
  const reason = $("reason").value;
  const rows = report.rows.filter(
    (r) =>
      (!onlyChanges || changes.has(r.key)) &&
      (group === "all" || group === r.status) &&
      (!reason || reason === r.reason) &&
      [r.file, r.key, r.rule, r.message, r.reason, r.severity]
        .join(" ")
        .toLowerCase()
        .includes(query),
  );
  const start = page * perPage;
  $("results").innerHTML =
    rows
      .slice(start, start + perPage)
      .map(
        (r) =>
          `<div class="decision"><div><span class="badge ${esc(r.status)}">${esc(categories[r.status])}</span>${changes.has(r.key) ? `<small>Was ${esc(categories[changes.get(r.key)])}</small>` : ""}</div><div><b>${esc(r.file)}${r.line ? "#L" + num(r.line) : ""}</b><p>${esc(r.message)}</p><small>${esc(r.rule)} · ${esc(r.severity)} · ${r.effort ? num(r.effort) + " min estimated" : "No estimate"}</small></div><div>${esc(r.reason)}<div class="links"><a target="_blank" rel="noreferrer" href="https://sonarcloud.io/project/issues?id=AkshatG130501_date-fns&issues=${encodeURIComponent(r.key)}">Finding ↗</a>${r.draft ? `<a target="_blank" rel="noreferrer" href="https://github.com/${data.repo}/pull/${r.draft}">PR #${num(r.draft)} ↗</a>` : ""}</div></div></div>`,
      )
      .join("") || empty("No findings match these filters.");
  const files = new Set(rows.map((r) => r.file));
  $("range").textContent = rows.length
    ? `${start + 1}–${Math.min(start + perPage, rows.length)} of ${num(rows.length)} · ${num(files.size)} ${files.size === 1 ? "file" : "files"}`
    : "0 findings";
  $("next").disabled = start + perPage >= rows.length;
  $("prev").disabled = !page;
}
$("delta").onchange = (e) => {
  onlyChanges = e.target.checked;
  if (onlyChanges) {
    group = "all";
    $("reason").value = "";
    $("find").value = "";
  }
  page = 0;
  renderDecisions();
};
$("totals").onclick = (e) => {
  const button = e.target.closest("[data-group]");
  if (button) {
    group = button.dataset.group;
    page = 0;
    $("reason").value = "";
    renderDecisions();
  }
};
$("runs").onchange = () => loadDecisions(true);
$("find").oninput = $("reason").onchange = () => {
  page = 0;
  renderDecisions();
};
$("next").onclick = () => {
  page++;
  renderDecisions();
};
$("prev").onclick = () => {
  page = Math.max(0, page - 1);
  renderDecisions();
};

function finding(m) {
  return `<a target="_blank" rel="noreferrer" href="https://sonarcloud.io/project/issues?id=AkshatG130501_date-fns&issues=${encodeURIComponent(m.key)}">Finding · line ${num(m.line)} ↗</a>`;
}
function renderRepository() {
  const r = data.repository,
    b = data.batch;
  const panel = $("insights");
  if (!r) {
    panel.innerHTML = empty(
      "Run npm run fork:intel to inspect the pinned checkout.",
    );
    return;
  }
  const open = [...panel.querySelectorAll("details[open]")].map((d) => d.id);
  const list = (id, title, items) =>
    `<details id="${id}" ${open.includes(id) ? "open" : ""}><summary>${title} · ${items.length}</summary><div>${items.map((f) => `<a href="https://github.com/${data.repo}/blob/${r.revision}/${encodeURI(f)}" target="_blank" rel="noreferrer">${esc(f.replace("pkgs/core/src/", ""))} ↗</a>`).join("")}</div></details>`;
  const metrics = [
    ["files", "Core TS modules", r.modules],
    ["branch", "Direct importers", r.callers.length],
    ["monitor", "Downstream modules", r.affected],
    ["verifier", "Linked test files", r.tests.length],
  ];
  panel.innerHTML = `<article class="repoSummary"><div class="row"><h2>Parser dependencies</h2><small>main · ${esc(r.revision.slice(0, 7))}</small></div><div class="stats">${metrics.map(([k, label, n]) => `<div class="stat"><b>${icon(k)}${label}</b><strong>${num(n)}</strong></div>`).join("")}</div><div class="explain">Static imports in the core package · ${esc(r.file)}</div></article>
 <div class="repoGrid"><article><div class="row"><h2>Parser cleanup</h2><span class="badge">${b ? b.changes.length + " findings · 1 batch" : "Awaiting rehearsal"}</span></div>
 ${
   b
     ? `<div class="batchProof"><div class="batchResult">${icon("verifier")} Local rehearsal passed</div>
 <p>${num(b.passed)} tests passed · ${num(b.pending)} pending · ${num(b.cases)} behavior checks</p>
 <p>Rehearsed ${new Date(b.at).toLocaleString()}. No PR created by this check. Remote quality gate unverified.</p>
 <div class="proof">${b.changes.map((c, i) => `<div class="lineInfo"><b>${esc(r.calls.find((x) => x.line === c.line)?.owner)}</b>${finding(b.issue.members[i])}</div><pre><code class="minus">− ${esc(c.before)}</code><code class="plus">+ ${esc(c.after)}</code></pre>`).join("")}</div></div>`
     : empty("Run npm run fork:batch for a local verification.")
 }</article>
 <aside><article><div class="row"><h2>Module map</h2></div>${list("imports", "Imports", r.dependencies)}${list("callers", "Direct importers", r.callers)}${list("linked", "Linked tests", r.tests)}</article>
 <article><div class="row"><h2>Parser coverage</h2></div><div class="coverage"><b>Metric</b><b>Baseline</b><b>Batch</b>${["Lines", "Functions", "Branches", "Statements"].map((label, i) => `<span>${label}</span><span>${num(b?.baselineCoverage[i] ?? r.coverage[i])}%</span><span>${b ? num(b.coverage[i]) + "%" : "—"}</span>`).join("")}</div></article>
 <article><div class="row"><h2>Project conventions</h2></div><div class="explain">${esc(r.manager)} · ${num(r.packages.length)} top-level packages<br>${esc(r.packages.join(", "))}</div><div class="explain">${num(r.conventions.explicit)} of ${num(r.conventions.imports)} relative imports include .ts · ${num(r.conventions.doubleQuotes)} use double quotes</div></article></aside></div>`;
}

function renderLab() {
  const r = data.evaluation;
  $("lab").innerHTML = r
    ? `<article><div class="row"><h2>Offline evaluation</h2><span class="badge">${r.passed} / ${r.cases.length} checks passed</span></div><div class="explain">Run ${new Date(r.at).toLocaleString()} · ${esc(r.commit.slice(0, 7))}${r.dirty ? " + local changes" : ""}<br>${esc(r.limitations)}</div><div class="stats">${[
        ["Findings replayed", r.total],
        ["Changed decisions", r.changed.length],
        ["Model calls", r.calls],
        ...(r.realistic
          ? [
              ["Valid patches accepted", r.realistic.metrics.validAccepted],
              ["Unsafe patches accepted", r.realistic.metrics.unsafeAccepted],
            ]
          : []),
      ]
        .map(
          ([k, v]) =>
            `<div class="stat"><b>${k}</b><strong>${num(v)}</strong></div>`,
        )
        .join("")}</div></article>
 <article><div class="row"><h2>Scenario results</h2></div>${r.realistic ? `<p class="explain">${esc(r.realistic.limitations)}<br>Fixture v${num(r.realistic.dataset.version)} · ${num(r.realistic.metrics.validPatches)} valid patches · ${num(r.realistic.metrics.unsafePatches)} unsafe patches</p>` : ""}${r.cases.map((c) => `<div class="gate"><span>${esc(c.name)}${c.expected ? `<small> · ${esc(c.category)} · expected ${esc(c.expected)}, observed ${esc(c.actual)}</small>` : ""}</span><b class="${c.passed ? "pass" : "fail"}">${c.passed ? "Passed" : "Failed"}</b></div>`).join("")}</article>
 <article><div class="row"><h2>Historical replay</h2></div><div class="explain">Input ${esc(r.input)} · SHA-256 ${esc(r.inputHash.slice(0, 16))}<br>Changes are comparisons with recorded decisions, not measured false positives. Scenario fixtures provide the explicit expected outcomes.</div>${Object.keys(
   r.counts,
 )
   .map(
     (k) =>
       `<div class="gate"><span>${esc(k)}</span><b>${num(r.originalCounts[k])} → ${num(r.counts[k])}</b></div>`,
   )
   .join("")}</article>`
    : empty("Run npm run eval:agents to generate an offline evaluation.");
}
