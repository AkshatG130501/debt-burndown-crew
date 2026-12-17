import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
export function usage(root: string) {
  const seen = new Set<string>();
  let input = 0,
    output = 0,
    cents = 0;
  for (const file of [
    "fork-pilot/phase3a.log",
    "auto-live.log",
    "fork-pilot/usage.log",
  ]) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const match =
        /^tirion: completed .*?, ([\d,]+) input and ([\d,]+) output tokens, \$(\d+\.\d+), session (sess_[\w-]+)/.exec(
          line,
        );
      if (!match || seen.has(match[4])) continue;
      seen.add(match[4]);
      input += Number(match[1].replaceAll(",", ""));
      output += Number(match[2].replaceAll(",", ""));
      cents += Math.round(Number(match[3]) * 100);
    }
  }
  return { input, output, cents, reported: seen.size };
}
