"""Цена охвата по правилу дизайна на волнах аудита шт (п. 13в, ревью Codex №5). Только чтение gca_dev.
Из backend/: PYTHONPATH=. python ../tasks/wave-scope/wave_cost.py -> wave_cost.json, сводка.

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

prev: dict[int, dict] = {}
out = []
for path, ans in answers:
    by_ctx = {ctx_of[int(k.split("__")[0])]: v for k, v in ans.items() if "family_id" in v}
    name = path.name
    if name.startswith("w") and name != "w86":
        w = int(name[1:])
        fresh = {c for c, v in by_ctx.items() if prev.get(c) != v}
        words = set()
        for e in events[w]:
            if e.event_type == "family_updated":
                for ch in e.payload.get("changed", []):
                    if ch.get("field") == "definition":
                        (i0, x0), (i1, x1) = parts(ch["from"]), parts(ch["to"])
                        words |= (stems(i1) - stems(i0)) | (stems(x0) - stems(x1))
                    elif ch.get("field") == "title":
                        words |= stems(ch["to"]) - stems(ch["from"])
            elif e.event_type == "family_activated":
                words |= stems(titles[e.family_id]) | stems(parts(defs[e.family_id])[0])
        words -= frequent
        edited = {e.family_id for e in events[w]}
        pool = {r.id for r in rows if r.fam is not None and r.fam not in edited and not r.pinned
                and r.id in by_ctx and st[r.id] & words}
        total = len(by_ctx)
        scope = fresh | pool
        rest = total - len(scope)
        control = max(30, min(100, round(rest * 0.05))) if rest > 0 else 0
        asked = min(total, len(scope) + control)
        detect = {k: round(1 - (1 - k / rest) ** control, 2) if rest else None for k in (5, 14, 40, 100)}
        out.append({"wave": w, "total": total, "fresh_touched": len(fresh), "search_extra": len(pool - fresh),
                    "search_words": len(words), "rest": rest, "control": control, "asked": asked,
                    "share": round(asked / total, 2), "p_detect_k_misses": detect})
    prev.update(by_ctx)

(HERE / "wave_cost.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), "utf-8")
for x in out:
    print(json.dumps(x, ensure_ascii=False))
