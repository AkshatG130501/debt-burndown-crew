import { Ledger } from "./ledger.js";
import { checkAccount, publish, verifyReceipt } from "./fork-publish.js";
import { dir, limits, liveIssues, ensureBase } from "./fork-run.js";
import { cleanup } from "./fork-policy.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Issue } from "./triage.js";
if (process.argv[2] !== "--draft" || process.argv.length !== 3)
  throw Error("Explicit --draft required");
const ledger = new Ledger(dir);
try {
  checkAccount();
  ensureBase();
  const current = await liveIssues();
  const tasks = JSON.parse(readFileSync(join(dir, "omega/report.json"), "utf8"))
    .tasks as {
    issue: Issue;
  }[];
  if (!tasks.length || tasks.length > limits.tasks)
    throw Error("Outside task limit");
  for (const { issue } of tasks) {
    if (
      !cleanup(issue) ||
      !current.some((i) => JSON.stringify(i) === JSON.stringify(issue))
    )
      throw Error("Stale issue");
    verifyReceipt(issue);
  }
  for (const { issue } of tasks) publish(issue, ledger);
} finally {
  ledger.close();
}
