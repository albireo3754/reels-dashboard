import test from "node:test";
import assert from "node:assert/strict";
import { gifPlan } from "../../src/features/gif-convert";
import { encodeArgs, workSize } from "../../src/app/cli/work-copy-media";

const info = gifPlan.sourceInfo(
  { width: 3840, height: 2160, avg_frame_rate: "24/1" },
  8,
);
test("work-copy respects display orientation, FHD limits and the no-upscale rule", () => {
  assert.deepEqual(workSize(info, false), { width: 1920, height: 1080 });
  assert.deepEqual(workSize({ ...info, rotation: 270 }, false), {
    width: 1080,
    height: 1920,
  });
  assert.deepEqual(workSize({ ...info, width: 2160 }, false), {
    width: 1080,
    height: 1080,
  });
  assert.deepEqual(
    workSize({ ...info, width: 4032, height: 3024, rotation: 90 }, true),
    { width: 1440, height: 1920 },
  );
  const small = { ...info, width: 1280, height: 720 };
  assert.equal(workSize(small, true), null);
  assert.equal(workSize(small, false), null);
  assert.deepEqual(workSize({ ...small, fps: 60 }, false), {
    width: 1280,
    height: 720,
  });
  assert.deepEqual(workSize({ ...small, hdr: true }, false), {
    width: 1280,
    height: 720,
  });
});
test("work-copy keeps lower frame rates and avoids hardware-only options on CPU", () => {
  for (const route of ["cpu", "videotoolbox"] as const) {
    const args = encodeArgs(
      "a.mov",
      "b.mov",
      { info, photo: false },
      workSize(info, false)!,
      route,
    );
    assert.ok(!args.join(" ").includes("fps="));
    assert.ok(!args.join(" ").includes("tonemap"));
    assert.equal(args.includes("-hwaccel"), route === "videotoolbox");
    assert.ok(args.includes("0:a:0?"));
    assert.ok(args.includes("-n"));
    assert.ok(!args.includes("-y"));
  }
});
test("work-copy applies EXIF orientation through autorotation and drops metadata on photo resize", () => {
  const args = encodeArgs(
    "a.JPG",
    "b.JPG",
    { info, photo: true },
    workSize(info, true)!,
    "cpu",
  );
  assert.ok(!args.includes("-noautorotate"));
  assert.equal(args[args.indexOf("-map_metadata") + 1], "-1");
  assert.equal(args[args.indexOf("-frames:v") + 1], "1");
  assert.ok(!args.includes("-c:a"));
});
