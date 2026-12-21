"""Голос договоров о цене: нетто кандидата, цены договоров, обычная цена и однородность.

Общее ядро подозрительных строк и пула цен работ (спека `2026-12-20-work-prices-design.md`
§1, §4.1). Чистый модуль: ни базы, ни SQLAlchemy. Вся арифметика — в `fractions.Fraction`,
без округления; `Decimal` только на выходе (`ContractPrice`), под явным контекстом.
"""

from __future__ import annotations

import statistics
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import Context, Decimal, DivisionByZero, InvalidOperation, Overflow, localcontext
from fractions import Fraction

from money.price import is_price
from parser.summary_block import ARITHMETIC_PRECISION
from services.analog_ladder import MIN_NOMINAL, WorkHistoryLine

#: Договоров в группе не меньше этого — обычная цена есть.
MIN_CONTRACTS = 3
#: Однородная группа: Q3 / Q1 цен договоров не больше этого.
MAX_SPREAD = Decimal(2)

#: Перевод точных рациональных в `Decimal` — явный контекст, не глобальный.
_CONTEXT = Context(prec=ARITHMETIC_PRECISION, traps=[Overflow, DivisionByZero, InvalidOperation])


@dataclass(frozen=True)
class ContractPrice:
    contract_id: int
    lines: int
    price: Decimal
    low: Decimal
    high: Decimal


@dataclass(frozen=True)
class VoteStats:
    """Итог голосования договоров. `usual`, `q1`, `q3` — `None`, пока договоров меньше
    `MIN_CONTRACTS`; `low`/`high` — минимум и максимум ВСЕХ цен (не медиан договоров),
    для пустого входа `0`."""

    usual: Fraction | None
    q1: Fraction | None
    q3: Fraction | None
    homogeneous: bool
    low: Fraction
    high: Fraction
    contracts: tuple[ContractPrice, ...]


def _dec(value: Fraction) -> Decimal:
    """Точное рациональное -> `Decimal` под явным контекстом (не наследует глобальный)."""
    with localcontext(_CONTEXT):
        return Decimal(value.numerator) / Decimal(value.denominator)


def quartiles(values: Sequence[Fraction]) -> tuple[Fraction, Fraction]:
    """Q1 и Q3 методом «включительно», точно."""
    q = statistics.quantiles(values, n=4, method="inclusive")
    return q[0], q[2]


def candidate_net(line: WorkHistoryLine) -> Fraction | None:
    """Точное нетто кандидата; `None` — строка не кандидат."""
    if line.lump or line.vat_base is None or line.unit_id is None:
        return None
    if line.unit_price is None or not is_price(line.unit_price):
        return None
    net = Fraction(line.unit_price) * 100 / (100 + Fraction(line.vat_base))
    return net if net >= Fraction(MIN_NOMINAL) else None


def candidate_reason(line: WorkHistoryLine) -> str | None:
    """Почему строка не кандидат: `lump`, `no_vat_base`, `no_unit`, `below_min`; `None` —
    кандидат (ровно когда `candidate_net` даёт число). Отметку `price_error` не смотрит:
    это решает пул. Цена, не прошедшая `is_price`, считается как `below_min`."""
    if line.lump:
        return "lump"
    if line.vat_base is None:
        return "no_vat_base"
    if line.unit_id is None:
        return "no_unit"
    return "below_min" if candidate_net(line) is None else None


def contract_votes(items: Iterable[tuple[int, Fraction]]) -> VoteStats:
    """Голос договоров по парам `(договор, нетто строки)`: цена договора — медиана его строк,
    обычная цена — медиана цен договоров (от `MIN_CONTRACTS` договоров), однородность —
    `Q1 > 0` и `Q3 <= MAX_SPREAD * Q1`."""
    by_contract: dict[int, list[Fraction]] = defaultdict(list)
    for contract_id, price in items:
        by_contract[contract_id].append(price)
    priced = sorted(
        ((cid, prices, statistics.median(prices)) for cid, prices in by_contract.items()),
        key=lambda t: (t[2], t[0]),
    )
    contracts = tuple(
        ContractPrice(
            contract_id=cid,
            lines=len(prices),
            price=_dec(price),
            low=_dec(min(prices)),
            high=_dec(max(prices)),
        )
        for cid, prices, price in priced
    )
    everything = [p for _cid, prices, _price in priced for p in prices]
    usual: Fraction | None = None
    q1: Fraction | None = None
    q3: Fraction | None = None
    homogeneous = False
    if len(priced) >= MIN_CONTRACTS:
        prices_only = [t[2] for t in priced]
        usual = statistics.median(prices_only)
        q1, q3 = quartiles(prices_only)
        homogeneous = q1 > 0 and q3 <= Fraction(MAX_SPREAD) * q1
    return VoteStats(
        usual=usual,
        q1=q1,
        q3=q3,
        homogeneous=homogeneous,
        low=min(everything) if everything else Fraction(0),
        high=max(everything) if everything else Fraction(0),
        contracts=contracts,
    )
