"""Строка раздела: объём, цена, предусмотренность. Данные вымышленные."""
from decimal import Decimal as D

import pytest

from services.section_rows import (
    PRICE_FLOOR,
    SectionRow,
    canonical_number,
    has_rate,
    has_total,
    is_expected,
    is_priced,
    row_volume,
    same_customer_row,
)


def row(**kw) -> SectionRow:
    values = dict(
        position_item_id=1, lot_key="lot_1", position_key="1.1", chapter_item_id=10,
        chapter_chain=(10,), path=("Раздел",), title="Устройство форшахты", unit_code="M3",
        customer_qty=None, own_qty=None, unit_price=None, total=None, is_system=False,
        family_id=None, family_title=None, thickness_mm=None, vat_base=None, comment=None, work_category_id=5,
    )
    values.update(kw)
    return SectionRow(**values)


def dec(value):
    return None if value is None else D(value)


@pytest.mark.parametrize("customer", [None, "0"])
def test_template_one_without_customer_volume_and_price_is_not_volume(customer):
    assert row_volume(row(own_qty=D("1"), customer_qty=dec(customer))) is None


def test_template_one_is_volume_with_customer_volume():
    assert row_volume(row(own_qty=D("1"), customer_qty=D("7"))) == D("1")


def test_template_one_is_volume_with_price():
    assert row_volume(row(own_qty=D("1"), unit_price=D("100"))) == D("1")


def test_template_one_is_recognised_in_any_record():
    assert row_volume(row(own_qty=D("1.000"))) is None


def test_other_quantity_without_price_is_volume():
    assert row_volume(row(own_qty=D("2"))) == D("2")


@pytest.mark.parametrize("own", [None, "0", "-3", "NaN", "Infinity", "-Infinity"])
def test_unusable_own_quantity_is_not_replaced_by_customer_volume(own):
    assert row_volume(row(own_qty=dec(own), customer_qty=D("50"))) is None


def test_price_floor_boundary():
    assert D("0.5") == PRICE_FLOOR
    assert not has_rate(row(unit_price=D("0.49")))
    assert has_rate(row(unit_price=D("0.50")))


@pytest.mark.parametrize("price", [None, "0", "-10", "NaN", "Infinity", "-Infinity"])
def test_unusable_price_is_not_rate(price):
    assert not has_rate(row(unit_price=dec(price)))


def test_system_rate_is_row_total():
    assert has_rate(row(is_system=True, total=D("900")))
    assert not has_rate(row(is_system=True, unit_price=D("900")))
    assert not has_rate(row(is_system=True, total=D("0.49")))


@pytest.mark.parametrize(
    ("total", "expected"),
    [("10", True), ("0.01", True), ("0", False), ("-5", False), (None, False), ("NaN", False),
     ("Infinity", False)],
)
def test_has_total(total, expected):
    assert has_total(row(total=dec(total))) is expected


def test_priced_needs_both_rate_and_total():
    assert is_priced(row(unit_price=D("5"), total=D("50")))
    assert not is_priced(row(unit_price=D("5")))
    assert not is_priced(row(total=D("50")))


def test_same_customer_row_ignores_case_yo_and_spaces():
    a = row(title="Устройство  жёлоба")
    assert same_customer_row(a, row(position_item_id=2, title="устройство желоба "))


@pytest.mark.parametrize(
    "change",
    [{"title": "Другая работа"}, {"unit_code": "M2"}, {"unit_code": None}, {"lot_key": "lot_2"},
     {"position_key": "1.2"}],
)
def test_row_differing_in_one_part_is_another_row(change):
    assert not same_customer_row(row(), row(position_item_id=2, **change))


def jet(**kw):
    return row(title="Струйная цементация", unit_code="M", **kw)


@pytest.mark.parametrize("own", [None, "0"])
def test_expected_by_customer_volume(own):
    assert is_expected(jet(own_qty=dec(own), customer_qty=D("40")), ())


def test_expected_by_own_volume():
    assert is_expected(jet(own_qty=D("3"), customer_qty=D("0")), ())


def test_expected_by_peer_price():
    peer = jet(position_item_id=2, unit_price=D("100"))
    assert is_expected(jet(own_qty=D("0"), customer_qty=D("0")), (peer,))


@pytest.mark.parametrize("own", ["0", "1"])
def test_empty_template_nobody_priced_is_not_expected(own):
    peer = jet(position_item_id=2, own_qty=D("1"), unit_price=D("0.49"))
    assert not is_expected(jet(own_qty=D(own), customer_qty=D("0")), (peer,))


@pytest.mark.parametrize("change", [{"title": "Другая работа"}, {"unit_code": "M3"}])
def test_peer_price_on_other_row_with_same_key_does_not_count(change):
    base = dict(title="Струйная цементация", unit_code="M")
    peer = row(position_item_id=2, unit_price=D("100"), **(base | change))
    assert not is_expected(jet(own_qty=D("0"), customer_qty=D("0")), (peer,))


def test_row_is_not_its_own_peer():
    own = jet(unit_price=D("100"))
    assert not is_expected(own, (own,))


@pytest.mark.parametrize("total", ["10", "-10", "NaN", "Infinity"])
def test_expected_by_nonzero_total(total):
    assert is_expected(jet(total=D(total)), ())


def test_zero_total_is_not_expected():
    assert not is_expected(jet(total=D("0.00")), ())


@pytest.mark.parametrize(
    ("value", "text"),
    [("50", "50"), ("50.0", "50"), ("50.000", "50"), ("100", "100"), ("1622.040", "1622.04"),
     ("0.5", "0.5")],
)
def test_canonical_number(value, text):
    assert canonical_number(D(value)) == text
