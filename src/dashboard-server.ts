import { controls } from "./worker-controls.js";
import { revision } from "./fork-policy.js";
import { join } from "node:path";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { snapshot } from "./dashboard.js";
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);
const port = Number(process.env.DASHBOARD_PORT ?? 4173);
createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (
    req.headers.host !== "127.0.0.1:" + port &&
    req.headers.host !== "localhost:" + port
  )
    return res.writeHead(403).end();
  if (req.method === "POST") {
    if (
      req.headers.origin !== "http://" + req.headers.host ||
      req.headers["x-night-shift"] !== "worker"
    )
      return res.writeHead(403).end();
    const route = /^\/api\/worker\/(pause|resume|retry\/([\w-]+))$/.exec(
      req.url ?? "",
    );
    if (!route) return res.writeHead(404).end();
    try {
      controls(
        join("runs", "fork-pilot", revision),
        route[2] ? "retry" : route[1],
        route[2],
      );
      return res.writeHead(204).end();
    } catch {
      return res.writeHead(409).end("Worker state changed");
    }
  }
  if (req.method !== "GET") return res.writeHead(405).end();
  try {
    const archive = /^\/api\/decisions\/(\d{13})$/.exec(req.url ?? "");
    if (archive) {
      const body = readFileSync(
        join("runs", "fork-pilot", revision, "decisions", archive[1] + ".json"),
      );
      return res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(body);
    }
    const asset = assets.get(req.url ?? "");
    if (asset) {
      const body = readFileSync("dashboard/" + asset[0]);
      res
        .writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" })
        .end(body);
    } else if (req.url === "/api/activity") {
      const body = JSON.stringify(snapshot());
      res.writeHead(200, { "Content-Type": "application/json" }).end(body);
    } else res.writeHead(404).end();
  } catch {
    res.writeHead(503).end("Activity unavailable");
  }
}).listen(port, "127.0.0.1", () =>
  console.log("Night Shift dashboard at http://127.0.0.1:" + port),
);
