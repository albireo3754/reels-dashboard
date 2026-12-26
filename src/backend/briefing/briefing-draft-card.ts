import { realpath } from "node:fs/promises";
import path from "node:path";
import { BriefingDraftFailed } from "./briefing-draft-error";

export type Resource = { role: string; path: string; label: string };
export type Card = { project: Record<string, any> & { id: string; resources?: Resource[] }; updatedAt: string };
export type Link =
  | { state: "skipped" | "offline" }
  | { state: "already" | "linked"; added: { role: string; label: string }[] }
  | { state: "failed"; code: string; message: string };

/** The running app refused a call or could not be called (APP_OFFLINE). */
export class CardCallFailed extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
/** The dashboard cards of the running app. Both calls throw CardCallFailed. */
export type DashboardCards = {
  read(projectId: string): Promise<Card>;
  /** Saves the card, or fails with STALE_DASHBOARD when it changed since expectedUpdatedAt. */
  save(content: Record<string, unknown>, expectedUpdatedAt: string): Promise<unknown>;
};

const refusal = (error: unknown): { code: string; message: string } => {
  if (error instanceof CardCallFailed || error instanceof BriefingDraftFailed) return error;
  throw error;
};

/** The card as the running app has it; null when the app cannot be called. */
export async function readCard(cards: DashboardCards, projectId: string): Promise<Card | null> {
  try {
    return await cards.read(projectId);
  } catch (error) {
    const { code, message } = refusal(error);
    if (code === "APP_OFFLINE") return null;
    if (code === "CONTENT_NOT_FOUND")
      throw new BriefingDraftFailed("UNKNOWN_CONTENT", "No dashboard card has the id " + projectId + ". A draft goes on an existing card; this command never creates one.", { by: "dashboard" });
    throw new BriefingDraftFailed(code, message, { by: "app" });
  }
}

const real = (file: string) => realpath(file).catch(() => path.resolve(file));
/** The wanted files the card does not link yet, under any role. */
export async function missingLinks(card: Card, wanted: Resource[]) {
  const linked = new Set(await Promise.all((card.project.resources ?? []).map((resource) => real(resource.path))));
  const missing: Resource[] = [];
  for (const resource of wanted) {
    const target = await real(resource.path);
    if (linked.has(target)) continue;
    linked.add(target);
    missing.push({ ...resource, path: target });
  }
  return missing;
}

export const added = (resources: Resource[]) => resources.map(({ role, label }) => ({ role, label }));

/** Adds the missing files to the existing card, keeping every other field as the app holds it. */
export async function linkCard(cards: DashboardCards, projectId: string, wanted: Resource[], first: Card): Promise<Link> {
  let card = first;
  for (let attempt = 0; ; attempt++) {
    const missing = await missingLinks(card, wanted);
    if (!missing.length) return { state: "already", added: [] };
    const { project } = card;
    const content = {
      id: project.id, title: project.title, date: project.date, dateBasis: project.dateBasis, stage: project.stage,
      nextAction: project.nextAction ?? "", publicURL: project.publicURL ?? "", localNotes: project.localNotes ?? "",
      resources: [...(project.resources ?? []).map(({ role, path: file, label }) => ({ role, path: file, label })), ...missing],
    };
    try {
      await cards.save(content, card.updatedAt);
      return { state: "linked", added: added(missing) };
    } catch (error) {
      const { code, message } = refusal(error);
      if (code === "APP_OFFLINE") return { state: "offline" };
      // Another writer saved the dashboard in between: read the card again once, never overwrite blind.
      if (code === "STALE_DASHBOARD" && attempt === 0) {
        let fresh: Card | null;
        try {
          fresh = await readCard(cards, projectId);
        } catch (again) {
          const { code, message } = refusal(again);
          return { state: "failed", code, message };
        }
        if (!fresh) return { state: "offline" };
        card = fresh;
        continue;
      }
      return { state: "failed", code, message };
    }
  }
}
