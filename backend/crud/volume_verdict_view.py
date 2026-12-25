"""Вывод по объёмам работ в форме ответа: деньги — пары `{net, shown}`, проценты — строки.

Округление — только здесь, на границе ответа; ноль отдаётся без знака минус (разность равных
сумм оставляет остаток порядка 1E-98).
"""
from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from crud.stage_summary import pct_str
from services.our_price_money import money_pair
from services.section_kinds import KindSpec
from services.volume_verdict import VolumePart, VolumeVerdict, floor_pct

REST_TITLE = "Остальные работы"


def _unsigned_zero(value):
    return value.copy_abs() if value is not None and value == 0 else value


def _money(value: Decimal | None, rate: Decimal | None) -> dict | None:
    pair = money_pair(value, rate, unit=False)
    return None if pair is None else {key: _unsigned_zero(found) for key, found in pair.items()}


def _pct(value: Decimal | None) -> str | None:
    text = pct_str(value)
    return "0.0" if text == "-0.0" else text


def volume_verdict_view(verdict: VolumeVerdict, rate: Decimal | None) -> dict:
    return {
        "status": verdict.status,
        "amount": _money(verdict.amount, rate),
        "ours": _money(verdict.ours, rate),
        "difference": _money(verdict.difference, rate),
        "negative": _money(verdict.negative, rate),
        "pct": _pct(verdict.pct),
        "coverage_pct": floor_pct(verdict.coverage),
        "single_contract_pct": floor_pct(verdict.single_contract),
    }


def volume_parts_view(parts: Sequence[VolumePart], kinds: Sequence[KindSpec], rate: Decimal | None) -> list[dict]:
    titles = {kind.id: kind.title for kind in kinds}
    return [
        {
            "kind_id": part.kind_id,
            "title": REST_TITLE if part.kind_id is None else titles[part.kind_id],
            "lines": part.lines,
            "contracts": part.contracts,
            "amount": _money(part.amount, rate),
            "ours": _money(part.ours, rate),
            "difference": _money(part.difference, rate),
            "pct": _pct(part.pct),
            "coverage_pct": floor_pct(part.coverage),
        }
        for part in parts
    ]
