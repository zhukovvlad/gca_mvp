"""Признак вида работ `price_basis`: `area` — цена на м² здания и класс, `volume` — оценка по
объёмам, класс здания не учитывается.

`volume` получает вид с названием «Нулевой цикл» (без учёта регистра и крайних пробелов); нет
такого вида — все остаются `area`. Дальше программа смотрит только на признак. `downgrade`
удаляет колонку вместе с ограничением.

Revision ID: 0042
Revises: 0041
Create Date: 2026-12-25
"""
import sqlalchemy as sa

from alembic import op

revision = "0042"
down_revision = "0041"
branch_labels = None
depends_on = None

#: Литерал продублирован из `models.py` (миграция его не импортирует); паритет —
#: `test_price_basis_schema.py`.
CK_WORK_TYPE_PRICE_BASIS = "price_basis IN ('area', 'volume')"


def upgrade() -> None:
    op.add_column(
        "work_types",
        sa.Column("price_basis", sa.Text(), nullable=False, server_default=sa.text("'area'")),
    )
    op.create_check_constraint("ck_work_types_price_basis", "work_types", CK_WORK_TYPE_PRICE_BASIS)
    op.execute("UPDATE work_types SET price_basis = 'volume' WHERE lower(btrim(title)) = 'нулевой цикл'")


def downgrade() -> None:
    op.drop_column("work_types", "price_basis")
