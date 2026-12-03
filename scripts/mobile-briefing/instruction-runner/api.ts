// The site's claim and status endpoints, plus how a refused report is read.
import {
  UUID,
  type AgentName,
  type EndLevel,
  type ErrorCode,
  type FinalStatus,
} from "./shared";

export interface StatusBody {
  status: "running" | FinalStatus;
  sessionName?: string;
  summary?: string;
  question?: string;
  errorCode?: ErrorCode;
}
export interface ClaimedItem {
  parentId: string | null;
  agent: AgentName | null;
  id: string;
  text: string;
  target: string | null;
  endLevel: EndLevel | null;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** For a 409: the instruction's current state as the site reports it. */
    readonly current: { status?: string; errorCode?: string } = {},
  ) {
    super("HTTP " + status);
  }
}

const TERMINAL = ["needs_user", "done", "failed"];

/** Reads a refused status report. "acked": the site already holds what we sent
 * (or, for running, a later state), i.e. an earlier report landed and only its
 * response was lost. "claim_lost": the site failed the claim (CLAIM_LOST).
 * Anything else, including a 409 without the current state, is "rejected". */
export function conflictOutcome(
  sent: StatusBody["status"],
  err: ApiError,
): "acked" | "claim_lost" | "rejected" {
  const current = err.current.status;
  if (err.status !== 409 || !current) return "rejected";
  if (current === "failed" && err.current.errorCode === "CLAIM_LOST")
    return "claim_lost";
  if (current === sent) return "acked";
  if (sent === "running" && TERMINAL.includes(current)) return "acked";
  return "rejected";
}
export interface InstructionApi {
  claim(capacity: number): Promise<{ enabled: boolean; items: unknown[] }>;
  status(id: string, body: StatusBody): Promise<void>;
}

export type RawRequest = (
  route: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

export function createInstructionApi(request: RawRequest): InstructionApi {
  return {
    async claim(capacity) {
      const r = await request("/api/bridge/instructions/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ capacity }),
      });
      if (!r.ok) throw new ApiError(r.status);
      const body = (await r.json()) as Record<string, unknown>;
      return {
        enabled: body?.enabled === true,
        items: Array.isArray(body?.items) ? body.items : [],
      };
    },
    async status(id, body) {
      if (!UUID.test(id)) throw new ApiError(400);
      const r = await request("/api/bridge/instructions/" + id + "/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        let current: { status?: string; errorCode?: string } = {};
        if (r.status === 409) {
          const b = (await r.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;
          const code = b?.error_code ?? b?.errorCode;
          current = {
            ...(typeof b?.status === "string" ? { status: b.status } : {}),
            ...(typeof code === "string" ? { errorCode: code } : {}),
          };
        }
        throw new ApiError(r.status, current);
      }
    },
  };
}
