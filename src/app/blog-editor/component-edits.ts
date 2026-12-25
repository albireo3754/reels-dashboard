import { z } from "zod";
import type { ComponentNode, MarkupDoc } from "../../domain/blog/blog-markup";
import { videoIssues } from "../../domain/blog/blog-video";

const target = { bundleId: z.string(), index: z.number().int().nonnegative() };
const singleLine = z.string().max(20000).regex(/^[^\r\n\u2028\u2029]*$/)
  .refine(value => !value.includes("<!--"), "원고 주석 시작 기호는 입력할 수 없어요.");
export const componentEdit = z.discriminatedUnion("tag", [
  z.strictObject({ ...target, tag: z.literal("Tags"), field: z.literal("text"), value: singleLine }),
  z.strictObject({
    ...target, tag: z.literal("Heading"), field: z.literal("text"),
    value: singleLine.refine(value => !/[<>]/.test(value), "소제목에는 < > 기호를 쓸 수 없어요."),
  }),
  z.strictObject({
    ...target, tag: z.literal("Video"),
    field: z.enum(["file", "caption", "alt", "ratio", "fit", "position", "muted", "loop"]),
    value: singleLine,
  }),
]);

type Edit = z.infer<typeof componentEdit>;
function components(doc: MarkupDoc, edit: Edit) {
  return doc.bundles.find(b => b.id === edit.bundleId)?.nodes.filter(
    (n): n is ComponentNode => n.kind === "component" && n.tag === edit.tag,
  ) ?? [];
}

// Component ordinals survive paragraph splits and inserted photos/stickers. Refuse
// ambiguous targets before either the line merge or the retry against current.
export function applyComponentEdits(doc: MarkupDoc, base: MarkupDoc, latest: MarkupDoc, edits: Edit[]) {
  for (const edit of edits) {
    const original = components(base, edit), current = components(latest, edit);
    const node = components(doc, edit)[edit.index];
    const before = original[edit.index], now = current[edit.index];
    const conflict = new Error("해시태그·영상·소제목이 다른 곳에서 바뀌었어요. 편집 내용을 복사한 뒤 정본을 다시 불러와 주세요.");
    if (!node || !before || !now || original.length !== current.length) throw conflict;
    if (edit.tag === "Tags" || edit.tag === "Heading") {
      const value = edit.value;
      if (edit.tag === "Heading" && !value.trim()) throw new Error("소제목을 비워 둘 수는 없어요. 지우려면 묶음에서 소제목 줄을 빼 주세요.");
      if (before.text !== now.text && now.text !== value) throw conflict;
      node.text = value;
      continue;
    }
    const { field, value } = edit;
    const replacement = edits.find(e => e.bundleId === edit.bundleId && e.index === edit.index && e.field === "file");
    if (before.attrs.file !== now.attrs.file && now.attrs.file !== replacement?.value) throw conflict;
    const flag = field === "muted" || field === "loop";
    if (flag && value !== "" && value !== "true") throw new Error("영상 재생 설정을 확인해 주세요.");
    const next = value ? (flag ? true : value) : undefined;
    if (before.attrs[field] !== now.attrs[field] && now.attrs[field] !== next) throw conflict;
    if (next === undefined) delete node.attrs[field];
    else node.attrs[field] = next;
    const errors = videoIssues(node.attrs);
    if (errors.length) throw new Error(errors.join(" "));
  }
}
