/**
 * Builds an isolated FFmpeg with zscale when the installed build lacks it.
 *
 * The installed ffmpeg is never modified. Homebrew is used only at build time to locate the x264/x265
 * libraries to link against; the zimg bottle is downloaded by its pinned digest. After the build every non-system library
 * (x264, x265, zimg and their dependencies) is copied into .build/media/lib and every reference is
 * rewritten to @loader_path, so later Homebrew upgrades or brew cleanup cannot break the private
 * build. Their license files are kept per component under .build/media/vendor-licenses/<name-version>/.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readSync, closeSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const FFMPEG_VERSION = "8.1";
const FFMPEG_SHA = "b072aed6871998cce9b36e7774033105ca29e33632be5b6347f3206898e0756a";
const ZIMG_VERSION = "3.0.6";
// The arm64 bottle built for macOS 15, the packaging target. Registry blobs are addressed by this digest.
const ZIMG_BOTTLE_SHA = "ee8314ce01c48102e3f977540d6095a444ceb8bce71f1868199c47cad4ce12e4";
const ZIMG_BOTTLE_URL = "https://ghcr.io/v2/homebrew/core/zimg/blobs/sha256:" + ZIMG_BOTTLE_SHA;
// Bump when the recipe changes so an older cached build is rebuilt.
const RECIPE = 2;
const MINIMAL_ENV = { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", TMPDIR: process.env.TMPDIR ?? "/tmp" };

// Build chatter goes to stderr; stdout stays free for the caller.
const execute = (command, options = {}) => execFileSync(command[0], command.slice(1), { stdio: ["ignore", 2, "inherit"], ...options });
const output = (command) => execFileSync(command[0], command.slice(1), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
function sha(file) {
  const digest = createHash("sha256"), descriptor = openSync(file, "r"), chunk = Buffer.alloc(1024 * 1024);
  try { for (let read; (read = readSync(descriptor, chunk, 0, chunk.length, null)) > 0;) digest.update(chunk.subarray(0, read)); }
  finally { closeSync(descriptor); }
  return digest.digest("hex");
}
const isSystem = (dependency) => dependency.startsWith("/System/Library/") || dependency.startsWith("/usr/lib/");
const dependencies = (file) => output(["/usr/bin/otool", "-L", file]).split("\n").slice(1).map((line) => line.trim().split(" (")[0]).filter(Boolean);
function machos(prefix) {
  const lib = path.join(prefix, "lib");
  return [path.join(prefix, "bin/ffmpeg"), path.join(prefix, "bin/ffprobe"),
    ...readdirSync(lib).sort().map((name) => path.join(lib, name)).filter((file) => file.endsWith(".dylib") && lstatSync(file).isFile())];
}
function licenseRoot(real) {
  const cellar = /^(.*\/Cellar\/[^/]+\/[^/]+)\//.exec(real);
  if (cellar) return cellar[1];
  return real.includes("/lib/") ? real.slice(0, real.lastIndexOf("/lib/")) : path.dirname(real);
}
function walk(directory, found = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(file, found); else if (entry.isFile()) found.push(file);
  }
  return found;
}
/** Copies non-system libraries into prefix/lib and rewrites every reference to @loader_path. */
function vendor(prefix) {
  const lib = path.join(prefix, "lib"), licenses = path.join(prefix, "vendor-licenses");
  const queue = machos(prefix), seen = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    chmodSync(file, 0o755);
    let own = null;
    if (file.endsWith(".dylib")) {
      own = path.basename(file);
      execute(["/usr/bin/install_name_tool", "-id", "@loader_path/" + own, file]);
    }
    for (const dependency of dependencies(file)) {
      if (isSystem(dependency) || dependency.startsWith("@loader_path/")) continue;
      const name = path.basename(dependency);
      if (name === own) continue;
      if (dependency.startsWith("@")) throw new Error("Unexpected dependency " + dependency + " in " + path.basename(file));
      const target = path.join(lib, name);
      if (!existsSync(target)) {
        const real = realpathSync(dependency);
        copyFileSync(real, target);
        chmodSync(target, 0o755);
        queue.push(target);
        const root = licenseRoot(real);
        const destination = path.join(licenses, path.basename(path.dirname(root)) + "-" + path.basename(root));
        if (!existsSync(destination)) {
          const found = walk(root).filter((candidate) => /^(LICENSE|COPYING|NOTICE|COPYRIGHT)/i.test(path.basename(candidate))
            && !path.relative(root, candidate).split(path.sep).slice(0, -1).some((part) => ["bin", "lib", "include", "man"].includes(part)));
          if (!found.length) throw new Error("No license text found for " + root);
          for (const candidate of found) {
            const copy = path.join(destination, path.relative(root, candidate));
            mkdirSync(path.dirname(copy), { recursive: true });
            copyFileSync(candidate, copy);
          }
        }
      }
      const reference = path.basename(path.dirname(file)) === "bin" ? "@loader_path/../lib/" + name : "@loader_path/" + name;
      execute(["/usr/bin/install_name_tool", "-change", dependency, reference, file]);
    }
  }
  for (const file of machos(prefix)) execute(["/usr/bin/codesign", "--force", "--sign", "-", file]);
}
/** Reasons the build cannot be reused: outside references, failed launch or missing encoders. */
function problems(prefix) {
  const found = [];
  for (const file of machos(prefix)) {
    const outside = dependencies(file).filter((dependency) => !isSystem(dependency) && !dependency.startsWith("@loader_path/"));
    if (outside.length) found.push(path.basename(file) + " links " + JSON.stringify(outside));
  }
  if (found.length) return found;
  let run = spawnSync(path.join(prefix, "bin/ffmpeg"), ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64:d=0.2",
    "-vf", "zscale=w=32:h=32", "-c:v", "libx265", "-f", "null", "-"], { env: MINIMAL_ENV, encoding: "utf8" });
  if (run.status !== 0) found.push("ffmpeg x265/zscale smoke test failed: " + String(run.stderr ?? "").trim().slice(-300));
  run = spawnSync(path.join(prefix, "bin/ffprobe"), ["-version"], { env: MINIMAL_ENV, encoding: "utf8" });
  if (run.status !== 0) found.push("ffprobe failed to start");
  return found;
}
function cached(prefix) {
  const marker = path.join(prefix, "build-source.json");
  if (!existsSync(marker) || !existsSync(path.join(prefix, "bin/ffmpeg"))) return false;
  try { if (JSON.parse(readFileSync(marker, "utf8")).recipe !== RECIPE) return false; } catch { return false; }
  return !problems(prefix).length;
}
const which = (name) => { const found = spawnSync("/usr/bin/which", [name], { encoding: "utf8" }); return found.status === 0 ? found.stdout.trim() : null; };

/** Returns the ffmpeg/ffprobe to bundle: the cached private build, the installed one with zscale, or a fresh private build. */
export async function buildMedia({ build, ffmpeg, ffprobe }) {
  const prefix = path.join(build, "media");
  if (cached(prefix)) return { ffmpeg: path.join(prefix, "bin/ffmpeg"), ffprobe: path.join(prefix, "bin/ffprobe") };
  if (output([ffmpeg, "-hide_banner", "-filters"]).includes(" zscale ")) return { ffmpeg, ffprobe };
  if (os.arch() !== "arm64")
    throw new Error("Supply FFMPEG_BIN/FFPROBE_BIN built with zscale for this architecture; the private recipe targets Apple Silicon/macOS 15.");
  const brew = which("brew");
  if (!brew) throw new Error("Homebrew is required at build time to locate x264/x265 and fetch zimg");
  const deps = path.join(build, "deps");
  mkdirSync(deps, { recursive: true });
  const zimg = path.join(deps, "zimg", ZIMG_VERSION);
  if (!existsSync(path.join(zimg, "lib/libzimg.2.dylib"))) { // an extracted, checksum-verified bottle is reused
    // Fetched by digest: `brew fetch` follows the host macOS, and a newer host gets a bottle that no longer runs on macOS 15.
    const bottle = path.join(deps, "zimg-" + ZIMG_VERSION + ".bottle.tar.gz");
    if (!existsSync(bottle) || sha(bottle) !== ZIMG_BOTTLE_SHA) {
      const response = await fetch(ZIMG_BOTTLE_URL, { headers: { Authorization: "Bearer QQ==" } }); // Homebrew's anonymous pull token
      if (!response.ok || !response.body) throw new Error("zimg bottle download failed: " + response.status);
      await pipeline(Readable.fromWeb(response.body), createWriteStream(bottle + ".partial"));
      renameSync(bottle + ".partial", bottle);
    }
    if (sha(bottle) !== ZIMG_BOTTLE_SHA) throw new Error("zimg bottle checksum mismatch. Review and update the pinned source checksum before building.");
    execute(["/usr/bin/tar", "-xf", bottle, "-C", deps]);
  }
  const pc = path.join(zimg, "lib/pkgconfig/zimg.pc");
  chmodSync(pc, 0o644);
  writeFileSync(pc, readFileSync(pc, "utf8").replaceAll("@@HOMEBREW_CELLAR@@/zimg/" + ZIMG_VERSION, zimg));
  const library = realpathSync(path.join(zimg, "lib/libzimg.2.dylib"));
  chmodSync(library, 0o755);
  execute(["/usr/bin/install_name_tool", "-id", library, library]);
  execute(["/usr/bin/codesign", "--force", "--sign", "-", library]);
  const url = "https://ffmpeg.org/releases/ffmpeg-" + FFMPEG_VERSION + ".tar.xz";
  const tarball = path.join(build, "ffmpeg-" + FFMPEG_VERSION + ".tar.xz");
  if (!existsSync(tarball)) {
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error("FFmpeg source download failed: " + response.status);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(tarball + ".partial"));
    renameSync(tarball + ".partial", tarball);
  }
  if (sha(tarball) !== FFMPEG_SHA) throw new Error("FFmpeg source checksum mismatch");
  const source = path.join(build, "ffmpeg-" + FFMPEG_VERSION);
  rmSync(source, { recursive: true, force: true }); // a fresh tree so configure options always apply
  execute(["/usr/bin/tar", "-xf", tarball, "-C", build]);
  const codecRoots = ["x264", "x265"].map((name) => output([brew, "--prefix", name]));
  const env = { ...process.env, PKG_CONFIG_PATH: [zimg, ...codecRoots].map((root) => path.join(root, "lib/pkgconfig")).join(":"),
    MACOSX_DEPLOYMENT_TARGET: "15.0" };
  const partial = path.join(build, "media.partial");
  rmSync(partial, { recursive: true, force: true });
  execute([path.join(source, "configure"), "--prefix=" + partial, "--enable-shared", "--disable-static", "--disable-doc", "--disable-ffplay",
    "--enable-gpl", "--enable-version3", "--enable-libx264", "--enable-libx265", "--enable-libzimg", "--enable-videotoolbox",
    "--enable-audiotoolbox", "--enable-pthreads", "--disable-libxcb", "--disable-xlib", "--cc=clang",
    "--extra-ldflags=-Wl,-headerpad_max_install_names"], { cwd: source, env });
  execute(["make", "-j" + Math.min(8, os.cpus().length || 2)], { cwd: source, env });
  execute(["make", "install"], { cwd: source, env });
  rmSync(path.join(partial, "lib/pkgconfig"), { recursive: true, force: true }); // pkg-config files carry the build prefix
  vendor(partial);
  for (const name of readdirSync(source))
    if ((name.startsWith("COPYING") || name.startsWith("LICENSE")) && statSync(path.join(source, name)).isFile())
      copyFileSync(path.join(source, name), path.join(partial, name));
  const vendored = path.join(partial, "vendor-licenses");
  writeFileSync(path.join(partial, "build-source.json"), JSON.stringify({
    recipe: RECIPE, ffmpegVersion: FFMPEG_VERSION, ffmpegSourceSHA256: FFMPEG_SHA, ffmpegSourceURL: url,
    zimgVersion: ZIMG_VERSION, zimgBottleSHA256: ZIMG_BOTTLE_SHA, target: "arm64-macos15",
    features: ["libx264", "libx265", "libzimg", "videotoolbox", "audiotoolbox"],
    vendored: existsSync(vendored) ? readdirSync(vendored).sort() : [],
  }, null, 2) + "\n");
  const failed = problems(partial);
  if (failed.length) throw new Error("Private FFmpeg build failed verification: " + failed.join("; "));
  rmSync(prefix, { recursive: true, force: true });
  renameSync(partial, prefix);
  return { ffmpeg: path.join(prefix, "bin/ffmpeg"), ffprobe: path.join(prefix, "bin/ffprobe") };
}
