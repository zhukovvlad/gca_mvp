"""Копия gca_dev_d85, чтение. Для исходных позиций трёх неподелённых частей м³ (6176, 6976, 7007):
все не отменённые системные деления позиции, все строки всех их частей; группы при уровне от корня и
от ближайшего раздела и годятся ли правила, если правил этих делений нет (они отменены переделением).
Из backend/: PYTHONPATH=. .venv/Scripts/python.exe <этот файл>"""
import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from config import settings
from services.auto_split import SplitGroup, choose_rule, load_member_paths, plan_groups
from services.context_routing import chapter_context

db = Session(sa.create_engine(make_url(settings.DATABASE_URL).set(database="gca_dev_d85")))
for original in (6176, 6976, 7007):
    records = db.execute(sa.text(
        "select id, payload from catalog_auto_actions where kind='split' and context_id=:c "
        "and undone_at is null order by id"), {"c": original}).all()
    parts = sorted({g["context_id"] for r in records for g in r.payload["groups"]})
    own_rules = {rid for r in records for rid in r.payload["rule_ids"]}
    paths = {}
    for p in parts:
        paths.update(load_member_paths(db, p))
    bucket = db.execute(sa.text("select bucket_id from catalog_contexts where id=:c"), {"c": original}).scalar_one()
    earlier = [r.predicate for r in db.execute(sa.text(
        "select id, predicate from context_routing_rules where bucket_id=:b order by ordinal"), {"b": bucket})
        if r.id not in own_rules]
    chains = {m: chapter_context(db, m) for m in paths}
    print("== исходная", original, "делений", [r.id for r in records], "частей", parts,
          "строк", len(paths), "прочих правил корзины", len(earlier))
    for name, pp in (("корень", paths), ("ближайший", {k: tuple(reversed(v)) for k, v in paths.items()})):
        plan = plan_groups(pp)
        if plan is None:
            print("  ", name, "делить нечего")
            continue
        groups = [
            SplitGroup(title=paths[g.member_ids[0]][len(paths[g.member_ids[0]]) - 1 - plan.level]
                       if (name == "ближайший" and g.title) else g.title, member_ids=g.member_ids)
            for g in plan.groups
        ]
        print("  ", name, "уровень", plan.level, [(g.title[:45], len(g.member_ids)) for g in groups])
        for i, g in enumerate(groups[1:], 1):
            others = [x for j, x in enumerate(groups) if j != i]
            print("      правило", g.title[:35], "->", choose_rule(g, others, chains, earlier))
