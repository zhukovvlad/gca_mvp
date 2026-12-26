"""Способ объёма у вида раздела (спека `2026-12-26-concrete-section-design.md` §1):
`model` — объём по ответу модели, `rows` — сумма объёмов строк семьи вида.

Прежние виды получают `model`, данные миграция не трогает и видов не заводит: их заводит
команда `python -m cli seed-section-kinds`. `downgrade` отказывает, пока есть виды `rows`.

Revision ID: 0043
Revises: 0042
Create Date: 2026-12-26
"""
import sqlalchemy as sa

from alembic import op

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None

#: Литералы продублированы из `models.py` (миграция его не импортирует); паритет —
#: `test_rows_kind.py`.
CK_SECTION_KIND_VOLUME_METHOD = "volume_method IN ('model', 'rows')"
CK_SECTION_KIND_ROWS_METHOD = "volume_method = 'model' OR (divisor = 'none' AND check_mode = 'sum')"
UQ_ROWS_ARTICLE_WHERE = "volume_method = 'rows'"


def upgrade() -> None:
    op.add_column(
        "section_kinds",
        sa.Column("volume_method", sa.Text(), nullable=False, server_default=sa.text("'model'")),
    )
    op.create_check_constraint(
        "ck_section_kinds_volume_method", "section_kinds", CK_SECTION_KIND_VOLUME_METHOD
    )
    op.create_check_constraint(
        "ck_section_kinds_rows_method", "section_kinds", CK_SECTION_KIND_ROWS_METHOD
    )
    op.create_index(
        "uq_section_kinds_rows_article",
        "section_kinds",
        ["work_category_id", "work_type_id"],
        unique=True,
        postgresql_where=sa.text(UQ_ROWS_ARTICLE_WHERE),
    )


def downgrade() -> None:
    count = op.get_bind().execute(
        sa.text("SELECT count(*) FROM section_kinds WHERE volume_method = 'rows'")
    ).scalar_one()
    if count:
        raise RuntimeError(
            f"откат 0043 невозможен, видов разделов способа rows: {count}. Их удаляют вручную."
        )
    op.drop_index("uq_section_kinds_rows_article", table_name="section_kinds")
    op.drop_constraint("ck_section_kinds_rows_method", "section_kinds", type_="check")
    op.drop_constraint("ck_section_kinds_volume_method", "section_kinds", type_="check")
    op.drop_column("section_kinds", "volume_method")
