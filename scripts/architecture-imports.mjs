// Reading and resolving module paths, shared by check-architecture.mjs and architecture-move.mjs.
import ts from "typescript";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

export const isCode = (file) => /\.(?:[mc]?ts|tsx|[mc]?js|jsx)$/.test(file);

const skippedFolders = new Set(["node_modules", "dist", "dist-electron", "dist-cli"]);
/** Every file below `folder`, as posix paths relative to `root`. A missing folder has none. */
export function listFiles(root, folder) {
  const start = path.join(root, folder);
  if (!existsSync(start)) return [];
  return readdirSync(start, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || skippedFolders.has(entry.name)) return [];
    const child = path.posix.join(folder, entry.name);
    return entry.isDirectory() ? listFiles(root, child) : [child];
  });
}

export const parse = (file, text) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

/**
 * Every string literal in `source` that names a module: static imports and re-exports, `import x =
 * require()`, `import("…")` calls and types, `require("…")`, and tsx's `tsImport("…")`.
 */
export function moduleSpecifiers(source) {
  const found = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) found.push(node);
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) add(node.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && ["require", "tsImport"].includes(node.expression.text)))
    )
      add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** True where the identifier is only a label: `x.document`, `{ document: 1 }`, a member or an attribute name. */
export function isNameOnly(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isQualifiedName(parent)) return parent.right === node;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true;
  if (ts.isShorthandPropertyAssignment(parent)) return false;
  return (
    (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) || ts.isMethodSignature(parent) || ts.isGetAccessor(parent) || ts.isSetAccessor(parent) ||
      ts.isEnumMember(parent) || ts.isJsxAttribute(parent) || ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) || ts.isNamedTupleMember(parent) || ts.isLabeledStatement(parent)) &&
    parent.name === node
  );
}

const isFileIn = (root) => (file) => {
  const stat = statSync(path.join(root, file), { throwIfNoEntry: false });
  return Boolean(stat?.isFile());
};

const extensions = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".cjs", ".cts", ".d.ts", ".d.mts", ".json"];
/** TypeScript lets an import name the compiled file; the source sits next to it. */
const compiled = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/**
 * The file a relative specifier means, as a posix path relative to `root`, or null.
 * `isFile` can be replaced to resolve against a tree that is not on disk.
 */
export function resolveRelative(root, from, specifier, isFile = isFileIn(root)) {
  const plain = specifier.replace(/[?#].*$/, "");
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), plain));
  if (isFile(base)) return base;
  for (const extension of compiled[path.posix.extname(base)] ?? []) {
    const candidate = base.slice(0, -path.posix.extname(base).length) + extension;
    if (isFile(candidate)) return candidate;
  }
  for (const extension of extensions) if (isFile(base + extension)) return base + extension;
  for (const extension of extensions) if (isFile(base + "/index" + extension)) return base + "/index" + extension;
  return null;
}

/**
 * Repository paths written as text (`src/…`, `/src/…`, `../../src/…`, and `src\/…` in a regular expression).
 * Each has the `path`, its `start` and `end` in `text`, and `spell` to write another path the same way.
 * A path below another folder, such as `pipelines/call-shorts/src/cli.ts`, is not one of ours.
 */
export function sourcePathsIn(text) {
  const found = [];
  for (const match of text.matchAll(/(?<![\w@.\/-])(\/|(?:\.{1,2}\/)+)?(src(?:(?:\/[\w@.-]*)+|(?:\\\/(?:[\w@.-]|\\\.)*)+))/g)) {
    const raw = match[2].replace(/(?:\\?[.\/-])+$/, (tail) => tail.match(/^\\?\//)?.[0] ?? "");
    const file = raw.replace(/\\([.\/])/g, "$1");
    // "/src/…" is a dev-server URL only when it names a file; "/src/sub" is somebody else's folder.
    if (match[1] === "/" && !/\.\w+$/.test(file)) continue;
    if (file === "src/") continue;
    const start = match.index + (match[1]?.length ?? 0);
    const spell = (next) => [".", "/"].reduce((all, sign) => (raw.includes("\\" + sign) ? all.replaceAll(sign, "\\" + sign) : all), next);
    found.push({ path: file, start, end: start + raw.length, spell });
  }
  return found;
}

/** String, template and regular expression text in code, without comments. `open` marks text that a `${…}` continues. */
export function stringTexts(source) {
  const found = [];
  const visit = (node) => {
    const text = node.getText(source);
    if (ts.isStringLiteralLike(node) || ts.isTemplateTail(node)) found.push({ node, text: text.slice(1, -1), open: false });
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) found.push({ node, text: text.slice(1, -2), open: true });
    else if (ts.isRegularExpressionLiteral(node)) found.push({ node, text: text.slice(1, text.lastIndexOf("/")), open: false });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
