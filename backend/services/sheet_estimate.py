"""Ориентир стоимости ведомости по ценам договоров генподряда (спека проверки ведомости §5).
Чистый модуль: базы, НДС показа и инфляции здесь нет.

На входе — приведённые нетто-ставки договоров за м² по статьям первого уровня. Середина
статьи — медиана ставок, середина объекта — сумма медиан на площадь. Ничего не
округляется: округление живёт на показе.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Context, Decimal, DivisionByZero, InvalidOperation, Overflow, localcontext
from statistics import median
from typing import Literal

from parser.summary_block import ARITHMETIC_PRECISION
from services.sheet_rules import Article

#: Не считаются никогда: котлован, отделка квартир (три уровня) и «Прочее».
EXCLUDED_ARTICLES: frozenset[str] = frozenset({"2", "14", "15", "20", "99"})
MIN_CONTRACTS: int = 3
#: Доля суммы договора в проверенных статьях, ниже которой прогноз не с чем сравнить.
MIN_COVERAGE: Decimal = Decimal("0.8")
#: Вилка вокруг середины.
RANGE_SHARE: Decimal = Decimal("0.2")
#: Ключ `ContractRates.per_sqm` для денег договора вне статей: в ориентир они не входят,
#: но в сумме договора, от которой считается покрытие, есть.
UNALLOCATED = ""

_CONTEXT = Context(prec=ARITHMETIC_PRECISION, traps=[Overflow, DivisionByZero, InvalidOperation])
_ZERO = Decimal(0)


@dataclass(frozen=True)
class ContractRates:
    contract_id: int
    label: str
    per_sqm: Mapping[str, Decimal]  # код статьи первого уровня → приведённое нетто за м²
    #: Есть неконечная сумма: часть денег договора неизвестна, его прогноз не с чем сравнить.
    incomplete: bool = False


@dataclass(frozen=True)
class SkippedContract:
    contract_id: int
    label: str
    reason: Literal["no_area", "no_vat_base", "no_date", "no_index", "no_estimate"]
    years: tuple[int, ...] = ()  # при `no_index` — годы, которых нет в ряду


@dataclass(frozen=True)
class ArticleEstimate:
    code: str
    title: str
    median: Decimal | None
    contracts: int
    reason: Literal["excluded", "few_contracts"] | None
    rates: Mapping[int, Decimal]  # договор → нетто за м²: точки строки разбивки


@dataclass(frozen=True)
class Backtest:
    contract_id: int
    error: Decimal | None  # None — сопоставить нельзя
    coverage: Decimal


@dataclass(frozen=True)
class ContractPoint:
    """Точка общей шкалы."""

    contract_id: int
    per_sqm: Decimal  # сумма ставок договора по посчитанным статьям ведомости
    missing: tuple[str, ...]  # посчитанные статьи, которых у договора нет


@dataclass(frozen=True)
class SheetEstimate:
    articles: tuple[ArticleEstimate, ...]
    sections_without_article: int
    middle_net: Decimal | None
    low_net: Decimal | None
    high_net: Decimal | None
    is_full: bool
    points: tuple[ContractPoint, ...]
    backtests: tuple[Backtest, ...]


def total_of(values: Sequence[Decimal]) -> Decimal:
    with localcontext(_CONTEXT):
        return sum(values, _ZERO)


def on_area(rate: Decimal, area: Decimal) -> Decimal:
    with localcontext(_CONTEXT):
        return rate * area


def _median(values: Sequence[Decimal]) -> Decimal:
    with localcontext(_CONTEXT):
        return median(values)


def _ordered(rates: Sequence[ContractRates]) -> list[ContractRates]:
    return sorted(rates, key=lambda item: item.contract_id)


def backtest(codes: Sequence[str], rates: Sequence[ContractRates]) -> tuple[Backtest, ...]:
    """Каждый договор по очереди убирается и оценивается остальными. Прогноз и факт — по
    одному набору статей: есть у него и не меньше чем у `MIN_CONTRACTS` остальных."""
    ordered = _ordered(rates)
    wanted = [c for c in dict.fromkeys(codes) if c != UNALLOCATED and c not in EXCLUDED_ARTICLES]
    result = []
    for own in ordered:
        others = [item for item in ordered if item.contract_id != own.contract_id]
        fact: list[Decimal] = []
        forecast: list[Decimal] = []
        for code in wanted:
            if code not in own.per_sqm:
                continue
            values = [item.per_sqm[code] for item in others if code in item.per_sqm]
            if len(values) < MIN_CONTRACTS:
                continue
            fact.append(own.per_sqm[code])
            forecast.append(_median(values))
        with localcontext(_CONTEXT):
            total = sum(own.per_sqm.values(), _ZERO)
            actual = sum(fact, _ZERO)
            coverage = actual / total if total > 0 else _ZERO
            comparable = coverage >= MIN_COVERAGE and not own.incomplete
            error = sum(forecast, _ZERO) / actual - 1 if comparable else None
        result.append(Backtest(own.contract_id, error, coverage))
    return tuple(result)


def estimate(
    articles: Sequence[Article],
    sections_without_article: int,
    rates: Sequence[ContractRates],
    area: Decimal,
) -> SheetEstimate:
    """`articles` — статьи первого уровня ведомости, в порядке показа."""
    ordered = _ordered(rates)
    found = []
    for article in articles:
        values = {
            item.contract_id: item.per_sqm[article.code]
            for item in ordered
            if article.code in item.per_sqm
        }
        middle = None
        reason: Literal["excluded", "few_contracts"] | None = None
        contracts = len(values)
        if article.code in EXCLUDED_ARTICLES:
            reason, values = "excluded", {}
        elif contracts < MIN_CONTRACTS:
            reason = "few_contracts"
        else:
            middle = _median(list(values.values()))
        found.append(
            ArticleEstimate(article.code, article.title, middle, contracts, reason, values)
        )

    counted = [item for item in found if item.median is not None]
    middle_net = low_net = high_net = None
    if counted:
        middle_net = on_area(total_of([item.median for item in counted]), area)
        with localcontext(_CONTEXT):
            low_net = middle_net * (1 - RANGE_SHARE)
            high_net = middle_net * (1 + RANGE_SHARE)

    points = []
    for item in ordered:
        present = [a.code for a in counted if a.code in item.per_sqm]
        if not present:
            continue
        points.append(
            ContractPoint(
                item.contract_id,
                total_of([item.per_sqm[code] for code in present]),
                tuple(a.code for a in counted if a.code not in item.per_sqm),
            )
        )

    return SheetEstimate(
        articles=tuple(found),
        sections_without_article=sections_without_article,
        middle_net=middle_net,
        low_net=low_net,
        high_net=high_net,
        is_full=bool(counted) and len(counted) == len(found) and sections_without_article == 0,
        points=tuple(points),
        backtests=backtest([item.code for item in articles], ordered),
    )
