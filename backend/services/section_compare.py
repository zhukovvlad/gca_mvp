"""Раздел против истории договоров: охват, ставки и отклонения раздела целиком.

Чистый модуль без базы. Раздел договора входит в историю на тех же условиях, на
которых раздел КП сравнивается: объём подтверждён и цена пригодна.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal, localcontext
from typing import Literal

from money.inflation import YearMonth
from money.price import is_price
from services.our_price import (
    _CONTEXT,
    ContractRate,
    HistoryIndex,
    _freshest_rate,
    rate_range,
)
from services.our_price_money import pct_to_median
from services.section_kinds import KindSpec
from services.section_volume import PriceResult, VolumeResult

_ZERO = Decimal(0)

_VOLUME_FIT = ("confirmed", "confirmed_by_admin")
_PRICE_FIT = ("ok", "inside")


@dataclass(frozen=True)
class SectionFigures:
    """Раздел одной сметы."""

    kind_id: int
    line_ids: tuple[int, ...]
    excluded_ids: tuple[int, ...]
    #: Нетто суммы строк вида (у договора — с ИПЦ); `None` — база НДС сметы неизвестна.
    net_total: Decimal | None
    #: Нетто за единицу главного объёма; `None` — нет суммы или объёма.
    unit_price: Decimal | None
    volume: VolumeResult
    price: PriceResult


@dataclass(frozen=True)
class SectionHistory:
    scope: Literal["class", "other_class"]
    rates: tuple[ContractRate, ...]
    #: Разных объектов среди договоров охвата.
    objects: int
    lowest: Decimal
    highest: Decimal
    median: Decimal
    #: Ставка договора, ближайшего по дате; `None` — ни у одного нет даты.
    freshest: Decimal | None


@dataclass(frozen=True)
class SectionResult:
    figures: SectionFigures
    compared: bool
    #: Первая причина несравнения; `None` — раздел сравнён.
    reason: str | None
    history: SectionHistory | None
    median_pct: Decimal | None
    over_lowest: Decimal | None
    over_freshest: Decimal | None
    #: Со знаком минус; `None` — ставка не ниже наименьшей.
    below: Decimal | None


def section_history(
    kind: KindSpec,
    contracts: Mapping[int, SectionFigures],
    history: HistoryIndex,
    *,
    tender_class_id: int,
    target_month: YearMonth | None,
) -> SectionHistory | None:
    """Охват раздела: договоры класса тендера, если у них набирается `min_objects` разных
    объектов, иначе договоры всех классов; не набирают и они — истории нет.

    `contracts` — раздел вида по каждому договору.
    """
    fit = {
        contract_id: figures
        for contract_id, figures in sorted(contracts.items())
        if figures.volume.state in _VOLUME_FIT
        and figures.price.state in _PRICE_FIT
        and is_price(figures.unit_price)
    }

    def objects_of(ids: list[int]) -> int:
        return len({history.contract(contract_id).object_id for contract_id in ids})

    ids = [c for c in fit if history.contract(c).rate_class_id == tender_class_id]
    scope: Literal["class", "other_class"] = "class"
    if objects_of(ids) < kind.min_objects:
        ids, scope = list(fit), "other_class"
    if objects_of(ids) < kind.min_objects:
        return None
    # Номинал без ИПЦ раздел не хранит: `nominal` равен ставке.
    rates = tuple(
        ContractRate(c, fit[c].unit_price, fit[c].unit_price, len(fit[c].line_ids)) for c in ids
    )
    with localcontext(_CONTEXT):
        price_range = rate_range(rates)
    freshest = _freshest_rate(history, rates, target_month)
    return SectionHistory(
        scope=scope,
        rates=rates,
        objects=objects_of(ids),
        lowest=price_range.min,
        highest=price_range.max,
        median=price_range.median,
        freshest=None if freshest is None else freshest.value,
    )


def _reason(figures: SectionFigures, history: SectionHistory | None) -> str | None:
    """Первая причина несравнения в порядке перечисления."""
    volume, price = figures.volume, figures.price
    if figures.net_total is None:
        return "unknown_vat_base"
    if volume.state == "pending":
        return "volume_pending"
    if "model_failed" in volume.reasons:
        return "volume_failed"
    if volume.state == "none":
        return "volume_none"
    if volume.state == "check" or not is_price(volume.volume):
        return "volume_check"
    if price.state == "none":
        return "price_none"
    if price.state == "check":
        return "price_check"
    if not is_price(figures.net_total):
        # пригодная цена без единого итога: нулевая ставка выглядела бы выгодой
        return "price_none"
    return "no_history" if history is None else None


def compare_section(
    kind: KindSpec, figures: SectionFigures, history: SectionHistory | None
) -> SectionResult:
    """Раздел КП сравнивается целиком, когда пригодны объём и цена и есть охват; иначе
    отклонения не считаются и строки раздела сравниваются построчно."""
    reason = _reason(figures, history)
    if reason is not None:
        return SectionResult(figures, False, reason, history, None, None, None, None)
    price = figures.unit_price
    quantity = figures.volume.volume
    with localcontext(_CONTEXT):
        over_lowest = max(_ZERO, (price - history.lowest) * quantity)
        over_freshest = (
            None
            if history.freshest is None
            else max(_ZERO, (price - history.freshest) * quantity)
        )
        below = (price - history.lowest) * quantity if price < history.lowest else None
    return SectionResult(
        figures=figures,
        compared=True,
        reason=None,
        history=history,
        median_pct=pct_to_median(price, [rate.net for rate in history.rates]),
        over_lowest=over_lowest,
        over_freshest=over_freshest,
        below=below,
    )
