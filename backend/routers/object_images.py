"""Библиотека картинок объектов (спека «Объект первым» §3.6): чтение — любой вошедший,
запись — admin. Файлы отдаются только через авторизованные эндпоинты, статики над хранилищем нет.
"""
from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import require_admin
from config import settings
from crud import object_images as crud_images
from crud.common import DomainError
from database import get_db
from models import User
from routers.domain_errors import raise_domain_error
from routers.estimates import _read_within_limit
from routers.import_jobs import ClosingStreamingResponse
from services.maintenance import purge_files_best_effort
from services.object_images import ImageRejected
from storage import Storage, StorageFileNotFound, StorageKeyError, get_storage

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/object-images", tags=["object-images"])

_MB = 1024 * 1024
#: Год кэша, `immutable`: адрес картинки несёт её id, а файл под ним не меняется.
_FILE_HEADERS = {"Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"}


class ObjectImageUpdate(BaseModel):
    title: str


@router.get("")
def list_images(db: Session = Depends(get_db)):
    return crud_images.list_object_images(db)


@router.post("", status_code=status.HTTP_201_CREATED)
def upload_image(
    response: Response,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
    user: User = Depends(require_admin),
):
    max_mb = settings.OBJECT_IMAGE_MAX_SIZE_MB
    data = _read_within_limit(file, max_mb * _MB, message=f"Файл больше {max_mb} МБ.")
    try:
        image, existing = crud_images.upload_object_image(
            db, storage, data=data, filename=file.filename, user_id=user.id
        )
    except ImageRejected as err:
        raise_domain_error(DomainError(err.status, err.message, code=err.code))
    if existing:
        response.status_code = status.HTTP_200_OK
    return {"image": image, "existing": existing}


@router.patch("/{image_id}")
def rename_image(
    image_id: int,
    body: ObjectImageUpdate,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    try:
        return crud_images.rename_object_image(db, image_id, title=body.title)
    except DomainError as err:
        raise_domain_error(err)


@router.delete("/{image_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_image(
    image_id: int,
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
    _: User = Depends(require_admin),
):
    try:
        keys = crud_images.delete_object_image(db, image_id)
    except DomainError as err:
        raise_domain_error(err)
    purge_files_best_effort(storage, keys, context="Картинка объекта")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _serve(db: Session, storage: Storage, image_id: int, kind: Literal["cover", "preview"]):
    try:
        key = crud_images.image_file_key(db, image_id, kind)
    except DomainError as err:
        raise_domain_error(err)
    try:
        handle = storage.get(key)
    except StorageFileNotFound as exc:
        raise HTTPException(status.HTTP_410_GONE, "Файл картинки больше не хранится.") from exc
    except StorageKeyError as exc:
        log.error("Картинка %d: некорректный ключ файла в БД", image_id)
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, "Некорректная ссылка на файл картинки."
        ) from exc
    return ClosingStreamingResponse(handle, media_type="image/webp", headers=_FILE_HEADERS)


@router.get("/{image_id}/cover")
def get_cover(image_id: int, db: Session = Depends(get_db), storage: Storage = Depends(get_storage)):
    return _serve(db, storage, image_id, "cover")


@router.get("/{image_id}/preview")
def get_preview(image_id: int, db: Session = Depends(get_db), storage: Storage = Depends(get_storage)):
    return _serve(db, storage, image_id, "preview")
