import { fork } from "./scout.js";
export type FileMetric = {
  path: string;
  cognitive: number | null;
  duplication: number | null;
  lines: number | null;
};
export type Batch = {
  revision: string;
  page: number;
  total: number;
  size: number;
  files: FileMetric[];
};
type Component = {
  path: string;
  measures: { metric: string; value: string }[];
};
function metric(entry: Component, key: string) {
  const raw = entry.measures.find((m) => m.metric === key)?.value;
  if (raw == null) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw Error("Invalid file metric");
  return value;
}
export async function inventory(
  get: typeof fetch,
  revision: string,
  previous: Batch[],
  windows: number,
): Promise<Batch | undefined> {
  const done = previous.filter((b) => b.revision === revision);
  const first = done[0];
  if (first && done.reduce((n, b) => n + b.files.length, 0) >= first.total)
    return;
  const read = async (page: number, size: number) => {
    const params = new URLSearchParams({
      component: fork,
      metricKeys: "ncloc,cognitive_complexity,duplicated_lines_density",
      qualifiers: "FIL",
      s: "path",
      branch: "main",
      ps: String(size),
      p: String(page),
    });
    return (
      await get("https://sonarcloud.io/api/measures/component_tree?" + params)
    ).json();
  };
  const total = first?.total ?? (await read(1, 1)).paging.total;
  if (!Number.isSafeInteger(total) || total < 1)
    throw Error("No measured files");
  const size = first?.size ?? Math.min(500, Math.ceil(total / windows));
  const page = done.length + 1;
  const response = await read(page, size);
  if (
    response.paging.total !== total ||
    response.paging.pageIndex !== page ||
    response.paging.pageSize !== size ||
    response.components.length !== Math.min(size, total - (page - 1) * size)
  )
    throw Error("Inconsistent file page");
  const paths = new Set(done.flatMap((b) => b.files.map((f) => f.path)));
  const files = response.components.map((component: Component) => {
    if (!component.path || paths.has(component.path))
      throw Error("Duplicate or missing path");
    paths.add(component.path);
    return {
      path: component.path,
      cognitive: metric(component, "cognitive_complexity"),
      duplication: metric(component, "duplicated_lines_density"),
      lines: metric(component, "ncloc"),
    };
  });
  const baseline = await (
    await get(
      "https://sonarcloud.io/api/project_analyses/search?project=" +
        fork +
        "&ps=1",
    )
  ).json();
  if (baseline.analyses?.[0]?.revision !== revision)
    throw Error("Analysis changed during read");
  return { revision, total, size, page, files };
}
