import path from "node:path";
import { z } from "zod";
import {
  ContentLibrary,
  LocalMediaRejected,
  mediaExtensions,
  prepareLocalMedia,
} from "../../../backend/content";
import { errorMessage } from "../../../shared/lib/errors";
import { LocalStore, StoreUnreadable } from "../../../backend/storage/local-store";
import { localPathSchema } from "../../../domain/content/local-resources";
import { actionOf, commandUsage, type CommandRecord, type Scope } from "../command";
import { agentFailure, CliError } from "../outcome";
import { profileRoot } from "../status";
import { shellArg } from "../tool-command";
import { parseJson, readInputFile, readStdin, type CliIO } from "../tool-input";
import { storeFailure } from "./store-failure";

type PrepareMediaContext = { io: CliIO; scope: Scope };
type PrepareMediaOptions = { "project-id"?: string; selection?: string; destination?: string; list?: boolean };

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

async function run({ io, scope }: PrepareMediaContext, options: PrepareMediaOptions) {
  const projectId = options["project-id"];
  const { selection, destination, list } = options;
  if (list) {
    if (selection !== undefined || destination !== undefined)
      throw new CliError("USAGE", "--list only takes --project-id.");
    return { data: await listMedia(profileRoot(io), projectId) };
  }
  if (!projectId || !selection || !destination)
    throw new CliError(
      "USAGE",
      "--project-id, --selection and --destination are all required.",
    );
  if (
    !path.isAbsolute(destination) ||
    path.resolve(destination) !== destination
  )
    throw new CliError(
      "USAGE",
      "--destination must be a normalized absolute path, without a trailing slash.",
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
      { usage: commandUsage(prepareMedia) },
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
        usage: commandUsage(prepareMedia),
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

export const prepareMedia: CommandRecord<PrepareMediaContext> = {
  name: "prepare-media",
  needsApp: false,
  guide: "delivery",
  context: ({ io, scope }) => ({ io, scope }),
  actions: {
    "": actionOf<PrepareMediaContext>()({
      summary: "Copy registered media to a new folder with receipt.json.",
      usage: "--project-id <id> --selection <file|-> --destination <abs> | --list [--project-id <id>]",
      notes: `Select files, not folders; for a folder resource list the files inside it. Media: ${mediaExtensions.join(" ")}`,
      options: {
        "project-id": { type: "string", value: "id", summary: "The dashboard card that registers the media." },
        selection: {
          type: "string",
          value: "file|-",
          summary: "File holding a JSON array of absolute registered paths, or - for stdin.",
        },
        destination: {
          type: "string",
          value: "abs",
          summary: "New folder: it must not exist, and its parent must exist and not be a symlink.",
        },
        list: { type: "boolean", summary: "Read-only. Projects, or one project's registered paths." },
      },
      readOnly: ({ list }) => list === true,
      examples: [
        "reels prepare-media --list --project-id sample",
        `echo '["/abs/clip.mov"]' | reels prepare-media --project-id sample --selection - --destination /abs/new-dir`,
      ],
      run,
    }),
  },
};
