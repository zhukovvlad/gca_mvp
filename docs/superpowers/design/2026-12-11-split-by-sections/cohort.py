"""Замер на КОПИИ gca_dev_d85, только чтение.
1) Когорта п. 1: главный параметр со значением-составным (all/any) из путей; сколько у контекста
   разных ближайших разделов и разных путей; делят ли пути значения между собой.
2) Контексты «к делению»: уровень от корня против уровня от ближайшего раздела, части прежних делений.
Из backend/: PYTHONPATH=. .venv/Scripts/python.exe <этот файл>"""
import json
import sys
from collections import Counter, defaultdict

import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from config import settings
from parser.sanitize_text import normalize_job_title_with_lemmatization as norm
from services.auto_split import load_member_paths, plan_groups
from services.variant_request import load_values_material

url = make_url(settings.DATABASE_URL).set(database="gca_dev_d85")
assert url.database == "gca_dev_d85"
db = Session(sa.create_engine(url))
OUT = sys.argv[1] if len(sys.argv) > 1 else None

rows = db.execute(sa.text("""
select cpv.context_id, u.code unit, fpv.composite_kind ck, fpv.id vid, fp.name pname,
       array(select p.value from family_value_parts vp join family_parameter_values p on p.id=vp.part_value_id
             where vp.value_id=fpv.id order by p.id) parts,
       cp.standard_job_title title
from context_parameter_values cpv
join family_parameters fp on fp.id=cpv.parameter_id and fp.role='main' and fp.archived_at is null
join family_parameter_schemas s on s.id=fp.schema_id and s.status='frozen'
join family_parameter_values fpv on fpv.id=cpv.value_id and fpv.composite_kind is not null
join catalog_contexts c on c.id=cpv.context_id and c.archived_at is null
join context_buckets b on b.id=c.bucket_id join catalog_positions cp on cp.id=b.catalog_position_id
left join units_of_measure u on u.id=cp.unit_id
where cpv.source='path' and cpv.schema_id=s.id
order by 1""")).mappings().all()

mat = load_values_material(db, [r["context_id"] for r in rows])
summary_v = Counter()


def nearest_named(path, parts):
    """Части, которые называет путь: ближайший к строке раздел, назвавший хоть одну часть."""
    for heading in reversed([x.strip() for x in path.split(" / ")]):
        h = norm(heading) or ""
        found = frozenset(v for v in parts if (norm(v) or "") and (norm(v) or "") in h)
        if found:
            return found
    return frozenset()


def rule_disjoint_nearest(paths, parts):
    """Правило В: есть два пути, чьи наборы непусты и не пересекаются."""
    sets = [s for s in (nearest_named(p, parts) for p in paths) if s]
    return any(not (x & y) for i, x in enumerate(sets) for y in sets[i + 1:])


# Отрицательный пример ревью: оба пути называют АПТ и ВПВ, буквально один - обе части, другой - одну.
_apt = ["автоматическое пожаротушение", "внутренний противопожарный водопровод"]
assert not rule_disjoint_nearest(
    ["Автоматическое пожаротушение / АПТ и внутренний противопожарный водопровод",
     "АПТ и внутренний противопожарный водопровод"], _apt)
assert rule_disjoint_nearest(["Лобби / Стены", "Лобби / Потолок"], ["стены", "потолок"])
assert rule_disjoint_nearest(["Пол / Финишная отделка", "Стены / Финишная отделка"], ["пол", "стены"])
summary = Counter()
detail = []
for r in rows:
    m = mat.get(r["context_id"])
    if m is None:
        summary[("нет материала",)] += 1
        continue
    chains = [tuple(x.strip() for x in p.split(" / ")) for p in m.paths]
    nearest = {norm(ch[-1]) for ch in chains if ch}
    # какие части значения называет каждый путь (по нормализованной подстроке)
    def named(path):
        p = norm(path) or ""
        return frozenset(v for v in r["parts"] if (norm(v) or "") and (norm(v) or "") in p)
    per_path = [named(p) for p in m.paths]
    partitioned = len({s for s in per_path if s}) > 1  # правило Б (редакция 1)
    rule_v = rule_disjoint_nearest(m.paths, r["parts"])  # правило В (редакция 3)
    if rule_v:
        try:
            mp = load_member_paths(db, r["context_id"])
            rule_v = plan_groups({k: tuple(reversed(v)) for k, v in mp.items()}) is not None
        except Exception:
            rule_v = False
    summary_v[(r["unit"], r["ck"], "В ловит" if rule_v else "В не ловит",
               "Б ловит" if partitioned else "Б не ловит")] += 1
    key = (r["unit"], r["ck"], "ближ>1" if len(nearest) > 1 else "ближ=1",
           "делят" if partitioned else "не делят", "путей>1" if len(m.paths) > 1 else "путь=1")
    summary[key] += 1
    detail.append({"ctx": r["context_id"], "unit": r["unit"], "ck": r["ck"], "param": r["pname"],
                   "parts": list(r["parts"]), "title": r["title"], "paths": list(m.paths),
                   "nearest_n": len(nearest), "partitioned": partitioned, "rule_v": rule_v,
                   "per_path": [sorted(s) for s in per_path]})

print("== правила В и Б (единица, вид, В, Б)")
for k, v in sorted(summary_v.items(), key=lambda kv: tuple(map(str, kv[0]))):
    print(k, v)
print("== когорта: составное из путей (единица, вид, ближайших, делят ли пути значения, путей)")
for k, v in sorted(summary.items(), key=lambda kv: tuple(map(str, kv[0]))):
    print(k, v)

# 2) «к делению»
ctxs = db.execute(sa.text("""
select c.id, u.code unit,
  (select j.status from semantic_jobs j where j.kind='auto_split' and j.context_id=c.id order by j.id desc limit 1) last_job,
  exists(select 1 from context_members m where m.context_id=c.id and m.routed_by='rule') ruled,
  exists(select 1 from context_members m where m.context_id=c.id and m.routed_by='manual') manual,
  c.auto_split_blocked_at is not null blocked
from catalog_contexts c join context_buckets b on b.id=c.bucket_id
join catalog_positions cp on cp.id=b.catalog_position_id left join units_of_measure u on u.id=cp.unit_id
where c.variant_split_hint='path_conflict' and c.archived_at is null order by 1""")).mappings().all()
pc = Counter()
pc_detail = []
for c in ctxs:
    try:
        paths = load_member_paths(db, c["id"])
    except Exception:
        pc[(c["unit"], "цикл")] += 1
        continue
    root = plan_groups(paths)
    # уровень от ближайшего: первый индекс от листа, где ближайшие (с конца) различаются
    rev = {k: tuple(reversed(v)) for k, v in paths.items()}
    leaf = plan_groups(rev)
    root_g = len(root.groups) if root else 0
    leaf_g = len(leaf.groups) if leaf else 0
    leaf_lvl = leaf.level if leaf else None
    pc[(c["unit"], c["last_job"], "часть прежнего" if c["ruled"] else "-", "ручн" if c["manual"] else "-",
        "блок" if c["blocked"] else "-", f"корень:{root.level if root else None}/{root_g}гр",
        f"лист:{leaf_lvl}/{leaf_g}гр")] += 1
    pc_detail.append({"ctx": c["id"], "unit": c["unit"], "last_job": c["last_job"], "ruled": c["ruled"],
                      "root_level": root.level if root else None, "root_groups": root_g,
                      "leaf_level": leaf_lvl, "leaf_groups": leaf_g,
                      "paths": sorted({" / ".join(p) for p in paths.values()})})
print("== «к делению»: единица, посл. задание автоделения, часть прежнего, ручные, блок, уровень от корня, от листа")
for k, v in sorted(pc.items(), key=lambda kv: tuple(map(str, kv[0]))):
    print(k, v)
print("всего «к делению»", len(ctxs))
if OUT:
    json.dump({"cohort": detail, "to_split": pc_detail}, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
