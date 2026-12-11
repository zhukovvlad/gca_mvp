"""Проверка дешёвого поиска кандидатов по тексту определения (вариант В, п. 13в). Только чтение gca_dev.
Из backend/: PYTHONPATH=. python ../tasks/wave-scope/search_sim.py -> search_sim.json, сводка.

Для каждой семьи шт, правленой в аудите 08–09.12: запрос — название + часть «Входит:» определения (до «Не входит»).
Каждая живая строка шт получает вес — сумму idf основ слов наименования (+ путь раздела), встретившихся в запросе.
Мера: доля нынешних строк семьи среди первых K кандидатов (как если бы семья только что появилась) и размер
пула «хоть одно общее слово». Основа — первые 5 букв слова (грубая замена морфологии)."""
import json, math, pathlib, re
from collections import Counter
import sqlalchemy as sa
from database import SessionLocal

HERE = pathlib.Path(__file__).parent
FAMS = {150, 498, 31, 502, 503, 294, 9, 14, 38, 140, 32, 11, 28, 143, 155, 158, 160, 161, 162, 168, 288, 291, 300,
        302, 305, 310, 316, 12, 153, 304, 308, 462, 383}
STOP = {"для", "или", "все", "том", "числе", "при", "без", "под", "над", "это", "как", "что", "так", "его", "них",
        "шт", "поставк", "монта", "устро", "устан", "издел", "работ", "входи", "семья", "также"}
WORD = re.compile(r"[a-zа-яё0-9]+", re.I)

def stems(text: str) -> set[str]:
    out = set()
    for w in WORD.findall((text or "").lower().replace("ё", "е")):
        if len(w) < 3 or w.isdigit():
            continue
        s = w[:5]
        if s not in STOP and w not in STOP:
            out.add(s)
    return out

def included(definition: str) -> str:
    d = definition or ""
    d = d.split("Не входит")[0]
    return d.replace("Входит:", " ")

with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    rows = db.execute(sa.text("""
        select c.id, c.work_family_id fam, p.standard_job_title n
        from catalog_contexts c join context_buckets b on b.id = c.bucket_id
        join catalog_positions p on p.id = b.catalog_position_id
        join units_of_measure u on u.id = p.unit_id
        where c.archived_at is null and p.unit_id = 7""")).all()
    fams = {r.id: r for r in db.execute(sa.text(
        "select id, title, definition from work_families where id = any(:i)"), {"i": list(FAMS)}).all()}
    db.rollback()

doc = {r.id: stems(r.n) for r in rows}
df = Counter(s for st in doc.values() for s in st)
N = len(doc)
idf = {s: math.log(N / c) for s, c in df.items()}
result, agg = [], []
for fid, f in sorted(fams.items()):
    q = stems(f.title) | stems(included(f.definition))
    scored = sorted(((sum(idf[s] for s in doc[r.id] & q), r.id) for r in rows), reverse=True)
    rank = {cid: i for i, (_, cid) in enumerate(scored)}
    pool = sum(1 for sc, _ in scored if sc > 0)
    members = [r.id for r in rows if r.fam == fid]
    if not members:
        continue
    rec = {K: sum(rank[m] < K for m in members) / len(members) for K in (50, 100, 200, 400)}
    hit_any = sum(scored[rank[m]][0] > 0 for m in members) / len(members)
    result.append({"family": fid, "title": f.title, "members": len(members), "pool_any_overlap": pool,
                   "recall_any_overlap": round(hit_any, 3), **{f"recall@{K}": round(v, 3) for K, v in rec.items()}})
    agg.append((len(members), rec, hit_any, pool))

(HERE / "search_sim.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), "utf-8")
tot = sum(m for m, *_ in agg)
summary = {"contexts_pcs": N, "families": len(agg), "members_total": tot,
           **{f"weighted_recall@{K}": round(sum(m * r[K] for m, r, _, _ in agg) / tot, 3) for K in (50, 100, 200, 400)},
           "weighted_recall_any_overlap": round(sum(m * h for m, _, h, _ in agg) / tot, 3),
           "median_pool_any_overlap": sorted(p for *_, p in agg)[len(agg) // 2]}
print(json.dumps(summary, ensure_ascii=False, indent=1))
for x in sorted(result, key=lambda x: x["recall@100"])[:12]:
    print(x["family"], x["title"][:50], x["members"], "@100", x["recall@100"], "@200", x["recall@200"], "any", x["recall_any_overlap"], "pool", x["pool_any_overlap"])
