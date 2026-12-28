import type { ApiKeySaveResult, ApiKeyStatus } from "./api-key";
import type { CreditProvider } from "./provider";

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
    // No launch switch (2026-12-13): the official key alone turns transcription on.
    switchName: "공식 API 키가 있으면 켜짐",
    on: () => true,
  },
  "episode-transcript": {
    label: "회차 API 전사",
    providers: ["openai"],
    switchName: "공식 API 키가 있으면 켜짐",
    on: () => true,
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
 * Why a call cannot go out, or (calls on) why the balance is unknown. Call reason: no official key.
 * Balance reasons are information only and never stop a call: nothing
 * entered, an entry past its 8-day window, a credit past its expiry, a malformed entry or ledger.
 */
export type ApiCreditReason =
  | "no-observation" | "stale-observation" | "credit-expired" | "invalid-observation" | "invalid-ledger"
  | "no-key";

export type ApiCreditFeatureState = {
  id: ApiCreditFeatureId;
  label: string;
  switchName: string;
  /** This process's switch; null for a feature another process switches (the CLI). */
  on: boolean | null;
  /** Can call right now: the official key is there and the switch is on (external: key). */
  callable: boolean;
  /** Spend since the current observation, settled cost or the reserved upper bound. */
  spentUsd: number;
};

export type ApiCredit = {
  provider: CreditProvider;
  status: "unknown" | "snapshot" | "estimated";
  /** The official key is configured. The balance is not part of this. */
  ready: boolean;
  /** At least one feature in this process can call. */
  enabled: boolean;
  totalUsd?: number;
  /** Last valid console balance, before any local reservations or settlements. */
  observedRemainingUsd?: number;
  /** The source matched an unlabeled grant by its amount and billing period. */
  inferredGrant?: boolean;
  remainingUsd?: number;
  observedAt?: string;
  expiresAt?: string;
  exclusiveSpend?: boolean;
  reason?: ApiCreditReason;
  /**
   * Only on the entry `record` just stored: reservations from the last 15 minutes without a settle
   * line. Their charge may be missing from the console figure the operator entered. A warning; the
   * reading is saved either way.
   */
  unsettledCalls?: number;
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
  /** Store a console reading and return the refreshed credits (the stored entry may carry `unsettledCalls`). */
  record(input: ApiCreditObservation): Promise<ApiCredit[]>;
  /** Where each provider's key comes from. No call here returns a key. */
  keys(): Promise<ApiKeyStatus[]>;
  /** Save a pasted key on this Mac. The provider is not called: only the format is checked. */
  saveKey(input: { provider: CreditProvider; value: string }): Promise<ApiKeySaveResult>;
  /** Delete the key saved in the settings. Environment variables and key files stay as they are. */
  removeKey(provider: CreditProvider): Promise<ApiKeySaveResult>;
}

/** A feature's view of one provider's credit, or undefined when the list has none. */
export const featureCredit = (credits: readonly ApiCredit[], provider: CreditProvider, feature: ApiCreditFeatureId) =>
  credits.find(item => item.provider === provider)?.features.find(item => item.id === feature);
