"""Обработка картинок библиотеки: `inspect_image`, `prepare_image`, `image_title`
(спека «Объект первым» §3.6 п. 2–4, 6–8, критерий 12). Картинки собираются Pillow в самом
тесте, файлов-образцов нет.
"""
from __future__ import annotations

import io
import struct
import warnings
import zlib

import pytest
from PIL import Image, ImageCms, ImageFile

from config import settings
from services.object_images import (
    ImageHeader,
    ImageLimits,
    ImageRejected,
    image_title,
    inspect_image,
    prepare_image,
)

LIMITS = ImageLimits.from_settings(settings)


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _encode(img: Image.Image, fmt: str, **kwargs) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format=fmt, **kwargs)
    return buf.getvalue()


def _jpeg(width: int, height: int, *, orientation: int | None = None, mode: str = "RGB") -> bytes:
    color = (0, 0, 0, 0) if mode == "CMYK" else (200, 120, 40)
    img = Image.new(mode, (width, height), color)
    kwargs = {}
    if orientation is not None:
        exif = Image.Exif()
        exif[0x0112] = orientation
        exif[0x010F] = "Тестовая камера"  # посторонняя метка: обязана исчезнуть
        kwargs["exif"] = exif
    return _encode(img, "JPEG", **kwargs)


def _png(width: int, height: int) -> bytes:
    return _encode(Image.new("RGB", (width, height), (30, 90, 160)), "PNG")


def _png_with_header_size(width: int, height: int) -> bytes:
    """Маленький PNG, у которого в IHDR записаны другие размеры (пикселей нет, CRC пересчитан)."""
    raw = bytearray(_png(10, 10))
    assert raw[12:16] == b"IHDR"
    raw[16:24] = struct.pack(">II", width, height)
    raw[29:33] = struct.pack(">I", zlib.crc32(bytes(raw[12:29])))
    return bytes(raw)


def _open(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    img.load()
    return img


@pytest.fixture
def load_calls(monkeypatch) -> list[int]:
    """Счётчик вызовов полного декодирования (`ImageFile.load`) за тест."""
    calls: list[int] = []
    original = ImageFile.ImageFile.load

    def counting(self, *args, **kwargs):
        calls.append(1)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(ImageFile.ImageFile, "load", counting)
    return calls


# ---------------------------------------------------------------------------
#  inspect_image: п. 2–4 §3.6
# ---------------------------------------------------------------------------

class TestInspectImage:
    @pytest.mark.parametrize(
        "data",
        [
            b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n" + b"0" * 400,
            b'<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"></svg>',
            b"",
            _encode(Image.new("RGB", (700, 400)), "GIF"),
        ],
        ids=["pdf-under-jpg-name", "svg", "empty", "gif"],
    )
    def test_not_a_supported_picture(self, data):
        with pytest.raises(ImageRejected) as err:
            inspect_image(data, LIMITS)
        assert (err.value.status, err.value.code) == (415, "image_not_supported")
        assert err.value.message == "Это не картинка JPG, PNG или WebP."

    def test_header_over_the_pixel_limit_is_refused_without_decoding(self, load_calls):
        data = _png_with_header_size(8000, 7000)
        with pytest.raises(ImageRejected) as err:
            inspect_image(data, LIMITS)
        assert (err.value.status, err.value.code) == (413, "image_too_many_pixels")
        assert err.value.message == "Картинка больше 50 мегапикселей."
        assert load_calls == []

    @pytest.mark.parametrize(
        ("width", "height"),
        [(10_000, 10_000), (20_000, 20_000)],
        ids=["pillow-bomb-warning-zone", "pillow-bomb-error-zone"],
    )
    @pytest.mark.parametrize("step", [inspect_image, prepare_image], ids=["inspect", "prepare"])
    def test_pillow_bomb_headers_are_the_same_refusal(self, load_calls, step, width, height):
        # Выше `Image.MAX_IMAGE_PIXELS` Pillow сам предупреждает, выше удвоенного — бросает
        # `DecompressionBombError` прямо в `Image.open`: оба случая — тот же отказ 413, не 500.
        assert width * height > Image.MAX_IMAGE_PIXELS
        with pytest.raises(ImageRejected) as err:
            step(_png_with_header_size(width, height), LIMITS)
        assert (err.value.status, err.value.code) == (413, "image_too_many_pixels")
        assert load_calls == []

    def test_pixels_exactly_at_the_limit_pass_the_pixel_check(self):
        side = int(LIMITS.max_pixels**0.5)
        # Пиксели в пределе, поэтому отказ мог бы быть только «мала» — её здесь нет.
        header = inspect_image(_png_with_header_size(side, side), LIMITS)
        assert (header.width, header.height) == (side, side)

    @pytest.mark.parametrize(
        ("width", "height", "ok"),
        [(600, 300, True), (599, 300, False), (600, 299, False), (500, 250, False)],
    )
    def test_minimum_size_is_inclusive(self, width, height, ok):
        data = _jpeg(width, height)
        if ok:
            header = inspect_image(data, LIMITS)
            assert isinstance(header, ImageHeader)
            assert (header.format, header.width, header.height) == ("JPEG", width, height)
            return
        with pytest.raises(ImageRejected) as err:
            inspect_image(data, LIMITS)
        assert (err.value.status, err.value.code) == (422, "image_too_small")
        assert err.value.message == "Картинка меньше 600 × 300 px: на обложке будет нечётко."

    def test_orientation_six_swaps_the_sides_before_the_minimum_check(self, load_calls):
        header = inspect_image(_jpeg(400, 800, orientation=6), LIMITS)
        assert (header.width, header.height) == (400, 800)
        assert (header.display_width, header.display_height) == (800, 400)
        assert load_calls == []

    def test_orientation_six_can_make_a_wide_picture_too_small(self):
        with pytest.raises(ImageRejected) as err:
            inspect_image(_jpeg(800, 400, orientation=6), LIMITS)
        assert err.value.code == "image_too_small"

    def test_png_and_webp_are_accepted_without_decoding(self, load_calls):
        png = inspect_image(_png(700, 400), LIMITS)
        webp = inspect_image(_encode(Image.new("RGB", (700, 400)), "WEBP"), LIMITS)
        assert (png.format, webp.format) == ("PNG", "WEBP")
        assert load_calls == []


# ---------------------------------------------------------------------------
#  prepare_image: п. 6–7 §3.6
# ---------------------------------------------------------------------------

class TestPrepareImage:
    def test_truncated_jpeg_is_not_supported(self):
        data = _jpeg(1200, 800)
        with pytest.raises(ImageRejected) as err:
            prepare_image(data[: len(data) // 2], LIMITS)
        assert (err.value.status, err.value.code) == (415, "image_not_supported")
        assert err.value.message == "Это не картинка JPG, PNG или WebP."

    def test_large_picture_is_reduced_to_cover_and_preview_in_webp(self):
        prepared = prepare_image(_jpeg(4000, 3000, orientation=1), LIMITS)
        cover, preview = _open(prepared.cover), _open(prepared.preview)
        assert cover.format == "WEBP" and preview.format == "WEBP"
        assert cover.size == (1600, 1200)
        assert preview.size == (800, 600)
        assert (prepared.width, prepared.height) == (1600, 1200)

    def test_metadata_is_dropped_from_both_versions(self):
        exif = Image.Exif()
        exif[0x0112] = 1
        exif[0x010F] = "Test camera"  # EXIF ASCII: кириллица превратилась бы в «?»
        xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><exif:GPSLatitude>55,45N</exif:GPSLatitude></x:xmpmeta>'
        icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        data = _encode(Image.new("RGB", (1200, 800), (200, 120, 40)), "JPEG", exif=exif, xmp=xmp, icc_profile=icc)
        source = Image.open(io.BytesIO(data))
        # Предусловие: на входе метаданные действительно есть, иначе проверка ниже пуста.
        assert source.getexif().get(0x010F) == "Test camera"
        assert source.info.get("xmp") and source.info.get("icc_profile")
        prepared = prepare_image(data, LIMITS)
        for blob in (prepared.cover, prepared.preview):
            out = Image.open(io.BytesIO(blob))
            assert len(out.getexif()) == 0
            assert not ({"exif", "xmp", "icc_profile"} & out.info.keys()), out.info.keys()
            assert b"EXIF" not in blob and b"XMP " not in blob and b"ICCP" not in blob
            assert b"GPSLatitude" not in blob

    def test_small_picture_is_not_enlarged(self):
        prepared = prepare_image(_jpeg(900, 600), LIMITS)
        assert _open(prepared.cover).size == (900, 600)
        assert _open(prepared.preview).size == (800, 533)
        assert (prepared.width, prepared.height) == (900, 600)

    def test_orientation_six_is_applied(self):
        prepared = prepare_image(_jpeg(400, 800, orientation=6), LIMITS)
        cover = _open(prepared.cover)
        assert cover.width > cover.height
        assert cover.size == (800, 400)
        assert (prepared.width, prepared.height) == (800, 400)

    @pytest.mark.parametrize("kind", ["rgba", "palette", "cmyk", "rgb-color-key", "gray-color-key"])
    def test_transparency_and_cmyk_become_white_rgb(self, kind):
        if kind == "rgba":
            img = Image.new("RGBA", (700, 400), (255, 0, 0, 255))
            img.paste((0, 0, 0, 0), (0, 0, 120, 120))
            data = _encode(img, "PNG")
        elif kind == "palette":
            img = Image.new("P", (700, 400), 1)
            img.putpalette([0, 0, 0, 255, 0, 0] + [0, 0, 0] * 254)
            img.paste(0, (0, 0, 120, 120))
            data = _encode(img, "PNG", transparency=0)
        elif kind == "rgb-color-key":
            img = Image.new("RGB", (700, 400), (0, 0, 255))
            img.paste((255, 0, 0), (0, 0, 120, 120))
            data = _encode(img, "PNG", transparency=(255, 0, 0))
        elif kind == "gray-color-key":
            img = Image.new("L", (700, 400), 40)
            img.paste(200, (0, 0, 120, 120))
            data = _encode(img, "PNG", transparency=200)
        else:
            data = _jpeg(700, 400, mode="CMYK")
        prepared = prepare_image(data, LIMITS)
        for blob in (prepared.cover, prepared.preview):
            out = _open(blob)
            assert out.mode == "RGB"
            assert all(channel >= 245 for channel in out.getpixel((3, 3))), out.getpixel((3, 3))

    def test_png_and_webp_sources_are_prepared(self):
        for data in (_png(1000, 500), _encode(Image.new("RGB", (1000, 500)), "WEBP")):
            prepared = prepare_image(data, LIMITS)
            assert _open(prepared.cover).format == "WEBP"
            assert _open(prepared.preview).size == (800, 400)


# ---------------------------------------------------------------------------
#  image_title: п. 8 §3.6
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    ("filename", "expected"),
    [
        ("Фасад ночью.JPG", "Фасад ночью"),
        (".png", "Картинка"),
        ("а" * 250 + ".jpg", "а" * 200),
        (None, "Картинка"),
        ("", "Картинка"),
        ("   .jpg", "Картинка"),
        ("C:\\Фото\\Двор.webp", "Двор"),
        ("без расширения", "без расширения"),
    ],
)
def test_image_title(filename, expected):
    assert image_title(filename) == expected


def test_processing_never_touches_the_global_warning_filters(monkeypatch):
    """`catch_warnings` не потокобезопасен: при пересечении двух загрузок фильтр «error» мог
    остаться в процессе навсегда. Модуль обработки не вправе обращаться к `warnings` вовсе."""
    class Forbidden:
        def __getattr__(self, name):
            raise AssertionError("обработка картинки меняет глобальные фильтры предупреждений")

    import services.object_images as module

    monkeypatch.setattr(module, "warnings", Forbidden(), raising=False)
    before = list(warnings.filters)
    ok = _jpeg(1200, 800)
    inspect_image(ok, LIMITS)
    prepare_image(ok, LIMITS)
    for bad in (b"%PDF-1.4", _png_with_header_size(8000, 7000), _png_with_header_size(10_000, 10_000)):
        with pytest.raises(ImageRejected):
            inspect_image(bad, LIMITS)
    assert warnings.filters == before
