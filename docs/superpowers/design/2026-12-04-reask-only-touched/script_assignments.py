"""Долг 78, миграция закрепления: перечень скриптовых ручных назначений семьи.
Только чтение базы. Запуск из backend/ (PYTHONPATH=.):
    python script_assignments.py OUT.csv
Берёт события `context_family_assigned` с источником manual от временного админа id 40, под
которым скрипты по слову пользователя назначали семьи (29.11–04.12.2026). `current_now` —
событие последнее у контекста и совпадает с текущей семьёй и источником. Наименований нет."""
import csv, sys
import sqlalchemy as sa
from database import SessionLocal
with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    rows = db.execute(sa.text("""
      with ev as (select id, context_id, created_at, (payload->>'to_family_id')::bigint fam
                  from semantic_events where event_type='context_family_assigned' and actor_id=40 and payload->>'source'='manual'),
      last as (select distinct on (context_id) context_id, id from semantic_events
               where event_type='context_family_assigned' order by context_id, id desc)
      select ev.id, ev.context_id, date(ev.created_at) d, ev.fam, (last.id = ev.id and c.work_family_id = ev.fam and c.family_source='manual') cur
      from ev join catalog_contexts c on c.id=ev.context_id left join last on last.context_id=ev.context_id order by ev.id""")).all()
    db.rollback()
import collections
c = collections.Counter((str(r.d), r.cur) for r in rows)
for k in sorted(c): print(k, c[k])
print("min/max id", rows[0].id, rows[-1].id, "total", len(rows))
with open(sys.argv[1], "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f); w.writerow(["event_id", "context_id", "date", "family_id", "current_now"])
    for r in rows: w.writerow([r.id, r.context_id, r.d, r.fam, int(bool(r.cur))])
