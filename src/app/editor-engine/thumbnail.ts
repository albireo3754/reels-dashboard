/** Cover: two-line hook, pink signature and place pin on a prepared background frame. */
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Img, drawText, fontRecord, textBox, truetype, type Font } from "./pil";
import { floorDiv, formatG, pyRound } from "./py";
import {
  AUTO_HOOK_MAX, AUTO_HOOK_MIN, AUTO_HOOK_WIDTH, BYLINE_FONT, BYLINE_INDEX, BYLINE_TEXT, KR_BOLD, KR_FONT, KR_PLACE_INDEX,
  THUMBNAIL_STYLES, OverlayGroup, OverlayLayer, defaultPinTop, fitToSafeZone, layerRecord, moveGroups, moveLayer, placeGlyph,
  renderBylineOverlay, renderOverlay, resolveJapaneseFont, resolvePlaceFont, visibleLeft, visibleTop, type Offsets, type ThumbnailStyle,
} from "./overlay";
import { extractFrame, isStill, probeVideo } from "./media";
import { positionRequest, renderOptions } from "./video";

export interface ThumbnailArgs extends Offsets {
  video: string; output: string; signature: string; hook: string; place: string | null; keep_existing_pin: boolean;
  hook_size: number | null; template: string; sub: string; no_badge: boolean; t: number; badge_y: number;
  align: "center" | "left" | null; x: number | null; y: number | null; place_x: number | null; place_y: number | null;
  dry_run: boolean; preview: string | null;
}
export const thumbnailDefaults = (): Omit<ThumbnailArgs, "video" | "output" | "hook"> => ({
  signature: BYLINE_TEXT, place: null, keep_existing_pin: false, hook_size: null, template: "rosy-auto", sub: "", no_badge: false,
  t: 3, badge_y: 0.235, align: null, x: null, y: null, place_x: null, place_y: null, offset_x: 0, offset_y: 0,
  place_offset_x: 0, place_offset_y: 0, hook_offset_x: 0, hook_offset_y: 0, dry_run: false, preview: null,
});
/** One stroked, shadowed hook line; measuring and the final output use this same rendering. */
function renderHookLine(line: string, font: Font, width: number, style: ThumbnailStyle) {
  const scale = width / style.reference_width, stroke = pyRound(style.stroke * scale);
  const padding = pyRound(30 * scale) + 10;
  const box = textBox(font, line, stroke);
  const shadow = new Img(box[2] - box[0] + 2 * padding, box[3] - box[1] + 2 * padding);
  const origin: [number, number] = [padding - box[0], padding - box[1]];
  drawText(shadow, [origin[0] + pyRound(style.shadow_x * scale), origin[1] + pyRound(style.shadow_y * scale)], line, font,
    [0, 0, 0, 140], { stroke });
  const glyph = shadow.blur(style.shadow_blur * scale);
  drawText(glyph, origin, line, font, [255, 255, 255, 255], { stroke });
  return { glyph, origin };
}
/** One size for both lines, chosen from the longer line's actual visible width. */
export function resolveHookSize(lines: string[], width: number, style: ThumbnailStyle, explicit: number | null, automatic: boolean) {
  const limit = Math.trunc(width * AUTO_HOOK_WIDTH), scale = width / style.reference_width;
  const measured = (size: number) => {
    const font = truetype(KR_FONT, Math.max(1, pyRound(size * scale)), KR_BOLD);
    let widest = 0;
    for (const line of lines) {
      // Extreme inputs are rejected before a large temporary image is made.
      const box = textBox(font, line, pyRound(style.stroke * scale));
      if (box[2] - box[0] > limit) return box[2] - box[0];
      const ink = renderHookLine(line, font, width, style).glyph.getbbox()!;
      widest = Math.max(widest, ink[2] - ink[0]);
    }
    return widest;
  };
  if (explicit !== null || !automatic) {
    const size = explicit ?? style.hook_size;
    return { size, sizing: { mode: "fixed", requested_size_at_2160: size } as Record<string, any> };
  }
  if (measured(AUTO_HOOK_MIN) > limit)
    throw new Error("훅이 자동 크기 하한 " + AUTO_HOOK_MIN + "px에서도 폭 " + Math.round(AUTO_HOOK_WIDTH * 100) + "%를 넘습니다. 문구·줄바꿈을 조정하거나 글자 크기를 직접 정해주세요");
  let low = AUTO_HOOK_MIN, high = AUTO_HOOK_MAX;
  while (low < high) {
    const middle = floorDiv(low + high + 1, 2);
    if (measured(middle) <= limit) low = middle; else high = middle - 1;
  }
  return { size: low, sizing: { mode: "auto-width", version: 1, min_size_at_2160: AUTO_HOOK_MIN, max_size_at_2160: AUTO_HOOK_MAX,
    width_ratio: AUTO_HOOK_WIDTH, width_limit_px: limit, measured_width_px: measured(low) } as Record<string, any> };
}
export function renderThumbnailGroups(size: [number, number], hookLines: string[], place: string, hookSize: number,
  keepExistingPin: boolean, style: ThumbnailStyle, a: Pick<ThumbnailArgs, "x" | "y" | "place_x" | "place_y"> & Offsets & { align: "center" | "left"; signature: string }) {
  const [w, h] = size, scale = w / style.reference_width;
  const font = truetype(KR_FONT, pyRound(hookSize * scale), KR_BOLD);
  const anchorX = a.x ?? (a.align === "center" ? 0.5 : style.left);
  const lineHeight = pyRound(style.line_height * scale);
  const hook = new Img(w, h);
  hookLines.forEach((line, i) => {
    const { glyph, origin } = renderHookLine(line, font, w, style);
    const left = visibleLeft(glyph, w, anchorX, a.align), top = pyRound(h * style.top) + i * lineHeight - origin[1];
    fitToSafeZone(glyph, w, h, left, top, "썸네일 훅");
    hook.alphaComposite(glyph, [left, top]);
  });
  const signatureGlyph = renderBylineOverlay(pyRound(style.signature_size * scale), a.signature);
  const signature = new Img(w, h).alphaComposite(signatureGlyph,
    fitToSafeZone(signatureGlyph, w, h, visibleLeft(signatureGlyph, w, anchorX, a.align), pyRound(h * style.signature_y), "서명"));
  // An explicit y is the hook's visible centre; the signature moves with the hook.
  const hookBox = hook.getbbox()!;
  const dy = a.y !== null ? pyRound(h * a.y - (hookBox[1] + hookBox[3]) / 2) / h : 0;
  const groups = [new OverlayGroup("hook-signature", "hook", [
    new OverlayLayer("hook", moveLayer(hook, 0, dy, "썸네일 훅")), new OverlayLayer("signature", moveLayer(signature, 0, dy, "서명"))])];
  if (!keepExistingPin) {
    const glyph = renderOverlay(place, pyRound(w * style.place_ratio), resolvePlaceFont(place, null));
    const top = a.place_y === null ? defaultPinTop(glyph, h, style.place_y) : visibleTop(glyph, h, a.place_y);
    groups.push(new OverlayGroup("place-guide", "pin", [new OverlayLayer("pin", placeGlyph(glyph, w, h, a.place_x ?? 0.5, null, { top, label: "장소 핀" }))]));
  }
  return moveGroups(groups, a);
}
const real = (file: string) => (existsSync(file) ? realpathSync(file) : path.resolve(file));
const styleFile = (output: string) => output.slice(0, output.length - path.extname(output).length) + ".style.json";
/** Writes the cover image and its style manifest; with dry_run only returns the manifest. */
export async function runThumbnail(args: ThumbnailArgs): Promise<Record<string, any>> {
  if (!/^@?[A-Za-z0-9_.]{1,30}(?: 🌹)?$/u.test(args.signature)) throw new Error("Invalid cover signature");
  if (!Number.isFinite(args.t) || args.t < 0) throw new Error("표지 시점은 0 이상의 유한한 초 단위 값이어야 합니다");
  const style = THUMBNAIL_STYLES[args.template];
  if (!style) throw new Error("Unsupported cover template");
  if (args.keep_existing_pin && (args.place_x !== null || args.place_y !== null || args.place_offset_x || args.place_offset_y))
    throw new Error("원본에 박힌 핀의 위치는 바꿀 수 없습니다");
  if (args.hook_size !== null && !(Number.isInteger(args.hook_size) && args.hook_size >= 1 && args.hook_size <= 185))
    throw new Error("표지 글자 크기는 1~185 범위여야 합니다");
  const lines = args.hook.split("|").map((line) => line.trim());
  if (!args.place || !args.place.trim()) throw new Error("표지에 넣을 장소명을 입력해주세요");
  if (lines.length !== 2 || !lines.every(Boolean)) throw new Error("표지 훅은 두 줄이어야 합니다");
  if (args.sub) throw new Error("기본 템플릿의 장소명은 place로 지정합니다");
  const video = args.video;
  if (!existsSync(video)) throw new Error("영상 없음: " + video);
  const output = args.output;
  if (real(output) === real(video)) throw new Error("입력 원본과 다른 출력 경로를 지정하세요");
  if (args.preview && [real(video), real(output), real(styleFile(output))].includes(real(args.preview)))
    throw new Error("미리보기는 입력/출력과 다른 PNG 경로여야 합니다");
  const still = isStill(video);
  let image: Img;
  if (!still) {
    const { size, duration } = probeVideo(video);
    if (duration !== null && args.t >= duration)
      throw new Error("표지 시점 " + formatG(args.t) + "초는 영상 길이 " + formatG(duration) + "초보다 작아야 합니다");
    image = args.dry_run && !args.preview ? new Img(size[0], size[1]) : await extractFrame(video, args.t);
  } else image = await extractFrame(video, args.t);
  const [w, h] = image.size;
  const { size: hookSize, sizing } = resolveHookSize(lines, w, style, args.hook_size, args.template === "rosy-auto");
  const groups = renderThumbnailGroups([w, h], lines, args.place, hookSize, args.keep_existing_pin, style,
    { ...args, align: args.align ?? "left" });
  for (const group of groups) image.alphaComposite(group.composite());
  const layers = Object.fromEntries(groups.flatMap((group) => group.layers.map((layer) => [layer.name, layerRecord(layer.image)])));
  let placeFont = null;
  if (!args.keep_existing_pin) {
    const korean = resolvePlaceFont(args.place, null);
    const [file, index] = korean ? [korean, KR_PLACE_INDEX] as const : resolveJapaneseFont();
    placeFont = fontRecord(file, index, pyRound(w * style.place_ratio));
  }
  const manifest: Record<string, any> = {
    template: args.template, version: style.version, style, placement_version: 2, layers, alignment: args.align ?? "left",
    render_options: renderOptions(args), coordinate_units: "frame-ratio; visible bounds", requested: positionRequest(args),
    groups: groups.map((group) => group.record()), source: real(video), source_kind: still ? "image" : "video",
    source_time: still ? null : args.t, size: [w, h], hook: lines, place: args.place, keep_existing_pin: args.keep_existing_pin,
    hook_size_at_2160: hookSize, hook_sizing: sizing,
    hook_font: fontRecord(KR_FONT, KR_BOLD, pyRound(hookSize * w / style.reference_width)), place_font: placeFont,
    signature: { text: args.signature },
    signature_font: fontRecord(BYLINE_FONT, BYLINE_INDEX, pyRound(style.signature_size * w / style.reference_width)),
  };
  const flat = image.opaque();
  if (args.preview) flat.save(args.preview);
  if (args.dry_run) return manifest;
  flat.save(output);
  writeFileSync(styleFile(output), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
