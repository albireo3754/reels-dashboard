import { constants } from "node:fs";
import { access, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ContentLibrary,
  createMediaDestination,
  LocalMediaRejected,
} from "../../../backend/content";
import { errorMessage } from "../../../shared/lib/errors";
import { LocalStore, StoreUnreadable } from "../../../backend/storage/local-store";
import { actionOf, commandUsage, type CommandRecord, type Scope } from "../command";
import { CliError, exitCodes } from "../outcome";
import { storeFailure } from "./store-failure";
import { profileRoot } from "../status";
import type { CliIO } from "../tool-input";
import { supported, workFile } from "../../../engine/media/work-copy-media";

type WorkCopyContext = { io: CliIO; scope: Scope };
type WorkCopyOptions = { "project-id"?: string; file?: string[]; destination: string };

async function mediaTools({ env, script }: CliIO, signal: AbortSignal) {
  const folder = script ? path.dirname(script) : process.cwd();
  const root = script
    ? path.resolve(
        folder,
        path.basename(script) === "main.ts" ? "../../.." : "..",
      )
    : folder;
  for (const bin of [
    path.join(root, "editor-runtime/bin"),
    path.join(root, "native/editor-engine/.build/runtime/bin"),
  ]) {
    const ffmpeg = env.REELS_PREVIEW_FFMPEG ?? path.join(bin, "ffmpeg");
    const ffprobe = env.REELS_PREVIEW_FFPROBE ?? path.join(bin, "ffprobe");
    const usable = async (p: string) =>
      path.isAbsolute(p) &&
      (await access(p, constants.X_OK).then(
        () => true,
        () => false,
      ));
    if ((await usable(ffmpeg)) && (await usable(ffprobe)))
      return { ffmpeg, ffprobe, signal };
  }
  throw new CliError(
    "MEDIA_TOOLS_MISSING",
    "Build the editor runtime or set REELS_PREVIEW_FFMPEG and REELS_PREVIEW_FFPROBE.",
    {
      exitCode: exitCodes.localIo,
      retry: "no",
      writeOutcome: "not_applied",
    },
  );
}

async function select(
  io: CliIO,
  id: string | undefined,
  files: string[] | undefined,
) {
  const library = new ContentLibrary(new LocalStore(profileRoot(io)));
  const sources =
    files ??
    (await library.get(id!)).resources
      .filter((r) => r.role === "footage")
      .map((r) => r.path);
  if (!sources.length)
    throw new Error(
      "No registered footage. Choose individual files with --file.",
    );
  const names = new Set<string>();
  for (const source of sources) {
    if (
      !path.isAbsolute(source) ||
      path.resolve(source) !== source ||
      !supported.test(source)
    )
      throw new Error(
        `Expected an absolute JPG, JPEG, PNG, MOV, MP4 or M4V path: ${source}`,
      );
    const name = path.basename(source).normalize("NFC").toLowerCase();
    if (names.has(name))
      throw new Error(`Selected filenames collide: ${source}`);
    names.add(name);
    const info = id
      ? (await library.resolveMedia(id, source)).info
      : await lstat(source);
    if (!info.isFile()) throw new Error(`Expected a regular file: ${source}`);
  }
  return sources;
}

async function run({ io, scope }: WorkCopyContext, { "project-id": id, file, destination }: WorkCopyOptions) {
  if (
    !path.isAbsolute(destination) ||
    path.resolve(destination) !== destination ||
    (id === undefined ? !file : !id || file)
  )
    throw new CliError(
      "USAGE",
      "Choose one project or one or more files and a new absolute destination.",
    );
  const started = Date.now();
  let sources;
  try {
    sources = await select(io, id, file);
  } catch (error) {
    if (error instanceof StoreUnreadable) throw storeFailure(error);
    throw new CliError("INVALID_INPUT", errorMessage(error), {
      usage: commandUsage(workCopy),
    });
  }
  const tools = await mediaTools(io, scope.signal);
  const hint = `Inspect ${destination} before retrying; it may be incomplete.`;
  scope.signal.throwIfAborted();
  scope.inFlight = { retry: "inspect_first", writeOutcome: "unknown", hint };
  try {
    await createMediaDestination(destination);
    const entries = [];
    const issues = [];
    for (const source of sources) {
      scope.signal.throwIfAborted();
      try {
        entries.push(await workFile(source, destination, tools));
      } catch (error) {
        scope.signal.throwIfAborted();
        issues.push({ path: [source], message: errorMessage(error) });
      }
    }
    const receipt = {
      schemaVersion: 1,
      projectId: id,
      createdAt: new Date().toISOString(),
      elapsedMs: Date.now() - started,
      originalBytes: entries.reduce((sum, e) => sum + e.original.bytes, 0),
      workBytes: entries.reduce((sum, e) => sum + e.work.bytes, 0),
      entries,
      issues,
    };
    const receiptPath = path.join(destination, "receipt.json");
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    if (issues.length)
      throw new CliError(
        "PREPARE_FAILED",
        `${issues.length} of ${sources.length} files failed. See ${receiptPath}.`,
        { issues, hint },
      );
    return { data: { receiptPath, ...receipt } };
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error instanceof LocalMediaRejected)
      throw new CliError("INVALID_INPUT", error.message);
    throw new CliError("PREPARE_FAILED", errorMessage(error), { hint });
  }
}

export const workCopy: CommandRecord<WorkCopyContext> = {
  name: "work-copy",
  needsApp: false,
  guide: "delivery",
  context: ({ io, scope }) => ({ io, scope }),
  actions: {
    "": actionOf<WorkCopyContext>()({
      summary: "Make smaller photo and video copies offline, with receipt.json.",
      usage: "(--project-id <id> | --file <abs> [--file <abs> ...]) --destination <abs>",
      notes: `Originals stay in place. Photos up to 1920px, video up to 1080p/30 fps with audio. HDR video becomes SDR.
VideoToolbox first, CPU fallback. In-range SDR files are copied unchanged.`,
      options: {
        "project-id": { type: "string", value: "id", summary: "All footage files registered to one dashboard card." },
        file: { type: "string", value: "abs", multiple: true, summary: "Absolute local file: JPG, JPEG, PNG, MOV, MP4, M4V." },
        destination: { type: "string", value: "abs", required: true, summary: "New absolute directory with an existing real parent." },
      },
      readOnly: false,
      examples: [
        "reels work-copy --project-id sample --destination /abs/evidence/work",
        "reels work-copy --file /abs/photo.jpg --file /abs/clip.mov --destination /abs/work",
      ],
      run,
    }),
  },
};
