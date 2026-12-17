import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup } from "./fork-policy.js";
import { dir, ensureBase, event, limits } from "./fork-run.js";
import { checkAccount, recover } from "./fork-publish.js";
import { Ledger } from "./ledger.js";
const ledger = new Ledger(dir);
try {
  checkAccount();
  ensureBase();
  let drafts = 0;
  for (const key of readdirSync(dir)) {
    const file = join(dir, key, "verified.json");
    if (!/^[\w-]+$/.test(key) || !existsSync(file)) continue;
    const { issue } = JSON.parse(readFileSync(file, "utf8"));
    if (!cleanup(issue) || issue.key !== key) throw Error("Invalid receipt");
    const draft = recover(issue, ledger);
    if (draft) drafts++;
    console.log(key, draft?.url ?? "local only");
  }
  event(
    "recovery",
    "completed",
    drafts +
      " drafts confirmed · " +
      ledger.calls +
      " recorded calls · " +
      ledger.remaining(limits) +
      " available",
  );
} finally {
  ledger.close();
}
