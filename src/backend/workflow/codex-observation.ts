import type { ThreadEvent } from "@openai/codex-sdk";
import type { AiAttempt, AiObservation } from "../../shared/lib/ai-observation";

/** What the executor knows about one Codex attempt when it starts. */
export interface CodexObservationInput {
  auth: AiAttempt["auth"];
  role: string;
  requestedModel?: string;
  requestedReasoning?: string;
  jobId: string;
  runId?: string;
  taskId?: string;
  prompt: string;
  observation: AiObservation;
  changed(): void;
}
/** The executor reports each attempt here. The observer is passed in, so this folder knows no telemetry. */
export interface CodexObservationPort {
  begin(input: CodexObservationInput): Promise<{
    configOverrides: string[];
    event(event: ThreadEvent): void;
    finish(
      status: "completed" | "failed" | "cancelled",
      failureType?: string,
    ): Promise<void>;
  }>;
}
