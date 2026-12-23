import { request } from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { dashboardServer } from "../src/dashboard-server.js";
import { revision } from "../src/fork-policy.js";
test("HTTP dashboard restricts hosts, origins, methods and archive paths", async () => {
  const root = mkdtempSync(join(tmpdir(), "crew-http-")),
    dir = join(root, "fork-pilot", revision, "decisions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "1234567890123.json"), '{"safe":true}');
  symlinkSync(join(dir, "1234567890123.json"), join(dir, "1234567890124.json"));
  const server = dashboardServer(4173, root);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address() as { port: number },
    base = "http://127.0.0.1:" + address.port;
  const get = (path: string, options: RequestInit = {}) =>
    new Promise<{ status: number; json: () => Promise<unknown> }>(
      (resolve, reject) => {
        const req = request(
          base + path,
          {
            method: options.method,
            headers: {
              Host: "127.0.0.1:4173",
              ...(options.headers as Record<string, string>),
            },
          },
          (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () =>
              resolve({
                status: res.statusCode!,
                json: async () => JSON.parse(body),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      },
    );
  try {
    assert.equal((await fetch(base)).status, 403);
    for (const path of ["/", "/app.js", "/style.css", "/api/activity"])
      assert.equal((await get(path)).status, 200);
    assert.deepEqual(await (await get("/api/decisions/1234567890123")).json(), {
      safe: true,
    });
    for (const path of [
      "/api/decisions/1234567890124",
      "/api/decisions/0000000000000",
      "/api/decisions/../secret",
      "/missing",
    ])
      assert.equal((await get(path)).status, 404);
    assert.equal((await get("/", { method: "DELETE" })).status, 405);
    assert.equal(
      (await get("/api/worker/pause", { method: "POST" })).status,
      403,
    );
    const headers = {
      Origin: "http://127.0.0.1:4173",
      "X-Night-Shift": "worker",
    };
    for (const action of ["pause", "resume"])
      assert.equal(
        (await get("/api/worker/" + action, { method: "POST", headers }))
          .status,
        204,
      );
    assert.equal(
      (await get("/api/worker/nope", { method: "POST", headers })).status,
      404,
    );
    assert.equal(
      (await get("/api/worker/retry/missing", { method: "POST", headers }))
        .status,
      409,
    );
  } finally {
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    rmSync(root, { recursive: true, force: true });
  }
});
