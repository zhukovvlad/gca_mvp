"""Копия gca_dev_d85, чтение: сколько групп (обращений модели) дал бы план «от ближайшего раздела» когорте,
которую ловит проверка «пути делят значения». Аргумент — JSON, который пишет cohort.py."""
import json, sys, sqlalchemy as sa
from collections import Counter
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from config import settings
from services.auto_split import load_member_paths, plan_groups
db = Session(sa.create_engine(make_url(settings.DATABASE_URL).set(database="gca_dev_d85")))
d = json.load(open(sys.argv[1], encoding="utf-8"))
def leaf(c):
    p = load_member_paths(db, c); pl = plan_groups({k: tuple(reversed(v)) for k, v in p.items()})
    return len(pl.groups) if pl else 0
flag = [x for x in d["cohort"] if x["partitioned"]]
by = Counter(); calls = Counter()
for x in flag:
    by[(x["unit"], x["ck"])] += 1; calls[x["unit"]] += leaf(x["ctx"])
print("ловит проверка:", dict(by), "групп-обращений:", dict(calls), [x["ctx"] for x in flag])
print("не ловит 6062:", [x["partitioned"] for x in d["cohort"] if x["ctx"] == 6062])
