import { allOpen } from "./batch.js";
import type { Shift } from "./monitor.js";
import { cleanup, revision } from "./fork-policy.js";
import { fork } from "./scout.js";
import type { Issue } from "./triage.js";

export function checkpoint(s: Shift, now: number) {
  const last = s.cycles.filter((c) => c.ended).at(-1);
  const project = last?.projects.find((p) => p.key === fork);
  if (
    !last?.ended ||
    !project ||
    project.revision !== revision ||
    last.errors.length ||
    !Number.isFinite(Date.parse(last.ended)) ||
    Date.parse(last.ended) > now ||
    now - Date.parse(last.ended) > s.policy.interval * 60000 + 60000 ||
    s.status !== "running" ||
    now >= s.end
  )
    throw Error("Fresh successful monitor cycle at pinned revision required");
  return { index: last.index, open: new Set(project.open) };
}

export function candidates(
  issues: Issue[],
  open: Set<string>,
  occupied: Set<string>,
) {
  return issues.filter(
    (i) => cleanup(i) && allOpen(i, open) && !occupied.has(i.file),
  );
}

export type Hooks = {
  check: () => void | Promise<void>;
  current: () => Promise<Issue[]>;
  ready: (i: Issue) => boolean;
  remaining: () => number;
  hasProposal?: (i: Issue) => boolean;
  build: (i: Issue) => void;
  publish: (i: Issue) => void;
};
export async function execute(tasks: Issue[], hooks: Hooks) {
  if (
    tasks.length > 2 ||
    new Set(tasks.map((i) => i.file)).size !== tasks.length ||
    new Set(tasks.map((i) => i.key)).size !== tasks.length ||
    tasks.some((i) => !cleanup(i))
  )
    throw Error("Invalid autonomous queue");
  for (const issue of tasks) {
    await hooks.check();
    const fresh = async () => {
      const live = await hooks.current();
      if (!live.some((i) => JSON.stringify(i) === JSON.stringify(issue)))
        throw Error("Finding changed");
      await hooks.check();
    };
    await fresh();
    if (!hooks.ready(issue)) {
      if (hooks.remaining() < (hooks.hasProposal?.(issue) ? 1 : 2))
        throw Error("Insufficient proposal and review budget");
      hooks.build(issue);
    }
    await fresh();
    hooks.publish(issue);
  }
}
