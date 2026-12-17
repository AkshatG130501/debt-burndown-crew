import { playgroundSort, triage, type Issue } from "./triage.js";
import ts from "typescript";

export function removeCandidate(source: string, line: number): string {
  const file = ts.createSourceFile(
    "candidate.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  const diagnostics = (
    file as ts.SourceFile & {
      readonly parseDiagnostics: readonly ts.Diagnostic[];
    }
  ).parseDiagnostics;
  if (diagnostics.length !== 0) {
    throw new Error("Source contains syntax errors");
  }

  const starts = file.getLineStarts();
  if (!Number.isSafeInteger(line) || line < 1 || line > starts.length) {
    throw new Error("Invalid line number");
  }

  const start = starts[line - 1]!;
  const end = starts[line] ?? source.length;
  const text = source.slice(start, end);
  const statement = file.statements.find(
    (node) => node.getStart(file) >= start && node.getEnd() <= end,
  );

  if (
    !statement ||
    !ts.isImportDeclaration(statement) ||
    statement.modifiers?.length ||
    statement.attributes ||
    !ts.isStringLiteral(statement.moduleSpecifier) ||
    !["node:path", "node:util"].includes(statement.moduleSpecifier.text) ||
    text.trim() !== statement.getText(file)
  ) {
    throw new Error("Expected a standalone single-line Node import");
  }

  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    text,
  );
  for (
    let token = scanner.scan();
    token !== ts.SyntaxKind.EndOfFileToken;
    token = scanner.scan()
  ) {
    if (
      token === ts.SyntaxKind.SingleLineCommentTrivia ||
      token === ts.SyntaxKind.MultiLineCommentTrivia
    ) {
      throw new Error("Comments on the import line are not allowed");
    }
  }

  const clause = statement.importClause;
  const bindings = clause?.namedBindings;
  if (
    !clause ||
    clause.name ||
    !bindings ||
    !ts.isNamedImports(bindings) ||
    bindings.elements.length !== 1
  ) {
    throw new Error("Expected exactly one named import");
  }

  const specifier = bindings.elements[0]!;
  if (specifier.propertyName) {
    throw new Error("Aliased imports are not allowed");
  }

  const binding = specifier.name;
  let occurrences = 0;

  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && node.text === binding.text) {
      occurrences++;
    }
    ts.forEachChild(node, visit);
  }

  visit(file);
  if (occurrences !== 1) {
    throw new Error("Import binding is not demonstrably unused");
  }

  return source.slice(0, start) + source.slice(end);
}

// Only accept a pure string comparator on this specific Set<string> projection.
// JS default string ordering compares UTF-16 code units, independent of locale.
export function checkPatch(
  source: string,
  issue: Issue,
  proposed: string,
): string {
  const lines = source.split("\n");
  const index = issue.line - 1;
  let expected: string;
  if (playgroundSort(issue)) {
    const old = "  return { recoveredMinutes, pending: [...pending].sort() };";
    if (
      lines[index] !== old ||
      !source.includes("const pending = new Set<string>();")
    )
      throw Error("Unsupported sort site");
    lines[index] = old.replace(
      ".sort()",
      ".sort((a, b) => Number(a > b) - Number(a < b))",
    );
    expected = lines.join("\n");
  } else {
    if (!triage([issue]).eligible.length) throw Error("Outside cleanup policy");
    expected =
      issue.rule === "typescript:S7772"
        ? prefixBuiltin(source, issue.line)
        : removeCandidate(source, issue.line);
  }
  if (proposed !== expected || proposed === source)
    throw Error("Patch outside permitted edit");
  return proposed;
}

// Restrict the new rule to top-level static ESM imports of these two builtins.
function prefixBuiltin(source: string, line: number) {
  const file = ts.createSourceFile(
    "candidate.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  for (const node of file.statements) {
    if (!ts.isImportDeclaration(node) || !node.importClause || node.attributes)
      continue;
    const spec = node.moduleSpecifier;
    if (!ts.isStringLiteral(spec) || !["path", "util"].includes(spec.text))
      continue;
    const start = spec.getStart(file);
    if (
      file.getLineAndCharacterOfPosition(start).line + 1 !== line ||
      file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 !== line
    )
      continue;
    if (spec.getText(file).slice(1, -1) !== spec.text) continue;
    return source.slice(0, start + 1) + "node:" + source.slice(start + 1);
  }
  throw Error("Unsupported builtin import");
}
