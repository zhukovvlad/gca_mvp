"""Маршруты видов разделов главного объёма и подтверждений (спека
`2026-12-23-article-main-volume-design.md` §6).

Чтение — любому вошедшему (подключение в `main.py` с `_auth_dep`), запись и текст запроса —
`require_admin`. Транзакцию ведёт роутер: коммит на успехе, откат на отказе; коммит
записи сам сбрасывает кэш сцен этапа.
"""
from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any, Literal, TypeVar

from fastapi import APIRouter, Depends, Query, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import require_admin
from config import settings
from crud.common import DomainError
from crud.comparison import validate_single_rate
from crud.section_scene import kind_estimates_view
from database import get_db
from models import User
from responses import decimal_json
from routers.domain_errors import raise_domain_error
from services import section_kinds as kinds_service
from services.section_kinds import KindChanges, SectionKindError

router = APIRouter(prefix="/api/v1/section-kinds", tags=["section-kinds"])

T = TypeVar("T")


class ChangesBody(BaseModel):
    """Правка вида; не переданное поле не меняется."""

    description: str | None = None
    unit_id: int | None = None
    unit_label: str | None = None
    check_families: list[int] | None = None
    excluded_families: list[int] | None = None

    def changes(self) -> KindChanges:
        return KindChanges(
            description=self.description,
            unit_id=self.unit_id,
            unit_label=self.unit_label,
            check_families=(
                None if self.check_families is None else frozenset(self.check_families)
            ),
            excluded_families=(
                None if self.excluded_families is None else frozenset(self.excluded_families)
            ),
        )


class KindBody(ChangesBody):
    version: int


class VolumeBody(BaseModel):
    source: Literal["model", "check", "manual"]
    #: Разбирает сервис: пустое, нечисловое и неконечное — один отказ `volume_invalid`.
    volume: Any = None
    fingerprint: str


class PriceBody(BaseModel):
    place: Literal["inside", "elsewhere"]
    fingerprint: str


def _run(db: Session, operation: Callable[[], T], *, write: bool = False) -> T:
    try:
        result = operation()
        if write:
            db.commit()
        return result
    except SectionKindError as exc:
        db.rollback()
        raise_domain_error(DomainError(exc.status, str(exc), code=exc.code))
    except DomainError as exc:
        db.rollback()
        raise_domain_error(exc)
    except Exception:
        db.rollback()
        raise


def _done() -> Response:
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("")
def list_kinds(db: Session = Depends(get_db)):
    return decimal_json(kinds_service.kinds_view(db))


@router.get("/requests/{request_id}")
def get_request(
    request_id: int, _: User = Depends(require_admin), db: Session = Depends(get_db)
):
    """Только администратору: в тексте и совпадениях — имена из словаря приватности."""
    return decimal_json(_run(db, lambda: kinds_service.request_view(db, request_id)))


@router.post("/requests/{request_id}/retry", status_code=status.HTTP_204_NO_CONTENT)
def retry_request(
    request_id: int, _: User = Depends(require_admin), db: Session = Depends(get_db)
):
    _run(db, lambda: kinds_service.retry_request(db, request_id), write=True)
    return _done()


@router.post("/requests/{request_id}/release", status_code=status.HTTP_204_NO_CONTENT)
def release_request(
    request_id: int, admin: User = Depends(require_admin), db: Session = Depends(get_db)
):
    _run(
        db,
        lambda: kinds_service.release_request(db, request_id, actor_id=admin.id),
        write=True,
    )
    return _done()


@router.get("/{kind_id}/estimates")
def kind_estimates(
    kind_id: int,
    tender_id: int,
    round_id: int,
    single_rate: Decimal | None = Query(default=None),
    db: Session = Depends(get_db),
):
    """`single_rate` — единая ставка показа с теми же границами, что у разбора участника."""

    def view() -> dict:
        validate_single_rate(single_rate)
        return kind_estimates_view(
            db, kind_id=kind_id, tender_id=tender_id, round_id=round_id, single_rate=single_rate
        )

    return decimal_json(_run(db, view))


@router.post("/{kind_id}/preview")
def preview_kind(
    kind_id: int,
    body: ChangesBody,
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    preview = _run(
        db,
        lambda: kinds_service.preview_kind(db, kind_id, body.changes(), settings=settings),
    )
    return decimal_json({"requests": preview.requests, "reserve_usd": preview.reserve_usd})


@router.put("/{kind_id}")
def update_kind(
    kind_id: int,
    body: KindBody,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    _run(
        db,
        lambda: kinds_service.update_kind(
            db, kind_id, body.changes(), version=body.version, actor_id=admin.id
        ),
        write=True,
    )
    (view,) = kinds_service.kinds_view(db, kind_id)
    return decimal_json(view)


@router.put("/{kind_id}/estimates/{estimate_id}/volume", status_code=status.HTTP_204_NO_CONTENT)
def put_volume(
    kind_id: int,
    estimate_id: int,
    body: VolumeBody,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    _run(
        db,
        lambda: kinds_service.confirm_volume(
            db,
            kind_id=kind_id,
            estimate_id=estimate_id,
            source=body.source,
            volume=body.volume,
            fingerprint=body.fingerprint,
            actor_id=admin.id,
        ),
        write=True,
    )
    return _done()


@router.put("/{kind_id}/estimates/{estimate_id}/price", status_code=status.HTTP_204_NO_CONTENT)
def put_price(
    kind_id: int,
    estimate_id: int,
    body: PriceBody,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    _run(
        db,
        lambda: kinds_service.confirm_price(
            db,
            kind_id=kind_id,
            estimate_id=estimate_id,
            place=body.place,
            fingerprint=body.fingerprint,
            actor_id=admin.id,
        ),
        write=True,
    )
    return _done()


@router.delete(
    "/{kind_id}/estimates/{estimate_id}/{subject}", status_code=status.HTTP_204_NO_CONTENT
)
def delete_confirmation(
    kind_id: int,
    estimate_id: int,
    subject: Literal["volume", "price"],
    _: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    _run(
        db,
        lambda: kinds_service.withdraw_confirmation(
            db, kind_id=kind_id, estimate_id=estimate_id, subject=subject
        ),
        write=True,
    )
    return _done()
