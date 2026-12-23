"""Расчёт раздела «Цены работ» над пулом (спека `2026-12-20-work-prices-design.md` §4.2–§4.6, §5, §9).

Пул собирается руками из датаклассов, базы нет. Данные вымышленные.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from fractions import Fraction
from types import SimpleNamespace

import pytest

from crud.common import DomainError
from crud.our_price_inflation import EstimateDating, SeriesData
from money.inflation import YearMonth
from money.vat import quantize_money
from parser.sanitize_text import NormalizationUnavailableError, normalize_job_title_with_lemmatization
from services import work_prices as wp
from services.analog_ladder import WorkHistoryLine
from services.price_basis import HistoryContract
from services.price_votes import contract_votes
from services.suspicious_lines import build_suspicion_index
from services.work_prices import (
    ContextInfo,
    Display,
    FamilyInfo,
    PoolLine,
    RejectedLine,
    Selection,
    VariantInfo,
    VariantMainInfo,
    WorkPricesPool,
    WorkTypeRef,
    context_lines,
    family_card,
    family_contracts,
    family_list,
    resolve_display,
    variant_contexts,
)

D = Decimal
F = Fraction

GEN = 1  # генподряд
FINISH = 2  # отделка


def contract(
    cid: int,
    work_type: int | None = GEN,
    *,
    object_id: int | None = None,
    contractor: int | None = None,
    period: YearMonth | None = YearMonth(2025, 12),
    rate_class: int = 1,
) -> HistoryContract:
    return HistoryContract(
        contract_id=cid,
        estimate_id=cid * 10,
        number=f"Д-{cid}",
        object_title="Объект «Север»",
        year=2025,
        rate_class_id=rate_class,
        rate_class_title="Класс",
        contractor_id=cid if contractor is None else contractor,
        contractor_title=f"Подрядчик {cid if contractor is None else contractor}",
        area=D(1000),
        period=period,
        object_id=cid if object_id is None else object_id,
        work_type_id=work_type,
        work_type_title=None,
    )


def line(
    pid: int,
    cid: int,
    net: str | int,
    *,
    family: int = 1,
    variant: int = 1,
    context: int = 1,
    zone=None,
    main: Mapping[int, int | None] | None = None,
    conflicted: tuple[int, ...] = (),
    title: str = "Кладка стен",
    normalized: str | None = None,
    vat: str = "0",
) -> PoolLine:
    return PoolLine(
        position_item_id=pid,
        contract_id=cid,
        family_id=family,
        variant_id=variant,
        context_id=context,
        unit_id=1,
        chain_id=1,
        zone=zone,
        main_values=dict(main or {}),
        conflicted=frozenset(conflicted),
        title=title,
        normalized_title=normalized,
        section="Раздел 1",
        quantity=D(10),
        unit_symbol="м3",
        nominal_net=F(str(net)),
        vat_base=D(vat),
    )


def family(fid: int = 1, title: str = "Кладка", *, unit: int = 1, category: int | None = 1, archived=False):
    return FamilyInfo(fid, title, unit, category, archived)


def variant(vid: int, fid: int = 1, mains: tuple[VariantMainInfo, ...] = ()) -> VariantInfo:
    return VariantInfo(vid, fid, f"Вариант {vid}", mains)


def build_pool(
    contracts: list[HistoryContract],
    lines: list[PoolLine],
    *,
    rejected: tuple[RejectedLine, ...] = (),
    sql_excluded: Mapping[int, Mapping[str, int]] | None = None,
    families: list[FamilyInfo] | None = None,
    variants: list[VariantInfo] | None = None,
    contexts: list[ContextInfo] | None = None,
    series: Mapping[int, SeriesData] | None = None,
    dating: list[EstimateDating] | None = None,
) -> WorkPricesPool:
    fams = families or [family()]
    vars_ = variants or [variant(v) for v in sorted({ln.variant_id for ln in lines})]
    ctxs = contexts or [
        ContextInfo(c, f"Контекст {c}", next(ln.family_id for ln in lines if ln.context_id == c), 1)
        for c in sorted({ln.context_id for ln in lines})
    ]
    return WorkPricesPool(
        version="тест:1",
        contracts={c.contract_id: c for c in contracts},
        lines=tuple(lines),
        rejected=rejected,
        sql_excluded=sql_excluded or {},
        series=series or {},
        dating={d.estimate_id: d for d in (dating or [])},
        work_types=(WorkTypeRef(GEN, "Генподряд"), WorkTypeRef(FINISH, "Отделка")),
        categories={1: "Работа"},
        rate_classes={1: "Класс"},
        units={1: "м3", 2: "м2"},
        families={f.id: f for f in fams},
        variants={v.id: v for v in vars_},
        contexts={c.id: c for c in ctxs},
        chains={1: ("Раздел 1",)},
    )


def series_2026(coefficient: str = "1.10") -> dict[int, SeriesData]:
    year = SimpleNamespace(coefficient=D(coefficient), source="тест", is_forecast=False, year_updated_at=None)
    return {5: SeriesData(name="Ряд", note=None, updated_at=None, years={2026: year})}


def dating_of(*items: tuple[int, int | None, date | None]) -> list[EstimateDating]:
    """(договор, номер ДС, дата подготовки): смета договора `cid` — `cid * 10`."""
    return [
        EstimateDating(cid * 10, amendment, prepared, date(2025, 12, 1), f"Д-{cid}")
        for cid, amendment, prepared in items
    ]


def three_contract_pool(prices=("100", "200", "400"), vats=("0", "0", "0")) -> WorkPricesPool:
    contracts = [contract(i + 1) for i in range(3)]
    lines = [
        line(i + 1, i + 1, p, vat=v, context=i + 1, variant=1)
        for i, (p, v) in enumerate(zip(prices, vats, strict=True))
    ]
    return build_pool(contracts, lines)


CARD = Selection()


# ---------------------------------------------------------------------------
#  resolve_display
# ---------------------------------------------------------------------------


class TestResolveDisplay:
    def test_series_without_month_uses_current_month(self, monkeypatch) -> None:
        pool = build_pool(
            [contract(1)],
            [line(1, 1, 100)],
            series=series_2026(),
            dating=dating_of((1, None, date(2025, 12, 5))),
        )
        monkeypatch.setattr(wp, "current_period", lambda tz_name=None: YearMonth(2026, 12))

        resolved = resolve_display(pool, [1], Display(series_id=5))

        assert resolved.target_month == YearMonth(2026, 12)
        assert resolved.plan is not None and resolved.plan.target_month == "2026-12"

    def test_single_without_rate_takes_most_frequent_contract_rate(self) -> None:
        pool = build_pool(
            [contract(1), contract(2), contract(3)],
            [line(1, 1, 100, vat="20"), line(2, 2, 100, vat="20"), line(3, 3, 100, vat="22")],
        )
        resolved = resolve_display(pool, [1, 2, 3], Display(vat_mode="single"))

        assert resolved.single_rate == D(20)
        assert resolved.rate_options == (D(20), D(22))

    def test_single_rate_tie_takes_the_larger(self) -> None:
        pool = build_pool([contract(1), contract(2)], [line(1, 1, 100, vat="20"), line(2, 2, 100, vat="22")])
        assert resolve_display(pool, [1, 2], Display(vat_mode="single")).single_rate == D(22)

    def test_explicit_rate_is_kept(self) -> None:
        pool = build_pool([contract(1)], [line(1, 1, 100, vat="20")])
        assert resolve_display(pool, [1], Display(vat_mode="single", single_rate=D(10))).single_rate == D(10)

    def test_month_without_series_is_refused(self) -> None:
        pool = build_pool([contract(1)], [line(1, 1, 100)])
        with pytest.raises(DomainError) as refused:
            resolve_display(pool, [1], Display(target_month=YearMonth(2026, 12)))
        assert refused.value.status_code == 400

    def test_unknown_series_is_404(self) -> None:
        pool = build_pool([contract(1)], [line(1, 1, 100)])
        with pytest.raises(DomainError) as refused:
            resolve_display(pool, [1], Display(series_id=77, target_month=YearMonth(2026, 12)))
        assert refused.value.status_code == 404

    def test_contract_outside_the_set_does_not_break_the_plan(self) -> None:
        # ДС договора 2 без собственной даты: для договора вне набора отказа нет
        pool = build_pool(
            [contract(1), contract(2)],
            [line(1, 1, 100), line(2, 2, 100)],
            series=series_2026(),
            dating=dating_of((1, None, date(2025, 12, 5)), (2, 1, None)),
        )
        shown = Display(series_id=5, target_month=YearMonth(2026, 12))

        resolved = resolve_display(pool, [1], shown)
        assert set(resolved.plan.factor_by_estimate) == {10}

        with pytest.raises(DomainError) as refused:
            resolve_display(pool, [1, 2], shown)
        assert refused.value.status_code == 422
        assert refused.value.code == "amendment_date_missing"
        assert "Д-2" in refused.value.detail

    def test_missing_year_of_a_contract_outside_the_set_is_not_a_refusal(self) -> None:
        # договор 2 относится к 2024 году, которого в ряду нет; у договора 1 период 2025-12 -> нужен 2026
        old = contract(2, period=YearMonth(2024, 6))
        pool = build_pool(
            [contract(1), old],
            [line(1, 1, 100), line(2, 2, 100)],
            series=series_2026(),
            dating=dating_of((1, None, date(2025, 12, 5)), (2, None, date(2024, 6, 5))),
        )
        shown = Display(series_id=5, target_month=YearMonth(2026, 12))

        assert resolve_display(pool, [1], shown).plan is not None
        with pytest.raises(DomainError) as refused:
            resolve_display(pool, [1, 2], shown)
        assert refused.value.code == "missing_inflation_years"

    def test_card_plan_covers_only_the_family_selection(self) -> None:
        # договор 2 с неисправной ДС лежит в другой семье: карточка семьи 1 приведение не теряет
        pool = build_pool(
            [contract(1), contract(2)],
            [line(1, 1, 100), line(2, 2, 100, family=2, variant=2, context=2)],
            families=[family(1), family(2, "Бетон")],
            series=series_2026(),
            dating=dating_of((1, None, date(2025, 12, 5)), (2, 1, None)),
        )
        shown = Display(series_id=5, target_month=YearMonth(2026, 12))

        card = family_card(pool, 1, CARD, shown)
        assert card.types[0].usual is None and card.types[0].low == D("110.00")

        with pytest.raises(DomainError) as refused:
            family_card(pool, 2, CARD, shown)
        assert "Д-2" in refused.value.detail

    def test_list_plan_covers_only_listed_families(self) -> None:
        pool = build_pool(
            [contract(1), contract(2)],
            [line(1, 1, 100), line(2, 2, 100, family=2, variant=2, context=2)],
            families=[family(1), family(2, "Бетон", unit=2)],
            series=series_2026(),
            dating=dating_of((1, None, date(2025, 12, 5)), (2, 1, None)),
        )
        shown = Display(series_id=5, target_month=YearMonth(2026, 12))
        args = dict(category_id=None, work_types=None, q=None, sort="lines", display=shown)

        assert family_list(pool, unit_id=1, **args).families[0].family_id == 1
        with pytest.raises(DomainError):
            family_list(pool, unit_id=None, **args)


# ---------------------------------------------------------------------------
#  Цена: НДС, приведение, отклонения
# ---------------------------------------------------------------------------


def nets_of(prices) -> object:
    return contract_votes((i + 1, F(p)) for i, p in enumerate(prices))


class TestPriceAndDeviation:
    def test_net_usual_equals_the_vote_on_net(self) -> None:
        pool = three_contract_pool()
        card = family_card(pool, 1, CARD, Display())

        votes = nets_of(("100", "200", "400"))
        (block,) = card.types
        assert block.usual == quantize_money(Decimal(votes.usual.numerator) / votes.usual.denominator)
        assert block.usual == D("200.00")
        assert (block.q1, block.q3) == (D("150.00"), D("300.00"))

    def test_single_usual_is_the_net_median_with_the_rate(self) -> None:
        pool = three_contract_pool(vats=("20", "20", "20"))
        card = family_card(pool, 1, CARD, Display(vat_mode="single", single_rate=D(10)))
        assert card.types[0].usual == D("220.00")
        assert card.display.single_rate == D(10)

    def test_own_uses_the_contract_rate_not_a_common_one(self) -> None:
        pool = three_contract_pool(prices=("100", "100", "100"), vats=("0", "20", "10"))
        (block,) = family_card(pool, 1, CARD, Display(vat_mode="own")).types
        # цены с НДС договоров: 100, 120, 110 -> медиана 110
        assert block.usual == D("110.00")
        assert (block.low, block.high) == (D("100.00"), D("120.00"))

    def test_ratio_and_deviation_do_not_depend_on_vat_mode(self) -> None:
        contracts = [contract(i) for i in (1, 2, 3, 4)]
        lines = []
        pid = 0
        for cid, vat in zip((1, 2, 3, 4), ("20", "10", "0", "20"), strict=True):
            for ctx, base in ((1, 100), (2, 50), (3, 80)):
                pid += 1
                lines.append(line(pid, cid, base * cid, vat=vat, context=ctx, variant=ctx))
        pool = build_pool(contracts, lines)

        results = {
            mode: (
                family_card(pool, 1, CARD, Display(vat_mode=mode, single_rate=D(10) if mode == "single" else None)),
                family_contracts(
                    pool, 1, CARD, Display(vat_mode=mode, single_rate=D(10) if mode == "single" else None)
                ),
            )
            for mode in ("net", "own", "single")
        }
        base_cloud = [(p.context_id, p.contract_id, p.ratio) for p in results["net"][0].cloud]
        base_dev = [(r.contract_id, r.deviation, r.shared) for r in results["net"][1].contracts]
        assert any(ratio != 1 for _c, _k, ratio in base_cloud)
        for mode in ("own", "single"):
            card, contracts_tab = results[mode]
            assert [(p.context_id, p.contract_id, p.ratio) for p in card.cloud] == base_cloud
            assert [(r.contract_id, r.deviation, r.shared) for r in contracts_tab.contracts] == base_dev
        # а показанные цены при этом разные
        assert results["own"][0].types[0].usual != results["net"][0].types[0].usual

    def test_list_dots_are_net_and_list_matches_card_in_every_mode(self) -> None:
        # ставки договоров разные: показанные при `own` — 100, 240, 800, нетто — 100, 200, 400
        pool = build_pool(
            [contract(i) for i in (1, 2, 3)],
            [line(i, i, p, vat=v, context=i) for i, p, v in ((1, 100, "0"), (2, 200, "20"), (3, 400, "100"))],
            series=series_2026(),
            dating=dating_of(*((i, None, date(2025, 12, 1)) for i in (1, 2, 3))),
        )
        month = YearMonth(2026, 12)
        for display in (
            Display(),
            Display(vat_mode="own"),
            Display(vat_mode="single", single_rate=D(10)),
            Display(vat_mode="own", series_id=5, target_month=month),
        ):
            (row,) = family_list(
                pool, category_id=None, unit_id=None, work_types=None, q=None, sort="lines", display=display
            ).families
            # полоса списка — по нетто после приведения, от `vat_mode` не зависит (спека §4.2)
            assert row.dots == {GEN: (D("0.5000"), D("1.0000"), D("2.0000"))}, display
            # список и карточка дают одну цену вида (спека §9 п. 5)
            (block,) = family_card(pool, 1, CARD, display).types
            assert row.types[0].usual == block.usual, display

    def test_inflation_factor_is_applied_to_shown_prices_and_ratio_base(self) -> None:
        pool = build_pool(
            [contract(i) for i in (1, 2, 3)],
            [line(i, i, p) for i, p in ((1, 100), (2, 200), (3, 400))],
            series=series_2026(),
            dating=dating_of((1, None, date(2025, 12, 1)), (2, None, date(2025, 12, 1)), (3, None, date(2025, 12, 1))),
        )
        card = family_card(pool, 1, CARD, Display(series_id=5, target_month=YearMonth(2026, 12)))

        assert card.types[0].usual == D("220.00")
        assert card.display.plan is not None
        assert [p.price for p in card.cloud] == [D("110.00"), D("220.00"), D("440.00")]
        # отношение к обычной цене тоже после приведения: 110/220
        assert [p.ratio for p in card.cloud] == [D("0.5000"), D("1.0000"), D("2.0000")]

    def test_low_and_high_are_extreme_lines_below_three_contracts(self) -> None:
        pool = build_pool(
            [contract(1), contract(2)],
            [line(1, 1, 100), line(2, 1, 300, context=2), line(3, 2, 50, context=3), line(4, 2, 200, context=4)],
        )
        (block,) = family_card(pool, 1, CARD, Display()).types
        assert (block.usual, block.q1, block.q3) == (None, None, None)
        assert block.homogeneous is False
        assert (block.low, block.high) == (D("50.00"), D("300.00"))
        assert (block.contracts, block.lines) == (2, 4)


class TestContractRangeAndOutliers:
    def _stats(self, prices):
        contracts = [contract(i + 1) for i in range(len(prices))]
        lines = [line(i + 1, i + 1, p, context=i + 1) for i, p in enumerate(prices)]
        (block,) = family_card(build_pool(contracts, lines), 1, CARD, Display()).variants[0].types
        return block

    def test_range_of_contract_prices_and_outlier_steps(self) -> None:
        block = self._stats([100, 100, 100, 220, 30])
        assert block.usual == D("100.00")
        assert (block.contract_low, block.contract_high) == (D("30.00"), D("220.00"))
        # договор 4 — в 2,2 раза выше (ступень 1), договор 5 — в 3,3 раза ниже (ступень 2)
        assert dict(block.outliers) == {4: (1, True), 5: (2, False)}

    def test_boundaries_are_inclusive_in_both_directions(self) -> None:
        block = self._stats([100, 100, 100, 200, 300, 50, D("100") / 3])
        assert dict(block.outliers) == {4: (1, True), 5: (2, True), 6: (1, False), 7: (2, False)}

    def test_without_usual_there_is_no_range_and_no_rings(self) -> None:
        block = self._stats([100, 500])
        assert block.usual is None
        assert (block.contract_low, block.contract_high) == (None, None)
        assert dict(block.outliers) == {}


class TestOutlierOnThreeSurfaces:
    def _pool(self, prices, vats=None):
        contracts = [contract(i + 1) for i in range(len(prices))]
        vats = vats or ["0"] * len(prices)
        lines = [line(i + 1, i + 1, p, context=i + 1, vat=v) for i, (p, v) in enumerate(zip(prices, vats, strict=True))]
        return build_pool(contracts, lines)

    def _all(self, pool, display=Display()):
        card = family_card(pool, 1, CARD, display)
        row = family_list(
            pool, category_id=None, unit_id=None, work_types=None, q=None, sort="lines", display=display
        ).families[0]
        cloud = {p.contract_id: (p.outlier, p.outlier_above) for p in card.cloud}
        variant = {cid: out for cid, out in card.variants[0].types[0].outliers.items()}
        listed = dict(zip(range(1, 100), row.dot_outliers[GEN], strict=False))
        return cloud, listed, variant

    def test_boundary_comes_from_the_exact_net_not_the_rounded_ratio(self) -> None:
        # медиана 100 000: 199 996 — не дотягивает до 2× (округлённое отношение 2,0000 дало бы кольцо), 299 996 — ступень 1
        pool = self._pool([100000, 100000, 100000, 100000, 199996, 299996, 300000])
        cloud, listed, variant = self._all(pool)
        assert cloud[5] == (0, None) and listed[5] == (0, None) and 5 not in variant
        assert cloud[6] == (1, True) and listed[6] == (1, True) and variant[6] == (1, True)
        assert cloud[7] == (2, True) and listed[7] == (2, True) and variant[7] == (2, True)

    def test_direction_follows_the_net_when_shown_prices_are_equal_or_reversed(self) -> None:
        # договор 4: нетто 40 (в 2,5 раза ниже), но с НДС 400 % показан 200 — выше показанной обычной цены
        pool = self._pool([100, 100, 100, 40], ["0", "0", "0", "400"])
        cloud, listed, variant = self._all(pool, Display(vat_mode="own"))
        assert cloud[4] == (1, False) and listed[4] == (1, False) and variant[4] == (1, False)


# ---------------------------------------------------------------------------
#  Виды договоров
# ---------------------------------------------------------------------------


def two_gen_one_finish_pool() -> WorkPricesPool:
    contracts = [contract(1), contract(2), contract(3, FINISH), contract(4), contract(5), contract(6)]
    lines = [
        # семья 1: два генподряда и одна отделка
        line(1, 1, 100),
        line(2, 1, 150, context=2),
        line(3, 2, 120),
        line(4, 3, 500),
        # семья 2: три договора генподряда
        line(5, 4, 100, family=2, variant=2, context=3),
        line(6, 5, 110, family=2, variant=2, context=3),
        line(7, 6, 130, family=2, variant=2, context=3),
    ]
    return build_pool(contracts, lines, families=[family(1), family(2, "Бетон")])


class TestTypes:
    def test_two_types_have_no_common_median_and_no_usual_below_three(self) -> None:
        card = family_card(two_gen_one_finish_pool(), 1, CARD, Display())

        assert [t.work_type_id for t in card.types] == [GEN, FINISH]
        gen, finish = card.types
        assert (gen.usual, finish.usual) == (None, None)
        assert (gen.low, gen.high) == (D("100.00"), D("150.00"))
        assert (finish.low, finish.high) == (D("500.00"), D("500.00"))
        assert (gen.contracts, finish.contracts) == (2, 1)

    def test_family_without_a_type_of_three_is_not_covered_in_the_summary(self) -> None:
        listing = family_list(
            two_gen_one_finish_pool(),
            category_id=None,
            unit_id=None,
            work_types=None,
            q=None,
            sort="lines",
            display=Display(),
        )
        summary = listing.summary
        assert summary.families_total == 2
        assert summary.families_with_usual == 1
        assert summary.lines_total == 7
        # строки семьи 1 в покрытие не входят; семьи 2 — входят все три
        assert summary.lines_under_usual == 3
        by_family = {row.family_id: row for row in listing.families}
        assert all(t.usual is None for t in by_family[1].types)
        assert by_family[2].types[0].usual == D("110.00")
        assert by_family[1].dots == {} and len(by_family[2].dots[GEN]) == 3

    def test_lines_under_usual_count_only_types_with_usual_in_a_mixed_family(self) -> None:
        # три генподряда (обычная цена есть) и одна отделка (нет): покрыты только 3 строки из 4
        pool = build_pool(
            [contract(1), contract(2), contract(3), contract(4, FINISH)],
            [line(i, i, 100 + i, context=i) for i in (1, 2, 3, 4)],
        )
        summary = family_list(
            pool, category_id=None, unit_id=None, work_types=None, q=None, sort="lines", display=Display()
        ).summary
        assert (summary.families_with_usual, summary.lines_total, summary.lines_under_usual) == (1, 4, 3)

    def test_list_filters_by_type(self) -> None:
        listing = family_list(
            two_gen_one_finish_pool(),
            category_id=None,
            unit_id=None,
            work_types=frozenset({FINISH}),
            q=None,
            sort="lines",
            display=Display(),
        )
        assert [row.family_id for row in listing.families] == [1]
        assert [t.work_type_id for t in listing.families[0].types] == [FINISH]

    def test_dominant_contractor_needs_more_than_half(self) -> None:
        pool = build_pool(
            [contract(1, contractor=9), contract(2, contractor=9), contract(3, contractor=4)],
            [line(1, 1, 100), line(2, 2, 100), line(3, 3, 100)],
        )
        (block,) = family_card(pool, 1, CARD, Display()).types
        assert block.dominant is not None and (block.dominant.contractor_id, block.dominant.contracts) == (9, 2)

        even = build_pool([contract(1, contractor=9), contract(2, contractor=4)], [line(1, 1, 100), line(2, 2, 100)])
        assert family_card(even, 1, CARD, Display()).types[0].dominant is None

    def test_objects_count_distinct_object_ids_not_titles(self) -> None:
        # два договора одного объекта — один объект; два объекта с одним названием — два
        same = build_pool(
            [contract(1, object_id=7, contractor=1), contract(2, object_id=7, contractor=2)],
            [line(1, 1, 100), line(2, 2, 100)],
        )
        assert family_card(same, 1, CARD, Display()).types[0].objects == 1

        twins = build_pool([contract(1, object_id=7), contract(2, object_id=8)], [line(1, 1, 100), line(2, 2, 100)])
        assert twins.contracts[1].object_title == twins.contracts[2].object_title
        assert family_card(twins, 1, CARD, Display()).types[0].objects == 2

    def test_contractors_count_by_contractor_id(self) -> None:
        pool = build_pool(
            [contract(1, contractor=3), contract(2, contractor=3), contract(3, contractor=4)],
            [line(1, 1, 100), line(2, 2, 100), line(3, 3, 100)],
        )
        assert family_card(pool, 1, CARD, Display()).types[0].contractors == 2


# ---------------------------------------------------------------------------
#  Выборка: зона, фасеты, период
# ---------------------------------------------------------------------------


class TestStrictZone:
    def test_no_lines_of_the_zone_means_empty_blocks(self) -> None:
        pool = build_pool(
            [contract(1), contract(2), contract(3)],
            [line(i, i, 100 * i, zone="underground") for i in (1, 2, 3)] + [line(4, 1, 999, context=2, zone=None)],
            rejected=(RejectedLine(90, 1, 1, "lump"),),
        )
        card = family_card(pool, 1, Selection(zone="aboveground"), Display())

        assert card.types == () and card.cloud == () and card.variants == ()
        assert card.display.rate_options == ()
        assert card.excluded.by_reason == {"lump": 1}

        underground = family_card(pool, 1, Selection(zone="underground"), Display())
        assert underground.types[0].lines == 3  # строка без зоны сюда тоже не входит
        assert underground.types[0].high == D("300.00")

    def test_contexts_and_lines_are_empty_too(self) -> None:
        pool = build_pool([contract(1)], [line(1, 1, 100, zone="underground")])
        sel = Selection(zone="aboveground")
        assert variant_contexts(pool, 1, 1, sel, Display()) == []
        assert context_lines(pool, 1, 1, sel, Display()) == []
        assert family_contracts(pool, 1, sel, Display()).contracts == ()


NAME = 10


def facet_pool() -> WorkPricesPool:
    mains = (VariantMainInfo(NAME, "Толщина", 100, "200 мм"),)
    return build_pool(
        [contract(i) for i in range(1, 7)],
        [
            line(1, 1, 100, main={NAME: 100, 11: 200}),
            line(2, 2, 110, main={NAME: 101, 11: 200}, context=2),
            line(3, 3, 120, main={NAME: None, 11: 201}, context=3),
            line(4, 4, 130, main={NAME: 100, 11: 201}, context=4, conflicted=(NAME,)),
            line(5, 5, 140, main={NAME: 101, 11: 201}, context=5),
            line(6, 6, 150, main={}, context=6),  # схема не та: значений нет
        ],
        variants=[
            VariantInfo(
                1,
                1,
                "В1",
                mains
                + (
                    VariantMainInfo(NAME, "Толщина", 101, "250 мм"),
                    VariantMainInfo(11, "Марка", 200, "М200"),
                    VariantMainInfo(11, "Марка", 201, "М250"),
                ),
            )
        ],
    )


def facet_keys(card) -> dict[int, dict[str, int]]:
    return {f.parameter_id: {v.key: v.lines for v in f.values} for f in card.filters.facets}


class TestFacets:
    def test_values_none_and_conflict_are_separate(self) -> None:
        card = family_card(facet_pool(), 1, CARD, Display())
        assert facet_keys(card)[NAME] == {"100": 1, "101": 2, "none": 2, "conflict": 1}

    def test_none_does_not_match_a_concrete_value(self) -> None:
        pool = facet_pool()
        only_none = family_card(pool, 1, Selection(values={NAME: frozenset({None})}), Display())
        assert only_none.types[0].lines == 2  # «не уточнено» и строка без значений; конфликт не входит
        only_100 = family_card(pool, 1, Selection(values={NAME: frozenset({100})}), Display())
        assert only_100.types[0].lines == 1  # конфликтная строка со значением 100 — не совпадение

    def test_conflict_matches_no_selected_value(self) -> None:
        card = family_card(facet_pool(), 1, Selection(values={NAME: frozenset({100, 101, None})}), Display())
        assert card.types[0].lines == 5
        # точка конфликтной строки остаётся в облаке, но вне фильтра (гаснет)
        assert {p.context_id: p.in_filter for p in card.cloud}[4] is False
        assert all(p.in_filter for p in card.cloud if p.context_id != 4)

    def _inflation_facet_pool(self, *, removed_year: int):
        # договоры 1-3 со значением 100 (из них обычная цена), договор 4 со значением 101: фасет 100 убирает его целиком
        removed_period = YearMonth(removed_year, 12)
        pool = build_pool(
            [contract(1), contract(2), contract(3), contract(4, period=removed_period)],
            [
                line(1, 1, 100, main={NAME: 100}),
                line(2, 2, 200, main={NAME: 100}, context=2),
                line(3, 3, 400, main={NAME: 100}, context=3),
                line(4, 4, 300, main={NAME: 101}, context=4),
            ],
            series=series_2026(),
            dating=dating_of(
                (1, None, date(2025, 12, 1)),
                (2, None, date(2025, 12, 1)),
                (3, None, date(2025, 12, 1)),
                (4, None, date(removed_year, 12, 1)),
            ),
        )
        return pool, Selection(values={NAME: frozenset({100})}), Display(series_id=5, target_month=YearMonth(2026, 12))

    def test_inflation_with_a_facet_removing_a_whole_contract_keeps_its_dim_point_priced(self) -> None:
        pool, selection, display = self._inflation_facet_pool(removed_year=2025)
        card = family_card(pool, 1, selection, display)
        points = {p.contract_id: p for p in card.cloud}
        assert points[4].in_filter is False
        assert points[4].price == D("330.00")  # 300 x 1,10
        assert card.types[0].contracts == 3

    def test_inflation_with_a_facet_and_an_unplannable_removed_contract_drops_only_its_dim_point(self) -> None:
        pool, selection, display = self._inflation_facet_pool(removed_year=2024)
        card = family_card(pool, 1, selection, display)
        assert {p.contract_id for p in card.cloud} == {1, 2, 3}
        # плита та же, что без облака: фасет, которого нет, даёт те же три договора
        plain = family_card(pool, 1, Selection(values={NAME: frozenset({100})}), display)
        assert card.types == plain.types and card.types[0].usual == D("220.00")

    def test_one_unplannable_removed_contract_does_not_hide_the_other_removed_ones(self) -> None:
        # A (договоры 1-3) в фасете; B (4) вне фасета, год ИПЦ есть; C (5) вне фасета, года ИПЦ нет
        pool = build_pool(
            [*(contract(i) for i in (1, 2, 3, 4)), contract(5, period=YearMonth(2024, 12))],
            [
                line(1, 1, 100, main={NAME: 100}),
                line(2, 2, 200, main={NAME: 100}, context=2),
                line(3, 3, 400, main={NAME: 100}, context=3),
                line(4, 4, 300, main={NAME: 101}, context=4),
                line(5, 5, 300, main={NAME: 101}, context=5),
            ],
            series=series_2026(),
            dating=dating_of(*((i, None, date(2025, 12, 1)) for i in (1, 2, 3, 4)), (5, None, date(2024, 12, 1))),
        )
        card = family_card(
            pool, 1, Selection(values={NAME: frozenset({100})}), Display(series_id=5, target_month=YearMonth(2026, 12))
        )
        assert {p.contract_id for p in card.cloud} == {1, 2, 3, 4}
        assert {p.contract_id: p.price for p in card.cloud}[4] == D("330.00")

    def test_inside_a_parameter_or_between_parameters_and(self) -> None:
        pool = facet_pool()
        either = family_card(pool, 1, Selection(values={NAME: frozenset({100, 101})}), Display())
        assert either.types[0].lines == 3  # 100 (1), 101 (2); конфликт отпадает

        both = family_card(pool, 1, Selection(values={NAME: frozenset({100, 101}), 11: frozenset({201})}), Display())
        assert both.types[0].lines == 1  # только строка 5: 101 и М250

    def test_facet_counts_ignore_the_parameter_own_filter(self) -> None:
        card = family_card(facet_pool(), 1, Selection(values={NAME: frozenset({100})}), Display())
        keys = facet_keys(card)
        assert keys[NAME] == {"100": 1, "101": 2, "none": 2, "conflict": 1}  # свой выбор счёт не сужает
        assert keys[11] == {"200": 1}  # чужой параметр выбор сужает


class TestOtherFilters:
    def test_period_and_rate_class_and_type(self) -> None:
        pool = build_pool(
            [
                contract(1, period=YearMonth(2024, 1)),
                contract(2, period=YearMonth(2025, 6)),
                contract(3, period=None),
                contract(4, rate_class=2),
                contract(5, FINISH),
            ],
            [line(i, i, 100 + i, context=i) for i in range(1, 6)],
        )

        def lines_of(sel: Selection) -> int:
            return sum(t.lines for t in family_card(pool, 1, sel, Display()).types)

        assert lines_of(Selection(period_from=YearMonth(2025, 1))) == 3  # договор без периода не входит
        assert lines_of(Selection(period_to=YearMonth(2024, 12))) == 1
        assert lines_of(Selection(rate_class_id=2)) == 1
        assert lines_of(Selection(work_types=frozenset({FINISH}))) == 1
        assert lines_of(Selection(work_types=frozenset({GEN, None}))) == 4

    def test_card_filter_counts_ignore_their_own_filter(self) -> None:
        pool = build_pool(
            [contract(1), contract(2), contract(3, FINISH, rate_class=2), contract(4, None)],
            [
                line(1, 1, 100, zone="underground"),
                line(2, 2, 110, context=2, zone="aboveground"),
                line(3, 3, 120, context=3, zone="aboveground"),
                line(4, 4, 130, context=4, zone="aboveground"),
            ],
        )
        filters = family_card(pool, 1, Selection(work_types=frozenset({FINISH}), zone="aboveground"), Display()).filters
        # выбор вида не сужает счёт видов; зона — сужает
        assert [(o.key, o.count) for o in filters.work_types] == [(GEN, 1), (FINISH, 1), (None, 1)]
        # выбор зоны не сужает счёт зон; вид — сужает
        assert [(o.key, o.count) for o in filters.zones] == [("aboveground", 1)]
        assert [(o.key, o.count) for o in filters.rate_classes] == [(2, 1)]


class TestListSort:
    def test_spread_sorts_by_largest_q3_over_q1_and_families_without_usual_go_last(self) -> None:
        contracts = [contract(i) for i in range(1, 9)]
        lines = [
            # семья 1: 100, 200, 400 -> Q1 150, Q3 300, разброс 2
            *(line(i, i, p, family=1, variant=1, context=i) for i, p in ((1, 100), (2, 200), (3, 400))),
            # семья 2: два договора, строк больше всех — по `lines` она первая
            *(line(10 + k, 4 + k % 2, 100 + k, family=2, variant=2, context=10 + k) for k in range(5)),
            # семья 3: 100, 110, 120 -> разброс 115/105
            *(line(20 + i, 6 + i, p, family=3, variant=3, context=20 + i) for i, p in ((0, 100), (1, 110), (2, 120))),
        ]
        pool = build_pool(contracts, lines, families=[family(1), family(2, "Бетон"), family(3, "Штукатурка")])
        args = dict(category_id=None, unit_id=None, work_types=None, q=None, display=Display())

        by_spread = family_list(pool, sort="spread", **args).families
        assert [row.family_id for row in by_spread] == [1, 3, 2]
        assert (by_spread[0].spread, by_spread[2].spread) == (D("2.0000"), None)
        assert [row.family_id for row in family_list(pool, sort="lines", **args).families][0] == 2


def _sort_pool() -> WorkPricesPool:
    contracts = [
        *(contract(i, period=YearMonth(2025, i)) for i in (1, 2, 3)),
        *(contract(i, period=None) for i in (4, 5)),
        *(contract(i, period=YearMonth(2025, 3)) for i in (6, 7, 8)),
    ]
    lines = [
        # семья 1 («бетон», со строчной): 3 договора, 3 строки, обычная цена 200, разброс 2
        *(line(i, i, p, family=1, variant=1, context=i) for i, p in ((1, 100), (2, 200), (3, 400))),
        # семья 2 («Арматура»): два договора, пять строк — обычной цены, разброса и периода нет
        *(line(10 + k, 4 + k % 2, 100 + k, family=2, variant=2, context=10 + k) for k in range(5)),
        # семья 3 («Штукатурка»): 3 договора, 4 строки, цены близки, период в один месяц
        *(line(20 + i, 6 + i, p, family=3, variant=3, context=20 + i) for i, p in ((0, 100), (1, 110), (2, 120))),
        line(30, 6, 105, family=3, variant=3, context=30),
    ]
    return build_pool(contracts, lines, families=[family(1, "бетон"), family(2, "Арматура"), family(3, "Штукатурка")])


class TestListSortColumns:
    @pytest.mark.parametrize(
        ("sort", "asc", "desc"),
        [
            ("title", [2, 1, 3], [3, 1, 2]),
            ("contracts", [2, 3, 1], [3, 1, 2]),
            ("lines", [1, 3, 2], [2, 3, 1]),
            ("usual", [3, 1, 2], [1, 3, 2]),
            ("spread", [3, 1, 2], [1, 3, 2]),
            ("period", [1, 3, 2], [3, 1, 2]),
        ],
    )
    def test_each_key_both_ways_and_empty_values_always_last(self, sort, asc, desc) -> None:
        pool = _sort_pool()
        args = dict(category_id=None, unit_id=None, work_types=None, q=None, display=Display())
        assert [r.family_id for r in family_list(pool, sort=sort, sort_dir="asc", **args).families] == asc
        assert [r.family_id for r in family_list(pool, sort=sort, sort_dir="desc", **args).families] == desc

    def test_sort_without_direction_is_descending_as_before(self) -> None:
        pool = _sort_pool()
        args = dict(category_id=None, unit_id=None, work_types=None, q=None, display=Display())
        assert [r.family_id for r in family_list(pool, sort="spread", **args).families] == [1, 3, 2]
        assert [r.family_id for r in family_list(pool, sort="lines", **args).families] == [2, 3, 1]

    def test_usual_of_a_multi_type_family_is_the_first_shown_type_with_one(self) -> None:
        # семья 1: у генподряда договоров меньше трёх (цены нет), у отделки обычная цена есть — берётся она
        contracts = [contract(1, GEN), contract(2, GEN), *(contract(i, FINISH) for i in (3, 4, 5))]
        lines = [
            *(line(i, i, 1000, family=1, variant=1, context=i) for i in (1, 2)),
            *(line(i, i, p, family=1, variant=1, context=i) for i, p in ((3, 50), (4, 60), (5, 70))),
            *(line(10 + i, 5 + i, p, family=2, variant=2, context=10 + i) for i, p in ((1, 80), (2, 90), (3, 100))),
        ]
        pool = build_pool(
            [*contracts, *(contract(i, GEN) for i in (6, 7, 8))],
            lines,
            families=[family(1, "Раз"), family(2, "Два")],
        )
        args = dict(category_id=None, unit_id=None, work_types=None, q=None, display=Display())
        rows = family_list(pool, sort="usual", sort_dir="asc", **args).families
        assert [r.family_id for r in rows] == [1, 2]
        assert [next(t.usual for t in r.types if t.usual is not None) for r in rows] == [D(60), D(90)]


# ---------------------------------------------------------------------------
#  Поиск
# ---------------------------------------------------------------------------


def search_pool() -> WorkPricesPool:
    return build_pool(
        [contract(1), contract(2), contract(3)],
        [
            line(1, 1, 100, family=1, variant=1, context=1, title="Устройство кладки наружных стен"),
            line(2, 2, 110, family=1, variant=1, context=2, title="Монтаж перемычек"),
            line(3, 3, 120, family=2, variant=2, context=3, title="Устройство стяжки"),
        ],
        families=[family(1, "Кладка"), family(2, "Бетонирование стен")],
    )


def listing(pool, q) -> dict[int, object]:
    result = family_list(pool, category_id=None, unit_id=None, work_types=None, q=q, sort="lines", display=Display())
    return {row.family_id: row.match for row in result.families}


class TestSearch:
    def test_family_title_match_is_kind_family(self) -> None:
        matches = listing(search_pool(), ("БЕТОНИР",))  # регистр не важен
        assert list(matches) == [2]
        assert (matches[2].kind, matches[2].title) == ("family", "Бетонирование стен")

    def test_line_match_is_kind_line_with_the_line_title(self) -> None:
        matches = listing(search_pool(), ("кладки", "наружных"))
        assert list(matches) == [1]
        assert (matches[1].kind, matches[1].title) == ("line", "Устройство кладки наружных стен")

    def test_line_wins_when_both_match_and_first_by_position_id_is_named(self) -> None:
        pool = build_pool(
            [contract(1), contract(2)],
            [
                line(7, 1, 100, title="Кладка перегородок", context=1),
                line(3, 2, 100, title="Кладка колонн", context=2),
            ],
            families=[family(1, "Кладка")],
        )
        match = listing(pool, ("кладк",))[1]
        assert (match.kind, match.title) == ("line", "Кладка колонн")

    def test_all_words_must_match(self) -> None:
        assert listing(search_pool(), ("кладки", "стяжки")) == {}

    def test_normalized_title_is_matched_by_lemma_or_not_at_all(self) -> None:
        pool = build_pool(
            [contract(1)], [line(1, 1, 100, title="Работы по укладке", normalized="кладка")], families=[family(1, "Х")]
        )
        # слова «кладка» в наименовании нет; находится только через лемму в нормализованном тексте
        try:
            normalize_job_title_with_lemmatization("кладка")
        except NormalizationUnavailableError:
            assert listing(pool, ("кладка",)) == {}  # лемматизатора нет — ищем только по тексту
        else:
            found = listing(pool, ("кладка",))
            assert list(found) == [1] and found[1].kind == "line"

    def test_card_with_q_keeps_only_contexts_with_a_matched_line(self) -> None:
        pool = search_pool()
        card = family_card(pool, 1, Selection(q=("перемычек",)), Display())
        assert [p.context_id for p in card.cloud] == [2]
        assert card.types[0].lines == 1
        # совпадение по названию семьи без совпавшей строки в выборку не пускает ничего:
        # поэтому список передаёт `q` в карточку только при `match.kind == "line"`
        assert family_card(pool, 1, Selection(q=("кладка",)), Display()).types == ()
        assert family_card(pool, 2, Selection(q=("бетонирование",)), Display()).types == ()

    def test_card_with_q_takes_every_line_of_a_matched_context(self) -> None:
        # в контексте 1 совпала только строка 1; строка 2 того же контекста входит тоже (спека §4.6)
        pool = build_pool(
            [contract(1), contract(2), contract(3)],
            [
                line(1, 1, 100, context=1, title="Монтаж перемычек"),
                line(2, 2, 300, context=1, title="Установка балок"),
                line(3, 3, 50, context=2, title="Кладка стен"),
            ],
        )
        sel = Selection(q=("перемычек",))
        (block,) = family_card(pool, 1, sel, Display()).types
        assert (block.lines, block.contracts, block.high) == (2, 2, D("300.00"))
        assert [r.position_item_id for r in context_lines(pool, 1, 1, sel, Display())] == [1, 2]


# ---------------------------------------------------------------------------
#  «Договоры»
# ---------------------------------------------------------------------------


def contracts_pool() -> WorkPricesPool:
    contracts = [contract(1), contract(2), contract(3), contract(4, FINISH)]
    spec = [
        (1, 1, 100),
        (1, 2, 100),
        (1, 3, 100),
        (2, 1, 100),
        (2, 2, 100),
        (2, 3, 100),
        (3, 1, 200),
        (3, 3, 200),
        (4, 1, 9999),
    ]
    lines = [line(i + 1, cid, price, variant=var, context=var) for i, (cid, var, price) in enumerate(spec)]
    return build_pool(contracts, lines)


class TestContractsTab:
    def test_deviation_is_median_ratio_minus_one_against_same_type_only(self) -> None:
        result = family_contracts(contracts_pool(), 1, CARD, Display())

        by_id = {r.contract_id: r for r in (*result.contracts, *result.early)}
        # договор 1: V1 100/median(100,200)=2/3, V2 100/100=1, V3 2/3 -> median 2/3 -> -1/3
        assert (by_id[1].shared, by_id[1].deviation) == (3, D("-0.3333"))
        assert (by_id[2].shared, by_id[2].deviation) == (3, D("-0.3333"))
        assert [r.contract_id for r in result.contracts] == [1, 2]

    def test_two_shared_variants_go_to_early_with_deviation(self) -> None:
        result = family_contracts(contracts_pool(), 1, CARD, Display())
        early = {r.contract_id: r for r in result.early}
        assert (early[3].shared, early[3].deviation) == (2, D("1.0000"))

    def test_contract_of_another_type_alone_has_no_deviation(self) -> None:
        result = family_contracts(contracts_pool(), 1, CARD, Display())
        finish = next(r for r in result.early if r.contract_id == 4)
        assert (finish.shared, finish.deviation) == (0, None)


# ---------------------------------------------------------------------------
#  Не вошедшие строки; ошибка цены
# ---------------------------------------------------------------------------


class TestExcluded:
    def test_card_excluded_is_rejected_plus_sql_without_card_filters(self) -> None:
        pool = build_pool(
            [contract(1), contract(2, period=YearMonth(2020, 1))],
            [line(1, 1, 100), line(2, 2, 100, context=2), line(3, 1, 50, family=2, variant=2, context=3)],
            families=[family(1), family(2, "Бетон")],
            rejected=(
                RejectedLine(10, 1, 1, "price_error"),
                RejectedLine(11, 1, 1, "lump"),
                RejectedLine(12, 2, 1, "lump"),
                RejectedLine(13, 1, 2, "below_min"),
            ),
            sql_excluded={1: {"archived": 3, "chapter": 0}, 2: {"no_price": 5}},
        )
        # фильтр по периоду выкидывает договор 2 из цен, но не из потерь
        card = family_card(pool, 1, Selection(period_from=YearMonth(2025, 1)), Display())

        assert card.excluded.by_reason == {"price_error": 1, "lump": 2, "archived": 3}
        assert card.excluded.total == 6

    def test_rejected_line_is_in_no_number_of_the_section(self) -> None:
        # строка 99 с корректной ценой отвергнута как price_error: в пуле её цены нет вовсе,
        # а её семья без принятых строк даёт пустые блоки и только счётчик потерь
        pool = build_pool(
            [contract(1), contract(2)],
            [line(1, 1, 100, family=1), line(2, 2, 100, family=1, context=2)],
            families=[family(1), family(2, "Бетон")],
            rejected=(RejectedLine(99, 1, 2, "price_error"),),
        )
        only_rejected = family_card(pool, 2, CARD, Display())
        assert only_rejected.types == () and only_rejected.cloud == () and only_rejected.variants == ()
        assert only_rejected.excluded.by_reason == {"price_error": 1}

        ordinary = family_card(pool, 1, CARD, Display())
        assert ordinary.types[0].lines == 2
        assert ordinary.excluded.total == 0
        # ни в раскрытии контекста, ни в «Договорах», ни в списке строки 99 нет
        shown_ids = {r.position_item_id for r in context_lines(pool, 1, 1, CARD, Display())}
        assert 99 not in shown_ids
        assert family_contracts(pool, 2, CARD, Display()).contracts == ()
        listing_rows = family_list(
            pool, category_id=None, unit_id=None, work_types=None, q=None, sort="lines", display=Display()
        )
        assert [row.family_id for row in listing_rows.families] == [1]
        assert listing_rows.summary.lines_total == 2


# ---------------------------------------------------------------------------
#  Раскрытия, облако, ошибки адресов
# ---------------------------------------------------------------------------


class TestExpansions:
    def pool(self) -> WorkPricesPool:
        return build_pool(
            [contract(1), contract(2), contract(3), contract(4)],
            [
                line(1, 1, 100, context=1),
                line(2, 1, 300, context=1),
                line(3, 2, 200, context=1),
                line(4, 3, 400, context=1),
                line(5, 4, 100, context=2, variant=2),
            ],
        )

    def test_contexts_carry_contract_price_lines_and_ratio(self) -> None:
        (ctx,) = variant_contexts(self.pool(), 1, 1, CARD, Display())
        assert ctx.context_id == 1
        prices = {c.contract_id: (c.price, c.lines, c.ratio) for c in ctx.contracts}
        # цены договоров: 200 (строки 100 и 300), 200, 400, 100 (другой вариант); обычная — 200
        assert prices == {
            1: (D("200.00"), 2, D("1.0000")),
            2: (D("200.00"), 1, D("1.0000")),
            3: (D("400.00"), 1, D("2.0000")),
        }
        assert [c.price for c in ctx.contracts] == sorted(c.price for c in ctx.contracts)

    def test_lines_are_sorted_from_cheap_to_expensive(self) -> None:
        rows = context_lines(self.pool(), 1, 1, CARD, Display())
        assert [r.price for r in rows] == [D("100.00"), D("200.00"), D("300.00"), D("400.00")]
        assert rows[0].unit_symbol == "м3" and rows[0].quantity == D(10)

    def test_unknown_family_variant_and_context(self) -> None:
        pool = self.pool()
        with pytest.raises(DomainError) as no_family:
            family_card(pool, 404, CARD, Display())
        assert (no_family.value.status_code, no_family.value.code) == (404, "family_not_found")
        for call in (
            lambda: variant_contexts(pool, 1, 77, CARD, Display()),
            lambda: context_lines(pool, 1, 77, CARD, Display()),
        ):
            with pytest.raises(DomainError) as missing:
                call()
            assert missing.value.code == "not_in_pool"
            assert missing.value.context == {"pool_version": "тест:1"}

    def test_family_without_lines_is_an_empty_card(self) -> None:
        pool = build_pool([contract(1)], [line(1, 1, 100)], families=[family(1), family(2, "Пустая")])
        card = family_card(pool, 2, CARD, Display())
        assert card.types == () and card.cloud == ()

    def test_variant_rows_group_unspecified_and_single_contract(self) -> None:
        pool = build_pool(
            [contract(1), contract(2)],
            [line(1, 1, 100), line(2, 1, 100, variant=2, context=2), line(3, 2, 100, variant=2, context=2)],
            variants=[
                variant(1, mains=(VariantMainInfo(NAME, "Толщина", None, None),)),
                variant(2, mains=(VariantMainInfo(NAME, "Толщина", 5, "5"),)),
            ],
        )
        rows = {r.variant_id: r for r in family_card(pool, 1, CARD, Display()).variants}
        assert (rows[1].single_contract, rows[1].unspecified) == (True, True)
        assert (rows[2].single_contract, rows[2].unspecified) == (False, False)


# ---------------------------------------------------------------------------
#  Сверка с индексом «Подозрительных строк»
# ---------------------------------------------------------------------------


def history_line(pid: int, cid: int, price: str) -> WorkHistoryLine:
    return WorkHistoryLine(
        position_item_id=pid,
        contract_id=cid,
        family_id=1,
        chain_id=1,
        zone=None,
        chain_titles=frozenset(),
        variant_id=1,
        schema_id=None,
        main_values={},
        unit_price=D(price),
        weight=None,
        vat_base=D(0),
        unit_id=1,
    )


class TestAgainstSuspicionIndex:
    def test_usual_contracts_and_homogeneous_are_the_same(self) -> None:
        spec = {
            GEN: {1: ["100", "120"], 2: ["110"], 3: ["140"], 4: ["130", "150"]},  # однородный
            FINISH: {5: ["100"], 6: ["300"], 7: ["900"], 8: ["950", "1000"]},  # разброс больше вдвое
        }
        contracts, lines, history = [], [], []
        pid = 0
        for work_type, per_contract in spec.items():
            for cid, prices in per_contract.items():
                contracts.append(contract(cid, work_type))
                for price in prices:
                    pid += 1
                    lines.append(line(pid, cid, price, context=pid))
                    history.append(history_line(pid, cid, price))
        pool = build_pool(contracts, lines)

        index = build_suspicion_index(history, [], work_type_of={c.contract_id: c.work_type_id for c in contracts})
        card = family_card(pool, 1, CARD, Display())

        assert len(card.types) == 2
        for block in card.types:
            group = index.groups[(1, 1, block.work_type_id)]
            assert block.usual == quantize_money(group.usual)
            assert block.contracts == len(group.contracts)
            assert block.homogeneous == group.homogeneous
        homogeneous = {b.work_type_id: b.homogeneous for b in card.types}
        assert homogeneous == {GEN: True, FINISH: False}


# ---------------------------------------------------------------------------
#  Доработка по ревью: единицы, нетто для однородности, название семьи, вид без номера
# ---------------------------------------------------------------------------


def _list(pool, **kw):
    args = dict(category_id=None, unit_id=None, work_types=None, q=None, sort="lines", display=Display())
    args.update(kw)
    return family_list(pool, **args)


class TestReviewFixes:
    def test_main_units_are_the_fixed_set_by_symbol(self) -> None:
        pool = build_pool(
            [contract(1), contract(2), contract(3)],
            [
                line(1, 1, 100),
                line(2, 2, 100, family=2, variant=2, context=2),
                line(3, 3, 100, family=3, variant=3, context=3),
            ],
            families=[family(1, "А", unit=1), family(2, "Б", unit=3), family(3, "В", unit=2)],
        )
        pool = WorkPricesPool(**{**pool.__dict__, "units": {1: "м³", 2: "м²", 3: "кг"}})

        units = _list(pool).units
        assert [u.title for u in units] == ["м²", "м³", "шт", "м", "т", "Другие"]
        assert {u.title: u.families for u in units} == {"м²": 1, "м³": 1, "шт": 0, "м": 0, "т": 0, "Другие": 1}
        assert [r.family_id for r in _list(pool, unit_id="other").families] == [2]
        assert [r.family_id for r in _list(pool, unit_id=2).families] == [3]

    def test_homogeneity_and_spread_follow_net_under_own_rates(self) -> None:
        # нетто 100, 150, 200 -> q3/q1 = 1.6, однородно; с НДС 0/20/40 цены 100, 180, 280 -> 1.87..., а с 0/40/60 разброс
        # показанных цен перешёл бы порог 2, хотя нетто тот же
        contracts = [contract(i) for i in (1, 2, 3)]
        lines = [line(1, 1, 100, vat="0"), line(2, 2, 100, vat="100", context=2), line(3, 3, 100, vat="300", context=3)]
        pool = build_pool(contracts, lines)

        net = _list(pool)
        own = _list(pool, display=Display(vat_mode="own"))
        assert own.families[0].types[0].usual != net.families[0].types[0].usual
        assert own.families[0].types[0].homogeneous is net.families[0].types[0].homogeneous is True
        assert own.families[0].spread == net.families[0].spread == D("1.0000")
        card = family_card(pool, 1, CARD, Display(vat_mode="own"))
        assert card.types[0].homogeneous is True

    def test_homogeneous_by_net_when_shown_prices_are_wide_under_own(self) -> None:
        # нетто 100 у трёх договоров; ставки 0/100/400 % -> показанные 100, 200, 500: q3 > 2*q1, а по нетто разброса нет
        contracts = [contract(i) for i in (1, 2, 3)]
        lines = [line(1, 1, 100, vat="0"), line(2, 2, 100, vat="100", context=2), line(3, 3, 100, vat="400", context=3)]
        pool = build_pool(contracts, lines)

        own = Display(vat_mode="own")
        card = family_card(pool, 1, CARD, own)
        assert card.types[0].usual is not None
        assert card.types[0].q3 > 2 * card.types[0].q1
        assert card.types[0].homogeneous is True
        listed = _list(pool, display=own)
        assert listed.families[0].types[0].homogeneous is True
        assert listed.summary.families_with_usual == 1

    def test_sort_by_spread_is_the_same_under_own(self) -> None:
        contracts = [contract(i) for i in range(1, 7)]
        lines = [
            line(1, 1, 100, vat="0"),
            line(2, 2, 100, vat="100", context=2),
            line(3, 3, 100, vat="300", context=3),
            line(4, 4, 100, family=2, variant=2, context=4),
            line(5, 5, 300, family=2, variant=2, context=5),
            line(6, 6, 900, family=2, variant=2, context=6),
        ]
        pool = build_pool(contracts, lines, families=[family(1, "А"), family(2, "Б")])
        base = [r.family_id for r in _list(pool, sort="spread").families]
        assert base == [2, 1]
        assert [r.family_id for r in _list(pool, sort="spread", display=Display(vat_mode="own")).families] == base

    def test_inflected_word_finds_a_family_by_normalized_title(self) -> None:
        try:
            normalized = normalize_job_title_with_lemmatization("Бетонирование стен")
        except NormalizationUnavailableError:
            pytest.skip("лемматизатор недоступен")
        pool = build_pool(
            [contract(1)],
            [line(1, 1, 100, title="Работы")],
            families=[FamilyInfo(1, "Бетонирование стен", 1, 1, False, normalized)],
        )
        found = _list(pool, q=("стене",)).families
        assert [(r.family_id, r.match.kind) for r in found] == [(1, "family")]

    def test_contracts_without_type_are_compared_among_themselves(self) -> None:
        contracts = [contract(1, None), contract(2, None), contract(3, GEN)]
        lines = [
            line(i, c, p, variant=v, context=v)
            for i, (c, v, p) in enumerate([(1, 1, 100), (2, 1, 200), (3, 1, 9999)], start=1)
        ]
        result = family_contracts(build_pool(contracts, lines), 1, CARD, Display())
        by_id = {r.contract_id: r for r in (*result.contracts, *result.early)}
        assert by_id[1].deviation == D("-0.5000") and by_id[3].deviation is None
