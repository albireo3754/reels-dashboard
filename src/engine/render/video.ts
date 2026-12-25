/** Place pin, description bar/tape and body captions composited onto the edited video. */
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Img, drawText, fontRecord, textBox, textLength, truetype, type Box } from "./pil";
import { pyRound } from "./py";
import {
  BYLINE_FONT, BYLINE_INDEX, BYLINE_RATIO, KR_BOLD, KR_FILM_FONT, KR_FONT, KR_PLACE_INDEX, OVERLAY_TEMPLATES, PIN_BANNER_STYLE,
  PIN_SCALE, PLACE_RATIO, SAFE_BOTTOM, SAFE_TOP, OverlayGroup, OverlayLayer, defaultPinTop, fitToSafeZone, layerRecord,
  moveGroups, placeGlyph, renderHookOnlyOverlay, renderOverlay, renderTapeBackground, resolveJapaneseFont, resolvePlaceFont,
  visibleLeft, visibleTop, type OverlayTemplate,
} from "./overlay";
import {
  buildEnableExpression, dolbyConfig, enableAt, extractFrame, probeVideo, renderDolbyHardware, run, runFfmpegProgress,
  videotoolboxArgs, withTemporary, type Progress,
} from "./media";

export interface CaptionConfig { font_size_ratio: number; y: number; captions: Array<{ start: number; end: number; text: string }> }
export interface VideoArgs {
  input: string; place: string; output: string; template: string; size: number; pin_scale: number;
  hook: string | null; description: string | null; note: string | null; banner_material: "rectangle" | "tape";
  dovi_maxrate: number; hook_size: number | null; show_during: string | null; persistent_pin: boolean;
  captions: CaptionConfig | null; preview_time: number | null; font: string | null;
  align: "center" | "left" | null; x: number | null; y: number | null; place_x: number | null; place_y: number | null;
  offset_x: number; offset_y: number; place_offset_x: number; place_offset_y: number; hook_offset_x: number; hook_offset_y: number;
  dry_run: boolean; preview: string | null;
}
export const videoDefaults = (): Omit<VideoArgs, "input" | "place" | "output"> => ({
  template: "shimbashi-pin-only", size: PLACE_RATIO, pin_scale: PIN_SCALE, hook: null, description: null, note: null,
  banner_material: "rectangle", dovi_maxrate: 80000, hook_size: null, show_during: null, persistent_pin: false,
  captions: null, preview_time: null, font: null, align: null, x: null, y: null, place_x: null, place_y: null,
  offset_x: 0, offset_y: 0, place_offset_x: 0, place_offset_y: 0, hook_offset_x: 0, hook_offset_y: 0, dry_run: false, preview: null,
});
const POSITION_KEYS = ["align", "x", "y", "place_x", "place_y", "offset_x", "offset_y", "place_offset_x", "place_offset_y",
  "hook_offset_x", "hook_offset_y"] as const;
export const positionRequest = (args: Record<string, any>) => Object.fromEntries(POSITION_KEYS.map((key) => [key, args[key]]));
export const renderOptions = (args: Record<string, any>) => Object.fromEntries(Object.entries(args)
  .filter(([key]) => !["input", "video", "output", "dry_run", "preview"].includes(key)));

function resolveLayout(args: VideoArgs): OverlayTemplate {
  const base = OVERLAY_TEMPLATES[args.template];
  if (!base) throw new Error("알 수 없는 오버레이 템플릿: " + args.template);
  return { ...base, align: args.align ?? base.align,
    x: args.x ?? (args.align ? (args.align === "center" ? 0.5 : 0.055) : base.x), y: args.y ?? base.y,
    hook_size: args.hook_size ?? base.hook_size, place_x: args.place_x ?? base.place_x, place_y: args.place_y ?? base.place_y };
}
const oneLine = (label: string, value: string | null) => {
  if (!value || !value.trim() || /[\r\n|]/.test(value)) throw new Error(label + "는 비어 있지 않은 한 줄이어야 합니다");
};
/** Keeps the pin as is and puts a one-line bar (and an optional small note) under it. */
export function renderPinBannerLayers(width: number, height: number, place: string, headline: string, placeFontPx: number,
  fontPath: string | null, o: { note: string | null; hookRatio: number | null; pinScale: number; pinX: number; pinY: number | null; material: "rectangle" | "tape" }) {
  const style = PIN_BANNER_STYLE, tape = o.material === "tape";
  if (!["rectangle", "tape"].includes(o.material)) throw new Error("지원하지 않는 한 줄 바 배경입니다");
  const ratio = o.hookRatio ?? (tape ? style.tape_font_ratio : style.font_ratio);
  if (!(ratio > 0 && ratio <= 0.082)) throw new Error("한 줄 바의 글자 크기가 허용 범위를 벗어납니다");
  oneLine("한 줄 문구", headline);
  if (o.note !== null) oneLine("촬영일/메모", o.note);
  const centered = (glyph: Img, top: number, label: string) => {
    const left = visibleLeft(glyph, width, o.pinX);
    fitToSafeZone(glyph, width, height, left, top, label);
    return [left, top] as const;
  };
  const pinGlyph = renderOverlay(place, placeFontPx, fontPath, o.pinScale);
  const pinTop = o.pinY === null ? defaultPinTop(pinGlyph, height) : visibleTop(pinGlyph, height, o.pinY);
  const pin = new Img(width, height).alphaComposite(pinGlyph, centered(pinGlyph, pinTop, "장소 핀"));
  const tooLong = "한 줄 문구가 너무 깁니다. 줄바꿈이나 자동 축소 대신 문구를 줄여주세요";
  const textImage = (text: string, size: number, boxed: boolean) => {
    if (boxed && tape) {
      const font = truetype(KR_FILM_FONT, size);
      const tracking = width * style.tape_tracking_ratio, stroke = Math.max(1, pyRound(width / 2160));
      const positions: number[] = [], boxes: Box[] = [];
      let cursor = 0;
      for (const char of text) {
        const box = textBox(font, char, stroke);
        positions.push(cursor);
        boxes.push([cursor + box[0], box[1], cursor + box[2], box[3]]);
        cursor += textLength(font, char) + tracking;
      }
      const left = Math.min(...boxes.map((b) => b[0])), top = Math.min(...boxes.map((b) => b[1]));
      const right = Math.max(...boxes.map((b) => b[2])), bottom = Math.max(...boxes.map((b) => b[3]));
      const px = pyRound(width * style.tape_padding_x_ratio), py = pyRound(width * style.tape_padding_y_ratio);
      const w = Math.ceil(right - left) + 2 * px, h = bottom - top + 2 * py;
      if (w > Math.floor(width * style.tape_max_width_ratio)) throw new Error(tooLong);
      const image = renderTapeBackground(w, h);
      [...text].forEach((char, i) => drawText(image, [px + positions[i] - left, py - top], char, font, [249, 244, 234, 255],
        { stroke, strokeFill: [249, 244, 234, 255] }));
      return image;
    }
    const font = truetype(KR_FONT, size, boxed ? KR_BOLD : KR_PLACE_INDEX);
    const box = textBox(font, text);
    const px = boxed ? pyRound(width * (tape ? style.tape_padding_x_ratio : style.padding_x_ratio)) : 3;
    const py = boxed ? pyRound(width * style.padding_y_ratio) : 3;
    const w = box[2] - box[0] + 2 * px, h = box[3] - box[1] + 2 * py;
    if (w > Math.floor(width * style.max_width_ratio)) throw new Error(tooLong);
    const image = new Img(w, h, boxed ? [0, 0, 0, 255] : undefined);
    drawText(image, [px - box[0], py - box[1]], text, font, [255, 255, 255, 255],
      boxed ? {} : { stroke: 1, strokeFill: [0, 0, 0, 170] });
    return image;
  };
  const fontPx = pyRound(width * ratio);
  const bannerGlyph = textImage(headline, fontPx, true);
  const bannerY = pin.getbbox()![3] + pyRound(height * style.pin_gap_ratio);
  const banner = new Img(width, height).alphaComposite(bannerGlyph, centered(bannerGlyph, bannerY, "검은 한 줄 바"));
  const note = new Img(width, height);
  if (o.note !== null) {
    const glyph = textImage(o.note, pyRound(width * style.note_font_ratio), false);
    note.alphaComposite(glyph, centered(glyph, bannerY + bannerGlyph.height + pyRound(height * style.note_gap_ratio), "촬영일/메모"));
  }
  const metadata: Record<string, any> = {
    template: "shimbashi-pin-banner", version: style.version, horizontal_alignment: "visible-bounds-center",
    center_x: width * o.pinX, size: [width, height], place, headline, note: o.note,
    pin_bbox: pin.getbbox(), banner_bbox: banner.getbbox(), note_bbox: note.getbbox(), headline_font_px: fontPx,
    headline_font: tape ? KR_FILM_FONT : KR_FONT, headline_font_index: tape ? 0 : KR_BOLD,
    tracking_px: tape ? width * style.tape_tracking_ratio : 0, background_rgba: tape ? [18, 18, 17, 255] : [0, 0, 0, 255],
    material: o.material, material_version: tape ? 2 : 1, text_rgba: tape ? [249, 244, 234, 255] : [255, 255, 255, 255],
    signature: false, automatic_wrapping_or_shrinking: false,
  };
  return { pin, banner, note, metadata };
}
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export function renderCaptionLayers(config: any, width: number, height: number, duration: number, place: string,
  placeFontPx: number, placeFont: string | null): Array<[Img, string]> {
  if (!config || typeof config !== "object" || !["font_size_ratio", "y", "captions"].every((key) => key in config))
    throw new Error("자막 JSON에는 font_size_ratio, y, captions 필드가 필요합니다");
  const size = config.font_size_ratio, y = config.y;
  if (!finite(size) || !finite(y)) throw new Error("자막 font_size_ratio와 y는 유한한 숫자여야 합니다");
  if (!Array.isArray(config.captions) || !config.captions.length) throw new Error("자막 captions는 비어 있지 않은 목록이어야 합니다");
  if (!(size > 0 && size <= 0.082 && y >= SAFE_TOP && y <= SAFE_BOTTOM)) throw new Error("자막 크기 또는 세로 위치가 허용 범위를 벗어납니다");
  let previousEnd = 0;
  return config.captions.map((caption: any) => {
    if (!caption || typeof caption !== "object" || !["start", "end", "text"].every((key) => key in caption))
      throw new Error("각 자막에는 start, end, text 필드가 필요합니다");
    const { start, end, text } = caption;
    if (!finite(start) || !finite(end)) throw new Error("자막 start와 end는 유한한 숫자여야 합니다");
    if (typeof text !== "string") throw new Error("자막 text는 문자열이어야 합니다");
    const lines = text.split(/\r\n|\r|\n/);
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    if (!(previousEnd <= start && start < end && end <= duration)) throw new Error("자막 구간은 순서대로 겹치지 않고 영상 길이 안에 있어야 합니다");
    if (!(text !== "" && lines.length >= 1 && lines.length <= 2 && lines.every((line) => line.trim())))
      throw new Error("자막은 비어 있지 않은 한 줄 또는 두 줄이어야 합니다");
    let glyphs = renderHookOnlyOverlay(place, lines, placeFontPx, pyRound(width * size), "center", placeFont);
    glyphs = glyphs.crop(glyphs.getbbox()!);
    const at = fitToSafeZone(glyphs, width, height, pyRound(width / 2 - glyphs.width / 2), pyRound(height * y - glyphs.height / 2), "본문 자막");
    previousEnd = end;
    // Fractional frame timestamps can fall just below a decimal cue boundary.
    return [new Img(width, height).alphaComposite(glyphs, at),
      "gte(round(t*1000000)," + pyRound(start * 1000000) + ")*lt(round(t*1000000)," + pyRound(end * 1000000) + ")"] as [Img, string];
  });
}
function resolvedStyle(args: VideoArgs, layout: OverlayTemplate, width: number) {
  const explicit = resolvePlaceFont(args.place, args.font);
  const [file, index] = explicit ? [explicit, explicit === KR_FONT ? KR_PLACE_INDEX : 0] as const : resolveJapaneseFont();
  const style: Record<string, any> = { template: layout, place_font: fontRecord(file, index, pyRound(width * args.size)),
    place_size_ratio: args.size, pin_scale: args.pin_scale };
  if (args.template === "shimbashi-pin-banner") {
    const tape = args.banner_material === "tape";
    const ratio = args.hook_size ?? (tape ? PIN_BANNER_STYLE.tape_font_ratio : PIN_BANNER_STYLE.font_ratio);
    style.description = { ...PIN_BANNER_STYLE, material: args.banner_material,
      font: fontRecord(tape ? KR_FILM_FONT : KR_FONT, tape ? 0 : KR_BOLD, pyRound(width * ratio)) };
  } else if (args.hook) {
    style.hook_font = fontRecord(KR_FONT, KR_BOLD, pyRound(width * layout.hook_size));
    style.signature_font = fontRecord(BYLINE_FONT, BYLINE_INDEX, pyRound(width * BYLINE_RATIO));
  }
  return style;
}
/** Template composition, then named groups, then the shifts. No encoding or file output here. */
function buildGroups(args: VideoArgs, layout: OverlayTemplate, width: number, height: number, duration: number, enable: string | null) {
  const placeFont = resolvePlaceFont(args.place, args.font), placeFontPx = pyRound(width * args.size);
  const placeEnable = args.persistent_pin ? null : enable;
  let metadata: Record<string, any> = {};
  let groups: OverlayGroup[];
  if (args.template === "shimbashi-pin-banner") {
    const rendered = renderPinBannerLayers(width, height, args.place, args.hook!, placeFontPx, placeFont,
      { note: args.note, hookRatio: args.hook_size, pinScale: args.pin_scale, material: args.banner_material, pinX: layout.x, pinY: args.y });
    metadata = rendered.metadata;
    const layers = [new OverlayLayer("pin", rendered.pin, placeEnable), new OverlayLayer("description", rendered.banner, enable)];
    if (rendered.note.getbbox()) layers.push(new OverlayLayer("note", rendered.note, placeEnable));
    groups = [new OverlayGroup("place-guide", "pin", layers)];
  } else {
    const glyph = renderOverlay(args.place, placeFontPx, placeFont, args.pin_scale);
    const pin = placeGlyph(glyph, width, height, layout.x, args.y, { align: layout.align, top: defaultPinTop(glyph, height, layout.y), label: "장소 핀" });
    groups = [new OverlayGroup("place-guide", "pin", [new OverlayLayer("pin", pin, placeEnable)])];
  }
  if (args.captions !== null) {
    const captions = renderCaptionLayers(args.captions, width, height, duration, args.place, placeFontPx, placeFont);
    groups.push(new OverlayGroup("body-captions", "caption", captions.map(([layer, when], i) => new OverlayLayer("caption-" + (i + 1), layer, when))));
  }
  groups = moveGroups(groups, args);
  if (Object.keys(metadata).length) {
    const guide = groups[0];
    for (const layer of guide.layers)
      metadata[{ pin: "pin_bbox", description: "banner_bbox", note: "note_bbox" }[layer.name as "pin"]] = layer.image.getbbox();
    metadata.center_x = layerRecord(guide.layers[0].image).center![0];
  }
  return { groups, metadata };
}
const real = (file: string) => (existsSync(file) ? realpathSync(file) : path.resolve(file));
const styleFile = (output: string) => output.slice(0, output.length - path.extname(output).length) + ".style.json";

/** Renders (or only lays out, with dry_run) and returns the style manifest. */
export async function runVideo(original: VideoArgs, o: { hardwareRenderer: string; progress?: Progress } ): Promise<Record<string, any>> {
  const args = { ...original };
  const requested = positionRequest(args), options = renderOptions(args);
  if (!args.place.trim()) throw new Error("장소명이 비어 있습니다");
  for (const [name, value, maximum] of [["size", args.size, 0.2], ["hook-size", args.hook_size, 0.2], ["pin-scale", args.pin_scale, 5]] as const)
    if (value !== null && !(Number.isFinite(value) && value > 0 && value <= maximum)) throw new Error(name + "는 0보다 크고 " + maximum + " 이하여야 합니다");
  if (!(args.template in OVERLAY_TEMPLATES)) throw new Error("알 수 없는 오버레이 템플릿: " + args.template);
  const banner = args.template === "shimbashi-pin-banner";
  if (args.description !== null) {
    if (!banner) throw new Error("장소 설명은 shimbashi-pin-banner 템플릿에서만 씁니다");
    args.hook = args.description;
  }
  if (args.hook_offset_x || args.hook_offset_y) throw new Error("이 템플릿에는 훅·서명 묶음이 없습니다. 장소 안내 묶음 이동을 쓰세요");
  for (const axis of ["x", "y"] as const) {
    const value = args[("place_" + axis) as "place_x"];
    if (value === null) continue;
    if (args[axis] !== null) throw new Error(axis + "와 place-" + axis + "는 같은 장소 안내 묶음 좌표이므로 함께 지정하지 마세요");
    if (args.align === "left") throw new Error("장소 좌표는 중심 좌표입니다. 왼쪽 정렬과 혼용하지 마세요");
    args[axis] = value;
  }
  if (!banner && args.hook_size !== null) throw new Error("hook-size는 훅이 있는 템플릿 전용입니다");
  if (!(Number.isInteger(args.dovi_maxrate) && args.dovi_maxrate > 0)) throw new Error("dovi-maxrate는 양수여야 합니다");
  const layout = resolveLayout(args);
  if (!banner && args.hook) throw new Error("기본 영상은 장소 핀만 추가합니다. 훅은 표지에 넣으세요.");
  if (args.note !== null && !banner) throw new Error("note는 shimbashi-pin-banner 템플릿에서 사용하세요");
  if (args.banner_material !== "rectangle" && !banner) throw new Error("banner-material은 shimbashi-pin-banner 템플릿에서 사용하세요");
  if (banner && (!args.hook || layout.align !== "center")) throw new Error("shimbashi-pin-banner에는 한 줄 설명과 중앙 정렬이 필요합니다");
  const enable = args.show_during !== null ? buildEnableExpression(args.show_during) : null;
  const source = args.input;
  if (!existsSync(source)) throw new Error("입력 파일 없음: " + source);
  const output = args.output;
  if (real(output) === real(source)) throw new Error("입력 원본과 다른 출력 경로를 지정하세요");
  const { stream, size: [width, height], duration } = probeVideo(source);
  if (duration === null) throw new Error("길이를 확인할 수 있는 영상을 입력하세요. 정지 이미지는 표지에 사용하세요");
  if (args.preview_time !== null && (!args.preview || !Number.isFinite(args.preview_time) || !(args.preview_time >= 0 && args.preview_time < duration)))
    throw new Error("미리보기 시점은 영상 길이 안에서 지정하세요");
  const hdr = ["arib-std-b67", "smpte2084"].includes(stream.color_transfer);
  let encoding = videotoolboxArgs();
  if (hdr) {
    if (!String(stream.pix_fmt).includes("10")) throw new Error("HDR 입력은 10bit 원본이 필요합니다");
    encoding = videotoolboxArgs(true);
    for (const [key, option] of [["color_primaries", "-color_primaries"], ["color_transfer", "-color_trc"],
      ["color_space", "-colorspace"], ["color_range", "-color_range"]]) {
      if (!(key in stream) || stream[key] === "unknown") throw new Error("HDR 원본의 " + key + " 정보를 확인할 수 없습니다");
      encoding.push(option, stream[key]);
    }
    process.stderr.write("원본 HDR·10bit 유지: 색보정·톤매핑 없이 핀 합성\n");
  }
  if (args.persistent_pin && (!args.hook || enable === null)) throw new Error("상시 핀에는 장소 설명과 노출 구간이 필요합니다");
  const { groups, metadata } = buildGroups(args, layout, width, height, duration, enable);
  let layers: Array<[Img, string | null]> = groups.flatMap((group) => group.layers.map((layer) => [layer.image, layer.enable] as [Img, string | null]));
  const manifest: Record<string, any> = { ...metadata, template: args.template, source: real(source), size: [width, height],
    placement_version: 1, layout, render_options: options, requested, coordinate_units: "frame-ratio; visible bounds",
    show_during: args.show_during, persistent_pin: args.persistent_pin, groups: groups.map((group) => group.record()),
    layers: groups.flatMap((group) => group.layers.map((layer) => layer.record())), resolved_style: resolvedStyle(args, layout, width) };
  if (args.preview) {
    if ([real(source), real(output), real(styleFile(output))].includes(real(args.preview))) throw new Error("미리보기는 입력/출력과 다른 PNG 경로여야 합니다");
    const preview = args.preview_time !== null ? await extractFrame(source, args.preview_time) : new Img(width, height);
    for (const [layer, when] of layers) if (args.preview_time === null || enableAt(when, args.preview_time)) preview.alphaComposite(layer);
    preview.save(args.preview);
  }
  if (args.dry_run) return manifest;
  // Adjacent overlays with the same timing are flattened once, not per frame.
  const combined: Array<[Img, string | null]> = [];
  for (const [image, when] of layers) {
    const last = combined[combined.length - 1];
    if (last && last[1] === when) last[0].alphaComposite(image); else combined.push([image.copy(), when]);
  }
  layers = combined;
  const finish = () => { writeFileSync(styleFile(output), JSON.stringify(manifest, null, 2) + "\n", "utf8"); return manifest; };
  if (dolbyConfig(stream)) {
    manifest.encoding = { ...await renderDolbyHardware(o.hardwareRenderer, source, output, width, height, args.dovi_maxrate * 1000,
      layers, duration, o.progress), overlayPasses: layers.length };
    return finish();
  }
  manifest.encoding = { encoder: hdr ? "hevc_videotoolbox" : "h264_videotoolbox", hardwareRequired: true, softwareFallback: false,
    overlayPasses: layers.length };
  await withTemporary("reels-overlay-", async (directory) => {
    const files = layers.map(([layer], index) => {
      const file = path.join(directory, "overlay-" + (index + 1) + ".png");
      layer.save(file);
      return file;
    });
    let previous = "[0:v]";
    const parts = layers.map(([, when], i) => {
      const index = i + 1, label = index === layers.length ? "" : "[v" + index + "]";
      const part = previous + "[" + index + ":v]overlay=0:0" + (hdr ? ":format=yuv420p10" : "") + (when !== null ? ":enable='" + when + "'" : "") + label;
      previous = label;
      return part;
    });
    const command = ["ffmpeg", "-y", "-i", source, ...files.flatMap((file) => ["-i", file]), "-filter_complex", parts.join(";"),
      "-fps_mode", "passthrough", ...encoding, "-c:a", "copy", "-movflags", "+faststart", output];
    if (o.progress) await runFfmpegProgress(command, duration, o.progress); else run(command[0], command.slice(1));
  });
  return finish();
}
