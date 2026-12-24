"""Итоги участника со сравнёнными разделами: каждая строка входит один раз.

Чистый расчёт без базы. История работ: договор 1 — 100 за единицу (январь), договор 2 —
120 (июнь); цель — июль. Вес строки 10, база НДС 0.
"""
from __future__ import annotations

from dataclasses import replace
from decimal import Decimal

from crud.our_price import _totals_view
from money.inflation import YearMonth
from services.our_price import (
    LineState,
    OfferEvaluation,
    lines_totals,
    offer_totals,
    outside_amount,
)
from services.section_compare import SectionFigures, SectionResult
from services.section_volume import PriceResult, VolumeResult
from tests.unit.test_analog_totals import (
    AREA,
    V50,
    contract,
    evaluate,
    sline,
    system,
    two_contract_history,
    work,
)

D = Decimal


def section(
    line_ids: tuple[int, ...], net: str, *, compared: bool = True, over_lowest: str = "0",
    over_freshest: str | None = None, below: str | None = None,
) -> SectionResult:
    figures = SectionFigures(
        kind_id=1, line_ids=line_ids, excluded_ids=(), net_total=D(net), unit_price=D(1),
        volume=VolumeResult("confirmed", (), D(1), D(1), D(1), ()),
        price=PriceResult("ok", (), None),
    )
    return SectionResult(
        figures=figures,
        compared=compared,
        reason=None if compared else "volume_check",
        history=None,
        median_pct=None,
        over_lowest=D(over_lowest) if compared else None,
        over_freshest=None if over_freshest is None else D(over_freshest),
        below=None if below is None else D(below),
    )


def scene(*lines):
    contracts, history_lines = two_contract_history()
    return evaluate(list(lines), contracts=contracts, work_lines=history_lines)


def _everything():
    """1, 2 — сравнённый раздел; 3 — непроверенный раздел; 4 — вынесенная строка без
    варианта; 5 — обычная; 6 — разные единицы. Дополнительная работа 700 строки не имеет."""
    evaluation = scene(
        work(1, "150"), work(2, "150"), work(3, "150"), work(4, "100", key=None),
        work(5, "150"), work(6, "1500"),
    )
    assert evaluation.lines[6].state is LineState.unit_mismatch
    sections = [
        section((1, 2), "3000", over_lowest="400", over_freshest="200"),
        section((3,), "1500", compared=False),
    ]
    # суммы строк 1500+1500+1500+1000+1500+15000 и дополнительная работа
    kp_total = D(22000) + D(700)
    return evaluation, sections, kp_total


def test_every_part_of_the_kp_is_counted_once():
    evaluation, sections, kp_total = _everything()
    totals = offer_totals(evaluation, sections)

    # раздел 3000 и строки 3, 5
    assert totals.comparable_amount == D(6000)
    assert totals.unit_mismatch_amount == D(15000)
    assert totals.not_comparable_total == D(1000)
    # остаток равен дополнительной работе фикстуры
    assert outside_amount(totals, kp_total) == D(700)
    # раздел и по (150 - 100) * 10 у строк 3 и 5
    assert totals.bargain == D(1400)
    # раздел и по (150 - 120) * 10
    assert totals.over_freshest == D(800)
    view = _totals_view(totals, D(0), kp_total)
    assert view["outside_lines"]["net"] == D("700.00")


def test_counters_skip_the_lines_of_compared_sections():
    evaluation, sections, _ = _everything()
    totals = offer_totals(evaluation, sections)

    assert (totals.comparable_lines, totals.freshest_lines, totals.below_lines) == (2, 2, 0)
    assert (totals.compared_sections, totals.compared_section_lines) == (1, 2)
    assert totals.unit_mismatch_lines == 1
    assert totals.not_comparable[LineState.no_variant].lines == 1


def test_a_compared_section_takes_its_lines_out_of_every_basket():
    """Строка раздела не остаётся ни в «разных единицах», ни в «не с чем сравнить»."""
    evaluation = scene(work(1, "100", key=None), work(2, "1500"), work(3, "90"))
    totals = offer_totals(evaluation, [section((1, 2, 3), "16900")])

    assert totals.comparable_amount == D(16900)
    assert (totals.unit_mismatch_lines, totals.unit_mismatch_amount) == (0, D(0))
    assert (totals.not_comparable, totals.not_comparable_total) == ({}, D(0))
    assert (totals.below, totals.below_lines) == (D(0), 0)


def test_without_sections_the_totals_are_the_same_as_before():
    evaluation, sections, _ = _everything()
    plain = offer_totals(evaluation)

    assert offer_totals(evaluation, [sections[1]]) == plain
    assert (plain.compared_sections, plain.compared_section_lines) == (0, 0)


def test_line_and_section_below_the_lowest_add_up():
    # строка: (90 - 100) * 10000 = -100000, раздел — ещё столько же
    evaluation = scene(work(1, "90", weight="10000"), work(2, "150"))
    totals = offer_totals(evaluation, [section((2,), "1500", below="-100000")])

    assert totals.below == D(-200000)
    assert totals.below_lines == 1


def test_over_freshest_is_empty_only_without_it_in_lines_and_sections():
    dated = scene(work(1, "150"))
    assert offer_totals(dated, [section((1,), "1500")]).over_freshest is None
    assert offer_totals(dated, [section((1,), "1500", over_freshest="0")]).over_freshest == D(0)
    both = scene(work(1, "150"), work(2, "150"))
    assert offer_totals(both, [section((2,), "1500")]).over_freshest == D(300)


def test_article_with_only_a_section():
    evaluation = scene(work(1, "90"), work(2, "90"), work(3, "150"))
    sections = [section((1, 2), "1800", below="-100000")]
    totals = lines_totals(evaluation, [1, 2], sections)

    assert (totals.below, totals.below_lines, totals.compared_sections) == (D(-100000), 0, 1)
    assert (totals.comparable_amount, totals.comparable_lines) == (D(1800), 0)
    # раздел чужой статьи в эту не входит
    other = lines_totals(evaluation, [3], sections)
    assert (other.compared_sections, other.below, other.comparable_amount) == (0, D(0), D(1500))


def _system_scene(first: str, second: str, *extra):
    """Одна группа системы из строк 1 и 2 на 100 м²; ставки договоров 100 и 200 за м²,
    самая свежая — 100."""
    contracts = [
        contract(1, area=AREA, period=YearMonth(2026, 6)),
        contract(2, area=AREA, period=YearMonth(2026, 1)),
    ]
    _, work_lines = two_contract_history()
    evaluation = evaluate(
        [system(1, first), system(2, second), *extra],
        contracts=contracts,
        work_lines=work_lines,
        sys_lines=[sline(1, V50, "10000"), sline(2, V50, "20000")],
    )
    assert evaluation.lines[1].group_index == evaluation.lines[2].group_index == 0
    return evaluation


def test_mixed_system_group_gives_the_shares_of_the_remaining_line():
    # группа 20000: выше наименьшей на 10000, у строки 2 три четверти
    evaluation = _system_scene("5000", "15000")
    totals = offer_totals(evaluation, [section((1,), "5000")])

    assert totals.bargain == D(7500)
    assert totals.over_freshest == D(7500)
    assert totals.below == D(0)
    assert totals.comparable_amount == D(5000) + D(15000)
    assert totals.comparable_lines == 1
    # дополнительная работа 300 сверх двух строк
    assert outside_amount(totals, D(20300)) == D(300)


def test_mixed_system_group_below_gives_the_share_of_the_remaining_line():
    # группа 8000 — 80 за м², ниже наименьшей на 2000
    evaluation = _system_scene("2000", "6000")
    totals = offer_totals(evaluation, [section((1,), "2000")])

    assert totals.below == D(-1500)
    assert (totals.bargain, totals.below_lines) == (D(0), 1)


def test_articles_of_a_mixed_group_add_up_to_the_total():
    evaluation = _system_scene("5000", "15000", work(3, "150"))
    sections = [section((1,), "5000", over_lowest="70", over_freshest="30")]
    total = offer_totals(evaluation, sections)
    articles = [lines_totals(evaluation, ids, sections) for ids in ([1, 2], [3])]

    # раздел 70 и 30, доля строки 2 — 7500, работа: (150 - 100) * 10; свежий здесь договор со
    # ставкой 100, поэтому отклонения от свежей и от наименьшей равны
    assert (total.bargain, total.over_freshest) == (D(8070), D(8030))
    assert sum(a.bargain for a in articles) == total.bargain
    assert sum(a.over_freshest for a in articles) == total.over_freshest
    assert sum(a.comparable_amount for a in articles) == total.comparable_amount == D(21500)


def test_group_entirely_inside_a_section_gives_nothing_itself():
    evaluation = _system_scene("5000", "15000")
    totals = offer_totals(evaluation, [section((1, 2), "20000", over_lowest="60")])

    assert (totals.bargain, totals.over_freshest, totals.below) == (D(60), None, D(0))
    assert (totals.comparable_amount, totals.comparable_lines) == (D(20000), 0)


def test_group_outside_sections_is_still_counted_as_a_whole():
    evaluation = _system_scene("5000", "15000", work(3, "150"))
    # искажение долей строк не должно дойти до итога: деньги группы берутся из группы
    perturbed = OfferEvaluation(
        lines={
            pid: line if line.group_index is None else replace(line, bargain=line.bargain + 1)
            for pid, line in evaluation.lines.items()
        },
        groups=evaluation.groups,
    )
    totals = offer_totals(perturbed, [section((3,), "1500")])

    assert totals.bargain == D(10000)
    assert totals.over_freshest == D(10000)
