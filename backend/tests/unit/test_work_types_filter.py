"""Отбор договоров истории по виду работ (спека «Цены работ» §4.2)."""

from __future__ import annotations

from decimal import Decimal

import pytest

from crud.common import DomainError
from services.price_basis import HistoryContract
from services.work_types_filter import contracts_of_types, parse_work_types


def contract(contract_id: int, work_type_id: int | None) -> HistoryContract:
    return HistoryContract(
        contract_id=contract_id,
        estimate_id=contract_id,
        number=f"Д-{contract_id}",
        object_title="Объект",
        year=2025,
        rate_class_id=1,
        rate_class_title="Класс",
        contractor_id=1,
        contractor_title="Подрядчик",
        area=Decimal(1000),
        work_type_id=work_type_id,
    )


CONTRACTS = [contract(1, 3), contract(2, None), contract(3, 5), contract(4, 3), contract(5, None)]


def ids(items: list[HistoryContract]) -> list[int]:
    return [c.contract_id for c in items]


def test_no_filter_returns_same_list_in_same_order() -> None:
    assert contracts_of_types(CONTRACTS, None) == CONTRACTS


def test_only_none_returns_contracts_without_type() -> None:
    assert ids(contracts_of_types(CONTRACTS, {None})) == [2, 5]


def test_set_without_none_drops_contracts_without_type() -> None:
    assert ids(contracts_of_types(CONTRACTS, {3, 5})) == [1, 3, 4]


def test_set_with_none_and_ids_keeps_original_order() -> None:
    assert ids(contracts_of_types(CONTRACTS, {5, None})) == [2, 3, 5]


def test_empty_set_returns_nothing() -> None:
    assert contracts_of_types(CONTRACTS, frozenset()) == []


@pytest.mark.parametrize("raw", [None, "", "   "])
def test_empty_raw_means_no_filter(raw: str | None) -> None:
    assert parse_work_types(raw) is None


def test_parse_ids_and_none() -> None:
    assert parse_work_types("3,none") == {3, None}
    assert parse_work_types(" 7 , NONE ,7") == {7, None}


@pytest.mark.parametrize("raw", ["x", "3,x", "3,,5", "0", "-1", "1.5", "none,"])
def test_parse_garbage_is_422(raw: str) -> None:
    with pytest.raises(DomainError) as exc:
        parse_work_types(raw)
    assert exc.value.status_code == 422
    assert exc.value.code == "work_types_invalid"
