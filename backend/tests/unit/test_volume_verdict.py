"""Вывод по объёмам работ: единицы сравнения, доли, порог, опора на один договор, части.

Чистый расчёт без базы. Строки и разделы собраны руками: медиана строки и раздела и объёмы
задаются прямо, числа ожиданий посчитаны руками. Отдельные тесты берут строки из настоящей
оценки КП, чтобы суммы сходились с итогами участника.
"""

from __future__ import annotations

from decimal import Decimal
from itertools import combinations

import pytest

from money.vat import gross_to_net
from services.analog_ladder import Analog, WorkLadder
from services.our_price import (
    ContractRate,
    LineResult,
    LineState,
    OfferEvaluation,
    RateRange,
    lines_totals,
    offer_totals,
)
from services.section_compare import SectionFigures, SectionHistory, SectionResult
from services.section_volume import PriceResult, VolumeResult
from services.volume_verdict import (
    VOLUME_VERDICT_MIN_COVERAGE,
    VolumeVerdict,
    floor_pct,
    volume_parts,
    volume_verdict,
)
from tests.unit.test_analog_totals import evaluate, two_contract_history, work

D = Decimal


def dec(value: str | None) -> Decimal | None:
    return None if value is None else D(value)


def ladder(contracts: tuple[int, ...], outliers: tuple[int, ...]) -> WorkLadder:
    analogs = tuple(
        Analog(
            position_item_id=1000 + i,
            contract_id=cid,
            net=D(1),
            nominal=D(1),
            period=None,
            place_match=0,
            outlier_ratio=D(9) if i >= len(contracts) else None,
        )
        for i, cid in enumerate(contracts + outliers)
    )
    return WorkLadder(
        rung_no=1,
        released=(),
        other_class=False,
        zone=None,
        analogs=analogs,
        remainder_ids=frozenset(1000 + i for i in range(len(contracts))),
        lowest=None,
        freshest=None,
        all_outliers=False,
        kp_ratio=None,
        no_history_reason=None,
        vat_dropped=(),
    )


def row(
    pid: int,
    total: str | None,
    median: str | None = None,
    *,
    weight: str = "1",
    state: LineState | None = None,
    contracts: tuple[int, ...] = (1, 2),
    outliers: tuple[int, ...] = (),
) -> tuple[LineResult, Decimal]:
    """Строка и её вес; с `median` — сравнимая, без — без аналогов."""
    if state is None:
        state = LineState.no_history if median is None else LineState.comparable
    price_range = None if median is None else RateRange(D(median), D(median), D(median))
    result = LineResult(
        position_item_id=pid,
        state=state,
        kp_unit_net=None,
        kp_total_net=dec(total),
        rung=None,
        auto=True,
        threshold_met=False,
        rungs=(),
        contracts=(),
        range=price_range,
        ours=None,
        ours_from_all_classes=False,
        position=None,
        to_ours=None,
        bargain=None,
        below=None,
        group_index=None,
        group_lines=None,
        share=None,
        group_per_sqm=None,
        mismatch=None,
        ladder=None if median is None else ladder(contracts, outliers),
    )
    return result, D(weight)


def offer(*rows: tuple[LineResult, Decimal]) -> tuple[OfferEvaluation, dict[int, Decimal]]:
    lines = {result.position_item_id: result for result, _ in rows}
    return OfferEvaluation(lines, ()), {result.position_item_id: weight for result, weight in rows}


def section(
    line_ids: tuple[int, ...],
    net: str,
    median: str = "1",
    *,
    volume: str = "1",
    kind_id: int = 1,
    compared: bool = True,
    contracts: tuple[int, ...] = (1, 2),
) -> SectionResult:
    figures = SectionFigures(
        kind_id=kind_id,
        line_ids=line_ids,
        excluded_ids=(),
        net_total=D(net),
        unit_price=D(1),
        volume=VolumeResult("confirmed", (), D(volume), D(volume), D(volume), ()),
        price=PriceResult("ok", (), None),
    )
    history = SectionHistory(
        scope="class",
        rates=tuple(ContractRate(c, D(median), D(median), 1) for c in contracts),
        objects=len(contracts),
        lowest=D(median),
        highest=D(median),
        median=D(median),
        freshest=None,
    )
    return SectionResult(
        figures=figures,
        compared=compared,
        reason=None if compared else "volume_check",
        history=history,
        median_pct=None,
        over_lowest=D(0) if compared else None,
        over_freshest=None,
        below=None,
    )


def verdict(rows, sections=(), **kwargs) -> VolumeVerdict:
    evaluation, weights = offer(*rows)
    return volume_verdict(evaluation, weights, sections, **kwargs)


def one_digit(value: Decimal) -> Decimal:
    return value.quantize(D("0.1"))


# --- отклонение ---------------------------------------------------------------------


def test_section_and_line_are_compared_with_the_median_on_the_same_volumes():
    # раздел 100 при медиане 75 (КП выше на треть ставки: 25 % ниже его цены) и строка вровень
    result = verdict([row(1, "100"), row(2, "50", "50")], [section((1,), "100", "75")])

    assert (result.status, result.amount, result.ours, result.difference) == ("ok", D(150), D(125), D(25))
    assert result.pct == D(20)
    assert result.coverage == D(1)
    assert result.negative == D(0)


def test_section_ours_is_the_median_times_its_main_volume():
    result = verdict([row(1, "900")], [section((1,), "900", "30", volume="20")])

    assert (result.ours, result.amount) == (D(600), D(900))
    assert result.pct == D(50)


def test_the_line_keeps_its_sum_and_ours_takes_the_volume_of_the_line():
    # объём 10, расценка 100, сумма 800, медиана 90
    result = verdict([row(1, "800", "90", weight="10")])

    assert (result.amount, result.ours, result.difference) == (D(800), D(900), D(-100))
    assert one_digit(result.pct) == D("-11.1")
    assert result.pct != one_digit(result.pct)


# --- двойной счёт -------------------------------------------------------------------


def test_lines_of_a_compared_section_are_not_units_on_their_own():
    result = verdict(
        [row(1, "60", "10"), row(2, "40", "10")],
        [section((1, 2), "100", "80")],
    )

    assert (result.amount, result.ours, result.coverage) == (D(100), D(80), D(1))


def test_a_section_that_is_not_compared_is_not_a_unit_and_its_lines_go_one_by_one():
    rows = [row(1, "60", "50"), row(2, "40", "50")]
    result = verdict(rows, [section((1, 2), "100", "1", compared=False)])

    assert (result.amount, result.ours, result.coverage) == (D(100), D(100), D(1))


# --- подмножество строк -------------------------------------------------------------


def _mixed():
    """1, 2 — сравнённый раздел; 3 — сравнимая; 4 — без аналогов; 5 — раздел не сравнён."""
    rows = [
        row(1, "300", "1"),
        row(2, "200", "1"),
        row(3, "70", "50"),
        row(4, "30"),
        row(5, "90", "45", weight="2"),
    ]
    sections = [section((1, 2), "500", "400"), section((5,), "90", compared=False, kind_id=2)]
    return offer(*rows), sections


def test_amount_equals_comparable_amount_of_any_subset():
    (evaluation, weights), sections = _mixed()
    ids = [1, 2, 3, 4, 5]
    for size in range(1, len(ids) + 1):
        for subset in combinations(ids, size):
            result = volume_verdict(evaluation, weights, sections, line_ids=subset)
            expected = lines_totals(evaluation, subset, sections).comparable_amount
            assert (result.amount or D(0)) == expected, subset
    assert volume_verdict(evaluation, weights, sections).amount == offer_totals(evaluation, sections).comparable_amount


def test_a_section_belongs_to_a_subset_only_with_all_its_lines():
    (evaluation, weights), sections = _mixed()

    whole = volume_verdict(evaluation, weights, sections, line_ids=[1, 2])
    assert (whole.amount, whole.ours) == (D(500), D(400))
    half = volume_verdict(evaluation, weights, sections, line_ids=[1])
    assert (half.amount, half.ours) == (D(300), D(1))


def test_unknown_ids_of_a_subset_are_skipped():
    (evaluation, weights), sections = _mixed()

    assert volume_verdict(evaluation, weights, sections, line_ids=[3, 99]).amount == D(70)


def test_parts_add_up_to_the_total():
    (evaluation, weights), sections = _mixed()
    total = volume_verdict(evaluation, weights, sections)
    parts = volume_parts(evaluation, weights, sections)

    # раздел 500 против 400, строки 70 и 90 против 50 и 90
    assert (total.amount, total.ours) == (D(660), D(540))
    assert sum(p.amount for p in parts) == total.amount
    assert sum(p.ours for p in parts) == total.ours


def test_the_amount_matches_the_totals_of_a_real_evaluation():
    contracts, history_lines = two_contract_history()
    lines = [work(1, "150"), work(2, "90"), work(3, "100", key=None), work(4, "110")]
    evaluation = evaluate(lines, contracts=contracts, work_lines=history_lines)
    result = volume_verdict(evaluation, {line.position_item_id: line.weight for line in lines}, ())

    # медиана 110, объём 10: 1500 + 900 + 1100 против трёх раз по 1100
    assert (result.amount, result.ours) == (D(3500), D(3300))
    assert result.amount == offer_totals(evaluation).comparable_amount
    assert result.single_contract == D(0)


# --- доля сравнённого ---------------------------------------------------------------


def test_negative_sum_is_not_in_the_coverage():
    result = verdict([row(1, "40", "40"), row(2, "80"), row(3, "-50")])

    assert result.status == "low"
    assert floor_pct(result.coverage) == "33.3"
    assert result.negative == D(-50)


def test_all_positive_works_compared_give_full_coverage_despite_a_discount():
    result = verdict([row(1, "80", "80"), row(2, "-30")])

    assert (result.status, result.coverage, result.negative) == ("ok", D(1), D(-30))


@pytest.mark.parametrize("state", [s for s in LineState if s is not LineState.comparable])
def test_works_include_lines_in_any_state(state):
    result = verdict([row(1, "60", "60"), row(2, "40", state=state)])

    assert result.coverage == D("0.6")


def test_additional_works_without_a_price_in_history_lower_the_coverage():
    rows = [row(1, "60", "60")]

    assert verdict(rows).coverage == D(1)
    result = verdict(rows, additional=[D(40), D(50), D(-7)])
    assert result.coverage == D("0.4")
    assert result.status == "low"
    assert result.negative == D(-7)


@pytest.mark.parametrize(
    ("discount", "median", "comparable_amount"),
    [("-30", "24", "50"), ("-100", "80", "-20")],
)
def test_a_negative_comparable_line_is_only_in_negative(discount, median, comparable_amount):
    rows = [row(1, "80", "80"), row(2, discount, median)]
    evaluation, weights = offer(*rows)
    result = volume_verdict(evaluation, weights, ())

    assert (result.status, result.amount, result.ours) == ("ok", D(80), D(80))
    assert (result.pct, result.coverage, result.negative) == (D(0), D(1), D(discount))
    assert offer_totals(evaluation).comparable_amount == D(comparable_amount)


def test_a_zero_comparable_line_is_not_a_unit():
    result = verdict([row(1, "0", "5")])

    assert (result.status, result.amount, result.coverage) == ("none", None, None)


def test_a_section_with_a_negative_sum_is_only_in_negative():
    result = verdict([row(1, "-20"), row(2, "80", "80")], [section((1,), "-20", "5")])

    assert (result.amount, result.coverage, result.negative) == (D(80), D(1), D(-20))


def test_works_and_negative_add_up_to_the_sum_of_one_breakdown():
    # раздел 120, строки вне него 30, 45 и -10, дополнительные 25 и -5: 205 = 220 - 15
    rows = [row(1, "100"), row(2, "20"), row(3, "30", "30"), row(4, "45"), row(5, "-10")]
    result = verdict(rows, [section((1, 2), "120", "100")], additional=[D(25), D(-5)])

    assert result.negative == D(-15)
    assert result.amount == D(150)
    # знаменатель доли — ровно 220, а не сумма набора
    works = (result.amount / result.coverage).quantize(D("0.0001"))
    assert (works, works + result.negative) == (D(220), D(205))


# --- комплект внутри раздела ----------------------------------------------------------


def test_a_set_inside_a_compared_section_is_compared_with_it():
    rows = [row(1, "100", "100"), row(2, "20")]
    sections = [section((1, 2), "120", "100")]
    evaluation, weights = offer(*rows)

    assert volume_verdict(evaluation, weights, sections).coverage == D(1)
    parts = volume_parts(evaluation, weights, sections)
    assert [(p.kind_id, p.amount) for p in parts] == [(1, D(120))]


def test_a_set_of_a_section_that_is_not_compared_lowers_the_coverage():
    rows = [row(1, "100", "100"), row(2, "20")]
    result = verdict(rows, [section((1, 2), "120", compared=False)])

    assert floor_pct(result.coverage) == "83.3"


# --- порог --------------------------------------------------------------------------


def test_exactly_half_is_enough():
    assert D("0.5") == VOLUME_VERDICT_MIN_COVERAGE
    result = verdict([row(1, "5000", "4000"), row(2, "5000")])

    assert (result.status, result.coverage, result.pct) == ("ok", D("0.5"), D(25))


def test_just_under_half_has_everything_but_the_percent():
    result = verdict([row(1, "4999", "4000"), row(2, "5001")])

    assert (result.status, result.pct) == ("low", None)
    assert (result.amount, result.ours, result.difference) == (D(4999), D(4000), D(999))
    assert (result.coverage, result.single_contract, result.negative) == (D("0.4999"), D(0), D(0))


def test_the_threshold_is_not_applied_to_a_rounded_share():
    # 0,49999 округляется до 50,0 %, но порог не достигнут
    result = verdict([row(1, "49999", "1"), row(2, "50001")])

    assert result.status == "low"
    assert floor_pct(result.coverage) == "49.9"


# --- не с чем сравнить ----------------------------------------------------------------


def _empty(result: VolumeVerdict) -> None:
    assert result.status == "none"
    assert (result.amount, result.ours, result.difference, result.pct, result.single_contract) == (None,) * 5


def test_without_units_the_coverage_is_zero():
    result = verdict([row(1, "10")], additional=[D(-3)])

    _empty(result)
    assert (result.coverage, result.negative) == (D(0), D(-3))


@pytest.mark.parametrize(
    "rows",
    [[], [row(1, None)], [row(1, "0")], [row(1, "-10")], [row(1, "-10", "5")]],
    ids=["no-lines", "no-sum", "zero", "negative", "negative-comparable"],
)
def test_without_positive_sums_the_coverage_is_empty(rows):
    result = verdict(rows)

    _empty(result)
    assert result.coverage is None


# --- опора на один договор --------------------------------------------------------------


def test_a_line_on_one_contract_is_counted():
    result = verdict([row(1, "30", "30", contracts=(1, 1)), row(2, "70", "70")])

    assert result.single_contract == D("0.3")


def test_an_outlier_from_another_contract_does_not_help():
    result = verdict([row(1, "30", "30", contracts=(1,), outliers=(2,)), row(2, "10")])

    assert result.single_contract == D("0.75")


def test_two_contracts_are_two_contracts():
    result = verdict([row(1, "30", "30", contracts=(1, 2))])

    assert result.single_contract == D(0)


def test_a_section_on_one_contract_is_counted_by_the_rates_of_its_scope():
    rows = [row(1, "80"), row(2, "20")]
    one = verdict(rows, [section((1,), "80", contracts=(1,))])
    two = verdict(rows, [section((1,), "80", contracts=(1, 2))])

    assert (one.single_contract, two.single_contract) == (D("0.8"), D(0))


# --- из чего сложилась разница ----------------------------------------------------------


def test_section_part_is_fully_covered_and_counts_its_contracts():
    evaluation, weights = offer(row(1, "70"), row(2, "30"))
    (part,) = volume_parts(evaluation, weights, [section((1, 2), "100", "80", contracts=(1, 2, 3))])

    assert (part.kind_id, part.lines, part.contracts) == (1, 2, 3)
    assert (part.amount, part.ours, part.difference, part.pct, part.coverage) == (D(100), D(80), D(20), D(25), D(1))


def test_parts_are_ordered_by_the_size_of_the_difference():
    rows = [row(1, "100"), row(2, "100"), row(3, "100"), row(4, "40", "30")]
    sections = [
        section((1,), "100", "110", kind_id=1),  # -10
        section((2,), "100", "50", kind_id=2),  # +50
        section((3,), "100", "130", kind_id=3),  # -30
    ]
    evaluation, weights = offer(*rows)
    parts = volume_parts(evaluation, weights, sections)

    assert [(p.kind_id, p.difference) for p in parts] == [(2, D(50)), (3, D(-30)), (1, D(-10)), (None, D(10))]


def test_on_equal_difference_sections_keep_their_order_and_the_rest_is_last():
    rows = [row(1, "100"), row(2, "100"), row(3, "40", "30")]
    sections = [section((1,), "100", "90", kind_id=7), section((2,), "100", "110", kind_id=4)]
    evaluation, weights = offer(*rows)
    parts = volume_parts(evaluation, weights, sections)

    assert [p.kind_id for p in parts] == [7, 4, None]


def test_the_rest_measures_its_coverage_outside_compared_sections():
    # вне раздела 30 сравнимых, 70 без аналогов и 20 дополнительных: 30 из 120
    rows = [row(1, "900"), row(2, "30", "20"), row(3, "70"), row(4, "-5")]
    sections = [section((1,), "900", "900")]
    evaluation, weights = offer(*rows)
    total = volume_verdict(evaluation, weights, sections, additional=[D(20)])
    parts = volume_parts(evaluation, weights, sections, additional=[D(20)])
    rest = parts[0]

    assert total.status == "ok"
    assert (rest.kind_id, rest.lines, rest.contracts) == (None, 1, None)
    assert (rest.coverage, rest.pct) == (D("0.25"), None)
    assert (rest.amount, rest.ours, rest.difference) == (D(30), D(20), D(10))


def test_the_rest_at_half_has_the_percent():
    evaluation, weights = offer(row(1, "30", "20"), row(2, "30"))
    (rest,) = volume_parts(evaluation, weights, ())

    assert (rest.coverage, rest.pct) == (D("0.5"), D(50))


def test_without_unit_lines_there_is_no_rest():
    evaluation, weights = offer(row(1, "100"), row(2, "10"), row(3, "-4", "1"))

    parts = volume_parts(evaluation, weights, [section((1,), "100", "80")])
    assert [p.kind_id for p in parts] == [1]
    assert volume_parts(evaluation, weights, ()) == ()


# --- доля в ответе --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("share", "text"),
    [("0.4999", "49.9"), ("0.5", "50.0"), ("0.9999", "99.9"), ("1", "100.0"), ("0", "0.0"), (None, None)],
)
def test_floor_pct_rounds_down(share, text):
    assert floor_pct(dec(share)) == text


# --- шум последнего знака: нетто при НДС 20 % — бесконечная дробь -----------------


def net(gross: str) -> str:
    return str(gross_to_net(D(gross), D(20)))


def test_exactly_half_of_vat_sums_passes_the_threshold():
    result = verdict([row(1, net("100"), net("100")), row(2, net("100"))])

    assert (result.status, result.coverage, floor_pct(result.coverage)) == ("ok", D("0.5"), "50.0")


def test_fully_compared_vat_sums_are_shown_as_a_hundred_percent():
    grosses = ["1915802", "396523", "5234575", "6485353", "5760331"]
    rows = [row(i, net(g), net(g), contracts=(1,)) for i, g in enumerate(grosses, start=1)]
    result = verdict([*rows, row(9, "5884870")], [section((9,), "5884870", "5884870", contracts=(1,))])

    assert (result.coverage, floor_pct(result.coverage)) == (D(1), "100.0")
    assert floor_pct(result.single_contract) == "100.0"
