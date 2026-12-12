"""Разбор `catalog-split-sections` без `--apply` по всем единицам: нынешний код против правила
«закрепление `migration` на части с семьёй корня — не решение»: замер дизайна (раздел 3).

Правило подменяется в памяти процесса (`_part_decided_by_hand`), в коде не меняется. Данные
варианта А (снять 33 закрепления) дают тот же итог разбора: условие применимости смотрит на
те же части. Только чтение; транзакция откатывается. Отказывает на базе `gca_dev`.
Запуск из `backend/`:

    DATABASE_URL=<копия> PYTHONPATH=. .venv/Scripts/python.exe \
        ../docs/superpowers/design/2026-12-12-migration-pins-on-parts/measure.py

Печать: по единице — корни и группы (вопросы модели) до и после, корни, появившиеся после
(«+»), признак «план совпал с нынешним разбиением» (тогда задание закрывается без вызова модели,
спека разбиения по разделам §5.3), склейки без задания (`hint_only`) до и после.
"""
import collections

import sqlalchemy as sa

import services.auto_split as auto_split
from config import settings
from database import SessionLocal
from services.split_backfill import split_sections

ORIGINAL = auto_split._part_decided_by_hand


def patched(root, rows, bans):
    """То же, что `_part_decided_by_hand`, но закрепление `migration` на части не считается."""
    root_bans = bans.get(root.id, set())
    return any(
        row.id != root.id
        and (
            row.pending_family_id is not None
            or row.work_family_id != root.work_family_id
            or (
                row.family_pinned_at is not None
                and row.family_pin_reason != "migration"
                and auto_split._pin_of(row) != auto_split._pin_of(root)
            )
            or bans.get(row.id, set()) != root_bans
        )
        for row in rows
    )


with SessionLocal() as db:
    assert db.execute(sa.text("select current_database()")).scalar() != "gca_dev", "только копия"
    units = [r[0] for r in db.execute(sa.text("select code from units_of_measure order by code"))]
    before = {code: split_sections(db, unit_code=code, apply=False, settings=settings) for code in units}
    auto_split._part_decided_by_hand = patched
    after = {code: split_sections(db, unit_code=code, apply=False, settings=settings) for code in units}
    same = {
        root.root_id: auto_split.prepare_auto_split(
            db, root.root_id, level=None, settings=settings, assume_hint=root.step == "glued"
        ).same_partition
        for report in after.values() for root in report.roots
    }
    auto_split._part_decided_by_hand = ORIGINAL
    db.rollback()

    total = collections.Counter()
    for code in units:
        b, a = before[code], after[code]
        if not (b.roots or a.roots or b.hint_only or a.hint_only):
            continue
        bg = sum(len(r.groups) for r in b.roots)
        ag = sum(len(r.groups) for r in a.roots)
        print(f"== {code}: до {len(b.roots)} корней / {bg} групп, hint_only {len(b.hint_only)};"
              f" после {len(a.roots)} / {ag}, hint_only {len(a.hint_only)}")
        was = {r.root_id for r in b.roots}
        for r in a.roots:
            print(f"  {'  ' if r.root_id in was else '+ '}{r.step} {r.root_id} [{r.family_title}]"
                  f" {r.title[:60]!r} групп {len(r.groups)}"
                  f"{' ПЛАН СОВПАЛ' if same[r.root_id] else ''}")
        for h in b.hint_only:
            print(f"   до: hint_only {h.context_id} -> {h.root_id} {h.reason} {h.title[:60]!r}")
        for h in a.hint_only:
            print(f"   после: hint_only {h.context_id} -> {h.root_id} {h.reason} {h.title[:60]!r}")
        total["корней до"] += len(b.roots)
        total["корней после"] += len(a.roots)
        total["групп до"] += bg
        total["групп после"] += ag
    print(dict(total))
