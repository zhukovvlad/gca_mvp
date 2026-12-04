"""Цены, инфляция и полоса «откуда пришли» страницы «Строка в смете договора»
(спека §2.3-§2.5, критерии 1, 2, 11, 13, 14; задача 2 плана).

Главное — инвариант положения панели: в панели строки КП цена аналога
(`price.shown` / `price.net`), на странице — `unit_total` найденной строки; сравнение
`==` над `Decimal` без допуска. Сцены панели строятся настоящими помощниками экрана
«Против нашей цены». Остальное — режимы таблицы §2.4 и отказы планировщика. Данные
вымышленные.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

import money.inflation as inflation_module
from models import PositionItem
from money.inflation import adjust_amount
from money.vat import gross_to_net, net_to_gross, quantize_money
from tests import comparison_fixtures as fx
from tests.contract_line_helpers import branch_scene, kp_scene
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import _history, _ok, _panel, _put
from tests.integration.test_our_price_round_api import FULL_YEARS, SERIES_NAME, Stage

pytestmark = pytest.mark.integration

D = Decimal
KP_RATE = D("22")
BASE = D("20")


def url(contract_id: int, line_id: int) -> str:
    return f"/api/v1/contracts/{contract_id}/lines/{line_id}"


def page(client, contract_id: int, line_id: int, **params) -> dict:
    response = client.get(url(contract_id, line_id), params=params)
    assert response.status_code == 200, response.text
    return response.json()


def target_row(body: dict) -> dict:
    (found,) = (row for row in body["rows"] if row.get("is_target"))
    return found


def dec(text: str | None) -> Decimal | None:
    return None if text is None else D(text)


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def _dated(contract, estimate, db, month_date=dt.date(2025, 2, 20)):
    """Период сметы истории — 2025-02 (дата подписания; даты подготовки нет)."""
    contract.signed_date = month_date
    estimate.data_prepared_on_date = None
    db.flush()


def _panel_scene(stage_, db_session, *, kp_vat=KP_RATE, base=BASE, unit=D("123.45"), dated=False):
    """Аналог из договора с базой `base`; КП участника со ставкой `kp_vat`. Возвращает
    `(rnd, part, kp_item, analog_id, history_item)`."""
    contract, estimate, proposal = _history(stage_, unit, vat=base)
    if dated:
        _dated(contract, estimate, db_session)
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А", vat=kp_vat)
    item = _put(stage_, part.proposal, "R", D("150"))
    db_session.flush()
    history_item = db_session.execute(
        sa.select(PositionItem).where(PositionItem.proposal_id == proposal.id, PositionItem.is_chapter.is_(False))
    ).scalar_one()
    return rnd, part, item, history_item


def _analog(panel: dict, history_item) -> dict:
    (found,) = (a for a in panel["analogs"] if a["analog_id"] == history_item.id)
    return found


def _series(db_session) -> int:
    return fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)


# ---------------------------------------------------------------------------
#  Критерий 1: положение панели
# ---------------------------------------------------------------------------


class TestPanelInvariant:
    def _check(self, client, stage_, db_session, rnd, part, item, history_item, rate_text, **series):
        panel = _panel(client, stage_.tender, rnd, part, item, **series)
        analog = _analog(panel, history_item)
        contract_id = history_item.proposal.lot.estimate.contract_id

        shown = page(
            client, contract_id, history_item.id, kp_line=item.id, vat_mode="single", **series
        )
        assert target_row(shown)["unit_total"] is not None
        assert dec(target_row(shown)["unit_total"]) == dec(analog["price"]["shown"])
        assert shown["prices"]["vat_mode"] == "single"
        assert dec(shown["prices"]["single_rate"]) == D(rate_text)

        explicit = page(
            client, contract_id, history_item.id, kp_line=item.id, vat_mode="single",
            single_rate=rate_text, **series,
        )
        assert dec(target_row(explicit)["unit_total"]) == dec(analog["price"]["shown"])

        net = page(client, contract_id, history_item.id, kp_line=item.id, vat_mode="net", **series)
        assert dec(target_row(net)["unit_total"]) == dec(analog["price"]["net"])
        return analog

    def test_nominal_kp_22_over_base_20(self, client, stage, db_session):
        rnd, part, item, hist = _panel_scene(stage, db_session)

        analog = self._check(client, stage, db_session, rnd, part, item, hist, "22")

        # аналог — настоящий: нетто базы 20 %, показ в 22 %
        assert dec(analog["price"]["net"]) == gross_to_net(D("123.45"), BASE)
        assert dec(analog["price"]["shown"]) == net_to_gross(gross_to_net(D("123.45"), BASE), KP_RATE)

    def test_adjusted_by_the_same_series_without_month(self, client, stage, db_session):
        series_id = _series(db_session)
        rnd, part, item, hist = _panel_scene(stage, db_session, dated=True)
        stage_month_is_august = rnd.held_on == dt.date(2026, 8, 10)
        assert stage_month_is_august  # месяц не передаётся: страница берёт месяц этапа

        analog = self._check(
            client, stage, db_session, rnd, part, item, hist, "22", inflation_series_id=series_id
        )

        nominal = _panel(client, stage.tender, rnd, part, item)
        assert dec(analog["price"]["net"]) != dec(_analog(nominal, hist)["price"]["net"])

    def test_analog_from_an_amendment_with_prepared_date(self, client, stage, world, db_session):
        series_id = _series(db_session)
        contract = world.contract(area=D("1000"), rate_class=stage.rate_class)
        base_estimate, _ = world.estimate(contract, vat_rate=D("20"))
        base_estimate.data_prepared_on_date = dt.date(2025, 1, 15)
        amendment, proposal = world.estimate(contract, amendment_no=1, vat_rate=D("10"))
        amendment.data_prepared_on_date = dt.date(2025, 11, 5)
        stage.line(proposal, "R", D("77.77"))
        db_session.flush()
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=KP_RATE)
        item = _put(stage, part.proposal, "R", D("150"))
        hist = db_session.execute(
            sa.select(PositionItem).where(PositionItem.proposal_id == proposal.id, PositionItem.is_chapter.is_(False))
        ).scalar_one()

        analog = self._check(
            client, stage, db_session, rnd, part, item, hist, "22", inflation_series_id=series_id
        )

        assert dec(analog["price"]["net"]) != gross_to_net(D("77.77"), D("10"))  # приведён
        nominal = page(client, contract.id, hist.id, kp_line=item.id, vat_mode="net")
        assert dec(target_row(nominal)["unit_total"]) == gross_to_net(D("77.77"), D("10"))

    def test_kp_rate_with_fraction(self, client, stage, db_session):
        """Review Focus 2: ставка КП `16.50` разбирается как Decimal."""
        rnd, part, item, hist = _panel_scene(stage, db_session, kp_vat=D("16.50"))

        self._check(client, stage, db_session, rnd, part, item, hist, "16.50")

        body = page(
            client, hist.proposal.lot.estimate.contract_id, hist.id, kp_line=item.id,
            vat_mode="single", single_rate="16.50",
        )
        assert body["prices"]["single_rate"] is not None
        assert dec(body["prices"]["single_rate"]) == D("16.50")

    def test_base_override_wins_over_the_proposal_rate(self, client, stage, db_session):
        """`b` = `coalesce(vat_rate_base_override, proposals.vat_rate)`, как у панели: ставка
        предложения 10 %, поправка сметы 20 % — обе стороны считают от 20 %."""
        rnd, part, item, hist = _panel_scene(stage, db_session, base=D("10"))
        hist.proposal.lot.estimate.vat_rate_base_override = BASE
        db_session.flush()

        analog = self._check(client, stage, db_session, rnd, part, item, hist, "22")

        assert dec(analog["price"]["net"]) == gross_to_net(D("123.45"), BASE)
        body = page(client, hist.proposal.lot.estimate.contract_id, hist.id, kp_line=item.id, vat_mode="net")
        assert dec(body["prices"]["base_rate"]) == BASE

    def test_unit_price_is_the_exact_chain_and_sums_are_rounded(self, client, stage, db_session):
        rnd, part, item, hist = _panel_scene(stage, db_session)
        contract_id = hist.proposal.lot.estimate.contract_id

        body = page(client, contract_id, hist.id, kp_line=item.id, vat_mode="single")

        row = target_row(body)
        expected = net_to_gross(gross_to_net(hist.unit_cost_total, BASE), KP_RATE)
        assert row["unit_total"] == str(expected)
        assert quantize_money(expected) != expected  # единица не округляется
        assert dec(row["total"]) == quantize_money(
            net_to_gross(gross_to_net(hist.total_cost_total, BASE), KP_RATE)
        )
        assert row["total"] == str(quantize_money(dec(row["total"])))


class TestUnknownKpBase:
    def test_panel_builds_no_analogs_but_page_answers_by_contract_base(self, client, stage, db_session):
        rnd, part, item, hist = _panel_scene(stage, db_session, kp_vat=None)
        contract_id = hist.proposal.lot.estimate.contract_id

        panel = _panel(client, stage.tender, rnd, part, item)
        body = page(client, contract_id, hist.id, kp_line=item.id, vat_mode="net")

        assert panel["analogs"] == []
        assert dec(target_row(body)["unit_total"]) == gross_to_net(D("123.45"), BASE)
        assert body["origin"]["kp_rate"] is None
        assert body["origin"]["price"] is None


# ---------------------------------------------------------------------------
#  Критерий 2: как в файле
# ---------------------------------------------------------------------------


class TestOwnWithoutSeries:
    def test_every_number_equals_the_file_text_with_kp_22_over_base_20(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)
        kp_item, _, _, _ = kp_scene(db_session, factories, kp_vat_rate=KP_RATE)
        # условие сцены: круговой пересчёт меняет запись 100.00 при базе 20 %
        circular = net_to_gross(gross_to_net(D("100.00"), BASE), BASE)
        assert str(circular) != "100.00"
        assert scene.item10.unit_cost_total == D("100.00")

        body = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id)

        by_id = {row["position_item_id"]: row for row in body["rows"]}
        for item in (scene.item10, scene.item9):
            row = by_id[item.id]
            assert row["unit_materials"] == str(item.unit_cost_materials)
            assert row["unit_works"] == str(item.unit_cost_works)
            assert row["unit_total"] == str(item.unit_cost_total)
            assert row["total"] == str(item.total_cost_total)
        assert by_id[scene.sub.id]["total"] == str(scene.sub.total_cost_total)
        assert [c["total"] for c in body["path"]] == [str(scene.ch5.total_cost_total), str(scene.ch52.total_cost_total)]
        assert body["prices"]["vat_mode"] == "own"
        assert body["inflation"] is None and body["inflation_refusal"] is None

    def test_response_keys_are_exactly_the_spec(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)

        body = page(client, scene.contract.id, scene.item10.id)

        assert set(body) == {
            "contract", "estimate", "line_id", "path", "rows", "prices", "inflation",
            "inflation_refusal", "origin",
        }
        assert set(body["prices"]) == {"vat_mode", "single_rate", "base_rate", "rate_options", "own_only"}

    def test_zero_is_a_number_and_null_is_null_in_every_mode(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)
        for mode in ("own", "single", "net"):
            body = page(client, scene.contract.id, scene.item10.id, vat_mode=mode, single_rate="22")
            rows = {row["position_item_id"]: row for row in body["rows"]}
            assert dec(rows[scene.item_zero.id]["unit_total"]) == D("0")
            assert dec(rows[scene.item_zero.id]["total"]) == D("0")
            assert rows[scene.item_null.id]["unit_total"] is None
            assert rows[scene.item_null.id]["total"] is None


# ---------------------------------------------------------------------------
#  Режимы и ставки
# ---------------------------------------------------------------------------


class TestRates:
    def test_single_and_net_round_sums_only(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)
        item = scene.item9  # 123.4500 / 864.1500 при базе 20

        single = page(client, scene.contract.id, item.id, vat_mode="single", single_rate="10")
        net = page(client, scene.contract.id, item.id, vat_mode="net")

        s_row, n_row = target_row(single), target_row(net)
        n = gross_to_net(item.unit_cost_total, BASE)
        assert dec(s_row["unit_total"]) == net_to_gross(n, D("10"))
        assert dec(n_row["unit_total"]) == n
        assert n_row["unit_total"] == str(n)  # цена за единицу не округляется
        assert dec(s_row["total"]) == quantize_money(net_to_gross(gross_to_net(item.total_cost_total, BASE), D("10")))
        assert dec(n_row["total"]) == quantize_money(gross_to_net(item.total_cost_total, BASE))
        chapter_total = single["path"][0]["total"]
        assert dec(chapter_total) == quantize_money(net_to_gross(gross_to_net(scene.ch5.total_cost_total, BASE), D("10")))

    def test_single_without_rate_takes_kp_rate_then_base_and_options_are_sorted(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)
        kp_item, _, _, _ = kp_scene(db_session, factories, kp_vat_rate=D("16.50"))

        with_kp = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, vat_mode="single")
        without_kp = page(client, scene.contract.id, scene.item10.id, vat_mode="single")
        asked = page(
            client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, vat_mode="single", single_rate="18"
        )
        same = page(client, scene.contract.id, scene.item10.id, vat_mode="single", single_rate="20.0")

        assert dec(with_kp["prices"]["single_rate"]) == D("16.50")
        assert dec(without_kp["prices"]["single_rate"]) == BASE
        assert [dec(r) for r in with_kp["prices"]["rate_options"]] == [D("16.50"), D("20")]
        assert [dec(r) for r in without_kp["prices"]["rate_options"]] == [D("20")]
        assert [dec(r) for r in asked["prices"]["rate_options"]] == [D("16.50"), D("18"), D("20")]
        assert [dec(r) for r in same["prices"]["rate_options"]] == [D("20")]
        assert dec(without_kp["prices"]["base_rate"]) == BASE
        assert without_kp["prices"]["own_only"] is False

    def test_row_without_base_is_own_only_in_every_requested_mode(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)

        for mode in ("own", "single", "net"):
            body = page(client, scene.amendment.contract_id, scene.no_base_item.id, vat_mode=mode, single_rate="22")
            assert body["prices"]["own_only"] is True
            assert body["prices"]["base_rate"] is None
            assert body["prices"]["vat_mode"] == "own"
            assert target_row(body)["unit_total"] == str(scene.no_base_item.unit_cost_total)
            assert target_row(body)["total"] == str(scene.no_base_item.total_cost_total)


# ---------------------------------------------------------------------------
#  Инфляция
# ---------------------------------------------------------------------------


def _dated_scene(db_session, factories):
    scene = branch_scene(db_session, factories)
    scene.base.data_prepared_on_date = dt.date(2025, 2, 10)
    db_session.flush()
    return scene


class TestInflation:
    def test_own_with_series_is_adjust_amount_without_rounding_on_unit(self, client, db_session, factories):
        series_id = _series(db_session)
        scene = _dated_scene(db_session, factories)

        body = page(
            client, scene.contract.id, scene.item10.id, inflation_series_id=series_id, target_month="2026-08"
        )

        k = dec(body["inflation"]["factor"])
        assert k != 1
        assert body["inflation"]["series_id"] == series_id
        assert body["inflation"]["series_name"] == SERIES_NAME
        assert body["inflation"]["target_month"] == "2026-08"
        row = target_row(body)
        assert dec(row["unit_total"]) == adjust_amount(scene.item10.unit_cost_total, k)
        assert dec(row["total"]) == quantize_money(adjust_amount(scene.item10.total_cost_total, k))
        assert row["total"] == str(quantize_money(dec(row["total"])))
        assert body["inflation_refusal"] is None

    def test_month_defaults_to_the_stage_month_with_kp_line(self, client, db_session, factories):
        series_id = _series(db_session)
        scene = _dated_scene(db_session, factories)
        kp_item, _, rnd, _ = kp_scene(db_session, factories)
        rnd.held_on = dt.date(2026, 8, 10)
        db_session.flush()

        body = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, inflation_series_id=series_id)

        assert body["inflation"]["target_month"] == "2026-08"
        assert body["origin"]["target_month"] == "2026-08"

    def test_stage_without_dates_uses_the_current_period(self, client, db_session, factories, monkeypatch):
        series_id = _series(db_session)
        scene = _dated_scene(db_session, factories)
        kp_item, _, rnd, _ = kp_scene(db_session, factories)
        rnd.held_on = None
        kp_item.proposal.lot.estimate.data_prepared_on_date = None
        db_session.flush()
        # 31 августа 22:30 UTC — в Москве уже сентябрь: зона читается
        moment = dt.datetime(2026, 8, 31, 22, 30, tzinfo=dt.UTC)
        monkeypatch.setattr(inflation_module, "_now_in", lambda zone: moment.astimezone(zone))

        body = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, inflation_series_id=series_id)

        assert body["origin"]["target_month"] is None
        assert body["inflation"]["target_month"] == "2026-09"

    def test_without_kp_line_uses_the_current_period(self, client, db_session, factories, monkeypatch):
        series_id = _series(db_session)
        scene = _dated_scene(db_session, factories)
        moment = dt.datetime(2026, 8, 31, 22, 30, tzinfo=dt.UTC)
        monkeypatch.setattr(inflation_module, "_now_in", lambda zone: moment.astimezone(zone))

        body = page(client, scene.contract.id, scene.item10.id, inflation_series_id=series_id)

        assert body["inflation"]["target_month"] == "2026-09"

    def test_amendment_without_prepared_date_answers_nominal_with_refusal(self, client, db_session, factories):
        series_id = _series(db_session)
        scene = branch_scene(db_session, factories)
        scene.amendment.data_prepared_on_date = None
        db_session.flush()

        body = page(
            client, scene.contract.id, scene.no_base_item.id, inflation_series_id=series_id, target_month="2026-08"
        )

        assert body["inflation"] is None
        assert body["inflation_refusal"]["code"] == "amendment_date_missing"
        assert body["inflation_refusal"]["detail"]
        assert target_row(body)["unit_total"] == str(scene.no_base_item.unit_cost_total)

    def test_series_without_needed_years(self, client, db_session, factories):
        series_id = fx.series_with_years(db_session, "Ряд без лет", {2026: "1.060"})
        scene = _dated_scene(db_session, factories)

        body = page(
            client, scene.contract.id, scene.item10.id, inflation_series_id=series_id, target_month="2026-08"
        )

        assert body["inflation"] is None
        assert body["inflation_refusal"]["code"] == "missing_inflation_years"
        assert target_row(body)["unit_total"] == str(scene.item10.unit_cost_total)

    def test_unknown_series_has_its_own_code(self, client, db_session, factories):
        scene = _dated_scene(db_session, factories)

        body = page(
            client, scene.contract.id, scene.item10.id, inflation_series_id=987654321, target_month="2026-08"
        )

        assert body["inflation"] is None
        assert body["inflation_refusal"]["code"] == "inflation_series_not_found"


# ---------------------------------------------------------------------------
#  origin.price и origin.kp_rate
# ---------------------------------------------------------------------------


class TestOrigin:
    def test_price_by_mode_and_independent_of_the_series(self, client, db_session, factories):
        series_id = _series(db_session)
        scene = _dated_scene(db_session, factories)
        kp_item, _, rnd, _ = kp_scene(db_session, factories, kp_vat_rate=D("16.50"))
        rnd.held_on = dt.date(2026, 8, 10)
        db_session.flush()
        n = gross_to_net(D("200.00"), D("16.50"))

        for extra in ({}, {"inflation_series_id": series_id}):
            own = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, **extra)
            single = page(
                client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, vat_mode="single",
                single_rate="20", **extra,
            )
            net = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, vat_mode="net", **extra)
            assert dec(own["origin"]["price"]) == net_to_gross(n, D("16.50"))
            assert dec(single["origin"]["price"]) == net_to_gross(n, D("20"))
            assert dec(net["origin"]["price"]) == n

    def test_kp_without_base_has_no_price(self, client, db_session, factories):
        scene = branch_scene(db_session, factories)
        kp_item, _, _, _ = kp_scene(db_session, factories, kp_vat_rate=None)

        body = page(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id, vat_mode="net")

        assert body["origin"]["price"] is None
        assert body["origin"]["kp_rate"] is None

    def test_kp_rate_is_the_participant_vat_rate_of_the_screen(self, client, stage, db_session):
        rnd, part, item, hist = _panel_scene(stage, db_session, kp_vat=D("16.50"))
        contract_id = hist.proposal.lot.estimate.contract_id

        participant = _ok(client, stage.tender, rnd, part)["participants"][0]
        body = page(client, contract_id, hist.id, kp_line=item.id)

        assert participant["vat_rate"] is not None
        assert dec(body["origin"]["kp_rate"]) == dec(participant["vat_rate"]) == D("16.50")
