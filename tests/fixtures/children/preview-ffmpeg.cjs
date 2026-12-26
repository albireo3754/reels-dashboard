const args = process.argv;
const filters = args[args.indexOf("-vf") + 1];
const gpu = args.includes("h264_videotoolbox");
const keepsAudioAt30fps = args.includes("0:a:0?") && filters.includes("fps=30");
const gpuRotatesAndScales = filters.includes("transpose_vt=dir=clock,scale_vt=w=1080:h=1920:color_matrix=bt709");
const cpuTonemaps = args.includes("libx264") && filters.includes("tonemap=tonemap=hable");
if (!keepsAudioAt30fps || (gpu ? !gpuRotatesAndScales : !cpuTonemaps)) process.exit(1);
require("node:fs").writeFileSync(args.at(-1), gpu ? "gpu" : "cpu", { flag: "wx" });
