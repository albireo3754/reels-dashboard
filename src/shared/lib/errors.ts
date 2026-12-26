/** User-facing text for a thrown value. Non-Error throws keep their string form unless a fallback is given. */
export function errorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) return error.message;
  return fallback ?? String(error);
}

/** An error whose machine code stays out of the message, for a message that people also see in the app. */
export const codedError = (code: string, message: string) => Object.assign(new Error(message), { code });
