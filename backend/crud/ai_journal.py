"""«Журнал ИИ»: чтение списка и записи, отмена склейки и приравнивания, «вернуть
автоматику» (спека упрощения каталога §2.6, §2.7).

Запись — строка `catalog_auto_actions`; её пишут сами автодействия (`services/ai_journal.py`).
Здесь запись читается человеком и исправляется:

- `undo` склейки (`composite`): значение теряет части и становится простым с исходным
  текстом, контексты остаются на нём, пишется вето состава;
- `undo` приравнивания (`equated`): заводится простое значение из текста, контексты записи
  переходят на него, пара «текст -> значение» пишется как «не дубль»;
- `undo` автоделения (`split`): нынешние члены частей возвращаются в исходный контекст,
  снимаются правила записи, контекст снова «к делению» и получает пометку «автоделение не
  трогает»; недоступна после ручной правки частей (`journal_undo_locked`, в ответе `locked_by`);
- `resplit`: та же отмена без пометки и задание автоделения с заданным уровнем;
- `restore-auto`: снимает решение, которое записала отмена (`payload.undo_decision`) —
  вето вместе с частями, «не дубль» либо пометку «автоделение не трогает», — и ставит
  `restored_at`. Исправление значения он не откатывает: пометка снимается, а не исправление.

`undo` записи `value_added` (слияние идёт через схему значений) здесь отказывает кодом
`journal_undo_not_applicable`; так же — запись `merge_back` (слияние в корень автоделением,
действий у неё нет) и «вернуть автоматику» на записи, отменённой автоматикой переделения
(`undone.by = "auto_resplit"`: действует новая запись, вернуть нечего).

Записи значений идут через `services/schema_edit.py` (правка схемы на месте), а не прямыми
`UPDATE`: список значений, варианты и очередь заданий сверяются там. Отказ отмены ничего не
оставляет: операция идёт в savepoint. Функции ничего не коммитят: транзакцией владеет
вызывающий. Чтение не пишет.
"""
from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, Literal, TypedDict

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from config import settings as app_settings
from crud.common import DomainError, iso
from crud.semantic_queue import _path_list, _verdicts
from models import (
    AUTO_ACTION_KINDS,
    UNDO_BY_AUTO_RESPLIT,
    CatalogAutoAction,
    CatalogContext,
    CatalogPosition,
    CompositeVeto,
    ContextBucket,
    ContextParameterValue,
    FamilyParameter,
    FamilyParameterValue,
    FamilySource,
    FamilySuggestion,
    FamilyWave,
    SemanticEvent,
    SemanticJob,
    UnitOfMeasure,
    User,
    ValueNotDuplicate,
    WorkFamily,
)
from services import auto_split, schema_edit
from services.context_operations import ContextOperationError
from services.family_change import (
    UnitHashes,
    clear_pending,
    request_family_change,
    threshold_for,
    thresholds_from,
)
from services.family_pins import lock_context, remove_bans_of_action, set_ban, set_pin
from services.human_decisions import add_not_duplicate, add_veto
from services.semantic_events import record_event
from services.semantic_reconcile import reconcile_or_defer
from services.semantic_request import load_request_material
from services.work_families import WorkFamilyError
from services.work_variants import REFUSE_PARAMETER_NOT_FOUND, REFUSE_VALUE_NOT_FOUND, normalize_value

REFUSE_JOURNAL_NOT_FOUND = "journal_not_found"
REFUSE_JOURNAL_UNDONE = "journal_already_undone"
REFUSE_JOURNAL_UNDO_NOT_APPLICABLE = "journal_undo_not_applicable"
REFUSE_JOURNAL_UNDO_CONFLICT = "journal_undo_conflict"
REFUSE_JOURNAL_NOT_UNDONE = "journal_not_undone"
REFUSE_JOURNAL_ALREADY_RESTORED = "journal_already_restored"
REFUSE_JOURNAL_UNDO_LOCKED = "journal_undo_locked"
REFUSE_JOURNAL_RESPLIT_NO_GROUPS = "journal_resplit_no_groups"
REFUSE_JOURNAL_RESPLIT_UNAVAILABLE = "journal_resplit_unavailable"

JournalState = Literal["active", "undone", "locked"]

#: Кто запер отмену записи семейного вида (спека пересмотра семей §7.2): человек после записи,
#: более поздний ответ ИИ, либо состояние контекста уже не то, что оставила запись.
FamilyLockReason = Literal["human", "later_ai", "state_changed"]

#: Семейные виды: отмена и «вернуть автоматику» идут через назначение семьи контексту.
FAMILY_KINDS = ("family_assigned", "family_changed")

#: Виды, чью отмену умеет этот модуль.
_UNDOABLE = ("composite", "equated", "split", *FAMILY_KINDS)


class JournalUndone(TypedDict):
    """Кто и когда отменил запись. `by = "user"` — человек (`by_email` — его адрес, `action_id`
    пуст); `by = "auto_resplit"` — автоматика переделения (адреса нет, `action_id` — новая запись
    `split` либо `merge_back`, спека разбиения по разделам §10)."""

    at: str
    by_email: str | None
    by: Literal["user", "auto_resplit"]
    action_id: int | None


class JournalItem(TypedDict, total=False):
    id: int
    kind: str
    created_at: str
    family: dict
    context: dict | None
    parameter: dict | None
    value: dict | None
    text: str | None
    summary_values: list[str]
    state: JournalState
    undo: dict
    undone: JournalUndone | None
    restored_at: str | None
    details: dict
    change: dict
    wave: dict | None


def _refuse(status_code: int, code: str, detail: str) -> DomainError:
    return DomainError(status_code, detail, code=code)


def _not_found(item_id: int) -> DomainError:
    return _refuse(404, REFUSE_JOURNAL_NOT_FOUND, f"запись журнала {item_id} не найдена")


# ---------------------------------------------------------------------------
#  Чтение
# ---------------------------------------------------------------------------

def _rows_statement():
    """Запись журнала со всем, что нужно показать, одним запросом: только скаляры,
    ни одной ленивой связи."""
    return (
        sa.select(
            CatalogAutoAction.id,
            CatalogAutoAction.kind,
            CatalogAutoAction.family_id,
            CatalogAutoAction.context_id,
            CatalogAutoAction.parameter_id,
            CatalogAutoAction.value_id,
            CatalogAutoAction.payload,
            CatalogAutoAction.created_at,
            CatalogAutoAction.undone_at,
            CatalogAutoAction.restored_at,
            WorkFamily.title.label("family_title"),
            CatalogPosition.standard_job_title.label("context_title"),
            FamilyParameter.name.label("parameter_name"),
            FamilyParameterValue.value.label("value_text"),
            User.email.label("undone_by_email"),
        )
        .select_from(CatalogAutoAction)
        .join(WorkFamily, WorkFamily.id == CatalogAutoAction.family_id)
        .outerjoin(CatalogContext, CatalogContext.id == CatalogAutoAction.context_id)
        .outerjoin(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .outerjoin(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .outerjoin(FamilyParameter, FamilyParameter.id == CatalogAutoAction.parameter_id)
        .outerjoin(FamilyParameterValue, FamilyParameterValue.id == CatalogAutoAction.value_id)
        .outerjoin(User, User.id == CatalogAutoAction.undone_by)
    )


def _escape_ilike(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _locked_ids(db: Session) -> dict[int, Any]:
    """Замки отмены всех неотменённых записей: `{id записи: замок}`. У `split` замок — словарь
    события, у семейных видов — `FamilyLockReason`."""
    rows = db.execute(
        sa.select(CatalogAutoAction.id, CatalogAutoAction.created_at, CatalogAutoAction.payload)
        .where(CatalogAutoAction.kind == "split", CatalogAutoAction.undone_at.is_(None))
    ).all()
    locks: dict[int, Any] = dict(
        auto_split.split_locks(
            db, [(row.id, row.created_at, auto_split._part_ids(row.payload)) for row in rows]
        )
    )
    family_rows = db.execute(
        sa.select(
            CatalogAutoAction.id, CatalogAutoAction.kind, CatalogAutoAction.context_id,
            CatalogAutoAction.created_at, CatalogAutoAction.payload,
        ).where(CatalogAutoAction.kind.in_(FAMILY_KINDS), CatalogAutoAction.undone_at.is_(None))
    ).all()
    locks.update(family_action_locks(db, family_rows))
    return locks


#: События контекста, после которых отмена семейной записи заперта (спека §7.2).
_FAMILY_LOCK_EVENTS = (
    "context_family_assigned", "context_family_pending", "context_family_pinned",
)


def _event_lock(event: Any, suggestion_id: int) -> FamilyLockReason | None:
    """Что значит событие после записи по происхождению (`payload.source`), а не по автору."""
    payload = event.payload
    if event.event_type == "context_family_pinned":
        return "human"
    if event.event_type == "context_family_pending" and payload.get("outcome") != "set":
        return None
    source = payload.get("source")
    if source in (FamilySource.manual.value, FamilySource.suggestion.value):
        return "human"
    if source == FamilySource.auto_suggestion.value and payload.get("suggestion_id") != suggestion_id:
        return "later_ai"
    return None


def _after(event: Any, row: Any) -> bool:
    """Событие позже записи: по `id` относительно события-якоря записи (порядок фиксации), у
    записи без якоря - по времени."""
    anchor = row.payload.get("event_id")
    if anchor is not None:
        return event.id > anchor
    return event.created_at > row.created_at


def family_action_locks(db: Session, rows: Sequence[Any]) -> dict[int, FamilyLockReason]:
    """Замки отмены записей семейных видов одним набором запросов (спека §7.2): `rows` несут
    `id`, `kind`, `context_id`, `created_at`, `payload`. В ответе только запертые записи.

    Заперта: после `created_at` у контекста есть событие человека (`manual` / `suggestion`,
    закрепление) - `human`; событие автоматики другого ответа - `later_ai`; собственное ожидание
    записи (тот же `suggestion_id`) её не запирает. Событий нет, но состояние контекста не то, что
    оставила запись (семью поглотило слияние), - `state_changed`. «После записи» - события с `id`
    больше `payload.event_id` (событие, записанное правилом вместе с записью): `created_at` -
    начало транзакции, а не порядок фиксации."""
    entries = [r for r in rows if r.kind in FAMILY_KINDS and r.context_id is not None]
    if not entries:
        return {}
    context_ids = sorted({r.context_id for r in entries})
    anchors = [r.payload.get("event_id") for r in entries]
    unanchored = [r.created_at for r, anchor in zip(entries, anchors, strict=False) if anchor is None]
    bound = []
    if all(anchor is not None for anchor in anchors):
        bound.append(SemanticEvent.id > min(anchors))
    else:
        bound.append(SemanticEvent.id > min((a for a in anchors if a is not None), default=0))
        bound.append(SemanticEvent.created_at > min(unanchored))
    events = db.execute(
        sa.select(
            SemanticEvent.id, SemanticEvent.context_id, SemanticEvent.event_type,
            SemanticEvent.created_at, SemanticEvent.payload,
        )
        .where(
            SemanticEvent.context_id.in_(context_ids),
            SemanticEvent.event_type.in_(_FAMILY_LOCK_EVENTS),
            sa.or_(*bound),
        )
        .order_by(SemanticEvent.id)
    ).all()
    by_context: dict[int, list] = {}
    for event in events:
        by_context.setdefault(event.context_id, []).append(event)
    contexts = {
        c.id: c
        for c in db.execute(
            sa.select(
                CatalogContext.id, CatalogContext.work_family_id, CatalogContext.family_source,
                CatalogContext.pending_family_id, CatalogContext.pending_family_source,
                CatalogContext.pending_suggestion_id,
            ).where(CatalogContext.id.in_(context_ids))
        )
    }
    locks: dict[int, FamilyLockReason] = {}
    auto = FamilySource.auto_suggestion.value
    for row in entries:
        payload = row.payload
        reasons = {
            reason
            for event in by_context.get(row.context_id, ())
            if _after(event, row)
            for reason in [_event_lock(event, payload.get("suggestion_id"))]
            if reason is not None
        }
        if "human" in reasons:
            locks[row.id] = "human"
        elif reasons:
            locks[row.id] = "later_ai"
        else:
            context = contexts.get(row.context_id)
            to_id = payload.get("to_family_id")
            waiting = (
                row.kind == "family_changed"
                and payload.get("via_pending")
                and context is not None
                and context.pending_family_id == to_id
                and context.pending_family_source == auto
                and context.pending_suggestion_id == payload.get("suggestion_id")
                and context.work_family_id == payload.get("from_family_id")
            )
            current = (
                context is not None
                and context.work_family_id == to_id
                and context.family_source == auto
            )
            if not (waiting or current):
                locks[row.id] = "state_changed"
    return locks


def family_action_lock(db: Session, row: CatalogAutoAction) -> FamilyLockReason | None:
    """Замок отмены одной записи семейного вида (см. `family_action_locks`); `None` - не заперта
    (в том числе запись не семейного вида или уже отменённая)."""
    if row.undone_at is not None:
        return None
    return family_action_locks(db, [row]).get(row.id)


def wave_id_of(column=CatalogAutoAction.payload):
    """Волна записи семейного вида (`payload.wave_id`, спека пересмотра семей §7.1) как число;
    JSON `null` и отсутствие ключа дают SQL `NULL`."""
    return column["wave_id"].astext.cast(sa.BigInteger)


def _conditions(
    *, family_id: int | None, state: str | None, q: str | None,
    locked: Collection[int] = (), wave_id: int | None = None,
) -> list:
    """Отборы, общие для страницы и счётчиков (все, кроме вида). `locked` — записи с замком
    отмены (нужны только отборам `active` и `locked`); `wave_id` — записи одной волны."""
    conditions: list = []
    if family_id is not None:
        conditions.append(CatalogAutoAction.family_id == family_id)
    if wave_id is not None:
        conditions.append(wave_id_of() == wave_id)
    if state == "active":
        conditions.append(CatalogAutoAction.undone_at.is_(None))
        conditions.append(CatalogAutoAction.id.not_in(list(locked)))
    elif state == "undone":
        conditions.append(CatalogAutoAction.undone_at.is_not(None))
    elif state == "locked":
        # `locked` бывает только у неотменённого `split` (спека §2.5).
        conditions.append(CatalogAutoAction.id.in_(list(locked)))
    if q:
        pattern = f"%{_escape_ilike(q)}%"
        conditions.append(
            sa.or_(
                CatalogAutoAction.payload["text"].astext.ilike(pattern, escape="\\"),
                WorkFamily.title.ilike(pattern, escape="\\"),
                FamilyParameterValue.value.ilike(pattern, escape="\\"),
            )
        )
    return conditions


def _summary_values(row: Any, part_texts: dict[int, str]) -> list[str]:
    payload = row.payload
    if row.kind == "composite":
        return [part_texts[part_id] for part_id in payload.get("part_ids", []) if part_id in part_texts]
    if row.kind == "equated":
        return [payload["text"], row.value_text] if row.value_text is not None else [payload["text"]]
    if row.kind == "value_added":
        return [payload["text"]]
    if row.kind == "merge_back":
        return [part_texts[value_id] for value_id in payload.get("value_ids", []) if value_id in part_texts]
    return [group["title"] for group in payload.get("groups", [])]


def _undone(row: Any) -> JournalUndone | None:
    """Отмена записи: человек (адрес и время) либо автоматика переделения с маркером
    `payload.undo_decision.by` и ссылкой на новую запись."""
    if row.undone_at is None:
        return None
    decision = row.payload.get("undo_decision") or {}
    if decision.get("by") == UNDO_BY_AUTO_RESPLIT:
        return {
            "at": iso(row.undone_at), "by_email": None, "by": "auto_resplit",
            "action_id": decision.get("action_id"),
        }
    return {"at": iso(row.undone_at), "by_email": row.undone_by_email, "by": "user", "action_id": None}


def _item(
    row: Any, part_texts: dict[int, str], locks: dict[int, Any] | None = None,
    titles: dict[int, str] | None = None, wave_units: dict[int, str | None] | None = None,
) -> JournalItem:
    undone = row.undone_at is not None
    locked_by = None if undone else (locks or {}).get(row.id)
    if row.kind == "split":
        undoable = not undone and locked_by is None
    elif row.kind in FAMILY_KINDS:
        undoable = not undone and locked_by is None and row.context_id is not None
    else:
        undoable = (
            row.kind in _UNDOABLE
            and not undone
            and row.parameter_id is not None
            and row.value_id is not None
        )
    item: JournalItem = {
        "id": row.id,
        "kind": row.kind,
        "created_at": iso(row.created_at),
        "family": {"id": row.family_id, "title": row.family_title},
        "context": (
            None if row.context_id is None
            else {"id": row.context_id, "title": row.context_title}
        ),
        "parameter": (
            None if row.parameter_id is None
            else {"id": row.parameter_id, "name": row.parameter_name}
        ),
        "value": (
            None if row.value_id is None or row.value_text is None
            else {"id": row.value_id, "text": row.value_text}
        ),
        "text": row.payload.get("text"),
        "summary_values": _summary_values(row, part_texts),
        "state": "undone" if undone else ("locked" if locked_by is not None else "active"),
        "undo": {"available": undoable, "locked_by": locked_by},
        "undone": _undone(row),
        "restored_at": iso(row.restored_at),
    }
    if row.kind in FAMILY_KINDS:
        item["change"] = _change(row.payload, titles or {})
        wave_id = row.payload.get("wave_id")
        item["wave"] = (
            None if wave_id is None
            else {"wave_id": wave_id, "unit_code": (wave_units or {}).get(wave_id)}
        )
    return item


def _change(payload: dict, titles: dict[int, str]) -> dict:
    """«Было -> стало» записи семейного вида: семьи с названиями и основание правила."""
    from_id, to_id = payload.get("from_family_id"), payload.get("to_family_id")
    return {
        "from_family": None if from_id is None else {"id": from_id, "title": titles.get(from_id)},
        "to_family": {"id": to_id, "title": titles.get(to_id)},
        "suggestion_id": payload.get("suggestion_id"),
        "confidence": payload.get("confidence"),
        "threshold": payload.get("threshold"),
        "wave_id": payload.get("wave_id"),
        "via_pending": payload.get("via_pending", False),
        "undo_decision": payload.get("undo_decision"),
    }


def _family_titles(db: Session, rows: Sequence[Any]) -> dict[int, str]:
    ids = {
        family_id
        for row in rows
        if row.kind in FAMILY_KINDS
        for family_id in (row.payload.get("from_family_id"), row.payload.get("to_family_id"))
        if family_id is not None
    }
    if not ids:
        return {}
    return dict(
        db.execute(sa.select(WorkFamily.id, WorkFamily.title).where(WorkFamily.id.in_(ids))).all()
    )


def _wave_units(db: Session, rows: Sequence[Any]) -> dict[int, str | None]:
    """Код единицы волны каждой записи семейного вида: подпись «· волна м» (спека §7.2)."""
    ids = {
        row.payload["wave_id"]
        for row in rows
        if row.kind in FAMILY_KINDS and row.payload.get("wave_id") is not None
    }
    if not ids:
        return {}
    return dict(
        db.execute(
            sa.select(FamilyWave.id, UnitOfMeasure.code)
            .outerjoin(UnitOfMeasure, UnitOfMeasure.id == FamilyWave.unit_id)
            .where(FamilyWave.id.in_(ids))
        ).all()
    )


def _part_texts(db: Session, rows: list[Any]) -> dict[int, str]:
    ids = {
        part_id
        for row in rows
        if row.kind == "composite"
        for part_id in row.payload.get("part_ids", [])
    } | {
        value_id
        for row in rows
        if row.kind == "merge_back"
        for value_id in row.payload.get("value_ids", [])
    }
    if not ids:
        return {}
    return dict(
        db.execute(
            sa.select(FamilyParameterValue.id, FamilyParameterValue.value).where(
                FamilyParameterValue.id.in_(ids)
            )
        ).all()
    )


def list_journal(
    db: Session, *, kind: str | Sequence[str] | None, family_id: int | None, state: str | None,
    q: str | None, limit: int, offset: int, wave_id: int | None = None,
) -> dict:
    """Страница журнала: `{items, total, counts}`. Порядок — `created_at DESC, id DESC`;
    `counts` — по всем видам при всех отборах, кроме вида. `kind` — вид или список видов;
    `wave_id` — записи одной волны (`payload.wave_id`)."""
    locked = _locked_ids(db) if state in ("active", "locked") else {}
    conditions = _conditions(family_id=family_id, state=state, q=q, locked=locked, wave_id=wave_id)
    selected = list(conditions)
    if kind is not None:
        kinds = [kind] if isinstance(kind, str) else list(kind)
        selected.append(CatalogAutoAction.kind.in_(kinds))
    rows = db.execute(
        _rows_statement()
        .where(*selected)
        .order_by(CatalogAutoAction.created_at.desc(), CatalogAutoAction.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    total = db.execute(
        sa.select(sa.func.count()).select_from(
            _rows_statement().where(*selected).order_by(None).subquery()
        )
    ).scalar_one()
    counted = dict(
        db.execute(
            sa.select(CatalogAutoAction.kind, sa.func.count())
            .select_from(CatalogAutoAction)
            .join(WorkFamily, WorkFamily.id == CatalogAutoAction.family_id)
            .outerjoin(
                FamilyParameterValue, FamilyParameterValue.id == CatalogAutoAction.value_id
            )
            .where(*conditions)
            .group_by(CatalogAutoAction.kind)
        ).all()
    )
    texts = _part_texts(db, rows)
    locks = auto_split.split_locks(
        db,
        [
            (row.id, row.created_at, auto_split._part_ids(row.payload))
            for row in rows
            if row.kind == "split" and row.undone_at is None
        ],
    )
    locks = {
        **locks,
        **family_action_locks(db, [row for row in rows if row.undone_at is None]),
    }
    titles = _family_titles(db, rows)
    wave_units = _wave_units(db, rows)
    return {
        "items": [_item(row, texts, locks, titles, wave_units) for row in rows],
        "total": total,
        "counts": {name: counted.get(name, 0) for name in AUTO_ACTION_KINDS},
    }


def _details(db: Session, row: Any) -> dict:
    """Контексты записи с текстом значения параметра на них сейчас и текст, который
    значение получит после отмены."""
    ids = row.payload.get("context_ids", [])
    contexts = db.execute(
        sa.select(
            CatalogContext.id, CatalogPosition.standard_job_title, FamilyParameterValue.value
        )
        .select_from(CatalogContext)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .outerjoin(
            ContextParameterValue,
            sa.and_(
                ContextParameterValue.context_id == CatalogContext.id,
                ContextParameterValue.parameter_id == row.parameter_id,
            ),
        )
        .outerjoin(
            FamilyParameterValue, FamilyParameterValue.id == ContextParameterValue.value_id
        )
        .where(CatalogContext.id.in_(ids))
        .order_by(CatalogContext.id)
    ).all()
    details = {
        "contexts": [
            {"id": context_id, "title": title, "parameter_value": value}
            for context_id, title, value in contexts
        ],
        "undo_text": row.payload["text"],
    }
    if row.kind == "composite":
        details["composite_kind"] = row.payload.get("kind")
    return details


def get_journal_item(db: Session, item_id: int) -> JournalItem:
    """Запись с подробностями (для склейки и приравнивания — контексты и значения на
    них); нет записи — `404 journal_not_found`."""
    rows = db.execute(_rows_statement().where(CatalogAutoAction.id == item_id)).all()
    if not rows:
        raise _not_found(item_id)
    [row] = rows
    locks = auto_split.split_locks(
        db,
        [(row.id, row.created_at, auto_split._part_ids(row.payload))]
        if row.kind == "split" and row.undone_at is None
        else [],
    )
    if row.undone_at is None:
        locks = {**locks, **family_action_locks(db, [row])}
    item = _item(
        row, _part_texts(db, rows), locks, _family_titles(db, rows), _wave_units(db, rows)
    )
    if row.kind == "split":
        item["details"] = {
            "level": row.payload.get("level"),
            # Записи без поля писали до разбиения по разделам: уровень у них от корня.
            "level_basis": row.payload.get("level_basis", "root"),
            "parts": auto_split.split_parts(db, row.payload),
        }
    elif row.kind == "merge_back":
        item["details"] = {
            "replaces": list(row.payload.get("replaces", [])),
            "value_ids": list(row.payload.get("value_ids", [])),
            "members_count": len(row.payload.get("members", [])),
        }
    elif row.kind in _UNDOABLE and row.kind not in FAMILY_KINDS:
        item["details"] = _details(db, row)
    return item


# ---------------------------------------------------------------------------
#  Отмена и «вернуть автоматику»
# ---------------------------------------------------------------------------

def _locked_row(db: Session, item_id: int) -> CatalogAutoAction:
    """Запись журнала под `FOR NO KEY UPDATE`: отмена, повторное деление и «Вернуть автоматику»
    не меняют `id` записи и не удаляют её, а проверка внешнего ключа вставки (закрепление
    части, запрет части — `action_id = X`) берёт на записи `KEY SHARE`, несовместимый с
    `FOR UPDATE`: деление, держащее контекст, и отмена, ждущая контекст, замыкались в цикл.
    Конкурирующие отмены и возвраты по-прежнему сериализуются."""
    row = db.execute(
        sa.select(CatalogAutoAction)
        .where(CatalogAutoAction.id == item_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if row is None:
        raise _not_found(item_id)
    return row


def _undo_composite(db: Session, row: CatalogAutoAction, user_id: int) -> dict:
    parts = schema_edit.split_composite_value(
        db, family_id=row.family_id, parameter_id=row.parameter_id, value_id=row.value_id,
        text=row.payload["text"], actor_id=user_id,
    )
    veto_id = add_veto(
        db, parameter_id=row.parameter_id, kind=row.payload["kind"], part_ids=parts,
        value_id=row.value_id, user_id=user_id,
    )
    return {"veto_id": veto_id}


def _undo_equated(db: Session, row: CatalogAutoAction, user_id: int) -> dict:
    payload = row.payload
    schema_edit.detach_equated_text(
        db, family_id=row.family_id, parameter_id=row.parameter_id, text=payload["text"],
        target_value_id=payload["target_value_id"], context_ids=payload["context_ids"],
        actor_id=user_id,
    )
    decision_id = add_not_duplicate(
        db, parameter_id=row.parameter_id, text_norm=normalize_value(payload["text"]),
        value_id=payload["target_value_id"], user_id=user_id,
    )
    return {"not_duplicate_id": decision_id}


def _translated(exc: WorkFamilyError) -> Exception:
    """Отказы правки схемы, которые для журнала значат «запись устарела» или «текст
    занят»; остальные (семья не активна, идёт пересборка) уходят как есть."""
    if exc.code in (REFUSE_PARAMETER_NOT_FOUND, REFUSE_VALUE_NOT_FOUND):
        return _refuse(
            409, REFUSE_JOURNAL_UNDO_NOT_APPLICABLE,
            "запись устарела: схема семьи перестроена или значение уже изменено",
        )
    if exc.code == schema_edit.REFUSE_VALUE_TEXT_TAKEN:
        return _refuse(
            409, REFUSE_JOURNAL_UNDO_CONFLICT,
            "исходный текст уже занят другим значением параметра: переименуйте или "
            "слейте то значение и повторите отмену",
        )
    return exc


def _undo_split(
    db: Session, row: CatalogAutoAction, user_id: int, *, block: bool
) -> dict:
    """Отмена автоделения в savepoint: отказ ничего не оставляет."""
    try:
        with db.begin_nested():
            auto_split.undo_split(db, row.id, user_id=user_id, block=block)
    except auto_split.SplitUndoLocked as exc:
        raise DomainError(
            409, "части правили вручную после деления: отмена недоступна",
            code=REFUSE_JOURNAL_UNDO_LOCKED, context={"locked_by": exc.locked_by},
        ) from exc
    except (auto_split.SplitUndoNotApplicable, ContextOperationError) as exc:
        raise _refuse(
            409, REFUSE_JOURNAL_UNDO_NOT_APPLICABLE,
            f"запись {row.id} устарела: {exc}",
        ) from exc
    return {"blocked": block}


def _pinned_event(db: Session, context: CatalogContext, *, pinned: bool, user_id: int, action_id: int) -> None:
    record_event(
        db, event_type="context_family_pinned", context_id=context.id, actor_id=user_id,
        payload={
            "pinned": pinned, "reason": "undo", "family_id": context.work_family_id,
            "action_id": action_id,
        },
    )


def _undo_family(db: Session, row: CatalogAutoAction, user_id: int) -> dict:
    """Отмена записи `family_assigned` / `family_changed` (спека §7.2) под блокировками
    контекста: сверка замка по состоянию, затем снятие семьи с запретом либо возврат семьи A с
    закреплением `undo`, ссылающимся на запись."""
    if row.context_id is None:
        raise _refuse(
            409, REFUSE_JOURNAL_UNDO_NOT_APPLICABLE, f"у записи {row.id} нет контекста"
        )
    payload = row.payload
    to_id, from_id = payload["to_family_id"], payload["from_family_id"]
    context = lock_context(
        db, row.context_id, [family for family in (to_id, from_id) if family is not None]
    )
    locked_by = family_action_lock(db, row)
    if locked_by is not None:
        raise DomainError(
            409, "после записи контекст изменили: отмена недоступна",
            code=REFUSE_JOURNAL_UNDO_LOCKED, context={"locked_by": locked_by},
        )
    if row.kind == "family_assigned":
        request_family_change(
            db, context_id=context.id, family_id=None, actor_id=user_id, source="manual"
        )
        set_ban(db, context.id, to_id, actor_id=user_id, action_id=row.id)
        return {"ban_family_id": to_id}

    decision = {"pinned_family_id": from_id}
    own_pending = (
        context.work_family_id == from_id
        and context.pending_family_id == to_id
        and context.pending_family_source == FamilySource.auto_suggestion.value
        and context.pending_suggestion_id == payload.get("suggestion_id")
    )
    if own_pending:
        clear_pending(db, context, outcome="cancelled", actor_id=user_id)
        reconcile_or_defer(db, [context.id])
    else:
        result = request_family_change(
            db, context_id=context.id, family_id=from_id, actor_id=user_id, source="manual"
        )
        if result.kind == "pending":
            # Ожидание человека: закрепление `undo` поставит переключение по значениям.
            context.pending_pin_action_id = row.id
            db.flush()
            return {**decision, "via_pending": True}
    set_pin(db, context, reason="undo", actor_id=user_id, action_id=row.id)
    _pinned_event(db, context, pinned=True, user_id=user_id, action_id=row.id)
    return decision


def _restore_family(db: Session, row: CatalogAutoAction, user_id: int, decision: dict) -> None:
    """«Вернуть автоматику» у семейной записи: снимает ровно то, что поставила эта отмена, и
    узнаёт своё по ссылке на запись (закрепление, ожидание, запрет), а не по семье."""
    if row.context_id is None or not ({"pinned_family_id", "ban_family_id"} & decision.keys()):
        return
    if "pinned_family_id" not in decision:
        # Только запреты: контекст записи берётся тем же захватом, что контексты частей.
        remove_bans_of_action(db, row.id, actor_id=user_id, extra_context_ids=[row.context_id])
        return
    context = lock_context(db, row.context_id)
    if "pinned_family_id" in decision:
        if context.family_pin_action_id == row.id and context.family_pinned_at is not None:
            from services.family_pins import clear_pin

            clear_pin(db, context)
            db.flush()
            _pinned_event(db, context, pinned=False, user_id=user_id, action_id=row.id)
        if context.pending_pin_action_id == row.id and context.pending_family_id is not None:
            clear_pending(db, context, outcome="cancelled", actor_id=user_id)
            reconcile_or_defer(db, [context.id])
    if "ban_family_id" in decision:
        # Запрет записи есть и у частей её деления: снимаются все с этим `action_id`.
        remove_bans_of_action(db, row.id, actor_id=user_id)


def undo_action(db: Session, item_id: int, *, user_id: int) -> JournalItem:
    """Отменяет склейку, приравнивание или автоделение и возвращает обновлённую запись.

    Raises:
        DomainError: записи нет (`404 journal_not_found`); уже отменена
            (`409 journal_already_undone`); вид без отмены здесь либо запись устарела —
            параметр или значение ушли, схема перестроена (`409
            journal_undo_not_applicable`); исходный текст занят другим значением (`409
            journal_undo_conflict`); части деления правили вручную (`409
            journal_undo_locked`, в `context` — `locked_by`) — тогда ничего не изменено.
        WorkFamilyError: семья не активна, идёт пересборка схемы.

    Порядок замков у деления: строка каталога и корзина, затем сама запись (как у
    переделения родословной автоделением), иначе встречные порядки замкнулись бы в цикл.
    """
    auto_split.lock_split_scope(db, item_id)
    row = _locked_row(db, item_id)
    if row.undone_at is not None:
        raise _refuse(409, REFUSE_JOURNAL_UNDONE, f"запись {item_id} уже отменена")
    if row.kind == "split":
        decision = _undo_split(db, row, user_id, block=True)
        return _mark_undone(db, row, user_id, decision)
    if row.kind in FAMILY_KINDS:
        with db.begin_nested():
            decision = _undo_family(db, row, user_id)
        return _mark_undone(db, row, user_id, decision)
    if row.kind not in _UNDOABLE or row.parameter_id is None or row.value_id is None:
        raise _refuse(
            409, REFUSE_JOURNAL_UNDO_NOT_APPLICABLE,
            f"запись {item_id} вида «{row.kind}» здесь не отменяется",
        )
    try:
        with db.begin_nested():
            decision = (
                _undo_composite(db, row, user_id)
                if row.kind == "composite"
                else _undo_equated(db, row, user_id)
            )
    except WorkFamilyError as exc:
        translated = _translated(exc)
        if translated is exc:
            raise
        raise translated from exc
    return _mark_undone(db, row, user_id, decision)


def stamp_undone(row: CatalogAutoAction, user_id: int, decision: dict) -> None:
    """Отметка отмены на записи (без чтения ответа): её же ставит откат волны."""
    row.payload = {**row.payload, "undo_decision": decision}
    row.undone_at = datetime.now(UTC)
    row.undone_by = user_id


def _mark_undone(
    db: Session, row: CatalogAutoAction, user_id: int, decision: dict
) -> JournalItem:
    stamp_undone(row, user_id, decision)
    db.flush()
    return get_journal_item(db, row.id)


def resplit_action(db: Session, item_id: int, *, user_id: int, level: int) -> JournalItem:
    """«Поправить» деление: отмена без пометки «автоделение не трогает» и задание автоделения
    с уровнем `level` (от корня, с нуля); новое деление придёт отдельной записью. Условия
    доступности те же, что у отмены; уровень, который не даёт групп, отказывает до записи.

    Raises:
        DomainError: записи нет (`404`); отменена (`409 journal_already_undone`); не деление
            (`409 journal_undo_not_applicable`); замок отмены (`409 journal_undo_locked`);
            уровень без групп (`409 journal_resplit_no_groups`).

    Замки берутся в том же порядке, что у отмены: каталог и корзина, затем запись.
    """
    auto_split.lock_split_scope(db, item_id)
    row = _locked_row(db, item_id)
    if row.undone_at is not None:
        raise _refuse(409, REFUSE_JOURNAL_UNDONE, f"запись {item_id} уже отменена")
    if row.kind != "split":
        raise _refuse(
            409, REFUSE_JOURNAL_UNDO_NOT_APPLICABLE,
            f"запись {item_id} вида «{row.kind}» не делится заново",
        )
    locked_by = auto_split.split_lock(db, item_id)
    if locked_by is not None:
        raise DomainError(
            409, "части правили вручную после деления: отмена недоступна",
            code=REFUSE_JOURNAL_UNDO_LOCKED, context={"locked_by": locked_by},
        )
    if not auto_split.can_queue_after_undo(db, item_id):
        raise _refuse(
            409, REFUSE_JOURNAL_RESPLIT_UNAVAILABLE,
            "у контекста нет семьи, схемы или он ждёт семью: новое деление поставить нельзя",
        )
    if not auto_split.resplit_has_groups(db, item_id, level):
        raise _refuse(
            409, REFUSE_JOURNAL_RESPLIT_NO_GROUPS,
            f"на уровне {level} у членов нет разных заголовков: делить нечего",
        )
    decision = {**_undo_split(db, row, user_id, block=False), "resplit_level": level}
    auto_split.enqueue_auto_split(
        db, context_id=row.context_id, settings=app_settings, level=level, revive=True
    )
    return _mark_undone(db, row, user_id, decision)


def restore_auto(db: Session, item_id: int, *, user_id: int) -> JournalItem:
    """«Вернуть автоматику»: снимает решение, записанное отменой, — вето вместе с частями
    либо «не дубль» — и ставит `restored_at`. Значение и контексты не возвращает.

    Raises:
        DomainError: записи нет (`404 journal_not_found`); запись не отменялась (`409
            journal_not_undone`); автоматика уже возвращена (`409
            journal_already_restored`).
    """
    row = _locked_row(db, item_id)
    if row.undone_at is None:
        raise _refuse(409, REFUSE_JOURNAL_NOT_UNDONE, f"запись {item_id} не отменялась")
    decision = row.payload.get("undo_decision", {})
    if decision.get("by") == UNDO_BY_AUTO_RESPLIT:
        # Отменила автоматика, а не человек: возвращать нечего, действует новая запись.
        raise _refuse(
            409, REFUSE_JOURNAL_UNDO_NOT_APPLICABLE,
            f"запись {item_id} отменена автоматикой: действует запись {decision.get('action_id')}",
        )
    if row.restored_at is not None:
        raise _refuse(409, REFUSE_JOURNAL_ALREADY_RESTORED, f"запись {item_id} уже возвращена")
    if decision.get("blocked"):
        db.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.id == row.context_id)
            .values(auto_split_blocked_at=None, auto_split_blocked_by=None)
        )
    if row.kind == "split":
        # «Вернуть автоматику» запускает автоделение снова, пока контекст всё ещё «к делению».
        db.flush()
        auto_split.enqueue_auto_split(
            db, context_id=row.context_id, settings=app_settings, revive=True
        )
    if row.kind in FAMILY_KINDS:
        _restore_family(db, row, user_id, decision)
    if "veto_id" in decision:
        db.execute(sa.delete(CompositeVeto).where(CompositeVeto.id == decision["veto_id"]))
    if "not_duplicate_id" in decision:
        db.execute(
            sa.delete(ValueNotDuplicate).where(
                ValueNotDuplicate.id == decision["not_duplicate_id"]
            )
        )
    row.restored_at = datetime.now(UTC)
    db.flush()
    return get_journal_item(db, item_id)


# ---------------------------------------------------------------------------
#  Отбор «ИИ сомневается»
# ---------------------------------------------------------------------------

#: Состояния ответа, где решает человек (спека §7.3).
_DOUBT_STATES = ("current", "family_list", "config")


def list_doubts(
    db: Session, *, unit_id: int | None, family_id: int | None, q: str | None,
    limit: int, offset: int,
) -> dict:
    """Отбор журнала «ИИ сомневается» (спека пересмотра семей §7.3): опубликованные ответы без
    решения, чей разбор `doubt` в состоянии `current`, `family_list` или `config`. Порядок -
    `created_at DESC`; `total` - число элементов без пагинации. `family_id` - семья ответа или
    текущая семья контекста; `q` - часть наименования или названия семьи."""
    current = aliased(WorkFamily)
    proposed = aliased(WorkFamily)
    stmt = (
        sa.select(
            FamilySuggestion.id,
            FamilySuggestion.context_id,
            FamilySuggestion.family_id,
            FamilySuggestion.new_family_name,
            FamilySuggestion.confidence,
            FamilySuggestion.reason,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            FamilySuggestion.created_at,
            SemanticJob.input_hash.label("job_input_hash"),
            SemanticJob.prompt_version.label("job_prompt_version"),
            CatalogContext.work_family_id,
            current.title.label("current_title"),
            proposed.title.label("proposed_title"),
            CatalogPosition.standard_job_title.label("context_title"),
        )
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .join(CatalogContext, CatalogContext.id == FamilySuggestion.context_id)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .join(current, current.id == CatalogContext.work_family_id)
        .outerjoin(proposed, proposed.id == FamilySuggestion.family_id)
        .where(
            FamilySuggestion.is_published.is_(True),
            FamilySuggestion.decision.is_(None),
            CatalogContext.archived_at.is_(None),
        )
        .order_by(FamilySuggestion.created_at.desc(), FamilySuggestion.id.desc())
    )
    if unit_id is not None:
        stmt = stmt.where(CatalogPosition.unit_id == unit_id)
    if family_id is not None:
        stmt = stmt.where(
            sa.or_(
                FamilySuggestion.family_id == family_id,
                CatalogContext.work_family_id == family_id,
            )
        )
    if q:
        pattern = f"%{_escape_ilike(q)}%"
        stmt = stmt.where(
            sa.or_(
                CatalogPosition.standard_job_title.ilike(pattern, escape="\\"),
                current.title.ilike(pattern, escape="\\"),
                proposed.title.ilike(pattern, escape="\\"),
            )
        )
    found = db.execute(stmt).all()
    if not found:
        return {"items": [], "total": 0}
    materials = load_request_material(db, {row.context_id for row in found})
    verdicts = _verdicts(db, found, materials, UnitHashes(db, settings=app_settings))
    thresholds = thresholds_from(app_settings)
    kept = [
        row for row in found
        if verdicts[row.id].disposition == "doubt" and verdicts[row.id].state in _DOUBT_STATES
    ]
    items = []
    for row in kept[offset: offset + limit]:
        material = materials[row.context_id]
        threshold = threshold_for(SimpleNamespace(semantic_kind=material.semantic_kind), thresholds)
        items.append({
            "suggestion_id": row.id,
            "context": {
                "id": row.context_id, "title": material.title, "article": material.article,
                "path": _path_list(material),
            },
            "current_family": {"id": row.work_family_id, "title": row.current_title},
            "suggested_family": (
                None if row.family_id is None
                else {"id": row.family_id, "title": row.proposed_title}
            ),
            "new_family_name": row.new_family_name,
            "confidence": str(row.confidence),
            "threshold": None if threshold is None else format(threshold, "f"),
            "reason": row.reason,
            "wave_id": None,
            "answer_state": verdicts[row.id].state,
            "created_at": iso(row.created_at),
        })
    return {"items": items, "total": len(kept)}
