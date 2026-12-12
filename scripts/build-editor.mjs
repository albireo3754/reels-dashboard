import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, copyFileSync, cpSync, readdirSync, realpathSync, readlinkSync, rmSync, renameSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildEditorBundle } from './build-editor-bundle.mjs';
import { buildMedia } from './build-media.mjs';

if (process.platform !== 'darwin') throw new Error('The editor runtime currently targets macOS.');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engine = path.join(repo, 'native/editor-engine');
const build = path.join(engine, '.build');
const runtime = path.join(build, 'runtime-staging');
mkdirSync(build, { recursive: true });
const command = (file, args, options = {}) => execFileSync(file, args, { cwd: engine, ...options });
const text = (file, args) => command(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
rmSync(runtime, { recursive: true, force: true });
for (const directory of ['bin', 'lib', 'licenses', 'vendor']) mkdirSync(path.join(runtime, directory), { recursive: true });

// The engine is TypeScript: one bundle, run by the app's own Electron binary as Node (or by Node in development).
await buildEditorBundle(path.join(runtime, 'reels-editor.cjs'));
const canvasPackages = ['canvas', 'canvas-darwin-' + process.arch];
const canvasSource = (name) => path.join(repo, 'node_modules/@napi-rs', name);
for (const name of canvasPackages)
  if (!existsSync(canvasSource(name))) throw new Error('Missing @napi-rs/' + name + '; run npm ci on macOS ' + process.arch + '.');
// vendor/, not node_modules/: electron-builder leaves node_modules out of extraResources.
cpSync(canvasSource(canvasPackages[0]), path.join(runtime, 'vendor/canvas'), { recursive: true, dereference: true });
// The binding looks for its platform binary beside itself before it tries the platform package.
const canvasBinary = 'skia.darwin-' + process.arch + '.node';
copyFileSync(path.join(canvasSource(canvasPackages[1]), canvasBinary), path.join(runtime, 'vendor/canvas', canvasBinary));
const productName = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).build.productName;
// Packaged: <App>.app/Contents/Resources/editor-runtime -> <App>.app/Contents/MacOS/<App>. Otherwise the Node that built it.
writeFileSync(path.join(runtime, 'reels-editor'), [
  '#!/bin/sh',
  '# Launches the bundled TypeScript editor engine. Callers pass a minimal PATH, so no PATH lookup happens here.',
  'dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
  'app="$dir/../../MacOS/' + productName + '"',
  'if [ -x "$app" ]; then',
  '  ELECTRON_RUN_AS_NODE=1 exec "$app" "$dir/reels-editor.cjs" "$@"',
  'fi',
  'node="@@{REELS_EDITOR_NODE:-' + process.execPath + '}"',
  'if [ ! -x "$node" ]; then',
  '  echo "Editor error: Node runtime not found at $node; rebuild the editor runtime (npm run build:editor)." >&2',
  '  exit 1',
  'fi',
  'exec "$node" "$dir/reels-editor.cjs" "$@"',
  '',
].join('\n').replace('@@{', '$' + '{'));
chmodSync(path.join(runtime, 'reels-editor'), 0o755);

/** Compiles a single-file Swift tool, reusing the last binary while its source is unchanged. */
function swiftTool(source, name) {
  const binary = path.join(build, name), stamp = binary + '.source-sha256', digest = sha256(path.join(engine, source));
  if (!existsSync(binary) || !existsSync(stamp) || readFileSync(stamp, 'utf8').trim() !== digest) {
    command('/usr/bin/xcrun', ['swiftc', '-O', '-parse-as-library', '-target', 'arm64-apple-macos15.0',
      path.join(engine, source), '-o', binary], { stdio: 'inherit' });
    writeFileSync(stamp, digest + '\n');
  }
  copyFileSync(binary, path.join(runtime, 'bin', name));
  command('/usr/bin/codesign', ['--force', '--sign', '-', path.join(runtime, 'bin', name)], { stdio: 'inherit' });
}
// A bundled native exporter regenerates Dolby Vision metadata using hardware only.
swiftTool('hardware_render.swift', 'reels-hardware-render');
// GPU slow motion: Vision optical flow + Metal frame interpolation, hardware encoding only.
swiftTool('slowmo_render.swift', 'reels-slowmo');

const installedFFmpeg = realpathSync(process.env.FFMPEG_BIN || text('/usr/bin/which', ['ffmpeg']));
const installedFFprobe = realpathSync(process.env.FFPROBE_BIN || text('/usr/bin/which', ['ffprobe']));
const media = await buildMedia({ build, ffmpeg: installedFFmpeg, ffprobe: installedFFprobe });
const ffmpeg = realpathSync(media.ffmpeg);
const ffprobe = realpathSync(media.ffprobe);
const copied = new Map();
const byName = new Map();
const roots = new Set();
function isSystem(file) { return file.startsWith('/System/Library/') || file.startsWith('/usr/lib/'); }
function dependencies(file) {
  return text('/usr/bin/otool', ['-L', file]).split('\n').slice(1).map(line => line.trim().split(' (')[0]).filter(Boolean);
}
function rpaths(file) {
  const lines = text('/usr/bin/otool', ['-l', file]).split('\n');
  const output = [];
  for (let i = 0; i < lines.length; i++) if (lines[i].trim() === 'cmd LC_RPATH') {
    const match = lines.slice(i + 1, i + 5).join('\n').match(/\bpath (.+?) \(offset /);
    if (match) output.push(match[1].replace('@loader_path', path.dirname(file)));
  }
  return output;
}
function resolveDependency(dependency, owner) {
  if (dependency.startsWith('@loader_path')) return realpathSync(dependency.replace('@loader_path', path.dirname(owner)));
  if (dependency.startsWith('@rpath/')) {
    for (const base of rpaths(owner)) {
      const target = path.join(base, dependency.slice(7));
      if (existsSync(target)) return realpathSync(target);
    }
    throw new Error(`Cannot resolve dependency ${dependency} from ${path.basename(owner)}`);
  }
  if (!path.isAbsolute(dependency)) throw new Error(`Unsupported dynamic dependency ${dependency}`);
  return realpathSync(dependency);
}
function collect(source, destination) {
  source = realpathSync(source);
  if (copied.has(source)) return copied.get(source);
  const name = path.basename(destination);
  const previous = byName.get(name);
  const digest = createHash('sha256').update(readFileSync(source)).digest('hex');
  if (previous && previous.digest !== digest) throw new Error(`Conflicting bundled dylib basename: ${name}`);
  if (previous) { copied.set(source, previous); return previous; }
  const item = { source, destination, digest, dependencies: [] };
  copied.set(source, item); byName.set(name, item);
  copyFileSync(source, destination); chmodSync(destination, 0o755);
  const cellar = source.match(/^(.*\/Cellar\/[^/]+\/[^/]+)\//);
  if (cellar) roots.add(cellar[1]);
  else if (source.includes('/lib/')) roots.add(source.slice(0, source.lastIndexOf('/lib/')));
  for (const dependency of dependencies(source)) {
    if (isSystem(dependency)) continue;
    const actual = resolveDependency(dependency, source);
    if (actual === source) continue; // dylib's own install ID
    const child = collect(actual, path.join(runtime, 'lib', path.basename(actual)));
    item.dependencies.push({ original: dependency, destination: child.destination });
  }
  return item;
}
collect(ffmpeg, path.join(runtime, 'bin/ffmpeg'));
collect(ffprobe, path.join(runtime, 'bin/ffprobe'));
roots.add(path.dirname(path.dirname(ffmpeg)));
for (const item of new Set(copied.values())) {
  if (item.destination.endsWith('.dylib')) command('/usr/bin/install_name_tool', ['-id', `@rpath/${path.basename(item.destination)}`, item.destination]);
  for (const dependency of item.dependencies) {
    const replacement = '@loader_path/' + path.relative(path.dirname(item.destination), dependency.destination);
    command('/usr/bin/install_name_tool', ['-change', dependency.original, replacement, item.destination]);
  }
  command('/usr/bin/codesign', ['--force', '--sign', '-', item.destination], { stdio: 'ignore' });
  const unexpected = dependencies(item.destination).filter(value => value.startsWith('/') && !isSystem(value));
  if (unexpected.length) throw new Error(`Non-system external dependencies remain in ${path.basename(item.destination)}`);
}

const licenseIndex = [];
function copyLicenses(root, name) {
  const marker = path.join(root, 'build-source.json');
  const label = name ?? (existsSync(marker) ? `ffmpeg-${JSON.parse(readFileSync(marker, 'utf8')).ffmpegVersion}`
    : path.basename(path.dirname(root)) + '-' + path.basename(root));
  const output = path.join(runtime, 'licenses', label); mkdirSync(output, { recursive: true });
  let count = 0;
  function scan(directory, depth = 0) {
    if (depth > 3) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory() && !['bin', 'lib', 'include', 'man', 'vendor-licenses'].includes(entry.name)) scan(file, depth + 1);
      else if (entry.isFile() && /^(LICENSE|COPYING|NOTICE|COPYRIGHT)/i.test(entry.name)) {
        const relative = path.relative(root, file);
        mkdirSync(path.dirname(path.join(output, relative)), { recursive: true });
        copyFileSync(file, path.join(output, relative)); count++;
      }
    }
  }
  scan(root);
  for (const name of ['INSTALL_RECEIPT.json', 'sbom.spdx.json', 'build-source.json']) {
    if (existsSync(path.join(root, name))) copyFileSync(path.join(root, name), path.join(output, name));
  }
  if (!count) throw new Error(`No license text found for linked dependency ${label}`);
  licenseIndex.push({ component: label, licenseFiles: count });
}
for (const root of roots) {
  copyLicenses(root);
  // The private FFmpeg build vendors x264/x265/zimg into its own lib and keeps their licenses per component.
  const vendored = path.join(root, 'vendor-licenses');
  if (existsSync(vendored)) for (const entry of readdirSync(vendored, { withFileTypes: true }))
    if (entry.isDirectory()) copyLicenses(path.join(vendored, entry.name), entry.name);
}
for (const name of canvasPackages) {
  const source = canvasSource(name), version = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8')).version;
  const directory = path.join(runtime, 'licenses', 'napi-rs-' + name + '-' + version); mkdirSync(directory, { recursive: true });
  let count = 0;
  for (const entry of readdirSync(source)) if (/^(LICENSE|COPYING|NOTICE)/i.test(entry)) { copyFileSync(path.join(source, entry), path.join(directory, entry)); count++; }
  if (!count) writeFileSync(path.join(directory, 'LICENSE.txt'), 'MIT License. See https://github.com/Brooooooklyn/canvas/blob/main/LICENSE. Skia is BSD-3-Clause: https://skia.org/license/.\n');
  licenseIndex.push({ component: '@napi-rs/' + name + '-' + version, licenseFiles: Math.max(1, count) });
}
writeFileSync(path.join(runtime, 'licenses/components.json'), JSON.stringify(licenseIndex, null, 2) + '\n');
writeFileSync(path.join(runtime, 'licenses/README.txt'), 'This runtime includes the bundled editor engine (JavaScript), @napi-rs/canvas with Skia, FFmpeg, and linked libraries. Their licenses are included per component. The app source license does not replace these licenses. Before distributing binaries, satisfy corresponding-source and notice requirements for the exact bundled GPL/LGPL components. No Apple fonts are bundled.\n');
writeFileSync(path.join(runtime, 'build-info.json'), JSON.stringify({
  architecture: process.arch, engine: 'typescript', bundleSha256: sha256(path.join(runtime, 'reels-editor.cjs')), ffmpeg: text(ffmpeg, ['-version']).split('\n')[0],
  libraries: [...new Set(copied.values())].map(item => ({ name: path.basename(item.destination), sourceSha256: item.digest })),
}, null, 2) + '\n');
const minimal = { PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || '/tmp' };
function auditRuntime(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      if (path.isAbsolute(readlinkSync(file)) || !realpathSync(file).startsWith(runtime + path.sep)) {
        throw new Error(`Runtime symlink escapes the bundle: ${path.relative(runtime, file)}`);
      }
    } else if (entry.isDirectory()) auditRuntime(file);
    else if (entry.isFile()) {
      const magic = readFileSync(file).subarray(0, 4).toString('hex');
      if (['cffaedfe', 'cefaedfe', 'cafebabe', 'bebafeca'].includes(magic)) {
        // A prebuilt module keeps its build-machine install ID; that is its own name, not a dependency.
        const own = text('/usr/bin/otool', ['-D', file]).split('\n')[1]?.trim();
        const external = dependencies(file).filter(value => value.startsWith('/') && !isSystem(value) && value !== own);
        if (external.length) throw new Error(`Runtime binary links outside the bundle: ${path.relative(runtime, file)}`);
      }
    }
  }
}
auditRuntime(runtime);
command(path.join(runtime, 'reels-editor'), ['--help'], { env: minimal, stdio: 'ignore' });
command(path.join(runtime, 'bin/ffmpeg'), ['-version'], { env: minimal, stdio: 'ignore' });
command(path.join(runtime, 'bin/ffprobe'), ['-version'], { env: minimal, stdio: 'ignore' });
const finalRuntime = path.join(build, 'runtime');
rmSync(finalRuntime, { recursive: true, force: true });
renameSync(runtime, finalRuntime);
console.log(`Editor runtime ready: ${path.relative(repo, finalRuntime)} (${new Set(copied.values()).size} media executables/libraries)`);
