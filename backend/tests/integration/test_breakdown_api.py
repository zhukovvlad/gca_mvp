"""Ответ разбора участника для «Почему не с чем сравнить»: сумма сравнимых строк, «нет истории» по
причинам, сумма КП, разность до неё и узел семьи строки (спека А13 §2, критерии 3-7).

Сцены — помощниками разбора участника; числа посчитаны руками. История — 100 и 140 за единицу при НДС 0,
КП — НДС 20 %, поэтому нетто строки в 1,2 раза меньше цены в файле.
"""

from __future__ import annotations

from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.our_price as our_price_crud
from models import CatalogContext, EstimateAdditionalWork
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import (
    _line_of,
    _offer_article,
    _ok,
    _put,
    _scene,
    _totals_scene,
)
from tests.integration.test_our_price_round_api import Stage, _participant
from tests.integration.test_our_price_round_api import _ok as _round_ok

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def _additional_work(stage_, part, gross: str, *, ordinal: int = 1):
    work = EstimateAdditionalWork(
        proposal_id=part.proposal.id, ordinal=ordinal, title="Дополнительная работа", total_amount=D(gross)
    )
    stage_.db.add(work)
    stage_.db.flush()
    return work


def _net(pair: dict | None) -> Decimal | None:
    return None if pair is None else D(pair["net"])


def _totals(body: dict) -> dict:
    (only,) = body["participants"]
    return only["totals"]


def _parts_sum(totals: dict) -> Decimal:
    return (
        _net(totals["comparable_amount"])
        + _net(totals["unit_mismatch_amount"])
        + _net(totals["not_comparable"]["total"])
        + _net(totals["outside_lines"])
    )


class TestSumsAndOutside:
    def test_an_additional_work_is_outside_lines_and_kp_total_is_the_sum_of_four_parts(self, member_client, stage):
        rnd, part = _totals_scene(stage)
        stage.kp(part, D("60"), variant=False)  # без варианта: нетто 500
        _additional_work(stage, part, "1200")  # нетто 1000

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        assert totals["comparable_amount"] == {"net": "3300.00", "shown": "3960.00"}
        assert totals["unit_mismatch_amount"] == {"net": "7000.00", "shown": "8400.00"}
        assert totals["not_comparable"]["total"] == {"net": "500.00", "shown": "600.00"}
        assert totals["outside_lines"] == {"net": "1000.00", "shown": "1200.00"}
        assert totals["kp_total"] == {"net": "11800.00", "shown": "14160.00"}
        assert _parts_sum(totals) == _net(totals["kp_total"])

    def test_without_an_additional_work_outside_lines_is_zero(self, member_client, stage):
        rnd, part = _totals_scene(stage)

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        assert totals["outside_lines"] == {"net": "0.00", "shown": "0.00"}
        assert _net(totals["kp_total"]) == _parts_sum(totals)

    def test_a_line_with_an_empty_price_and_a_cost_is_no_price_on_its_net_cost(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        stage.kp(part, None, total=D("1200"), qty=D("2"))

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        no_price = totals["not_comparable"]["by_state"]["no_price"]
        assert no_price == {"lines": 1, "amount": {"net": "1000.00", "shown": "1200.00"}}
        assert totals["kp_total"]["net"] == "1000.00"
        assert totals["outside_lines"]["net"] == "0.00"

    def test_a_price_with_zero_quantity_is_no_price_on_its_net_cost(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        stage.kp(part, D("600"), total=D("1200"), qty=D("0"))

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        no_price = totals["not_comparable"]["by_state"]["no_price"]
        assert no_price == {"lines": 1, "amount": {"net": "1000.00", "shown": "1200.00"}}
        assert totals["kp_total"]["net"] == "1000.00"
        assert totals["outside_lines"]["net"] == "0.00"

    def test_a_negative_line_cost_keeps_the_sum_of_parts_equal_to_kp_total(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stage.kp(part, D("100"), variant=False)
        stage.kp(part, D("50"), total=D("-500"), variant=False)

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        assert totals["not_comparable"]["total"]["net"] == "500.00"
        assert totals["kp_total"]["net"] == "500.00"
        assert totals["outside_lines"]["net"] == "0.00"

    def test_an_unknown_root_gives_null_for_kp_total_and_outside_lines_and_keeps_the_rest(
        self, member_client, stage, monkeypatch
    ):
        rnd, part = _totals_scene(stage)
        original = our_price_crud.net_by_root

        def poisoned(rows, root_of):
            result = original(rows, root_of)
            for roots in result.values():
                roots[None] = None
            return result

        monkeypatch.setattr(our_price_crud, "net_by_root", poisoned)

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        assert totals["kp_total"] is None and totals["outside_lines"] is None
        assert totals["comparable_amount"]["net"] == "3300.00"
        assert totals["not_comparable"]["by_state"] == {}


class TestNoHistoryByReason:
    def test_no_history_is_split_by_reason_with_none_for_a_system_without_one(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        stage.kp(part, D("144"))  # вариант есть, истории семьи нет вовсе: нет семьи
        _put(stage, part.proposal, "R", D("1"), total=D("600"), kind="SYSTEM")

        totals = _totals(_ok(member_client, stage.tender, rnd, part))

        basket = totals["not_comparable"]["by_state"]["no_history"]
        assert basket["lines"] == 2
        assert basket["by_reason"] == {
            "no_family": {"lines": 1, "amount": {"net": "1200.00", "shown": "1440.00"}},
            "none": {"lines": 1, "amount": {"net": "500.00", "shown": "600.00"}},
        }
        assert sum(_net(r["amount"]) for r in basket["by_reason"].values()) == _net(basket["amount"])

    def test_the_key_is_absent_without_a_no_history_basket(self, member_client, stage):
        rnd, part, _ = _scene(stage)

        by_state = _totals(_ok(member_client, stage.tender, rnd, part))["not_comparable"]["by_state"]

        assert "no_history" not in by_state


class TestArticlesAndStageScreen:
    def test_article_totals_get_the_split_but_no_kp_total(self, member_client, stage):
        rnd, part = _totals_scene(stage)
        stage.kp(part, D("144"), cat="R", variant=False)
        body = _ok(member_client, stage.tender, rnd, part)

        article = _offer_article(body, stage, "R")["lines_totals"]

        assert article["comparable_amount"] == {"net": "2500.00", "shown": "3000.00"}
        assert article["kp_total"] is None and article["outside_lines"] is None
        assert "by_reason" not in article["not_comparable"]["by_state"]["no_variant"]

    def test_article_with_no_history_lines_carries_by_reason(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        stage.kp(part, D("144"))
        body = _ok(member_client, stage.tender, rnd, part)

        article = _offer_article(body, stage, "R")["lines_totals"]

        assert article["not_comparable"]["by_state"]["no_history"]["by_reason"] == {
            "no_family": {"lines": 1, "amount": {"net": "1200.00", "shown": "1440.00"}}
        }
        assert article["kp_total"] is None and article["outside_lines"] is None

    def test_participant_totals_on_the_stage_screen_equal_the_breakdown_totals(self, member_client, stage):
        rnd, part = _totals_scene(stage)
        _additional_work(stage, part, "1200")

        mine = _totals(_ok(member_client, stage.tender, rnd, part))
        theirs = _participant(_round_ok(member_client, stage.tender, rnd), part)["totals"]

        assert mine == theirs
        assert mine["outside_lines"]["net"] == "1000.00"


class TestBreakdownFamily:
    def test_a_line_with_a_variant_takes_the_variant_family_after_the_context_moved(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))
        other, _ = stage.world.family("Семья Я")
        stage.db.execute(sa.update(CatalogContext).where(CatalogContext.id == item.context_id).values(work_family_id=other.id))
        stage.db.flush()

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["breakdown_family"] == {"id": stage.family.id, "title": "Семья Т"}
        assert line["family"] == "Семья Я"
        assert line["family_id"] == stage.family.id
        assert line["variant_id"] == stage.variant.id

    def test_a_line_without_a_variant_takes_the_context_family(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.world.line(
            part.proposal,
            chapter=stage.chapter(part.proposal, "R"),
            unit_cost=D("144"),
            total=D("1440"),
            suggested=D("10"),
            quantity=D("10"),
            family=stage.family,
            variant=None,
        )

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["breakdown_family"] == {"id": stage.family.id, "title": "Семья Т"}
        assert line["family"] == "Семья Т"
        assert line["variant_id"] is None

    def test_a_line_outside_any_context_family_has_null(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"), variant=False)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["breakdown_family"] is None
        assert line["variant_id"] is None
