"""Проверка ведомости тендера до рассылки (спека `2026-12-29-tender-sheet-check-design.md`
§6): список, загрузка, проверка, замена файла, объект, решения, скачивание.

Читает и правит любой вошедший; удаляет загрузивший или `admin`. Правила замечаний
отдаются кодом — тексты пишет фронт. Количества и площади — строками.
"""
from __future__ import annotations

import logging
from collections.abc import Iterable, Sequence
from dataclasses import asdict
from datetime import UTC, datetime
from decimal import ROUND_FLOOR, ROUND_UP, Decimal
from pathlib import PurePosixPath
from typing import Literal

import sqlalchemy as sa
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, defer

from auth import get_current_user, require_admin
from config import settings
from crud import sheet_estimate as crud_estimate
from crud import sheet_words
from crud import sheets as crud_sheets
from crud.common import DomainError, iso
from database import get_db
from models import ObjectModel, SheetCheck, SheetDecision, SheetModelRequest, User
from money.vat import net_to_gross, quantize_money
from responses import xlsx_response
from routers.domain_errors import raise_domain_error
from routers.estimates import _read_within_limit
from services import sheet_estimate, sheet_view
from services.sheet_file import apply_edits, changes_book
from services.sheet_outgoing import (
    Outgoing,
    customer_masked,
    own_objects,
    title_names,
    unfamiliar_words,
)
from services.sheet_parse import SheetRow, number_text, parse_number, rows_from_json
from services.sheet_request import estimate_usd
from services.sheet_rules import Article, Finding, article_code, article_label
from services.sheet_word_groups import word_groups
from storage import Storage, StorageFileNotFound, get_storage

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/sheets", tags=["sheets"])

_MB = 1024 * 1024
#: Сколько соседних строк показывает «место в ведомости» с каждой стороны.
_CONTEXT = 2

_MESSAGES = {
    "not_found": "Ведомость не найдена.",
    "forbidden": "Удалить ведомость может загрузивший её или администратор.",
    "not_xlsx": "Файл не читается. Нужна книга .xlsx.",
    "too_large": "Файл слишком велик: не больше 20 000 строк листа.",
    "sheet_choice": "Подходящих листов несколько — выберите один.",
    "column_missing": "В файле нет нужной графы.",
    "area_invalid": "Площадь — число больше нуля; объект или площадь, но не вместе.",
    "object_not_found": "Объект не найден.",
    "sheet_changed": "Файл ведомости заменили. Обновите проверку.",
    "item_not_found": "Замечания больше нет. Обновите проверку.",
    "question_needs_answer": "На каждый вопрос нужен свой ответ.",
    "overlapping_edit": "Замены пересекаются — сначала верните принятую.",
    "cell_answered": "На эту ячейку уже есть ответ — сначала верните его.",
    "value_invalid": "Значение не подходит для этой графы.",
    "cell_is_formula": "В ячейке расчёт, исправьте в Excel.",
    "row_not_found": "Строки больше нет. Обновите проверку.",
    "word_not_found": "Такого слова в ведомости нет.",
    "text_changed": "Текст изменился. Откройте окно заново.",
    "wrong_status": "Повторить можно только неудавшуюся часть.",
    "customer_names_missing": "В настройках приложения не заданы названия заказчика — их вносит "
    "администратор.",
    "series_not_found": "Ряд индексов не найден.",
}


class TargetBody(BaseModel):
    object_id: int | None = None
    area: str | None = None


class DecisionBody(BaseModel):
    items: list[str] = Field(min_length=1)
    action: Literal["accept", "keep", "answer"]
    value: str | None = None
    revision: int


class UndoBody(BaseModel):
    items: list[str] = Field(min_length=1)
    revision: int


class OutgoingBody(BaseModel):
    revision: int
    hide: list[str] = Field(default_factory=list)
    show: list[str] = Field(default_factory=list)
    skip: list[int] = Field(default_factory=list)
    restore: list[int] = Field(default_factory=list)


class HashesBody(BaseModel):
    hashes: list[str] = Field(min_length=1)


class ReleaseBody(BaseModel):
    revision: int
    kind: str
    text: str
    rows_hash: str


def _fail(err: crud_sheets.SheetError):
    raise_domain_error(
        DomainError(err.status, _MESSAGES[err.code], code=err.code, context=err.details)
    )


def _area(text: str | None):
    if text is None or not text.strip():
        return None
    number = parse_number(text)
    if number is None:
        _fail(crud_sheets.SheetError(422, "area_invalid"))
    return number


def _upload(file: UploadFile) -> bytes:
    return _read_within_limit(file, settings.UPLOAD_MAX_SIZE_MB * _MB)


# --- Ответы -----------------------------------------------------------------


def _decimal(value) -> str | None:
    return None if value is None else number_text(value)


def _objects(db: Session, ids: Iterable[int | None]) -> dict[int, dict]:
    wanted = {object_id for object_id in ids if object_id is not None}
    if not wanted:
        return {}
    rows = db.execute(
        sa.select(ObjectModel.id, ObjectModel.title, ObjectModel.area_total_sp).where(
            ObjectModel.id.in_(wanted)
        )
    )
    return {
        object_id: {"id": object_id, "title": title, "area": _decimal(area)}
        for object_id, title, area in rows
    }


def _emails(db: Session, ids: Iterable[int]) -> dict[int, str]:
    wanted = set(ids)
    if not wanted:
        return {}
    return dict(db.execute(sa.select(User.id, User.email).where(User.id.in_(wanted))).tuples().all())


def _head(check: SheetCheck, objects: dict, emails: dict, user: User) -> dict:
    """Общее у строки списка и проверки."""
    return {
        "id": check.id,
        "revision": check.revision,
        "filename": check.filename,
        "object": objects.get(check.object_id),
        "area": _decimal(check.area_manual),
        "uploaded_by": {"id": check.uploaded_by, "email": emails.get(check.uploaded_by)},
        "uploaded_at": iso(check.uploaded_at),
        "can_delete": crud_sheets.can_delete(check, user),
    }


def _counts(counts: sheet_view.SheetCounts) -> dict:
    return {
        "questions": counts.questions,
        "typos": counts.typos,
        "articles": counts.articles,
        "open": counts.open,
        "total": counts.total,
    }


def _line(row: SheetRow) -> dict:
    return {
        "row_no": row.row_no,
        "kind": row.kind,
        "number": row.number,
        "article": row.article,
        "title": row.title,
        "unit": row.unit,
        "quantity": _decimal(row.quantity),
        "comment": row.comment,
    }


def _choices(finding: Finding, articles: Sequence[Article]) -> list[dict]:
    """Подстатьи статьи раздела выше не глубже х.х.х — из них человек выбирает."""
    if finding.rule != "article_missing":
        return []
    parent = article_code(finding.inputs[0])
    return [
        {"code": article.code.strip("."), "label": article_label(article)}
        for article in articles
        if article.code.strip(".").startswith(f"{parent}.")
        and len(article.code.strip(".").split(".")) <= 3
    ]


def _model(state: crud_sheets.ModelState) -> dict:
    return {
        **asdict(state),
        "budget_frees_at": iso(state.budget_frees_at),
        "failed_hashes": list(state.failed_hashes),
        "price_usd": None if state.price_usd is None else _usd(state.price_usd),
        "retry_price_usd": _usd(state.retry_price_usd),
    }


def _sheet_body(db: Session, check: SheetCheck, user: User) -> dict:
    view = sheet_view.load_view(db, check, settings=settings)
    rows = rows_from_json(check.rows)
    by_row = {row.row_no: row for row in rows}
    position = {row.row_no: index for index, row in enumerate(rows)}
    articles = sheet_view.load_articles(db)

    parts = [row for row in rows if row.part == row.row_no]
    top = [
        row
        for row in rows
        if row.kind == "section"
        and row.part != row.row_no
        and (row.parent is None or row.parent == row.part)
    ]
    top_rows = {row.row_no for row in top}
    section_of: dict[int, int | None] = {}
    for row in rows:
        section_of[row.row_no] = (
            row.row_no if row.row_no in top_rows else section_of.get(row.parent)
        )

    decisions = {
        record.item_key: record
        for record in db.scalars(
            sa.select(SheetDecision).where(SheetDecision.check_id == check.id)
        )
    }
    acting = sheet_view.decided_keys(view)
    decisions = {key: record for key, record in decisions.items() if key in acting}
    emails = _emails(db, [check.uploaded_by, *(r.decided_by for r in decisions.values())])

    def chain(row: SheetRow) -> list[str]:
        titles: list[str] = []
        parent = row.parent
        while parent is not None:
            titles.append(by_row[parent].title)
            parent = by_row[parent].parent
        return titles[::-1]

    def item(finding: Finding, key: str, editable: bool) -> dict:
        row = by_row[finding.row_no]
        cell = row.cells.get(finding.column)
        record = decisions.get(key)
        index = position[row.row_no]
        return {
            "key": key,
            **_line(row),
            "chain": chain(row),
            "section": section_of[row.row_no],
            "part": row.part,
            "text": cell.value if cell else None,
            "editable": editable,
            "choices": _choices(finding, articles),
            "context": [_line(r) for r in rows[max(index - _CONTEXT, 0) : index + _CONTEXT + 1]],
            "decision": None
            if record is None
            else {
                "action": record.action,
                "value": record.value,
                "by": emails.get(record.decided_by),
                "at": iso(record.decided_at),
            },
        }

    groups = []
    for group in view.groups:
        first = group.findings[0]
        groups.append(
            {
                "id": group.id,
                "kind": first.kind,
                "important": any(finding.important for finding in group.findings),
                "rule": first.rule,
                "column": first.column,
                "fragment": first.fragment,
                "replacement": first.replacement,
                "why": first.why,
                "title": by_row[first.row_no].title,
                "rows": [
                    item(finding, key, editable)
                    for finding, key, editable in zip(
                        group.findings, group.keys, group.editable, strict=True
                    )
                ],
            }
        )

    def section(row: SheetRow) -> dict:
        return {"row_no": row.row_no, "number": row.number, "title": row.title}

    body = {
        **_head(check, _objects(db, [check.object_id]), emails, user),
        "sheet_name": check.sheet_name,
        "looks_like_offer": bool(check.layout.get("looks_like_offer")),
        "work_rows": sum(row.kind == "work" for row in rows),
        "parts": [section(row) for row in parts],
        "sections": [{**section(row), "part": row.part} for row in top],
        "counts": _counts(view.counts),
        "groups": groups,
        "model": _model(
            crud_sheets.model_state(db, check, settings=settings, now=datetime.now(UTC))
        ),
    }
    sheet_view.save_parts_maps(db)
    return body


# --- Ориентир стоимости -----------------------------------------------------

#: До какой ошибки проверки точности договор считается оценённым верно.
_ACCURACY_LIMIT = Decimal("0.2")


def _amount(net: Decimal | None) -> dict | None:
    """Нетто и то же в ставке показа. Округление — только здесь."""
    if net is None:
        return None
    shown = net_to_gross(net, settings.SHEET_ESTIMATE_VAT)
    return {"net": str(quantize_money(net)), "shown": str(quantize_money(shown))}


_SHARE = Decimal("0.0001")


def _error(value: Decimal | None) -> str | None:
    """Доля строкой. Ошибка за пределом не печатается пределом; «-0» нет."""
    if value is None:
        return None
    printed = value.quantize(_SHARE)
    if abs(value) > _ACCURACY_LIMIT and abs(printed) <= _ACCURACY_LIMIT:
        printed = value.quantize(_SHARE, rounding=ROUND_UP)
    return str(printed if printed else abs(printed))


def _coverage(value: Decimal) -> str:
    """Вниз: покрытие ниже порога не печатается порогом. Сначала срезается шум последних
    знаков деления, иначе полное покрытие стало бы 0.9999."""
    return str(value.quantize(Decimal("1e-20")).quantize(_SHARE, rounding=ROUND_FLOOR))


def _estimate_head(outcome: crud_estimate.SheetOutcome) -> dict:
    """Общее у экрана и строки списка: из него же подпись «по N статьям из M»."""
    result = outcome.result
    month = outcome.month
    articles = () if result is None else result.articles
    return {
        "reason": outcome.reason,
        "month": f"{month.year:04d}-{month.month:02d}",
        "vat_rate": number_text(settings.SHEET_ESTIMATE_VAT),
        "series": None
        if outcome.series is None
        else {"id": outcome.series.id, "name": outcome.series.name},
        "low": _amount(None if result is None else result.low_net),
        "high": _amount(None if result is None else result.high_net),
        "counted": sum(item.median is not None for item in articles),
        "total": len(articles),
        "sections_without_article": 0 if result is None else result.sections_without_article,
        "is_full": False if result is None else result.is_full,
        "missing_index_years": sorted({y for item in outcome.skipped for y in item.years}),
    }


def _accuracy(result: sheet_estimate.SheetEstimate, labels) -> dict:
    compared = [item.error for item in result.backtests if item.error is not None]
    return {
        "limit": str(_ACCURACY_LIMIT),
        "compared": len(compared),
        "within": sum(abs(error) <= _ACCURACY_LIMIT for error in compared),
        "contracts": [
            {
                "contract_id": item.contract_id,
                "label": labels[item.contract_id],
                "error": _error(item.error),
                "coverage": _coverage(item.coverage),
            }
            for item in result.backtests
        ],
    }


def _estimate_body(outcome: crud_estimate.SheetOutcome) -> dict:
    result, labels = outcome.result, outcome.labels
    body = {
        **_estimate_head(outcome),
        "area": _decimal(outcome.area),
        "series": None if outcome.series is None else asdict(outcome.series),
        "series_options": [{"id": item.id, "name": item.name} for item in outcome.options],
        "middle": None,
        "middle_per_sqm": None,
        "articles": [],
        "points": [],
        "accuracy": None,
        "skipped": [asdict(item) for item in outcome.skipped],
    }
    if result is None:
        return body
    medians = [item.median for item in result.articles if item.median is not None]
    body["middle"] = _amount(result.middle_net)
    body["middle_per_sqm"] = _amount(sheet_estimate.total_of(medians) if medians else None)
    body["articles"] = [
        {
            "code": item.code,
            "title": item.title,
            "reason": item.reason,
            "contracts": item.contracts,
            "median": _amount(item.median),
            "total": None
            if item.median is None
            else _amount(sheet_estimate.on_area(item.median, outcome.area)),
            "rates": [
                {
                    "contract_id": contract_id,
                    "label": labels[contract_id],
                    "per_sqm": _amount(rate),
                }
                for contract_id, rate in item.rates.items()
            ],
        }
        for item in result.articles
    ]
    body["points"] = [
        {
            "contract_id": item.contract_id,
            "label": labels[item.contract_id],
            "per_sqm": _amount(item.per_sqm),
            "missing": list(item.missing),
        }
        for item in result.points
    ]
    body["accuracy"] = _accuracy(result, labels)
    return body


# --- Адреса -----------------------------------------------------------------


@router.get("")
def list_sheets(
    object_id: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    query = (
        sa.select(SheetCheck)
        .options(defer(SheetCheck.rows), defer(SheetCheck.layout))
        .order_by(SheetCheck.uploaded_at.desc(), SheetCheck.id.desc())
    )
    if object_id is not None:
        query = query.where(SheetCheck.object_id == object_id)
    checks = db.scalars(query).all()
    counts = sheet_view.load_counts(db, checks, settings=settings)
    estimates = crud_estimate.estimate_sheets(db, checks, counts)
    objects = _objects(db, [check.object_id for check in checks])
    emails = _emails(db, [check.uploaded_by for check in checks])
    body = [
        {
            **_head(check, objects, emails, user),
            "counts": _counts(counts[check.id]),
            "estimate": _estimate_head(estimates[check.id]),
        }
        for check in checks
    ]
    sheet_view.save_parts_maps(db)
    return body


@router.post("", status_code=status.HTTP_201_CREATED)
def upload_sheet(
    file: UploadFile = File(...),
    object_id: int | None = Form(None),
    area: str | None = Form(None),
    sheet_name: str | None = Form(None),
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
    user: User = Depends(get_current_user),
):
    data = _upload(file)
    try:
        check = crud_sheets.create_check(
            db,
            storage,
            data=data,
            filename=file.filename or "",
            sheet_name=sheet_name or None,
            object_id=object_id,
            area=_area(area),
            user=user,
        )
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.get("/{check_id}")
def get_sheet(
    check_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)
):
    try:
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.get("/{check_id}/estimate")
def get_estimate(
    check_id: int,
    series_id: int | None = Query(None, ge=1, le=2**63 - 1),
    db: Session = Depends(get_db),
):
    try:
        check = crud_sheets.get_check(db, check_id)
        counts = sheet_view.load_counts(db, [check], settings=settings)
        outcome = crud_estimate.estimate_sheets(db, [check], counts, series_id=series_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    body = _estimate_body(outcome[check_id])
    sheet_view.save_parts_maps(db)
    return body


@router.put("/{check_id}/file")
def replace_sheet_file(
    check_id: int,
    file: UploadFile = File(...),
    revision: int = Form(...),
    sheet_name: str | None = Form(None),
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
):
    data = _upload(file)
    try:
        report = crud_sheets.replace_file(
            db,
            storage,
            check_id,
            data=data,
            filename=file.filename or "",
            sheet_name=sheet_name or None,
            revision=revision,
            settings=settings,
        )
    except crud_sheets.SheetError as err:
        _fail(err)
    return {"kept": report.kept, "dropped": report.dropped, "revision": revision + 1}


@router.put("/{check_id}/target")
def set_sheet_target(
    check_id: int,
    body: TargetBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        check = crud_sheets.set_target(
            db, check_id, object_id=body.object_id, area=_area(body.area), settings=settings
        )
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.delete("/{check_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_sheet(
    check_id: int,
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
    user: User = Depends(get_current_user),
):
    try:
        crud_sheets.delete_check(db, storage, check_id, user=user)
    except crud_sheets.SheetError as err:
        _fail(err)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{check_id}/decisions")
def write_decisions(
    check_id: int,
    body: DecisionBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        crud_sheets.write_decisions(
            db,
            check_id,
            items=body.items,
            action=body.action,
            value=body.value,
            revision=body.revision,
            user=user,
        )
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.delete("/{check_id}/decisions")
def undo_decisions(
    check_id: int,
    body: UndoBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        crud_sheets.undo_decisions(db, check_id, items=body.items, revision=body.revision)
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.get("/{check_id}/file")
def download_sheet(
    check_id: int,
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
):
    try:
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    try:
        with storage.get(check.file_key) as handle:
            data = handle.read()
    except StorageFileNotFound as exc:
        log.error("Ведомость %d: файла нет в хранилище", check_id)
        raise HTTPException(status.HTTP_410_GONE, "Файл ведомости больше не хранится.") from exc
    edits = sheet_view.edits_of(sheet_view.load_view(db, check, settings=settings), check)
    response = xlsx_response(apply_edits(data, check.sheet_name, edits), check.filename)
    sheet_view.save_parts_maps(db)
    return response


@router.get("/{check_id}/changes")
def download_changes(check_id: int, db: Session = Depends(get_db)):
    try:
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    view = sheet_view.load_view(db, check, settings=settings)
    records = {
        record.item_key: record
        for record in db.scalars(
            sa.select(SheetDecision).where(SheetDecision.check_id == check_id)
        )
    }
    acting = sheet_view.decided_keys(view)
    records = {key: record for key, record in records.items() if key in acting}
    emails = _emails(db, [record.decided_by for record in records.values()])
    # Несколько решений по одной ячейке — в списке автор последнего.
    latest: dict[tuple, SheetDecision] = {}
    for group in view.groups:
        for finding, key in zip(group.findings, group.keys, strict=True):
            record = records.get(key)
            cell = (finding.row_no, finding.column)
            if record is None or record.action == "keep":
                continue
            if cell not in latest or latest[cell].decided_at < record.decided_at:
                latest[cell] = record
    authors = {
        cell: (emails.get(record.decided_by, ""), record.decided_at.astimezone())
        for cell, record in latest.items()
    }
    stem = PurePosixPath(check.filename).stem
    content = changes_book(sheet_view.edits_of(view, check), authors)
    response = xlsx_response(content, f"Правки — {stem}.xlsx")
    sheet_view.save_parts_maps(db)
    return response


# --- Что уйдёт модели -------------------------------------------------------


def _usd(value: Decimal) -> str:
    return str(value.quantize(Decimal("0.0001")))


def _outgoing_rows(outgoing: Outgoing) -> list[dict]:
    held = {item.row_no: item.reason for item in outgoing.held}
    return [
        {
            "row_no": row.row_no,
            "kind": row.kind,
            "number": row.number,
            "title": outgoing.shown[row.row_no].title,
            "unit": outgoing.shown[row.row_no].unit,
            "quantity": row.quantity,
            "comment": outgoing.shown[row.row_no].comment,
            "held": held.get(row.row_no),
        }
        for row in outgoing.rows
    ]


def _header_block(outgoing: Outgoing, request_hash: str) -> dict | None:
    """Почему часть не прошла из-за заголовка: какие признаки и записи словаря."""
    block = outgoing.header_blocks.get(request_hash)
    if block is None:
        return None
    return {
        "marks": list(block.marks),
        "entries": [{"kind": kind, "text": text} for kind, text in block.entries],
    }


def _outgoing_body(db: Session, check: SheetCheck) -> dict:
    """Всё, что нужно окну отправки. Строки, заголовки и части — из той же сборки, что тела
    запросов."""
    outgoing = sheet_view.cached_outgoing(db, check, settings=settings)
    states = dict(
        db.execute(
            sa.select(SheetModelRequest.request_hash, SheetModelRequest.status).where(
                SheetModelRequest.check_id == check.id
            )
        )
        .tuples()
        .all()
    )
    titles = title_names(db)
    # Набор известных слов держится час, а названия объектов — нынешние.
    known = sheet_words.known_words(
        db, own_objects=own_objects(db, check), now=datetime.now(UTC)
    ) - titles.words
    unfamiliar = unfamiliar_words(outgoing.rows, known, titles.spellings)
    groups = word_groups(
        {word: item.rows for word, item in unfamiliar.items()}, outgoing.broken, titles=titles
    )
    # У задержанной строки нет количества в сборке, а окно его показывает.
    quantities = {
        item["row_no"]: None if item["quantity"] is None else number_text(Decimal(item["quantity"]))
        for item in check.rows
    }
    rows = _outgoing_rows(outgoing)
    for row in rows:
        row["quantity"] = quantities[row["row_no"]]

    parts = [
        {
            "request_hash": part.request_hash,
            "header": part.header,
            "lines": list(part.lines),
            "row_nos": list(part.row_nos),
            "price_usd": _usd(estimate_usd(part, settings)),
            "reserve_usd": _usd(part.reserve_usd),
            "blocked": part.request_hash in outgoing.blocked_parts,
            "header_block": _header_block(outgoing, part.request_hash),
            "state": states.get(part.request_hash, "new"),
        }
        for part in outgoing.parts
    ]
    # Одинаковые части оплачиваются один раз.
    unique = {part.request_hash: estimate_usd(part, settings) for part in outgoing.parts}
    return {
        "revision": check.revision,
        "customer_names_missing": not customer_masked(settings),
        "rows": rows,
        "parts": parts,
        "unfamiliar": [
            {
                "word": word,
                "rows": list(item.rows),
                "spellings": list(item.spellings),
                "group": groups[word],
            }
            for word, item in unfamiliar.items()
        ],
        "hidden": [
            {
                "word": word,
                "mask": outgoing.masks[word],
                "rows": list(found),
                "manual": word in check.hidden_words,
            }
            for word, found in outgoing.hidden.items()
        ],
        "held": [
            {
                "row_no": item.row_no,
                "reason": item.reason,
                "detail": item.detail,
                "entry": None
                if item.entry is None
                else {"kind": item.entry[0], "text": item.entry[1]},
                "releasable": item.entry is not None,
            }
            for item in outgoing.held
        ],
        "releasable": [
            {"kind": kind, "text": text, "rows": list(found.row_nos), "rows_hash": found.rows_hash}
            for (kind, text), found in outgoing.releasable.items()
            if not found.released
        ],
        "blocked_rows": sorted(outgoing.blocked_rows),
        "totals": {
            "rows": sum(len(part.lines) for part in outgoing.parts),
            "parts": len(outgoing.parts),
            "price_usd": _usd(sum(unique.values(), Decimal(0))),
        },
    }


@router.get("/{check_id}/outgoing")
def get_outgoing(check_id: int, db: Session = Depends(get_db)):
    try:
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    return _outgoing_body(db, check)


@router.put("/{check_id}/outgoing")
def change_outgoing(check_id: int, body: OutgoingBody, db: Session = Depends(get_db)):
    try:
        check = crud_sheets.change_outgoing(
            db,
            check_id,
            revision=body.revision,
            hide=body.hide,
            show=body.show,
            skip=body.skip,
            restore=body.restore,
            settings=settings,
        )
    except crud_sheets.SheetError as err:
        _fail(err)
    return _outgoing_body(db, check)


@router.post("/{check_id}/model")
def send_to_model(
    check_id: int,
    body: HashesBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        crud_sheets.confirm_parts(
            db, check_id, hashes=body.hashes, settings=settings, user=user
        )
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.post("/{check_id}/model/retry")
def retry_model(
    check_id: int,
    body: HashesBody,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        crud_sheets.retry_parts(db, check_id, hashes=body.hashes, settings=settings)
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    return _sheet_body(db, check, user)


@router.post("/{check_id}/outgoing/release")
def release_word(
    check_id: int,
    body: ReleaseBody,
    db: Session = Depends(get_db),
    user: User = Depends(require_admin),
):
    try:
        check = crud_sheets.release_entry(
            db,
            check_id,
            revision=body.revision,
            kind=body.kind,
            text=body.text,
            rows_hash=body.rows_hash,
            user=user,
            settings=settings,
        )
    except crud_sheets.SheetError as err:
        _fail(err)
    return _outgoing_body(db, check)
