"""Ориентир стоимости ведомости, чистая часть (спека `2026-12-29-tender-sheet-check-design.md`
§5, §9 п. 12). Эталоны сумм посчитаны вручную и записаны числами."""
from __future__ import annotations

import random
from decimal import Decimal
from statistics import median

import pytest

from services.sheet_estimate import (
    EXCLUDED_ARTICLES,
    MIN_CONTRACTS,
    MIN_COVERAGE,
    ContractRates,
    backtest,
    estimate,
)
from services.sheet_rules import Article

D = Decimal
AREA = D(1000)


def rates(contract_id: int, **per_sqm) -> ContractRates:
    """`a1=100` — статья «1» по 100 за м²; `a_` — деньги без статьи."""
    return ContractRates(
        contract_id,
        f"Объект {contract_id}",
        {("" if key == "a_" else key[1:]): D(value) for key, value in per_sqm.items()},
    )


def articles(*codes: str) -> list[Article]:
    return [Article(code, f"Статья {code}") for code in codes]


def by_code(result):
    return {article.code: article for article in result.articles}


def test_constants():
    assert frozenset({"2", "14", "15", "20", "99"}) == EXCLUDED_ARTICLES
    assert MIN_CONTRACTS == 3
    assert D("0.8") == MIN_COVERAGE


# --- Порог -------------------------------------------------------------------


def test_article_of_two_contracts_is_not_counted_and_keeps_both_rates():
    result = estimate(articles("1"), 0, [rates(1, a1=100), rates(2, a1=300)], AREA)
    (article,) = result.articles
    assert (article.reason, article.contracts, article.median) == ("few_contracts", 2, None)
    assert article.rates == {1: D(100), 2: D(300)}


def test_article_of_three_contracts_is_counted_with_the_median():
    sample = [rates(1, a1=100), rates(2, a1=300), rates(3, a1=170)]
    result = estimate(articles("1"), 0, sample, AREA)
    (article,) = result.articles
    assert (article.reason, article.contracts, article.median) == (None, 3, D(170))
    assert result.middle_net == D(170000)
    assert result.low_net == D(136000)
    assert result.high_net == D(204000)


def test_median_of_even_count_is_the_mean_of_the_two_middle_rates():
    sample = [rates(i, a1=v) for i, v in enumerate((100, 200, 300, 1000), 1)]
    result = estimate(articles("1"), 0, sample, AREA)
    assert result.articles[0].median == D(250)


@pytest.mark.parametrize("code", ["2", "14", "15", "20", "99"])
def test_excluded_article_is_not_counted_even_with_ten_contracts(code):
    sample = [rates(i, a1=100, **{f"a{code}": 500}) for i in range(1, 11)]
    result = estimate(articles("1", code), 0, sample, AREA)
    excluded = by_code(result)[code]
    assert (excluded.reason, excluded.median, excluded.contracts) == ("excluded", None, 10)
    assert result.middle_net == D(100000)
    assert all(point.per_sqm == D(100) for point in result.points)
    assert not result.is_full


# --- Подпись ------------------------------------------------------------------

THREE = [rates(1, a1=100, a4=1000), rates(2, a1=200, a4=2000), rates(3, a1=300, a4=3000)]


def test_all_counted_and_no_bare_sections_is_full():
    assert estimate(articles("1", "4"), 0, THREE, AREA).is_full


def test_a_section_without_article_makes_it_partial():
    result = estimate(articles("1", "4"), 1, THREE, AREA)
    assert not result.is_full
    assert result.sections_without_article == 1
    assert result.middle_net == D(2200000)


def test_an_uncounted_article_makes_it_partial():
    result = estimate(articles("1", "4", "7"), 0, THREE, AREA)
    assert not result.is_full
    assert result.middle_net == D(2200000)


@pytest.mark.parametrize("codes", [(), ("7",), ("2",)])
def test_nothing_counted_means_no_sum_at_all(codes):
    result = estimate(articles(*codes), 0, THREE, AREA)
    assert (result.middle_net, result.low_net, result.high_net) == (None, None, None)
    assert result.points == ()
    assert not result.is_full


# --- Точки --------------------------------------------------------------------


def test_point_sums_the_counted_articles_only_and_names_the_missing_ones():
    sample = [
        rates(1, a1=100, a4=1000, a2=7777, a7=50),
        rates(2, a1=200, a4=2000, a7=60),
        rates(3, a1=300, a4=3000),
        rates(4, a4=4000, a_=999),
    ]
    result = estimate(articles("1", "2", "4", "7"), 0, sample, AREA)
    points = {point.contract_id: point for point in result.points}
    assert points[1].per_sqm == D(1100) and points[1].missing == ()
    assert points[4].per_sqm == D(4000) and points[4].missing == ("1",)
    # Середина — сумма медиан (200 + 2500), а не медиана точек.
    assert result.middle_net == D(2700000)


def test_contract_without_any_counted_article_has_no_point():
    sample = [*THREE, rates(9, a7=10)]
    result = estimate(articles("1"), 0, sample, AREA)
    assert [point.contract_id for point in result.points] == [1, 2, 3]


def test_median_of_the_rates_is_the_median_of_the_article():
    rng = random.Random(7)
    codes = ("1", "4", "5")
    for _ in range(50):
        sample = [
            ContractRates(
                i, str(i), {c: D(rng.randint(1, 10**6)) for c in codes if rng.random() < 0.8}
            )
            for i in range(1, 9)
        ]
        for article in estimate(articles(*codes), 0, sample, AREA).articles:
            if article.median is not None:
                assert article.median == median(article.rates.values())


def test_point_without_a_computable_backtest_stays():
    sample = [*THREE, rates(4, a1=100, a9=10000)]
    result = estimate(articles("1", "4"), 0, sample, AREA)
    checks = {item.contract_id: item for item in result.backtests}
    assert checks[4].error is None
    assert 4 in {point.contract_id for point in result.points}


# --- Проверка точности --------------------------------------------------------


def test_article_of_exactly_three_contracts_drops_out_of_forecast_and_fact():
    sample = [
        rates(1, a1=100, a4=10),
        rates(2, a1=100, a4=20),
        rates(3, a1=100, a4=15),
        rates(4, a1=100),
    ]
    result = {item.contract_id: item for item in backtest(("1", "4"), sample)}
    for contract_id, own in ((1, 10), (2, 20), (3, 15)):
        item = result[contract_id]
        assert abs(item.coverage - D(100) / D(100 + own)) < D("1e-20")
        assert item.coverage < 1
        assert item.error == 0  # статья «4» не попала ни в прогноз, ни в факт
    assert result[4].coverage == 1
    assert estimate(articles("1", "4"), 0, sample, AREA).articles[1].median == D(15)


def test_error_is_forecast_over_fact_on_the_same_articles():
    sample = [
        rates(1, a1=100, a4=900),
        rates(2, a1=200, a4=1000),
        rates(3, a1=300, a4=1100),
        rates(4, a1=400, a4=1600),
    ]
    result = {item.contract_id: item for item in backtest(("1", "4"), sample)}
    # Договор 4: прогноз 200 + 1000 = 1200, факт 2000.
    assert result[4].error == D("-0.4")
    # Договор 1: прогноз 300 + 1100 = 1400, факт 1000.
    assert result[1].error == D("0.4")


@pytest.mark.parametrize(("share", "compared"), [(79, False), (80, True)])
def test_coverage_below_80_percent_cannot_be_compared(share, compared):
    sample = [
        rates(1, a1=share, a_=100 - share),
        rates(2, a1=50),
        rates(3, a1=50),
        rates(4, a1=50),
    ]
    item = backtest(("1",), sample)[0]
    assert item.coverage == D(share) / D(100)
    assert (item.error is not None) is compared


def test_coverage_counts_excluded_and_unlisted_articles_in_the_denominator():
    sample = [rates(1, a1=60, a2=20, a9=20), *(rates(i, a1=50) for i in (2, 3, 4))]
    item = backtest(("1", "2"), sample)[0]
    assert item.coverage == D("0.6") and item.error is None


def test_contract_with_nothing_in_the_sheet_articles_has_zero_coverage():
    item = backtest(("7",), THREE)[0]
    assert (item.coverage, item.error) == (0, None)


def test_proportional_prices_give_zero_error():
    base = {"1": D("100"), "4": D("1000"), "5": D("37.5")}
    sample = [ContractRates(i, str(i), dict(base)) for i in range(1, 7)]
    assert all(item.error == 0 and item.coverage == 1 for item in backtest(tuple(base), sample))


def test_contract_with_an_incomplete_sum_cannot_be_compared_but_prices_the_others():
    broken = ContractRates(4, "Объект 4", {"1": D(100)}, incomplete=True)
    sample = [rates(1, a1=100), rates(2, a1=100), rates(3, a1=100), broken]
    result = {item.contract_id: item for item in backtest(("1",), sample)}
    assert result[4].error is None
    assert all(result[i].error == 0 for i in (1, 2, 3))


# --- Свойства -----------------------------------------------------------------


def _random_sample(rng: random.Random, codes) -> list[ContractRates]:
    return [
        ContractRates(
            i,
            f"Объект {i}",
            {c: D(rng.randint(1, 100000)) / 100 for c in codes if rng.random() < 0.75},
        )
        for i in range(1, rng.randint(2, 9) + 1)
    ]


def test_forecast_and_fact_use_the_same_articles_on_random_samples():
    codes = ("1", "3", "4", "5", "6")
    rng = random.Random(2026)
    seen = 0
    for _ in range(300):
        sample = _random_sample(rng, codes)
        for item in backtest(codes, sample):
            own = next(r for r in sample if r.contract_id == item.contract_id)
            others = [r for r in sample if r.contract_id != item.contract_id]
            used = [
                c
                for c in codes
                if c in own.per_sqm and sum(c in r.per_sqm for r in others) >= MIN_CONTRACTS
            ]
            total = sum(own.per_sqm.values(), D(0))
            fact = sum((own.per_sqm[c] for c in used), D(0))
            assert abs(item.coverage - (fact / total if total else 0)) < D("1e-20")
            if item.error is not None:
                forecast = sum(
                    (median([r.per_sqm[c] for r in others if c in r.per_sqm]) for c in used), D(0)
                )
                assert abs(item.error - (forecast / fact - 1)) < D("1e-20")
                seen += 1
    assert seen > 100


def test_order_of_contracts_does_not_change_the_result():
    codes = ("1", "3", "4", "5", "6")
    rng = random.Random(11)
    for _ in range(100):
        sample = _random_sample(rng, codes)
        shuffled = list(sample)
        rng.shuffle(shuffled)
        assert estimate(articles(*codes), 0, sample, AREA) == estimate(
            articles(*codes), 0, shuffled, AREA
        )
        assert backtest(codes, sample) == backtest(codes, shuffled)


def test_sums_are_not_cut_at_the_default_precision():
    """Контекст по умолчанию (28 знаков) срезал бы хвост."""
    tail = D("1000000.000000000000000000000000001")
    sample = [ContractRates(i, str(i), {"1": tail}) for i in (1, 2, 3)]
    assert estimate(articles("1"), 0, sample, D(1)).middle_net == tail
