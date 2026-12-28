"""`GET /tenders/{id}/our-class`: медиана договоров класса на карточке тендера.

Сцены строятся помощниками экрана этапа; все названия и числа выдуманы.
"""

from __future__ import annotations

import re
from contextlib import contextmanager
from decimal import Decimal

import pytest
import sqlalchemy as sa

from crud.our_price_load import load_history, load_history_contracts
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_round_api import Stage
from tests.integration.test_our_price_round_api import _ok as _round_ok

pytestmark = pytest.mark.integration

D = Decimal

#: Таблицы, которые запрос не читает: строки, семьи и варианты, разделы и решения.
UNREAD = (
    "position_items",
    "work_families",
    "work_variants",
    "family_parameter_schemas",
    "catalog_contexts",
    "context_members",
    "section_chains",
    "section_confirmations",
    "section_volume_requests",
    "kp_line_agreements",
    "kp_line_comments",
    "kp_family_rungs",
    "kp_line_targets",
    "price_error_marks",
    "not_analog_marks",
    "lump_sum_overrides",
)


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def _get(client, tender_id: int):
    return client.get(f"/api/v1/tenders/{tender_id}/our-class")


def _ok(client, stage_) -> dict:
    response = _get(client, stage_.tender.id)
    assert response.status_code == 200, response.text
    return response.json()


def _kp(stage_, rnd, title, unit_cost="120", *, vat=D("20"), package=None):
    part = stage_.participant(rnd, title, vat=vat, package=package)
    stage_.kp(part, D(unit_cost))
    return part


def _volume(stage_, db, factories):
    work_type = factories.WorkTypeFactory.create(price_basis="volume")
    stage_.tender.work_type_id = work_type.id
    db.flush()


def _empty(reason: str, contracts: int, area: str | None) -> dict:
    return {"reason": reason, "contracts": contracts, "area": area, "rounds": [], "cells": []}


@contextmanager
def statements(db):
    """Все запросы соединения вместе с параметрами."""
    seen: list[tuple[str, object]] = []

    def _tick(_conn, _cursor, statement, parameters, *_args, **_kwargs):
        seen.append((statement, parameters))

    engine = db.get_bind()
    sa.event.listen(engine, "before_cursor_execute", _tick)
    try:
        yield seen
    finally:
        sa.event.remove(engine, "before_cursor_execute", _tick)


class TestEqualsTheStage:
    def _assert_equals_every_stage(self, client, stage_, rounds) -> dict:
        body = _ok(client, stage_)
        assert body["reason"] is None
        assert [r["round_id"] for r in body["rounds"]] == [r.id for r in rounds]
        pct = {c["offer_id"]: c["pct"] for c in body["cells"]}
        seen = set()
        for rnd, own in zip(rounds, body["rounds"], strict=True):
            screen = _round_ok(client, stage_.tender, rnd)
            assert own["whole"] == screen["ours_class"]["whole"]
            assert body["contracts"] == screen["ours_class"]["contracts"]
            for participant in screen["participants"]:
                assert pct[participant["offer_id"]] == participant["class_median_pct"]
                seen.add(participant["offer_id"])
        assert set(pct) == seen
        return body

    def test_one_rate_two_rates_and_an_unknown_rate(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("150"), area=D("800"))
        stage.history(D("999"), rate_class=None)  # другой класс в медиану не входит
        stage.history(D("999"), vat=None)  # ставка договора неизвестна: ни в медиану, ни в число

        one = stage.round()
        a = _kp(stage, one, "Подрядчик А", "150")
        b = _kp(stage, one, "Подрядчик Б", "90")
        two = stage.round()
        c = _kp(stage, two, "Подрядчик А", "150", vat=D("20"), package=a.offer.package)
        _kp(stage, two, "Подрядчик Б", "90", vat=D("22"), package=b.offer.package)
        unknown = stage.round()
        d = _kp(stage, unknown, "Подрядчик А", "150", vat=D("22"), package=a.offer.package)
        e = _kp(stage, unknown, "Подрядчик Б", "90", vat=None, package=b.offer.package)
        empty = stage.participant(unknown, "Подрядчик В", estimate=False)
        bare = stage.round()

        body = self._assert_equals_every_stage(member_client, stage, [one, two, unknown, bare])
        assert body["contracts"] == 2

        shown = {r["round_id"]: r["whole"]["shown"] for r in body["rounds"]}
        assert shown[one.id] is not None
        assert shown[two.id] is None
        assert shown[unknown.id] is not None
        assert shown[bare.id] is None
        pct = {cell["offer_id"]: cell["pct"] for cell in body["cells"]}
        assert pct[a.offer.id] is not None
        assert pct[c.offer.id] is not None
        assert pct[d.offer.id] is not None
        assert pct[e.offer.id] is None
        assert pct[empty.offer.id] is None

    def test_a_tender_with_a_work_type_takes_only_contracts_of_that_type(
        self, member_client, stage, db_session, factories
    ):
        own_type = factories.WorkTypeFactory.create()
        stage.tender.work_type_id = own_type.id
        own, _, _ = stage.history(D("100"))
        own.work_type_id = own_type.id
        stage.history(D("500"))  # без вида
        other, _, _ = stage.history(D("700"))
        other.work_type_id = factories.WorkTypeFactory.create().id
        db_session.flush()
        rnd = stage.round()
        _kp(stage, rnd, "Подрядчик А")

        body = self._assert_equals_every_stage(member_client, stage, [rnd])

        assert body["contracts"] == 1

    def test_contracts_without_area_and_of_the_own_object_are_out(
        self, member_client, stage, world, db_session
    ):
        stage.history(D("100"))  # тендер без вида: берутся договоры без вида
        stage.history(D("900"), area=None)
        stage.tender.object.rate_class = stage.rate_class
        own = world.contract(object_=stage.tender.object)
        _, proposal = world.estimate(own, vat_rate=D("0"))
        stage.line(proposal, "R", D("900"))
        db_session.flush()
        rnd = stage.round()
        _kp(stage, rnd, "Подрядчик А")

        body = self._assert_equals_every_stage(member_client, stage, [rnd])

        assert body["contracts"] == 1


class TestReasons:
    def test_by_volume_wins_over_a_missing_area(self, member_client, world, db_session, factories):
        stage_ = Stage(world, db_session, factories, area=None)
        _volume(stage_, db_session, factories)
        rnd = stage_.round()
        stage_.participant(rnd, "Подрядчик А")

        assert _ok(member_client, stage_) == _empty("by_volume", 0, None)

    def test_by_volume_with_an_area_and_history(self, member_client, stage, db_session, factories):
        stage.history(D("100"))
        _volume(stage, db_session, factories)
        stage.participant(stage.round(), "Подрядчик А")

        body = _ok(member_client, stage)

        assert body["area"] is not None
        assert body == _empty("by_volume", 0, body["area"])

    def test_no_contracts_comes_before_no_area(self, member_client, world, db_session, factories):
        stage_ = Stage(world, db_session, factories, area=None)
        stage_.history(D("100"), rate_class=None)
        _kp(stage_, stage_.round(), "Подрядчик А")

        assert _ok(member_client, stage_) == _empty("no_contracts", 0, None)

    def test_no_contracts_with_an_area(self, member_client, stage):
        _kp(stage, stage.round(), "Подрядчик А")

        body = _ok(member_client, stage)

        assert body == _empty("no_contracts", 0, body["area"])
        assert body["area"] is not None

    def test_no_area_of_the_tender(self, member_client, world, db_session, factories):
        stage_ = Stage(world, db_session, factories, area=None)
        stage_.history(D("100"))
        stage_.history(D("140"))
        _kp(stage_, stage_.round(), "Подрядчик А")

        assert _ok(member_client, stage_) == _empty("no_area", 2, None)


class TestReads:
    def test_no_lines_families_sections_or_decisions(self, member_client, stage, db_session):
        stage.history(D("100"))
        _, other, _ = stage.history(D("999"), rate_class=None)
        rnd = stage.round()
        part = _kp(stage, rnd, "Подрядчик А")

        with statements(db_session) as seen:
            body = _ok(member_client, stage)

        assert body["reason"] is None
        assert seen
        for statement, _ in seen:
            for table in UNREAD:
                assert not re.search(rf"\b{table}\b", statement), statement
        # суммы статей — только у договора класса и у КП
        summed = [p for statement, p in seen if "v_category_totals" in statement]
        ids = {value for parameters in summed for value in parameters.values() if isinstance(value, int)}
        assert part.estimate.id in ids
        assert other.id not in ids


class TestRoute:
    def test_no_tender_is_404(self, member_client):
        assert _get(member_client, 10**9).status_code == 404

    def test_a_member_and_an_admin_read_it_as_the_card(self, member_client, admin_client, stage):
        for client in (member_client, admin_client):
            assert client.get(f"/api/v1/tenders/{stage.tender.id}").status_code == 200
            assert _get(client, stage.tender.id).status_code == 200

    def test_a_tender_without_stages(self, member_client, stage):
        stage.history(D("100"))

        body = _ok(member_client, stage)

        assert (body["reason"], body["contracts"], body["rounds"], body["cells"]) == (None, 1, [], [])


class TestHistoryContracts:
    def test_the_same_contracts_as_the_history(self, stage, db_session):
        stage.history(D("100"))
        stage.history(D("140"), rate_class=None)

        found = load_history_contracts(db_session, exclude_object_id=stage.tender.object_id)

        contracts, _ = load_history(db_session, exclude_object_id=stage.tender.object_id)
        assert found == contracts
        assert len(found) == 2
