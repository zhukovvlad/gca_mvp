"""Библиотека картинок объектов (спека «Объект первым» §3.6): список, загрузка, правка, удаление.

Файлы лежат в хранилище под непрозрачными ключами (обложка и превью), строка — в
`object_images`. Загрузка пишет файлы ДО строки, поэтому любой отказ после `storage.save`
откатывает сессию и стирает оба ключа; удаление стирает файлы ПОСЛЕ коммита — это делает
вызывающий по возвращённым ключам.
"""
from __future__ import annotations

import hashlib
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from config import settings
from crud.common import DomainError, iso, require_text
from models import ObjectImage, ObjectModel, User
from services.maintenance import purge_files_best_effort
from services.object_images import ImageLimits, image_title, inspect_image, prepare_image
from storage import Storage

SHA_CONSTRAINT = "uq_object_images_source_sha256"
#: Сколько названий объектов попадает в текст отказа «картинку используют»; полный список — в `objects`.
_IN_USE_NAMES_IN_TEXT = 5


def _image_dict(row: ObjectImage, email: str | None, objects: list[dict]) -> dict:
    return {
        "id": row.id,
        "title": row.title,
        "width": row.width,
        "height": row.height,
        "cover_bytes": row.cover_bytes,
        "preview_bytes": row.preview_bytes,
        "uploaded_by": row.uploaded_by,
        "uploaded_by_email": email,
        "created_at": iso(row.created_at),
        "objects": objects,
    }


def _objects_using(db: Session, image_ids: list[int]) -> dict[int, list[dict]]:
    """Объекты по картинкам одним запросом: `{id картинки: [{id, title}]}`."""
    if not image_ids:
        return {}
    rows = db.execute(
        sa.select(ObjectModel.image_id, ObjectModel.id, ObjectModel.title)
        .where(ObjectModel.image_id.in_(image_ids))
        .order_by(ObjectModel.title, ObjectModel.id)
    ).all()
    used: dict[int, list[dict]] = {}
    for image_id, object_id, title in rows:
        used.setdefault(image_id, []).append({"id": object_id, "title": title})
    return used


def _email(db: Session, user_id: int) -> str | None:
    return db.execute(sa.select(User.email).where(User.id == user_id)).scalar_one_or_none()


def _get(db: Session, image_id: int) -> ObjectImage:
    row = db.get(ObjectImage, image_id)
    if row is None:
        raise DomainError(404, f"Картинка {image_id} не найдена.")
    return row


def _find_by_sha(db: Session, sha: str) -> ObjectImage | None:
    return db.execute(sa.select(ObjectImage).where(ObjectImage.source_sha256 == sha)).scalar_one_or_none()


def _record(db: Session, row: ObjectImage) -> dict:
    return _image_dict(row, _email(db, row.uploaded_by), _objects_using(db, [row.id]).get(row.id, []))


def list_object_images(db: Session) -> list[dict]:
    rows = db.execute(
        sa.select(ObjectImage, User.email)
        .outerjoin(User, User.id == ObjectImage.uploaded_by)
        .order_by(ObjectImage.title, ObjectImage.id)
    ).all()
    used = _objects_using(db, [row.id for row, _ in rows])
    return [_image_dict(row, email, used.get(row.id, [])) for row, email in rows]


def upload_object_image(
    db: Session, storage: Storage, *, data: bytes, filename: str | None, user_id: int
) -> tuple[dict, bool]:
    """П. 2–8 §3.6. Возвращает `(запись, existing)`; `ImageRejected` — отказ проверки файла."""
    limits = ImageLimits.from_settings(settings)
    inspect_image(data, limits)  # п. 2–4, без декодирования

    sha = hashlib.sha256(data).hexdigest()
    found = _find_by_sha(db, sha)  # п. 5: повтор — ничего не пишем
    if found is not None:
        return _record(db, found), True

    prepared = prepare_image(data, limits)  # п. 6–7

    keys: list[str] = []
    try:
        keys.append(storage.save(prepared.cover))
        keys.append(storage.save(prepared.preview))
        row = ObjectImage(
            title=image_title(filename),
            cover_key=keys[0],
            preview_key=keys[1],
            width=prepared.width,
            height=prepared.height,
            cover_bytes=len(prepared.cover),
            preview_bytes=len(prepared.preview),
            source_sha256=sha,
            uploaded_by=user_id,
        )
        db.add(row)
        db.commit()
    except Exception as exc:
        db.rollback()
        purge_files_best_effort(storage, keys, context="Картинка объекта: отказ записи")
        if isinstance(exc, IntegrityError) and SHA_CONSTRAINT in str(exc.orig):
            # Гонка одинаковых файлов: победила параллельная загрузка — отвечаем её записью.
            found = _find_by_sha(db, sha)
            if found is not None:
                return _record(db, found), True
        raise
    return _record(db, row), False


def rename_object_image(db: Session, image_id: int, *, title: str) -> dict:
    new_title = require_text(title, "Название")
    row = _get(db, image_id)
    row.title = new_title
    db.commit()
    return _record(db, row)


def _in_use_error(objects: list[dict]) -> DomainError:
    names = ", ".join(o["title"] for o in objects[:_IN_USE_NAMES_IN_TEXT])
    rest = len(objects) - _IN_USE_NAMES_IN_TEXT
    if rest > 0:
        names += f" и ещё {rest}"
    return DomainError(
        409, f"Картинку используют объекты: {names}.", code="image_in_use", context={"objects": objects}
    )


def delete_object_image(db: Session, image_id: int) -> list[str]:
    """Удаляет строку и возвращает ключи файлов — их стирают ПОСЛЕ коммита (`purge_files_best_effort`)."""
    row = _get(db, image_id)
    objects = _objects_using(db, [image_id]).get(image_id, [])
    if objects:
        raise _in_use_error(objects)
    keys = [row.cover_key, row.preview_key]
    try:
        db.delete(row)
        db.commit()
    except IntegrityError as exc:
        # Объект выбрал картинку между проверкой и удалением: `RESTRICT` держит строку.
        db.rollback()
        objects = _objects_using(db, [image_id]).get(image_id, [])
        if objects:
            raise _in_use_error(objects) from exc
        raise
    return keys


def image_file_key(db: Session, image_id: int, kind: Literal["cover", "preview"]) -> str:
    row = _get(db, image_id)
    return row.cover_key if kind == "cover" else row.preview_key
