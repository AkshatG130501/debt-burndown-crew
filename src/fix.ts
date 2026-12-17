import { checkGate } from "./gate.js";
import { join } from "node:path";
import { appendFileSync, writeFileSync } from "node:fs";
import { discover, type Report } from "./discovery.js";
import { scout } from "./scout.js";
import { base, build, publish, target, verifyBase } from "./playground.js";
import { tirion } from "./tirion.js";

const flags = process.argv.slice(2);
if (flags.length > 1 || (flags.length === 1 && flags[0] !== "--draft"))
  throw Error("Usage: npm run fix [-- --draft]");
const dir = join("runs", "playground-" + base.slice(0, 10));
await verifyBase();
const load = () => scout(fetch, target);
const current = await load();
const select = (report: Report) => {
  const issue = report.tasks[0]?.issue;
  if (
    !issue ||
    !current.some((i) => JSON.stringify(i) === JSON.stringify(issue))
  )
    throw Error("Missing or stale candidate");
  return issue;
};
const local = (report: Report) => {
  const issue = select(report);
  return build(issue, tirion, join(dir, "candidate"));
};
let candidate: ReturnType<typeof build> | undefined;
const report = await discover(
  dir,
  1,
  async () => current,
  undefined,
  target,
  async (report) => {
    candidate = local(report);
  },
);
const verified = candidate ?? local(report);
let draft = "";
if (flags[0] === "--draft") {
  await verifyBase();
  draft = publish(verified);
}
const output = {
  ...verified,
  draft,
  localChecks: "passed",
  critic: "approved",
  remoteGate: draft ? await checkGate(draft, verified.sha) : null,
  issueResolution: "unconfirmed",
  mergeAllowed: false,
};
writeFileSync(
  join(dir, draft ? "draft.json" : "result.json"),
  JSON.stringify(output, null, 2) + "\n",
);
appendFileSync(
  join(dir, "events.jsonl"),
  JSON.stringify({
    at: new Date().toISOString(),
    event: "local-review-passed",
    ...output,
  }) + "\n",
);
console.log(output);
