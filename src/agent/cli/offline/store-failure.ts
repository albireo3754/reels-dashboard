import type { StoreUnreadable } from "../../../backend/storage/local-store";
import { CliError } from "../outcome";

/** What a command that reads the app's saved data reports when it cannot be read. */
export const storeFailure = (error: StoreUnreadable) =>
  new CliError(
    "STORE_UNREADABLE",
    `Could not read the app's saved data at ${error.file}: ${error.message}`,
    {
      hint: "Neither retrying nor changing the input helps. The file is damaged, unreadable, or written by a newer app; in that last case update the CLI.",
    },
  );
