// Fails when a file sits in no layer, or imports something its layer may not use. The rules are data in
// architecture-rules.mjs; the imports that still break them are listed with a reason in
// architecture-baseline.json. A file at an old place in architecture-moves.json fails, and its imports are
// judged at the new one.
import ts from "typescript";
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isCode, isNameOnly, listFiles, mentions, moduleSpecifiers, parse, resolveRelative, sourcePathsIn, stringTexts, unreadableLoads } from "./architecture-imports.mjs";
import * as defaultRules from "./architecture-rules.mjs";

const guide = 'To choose a place, read "어디에 두나" in docs/agent-workflow.md.';
const readJson = (file, missing) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : missing);
const within = (folder, file) => file === folder || file.startsWith(folder + "/");
const matches = (list, name) =>
  list.some((entry) => (entry.endsWith("*") ? name.startsWith(entry.slice(0, -1)) : within(entry, name)));

/** Names the file declares or imports, so `document` as a local function is not the DOM global. */
function declaredNames(source) {
  const names = new Set();
  const visit = (node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) ||
        ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isNamespaceImport(node) || ts.isImportEqualsDeclaration(node)) &&
      node.name && ts.isIdentifier(node.name)
    )
      names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function globalReferences(source, names) {
  if (!names.length) return new Set();
  const declared = declaredNames(source), found = new Set();
  const bare = (node) => {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) node = node.expression;
    return node;
  };
  const visit = (node) => {
    if (ts.isIdentifier(node) && names.includes(node.text) && !declared.has(node.text) && !isNameOnly(node)) found.add(node.text);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const owner = bare(node.expression);
      const name = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : "";
      if (ts.isIdentifier(owner) && owner.text === "globalThis" && names.includes(name)) found.add(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** One cycle per group of folders that reach each other, as [a, b, …, a]. */
function folderCycles(edges) {
  const cycles = [], done = new Set();
  const walk = (node, trail) => {
    const at = trail.indexOf(node);
    if (at >= 0) return void cycles.push([...trail.slice(at), node]);
    if (done.has(node)) return;
    for (const next of [...(edges.get(node)?.keys() ?? [])].sort()) walk(next, [...trail, node]);
    done.add(node);
  };
  for (const node of [...edges.keys()].sort()) walk(node, []);
  return cycles;
}

/** The rules for the mobile site and packages/briefing, which live outside src. */
function siteFailures(root) {
  const failures = [];
  const site = "apps/mobile-briefing", briefing = "packages/briefing";
  const check = (file, specifier) => {
    const mobile = within(site, file), common = within(briefing, file);
    let target;
    if (specifier.startsWith(".")) target = path.posix.join(path.posix.dirname(file), specifier);
    else if (specifier.startsWith("@briefing/")) target = path.posix.join(briefing, specifier.slice(10));
    else if (mobile && specifier.startsWith("@/")) target = path.posix.join(site, specifier.slice(2));
    const fail = (reason) => failures.push(`${file}: ${reason} (${specifier})`);
    if (common) {
      if (target ? !within(briefing, target) : !["react", "zod"].includes(specifier))
        fail("shared briefing code depends on an app or platform module");
      return;
    }
    if (!target) return;
    if (within(briefing, target)) {
      if (!/^(model|ui)(\.ts)?$/.test(path.posix.relative(briefing, target))) fail("use the briefing model or ui public API");
      return;
    }
    if (!mobile) return;
    if (!within(site, target)) return fail("mobile code imports outside the app");
    const [layer, slice] = path.posix.relative(site, file).split("/");
    const [other, otherSlice, ...rest] = path.posix.relative(site, target).split("/");
    const lower = ["lib", "db", "hooks", "features"].includes(layer);
    if (lower && ["app", "components", "worker"].includes(other)) fail("mobile model or feature depends on composition");
    if (other === "features" && (layer !== other || slice !== otherSlice)) {
      if (lower) fail("mobile lower layer or peer imports a feature");
      else if (rest.length && !/^index(\.ts)?$/.test(rest.join("/"))) fail("use the mobile feature public API");
    }
  };
  const folders = ["app", "components", "db", "features", "hooks", "lib", "worker"].map((folder) => site + "/" + folder);
  for (const folder of [...folders, briefing, "src", "tests"])
    for (const file of listFiles(root, folder).filter(isCode))
      for (const node of moduleSpecifiers(parse(file, readFileSync(path.join(root, file), "utf8")))) check(file, node.text);
  return failures;
}

/**
 * Checks the repository at `root` and returns the failure messages. `rules`, `baseline` and `moves`
 * ({step: {old path: new path}}) default to the files in scripts/ and can be replaced by a test.
 */
export function checkArchitecture({
  root = process.cwd(),
  rules = defaultRules,
  baseline = readJson(path.join(root, "scripts/architecture-baseline.json"), {}),
  moves = readJson(path.join(root, "scripts/architecture-moves.json"), {}).moves ?? {},
} = {}) {
  const failures = [];
  const exceptions = (baseline.exceptions ?? []).map((entry) => ({ ...entry, used: false }));
  const report = (rule, from, to, message) => {
    const known = exceptions.filter((entry) => entry.rule === rule && entry.from === from && entry.to === to);
    if (known.length) for (const entry of known) entry.used = true;
    else failures.push(message);
  };

  const texts = new Map(), sources = new Map();
  const read = (file) => {
    if (!texts.has(file)) texts.set(file, readFileSync(path.join(root, file), "utf8"));
    return texts.get(file);
  };
  const source = (file) => {
    if (!sources.has(file)) sources.set(file, parse(file, read(file)));
    return sources.get(file);
  };

  const moved = Object.assign({}, ...Object.values(moves));
  /** Where the file belongs. */
  const place = (file) => moved[file] ?? rules.temporaryPlaces[file] ?? file;
  const shown = (file) => (place(file) === file ? file : `${file} (moves to ${place(file)})`);
  const zoneNames = Object.keys(rules.zones).sort((a, b) => b.length - a.length);
  const zoneOf = (target) => (target.startsWith("src/") ? zoneNames.find((name) => within("src/" + name, target)) : undefined);
  const allowed = (list, target) => {
    const zone = zoneOf(target);
    // An entry longer than its zone names one file or folder inside it.
    return list.some((entry) => entry === zone || (!(entry in rules.zones) && within("src/" + entry, target)));
  };

  const sourceFiles = listFiles(root, "src");
  const present = new Set(sourceFiles);

  // 1. Every file has a place, and domain folders use a known name.
  const frontendRow = (target) => {
    const [, , part] = target.split("/");
    return rules.frontendOrder.findIndex((row) => row.includes(part));
  };
  for (const file of sourceFiles) {
    const target = place(file);
    if (target !== file && present.has(target))
      failures.push(`${file}: already moved to ${target}. Merge the two files and delete the old one.`);
    else if (moved[file])
      failures.push(`${file}: belongs at ${target} since the move. Run node scripts/architecture-move.mjs --step ${Object.keys(moves).find((step) => moves[step][file])}.`);
    if (!zoneOf(target) || (zoneOf(target) === "frontend" && frontendRow(target) < 0)) {
      failures.push(`${file}: no layer owns this place. Move it below ${zoneNames.slice().sort().map((name) => "src/" + name).join(", ")}. ${guide}`);
      continue;
    }
    if (within("src/desktop", target) && !rules.desktopEntries.includes(target.split("/")[2]))
      failures.push(`${shown(file)}: src/desktop holds only ${rules.desktopEntries.join(", ")}. Put a service in src/backend, or add the name to scripts/architecture-rules.mjs. ${guide}`);
    for (const [folder, names] of Object.entries(rules.domainFolders)) {
      if (!within("src/" + folder, target)) continue;
      const name = target.slice(folder.length + 5).split("/")[0].replace(/\.\w+$/, "");
      const direct = !target.slice(folder.length + 5).includes("/");
      if (!names.includes(name) || (direct && folder !== "desktop/ipc"))
        failures.push(`${shown(file)}: "${name}" is not a domain folder of src/${folder}. Use one of ${names.join(", ")}, or add the name to scripts/architecture-rules.mjs.`);
    }
  }

  const sealed = sourceFiles.map(place).filter((target) => /\/index\.tsx?$/.test(target)).map((target) => path.posix.dirname(target));
  const sealAround = (target) => sealed.filter((folder) => within(folder, target)).sort((a, b) => a.length - b.length);
  const edges = new Map(rules.cycleFolders.map((folder) => [folder, new Map()]));

  // 2-4. Imports.
  const checkFromSource = (file, specifier, resolved) => {
    const from = place(file), zone = zoneOf(from), rule = rules.zones[zone];
    if (!rule || (zone === "frontend" && frontendRow(from) < 0)) return;
    const may = `${zone} may import ${rule.allow.join(", ")}`;
    if (!resolved?.startsWith("src/")) {
      const name = resolved ?? (builtinModules.includes(specifier) ? "node:" + specifier : specifier);
      if (resolved && rules.outsideFolders.includes(resolved.split("/")[0]))
        report("outward", from, resolved, `${shown(file)}: src does not import ${resolved}. Move the shared code into src and let ${resolved.split("/")[0]} import it. ${guide}`);
      else if (!matches(rule.externals, name) && !matches(rule.externals, name.replace(/\.\w+$/, "")))
        report("external", from, name, `${shown(file)}: ${zone} does not use "${name}". It may use ${rule.externals.join(", ") || "no package"}. Put the code in a layer that has it, or add the package to scripts/architecture-rules.mjs. ${guide}`);
      return;
    }
    const to = place(resolved);
    if (!allowed(rule.allow, to))
      report("layer", from, to, `${shown(file)}: ${zone} does not import ${to}. ${may}. ${guide}`);
    else if (zone === "frontend" && zoneOf(to) === "frontend") {
      if (frontendRow(to) > frontendRow(from))
        report("layer", from, to, `${shown(file)}: ${to} is above it. Inside frontend the order is ${rules.frontendOrder.map((row) => row.join("/")).join(" ← ")}; move the shared part down or pass it in. ${guide}`);
      for (const folder of rules.isolatedPeers) {
        const [mine, theirs] = [from, to].map((target) => (within("src/" + folder, target) ? target.slice(folder.length + 5).split("/") : []));
        if (mine.length && theirs.length > 1 && mine[0] !== theirs[0])
          report("peer", from, to, `${shown(file)}: folders below src/${folder} do not import each other (${to}). Compose them one level up, or move the shared part down. ${guide}`);
      }
    }
    for (const folder of rules.cycleFolders) {
      if (!within("src/" + folder, from) || !within("src/" + folder, to)) continue;
      const [a, b] = [from, to].map((target) => target.slice(folder.length + 5).split("/")[0]);
      if (a === b) continue;
      const graph = edges.get(folder);
      if (!graph.has(a)) graph.set(a, new Map());
      if (!graph.get(a).has(b)) graph.get(a).set(b, `${from} → ${to}`);
    }
  };
  const checkSeal = (file, resolved) => {
    const from = place(file), to = place(resolved), isTest = within("tests", file);
    const folder = sealAround(to).find((candidate) => !within(candidate, from));
    if (!folder || /^index\.tsx?$/.test(path.posix.relative(folder, to))) return;
    if (isTest && within(folder + "/model", to)) return;
    if (!isTest && !rules.enforced.sealed) return;
    if (rules.sealExceptions.some((entry) => from.startsWith(entry.from) && "src/" + entry.folder === folder)) return;
    report("sealed", from, to, `${shown(file)}: ${to} is internal. Import ${folder}/index.ts${isTest ? " or a file below model/" : ""}, and export the name there if it is missing.`);
  };

  for (const file of rules.resolvedFolders.flatMap((folder) => (folder === "src" ? sourceFiles : listFiles(root, folder))).filter(isCode)) {
    const inSource = within("src", file);
    const seen = new Set();
    for (const { text: specifier } of moduleSpecifiers(source(file))) {
      if (seen.has(specifier)) continue;
      seen.add(specifier);
      const resolved = specifier.startsWith(".") ? resolveRelative(root, file, specifier) : undefined;
      if (resolved === null) {
        failures.push(`${file}: "${specifier}" does not resolve to a file. Correct the path.`);
        continue;
      }
      if (inSource) checkFromSource(file, specifier, resolved);
      else if (resolved?.startsWith("src/") && rules.outsideCallers.folders.some((folder) => within(folder, file)) && !allowed(rules.outsideCallers.allow, place(resolved)))
        report("inward", file, place(resolved), `${file}: ${file.split("/")[0]} may use only ${rules.outsideCallers.allow.join(", ")} from src, not ${place(resolved)}. ${guide}`);
      if (resolved?.startsWith("src/")) checkSeal(file, resolved);
    }
  }
  if (rules.enforced.cycles)
    for (const [folder, graph] of edges)
      for (const cycle of folderCycles(graph))
        failures.push(`src/${folder}: ${cycle.join(" → ")} is a cycle (${cycle.slice(1).map((next, i) => graph.get(cycle[i]).get(next)).join("; ")}). Move the shared part to the folder both depend on. ${guide}`);

  // Globals, ipcMain and imports that cannot be read.
  const globalExceptions = rules.globalExceptions.map((entry) => ({ ...entry, used: false }));
  const loadExceptions = rules.loadExceptions.map((entry) => ({ ...entry, used: false }));
  for (const file of sourceFiles.filter(isCode)) {
    const target = place(file), zone = zoneOf(target);
    for (const name of zone ? globalReferences(source(file), rules.zones[zone].forbiddenGlobals) : []) {
      const known = globalExceptions.find((entry) => "src/" + entry.file === target && entry.name === name);
      if (known) known.used = true;
      else failures.push(`${shown(file)}: ${zone} does not use the global "${name}". Pass the value in, or move the code to a layer that runs there. ${guide}`);
    }
    if (!rules.ipcMainFiles.some((entry) => "src/" + entry === target) && mentions(source(file), "ipcMain"))
      failures.push(`${shown(file)}: ipcMain is used only in ${rules.ipcMainFiles.map((entry) => "src/" + entry).join(", ")}. Register the channel there so the sender is checked.`);
    const loads = unreadableLoads(source(file)), known = loadExceptions.find((entry) => "src/" + entry.file === target);
    if (loads.length && known) known.used = true;
    else for (const load of loads)
      failures.push(`${shown(file)}: the check cannot read which module "${load}" loads. Import it by a literal path, or add the file with a reason to loadExceptions in scripts/architecture-rules.mjs.`);
  }

  // 5. Paths written as text.
  const exists = (file) => existsSync(path.join(root, file));
  const textFiles = [
    ...rules.pathText.folders.flatMap((folder) => listFiles(root, folder)).filter(isCode).filter((file) => !rules.pathText.skip.some((pattern) => pattern.test(file))),
    ...rules.pathText.files.flatMap((file) => {
      if (exists(file)) return [file];
      failures.push(`${file}: listed in pathText of scripts/architecture-rules.mjs but missing. Correct the list.`);
      return [];
    }),
  ];
  for (const file of textFiles) {
    // Relative specifiers were resolved above, where ".js" may stand for a ".ts" file.
    const specifiers = isCode(file) ? new Set(moduleSpecifiers(source(file)).filter((node) => node.text.startsWith("."))) : undefined;
    const parts = specifiers ? stringTexts(source(file)).filter(({ node }) => !specifiers.has(node)) : [{ text: read(file), open: false }];
    for (const { text, open } of parts)
      for (const found of sourcePathsIn(text)) {
        const partial = open && found.end === text.length;
        const named = partial ? found.path.slice(0, found.path.lastIndexOf("/")) : found.path;
        if (!exists(named)) failures.push(`${file}: the text names ${named}, which does not exist. Write the current path.`);
      }
  }

  // 6. The lists only shrink.
  for (const file of Object.keys(rules.temporaryPlaces))
    if (!exists(file)) failures.push(`scripts/architecture-rules.mjs: temporaryPlaces names ${file}, which is gone. Delete the line.`);
  for (const entry of exceptions)
    if (!entry.used) failures.push(`scripts/architecture-baseline.json: ${entry.from} → ${entry.to} (${entry.rule}) no longer happens. Delete the exception.`);
    else if (!entry.reason) failures.push(`scripts/architecture-baseline.json: ${entry.from} → ${entry.to} has no reason. Write why it stays.`);
  for (const entry of globalExceptions)
    if (!entry.used) failures.push(`scripts/architecture-rules.mjs: ${entry.file} no longer uses "${entry.name}". Delete the exception.`);
  for (const entry of loadExceptions)
    if (!entry.used) failures.push(`scripts/architecture-rules.mjs: ${entry.file} loads every module by a literal path. Delete the exception.`);
  for (const [file, limit] of Object.entries(baseline.maxLines ?? {})) {
    const lines = exists(file) ? read(file).split("\n").length - (read(file).endsWith("\n") ? 1 : 0) : 0;
    if (!exists(file)) failures.push(`scripts/architecture-baseline.json: maxLines names ${file}, which does not exist. Delete the entry.`);
    else if (lines > limit) failures.push(`${file}: ${lines} lines, over the limit of ${limit}. Move the addition into its own module. ${guide}`);
    else if (lines < limit) failures.push(`${file}: ${lines} lines. Lower its maxLines in scripts/architecture-baseline.json from ${limit} to ${lines}.`);
  }
  return [...new Set([...failures, ...siteFailures(root)])];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = checkArchitecture();
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
  console.log("Layers, domains, external modules, globals, paths and the shared briefing entry points passed.");
}
