import { z } from "zod";

/**
 * Where work goes out. A content card is source material and names no target; starting a
 * workflow run labels it with one, and a card can collect several. The id names the account
 * as well as the channel, so "blog" alone can never stand for somebody else's blog.
 *
 * The store keys outputs by channel. That holds while every channel has exactly one account;
 * a second account on a channel needs `outputs` keyed by target instead.
 */
export const outputTargets = {
  "rosy-reels": { channel: "instagram", label: "로지 릴스" },
  "rosy-clip": { channel: "naver-clip", label: "로지 네이버클립" },
  "rosy-blog": { channel: "blog", label: "로지 블로그" },
  "rosy-card-news": { channel: "card-news", label: "로지 카드뉴스" },
  "firyoon-youtube": { channel: "youtube", label: "후라이윤 유튜브" },
} as const;
export type OutputTarget = keyof typeof outputTargets;
export type TargetChannel = (typeof outputTargets)[OutputTarget]["channel"];

export const outputTargetIds = Object.keys(outputTargets) as [OutputTarget, ...OutputTarget[]];
/** For tool descriptions and errors: `rosy-blog (로지 블로그), …`. */
export const outputTargetList = outputTargetIds.map((id) => `${id} (${outputTargets[id].label})`).join(", ");
export const outputTargetSchema = z.enum(outputTargetIds, {
  error: `Unknown output target. Use one of: ${outputTargetList}.`,
});

export const channelOfTarget = (target: OutputTarget): TargetChannel => outputTargets[target].channel;
export const targetOfChannel = (channel: TargetChannel): OutputTarget =>
  outputTargetIds.find((id) => outputTargets[id].channel === channel)!;

/**
 * Definitions from before `target` existed that write the Rosy blog. The content workspace's
 * shared `blog.yaml` may still have no `target`, and it must keep starting.
 */
const targetOfUnlabelledDefinition: Readonly<Record<string, OutputTarget>> = {
  blog: "rosy-blog",
  "blog-v3": "rosy-blog",
};

/** The target of a new run: the request's or the definition's, which must agree. Undefined when neither says. */
export function resolveRunTarget(
  requested: OutputTarget | undefined,
  definition: { id: string; target?: OutputTarget } | undefined,
): OutputTarget | undefined {
  if (requested && definition?.target && requested !== definition.target)
    throw new Error(
      `TARGET_MISMATCH: the definition ${definition.id} makes ${definition.target}, not ${requested}. Leave target out or use a definition for ${requested}.`,
    );
  return requested ?? definition?.target ?? (definition && targetOfUnlabelledDefinition[definition.id]);
}
