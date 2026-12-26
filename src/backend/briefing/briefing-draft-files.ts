import { readFile, stat } from "node:fs/promises";
import { errorMessage } from "../../shared/lib/errors";
import { badInput, localFailure } from "./briefing-draft-error";

/** A local file and how the caller names it, for the messages: { path: "/a/b.mp4", label: "--video" }. */
export type GivenFile = { path: string; label: string };

export const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + " MiB";

export async function readGivenFile({ path: file, label }: GivenFile, limit: number, allowEmpty = false) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    throw badInput("FILE_UNREADABLE", label + ": " + errorMessage(error));
  }
  if (!info.isFile()) throw badInput("FILE_UNREADABLE", label + " is not a file: " + file);
  if (!info.size && !allowEmpty) throw badInput("FILE_UNREADABLE", label + " is empty: " + file);
  if (info.size > limit) throw badInput("TOO_LARGE", label + " is " + mib(info.size) + "; the limit is " + mib(limit) + ".", { label });
  try {
    return new Uint8Array(await readFile(file));
  } catch (error) {
    throw localFailure("FILE_UNREADABLE", label + ": " + errorMessage(error));
  }
}
