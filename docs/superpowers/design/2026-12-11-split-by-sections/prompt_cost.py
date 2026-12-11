"""Замер на КОПИИ gca_dev_d85: что поставит сверка очереди, если сменить текст промпта значений.
Два прогона сверки всех неархивных контекстов (каждый — с откатом): как есть и с подменённым
VALUES_PROMPT. Разница по видам и единицам — цена смены промпта.
Из backend/: PYTHONPATH=. .venv/Scripts/python.exe <этот файл>. Пишет в КОПИЮ и откатывает."""
import sys
from collections import Counter

import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from config import settings
import services.variant_request as vr
from services.semantic_reconcile import NO_CAP, reconcile_semantic_jobs

url = make_url(settings.DATABASE_URL).set(database="gca_dev_d85")
assert url.database == "gca_dev_d85"
engine = sa.create_engine(url)

Q_JOBS = sa.text("""
select j.kind, j.status, coalesce(u.code,'(нет)') unit, count(*) n
from semantic_jobs j left join units_of_measure u on u.id=j.unit_id
where j.id > :maxid or (j.status in ('pending','privacy_hold','running') and j.updated_at >= :t0)
group by 1,2,3 order by 1,2,3""")


def run(patch: bool):
    with Session(engine) as db:
        maxid = db.execute(sa.text("select max(id) from semantic_jobs")).scalar_one()
        t0 = db.execute(sa.text("select now()")).scalar_one()
        before = Counter(
            {(r.kind, r.status, r.unit): r.n for r in db.execute(sa.text(
                "select j.kind, j.status, coalesce(u.code,'(нет)') unit, count(*) n from semantic_jobs j "
                "left join units_of_measure u on u.id=j.unit_id group by 1,2,3"))}
        )
        ids = db.execute(sa.text("select id from catalog_contexts where archived_at is null")).scalars().all()
        old = vr.VALUES_PROMPT
        if patch:
            vr.VALUES_PROMPT = old + "\n(правка)"
        try:
            rep = reconcile_semantic_jobs(db, ids, cap=NO_CAP, source="operation")
        finally:
            vr.VALUES_PROMPT = old
        db.flush()
        after = Counter(
            {(r.kind, r.status, r.unit): r.n for r in db.execute(sa.text(
                "select j.kind, j.status, coalesce(u.code,'(нет)') unit, count(*) n from semantic_jobs j "
                "left join units_of_measure u on u.id=j.unit_id group by 1,2,3"))}
        )
        cancels = db.execute(sa.text(
            "select j.kind, j.cancel_reason, coalesce(u.code,'(нет)') unit, count(*) from semantic_jobs j "
            "left join units_of_measure u on u.id=j.unit_id where j.updated_at >= :t0 and j.status='cancelled' "
            "group by 1,2,3 order by 1,2,3"), {"t0": t0}).all()
        new = db.execute(sa.text(
            "select j.kind, j.status, coalesce(u.code,'(нет)') unit, count(*) from semantic_jobs j "
            "left join units_of_measure u on u.id=j.unit_id where j.id > :m group by 1,2,3 order by 1,2,3"),
            {"m": maxid}).all()
        revived = db.execute(sa.text(
            "select j.kind, coalesce(u.code,'(нет)') unit, count(*) from semantic_jobs j "
            "left join units_of_measure u on u.id=j.unit_id where j.id <= :m and j.updated_at >= :t0 "
            "and j.status='pending' group by 1,2 order by 1,2"), {"m": maxid, "t0": t0}).all()
        db.rollback()
    return len(ids), rep, cancels, new, revived


for patch in (False, True):
    n, rep, cancels, new, revived = run(patch)
    print("=== промпт", "ПОДМЕНЁН" if patch else "как есть", "контекстов", n)
    print(rep.created, "создано", rep.revived, "оживлено", rep.cancelled, "снято", "пачка", rep.held_batch_id)
    print("снято:", cancels)
    print("новые:", new)
    print("оживлённые:", revived)
