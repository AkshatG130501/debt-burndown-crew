import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { atomicJSON, Ledger } from "./ledger.js";
import {
  approvedTree,
  dir,
  root,
  ensureBase,
  liveBacklog,
  event,
} from "./fork-run.js";
import { batchLines, patchBatch, validBatch } from "./batch.js";
import { revision } from "./fork-policy.js";
import { isolated, git } from "./playground.js";
import { verifyBaseline } from "./verification-cache.js";
import { compare, install, verifyCore } from "./fork-verify.js";
const ledger = new Ledger(dir);
try {
  ensureBase();
  const end = Date.now() + 600000;
  const { issues, analysis, intel } = await liveBacklog(end);
  const issue = issues.find(validBatch);
  if (!issue)
    throw Error("No complete supported parser batch in this analysis");
  const changes = batchLines(issue, intel.source);
  const candidate = patchBatch(
    issue,
    intel.source,
    changes.map((c) => c.after).join("\n"),
  );
  mkdirSync(join(dir, "intelligence"), { recursive: true });
  const path = join(dir, "batches", issue.key);
  mkdirSync(path, { recursive: true });
  event(
    "intelligence",
    "working",
    "Verifying four parser findings together",
    issue.key,
  );
  const before = verifyBaseline(root, join(path, "baseline"), end, (message) =>
    event("verifier", "cache", message),
  );
  const result = isolated(root, revision, (cwd) => {
    const file = join(cwd, issue.file);
    if (readFileSync(file, "utf8") !== intel.source)
      throw Error("Unexpected checkout contents");
    writeFileSync(file, candidate);
    const out = join(path, "candidate");
    mkdirSync(out, { recursive: true });
    install(cwd, out, end);
    const after = verifyCore(cwd, out, end);
    compare(before, after);
    approvedTree(issue, intel.source, readFileSync(file, "utf8"));
    if (
      git(cwd, "status", "--porcelain") !== "M " + issue.file ||
      git(cwd, "diff", "--numstat") !== "4\t4\t" + issue.file
    )
      throw Error("Unexpected batch diff");
    git(cwd, "diff", "--check");
    return {
      passed: after.passed,
      pending: after.pending,
      cases: after.cases,
      baselineCoverage: before.scores.slice(-4),
      coverage: after.scores.slice(-4),
    };
  });
  ensureBase();
  const fresh = await liveBacklog(end);
  if (
    fresh.analysis !== analysis ||
    !fresh.issues.some((i) => JSON.stringify(i) === JSON.stringify(issue))
  )
    throw Error("Batch changed during verification");
  atomicJSON(join(dir, "intelligence", "batch.json"), {
    at: new Date().toISOString(),
    analysis,
    revision,
    issue,
    changes,
    ...result,
    mode: "local rehearsal",
  });
  event(
    "verifier",
    "passed",
    result.passed +
      " core tests · " +
      result.cases +
      " checks · 4 findings in one local rehearsal",
    issue.key,
  );
} finally {
  ledger.close();
}
