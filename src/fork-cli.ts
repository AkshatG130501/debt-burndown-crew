import { run, dir } from "./fork-run.js";
import { Ledger } from "./ledger.js";
const ledger = new Ledger(dir);
try {
  await run(ledger);
} finally {
  ledger.close();
}
