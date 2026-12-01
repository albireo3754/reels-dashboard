import { compareProductionPriority, isActiveState, resolveProjectState } from "@briefing/model";
import type { Content } from "./briefing-data";

export const stateOf = (c: Content) =>
  c.publications?.length ? resolveProjectState(c) : c.state ?? resolveProjectState(c);
export const active = (c: Content) => isActiveState(stateOf(c));

export function byPriority(a: Content, b: Content) {
  return (
    compareProductionPriority(a, b, stateOf(a), stateOf(b)) ||
    b.date.localeCompare(a.date) ||
    a.title.localeCompare(b.title, "ko")
  );
}

type BoardOptions = {
  tab: "contents" | "captures";
  filter: string;
  channel: string;
  kind: string;
  query: string;
  sort: string;
};
const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

function matchesStage(c: Content, filter: string, liveOnChannel: boolean) {
  switch (filter) {
    case "all":
      return true;
    case "active":
      return active(c) && !liveOnChannel;
    case "review":
      return stateOf(c) === "review" && !liveOnChannel;
    case "complete":
      return stateOf(c) === "complete";
    case "scheduled":
      return (
        stateOf(c) === "scheduled" ||
        !!c.publications?.some((p) => p.status === "scheduled")
      );
    default:
      return c.stage === filter;
  }
}

export function selectContents(
  contents: readonly Content[],
  { tab, filter, channel, kind, query, sort }: BoardOptions,
) {
  const needle = normalize(query);
  const matches = contents.filter((c) => {
    if (tab === "captures" && !c.id.startsWith("capture:")) return false;
    const entry =
      channel === "all"
        ? undefined
        : c.publications?.find((p) => p.channel === channel);
    if (channel !== "all" && !entry) return false;
    if (kind !== "all" && (c.kind ?? "content") !== kind) return false;
    if (
      tab !== "captures" &&
      !matchesStage(c, filter, entry?.status === "published")
    )
      return false;
    return (
      !needle ||
      normalize(`${c.title} ${c.next_action} ${c.date}`).includes(needle)
    );
  });
  if (sort === "priority") return matches.sort(byPriority);
  if (sort === "title")
    return matches.sort((a, b) => a.title.localeCompare(b.title, "ko"));
  return matches.sort((a, b) =>
    sort === "oldest"
      ? a.date.localeCompare(b.date)
      : b.date.localeCompare(a.date),
  );
}
