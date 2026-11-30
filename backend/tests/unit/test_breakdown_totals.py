"""Итоги разбора для «Почему не с чем сравнить»: сумма сравнимых строк, «нет истории» по причинам,
разность до суммы КП (спека А13 §2.1, §2.2, критерии 1-6).

Чистый расчёт без базы; помощники и сцены — те же, что у `test_analog_totals.py`.
"""

from __future__ import annotations

import dataclasses
from decimal import Decimal

from crud.our_price import _totals_view
from services.our_price import (
    HistoryIndex,
    KpLine,
    LineKey,
    LineState,
    OfferTotals,
    StateBucket,
    evaluate_offer,
    offer_totals,
    outside_amount,
)
from tests.unit.test_analog_totals import (
    AREA,
    CLASS_A,
    FAMILY,
    KEY,
    TARGET,
    V50,
    contract,
    evaluate,
    info,
    sline,
    system,
    two_contract_history,
    wline,
    work,
)

D = Decimal

KEY2 = LineKey(family_id=2, variant_id=200, first_main=None)


def _view(totals: OfferTotals, kp_total: Decimal | None = None) -> dict:
    return _totals_view(totals, D(0), kp_total)


def _parts(totals: OfferTotals) -> Decimal:
    return totals.comparable_amount + totals.unit_mismatch_amount + totals.not_comparable_total


def _raw(pid: int, unit_price: str | None, total: str, weight: str) -> KpLine:
    return KpLine(
        position_item_id=pid,
        unit_price=None if unit_price is None else D(unit_price),
        total=D(total),
        weight=D(weight),
        key=KEY,
        is_system=False,
        in_progress=False,
        waiting_admin=False,
    )


def test_comparable_amount_sums_two_works_and_a_system_by_their_own_lines():
    contracts, lines = two_contract_history()
    contracts = [dataclasses.replace(c, area=AREA) for c in contracts]
    evaluation = evaluate(
        [work(1, "150"), work(2, "150"), system(3, "20000")],
        contracts=contracts,
        work_lines=lines,
        sys_lines=[sline(1, V50, "10000"), sline(2, V50, "12000")],
    )
    assert all(r.state is LineState.comparable for r in evaluation.lines.values())
    # системная строка — в группе: иначе тест не отличит пропуск строк групп
    assert evaluation.lines[3].group_index is not None and evaluation.groups
    totals = offer_totals(evaluation)

    # работа: 150 * 10 = 1500 за строку; системная строка входит своей суммой, а не деньгами группы
    assert totals.comparable_amount == D(1500) + D(1500) + D(20000)
    assert _view(totals)["comparable_amount"]["net"] == D("23000.00")


def _reason_scene():
    """Работа с вариантом, которого нет в истории семьи, работа семьи без истории и системная строка."""
    history_line = dataclasses.replace(wline(1001, 1, "100"), variant_id=999, main_values={10: 2, 11: 6})
    evaluation = evaluate_offer(
        [
            work(1, "150"),  # семья 1, история есть, параметры не совпали
            work(2, "100", key=KEY2),  # семья 2, истории нет вовсе
            system(3, "5000"),  # системе нечего сравнить
        ],
        HistoryIndex([contract(1)], [], factor_by_estimate=None),
        work_history=[history_line],
        families={FAMILY: info(), 2: info()},
        kp_vat_base=D(0),
        tender_area=AREA,
        tender_class_id=CLASS_A,
        tender_contractor_id=99,
        target_month=TARGET,
        factors=None,
        not_analog={},
    )
    return offer_totals(evaluation)


def test_no_history_is_split_by_reason_and_the_split_equals_the_basket_exactly():
    totals = _reason_scene()

    by_reason = totals.no_history_by_reason
    assert set(by_reason) == {"no_params", "no_family", None}
    assert by_reason["no_params"] == StateBucket(lines=1, amount=D(1500))
    assert by_reason["no_family"] == StateBucket(lines=1, amount=D(1000))
    assert by_reason[None] == StateBucket(lines=1, amount=D(5000))

    basket = totals.not_comparable[LineState.no_history]
    assert sum(b.lines for b in by_reason.values()) == basket.lines
    assert sum(b.amount for b in by_reason.values()) == basket.amount

    view = _view(totals)["not_comparable"]["by_state"]["no_history"]["by_reason"]
    assert set(view) == {"no_params", "no_family", "none"}
    assert view["none"]["lines"] == 1 and view["none"]["amount"]["net"] == D("5000.00")


def test_without_a_no_history_basket_the_key_is_absent():
    contracts, lines = two_contract_history()
    totals = offer_totals(evaluate([work(1, "150")], contracts=contracts, work_lines=lines))

    assert totals.no_history_by_reason == {}
    assert "no_history" not in _view(totals)["not_comparable"]["by_state"]


def test_an_empty_unit_price_with_a_cost_is_no_price_on_the_net_cost():
    totals = offer_totals(evaluate([_raw(1, None, "1200", "2")], base=D(20)))

    assert totals.not_comparable[LineState.no_price].amount == D(1000)
    view = _view(totals, D(1000))
    assert view["not_comparable"]["by_state"]["no_price"]["amount"]["net"] == D("1000.00")
    assert view["kp_total"]["net"] == D("1000.00")


def test_a_price_with_zero_quantity_is_no_price_on_the_same_net_cost():
    totals = offer_totals(evaluate([_raw(1, "600", "1200", "0")], base=D(20)))

    assert totals.not_comparable[LineState.no_price].amount == D(1000)
    assert _view(totals, D(1000))["not_comparable"]["by_state"]["no_price"]["amount"]["net"] == D("1000.00")


def test_outside_amount_is_the_difference_of_unrounded_sums_not_of_rounded_pairs():
    totals = OfferTotals(
        bargain=D(0),
        over_freshest=None,
        comparable_lines=1,
        freshest_lines=0,
        below=D(0),
        below_lines=0,
        unit_mismatch_lines=1,
        unit_mismatch_amount=D("0.004"),
        not_comparable_total=D("0.004"),
        not_comparable={LineState.no_price: StateBucket(lines=1, amount=D("0.004"))},
        comparable_amount=D("0.004"),
    )
    # округлённые части дали бы 0.00 + 0.00 + 0.00 и разность 0.02
    assert outside_amount(totals, D("0.02")) == D("0.008")
    view = _view(totals, D("0.02"))
    assert view["outside_lines"]["net"] == D("0.01")
    assert view["comparable_amount"]["net"] == D("0.00")


def test_a_negative_line_cost_keeps_the_equality_and_leaves_outside_negative():
    contracts, lines = two_contract_history()
    totals = offer_totals(
        evaluate(
            [work(1, "150"), work(2, "150"), _raw(3, "100", "-300", "2")],
            contracts=contracts,
            work_lines=lines,
        )
    )
    parts = _parts(totals)
    assert parts == D(2700)

    kp_total = D(2000)
    outside = outside_amount(totals, kp_total)
    assert outside == D(-700) and parts + outside == kp_total
    assert _view(totals, kp_total)["outside_lines"]["net"] == D("-700.00")


def test_a_negative_additional_work_makes_outside_negative_and_the_sum_still_holds():
    contracts, lines = two_contract_history()
    totals = offer_totals(evaluate([work(1, "150")], contracts=contracts, work_lines=lines))

    kp_total = _parts(totals) - D(250)
    outside = outside_amount(totals, kp_total)
    assert outside == D(-250)
    assert _parts(totals) + outside == kp_total


def test_an_unknown_kp_total_gives_null_for_both_fields_and_keeps_the_rest():
    contracts, lines = two_contract_history()
    totals = offer_totals(evaluate([work(1, "150")], contracts=contracts, work_lines=lines))

    assert outside_amount(totals, None) is None
    view = _view(totals)
    assert view["kp_total"] is None and view["outside_lines"] is None
    assert view["comparable_amount"]["net"] == D("1500.00")
    assert "not_comparable" in view and "over_lowest" in view
