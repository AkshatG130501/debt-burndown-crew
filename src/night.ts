import {
  readFileSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { parsePolicy } from "./night-policy.js";
import { monitor } from "./monitor.js";
const [, , id, config = "shift.json", startAt] = process.argv;
if (!id || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id))
  throw Error("Use npm run night -- <id> [config.json] [ISO timestamp]");
const filename = readdirSync(".").find(
  (name) => name === config && /^[\w-]+\.json$/.test(name),
);
if (!filename || !lstatSync(filename).isFile())
  throw Error("Use a policy JSON file in the project directory");
const policy = parsePolicy(JSON.parse(readFileSync(filename, "utf8")));
const dir = join("runs", "night-" + id);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const lock = join(dir, "owner.pid");
if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, "utf8"));
  try {
    process.kill(pid, 0);
    throw Error("Run already active");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    unlinkSync(lock);
  }
}
writeFileSync(lock, String(process.pid), { flag: "wx" });
try {
  if (startAt && !existsSync(join(dir, "shift.json"))) {
    const delay = Date.parse(startAt) - Date.now();
    if (!Number.isFinite(delay) || delay > 86400000)
      throw Error("Schedule within 24 hours");
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  console.log("Read-only monitoring: " + dir);
  await monitor(dir, id, policy);
} finally {
  unlinkSync(lock);
}
