/** Shared fonts, template defaults, visible-bounds placement and the pin/hook/signature/tape glyphs. */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { Img, drawText, textBox, truetype, type Box, type RGBA } from "./pil";
import { PyRandom, floorDiv, pyRound } from "./py";

export const KR_FONT = "/System/Library/Fonts/AppleSDGothicNeo.ttc";
export const KR_BOLD = 6;
export const KR_FILM_FONT = "/System/Library/Fonts/Supplemental/AppleMyungjo.ttf";
export const KR_PLACE_INDEX = 4;
export const PLACE_RATIO = 0.042;
export const PLACE_Y = 0.21;
export const PIN_SCALE = 1.45;
export const EMOJI_FONT = "/System/Library/Fonts/Apple Color Emoji.ttc";
export const BYLINE_TEXT = "@your_account 🌹";
export const BYLINE_FONT = "/System/Library/Fonts/Supplemental/Bradley Hand Bold.ttf";
export const BYLINE_INDEX = 0;
export const BYLINE_RATIO = 0.038;
export const HOOK_RATIO = 0.082;
export const ROSE_ACCENT: RGBA = [255, 170, 190, 255];
export const PIN_BANNER_STYLE = {
  version: 2, font_ratio: 0.032, tape_font_ratio: 0.036, tape_padding_x_ratio: 0.024, tape_padding_y_ratio: 0.012,
  tape_tracking_ratio: 0.001, tape_max_width_ratio: 0.76, max_width_ratio: 0.72, padding_x_ratio: 0.016,
  padding_y_ratio: 0.008, pin_gap_ratio: 0.012, note_font_ratio: 0.026, note_gap_ratio: 0.008,
};
export const JP_FONT_NAME = "ToppanBunkyuMidashiMinchoStdN-ExtraBold.otf";
export const JP_FONT_SHA256 = "ba6ec116cc0bcca7faaf1f10f3b3fa2908c87ae683d04cede06a13ff252f6335";
export const AUTO_HOOK_MAX = 185;
export const AUTO_HOOK_MIN = 132;
export const AUTO_HOOK_WIDTH = 0.8;
export interface ThumbnailStyle {
  hook_size: number; version: number; reference_width: number; left: number; top: number; line_height: number;
  stroke: number; shadow_x: number; shadow_y: number; shadow_blur: number; signature_size: number;
  signature_y: number; place_ratio: number; place_y: number;
}
const thumbnailStyle = (hook_size: number, version = 1): ThumbnailStyle => ({
  hook_size, version, reference_width: 2160, left: 0.07, top: 0.6, line_height: 177 * 1.28, stroke: 3,
  shadow_x: 4, shadow_y: 6, shadow_blur: 6, signature_size: 82, signature_y: 0.74, place_ratio: PLACE_RATIO, place_y: PLACE_Y,
});
/** New covers size the hook to its width; fixed legacy values are kept to reproduce older covers. */
export const THUMBNAIL_STYLES: Record<string, ThumbnailStyle> = {
  "rosy-auto": thumbnailStyle(AUTO_HOOK_MAX), "rosy-standard": thumbnailStyle(165, 2),
  "rosy-large": thumbnailStyle(185), shimbashi: thumbnailStyle(165),
};
export interface OverlayTemplate {
  align: "center" | "left"; x: number; y: number; hook_size: number; place_x: number | null; place_y: number | null;
  order: string; include_byline: boolean;
}
export const OVERLAY_TEMPLATES: Record<string, OverlayTemplate> = {
  "shimbashi-pin-only": { align: "center", x: 0.5, y: PLACE_Y, hook_size: HOOK_RATIO, place_x: null, place_y: null, order: "place-first", include_byline: false },
  "shimbashi-pin-banner": { align: "center", x: 0.5, y: PLACE_Y, hook_size: PIN_BANNER_STYLE.font_ratio, place_x: null, place_y: null, order: "place-first", include_byline: false },
};

let japanese: [string, number] | undefined;
/** The one Japanese mincho the templates were designed with; no substitute is used. */
export function resolveJapaneseFont(): [string, number] {
  if (japanese) return japanese;
  const candidates = [path.join(homedir(), "Library/Caches/rosy-reels/fonts", JP_FONT_NAME)];
  const assets = "/System/Library/AssetsV2/com_apple_MobileAsset_Font7";
  if (existsSync(assets))
    for (const entry of readdirSync(assets).sort()) candidates.push(path.join(assets, entry, "AssetData", JP_FONT_NAME));
  for (const file of candidates) {
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    if (createHash("sha256").update(readFileSync(file)).digest("hex") === JP_FONT_SHA256) return (japanese = [file, 0]);
  }
  throw new Error("기존 일본어 명조체가 없습니다. macOS의 Toppan Bunkyu Midashi Mincho ExtraBold 서체를 설치한 뒤 다시 시도해주세요. 다른 글꼴로 바꾸지 않았어요.");
}

export const SAFE_LEFT = 0.04, SAFE_RIGHT = 0.96, SAFE_TOP = 0.2, SAFE_BOTTOM = 0.79;
const bounds = (glyph: Img, label = "요소"): Box => {
  const box = glyph.getbbox();
  if (!box) throw new Error(label + " 오버레이가 비어 있습니다");
  return box;
};
export function visibleLeft(glyph: Img, width: number, x = 0.5, align: "center" | "left" = "center") {
  const [left, , right] = bounds(glyph);
  return pyRound(width * x - (align === "center" ? (left + right) / 2 : left));
}
export function visibleTop(glyph: Img, height: number, y: number) {
  const [, top, , bottom] = bounds(glyph);
  return pyRound(height * y - (top + bottom) / 2);
}
/** Keeps the template's established pin height; not used for explicit coordinates. */
export function defaultPinTop(glyph: Img, height: number, y = PLACE_Y) {
  return Math.max(pyRound(height * y - glyph.height / 2), Math.ceil(height * SAFE_TOP - bounds(glyph)[1]));
}
export function validateBounds(box: Box, width: number, height: number, label: string) {
  const [left, top, right, bottom] = box;
  if (left < Math.ceil(width * SAFE_LEFT) || right > Math.floor(width * SAFE_RIGHT)
    || top < Math.ceil(height * SAFE_TOP) || bottom > Math.floor(height * SAFE_BOTTOM))
    throw new Error(label + "이 안전영역(x 4~96%, y 20~79%)을 넘습니다: (" + box.join(", ") + "). 좌표/오프셋 또는 문구를 조정하세요. 자동 이동·축소하지 않습니다");
}
/** Validates before anything is clipped, then applies the final shift. */
export function moveLayer(layer: Img, offsetX = 0, offsetY = 0, label = "오버레이") {
  const box = layer.getbbox();
  if (!box) return layer;
  const dx = pyRound(layer.width * offsetX), dy = pyRound(layer.height * offsetY);
  validateBounds([box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy], layer.width, layer.height, label);
  return new Img(layer.width, layer.height).alphaComposite(layer, [dx, dy]);
}
export function layerRecord(layer: Img) {
  const bbox = layer.getbbox();
  return { bbox, center: bbox ? [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] : null };
}
/** Checks the requested position as given; nothing is nudged into the safe zone. */
export function fitToSafeZone(overlay: Img, frameWidth: number, frameHeight: number, left: number, top: number, label: string) {
  const box = bounds(overlay, label);
  validateBounds([left + box[0], top + box[1], left + box[2], top + box[3]], frameWidth, frameHeight, label);
  return [left, top] as const;
}
export function placeGlyph(glyph: Img, width: number, height: number, x: number, y: number | null,
  options: { align?: "center" | "left"; top?: number; label?: string } = {}) {
  const label = options.label ?? "요소";
  const left = visibleLeft(glyph, width, x, options.align ?? "center");
  const top = y !== null ? visibleTop(glyph, height, y) : options.top;
  if (top === undefined) throw new Error(label + ": y 또는 템플릿 기본 top이 필요합니다");
  fitToSafeZone(glyph, width, height, left, top, label);
  return new Img(width, height).alphaComposite(glyph, [left, top]);
}
export class OverlayLayer {
  constructor(readonly name: string, readonly image: Img, readonly enable: string | null = null) {}
  record() { return { ...layerRecord(this.image), name: this.name, enable: this.enable }; }
}
export class OverlayGroup {
  constructor(readonly name: string, readonly anchor: string, readonly layers: OverlayLayer[]) {}
  composite() {
    const canvas = new Img(this.layers[0].image.width, this.layers[0].image.height);
    for (const layer of this.layers) canvas.alphaComposite(layer.image);
    return canvas;
  }
  shifted(x = 0, y = 0) {
    return new OverlayGroup(this.name, this.anchor, this.layers.map((layer) =>
      new OverlayLayer(layer.name, moveLayer(layer.image, x, y, this.name + "/" + layer.name), layer.enable)));
  }
  record() {
    const elements = this.layers.map((layer) => layer.record());
    const boxes = elements.map((element) => element.bbox).filter((box): box is Box => Boolean(box));
    const bbox = boxes.length ? [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])),
      Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))] : null;
    return { bbox, center: bbox ? [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2] : null,
      name: this.name, anchor: this.anchor, elements };
  }
}
export interface Offsets { offset_x: number; offset_y: number; place_offset_x: number; place_offset_y: number; hook_offset_x: number; hook_offset_y: number }
/** Adds the per-group and overall shifts and rounds once. Timing conditions are kept. */
export function moveGroups(groups: OverlayGroup[], o: Offsets) {
  const own: Record<string, [number, number]> = {
    "place-guide": [o.place_offset_x, o.place_offset_y], "hook-signature": [o.hook_offset_x, o.hook_offset_y] };
  return groups.map((group) => group.shifted(o.offset_x + (own[group.name]?.[0] ?? 0), o.offset_y + (own[group.name]?.[1] ?? 0)));
}

const EMOJI_STRIKE = 160; // Apple Color Emoji opens at a fixed strike size only.
function emojiGlyph(char: string, canvasSize: number, origin: number) {
  const canvas = new Img(canvasSize, canvasSize);
  drawText(canvas, [origin, origin], char, truetype(EMOJI_FONT, EMOJI_STRIKE), [0, 0, 0, 255]);
  const box = canvas.getbbox();
  if (!box) throw new Error("emoji " + char + " 렌더링 실패");
  return canvas.crop(box);
}
export function renderBrandEmoji(char: string, px: number) {
  const glyph = emojiGlyph(char, 220, 10);
  return glyph.resize(Math.max(1, px), Math.max(1, pyRound(px * glyph.height / glyph.width)));
}
export function renderPinEmoji(char: string, targetHeight: number) {
  const glyph = emojiGlyph(char, EMOJI_STRIKE * 2, EMOJI_STRIKE / 2);
  return glyph.resize(Math.max(1, pyRound(glyph.width * (targetHeight / glyph.height))), Math.max(1, targetHeight));
}
export function resolvePlaceFont(place: string, explicit: string | null): string | null {
  if (explicit !== null) return explicit;
  return /[가-힣]/.test(place) ? KR_FONT : null;
}
function placeFont(fontPx: number, fontPath: string | null) {
  if (fontPath) return truetype(fontPath, fontPx, fontPath === KR_FONT ? KR_PLACE_INDEX : 0);
  const [file, index] = resolveJapaneseFont();
  return truetype(file, fontPx, index);
}
/** 📍 + place name with a soft shadow for legibility. */
export function renderOverlay(text: string, fontPx: number, fontPath: string | null = null, pinScale = PIN_SCALE) {
  const font = placeFont(fontPx, fontPath);
  const tb = textBox(font, text);
  const textW = tb[2] - tb[0], textH = tb[3] - tb[1];
  const pin = renderPinEmoji("📍", pyRound(textH * pinScale));
  const gap = pyRound(fontPx * 0.22), pad = pyRound(fontPx * 0.6);
  const w = pin.width + gap + textW + pad * 2;
  const h = Math.max(pin.height, textH) + pad * 2;
  const baseY = pad + floorDiv(Math.max(pin.height, textH) - textH, 2);
  const shadow = new Img(w, h);
  const off = Math.max(2, floorDiv(fontPx, 28));
  drawText(shadow, [pad + pin.width + gap - tb[0] + off, baseY - tb[1] + off], text, font, [0, 0, 0, 170]);
  const overlay = shadow.blur(Math.max(2, floorDiv(fontPx, 16)));
  drawText(overlay, [pad + pin.width + gap - tb[0], baseY - tb[1]], text, font, [255, 255, 255, 255]);
  overlay.alphaComposite(pin, [pad, pad + floorDiv(Math.max(pin.height, textH) - pin.height, 2)]);
  return overlay;
}
export function renderHookOverlay(place: string, hookLines: string[], placeFontPx: number, hookFontPx: number,
  align: "center" | "left", fontPath: string | null = null, pinScale = PIN_SCALE) {
  const placeOverlay = renderOverlay(place, placeFontPx, fontPath, pinScale);
  const hookFont = truetype(KR_FONT, hookFontPx, KR_BOLD);
  const boxes = hookLines.map((line) => textBox(hookFont, line));
  const widths = boxes.map((box) => box[2] - box[0]);
  const inset = pyRound(placeFontPx * 0.6), gap = pyRound(hookFontPx * 0.1), lineHeight = pyRound(hookFontPx * 1.18);
  const width = Math.max(placeOverlay.width, Math.max(...widths) + inset * 2);
  const height = placeOverlay.height + gap + lineHeight * hookLines.length;
  const overlay = new Img(width, height);
  const placeX = align === "left" ? inset - pyRound(placeFontPx * 0.6) : floorDiv(width - placeOverlay.width, 2);
  overlay.alphaComposite(placeOverlay, [placeX, 0]);
  let y = placeOverlay.height + gap;
  const stroke = Math.max(2, pyRound(hookFontPx * 0.035));
  hookLines.forEach((line, i) => {
    const x = align === "left" ? inset : floorDiv(width - widths[i], 2);
    drawText(overlay, [x - boxes[i][0], y - boxes[i][1]], line, hookFont, [255, 255, 255, 255], { stroke, strokeFill: [0, 0, 0, 210] });
    y += lineHeight;
  });
  return overlay;
}
/** Bradley Hand Bold + rose pink signature, the same one the cover uses. */
export function renderBylineOverlay(fontPx: number, signature = BYLINE_TEXT) {
  const font = truetype(BYLINE_FONT, fontPx, BYLINE_INDEX);
  const hasRose = signature.endsWith("🌹");
  const text = hasRose ? signature.slice(0, -"🌹".length).trimEnd() : signature;
  const tb = textBox(font, text);
  const textW = tb[2] - tb[0], textH = tb[3] - tb[1];
  const rose = hasRose ? renderBrandEmoji("🌹", pyRound(fontPx * 0.9)) : null;
  const roseW = rose?.width ?? 0, roseH = rose?.height ?? 0;
  const gap = hasRose ? pyRound(fontPx * 0.28) : 0;
  const stroke = Math.max(1, pyRound(fontPx * 0.025)), pad = Math.max(3, stroke * 2);
  const overlay = new Img(textW + gap + roseW + pad * 2, Math.max(textH, roseH) + pad * 2);
  const textY = pad + floorDiv(Math.max(textH, roseH) - textH, 2);
  drawText(overlay, [pad - tb[0], textY - tb[1]], text, font, ROSE_ACCENT, { stroke, strokeFill: [0, 0, 0, 190] });
  if (rose) overlay.alphaComposite(rose, [pad + textW + gap, pad + floorDiv(Math.max(textH, roseH) - roseH, 2)]);
  return overlay;
}
/** The hook alone, with the hook font and line spacing of the combined overlay. */
export function renderHookOnlyOverlay(place: string, hookLines: string[], placeFontPx: number, hookFontPx: number,
  align: "center" | "left", fontPath: string | null = null, pinScale = PIN_SCALE) {
  const placeOverlay = renderOverlay(place, placeFontPx, fontPath, pinScale);
  const combined = renderHookOverlay(place, hookLines, placeFontPx, hookFontPx, align, fontPath, pinScale);
  const hookTop = placeOverlay.height + pyRound(hookFontPx * 0.1) - Math.max(2, pyRound(hookFontPx * 0.035));
  return combined.crop([0, hookTop, combined.width, combined.height]);
}
/** Matte black paper tape: fixed fine grain and an uneven torn edge; the text area stays opaque. */
export function renderTapeBackground(width: number, height: number) {
  const rng = new PyRandom(23010);
  const edge = Math.max(3, pyRound(height * 0.28)), step = Math.max(2, pyRound(height * 0.035));
  const outline: Array<[number, number]> = [];
  for (let x = edge; x < width - edge; x += step)
    outline.push([x, pyRound(height * (0.035 + 0.03 * Math.sin(x / width * 11)) + rng.uniform(0, height * 0.035))]);
  for (let y = step; y < height - step; y += step)
    outline.push([width - 1 - pyRound(edge * (0.35 + 0.25 * Math.sin(y / height * 8)) + rng.uniform(0, edge * 0.4)), y]);
  for (let x = width - edge - 1; x > edge - 1; x -= step)
    outline.push([x, height - 1 - pyRound(height * (0.035 + 0.03 * Math.sin(x / width * 15)) + rng.uniform(0, height * 0.035))]);
  for (let y = height - step - 1; y > step - 1; y -= step)
    outline.push([pyRound(edge * (0.3 + 0.23 * Math.sin(y / height * 13)) + rng.uniform(0, edge * 0.5)), y]);
  const image = new Img(width, height, [18, 18, 17, 255]);
  const ctx = image.ctx, grain = image.pixels();
  for (let i = floorDiv(width * height, 5); i > 0; i--) {
    const x = rng.randrange(width), y = rng.randrange(height), tone = rng.randrange(15, 25), at = (y * width + x) * 4;
    grain.data[at] = tone; grain.data[at + 1] = tone; grain.data[at + 2] = tone - 1; grain.data[at + 3] = 255;
  }
  ctx.putImageData(grain, 0, 0);
  // Only some torn edges stay light, so it reads as a paper section rather than a border.
  ctx.lineWidth = Math.max(1, floorDiv(height, 35));
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    if (rng.random() < 0.65) {
      const tone = rng.randrange(75, 145);
      ctx.strokeStyle = "rgb(" + tone + "," + (tone - 3) + "," + (tone - 8) + ")";
      ctx.beginPath(); ctx.moveTo(a[0] + 0.5, a[1] + 0.5); ctx.lineTo(b[0] + 0.5, b[1] + 0.5); ctx.stroke();
    }
  });
  ctx.globalCompositeOperation = "destination-in";
  ctx.beginPath();
  outline.forEach(([x, y], i) => (i ? ctx.lineTo(x + 0.5, y + 0.5) : ctx.moveTo(x + 0.5, y + 0.5)));
  ctx.closePath(); ctx.fillStyle = "#000"; ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  return image;
}
