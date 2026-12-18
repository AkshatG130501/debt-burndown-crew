import { createHash } from "node:crypto";
import type { Issue } from "./triage.js";
import type { inspectRepository } from "./intelligence.js";

export const parserFile = "pkgs/core/src/parse/_lib/utils.ts";
const positions = [35, 59, 60, 61];
const originals = [
  "value: parseInt(matchResult[0], 10),",
  "const hours = matchResult[2] ? parseInt(matchResult[2], 10) : 0;",
  "const minutes = matchResult[3] ? parseInt(matchResult[3], 10) : 0;",
  "const seconds = matchResult[5] ? parseInt(matchResult[5], 10) : 0;",
];

export function batchOf(raw: Issue[]): Issue | undefined {
  const members = [...raw].sort((a, b) => a.line - b.line);
  if (
    members.length !== positions.length ||
    new Set(members.map((m) => m.key)).size !== members.length ||
    members.some(
      (m, n) =>
        m.members !== undefined ||
        m.file !== parserFile ||
        m.line !== positions[n] ||
        m.rule !== "typescript:S7773" ||
        m.message !== "Prefer `Number.parseInt` over `parseInt`." ||
        m.kind !== "CODE_SMELL" ||
        m.severity !== "MINOR" ||
        typeof m.key !== "string" ||
        !/^[A-Za-z0-9_-]+$/.test(m.key) ||
        !Number.isSafeInteger(m.effort) ||
        m.effort < 0,
    )
  )
    return;
  const key =
    "batch-" +
    createHash("sha256")
      .update(JSON.stringify(members.map((m) => [m.key, m.line])))
      .digest("hex")
      .slice(0, 24);
  return {
    ...members[0],
    key,
    members,
    effort: members.reduce((sum, m) => sum + m.effort, 0),
  };
}
export function validBatch(i: Issue) {
  if (!Array.isArray(i.members)) return false;
  const expected = batchOf(i.members);
  return (
    !!expected &&
    i.key === expected.key &&
    i.line === expected.line &&
    i.file === expected.file &&
    i.kind === expected.kind &&
    i.rule === expected.rule &&
    i.message === expected.message &&
    i.effort === expected.effort &&
    i.severity === expected.severity &&
    i.members.every((m, n) => m.line === positions[n])
  );
}
export function batchLines(i: Issue, source: string) {
  if (!validBatch(i)) throw Error("Invalid batch");
  const lines = source.split("\n");
  return positions.map((line, n) => {
    const before = lines[line - 1]?.trim();
    if (before !== originals[n]) throw Error("Parser source changed");
    return {
      line,
      before,
      after: before.replace("parseInt", "Number.parseInt"),
    };
  });
}
export function patchBatch(i: Issue, source: string, answer: string) {
  const changes = batchLines(i, source);
  if (answer !== changes.map((change) => change.after).join("\n"))
    throw Error("Expected all four exact replacements in source order");
  const lines = source.split("\n");
  for (const { line, before, after } of changes)
    lines[line - 1] = lines[line - 1].replace(before, after);
  return lines.join("\n");
}
export function groupFindings(
  issues: Issue[],
  intel: {
    source: string;
    info: Pick<
      ReturnType<typeof inspectRepository>["info"],
      "file" | "tests" | "shadowed" | "calls"
    >;
  },
) {
  const { info, source } = intel;
  const group = issues.filter((i) => i.file === parserFile);
  const batch = batchOf(group);
  if (
    !batch ||
    info.file !== parserFile ||
    info.shadowed ||
    info.calls.length !== 4 ||
    !info.tests.includes("pkgs/core/src/parse/test.ts") ||
    info.calls.some(
      (c, n) =>
        c.line !== positions[n] ||
        c.owner !== (n ? "parseTimezonePattern" : "parseNumericPattern") ||
        !originals[n].includes(c.expression),
    )
  )
    return issues;
  batchLines(batch, source);
  if (issues.some((i) => i.key === batch.key))
    throw Error("Batch identity collision");
  return [...issues.filter((i) => i.file !== parserFile), batch];
}
export function allOpen(i: Issue, open: Set<string>) {
  return (i.members ?? [i]).every((m) => open.has(m.key));
}
