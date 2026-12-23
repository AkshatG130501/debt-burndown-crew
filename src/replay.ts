import { decide, type Context, type Decision } from "./decisions.js";
import type { Issue } from "./triage.js";
type State = ReturnType<Context["inspect"]>;
export type SavedPlan = {
  rows: Decision[];
  slots: number;
  calls: number;
  replayVersion?: number;
  replayInput?: {
    issues: Issue[];
    open: string[];
    occupied: string[];
    cap: number;
    states: Record<string, State>;
  };
};
export function replayPlan(saved: SavedPlan) {
  if (saved.replayVersion !== undefined && saved.replayVersion !== 1)
    throw Error("Unsupported replay schema");
  for (const value of [saved.slots, saved.calls])
    if (!Number.isSafeInteger(value) || value < 0)
      throw Error("Invalid replay budget");
  if (saved.replayVersion === 1) {
    const input = saved.replayInput;
    if (!input || input.issues.some((i) => !Object.hasOwn(input.states, i.key)))
      throw Error("Incomplete replay state");
    const keys = input.issues
      .flatMap((i) => (i.members ?? [i]).map((m) => m.key))
      .sort((a, b) => a.localeCompare(b, "en"));
    if (
      JSON.stringify(keys) !==
      JSON.stringify(
        saved.rows.map((r) => r.key).sort((a, b) => a.localeCompare(b, "en")),
      )
    )
      throw Error("Replay members differ from recorded decisions");
    return {
      ...decide(input.issues, {
        ...input,
        slots: saved.slots,
        calls: saved.calls,
        open: new Set(input.open),
        occupied: new Set(input.occupied),
        inspect: (i) => input.states[i.key],
      }),
      mode: "captured" as const,
    };
  }
  if (saved.rows.some((r) => r.batch))
    throw Error("Legacy batch snapshot lacks reproducible inputs");
  const drafts = new Map(saved.rows.map((r) => [r.key, r.draft]));
  const issues = saved.rows.map((r) => ({ ...r, kind: "CODE_SMELL" }));
  return {
    ...decide(issues, {
      slots: saved.slots,
      calls: saved.calls,
      cap: 2,
      open: new Set(issues.map((i) => i.key)),
      occupied: new Set(),
      inspect: (i) => ({
        verified: false,
        claimed: false,
        proposal: false,
        failed: false,
        pending: false,
        draft: drafts.get(i.key),
      }),
    }),
    mode: "legacy approximation" as const,
  };
}
