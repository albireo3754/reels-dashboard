export type Choice = "undecided" | "included" | "excluded";
// Both the recover() guard and the retry button accept only a 64-hex digest.
export const isRecoveryDigest = (v: string) => /^[0-9a-f]{64}$/i.test(v);
