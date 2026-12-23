import { validBatch, patchBatch } from "./batch.js";
import type { Issue } from "./triage.js";

const MESSAGE = "Prefer `Number.parseInt` over `parseInt`.";
const FILE_PATTERN =
  /^pkgs\/core\/src\/locale\/(en-US|es|fr|de|it)\/_lib\/match\/index\.ts$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

const ALLOWED_LINES = new Set([
  "valueCallback: (value) => parseInt(value, 10),",
  "valueCallback: (value) => parseInt(value),",
  "return parseInt(value, 10);",
]);

export function forkLocale(issue: Issue): string | undefined {
  if (
    issue.kind !== "CODE_SMELL" ||
    issue.rule !== "typescript:S7773" ||
    issue.message !== MESSAGE ||
    typeof issue.file !== "string" ||
    typeof issue.key !== "string" ||
    !KEY_PATTERN.test(issue.key) ||
    typeof issue.line !== "number" ||
    !Number.isSafeInteger(issue.line) ||
    issue.line <= 0
  ) {
    return undefined;
  }

  return FILE_PATTERN.exec(issue.file)?.[1];
}

export function cleanup(issue: Issue) {
  if (issue.members !== undefined)
    return validBatch(issue)
      ? {
          symbol: "parseInt",
          subject: "numeric and time zone parsing",
          slug: "parse-helpers",
        }
      : undefined;
  const locale = forkLocale(issue);
  if (locale)
    return {
      symbol: "parseInt",
      subject: locale + " ordinal matching",
      slug: "ordinal-" + locale.toLowerCase(),
    };
  if (
    issue.kind === "CODE_SMELL" &&
    issue.rule === "typescript:S7773" &&
    issue.file === "pkgs/core/src/_lib/tp/index.ts" &&
    issue.line === 52 &&
    issue.message === "Prefer `Number.NaN` over `NaN`." &&
    typeof issue.key === "string" &&
    KEY_PATTERN.test(issue.key)
  )
    return {
      symbol: "NaN",
      subject: "invalid date construction",
      slug: "invalid-date",
    };
}

export function verifyReplacement(
  issue: Issue,
  source: string,
  replacement: string,
): string {
  if (issue.members) return patchBatch(issue, source, replacement);
  const rule = cleanup(issue);
  if (!rule || typeof issue.line !== "number") {
    throw new Error("Invalid fork issue");
  }

  if (
    typeof source !== "string" ||
    typeof replacement !== "string" ||
    /[\r\n\u2028\u2029]/.test(replacement) ||
    replacement !== replacement.trim()
  ) {
    throw new Error("Expected a single trimmed replacement line");
  }

  const lines = source.split("\n");
  const index = issue.line - 1;
  const rawLine = lines[index];

  if (rawLine === undefined) {
    throw new Error("Issue line is outside the source");
  }

  const hasCRLF = index < lines.length - 1 && rawLine.endsWith("\r");
  const line = hasCRLF ? rawLine.slice(0, -1) : rawLine;

  if (/[\r\u2028\u2029]/.test(line)) {
    throw new Error("Invalid source line");
  }

  const original = line.trim();

  if (
    rule.symbol === "NaN"
      ? original !== "return constructFrom(options?.in || date, NaN);"
      : !ALLOWED_LINES.has(original)
  ) {
    throw new Error("Unsupported source line");
  }

  const expected = original.replace(rule.symbol, "Number." + rule.symbol);

  if (replacement !== expected) {
    throw new Error(
      "Replacement must only qualify the approved global with Number",
    );
  }

  lines[index] = rawLine.replace(rule.symbol, "Number." + rule.symbol);
  return lines.join("\n");
}

export function assertApprovedPatch(
  issue: Issue,
  source: string,
  updated: string,
) {
  const lines = updated.split("\n");
  const replacement = (issue.members ?? [issue])
    .map((i) => lines[i.line - 1]?.trim())
    .join("\n");
  if (!replacement || verifyReplacement(issue, source, replacement) !== updated)
    throw Error("Candidate contains additional edits");
}

export const forkRepo = "AkshatG130501/date-fns";
export const revision = "a9739fb3e5384a810e90d7376446f6d84ecc5029";
export const forkUrl = "https://github.com/" + forkRepo + ".git";

export function parseLimits(input: unknown) {
  const max = {
    tasks: 3,
    modelCalls: 10,
    minutes: 30,
    failures: 2,
    spendCents: 10000,
    maxCallCents: 10000,
    readRetries: 3,
  };
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Expected limits object");
  const limits = {
    ...max,
    minutes: 15,
    modelCalls: 6,
    spendCents: 0,
    maxCallCents: 0,
    readRetries: 2,
  };
  for (const [name, value] of Object.entries(input)) {
    const key = name as keyof typeof max;
    if (
      !Object.hasOwn(max, key) ||
      !Number.isInteger(value) ||
      value <
        (["modelCalls", "spendCents", "maxCallCents", "readRetries"].includes(
          name,
        )
          ? 0
          : 1) ||
      value > max[key]
    )
      throw Error("Invalid limit " + name);
    limits[key] = value;
  }
  return limits;
}

export function branchFor(issue: Issue) {
  const rule = cleanup(issue);
  if (!rule) throw Error("Unsupported fork task");
  return "crew/" + rule.slug + "-" + issue.key;
}
