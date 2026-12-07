"""«Пересмотр семей», часть 1: закрепление назначения, запреты, столбцы подсказки, виды журнала
(спека `2026-12-04-reask-only-touched-design.md` §2.1, §2.2, §2.4, §9).

Схема:

1. `catalog_contexts`: пять столбцов (`family_pinned_at`, `family_pinned_by`, `family_pin_reason`,
   `family_pin_action_id`, `pending_pin_action_id`), `ck_catalog_contexts_family_pin` и
   `ck_catalog_contexts_pending_pin`;
2. таблица `context_family_bans`;
3. `family_suggestions.answered_family_id` и `context_family_id`; у старых предложений
   `answered_family_id := family_id`, `context_family_id` остаётся `NULL`;
4. `ck_catalog_auto_actions_kind` пересоздан с видами `family_assigned` и `family_changed`.

Данные (§9): контексты с семьёй закрепляются причиной `migration` по таблице источников:
`manual` — закрепляется, кроме назначений из перечня скриптов; `suggestion` — закрепляется, кроме
решений `accepted`/`accepted_pending` по текущему событию; `auto_suggestion` не закрепляется.
«Текущее» — последнее событие `context_family_assigned` контекста, у которого
`payload.to_family_id = work_family_id` и `payload.source = family_source`. Перечень скриптовых
назначений — `alembic/data/0036_script_assignments.csv`, совпадение по всем четырём полям:
`event_id`, `context_id`, `payload.to_family_id`, `date(created_at)`; совпадение одного номера
события не считается. Ожидания человека не трогаются, запреты не создаются, источник назначения
не переписывается. Код приложения миграция не импортирует (как `0033`–`0035`); итог по таблицам —
строки `WARNING` в журнал.

`downgrade` отказывает, если в журнале ИИ есть записи новых видов (схема при этом не тронута);
иначе удаляет таблицу и столбцы. Закрепления с данными откатом не восстанавливаются.

Revision ID: 0036
Revises: 0035
Create Date: 2026-12-06
"""
import csv
import logging
from pathlib import Path

import sqlalchemy as sa

from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

SCRIPT_LIST = Path(__file__).resolve().parents[1] / "data" / "0036_script_assignments.csv"

#: Литералы продублированы из `models.py` (миграция его не импортирует); паритет —
#: `test_reask_schema.py`.
CK_CONTEXT_FAMILY_PIN = (
    "(family_pinned_at IS NULL AND family_pinned_by IS NULL AND family_pin_reason IS NULL "
    "AND family_pin_action_id IS NULL) "
    "OR (family_pinned_at IS NOT NULL AND family_pin_reason IS NOT NULL "
    "AND work_family_id IS NOT NULL "
    "AND family_pin_reason IN ('manual', 'family_created', 'undo', 'button', 'migration') "
    "AND (family_pinned_by IS NULL) = (family_pin_reason = 'migration') "
    "AND (family_pin_action_id IS NOT NULL) = (family_pin_reason = 'undo'))"
)
CK_CONTEXT_PENDING_PIN = (
    "pending_pin_action_id IS NULL "
    "OR (pending_family_source IS NOT NULL AND pending_family_source = 'manual')"
)
AUTO_ACTION_KINDS = (
    "split", "value_added", "composite", "equated", "family_assigned", "family_changed",
)
CK_AUTO_ACTION_KIND = "kind IN (" + ", ".join(f"'{k}'" for k in AUTO_ACTION_KINDS) + ")"
PREVIOUS_AUTO_ACTION_KINDS = ("split", "value_added", "composite", "equated")
NEW_AUTO_ACTION_KINDS = ("family_assigned", "family_changed")


PREVIOUS_SEMANTIC_EVENT_TYPES_SQL = (
    "'context_created', 'context_split', 'context_merged', 'members_moved', "
    "'members_marked_stale', 'kind_set', 'name_role_set', 'context_family_assigned', "
    "'context_archived', 'routing_rules_dropped', 'family_created', 'family_updated', "
    "'family_activated', 'family_archived', 'family_merged', "
    "'context_variant_assigned', 'context_family_pending', 'context_not_work', "
    "'family_schema_frozen', 'family_schema_value_added', 'family_variants_merged', "
    "'context_reopened', 'family_schema_edited'"
)
NEW_EVENT_TYPES = ("context_family_pinned", "context_family_ban_set", "context_family_ban_removed")
SEMANTIC_EVENT_TYPES_SQL = (
    PREVIOUS_SEMANTIC_EVENT_TYPES_SQL + ", " + ", ".join(f"'{t}'" for t in NEW_EVENT_TYPES)
)


def _kind_check(kinds) -> str:
    return "kind IN (" + ", ".join(f"'{k}'" for k in kinds) + ")"


# Для каждого контекста с семьёй: его последнее событие назначения семьи (или пусто).
_CONTEXTS = """
SELECT c.id, c.work_family_id, c.family_source,
       ev.id AS event_id, ev.created_date,
       ev.payload->>'to_family_id' AS to_family_id,
       ev.payload->>'source' AS event_source,
       ev.payload->>'suggestion_id' AS suggestion_id
FROM catalog_contexts c
LEFT JOIN LATERAL (
    SELECT e.id, e.payload, date(e.created_at) AS created_date
    FROM semantic_events e
    WHERE e.context_id = c.id AND e.event_type = 'context_family_assigned'
    ORDER BY e.id DESC
    LIMIT 1
) ev ON true
WHERE c.work_family_id IS NOT NULL
ORDER BY c.id
"""
_DECISIONS = "SELECT id, decision FROM family_suggestions WHERE id = ANY(:ids)"
_PIN = """
UPDATE catalog_contexts
SET family_pinned_at = now(), family_pin_reason = 'migration'
WHERE id = ANY(:ids)
"""
_NOT_PINNED_BY_DECISION = ("accepted", "accepted_pending")


def _script_assignments() -> set[tuple[int, int, str, int]]:
    """Перечень скриптовых ручных назначений: (event_id, context_id, date, family_id)."""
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


def _pin_historical_assignments(bind) -> None:
    contexts = bind.execute(sa.text(_CONTEXTS)).all()
    listed = _script_assignments()

    suggestion_ids = sorted(
        {
            sid for c in contexts
            if c.family_source == "suggestion"
            and (sid := _int_or_none(c.suggestion_id)) is not None
        }
    )
    decisions = {}
    if suggestion_ids:
        decisions = {
            r.id: r.decision
            for r in bind.execute(sa.text(_DECISIONS), {"ids": suggestion_ids})
        }

    to_pin: list[int] = []
    counts = {
        "manual_pinned": 0, "manual_listed_open": 0,
        "suggestion_pinned": 0, "suggestion_open": 0, "auto_open": 0,
    }
    for c in contexts:
        current = (
            c.event_id is not None
            and _int_or_none(c.to_family_id) == c.work_family_id
            and c.event_source == c.family_source
        )
        if c.family_source == "manual":
            if current and (
                c.event_id, c.id, str(c.created_date), c.work_family_id
            ) in listed:
                counts["manual_listed_open"] += 1
                continue
            counts["manual_pinned"] += 1
        elif c.family_source == "suggestion":
            decision = decisions.get(_int_or_none(c.suggestion_id)) if current else None
            if decision in _NOT_PINNED_BY_DECISION:
                counts["suggestion_open"] += 1
                continue
            counts["suggestion_pinned"] += 1
        else:
            counts["auto_open"] += 1
            continue
        to_pin.append(c.id)

    if to_pin:
        bind.execute(sa.text(_PIN), {"ids": to_pin})
    log.warning(
        "закрепление назначений: контекстов с семьёй %s; закреплено %s "
        "(manual %s, suggestion %s); не закреплено: перечень скриптов %s, "
        "suggestion принято %s, auto_suggestion %s",
        len(contexts), len(to_pin), counts["manual_pinned"], counts["suggestion_pinned"],
        counts["manual_listed_open"], counts["suggestion_open"], counts["auto_open"],
    )


def upgrade() -> None:
    bind = op.get_bind()

    # --- 1. catalog_contexts: закрепление и закреплённое ожидание ------------------------------
    op.add_column(
        "catalog_contexts", sa.Column("family_pinned_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("catalog_contexts", sa.Column("family_pinned_by", sa.Integer(), nullable=True))
    op.add_column("catalog_contexts", sa.Column("family_pin_reason", sa.Text(), nullable=True))
    op.add_column(
        "catalog_contexts", sa.Column("family_pin_action_id", sa.BigInteger(), nullable=True)
    )
    op.add_column(
        "catalog_contexts", sa.Column("pending_pin_action_id", sa.BigInteger(), nullable=True)
    )
    op.create_foreign_key(
        "fk_catalog_contexts_family_pinned_by", "catalog_contexts", "users",
        ["family_pinned_by"], ["id"], ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_catalog_contexts_family_pin_action", "catalog_contexts", "catalog_auto_actions",
        ["family_pin_action_id"], ["id"], ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_catalog_contexts_pending_pin_action", "catalog_contexts", "catalog_auto_actions",
        ["pending_pin_action_id"], ["id"], ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_catalog_contexts_family_pin", "catalog_contexts", CK_CONTEXT_FAMILY_PIN
    )
    op.create_check_constraint(
        "ck_catalog_contexts_pending_pin", "catalog_contexts", CK_CONTEXT_PENDING_PIN
    )

    # --- 2. context_family_bans ---------------------------------------------------------------
    op.create_table(
        "context_family_bans",
        sa.Column("context_id", sa.BigInteger(), nullable=False),
        sa.Column("family_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.Column("created_by", sa.Integer(), nullable=False),
        sa.Column("action_id", sa.BigInteger(), nullable=True),
        sa.PrimaryKeyConstraint("context_id", "family_id", name="pk_context_family_bans"),
        sa.ForeignKeyConstraint(
            ["context_id"], ["catalog_contexts.id"], ondelete="CASCADE",
            name="fk_context_family_bans_context",
        ),
        sa.ForeignKeyConstraint(
            ["family_id"], ["work_families.id"], ondelete="RESTRICT",
            name="fk_context_family_bans_family",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], ondelete="RESTRICT",
            name="fk_context_family_bans_created_by",
        ),
        sa.ForeignKeyConstraint(
            ["action_id"], ["catalog_auto_actions.id"], ondelete="SET NULL",
            name="fk_context_family_bans_action",
        ),
    )

    # --- 3. family_suggestions: неизменяемые семьи для задетости -------------------------------
    op.add_column(
        "family_suggestions", sa.Column("answered_family_id", sa.BigInteger(), nullable=True)
    )
    op.add_column(
        "family_suggestions", sa.Column("context_family_id", sa.BigInteger(), nullable=True)
    )
    op.create_foreign_key(
        "fk_family_suggestions_answered_family", "family_suggestions", "work_families",
        ["answered_family_id"], ["id"], ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_family_suggestions_context_family", "family_suggestions", "work_families",
        ["context_family_id"], ["id"], ondelete="RESTRICT",
    )
    bind.execute(sa.text("UPDATE family_suggestions SET answered_family_id = family_id"))

    # --- 4. Журнал ИИ: два новых вида ----------------------------------------------------------
    op.drop_constraint("ck_catalog_auto_actions_kind", "catalog_auto_actions", type_="check")
    op.create_check_constraint(
        "ck_catalog_auto_actions_kind", "catalog_auto_actions", CK_AUTO_ACTION_KIND
    )

    # --- 4а. События журнала семей: закрепление и запреты (предмет — контекст) ------------------
    op.drop_constraint("ck_semantic_events_event_type", "semantic_events", type_="check")
    op.create_check_constraint(
        "ck_semantic_events_event_type", "semantic_events",
        f"event_type IN ({SEMANTIC_EVENT_TYPES_SQL})",
    )

    # --- 5. Данные: закрепление исторических назначений ----------------------------------------
    _pin_historical_assignments(bind)


def downgrade() -> None:
    bind = op.get_bind()
    new_kinds = ", ".join(f"'{k}'" for k in NEW_AUTO_ACTION_KINDS)
    blocked = bind.execute(
        sa.text(f"SELECT count(*) FROM catalog_auto_actions WHERE kind IN ({new_kinds})")
    ).scalar_one()
    if blocked:
        raise RuntimeError(
            "Откат 0036 невозможен: в журнале ИИ есть записи новых видов "
            f"(family_assigned, family_changed): записей журнала новых видов — {blocked}. "
            "Откат оставил бы виды, которых старая схема не допускает; схема не тронута. "
            "Записи журнала удаляет только человек."
        )

    new_events = ", ".join(f"'{t}'" for t in NEW_EVENT_TYPES)
    blocked_events = bind.execute(
        sa.text(f"SELECT count(*) FROM semantic_events WHERE event_type IN ({new_events})")
    ).scalar_one()
    if blocked_events:
        raise RuntimeError(
            "Откат 0036 невозможен: в журнале семей есть события закрепления и запретов "
            f"(context_family_pinned, context_family_ban_set, context_family_ban_removed): "
            f"{blocked_events}. Откат оставил бы типы, которых старая схема не допускает; схема "
            "не тронута. События удаляет только человек."
        )

    op.drop_constraint("ck_semantic_events_event_type", "semantic_events", type_="check")
    op.create_check_constraint(
        "ck_semantic_events_event_type", "semantic_events",
        f"event_type IN ({PREVIOUS_SEMANTIC_EVENT_TYPES_SQL})",
    )

    op.drop_constraint("ck_catalog_auto_actions_kind", "catalog_auto_actions", type_="check")
    op.create_check_constraint(
        "ck_catalog_auto_actions_kind", "catalog_auto_actions",
        _kind_check(PREVIOUS_AUTO_ACTION_KINDS),
    )

    op.drop_constraint("fk_family_suggestions_context_family", "family_suggestions", type_="foreignkey")
    op.drop_constraint("fk_family_suggestions_answered_family", "family_suggestions", type_="foreignkey")
    op.drop_column("family_suggestions", "context_family_id")
    op.drop_column("family_suggestions", "answered_family_id")

    op.drop_table("context_family_bans")

    op.drop_constraint("ck_catalog_contexts_pending_pin", "catalog_contexts", type_="check")
    op.drop_constraint("ck_catalog_contexts_family_pin", "catalog_contexts", type_="check")
    op.drop_constraint("fk_catalog_contexts_pending_pin_action", "catalog_contexts", type_="foreignkey")
    op.drop_constraint("fk_catalog_contexts_family_pin_action", "catalog_contexts", type_="foreignkey")
    op.drop_constraint("fk_catalog_contexts_family_pinned_by", "catalog_contexts", type_="foreignkey")
    op.drop_column("catalog_contexts", "pending_pin_action_id")
    op.drop_column("catalog_contexts", "family_pin_action_id")
    op.drop_column("catalog_contexts", "family_pin_reason")
    op.drop_column("catalog_contexts", "family_pinned_by")
    op.drop_column("catalog_contexts", "family_pinned_at")
