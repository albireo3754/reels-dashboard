/** Fixed card templates. Content is data; typography cannot be overridden per line. */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import CONFIG from "../../domain/editing/card-template-presets.json";
import { Img, drawText, textBox, truetype } from "./pil";
import { pyRound } from "./py";
import { KR_FONT } from "./overlay";
import { shadeLayer, signatureLayer } from "./covers";

const W = 1080, H = 1920;
const PRESETS: Record<string, { size: number; top: number }> = CONFIG.templates;
const ALLOWED = new Set(["templateId", "text", "notes", "table", "signature"]);
const sameKeys = (value: object, keys: string[]) => Object.keys(value).length === keys.length && keys.every((key) => key in value);

export async function renderTemplate(content: any, background: string | null = null, darkness: unknown = 0.48) {
  if (!content || typeof content !== "object" || Array.isArray(content) || Object.keys(content).some((key) => !ALLOWED.has(key)))
    throw new Error("Template accepts content only; custom typography/layout is forbidden");
  const kind = content.templateId;
  if (typeof kind !== "string" || !(kind in PRESETS)) throw new Error("Choose a registered card template");
  if (typeof darkness !== "number" || !(darkness >= 0 && darkness <= 0.8)) throw new Error("Invalid darkness");
  for (const key of ["text", "notes", "signature"])
    if (typeof (content[key] ?? "") !== "string") throw new Error(key + " must be text");
  const body: string = content.text ?? "", note: string = content.notes ?? "";
  if ([...body].length > 600 || [...note].length > 240) throw new Error("Too much text");
  const image = shadeLayer(darkness, 0.87), layout: any[] = [];
  const line = (text: string, y: number, size: number, color = "#fffaf5", x = 76, bold = true, width = 928) => {
    const font = truetype(KR_FONT, size, bold ? 6 : 4), box = textBox(font, text);
    if (box[2] - box[0] > width || y + box[3] - box[1] > 1780) throw new Error("Text exceeds template; shorten text or change line breaks");
    drawText(image, [x - box[0], y - box[1]], text, font, color);
    layout.push({ text, size, x, y, tracking: 0, bold, height: box[3] - box[1] });
    return box[3] - box[1];
  };
  const centred = (text: string, size: number) => {
    const box = textBox(truetype(KR_FONT, size, 6), text);
    return pyRound((W - (box[2] - box[0])) / 2);
  };
  const { size, top } = PRESETS[kind];
  const lines = body.split("\n"), step = pyRound(size * CONFIG.lineHeight);
  let notesTop = 1450, height = 0;
  if (kind === "comparison") {
    if (lines.length > 1) throw new Error("Comparison title must be one line");
    const titleHeight = line(lines[0], top, size);
    const table = content.table;
    if (!table || typeof table !== "object" || !sameKeys(table, ["columns", "rows"])) throw new Error("Comparison requires columns and rows");
    const { columns, rows } = table;
    if (!Array.isArray(columns) || !Array.isArray(rows) || columns.length !== 3 || rows.length < 1 || rows.length > 10
      || rows.some((row: unknown) => !Array.isArray(row) || row.length !== 3)) throw new Error("Table requires three columns and up to ten rows");
    const cfg = CONFIG.comparisonLayout;
    const tableTop = top + titleHeight + cfg.titleGap;
    const tableBottom = tableTop + cfg.headerHeight + rows.length * cfg.rowHeight + cfg.padding;
    notesTop = tableBottom + cfg.notesGap;
    const ctx = image.ctx;
    ctx.fillStyle = "#fffdf9";
    ctx.beginPath(); ctx.roundRect(76, tableTop, 1004 - 76 + 1, tableBottom - tableTop + 1, 22); ctx.fill();
    const xs = [106, 425, 735], widths = [290, 260, 240];
    columns.forEach((text: string, j: number) => line(text, tableTop + cfg.padding, CONFIG.roles.tableHeader, "#29333d", xs[j], true, widths[j]));
    rows.forEach((row: string[], i: number) => {
      const y = tableTop + cfg.headerHeight + i * cfg.rowHeight;
      ctx.fillStyle = "#d8dcdf";
      ctx.fillRect(100, y - 17, 881, 2);
      row.forEach((text, j) => line(text, y, CONFIG.roles.tableBody, j === 2 ? "#b1335d" : "#29333d", xs[j], j !== 1, widths[j]));
    });
    layout.push({ role: "table", top: tableTop, bottom: tableBottom, titleGap: cfg.titleGap, notesGap: cfg.notesGap });
  } else if (kind === "follow") {
    if (lines.length > 2) throw new Error("Follow message supports two lines");
    lines.forEach((text, i) => line(text, top + i * step, size, undefined, centred(text, size), true, 928));
    const signature: string = content.signature ?? "";
    if (signature) {
      const layer = signatureLayer(signature, CONFIG.roles.signature);
      if (layer.width > 928) throw new Error("Signature exceeds template");
      image.alphaComposite(layer, [pyRound((W - layer.width) / 2), 470]);
    }
    // The CTA is a separate semantic role, not a line-specific style override.
    const cta = "팔로우해 주세요!";
    line(cta, 690, size, undefined, centred(cta, size));
  } else {
    if (lines.length > 5) throw new Error("Template supports up to five lines");
    lines.forEach((text, i) => { height = line(text, top + i * step, size, i === lines.length - 1 ? "#ffb1c7" : "#fffaf5", 76, true, 928); });
    notesTop = top + (lines.length - 1) * step + height + CONFIG.bodyNotesGap;
  }
  const notes = note ? note.split("\n") : [];
  if (notes.length > 3) throw new Error("Notes support up to three lines");
  notes.forEach((text, i) => line(text, notesTop + i * 46, CONFIG.roles.notes, "#d6d9df", 76, false, 928));
  if (background) return { image: (await Img.open(background)).fit(W, H).alphaComposite(image), layout };
  return { image, layout };
}
export async function renderBatch(request: any, output: string) {
  if (!request || typeof request !== "object" || !sameKeys(request, ["cards", "darkness"]) || !Array.isArray(request.cards)
    || request.cards.length < 1 || request.cards.length > 20) throw new Error("Invalid template batch");
  mkdirSync(output, { recursive: true });
  const manifests: any[] = [];
  for (const [i, item] of request.cards.entries()) {
    if (!item || typeof item !== "object" || !sameKeys(item, ["content", "background"])) throw new Error("Invalid template input");
    const { image, layout } = await renderTemplate(item.content, item.background, request.darkness);
    image.save(path.join(output, i + ".png"));
    manifests.push({ templateId: item.content.templateId, layers: layout });
  }
  writeFileSync(path.join(output, "template-layout.json"), JSON.stringify(manifests, null, 2));
  return { count: manifests.length, directory: output };
}
