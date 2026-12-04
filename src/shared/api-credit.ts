import type { CreditProvider } from "./lib/credit-provider";

/**
 * Paid API credit shared by every feature of the app: one balance per provider (entered by the
 * operator from the provider console), one reservation ledger, one official key per provider.
 * Features plug in through `apiCreditFeatures`; the credit itself knows nothing about them
 * beyond their switch and label.
 */
export type { CreditProvider };
export const creditProviderList = ["openai", "claude"] as const satisfies readonly CreditProvider[];

/** Every feature that may spend the credit. Add an entry here to connect a new one. */
export const apiCreditFeatures = {
  "meeting-notes": {
    label: "전사·회의록",
    providers: ["openai", "claude"],
    switchName: "REELS_MEETING_API_ENABLED=1",
    on: (env: Env) => env.REELS_MEETING_API_ENABLED === "1",
  },
  "episode-transcript": {
    label: "회차 API 전사",
    providers: ["openai"],
    // Shares the meeting switch: it was introduced as part of the meeting transcription path.
    switchName: "REELS_MEETING_API_ENABLED=1",
    on: (env: Env) => env.REELS_MEETING_API_ENABLED === "1",
  },
  "inline-suggest": {
    label: "✦ 추천 받기",
    providers: ["openai", "claude"],
    switchName: "REELS_SUGGEST_API=openai|claude",
    on: (env: Env, provider: CreditProvider) => env.REELS_SUGGEST_API === provider,
  },
  "blog-outreach": {
    label: "이웃 글 채점(CLI)",
    providers: ["openai", "claude"],
    switchName: "REELS_OUTREACH_GRADE_API 또는 gradeApi 설정",
    // A separate CLI process decides its own switch before it reserves.
    on: undefined,
  },
} as const satisfies Record<string, ApiCreditFeatureSpec>;
type Env = Readonly<Record<string, string | undefined>>;
type ApiCreditFeatureSpec = {
  label: string;
  providers: readonly CreditProvider[];
  switchName: string;
  on: ((env: Env, provider: CreditProvider) => boolean) | undefined;
};
export type ApiCreditFeatureId = keyof typeof apiCreditFeatures;
export const isApiCreditFeature = (value: unknown): value is ApiCreditFeatureId =>
  typeof value === "string" && Object.hasOwn(apiCreditFeatures, value);
/** Whether a feature's own switch is on in this process; an external feature reports `null`. */
export function apiCreditFeatureOn(feature: ApiCreditFeatureId, env: Env, provider: CreditProvider): boolean | null {
  const spec: ApiCreditFeatureSpec = apiCreditFeatures[feature];
  if (!spec.providers.includes(provider)) return false;
  return spec.on ? spec.on(env, provider) : null;
}

/**
 * Why the balance is unknown or a call cannot go out. Balance reasons: nothing entered, an entry
 * past its 8-day window, a credit past its expiry, a malformed entry or ledger. Call reasons: no
 * official key, no feature switched on, credit shared with other tools, the 10% reserve reached.
 */
export type ApiCreditReason =
  | "no-observation" | "stale-observation" | "credit-expired" | "invalid-observation" | "invalid-ledger"
  | "no-key" | "switch-off" | "shared-spend" | "reserve-floor";

export type ApiCreditFeatureState = {
  id: ApiCreditFeatureId;
  label: string;
  switchName: string;
  /** This process's switch; null for a feature another process switches (the CLI). */
  on: boolean | null;
  /** Can call right now: the credit is ready and the switch is on (external: ready). */
  callable: boolean;
  /** Spend since the current observation, settled cost or the reserved upper bound. */
  spentUsd: number;
};

export type ApiCredit = {
  provider: CreditProvider;
  status: "unknown" | "snapshot" | "estimated";
  /** Key, exclusive balance and 10% reserve all pass, independent of any feature switch. */
  ready: boolean;
  /** At least one feature in this process can call. */
  enabled: boolean;
  totalUsd?: number;
  remainingUsd?: number;
  observedAt?: string;
  expiresAt?: string;
  exclusiveSpend?: boolean;
  reason?: ApiCreditReason;
  features: ApiCreditFeatureState[];
};

/** A balance the operator read in the provider console; the app stamps it as observed now. */
export type ApiCreditObservation = {
  provider: CreditProvider;
  totalUsd: number;
  remainingUsd: number;
  expiresAt: string;
  exclusiveSpend: boolean;
};

export interface ApiCreditBridge {
  list(): Promise<ApiCredit[]>;
  /** Store a console reading and return the refreshed credits. */
  record(input: ApiCreditObservation): Promise<ApiCredit[]>;
}

/** A feature's view of one provider's credit, or undefined when the list has none. */
export const featureCredit = (credits: readonly ApiCredit[], provider: CreditProvider, feature: ApiCreditFeatureId) =>
  credits.find(item => item.provider === provider)?.features.find(item => item.id === feature);
