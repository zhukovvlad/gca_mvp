"""Библиотека картинок: загрузка, повтор, список, выдача, правка, удаление (спека «Объект
первым» §3.6, критерий 12). Данные вымышленные, картинки собираются Pillow в самом тесте.
"""
from __future__ import annotations

import io
import struct
import zlib

import pytest
import sqlalchemy as sa
from PIL import Image

from crud import object_images as crud_object_images
from models import ObjectImage

pytestmark = pytest.mark.integration

URL = "/api/v1/object-images"
MB = 1024 * 1024
CACHE_CONTROL = "private, max-age=31536000, immutable"


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _encode(img: Image.Image, fmt: str, **kwargs) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format=fmt, **kwargs)
    return buf.getvalue()


def _jpeg(width=1200, height=800, color=(200, 120, 40)) -> bytes:
    return _encode(Image.new("RGB", (width, height), color), "JPEG")


def _png_with_header_size(width: int, height: int) -> bytes:
    raw = bytearray(_encode(Image.new("RGB", (10, 10)), "PNG"))
    raw[16:24] = struct.pack(">II", width, height)
    raw[29:33] = struct.pack(">I", zlib.crc32(bytes(raw[12:29])))
    return bytes(raw)


def _upload(client, data: bytes, name: str = "Фасад ночью.jpg"):
    return client.post(URL, files={"file": (name, data, "application/octet-stream")})


def _stored(storage) -> list[str]:
    return sorted(p.name for p in storage.root.iterdir()) if storage.root.exists() else []


def _rows(db_session) -> int:
    return db_session.execute(sa.select(sa.func.count()).select_from(ObjectImage)).scalar_one()


@pytest.fixture
def storage(tmp_storage):
    from main import app
    from storage import get_storage

    app.dependency_overrides[get_storage] = lambda: tmp_storage
    yield tmp_storage
    app.dependency_overrides.pop(get_storage, None)


@pytest.fixture
def uploaded(admin_client, storage):
    """Загруженная через API картинка (настоящие файлы в хранилище)."""
    response = _upload(admin_client, _jpeg())
    assert response.status_code == 201, response.text
    return response.json()["image"]


# ---------------------------------------------------------------------------
#  Загрузка
# ---------------------------------------------------------------------------

class TestUpload:
    def test_file_over_the_size_limit_is_413(self, admin_client, storage, db_session):
        response = _upload(admin_client, b"0" * (16 * MB))
        assert response.status_code == 413
        assert response.json()["detail"] == "Файл больше 15 МБ."
        assert _stored(storage) == [] and _rows(db_session) == 0

    @pytest.mark.parametrize(
        ("data", "status", "code", "message"),
        [
            (b"%PDF-1.4\n" + b"0" * 400, 415, "image_not_supported", "Это не картинка JPG, PNG или WebP."),
            (b'<svg xmlns="http://www.w3.org/2000/svg"></svg>', 415, "image_not_supported",
             "Это не картинка JPG, PNG или WebP."),
            (b"", 415, "image_not_supported", "Это не картинка JPG, PNG или WebP."),
            (_png_with_header_size(8000, 7000), 413, "image_too_many_pixels",
             "Картинка больше 50 мегапикселей."),
            (_jpeg(500, 250), 422, "image_too_small",
             "Картинка меньше 600 × 300 px: на обложке будет нечётко."),
            (_jpeg(1200, 800)[:6000], 415, "image_not_supported", "Это не картинка JPG, PNG или WebP."),
        ],
        ids=["pdf-as-jpg", "svg", "empty", "over-50-megapixels", "too-small", "truncated-jpeg"],
    )
    def test_each_refusal_reaches_the_response_and_stores_nothing(
        self, admin_client, storage, db_session, data, status, code, message
    ):
        response = _upload(admin_client, data, "Фасад.jpg")
        assert response.status_code == status, response.text
        assert response.json()["detail"] == {"code": code, "message": message}
        assert _stored(storage) == [] and _rows(db_session) == 0

    def test_new_picture_is_stored_twice_and_recorded(self, admin_client, storage, db_session):
        response = _upload(admin_client, _jpeg(1200, 800), "Фасад ночью.JPG")
        assert response.status_code == 201, response.text
        body = response.json()
        image = body["image"]
        assert body["existing"] is False
        assert image["title"] == "Фасад ночью"
        assert (image["width"], image["height"]) == (1200, 800)
        assert image["uploaded_by"] == admin_client.user.id
        row = db_session.get(ObjectImage, image["id"])
        assert _stored(storage) == sorted([row.cover_key, row.preview_key])
        assert image["cover_bytes"] == len((storage.root / row.cover_key).read_bytes())
        assert image["preview_bytes"] == len((storage.root / row.preview_key).read_bytes())
        assert row.uploaded_by == admin_client.user.id

    def test_same_bytes_again_is_200_existing_and_adds_nothing(self, admin_client, storage, db_session):
        data = _jpeg()
        first = _upload(admin_client, data).json()["image"]
        files_before = _stored(storage)
        again = _upload(admin_client, data, "Другое имя.jpg")
        assert again.status_code == 200
        assert again.json()["existing"] is True
        assert again.json()["image"]["id"] == first["id"]
        assert again.json()["image"]["title"] == first["title"]
        assert _rows(db_session) == 1 and _stored(storage) == files_before

    def test_commit_failure_deletes_both_keys(self, admin_client, storage, db_session, monkeypatch):
        def broken_commit():
            raise RuntimeError("запись строки не удалась")

        monkeypatch.setattr(db_session, "commit", broken_commit)
        with pytest.raises(RuntimeError):
            _upload(admin_client, _jpeg())
        assert _stored(storage) == []

    def test_failure_of_the_second_save_deletes_the_first_key(self, admin_client, storage, monkeypatch):
        original = storage.save
        calls = []

        def flaky_save(data):
            calls.append(1)
            if len(calls) == 2:
                raise OSError("диск переполнен")
            return original(data)

        monkeypatch.setattr(storage, "save", flaky_save)
        with pytest.raises(OSError):
            _upload(admin_client, _jpeg())
        assert len(calls) == 2 and _stored(storage) == []

    def test_race_on_the_same_bytes_answers_with_the_existing_row(
        self, admin_client, storage, db_session, monkeypatch
    ):
        data = _jpeg()
        first = _upload(admin_client, data).json()["image"]
        db_session.commit()
        files_before = _stored(storage)
        real_lookup = crud_object_images._find_by_sha
        calls = []

        def blind_first_lookup(db, sha):
            calls.append(1)
            return None if len(calls) == 1 else real_lookup(db, sha)

        monkeypatch.setattr(crud_object_images, "_find_by_sha", blind_first_lookup)
        response = _upload(admin_client, data)
        assert response.status_code == 200, response.text
        assert response.json()["existing"] is True
        assert response.json()["image"]["id"] == first["id"]
        assert _rows(db_session) == 1 and _stored(storage) == files_before

    @pytest.mark.parametrize("method", ["post", "patch", "delete"])
    def test_member_cannot_write(self, member_client, factories, method):
        image = factories.ObjectImageFactory.create()
        if method == "post":
            response = _upload(member_client, _jpeg())
        elif method == "patch":
            response = member_client.patch(f"{URL}/{image.id}", json={"title": "Новое"})
        else:
            response = member_client.delete(f"{URL}/{image.id}")
        assert response.status_code == 403


# ---------------------------------------------------------------------------
#  Выдача файлов
# ---------------------------------------------------------------------------

class TestServe:
    @pytest.mark.parametrize("kind", ["cover", "preview"])
    def test_file_is_webp_with_cache_headers(self, admin_client, storage, db_session, uploaded, kind):
        response = admin_client.get(f"{URL}/{uploaded['id']}/{kind}")
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/webp"
        assert response.headers["cache-control"] == CACHE_CONTROL
        assert response.headers["x-content-type-options"] == "nosniff"
        row = db_session.get(ObjectImage, uploaded["id"])
        assert response.content == (storage.root / getattr(row, f"{kind}_key")).read_bytes()
        assert Image.open(io.BytesIO(response.content)).format == "WEBP"

    @pytest.mark.parametrize("kind", ["cover", "preview"])
    def test_no_row_is_404(self, admin_client, storage, kind):
        assert admin_client.get(f"{URL}/987654/{kind}").status_code == 404

    def test_row_without_file_is_410(self, admin_client, storage, factories):
        image = factories.ObjectImageFactory.create()
        response = admin_client.get(f"{URL}/{image.id}/cover")
        assert response.status_code == 410

    def test_broken_key_is_500(self, admin_client, storage, factories):
        image = factories.ObjectImageFactory.create(preview_key="../чужой")
        assert admin_client.get(f"{URL}/{image.id}/preview").status_code == 500

    def test_member_reads_files_and_list(self, member_client, storage, factories):
        key = storage.save(_encode(Image.new("RGB", (700, 400)), "WEBP"))
        image = factories.ObjectImageFactory.create(cover_key=key)
        assert member_client.get(f"{URL}/{image.id}/cover").status_code == 200
        assert member_client.get(URL).status_code == 200

    def test_anonymous_gets_401(self, anon_client, factories):
        image = factories.ObjectImageFactory.create()
        assert anon_client.get(URL).status_code == 401
        assert anon_client.get(f"{URL}/{image.id}/cover").status_code == 401
        assert anon_client.get(f"{URL}/{image.id}/preview").status_code == 401


# ---------------------------------------------------------------------------
#  Список, правка, удаление
# ---------------------------------------------------------------------------

class TestListRenameDelete:
    def test_list_is_sorted_by_title_with_spec_fields_and_usage(self, admin_client, factories):
        author = factories.UserFactory.create(email="author@example.com")
        free = factories.ObjectImageFactory.create(title="Б. Двор", uploaded_by=author.id)
        used = factories.ObjectImageFactory.create(title="А. Фасад", uploaded_by=author.id, cover_bytes=777)
        obj = factories.ObjectFactory.create(title="Жилой дом", image_id=used.id)
        response = admin_client.get(URL)
        assert response.status_code == 200
        items = response.json()
        assert [i["title"] for i in items] == ["А. Фасад", "Б. Двор"]
        first, second = items
        for field in ("id", "title", "width", "height", "cover_bytes", "uploaded_by_email", "created_at", "objects"):
            assert field in first
        assert first["id"] == used.id and first["cover_bytes"] == 777
        assert first["uploaded_by_email"] == "author@example.com"
        assert first["objects"] == [{"id": obj.id, "title": "Жилой дом"}]
        assert second["id"] == free.id and second["objects"] == []

    def test_rename_changes_the_title_only(self, admin_client, factories):
        image = factories.ObjectImageFactory.create(title="Старое")
        response = admin_client.patch(f"{URL}/{image.id}", json={"title": "  Новое название  "})
        assert response.status_code == 200
        assert response.json()["title"] == "Новое название"
        assert response.json()["id"] == image.id

    @pytest.mark.parametrize("title", ["", "   "])
    def test_rename_to_blank_is_422(self, admin_client, factories, title):
        image = factories.ObjectImageFactory.create(title="Старое")
        assert admin_client.patch(f"{URL}/{image.id}", json={"title": title}).status_code == 422

    def test_rename_and_delete_of_a_missing_picture_are_404(self, admin_client):
        assert admin_client.patch(f"{URL}/987654", json={"title": "Х"}).status_code == 404
        assert admin_client.delete(f"{URL}/987654").status_code == 404

    def test_delete_of_a_used_picture_is_409_with_the_objects(self, admin_client, storage, factories, db_session):
        image = factories.ObjectImageFactory.create()
        obj = factories.ObjectFactory.create(title="Школа №7", image_id=image.id)
        response = admin_client.delete(f"{URL}/{image.id}")
        assert response.status_code == 409
        detail = response.json()["detail"]
        assert detail["code"] == "image_in_use"
        assert detail["message"].startswith("Картинку используют объекты: ")
        assert "Школа №7" in detail["message"]
        assert detail["objects"] == [{"id": obj.id, "title": "Школа №7"}]
        assert db_session.get(ObjectImage, image.id) is not None

    def test_delete_of_a_free_picture_is_204_and_removes_both_files(
        self, admin_client, storage, uploaded, db_session
    ):
        row = db_session.get(ObjectImage, uploaded["id"])
        keys = [row.cover_key, row.preview_key]
        assert all(storage.exists(k) for k in keys)
        response = admin_client.delete(f"{URL}/{uploaded['id']}")
        assert response.status_code == 204
        assert not any(storage.exists(k) for k in keys)
        assert _rows(db_session) == 0
