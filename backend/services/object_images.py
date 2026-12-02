"""Обработка картинок библиотеки объектов (спека «Объект первым» §3.6 п. 2–4, 6–8).

Две чистые функции — без базы и хранилища, поэтому тестируются юнитом:

* `inspect_image` — п. 2–4: формат, предел пикселей и минимум по размерам заголовка. Полное
  декодирование НЕ запускается: файл с заголовком «8000 × 7000» отказывается до того, как
  Pillow выделит под него память.
* `prepare_image` — п. 6–7: полное декодирование, поворот по EXIF, белый фон под прозрачность,
  обложка и превью в WebP без метаданных. Между ними вызывающий проверяет повтор по `sha256`
  (п. 5), которому нужна база.

Отказ — `ImageRejected` с `status`, `code`, `message`; HTTP транслирует роутер.
"""
from __future__ import annotations

import io
import struct
from dataclasses import dataclass

from PIL import Image, ImageOps, UnidentifiedImageError

from config import Settings

#: Форматы, которые принимаем. MPO — JPEG с дополнительными кадрами (так сохраняют многие
#: телефоны): первый кадр — обычный JPEG, поэтому это тот же «JPG» для человека.
_ALLOWED_FORMATS = ("JPEG", "MPO", "PNG", "WEBP")
_OPEN_FORMATS = ["JPEG", "PNG", "WEBP"]

#: Ошибки Pillow на битых и усечённых данных: чтение заголовка и `load()`.
_BROKEN_IMAGE_ERRORS = (OSError, SyntaxError, ValueError, EOFError, struct.error, UnidentifiedImageError)

_ORIENTATION_TAG = 0x0112
#: Ориентации EXIF 5–8 меняют ширину и высоту местами.
_SWAPPING_ORIENTATIONS = frozenset({5, 6, 7, 8})

DEFAULT_TITLE = "Картинка"
TITLE_MAX_LENGTH = 200

_NOT_SUPPORTED = "Это не картинка JPG, PNG или WebP."


@dataclass(frozen=True)
class ImageLimits:
    max_pixels: int
    min_width: int
    min_height: int
    cover_max: int
    preview_max: int
    webp_quality: int

    @classmethod
    def from_settings(cls, s: Settings) -> ImageLimits:
        return cls(
            max_pixels=s.OBJECT_IMAGE_MAX_PIXELS,
            min_width=s.OBJECT_IMAGE_MIN_WIDTH,
            min_height=s.OBJECT_IMAGE_MIN_HEIGHT,
            cover_max=s.OBJECT_IMAGE_COVER_MAX,
            preview_max=s.OBJECT_IMAGE_PREVIEW_MAX,
            webp_quality=s.OBJECT_IMAGE_WEBP_QUALITY,
        )


class ImageRejected(Exception):
    """Картинка не принята: статус и код — для ответа, текст — для человека."""

    def __init__(self, status: int, code: str, message: str) -> None:
        self.status = status
        self.code = code
        self.message = message
        super().__init__(message)


@dataclass(frozen=True)
class ImageHeader:
    format: str
    width: int
    height: int
    #: Размеры с учётом ориентации EXIF — такими картинку увидит человек.
    display_width: int
    display_height: int


@dataclass(frozen=True)
class PreparedImage:
    cover: bytes
    preview: bytes
    #: Размеры обложки.
    width: int
    height: int


def _not_supported() -> ImageRejected:
    return ImageRejected(415, "image_not_supported", _NOT_SUPPORTED)


def _too_many_pixels(limits: ImageLimits) -> ImageRejected:
    return ImageRejected(
        413, "image_too_many_pixels", f"Картинка больше {limits.max_pixels // 1_000_000} мегапикселей."
    )


def _open(data: bytes, limits: ImageLimits) -> Image.Image:
    """Открывает только заголовок. Бомба декомпрессии Pillow — отказ.

    Фильтры предупреждений не трогаем (`catch_warnings` не потокобезопасен). Предупреждение Pillow
    начинается с 89 Мп, а свой предел (50 Мп) проверяется по заголовку раньше любого декодирования;
    `except` ниже нужен, когда предупреждение превращено в ошибку снаружи, и для ошибки выше 179 Мп.
    """
    if not data:
        raise _not_supported()
    try:
        return Image.open(io.BytesIO(data), formats=_OPEN_FORMATS)
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise _too_many_pixels(limits) from exc
    except _BROKEN_IMAGE_ERRORS as exc:
        raise _not_supported() from exc


def _orientation(img: Image.Image) -> int | None:
    """Ориентация EXIF без декодирования пикселей.

    `PngImageFile.getexif()` сам вызывает `load()`, когда `eXIf` не прочитан при открытии, —
    для PNG берём только то, что лежит в `info` после заголовка.
    """
    try:
        if img.format == "PNG":
            raw = img.info.get("exif")
            if not raw:
                return None
            exif = Image.Exif()
            exif.load(raw)
        else:
            exif = img.getexif()
        value = exif.get(_ORIENTATION_TAG)
    except _BROKEN_IMAGE_ERRORS:
        return None
    return value if isinstance(value, int) else None


def inspect_image(data: bytes, limits: ImageLimits) -> ImageHeader:
    """П. 2–4 §3.6 по заголовку; пиксели не декодируются."""
    img = _open(data, limits)
    try:
        if img.format not in _ALLOWED_FORMATS:
            raise _not_supported()
        width, height = img.size
        if width * height > limits.max_pixels:
            raise _too_many_pixels(limits)
        if _orientation(img) in _SWAPPING_ORIENTATIONS:
            display_width, display_height = height, width
        else:
            display_width, display_height = width, height
        header = ImageHeader(
            format="JPEG" if img.format == "MPO" else img.format,
            width=width,
            height=height,
            display_width=display_width,
            display_height=display_height,
        )
    finally:
        img.close()
    if display_width < limits.min_width or display_height < limits.min_height:
        raise ImageRejected(
            422,
            "image_too_small",
            f"Картинка меньше {limits.min_width} × {limits.min_height} px: на обложке будет нечётко.",
        )
    return header


def _flatten_on_white(img: Image.Image) -> Image.Image:
    """Режим с прозрачностью — на белый фон; всё остальное — в RGB."""
    # Режимы с альфой, а также цвет-ключ (`tRNS` у PNG L/RGB и палитры) — всё это прозрачность.
    has_alpha = img.mode in ("RGBA", "LA", "PA", "RGBa", "La") or "transparency" in img.info
    if not has_alpha:
        return img.convert("RGB")
    rgba = img.convert("RGBA")
    background = Image.new("RGB", rgba.size, (255, 255, 255))
    background.paste(rgba, mask=rgba.getchannel("A"))
    return background


def _fit(img: Image.Image, longest: int) -> Image.Image:
    """Уменьшает с сохранением пропорций так, чтобы длинная сторона не превышала `longest`; не увеличивает."""
    width, height = img.size
    scale = longest / max(width, height)
    if scale >= 1:
        return img.copy()
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    return img.resize(size, Image.Resampling.LANCZOS)


def _encode_webp(img: Image.Image, quality: int) -> bytes:
    buf = io.BytesIO()
    img.info = {}  # метаданные (EXIF, XMP, ICC) в файл не попадают
    img.save(buf, format="WEBP", quality=quality)
    return buf.getvalue()


def prepare_image(data: bytes, limits: ImageLimits) -> PreparedImage:
    """П. 6–7 §3.6: полное декодирование и две версии в WebP (у анимации — первый кадр)."""
    img = _open(data, limits)
    try:
        if img.width * img.height > limits.max_pixels:
            raise _too_many_pixels(limits)  # prepare не полагается на порядок вызова
        try:
            img.load()
        except Image.DecompressionBombError as exc:
            raise _too_many_pixels(limits) from exc
        except _BROKEN_IMAGE_ERRORS as exc:
            raise _not_supported() from exc
        try:
            upright = ImageOps.exif_transpose(img)
            flat = _flatten_on_white(upright)
        except _BROKEN_IMAGE_ERRORS as exc:
            raise _not_supported() from exc
    finally:
        img.close()
    cover = _fit(flat, limits.cover_max)
    preview = _fit(cover, limits.preview_max)
    return PreparedImage(
        cover=_encode_webp(cover, limits.webp_quality),
        preview=_encode_webp(preview, limits.webp_quality),
        width=cover.width,
        height=cover.height,
    )


def image_title(filename: str | None) -> str:
    """Название по имени файла: без каталога и расширения, не длиннее 200 символов, пустое — «Картинка»."""
    name = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    dot = name.rfind(".")
    if dot != -1:
        name = name[:dot]
    name = name.strip()[:TITLE_MAX_LENGTH].strip()
    return name or DEFAULT_TITLE
