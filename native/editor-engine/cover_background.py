"""표지 배경 준비: 별도 원본·시점·크롭·밝기/대비/채도 보정.

오버레이(훅·장소 핀·서명)는 이 모듈을 거치지 않는다. 그래서 글자 색과 배치는
보정 값과 무관하게 유지되고, 미리보기와 최종 PNG가 같은 함수를 쓴다. 원본
파일은 읽기만 하고, 적용 값과 출력 크기는 매니페스트에 함께 남긴다.
"""
import math
from pathlib import Path

from PIL import Image, ImageEnhance

from reels_editor.shared.media import STILL_IMAGE_SUFFIXES, extract_frame

ADJUST_FIELDS = ('brightness', 'contrast', 'saturation')
CROP_FIELDS = ('x', 'y', 'width', 'height')
CROP_MIN = .1
ADJUST_LIMITS = {'brightness': (-50, 50), 'contrast': (-50, 50), 'saturation': (-100, 100)}
# 밝기 → 대비 → 채도 순서로 적용한다. 매니페스트에 같은 이름으로 남긴다.
ADJUST_ORDER = ('brightness', 'contrast', 'saturation')


def is_still(path) -> bool:
    return Path(path).suffix.lower() in STILL_IMAGE_SUFFIXES


def bounded(value, name, minimum, maximum):
    if (isinstance(value, bool) or not isinstance(value, (int, float))
            or not math.isfinite(value) or not minimum <= value <= maximum):
        raise ValueError(f'{name}: {minimum}~{maximum} 범위로 입력해주세요.')
    return float(value)


def source(request):
    """Return (path, still) of the cover background original.

    `coverSourcePath` wins when the project selected a separate original; without
    it the editing source keeps the old single-source behaviour.
    """
    value = request.get('coverSourcePath') or request.get('sourcePath')
    if not isinstance(value, str) or not value or '\0' in value:
        raise ValueError('표지 원본 경로를 확인해주세요.')
    path = Path(value).expanduser()
    if not path.is_file():
        raise ValueError('표지 원본 파일을 찾지 못했습니다.')
    return path, is_still(path)


def crop(value):
    if not isinstance(value, dict):
        raise ValueError('표지 크롭 값을 확인해주세요.')
    if any(key not in value for key in CROP_FIELDS):
        raise ValueError('표지 크롭 값은 x·y·width·height가 모두 필요합니다.')
    area = dict(
        x=bounded(value['x'], '크롭 x', 0, 1),
        y=bounded(value['y'], '크롭 y', 0, 1),
        width=bounded(value['width'], '크롭 너비', CROP_MIN, 1),
        height=bounded(value['height'], '크롭 높이', CROP_MIN, 1),
    )
    if area['x'] + area['width'] > 1 + 1e-6 or area['y'] + area['height'] > 1 + 1e-6:
        raise ValueError('표지 크롭은 원본 프레임 안에 들어와야 합니다.')
    return area


def adjust(value):
    if not isinstance(value, dict):
        raise ValueError('표지 색보정 값을 확인해주세요.')
    if any(key not in value for key in ADJUST_FIELDS):
        raise ValueError('표지 색보정 값은 밝기·대비·채도가 모두 필요합니다.')
    return {key: bounded(value[key], key, *ADJUST_LIMITS[key]) for key in ADJUST_FIELDS}


def crop_box(area, width, height):
    """Pixel box for a frame-ratio crop; always at least one pixel wide and tall."""
    left = min(width - 1, round(area['x'] * width))
    top = min(height - 1, round(area['y'] * height))
    right = max(left + 1, min(width, round((area['x'] + area['width']) * width)))
    bottom = max(top + 1, min(height, round((area['y'] + area['height']) * height)))
    return left, top, right, bottom


def apply_crop(image: Image.Image, area) -> Image.Image:
    if area is None:
        return image
    return image.crop(crop_box(area, *image.size))


def factors(values):
    """Percent delta → PIL enhancement factor; 0% keeps 1.0."""
    return {key: 1 + values[key] / 100 for key in ADJUST_ORDER}


def apply_adjust(image: Image.Image, values) -> Image.Image:
    """Brightness/contrast/saturation on the background only, alpha preserved."""
    if values is None:
        return image
    scale = factors(values)
    alpha = image.getchannel('A') if 'A' in image.getbands() else None
    result = image.convert('RGB')
    for key, enhancer in (('brightness', ImageEnhance.Brightness),
                          ('contrast', ImageEnhance.Contrast),
                          ('saturation', ImageEnhance.Color)):
        result = enhancer(result).enhance(scale[key])
    result = result.convert('RGBA')
    if alpha is not None:
        result.putalpha(alpha)
    return result


def background(request, *, baseline=False) -> Image.Image:
    """The cover background at `cover.time`, cropped, then corrected unless baseline."""
    cover = request['cover']
    path, still = source(request)
    at = 0 if still else cover.get('time', 0)
    image = extract_frame(path, at)
    value = cover.get('crop')
    image = apply_crop(image, crop(value) if value is not None else None)
    value = cover.get('adjust')
    values = adjust(value) if value is not None else None
    if baseline:
        return image
    return apply_adjust(image, values)


def record(request, *, baseline=False) -> dict:
    """Applied values for the style manifest: source, crop, adjustment, output."""
    path, still = source(request)
    cover = request['cover']
    value = cover.get('crop')
    value = crop(value) if value is not None else None
    adjustments = cover.get('adjust')
    adjustments = adjust(adjustments) if adjustments is not None else None
    return {
        'cover_source': {
            'path': str(path.resolve()),
            'kind': 'image' if still else 'video',
            'time': None if still else cover.get('time', 0),
            'separate': bool(request.get('coverSourcePath')),
        },
        'cover_crop': value,
        'cover_adjust': None if adjustments is None else {
            'percent': adjustments,
            'factor': factors(adjustments),
            'order': list(ADJUST_ORDER),
        },
        'adjust_applied': bool(adjustments) and not baseline,
    }
