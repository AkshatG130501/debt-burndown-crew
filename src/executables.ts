import { homedir } from "node:os";
import { join } from "node:path";
// Resolve tools from explicit installation locations, never from a mutable PATH.
export const githubCLI =
  process.platform === "darwin" ? "/opt/homebrew/bin/gh" : "/usr/bin/gh";
export const tirionCLI = join(homedir(), ".local", "bin", "tirion");
