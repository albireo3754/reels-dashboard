export const museMessageLimit = 8000;
export type MuseResult =
  | "complete"
  | "unpaired"
  | "busy"
  | "invalid"
  | "offline"
  | "interrupted"
  | "stopped";

export interface MuseBridge {
  paired(): Promise<boolean>;
  send(message: string, onReply: (text: string) => void): Promise<MuseResult>;
  stop(): Promise<void>;
}
