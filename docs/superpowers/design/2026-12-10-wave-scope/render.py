"""Тела запросов подсказки семьи для выборки — ровно как их построил бы захват сейчас (нынешний список семей).
Ничего не пишет в базу. Из backend/: PYTHONPATH=. python ../tasks/wave-scope/render.py OUT_DIR
-> OUT_DIR/<context_id>__0.json {"context_id", "kind", "body"}; skipped.json — неприменимые."""
import json, pathlib, sys
import sqlalchemy as sa
from config import settings
from database import SessionLocal
from services.semantic_request import is_applicable, load_request_material, render_context_request

HERE = pathlib.Path(__file__).parent
OUT = pathlib.Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
sample = json.loads((HERE / "sample.json").read_text("utf-8"))
skipped = []
with SessionLocal() as db:
    db.execute(sa.text("SET TRANSACTION READ ONLY"))
    material = load_request_material(db, [r["context_id"] for r in sample])
    for r in sample:
        m = material.get(r["context_id"])
        if m is None or not is_applicable(m):
            skipped.append(r["context_id"]); continue
        body = render_context_request(m, settings=settings).body
        (OUT / f"{r['context_id']}__0.json").write_text(json.dumps(
            {"context_id": r["context_id"], "kind": "family_suggestion", "body": body}, ensure_ascii=False, indent=1), "utf-8")
    db.rollback()
(OUT / "skipped.json").write_text(json.dumps(skipped))
print("rendered", len(sample) - len(skipped), "skipped", skipped)
