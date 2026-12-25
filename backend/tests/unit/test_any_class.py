"""Подбор без класса здания (`tender_class_id=None`) и строки-системы без построчного сравнения.

Чистые функции без базы; фабрики соседних модулей ядра. Данные вымышленные.
"""
from __future__ import annotations

import dataclasses
from decimal import Decimal

import pytest

from crud.our_price import _Head
from money.inflation import YearMonth
from services import reference_blocks as rb
from services.analog_ladder import WorkHistory, excluded_trace, ladder_for
from services.kp_comment import pick_source
from services.our_price import LineState, evaluate_offer, lines_totals
from services.section_compare import section_history
from tests.unit import test_analog_ladder as al
from tests.unit import test_our_price_systems as sy
from tests.unit import test_ref_analogs_blocks as blocks
from tests.unit import test_section_compare as sc
from tests.unit.test_simplify_ladder import BEAMS, PLATES, composite_kp, hline, parts_of, reference

D = Decimal
MONTH = YearMonth(2026, 1)
CLASS_A, CLASS_B = al.CLASS_A, al.CLASS_B


# -- шапка -------------------------------------------------------------------


def _head(price_basis: str) -> _Head:
    return _Head(1, "Т", 2, "О", D(100), 7, "Класс", 3, 1, None, None, 4, "Вид", price_basis)


@pytest.mark.parametrize(("basis", "calc"), [("area", 7), ("volume", None)])
def test_calc_class_of_the_head_follows_the_price_basis(basis, calc):
    head = _head(basis)
    assert head.calc_class_id == calc
    assert head.rate_class_id == 7


# -- лестница работ ----------------------------------------------------------


def _ladder(work, lines, contracts, cls, families=None):
    history = WorkHistory(
        lines, families or {al.FAMILY: al.info()}, {c.contract_id: c for c in contracts}, factors=None
    )
    return ladder_for(work, history, tender_class_id=cls, tender_contractor_id=99, target_month=MONTH)


def _two_classes():
    """Класс A: 140 и 150, старые. Класс B: 100 (самая низкая) и 160 (самая свежая)."""
    lines = [al.line(1, 1, "140"), al.line(2, 2, "150"), al.line(3, 3, "100"), al.line(4, 4, "160")]
    contracts = [
        al.contract(1, period=YearMonth(2025, 1)),
        al.contract(2, period=YearMonth(2025, 2)),
        al.contract(3, cls=CLASS_B, period=YearMonth(2025, 3)),
        al.contract(4, cls=CLASS_B, period=YearMonth(2026, 1)),
    ]
    return lines, contracts


@pytest.mark.parametrize(
    ("cls", "analogs", "lowest", "freshest"),
    [(None, {1, 2, 3, 4}, 3, 4), (CLASS_A, {1, 2}, 1, 2)],
    ids=["any-class", "class-A"],
)
def test_lowest_and_freshest_come_from_both_classes_without_a_class(cls, analogs, lowest, freshest):
    ladder = _ladder(al.kp(), *_two_classes(), cls)
    assert {a.position_item_id for a in ladder.analogs} == analogs
    assert (ladder.rung_no, ladder.other_class) == (1, False)
    assert (ladder.lowest.analog_id, ladder.freshest.analog_id) == (lowest, freshest)


@pytest.mark.parametrize(("cls", "rung", "other"), [(None, 1, False), (CLASS_A, 3, True)])
def test_a_contract_of_another_class_is_on_rung_one_without_a_class(cls, rung, other):
    ladder = _ladder(al.kp(), [al.line(1, 1, "100")], [al.contract(1, cls=CLASS_B)], cls)
    assert (ladder.rung_no, ladder.other_class) == (rung, other)


@pytest.mark.parametrize(("cls", "rung"), [(None, 2), (CLASS_A, 4)])
def test_released_parameters_are_rung_two_without_a_class(cls, rung):
    released = al.line(1, 1, "100", variant=al.W8, values=al.OTHER_VARIANT)
    ladder = _ladder(al.kp(), [released], [al.contract(1, cls=CLASS_B)], cls)
    assert (ladder.rung_no, ladder.other_class) == (rung, cls is not None)


def test_a_row_of_another_zone_is_still_rung_one_without_a_class():
    lines = [al.line(1, 1, "100", zone="aboveground")]
    ladder = _ladder(al.kp(), lines, [al.contract(1, cls=CLASS_B)], None)
    assert (ladder.rung_no, ladder.zone_scope, ladder.other_class) == (1, "other", False)


def test_nothing_found_without_a_class_has_no_rung():
    ladder = _ladder(al.kp(), [], [], None)
    assert (ladder.rung_no, ladder.other_class, ladder.no_history_reason) == (None, False, "no_family")


@pytest.mark.parametrize(("cls", "dropped"), [(None, (2,)), (CLASS_A, ())])
def test_vat_dropped_of_another_class_is_named_without_a_class(cls, dropped):
    lines = [al.line(1, 1, "100"), al.line(2, 2, "110", vat=None)]
    ladder = _ladder(al.kp(), lines, [al.contract(1), al.contract(2, cls=CLASS_B)], cls)
    assert ladder.vat_dropped == dropped


@pytest.mark.parametrize(("cls", "steps"), [(None, [(1, ("own", 1))]), (CLASS_A, [(1, ("own", 3))])])
def test_excluded_trace_does_not_split_classes_without_a_class(cls, steps):
    work = dataclasses.replace(al.kp(), excluded=frozenset({1}))
    lines = [al.line(1, 1, "100"), al.line(2, 2, "110")]
    contracts = [al.contract(1, cls=CLASS_B), al.contract(2, cls=CLASS_B)]
    history = WorkHistory(lines, {al.FAMILY: al.info()}, {c.contract_id: c for c in contracts}, factors=None)
    found = excluded_trace(work, history, tender_class_id=cls)
    assert [(c.line.position_item_id, step) for c, step in found] == steps


# -- по частям, блоки А и Г --------------------------------------------------


def test_parts_reference_takes_both_classes_and_marks_none_without_a_class():
    lines = [hline(1, 1, "50", PLATES, variant=301), hline(2, 2, "10", PLATES, variant=302),
             hline(3, 3, "60", BEAMS, variant=303)]
    contracts = [al.contract(1), al.contract(2, cls=CLASS_B), al.contract(3, cls=CLASS_B)]

    parts = parts_of(reference(composite_kp(), lines, contracts, cls=None))

    assert (parts[PLATES].analogs, parts[PLATES].min, parts[PLATES].max, parts[PLATES].other_class) == (
        2, D(10), D(50), False,
    )
    assert (parts[BEAMS].analogs, parts[BEAMS].other_class) == (1, False)


@pytest.mark.parametrize(("cls", "ids", "rung", "other"), [(None, [1, 2], 1, False), (1, [1], 1, False)])
def test_zone_groups_without_a_class_take_both_classes(cls, ids, rung, other):
    lines = [blocks._line(1, 1, "100", zone="underground"), blocks._line(2, 2, "110", zone="underground")]
    history = blocks._history(lines, [blocks._contract(1), blocks._contract(2, cls=2)])
    (group,) = rb.zone_groups(
        blocks._kp(), history, tender_class_id=cls, tender_contractor_id=99, target_month=MONTH
    )
    assert sorted(r.position_item_id for r in group.rows) == ids
    assert (group.rung_no, group.other_class) == (rung, other)


@pytest.mark.parametrize(("cls", "rung", "other"), [(None, 1, False), (1, 3, True)])
def test_zone_group_of_only_another_class_is_not_marked_without_a_class(cls, rung, other):
    history = blocks._history([blocks._line(1, 1, "100", zone="underground")], [blocks._contract(1, cls=2)])
    (group,) = rb.zone_groups(
        blocks._kp(), history, tender_class_id=cls, tender_contractor_id=99, target_month=MONTH
    )
    assert (group.rung_no, group.other_class) == (rung, other)


@pytest.mark.parametrize(("cls", "rows", "other"), [(None, [1, 2], False), (1, [1], False), (3, [1, 2], True)])
def test_link_groups_without_a_class_take_every_candidate(cls, rows, other):
    lines = [
        blocks._line(pid, pid, "100", family=blocks.REF_FAMILY, unit=blocks.M3) for pid in (1, 2)
    ]
    history = blocks._history(lines, [blocks._contract(1), blocks._contract(2, cls=2)])
    (group,) = rb.link_groups(
        blocks._kp(), blocks.M3, history, [blocks._link()], blocks.UNITS, {},
        tender_class_id=cls, target_month=MONTH,
    )
    assert (sorted(r.position_item_id for r in group.rows), group.other_class) == (rows, other)


@pytest.mark.parametrize("cls", [None])
def test_link_group_of_only_another_class_is_not_marked_without_a_class(cls):
    lines = [blocks._line(1, 1, "100", family=blocks.REF_FAMILY, unit=blocks.M3)]
    history = blocks._history(lines, [blocks._contract(1, cls=2)])
    (group,) = rb.link_groups(
        blocks._kp(), blocks.M3, history, [blocks._link()], blocks.UNITS, {},
        tender_class_id=cls, target_month=MONTH,
    )
    assert group.other_class is False


# -- разделы -----------------------------------------------------------------


def _history_of(contracts, idx, cls, *, min_objects=1):
    return section_history(
        sc.kind(min_objects), contracts, idx, tender_class_id=cls, target_month=YearMonth(2026, 8)
    )


def test_section_history_without_a_class_takes_all_fit_contracts():
    idx = sc.index((1, 7, sc.TENDER_CLASS), (2, 8, sc.OTHER_CLASS), (3, 9, sc.OTHER_CLASS))
    found = _history_of(
        {1: sc.figures("140000"), 2: sc.figures("100000"), 3: sc.figures("120000")}, idx, None
    )
    assert found.scope == "any"
    assert [r.contract_id for r in found.rates] == [1, 2, 3]
    assert (found.objects, found.lowest, found.median) == (3, D(1000), D(1200))


def test_section_history_without_a_class_keeps_min_objects():
    idx = sc.index((1, 7, sc.TENDER_CLASS), (2, 7, sc.OTHER_CLASS))
    contracts = {1: sc.figures(), 2: sc.figures()}
    assert _history_of(contracts, idx, None, min_objects=2) is None
    assert _history_of(contracts, idx, None, min_objects=1).scope == "any"


# -- строки-системы ----------------------------------------------------------


def _system_history():
    return sy.index([sy.contract(1)], [sy.sline(1, sy.V50, D(10000))])


def _evaluate(lines, history, *, compare_systems, base=D(0), area=sy.AREA, work_history=None):
    return evaluate_offer(
        lines, history, work_history=work_history or [], families=sy.families(), kp_vat_base=base,
        tender_area=area, tender_class_id=None, tender_contractor_id=99, target_month=None,
        factors=None, not_analog={}, compare_systems=compare_systems,
    )


def test_a_system_with_history_is_not_compared_by_area():
    result = _evaluate([sy.kp(1, D(15000))], _system_history(), compare_systems=False)
    line = result.lines[1]
    assert line.state is LineState.not_by_area
    assert (line.rung, line.rungs, line.contracts, line.range, line.ours, line.group_index) == (
        None, (), (), None, None, None,
    )
    assert (line.kp_total_net, line.selectable, line.bargain) == (D(15000), frozenset(), None)
    assert result.groups == ()
    totals = lines_totals(result, [1])
    bucket = totals.not_comparable[LineState.not_by_area]
    assert (bucket.lines, bucket.amount, totals.comparable_amount) == (1, D(15000), D(0))


def test_a_system_is_compared_by_default():
    result = _evaluate([sy.kp(1, D(15000))], _system_history(), compare_systems=True)
    assert result.lines[1].state is LineState.comparable


@pytest.mark.parametrize(
    ("line", "base", "state"),
    [
        (sy.kp(1, None), D(0), LineState.no_price),
        (sy.kp(1, D(0)), D(0), LineState.no_price),
        (sy.kp(1, D(15000), in_progress=True), D(0), LineState.in_progress),
        (sy.kp(1, D(15000)), None, LineState.unknown_vat_base),
        (sy.kp(1, D(15000), None), D(0), LineState.not_by_area),
    ],
    ids=["no-total", "zero-total", "in-progress", "unknown-vat", "no-variant"],
)
def test_earlier_states_of_a_system_win_over_not_by_area(line, base, state):
    result = _evaluate([line], _system_history(), compare_systems=False, base=base)
    assert result.lines[1].state is state


@pytest.mark.parametrize("area", [None, D(0)])
def test_not_by_area_wins_over_no_area(area):
    result = _evaluate([sy.kp(1, D(15000))], _system_history(), compare_systems=False, area=area)
    assert result.lines[1].state is LineState.not_by_area


@pytest.mark.parametrize("area", [sy.AREA, None])
def test_works_are_compared_without_systems_and_without_area(area):
    history = sy.index([sy.contract(1, cls=2)], [sy.wline(1, sy.V50, D(100))])
    result = _evaluate(
        [sy.kp(1, D(120), is_system=False), sy.kp(2, D(15000))], history,
        compare_systems=False, area=area, work_history=[sy.work_analog(10, 1, sy.V50, D(100))],
    )
    assert result.lines[1].state is LineState.comparable
    assert (result.lines[1].ours, result.lines[1].ours_from_all_classes) == (D(100), False)
    assert result.lines[2].state is LineState.not_by_area


def test_not_by_area_is_declared_between_no_price_and_no_area():
    values = [state.value for state in LineState]
    assert values[values.index("no_price"):values.index("no_area") + 1] == ["no_price", "not_by_area", "no_area"]


def test_the_source_of_a_system_is_not_dropped_by_class_without_a_class():
    result = _evaluate([sy.kp(1, D(15000))], _system_history(), compare_systems=True).lines[1]
    result = dataclasses.replace(result, ours_from_all_classes=False)
    history = _system_history()
    assert pick_source(result, history, tender_class_id=None, tender_contractor_id=99).contract.contract_id == 1
    assert pick_source(result, history, tender_class_id=2, tender_contractor_id=99) is None
