"""«Закрепление миграцией на частях делений» (спека `2026-12-12-migration-pins-on-parts-design.md`
§2). Только данные: схему миграция не меняет.

`0036` закрепила причиной `migration` каждый контекст с семьёй, чьё назначение не «Принять» и не
автоназначение. Части делений (`split`) унаследовали семью, происхождение и `family_at` от родителя
вместе с этим закреплением, хотя назначение их родителя таблица `0036` не закрепляет. Миграция снимает
закрепление `migration` у части действующей записи деления, только если верно всё:

1. `family_pin_reason = 'migration'`;
2. у части нет ни одного события `context_family_assigned`;
3. у части и источника равны `work_family_id` (не пустой) и `family_source`;
4. у части и источника равны `family_at`, у части он не пустой;
5. текущее назначение источника по таблице `0036` не закрепляется (`auto_suggestion`; `suggestion` с
   решением `accepted`/`accepted_pending`; `manual`, совпавшее со строкой перечня
   `alembic/data/0036_script_assignments.csv` по всем четырём полям);
6. часть не в архиве.

Источник части — её родитель (`context_id` записи); пока у источника нет событий назначения и он сам
часть другой действующей записи, источник — родитель источника; цикл обход останавливает.

Запись одной транзакцией под `LOCK TABLE ... IN EXCLUSIVE MODE NOWAIT` четырёх читаемых таблиц первым
действием: писатель между отбором и `UPDATE` сделал бы выборку неверной. На каждую снятую часть —
событие `context_family_pinned` без автора (ключи payload как у «Открепить»). Ответы модели миграция не
применяет. Код приложения миграция не импортирует (как `0033`–`0039`); итог — строка `WARNING`.

`downgrade` схемы не трогает и закрепления не возвращает: пишет `WARNING` и проходит.

Revision ID: 0040
Revises: 0039
Create Date: 2026-12-12
"""
import csv
import json
import logging
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import sqlalchemy as sa

from alembic import op

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

SCRIPT_LIST = Path(__file__).resolve().parents[1] / "data" / "0036_script_assignments.csv"

#: Таблицы, которые читает отбор (спека §2.3); порядок фиксирован.
LOCK_TABLES = ("catalog_contexts", "catalog_auto_actions", "semantic_events", "family_suggestions")
_LOCK = f"LOCK TABLE {', '.join(LOCK_TABLES)} IN EXCLUSIVE MODE NOWAIT"

PIN_REASON = "migration"
_NOT_PINNED_BY_DECISION = ("accepted", "accepted_pending")
EVENT_TYPE = "context_family_pinned"

#: Коды отказа — по условиям 1–6 спеки §2.2, первый ложный.
NOT_MIGRATION = "not_migration"
OWN_EVENT = "own_event"
FAMILY = "family"
FAMILY_AT = "family_at"
SOURCE_PINNED = "source_pinned"
ARCHIVED = "archived"
REFUSAL_CODES = (NOT_MIGRATION, OWN_EVENT, FAMILY, FAMILY_AT, SOURCE_PINNED, ARCHIVED)

_SPLITS = """
SELECT id, context_id, payload
FROM catalog_auto_actions
WHERE kind = 'split' AND undone_at IS NULL
ORDER BY id
"""
_CONTEXTS = """
SELECT id, work_family_id, family_source, family_at, family_pin_reason,
       (archived_at IS NOT NULL) AS archived
FROM catalog_contexts
WHERE id = ANY(:ids)
"""
_ASSIGNMENTS = """
SELECT e.id, e.context_id, date(e.created_at) AS day,
       e.payload->>'to_family_id' AS to_family_id,
       e.payload->>'source' AS source,
       e.payload->>'suggestion_id' AS suggestion_id
FROM semantic_events e
WHERE e.context_id = ANY(:ids) AND e.event_type = 'context_family_assigned'
ORDER BY e.id
"""
_DECISIONS = "SELECT id, decision FROM family_suggestions WHERE id = ANY(:ids)"
_UNPIN = """
UPDATE catalog_contexts
SET family_pinned_at = NULL, family_pinned_by = NULL, family_pin_reason = NULL,
    family_pin_action_id = NULL
WHERE id = ANY(:ids)
RETURNING id, work_family_id
"""
_EVENT = """
INSERT INTO semantic_events (context_id, event_type, payload, actor_id)
VALUES (:context_id, 'context_family_pinned', CAST(:payload AS jsonb), NULL)
"""


@dataclass(frozen=True)
class Context:
    id: int
    work_family_id: int | None
    family_source: str | None
    family_at: datetime | None
    family_pin_reason: str | None
    archived: bool


@dataclass(frozen=True)
class Assignment:
    event_id: int
    day: str  # date(created_at), ISO
    to_family_id: int | None
    source: str | None
    suggestion_id: int | None


@dataclass(frozen=True)
class Rows:
    splits: tuple[tuple[int, tuple[int, ...]], ...]  # (context_id записи, части без первой группы)
    contexts: Mapping[int, Context]
    assignments: Mapping[int, tuple[Assignment, ...]]  # по контексту, по возрастанию event_id
    decisions: Mapping[int, str | None]  # suggestion_id -> decision


@dataclass(frozen=True)
class Selection:
    unpin: tuple[int, ...]  # по возрастанию
    refused: Mapping[int, str]  # каждая не снятая часть действующей записи -> код отказа


def _script_assignments() -> set[tuple[int, int, str, int]]:
    """Перечень скриптовых ручных назначений: (event_id, context_id, date, family_id) — как в `0036`."""
    with SCRIPT_LIST.open(encoding="utf-8", newline="") as handle:
        return {
            (int(r["event_id"]), int(r["context_id"]), r["date"], int(r["family_id"]))
            for r in csv.DictReader(handle)
        }


def _int_or_none(value) -> int | None:
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _source_of(part_id: int, parent_of: Mapping[int, int], assignments: Mapping[int, tuple]) -> int:
    """Источник части (спека §2.1). Повтор контекста останавливает обход: источник — последний
    пройденный."""
    source = parent_of[part_id]
    seen = {part_id, source}
    while not assignments.get(source) and source in parent_of:
        parent = parent_of[source]
        if parent in seen:
            break
        seen.add(parent)
        source = parent
    return source


def _source_assignment_is_not_pinned(
    source: Context,
    assignments: Mapping[int, tuple[Assignment, ...]],
    decisions: Mapping[int, str | None],
    scripts: set[tuple[int, int, str, int]],
) -> bool:
    """Условие 5: текущее назначение источника по таблице `0036` не закрепляется."""
    events = assignments.get(source.id, ())
    if not events:
        return False
    current = max(events, key=lambda e: e.event_id)
    if current.to_family_id != source.work_family_id or current.source != source.family_source:
        return False
    if source.family_source == "auto_suggestion":
        return True
    if source.family_source == "suggestion":
        if current.suggestion_id is None:
            return False
        return decisions.get(current.suggestion_id) in _NOT_PINNED_BY_DECISION
    if source.family_source == "manual":
        return (current.event_id, source.id, current.day, current.to_family_id) in scripts
    return False


def select_parts(rows: Rows, scripts: set[tuple[int, int, str, int]]) -> Selection:
    """Чистая функция отбора (спека §2.5): какие части терять закрепление и почему не остальные."""
    parent_of: dict[int, int] = {}
    ordered_parts: list[int] = []
    for record_context_id, parts in rows.splits:
        for part_id in parts:
            if part_id not in parent_of:
                parent_of[part_id] = record_context_id
                ordered_parts.append(part_id)

    unpin: list[int] = []
    refused: dict[int, str] = {}
    for part_id in ordered_parts:
        part = rows.contexts.get(part_id)
        if part is None or part.family_pin_reason != PIN_REASON:
            refused[part_id] = NOT_MIGRATION
            continue
        if rows.assignments.get(part_id):
            refused[part_id] = OWN_EVENT
            continue
        source = rows.contexts.get(_source_of(part_id, parent_of, rows.assignments))
        if (
            source is None
            or part.work_family_id is None
            or part.work_family_id != source.work_family_id
            or part.family_source != source.family_source
        ):
            refused[part_id] = FAMILY
            continue
        if part.family_at is None or part.family_at != source.family_at:
            refused[part_id] = FAMILY_AT
            continue
        if not _source_assignment_is_not_pinned(source, rows.assignments, rows.decisions, scripts):
            refused[part_id] = SOURCE_PINNED
            continue
        if part.archived:
            refused[part_id] = ARCHIVED
            continue
        unpin.append(part_id)
    return Selection(unpin=tuple(sorted(unpin)), refused=refused)


def _read_rows(bind) -> Rows:
    splits = []
    for record in bind.execute(sa.text(_SPLITS)):
        context_ids = [g["context_id"] for g in record.payload.get("groups", [])]
        splits.append((record.context_id, tuple(context_ids[1:])))

    ids = sorted({record_context for record_context, _ in splits}
                 | {part for _, parts in splits for part in parts})
    contexts: dict[int, Context] = {}
    assignments: dict[int, list[Assignment]] = {}
    suggestion_ids: set[int] = set()
    if ids:
        for r in bind.execute(sa.text(_CONTEXTS), {"ids": ids}):
            contexts[r.id] = Context(
                id=r.id, work_family_id=r.work_family_id, family_source=r.family_source,
                family_at=r.family_at, family_pin_reason=r.family_pin_reason, archived=r.archived,
            )
        for r in bind.execute(sa.text(_ASSIGNMENTS), {"ids": ids}):
            assignment = Assignment(
                event_id=r.id, day=str(r.day), to_family_id=_int_or_none(r.to_family_id),
                source=r.source, suggestion_id=_int_or_none(r.suggestion_id),
            )
            assignments.setdefault(r.context_id, []).append(assignment)
            if assignment.suggestion_id is not None:
                suggestion_ids.add(assignment.suggestion_id)
    decisions: dict[int, str | None] = {}
    if suggestion_ids:
        decisions = {
            r.id: r.decision
            for r in bind.execute(sa.text(_DECISIONS), {"ids": sorted(suggestion_ids)})
        }
    return Rows(
        splits=tuple(splits),
        contexts=contexts,
        assignments={k: tuple(v) for k, v in assignments.items()},
        decisions=decisions,
    )


def _write(bind, unpin: tuple[int, ...]) -> list:
    if not unpin:
        return []
    returned = sorted(bind.execute(sa.text(_UNPIN), {"ids": list(unpin)}).all(), key=lambda r: r.id)
    for r in returned:
        payload = {"pinned": False, "reason": PIN_REASON, "family_id": r.work_family_id, "action_id": None}
        bind.execute(sa.text(_EVENT), {"context_id": r.id, "payload": json.dumps(payload)})
    return returned


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(_LOCK))

    rows = _read_rows(bind)
    selection = select_parts(rows, _script_assignments())
    returned = _write(bind, selection.unpin)

    refused = Counter(code for code in selection.refused.values() if code != NOT_MIGRATION)
    pinned_parts = len(selection.unpin) + sum(refused.values())
    log.warning(
        "закрепление migration на частях делений: частей с закреплением %s; снято %s; "
        "отказы: own_event %s, family %s, family_at %s, source_pinned %s, archived %s",
        pinned_parts, len(returned), refused[OWN_EVENT], refused[FAMILY], refused[FAMILY_AT],
        refused[SOURCE_PINNED], refused[ARCHIVED],
    )


def downgrade() -> None:
    log.warning(
        "откат 0040: схема не тронута, закрепления migration на частях делений не возвращены"
    )
