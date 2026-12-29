"""Проверка ведомости тендера: загрузка и замена файла, объект, удаление, решения
(спека `2026-12-29-tender-sheet-check-design.md` §1, §3.3, §6).

Каждая правка берёт замок строки проверки и коммитит сама. Файл пишется в хранилище до
коммита и убирается при отказе; прежний файл удаляется после коммита.
"""
from __future__ import annotations

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import ObjectModel, SheetCheck, SheetDecision, User, UserRole
from services import sheet_view
from services.maintenance import purge_files_best_effort
from services.sheet_decisions import Decision, DecisionError, check_decision
from services.sheet_parse import (
    NOT_XML_RE,
    ParsedSheet,
    SheetFileError,
    parse_sheet,
    rows_from_json,
    rows_to_json,
)
from storage import Storage

_MAX_FILENAME = 200
#: Площадь от миллиарда м² — опечатка, а не объект.
_MAX_AREA = Decimal("1e9")
_PURGE_CONTEXT = "Ведомость"


class SheetError(Exception):
    def __init__(self, status: int, code: str, details: dict | None = None):
        super().__init__(code)
        self.status = status
        self.code = code
        self.details = details or {}


@dataclass(frozen=True)
class ReplaceReport:
    kept: int
    dropped: int


def can_delete(check: SheetCheck, user: User) -> bool:
    return user.role == UserRole.admin or check.uploaded_by == user.id


def get_check(db: Session, check_id: int, *, lock: bool = False) -> SheetCheck:
    query = sa.select(SheetCheck).where(SheetCheck.id == check_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    check = db.execute(query).scalar_one_or_none()
    if check is None:
        raise SheetError(404, "not_found")
    return check


def _locked_at(db: Session, check_id: int, revision: int) -> SheetCheck:
    check = get_check(db, check_id, lock=True)
    if check.revision != revision:
        raise SheetError(409, "sheet_changed")
    return check


def _check_target(db: Session, object_id: int | None, area: Decimal | None) -> None:
    if area is not None:
        if object_id is not None or not area.is_finite() or not 0 < area < _MAX_AREA:
            raise SheetError(422, "area_invalid")
    elif object_id is not None and db.get(ObjectModel, object_id) is None:
        raise SheetError(422, "object_not_found")


def _clean_filename(filename: str) -> str:
    name = NOT_XML_RE.sub("", filename.replace("\\", "/").rsplit("/", 1)[-1])
    name = "".join(char for char in name if char.isprintable()).strip()
    if len(name) > _MAX_FILENAME:
        name = name[: _MAX_FILENAME - 5] + name[-5:]
    return name


def _parse(data: bytes, filename: str, sheet_name: str | None) -> ParsedSheet:
    if not filename.lower().endswith(".xlsx"):
        raise SheetError(422, "not_xlsx")
    try:
        return parse_sheet(data, sheet_name)
    except SheetFileError as exc:
        raise SheetError(422, exc.code, exc.details) from exc


def _set_file(check: SheetCheck, parsed: ParsedSheet, *, data: bytes, filename: str) -> None:
    check.filename = filename
    check.file_sha256 = hashlib.sha256(data).hexdigest()
    check.size_bytes = len(data)
    check.sheet_name = parsed.sheet_name
    check.layout = parsed.layout
    check.rows = rows_to_json(parsed.rows)


def create_check(
    db: Session,
    storage: Storage,
    *,
    data: bytes,
    filename: str,
    sheet_name: str | None,
    object_id: int | None,
    area: Decimal | None,
    user: User,
) -> SheetCheck:
    _check_target(db, object_id, area)
    filename = _clean_filename(filename)
    parsed = _parse(data, filename, sheet_name)
    key = storage.save(data)
    try:
        check = SheetCheck(
            object_id=object_id, area_manual=area, file_key=key, uploaded_by=user.id
        )
        _set_file(check, parsed, data=data, filename=filename)
        db.add(check)
        db.commit()
    except Exception:
        db.rollback()
        purge_files_best_effort(storage, [key], context=_PURGE_CONTEXT)
        raise
    return check


def _decided_keys(view: sheet_view.SheetView) -> dict[str, int]:
    """Ключи действующих решений и строка замечания каждого."""
    return {
        key: finding.row_no
        for group in view.groups
        for finding, key, decision in zip(
            group.findings, group.keys, group.decisions, strict=True
        )
        if decision is not None
    }


def replace_file(
    db: Session,
    storage: Storage,
    check_id: int,
    *,
    data: bytes,
    filename: str,
    sheet_name: str | None,
    revision: int,
) -> ReplaceReport:
    """Другой файл той же проверки. Загрузивший прежний: заменить файл вправе любой, а право
    удаления вместе с файлом не переходит. Решение переходит, если ключ замечания не изменился;
    записи решений не удаляются — без замечания с их ключом они не действуют."""
    filename = _clean_filename(filename)
    parsed = _parse(data, filename, sheet_name)
    key = None
    try:
        check = _locked_at(db, check_id, revision)
        before = _decided_keys(sheet_view.load_view(db, check))
        old_key = check.file_key
        key = storage.save(data)
        _set_file(check, parsed, data=data, filename=filename)
        check.file_key = key
        check.revision += 1
        check.uploaded_at = sa.func.now()
        after = _decided_keys(sheet_view.load_view(db, check))
        for item_key, row_no in after.items():
            db.execute(
                sa.update(SheetDecision)
                .where(SheetDecision.check_id == check_id, SheetDecision.item_key == item_key)
                .values(row_no=row_no)
            )
        db.commit()
    except Exception:
        db.rollback()
        if key is not None:
            purge_files_best_effort(storage, [key], context=_PURGE_CONTEXT)
        raise
    purge_files_best_effort(storage, [old_key], context=_PURGE_CONTEXT)
    return ReplaceReport(kept=len(after), dropped=len(before.keys() - after.keys()))


def set_target(
    db: Session, check_id: int, *, object_id: int | None, area: Decimal | None
) -> SheetCheck:
    try:
        check = get_check(db, check_id, lock=True)
        if object_id is not None and area is not None:
            raise SheetError(422, "area_invalid")
        _check_target(db, object_id, area)
        check.object_id = object_id
        check.area_manual = area
        db.commit()
    except Exception:
        db.rollback()
        raise
    return check


def delete_check(db: Session, storage: Storage, check_id: int, *, user: User) -> None:
    try:
        check = get_check(db, check_id, lock=True)
        if not can_delete(check, user):
            raise SheetError(403, "forbidden")
        key = check.file_key
        db.delete(check)
        db.commit()
    except Exception:
        db.rollback()
        raise
    purge_files_best_effort(storage, [key], context=_PURGE_CONTEXT)


def write_decisions(
    db: Session,
    check_id: int,
    *,
    items: Sequence[str],
    action: str,
    value: str | None,
    revision: int,
    user: User,
) -> None:
    """Решение по всем названным ключам — одной транзакцией или никак."""
    keys = list(dict.fromkeys(items))
    try:
        check = _locked_at(db, check_id, revision)
        view = sheet_view.load_view(db, check)
        found = {}
        existing = {}
        for group in view.groups:
            for finding, key, decision in zip(
                group.findings, group.keys, group.decisions, strict=True
            ):
                found[key] = (group.id, finding)
                if decision is not None:
                    existing[key] = (finding, decision)
        if not keys or any(key not in found for key in keys):
            raise SheetError(404, "item_not_found")
        if len({found[key][0] for key in keys}) > 1 and any(
            found[key][1].kind == "question" for key in keys
        ):
            raise SheetError(422, "question_needs_answer")

        rows = {row.row_no: row for row in rows_from_json(check.rows)}
        articles = sheet_view.load_articles(db)
        records = []
        for key in keys:
            finding = found[key][1]
            try:
                written = check_decision(
                    Decision(key, action, value),
                    finding,
                    rows[finding.row_no],
                    list(existing.values()),
                    articles=articles,
                )
            except DecisionError as exc:
                status = 409 if exc.code in ("overlapping_edit", "cell_answered") else 422
                raise SheetError(status, exc.code) from exc
            existing[key] = (finding, Decision(key, action, written))
            records.append(
                SheetDecision(
                    check_id=check_id,
                    item_key=key,
                    kind=finding.kind,
                    row_no=finding.row_no,
                    cell=finding.column,
                    fragment=finding.fragment,
                    action=action,
                    value=written,
                    decided_by=user.id,
                )
            )
        _delete_decisions(db, check_id, keys)
        db.add_all(records)
        db.commit()
    except Exception:
        db.rollback()
        raise


def _delete_decisions(db: Session, check_id: int, keys: Sequence[str]) -> int:
    return db.execute(
        sa.delete(SheetDecision)
        .where(SheetDecision.check_id == check_id, SheetDecision.item_key.in_(keys))
        .execution_options(synchronize_session="fetch")
    ).rowcount


def undo_decisions(db: Session, check_id: int, *, items: Sequence[str], revision: int) -> None:
    keys = list(dict.fromkeys(items))
    try:
        _locked_at(db, check_id, revision)
        if not keys or _delete_decisions(db, check_id, keys) != len(keys):
            raise SheetError(404, "item_not_found")
        db.commit()
    except Exception:
        db.rollback()
        raise
