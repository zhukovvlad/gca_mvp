"""Раздел против истории: охват, отклонения и причины несравнения. Данные вымышленные."""
from dataclasses import replace
from decimal import Decimal as D

import pytest

from money.inflation import YearMonth
from services.our_price import HistoryContract, HistoryIndex
from services.section_compare import SectionFigures, compare_section, section_history
from services.section_kinds import KindSpec
from services.section_volume import PriceResult, VolumeResult

TENDER_CLASS, OTHER_CLASS = 1, 2


def kind(min_objects: int = 1) -> KindSpec:
    return KindSpec(
        id=1, work_category_id=5, work_type_id=1, title="Земляные работы", unit_code="M3",
        unit_label="м³", description="объём.", divisor="none", check_mode="sum",
        min_objects=min_objects, sort_order=10, version=1, check_families=frozenset(),
        excluded_families=frozenset(),
    )


def figures(
    net: str | None = "120000", volume: str | None = "100", *,
    state: str = "confirmed", reasons: tuple[str, ...] = (), price: str = "ok",
) -> SectionFigures:
    net_total = None if net is None else D(net)
    quantity = None if volume is None else D(volume)
    unit = None if net_total is None or quantity is None else net_total / quantity
    return SectionFigures(
        kind_id=1, line_ids=(11, 12), excluded_ids=(), net_total=net_total, unit_price=unit,
        volume=VolumeResult(state, reasons, quantity, quantity, quantity, ()),
        price=PriceResult(price, (), None),
    )


def index(*specs: tuple[int, int, int], periods: dict[int, YearMonth] | None = None) -> HistoryIndex:
    """`specs` — (договор, объект, класс)."""
    contracts = [
        HistoryContract(
            contract_id=cid, estimate_id=cid * 100, number=f"Договор {cid}",
            object_title="Объект Т", year=2025, rate_class_id=cls, rate_class_title="Класс",
            contractor_id=cid, contractor_title=f"Подрядчик {cid}", area=D(100),
            period=(periods or {}).get(cid), object_id=obj,
        )
        for cid, obj, cls in specs
    ]
    return HistoryIndex(contracts, [], factor_by_estimate=None)


def history_of(contracts: dict[int, SectionFigures], idx: HistoryIndex, *, min_objects: int = 1):
    return section_history(
        kind(min_objects), contracts, idx, tender_class_id=TENDER_CLASS, target_month=YearMonth(2026, 8)
    )


def test_two_contracts_of_one_object_are_one_object():
    idx = index((1, 7, TENDER_CLASS), (2, 7, TENDER_CLASS))
    found = history_of({1: figures("100000"), 2: figures("140000")}, idx)
    assert found.objects == 1
    assert (found.lowest, found.highest, found.median) == (D(1000), D(1400), D(1200))
    assert [r.contract_id for r in found.rates] == [1, 2]


def test_two_objects_with_one_title_are_two_objects():
    idx = index((1, 7, TENDER_CLASS), (2, 8, TENDER_CLASS))
    assert history_of({1: figures(), 2: figures()}, idx).objects == 2


def test_class_contracts_with_enough_objects_are_taken_alone():
    idx = index((1, 7, TENDER_CLASS), (2, 8, TENDER_CLASS), (3, 9, OTHER_CLASS))
    found = history_of(
        {1: figures("100000"), 2: figures("140000"), 3: figures("10000")}, idx, min_objects=2
    )
    assert found.scope == "class"
    assert [r.contract_id for r in found.rates] == [1, 2]
    assert found.lowest == D(1000)


def test_not_enough_class_objects_takes_all_classes():
    idx = index((1, 7, TENDER_CLASS), (2, 8, OTHER_CLASS))
    found = history_of({1: figures("140000"), 2: figures("100000")}, idx, min_objects=2)
    assert found.scope == "other_class"
    assert [r.contract_id for r in found.rates] == [1, 2]
    assert (found.objects, found.lowest) == (2, D(1000))


def test_empty_class_takes_all_classes():
    idx = index((1, 7, OTHER_CLASS))
    assert history_of({1: figures()}, idx).scope == "other_class"


def test_not_enough_objects_at_all_is_no_history():
    idx = index((1, 7, TENDER_CLASS), (2, 7, OTHER_CLASS))
    assert history_of({1: figures(), 2: figures()}, idx, min_objects=2) is None
    assert history_of({}, idx) is None


@pytest.mark.parametrize(
    "unfit",
    [
        figures(state="check", reasons=("mismatch",)),
        figures(state="none", volume=None),
        figures(state="pending", volume=None),
        figures(price="check"),
        figures(price="none"),
        figures(net=None),
        figures(net="0"),
    ],
    ids=["volume_check", "volume_none", "volume_pending", "price_check", "price_none",
         "unknown_base", "zero_rate"],
)
def test_unfit_contract_is_not_in_history(unfit):
    idx = index((1, 7, TENDER_CLASS), (2, 8, TENDER_CLASS))
    found = history_of({1: figures("140000"), 2: unfit}, idx)
    assert [r.contract_id for r in found.rates] == [1]
    assert found.objects == 1


@pytest.mark.parametrize("state", ["confirmed", "confirmed_by_admin"])
@pytest.mark.parametrize("price", ["ok", "inside"])
def test_fit_states_are_in_history(state, price):
    found = history_of({1: figures(state=state, price=price)}, index((1, 7, TENDER_CLASS)))
    assert found.objects == 1


def test_freshest_is_the_rate_of_the_contract_nearest_in_time():
    idx = index(
        (1, 7, TENDER_CLASS), (2, 8, TENDER_CLASS),
        periods={1: YearMonth(2024, 1), 2: YearMonth(2026, 7)},
    )
    assert history_of({1: figures("100000"), 2: figures("140000")}, idx).freshest == D(1400)
    undated = index((1, 7, TENDER_CLASS))
    assert history_of({1: figures()}, undated).freshest is None


def _compare(kp: SectionFigures, *rates: str, freshest: bool = True):
    idx = index(
        *((n, n, TENDER_CLASS) for n in range(1, len(rates) + 1)),
        periods={n: YearMonth(2025, n) for n in range(1, len(rates) + 1)} if freshest else None,
    )
    contracts = {n: figures(str(D(rate) * 100)) for n, rate in enumerate(rates, 1)}
    return compare_section(kind(), kp, history_of(contracts, idx))


def test_price_above_the_lowest():
    result = _compare(figures("120000"), "1000")
    assert result.compared and result.reason is None
    assert result.over_lowest == D(20000)
    assert result.over_freshest == D(20000)
    assert result.below is None
    assert result.median_pct == D(20)


def test_price_below_the_lowest_has_a_negative_below():
    result = _compare(figures("90000"), "1000")
    assert result.over_lowest == D(0)
    assert result.over_freshest == D(0)
    assert result.below == D(-10000)


def test_price_equal_to_the_lowest_has_no_below():
    result = _compare(figures("100000"), "1000", "1400")
    assert result.below is None
    assert result.over_lowest == D(0)


def test_lowest_and_freshest_rates_give_different_deviations():
    # свежее — второй договор, 1100; наименьшая — 1000
    result = _compare(figures("120000"), "1000", "1100")
    assert (result.over_lowest, result.over_freshest) == (D(20000), D(10000))
    # между ними: ниже свежей, но не ниже наименьшей
    between = _compare(figures("105000"), "1000", "1100")
    assert (between.over_lowest, between.over_freshest, between.below) == (D(5000), D(0), None)


def test_no_dated_contract_leaves_over_freshest_empty():
    assert _compare(figures(), "1000", freshest=False).over_freshest is None


@pytest.mark.parametrize(
    ("kp", "reason"),
    [
        (figures(net=None, state="pending", volume=None, price="none"), "unknown_vat_base"),
        (figures(state="pending", volume=None, price="none"), "volume_pending"),
        (figures(state="check", reasons=("model_failed",), volume=None, price="none"), "volume_failed"),
        (figures(state="none", volume=None, price="none"), "volume_none"),
        (figures(state="check", reasons=("mismatch",), price="none"), "volume_check"),
        (figures(price="none"), "price_none"),
        (figures(price="check"), "price_check"),
    ],
    ids=lambda value: value if isinstance(value, str) else "kp",
)
def test_reason_is_the_first_that_applies_and_nothing_is_deviated(kp, reason):
    # история есть: каждая причина, кроме `no_history`, побеждает и при ней
    result = compare_section(
        kind(), kp, history_of({1: figures()}, index((1, 7, TENDER_CLASS)))
    )
    assert (result.compared, result.reason) == (False, reason)
    assert (result.median_pct, result.over_lowest, result.over_freshest, result.below) == (
        None, None, None, None,
    )
    assert result.history is not None


@pytest.mark.parametrize(
    ("price", "reason"), [("check", "price_check"), ("ok", "no_history")]
)
def test_no_history_is_the_last_reason(price, reason):
    result = compare_section(kind(), replace(figures(), price=PriceResult(price, (), None)), None)
    assert (result.compared, result.reason) == (False, reason)


@pytest.mark.parametrize("net", ["0", "-5000"])
def test_section_without_a_positive_sum_is_not_a_saving(net):
    # цена за единицу есть, итогов нет: ставка 0 дала бы «ниже наименьшей» на весь объём
    kp = figures(net, state="confirmed_by_admin")
    result = compare_section(kind(), kp, history_of({1: figures()}, index((1, 7, TENDER_CLASS))))
    assert (result.compared, result.reason, result.below) == (False, "price_none", None)


@pytest.mark.parametrize("volume", ["0", "-5", "NaN"])
def test_unusable_confirmed_volume_is_not_compared(volume):
    kp = replace(
        figures(), unit_price=None,
        volume=VolumeResult("confirmed_by_admin", (), D(volume), D(100), D(100), ()),
    )
    result = compare_section(kind(), kp, history_of({1: figures()}, index((1, 7, TENDER_CLASS))))
    assert (result.compared, result.reason) == (False, "volume_check")
