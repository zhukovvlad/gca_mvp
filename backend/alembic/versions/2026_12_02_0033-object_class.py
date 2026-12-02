"""«Класс — свойство объекта»: перенос классов в объекты, представление, `RESTRICT`
(спека `2026-12-02-object-class-design.md` §2.1 шаги 1-4 и 6).

Первая из двух ревизий. Колонки `contracts.rate_class_id` и `tenders.rate_class_id` здесь живы и
`NOT NULL` — их удаляет `0034`, когда код уже не читает и не пишет их.

1. Объектам без класса присваивается единственный различный класс их договоров и тендеров.
2. Объект без класса, у которого договоры и тендеры разных классов, — `RuntimeError` с перечнем;
   транзакция откатывается, схема остаётся на `0032`.
3. Объекты с классом, у договоров или тендеров которых класс другой, — строка `WARNING` в журнал
   миграции (класс объекта побеждает, миграцию это не останавливает).
4. Представление `v_position_deviation_inputs` пересоздаётся: класс строки и норматив — по классу
   объекта (`JOIN objects`); состав и порядок колонок прежние.
6. `objects_rate_class_id_fkey` — `ON DELETE RESTRICT` вместо `SET NULL`.

`downgrade`: ключ объекта — снова `SET NULL`, представление — текстом 0016; перенесённые в объекты
классы остаются. Миграция `models.py` не импортирует; текст представления — константой здесь
(старые миграции не правятся).

Revision ID: 0033
Revises: 0032
Create Date: 2026-12-02
"""
import logging

import sqlalchemy as sa

from alembic import op

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

_VIEW_TAIL = """
    c.object_id,
    {class_expr}                                     AS rate_class_id,
    pi.catalog_position_id,
    pi.job_title_in_proposal,
    pi.unit_id,
    pi.unit_cost_total,
    COALESCE(pi.suggested_quantity, pi.quantity)     AS weight,
    COALESCE(e.data_prepared_on_date, c.signed_date) AS comparison_date,
    rs.id                                            AS rate_standard_id,
    rs.standard_unit_rate,
    COALESCE(e.vat_rate_base_override, p.vat_rate)   AS vat_rate_base,
    e.vat_rate_target
FROM position_items pi
JOIN proposals        p  ON p.id  = pi.proposal_id
JOIN lots             l  ON l.id  = p.lot_id
JOIN estimates        e  ON e.id  = l.estimate_id
JOIN contracts        c  ON c.id  = e.contract_id
{object_join}JOIN catalog_positions cp ON cp.id = pi.catalog_position_id
LEFT JOIN rate_standards rs
       ON rs.catalog_position_id = pi.catalog_position_id
      AND rs.rate_class_id       = {class_expr}
      AND daterange(rs.valid_from, rs.valid_to, '[)')
          @> COALESCE(e.data_prepared_on_date, c.signed_date)
WHERE pi.is_chapter = false
  AND pi.unit_cost_total > 0
  AND pi.unit_cost_total <> 'NaN'::numeric
  AND pi.unit_cost_total <> 'Infinity'::numeric
  AND pi.unit_cost_total <> '-Infinity'::numeric
  AND cp.kind = 'POSITION'
"""

_VIEW_HEAD = """
CREATE VIEW v_position_deviation_inputs AS
SELECT
    pi.id                                            AS position_item_id,
    pi.proposal_id,
    p.lot_id,
    l.estimate_id,
    e.contract_id,"""

# Текст 0016 (класс — договора) и он же с двумя правками: JOIN objects, класс объекта.
V_POSITION_DEVIATION_INPUTS_0016 = _VIEW_HEAD + _VIEW_TAIL.format(
    class_expr="c.rate_class_id", object_join=""
)
V_POSITION_DEVIATION_INPUTS_0033 = _VIEW_HEAD + _VIEW_TAIL.format(
    class_expr="o.rate_class_id", object_join="JOIN objects o ON o.id = c.object_id\n"
)

_TRANSFER = """
WITH cls AS (
    SELECT object_id, rate_class_id FROM contracts
    UNION
    SELECT object_id, rate_class_id FROM tenders
), one AS (
    SELECT object_id, min(rate_class_id) AS rate_class_id
    FROM cls GROUP BY object_id HAVING count(DISTINCT rate_class_id) = 1
)
UPDATE objects o SET rate_class_id = one.rate_class_id
FROM one WHERE o.id = one.object_id AND o.rate_class_id IS NULL
"""

# Классы договоров и тендеров объекта, отличные от класса объекта (у объекта без класса — все).
_OTHER_CLASSES = """
SELECT o.id, o.title, oc.title AS object_class,
       string_agg(DISTINCT '«' || rc.title || '»', ', ' ORDER BY '«' || rc.title || '»') AS others
FROM objects o
LEFT JOIN rate_classes oc ON oc.id = o.rate_class_id
JOIN (
    SELECT object_id, rate_class_id FROM contracts
    UNION
    SELECT object_id, rate_class_id FROM tenders
) cls ON cls.object_id = o.id
JOIN rate_classes rc ON rc.id = cls.rate_class_id
WHERE o.rate_class_id IS DISTINCT FROM cls.rate_class_id
GROUP BY o.id, o.title, oc.title
ORDER BY o.id
"""


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(_TRANSFER))

    rows = bind.execute(sa.text(_OTHER_CLASSES)).all()
    unresolved = [r for r in rows if r.object_class is None]
    if unresolved:
        lines = [
            f"объект {r.id} «{r.title}»: классы договоров и тендеров — {r.others}; "
            "задайте объекту класс и повторите миграцию"
            for r in unresolved
        ]
        raise RuntimeError("Миграция 0033 остановлена:\n" + "\n".join(lines))
    for r in rows:
        log.warning(
            "объект %s «%s»: класс «%s»; у договоров/тендеров было %s",
            r.id, r.title, r.object_class, r.others,
        )

    op.execute("DROP VIEW IF EXISTS v_position_deviation_inputs")
    op.execute(V_POSITION_DEVIATION_INPUTS_0033)

    op.drop_constraint("objects_rate_class_id_fkey", "objects", type_="foreignkey")
    op.create_foreign_key(
        "objects_rate_class_id_fkey", "objects", "rate_classes", ["rate_class_id"], ["id"],
        ondelete="RESTRICT",
    )


def downgrade() -> None:
    op.drop_constraint("objects_rate_class_id_fkey", "objects", type_="foreignkey")
    op.create_foreign_key(
        "objects_rate_class_id_fkey", "objects", "rate_classes", ["rate_class_id"], ["id"],
        ondelete="SET NULL",
    )
    op.execute("DROP VIEW IF EXISTS v_position_deviation_inputs")
    op.execute(V_POSITION_DEVIATION_INPUTS_0016)
