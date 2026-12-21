"""Голос договоров о цене (спека «Цены работ» §1, §4.1): нетто кандидата, причины, статистика."""

from __future__ import annotations

from decimal import Decimal
from fractions import Fraction

import pytest

from services.analog_ladder import MIN_NOMINAL, WorkHistoryLine
from services.price_votes import (
    MAX_SPREAD,
    MIN_CONTRACTS,
    candidate_net,
    candidate_reason,
    contract_votes,
    quartiles,
)
from services.suspicious_lines import _candidate_net as suspicious_candidate_net
from services.suspicious_lines import quartiles as suspicious_quartiles

D = Decimal
F = Fraction


def line(
    price: str | None = "100",
    *,
    vat: str | None = "0",
    unit: int | None = 1,
    lump: bool = False,
    price_error: bool = False,
) -> WorkHistoryLine:
    return WorkHistoryLine(
        position_item_id=1,
        contract_id=1,
        family_id=1,
        chain_id=1,
        zone=None,
        chain_titles=frozenset(),
        variant_id=1,
        schema_id=None,
        main_values={},
        unit_price=None if price is None else D(price),
        weight=None,
        vat_base=None if vat is None else D(vat),
        unit_id=unit,
        lump=lump,
        price_error=price_error,
    )


def votes(per_contract: dict[int, list[str]]):
    return contract_votes((cid, F(p)) for cid, prices in per_contract.items() for p in prices)


def test_constants_stay_where_old_importers_expect_them() -> None:
    assert (3, D(2)) == (MIN_CONTRACTS, MAX_SPREAD)
    assert suspicious_candidate_net is candidate_net
    assert suspicious_quartiles([D(1), D(2), D(3)]) == (D("1.5"), D("2.5"))


def test_quartiles_are_exact_fractions() -> None:
    assert quartiles([F(10), F(20), F(30), F(40)]) == (F(35, 2), F(65, 2))


def test_three_contracts_give_median_of_medians_as_usual() -> None:
    stats = votes({1: ["100", "110", "120"], 2: ["200"], 3: ["400", "500"]})
    # медианы договоров: 110, 200, 450 -> обычная 200
    assert stats.usual == F(200)
    assert [c.price for c in stats.contracts] == [D(110), D(200), D(450)]
    assert stats.q1 is not None and stats.q3 is not None


def test_two_contracts_have_no_usual_but_have_low_and_high() -> None:
    stats = votes({1: ["100", "300"], 2: ["50", "200"]})
    assert stats.usual is None
    assert stats.q1 is None and stats.q3 is None
    assert stats.homogeneous is False


@pytest.mark.parametrize("contracts", [2, 3])
def test_low_and_high_are_extremes_of_all_prices_not_of_contract_medians(contracts: int) -> None:
    per_contract = {1: ["10", "100", "1000"], 2: ["50", "60"], 3: ["70"]}
    stats = votes({k: v for k, v in per_contract.items() if k <= contracts})
    # медианы договоров лежат в 55..100, а крайние цены — 10 и 1000
    assert stats.low == F(10)
    assert stats.high == F(1000)


def test_empty_input_has_neutral_stats() -> None:
    stats = contract_votes([])
    assert (stats.usual, stats.homogeneous, stats.contracts) == (None, False, ())
    assert (stats.low, stats.high) == (F(0), F(0))


def test_homogeneous_at_exactly_double_and_not_above() -> None:
    # цены договоров 100, 100, 100, 200, 200 -> Q1 = 100, Q3 = 200: ровно вдвое
    exact = votes({1: ["100"], 2: ["100"], 3: ["100"], 4: ["200"], 5: ["200"]})
    assert (exact.q1, exact.q3) == (F(100), F(200))
    assert exact.homogeneous is True
    # чуть больше вдвое — не однородна
    over = votes({1: ["100"], 2: ["100"], 3: ["100"], 4: ["200.01"], 5: ["200.01"]})
    assert over.q3 == F("200.01")
    assert over.homogeneous is False


def test_contracts_are_ordered_by_price_then_id() -> None:
    stats = votes({9: ["100"], 3: ["100"], 5: ["50"]})
    assert [c.contract_id for c in stats.contracts] == [5, 3, 9]


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"lump": True, "vat": None, "unit": None}, "lump"),
        ({"vat": None, "unit": None}, "no_vat_base"),
        ({"unit": None}, "no_unit"),
        ({"price": "0.5"}, "below_min"),
        ({"price": None}, "below_min"),
        ({}, None),
    ],
)
def test_candidate_reason_order(kwargs: dict, reason: str | None) -> None:
    assert candidate_reason(line(**kwargs)) == reason


@pytest.mark.parametrize(
    "kwargs",
    [
        {"lump": True},
        {"vat": None},
        {"unit": None},
        {"price": "0.5"},
        {"price": None},
        {"price": "0"},
        {"price_error": True},
        {},
        {"price": str(MIN_NOMINAL)},
        {"price": "120", "vat": "20"},
    ],
)
def test_candidate_reason_is_none_exactly_when_net_is_a_number(kwargs: dict) -> None:
    item = line(**kwargs)
    assert (candidate_reason(item) is None) == (candidate_net(item) is not None)


def test_candidate_reason_ignores_price_error_mark() -> None:
    assert candidate_reason(line(price_error=True)) is None
    assert candidate_net(line(price_error=True)) == F(100)
