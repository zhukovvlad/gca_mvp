"""Сверка свежих ответов A/B выборки с перенесённым ответом и нынешней семьёй. Только чтение gca_dev.
Из backend/: PYTHONPATH=. python ../tasks/wave-scope/compare.py -> compare.json, misses.txt, сводка.

Пропуск — оба свежих набора согласны в семье, и она не нынешняя семья строки. «Из-за правки» — если эта семья
правилась или появилась ПОСЛЕ волны, в которой родился перенесённый ответ (журнал правок волн шт)."""
import json, pathlib
from collections import Counter
import sqlalchemy as sa
from database import SessionLocal

HERE = pathlib.Path(__file__).parent
AUTO = 0.95  # порог автосмены не закреплённой семьи (шт — не системная единица)
# Волна -> семьи, правленые в её пачке (family_waves.edit_event_ids, шт).
EDITS = {86: {150, 498}, 93: {31, 502, 503}, 97: {294}, 102: {9, 14, 38, 140}, 108: {32, 294},
         127: {11, 28, 140, 143, 155, 158, 160, 161, 162, 168, 288, 291, 300, 302, 305, 310, 316},
         155: {9, 12, 38, 143, 153, 160, 288, 304, 305, 308, 462}, 168: {14, 383}}
ORIGIN_WAVE = {"w102": 102, "w108": 108, "w127": 127, "w155": 155}  # r* — волна 86

def edited_after(origin: str) -> set[int]:
    w = ORIGIN_WAVE.get(origin, 86)
    return set().union(*(f for k, f in EDITS.items() if k > w))

def load(s: str) -> dict:
    out = {}
    for f in (HERE / s / "out").glob("*.json"):
        out.update(json.loads(f.read_text("utf-8")))
    return out

A, B = load("A"), load("B")
sample = json.loads((HERE / "sample.json").read_text("utf-8"))
with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    title = dict(db.execute(sa.text("select id, title from work_families")).all())
    db.rollback()

rows, cls = [], Counter()
for r in sample:
    k = f"{r['context_id']}__0"
    a, b = A.get(k), B.get(k)
    if a is None or b is None:
        cls["нет ответа"] += 1; continue
    fa, fb, fn = a["family_id"] or None, b["family_id"] or None, r["family_now"]
    conf = min(a["confidence"], b["confidence"])
    after = edited_after(r["carried_from"])
    if fa == fb == fn:
        c = "подтверждено"
    elif fa != fb:
        c = "наборы расходятся" + ("" if fn in (fa, fb) else ", оба не нынешняя")
    elif fa is None:
        c = "пропуск: нужна новая семья"
    else:
        cause = "из-за правки" if fa in after or fn in after else "не связан с правкой"
        effect = "автосмена" if conf >= AUTO and not r["pinned"] else "сомнение"
        c = f"пропуск: {cause}, {effect}"
    cls[c] += 1
    rows.append({**r, "A": a, "B": b, "class": c, "edited_after": sorted(after)})

(HERE / "compare.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), "utf-8")
lines = []
for x in rows:
    if x["class"].startswith("пропуск") or "оба не нынешняя" in x["class"]:
        t = lambda f: f"{f} «{title.get(f, '—')}»" if f else "0 (новая семья)"
        lines.append(f"[{x['class']}] ктх {x['context_id']} · {x['name']}\n    сейчас {t(x['family_now'])}; "
                     f"A {t(x['A']['family_id'])} {x['A']['confidence']}; B {t(x['B']['family_id'])} {x['B']['confidence']}; "
                     f"перенос из {x['carried_from']}\n    A: {x['A'].get('reason')}\n    B: {x['B'].get('reason')}")
(HERE / "misses.txt").write_text("\n".join(lines), "utf-8")
print(json.dumps({"rows": len(rows), "classes": cls.most_common()}, ensure_ascii=False, indent=1))
