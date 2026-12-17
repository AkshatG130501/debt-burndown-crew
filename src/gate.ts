import { target } from "./playground.js";

type Remote = {
  state: "unavailable" | "failed" | "passed" | "pending";
  detail: string;
};

export async function checkGate(
  url: string,
  sha: string,
  request = fetch,
): Promise<Remote> {
  const match =
    /^https:\/\/github\.com\/AkshatG130501\/debt-burndown-playground\/pull\/(\d+)$/.exec(
      url,
    );
  if (!match) throw Error("Unexpected PR URL");
  const number = match[1];
  const get = async (path: string) => {
    const res = await request("https://sonarcloud.io/api/" + path, {
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!res.ok) throw Error("SonarQube returned HTTP " + res.status);
    return res.json();
  };
  try {
    const listing = await get("project_pull_requests/list?project=" + target);
    const scan = listing.pullRequests.find(
      (pr: { key: string }) => pr.key === number,
    );
    if (!scan)
      return {
        state: "unavailable",
        detail: "No PR analysis found. Keep draft pending human review.",
      };
    if (scan.commit?.sha !== sha || scan.base !== "main")
      return {
        state: "pending",
        detail: "Scan not tied to the candidate SHA and base.",
      };
    const status = scan.status?.qualityGateStatus;
    if (status === "ERROR")
      return { state: "failed", detail: "Candidate quality gate failed." };
    if (status !== "OK")
      return { state: "pending", detail: "No candidate quality gate result." };
    return {
      state: "passed",
      detail:
        "New-code gate only. Existing issue resolution still needs independent confirmation.",
    };
  } catch {
    return {
      state: "unavailable",
      detail: "Unable to read PR analysis. No remote approval.",
    };
  }
}
