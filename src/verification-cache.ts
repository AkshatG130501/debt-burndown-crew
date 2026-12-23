import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pilot, verifyCore } from "./fork-verify.js";
import { revision } from "./fork-policy.js";

type Result = ReturnType<typeof verifyCore>;
const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const artifactNames = [
  "types.log",
  "ordinals.json",
  "suite.json",
  "suite.log",
  "coverage",
];

// Hash actual installed bytes, including symlink targets, not just declared versions.
type HashIndex = Record<string, { stamp: string; hash: string }>;
export function contentDigest(
  paths: string[],
  end = Infinity,
  workspace = new Set<string>(),
  index: HashIndex = {},
) {
  const digest = createHash("sha256"),
    seen = new Set<string>();
  const add = (...values: string[]) => digest.update(JSON.stringify(values));
  function walk(path: string) {
    if (Date.now() >= end) throw Error("Cache fingerprint deadline");
    const stat = lstatSync(path, { bigint: true });
    add(path, String(stat.mode));
    if (stat.isSymbolicLink()) {
      add("link", readlinkSync(path));
      const real = realpathSync(path);
      if (workspace.has(real)) {
        add("workspace", real);
        return;
      }
      if (!seen.has(real)) walk(real);
      return;
    }
    if (seen.has(path)) return;
    seen.add(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        // Vitest and package-manager transient caches are not executable inputs.
        if (
          path.endsWith("/node_modules") &&
          [".vite", ".cache"].includes(name)
        )
          continue;
        walk(join(path, name));
      }
    } else if (stat.isFile()) {
      const stamp = [
        stat.dev,
        stat.ino,
        stat.size,
        stat.mtimeNs,
        stat.ctimeNs,
        stat.mode,
      ].join(":");
      let cached = index[path];
      if (
        !cached ||
        cached.stamp !== stamp ||
        !/^[a-f0-9]{64}$/.test(cached.hash)
      ) {
        cached = { stamp, hash: hash(readFileSync(path)) };
        const after = lstatSync(path, { bigint: true });
        if (
          [
            after.dev,
            after.ino,
            after.size,
            after.mtimeNs,
            after.ctimeNs,
            after.mode,
          ].join(":") !== stamp
        )
          throw Error("Verification input changed while hashing");
        index[path] = cached;
      }
      add("file", cached.hash);
    } else throw Error("Unsupported verification input");
  }
  paths.forEach((path) => walk(resolve(path)));
  return digest.digest("hex");
}
export function baselineIdentity(cwd: string, end: number) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 8_000_000,
    }).trim();
  if (
    git("rev-parse", "HEAD") !== revision ||
    git("status", "--porcelain", "--untracked-files=all")
  )
    throw Error("Baseline cache requires the clean pinned revision");
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  const workspace = new Set(
    files
      .filter(
        (file) => file.endsWith("/package.json") || file === "package.json",
      )
      .map((file) => resolve(cwd, file.slice(0, -"package.json".length))),
  );
  const dependencyRoots = [...workspace]
    .map((path) => join(path, "node_modules"))
    .filter(existsSync);
  const indexPath = join(pilot, "baseline-cache", "input-index.json");
  let index: HashIndex = {};
  try {
    const saved = JSON.parse(readFileSync(indexPath, "utf8"));
    if (
      saved.entries &&
      typeof saved.entries === "object" &&
      !Array.isArray(saved.entries) &&
      saved.digest === hash(JSON.stringify(saved.entries))
    )
      index = saved.entries;
  } catch {
    /* A damaged index triggers fresh content hashing. */
  }
  const key = hash(
    JSON.stringify({
      version: 1,
      cwd: realpathSync(cwd),
      revision,
      source: contentDigest(
        files.map((file) => join(cwd, file)),
        end,
      ),
      dependencies: contentDigest(dependencyRoots, end, workspace, index),
      node: contentDigest(
        [
          process.execPath,
          execFileSync("node", ["-p", "process.execPath"], {
            encoding: "utf8",
            env: { PATH: process.env.PATH },
            timeout: 5000,
          }).trim(),
        ],
        end,
        new Set(),
        index,
      ),
      runtime: process.versions,
      platform: process.platform,
      arch: process.arch,
      path: process.env.PATH,
      profile: contentDigest(
        [
          fileURLToPath(new URL("./fork-verify.ts", import.meta.url)),
          fileURLToPath(import.meta.url),
        ],
        end,
      ),
      environment: {
        CI: "1",
        TZ: "UTC",
        LANG: "C",
        NO_COLOR: "1",
        home: join(pilot, "env"),
      },
    }),
  );
  mkdirSync(join(pilot, "baseline-cache"), { recursive: true });
  const temporary = indexPath + ".tmp-" + process.pid;
  writeFileSync(
    temporary,
    JSON.stringify({ entries: index, digest: hash(JSON.stringify(index)) }),
  );
  renameSync(temporary, indexPath);
  return key;
}
function valid(result: Result) {
  return (
    result &&
    Number.isSafeInteger(result.passed) &&
    result.passed > 0 &&
    Number.isSafeInteger(result.pending) &&
    result.pending >= 0 &&
    Number.isSafeInteger(result.cases) &&
    result.cases > 0 &&
    Array.isArray(result.outcomes) &&
    result.outcomes.length > 0 &&
    result.outcomes.every((x) => typeof x === "string") &&
    Array.isArray(result.scores) &&
    result.scores.length > 0 &&
    result.scores.every((x) => Number.isFinite(x) && x >= 0 && x <= 100) &&
    typeof result.examples === "string" &&
    JSON.parse(result.examples).length === result.cases
  );
}
function artifacts(dir: string) {
  // Relative file names keep the manifest stable when an entry is moved atomically.
  const entries: [string, string][] = [];
  function walk(relative: string) {
    const path = join(dir, relative),
      stat = lstatSync(path);
    if (stat.isDirectory())
      readdirSync(path)
        .sort()
        .forEach((name) => walk(join(relative, name)));
    else if (stat.isFile()) entries.push([relative, hash(readFileSync(path))]);
    else throw Error("Invalid cache artifact");
  }
  artifactNames.forEach(walk);
  return hash(JSON.stringify(entries));
}
export function cachedBaseline(options: {
  cache: string;
  output: string;
  end: number;
  identity: () => string;
  verify: () => Result;
  log?: (message: string) => void;
}) {
  const { cache, output, end, identity, verify, log = () => {} } = options;
  const started = Date.now(),
    key = identity(),
    entry = join(cache, key);
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("Invalid baseline cache key");
  if (Date.now() >= end) throw Error("Verification deadline");
  let hit: { result: Result; verifiedAt: string } | undefined;
  try {
    const saved = JSON.parse(readFileSync(join(entry, "receipt.json"), "utf8"));
    if (
      saved.key === key &&
      valid(saved.result) &&
      saved.resultHash === hash(JSON.stringify(saved.result)) &&
      saved.artifacts === artifacts(entry)
    )
      hit = saved;
  } catch {
    /* Missing or corrupt entries are never evidence. */
  }
  mkdirSync(output, { recursive: true });
  if (hit) {
    if (identity() !== key || Date.now() >= end)
      throw Error("Baseline inputs changed during cache lookup");
    for (const name of artifactNames)
      cpSync(join(entry, name), join(output, name), { recursive: true });
    writeFileSync(
      join(output, "cache.json"),
      JSON.stringify({
        key,
        hit: true,
        verifiedAt: hit.verifiedAt,
        elapsedMs: Date.now() - started,
      }),
    );
    log(
      "Baseline cache hit " +
        key.slice(0, 12) +
        "; candidate checks still required",
    );
    return hit.result;
  }
  log("Baseline cache miss " + key.slice(0, 12));
  const result = verify();
  if (!valid(result)) throw Error("Invalid baseline result");
  if (identity() !== key || Date.now() >= end)
    throw Error("Baseline inputs changed during verification");
  const verifiedAt = new Date().toISOString();
  mkdirSync(cache, { recursive: true });
  const staging = entry + ".tmp-" + process.pid + "-" + Date.now();
  try {
    mkdirSync(staging);
    for (const name of artifactNames)
      cpSync(join(output, name), join(staging, name), { recursive: true });
    writeFileSync(
      join(staging, "receipt.json"),
      JSON.stringify({
        key,
        verifiedAt,
        result,
        resultHash: hash(JSON.stringify(result)),
        artifacts: artifacts(staging),
      }),
    );
    rmSync(entry, { recursive: true, force: true });
    renameSync(staging, entry);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  writeFileSync(
    join(output, "cache.json"),
    JSON.stringify({
      key,
      hit: false,
      verifiedAt,
      elapsedMs: Date.now() - started,
    }),
  );
  return result;
}
export function verifyBaseline(
  cwd: string,
  output: string,
  end: number,
  log?: (message: string) => void,
) {
  return cachedBaseline({
    cache: join(pilot, "baseline-cache"),
    output,
    end,
    identity: () => baselineIdentity(cwd, end),
    verify: () => verifyCore(cwd, output, end),
    log,
  });
}
