"""Долг 78: задним числом проверить правило «задетых» строк на перезапросах 03–04.12.2026.
Только чтение базы. Запуск из backend/ (PYTHONPATH=.):
    python touched_retro.py JOURNAL_DIR OUT_DIR
JOURNAL_DIR — журнал перезапроса (tasks/stale-reask-2026-12/), из него берутся прогнозы исхода
r1/preapply.json (M3, M), s1/preapply.json (SET), p1/pre.json (PCS). Прогнозы сняты скриптом
preapply.py ДО применения ответов: `cur` и `src` в них — семья строки и её источник до
перезапроса, а не после.

Для каждой перезапрошенной строки:
- «ответ перезапроса» — предложение по заданию перезапроса; если задание перепривязывали
  (отмена input_changed и новое задание) — первое предложение контекста с job_id не меньше;
- «прошлый ответ» — последнее предложение контекста с id меньше ответа перезапроса;
- Ч — семьи, снятые, переименованные или с изменённым определением между снимком прошлого
  ответа и снимком ответа перезапроса (сырые снимки: правка одними пробелами тоже считается);
  Н — добавленные.
Правило редакции 1 «задета»: a — у строки нет семьи; b — семья строки в Ч; c — прошлый ответ
предлагал семью из Ч или новую семью; never — прошлого ответа нет.

Пишет OUT_DIR/retro.csv — по строке на контекст, без наименований: только номера и исходы."""
import collections, csv, json, pathlib, sys
import sqlalchemy as sa
from database import SessionLocal

JOURNAL = pathlib.Path(sys.argv[1])
OUT = pathlib.Path(sys.argv[2])
RUNS = {"r1": "r1/preapply.json", "s1": "s1/preapply.json", "p1": "p1/pre.json"}

rows = []
for run, f in RUNS.items():
    for r in json.loads((JOURNAL / f).read_text("utf-8")):
        r["run"] = run
        rows.append(r)

with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    by_job = {
        r.job_id: r for r in db.execute(sa.text(
            "select id, job_id, context_id, candidates_snapshot from family_suggestions where job_id = any(:j)"
        ), {"j": [r["job"] for r in rows]})
    }
    all_sugg = collections.defaultdict(list)
    for s in db.execute(sa.text(
        "select id, job_id, context_id, family_id, candidates_snapshot "
        "from family_suggestions where context_id = any(:c) order by id"
    ), {"c": [r["ctx"] for r in rows]}):
        all_sugg[s.context_id].append(s)
    units = dict(db.execute(sa.text("select id, code from units_of_measure")).all())
    db.rollback()

FIELDS = ["unit", "context_id", "family_before", "source_before", "prev_answer", "new_answer",
          "confidence", "outcome", "touched", "reasons", "new_is_added", "new_is_changed",
          "changed_families", "added_families"]
OUT.mkdir(parents=True, exist_ok=True)
stat = collections.Counter()
with (OUT / "retro.csv").open("w", encoding="utf-8", newline="") as fh:
    w = csv.DictWriter(fh, fieldnames=FIELDS)
    w.writeheader()
    for r in rows:
        sugg = all_sugg.get(r["ctx"], [])
        new = by_job.get(r["job"])
        if new is None:
            later = [s for s in sugg if s.job_id >= r["job"]]
            new = later[0] if later else None
        if new is None:
            stat["no_new_suggestion"] += 1
            continue
        prev = [s for s in sugg if s.id < new.id]
        prev = prev[-1] if prev else None
        cur = {f["id"]: f for f in new.candidates_snapshot}
        old = {f["id"]: f for f in prev.candidates_snapshot} if prev else {}
        added = set(cur) - set(old)
        changed = (set(old) - set(cur)) | {
            i for i in set(old) & set(cur)
            if old[i]["title"] != cur[i]["title"] or old[i].get("definition") != cur[i].get("definition")
        }
        reasons = []
        if prev is None:
            reasons.append("never")
        if r["cur"] is None:
            reasons.append("a")
        if r["cur"] in changed:
            reasons.append("b")
        if prev is not None and (prev.family_id is None or prev.family_id in changed):
            reasons.append("c")
        w.writerow({
            "unit": units.get(r["unit"], r["unit"]), "context_id": r["ctx"],
            "family_before": r["cur"] or "", "source_before": r["src"] or "",
            "prev_answer": "" if prev is None else (prev.family_id or "new"),
            "new_answer": r["new"] or "new", "confidence": r["conf"], "outcome": r["outcome"],
            "touched": int(bool(reasons)), "reasons": "+".join(reasons),
            "new_is_added": int(bool(r["new"]) and r["new"] in added),
            "new_is_changed": int(bool(r["new"]) and r["new"] in changed),
            "changed_families": " ".join(map(str, sorted(changed))),
            "added_families": " ".join(map(str, sorted(added))),
        })
        stat[(units.get(r["unit"]), bool(reasons), r["outcome"])] += 1
for k, v in sorted(stat.items(), key=str):
    print(k, v)
