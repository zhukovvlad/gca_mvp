"""Охват итогов разделами «сумма строк»: что из «не с чем сравнить» лежит в сравнённом разделе.

Чистый расчёт без базы; строки и история — как в `test_section_totals`. Данные вымышленные.
"""
from __future__ import annotations

from dataclasses import replace
from decimal import Decimal
from types import SimpleNamespace

import pytest

from crud.our_price import _section_results
from services.our_price import (
    LineState,
    OfferEvaluation,
    StateBucket,
    covered_by_sections,
    offer_totals,
)
from tests.unit.test_analog_totals import evaluate, system
from tests.unit.test_section_totals import _system_scene, scene, section, work

D = Decimal


def rows(line_ids: tuple[int, ...], *, compared: bool = True):
    """Раздел «сумма строк»: строки не заменяет, сумм выше и ниже истории у него нет."""
    return replace(
        section(line_ids, "1000", compared=compared),
        over_lowest=None, over_freshest=None, below=None, replaces_lines=False,
    )


def _hundred_millions():
    """Десять строк по 10 млн: шесть сравнимы построчно, у четырёх нет аналогов."""
    return scene(
        *(work(i, "100", weight="100000") for i in range(1, 7)),
        *(work(i, "100", weight="100000", key=None) for i in range(7, 11)),
    )


def _of_scene(*results):
    return SimpleNamespace(sections=SimpleNamespace(offers={1: SimpleNamespace(results=results)}))


def test_covered_is_the_not_comparable_part_of_a_compared_section():
    evaluation = _hundred_millions()
    section_ = rows(tuple(range(1, 11)))

    totals = offer_totals(evaluation, _section_results(_of_scene(section_), 1))

    assert (totals.comparable_amount, totals.not_comparable_total) == (D(60_000_000), D(40_000_000))
    assert covered_by_sections(evaluation, [section_]) == StateBucket(4, D(40_000_000))


def test_only_lines_of_the_section_are_covered():
    evaluation = _hundred_millions()

    assert covered_by_sections(evaluation, [rows((1, 7, 8))]) == StateBucket(2, D(20_000_000))


@pytest.mark.parametrize(
    "sections",
    [
        [],
        [rows(tuple(range(1, 11)), compared=False)],
        # раздел, заменяющий строки, убирает их из всех корзин: охватывать нечего
        [section(tuple(range(1, 11)), "1000")],
    ],
    ids=["none", "not-compared", "replaces-lines"],
)
def test_nothing_is_covered_without_a_compared_rows_section(sections):
    assert covered_by_sections(_hundred_millions(), sections) == StateBucket(0, D(0))


def test_unit_mismatch_and_comparable_lines_are_not_covered():
    evaluation = scene(work(1, "150"), work(2, "1500"), work(3, "90", key=None))
    assert evaluation.lines[2].state is LineState.unit_mismatch

    assert covered_by_sections(evaluation, [rows((1, 2, 3))]) == StateBucket(1, D(900))


def test_amount_follows_the_rules_of_the_not_comparable_sum():
    """Строка без базы НДС считается, а её деньги в сумму не идут."""
    plain = scene(work(1, "90", key=None), work(2, "80", key=None))
    evaluation = OfferEvaluation(
        lines=plain.lines | {2: replace(plain.lines[2], state=LineState.unknown_vat_base)},
        groups=plain.groups,
    )

    assert covered_by_sections(evaluation, [rows((1, 2))]) == StateBucket(2, D(900))


def test_a_system_group_is_not_split_by_a_rows_section():
    evaluation = _system_scene("5000", "15000")

    totals = offer_totals(evaluation, _section_results(_of_scene(rows((1,))), 1))

    assert totals == offer_totals(evaluation)
    assert totals.bargain == D(10000)


def test_covered_system_lines_without_analogs_agree_with_the_not_comparable_sum():
    """У системы без аналогов группа есть, а денег в сравнение она не даёт: охват берёт те же
    строки и те же суммы, что и «не с чем сравнить», целиком и частью группы."""
    evaluation = evaluate([system(1, "5000"), system(2, "15000"), system(3, None), work(4, "90")])
    totals = offer_totals(evaluation)
    lines = sum(bucket.lines for bucket in totals.not_comparable.values())
    assert (lines, totals.not_comparable_total) == (4, D(20900))

    assert covered_by_sections(evaluation, [rows((1, 2, 3, 4))]) == StateBucket(4, D(20900))
    assert covered_by_sections(evaluation, [rows((1, 3))]) == StateBucket(2, D(5000))
