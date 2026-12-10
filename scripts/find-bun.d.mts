export type BunResolution = {
  bun?: string;
  invalidConfigured?: string;
};

export function resolveBun(env?: NodeJS.ProcessEnv): BunResolution;
