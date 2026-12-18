import { cleanup } from "./fork-policy.js";
export interface Issue {
  members?: Issue[];
  key: string;
  rule: string;
  file: string;
  line: number;
  severity: string;
  effort: number;
  message: string;
  kind: string;
}

const forbidden =
  /(?:config|auth|migration|payment|security|generated|secret|public)/i;
const tests = /(?:^|[._-])(?:tests?|specs?|__tests__)(?:[._-]|$)/i;
const safeSegment = /^[A-Za-z0-9_.-]+$/;

function pathReason(file: string): string | undefined {
  const parts = file.split("/");
  if (
    !parts.every(
      (part) =>
        safeSegment.test(part) &&
        !part.startsWith(".") &&
        !part.endsWith(".") &&
        !part.includes(".."),
    )
  )
    return "Unsafe relative POSIX path";
  if (parts[0] !== "src" || parts.length < 2)
    return "Outside private src/ tree";
  if (!file.endsWith(".ts")) return "Not a TypeScript source file";
  if (/\.d\.ts$/i.test(file)) return "TypeScript declaration file";
  if (parts.some((part) => /^(api|api\.ts|index\.ts|main\.ts)$/i.test(part)))
    return "Public API entrypoint";
  if (parts.some((part) => tests.test(part))) return "Test file or directory";
  const match = file.match(forbidden);
  if (match) return `Restricted path: ${match[0]}`;
  return undefined;
}

export function playgroundSort(issue: Issue) {
  return (
    issue.kind === "BUG" &&
    issue.rule === "typescript:S2871" &&
    issue.file === "src/summary.ts" &&
    issue.line > 0 &&
    severities.includes(issue.severity)
  );
}

function skipReason(
  issue: Issue,
  playground: boolean,
  monorepo: boolean,
): string | undefined {
  if (playground && playgroundSort(issue)) return undefined;
  if (issue.kind !== "CODE_SMELL") return "Not a CODE_SMELL";
  if (monorepo && issue.rule === "typescript:S7773") {
    if (issue.line < 1 || !severities.includes(issue.severity))
      return "Missing location or severity";
    if (cleanup(issue)) return undefined;
    const relative = issue.file.replace(/^pkgs\/core\/src\//, "src/");
    if (relative.endsWith(".tp.ts")) return "Template: edit at source only";
    const exclusion = pathReason(relative);
    if (exclusion) return exclusion;
    if (/Number\.is(NaN|Finite)/.test(issue.message))
      return "Human review: coercion behavior may change";
    if (!/Number\.(NaN|parseInt|parseFloat)\x60/.test(issue.message))
      return "Human review: inspect numeric semantics";
    return undefined;
  }
  if (!["typescript:S1128", "typescript:S7772"].includes(issue.rule))
    return "Rule outside cleanup policy";
  if (issue.line < 1) return "Missing source line";
  if (!severities.includes(issue.severity)) return "Unknown severity";
  return pathReason(
    monorepo ? issue.file.replace(/^pkgs\/core\/src\//, "src/") : issue.file,
  );
}

// Eligibility permits inspection only, never automatic modification.
export function triage(
  issues: Issue[],
  playground = false,
  monorepo = false,
): {
  eligible: Issue[];
  skipped: { key: string; reason: string }[];
} {
  const eligible: Issue[] = [];
  const skipped: { key: string; reason: string }[] = [];
  for (const issue of issues) {
    const reason = skipReason(issue, playground, monorepo);
    if (reason !== undefined) skipped.push({ key: issue.key, reason });
    else eligible.push(issue);
  }
  return { eligible, skipped };
}

const severities = ["INFO", "MINOR", "MAJOR", "CRITICAL", "BLOCKER"];

export function compareIssues(a: Issue, b: Issue): number {
  return (
    severities.indexOf(b.severity) - severities.indexOf(a.severity) ||
    b.effort - a.effort ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
}

export function plan(
  eligible: Issue[],
  limit: number,
): {
  tasks: { id: string; issue: Issue }[];
  deferred: string[];
} {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new RangeError("limit must be an integer from 1 to 50");

  const tasks: { id: string; issue: Issue }[] = [];
  const deferred: string[] = [];
  const files = new Set<string>();

  for (const issue of [...eligible].sort(compareIssues)) {
    if (tasks.length >= limit || files.has(issue.file)) {
      deferred.push(issue.key);
      continue;
    }
    files.add(issue.file);
    tasks.push({ id: `inspect:${issue.key}`, issue });
  }
  return { tasks, deferred };
}
