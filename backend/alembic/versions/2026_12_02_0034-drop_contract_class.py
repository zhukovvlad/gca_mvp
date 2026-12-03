"""«Класс — свойство объекта»: колонки класса договора и тендера удалены
(спека `2026-12-02-object-class-design.md` §2.1 шаг 5, §2.2).

Вторая из двух ревизий. К этому моменту `0033` перенесла классы в объекты, представление читает
класс объекта, а код ни читает, ни пишет `contracts.rate_class_id` и `tenders.rate_class_id`.

`upgrade`: колонки удаляются вместе с ключами и индексами.

`downgrade`: колонки возвращаются, заполняются классом объекта, становятся `NOT NULL`; ключи и
индексы — с прежними именами. Договор или тендер на объекте без класса (по инварианту невозможен)
останавливает откат `RuntimeError` с перечнем, транзакция откатывается целиком (спека §2.2).

Revision ID: 0034
Revises: 0033
Create Date: 2026-12-02
"""
import sqlalchemy as sa

from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None

# (таблица, имя ключа, имя индекса)
_TABLES = (
    ("contracts", "contracts_rate_class_id_fkey", "ix_contracts_rate_class_id"),
    ("tenders", "fk_tenders_rate_class_id", "ix_tenders_rate_class_id"),
)


def upgrade() -> None:
    for table, fk, ix in _TABLES:
        op.drop_index(ix, table_name=table)
        op.drop_constraint(fk, table, type_="foreignkey")
        op.drop_column(table, "rate_class_id")


def downgrade() -> None:
    for table, fk, ix in _TABLES:
        op.add_column(table, sa.Column("rate_class_id", sa.BigInteger(), nullable=True))
        op.execute(
            f"UPDATE {table} t SET rate_class_id = o.rate_class_id "
            "FROM objects o WHERE o.id = t.object_id"
        )
        orphans = op.get_bind().execute(sa.text(
            f"SELECT t.id, o.id AS object_id, o.title FROM {table} t "
            "JOIN objects o ON o.id = t.object_id WHERE t.rate_class_id IS NULL ORDER BY t.id"
        )).all()
        if orphans:
            raise RuntimeError(
                f"Откат 0034 остановлен: у объектов нет класса ({table}):\n"
                + "\n".join(f"{table} {r.id}: объект {r.object_id} «{r.title}»" for r in orphans)
                + "\nзадайте объектам класс и повторите откат"
            )
        op.alter_column(table, "rate_class_id", nullable=False)
        op.create_foreign_key(fk, table, "rate_classes", ["rate_class_id"], ["id"])
        op.create_index(ix, table, ["rate_class_id"])
