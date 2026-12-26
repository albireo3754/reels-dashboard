import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { renderTemplate } from "../../src/engine/render/cards";
import { coverArguments, gpuProxyCommand, proxy, proxySize, videoArguments, type ProxyDeps } from "../../src/engine/render/cli";
import { buildEnableExpression, enableAt, enableIntervals, renderDolbyHardware, videotoolboxArgs } from "../../src/engine/render/media";
import { renderMosaic } from "../../src/engine/render/mosaic";
import { Img } from "../../src/engine/render/pil";
import { PyRandom, formatG, pyRound } from "../../src/engine/render/py";

const runtime = path.resolve(process.env.EDITOR_RUNTIME_ROOT ?? "native/editor-engine/.build/runtime");
const ffmpeg = path.join(runtime, "bin/ffmpeg");
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "reels-editor-test-")));
after(() => rmSync(root, { recursive: true, force: true }));
const lavfi = (output: string, ...args: string[]) => { execFileSync(ffmpeg, ["-v", "error", "-y", ...args, output]); return output; };
const call = (args: Array<string | number>, ok = true) => {
  const result = spawnSync(path.join(runtime, "reels-editor"), args.map(String), { encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } });
  if (ok) assert.equal(result.status, 0, result.stderr.slice(-3000)); else assert.notEqual(result.status, 0);
  return result;
};
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const manifestOf = (output: string) => json(output.replace(/\.[^.]+$/, ".style.json"));
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const pixel = async (file: string, x = 20, y = 20) => [...(await Img.open(file)).ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
async function rgbChannelRange(file: string, box: number[]) {
  const data = (await Img.open(file)).ctx.getImageData(box[0], box[1], box[2] - box[0], box[3] - box[1]).data;
  let darkest = 255, brightest = 0;
  for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) { darkest = Math.min(darkest, data[i + c]); brightest = Math.max(brightest, data[i + c]); }
  return { darkest, brightest };
}
async function differs(a: string, b: string, box?: number[]) {
  const [first, second] = [await Img.open(a), await Img.open(b)];
  const area = box ?? [0, 0, first.width, first.height];
  const one = first.ctx.getImageData(area[0], area[1], area[2] - area[0], area[3] - area[1]).data;
  const two = second.ctx.getImageData(area[0], area[1], area[2] - area[0], area[3] - area[1]).data;
  return one.some((value, i) => value !== two[i]);
}
const write = (name: string, value: unknown) => { const file = path.join(root, name); writeFileSync(file, JSON.stringify(value)); return file; };

let source = "", requestFile = "";
const request = () => ({
  sourcePath: source,
  place: { name: "서울", description: "함께 걷는 길", material: "tape", x: 0.5, y: 0.24, size: 0.042, persistent: true, showDuring: "0-0.4", useDefaultPosition: true } as Record<string, any>,
  captions: { fontSizeRatio: 0.045, y: 0.65, items: [{ id: "a", start: 0, end: 0.5, text: "첫 번째 장면이에요" }, { id: "b", start: 0.5, end: 1, text: "다음 장면을 봐요" }] } as Record<string, any>,
  cover: { time: 0.2, hook: "함께 걷는\n가을 산책", template: "rosy-auto", x: 0.07, y: 0.6, placeX: 0.5, placeY: 0.21, useDefaultPosition: true } as Record<string, any>,
} as Record<string, any>);
before(() => {
  source = lavfi(path.join(root, "source.mp4"), "-f", "lavfi", "-i", "color=black:s=720x1280:r=30:d=1.2", "-f", "lavfi", "-i",
    "sine=frequency=440:duration=1.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest");
  requestFile = write("request.json", request());
});

test("python-compatible rounding, %g and seeded random keep layouts and textures stable", () => {
  assert.deepEqual([0.5, 1.5, 2.5, -0.5, -1.5, 2.4999, 1e-9].map(pyRound).map((v) => v + 0), [0, 2, 2, 0, -2, 2, 0]);
  assert.deepEqual([0, 3.8, 15.9, 1e6, 0.00001, 123456789, 0.1 + 0.2, 1234.5678].map(formatG),
    ["0", "3.8", "15.9", "1e+06", "1e-05", "1.23457e+08", "0.3", "1234.57"]);
  const random = new PyRandom(23010);
  assert.deepEqual([random.random(), random.uniform(0, 7.5), random.randrange(540), random.randrange(15, 25), random.random(), random.randrange(75, 145)],
    [0.5529663156689938, 6.231401156739749, 91, 17, 0.26961538892659975, 114]);
});

test("caption cues are half-open at microsecond boundaries; description intervals are inclusive", () => {
  const first = "gte(round(t*1000000),0)*lt(round(t*1000000),500000)", second = "gte(round(t*1000000),500000)*lt(round(t*1000000),1000000)";
  assert.equal(enableAt(first, 0.4999994), true);
  assert.equal(enableAt(first, 0.4999996), false);
  assert.equal(enableAt(second, 0.4999996), true);
  assert.equal(enableAt(second, 0.5), true);
  assert.equal(enableAt(second, 1), false);
  assert.equal(enableAt(null, 123), true);
  assert.equal(enableAt("between(t,0,0.4)+gte(t,1)", 0.4), true);
  assert.equal(enableAt("between(t,0,0.4)+gte(t,1)", 0.5), false);
  assert.equal(enableAt("between(t,0,0.4)+gte(t,1)", 1.1), true);
  assert.equal(enableAt("gte(t,1e+06)", 1000000), true);
  assert.throws(() => enableAt('__import__("os").system("false")', 0));
  assert.equal(enableIntervals(null), null);
  assert.deepEqual(enableIntervals(first), [{ start: 0, end: 0.5, inclusive: false, rounded: true }]);
  assert.equal(buildEnableExpression("0-3.8,15.9-end"), "between(t,0,3.8)+gte(t,15.9)");
  for (const bad of ["", "3-1", "a-b", "1-2-3"]) assert.throws(() => buildEnableExpression(bad));
});

test("hardware encoding is required without a software fallback", async () => {
  for (const hdr of [false, true]) {
    const args = videotoolboxArgs(hdr);
    assert.equal(args[args.indexOf("-allow_sw") + 1], "0");
    assert.ok(args[args.indexOf("-c:v") + 1].endsWith("_videotoolbox"));
  }
  const dolby = (config: object) => () => ({ stream: { color_transfer: "arib-std-b67", side_data_list: [{ side_data_type: "DOVI configuration record", ...config }] },
    size: [100, 100] as [number, number], duration: 1 });
  await assert.rejects(renderDolbyHardware("/nonexistent/renderer", "source", "out", 100, 100, 1, [], 1, undefined, dolby({ dv_profile: 5 })), /CPU fallback is disabled/);
  await assert.rejects(renderDolbyHardware("/nonexistent/renderer", "source", "out", 100, 100, 1, [], 1, undefined,
    dolby({ dv_profile: 8, dv_bl_signal_compatibility_id: 4 })), /CPU fallback is disabled/);
});

test("proxy plan keeps frames on VideoToolbox and falls back to CPU tonemapping", async () => {
  assert.deepEqual([proxySize(2160, 3840), proxySize(3840, 2160), proxySize(720, 1280), proxySize(1080, 1080), proxySize(1001, 333)],
    [[608, 1080], [1080, 608], [608, 1080], [1080, 1080], [1080, 358]]);
  const hlg = { width: 2160, height: 3840, hdr: true };
  const planned = gpuProxyCommand("in.mov", "out.mp4", hlg, {})!;
  const option = (command: string[], name: string) => command[command.indexOf(name) + 1];
  assert.deepEqual(planned.size, [608, 1080]);
  assert.equal(option(planned.command, "-hwaccel"), "videotoolbox");
  assert.equal(option(planned.command, "-hwaccel_output_format"), "videotoolbox_vld");
  assert.equal(option(planned.command, "-vf"), "scale_vt=w=608:h=1080:color_matrix=bt709:color_primaries=bt709:color_transfer=bt709");
  assert.equal(option(planned.command, "-c:v"), "h264_videotoolbox");
  assert.equal(option(planned.command, "-allow_sw"), "0");
  const optionsInsertingCpuScaler = ["-pix_fmt", "-colorspace"];
  assert.ok(!optionsInsertingCpuScaler.some((name) => planned.command.includes(name)));
  assert.equal(option(gpuProxyCommand("in.mov", "out.mp4", { width: 720, height: 1280, hdr: false }, {})!.command, "-vf"), "scale_vt=w=608:h=1080");
  const stream = (rotation: number, displaymatrix: string) => ({ side_data_list: [{ rotation, displaymatrix }] });
  const cclock = "\n00000000:            0      -65536           0\n00000001:        65536           0           0\n00000002:            0           0  1073741824\n";
  const mirrored = "\n00000000:            0       65536           0\n00000001:        65536           0           0\n00000002:            0           0  1073741824\n";
  const info = { width: 1280, height: 720, hdr: false };
  for (const [rotation, direction] of [[90, "cclock"], [-90, "clock"], [180, "reversal"]] as const) {
    const command = gpuProxyCommand("a", "b", info, stream(rotation, cclock))!.command;
    assert.equal(option(command, "-vf"), "transpose_vt=dir=" + direction + ",scale_vt=w=1080:h=608");
    assert.ok(command.includes("-noautorotate"));
  }
  assert.equal(gpuProxyCommand("a", "b", info, stream(-90, mirrored)), null);
  assert.equal(gpuProxyCommand("a", "b", info, stream(45, cclock)), null);
  const runProxy = async (gpuStatus = 0, outputSize: [number, number] = [608, 1080], transfer = "bt709") => {
    const calls: string[][] = [];
    const deps: ProxyDeps = {
      probe: async () => ({ ...hlg, duration: 1, hasAudio: false, colorTransfer: null, pixelFormat: null, colorPrimaries: null, colorSpace: null }),
      probeVideo: (file) => (path.basename(file) === "out.mp4" ? { stream: { color_transfer: transfer }, size: outputSize, duration: 1 } : { stream: {}, size: [2160, 3840], duration: 1 }),
      exec: (command) => { calls.push(command); const gpu = command.includes("-hwaccel"); return { status: gpu ? gpuStatus : 0, stderr: gpu ? "boom" : "" }; },
    };
    return { result: await proxy(path.join(root, "in.mov"), path.join(root, "out.mp4"), deps), calls };
  };
  const success = await runProxy();
  assert.equal(success.result.accel, "videotoolbox");
  assert.equal(success.result.hdrToSDR, true);
  assert.equal(success.calls.length, 1);
  for (const args of [[1], [0, [1080, 608]], [0, [608, 1080], "arib-std-b67"]] as const) {
    const { result, calls } = await runProxy(...(args as [number, [number, number], string]));
    assert.equal(result.accel, "cpu");
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes("-hwaccel") && !calls[1].includes("-hwaccel"));
    assert.ok(option(calls[1], "-vf").includes("tonemap=tonemap=hable"));
    assert.equal(option(calls[1], "-allow_sw"), "0");
  }
});

test("default and manual positions are distinct, and out-of-range offsets are refused", () => {
  const base = request(), output = path.join(root, "unused.mp4");
  assert.equal(videoArguments(base, output).place_x, null);
  base.place.useDefaultPosition = false;
  assert.equal(videoArguments(base, output).place_x, 0.5);
  base.place.material = "none";
  assert.equal(videoArguments(base, output).show_during, null);
  assert.equal(coverArguments(request(), path.join(root, "unused.png")).x, null);
  base.place.offsetX = 2;
  assert.throws(() => videoArguments(base, output));
});

test("probe and playback proxy", () => {
  const metadata = JSON.parse(call(["probe", source]).stdout);
  assert.deepEqual([metadata.width, metadata.height, metadata.hasAudio, metadata.hdr], [720, 1280, true, false]);
  const output = path.join(root, "proxy.mp4");
  const result = JSON.parse(call(["proxy", source, output]).stdout);
  assert.deepEqual([result.outputPath, result.accel, result.hdrToSDR], [output, "videotoolbox", false]);
  const proxied = JSON.parse(call(["probe", output]).stdout);
  assert.deepEqual([proxied.width, proxied.height, proxied.hasAudio], [608, 1080, true]);
  const ffv1 = lavfi(path.join(root, "ffv1.mkv"), "-f", "lavfi", "-i", "testsrc2=s=720x1280:r=30:d=0.5", "-f", "lavfi", "-i",
    "sine=frequency=440:duration=0.5", "-c:v", "ffv1", "-c:a", "aac", "-shortest");
  const fallback = call(["proxy", ffv1, path.join(root, "ffv1-proxy.mp4")]);
  assert.equal(JSON.parse(fallback.stdout).accel, "cpu");
  assert.match(fallback.stderr, /GPU proxy unavailable/);
});

test("template adjustments reach preview, cover and render with the same placement", () => {
  const adjusted = request();
  Object.assign(adjusted.place, { offsetX: 0.02, offsetY: 0.02 });
  Object.assign(adjusted.cover, { hookOffsetY: -0.02, placeOffsetX: 0.01, hookSize: 165 });
  for (const material of ["none", "tape", "rectangle"]) {
    adjusted.place.material = material;
    const file = write("adjustments.json", adjusted), output = path.join(root, "adjusted-" + material + ".png");
    call(["preview", file, output, "--time", 0.2]);
    const manifest = manifestOf(output);
    assert.deepEqual([manifest.requested.place_offset_x, manifest.requested.place_offset_y, manifest.requested.offset_y], [0.02, 0.02, 0]);
    assert.ok(manifest.groups.some((group: any) => group.name === "body-captions"));
    if (material === "tape") {
      const previewPlacement = manifest.groups;
      const exported = path.join(root, "adjusted-export.mp4");
      call(["render", file, exported]);
      assert.deepEqual(manifestOf(exported).groups, previewPlacement);
    }
  }
  for (const template of ["rosy-auto", "rosy-large"]) {
    adjusted.cover.template = template;
    const output = path.join(root, "adjusted-" + template + ".png");
    call(["cover", write("adjustments.json", adjusted), output]);
    const manifest = manifestOf(output);
    assert.deepEqual([manifest.hook_size_at_2160, manifest.alignment, manifest.requested.hook_offset_y, manifest.requested.place_offset_x, manifest.requested.place_offset_y],
      [165, "left", -0.02, 0.01, 0]);
  }
});

test("preview respects caption cues and the description interval", async () => {
  const [early, boundary, late] = ["early.png", "boundary.png", "late.png"].map((name) => path.join(root, name));
  for (const [output, time] of [[early, 0.2], [boundary, 0.5], [late, 1.1]] as const)
    assert.equal(JSON.parse(call(["preview", requestFile, output, "--time", time]).stdout).outputPath, output);
  const guide = manifestOf(early).groups.find((group: any) => group.name === "place-guide");
  const pin = guide.elements.find((element: any) => element.name === "pin").bbox;
  const description = guide.elements.find((element: any) => element.name === "description").bbox;
  assert.equal(await differs(early, late, pin), false);
  const allBlack = { darkest: 0, brightest: 0 };
  assert.ok((await rgbChannelRange(early, description)).brightest > 100);
  assert.deepEqual(await rgbChannelRange(late, description), allBlack);
  const captions = [0, 700, 720, 1000];
  assert.equal(await differs(early, boundary, captions), true);
  assert.deepEqual(await rgbChannelRange(late, captions), allBlack);
});

test("real render reports progress, keeps audio, and the cover is written with its manifest", async () => {
  const video = path.join(root, "rendered.mp4"), cover = path.join(root, "cover.png");
  const events = call(["render", requestFile, video]).stdout.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(events[events.length - 1].type, "result");
  assert.ok(events.some((event) => event.type === "progress" && event.percent === 100));
  assert.equal(JSON.parse(call(["probe", video]).stdout).hasAudio, true);
  call(["cover", requestFile, cover]);
  const manifest = manifestOf(cover);
  assert.deepEqual([manifest.template, manifest.alignment], ["rosy-auto", "left"]);
  assert.deepEqual((await Img.open(cover)).size, [720, 1280]);
});

test("preview uses the requested source frame", async () => {
  const colors = lavfi(path.join(root, "two-colors.mp4"), "-f", "lavfi", "-i", "color=red:s=720x1280:r=10:d=0.6", "-f", "lavfi", "-i",
    "color=blue:s=720x1280:r=10:d=0.6", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", "-pix_fmt", "yuv420p");
  const file = write("two-colors.json", { ...request(), sourcePath: colors });
  const pixels: number[][] = [];
  for (const [index, time] of [0.1, 0.8].entries()) {
    const preview = path.join(root, "frame-" + index + ".png");
    call(["preview", file, preview, "--time", time]);
    pixels.push(await pixel(preview, 5, 5));
  }
  assert.ok(pixels[0][0] > 200 && pixels[0][2] < 50 && pixels[1][2] > 200 && pixels[1][0] < 50);
});

test("invalid times, overlapping captions and source overwrite are rejected", () => {
  call(["preview", requestFile, path.join(root, "bad.png"), "--time", 2], false);
  const before = sha(source);
  call(["render", requestFile, source], false);
  assert.equal(sha(source), before);
  const overlapping = request();
  overlapping.captions.items[1].start = 0.4;
  call(["render", write("invalid.json", overlapping), path.join(root, "bad.mp4")], false);
});

test("cover signature reaches pixels and manifest; invalid signatures are refused", async () => {
  const outputs: string[] = [];
  for (const [index, signature] of ["@your_account 🌹", "@example 🌹", "@example"].entries()) {
    const output = path.join(root, "signature-" + index + ".png");
    call(["cover", write("signature.json", { ...request(), coverSignature: signature }), output]);
    assert.equal(manifestOf(output).signature.text, signature);
    outputs.push(output);
  }
  assert.equal(await differs(outputs[0], outputs[1]), true);
  assert.equal(await differs(outputs[1], outputs[2]), true);
  call(["cover", write("signature.json", { ...request(), coverSignature: "invalid\nvalue" }), path.join(root, "invalid-signature.png")], false);
});

test("signed follow card keeps custom settings and refuses text outside the safe area", async () => {
  const follow = request();
  follow.place.name = "";
  Object.assign(follow.cover, { template: "rosy-follow", hook: "여행 전에 알아둘 정보를\n더 보고 싶다면", followCta: "팔로우해 주세요!",
    followSignature: "@travel_notes 🌹", followDarkness: 0.4 });
  const output = path.join(root, "follow.png");
  call(["cover", write("follow.json", follow), output]);
  assert.deepEqual((await Img.open(output)).size, [1080, 1920]);
  const manifest = manifestOf(output);
  assert.deepEqual([manifest.template, manifest.placeGuide, manifest.sourceTime, manifest.signature.text, manifest.layers.at(-1).text, manifest.followDarkness],
    ["rosy-follow", false, 0.2, "@travel_notes 🌹", "팔로우해 주세요!", 0.4]);
  follow.cover.followSignature = "@another_account";
  const second = path.join(root, "follow-other.png");
  call(["cover", write("follow.json", follow), second]);
  assert.equal(await differs(output, second), true);
  follow.cover.hookOffsetY = 0.9;
  const invalid = path.join(root, "follow-invalid.png");
  call(["cover", write("follow.json", follow), invalid], false);
  assert.equal(existsSync(invalid), false);
});

test("separate cover original, crop, adjustment and baseline", async () => {
  const short = lavfi(path.join(root, "short.mp4"), "-f", "lavfi", "-i", "color=black:s=720x1280:r=10:d=1", "-f", "lavfi", "-i",
    "sine=frequency=440:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest");
  const colors = lavfi(path.join(root, "colors.mp4"), "-f", "lavfi", "-i", "color=red:s=1080x1920:r=10:d=0.6", "-f", "lavfi", "-i",
    "color=blue:s=1080x1920:r=10:d=0.6", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", "-pix_fmt", "yuv420p");
  const gray = lavfi(path.join(root, "gray.mp4"), "-f", "lavfi", "-i", "color=gray:s=1080x1920:r=10:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p");
  const still = lavfi(path.join(root, "still.png"), "-f", "lavfi", "-i", "color=orange:s=800x1200", "-frames:v", "1");
  const blueHalfOfColors = 0.8;
  const config = (name: string, changes: Record<string, any> = {}) => {
    const value = request(), { cover = {}, ...rest } = changes;
    Object.assign(value, { sourcePath: short, coverSignature: "@your_account" }, rest);
    value.place.showDuring = "";
    value.captions.items = [];
    Object.assign(value.cover, { time: blueHalfOfColors }, cover);
    return write(name, value);
  };
  const before = sha(short), separate = path.join(root, "separate.png");
  call(["cover", config("separate.json", { coverSourcePath: colors }), separate]);
  const [red, , blue] = await pixel(separate);
  assert.ok(red < 60 && blue > 160);
  assert.equal(sha(short), before);
  let manifest = manifestOf(separate);
  assert.deepEqual([manifest.cover_source.kind, manifest.cover_source.time, manifest.cover_source.separate, manifest.source, manifest.source_time],
    ["video", blueHalfOfColors, true, realpathSync(colors), blueHalfOfColors]);
  const centreHalf = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  const stillConfig = config("still.json", { coverSourcePath: still, cover: { crop: centreHalf } });
  const [croppedPreview, croppedFinal] = [path.join(root, "still-preview.png"), path.join(root, "still-final.png")];
  call(["cover", stillConfig, croppedPreview]);
  call(["cover", stillConfig, croppedFinal]);
  assert.deepEqual(readFileSync(croppedPreview), readFileSync(croppedFinal));
  assert.deepEqual((await Img.open(croppedFinal)).size, [400, 600]);
  const orange = await pixel(croppedFinal);
  assert.ok(orange[0] > 200 && orange[1] > 90 && orange[2] < 60);
  manifest = manifestOf(croppedFinal);
  assert.deepEqual([manifest.cover_source.kind, manifest.cover_source.time, manifest.cover_crop, manifest.size, manifest.output_size],
    ["image", null, centreHalf, [400, 600], [400, 600]]);
  const [darkened, plain] = [path.join(root, "adjust.png"), path.join(root, "plain.png")];
  call(["cover", config("gray.json", { coverSourcePath: gray, cover: { adjust: { brightness: -40, contrast: 0, saturation: 0 } } }), darkened]);
  call(["cover", config("gray-plain.json", { coverSourcePath: gray }), plain]);
  const [darkenedBackground] = await pixel(darkened), [plainBackground] = await pixel(plain);
  assert.ok(darkenedBackground < 100 && plainBackground > 110);
  const hookText = [0, 1150, 1080, 1500], white = 255;
  assert.equal((await rgbChannelRange(darkened, hookText)).brightest, white);
  assert.equal((await rgbChannelRange(plain, hookText)).brightest, white);
  manifest = manifestOf(darkened);
  assert.deepEqual([manifest.adjust_applied, manifest.cover_adjust.percent.brightness, manifest.cover_adjust.factor.brightness], [true, -40, 0.6]);
  const baseline = path.join(root, "baseline-preview.png");
  call(["cover", config("baseline.json", { coverSourcePath: gray, coverBaseline: true,
    cover: { crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, adjust: { brightness: 40, contrast: 20, saturation: 100 } } }), baseline]);
  assert.deepEqual((await Img.open(baseline)).size, [864, 1536]);
  manifest = manifestOf(baseline);
  assert.deepEqual([manifest.adjust_applied, manifest.cover_crop.width, manifest.cover_source.kind], [false, 0.8, "video"]);
  for (const [name, changes] of [
    ["crop-spill", { cover: { crop: { x: 0.5, y: 0, width: 0.6, height: 1 } } }],
    ["crop-small", { cover: { crop: { x: 0, y: 0, width: 0.05, height: 1 } } }],
    ["adjust-range", { cover: { adjust: { brightness: 60, contrast: 0, saturation: 0 } } }],
    ["bad-source", { coverSourcePath: path.join(root, "missing.mp4") }],
  ] as const) call(["cover", config(name + ".json", changes), path.join(root, name + ".png")], false);
  const originalHash = sha(still), outputOverOriginal = still;
  call(["cover", config("overwrite.json", { coverSourcePath: still }), outputOverOriginal], false);
  assert.equal(sha(still), originalHash);
  const probed = JSON.parse(call(["probe", still]).stdout);
  assert.deepEqual([probed.width, probed.height, probed.duration, probed.hasAudio], [800, 1200, null, false]);
});

test("card templates keep one size, spacing and tracking per role and refuse custom styling", async () => {
  const layers = async (content: object) => (await renderTemplate(content)).layout;
  let layout = await layers({ templateId: "body", text: "첫 번째 문장이에요.\n두 번째 문장이에요.\n세 번째 문장이에요." });
  assert.deepEqual([...new Set(layout.map((l) => l.size))], [78]);
  assert.deepEqual([...new Set(layout.map((l) => l.tracking))], [0]);
  assert.deepEqual(layout.slice(1).map((l, i) => l.y - layout[i].y), [117, 117]);
  for (const extra of [{ fontSize: 50 }, { lineSizes: [30, 40] }, { x: 100 }, { tracking: 5 }])
    await assert.rejects(renderTemplate({ templateId: "body", text: "문장", ...extra }));
  await assert.rejects(renderTemplate({ templateId: "body", text: "긴문장".repeat(50) }));
  layout = await layers({ templateId: "summary", text: "11월 1일 발권분부터\n유류할증료가\n올라요." });
  assert.deepEqual([...new Set(layout.map((l) => l.size))], [98]);
  const comparison = await renderTemplate({ templateId: "comparison", text: "가격 비교", table: { columns: ["항목", "이전", "이후"], rows: [["항목 A", "10", "20"], ["항목 B", "20", "30"]] } });
  assert.deepEqual(comparison.image.size, [1080, 1920]);
  assert.deepEqual([...new Set(comparison.layout.slice(4).filter((l) => "size" in l).map((l) => l.size))], [46]);
  const follow = await renderTemplate({ templateId: "follow", text: "다음 정보도\n보고 싶다면", signature: "@sample 🌹" });
  assert.deepEqual([...new Set(follow.layout.map((l) => l.size))], [78]);
  for (const template of ["hook", "body", "summary", "follow"]) {
    layout = await layers({ templateId: template, text: "가나다 테스트\nABC gjpq" });
    assert.equal(layout[1].y - layout[0].y, Math.round(layout[0].size * 1.5));
  }
  for (const count of [1, 5, 10]) {
    layout = await layers({ templateId: "comparison", text: "가격 비교", notes: "한국 출발 편도 기준",
      table: { columns: ["항공사", "10월", "11월"], rows: Array.from({ length: count }, () => ["예시", "10", "20"]) } });
    const table = layout.find((l) => l.role === "table"), last = layout[layout.length - 1];
    assert.equal(table.top - (layout[0].y + layout[0].height), 40);
    assert.equal(last.y - table.bottom, 32);
    assert.ok(last.y + last.height < 1780);
  }
  for (const text of ["한 줄", "첫 줄\n두 번째 줄\n마지막 줄"]) {
    layout = await layers({ templateId: "body", text, notes: "작은 설명" });
    assert.equal(layout.at(-1).y - layout.at(-2).y - layout.at(-2).height, 32);
  }
});

test("face mosaic writes a new image, previews the reviewed regions and follows EXIF orientation", async () => {
  const gradient = (width: number, height: number) => {
    const canvas = createCanvas(width, height), ctx = canvas.getContext("2d"), pixels = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      pixels.data.set([x * 4, y * 6, (x * 11 + y * 7) % 256, 255], (y * width + x) * 4);
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  };
  const png = path.join(root, "mosaic-source.png");
  writeFileSync(png, gradient(40, 40).toBuffer("image/png"));
  const original = sha(png), region = { sourcePath: png, blockSize: 8, regions: [{ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }] };
  const [preview, output] = [path.join(root, "mosaic-preview.png"), path.join(root, "mosaic-output.png")];
  await renderMosaic(region, preview, true);
  await renderMosaic(region, output);
  assert.equal(sha(png), original);
  assert.deepEqual(await pixel(output, 0, 0), await pixel(png, 0, 0));
  assert.notDeepEqual(await pixel(output, 12, 12), await pixel(png, 12, 12));
  assert.deepEqual(await pixel(preview, 10, 10), [255, 0, 0]);
  await assert.rejects(renderMosaic(region, output));
  await assert.rejects(renderMosaic({ ...region, regions: [{ ...region.regions[0], width: 2 }] }, path.join(root, "mosaic-invalid.png")));
  const [storedWidth, storedHeight] = [60, 40], displayedSize = [storedHeight, storedWidth];
  const jpeg = gradient(storedWidth, storedHeight).toBuffer("image/jpeg", 100);
  const exifRotate90Clockwise = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1")]);
  const header = Buffer.alloc(4);
  header.writeUInt16BE(0xffe1, 0);
  header.writeUInt16BE(exifRotate90Clockwise.length + 2, 2);
  const rotated = path.join(root, "rotated.jpg");
  writeFileSync(rotated, Buffer.concat([jpeg.subarray(0, 2), header, exifRotate90Clockwise, jpeg.subarray(2)]));
  const oriented = await Img.open(rotated);
  assert.deepEqual(oriented.size, displayedSize);
  const turned = path.join(root, "rotated-output.png");
  await renderMosaic({ sourcePath: rotated, blockSize: 8, regions: [{ x: 0, y: 0, width: 0.5, height: 0.5 }] }, turned);
  assert.deepEqual((await Img.open(turned)).size, displayedSize);
  assert.notDeepEqual(await pixel(turned, 5, 5), [...oriented.ctx.getImageData(5, 5, 1, 1).data.slice(0, 3)]);
  assert.deepEqual(await pixel(turned, 30, 45), [...oriented.ctx.getImageData(30, 45, 1, 1).data.slice(0, 3)]);
});
