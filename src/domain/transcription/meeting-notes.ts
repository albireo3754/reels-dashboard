import type { CreditProvider } from "../credit/api-credit";

/** Meeting notes is one feature on the shared API credit (`./api-credit`); it owns no balance. */
export type MeetingResult = {
  provider: CreditProvider | "codex-session";
  text: string;
  /** The provider answered but heard no speech; `text` is then "". */
  empty?: true;
};
export interface MeetingNotesBridge {
  transcribe(context: string): Promise<MeetingResult | null>;
  summarize(input: { context: string; transcript: string; allowCodexSession: boolean }): Promise<MeetingResult>;
}
