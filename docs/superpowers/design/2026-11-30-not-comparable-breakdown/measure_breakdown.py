"""Замер к гейту 1 А13 «Почему не с чем сравнить»: из чего сегодня складывается плитка
«Не с чем сравнить» — по всем офферам с КП, с разбивкой по причинам макета 17.11.2026.

Только чтение: каждое соединение движка открывается с `default_transaction_read_only = on`.
Запуск из backend/:

    PYTHONIOENCODING=utf-8 uv run python ../docs/superpowers/design/2026-11-30-not-comparable-breakdown/measure_breakdown.py \
        --out <файл.json> [--probe-offer 76]
    PYTHONIOENCODING=utf-8 uv run python ../docs/superpowers/design/2026-11-30-not-comparable-breakdown/measure_breakdown.py         --out <файл.json> --time-offer 76 --repeat 3

Что считает:
1. Для каждого оффера с КП — ответ разбора участника (`routers/tenders.our_price_offer`, ряд ИПЦ 1, как
   замеры А12). Строки не «сравнимо» и не «разные единицы» раскладываются по ключу
   `state` либо `no_history:<причина>`; суммы — `kp.total.net` строки.
2. Сверка с плиткой: сумма и число строк по ключам равны `totals.not_comparable` участника (по `by_state`
   и `total`) — иначе разбивка на экране не сойдётся с плиткой.
3. Кучность: по каждому ключу — семьи и варианты по убыванию суммы (верх списка), доля верхних 5 семей.
4. `--probe-offer`: у строк этого оффера с причиной `no_params` (работы) — панель строки с правилом А12
   «все главные параметры не учитываются» (`ignore` = все главные). Находится ли аналог: состояние
   ответа и число аналогов. Отказ 422 записывается как отказ. Проба пустая по построению: `no_params`
   значит, что у семьи есть строки истории, и без главных параметров аналог находится всегда
   (30.11.2026 — 180 из 180).
5. `--time-offer` (план А13, задача 0): время тёплого разбора участника. Один прогревочный вызов
   собирает сцену и кладёт её в кэш этапа (ключ включает `offer_id`), затем `--repeat` измеряемых
   вызовов того же оффера с теми же параметрами. Без прочих ключей остальные офферы не обходятся.
   Кэш выключен (`STAGE_SCENE_CACHE_TTL_S == 0`) — отказ: тёплого замера без кэша не бывает.
6. Критерий 17 спеки А13 (после задачи 1; на дереве без фичи — `crit17: null`): у оффера с итогами
   `kp_total − (comparable_amount + unit_mismatch_amount + not_comparable.total + outside_lines)` —
   не больше копеек округления пар (пять пар по ±0,005); сумма `by_reason` = корзина `no_history`
   (строки точно, сумма — с той же точностью на число пар). Рядом — валовая сумма доп. работ сметы
   (`estimate_additional_works`) для сверки с `outside_lines` глазами.
"""
from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
import time
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, ".")

import sqlalchemy as sa  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from sqlalchemy import event  # noqa: E402

from config import settings  # noqa: E402
from database import SessionLocal, engine  # noqa: E402
from routers import tenders  # noqa: E402

SERIES = 1
NOT_IN_TILE = {"comparable", "unit_mismatch"}
#: Разведочный макет 17.11.2026 с цифрами оффера 76 (вне гита, `tasks/`); нет файла — сравнения нет.
MOCKUP = Path(__file__).resolve().parents[4] / "tasks" / "not-comparable-breakdown" / "mockup.html"


@event.listens_for(engine, "connect")
def _read_only(dbapi_connection, _record):
    cursor = dbapi_connection.cursor()
    cursor.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
    cursor.close()
    dbapi_connection.commit()


def _call(fn, *args, **kwargs):
    db = SessionLocal()
    started = time.perf_counter()
    try:
        result = fn(*args, db=db, **kwargs)
    finally:
        db.close()
    body = getattr(result, "body", None)
    return time.perf_counter() - started, json.loads(body) if body is not None else result


def offers() -> list[tuple[int, int, int]]:
    db = SessionLocal()
    try:
        rows = db.execute(
            sa.text(
                "SELECT o.tender_id, o.round_id, o.id FROM offers o "
                "JOIN estimates e ON e.offer_id = o.id ORDER BY o.tender_id, o.round_id, o.id"
            )
        ).all()
    finally:
        db.close()
    return [(r[0], r[1], r[2]) for r in rows]


def key_of(line: dict) -> str:
    if line["state"] == "no_history":
        return f"no_history:{line['no_history_reason']}"
    return line["state"]


def net_of(line: dict) -> Decimal:
    total = (line.get("kp") or {}).get("total")
    if total is None or total.get("net") is None:
        return Decimal(0)
    return Decimal(str(total["net"]))


def _net(pair: dict | None) -> Decimal | None:
    return None if pair is None or pair.get("net") is None else Decimal(str(pair["net"]))


def additional_works() -> dict[int, Decimal]:
    db = SessionLocal()
    try:
        rows = db.execute(
            sa.text(
                "SELECT e.offer_id, SUM(aw.total_amount) FROM estimate_additional_works aw "
                "JOIN proposals p ON p.id = aw.proposal_id JOIN lots l ON l.id = p.lot_id "
                "JOIN estimates e ON e.id = l.estimate_id WHERE e.offer_id IS NOT NULL GROUP BY e.offer_id"
            )
        ).all()
    finally:
        db.close()
    return {r[0]: Decimal(str(r[1])) for r in rows}


def crit17(totals: dict, extra_gross: Decimal | None) -> dict | None:
    """Критерий 17: части = сумма КП, причины = корзина «нет истории» — с точностью округления пар."""
    if "comparable_amount" not in totals:
        return None
    kp, outside = _net(totals.get("kp_total")), _net(totals.get("outside_lines"))
    nc = totals["not_comparable"]
    out: dict = {"kp_total": str(kp), "outside_lines": str(outside),
                 "outside_shown": (totals.get("outside_lines") or {}).get("shown"),
                 "additional_works_gross": None if extra_gross is None else str(extra_gross)}
    if kp is None:
        out["parts_ok"] = None
    else:
        parts = (_net(totals["comparable_amount"]) or Decimal(0)) + (_net(totals["unit_mismatch_amount"]) or Decimal(0))             + (_net(nc["total"]) or Decimal(0)) + (outside or Decimal(0))
        out["parts_diff"] = str(kp - parts)
        out["parts_ok"] = abs(kp - parts) <= Decimal("0.025")
    bucket = nc["by_state"].get("no_history")
    if bucket is None:
        out["reasons_ok"] = "by_reason" not in str(nc)
    else:
        reasons = bucket.get("by_reason") or {}
        r_lines = sum(r["lines"] for r in reasons.values())
        r_amount = sum((_net(r["amount"]) or Decimal(0) for r in reasons.values()), Decimal(0))
        tol = Decimal("0.005") * (len(reasons) + 1)
        out["reasons"] = {k: [r["lines"], str(_net(r["amount"]))] for k, r in reasons.items()}
        out["reasons_diff"] = [bucket["lines"] - r_lines, str((_net(bucket["amount"]) or Decimal(0)) - r_amount)]
        out["reasons_ok"] = r_lines == bucket["lines"] and abs((_net(bucket["amount"]) or Decimal(0)) - r_amount) <= tol
    return out


def breakdown(view: dict) -> dict:
    participant = view["participants"][0]
    totals = participant["totals"]
    keys: dict[str, dict] = defaultdict(lambda: {"lines": 0, "net": Decimal(0), "families": defaultdict(lambda: [0, Decimal(0)]),
                                                  "variants": defaultdict(lambda: [0, Decimal(0)]), "waiting_admin": 0,
                                                  "suggestion_queue": defaultdict(int), "systems": 0, "zero": 0})
    by_state_check: dict[str, list] = defaultdict(lambda: [0, Decimal(0)])
    for line in view["lines"]:
        if line["state"] in NOT_IN_TILE:
            continue
        key = key_of(line)
        net = net_of(line)
        bucket = keys[key]
        bucket["lines"] += 1
        bucket["net"] += net
        if net == 0:
            bucket["zero"] += 1
        if line["kind"] == "system":
            bucket["systems"] += 1
        if line.get("waiting_admin"):
            bucket["waiting_admin"] += 1
        if line.get("suggestion_queue"):
            bucket["suggestion_queue"][str(line["suggestion_queue"])] += 1
        family = line.get("family") or "(семья не назначена)"
        bucket["families"][family][0] += 1
        bucket["families"][family][1] += net
        variant = f"{family} · {line.get('variant_label') or '—'}"
        bucket["variants"][variant][0] += 1
        bucket["variants"][variant][1] += net
        by_state_check[line["state"]][0] += 1
        by_state_check[line["state"]][1] += net

    tile = totals["not_comparable"] if totals else None
    check = None
    if tile is not None:
        tile_total = Decimal(str(tile["total"]["net"])) if tile["total"] else Decimal(0)
        sum_net = sum((b["net"] for k, b in keys.items() if k != "unknown_vat_base"), Decimal(0))
        mismatches = []
        for state, data in tile["by_state"].items():
            mine = by_state_check.get(state, [0, Decimal(0)])
            amount = Decimal(str(data["amount"]["net"])) if data["amount"] else None
            if mine[0] != data["lines"] or (amount is not None and abs(mine[1] - amount) > Decimal("0.05")):
                mismatches.append({"state": state, "tile": [data["lines"], str(amount)], "lines": [mine[0], str(mine[1])]})
        extra = sorted(set(by_state_check) - set(tile["by_state"]))
        check = {
            "tile_total_net": str(tile_total),
            "lines_total_net": str(sum_net),
            "total_ok": abs(tile_total - sum_net) <= Decimal("0.05") * max(1, len(view["lines"])),
            "by_state_mismatches": mismatches,
            "states_missing_in_tile": extra,
        }

    def top(d: dict, n: int) -> list:
        return [[name, c, str(v)] for name, (c, v) in sorted(d.items(), key=lambda kv: (-kv[1][1], -kv[1][0]))[:n]]

    out = {}
    for key, b in sorted(keys.items(), key=lambda kv: -kv[1]["net"]):
        fam_sorted = sorted((v for _, v in b["families"].values()), reverse=True)
        out[key] = {
            "lines": b["lines"],
            "net": str(b["net"]),
            "zero_lines": b["zero"],
            "systems": b["systems"],
            "waiting_admin": b["waiting_admin"],
            "suggestion_queue": dict(b["suggestion_queue"]),
            "families_count": len(b["families"]),
            "top5_families_share": str((sum(fam_sorted[:5], Decimal(0)) / b["net"]).quantize(Decimal("0.001")))
            if b["net"]
            else None,
            "top_families": top(b["families"], 10),
            "top_variants": top(b["variants"], 10),
        }
    return {
        "participant_state": participant["state"],
        "contractor": participant["contractor"]["title"],
        "lines_total": len(view["lines"]),
        "comparable_lines": totals["comparable_lines"] if totals else None,
        "unit_mismatch_lines": totals["unit_mismatch_lines"] if totals else None,
        "check": check,
        "keys": out,
        "crit17": None if totals is None else crit17(totals, EXTRA.get(view.get("_offer_id"))),
    }


def mockup_baseline() -> dict:
    if not MOCKUP.exists():
        return {}
    text = MOCKUP.read_text(encoding="utf-8")
    m = re.search(r"const DATA = (\{.*?\});\n", text, flags=re.S)
    if m is None:
        return {}
    data = json.loads(m.group(1))
    return {k: {"lines": v["rows"], "net": v["net"], "families": v["families"]} for k, v in data.items()}


def probe(tender: int, round_: int, offer: int, view: dict) -> list[dict]:
    rows = []
    for line in view["lines"]:
        if line["state"] != "no_history" or line["no_history_reason"] != "no_params" or line["kind"] != "work":
            continue
        pid = line["position_item_id"]
        record = {"position_item_id": pid, "net": str(net_of(line)), "family": line.get("family"),
                  "variant": line.get("variant_label")}
        try:
            _, plain = _call(tenders.our_price_line, tender, round_, offer, pid, level=None, scope=None,
                             inflation_series_id=SERIES, ignore=None)
            mains = [p["parameter_id"] for p in plain["line"]["params"] if p.get("role") == "main"
                     and p.get("parameter_id") is not None]
            record["mains"] = len(mains)
            record["catalog_ignored"] = len((plain.get("rule") or {}).get("catalog_ignored") or [])
            if not mains or plain.get("rule") is None:
                record["result"] = "no_rule"
            else:
                elapsed, seen = _call(tenders.our_price_line, tender, round_, offer, pid, level=None, scope=None,
                                      inflation_series_id=SERIES, ignore=",".join(str(p) for p in mains))
                ln = seen["line"]
                record["seconds"] = round(elapsed, 2)
                record["state"] = ln["state"]
                record["analogs"] = ln.get("analogs_count")
                record["rung"] = (ln.get("work_rung") or {}).get("no")
                record["other_class"] = (ln.get("work_rung") or {}).get("other_class")
                record["result"] = "found" if ln["state"] in ("comparable", "unit_mismatch") else ln["state"]
        except HTTPException as exc:
            record["result"] = f"http_{exc.status_code}"
            record["detail"] = str(exc.detail)[:200]
        rows.append(record)
    return rows


def timing(offer_id: int, repeat: int) -> dict:
    ttl = settings.STAGE_SCENE_CACHE_TTL_S
    if ttl == 0:
        raise SystemExit("STAGE_SCENE_CACHE_TTL_S == 0: тёплого замера без кэша не бывает")
    found = [(t, r) for t, r, o in offers() if o == offer_id]
    if not found:
        raise SystemExit(f"offer {offer_id}: нет сметы КП")
    tender, round_ = found[0]
    warm, _ = _call(tenders.our_price_offer, tender, round_, offer_id, inflation_series_id=SERIES)
    print(f"offer {offer_id}: warm-up {warm:.2f}s", flush=True)
    seconds = []
    for i in range(repeat):
        elapsed, _ = _call(tenders.our_price_offer, tender, round_, offer_id, inflation_series_id=SERIES)
        seconds.append(round(elapsed, 3))
        print(f"offer {offer_id}: run {i + 1} {elapsed:.3f}s", flush=True)
    return {"offer": offer_id, "repeat": repeat, "warmup": round(warm, 3), "seconds": seconds,
            "median": statistics.median(seconds), "cache_ttl_s": ttl,
            "cache_size": settings.STAGE_SCENE_CACHE_SIZE}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--probe-offer", type=int, default=None)
    parser.add_argument("--time-offer", type=int, default=None)
    parser.add_argument("--repeat", type=int, default=3)
    args = parser.parse_args()

    timed = timing(args.time_offer, args.repeat) if args.time_offer is not None else None
    if timed is not None and args.probe_offer is None:
        Path(args.out).write_text(json.dumps({"series": SERIES, "timing": timed}, ensure_ascii=False, indent=1,
                                             default=str), encoding="utf-8")
        print(f"written {args.out}")
        return

    result: dict = {"series": SERIES, "baseline_17_11_offer_76": mockup_baseline(), "offers": {}, "probe": None,
                    "timing": timed}
    EXTRA.update(additional_works())
    probe_view = None
    for tender, round_, offer in offers():
        try:
            seconds, view = _call(tenders.our_price_offer, tender, round_, offer, inflation_series_id=SERIES)
        except HTTPException as exc:
            result["offers"][str(offer)] = {"tender": tender, "round": round_, "error": exc.status_code,
                                            "detail": str(exc.detail)[:200]}
            print(f"offer {offer}: http {exc.status_code}", flush=True)
            continue
        if view["participants"][0]["state"] != "ok":
            result["offers"][str(offer)] = {"tender": tender, "round": round_,
                                            "participant_state": view["participants"][0]["state"]}
            print(f"offer {offer}: state {view['participants'][0]['state']}", flush=True)
            continue
        view["_offer_id"] = offer
        data = breakdown(view)
        data.update({"tender": tender, "round": round_, "seconds": round(seconds, 2)})
        result["offers"][str(offer)] = data
        c17 = data["crit17"] or {}
        print(f"offer {offer} (t{tender}/r{round_}): {data['lines_total']} lines, {seconds:.1f}s, "
              f"check={data['check']['total_ok'] if data['check'] else None}, "
              f"crit17 parts={c17.get('parts_ok')} reasons={c17.get('reasons_ok')}", flush=True)
        if offer == args.probe_offer:
            probe_view = (tender, round_, offer, view)

    if probe_view is not None:
        print(f"probe offer {args.probe_offer} ...", flush=True)
        result["probe"] = probe(*probe_view)

    c17 = [o["crit17"] for o in result["offers"].values() if o.get("crit17")]
    result["crit17_summary"] = {
        "offers_with_totals": len(c17),
        "parts_failed": [k for k, o in result["offers"].items() if (o.get("crit17") or {}).get("parts_ok") is False],
        "reasons_failed": [k for k, o in result["offers"].items()
                           if (o.get("crit17") or {}).get("reasons_ok") is False],
        "kp_total_null": [k for k, o in result["offers"].items()
                          if o.get("crit17") and o["crit17"].get("parts_ok") is None],
    }
    print(f"crit17: {json.dumps(result['crit17_summary'])}", flush=True)
    Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    print(f"written {args.out}")


#: Валовая сумма доп. работ по офферу (критерий 17, для сверки с `outside_lines`).
EXTRA: dict[int, Decimal] = {}


if __name__ == "__main__":
    main()
