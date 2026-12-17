import { retryRead } from "./retry.js";
export const defaults = {
  minutes: 370,
  interval: 10,
  maxReads: 420,
  retries: 2,
  failureLimit: 2,
  cooldown: 3,
  maxTasks: 3,
};
export type Policy = typeof defaults;
export function parsePolicy(value: unknown): Policy {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected a policy object");
  const config = { ...defaults };
  const caps: Policy = {
    minutes: 720,
    interval: 60,
    maxReads: 2000,
    retries: 5,
    failureLimit: 10,
    cooldown: 12,
    maxTasks: 50,
  };
  for (const [key, n] of Object.entries(value)) {
    if (!Object.hasOwn(defaults, key)) throw Error("Unknown policy: " + key);
    const k = key as keyof Policy;
    if (!Number.isInteger(n) || n < (k === "retries" ? 0 : 1) || n > caps[k])
      throw Error("Invalid " + key);
    config[k] = n;
  }
  if (config.interval > config.minutes) throw Error("Interval exceeds shift");
  return config;
}
export type Breakers = Record<string, { failures: number; until: number }>;
export function recordOutcome(
  breakers: Breakers,
  id: string,
  success: boolean,
  cycle: number,
  policy: Policy,
) {
  if (success) {
    delete breakers[id];
    return;
  }
  const failures = (breakers[id]?.failures ?? 0) + 1;
  breakers[id] = {
    failures,
    until: failures >= policy.failureLimit ? cycle + policy.cooldown + 1 : 0,
  };
}

export function limitedRead(
  policy: Policy,
  state: { reads: number; retries: number },
  deadline: number,
  save: () => void,
  log: (line: string) => void,
  request = fetch,
): typeof fetch {
  return async (url, init) =>
    retryRead(
      async () => {
        if (state.reads >= policy.maxReads)
          throw Error("Read budget exhausted");
        if (
          typeof url !== "string" ||
          !["https://sonarcloud.io", "https://api.github.com"].includes(
            new URL(url).origin,
          ) ||
          (init?.method ?? "GET") !== "GET" ||
          init?.body ||
          init?.headers
        )
          throw Error("Unexpected monitor request");
        state.reads++;
        save(); // reserve before sending, including retries
        const response = await request(url, {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw Error("HTTP " + response.status);
        }
        return response;
      },
      policy.retries,
      deadline,
      (attempt, ms) => {
        state.retries++;
        save();
        log("retry " + attempt + " after " + ms + " ms");
      },
    );
}
