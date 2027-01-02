/** Test options for a check that holds only on macOS; elsewhere it is skipped with the reason shown. */
export const macOnly = (why: string) =>
  process.platform === "darwin" ? {} : { skip: `macOS only: ${why}` };
