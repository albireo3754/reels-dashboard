import path from "node:path";
import { z } from "zod";
import {
  ContentLibrary,
  LocalMediaRejected,
  mediaExtensions,
  prepareLocalMedia,
} from "../../features/content-library";
import { errorMessage } from "../../shared/lib/errors";
import { LocalStore, StoreUnreadable } from "../../shared/lib/storage";
import { localPathSchema } from "../../shared/local-resources";
import { agentFailure, CliError, type ErrorDetails } from "./outcome";
import { profileRoot } from "./status";
import {
  parseJson,
  parseOptions,
  readInputFile,
  readStdin,
  wantsHelp,
  type CliIO,
} from "./tool-command";

export const prepareMediaOptions = {
  "project-id": { type: "string" },
  selection: { type: "string" },
  destination: { type: "string" },
  list: { type: "boolean" },
} as const;

export const prepareMediaUsage =
  "reels prepare-media --project-id <id> --selection <file|-> --destination <abs> | --list [--project-id <id>]";

export const prepareMediaHelp = `Usage: reels prepare-media --project-id <id> --selection <file|-> --destination <abs>
       reels prepare-media --list [--project-id <id>]
Copies registered media to a new folder with receipt.json. Works without the app.
--selection    File holding a JSON array of absolute registered paths, or - for stdin.
--destination  New folder: it must not exist, and its parent must exist and not be a symlink.
--list         Read-only. Projects, or one project's registered paths. Works without the app.
Select files, not folders; for a folder resource list the files inside it. Media: ${mediaExtensions.join(" ")}
Example: reels prepare-media --list --project-id sample
Example: echo '["/abs/clip.mov"]' | reels prepare-media --project-id sample --selection - --destination /abs/new-dir`;

export type PrepareMediaScope = {
  readOnly?: boolean;
  inFlight?: ErrorDetails;
};

const shellArg = (value: unknown) => {
  const text = String(value);
  return /^[\w@%+=:,./-]+$/.test(text)
    ? text
    : `'${text.replaceAll("'", `'\\''`)}'`;
};

export const storeFailure = (error: StoreUnreadable) =>
  new CliError(
    "STORE_UNREADABLE",
    `Could not read the app's saved data at ${error.file}: ${error.message}`,
    {
      hint: "Neither retrying nor changing the input helps. The file is damaged, unreadable, or written by a newer app; in that last case update the CLI.",
    },
  );

async function listMedia(root: string, projectId: string | undefined) {
  const store = new LocalStore(root);
  try {
    if (projectId === undefined)
      return {
        projects: (await store.load()).projects.map(
          ({ id, title, resources }) => ({
            id,
            title,
            resources: resources?.length ?? 0,
          }),
        ),
      };
    const { project, resources } = await new ContentLibrary(store).get(
      projectId,
    );
    return { id: project.id, title: project.title, resources };
  } catch (error) {
    if (error instanceof StoreUnreadable) throw storeFailure(error);
    throw agentFailure(error, () => ({ next: ["reels prepare-media --list"] }));
  }
}

export async function runPrepareMediaCommand(
  args: string[],
  io: CliIO,
  scope: PrepareMediaScope,
) {
  // Before parsing, so a bad option in a read-only listing also reads as one.
  scope.readOnly = args.includes("--list");
  if (wantsHelp(args, prepareMediaOptions))
    return { data: { help: prepareMediaHelp } };
  const options = parseOptions(args, prepareMediaOptions, prepareMediaUsage);
  const projectId = options["project-id"];
  const { selection, destination, list } = options;
  if (list) {
    if (selection !== undefined || destination !== undefined)
      throw new CliError("USAGE", "--list only takes --project-id.", {
        usage: prepareMediaUsage,
      });
    return { data: await listMedia(profileRoot(io), projectId) };
  }
  if (!projectId || !selection || !destination)
    throw new CliError(
      "USAGE",
      "--project-id, --selection and --destination are all required.",
      { usage: prepareMediaUsage },
    );
  if (
    !path.isAbsolute(destination) ||
    path.resolve(destination) !== destination
  )
    throw new CliError(
      "USAGE",
      "--destination must be a normalized absolute path, without a trailing slash.",
      { usage: prepareMediaUsage },
    );
  const text =
    selection === "-"
      ? await readStdin(io)
      : await readInputFile(selection, "--selection", io);
  const paths = z
    .array(localPathSchema)
    .safeParse(parseJson(text, selection === "-" ? "stdin" : selection));
  if (!paths.success)
    throw new CliError(
      "INVALID_INPUT",
      "--selection must be a JSON array of registered absolute media paths.",
      { usage: prepareMediaUsage },
    );
  // load() only reads, so this never writes to the app's store.
  const library = new ContentLibrary(new LocalStore(profileRoot(io)));
  const hint = `Inspect ${destination} before retrying; it may be incomplete.`;
  scope.inFlight = { retry: "inspect_first", writeOutcome: "unknown", hint };
  try {
    return {
      data: await prepareLocalMedia(library, {
        projectId,
        sources: paths.data,
        destination,
      }),
    };
  } catch (error) {
    if (error instanceof StoreUnreadable) throw storeFailure(error);
    const message = errorMessage(error);
    if (error instanceof LocalMediaRejected)
      throw new CliError("INVALID_INPUT", message, {
        usage: prepareMediaUsage,
        ...(error.issues.length
          ? {
              issues: error.issues,
              next: [
                `reels prepare-media --list --project-id ${shellArg(projectId)}`,
              ],
            }
          : {}),
        ...(/parent must not be a symlink/.test(message)
          ? {
              hint: "Use the real path of the parent folder. On macOS /tmp is a symlink to /private/tmp.",
            }
          : {}),
      });
    throw new CliError("PREPARE_FAILED", message, { hint });
  }
}
