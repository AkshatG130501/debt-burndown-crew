import { execFileSync } from "node:child_process";
import { realpathSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
export const pilot = resolve("runs/fork-pilot");
export const verificationPath = dirname(process.execPath) + ":/usr/bin:/bin";
const env = {
  PATH: verificationPath,
  HOME: join(pilot, "env"),
  CI: "1",
  TZ: "UTC",
  LANG: "C",
  NO_COLOR: "1",
};
const examplesByLocale = {
  "en-US": "nd",
  es: "º",
  fr: "ème",
  de: ".",
  it: "º",
};
const locales = Object.keys(examplesByLocale);
const modules = locales.map(
  (locale) => "src/locale/" + locale + "/_lib/match/index.ts",
);
modules.push("src/_lib/tp/index.ts", "src/parse/_lib/utils.ts");
function invoke(
  cwd: string,
  bin: string,
  args: string[],
  file: string,
  deadline: number,
) {
  const timeout = Math.min(180000, deadline - Date.now());
  if (timeout <= 0) throw Error("Execution deadline");
  try {
    const result = execFileSync(bin, args, {
      cwd,
      env,
      timeout,
      encoding: "utf8",
      maxBuffer: 4_000_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    writeFileSync(file, result);
    return result;
  } catch (e) {
    const output = e as { stdout?: string; stderr?: string };
    writeFileSync(file, (output.stdout ?? "") + "\n" + (output.stderr ?? ""));
    throw Error("Verification failed: " + file.split("/").at(-1));
  }
}

export function install(cwd: string, dir: string, end: number) {
  invoke(
    cwd,
    join(pilot, "env/node_modules/.bin/pnpm"),
    [
      "install",
      "--prefer-offline",
      "--ignore-scripts",
      "--frozen-lockfile",
      "--store-dir",
      join(pilot, "store"),
    ],
    join(dir, "install.log"),
    end,
  );
}

type Suite = {
  name: string;
  assertionResults: { fullName: string; status: string }[];
};
export function verifyCore(cwd: string, dir: string, end: number) {
  mkdirSync(dir, { recursive: true });
  const core = realpathSync(join(cwd, "pkgs/core"));
  const run = (bin: string, args: string[], name: string) =>
    invoke(core, bin, args, join(dir, name), end);
  run(
    "node_modules/.bin/tsc",
    [
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "es2022",
      "--lib",
      "esnext,dom",
      "--module",
      "nodenext",
      "--allowImportingTsExtensions",
      ...modules,
    ],
    "types.log",
  );
  const examples = run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import assert from "node:assert/strict";
 const out=[];
 for(const [locale,suffix] of ${JSON.stringify(Object.entries(examplesByLocale))}){
  const {match}=await import("./src/locale/"+locale+"/_lib/match/index.ts");
  for(const input of ["","x","-1","0","003","002"+suffix+" day","999999999","12.5","42 rest","３","00123abc"]){
    const result=match.ordinalNumber(input);
    if(input==="002"+suffix+" day") assert.deepEqual(result,{value:2,rest:" day"});
    if(input==="x") assert.equal(result,null);
    out.push([locale,input,result]);
  }
 }
 // Force the documented RangeError path without requiring native Temporal.
 globalThis.Temporal={Instant:{fromEpochMilliseconds(){throw new RangeError()}}};
 const {toTpInstant}=await import("./src/_lib/tp/index.ts");
 class CustomDate extends Date {}
 for(const date of [new Date(0),new CustomDate(NaN),0,"invalid"]){
   const [instant,invalid]=toTpInstant(date);
   assert.equal(instant,null);
   assert.ok(invalid instanceof Date && Number.isNaN(invalid.getTime()));
   assert.equal(invalid instanceof CustomDate,date instanceof CustomDate);
   out.push(["invalid",invalid.constructor.name,invalid.toString()]);
 }
 const [,custom]=toTpInstant(0,{in:value=>new CustomDate(value)});
 assert.ok(custom instanceof CustomDate && Number.isNaN(custom.getTime()));
 out.push(["context",custom.toString()]);
 const {parseNumericPattern,parseTimezonePattern}=await import("./src/parse/_lib/utils.ts");
 const {timezonePatterns}=await import("./src/parse/_lib/constants.ts");
 for (const [input,value,rest] of [["003day",3,"day"],["0",0,""],["-002x",-2,"x"],["123456789",123456789,""],["",null],["x",null],["３",null]]) {
   const actual=parseNumericPattern(/^-?[0-9]+/,input);
   assert.deepEqual(actual,value===null?null:{value,rest});
   out.push([input,actual]);
 }
 for (const [pattern,input,value,rest] of [
  ["extendedOptionalSeconds","+02:03:04rest",7384000,"rest"],
  ["extendedOptionalSeconds","-01:30",-5400000,""],
  ["extendedOptionalSeconds","Ztail",0,"tail"],
  ["basicOptionalSeconds","-001530",-930000,""],
  ["basicOptionalMinutes","+07",25200000,""],
  ["extended","+00:00",0,""],["extended","-00:00",-0,""],
  ["extended","+07",null],["basic","",null],["extended","junk",null]
 ]){
   const actual=parseTimezonePattern(timezonePatterns[pattern],input);
   assert.deepEqual(actual,value===null?null:{value,rest});
   out.push([input,actual]);
 }
 console.log(JSON.stringify(out));`,
    ],
    "ordinals.json",
  );
  const report = join(dir, "suite.json");
  const coverage = join(dir, "coverage");
  run(
    "node_modules/.bin/vitest",
    [
      "run",
      "--project",
      "main",
      "--maxWorkers=2",
      "--coverage.enabled",
      "--coverage.provider=v8",
      "--coverage.include=src/locale/{" +
        locales.join(",") +
        "}/_lib/match/index.ts",
      "--coverage.include=src/_lib/tp/index.ts",
      "--coverage.include=src/parse/_lib/utils.ts",
      "--coverage.reporter=json-summary",
      "--coverage.reportsDirectory=" + coverage,
      "--reporter=json",
      "--outputFile=" + report,
    ],
    "suite.log",
  );
  const suite = JSON.parse(readFileSync(report, "utf8"));
  if (
    !suite.success ||
    suite.numFailedTests ||
    !suite.numPassedTests ||
    suite.snapshot.failure
  )
    throw Error("Baseline or candidate failures");
  const outcomes = suite.testResults
    .flatMap((row: Suite) =>
      row.assertionResults.map((a) =>
        [row.name.slice(core.length), a.fullName, a.status].join("|"),
      ),
    )
    .sort((a: string, b: string) => a.localeCompare(b, "en"));
  const summary = JSON.parse(
    readFileSync(join(coverage, "coverage-summary.json"), "utf8"),
  );
  const scores = modules.flatMap((file) =>
    ["lines", "functions", "branches", "statements"].map((key) => {
      const score = summary[join(core, file)]?.[key]?.pct;
      if (!Number.isFinite(score)) throw Error("Missing coverage");
      return score as number;
    }),
  );
  return {
    outcomes,
    scores,
    examples,
    cases: JSON.parse(examples).length as number,
    passed: suite.numPassedTests as number,
    pending: suite.numPendingTests as number,
  };
}
export function compare(
  before: ReturnType<typeof verifyCore>,
  after: ReturnType<typeof verifyCore>,
) {
  if (before.examples !== after.examples)
    throw Error("Direct behavior changed");
  if (JSON.stringify(before.outcomes) !== JSON.stringify(after.outcomes))
    throw Error("Test set or outcomes changed");
  if (
    before.scores.length !== after.scores.length ||
    before.scores.some((n, i) => after.scores[i] < n)
  )
    throw Error("Coverage regression");
}
