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

export function verifyReplacement(
  issue: Issue,
  source: string,
  replacement: string,
): string {
  if (forkLocale(issue) === undefined || typeof issue.line !== "number") {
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

  if (!ALLOWED_LINES.has(original)) {
    throw new Error("Unsupported source line");
  }

  const expected = original.replace("parseInt", "Number.parseInt");

  if (replacement !== expected) {
    throw new Error("Replacement must only qualify parseInt with Number");
  }

  lines[index] = rawLine.replace("parseInt", "Number.parseInt");
  return lines.join("\n");
}

export const forkRepo = "AkshatG130501/date-fns";
export const revision = "a9739fb3e5384a810e90d7376446f6d84ecc5029";
export const forkUrl = "https://github.com/" + forkRepo + ".git";

export function parseLimits(input: unknown) {
  const max = { tasks: 3, modelCalls: 10, minutes: 30, failures: 2 };
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Expected limits object");
  const limits = { ...max, minutes: 15, modelCalls: 6 };
  for (const [name, value] of Object.entries(input)) {
    const key = name as keyof typeof max;
    if (
      !Object.hasOwn(max, key) ||
      !Number.isInteger(value) ||
      value < (name === "modelCalls" ? 0 : 1) ||
      value > max[key]
    )
      throw Error("Invalid limit " + name);
    limits[key] = value;
  }
  return limits;
}

export function branchFor(issue: Issue) {
  const locale = forkLocale(issue);
  if (!locale) throw Error("Unsupported fork task");
  return "crew/ordinal-" + locale.toLowerCase() + "-" + issue.key;
}
