"""Репетиция варианта А на копии: отбор частей по условию редакции 3 (раздел 4, А), настоящее снятие
их закреплений в транзакции, затем штатный `catalog-split-sections` без `--apply` по всем
единицам — до и после снятия. Транзакция откатывается; отказывает на базе `gca_dev`. Ответ на
ревью Codex гейта 1 (замечания 1 и 2): замер без подмены правила, с проверкой происхождения.
Запуск из `backend/`:

    DATABASE_URL=<копия> PYTHONPATH=. .venv/Scripts/python.exe \
        ../docs/superpowers/design/2026-12-12-migration-pins-on-parts/rehearse.py

Источник части — контекст записи деления, из которого её выделили; если у источника нет своего
события назначения, а сам он — часть, источник ищется выше. Часть отбирается, если: закрепление
`migration`; часть действующей записи `split`; у неё нет своих событий `context_family_assigned`;
семья, происхождение семьи и время назначения (`family_at`, не пустое) те же, что у источника:
источник с деления не переназначали, и его текущее назначение — то, что унаследовала часть
(ревью Codex редакции 3); текущее назначение источника — строка
таблицы `0036` «не закреплять»: подсказка с решением `accepted`/`accepted_pending`, автоматика
или скриптовый прогон из перечня.
"""
import collections
import csv
import pathlib

import sqlalchemy as sa

from config import settings
from database import SessionLocal
from services.split_backfill import split_sections
from services.split_lineage import part_ids

SCRIPTS = {
    (int(r["event_id"]), int(r["context_id"]), r["date"], int(r["family_id"]))
    for r in csv.DictReader(
        pathlib.Path("alembic/data/0036_script_assignments.csv").open(encoding="utf-8")
    )
}
NOT_PINNED_DECISIONS = ("accepted", "accepted_pending")


def report(db, units):
    out = {}
    for code in units:
        rep = split_sections(db, unit_code=code, apply=False, settings=settings)
        out[code] = (len(rep.roots), sum(len(r.groups) for r in rep.roots), len(rep.hint_only),
                     sorted(r.root_id for r in rep.roots))
    return out


with SessionLocal() as db:
    assert db.execute(sa.text("select current_database()")).scalar() != "gca_dev", "только копия"
    units = [r[0] for r in db.execute(sa.text("select code from units_of_measure order by code"))]
    ctx = {r.id: r for r in db.execute(sa.text(
        "select id, work_family_id, family_source, family_at, family_pin_reason from catalog_contexts"))}
    own = collections.defaultdict(list)
    for e in db.execute(sa.text(
            "select id, context_id, payload, date(created_at) d from semantic_events "
            "where event_type = 'context_family_assigned' order by id")):
        own[e.context_id].append(e)
    parent = {}
    for a in db.execute(sa.text(
            "select context_id, payload from catalog_auto_actions where kind = 'split' "
            "and undone_at is null order by id")):
        for part in part_ids(a.payload)[1:]:
            parent[part] = a.context_id

    def source_of(part):
        src, seen = parent[part], {part}
        while not own[src] and src in parent and src not in seen:
            seen.add(src)
            src = parent[src]
        return src

    def unpinned_by_0036(src):
        c = ctx[src]
        if not own[src]:
            return False
        ev = own[src][-1]
        if str(ev.payload.get("to_family_id")) != str(c.work_family_id) \
                or ev.payload.get("source") != c.family_source:
            return False
        if c.family_source == "auto_suggestion":
            return True
        if c.family_source == "manual":
            return (ev.id, src, str(ev.d), c.work_family_id) in SCRIPTS
        if c.family_source == "suggestion" and ev.payload.get("suggestion_id") is not None:
            return db.execute(sa.text("select decision from family_suggestions where id = :i"),
                              {"i": int(ev.payload["suggestion_id"])}).scalar() in NOT_PINNED_DECISIONS
        return False

    chosen, refused = [], collections.Counter()
    for part in sorted(parent):
        c = ctx[part]
        if c.family_pin_reason != "migration" or own[part]:
            continue
        src = source_of(part)
        s = ctx[src]
        if (c.work_family_id, c.family_source) != (s.work_family_id, s.family_source):
            refused["семья или происхождение другие"] += 1
        elif c.family_at is None or c.family_at != s.family_at:
            refused["назначение источника не то, что унаследовано"] += 1
        elif not unpinned_by_0036(src):
            refused["источник по таблице 0036 закреплён"] += 1
        else:
            chosen.append(part)
    print("отобрано частей:", len(chosen), chosen)
    print("отказано:", dict(refused))

    before = report(db, units)
    db.execute(sa.text(
        "update catalog_contexts set family_pinned_at = null, family_pinned_by = null, "
        "family_pin_reason = null, family_pin_action_id = null where id = any(:ids)"),
        {"ids": chosen})
    db.flush()
    after = report(db, units)
    db.rollback()
    for code in units:
        if before[code][:3] != (0, 0, 0) or after[code][:3] != (0, 0, 0):
            print(f"{code}: до {before[code][0]} корней / {before[code][1]} групп, hint_only "
                  f"{before[code][2]}; после {after[code][0]} / {after[code][1]}, hint_only "
                  f"{after[code][2]}; новые корни "
                  f"{sorted(set(after[code][3]) - set(before[code][3]))}")
