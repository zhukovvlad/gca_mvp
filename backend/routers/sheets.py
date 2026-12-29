"""Проверка ведомости тендера до рассылки (спека `2026-12-29-tender-sheet-check-design.md`
§6): список, загрузка, проверка, замена файла, объект, решения, скачивание.

Читает и правит любой вошедший; удаляет загрузивший или `admin`. Правила замечаний
отдаются кодом — тексты пишет фронт. Количества и площади — строками.
"""
from __future__ import annotations

import logging
from collections.abc import Iterable, Sequence
from pathlib import PurePosixPath
from typing import Literal

import sqlalchemy as sa
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, defer

from auth import get_current_user
from config import settings
from crud import sheets as crud_sheets
from crud.common import DomainError, iso
from database import get_db
from models import ObjectModel, SheetCheck, SheetDecision, User
from responses import xlsx_response
from routers.domain_errors import raise_domain_error
from routers.estimates import _read_within_limit
from services import sheet_view
from services.sheet_file import apply_edits, changes_book
from services.sheet_parse import SheetRow, number_text, parse_number, rows_from_json
from services.sheet_rules import Article, Finding, article_code, article_label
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


def _sheet_body(db: Session, check: SheetCheck, user: User) -> dict:
    view = sheet_view.load_view(db, check)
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

    return {
        **_head(check, _objects(db, [check.object_id]), emails, user),
        "sheet_name": check.sheet_name,
        "looks_like_offer": bool(check.layout.get("looks_like_offer")),
        "work_rows": sum(row.kind == "work" for row in rows),
        "parts": [section(row) for row in parts],
        "sections": [{**section(row), "part": row.part} for row in top],
        "counts": _counts(view.counts),
        "groups": groups,
    }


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
    counts = sheet_view.load_counts(db, checks)
    objects = _objects(db, [check.object_id for check in checks])
    emails = _emails(db, [check.uploaded_by for check in checks])
    return [
        {**_head(check, objects, emails, user), "counts": _counts(counts[check.id])}
        for check in checks
    ]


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
            db, check_id, object_id=body.object_id, area=_area(body.area)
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
    edits = sheet_view.edits_of(sheet_view.load_view(db, check), check)
    return xlsx_response(apply_edits(data, check.sheet_name, edits), check.filename)


@router.get("/{check_id}/changes")
def download_changes(check_id: int, db: Session = Depends(get_db)):
    try:
        check = crud_sheets.get_check(db, check_id)
    except crud_sheets.SheetError as err:
        _fail(err)
    view = sheet_view.load_view(db, check)
    records = {
        record.item_key: record
        for record in db.scalars(
            sa.select(SheetDecision).where(SheetDecision.check_id == check_id)
        )
    }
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
    return xlsx_response(content, f"Правки — {stem}.xlsx")
