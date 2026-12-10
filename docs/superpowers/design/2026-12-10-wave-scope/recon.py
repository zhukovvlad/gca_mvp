"""Замер пропусков суженного охвата (п. 13в, гейт 1). Только чтение gca_dev.
Из backend/: PYTHONPATH=. python ../tasks/wave-scope/recon.py [N=400] [SEED=20261210]

Совокупность — подсказки волны 168 (шт, после пачки 8), которым аудит ПЕРЕНЕС прошлый ответ, а не спросил
заново. Свежий ответ волны отличается от прошлого ответа контекста (тот же набор A, папки w86/r*, w102, w108,
w127, w155 — позднее перекрывает, как в w_p8_scope.py); перенесённый совпадает с ним дословно.
Выход: population.json (вся совокупность), sample.json (случайная выборка N), сводка в stdout."""
import json, pathlib, random, sys
import sqlalchemy as sa
from database import SessionLocal

N = int(sys.argv[1]) if len(sys.argv) > 1 else 400
SEED = int(sys.argv[2]) if len(sys.argv) > 2 else 20261210
HERE = pathlib.Path(__file__).parent
AUD = HERE.parent / "family-audit-set-2026-12"
W86 = AUD / "w86"
ORIGINS = sorted((p for p in W86.glob("r*") if p.is_dir()), key=lambda p: int(p.name[1:])) + [
    AUD / "w102", AUD / "w108", AUD / "w127", AUD / "w155"]

def load(d: pathlib.Path) -> dict[str, dict]:
    return {f.stem: json.loads(f.read_text("utf-8")) for f in d.glob("*__*.json")} if d.is_dir() else {}

prev_files = [(o.name if o.parent == W86 else o.name, load(o / "ansA")) for o in ORIGINS]
w168 = load(AUD / "w168" / "ansA")
all_keys = {k for _, d in prev_files for k in d} | set(w168)

with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    ctx_of = dict(db.execute(sa.text("select id, context_id from semantic_jobs where id = any(:i)"),
                             {"i": [int(k.split("__")[0]) for k in all_keys]}).all())
    # Предыдущий ответ контекста (набор A) и волна, из которой он пришёл.
    # Происхождение — самая ранняя папка, с которой ответ дальше переносился без изменений.
    prev: dict[int, tuple[str, dict]] = {}
    for origin, answers in prev_files:
        for k in sorted(answers, key=lambda k: int(k.split("__")[0])):
            if "family_id" in answers[k]:
                c = ctx_of[int(k.split("__")[0])]
                if c in prev and prev[c][1] == answers[k]:
                    continue
                prev[c] = (origin, answers[k])
    fresh, carried = [], []
    for k, ans in w168.items():
        c = ctx_of[int(k.split("__")[0])]
        p = prev.get(c)
        (carried if p is not None and p[1] == ans else fresh).append((k, c, ans, p[0] if p else None))
    ids = [c for _, c, _, _ in carried]
    info = {r.id: r for r in db.execute(sa.text("""
        select c.id, c.work_family_id fam, c.family_pinned_at is not null pinned, c.archived_at is not null archived,
               p.standard_job_title n
        from catalog_contexts c join context_buckets b on b.id = c.bucket_id
        join catalog_positions p on p.id = b.catalog_position_id where c.id = any(:i)"""), {"i": ids}).all()}
    db.rollback()

pop = []
for k, c, ans, origin in carried:
    i = info[c]
    pop.append({"key": k, "context_id": c, "name": i.n, "family_now": i.fam, "pinned": i.pinned,
                "archived": i.archived, "carried_family": ans.get("family_id"),
                "carried_conf": ans.get("confidence"), "carried_new_name": ans.get("new_family_name"),
                "carried_from": origin})
pop.sort(key=lambda r: r["context_id"])
live = [r for r in pop if not r["archived"]]
sample = random.Random(SEED).sample(live, min(N, len(live)))
sample.sort(key=lambda r: r["context_id"])
(HERE / "population.json").write_text(json.dumps(pop, ensure_ascii=False, indent=1), "utf-8")
(HERE / "sample.json").write_text(json.dumps(sample, ensure_ascii=False, indent=1), "utf-8")
from collections import Counter
print(json.dumps({
    "w168_answers": len(w168), "fresh": len(fresh), "carried": len(carried), "carried_live": len(live),
    "sample": len(sample), "seed": SEED,
    "carried_from": Counter(r["carried_from"] for r in pop).most_common(),
    "sample_no_family_now": sum(r["family_now"] is None for r in sample),
    "sample_pinned": sum(r["pinned"] for r in sample),
}, ensure_ascii=False))
