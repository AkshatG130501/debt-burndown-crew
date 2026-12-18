import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { atomicJSON, Ledger } from "./ledger.js";
import { inspectRepository } from "./intelligence.js";
import { dir, root, ensureBase, event } from "./fork-run.js";
import { verifyCore } from "./fork-verify.js";
const ledger = new Ledger(dir);
try {
  ensureBase();
  const { info } = inspectRepository(root);
  event(
    "intelligence",
    "working",
    info.modules +
      " core modules indexed · " +
      info.callers.length +
      " direct importers",
  );
  const path = join(dir, "intelligence");
  mkdirSync(path, { recursive: true });
  const baseline = verifyCore(
    root,
    join(path, "baseline"),
    Date.now() + 240000,
  );
  ensureBase();
  const { passed, pending, cases, scores } = baseline;
  atomicJSON(join(path, "repository.json"), {
    ...info,
    at: new Date().toISOString(),
    passed,
    pending,
    cases,
    coverage: scores.slice(-4),
  });
  event(
    "intelligence",
    "completed",
    info.tests.length +
      " linked tests · " +
      passed +
      " passed · " +
      cases +
      " behavior checks",
  );
} finally {
  ledger.close();
}
