// The h264-540-v1 derivative: what the bridge's preview worker encodes and what `reels briefing-draft`
// uploads. One definition, so a draft on the site looks like a preview of the same file. It stays plain
// JavaScript: the bridge forks the worker on Node without a TypeScript loader.
export const PREVIEW_PRESET = 'h264-540-v1';
/** Display size after rotation: portrait within 540x960, landscape within 960x540. */
export const PREVIEW_MAX_LONG = 960;
export const PREVIEW_MAX_SHORT = 540;
export const HDR_TRANSFERS = ['arib-std-b67', 'smpte2084'];

const scale = "scale=w='min(iw,if(gte(dar,1),960,540))':h='min(ih,if(gte(dar,1),540,960))'" +
  ':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1';
const hdrToSdr = [
  'zscale=t=linear:npl=100', 'format=gbrpf32le', 'tonemap=tonemap=hable:desat=0',
  'zscale=p=bt709:t=bt709:m=bt709:r=limited',
  'sidedata=mode=delete:type=MASTERING_DISPLAY_METADATA',
  'sidedata=mode=delete:type=CONTENT_LIGHT_LEVEL', 'sidedata=mode=delete:type=DYNAMIC_HDR_PLUS',
];

/** FFmpeg output options for the preset, without the output path. `hdr`: the source is HLG or PQ. */
export function previewOutputArgs(hdr) {
  const filters = [scale, ...(hdr ? hdrToSdr : []), 'format=yuv420p'];
  return [
    '-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1',
    '-vf', filters.join(','), ...(hdr ? ['-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-colorspace', 'bt709', '-color_range', 'tv'] : []),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '1500k', '-bufsize', '3000k',
    '-fpsmax', '30', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4',
  ];
}
