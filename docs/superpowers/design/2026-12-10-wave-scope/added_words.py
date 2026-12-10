"""Поиск кандидатов по словам, ДОБАВЛЕННЫМ правкой в «Входит» (вариант В, п. 13в). Только чтение gca_dev.
Из backend/: PYTHONPATH=. python ../tasks/wave-scope/added_words.py -> added_words.json, сводка.

Для каждой правки определения семьи шт (family_updated, поле definition) и каждой новой семьи (family_activated)
в волнах аудита 86–168: добавленные основы = основы «Входит» после − до (у новой семьи — все). Пул — живые строки
шт ЧУЖИХ семей (строки без семьи волна спрашивает и так), чьё наименование делит с ними хоть одну основу.
Проверка — переходы строк в эту семью после правки (context_family_assigned) из семей, которых та же волна не
правила: правило задетости их не берёт, поиск должен."""
import json, pathlib, sys
import sqlalchemy as sa
from database import SessionLocal

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from search_sim import included, stems  # noqa: E402  (тот же разбор основ)

HERE = pathlib.Path(__file__).parent
with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    waves = db.execute(sa.text("""select id, created_at, edit_event_ids from family_waves
        where unit_id = 7 and id >= 86 and kind = 'auto' order by id""")).all()
    rows = db.execute(sa.text("""
        select c.id, c.work_family_id fam, p.standard_job_title n
        from catalog_contexts c join context_buckets b on b.id = c.bucket_id
        join catalog_positions p on p.id = b.catalog_position_id
        where c.archived_at is null and p.unit_id = 7""")).all()
    name = {r.id: r.n for r in rows}
    out = []
    for w in waves:
        ev = db.execute(sa.text("""select id, event_type, family_id, payload, created_at from semantic_events
            where id = any(:i) order by id"""), {"i": w.edit_event_ids or []}).all()
        edited = {e.family_id for e in ev}
        for e in ev:
            fid = e.family_id
            if e.event_type == "family_updated":
                ch = [c for c in e.payload.get("changed", []) if c.get("field") == "definition"]
                if not ch:
                    continue
                added = stems(included(ch[0]["to"])) - stems(included(ch[0]["from"]))
            else:
                title, defin = db.execute(sa.text("select title, definition from work_families where id = :f"),
                                          {"f": fid}).one()
                added = stems(title) | stems(included(defin))
            pool = [r.id for r in rows if r.fam not in (None, fid) and stems(r.n) & added]
            moves = db.execute(sa.text("""select distinct on (context_id) context_id, payload from semantic_events
                where event_type = 'context_family_assigned' and created_at > :t
                  and (payload->>'to_family_id')::int = :f and payload->>'from_family_id' is not null
                order by context_id, id"""), {"t": e.created_at, "f": fid}).all()
            moves = [m for m in moves if int(m.payload["from_family_id"]) != fid]
            untouched = [m for m in moves if int(m.payload["from_family_id"]) not in edited]
            caught = [m.context_id for m in untouched if m.context_id in name and stems(name[m.context_id]) & added]
            out.append({"wave": w.id, "family": fid, "kind": e.event_type, "added": sorted(added),
                        "pool": len(pool), "moves_in": len(moves), "moves_from_untouched": len(untouched),
                        "caught": len(caught),
                        "missed": [(m.context_id, name.get(m.context_id), m.payload["from_family_id"])
                                   for m in untouched if m.context_id not in caught]})
    db.rollback()

(HERE / "added_words.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), "utf-8")
pools = sorted(x["pool"] for x in out)
print(json.dumps({"edits": len(out), "pool_total": sum(pools), "pool_median": pools[len(pools) // 2],
                  "pool_max": pools[-1], "moves_in": sum(x["moves_in"] for x in out),
                  "moves_from_untouched": sum(x["moves_from_untouched"] for x in out),
                  "caught": sum(x["caught"] for x in out)}, ensure_ascii=False))
for x in out:
    print(x["wave"], x["family"], x["kind"][7:], "доб.", len(x["added"]), "пул", x["pool"], "переходов", x["moves_in"],
          "из нетронутых", x["moves_from_untouched"], "пойманы", x["caught"], x["missed"][:3])
