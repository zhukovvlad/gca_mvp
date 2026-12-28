"""Место по цене: `services/price_rank.py`."""

from __future__ import annotations

from decimal import Decimal as D

import pytest

from services.price_rank import price_ranks


@pytest.mark.parametrize(
    ("nets", "ranks"),
    [
        ({1: D("30"), 2: D("10"), 3: D("20")}, {1: 3, 2: 1, 3: 2}),
        ({1: D("10.00"), 2: D("10"), 3: D("11.00")}, {1: 1, 2: 1, 3: 3}),
        ({1: D("10.01"), 2: D("10.00")}, {1: 2, 2: 1}),
        ({1: None, 2: D("10"), 3: D("20")}, {2: 1, 3: 2}),
        ({1: D("5"), 2: D("0"), 3: D("-5")}, {1: 3, 2: 2, 3: 1}),
        ({1: None}, {}),
        ({}, {}),
    ],
    ids=["by-price", "equal", "one-kopeck", "without-sum", "zero-and-negative", "no-sums", "empty"],
)
def test_places(nets, ranks):
    assert price_ranks(nets) == ranks
