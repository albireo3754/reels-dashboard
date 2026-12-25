// Moves the files of one step in architecture-moves.json and rewrites every path to them.
//
//   node scripts/architecture-move.mjs --step S3     git mv, imports, and src/… paths written as text
//   node scripts/architecture-move.mjs --step S2     the splits: names move to a new file, importers follow by name
//
// A branch made before the move can run the same steps after a rebase: entries that already moved are
// skipped, and an import that still names an old place is pointed at the new one.
import ts from "typescript";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isCode, isNameOnly, moduleSpecifiers, parse, resolveRelative, sourcePathsIn } from "./architecture-imports.mjs";
import { pathText } from "./architecture-rules.mjs";

const scopes = ["src", "tests", "scripts", "tools", "pipelines", "packages", "apps"];
const textFile = /\.(?:[mc]?[jt]sx?|json|html|css|py|sh|template)$/;
const root = process.cwd();
const { splits, moves: steps } = JSON.parse(readFileSync("scripts/architecture-moves.json", "utf8"));
const step = process.argv[process.argv.indexOf("--step") + 1];
if (!process.argv.includes("--step") || !(step === "S2" || step in steps)) {
  console.error("Usage: node scripts/architecture-move.mjs --step " + ["S2", ...Object.keys(steps)].join("|"));
  process.exit(2);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const problems = [], notes = [];

// ---- The tree, held in memory until every rewrite is known.

const tracked = new Set(git("ls-files", "-z").split("\0").filter(Boolean));
const listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
const files = new Set(listed.filter((file) => existsSync(file)));
const texts = new Map();
const before = new Map();
const read = (file) => {
  if (!texts.has(file)) texts.set(file, readFileSync(file, "utf8"));
  return texts.get(file);
};
const change = (file, text) => {
  if (!before.has(file)) before.set(file, files.has(file) ? read(file) : null);
  texts.set(file, text);
};
const inScope = (file) => scopes.some((folder) => file.startsWith(folder + "/")) || pathText.files.includes(file);
const madeUpPaths = (file) => pathText.skip.some((pattern) => pattern.test(file));
const codeFiles = () => [...files].filter((file) => inScope(file) && isCode(file));

/** Applies { start, end, text } edits, last one first. */
const applyEdits = (text, edits) =>
  [...edits].sort((a, b) => b.start - a.start).reduce((all, edit) => all.slice(0, edit.start) + edit.text + all.slice(edit.end), text);

// ---- Where a path is now. Old places stay resolvable after their file has moved.

const everyMove = Object.assign({}, ...Object.values(steps));
const origin = Object.fromEntries(Object.entries(everyMove).map(([from, to]) => [to, from]));
const oldPlaces = new Set([...Object.keys(everyMove), ...splits.map((split) => split.from)]);
const now = (file) => (files.has(file) || !everyMove[file] ? file : everyMove[file]);

function locate(file, specifier) {
  const onDisk = (candidate) => files.has(candidate);
  const known = (candidate) => files.has(candidate) || oldPlaces.has(candidate);
  for (const isFile of [onDisk, known])
    for (const from of [file, origin[file]]) {
      const found = from && resolveRelative(root, from, specifier, isFile);
      if (found) return { from, found };
    }
  return null;
}

/** `written` pointed from `at.from` to `at.found`; the same spelling (extension, folder form) for `from` → `to`. */
function respell(written, at, from, to) {
  const [, plain, query] = written.match(/^([^?#]*)(.*)$/s);
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(at.from), plain)).replace(/\/$/, "");
  const extension = path.posix.extname(to);
  let target = to;
  if (at.found !== base) {
    const asFolder = at.found.startsWith(base + "/index.");
    if (asFolder && /\/index\.\w+$/.test(to)) target = path.posix.dirname(to);
    else if (!asFolder && !at.found.startsWith(base + "."))
      target = to.slice(0, -extension.length) + ({ ".mts": ".mjs", ".cts": ".cjs" }[extension] ?? ".js");
    else target = to.slice(0, -extension.length);
  }
  const relative = path.posix.relative(path.posix.dirname(from), target) || ".";
  return (relative.startsWith(".") ? relative : "./" + relative) + query;
}

// ---- S2: names move out of a file.

const declared = (statement) =>
  ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.map((declaration) => declaration.name.getText())
    : statement.name ? [statement.name.text] : [];
const isExported = (statement) => statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
const isType = (statement) => ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement);
const isPlumbing = (statement) => ts.isImportDeclaration(statement) || (ts.isExportDeclaration(statement) && Boolean(statement.moduleSpecifier));

function referencedNames(nodes) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node) && !isNameOnly(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  };
  nodes.forEach(visit);
  return names;
}

const named = (keyword, typeOnly, elements, specifier, end = ";", quote = '"') => {
  const head = keyword + (typeOnly ? " type" : ""), tail = " from " + quote + specifier + quote + end;
  const line = head + " { " + elements.join(", ") + " }" + tail;
  return line.length <= 110 ? line : head + " {\n" + elements.map((element) => "  " + element + ",\n").join("") + "}" + tail;
};

/** Local name → how to import it, for every binding the statements import. */
function importedNames(source) {
  const found = new Map();
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const clause = statement.importClause;
    if (!clause) continue;
    const common = { statement, typeOnly: clause.isTypeOnly };
    if (clause.name) found.set(clause.name.text, { ...common, kind: "default", text: clause.name.text });
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))
      found.set(clause.namedBindings.name.text, { ...common, kind: "namespace", text: clause.namedBindings.getText() });
    else for (const element of clause.namedBindings?.elements ?? []) found.set(element.name.text, { ...common, kind: "named", text: element.getText() });
  }
  return found;
}

/** The import statement cut down to the names that `keep` accepts, or "" when none is left. */
function trimImport(statement, keep, specifier = statement.moduleSpecifier.text) {
  const clause = statement.importClause;
  if (!clause) return statement.getText();
  const parts = [];
  if (clause.name && keep(clause.name.text)) parts.push(clause.name.text);
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings) && keep(bindings.name.text)) parts.push(bindings.getText());
  const elements = bindings && ts.isNamedImports(bindings) ? bindings.elements.filter((element) => keep(element.name.text)).map((element) => element.getText()) : [];
  if (elements.length && !parts.length) return named("import", clause.isTypeOnly, elements, specifier);
  if (elements.length) parts.push("{ " + elements.join(", ") + " }");
  return parts.length ? "import " + (clause.isTypeOnly ? "type " : "") + parts.join(", ") + ' from "' + specifier + '";' : "";
}

/** The import `file` needs for the names in `uses` that `statements` declare in `target`, or "". */
function importOf(statements, uses, file, target) {
  const wanted = statements.flatMap((statement) => declared(statement).filter((name) => uses.has(name)).map((name) => ({ name, type: isType(statement) })));
  const typeOnly = wanted.every((entry) => entry.type);
  const elements = wanted.map(({ name, type }) => (type && !typeOnly ? "type " : "") + name);
  const extensionless = { from: file, found: path.posix.join(path.posix.dirname(file), "x.ts") };
  return elements.length ? named("import", typeOnly, elements, respell("./x", extensionless, file, target)) : "";
}

const tidyEnds = (text) => text.replace(/^\n+/, "").replace(/\n{2,}$/, "\n");
const blankLineAfterImports = (file, text) => {
  const end = parse(file, text).statements.filter(ts.isImportDeclaration).at(-1)?.end;
  return end ? text.slice(0, end) + text.slice(end).replace(/^\n+(?=.)/, "\n\n") : text;
};

function removeUnusedImports(file) {
  const source = parse(file, read(file));
  const used = referencedNames(source.statements.filter((statement) => !ts.isImportDeclaration(statement)));
  // `export { a }` names a local binding, although it is not an expression.
  for (const statement of source.statements)
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause))
      for (const element of statement.exportClause.elements) used.add((element.propertyName ?? element.name).text);
  const edits = [];
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const names = [...importedNames(source)].filter(([, entry]) => entry.statement === statement).map(([name]) => name);
    if (names.every((name) => used.has(name))) continue;
    const text = trimImport(statement, (name) => used.has(name));
    const start = statement.getStart(source);
    edits.push({ start, end: statement.end + (text ? 0 : source.text.slice(statement.end).match(/^\n?/)[0].length), text });
  }
  change(file, tidyEnds(applyEdits(source.text, edits)));
}

/** Copies the statements that declare `names` to `to`, with their comments and the imports they need. */
function extract({ from, names, to }) {
  const source = parse(from, read(from));
  const taken = source.statements.filter((statement) => !isPlumbing(statement) && declared(statement).some((name) => names.includes(name)));
  const reexports = source.statements.filter((statement) => ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause) &&
    statement.exportClause.elements.some((element) => names.includes(element.name.text)));
  const edits = [];
  for (const statement of reexports) {
    const rest = statement.exportClause.elements.filter((element) => !names.includes(element.name.text)).map((element) => element.getText());
    const end = statement.end + (rest.length ? 0 : source.text.slice(statement.end).match(/^\n?/)[0].length);
    edits.push({ start: statement.getStart(source), end, text: rest.length ? named("export", statement.isTypeOnly, rest, statement.moduleSpecifier.text) : "" });
  }
  if (!taken.length) {
    if (edits.length) change(from, tidyEnds(applyEdits(source.text, edits)));
    return;
  }
  if (files.has(to)) return void problems.push(`${to}: exists already, so ${names.join(", ")} stayed in ${from}. Merge them by hand.`);
  const mixed = taken.flatMap(declared).filter((name) => !names.includes(name));
  if (mixed.length) return void problems.push(`${from}: ${mixed.join(", ")} is declared together with a name that moves. Separate the declarations first.`);

  const left = source.statements.filter((statement) => !taken.includes(statement) && !ts.isImportDeclaration(statement));
  const leftUses = referencedNames(left), takenUses = referencedNames(taken), imports = importedNames(source);

  // The new file.
  const header = [];
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const specifier = statement.moduleSpecifier.text, at = specifier.startsWith(".") && locate(from, specifier);
    const text = statement.importClause && trimImport(statement, (name) => takenUses.has(name) && imports.get(name)?.statement === statement,
      at ? respell(specifier, at, to, at.found) : specifier);
    if (text) header.push(text);
  }
  const shared = left.filter((statement) => declared(statement).some((name) => takenUses.has(name)));
  const back = importOf(shared, takenUses, to, from);
  if (back) header.push(back);
  for (const statement of shared) if (!isExported(statement)) edits.push({ start: statement.getStart(source), end: statement.getStart(source), text: "export " });
  const bodies = taken.map((statement) => {
    const start = statement.getFullStart(), text = source.text.slice(start, statement.end);
    const inner = moduleSpecifiers(source).filter((node) => node.getStart(source) >= start && node.end <= statement.end && node.text.startsWith("."));
    const changes = inner.flatMap((node) => {
      const at = locate(from, node.text);
      return at ? [{ start: node.getStart(source) + 1 - start, end: node.end - 1 - start, text: respell(node.text, at, to, at.found) }] : [];
    });
    if (!isExported(statement) && declared(statement).some((name) => leftUses.has(name)))
      changes.push({ start: statement.getStart(source) - start, end: statement.getStart(source) - start, text: "export " });
    return applyEdits(text, changes).replace(/^\s*\n/, "");
  });
  // A blank line between two statements was part of the second one's leading text.
  const joined = bodies.reduce((all, body, i) => all + (i ? (/^\s*\n\s*\n/.test(source.text.slice(taken[i].getFullStart())) ? "\n\n" : "\n") : "") + body, "");
  files.add(to);
  before.set(to, null);
  texts.set(to, (header.length ? header.join("\n") + "\n\n" : "") + joined + "\n");

  // The rest of the old file.
  for (const statement of taken) edits.push({ start: statement.getFullStart(), end: statement.end, text: "" });
  const line = importOf(taken, leftUses, from, to), lastImport = source.statements.filter(ts.isImportDeclaration).at(-1);
  if (line) edits.push({ start: lastImport?.end ?? 0, end: lastImport?.end ?? 0, text: lastImport ? "\n" + line : line + "\n" });
  change(from, applyEdits(source.text, edits));
  removeUnusedImports(from);
  change(from, blankLineAfterImports(from, read(from)));
  if (!parse(from, read(from)).statements.some((statement) => !ts.isImportDeclaration(statement))) files.delete(from);
}

/** Points every import of `names` from `from` at `to`, leaving the other names of the statement where they were. */
function followNames({ from, names, to, only }) {
  const origins = [from, now(from)], target = now(to);
  const callers = only?.map(now);
  for (const file of codeFiles()) {
    if (file === target || origins.includes(file) || (callers && !callers.includes(file))) continue;
    if (!names.some((name) => read(file).includes(name))) continue;
    const source = parse(file, read(file)), edits = [];
    const replace = (node, at) => edits.push({ start: node.getStart(source) + 1, end: node.end - 1, text: respell(node.text, at, file, target) });
    for (const node of moduleSpecifiers(source).filter((candidate) => candidate.text.startsWith("."))) {
      const at = locate(file, node.text);
      if (!at || !origins.includes(at.found)) continue;
      const parent = node.parent;
      const line = () => file + ":" + (source.getLineAndCharacterOfPosition(node.pos).line + 1);
      if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
        const isImport = ts.isImportDeclaration(parent), clause = isImport ? parent.importClause : parent;
        const list = isImport ? clause?.namedBindings : clause.exportClause;
        if (!list || !(ts.isNamedImports(list) || ts.isNamedExports(list))) {
          if (list || !isImport) problems.push(`${line()}: takes everything from ${node.text}. Check by hand whether it needs ${names.join(", ")}.`);
          continue;
        }
        const moved = list.elements.filter((element) => names.includes((element.propertyName ?? element.name).text));
        if (!moved.length) continue;
        if (moved.length === list.elements.length && !(isImport && clause.name)) {
          replace(node, at);
          continue;
        }
        const quote = node.getText(source)[0], end = parent.getText(source).endsWith(";") ? ";" : "", keyword = isImport ? "import" : "export";
        const rest = list.elements.filter((element) => !moved.includes(element)).map((element) => element.getText(source));
        const lines = [named(keyword, clause.isTypeOnly, moved.map((element) => element.getText(source)), respell(node.text, at, file, target), end, quote)];
        const defaultName = isImport && clause.name?.text;
        if (defaultName) lines.unshift("import " + (clause.isTypeOnly ? "type " : "") + defaultName + (rest.length ? ", { " + rest.join(", ") + " }" : "") + " from " + node.getText(source) + end);
        else lines.unshift(named(keyword, clause.isTypeOnly, rest, node.text, end, quote));
        edits.push({ start: parent.getStart(source), end: parent.end, text: lines.join("\n") });
      } else if (ts.isLiteralTypeNode(parent)) {
        let name = parent.parent.qualifier;
        while (name && ts.isQualifiedName(name)) name = name.left;
        if (name && names.includes(name.text)) replace(node, at);
        else if (!name) problems.push(`${line()}: uses the whole type of ${node.text}. Check it by hand.`);
      } else {
        // `const { a, b } = await import("…")`
        let outer = parent.parent;
        while (outer && (ts.isAwaitExpression(outer) || ts.isParenthesizedExpression(outer))) outer = outer.parent;
        const taken = outer && ts.isVariableDeclaration(outer) && ts.isObjectBindingPattern(outer.name)
          ? outer.name.elements.map((element) => (element.propertyName ?? element.name).getText(source))
          : outer && ts.isPropertyAccessExpression(outer) ? [outer.name.text] : null;
        const moved = taken?.filter((name) => names.includes(name));
        if (!taken || (moved.length && moved.length < taken.length)) problems.push(`${line()}: loads ${node.text} at run time. Point ${names.join(", ")} at ${target} by hand.`);
        else if (moved.length) replace(node, at);
      }
    }
    if (edits.length) change(file, applyEdits(source.text, edits));
  }
}

/** Statement texts without import paths, to show that a split only cut the file apart. */
const statementsOf = (file, text) => {
  if (text === null) return [];
  const source = parse(file, text);
  return source.statements.filter((statement) => !isPlumbing(statement)).map((statement) => {
    const start = statement.getFullStart();
    const inner = moduleSpecifiers(source).filter((node) => node.getStart(source) >= start && node.end <= statement.end);
    return applyEdits(source.text.slice(start, statement.end), inner.map((node) => ({ start: node.getStart(source) - start, end: node.end - start, text: "…" })))
      .trim().replace(/(^|\*\/\s*)export (?=\w)/, "$1");
  });
};

function split() {
  const parts = new Set(splits.filter((entry) => !entry.only).flatMap((entry) => [entry.from, entry.to]));
  const original = [...parts].flatMap((file) => (files.has(file) ? statementsOf(file, read(file)) : []));
  for (const entry of splits) {
    if (files.has(entry.from) && !entry.only) extract(entry);
    followNames(entry);
  }
  const result = [...parts].flatMap((file) => (files.has(file) ? statementsOf(file, read(file)) : []));
  const same = JSON.stringify(original.sort()) === JSON.stringify(result.sort());
  if (!same) problems.push("The statements differ from the originals. Compare the split files by hand.");
  for (const [file, text] of before) {
    if (!files.has(file)) {
      if (tracked.has(file)) git("rm", "-q", "--cached", file);
      rmSync(file);
    } else if (text !== read(file)) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, read(file));
    }
  }
  const added = [...before].filter(([file, text]) => text === null && files.has(file)).map(([file]) => file);
  console.log(`S2: ${added.length} files added, ${[...before.keys()].filter((file) => !files.has(file)).length} deleted, ${[...before].filter(([file, text]) => text !== null && files.has(file) && text !== read(file)).length} rewritten.`);
  if (same) console.log("Every statement is unchanged apart from import paths and added exports.");
}

// ---- S3 and later: whole files move.

/** The text with every module path and src/… path hidden. */
function masked(file, text) {
  const hidden = isCode(file) ? moduleSpecifiers(parse(file, text)).map((node) => ({ start: node.getStart() + 1, end: node.end - 1, text: "…" })) : [];
  const hiddenPaths = sourcePathsIn(text).map((found) => ({ start: found.start, end: found.end, text: "…" }))
    .filter((found) => !hidden.some((other) => found.start < other.end && other.start < found.end));
  return applyEdits(text, [...hidden, ...hiddenPaths]);
}

function move() {
  const moving = new Map(Object.entries(steps[step]).filter(([from]) => files.has(from)));
  for (const [from, to] of Object.entries(steps[step])) {
    if (files.has(from) && files.has(to)) problems.push(`${from}: ${to} exists as well. Merge them by hand first.`);
    if (!files.has(from) && !files.has(to)) problems.push(`${from}: neither this file nor ${to} exists. Correct scripts/architecture-moves.json.`);
  }
  if (problems.length) return;
  const place = (file) => moving.get(now(file)) ?? now(file);
  const planned = new Map();
  for (const file of [...files].filter((candidate) => inScope(candidate) && textFile.test(candidate))) {
    const text = read(file), target = place(file), edits = [], specifierRanges = [];
    for (const node of isCode(file) ? moduleSpecifiers(parse(file, text)) : []) {
      if (!node.text.startsWith(".")) continue;
      const range = { start: node.getStart() + 1, end: node.end - 1 }, at = locate(file, node.text);
      specifierRanges.push(range);
      if (!at) {
        // A file that is made by a build has no place in the table; it only matters when this file moves.
        if (target !== file) problems.push(`${file}: "${node.text}" does not resolve.`);
        continue;
      }
      const found = place(at.found);
      if (target === file && at.from === file && found === at.found) continue;
      const next = respell(node.text, at, target, found);
      if (next !== node.text) edits.push({ ...range, text: next });
    }
    for (const found of madeUpPaths(file) ? [] : sourcePathsIn(text)) {
      const next = place(found.path);
      if (next !== found.path && !specifierRanges.some((range) => found.start >= range.start && found.start < range.end))
        edits.push({ start: found.start, end: found.end, text: found.spell(next) });
    }
    if (edits.length) planned.set(file, applyEdits(text, edits));
    if (target !== file && /import\.meta\.(?:url|dirname|filename)|__dirname/.test(text)) notes.push(`${target}: reads its own location. Check the folder depth.`);
  }
  if (problems.length) return;

  const originals = new Map([...new Set([...moving.keys(), ...planned.keys()])].map((file) => [file, read(file)]));
  for (const [from, to] of moving) {
    mkdirSync(path.dirname(to), { recursive: true });
    if (tracked.has(from)) git("mv", from, to);
    else renameSync(from, to);
    for (let folder = path.dirname(from); folder !== "src" && folder !== "." && existsSync(folder) && !readdirSync(folder).length; folder = path.dirname(folder)) rmdirSync(folder);
  }
  for (const [file, text] of planned) writeFileSync(place(file), text);
  let same = 0;
  for (const [file, text] of originals) {
    const target = moving.get(file) ?? file;
    if (masked(file, text) === masked(target, readFileSync(target, "utf8"))) same += 1;
    else problems.push(`${target}: differs from the original in more than paths.`);
  }
  const already = Object.keys(steps[step]).length - moving.size;
  console.log(`${step}: ${moving.size} files moved${already ? `, ${already} had already moved` : ""}, ${[...planned.keys()].filter((file) => !moving.has(file)).length} others rewritten.`);
  console.log(`${same} of ${originals.size} touched files are unchanged apart from paths.`);

  // A folder can be split over several places, so only a person can rewrite its name.
  for (const listedFile of files) {
    const file = moving.get(listedFile) ?? listedFile;
    if (!inScope(file) || !textFile.test(file) || madeUpPaths(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const found of sourcePathsIn(text)) {
      const folder = found.path.replace(/\/$/, "") + "/";
      if (existsSync(found.path) || !Object.keys(everyMove).some((from) => from.startsWith(folder))) continue;
      notes.push(`${file}:${text.slice(0, found.start).split("\n").length}: still names ${found.path}. Correct it by hand.`);
    }
  }
}

if (step === "S2") split();
else move();
for (const note of notes) console.log(note);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
