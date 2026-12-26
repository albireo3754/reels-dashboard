/** Deterministic, reviewed face rectangles on a new image; the input is never modified. */
import { realpathSync } from "node:fs";
import path from "node:path";
import { Img } from "./pil";
import { floorDiv } from "./py";

/** Area-average (BOX) reduction along one axis. */
function reduce(source: Float64Array, width: number, height: number, target: number, horizontal: boolean) {
  const length = horizontal ? width : height, other = horizontal ? height : width, scale = length / target;
  const result = new Float64Array(target * other * 3);
  for (let d = 0; d < target; d++) {
    const start = d * scale, end = (d + 1) * scale;
    for (let s = Math.floor(start); s < Math.min(length, Math.ceil(end)); s++) {
      const weight = (Math.min(end, s + 1) - Math.max(start, s)) / scale;
      for (let o = 0; o < other; o++) {
        const from = (horizontal ? o * width + s : s * width + o) * 3;
        const to = (horizontal ? o * target + d : d * width + o) * 3;
        for (let c = 0; c < 3; c++) result[to + c] += source[from + c] * weight;
      }
    }
  }
  return result;
}
export async function renderMosaic(request: any, output: string, preview = false) {
  const source = realpathSync(request.sourcePath);
  output = path.resolve(output);
  if (source === output) throw new Error("Output must differ from source");
  const block = request.blockSize ?? 18;
  if (!Number.isInteger(block) || block < 4 || block > 100) throw new Error("blockSize must be an integer between 4 and 100");
  const regions = request.regions;
  if (!Array.isArray(regions) || regions.length > 100) throw new Error("Invalid regions");
  const image = (await Img.open(source)).opaque();
  const { width, height } = image, pixels = image.pixels(), data = pixels.data;
  const boxes: Array<[number, number, number, number]> = [];
  for (const region of regions) {
    const values = ["x", "y", "width", "height"].map((key) => region?.[key]);
    if (values.some((value) => typeof value !== "number" || !Number.isFinite(value))) throw new Error("Invalid region coordinates");
    const [x, y, w, h] = values as number[];
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1 || y + h > 1) throw new Error("Region must fit inside image");
    const box: [number, number, number, number] = [Math.floor(x * width), Math.floor(y * height), Math.ceil((x + w) * width), Math.ceil((y + h) * height)];
    boxes.push(box);
    if (preview) continue;
    const pw = box[2] - box[0], ph = box[3] - box[1];
    const dw = Math.max(1, floorDiv(pw, block)), dh = Math.max(1, floorDiv(ph, block));
    const patch = new Float64Array(pw * ph * 3);
    for (let py = 0; py < ph; py++) for (let px = 0; px < pw; px++)
      for (let c = 0; c < 3; c++) patch[(py * pw + px) * 3 + c] = data[((box[1] + py) * width + box[0] + px) * 4 + c];
    const small = reduce(reduce(patch, pw, ph, dw, true), dw, ph, dh, false);
    for (let py = 0; py < ph; py++) for (let px = 0; px < pw; px++) {
      const from = (Math.min(dh - 1, Math.floor((py + 0.5) * dh / ph)) * dw + Math.min(dw - 1, Math.floor((px + 0.5) * dw / pw))) * 3;
      const to = ((box[1] + py) * width + box[0] + px) * 4;
      for (let c = 0; c < 3; c++) data[to + c] = Math.min(255, Math.max(0, Math.round(small[from + c])));
    }
  }
  const ctx = image.ctx;
  ctx.putImageData(pixels, 0, 0);
  if (preview) {
    const line = Math.max(2, floorDiv(Math.min(width, height), 300));
    ctx.fillStyle = "red";
    for (const [left, top, right, bottom] of boxes) {
      const w = right - left + 1, h = bottom - top + 1;
      ctx.fillRect(left, top, w, line); ctx.fillRect(left, bottom + 1 - line, w, line);
      ctx.fillRect(left, top, line, h); ctx.fillRect(right + 1 - line, top, line, h);
    }
  }
  if (path.extname(output).toLowerCase() !== ".png") throw new Error("Output must be PNG");
  // Exclusive creation also prevents overwriting a prior output or a source symlink.
  image.save(output, { exclusive: true });
  return { outputPath: output, width, height, regions: boxes.length };
}
