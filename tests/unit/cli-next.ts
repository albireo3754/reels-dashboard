import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";

// Every command that src/agent/cli writes into a `next`, read from the source: most of them belong to a failure that no
// test can cause, so nothing else would notice one that writes.

/** What stands for a value that is only known when the command runs. */
const unknown = "VALUE";
/** These fill `next` from the tool records, which cli-rules.test.ts checks one by one. */
const fromRecords = ["call-guidance.ts", "call-wait.ts", "tool-ids.ts"];

type Found = { command: string; from: string };

const nameOf = (node: ts.Node | undefined) => (node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined);

/** `next` commands with the place each was written, and the entries this reader could not follow. */
export async function nextCommands(folder = "src/agent/cli") {
  const files = (await readdir(folder, { recursive: true })).filter((file) => file.endsWith(".ts") && !fromRecords.includes(file));
  const sources = await Promise.all(
    [...files.map((file) => path.join(folder, file)), "src/agent/tools/model/reads.ts"].map(async (file) =>
      ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest, true),
    ),
  );
  // Names declared at the top of any of the files; the same name twice in different files keeps both.
  const declared = new Map<string, ts.Node[]>();
  const declare = (name: string | undefined, node: ts.Node | undefined) => {
    if (name && node) declared.set(name, [...(declared.get(name) ?? []), node]);
  };
  for (const source of sources)
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement)) declare(statement.name?.text, statement);
      if (ts.isVariableStatement(statement))
        for (const { name, initializer } of statement.declarationList.declarations) declare(nameOf(name), initializer);
    }

  /** The texts an expression can have; empty when it cannot be followed. */
  function texts(node: ts.Node, depth = 0): string[] {
    if (depth > 8) return [];
    const next = (inner: ts.Node) => texts(inner, depth + 1);
    const known = (name: string) => (declared.get(name) ?? []).flatMap(next);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return next(node.expression);
    if (ts.isConditionalExpression(node)) return [...next(node.whenTrue), ...next(node.whenFalse)];
    if (ts.isIdentifier(node)) return known(node.text);
    if (ts.isCallExpression(node)) return next(node.expression);
    // `idSource[code]`: any of its values.
    if (ts.isElementAccessExpression(node)) return next(node.expression);
    if (ts.isObjectLiteralExpression(node)) return node.properties.flatMap((property) => (ts.isPropertyAssignment(property) ? next(property.initializer) : []));
    if (ts.isArrowFunction(node) || ts.isFunctionDeclaration(node)) {
      if (!node.body) return [];
      if (!ts.isBlock(node.body)) return next(node.body);
      const returned: string[] = [];
      const visit = (inner: ts.Node) => {
        if (ts.isReturnStatement(inner) && inner.expression) returned.push(...next(inner.expression));
        else if (!ts.isFunctionLike(inner)) ts.forEachChild(inner, visit);
      };
      ts.forEachChild(node.body, visit);
      return returned;
    }
    const followedBy = (heads: string[], part: ts.Node, end = "") => {
      const tails = next(part);
      // Right behind a word it is an ending that may be empty, such as ` --db <path>`.
      return heads.flatMap((head) => (tails.length ? tails : [/\w$/.test(head) ? "" : unknown]).map((tail) => head + tail + end));
    };
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return followedBy(followedBy([""], node.left), node.right);
    if (ts.isTemplateExpression(node))
      return node.templateSpans.reduce((heads, { expression, literal }) => followedBy(heads, expression, literal.text), [node.head.text]);
    return [];
  }

  const found: Found[] = [];
  const unread: string[] = [];
  for (const source of sources) {
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAssignment(node) && nameOf(node.name) === "next") {
        const from = `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        const { initializer } = node;
        // `next` handed on from another answer was read where it was written.
        if (ts.isArrayLiteralExpression(initializer))
          for (const element of initializer.elements) {
            const commands = texts(element);
            if (!commands.length) unread.push(`${from}: ${element.getText()}`);
            found.push(...commands.map((command) => ({ command, from })));
          }
        else if (!(ts.isPropertyAccessExpression(initializer) && initializer.name.text === "next")) unread.push(`${from}: ${initializer.getText()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { found, unread };
}
