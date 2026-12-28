const input = require("node:fs").readFileSync(process.argv.at(-1), "utf8");
const original = input === "synthetic source";
const video = {
  codec_type: "video",
  duration: "2",
  codec_name: original ? "hevc" : "h264",
  width: original ? 3840 : 1080,
  height: original ? 2160 : 1920,
  avg_frame_rate: original ? "60/1" : "30/1",
  color_transfer: original ? "arib-std-b67" : "bt709",
  color_space: "bt709",
  color_primaries: "bt709",
  side_data_list: original ? [{ rotation: -90 }] : [],
};
console.log(JSON.stringify({ streams: input === "gpu" ? [video] : [video, { codec_type: "audio" }] }));
