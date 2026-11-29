"""Замер скорости панели строки с правилом пользователя — спека А12 §6, критерий 12
(`docs/superpowers/specs/2026-11-28-line-param-toggle-design.md`).

Только чтение: каждое соединение движка открывается с `default_transaction_read_only = on`, так что
любая попытка записи упадёт, а не изменит `gca_dev`. Запуск из backend/:

    uv run python ../docs/superpowers/design/2026-11-28-line-param-toggle/measure_rule.py \
        --rounds 3 --out <файл.json>

Вызов — функция маршрута `routers/tenders.our_price_line` (с `decimal_json`), каждый на своей
сессии, как запрос. Тендер 7, этап 23, оффер 76, ряд ИПЦ 1; строки — витраж 223872 и жб 223663.
Правила на строку (id берутся из обычного ответа, `rule.catalog_ignored` и главных `params`):

    plain     без `ignore` — обычная панель (база сравнения);
    loosen    каталог + первый главный, которого каталог не отпускает;
    tighten   `ignore=` (пусто) — все главные должны совпасть (только если каталог что-то отпускает);
    catalog   набор каталога в обратном порядке — нормализация, ответ обязан совпасть с `plain`.

Все вызовы тёплые: перед кругами каждое правило вызывается один раз (кэш этапа и обычных ставок
прогреты). Медиана из `--rounds`. Сверки: `catalog` побайтно равен `plain`; поколение кэша этапа
после всех вызовов то же; `plain` после просмотров побайтно равен `plain` до них. Печать — ASCII.
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, ".")

from sqlalchemy import event  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402

from config import settings  # noqa: E402
from database import SessionLocal, engine  # noqa: E402
from routers import tenders  # noqa: E402
from services.stage_cache import stage_scene_cache  # noqa: E402

TENDER, ROUND, OFFER, SERIES = 7, 23, 76, 1
LINES = {"vitrazh": 223872, "zhb": 223663}
THRESHOLD_S = 1.5


@event.listens_for(engine, "connect")
def _read_only(dbapi_connection, _record):
    cursor = dbapi_connection.cursor()
    cursor.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
    cursor.close()
    dbapi_connection.commit()


def call(line: int, ignore: str | None) -> tuple[float, bytes]:
    """Один «запрос»: своя сессия, закрытие в конце (как `get_db`)."""
    db = SessionLocal()
    started = time.perf_counter()
    try:
        result = tenders.our_price_line(
            TENDER, ROUND, OFFER, line, level=None, scope=None, inflation_series_id=SERIES, ignore=ignore, db=db
        )
    finally:
        db.close()
    return time.perf_counter() - started, getattr(result, "body", result)


def rules_of(line: int) -> dict[str, str | None]:
    _, body = call(line, None)
    view = json.loads(body)
    rule = view["rule"]
    if rule is None:
        raise SystemExit(f"line {line}: rule is null, no toggles")
    catalog = list(rule["catalog_ignored"])
    mains = [p["parameter_id"] for p in view["line"]["params"] if p["role"] == "main"]
    extra = [p for p in mains if p not in catalog]
    rules: dict[str, str | None] = {"plain": None, "catalog": ",".join(str(p) for p in reversed(catalog))}
    if extra:
        rules["loosen"] = ",".join(str(p) for p in [*catalog, extra[0]])
    if catalog:
        rules["tighten"] = ""
    return rules


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    if not settings.STAGE_SCENE_CACHE_TTL_S:
        settings.STAGE_SCENE_CACHE_TTL_S = 600
    db_name = make_url(settings.DATABASE_URL).database
    summary: dict = {"database": db_name, "tender": TENDER, "round": ROUND, "offer": OFFER, "series": SERIES,
                     "rounds": args.rounds, "threshold_s": THRESHOLD_S, "lines": {}, "same": {}}

    plans = {name: (line, rules_of(line)) for name, line in LINES.items()}
    for _name, (line, rules) in plans.items():  # прогрев каждого правила
        for ignore in rules.values():
            call(line, ignore)
    generation = stage_scene_cache.generation()
    plain_before = {name: call(line, None)[1] for name, (line, _rules) in plans.items()}

    for name, (line, rules) in plans.items():
        runs: dict[str, list[float]] = {rule: [] for rule in rules}
        bodies: dict[str, bytes] = {}
        for _ in range(args.rounds):
            for rule, ignore in rules.items():
                elapsed, bodies[rule] = call(line, ignore)
                runs[rule].append(elapsed)
        summary["lines"][name] = {
            "position_item_id": line,
            "ignore": rules,
            "median_s": {rule: round(statistics.median(v), 3) for rule, v in runs.items()},
            "runs_s": {rule: [round(x, 3) for x in v] for rule, v in runs.items()},
            "preview_state": {
                rule: json.loads(bodies[rule])["line"]["state"] for rule in rules
            },
            "preview_rung": {
                rule: (json.loads(bodies[rule])["line"].get("work_rung") or {}).get("no") for rule in rules
            },
        }
        summary["same"][f"{name}/catalog_equals_plain"] = bodies["catalog"] == bodies["plain"]
        summary["same"][f"{name}/plain_unchanged_after_preview"] = call(line, None)[1] == plain_before[name]
    summary["same"]["stage_cache_generation_kept"] = stage_scene_cache.generation() == generation
    previews = [m for v in summary["lines"].values() for r, m in v["median_s"].items() if r in ("loosen", "tighten")]
    summary["worst_preview_median_s"] = max(previews) if previews else None
    summary["within_threshold"] = bool(previews) and max(previews) <= THRESHOLD_S

    Path(args.out).write_text(json.dumps(summary, ensure_ascii=True, indent=1), encoding="utf-8")
    for name, value in summary["lines"].items():
        for rule, med in value["median_s"].items():
            print(f"{name:8} {rule:8} median {med:6.3f}s  rung {value['preview_rung'][rule]}")
    print("same", json.dumps(summary["same"]))
    print("worst preview median", summary["worst_preview_median_s"], "within", summary["within_threshold"])


if __name__ == "__main__":
    main()
