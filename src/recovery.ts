import { branchFor, forkRepo, revision } from "./fork-policy.js";
import type { Issue } from "./triage.js";
import { Ledger, atomicJSON } from "./ledger.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
type Ref = { repo: { full_name: string }; ref: string; sha: string };
type Pull = {
  number: number;
  draft: boolean;
  state: string;
  head: Ref;
  base: Ref;
};
export function reconcile(
  ledger: Ledger,
  issue: Issue,
  sha: string,
  prs: Pull[],
) {
  const prior = ledger.get(issue);
  const path = join(ledger.dir, issue.key, "draft.json");
  const receipt = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : undefined;
  if (prior?.sha && prior.sha !== sha) throw Error("Candidate SHA changed");
  if (prs.length === 0) {
    if (receipt || prior?.phase === "creating" || prior?.phase === "draft")
      throw Error("Unconfirmed draft. Inspect GitHub before retrying");
    return;
  }
  const [pr] = prs;
  if (
    prs.length !== 1 ||
    pr.base.repo.full_name !== forkRepo ||
    pr.base.ref !== "main" ||
    pr.base.sha !== revision ||
    pr.head.repo.full_name !== forkRepo ||
    pr.head.ref !== branchFor(issue) ||
    pr.head.sha !== sha ||
    !pr.draft ||
    pr.state !== "open" ||
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    (receipt && (receipt.number !== pr.number || receipt.sha !== sha))
  )
    throw Error("Conflicting draft. Human review required");
  const record = {
    url: "https://github.com/" + forkRepo + "/pull/" + pr.number,
    sha,
    number: pr.number,
    remoteGate: "unverified",
    mergeAllowed: false,
  };
  ledger.record(issue, "draft", sha, pr.number);
  if (!receipt) atomicJSON(path, record);
  return record;
}
