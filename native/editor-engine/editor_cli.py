"""JSON adapter for the vendored renderer; no shell or original-checkout dependency."""
import argparse
import contextlib
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from PIL import Image, ImageOps

# The frozen executable owns its media tools. Host PATH is never consulted there.
if getattr(sys, 'frozen', False):
    runtime = Path(sys.executable).resolve().parent
    os.environ['PATH'] = str(runtime / 'bin') + ':/usr/bin:/bin'

from reels_editor.features.video_overlay import run as video_main
from reels_editor.features.thumbnail import run as thumbnail_main
from reels_editor.shared.media import probe_video, run_ffmpeg_progress, STILL_IMAGE_SUFFIXES
from reels_editor.shared.hardware import videotoolbox_args
import cover_background
from follow_cover import render_follow_cover
from card_templates import render_batch
from face_mosaic import render_mosaic


def emit(value):
    print(json.dumps(value, ensure_ascii=False, allow_nan=False), file=sys.__stdout__, flush=True)


def probe(source):
    """Video metadata, or still-image dimensions for a cover original."""
    if source.suffix.lower() in STILL_IMAGE_SUFFIXES:
        with Image.open(source) as image:
            width, height = ImageOps.exif_transpose(image).size
        return dict(duration=None, width=width, height=height, hdr=False, hasAudio=False,
                    colorTransfer=None, pixelFormat=None, colorPrimaries=None, colorSpace=None)
    stream, (width, height), duration = probe_video(source)
    if duration is None or not math.isfinite(duration) or duration <= 0:
        raise ValueError('A finite-duration video is required')
    audio = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'json', str(source)]))
    return dict(duration=duration, width=width, height=height,
                hdr=stream.get('color_transfer') in ('arib-std-b67', 'smpte2084'),
                hasAudio=bool(audio.get('streams')), colorTransfer=stream.get('color_transfer'),
                pixelFormat=stream.get('pix_fmt'), colorPrimaries=stream.get('color_primaries'),
                colorSpace=stream.get('color_space'))


def source_path(value):
    if not isinstance(value, str) or not value or '\0' in value:
        raise ValueError('sourcePath must name a video file')
    source = Path(value).expanduser().resolve(strict=True)
    if not source.is_file():
        raise ValueError('Source must be a regular file')
    return source


def output_path(value, *sources):
    output = Path(value).expanduser().resolve()
    for source in sources:
        if source is not None and output == source:
            raise ValueError('Output must not overwrite the source')
    if not output.parent.is_dir():
        raise ValueError('Output directory does not exist')
    return output


def number(value, name, minimum=0, maximum=1):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f'{name} must be between {minimum} and {maximum}')
    return str(value)


def offset_arguments(settings, mapping):
    args = []
    for key, flag in mapping:
        if key in settings:
            args += [flag, number(settings[key], key, -1, 1)]
    return args


def video_arguments(request, output, temporary):
    place = request['place']
    if not isinstance(place['name'], str) or not place['name'].strip():
        raise ValueError('A place name is required')
    material = place['material']
    if material not in ('none', 'tape', 'rectangle'):
        raise ValueError('Unsupported description material')
    banner = material != 'none'
    args = [str(source_path(request['sourcePath'])), place['name'], '-o', str(output),
            '--template', 'shimbashi-pin-banner' if banner else 'shimbashi-pin-only',
            '--size', number(place['size'], 'place.size', .001, .2)]
    if not isinstance(place['useDefaultPosition'], bool):
        raise ValueError('place.useDefaultPosition must be a boolean')
    if not place['useDefaultPosition']:
        args += ['--place-x', number(place['x'], 'place.x'), '--place-y', number(place['y'], 'place.y')]
    args += offset_arguments(place, [('offsetX', '--place-offset-x'), ('offsetY', '--place-offset-y')])
    if banner:
        description = place['description']
        if not isinstance(description, str) or not description.strip():
            raise ValueError('A tape or rectangle requires a one-line description')
        args += ['--description', description, '--banner-material', material]
    show_during = place.get('showDuring', '')
    if not isinstance(place['persistent'], bool):
        raise ValueError('place.persistent must be a boolean')
    if show_during and (banner or not place['persistent']):
        args += ['--show-during', show_during]
        if banner and place['persistent']:
            args += ['--persistent-pin']
    captions = request['captions']
    if not isinstance(captions['items'], list):
        raise ValueError('captions.items must be a list')
    if captions['items']:
        config = {'font_size_ratio': captions['fontSizeRatio'], 'y': captions['y'],
                  'captions': [{key: item[key] for key in ('start', 'end', 'text')} for item in captions['items']]}
        path = temporary / 'captions.json'
        path.write_text(json.dumps(config, ensure_ascii=False, allow_nan=False), encoding='utf8')
        args += ['--captions', str(path)]
    return args


def cover_arguments(request, output, background=None):
    cover = request['cover']
    if cover['template'] not in ('rosy-auto', 'rosy-large'):
        raise ValueError('Unsupported cover template')
    hook = cover['hook']
    if not isinstance(hook, str):
        raise ValueError('cover.hook must be text')
    # A prepared background PNG keeps crop/adjustment out of the vendored renderer.
    frame = str(background) if background is not None else str(source_path(request['sourcePath']))
    args = [frame, str(output), '--place', request['place']['name'],
            '--hook', hook.replace('\n', '|'), '--template', cover['template'],
            '--t', number(cover['time'], 'cover.time', 0, 86400)]
    if 'coverSignature' in request:
        args += ['--signature', request['coverSignature']]
    if not isinstance(cover['useDefaultPosition'], bool):
        raise ValueError('cover.useDefaultPosition must be a boolean')
    if not cover['useDefaultPosition']:
        args += ['--x', number(cover['x'], 'cover.x'), '--y', number(cover['y'], 'cover.y'),
                 '--place-x', number(cover['placeX'], 'cover.placeX'), '--place-y', number(cover['placeY'], 'cover.placeY')]
    args += offset_arguments(cover, [('hookOffsetX', '--hook-offset-x'), ('hookOffsetY', '--hook-offset-y'),
                                     ('placeOffsetX', '--place-offset-x'), ('placeOffsetY', '--place-offset-y')])
    if cover.get('hookSize') is not None:
        size = cover['hookSize']
        if isinstance(size, bool) or not isinstance(size, int):
            raise ValueError('cover.hookSize must be an integer')
        args += ['--hook-size', number(size, 'cover.hookSize', 1, 185)]
    return args


def cover_source_path(request):
    """Resolve the optional separate cover original; the editing source is untouched."""
    value = request.get('coverSourcePath')
    if value is None:
        return None
    path = source_path(value)
    if path.suffix.lower() not in STILL_IMAGE_SUFFIXES and path.suffix.lower() not in ('.mov', '.mp4', '.m4v'):
        raise ValueError('표지 원본은 MOV·MP4 영상이나 PNG·JPG·WebP 이미지여야 합니다.')
    return path


def patch_cover_manifest(request, path, size, baseline=False):
    """Restore real source provenance and record the applied cover values."""
    try:
        manifest = json.loads(Path(path).read_text(encoding='utf8'))
    except (OSError, ValueError):
        return
    applied = cover_background.record(request, baseline=baseline)
    manifest.update(applied)
    manifest['source'] = applied['cover_source']['path']
    manifest['source_kind'] = applied['cover_source']['kind']
    manifest['source_time'] = applied['cover_source']['time']
    manifest['size'] = list(size)
    manifest['output_size'] = list(size)
    Path(path).write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf8')


PROXY_MAX_DIMENSION = 1080
PROXY_AUDIO = ['-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart']
# ffprobe display-matrix rotation -> transpose_vt direction matching FFmpeg's CPU autorotate.
GPU_ROTATION = {90: 'transpose_vt=dir=cclock', 180: 'transpose_vt=dir=reversal', 270: 'transpose_vt=dir=clock'}


def proxy_size(width, height, limit=PROXY_MAX_DIMENSION):
    """Same result as scale=limit:limit:force_original_aspect_ratio=decrease:force_divisible_by=2."""
    if width >= height:
        out_w, out_h = limit, (height * limit + width // 2) // width
    else:
        out_w, out_h = (width * limit + height // 2) // height, limit
    return max(2, out_w // 2 * 2), max(2, out_h // 2 * 2)


def display_rotation(stream):
    """Return (rotation in degrees modulo 360, mirrored) from ffprobe stream metadata."""
    for item in stream.get('side_data_list', []):
        if 'rotation' not in item:
            continue
        values = [int(value) for line in str(item.get('displaymatrix', '')).splitlines() if ':' in line
                  for value in line.split(':', 1)[1].split()]
        mirrored = len(values) >= 5 and values[0] * values[4] - values[1] * values[3] < 0
        return round(float(item['rotation'])) % 360, mirrored
    return round(float(stream.get('tags', {}).get('rotate', 0))) % 360, False


def gpu_proxy_command(source, output, info, stream):
    """VideoToolbox decode -> transpose_vt/scale_vt -> h264_videotoolbox, all on GPU frames.

    Frames stay videotoolbox_vld from decoder to encoder. A software -pix_fmt or an output
    -colorspace option would make FFmpeg insert a CPU scaler that rejects hardware frames,
    so scale_vt itself performs the HDR -> BT.709 conversion and tags the frames.
    Returns (command, expected display size), or None when the source cannot use this route.
    """
    rotation, mirrored = display_rotation(stream)
    if mirrored or (rotation and rotation not in GPU_ROTATION):
        return None
    width, height = proxy_size(info['width'], info['height'])
    scale = f'scale_vt=w={width}:h={height}'
    if info['hdr']:
        scale += ':color_matrix=bt709:color_primaries=bt709:color_transfer=bt709'
    filters = [GPU_ROTATION[rotation], scale] if rotation else [scale]
    command = ['ffmpeg', '-y', '-v', 'error', '-hwaccel', 'videotoolbox', '-hwaccel_output_format', 'videotoolbox_vld',
               '-noautorotate', '-i', str(source), '-map', '0:v:0', '-map', '0:a:0?', '-vf', ','.join(filters),
               '-c:v', 'h264_videotoolbox', '-allow_sw', '0', '-profile:v', 'high', '-b:v', '6M',
               *PROXY_AUDIO, str(output)]
    return command, (width, height)


def cpu_proxy_command(source, output, info):
    filters = []
    if info['hdr']:
        filters += ['zscale=t=linear:npl=100', 'format=gbrpf32le', 'tonemap=tonemap=hable:desat=0',
                    'zscale=p=bt709:t=bt709:m=bt709:r=tv']
    filters += [f'scale={PROXY_MAX_DIMENSION}:{PROXY_MAX_DIMENSION}:force_original_aspect_ratio=decrease:force_divisible_by=2',
                'format=yuv420p']
    command = ['ffmpeg', '-y', '-v', 'error', '-i', str(source), '-map', '0:v:0', '-map', '0:a:0?',
               '-vf', ','.join(filters), *videotoolbox_args(), '-b:v', '6M', *PROXY_AUDIO]
    if info['hdr']:
        command += ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']
    return [*command, str(output)]


def gpu_proxy(source, output, info, stream):
    """Run the VideoToolbox route. Return None on success, otherwise the reason to fall back."""
    planned = gpu_proxy_command(source, output, info, stream)
    if planned is None:
        return 'mirrored or non-right-angle display matrix'
    command, expected = planned
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0:
        lines = completed.stderr.strip().splitlines()
        return lines[-1] if lines else f'ffmpeg exited with {completed.returncode}'
    try:
        result, size, _ = probe_video(output)
    except (subprocess.CalledProcessError, ValueError, KeyError, IndexError) as error:
        return f'unreadable output ({error})'
    if size != expected or (info['hdr'] and result.get('color_transfer') != 'bt709'):
        return f'unexpected output {size[0]}x{size[1]} transfer={result.get("color_transfer")}'
    return None


def proxy(source, output):
    """Playback proxy: GPU (VideoToolbox) decode/scale/colour first, CPU decode/zscale fallback.

    Both routes encode with h264_videotoolbox -allow_sw 0; `accel` names the decode/filter route.
    """
    info = probe(source)
    stream, _, _ = probe_video(source)
    reason = gpu_proxy(source, output, info, stream)
    if reason is None:
        return {'outputPath': str(output), 'hdrToSDR': info['hdr'], 'accel': 'videotoolbox'}
    print(f'Editor notice: GPU proxy unavailable ({reason}); using CPU decode and filters.', file=sys.stderr)
    output.unlink(missing_ok=True)
    subprocess.run(cpu_proxy_command(source, output, info), check=True)
    return {'outputPath': str(output), 'hdrToSDR': info['hdr'], 'accel': 'cpu'}


def main(argv=None):
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='action', required=True)
    p = sub.add_parser('face-mosaic'); p.add_argument('request'); p.add_argument('output'); p.add_argument('--preview', action='store_true')
    p = sub.add_parser('card-frames'); p.add_argument('request'); p.add_argument('output')
    sub.add_parser('probe').add_argument('source')
    p = sub.add_parser('proxy'); p.add_argument('source'); p.add_argument('output')
    for action in ('preview', 'cover', 'render'):
        p = sub.add_parser(action); p.add_argument('request'); p.add_argument('output')
        if action == 'preview': p.add_argument('--time', type=float, required=True)
    args = parser.parse_args(argv)
    if args.action == 'face-mosaic':
        emit(render_mosaic(json.loads(Path(args.request).read_text(encoding='utf8')), args.output, args.preview)); return
    if args.action == 'card-frames':
        emit(render_batch(json.loads(Path(args.request).read_text(encoding='utf8')), args.output)); return
    if args.action == 'probe':
        emit(probe(source_path(args.source))); return
    if args.action == 'proxy':
        source = source_path(args.source)
        emit(proxy(source, output_path(args.output, source))); return
    request = json.loads(Path(args.request).read_text(encoding='utf8'))
    source = source_path(request['sourcePath'])
    cover_source = cover_source_path(request)
    output = output_path(args.output, source, cover_source)
    manifest = output.with_suffix('.style.json')
    baseline = bool(request.get('coverBaseline'))
    captured = io.StringIO()
    with tempfile.TemporaryDirectory(prefix='reels-editor-') as directory, contextlib.redirect_stdout(captured):
        if args.action == 'cover':
            if request['cover']['template'] == 'rosy-follow':
                render_follow_cover(request, output, baseline=baseline)
            else:
                background = cover_background.background(request, baseline=baseline)
                prepared = Path(directory) / 'cover-background.png'
                background.convert('RGBA').save(prepared)
                thumbnail_main(cover_arguments(request, output, prepared))
                patch_cover_manifest(request, manifest, background.size, baseline=baseline)
        else:
            arguments = video_arguments(request, output, Path(directory))
            if args.action == 'preview':
                # The legacy preview guard requires a separate logical render output.
                arguments[arguments.index('-o') + 1] = str(Path(directory) / 'unused.mp4')
                arguments += ['--dry-run', '--preview', str(output), '--preview-time', str(args.time)]
                video_main(arguments)
                manifest.write_text(captured.getvalue(), encoding='utf8')
            else:
                video_main(arguments, progress_callback=lambda percent, seconds: emit(
                    {'type': 'progress', 'percent': percent, 'outTimeSeconds': seconds}))
    result = {'outputPath': str(output), 'manifestPath': str(manifest)}
    if args.action == 'render': result['type'] = 'result'
    emit(result)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, subprocess.CalledProcessError) as error:
        message = str(error)
        if 'scripts/setup_reels_fonts.py' in message:
            message = '기존 일본어 명조체가 없습니다. macOS의 Toppan Bunkyu Midashi Mincho ExtraBold 서체를 설치한 뒤 다시 시도해주세요. 다른 글꼴로 바꾸지 않았어요.'
        print(f'Editor error: {message}', file=sys.stderr)
        raise SystemExit(1)
