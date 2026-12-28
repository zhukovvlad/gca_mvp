"""Арифметика карточки тендера (`services/tender_card.py`): суммы, места, разницы и вывод.

Без базы: на входе этапы, участники и деньги смет литералами, все числа выдуманы.
"""

from __future__ import annotations

from decimal import Decimal as D

import pytest

from services import stage_summary as ss
from services.tender_card import (
    CardParticipant,
    CardRound,
    EstimateMoney,
    compute_tender_card,
    gross_total,
)

NET_100M = D("100000000")


def money(net, base="22", *, gross=None, file_total=None):
    net = None if net is None else D(net)
    base = None if base is None else D(base)
    if gross is None:
        gross = D("0") if net is None else net * (1 + (base or D("20")) / 100)
    return EstimateMoney(net=None if base is None else net, base=base, gross=D(gross),
                         file_total=None if file_total is None else D(file_total))


def card(cells, *, rounds=None, participants=None, awarded=None, baselines=None):
    """`cells`: {(stage_no, package_id): EstimateMoney}; номер участника — порядок `package_id`."""
    stages = rounds or sorted({stage for stage, _ in cells})
    packages = participants or sorted({package for _, package in cells})
    baselines = baselines or {}
    return compute_tender_card(
        [CardRound(round_id=10 + stage, stage_no=stage, baseline=baselines.get(stage)) for stage in stages],
        [CardParticipant(package_id=p, no=i) for i, p in enumerate(sorted(packages), start=1)],
        {(10 + stage, package): m for (stage, package), m in cells.items()},
        None if awarded is None else (10 + awarded[0], awarded[1]),
    )


def cell(result, stage, package):
    return result.cells[(10 + stage, package)]


class TestCellMoney:
    def test_the_kp_total_is_a_pair_at_the_rate_of_the_kp(self):
        result = card({(1, 1): money("100", "22")})

        assert cell(result, 1, 1)["kp_total"] == {"net": D("100.00"), "shown": D("122.00")}
        assert cell(result, 1, 1)["vat_rate"] == D("22")

    def test_an_unknown_rate_has_no_pair_and_no_rate(self):
        result = card({(1, 1): money("100", None, gross="120")})

        assert cell(result, 1, 1)["kp_total"] is None
        assert cell(result, 1, 1)["vat_rate"] is None
        assert cell(result, 1, 1)["change"] is None

    def test_a_cell_without_an_estimate_is_empty(self):
        result = card({(1, 1): money("100")}, rounds=[1, 2], participants=[1])

        assert cell(result, 2, 1) == {
            "kp_total": None, "vat_rate": None, "file_check": None, "change": None, "rank": None,
        }

    def test_the_baseline_is_a_pair_by_the_same_rule(self):
        result = card({(1, 1): money("100")}, rounds=[1, 2], baselines={1: money("80", "20"), 2: money("80", None)})

        assert result.baseline_totals == {11: {"net": D("80.00"), "shown": D("96.00")}, 12: None}


class TestFileCheck:
    @pytest.mark.parametrize(("gross", "state", "delta"), [("120", "converged", D("0.00")),
                                                           ("110", "diverged", D("-10.00"))])
    def test_an_unknown_rate_is_still_checked_against_the_file(self, gross, state, delta):
        result = card({(1, 1): money(None, None, gross=gross, file_total="120")})

        assert cell(result, 1, 1)["file_check"] == {"state": state, "delta": delta, "reason": None}

    def test_an_empty_file_total_is_unavailable(self):
        result = card({(1, 1): money("100", gross="122")})

        assert cell(result, 1, 1)["file_check"] == {
            "state": "unavailable", "delta": None, "reason": "file_total_unavailable",
        }

    def test_the_change_follows_the_articles_even_when_the_file_total_grew(self):
        result = card({(1, 1): money("100", file_total="122"), (2, 1): money("100", file_total="150")})

        assert cell(result, 2, 1)["change"]["pct"] == "0.0"
        assert cell(result, 2, 1)["change"]["amount"] == {"net": D("0.00"), "shown": D("0.00")}
        assert cell(result, 2, 1)["file_check"] == {"state": "diverged", "delta": D("-28.00"), "reason": None}

    def test_the_rule_is_the_one_of_the_summary(self):
        found = ss.file_convergence(D("110"), D("120"))

        assert (found.converged, found.delta, found.reason) == (False, D("-10"), None)
        assert ss.file_convergence(D("110"), None).reason == ss.CONV_FILE_TOTAL_UNAVAILABLE

    def test_the_gross_skips_empty_and_non_finite_amounts(self):
        assert gross_total([D("10"), None, D("NaN"), D("Infinity"), D("-3")]) == D("7")
        assert gross_total([]) == D("0")


class TestChange:
    def test_change_against_the_previous_kp_of_the_participant(self):
        result = card({(1, 1): money("200"), (2, 1): money("150")})

        assert cell(result, 1, 1)["change"] is None
        assert cell(result, 2, 1)["change"] == {
            "from_round_id": 11, "pct": "-25.0", "amount": {"net": D("-50.00"), "shown": D("-61.00")},
        }

    def test_a_kp_without_a_rate_and_a_missed_stage_are_stepped_over(self):
        result = card(
            {(1, 1): money("100"), (2, 1): money("500", None, gross="600"), (4, 1): money("110")},
            rounds=[1, 2, 3, 4],
        )

        assert cell(result, 4, 1)["change"]["from_round_id"] == 11
        assert cell(result, 4, 1)["change"]["pct"] == "10.0"

    @pytest.mark.parametrize("previous", ["0", "-5"])
    def test_a_non_positive_previous_sum_has_no_percent(self, previous):
        change = cell(card({(1, 1): money(previous), (2, 1): money("10")}), 2, 1)["change"]

        assert change["pct"] is None
        assert change["amount"]["net"] == D("10") - D(previous)

    def test_different_rates_leave_only_the_net_difference(self):
        change = cell(card({(1, 1): money("100", "20"), (2, 1): money("100", "22")}), 2, 1)["change"]

        assert change["amount"] == {"net": D("0.00"), "shown": None}

    def test_equal_rates_written_with_another_scale_are_equal(self):
        change = cell(card({(1, 1): money("100", "22"), (2, 1): money("101", "22.00")}), 2, 1)["change"]

        assert change["amount"] == {"net": D("1.00"), "shown": D("1.22")}


class TestBargain:
    def bargain(self, cells, package=1, **kwargs):
        return card(cells, **kwargs).participants[package]["bargain"]

    def test_the_first_known_kp_against_the_last(self):
        found = self.bargain({(1, 1): money("100", None, gross="120"), (2, 1): money("200"), (3, 1): money("150")})

        assert found == {
            "from_round_id": 12, "to_round_id": 13, "pct": "-25.0",
            "amount": {"net": D("-50.00"), "shown": D("-61.00")}, "reason": None,
        }

    def test_one_offer(self):
        assert self.bargain({(1, 1): money("100")}, rounds=[1, 2]) == {
            "from_round_id": None, "to_round_id": None, "pct": None, "amount": None, "reason": "single_offer",
        }

    def test_one_known_kp_after_an_unknown_one_has_nothing_to_compare_with(self):
        found = self.bargain({(1, 1): money("100", None, gross="120"), (2, 1): money("150")})

        assert found["reason"] == "single_offer"

    def test_the_last_kp_without_a_rate(self):
        found = self.bargain({(1, 1): money("100"), (2, 1): money("90"), (3, 1): money("80", None, gross="96")})

        assert found == {
            "from_round_id": None, "to_round_id": None, "pct": None, "amount": None, "reason": "unknown_vat_base",
        }

    def test_no_kp_at_all(self):
        result = card({(1, 1): money("100")}, participants=[1, 2])

        assert result.participants[2] == {"no": 2, "bargain": None, "final": None}


class TestRank:
    def test_places_are_counted_from_rounded_sums(self):
        result = card({(1, 1): money("100.005"), (1, 2): money("100.014")})

        assert [cell(result, 1, p)["kp_total"]["net"] for p in (1, 2)] == [D("100.01"), D("100.01")]
        assert [result.participants[p]["final"]["rank"] for p in (1, 2)] == [1, 1]
        second = result.verdict["second"]
        assert second["amount"] == {"net": D("0.00"), "shown": D("0.01")}
        assert result.participants[2]["final"]["to_lowest"] == {"pct": "0.0", "amount": second["amount"]}
        assert (second["package_id"], second["rank"], second["pct"]) == (2, 1, "0.0")

    def test_sums_that_differ_by_a_kopeck_after_rounding_have_different_places(self):
        result = card({(1, 1): money("100.0149"), (1, 2): money("100.0151")})

        assert [result.participants[p]["final"]["rank"] for p in (1, 2)] == [1, 2]
        assert result.verdict["second"]["amount"]["net"] == D("0.01")

    def test_the_same_net_at_two_rates_is_one_place(self):
        result = card({(1, 1): money(NET_100M, "20"), (1, 2): money(NET_100M, "22")})

        assert [result.participants[p]["final"]["rank"] for p in (1, 2)] == [1, 1]
        assert result.verdict["second"]["amount"] == {"net": D("0.00"), "shown": None}

    def test_places_and_percent_are_by_net_even_when_gross_is_the_other_way(self):
        result = card({(1, 1): money(NET_100M, "22"), (1, 2): money("101000000", "20")})

        dearer = cell(result, 1, 2)["kp_total"]
        assert dearer["shown"] < cell(result, 1, 1)["kp_total"]["shown"]
        assert result.participants[2]["final"] == {
            "rank": 2, "to_lowest": {"pct": "1.0", "amount": {"net": D("1000000.00"), "shown": None}},
        }
        assert result.verdict["package_id"] == 1

    def test_the_minimum_and_the_lowest_are_chosen_by_number(self):
        result = card({(1, 3): money("50"), (1, 2): money("50"), (1, 1): money("70")})

        assert result.verdict["package_id"] == 2
        assert result.verdict["second"]["package_id"] == 3
        assert [result.participants[p]["final"]["rank"] for p in (1, 2, 3)] == [3, 1, 1]

    def test_zero_and_negative_sums_take_part_and_have_no_percent(self):
        result = card({(1, 1): money("-5"), (1, 2): money("0")})

        assert result.participants[2]["final"] == {
            "rank": 2, "to_lowest": {"pct": None, "amount": {"net": D("5.00"), "shown": D("6.10")}},
        }

    def test_final_is_only_of_the_last_stage_with_a_kp(self):
        result = card({(1, 1): money("100"), (1, 2): money("90"), (2, 1): money("80")})

        assert result.participants[1]["final"]["rank"] == 1
        assert result.participants[2]["final"] is None


class TestCellRanks:
    def test_every_stage_has_its_own_places(self):
        result = card({
            (1, 1): money("100"), (1, 2): money("90"), (1, 3): money("90"),
            (2, 1): money("70"), (2, 2): money("80"),
            (2, 3): money("60", None, gross="72"),
        })

        assert [cell(result, 1, p)["rank"] for p in (1, 2, 3)] == [3, 1, 1]
        assert [cell(result, 2, p)["rank"] for p in (1, 2, 3)] == [1, 2, None]
        assert [result.participants[p]["final"]["rank"] for p in (1, 2)] == [1, 2]

    def test_a_cell_without_an_estimate_has_no_place(self):
        result = card({(1, 1): money("100"), (2, 2): money("90")})

        assert (cell(result, 1, 2)["rank"], cell(result, 2, 1)["rank"]) == (None, None)
        assert (cell(result, 1, 1)["rank"], cell(result, 2, 2)["rank"]) == (1, 1)


class TestVerdict:
    def test_there_is_none_without_any_kp(self):
        assert card({}, rounds=[1], participants=[1]).verdict is None
        assert card({}).verdict is None

    def test_a_new_stage_without_a_file_does_not_move_it(self):
        result = card({(1, 1): money("100")}, rounds=[1, 2])

        assert result.verdict["round_id"] == 11

    def test_the_stage_is_the_latest_by_stage_number_not_by_id(self):
        result = compute_tender_card(
            [CardRound(round_id=50, stage_no=2, baseline=None), CardRound(round_id=90, stage_no=1, baseline=None)],
            [CardParticipant(package_id=1, no=1)],
            {(50, 1): money("100"), (90, 1): money("200")},
            None,
        )

        assert result.verdict["round_id"] == 50

    def test_ranked_and_unranked(self):
        result = card({(1, 1): money("100"), (1, 2): money("90", None, gross="108")})

        assert result.verdict == {
            "kind": "lowest", "round_id": 11, "package_id": 1, "ranked": 1, "unranked": 1, "second": None,
        }

    def test_all_rates_unknown_and_no_award(self):
        result = card({(1, 1): money("100", None, gross="120")})

        assert result.verdict == {
            "kind": "undetermined", "round_id": 11, "package_id": None, "ranked": 0, "unranked": 1, "second": None,
        }

    def test_the_dearest_winner_has_no_second(self):
        result = card({(1, 1): money("100"), (1, 2): money("300")}, awarded=(1, 2))

        assert result.verdict["kind"] == "winner"
        assert result.verdict["package_id"] == 2
        assert result.verdict["second"] is None

    def test_a_cheapest_winner_is_compared_with_the_next_by_place_and_number(self):
        result = card({(1, 1): money("200"), (1, 2): money("100"), (1, 3): money("200")}, awarded=(1, 2))

        second = result.verdict["second"]
        assert (second["package_id"], second["rank"], second["pct"]) == (1, 2, "100.0")
        assert second["amount"]["net"] == D("100.00")

    def test_a_winner_with_an_unknown_rate(self):
        result = card({(1, 1): money("100"), (1, 2): money("90", None, gross="108")}, awarded=(1, 2))

        assert (result.verdict["kind"], result.verdict["package_id"], result.verdict["second"]) == ("winner", 2, None)
        assert result.participants[2]["final"] is None
