"""«Строка в разных разделах — делить, а не склеивать» (спека `2026-12-11-split-by-sections-design.md`
§3.3, §3.4, §11).

Схема:

1. `ck_catalog_contexts_variant_split_hint` допускает вторую подсказку `'path_suspect'`.
2. `catalog_contexts.split_suspect_dismissed text NULL` — отметка «сверка по подозрению не
   подтвердила» (sha256 от путей контекста и id значений подозрительных параметров).
3. `ck_catalog_auto_actions_kind` получает вид `'merge_back'` (слияние в корень).
4. `ck_catalog_auto_actions_undone_pair`: запись журнала отменяется либо человеком (время и автор
   вместе), либо автоматикой переделения — без автора, с маркером
   `payload.undo_decision.by = 'auto_resplit'`. Сравнение маркера — `IS NOT DISTINCT FROM`: `=` без
   маркера даёт SQL NULL, а CHECK с NULL строку принимает.

Данных миграция не трогает. Литералы продублированы из `models.py` (код приложения миграция не
импортирует); паритет — `test_split_sections_schema.py`.

`downgrade`: записи `merge_back` и отменённые автоматикой (`undone_at` при `undone_by IS NULL`)
прежняя схема не выражает, а удалять историю журнала откатом нельзя — откат отказывает с числом
таких записей до любого DDL. Без них: подсказка `'path_suspect'` становится `NULL`, возвращаются
прежние CHECK, столбец удаляется.

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-11
"""
import sqlalchemy as sa

from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None

VARIANT_SPLIT_HINTS = "'path_conflict', 'path_suspect'"
CK_VARIANT_SPLIT_HINT = f"variant_split_hint IS NULL OR variant_split_hint IN ({VARIANT_SPLIT_HINTS})"
CK_AUTO_ACTION_KIND = (
    "kind IN ('split', 'value_added', 'composite', 'equated', "
    "'family_assigned', 'family_changed', 'merge_back')"
)
CK_AUTO_ACTION_UNDONE_PAIR = (
    "undone_at IS NULL AND undone_by IS NULL OR undone_at IS NOT NULL AND "
    "(undone_by IS NOT NULL OR (payload -> 'undo_decision' ->> 'by') IS NOT DISTINCT FROM "
    "'auto_resplit')"
)

#: Прежние литералы для `downgrade` (миграции 0019, 0036, 0025).
PREVIOUS_CK_VARIANT_SPLIT_HINT = (
    "variant_split_hint IS NULL OR variant_split_hint IN ('path_conflict')"
)
PREVIOUS_CK_AUTO_ACTION_KIND = (
    "kind IN ('split', 'value_added', 'composite', 'equated', "
    "'family_assigned', 'family_changed')"
)
PREVIOUS_CK_AUTO_ACTION_UNDONE_PAIR = "(undone_at IS NULL) = (undone_by IS NULL)"


def _replace_check(table: str, name: str, expression: str) -> None:
    op.drop_constraint(name, table, type_="check")
    op.create_check_constraint(name, table, expression)


def upgrade() -> None:
    _replace_check("catalog_contexts", "ck_catalog_contexts_variant_split_hint", CK_VARIANT_SPLIT_HINT)
    op.add_column("catalog_contexts", sa.Column("split_suspect_dismissed", sa.Text(), nullable=True))
    _replace_check("catalog_auto_actions", "ck_catalog_auto_actions_kind", CK_AUTO_ACTION_KIND)
    _replace_check(
        "catalog_auto_actions", "ck_catalog_auto_actions_undone_pair", CK_AUTO_ACTION_UNDONE_PAIR
    )


def downgrade() -> None:
    bind = op.get_bind()
    merged = bind.execute(
        sa.text("SELECT count(*) FROM catalog_auto_actions WHERE kind = 'merge_back'")
    ).scalar_one()
    auto_undone = bind.execute(
        sa.text(
            "SELECT count(*) FROM catalog_auto_actions "
            "WHERE undone_at IS NOT NULL AND undone_by IS NULL"
        )
    ).scalar_one()
    total = bind.execute(
        sa.text(
            "SELECT count(*) FROM catalog_auto_actions WHERE kind = 'merge_back' "
            "OR (undone_at IS NOT NULL AND undone_by IS NULL)"
        )
    ).scalar_one()
    if total:
        raise RuntimeError(
            "Откат 0039 невозможен: в журнале ИИ есть записи, которые прежняя схема не выражает "
            f"(слияния в корень merge_back — {merged}, отмены автоматикой без автора — "
            f"{auto_undone}); всего: {total}. Схема не тронута. "
            "Записи журнала удаляет только человек."
        )

    _replace_check(
        "catalog_auto_actions", "ck_catalog_auto_actions_undone_pair",
        PREVIOUS_CK_AUTO_ACTION_UNDONE_PAIR,
    )
    _replace_check("catalog_auto_actions", "ck_catalog_auto_actions_kind", PREVIOUS_CK_AUTO_ACTION_KIND)
    op.drop_column("catalog_contexts", "split_suspect_dismissed")
    op.execute(
        "UPDATE catalog_contexts SET variant_split_hint = NULL WHERE variant_split_hint = 'path_suspect'"
    )
    _replace_check(
        "catalog_contexts", "ck_catalog_contexts_variant_split_hint", PREVIOUS_CK_VARIANT_SPLIT_HINT
    )
