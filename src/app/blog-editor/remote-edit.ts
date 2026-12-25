import type { EditorConfig } from "./store";
import { MarkupStore, followers } from "./markup-store";
import { bundleParagraphs, parse } from "../../domain/blog/blog-markup";
import { fingerprint, paragraphNodes } from "../../shared/blog-markup-source";
import { load } from "../../shared/blog-markup-store";
import { editedParagraphs, safePlain } from "../../domain/blog/blog-markup-edit";
import { paragraphSource, replaceInlineText } from "../../domain/blog/review-applicability";
import {
  inlineSource,
  plainText,
  readInline,
  type InlineRun,
  type InlineStyle,
} from "../../domain/blog/canonical-blog";

/**
 * One-paragraph text edits that arrive from the mobile site or a GPT chat. The manuscript on
 * this Mac stays the only original: an edit lands only while its paragraph still reads exactly
 * as the sender saw it, and it is written by the desktop editor's own save path.
 */
export const REMOTE_TEXT_MAX = 1200;
const PARAGRAPH_ID = /^[A-Za-z0-9_-]{1,40}$/;

export type OutlineParagraph = { id: string; bundle: string; text: string; locked?: true };

/** The paragraphs a remote editor may see; `locked` ones can only be edited on the Mac. */
export function outlineOf(text: string): {
  revision: string;
  title: string;
  paragraphs: OutlineParagraph[];
} {
  const doc = parse(text);
  const seen = new Set<string>();
  const paragraphs = doc.bundles.flatMap((bundle) =>
    bundleParagraphs(bundle).flatMap((p): OutlineParagraph[] => {
      // A repeated id is ambiguous; edits go to its first paragraph, so only that one is listed.
      if (!PARAGRAPH_ID.test(p.id) || seen.has(p.id)) return [];
      seen.add(p.id);
      const plain = p.lines.join("\n");
      let locked = !plain || plain.length > REMOTE_TEXT_MAX;
      try {
        // Literal ** == < > in the text do not survive the inline form the editor saves.
        locked ||= plainText(paragraphSource(p)) !== plain;
      } catch {
        locked = true;
      }
      return [{ id: p.id, bundle: bundle.name, text: plain, ...(locked ? { locked } : {}) }];
    }),
  );
  return {
    revision: fingerprint(text),
    title: String(doc.metadata?.title ?? ""),
    paragraphs,
  };
}

export type RemoteEdit = {
  id: string;
  paragraphId: string;
  baseRevision: string;
  before: string;
  text: string;
  origin: "mobile" | "chat";
};
export type RemoteOutcome =
  | { status: "applied"; resultRevision: string; warning?: "CONCURRENT_EDIT" }
  | { status: "conflict"; errorCode: "PARAGRAPH_CHANGED" | "PARAGRAPH_MISSING" }
  | { status: "rejected"; errorCode: "TEXT_INVALID" | "VALIDATION_FAILED" };

const styleKey = (style: InlineStyle) =>
  JSON.stringify(
    Object.entries(style)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
const PLAIN = styleKey({});

function joinRuns(runs: InlineRun[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const run of runs) {
    const last = out.at(-1);
    if (!run.text) continue;
    if (last && styleKey(last.style) === styleKey(run.style)) last.text += run.text;
    else out.push({ ...run });
  }
  return out;
}

/**
 * Outer spaces, and half an emoji: two emoji can share their first UTF-16 unit, and a style
 * boundary between the halves would be saved as replacement characters.
 */
const LOOSE_EDGES = /^[\s\uDC00-\uDFFF]+|[\s\uD800-\uDBFF]+$/g;

/**
 * replaceInlineText carries styles over character by character, so a new word can pick up the
 * style of a space or a stray letter. Styles here only shrink: a run stays styled as it was, or
 * as a piece of one original run without its outer spaces, or becomes plain. Text never changes.
 */
export function trimStyleEdges(original: string, next: string): string {
  const known = joinRuns(readInline(original))
    .filter((r) => styleKey(r.style) !== PLAIN)
    .map((r) => ({ key: styleKey(r.style), text: r.text }));
  const runs = joinRuns(readInline(next)).flatMap((run): InlineRun[] => {
    const key = styleKey(run.style);
    if (key === PLAIN) return [run];
    const core = run.text.replace(LOOSE_EDGES, "");
    const same = known.filter((k) => k.key === key);
    if (core && same.some((k) => k.text === run.text)) return [run];
    if (!/[\p{L}\p{N}]/u.test(core) || !same.some((k) => k.text.includes(core)))
      return [{ text: run.text, style: {} }];
    const start = run.text.indexOf(core);
    return [
      { text: run.text.slice(0, start), style: {} },
      { text: core, style: run.style },
      { text: run.text.slice(start + core.length), style: {} },
    ];
  });
  return inlineSource(joinRuns(runs));
}

/** The ranges of `old` that changed, by whole words, so an untouched word keeps its own style. */
function changedRanges(old: string, next: string) {
  const words = (text: string) => text.match(/\S+\s*|\s+/g) ?? [];
  const a = words(old);
  const b = words(next);
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ranges: Array<{ start: number; end: number; text: string }> = [];
  let open: (typeof ranges)[number] | undefined;
  for (let i = 0, j = 0, at = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      open = undefined;
      at += a[i].length;
      i++;
      j++;
      continue;
    }
    if (!open) ranges.push((open = { start: at, end: at, text: "" }));
    if (j === b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) {
      at += a[i++].length;
      open.end = at;
    } else open.text += b[j++];
  }
  return ranges;
}

/** `source` with its text replaced by `want`, keeping the styles of the words that stay. */
function restyled(source: string, plain: string, want: string): string {
  let next = source;
  // Last first, so the earlier offsets stay valid.
  for (const range of changedRanges(plain, want).reverse())
    next = replaceInlineText(next, range.start, range.end, range.text);
  next = trimStyleEdges(source, next);
  // For example a lone * beside a bold run would read back as another marker.
  if (plainText(next) !== want) throw new Error("TEXT_INVALID");
  return next;
}

/** Applies one edit. A held lock (BUSY) and unexpected failures throw, and are safe to retry. */
export async function applyRemoteEdit(
  config: EditorConfig,
  edit: RemoteEdit,
): Promise<RemoteOutcome> {
  const base = await load(config.canon);
  const doc = parse(base.text);
  const p = paragraphNodes(doc).find((n) => n.id === edit.paragraphId);
  if (!p) return { status: "conflict", errorCode: "PARAGRAPH_MISSING" };
  const plain = p.lines.join("\n");
  const want = safePlain(edit.text);
  if (!want.trim()) return { status: "rejected", errorCode: "TEXT_INVALID" };

  // An earlier try may have saved and then failed to report. A blank line splits the text into
  // paragraphs, so look for all of them: `before` alone still matches after "add a paragraph".
  const parts = editedParagraphs(p, want, () => "").map((part) => part.lines.join("\n"));
  const after = followers(doc, p.id).map((n) => n.lines.join("\n"));
  if (plain === parts[0] && parts.slice(1).every((part, i) => part === after[i]))
    return { status: "applied", resultRevision: base.fingerprint };
  if (plain !== edit.before) return { status: "conflict", errorCode: "PARAGRAPH_CHANGED" };

  let source: string;
  let next: string;
  try {
    source = paragraphSource(p);
    next = restyled(source, plain, want);
  } catch {
    return { status: "rejected", errorCode: "TEXT_INVALID" };
  }

  let result: Awaited<ReturnType<MarkupStore["save"]>>;
  try {
    result = await new MarkupStore(config).save({
      revision: base.fingerprint,
      baseText: base.text,
      origin: edit.origin + ":" + edit.id,
      edits: [{ id: p.id, base: source, source: next }],
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("저장할 수 없어요"))
      return { status: "rejected", errorCode: "VALIDATION_FAILED" };
    throw error;
  }
  if (result.skipped.length) return { status: "rejected", errorCode: "VALIDATION_FAILED" };
  const raced =
    result.conflicts.length > 0 ||
    (result.document.warnings ?? []).includes("OVERWRITTEN_AFTER_SAVE");
  return {
    status: "applied",
    resultRevision: result.document.revision,
    ...(raced ? { warning: "CONCURRENT_EDIT" as const } : {}),
  };
}
