import type { Issue } from "./triage.js";

export const project = "AkshatG130501_debt-burndown-crew";
export const fork = "AkshatG130501_date-fns";
const organization = "akshatg130501";

function record(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x))
    throw Error("Invalid SonarQube response");
  return x as Record<string, unknown>;
}

function field(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || !value.trim())
    throw Error("Missing SonarQube field: " + key);
  return value;
}

function minutes(raw: unknown): number {
  if (typeof raw !== "string") return 0;
  const match = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)min)?$/.exec(raw);
  if (!match) return 0;
  const [, days, hours, mins] = match;
  return Number(days || 0) * 480 + Number(hours || 0) * 60 + Number(mins || 0);
}

function normalize(raw: unknown, project: string): Issue {
  const row = record(raw);
  const component = field(row, "component");
  if (
    row.project !== project ||
    !(component === project || component.startsWith(project + ":"))
  )
    throw Error("Unexpected SonarQube project");
  return {
    key: field(row, "key"),
    rule: field(row, "rule"),
    kind: field(row, "type"),
    file: component.slice(project.length + 1),
    severity: field(row, "severity"),
    line:
      typeof row.line === "number" && Number.isSafeInteger(row.line)
        ? row.line
        : 0,
    effort: minutes(row.effort),
    message: field(row, "message"),
  };
}

export async function scout(
  request = fetch,
  target = project,
): Promise<Issue[]> {
  const pageSize = target === fork ? 500 : 100;
  const issues = new Map<string, Issue>();
  let total: number | undefined;
  for (let page = 1; page <= 100; page++) {
    const params = new URLSearchParams({
      organization,
      componentKeys: target,
      ...(target === fork ? { types: "CODE_SMELL" } : {}),
      branch: "main",
      resolved: "false",
      ps: String(pageSize),
      p: String(page),
    });
    const res = await request(
      "https://sonarcloud.io/api/issues/search?" + params,
      {
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!res.ok) throw Error("SonarQube returned HTTP " + res.status);
    const body = record(await res.json());
    const paging = record(body.paging);
    if (
      paging.pageIndex !== page ||
      paging.pageSize !== pageSize ||
      typeof paging.total !== "number" ||
      !Number.isSafeInteger(paging.total) ||
      paging.total < 0 ||
      (total !== undefined && total !== paging.total)
    )
      throw Error("Invalid or changing pagination");
    total = paging.total;
    if (
      !Array.isArray(body.issues) ||
      body.issues.length !== Math.min(pageSize, total - issues.size)
    )
      throw Error("Incomplete issue page");
    for (const raw of body.issues) {
      const issue = normalize(raw, target);
      if (issues.has(issue.key))
        throw Error("Duplicate issue during pagination");
      issues.set(issue.key, issue);
    }
    if (issues.size === total) return [...issues.values()];
  }
  throw Error("SonarQube result exceeds 10000 issues; narrow the scope");
}
