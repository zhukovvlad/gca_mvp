"""Проверка ведомости тендера: загрузка и замена файла, объект, удаление, решения
(спека `2026-12-29-tender-sheet-check-design.md` §1, §3.3, §6).

Отправка модели и повтор берут тот же замок, что решения; состояние для экрана
вычисляется при чтении из нынешних частей и строк очереди (§4.3, §4.4).

Каждая правка берёт замок строки проверки и коммитит сама. Файл пишется в хранилище до
коммита и убирается при отказе; прежний файл удаляется после коммита.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session

import config
from config import Settings
from models import (
    ObjectModel,
    SemanticWorkerState,
    SheetCheck,
    SheetDecision,
    SheetDictionaryRelease,
    SheetModelAttempt,
    SheetModelRequest,
    User,
    UserRole,
)
from services import sheet_view
from services.maintenance import purge_files_best_effort
from services.semantic_cost import budget_frees_at
from services.sheet_decisions import (
    Decision,
    DecisionError,
    check_decision,
    row_composition,
)
from services.sheet_outgoing import (
    build_outgoing,
    customer_masked,
    hidden_key,
    sendable_part,
    word_occurs,
)
from services.sheet_parse import (
    NOT_XML_RE,
    ParsedSheet,
    SheetFileError,
    SheetRow,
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


def replace_file(
    db: Session,
    storage: Storage,
    check_id: int,
    *,
    data: bytes,
    filename: str,
    sheet_name: str | None,
    revision: int,
    settings: Settings | None = None,
) -> ReplaceReport:
    """Другой файл той же проверки. Загрузивший прежний: заменить файл вправе любой, а право
    удаления вместе с файлом не переходит. Решение переходит, если ключ замечания не изменился;
    записи решений не удаляются — без замечания с их ключом они не действуют."""
    filename = _clean_filename(filename)
    parsed = _parse(data, filename, sheet_name)
    key = None
    try:
        check = _locked_at(db, check_id, revision)
        before = sheet_view.decided_keys(sheet_view.load_view(db, check))
        old_key = check.file_key
        key = storage.save(data)
        _set_file(check, parsed, data=data, filename=filename)
        check.file_key = key
        check.revision += 1
        check.uploaded_at = sa.func.now()
        db.flush()
        outdate_requests(db, check, settings=settings or config.settings)
        after = sheet_view.decided_keys(sheet_view.load_view(db, check))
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
    db: Session,
    check_id: int,
    *,
    object_id: int | None,
    area: Decimal | None,
    settings: Settings | None = None,
) -> SheetCheck:
    try:
        check = get_check(db, check_id, lock=True)
        if object_id is not None and area is not None:
            raise SheetError(422, "area_invalid")
        _check_target(db, object_id, area)
        check.object_id = object_id
        check.area_manual = area
        db.flush()
        outdate_requests(db, check, settings=settings or config.settings)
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
        _requests_of(db, check_id)  # до каскада: он берёт запросы не по порядку `id`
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


# --- Что уходит модели ------------------------------------------------------

_MAX_HIDDEN = 200


def _composition(row: SheetRow, rows: dict[int, SheetRow]) -> str:
    return json.dumps(row_composition(row, rows), ensure_ascii=False)


def change_outgoing(
    db: Session,
    check_id: int,
    *,
    revision: int,
    hide: Sequence[str] = (),
    show: Sequence[str] = (),
    skip: Sequence[int] = (),
    restore: Sequence[int] = (),
    settings: Settings | None = None,
) -> SheetCheck:
    """Скрыть и вернуть слово, убрать и вернуть строки. Ревизию файла не меняет.

    Слово хранится текстом, строка — своим составом, поэтому всё это действует и на новый
    файл, а одинаковые строки убираются вместе."""
    try:
        check = _locked_at(db, check_id, revision)
        rows = {row.row_no: row for row in rows_from_json(check.rows)}
        if any(row_no not in rows for row_no in (*skip, *restore)):
            raise SheetError(404, "row_not_found")

        words = {hidden_key(word): word for word in check.hidden_words}
        for word in (word.strip() for word in hide):
            if len(word) > _MAX_HIDDEN or not word_occurs(word, list(rows.values())):
                raise SheetError(422, "word_not_found")
            words.setdefault(hidden_key(word), word)
        for word in show:
            words.pop(hidden_key(word), None)

        skipped = {json.dumps(item, ensure_ascii=False): item for item in check.skipped_rows}
        for row_no in skip:
            text = _composition(rows[row_no], rows)
            skipped[text] = json.loads(text)
        for row_no in restore:
            skipped.pop(_composition(rows[row_no], rows), None)

        check.hidden_words = list(words.values())
        check.skipped_rows = list(skipped.values())
        db.flush()
        outdate_requests(db, check, settings=settings or config.settings)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return check


def release_entry(
    db: Session,
    check_id: int,
    *,
    revision: int,
    kind: str,
    text: str,
    rows_hash: str,
    user: User,
    settings: Settings,
) -> SheetCheck:
    """«Это обычное слово»: запись словаря отпущена на показанные строки этой ревизии."""
    try:
        check = _locked_at(db, check_id, revision)
        found = build_outgoing(db, check, settings=settings).releasable.get((kind, text))
        if found is None or found.rows_hash != rows_hash:
            raise SheetError(409, "text_changed")
        db.merge(
            SheetDictionaryRelease(
                check_id=check_id,
                entry_kind=kind,
                entry_text=text,
                revision=revision,
                rows_hash=rows_hash,
                released_by=user.id,
                released_at=sa.func.now(),
            )
        )
        db.commit()
    except Exception:
        db.rollback()
        raise
    return check


# --- Отправка модели --------------------------------------------------------


def _requests_of(db: Session, check_id: int) -> dict[str, SheetModelRequest]:
    """Строки очереди проверки под замком, в порядке `id`."""
    query = (
        sa.select(SheetModelRequest)
        .where(SheetModelRequest.check_id == check_id)
        .order_by(SheetModelRequest.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return {request.request_hash: request for request in db.scalars(query)}


def outdate_requests(db: Session, check: SheetCheck, *, settings: Settings) -> int:
    """Ждущие и неудавшиеся запросы, чьего отпечатка в нынешней сборке нет, — в
    `outdated`. Не коммитит: идёт той же транзакцией, что изменение текста."""
    waiting = db.scalars(
        sa.select(SheetModelRequest)
        .where(
            SheetModelRequest.check_id == check.id,
            SheetModelRequest.status.in_(("pending", "failed")),
        )
        .order_by(SheetModelRequest.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    if not waiting:
        return 0
    parts = sheet_view.cached_outgoing(db, check, settings=settings).parts
    current = {part.request_hash for part in parts}
    gone = [request for request in waiting if request.request_hash not in current]
    for request in gone:
        request.status = "outdated"
    db.flush()
    return len(gone)


def _sendable(db: Session, check: SheetCheck, hashes: Sequence[str], settings: Settings):
    """Нынешняя сборка и названные части; задержанная или изменившаяся — отказ."""
    outgoing = sheet_view.cached_outgoing(db, check, settings=settings)
    parts = {request_hash: sendable_part(outgoing, request_hash) for request_hash in hashes}
    if None in parts.values():
        raise SheetError(409, "text_changed")
    return outgoing, parts


def _require_customer_mask(settings: Settings) -> None:
    if not customer_masked(settings):
        raise SheetError(409, "customer_names_missing")


def confirm_parts(
    db: Session, check_id: int, *, hashes: Sequence[str], settings: Settings, user: User
) -> int:
    """Ставит в очередь части, которые человек видел; возвращает их число. Выключенный
    поток не мешает: части ждут его или ручного прогона.

    Набор названных `new` и `outdated` частей обязан совпасть с нынешним. Части
    `pending`, `running`, `done` и `failed` второй раз не ставятся.

    Raises:
        SheetError: 409 `text_changed` или `customer_names_missing`.
    """
    try:
        check = get_check(db, check_id, lock=True)
        _require_customer_mask(settings)
        outgoing, parts = _sendable(db, check, hashes, settings)
        requests = _requests_of(db, check_id)

        def waiting(request_hash: str) -> bool:
            request = requests.get(request_hash)
            return request is None or request.status == "outdated"

        expected = {
            part.request_hash
            for part in outgoing.parts
            if part.request_hash not in outgoing.blocked_parts and waiting(part.request_hash)
        }
        confirmed = [request_hash for request_hash in parts if waiting(request_hash)]
        if set(confirmed) != expected:
            raise SheetError(409, "text_changed")
        for request_hash in confirmed:
            request = requests.get(request_hash)
            if request is None:
                request = SheetModelRequest(check_id=check_id, request_hash=request_hash)
                db.add(request)
            request.body = parts[request_hash].body
            request.status = "pending"
            request.attempts = 0
            request.next_attempt_at = sa.func.now()
            request.confirmed_by = user.id
            request.confirmed_at = sa.func.now()
        db.commit()
    except Exception:
        db.rollback()
        raise
    return len(confirmed)


def retry_parts(db: Session, check_id: int, *, hashes: Sequence[str], settings: Settings) -> int:
    """Повтор неудавшихся: текст тот же, подтверждение прежнее, счётчик попыток с нуля.
    Неудавшаяся часть, задержанная последней проверкой, уходит в `outdated`, и это
    сохраняется вместе с отказом: иначе повтор всего набора отказывал бы всегда.

    Raises:
        SheetError: 409 `text_changed`, `wrong_status` или `customer_names_missing`.
    """
    try:
        check = get_check(db, check_id, lock=True)
        _require_customer_mask(settings)
        outgoing = sheet_view.cached_outgoing(db, check, settings=settings)
        parts = {request_hash: sendable_part(outgoing, request_hash) for request_hash in hashes}
        requests = _requests_of(db, check_id)
        held = [request_hash for request_hash, part in parts.items() if part is None]
        if held:
            for request_hash in held:
                if request_hash in requests and requests[request_hash].status == "failed":
                    requests[request_hash].status = "outdated"
            db.commit()
            raise SheetError(409, "text_changed")
        if any(h not in requests or requests[h].status != "failed" for h in parts):
            raise SheetError(409, "wrong_status")
        for request_hash, part in parts.items():
            request = requests[request_hash]
            request.body = part.body
            request.status = "pending"
            request.attempts = 0
            request.next_attempt_at = sa.func.now()
        db.commit()
    except Exception:
        db.rollback()
        raise
    return len(parts)


@dataclass(frozen=True)
class ModelState:
    """Счётчики нынешних частей; их сумма без `total` равна `total`. У ведомости без единого
    запроса части не собираются: `total`, `needs_confirm` и `price_usd` — None."""

    total: int | None
    done: int
    running: int
    queued: int
    waiting_budget: int
    budget_frees_at: datetime | None
    needs_confirm: int | None
    never_sent: bool
    failed: int
    failed_hashes: tuple[str, ...]
    price_usd: Decimal | None  # частей, ждущих подтверждения
    retry_price_usd: Decimal
    worker_on: bool
    #: Названия заказчика не заданы: ни отправить, ни захватить нельзя.
    customer_names_missing: bool


def model_state(
    db: Session, check: SheetCheck, *, settings: Settings, now: datetime
) -> ModelState:
    """Состояние для экрана. «Ждёт денег» не хранится: пауза каталога, нехватка суточного
    бюджета на резерв или отсрочка после отказа провайдера по деньгам. При выключенном
    потоке и без названий заказчика денег никто не ждёт: ждущие части — `queued`.

    Сборка текста занимает секунды, поэтому без запросов её нет: цену показывает окно
    отправляемого."""
    missing = not customer_masked(settings)
    requests = {
        request_hash: (status, next_attempt_at)
        for request_hash, status, next_attempt_at in db.execute(
            sa.select(
                SheetModelRequest.request_hash,
                SheetModelRequest.status,
                SheetModelRequest.next_attempt_at,
            ).where(SheetModelRequest.check_id == check.id)
        )
    }
    if not requests:
        return ModelState(
            total=None,
            done=0,
            running=0,
            queued=0,
            waiting_budget=0,
            budget_frees_at=None,
            needs_confirm=None,
            never_sent=True,
            failed=0,
            failed_hashes=(),
            price_usd=None,
            retry_price_usd=Decimal(0),
            worker_on=settings.RUN_SHEET_CHECK_WORKER,
            customer_names_missing=missing,
        )
    parts = sheet_view.parts_of(db, check, settings=settings)
    pause = db.scalar(
        sa.select(SemanticWorkerState.budget_paused_until).where(SemanticWorkerState.id == 1)
    )
    paused = pause is not None and now < pause
    refused = db.scalar(
        sa.select(SheetModelAttempt.outcome)
        # Попытка ручного прогона (резерв 0) — не вызов провайдера.
        .where(SheetModelAttempt.finished_at.is_not(None), SheetModelAttempt.reserve_usd > 0)
        # Последний начатый: ответ раннего вызова приходит и после отказа позднему.
        .order_by(SheetModelAttempt.started_at.desc(), SheetModelAttempt.id.desc())
        .limit(1)
    ) == "budget_refused"

    counts = dict.fromkeys(("done", "running", "queued", "waiting_budget", "failed"), 0)
    unsent: dict[str, Decimal] = {}
    failed: dict[str, Decimal] = {}
    needs_confirm = 0
    frees: dict[Decimal, datetime | None] = {}
    moments: list[datetime] = []
    for part in parts:
        status, next_attempt_at = requests.get(part.request_hash, ("outdated", None))
        if status == "outdated":
            needs_confirm += 1
            unsent[part.request_hash] = part.price_usd
            continue
        if status == "failed":
            failed[part.request_hash] = part.price_usd
        if status != "pending":
            counts[status] += 1
            continue
        if missing or not settings.RUN_SHEET_CHECK_WORKER:
            counts["queued"] += 1
            continue
        reserve = part.reserve_usd
        if reserve not in frees:
            frees[reserve] = budget_frees_at(
                db, reserve=reserve, budget=settings.SEMANTIC_DAILY_BUDGET_USD, now=now
            )
        free = frees[reserve]
        if not (paused or free is None or free > now or (refused and next_attempt_at > now)):
            counts["queued"] += 1
            continue
        counts["waiting_budget"] += 1
        if free is not None:
            moments.append(max(free, next_attempt_at, pause if paused else now, now))

    return ModelState(
        total=len(parts),
        budget_frees_at=min(moments, default=None),
        needs_confirm=needs_confirm,
        never_sent=False,
        failed_hashes=tuple(failed),
        price_usd=sum(unsent.values(), Decimal(0)),
        retry_price_usd=sum(failed.values(), Decimal(0)),
        worker_on=settings.RUN_SHEET_CHECK_WORKER,
        customer_names_missing=missing,
        **counts,
    )
