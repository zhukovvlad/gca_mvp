"""Цена охвата с НАКОПЛЕНИЕМ правок (п. 13в, повторное ревью Codex №3). Только чтение gca_dev.
Из backend/: PYTHONPATH=. python ../tasks/wave-scope/wave_cost_acc.py -> wave_cost_acc.json, сводка. С ключом --phrase — и правило снятых из «Входит» основ (спека 3.2).

Отличие от wave_cost.py: волны 102 -> 168 прогоняются подряд по правилу дизайна. Строка, которую волна не
спросила (не задета, не кандидат, не в контроле), копит слова и правленые семьи этой волны; следующая волна ищет
её по ВСЕМ накопленным словам и не берёт кандидатом, если её семья правлена хоть раз с её последнего вопроса
(такая строка задета и спрашивается).
Задетые = свежие ответы аудита + строки правленых семей + строки, чей прошлый ответ предлагал правленую семью
(или просил новую, когда появилась новая семья) — wave_cost.py брал только свежие. Спрошенная строка накопленное сбрасывает. Сразу полная волна (> 60 %)
сбрасывает всё. Контроль случаен: 200 прогонов с разными зёрнами, сводка — среднее и размах.
До волны 102 все строки отвечены на тогдашний список (полные прогоны r*), накопление начинается с нуля.

Для каждой волны 102, 108, 127, 155, 168:
- охват по задетости = строки со свежим ответом в аудите (ответ набора A отличается от прошлого ответа контекста;
  ручной охват аудита — то же правило задетости, раздел 1 дизайна);
- кандидаты поиска = объединение по правкам волны: основы, добавленные в «Входит» (без «Входит:» — весь текст до
  «Не входит»), и основы, снятые из «Не входит»; без основ, встречающихся в > 2 % наименований единицы; строки
  чужих семей (кроме правленой), не закреплённые, по НЫНЕШНИМ назначениям — приближение;
- контроль = 5 % остатка (не меньше 30, не больше 100);
- вероятность, что контроль поймает хотя бы одну из k строк-пропусков остатка (модель распознаёт каждую)."""
import json, pathlib, re, sys
from collections import Counter
import sqlalchemy as sa
from database import SessionLocal

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE))
from search_sim import stems  # noqa: E402

AUD = HERE.parent / "family-audit-set-2026-12"
W86 = AUD / "w86"
ORDER = sorted((p for p in W86.glob("r*") if p.is_dir()), key=lambda p: int(p.name[1:])) + [
    AUD / f"w{n}" for n in (102, 108, 127, 155, 168)]
EXCL = re.compile(r"не\s+входит", re.I)

def parts(definition: str) -> tuple[str, str]:
    d = definition or ""
    m = EXCL.search(d)
    inc, exc = (d[:m.start()], d[m.end():]) if m else (d, "")
    return inc.replace("Входит:", " "), exc

def load(d: pathlib.Path) -> dict[str, dict]:
    a = d / "ansA"
    return {f.stem: json.loads(f.read_text("utf-8")) for f in a.glob("*__*.json")} if a.is_dir() else {}

answers = [(p, load(p)) for p in ORDER]
keys = {k for _, d in answers for k in d}
with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    ctx_of = dict(db.execute(sa.text("select id, context_id from semantic_jobs where id = any(:i)"),
                             {"i": [int(k.split("__")[0]) for k in keys]}).all())
    rows = db.execute(sa.text("""
        select c.id, c.work_family_id fam, c.family_pinned_at is not null pinned, p.standard_job_title n
        from catalog_contexts c join context_buckets b on b.id = c.bucket_id
        join catalog_positions p on p.id = b.catalog_position_id
        where c.archived_at is null and p.unit_id = 7""")).all()
    events = {w: db.execute(sa.text("""select e.event_type, e.family_id, e.payload from family_waves fw
        join semantic_events e on e.id = any(fw.edit_event_ids) where fw.id = :w"""), {"w": w}).all()
              for w in (102, 108, 127, 155, 168)}
    defs = dict(db.execute(sa.text("select id, definition from work_families")).all())
    titles = dict(db.execute(sa.text("select id, title from work_families")).all())
    db.rollback()

st = {r.id: stems(r.n) for r in rows}
N = len(rows)
df = Counter(s for v in st.values() for s in v)
frequent = {s for s, c in df.items() if c / N > 0.02}


import random

PHRASE = "--phrase" in sys.argv

def phrases_of(evs):
    """Снятые из «Входит» основы: кандидаты — строки, делящие с нынешним «Входит» семьи >= 2 основ."""
    out = []
    for e in evs:
        if e.event_type == "family_updated":
            for ch in e.payload.get("changed", []):
                if ch.get("field") == "definition":
                    i0, i1 = parts(ch["from"])[0], parts(ch["to"])[0]
                    if stems(i0) - stems(i1):
                        rest = stems(i1) - frequent
                        if rest:
                            out.append(frozenset(rest))
    return out

def words_of(evs):
    words = set()
    for e in evs:
        if e.event_type == "family_updated":
            for ch in e.payload.get("changed", []):
                if ch.get("field") == "definition":
                    (i0, x0), (i1, x1) = parts(ch["from"]), parts(ch["to"])
                    words |= (stems(i1) - stems(i0)) | (stems(x0) - stems(x1))
                elif ch.get("field") == "title":
                    words |= stems(ch["to"]) - stems(ch["from"])
        elif e.event_type == "family_activated":
            words |= stems(titles[e.family_id]) | stems(parts(defs[e.family_id])[0])
    return words - frequent

byid = {r.id: r for r in rows}
waves = []
prev: dict[int, dict] = {}
for path, ans in answers:
    by_ctx = {ctx_of[int(k.split("__")[0])]: v for k, v in ans.items() if "family_id" in v}
    name = path.name
    if name.startswith("w") and name != "w86":
        w = int(name[1:])
        edited = {e.family_id for e in events[w]}
        new_family = any(e.event_type == "family_activated" for e in events[w])
        fresh = {c for c, v in by_ctx.items() if prev.get(c) != v}
        # Задетые по правилу 4.1 сверх свежих: строки правленых семей (по нынешнему назначению) и строки,
        # чей прошлый ответ предлагал правленую семью или просил новую при появлении новой семьи.
        touched = set(fresh)
        for c in by_ctx:
            r = byid.get(c)
            pa = prev.get(c, {}).get("family_id", "нет")
            if (r is not None and r.fam in edited) or pa in edited or (pa is None and new_family):
                touched.add(c)
        waves.append((w, set(by_ctx), touched, words_of(events[w]), edited, len(fresh), phrases_of(events[w]) if PHRASE else []))
    prev.update(by_ctx)

RUNS = 200
stats = {w: [] for w, *_ in waves}
for seed in range(RUNS):
    rnd = random.Random(seed)
    acc_w: dict[int, set] = {}
    acc_f: dict[int, set] = {}
    for w, ctxs, fresh, words, edited, nfresh, phrases in waves:
        pool = set()
        for c in ctxs:
            r = byid.get(c)
            if r is None or r.fam is None or r.pinned:
                continue
            fams = edited | acc_f.get(c, set())
            if r.fam in fams:
                continue
            if st[c] & (words | acc_w.get(c, set())):
                pool.add(c)
            elif any(len(st[c] & ph) >= min(2, len(ph)) for ph in phrases):
                pool.add(c)
        total = len(ctxs)
        scope = fresh | pool
        rest_ids = sorted(ctxs - scope)
        rest = len(rest_ids)
        control = max(30, min(100, round(rest * 0.05))) if rest > 0 else 0
        ctrl = set(rnd.sample(rest_ids, min(control, rest)))
        asked = scope | ctrl
        full = len(asked) / total > 0.6
        if full:
            asked = set(ctxs)
        for c in ctxs:
            if c in asked:
                acc_w.pop(c, None); acc_f.pop(c, None)
            else:
                acc_w.setdefault(c, set()).update(words)
                acc_f.setdefault(c, set()).update(edited)
        stats[w].append({"total": total, "fresh": nfresh, "touched": len(fresh), "search": len(pool - fresh),
                         "control": len(ctrl), "asked": len(asked), "full": full})

out = []
for w, s in stats.items():
    sh = [x["asked"] / x["total"] for x in s]
    srch = [x["search"] for x in s]
    out.append({"wave": w, "total": s[0]["total"], "fresh": s[0]["fresh"], "touched": s[0]["touched"],
                "search_extra_mean": round(sum(srch) / RUNS), "search_extra_range": [min(srch), max(srch)],
                "control_mean": round(sum(x["control"] for x in s) / RUNS),
                "asked_mean": round(sum(x["asked"] for x in s) / RUNS),
                "share_mean": round(sum(sh) / RUNS, 2), "share_range": [round(min(sh), 2), round(max(sh), 2)],
                "full_runs": sum(x["full"] for x in s)})
(HERE / ("wave_cost_phrase.json" if PHRASE else "wave_cost_acc.json")).write_text(json.dumps(out, ensure_ascii=False, indent=1), "utf-8")
for x in out:
    print(json.dumps(x, ensure_ascii=False))
print("среднее по волнам:", round(sum(x["share_mean"] for x in out) / len(out), 3))
