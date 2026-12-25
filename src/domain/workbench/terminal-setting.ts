/** Saved terminal toggle, whether REELS_DEV_MODE=1 forces it on, and whether this run has it. */
export interface TerminalSetting {
  readonly enabled: boolean;
  readonly forcedByEnvironment: boolean;
  readonly active: boolean;
}
