import { discover } from "./discovery.js";
import { randomUUID } from "node:crypto";
const [, , id = randomUUID(), limit = "3"] = process.argv;
if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) throw Error("Invalid run ID");
const dir = "runs/" + id;
console.error("Discovery directory: " + dir);
console.log(JSON.stringify(await discover(dir, Number(limit)), null, 2));
