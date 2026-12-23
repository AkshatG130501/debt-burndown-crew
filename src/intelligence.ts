import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import ts from "typescript";
import { revision, forkRepo } from "./fork-policy.js";

import { parserFile } from "./batch.js";
export function analyzeModule(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const functions: string[] = [],
    calls: { line: number; owner: string; expression: string }[] = [];
  let shadowed = false;
  function visit(node: ts.Node, owner: string) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      owner = node.name.text;
      functions.push(owner);
    }
    if (
      ts.isIdentifier(node) &&
      ["parseInt", "Number"].includes(node.text) &&
      "name" in node.parent &&
      node.parent.name === node
    )
      shadowed = true;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "parseInt"
    ) {
      calls.push({
        line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
        owner,
        expression: node.getText(tree),
      });
    }
    ts.forEachChild(node, (n) => visit(n, owner));
  }
  visit(tree, "module");
  return { functions, calls, shadowed };
}

export function impact(graph: Map<string, string[]>, file: string) {
  const reverse = new Map<string, string[]>();
  for (const [from, imports] of graph)
    for (const dep of imports) {
      const users = reverse.get(dep) ?? [];
      users.push(from);
      reverse.set(dep, users);
    }
  const seen = new Set([file]);
  for (const path of seen)
    for (const user of reverse.get(path) ?? []) seen.add(user);
  seen.delete(file);
  return {
    dependencies: graph.get(file) ?? [],
    callers: [...new Set(reverse.get(file) ?? [])].sort((a, b) =>
      a.localeCompare(b, "en"),
    ),
    affected: seen.size,
    tests: [...seen]
      .filter((f) => /(?:^|\/|\.)(?:test|spec)\.tsx?$/.test(f))
      .sort((a, b) => a.localeCompare(b, "en")),
  };
}

// Read only committed source blobs. Repository scripts and untracked files are never loaded.
export function inspectRepository(root: string, target = parserFile) {
  const git = (args: string[], input?: string) =>
    execFileSync("/usr/bin/git", args, {
      cwd: root,
      input,
      maxBuffer: 96 * 1024 * 1024,
    });
  const files = git(["ls-tree", "-r", "--name-only", "-z", revision])
    .toString()
    .split("\0")
    .filter(Boolean);
  const packages = files.filter((f) => /^pkgs\/[^/]+\/package\.json$/.test(f));
  const sources = files.filter((f) =>
    /^pkgs\/core\/src\/[\w./-]+\.tsx?$/.test(f),
  );
  const paths = [...packages, ...sources];
  const bytes = git(
    ["cat-file", "--batch"],
    paths.map((f) => revision + ":" + f + "\n").join(""),
  );
  let offset = 0;
  const graph = new Map<string, string[]>(),
    names: string[] = [];
  let source = "",
    doubleQuotes = 0,
    singleQuotes = 0,
    explicit = 0,
    imports = 0;
  for (const file of paths) {
    const nl = bytes.indexOf(10, offset);
    const header = bytes.toString("utf8", offset, nl).split(" ");
    if (header[1] !== "blob") throw Error("Missing committed module");
    const size = Number(header[2]),
      code = bytes.toString("utf8", nl + 1, nl + 1 + size);
    offset = nl + size + 2;
    if (file.endsWith("package.json")) {
      names.push(JSON.parse(code).name);
      continue;
    }
    if (file === target) source = code;
    const deps: string[] = [];
    for (const ref of ts.preProcessFile(code, true, true).importedFiles) {
      if (!ref.fileName.startsWith(".")) continue;
      imports++;
      if (ref.fileName.endsWith(".ts")) explicit++;
      if (code[ref.pos] === '"') doubleQuotes++;
      if (code[ref.pos] === "'") singleQuotes++;
      deps.push(posix.join(posix.dirname(file), ref.fileName));
    }
    graph.set(file, deps);
  }
  if (!source) throw Error("Target module missing");
  const module = analyzeModule(target, source);
  const info = {
    repo: forkRepo,
    revision,
    packages: names,
    manager: files.includes("pnpm-lock.yaml") ? "pnpm" : "unknown",
    modules: sources.length,
    conventions: { imports, explicit, doubleQuotes, singleQuotes },
    file: target,
    ...module,
    ...impact(graph, target),
  };
  return { info, source };
}
