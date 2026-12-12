/** The small part of Pillow the renderer used, on Skia: RGBA layers, visible bounds, FreeType-like text boxes. */
import { createCanvas, loadImage, GlobalFonts, type Canvas } from "@napi-rs/canvas";
import { openSync, closeSync, readFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

export type RGBA = readonly [number, number, number, number];
export type Box = [number, number, number, number];
export const css = (color: RGBA | string) =>
  typeof color === "string" ? color : "rgba(" + color[0] + "," + color[1] + "," + color[2] + "," + color[3] / 255 + ")";

export class Img {
  readonly canvas: Canvas;
  constructor(readonly width: number, readonly height: number, fill?: RGBA | string) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
      throw new Error("이미지 크기를 확인해주세요: " + width + "x" + height);
    this.canvas = createCanvas(width, height);
    if (fill) { const ctx = this.ctx; ctx.fillStyle = css(fill); ctx.fillRect(0, 0, width, height); }
  }
  get ctx() { return this.canvas.getContext("2d"); }
  get size(): [number, number] { return [this.width, this.height]; }
  pixels() { return this.ctx.getImageData(0, 0, this.width, this.height); }
  /** Bounds of every pixel with alpha, like Image.getbbox() on RGBA. */
  getbbox(): Box | null {
    const { data } = this.pixels(), w = this.width, h = this.height;
    let top = -1, bottom = -1, left = w, right = -1;
    for (let y = 0; y < h && top < 0; y++)
      for (let x = 0, i = y * w * 4 + 3; x < w; x++, i += 4) if (data[i]) { top = y; break; }
    if (top < 0) return null;
    for (let y = h - 1; y >= top && bottom < 0; y--)
      for (let x = 0, i = y * w * 4 + 3; x < w; x++, i += 4) if (data[i]) { bottom = y; break; }
    for (let y = top; y <= bottom; y++) {
      const row = y * w * 4 + 3;
      for (let x = 0; x < left; x++) if (data[row + x * 4]) { left = x; break; }
      for (let x = w - 1; x > right; x--) if (data[row + x * 4]) { right = x; break; }
    }
    return [left, top, right + 1, bottom + 1];
  }
  alphaComposite(source: Img, at: readonly [number, number] = [0, 0]) {
    this.ctx.drawImage(source.canvas, at[0], at[1]);
    return this;
  }
  copy() { return new Img(this.width, this.height).alphaComposite(this); }
  crop(box: Box) {
    const result = new Img(Math.max(1, box[2] - box[0]), Math.max(1, box[3] - box[1]));
    result.ctx.drawImage(this.canvas, -box[0], -box[1]);
    return result;
  }
  resize(width: number, height: number) {
    const result = new Img(width, height), ctx = result.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.canvas, 0, 0, this.width, this.height, 0, 0, width, height);
    return result;
  }
  /** ImageOps.fit with centred cropping. */
  fit(width: number, height: number) {
    const ratio = width / height, own = this.width / this.height;
    let cropW = this.width, cropH = this.height;
    if (own > ratio) cropW = this.height * ratio; else cropH = this.width / ratio;
    const result = new Img(width, height), ctx = result.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.canvas, (this.width - cropW) / 2, (this.height - cropH) / 2, cropW, cropH, 0, 0, width, height);
    return result;
  }
  blur(radius: number) {
    const result = new Img(this.width, this.height), ctx = result.ctx;
    ctx.filter = "blur(" + radius + "px)";
    ctx.drawImage(this.canvas, 0, 0);
    ctx.filter = "none";
    return result;
  }
  /** convert('RGB'): alpha is dropped, so transparent areas read as black. */
  opaque() { return new Img(this.width, this.height, [0, 0, 0, 255]).alphaComposite(this); }
  encode(file: string, quality = 95): Buffer {
    const suffix = path.extname(file).toLowerCase();
    if (suffix === ".jpg" || suffix === ".jpeg") return this.canvas.toBuffer("image/jpeg", quality);
    if (suffix === ".webp") return this.canvas.toBuffer("image/webp", quality);
    return this.canvas.toBuffer("image/png");
  }
  save(file: string, options: { exclusive?: boolean } = {}) {
    const descriptor = openSync(file, options.exclusive ? "wx" : "w");
    try { writeSync(descriptor, this.encode(file)); } finally { closeSync(descriptor); }
  }
  /** Image.open + ImageOps.exif_transpose + convert('RGBA'). Skia applies the EXIF orientation while decoding. */
  static async open(file: string): Promise<Img> {
    const image = await loadImage(readFileSync(file));
    const result = new Img(image.width, image.height);
    result.ctx.drawImage(image, 0, 0);
    return result;
  }
}

export interface Font { path: string; index: number; size: number; css: string; ascent: number; name: [string, string] }
const FACES: Record<string, { family: string; weight: number; name: [string, string] }> = {
  "/System/Library/Fonts/AppleSDGothicNeo.ttc#6": { family: "Apple SD Gothic Neo", weight: 700, name: ["Apple SD Gothic Neo", "Bold"] },
  "/System/Library/Fonts/AppleSDGothicNeo.ttc#4": { family: "Apple SD Gothic Neo", weight: 600, name: ["Apple SD Gothic Neo", "SemiBold"] },
  "/System/Library/Fonts/Supplemental/AppleMyungjo.ttf#0": { family: "AppleMyungjo", weight: 400, name: ["AppleMyungjo", "Regular"] },
  "/System/Library/Fonts/Supplemental/Bradley Hand Bold.ttf#0": { family: "Bradley Hand", weight: 700, name: ["Bradley Hand", "Bold"] },
  "/System/Library/Fonts/Apple Color Emoji.ttc#0": { family: "Apple Color Emoji", weight: 400, name: ["Apple Color Emoji", "Regular"] },
};
const registered = new Map<string, string>();
const probe = createCanvas(1, 1).getContext("2d");
/** ImageFont.truetype for the faces the templates name; other files are registered by path. */
export function truetype(file: string, size: number, index = 0): Font {
  let face = FACES[file + "#" + index];
  if (!face) {
    let family = registered.get(file);
    if (!family) {
      family = "ReelsFont" + createHash("sha256").update(file).digest("hex").slice(0, 12);
      if (!GlobalFonts.registerFromPath(file, family)) throw new Error("글꼴을 열지 못했습니다: " + file);
      registered.set(file, family);
    }
    face = { family, weight: 400, name: path.basename(file).startsWith("ToppanBunkyuMidashiMinchoStdN-ExtraBold")
      ? ["Toppan Bunkyu Midashi Mincho", "Extrabold"] : [path.basename(file, path.extname(file)), "Regular"] };
  }
  const style = face.weight + " " + size + 'px "' + face.family + '"';
  probe.font = style;
  return { path: file, index, size, css: style, ascent: Math.round(probe.measureText("가Hg").fontBoundingBoxAscent), name: face.name };
}
/** font.getlength: the hinted advance Pillow reports as a whole pixel count. */
export function textLength(font: Font, text: string): number {
  probe.font = font.css;
  return Math.round(probe.measureText(text).width);
}
/** textbbox((0, 0), ...) in Pillow's coordinates: y runs down from the ascender line. */
export function textBox(font: Font, text: string, stroke = 0): Box {
  probe.font = font.css;
  const m = probe.measureText(text);
  return [
    Math.min(0, Math.floor(-m.actualBoundingBoxLeft)) - stroke,
    font.ascent - Math.ceil(m.actualBoundingBoxAscent) - stroke,
    Math.max(Math.round(m.width), Math.ceil(m.actualBoundingBoxRight)) + stroke,
    font.ascent + Math.ceil(m.actualBoundingBoxDescent) + stroke,
  ];
}
/** ImageDraw.text: (x, y) is the ascender-line origin; a stroke is drawn first in stroke colour. */
export function drawText(image: Img, at: readonly [number, number], text: string, font: Font, fill: RGBA | string,
  options: { stroke?: number; strokeFill?: RGBA | string } = {}) {
  const ctx = image.ctx;
  ctx.font = font.css;
  ctx.textBaseline = "alphabetic";
  const y = at[1] + font.ascent;
  if (options.stroke) {
    ctx.lineWidth = options.stroke * 2;
    ctx.lineJoin = "round";
    ctx.strokeStyle = css(options.strokeFill ?? fill);
    ctx.strokeText(text, at[0], y);
  }
  ctx.fillStyle = css(fill);
  ctx.fillText(text, at[0], y);
}
export function fontRecord(file: string, index: number, size: number) {
  return { path: file, index, size, family: truetype(file, size, index).name,
    sha256: createHash("sha256").update(readFileSync(file)).digest("hex") };
}
