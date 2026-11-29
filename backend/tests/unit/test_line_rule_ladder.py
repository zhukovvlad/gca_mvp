"""Лестница «только значения» — правило пользователя панели строки (спека А12 §3, критерии 2-6).

Чистый расчёт без базы, помощники — из `test_nearest_ladder`: параметр 20 («Класс», шкала), параметр 21
(«Марка», шкала), параметр 11 («Прочее»). Строка КП — вариант W6, строки истории — W8, если не сказано иное.
Правило пользователя задаётся подменой сведений семьи: `values_only=True` и своим набором `releasable_ids`.
"""

from __future__ import annotations

import dataclasses

from money.inflation import YearMonth
from services.analog_ladder import (
    FamilyLadderInfo,
    KpWork,
    WorkHistory,
    WorkHistoryLine,
    WorkLadder,
    excluded_trace,
    ladder_for,
)
from tests.unit.test_analog_ladder import CLASS_A, CLASS_B, FAMILY, REQUIRED, W6, W8, contract
from tests.unit.test_nearest_ladder import (
    B25,
    B30,
    B35,
    B40,
    B60,
    CLASS_SCALE,
    CLS,
    CLS_NAME,
    MARK,
    MARK_NAME,
    MARK_SCALE,
    W8M,
    W12M,
    info_of,
    row,
    work,
)

ORDER = (CLS, MARK, REQUIRED)
OTHER_ZONE = "aboveground"
REQUIRED_NAME = "Прочее"
#: Значение «сборного» параметра «Класс» и его форма.
COMPOSITE = 77


def rule_of(info: FamilyLadderInfo, releasable: tuple[int, ...]) -> FamilyLadderInfo:
    """Сведения семьи с правилом пользователя: только значения, свой набор отпускаемых."""
    return dataclasses.replace(info, values_only=True, releasable_ids=frozenset(releasable))


def history(
    lines: list[WorkHistoryLine],
    info: FamilyLadderInfo,
    *,
    classes: dict[int, int] | None = None,
    strict: bool = False,
) -> WorkHistory:
    """`classes` — класс договора по его id (по умолчанию все — класс тендера)."""
    classes = classes or {}
    contracts = {cid: contract(cid, cls=classes.get(cid, CLASS_A)) for cid in sorted({ln.contract_id for ln in lines})}
    return WorkHistory(
        lines,
        {FAMILY: info},
        contracts,
        factors=None,
        zone_required=frozenset({FAMILY}) if strict else frozenset(),
    )


def run(
    kp_work: KpWork,
    lines: list[WorkHistoryLine],
    info: FamilyLadderInfo,
    *,
    classes: dict[int, int] | None = None,
    strict: bool = False,
) -> WorkLadder:
    return ladder_for(
        kp_work,
        history(lines, info, classes=classes, strict=strict),
        tender_class_id=CLASS_A,
        tender_contractor_id=99,
        target_month=YearMonth(2026, 1),
    )


def ids(result: WorkLadder) -> set[int]:
    return {a.position_item_id for a in result.analogs}


def composite_line(pid: int, cid: int, price: str, mark: int = W12M) -> WorkHistoryLine:
    """Строка со сборным значением «Класса»."""
    ln = row(pid, cid, price, COMPOSITE, mark)
    return dataclasses.replace(ln, forms={CLS: COMPOSITE})


class TestRungTwoOnly:
    def test_a_line_with_exact_analogs_goes_to_rung_two_by_the_user_rule(self) -> None:
        # Строка того же варианта в классе тендера: без правила — ступень 1, с правилом — ступень 2,
        # и в пул входит строка другого варианта с другим значением отпускаемого параметра.
        kp_work = work(B25, W12M, variant=W8)
        lines = [
            row(1, 1, "100", B25, W12M, variant=W8),
            row(2, 2, "110", B30, W12M, variant=W6),
        ]
        info = info_of({}, releasable=(CLS,), order=ORDER)

        assert run(kp_work, lines, info).rung_no == 1

        result = run(kp_work, lines, rule_of(info, (CLS,)))

        assert result.rung_no == 2
        assert ids(result) == {1, 2}

    def test_rule_with_the_catalog_parameter_and_one_more_releases_both(self) -> None:
        # Критерий 2 спеки: правило «отпускаемый каталога и ещё один» на строке с точными аналогами — пул
        # ступени 2 по правилу пользователя; строка с другим значением неотпускаемого («Прочее») не в пуле.
        kp_work = work(B25, W12M, variant=W8)
        other_required = dataclasses.replace(
            row(3, 3, "120", B30, W8M, variant=W6), main_values={CLS: B30, MARK: W8M, REQUIRED: 9}
        )
        lines = [
            row(1, 1, "100", B25, W12M, variant=W8),
            row(2, 2, "110", B30, W8M, variant=W6),
            other_required,
        ]
        info = info_of({}, releasable=(CLS,), order=ORDER)

        result = run(kp_work, lines, rule_of(info, (CLS, MARK)))

        assert (result.rung_no, ids(result)) == (2, {1, 2})
        assert result.released == (CLS_NAME, MARK_NAME)

    def test_empty_rule_is_still_rung_two_with_all_main_values(self) -> None:
        kp_work = work(B25, W12M, variant=W8)
        lines = [
            row(1, 1, "100", B25, W12M, variant=W8),
            row(2, 2, "110", B25, W12M, variant=W6),  # другая второстепенная часть, те же главные значения
            row(3, 3, "120", B30, W12M, variant=W6),  # другое значение главного
            row(4, 4, "130", B25, W8M, variant=W6),  # другое значение другого главного
        ]
        info = info_of({}, releasable=(CLS,), order=ORDER)

        result = run(kp_work, lines, rule_of(info, ()))

        assert result.rung_no == 2
        assert result.released == ()
        assert ids(result) == {1, 2}

    def test_empty_rule_works_when_the_catalog_releases_nothing(self) -> None:
        # Без отпускаемого в каталоге обычная лестница ступень 2 не берёт; правило пользователя берёт.
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M), row(2, 2, "110", B25, W12M)]
        info = info_of({}, releasable=(), order=ORDER)

        assert run(kp_work, lines, info).rung_no is None

        result = run(kp_work, lines, rule_of(info, ()))

        assert (result.rung_no, ids(result)) == (2, {1, 2})

    def test_tightening_drops_a_row_that_the_catalog_rule_would_take(self) -> None:
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M), row(2, 2, "110", B30, W12M)]
        info = info_of({}, releasable=(CLS,), order=ORDER)

        assert ids(run(kp_work, lines, info)) == {1, 2}

        result = run(kp_work, lines, rule_of(info, ()))

        assert ids(result) == {1}

    def test_without_the_flag_nothing_changes(self) -> None:
        kp_work = work(B25, W12M, variant=W8)
        lines = [row(1, 1, "100", B25, W12M, variant=W8), row(2, 2, "110", B30, W12M, variant=W6)]
        info = info_of({}, releasable=(CLS,), order=ORDER)

        assert info.values_only is False
        result = run(kp_work, lines, info)
        assert (result.rung_no, ids(result)) == (1, {1})


class TestReleasedMainParameters:
    def test_scale_is_narrowed_and_not_in_released(self) -> None:
        # КП B35, в истории B40 (три договора) и B60: ближайшее — B40; шкала названа в nearest, не в released.
        kp_work = work(B35, W12M)
        lines = [row(i, i, "100", B40, W12M) for i in (1, 2, 3)] + [row(4, 4, "110", B60, W12M)]
        info = rule_of(info_of({CLS: CLASS_SCALE}, releasable=(CLS,), order=ORDER), (CLS,))

        result = run(kp_work, lines, info)

        assert [n.name for n in result.nearest] == [CLS_NAME]
        assert ids(result) == {1, 2, 3}
        assert result.released == ()

    def test_released_non_scale_takes_all_values(self) -> None:
        kp_work = work(B35, W12M)
        lines = [row(1, 1, "100", B40, W12M), row(2, 2, "110", B60, W12M)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        result = run(kp_work, lines, info)

        assert ids(result) == {1, 2}
        assert result.nearest == ()
        assert result.released == (CLS_NAME,)

    def test_composite_value_of_a_released_parameter_requires_the_same_set(self) -> None:
        kp_work = dataclasses.replace(work(COMPOSITE, W12M), forms={CLS: COMPOSITE})
        lines = [composite_line(1, 1, "100"), row(2, 2, "110", B25, W12M)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        result = run(kp_work, lines, info)

        assert ids(result) == {1}


class TestOrder:
    def test_own_zone_before_other(self) -> None:
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M, zone=OTHER_ZONE), row(2, 2, "110", B30, W12M)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        assert ids(run(kp_work, lines, info)) == {2}

    def test_other_zone_when_own_is_empty(self) -> None:
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M, zone=OTHER_ZONE)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        assert ids(run(kp_work, lines, info)) == {1}

    def test_rung_four_only_when_two_is_empty(self) -> None:
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M), row(2, 2, "110", B30, W12M)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        both = run(kp_work, lines, info, classes={2: CLASS_B})
        only_other = run(kp_work, lines, info, classes={1: CLASS_B, 2: CLASS_B})

        assert (both.rung_no, ids(both)) == (2, {1})
        assert (only_other.rung_no, ids(only_other), only_other.other_class) == (4, {1, 2}, True)

    def test_own_zone_on_rung_four_before_other_zone_on_rung_two(self) -> None:
        # Порядок пар: область внешняя, ступень внутренняя — (своя, 2), (своя, 4), (чужая, 2), (чужая, 4).
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M), row(2, 2, "110", B25, W12M, zone=OTHER_ZONE)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        result = run(kp_work, lines, info, classes={1: CLASS_B})

        assert (result.rung_no, result.zone_scope, ids(result)) == (4, "own", {1})

    def test_zone_required_takes_only_own_zone(self) -> None:
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M, zone=OTHER_ZONE)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        assert run(kp_work, lines, info).rung_no == 2
        assert run(kp_work, lines, info, strict=True).rung_no is None

    def test_excluded_line_is_not_in_the_pool(self) -> None:
        kp_work = dataclasses.replace(work(B25, W12M), excluded=frozenset({1}))
        lines = [row(1, 1, "100", B25, W12M), row(2, 2, "110", B30, W12M)]
        info = rule_of(info_of({}, releasable=(CLS,), order=ORDER), (CLS,))

        assert ids(run(kp_work, lines, info)) == {2}

    def test_vat_dropped_follows_rungs_two_and_four_only(self) -> None:
        # Строка без НДС того же варианта: обычная лестница называет её выпавшей на ступени 1, правило
        # пользователя — только на ступени 2, то есть если она подходит по значениям; ступень 1 не обходится.
        kp_work = work(B25, W12M, variant=W8)
        lines = [row(1, 1, "100", B30, W12M, variant=W8, vat=None)]
        info = info_of({}, releasable=(), order=ORDER)

        assert run(kp_work, lines, info).vat_dropped == (1,)
        assert run(kp_work, lines, rule_of(info, (CLS,))).vat_dropped == (1,)
        assert run(kp_work, lines, rule_of(info, ())).vat_dropped == ()

    def test_excluded_trace_walks_rungs_two_and_four_only(self) -> None:
        # Отмеченная строка того же варианта: обычная лестница ставит её в след на ступени 1; правило
        # пользователя ступень 1 не обходит — след по ступени 2, и только если строка подходит по значениям.
        kp_work = dataclasses.replace(work(B25, W12M, variant=W8), excluded=frozenset({1}))
        lines = [row(1, 1, "100", B30, W12M, variant=W8), row(2, 2, "110", B25, W12M, variant=W6)]
        info = info_of({}, releasable=(), order=ORDER)

        def trace(rule: FamilyLadderInfo) -> list[tuple[int, tuple[str, int]]]:
            found = excluded_trace(kp_work, history(lines, rule), tender_class_id=CLASS_A)
            return [(cand.line.position_item_id, step) for cand, step in found]

        assert trace(info) == [(1, ("own", 1))]
        assert trace(rule_of(info, (CLS,))) == [(1, ("own", 2))]
        assert trace(rule_of(info, ())) == []


class TestNoHistoryReason:
    def test_reason_uses_the_values_key_of_the_user_rule(self) -> None:
        # Семья с флажком, у каталога нет отпускаемых: строка с теми же главными значениями есть только в
        # чужой зоне. По правилу пользователя ключ значений участвует в причине — «нет в своей зоне», а не
        # «нет аналога с этими параметрами» (у обычной лестницы ступеней 2 и 4 нет, вариант другой).
        kp_work = work(B25, W12M)
        lines = [row(1, 1, "100", B25, W12M, zone=OTHER_ZONE)]
        info = info_of({}, releasable=(), order=ORDER)

        assert run(kp_work, lines, info, strict=True).no_history_reason == "no_params"

        result = run(kp_work, lines, rule_of(info, ()), strict=True)

        assert (result.rung_no, result.no_history_reason) == (None, "no_zone_match")

    def test_conflict_blocks_only_a_parameter_the_user_requires(self) -> None:
        kp_work = dataclasses.replace(work(B25, W12M), conflicted=frozenset({CLS}))
        lines = [row(1, 1, "100", B30, W12M)]
        info = info_of({}, releasable=(), order=ORDER)

        released = run(kp_work, lines, rule_of(info, (CLS,)))
        required = run(kp_work, lines, rule_of(info, ()))

        assert (released.rung_no, ids(released)) == (2, {1})
        assert (required.rung_no, required.no_history_reason) == (None, "path_conflict")


class TestAllMainReleased:
    ALL = (CLS, MARK, REQUIRED)

    def test_simple_non_scales_release_everything_in_schema_order(self) -> None:
        kp_work = work(B25, W12M)
        other_required = dataclasses.replace(row(3, 3, "120", B40, W8M), main_values={CLS: B40, MARK: W8M, REQUIRED: 9})
        lines = [row(1, 1, "100", B25, W12M), row(2, 2, "110", B30, W8M), other_required]
        info = rule_of(info_of({}, releasable=self.ALL, order=ORDER), self.ALL)

        result = run(kp_work, lines, info)

        assert result.rung_no == 2
        assert ids(result) == {1, 2, 3}
        assert result.released == (CLS_NAME, MARK_NAME, REQUIRED_NAME)

    def test_scale_and_composite_keep_their_constraints(self) -> None:
        kp_work = dataclasses.replace(work(COMPOSITE, W12M), forms={CLS: COMPOSITE})
        lines = [
            composite_line(1, 1, "100", W8M),
            composite_line(2, 2, "110", W8M),
            row(3, 3, "120", B25, W8M),  # простое значение сборного параметра — не берётся
        ]
        info = rule_of(info_of({MARK: MARK_SCALE}, releasable=self.ALL, order=ORDER), self.ALL)

        result = run(kp_work, lines, info)

        assert result.rung_no == 2
        assert ids(result) == {1, 2}
        assert [n.name for n in result.nearest] == [MARK_NAME]
        assert result.released == (CLS_NAME, REQUIRED_NAME)
