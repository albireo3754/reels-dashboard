/** Cover background (separate original, time, crop, brightness/contrast/saturation) and the signed follow card.
 *
 * Overlays never pass through the adjustment, so text colour and placement stay the same whatever the
 * correction is; the preview and the final PNG use the same functions. Originals are only read.
 */
import { existsSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Img, drawText, textBox, truetype, type Box, type Font, type RGBA } from "./pil";
import { pyRound, floorDiv } from "./py";
import { BYLINE_FONT, BYLINE_INDEX, KR_BOLD, KR_FONT, ROSE_ACCENT, renderBrandEmoji } from "./overlay";
import { extractFrame, isStill } from "./media";

const ADJUST_ORDER = ["brightness", "contrast", "saturation"] as const;
const ADJUST_LIMITS = { brightness: [-50, 50], contrast: [-50, 50], saturation: [-100, 100] } as const;
const CROP_FIELDS = ["x", "y", "width", "height"] as const;
const CROP_MIN = 0.1;
type Area = Record<(typeof CROP_FIELDS)[number], number>;
type Adjust = Record<(typeof ADJUST_ORDER)[number], number>;
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
function bounded(value: unknown, name: string, minimum: number, maximum: number) {
  if (!isNumber(value) || value < minimum || value > maximum) throw new Error(name + ": " + minimum + "~" + maximum + " 범위로 입력해주세요.");
  return value;
}
/** The cover background original: coverSourcePath when a separate one was chosen, else the editing source. */
export function coverSource(request: any): { file: string; still: boolean } {
  const value = request.coverSourcePath || request.sourcePath;
  if (typeof value !== "string" || !value || value.includes("\0")) throw new Error("표지 원본 경로를 확인해주세요.");
  if (!existsSync(value) || !statSync(value).isFile()) throw new Error("표지 원본 파일을 찾지 못했습니다.");
  return { file: value, still: isStill(value) };
}
function cropArea(value: any): Area {
  if (!value || typeof value !== "object") throw new Error("표지 크롭 값을 확인해주세요.");
  if (CROP_FIELDS.some((key) => !(key in value))) throw new Error("표지 크롭 값은 x·y·width·height가 모두 필요합니다.");
  const area = { x: bounded(value.x, "크롭 x", 0, 1), y: bounded(value.y, "크롭 y", 0, 1),
    width: bounded(value.width, "크롭 너비", CROP_MIN, 1), height: bounded(value.height, "크롭 높이", CROP_MIN, 1) };
  if (area.x + area.width > 1 + 1e-6 || area.y + area.height > 1 + 1e-6) throw new Error("표지 크롭은 원본 프레임 안에 들어와야 합니다.");
  return area;
}
function adjustValues(value: any): Adjust {
  if (!value || typeof value !== "object") throw new Error("표지 색보정 값을 확인해주세요.");
  if (ADJUST_ORDER.some((key) => !(key in value))) throw new Error("표지 색보정 값은 밝기·대비·채도가 모두 필요합니다.");
  return Object.fromEntries(ADJUST_ORDER.map((key) => [key, bounded(value[key], key, ADJUST_LIMITS[key][0], ADJUST_LIMITS[key][1])])) as Adjust;
}
/** Pixel box for a frame-ratio crop; always at least one pixel wide and tall. */
export function cropBox(area: Area, width: number, height: number): Box {
  const left = Math.min(width - 1, pyRound(area.x * width)), top = Math.min(height - 1, pyRound(area.y * height));
  return [left, top, Math.max(left + 1, Math.min(width, pyRound((area.x + area.width) * width))),
    Math.max(top + 1, Math.min(height, pyRound((area.y + area.height) * height)))];
}
const factors = (values: Adjust) => Object.fromEntries(ADJUST_ORDER.map((key) => [key, 1 + values[key] / 100])) as Adjust;
const luma = (r: number, g: number, b: number) => (r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16;
const blend = (base: number, value: number, factor: number) => {
  const mixed = base + factor * (value - base);
  return mixed <= 0 ? 0 : mixed >= 255 ? 255 : Math.trunc(mixed);
};
/** Brightness, then contrast, then saturation on the background only; alpha is kept. */
export function applyAdjust(image: Img, values: Adjust | null): Img {
  if (values === null) return image;
  const scale = factors(values), pixels = image.pixels(), data = pixels.data;
  for (let i = 0; i < data.length; i += 4)
    for (let c = 0; c < 3; c++) data[i + c] = blend(0, data[i + c], scale.brightness);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += luma(data[i], data[i + 1], data[i + 2]);
  const mean = Math.trunc(sum / (data.length / 4) + 0.5);
  for (let i = 0; i < data.length; i += 4)
    for (let c = 0; c < 3; c++) data[i + c] = blend(mean, data[i + c], scale.contrast);
  for (let i = 0; i < data.length; i += 4) {
    const gray = luma(data[i], data[i + 1], data[i + 2]);
    for (let c = 0; c < 3; c++) data[i + c] = blend(gray, data[i + c], scale.saturation);
  }
  const result = new Img(image.width, image.height);
  result.ctx.putImageData(pixels, 0, 0);
  return result;
}
/** The cover background at cover.time, cropped, then corrected unless baseline. */
export async function coverBackground(request: any, baseline = false): Promise<Img> {
  const cover = request.cover, { file, still } = coverSource(request);
  let image = await extractFrame(file, still ? 0 : cover.time ?? 0);
  if (cover.crop !== undefined && cover.crop !== null) image = image.crop(cropBox(cropArea(cover.crop), image.width, image.height));
  const values = cover.adjust !== undefined && cover.adjust !== null ? adjustValues(cover.adjust) : null;
  return baseline ? image : applyAdjust(image, values);
}
/** Applied values for the style manifest: source, crop, adjustment. */
export function coverRecord(request: any, baseline = false) {
  const { file, still } = coverSource(request), cover = request.cover;
  const crop = cover.crop !== undefined && cover.crop !== null ? cropArea(cover.crop) : null;
  const adjust = cover.adjust !== undefined && cover.adjust !== null ? adjustValues(cover.adjust) : null;
  return {
    cover_source: { path: realpathSync(file), kind: still ? "image" : "video", time: still ? null : cover.time ?? 0,
      separate: Boolean(request.coverSourcePath) },
    cover_crop: crop,
    cover_adjust: adjust === null ? null : { percent: adjust, factor: factors(adjust), order: [...ADJUST_ORDER] },
    adjust_applied: adjust !== null && !baseline,
  };
}

const WIDTH = 1080, HEIGHT = 1920;
const DEFAULT_CTA = "팔로우해 주세요!", DEFAULT_SIGNATURE = "@your_account 🌹";
function copyText(value: unknown, name: string, limit: number): string {
  if (typeof value !== "string" || !value.trim() || [...value].length > limit || value.includes("\0")) throw new Error(name + " 문구를 확인해주세요.");
  return value;
}
/** Account name in the signature font with a soft drop shadow and an optional rose. */
export function signatureLayer(value: string, size: number): Img {
  const rose = value.endsWith(" 🌹"), account = rose ? value.slice(0, -" 🌹".length) : value;
  const font = truetype(BYLINE_FONT, size, BYLINE_INDEX), box = textBox(font, account);
  const glyph = rose ? renderBrandEmoji("🌹", pyRound(size * 0.9)) : null, gap = rose ? pyRound(size * 0.28) : 0;
  const height = Math.max(box[3] - box[1], glyph?.height ?? 0) + 8;
  const layer = new Img(box[2] - box[0] + (glyph?.width ?? 0) + gap + 8, height);
  const y = floorDiv(height - (box[3] - box[1]), 2) - box[1];
  drawText(layer, [4 - box[0] + 1, y + 2], account, font, [0, 0, 0, 180]);
  drawText(layer, [4 - box[0], y], account, font, ROSE_ACCENT);
  if (glyph) layer.alphaComposite(glyph, [4 + box[2] - box[0] + gap, floorDiv(height - glyph.height, 2)]);
  return layer;
}
/** Vertical readability shade used by the follow card and card templates. */
export function shadeLayer(darkness: number, ceiling: number): Img {
  const layer = new Img(WIDTH, HEIGHT), pixels = layer.pixels(), data = pixels.data;
  for (let row = 0; row < HEIGHT; row++) {
    const alpha = pyRound(255 * Math.min(ceiling, darkness + 0.06 + 0.12 * Math.max(0, (row - 400) / (HEIGHT - 400))));
    for (let x = 0, i = row * WIDTH * 4; x < WIDTH; x++, i += 4) { data[i] = 5; data[i + 1] = 10; data[i + 2] = 17; data[i + 3] = alpha; }
  }
  layer.ctx.putImageData(pixels, 0, 0);
  return layer;
}
/** Signed 9:16 follow card, shared by editor previews and PNG exports. */
export async function renderFollowCover(request: any, output: string, baseline = false) {
  const cover = request.cover;
  const hook = copyText(cover.hook, "안내", 600).replaceAll("|", "\n").split("\n");
  if (hook.length !== 2 || hook.some((line) => !line.trim())) throw new Error("팔로우 마지막 장 안내 문구는 두 줄로 입력해주세요.");
  const cta = copyText(cover.followCta ?? DEFAULT_CTA, "팔로우", 100);
  if (/[\r\n]/.test(cta)) throw new Error("팔로우 문구는 한 줄로 입력해주세요.");
  const signature = copyText(cover.followSignature ?? DEFAULT_SIGNATURE, "서명", 80);
  if (!/^@?[A-Za-z0-9_.]{1,30}(?: 🌹)?$/u.test(signature)) throw new Error("서명은 영문 계정명과 선택적인 🌹로 입력해주세요.");
  const range = (value: unknown, name: string, minimum: number, maximum: number) => {
    if (!isNumber(value) || value < minimum || value > maximum) throw new Error(name + ": " + minimum + "~" + maximum + " 범위를 확인해주세요.");
    return value;
  };
  const darkness = range(cover.followDarkness ?? 0.3, "배경 어둡기", 0, 0.85);
  const at = range(cover.time, "배경 시점", 0, 86400);
  if (typeof cover.useDefaultPosition !== "boolean") throw new Error("기본 배치 옵션을 확인해주세요.");
  let fx = cover.useDefaultPosition ? 0.07 : range(cover.x, "가로 위치", 0, 1);
  let fy = cover.useDefaultPosition ? 185 / 1920 : range(cover.y, "세로 위치", 0, 1);
  fx += range(cover.hookOffsetX ?? 0, "가로 이동", -1, 1);
  fy += range(cover.hookOffsetY ?? 0, "세로 이동", -1, 1);
  const x = pyRound(fx * WIDTH), y = pyRound(fy * HEIGHT);
  const explicit = cover.hookSize ?? null;
  if (explicit !== null) {
    if (!Number.isInteger(explicit)) throw new Error("글자 크기는 정수여야 해요.");
    range(explicit, "글자 크기", 1, 185);
  }
  let factor = explicit !== null ? explicit / 184 : 1;
  type Line = { text: string; font: Font; fontSize: number; top: number; role: string; box: Box; width: number; height: number; color: RGBA };
  const makeLayers = (scale: number) => {
    const texts = [...hook, cta], sizes = [70, 92, 95], tops = [0, 125, 260], roles = ["message-1", "message-2", "cta"];
    const layers: Line[] = texts.map((value, i) => {
      const px = Math.max(1, pyRound(sizes[i] * scale)), font = truetype(KR_FONT, px, KR_BOLD), box = textBox(font, value);
      return { text: value, font, fontSize: px, top: pyRound(tops[i] * scale), role: roles[i], box, width: box[2] - box[0],
        height: box[3] - box[1], color: i === 2 ? ROSE_ACCENT : [255, 250, 245, 255] };
    });
    return { layers, sig: signatureLayer(signature, Math.max(1, pyRound(48 * scale))) };
  };
  let { layers, sig } = makeLayers(factor);
  const widest = Math.max(...layers.map((layer) => layer.width), sig.width), available = WIDTH * 0.83;
  if (explicit === null && widest > available) {
    factor *= available / widest;
    if (factor < 0.7) throw new Error("마지막 장 문구가 너무 길어요. 문장을 줄여주세요.");
    ({ layers, sig } = makeLayers(factor));
  }
  const allBounds: Box[] = layers.map((l) => [x, y + l.top, x + l.width, y + l.top + l.height]);
  const sy = y + pyRound(445 * factor);
  allBounds.push([x, sy, x + sig.width, sy + sig.height]);
  if (allBounds.some(([left, top, right, bottom]) => left < WIDTH * 0.03 || top < HEIGHT * 0.05 || right > WIDTH * 0.92 || bottom > HEIGHT * 0.88))
    throw new Error("마지막 장 문구가 안전영역을 넘어요. 위치 또는 글자 크기를 조정해주세요.");
  const frame = await coverBackground(request, baseline);
  const image = frame.fit(WIDTH, HEIGHT).opaque().alphaComposite(shadeLayer(darkness, 0.95));
  for (const layer of layers) {
    const origin: [number, number] = [x - layer.box[0], y + layer.top - layer.box[1]];
    // The exported PNG has no alpha, so the drop shadow reads as solid black there.
    drawText(image, [origin[0] + 1, origin[1] + 3], layer.text, layer.font, [0, 0, 0, 255]);
    drawText(image, origin, layer.text, layer.font, layer.color);
  }
  image.alphaComposite(sig, [x, sy]);
  image.save(output);
  const applied = coverRecord(request, baseline);
  const manifest = { template: "rosy-follow", templateVersion: 1, outputSize: [WIDTH, HEIGHT], sourceTime: applied.cover_source.time,
    followDarkness: darkness, alignment: "left", placeGuide: false, fontPath: KR_FONT, signatureFontPath: BYLINE_FONT, scale: factor,
    layers: layers.map((l, i) => ({ role: l.role, text: l.text, fontSize: l.fontSize, bounds: allBounds[i] })),
    signature: { text: signature, fontSize: Math.max(1, pyRound(48 * factor)), bounds: allBounds[allBounds.length - 1] },
    ...applied, source: applied.cover_source.path };
  void at;
  writeFileSync(output.slice(0, output.length - path.extname(output).length) + ".style.json", JSON.stringify(manifest, null, 2));
  return manifest;
}
