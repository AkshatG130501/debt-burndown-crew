import type { Shift } from "./monitor.js";
import { repo, target } from "./playground.js";
import { project, fork } from "./scout.js";
const esc = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const time = (date: string | number) =>
  new Date(date).toLocaleString("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
export function dashboard(s: Shift) {
  const latest = s.cycles.at(-1);
  const finished = s.cycles.filter((c) => c.ended);
  const distinct = new Set(
    s.cycles.flatMap((c) => c.projects.flatMap((p) => p.open)),
  );
  const errors = s.cycles.reduce((sum, c) => sum + c.errors.length, 0);
  const gaps = s.cycles.filter(
    (c, i) =>
      i > 0 &&
      Date.parse(c.started) - Date.parse(s.cycles[i - 1].started) >
        s.policy.interval * 90000,
  ).length;
  const cards = [fork, target, project]
    .map((key) => {
      const p = latest?.projects.find((row) => row.key === key);
      const decisions =
        key === fork
          ? s.cycles
              .filter((c) => c.ended)
              .flatMap((c) =>
                c.projects.filter(
                  (q) => q.key === fork && q.revision === p?.revision,
                ),
              )
          : p
            ? [p]
            : [];
      const items = p
        ? [
            ...decisions.flatMap((d) => d.skipped),
            ...decisions
              .flatMap((d) => d.queue)
              .map((id) => id + " · inspection only"),
            ...decisions
              .flatMap((d) => d.deferred)
              .map((id) => id + " · deferred"),
          ]
        : [];
      return (
        '<section><a href="https://sonarcloud.io/dashboard?id=' +
        key +
        '">' +
        (key === fork
          ? "date-fns · maintainability"
          : key === target
            ? "Playground"
            : "Crew") +
        " ↗</a>" +
        (p
          ? "<h2>" +
            p.open.length +
            " open · main gate " +
            esc(p.gate === "NONE" ? "not computed" : p.gate) +
            "</h2><code>" +
            esc(p.revision.slice(0, 10)) +
            "</code>" +
            "<p>" +
            decisions.flatMap((d) => d.queue).length +
            " queued · " +
            decisions.flatMap((d) => d.skipped).length +
            " skipped · " +
            decisions.flatMap((d) => d.deferred).length +
            " deferred</p>" +
            (p.priorities.length
              ? "<strong>" +
                p.effort +
                " min</strong>Total estimate · current batch priorities" +
                p.priorities.map((item) => "<p>" + esc(item) + "</p>").join("")
              : "") +
            "<details><summary>All decisions</summary>" +
            items.map((item) => "<p>" + esc(item) + "</p>").join("") +
            "</details>"
          : "<p>No current sample</p>") +
        "</section>"
      );
    })
    .join("");
  const batches = s.cycles.flatMap((c) => (c.batch ? [c.batch] : []));
  const current = batches.at(-1);
  const files = batches
    .filter((b) => b.revision === current?.revision)
    .flatMap((b) => b.files);
  const top = files
    .filter((f) => f.cognitive !== null)
    .sort((a, b) => b.cognitive! - a.cognitive!)
    .slice(0, 5);
  const metrics = [
    [finished.length, "Polls completed"],
    [distinct.size, "Distinct findings"],
    [errors, "Check errors"],
    [s.resumes, "Restarts"],
  ];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 ${s.status === "running" ? '<meta http-equiv="refresh" content="60">' : ""}
 <title>Morning report · Debt Burndown Crew</title>
 <style>
 *{box-sizing:border-box}body{font:16px/1.55 system-ui;color:#182f35;background:#f6f5ef;margin:auto;max-width:1060px;padding:4vw}
 header{background:#12353c;border-radius:24px;color:white;padding:32px}h1{font-size:clamp(32px,6vw,60px);margin:12px 0;line-height:1.05;letter-spacing:-.04em}
 .tag,code,small{font:13px ui-monospace,monospace} .tag{letter-spacing:.09em;color:#b8edcb;text-transform:uppercase}
 .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:14px;margin:18px 0}
 section{background:#fff;border:1px solid #dee4de;padding:20px;border-radius:16px;overflow-wrap:anywhere}
 strong{display:block;font-size:34px}h2{font-size:20px;margin:8px 0}a{color:#096451;font-weight:650}
 .review{background:#ffefc8}article{padding:12px;border-bottom:1px solid #ddd}summary{font-weight:650;cursor:pointer}
 </style></head><body>
 <header><div class="tag">Debt Burndown Crew · ${esc(s.status)}</div>
 <h1>Morning report</h1><div>${time(s.start)} – ${time(s.end)} IST · planned window</div>
 <p>Read-only monitoring · 0 model calls · 0 GitHub writes</p>
 <small>Last poll: ${latest ? time(latest.started) : "Waiting"} · ${esc(s.id)}</small></header>
 <div class="grid">${metrics.map(([n, label]) => "<section><strong>" + n + "</strong>" + label + "</section>").join("")}</div>
 <section><h2>date-fns · file review</h2>
 <p>${files.length} / ${current?.total ?? "—"} measured files reviewed · ${esc(current?.revision.slice(0, 10) ?? "Awaiting baseline")}</p>
 <progress style="width:100%;accent-color:#096451" max="${current?.total ?? 1}" value="${files.length}"></progress>
 <p>Highest cognitive complexity reviewed so far</p>
 ${top.map((f) => "<p><b>" + f.cognitive + "</b> &nbsp; <code>" + esc(f.path) + "</code> · " + (f.lines ?? "—") + " lines · " + (f.duplication == null ? "duplication unavailable" : f.duplication + "% duplication") + "</p>").join("")}</section>
 <section class="review"><a href="https://github.com/${repo}/pull/1">Review playground PR #1 ↗</a>
 <p>${esc(latest?.draft ?? "No current PR result.")}</p>This shift did not create or merge the draft. An open finding can already have a proposed fix.</section>
 <div class="grid">${cards}</div>
 <h2>Activity</h2><p>${s.reads} of ${s.policy.maxReads} reads · ${s.retries} retries · ${gaps} polling gaps · ${s.cycles.length - finished.length} incomplete polls</p>
 ${[...s.cycles]
   .reverse()
   .map(
     (c) =>
       "<article><details" +
       (c.errors.length ? " open" : "") +
       "><summary>" +
       time(c.started) +
       " · " +
       (c.ended ? c.projects.length + " projects checked" : "Incomplete") +
       " · " +
       (c.errors.length
         ? c.errors.length + " errors"
         : esc(c.notes[0] ?? "Snapshot")) +
       "</summary>" +
       [
         ...c.errors,
         ...c.notes,
         c.draft ?? "No draft status",
         ...c.projects.map(
           (p) => p.key + " · " + p.open.length + " open · " + p.gate,
         ),
       ]
         .map((v) => "<div>" + esc(v) + "</div>")
         .join("") +
       "</details></article>",
   )
   .join("")}
 </body></html>`;
}
