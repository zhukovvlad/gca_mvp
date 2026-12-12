"""Откуда закрепление `migration` у частей делений: замер дизайна (раздел 2).

Только чтение; транзакция откатывается. Отказывает на базе `gca_dev` — запускать на копии.
Запуск из `backend/`:

    DATABASE_URL=<копия> PYTHONPATH=. .venv/Scripts/python.exe \
        ../docs/superpowers/design/2026-12-12-migration-pins-on-parts/provenance.py

Печатает по каждой родословной, у части которой закрепление `migration` не совпадает с
закреплением корня: единица, корень, архивирован ли корень, закрепление корня, класс текущего
назначения корня по таблице миграции `0036` (`manual/script`, `manual/cur`, `suggestion/<решение>`,
`auto_suggestion`), та ли семья у частей, части, их события `context_family_assigned` (человека,
всего), источник семьи частей, есть ли подсказка «к делению»; затем — итог по классам и число
контекстов с закреплением `migration` без единого собственного события назначения.
"""
import collections
import csv
import pathlib

import sqlalchemy as sa

from database import SessionLocal
from services.split_lineage import lineage_of

SCRIPTS = {
    (int(r["event_id"]), int(r["context_id"]), r["date"], int(r["family_id"]))
    for r in csv.DictReader(
        pathlib.Path("alembic/data/0036_script_assignments.csv").open(encoding="utf-8")
    )
}

with SessionLocal() as db:
    assert db.execute(sa.text("select current_database()")).scalar() != "gca_dev", "только копия"
    actions = db.execute(sa.text(
        "select id, context_id from catalog_auto_actions "
        "where kind = 'split' and undone_at is null order by id")).all()
    lineages = {}
    for action in actions:
        lineage = lineage_of(db, action.context_id)
        lineages[lineage.root_id] = lineage
    ctx = {r.id: r for r in db.execute(sa.text(
        "select c.id, c.work_family_id, c.family_source, c.family_pin_reason, c.family_pinned_at,"
        " c.archived_at, c.variant_split_hint, u.code as unit"
        " from catalog_contexts c join context_buckets b on b.id = c.bucket_id"
        " join catalog_positions p on p.id = b.catalog_position_id"
        " left join units_of_measure u on u.id = p.unit_id"))}

    def last_assignment(context_id):
        return db.execute(sa.text(
            "select id, payload, date(created_at) as d from semantic_events "
            "where context_id = :c and event_type = 'context_family_assigned' "
            "order by id desc limit 1"), {"c": context_id}).one_or_none()

    def root_class(root_id):
        """Строка таблицы миграции 0036 для текущего назначения корня."""
        c = ctx[root_id]
        ev = last_assignment(root_id)
        current = (
            ev is not None
            and str(ev.payload.get("to_family_id")) == str(c.work_family_id)
            and ev.payload.get("source") == c.family_source
        )
        if c.family_source == "manual":
            if current and (ev.id, root_id, str(ev.d), c.work_family_id) in SCRIPTS:
                return "manual/script"
            return "manual/cur" if current else "manual/nocur"
        if c.family_source == "suggestion":
            if not current or ev.payload.get("suggestion_id") is None:
                return "suggestion/nocur"
            decision = db.execute(
                sa.text("select decision from family_suggestions where id = :i"),
                {"i": int(ev.payload["suggestion_id"])}).scalar()
            return f"suggestion/{decision}"
        return str(c.family_source)

    summary = collections.Counter()
    for root_id, lineage in sorted(lineages.items()):
        root = ctx[root_id]
        parts = [
            p for p in lineage.context_ids
            if p != root_id and ctx[p].family_pin_reason == "migration"
            and ctx[p].family_pinned_at != root.family_pinned_at
        ]
        if not parts:
            continue
        own = {
            p: tuple(db.execute(sa.text(
                "select count(*) filter (where actor_id is not null), count(*) from semantic_events "
                "where context_id = :c and event_type = 'context_family_assigned'"), {"c": p}).one())
            for p in parts
        }
        same_family = all(ctx[p].work_family_id == root.work_family_id for p in parts)
        cls = root_class(root_id)
        print(root.unit, root_id, "архив" if root.archived_at else "не архив", root.family_pin_reason,
              cls, "семья та же" if same_family else "СЕМЬЯ ДРУГАЯ", parts, own,
              sorted({ctx[p].family_source for p in parts}),
              "подсказка" if any(ctx[c].variant_split_hint for c in lineage.context_ids) else "-")
        summary[(root.unit, cls, same_family)] += 1
    print()
    for key, count in sorted(summary.items(), key=str):
        print("родословных", key, count)
    print("контекстов migration без своего события назначения:", db.execute(sa.text(
        "select count(*) from catalog_contexts c where c.family_pin_reason = 'migration' and not exists "
        "(select 1 from semantic_events e where e.context_id = c.id "
        "and e.event_type = 'context_family_assigned')")).scalar())
    db.rollback()
