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
  view = ["activity", "pulls"].includes(location.hash.slice(1))
    ? location.hash.slice(1)
    : "overview";
  document.body.className = view;
  document
    .querySelectorAll("nav a")
    .forEach((a) => a.classList.toggle("active", a.hash === "#" + view));
  document.querySelector("h1").textContent = {
    overview: "Agent activity",
    activity: "Activity log",
    pulls: "Pull requests",
  }[view];
  $("feed").querySelector("h2").textContent =
    view === "activity" ? "All events" : "Recent activity";
  $("pulls").querySelector("h2").textContent =
    view === "pulls" ? "Recorded fixes" : "Pull requests";
  if (!data) return;
  $("repo").innerHTML = icon("branch") + esc(data.repo);
  $("repo").href = "https://github.com/" + data.repo;
  $("hero").innerHTML = hero(data.shift);
  const selected = $("filter").value;
  $("filter").innerHTML =
    '<option value="">All agents</option>' +
    [...new Set(data.events.map((e) => e.agent))]
      .sort()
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
      ? `<h2>${esc(d.subject ?? d.locale + " ordinal matching")}</h2><p>${esc(d.rule)} · Replace ${esc(d.symbol ?? "parseInt")} with Number.${esc(d.symbol ?? "parseInt")}</p><p>${esc(d.file)}#L${num(d.line)}</p><p>${num(d.passed)} tests passed · ${num(d.pending)} pending<br>${d.cases ? num(d.cases) + " behavior checks matched<br>" : ""}Tirion review approved · ${esc(d.sha.slice(0, 7))}<br>PR quality gate unverified</p>${d.number ? `<a target="_blank" rel="noreferrer" href="https://github.com/${data.repo}/pull/${d.number}">View PR #${d.number} on GitHub ↗</a>` : ""}<a target="_blank" rel="noreferrer" href="https://sonarcloud.io/project/issues?id=AkshatG130501_date-fns&issues=${encodeURIComponent(d.key)}">View SonarQube finding ↗</a>`
      : "");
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
refresh();
setInterval(refresh, 5000);
