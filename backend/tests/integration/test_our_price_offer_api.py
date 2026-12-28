"""Разбор участника и панель строки «Против нашей цены» (спека 4а §2.12, §2.14):
`GET …/our-price/offers/{offer_id}` и `GET …/offers/{offer_id}/lines/{position_item_id}`.

Сцены строятся помощниками экрана этапа; названия и числа выдуманы. Эталоны —
числа, посчитанные руками. Ставки истории — 0 %, поэтому нетто равно валовой цене;
ставки КП — 0 % или 20 %. Каждое правило имеет обе стороны: вход, где оно
срабатывает, и соседний вход, нарушающий ровно одно условие.
"""

from __future__ import annotations

import datetime as dt
import json
import pathlib
from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.our_price as our_price
from crud.stage_summary import pct_str
from models import ContextMember, FamilyParameter, LumpSumOverride, PositionItem, SemanticJob, UnitOfMeasure
from tests import comparison_fixtures as fx
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_round_api import (
    FACTOR_FEB_2025,
    FULL_YEARS,
    SERIES_NAME,
    TARGET_MISSING_TEXT,
    Stage,
    _article,
    _cell,
    _dated_history,
    _keys,
    _participant,
    count_statements,
)
from tests.integration.test_our_price_round_api import _get as _round_get
from tests.integration.test_our_price_round_api import _ok as _round_ok
from tests.integration.test_our_price_signal import _job, _pause
from tests.integration.test_semantic_queue_api import _published
from tests.integration.test_semantic_queue_decisions import _make_input_changed

pytestmark = pytest.mark.integration

D = Decimal

LINE_KEYS = {
    "position_item_id",
    "context_id",
    "family_id",
    "unit_id",
    "article_id",
    "category_id",
    "chapter_path",
    "title",
    "unit",
    "quantity",
    "section_ref",
    "family",
    "breakdown_family",
    "variant_id",
    "variant_label",
    "params_basis",
    "params",
    "state",
    "waiting_admin",
    "suggestion_queue",
    "kind",
    "kp",
    "work_rung",
    "rung",
    "rungs",
    "zone",
    "section_chain_id",
    "lowest",
    "freshest",
    "contractor",
    "composite_parameter",
    "range",
    "position",
    "to_lowest",
    "to_freshest",
    "to_lowest_unit",
    "to_lowest_pct",
    "to_freshest_unit",
    "to_contractor",
    "to_contractor_unit",
    "over_lowest",
    "over_freshest",
    "below",
    "analogs_count",
    "contracts_count",
    "no_history_reason",
    "group",
    "unit_mismatch",
    "lump",
    "target_kind",
    "choice",
    "agreed",
    "export_agreed",
    "comment_kind",
    "manual_rung",
}
PANEL_KEYS = {
    "line", "group_lines", "contracts", "analogs", "excluded", "reference_zones", "reference_links", "parts_reference",
    "vat_dropped", "comment", "analog_columns", "zone_chain", "rule",
    "single_rate", "tender_work_type", "available_work_types", "other_types", "to_target",
}
TOLERANCE = D("1e-20")


def _no_float(text: str):
    raise AssertionError(f"в ответе дробный литерал JSON: {text}")


def _json(response) -> dict:
    """Разбор без `float`: любой дробный литерал роняет тест."""
    return json.loads(response.text, parse_float=_no_float)


def _url(tender, rnd, part) -> str:
    return f"/api/v1/tenders/{tender.id}/rounds/{rnd.id}/our-price/offers/{part.offer.id}"


def _get(client, tender, rnd, part, **params):
    return client.get(_url(tender, rnd, part), params=params)


def _ok(client, tender, rnd, part, **params) -> dict:
    response = _get(client, tender, rnd, part, **params)
    assert response.status_code == 200, response.text
    return _json(response)


def _panel_get(client, tender, rnd, part, item, **params):
    return client.get(f"{_url(tender, rnd, part)}/lines/{item.id}", params=params)


def _panel(client, tender, rnd, part, item, **params) -> dict:
    response = _panel_get(client, tender, rnd, part, item, **params)
    assert response.status_code == 200, response.text
    return _json(response)


def _dec(value: str | None) -> Decimal | None:
    return None if value is None else D(value)


def _pair(pair: dict | None) -> tuple[Decimal, Decimal | None] | None:
    return None if pair is None else (D(pair["net"]), _dec(pair["shown"]))


def _breakdown_part(line: dict) -> dict:
    """Строка панели без полей, которые есть только у панели: строки разбора их не несут."""
    panel_only = {"file_ours", "article", "to_freshest_pct", "to_contractor_pct"}
    return {key: value for key, value in line.items() if key not in panel_only}


def _line_of(body: dict, item) -> dict:
    (found,) = (line for line in body["lines"] if line["position_item_id"] == item.id)
    return found


def _offer_article(body: dict, stage_: Stage, cat: str) -> dict:
    (found,) = (a for a in body["articles"] if a["work_category_id"] == stage_.cats[cat].id)
    return found


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


_OWN = object()


def _put(stage_, proposal, cat, unit_cost, *, qty=D("10"), total=None, variant=_OWN, kind=None, family=None):
    """Строка в главе статьи `cat`; `variant=None` — без семьи и варианта, иначе
    вариант семьи сцены (по умолчанию её собственный), `family` — другая семья."""
    variant = stage_.variant if variant is _OWN else variant
    item = stage_.world.line(
        proposal,
        chapter=stage_.chapter(proposal, cat),
        unit_cost=unit_cost,
        total=unit_cost * qty if total is None else total,
        suggested=qty,
        quantity=qty,
        family=(family or stage_.family) if variant is not None else None,
        variant=variant,
        kind=kind,
    )
    stage_.db.execute(sa.delete(SemanticJob).where(SemanticJob.context_id == item.context_id))
    return item


def _history(stage_, unit_cost, *, vat=D("0"), rate_class="own", contractor=None, cat="R", **kwargs):
    """Договор истории с одной строкой; `rate_class="own"` — класс тендера."""
    contract = stage_.world.contract(
        area=D("1000"),
        rate_class=stage_.rate_class if rate_class == "own" else rate_class,
        contractor=contractor,
    )
    estimate, proposal = stage_.world.estimate(contract, vat_rate=vat)
    _put(stage_, proposal, cat, unit_cost, **kwargs)
    stage_.db.flush()
    return contract, estimate, proposal


def _as_rate(stage_, item):
    """Строка весом 1 в мерной единице без обычной ставки ключа — комплект по правилу; тесты ниже
    сравнивают её как ставку, поэтому фикстура ставит поправку «это ставка» (спека строк-сумм §3)."""
    stage_.db.add(LumpSumOverride(position_item_id=item.id, verdict="rate", set_by=stage_.world.admin.id))
    stage_.db.flush()


def _second_variant(stage_, text="80 мм"):
    param = stage_.db.execute(
        sa.select(FamilyParameter).where(FamilyParameter.schema_id == stage_.schema.id)
    ).scalar_one()
    return stage_.world.variant(stage_.family, stage_.schema, {1: stage_.world.value(param, text)})


def _other_family(stage_):
    """Вторая семья с вариантом, у которой в договорах ничего нет: `(семья, вариант)`."""
    family, schema = stage_.world.family("Семья Я")
    param = stage_.world.param(schema, 1, "Толщина")
    return family, stage_.world.variant(family, schema, {1: stage_.world.value(param, "50 мм")})


def _history_pair(stage_):
    """История класса: ставки 100 и 140 за единицу."""
    stage_.history(D("100"))
    stage_.history(D("140"))


def _scene(stage_):
    """История класса: ставки 100 и 140; КП участника (НДС 20 %): нетто 120 за единицу."""
    stage_.history(D("100"))
    stage_.history(D("140"))
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А")
    item = stage_.kp(part, D("144"))
    return rnd, part, item


def _system_scene(stage_, history_totals=(100000, 140000), kp_totals=(30000, 90000)):
    """Системы: история — ₽/м² 100 и 140 (площадь договоров 1000); КП без НДС с
    двумя системными строками одного варианта, суммы нетто 30 000 и 90 000."""
    for total in history_totals:
        _history(stage_, D("1"), total=D(total), kind="SYSTEM")
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
    items = [_put(stage_, part.proposal, "R", D("1"), total=D(total), kind="SYSTEM") for total in kp_totals]
    return rnd, part, items


# ---------------------------------------------------------------------------
#  Маршрут: отказы, доступ, чтение без записи, без float
# ---------------------------------------------------------------------------


class TestOfferRoute:
    def test_unknown_tender_is_404(self, member_client, stage):
        rnd, part, _ = _scene(stage)

        response = member_client.get(f"/api/v1/tenders/987654321/rounds/{rnd.id}/our-price/offers/{part.offer.id}")

        assert response.status_code == 404
        assert response.json()["detail"] == "Тендер 987654321 не найден."

    def test_round_of_another_tender_is_404(self, member_client, stage, factories):
        _, part, _ = _scene(stage)
        foreign = factories.TenderRoundFactory.create()

        assert _get(member_client, stage.tender, foreign, part).status_code == 404

    def test_unknown_offer_is_404(self, member_client, stage):
        rnd, _, _ = _scene(stage)

        response = member_client.get(f"/api/v1/tenders/{stage.tender.id}/rounds/{rnd.id}/our-price/offers/987654321")

        assert response.status_code == 404
        assert isinstance(response.json()["detail"], str)

    def test_offer_of_another_round_of_the_same_tender_is_404(self, member_client, stage):
        _, part, _ = _scene(stage)
        other = stage.round()

        assert _get(member_client, stage.tender, other, part).status_code == 404

    def test_offer_of_another_tender_is_404(self, member_client, stage, factories):
        rnd, _, _ = _scene(stage)
        foreign_offer = factories.OfferFactory.create()

        response = member_client.get(
            f"/api/v1/tenders/{stage.tender.id}/rounds/{rnd.id}/our-price/offers/{foreign_offer.id}"
        )

        assert response.status_code == 404

    def test_foreign_offer_with_a_series_is_404_not_422(self, member_client, stage, factories, db_session):
        series_id = fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)
        rnd = stage.round(held_on=None)
        foreign_offer = factories.OfferFactory.create()

        response = member_client.get(
            f"/api/v1/tenders/{stage.tender.id}/rounds/{rnd.id}/our-price/offers/{foreign_offer.id}",
            params={"inflation_series_id": series_id},
        )

        assert response.status_code == 404

    def test_participant_without_an_estimate_is_404(self, member_client, stage):
        rnd = stage.round()
        empty = stage.participant(rnd, "Подрядчик Б", estimate=False)

        assert _get(member_client, stage.tender, rnd, empty).status_code == 404

    def test_the_neighbour_with_an_estimate_is_200(self, member_client, stage):
        rnd = stage.round()
        stage.participant(rnd, "Подрядчик Б", estimate=False)
        part = stage.participant(rnd, "Подрядчик А")
        stage.kp(part, D("144"))

        assert _get(member_client, stage.tender, rnd, part).status_code == 200

    def test_member_reads(self, member_client, stage):
        """Только `member_client`: фикстуры ролей делят переопределение
        `get_current_user` одного приложения, и с `admin_client` в том же тесте
        запрос «от member» уходит от admin."""
        rnd, part, _ = _scene(stage)

        assert _get(member_client, stage.tender, rnd, part).status_code == 200

    def test_the_endpoint_writes_nothing(self, member_client, stage, db_session):
        rnd, part, _ = _scene(stage)
        with count_statements(db_session) as seen:
            assert _get(member_client, stage.tender, rnd, part).status_code == 200
            assert _get(member_client, stage.tender, rnd, part, inflation_series_id=987654321).status_code == 404

        writes = [s for s in seen if s.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))]
        assert seen and writes == []

    def test_response_has_no_float_literal(self, member_client, stage):
        rnd, part, _ = _scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)  # `_json` падает на любом дробном литерале

        assert body["lines"] and body["articles"]


# ---------------------------------------------------------------------------
#  Шапка разбора
# ---------------------------------------------------------------------------


class TestOfferHeader:
    def test_head_blocks_match_the_round_screen(self, member_client, stage):
        rnd, part, _ = _scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)
        round_body = _round_ok(member_client, stage.tender, rnd)

        assert set(body) == {
            "tender",
            "round",
            "progress",
            "history",
            "participants",
            "round_offers",
            "articles",
            "total",
            "categories",
            "node_totals",
            "lines",
            "vat_options",
            "tender_work_type",
            "available_work_types",
        }
        assert body["tender"] == round_body["tender"]
        assert body["round"] == round_body["round"]
        assert body["history"]["contracts"] == round_body["history"]["contracts"]
        assert body["participants"] == round_body["participants"]

    def test_history_is_shown_in_the_rate_of_this_participant(self, member_client, stage):
        """На экране этапа ставки двух участников разные — общая колонка в нетто; в
        разборе участник один, и история в его ставке."""
        stage.history(D("100"))
        rnd = stage.round()
        first = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        second = stage.participant(rnd, "Подрядчик Б", vat=D("0"))
        stage.kp(first, D("144"))
        stage.kp(second, D("120"))

        assert _round_ok(member_client, stage.tender, rnd)["history"]["shown_rate"] is None
        body = _ok(member_client, stage.tender, rnd, first)

        assert _dec(body["history"]["shown_rate"]) == D("20")
        (row,) = body["history"]["per_sqm"]
        assert (_dec(row["net"]), _dec(row["shown"])) == (D("1"), D("1.2"))

    def test_each_history_point_carries_the_contract_on_this_area_and_the_percent_of_kp(self, member_client, stage):
        stage.history(D("100"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        stage.kp(part, D("144"))

        body = _ok(member_client, stage.tender, rnd, part)

        (row,) = body["history"]["per_sqm"]
        area = D(str(stage.tender.object.area_total_sp))
        assert _pair(row["whole"]) == (D(row["net"]) * area, D(row["shown"]) * area)
        kp = D(body["participants"][0]["per_sqm"]["net"])
        assert abs(D(row["kp_pct"]) - (kp / D(row["net"]) - 1) * 100) < D("0.01")

    def test_history_points_follow_the_single_rate(self, member_client, stage):
        stage.history(D("100"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        stage.kp(part, D("144"))

        plain = _ok(member_client, stage.tender, rnd, part)["history"]["per_sqm"][0]
        single = _ok(member_client, stage.tender, rnd, part, single_rate="10")["history"]["per_sqm"][0]

        assert D(single["whole"]["shown"]) == D(single["whole"]["net"]) * D("1.1")
        assert (single["whole"]["net"], single["kp_pct"]) == (plain["whole"]["net"], plain["kp_pct"])

    def test_without_an_area_history_points_have_no_sum_and_no_percent(self, world, db_session, factories, member_client):
        stage = Stage(world, db_session, factories, area=None)
        stage.history(D("100"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        stage.kp(part, D("144"))

        (row,) = _ok(member_client, stage.tender, rnd, part)["history"]["per_sqm"]

        assert (row["whole"], row["kp_pct"]) == (None, None)

    def test_participant_with_an_unknown_base_has_no_shown_rate(self, member_client, stage):
        stage.history(D("100"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=None)
        stage.kp(part, D("144"))

        body = _ok(member_client, stage.tender, rnd, part)

        assert body["history"]["shown_rate"] is None
        assert body["history"]["per_sqm"][0]["shown"] is None

    def test_progress_counts_the_lines_of_this_kp_only(self, member_client, stage, db_session):
        rnd = stage.round()
        first = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        second = stage.participant(rnd, "Подрядчик Б", vat=D("0"))
        stage.world.chapter(first.proposal, None)  # глава — не строка
        running = stage.kp(first, D("100"), variant=False)
        stuck = stage.kp(first, D("100"), variant=False)
        stage.kp(first, D("100"), variant=False)  # ни сигнала, ни варианта
        stage.kp(first, D("100"))
        other = stage.kp(second, D("100"), variant=False)
        _job(db_session, "family_suggestion", "pending", context_id=running.context_id)
        _job(db_session, "family_suggestion", "error", context_id=stuck.context_id)
        _job(db_session, "family_suggestion", "pending", context_id=other.context_id)

        mine = _ok(member_client, stage.tender, rnd, first)["progress"]
        theirs = _ok(member_client, stage.tender, rnd, second)["progress"]

        assert mine == {"lines_total": 4, "in_progress": 1, "waiting_admin": 1}
        assert theirs == {"lines_total": 1, "in_progress": 1, "waiting_admin": 0}
        round_progress = _round_ok(member_client, stage.tender, rnd)["progress"]
        assert mine["lines_total"] + theirs["lines_total"] == round_progress["lines_total"] == 5
        assert mine["in_progress"] + theirs["in_progress"] == round_progress["in_progress"] == 2

    def test_all_lines_come_in_the_order_of_the_estimate_without_chapters(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        items = [stage.kp(part, D("100"), cat="R2" if index % 2 else "R") for index in range(7)]

        body = _ok(member_client, stage.tender, rnd, part)

        assert [line["position_item_id"] for line in body["lines"]] == [item.id for item in items]
        assert body["progress"]["lines_total"] == 7


# ---------------------------------------------------------------------------
#  Форма строки и деньги
# ---------------------------------------------------------------------------


class TestLineForm:
    def test_work_line_has_the_whole_form(self, member_client, stage):
        rnd, part, item = _scene(stage)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert set(line) == LINE_KEYS
        assert line["context_id"] == item.context_id
        assert line["unit_id"] == stage.world.unit_id
        assert line["suggestion_queue"] is None
        assert line["article_id"] == stage.cats["R"].id
        assert line["title"] == item.job_title_in_proposal
        assert line["unit"] == stage.db.get(UnitOfMeasure, item.unit_id).symbol
        assert _dec(line["quantity"]) == D("10")
        assert line["section_ref"] == (item.item_number_in_proposal or item.position_key_in_proposal)
        assert line["family"] == "Семья Т"
        assert line["variant_label"] == "Семья Т · 50 мм"
        assert line["state"] == "comparable"
        assert line["waiting_admin"] is False
        assert line["kind"] == "work"
        assert line["group"] is None
        assert line["unit_mismatch"] is None

    def test_article_id_is_the_root_of_the_article(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        first = stage.kp(part, D("100"), cat="R")
        second = stage.kp(part, D("100"), cat="R2")
        loose = stage.kp(part, D("100"), cat=None)

        body = _ok(member_client, stage.tender, rnd, part)

        assert _line_of(body, first)["article_id"] == stage.cats["R"].id
        assert _line_of(body, second)["article_id"] == stage.cats["R2"].id
        assert _line_of(body, loose)["article_id"] is None

    def test_money_fields_are_pairs_with_the_kp_rate(self, member_client, stage):
        rnd, part, item = _scene(stage)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        # нетто 120 за единицу, нетто 1200 за 10; ставка КП 20 %
        assert _pair(line["kp"]["unit_price"]) == (D("120"), D("144"))
        assert line["kp"]["total"] == {"net": "1200.00", "shown": "1440.00"}
        assert {k: _pair(v) for k, v in line["range"].items()} == {
            "min": (D("100"), D("120")),
            "max": (D("140"), D("168")),
            "median": (D("120"), D("144")),
        }
        assert _pair(line["lowest"]["value"]) == (D("100"), D("120"))
        assert line["lowest"]["from_all_classes"] is False
        assert line["position"] == "in"
        assert line["to_lowest"] == {"net": "200.00", "shown": "240.00"}
        assert line["over_lowest"] == {"net": "200.00", "shown": "240.00"}
        assert line["below"] is None

    def test_unit_rates_are_not_rounded_and_sums_are(self, member_client, stage):
        _history_pair(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144.5"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        net = line["kp"]["unit_price"]["net"]
        assert abs(D(net) - D("144.5") / D("1.2")) < TOLERANCE
        assert len(net.split(".")[1]) > 2
        sums = {"total": line["kp"]["total"], "to_ours": line["to_lowest"], "bargain": line["over_lowest"]}
        for field, pair in sums.items():
            for value in pair.values():
                assert len(value.split(".")[1]) == 2, (field, value)

    def test_range_and_our_rate_are_not_rounded(self, member_client, stage):
        """Ставки договоров с долями копейки: вилка и наша расценка отдаются как есть,
        квантование любого из четырёх полей меняет число."""
        stage.history(D("100.123"))
        stage.history(D("140.456"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("120"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["work_rung"]["no"] == 1
        assert {k: D(v["net"]) for k, v in line["range"].items()} == {
            "min": D("100.123"),
            "max": D("140.456"),
            "median": D("120.2895"),
        }
        assert D(line["lowest"]["value"]["net"]) == D("100.123")

    def test_our_rate_from_all_classes_is_flagged(self, member_client, stage, factories):
        """Договоров класса тендера на ступени нет — наша расценка по всем классам."""
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        _history(stage, D("100"), rate_class=other_class)
        _history(stage, D("140"), rate_class=other_class)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("120"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["work_rung"] == {"no": 3, "released": [], "nearest": [], "other_class": True, "zone_scope": "own"}
        assert _pair(line["lowest"]["value"]) == (D("100"), D("100"))
        assert line["lowest"]["from_all_classes"] is True

    def test_a_work_carries_the_work_ladder_and_no_system_rungs(self, member_client, stage):
        v2 = _second_variant(stage)
        stage.history(D("100"))
        stage.history(D("140"))
        _history(stage, D("60"), variant=v2)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["work_rung"] == {"no": 1, "released": [], "nearest": [], "other_class": False, "zone_scope": "own"}
        # ступени 4а — только у систем; у работы вариант v2 аналогом не бывает
        assert (line["rung"], line["rungs"]) == (None, [])
        assert line["analogs_count"] == 2

    def test_secondary_parameters_are_named_in_params(self, member_client, stage, world, db_session):
        from models import ContextParameterValue

        color = world.param(stage.schema, 3, "Цвет", role="secondary")
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"))
        db_session.add(
            ContextParameterValue(
                context_id=item.context_id,
                schema_id=stage.schema.id,
                parameter_id=color.id,
                value_id=world.value(color, "серый"),
                source="manual",
            )
        )
        db_session.flush()

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        secondary = [(p["name"], p["value"]) for p in line["params"] if p["role"] == "secondary"]
        assert secondary == [("Цвет", "серый")]

    def test_signed_difference_when_the_kp_is_under_our_rate(self, member_client, stage, factories):
        """Аналог 200, КП 150, объём 1: разница к самой низкой `-50`, в «выше самых низких»
        она не идёт, а ниже самой низкой расценки цена опускается: `below = -50`."""
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        _history(stage, D("200"))
        _history(stage, D("100"), rate_class=other_class)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("150"), qty=D("1"))
        _as_rate(stage, item)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        # ступень 1 — свой класс: аналог 200; договор чужого класса 100 на ступень не попадает
        assert line["work_rung"] == {"no": 1, "released": [], "nearest": [], "other_class": False, "zone_scope": "own"}
        assert _pair(line["lowest"]["value"]) == (D("200"), D("200"))
        assert {k: _pair(v) for k, v in line["range"].items()}["min"] == (D("200"), D("200"))
        assert line["to_lowest"] == {"net": "-50.00", "shown": "-50.00"}
        assert line["over_lowest"] == {"net": "0.00", "shown": "0.00"}
        assert line["below"] == {"net": "-50.00", "shown": "-50.00"}

    def test_price_under_the_minimum_gives_a_negative_below_and_a_zero_bargain(self, member_client, stage):
        _history_pair(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("96"))  # нетто 80 против минимума 100

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["position"] == "below"
        assert line["to_lowest"] == {"net": "-200.00", "shown": "-240.00"}
        assert line["over_lowest"] == {"net": "0.00", "shown": "0.00"}
        assert line["below"] == {"net": "-200.00", "shown": "-240.00"}

    def test_price_over_the_maximum_is_above(self, member_client, stage):
        _history_pair(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("192"))  # нетто 160 против максимума 140

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["position"] == "above"
        assert line["to_lowest"] == {"net": "600.00", "shown": "720.00"}
        assert line["below"] is None

    def test_unit_mismatch_keeps_a_signed_difference_but_no_bargain_or_below(self, member_client, stage):
        _history_pair(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("840"))  # нетто 700 против медианы 120

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["state"] == "unit_mismatch"
        assert line["to_lowest"] == {"net": "6000.00", "shown": "7200.00"}
        assert line["over_lowest"] is None
        assert line["below"] is None
        assert abs(D(line["unit_mismatch"]["kp_ratio"]) - D("5.8333333333333333333333333333")) < TOLERANCE
        assert line["unit_mismatch"]["contracts"] == []

    def test_an_outlier_among_the_analogs_does_not_make_the_line_a_unit_mismatch(self, member_client, stage):
        """Выброс среди аналогов в цифры не входит, а строку в «разные единицы» не переводит."""
        _history(stage, D("100"))
        _history(stage, D("110"))
        wide, _, _ = _history(stage, D("700"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("120"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["state"] == "comparable"
        assert line["unit_mismatch"] is None
        assert line["analogs_count"] == 3
        assert {k: _pair(v)[0] for k, v in line["range"].items()} == {
            "min": D("100"),
            "max": D("110"),
            "median": D("105"),
        }

    def test_all_outliers_is_a_unit_mismatch_without_numbers(self, member_client, stage):
        _history(stage, D("2"))
        _history(stage, D("100000"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("120"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["state"] == "unit_mismatch"
        assert line["unit_mismatch"]["all_outliers"] is True
        assert line["unit_mismatch"]["kp_ratio"] is None
        assert len(line["unit_mismatch"]["analogs"]) == 2
        assert line["unit_mismatch"]["contracts"] == []
        for key in ("range", "lowest", "freshest", "position", "to_lowest", "to_freshest", "to_lowest_unit", "to_freshest_unit", "over_lowest", "below"):
            assert line[key] is None, key
        assert line["target_kind"] is None

    def test_line_without_history_has_no_comparison(self, member_client, stage):
        stage.history(D("100"))
        family2, variant2 = _other_family(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = _put(stage, part.proposal, "R", D("100"), variant=variant2, family=family2)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["state"] == "no_history"
        assert line["no_history_reason"] == "no_family"
        assert (line["rung"], line["rungs"], line["work_rung"], line["analogs_count"]) == (None, [], None, 0)
        for key in ("range", "lowest", "freshest", "position", "to_lowest", "over_lowest", "below", "group", "unit_mismatch"):
            assert line[key] is None, key
        assert _pair(line["kp"]["unit_price"]) == (D("100"), D("100"))

    def test_line_without_a_variant_has_no_rung_and_no_rungs(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["state"] == "no_variant"
        assert (line["rung"], line["rungs"], line["family"], line["variant_label"]) == (None, [], None, None)
        assert line["kp"]["total"] == {"net": "1000.00", "shown": "1000.00"}

    def test_line_without_a_price_keeps_its_zero_money(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        item = stage.kp(part, D("0"), total=D("0"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["state"] == "no_price"
        assert line["kp"]["total"] == {"net": "0.00", "shown": "0.00"}
        assert _pair(line["kp"]["unit_price"]) == (D("0"), D("0"))
        assert (line["to_lowest"], line["over_lowest"], line["below"]) == (None, None, None)


# ---------------------------------------------------------------------------
#  Восемь состояний, «ждёт администратора», группы систем
# ---------------------------------------------------------------------------


class TestLineStates:
    def test_one_line_of_each_of_the_eight_states(self, member_client, world, db_session, factories):
        stage_ = Stage(world, db_session, factories, area=None)
        _history_pair(stage_)
        family2, variant2 = _other_family(stage_)
        rnd = stage_.round()
        part = stage_.participant(rnd, "Подрядчик А")
        expected = {
            "comparable": stage_.kp(part, D("144")),
            "unit_mismatch": stage_.kp(part, D("840")),
            "no_history": _put(stage_, part.proposal, "R", D("144"), variant=variant2, family=family2),
            "no_variant": stage_.kp(part, D("144"), variant=False),
            "no_price": stage_.kp(part, D("0"), total=D("0")),
            "in_progress": stage_.kp(part, D("144"), variant=False),
            "no_area": _put(stage_, part.proposal, "R", D("1"), total=D("5000"), kind="SYSTEM"),
        }
        _job(db_session, "family_suggestion", "pending", context_id=expected["in_progress"].context_id)
        blank = stage_.participant(rnd, "Подрядчик Б", vat=None)
        expected["unknown_vat_base"] = stage_.kp(blank, D("144"))

        states = {}
        for who in (part, blank):
            body = _ok(member_client, stage_.tender, rnd, who)
            states.update({line["position_item_id"]: line["state"] for line in body["lines"]})

        assert states == {item.id: state for state, item in expected.items()}
        assert len(set(states.values())) == 8

    def test_unknown_base_participant_is_200_with_blank_totals(self, member_client, stage):
        stage.history(D("100"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=None)
        first = stage.kp(part, D("144"))
        stage.kp(part, D("96"), cat="R2")

        body = _ok(member_client, stage.tender, rnd, part)

        (only,) = body["participants"]
        assert (only["state"], only["totals"]) == ("unknown_vat_base", None)
        assert len(body["lines"]) == 2
        assert {line["state"] for line in body["lines"]} == {"unknown_vat_base"}
        assert body["articles"]
        for article in (*body["articles"], body["total"]):
            assert (article["per_sqm"], article["whole"], article["ours_class_per_sqm"]) == (None, None, None)
        assert all(a["lines_totals"] is None for a in body["articles"])
        line = _line_of(body, first)
        assert (line["kp"]["unit_price"], line["kp"]["total"]) == (None, None)
        assert (line["rung"], line["rungs"], line["to_lowest"]) == (None, [], None)


class TestClassMedianPerSqm:
    """`participants[].class_median_per_sqm` — медиана договоров класса числом (спека §2.1)."""

    def test_odd_pool_is_the_middle_contract(self, member_client, stage):
        for cost in ("100", "200", "140"):
            stage.history(D(cost))  # ₽/м² 1.0, 2.0, 1.4
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stage.kp(part, D("150"))

        row = _participant(_ok(member_client, stage.tender, rnd, part), part)

        assert _pair(row["class_median_per_sqm"]) == (D("1.4"), D("1.4"))
        assert row["class_median_pct"] == "7.1"

    def test_even_pool_is_the_mean_of_the_two_middle_and_agrees_with_the_percent(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("140"))
        stage.history(D("150"))
        stage.history(D("500"))  # середина 1.4 и 1.5 — 1.45
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stage.kp(part, D("180"))  # 1.8

        row = _participant(_ok(member_client, stage.tender, rnd, part), part)

        median = _pair(row["class_median_per_sqm"])
        assert median == (D("1.45"), D("1.45"))
        own = D(row["per_sqm"]["net"])
        assert row["class_median_pct"] == pct_str((own / median[0] - 1) * 100) == "24.1"

    def test_single_rate_gives_the_shown_value_in_that_rate(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("140"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stage.kp(part, D("150"))

        row = _participant(_ok(member_client, stage.tender, rnd, part, single_rate="20"), part)

        assert _pair(row["class_median_per_sqm"]) == (D("1.2"), D("1.44"))

    def test_an_unknown_base_has_the_net_median_but_no_shown_without_a_single_rate(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("140"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=None)
        stage.kp(part, D("150"))

        row = _participant(_ok(member_client, stage.tender, rnd, part), part)

        assert row["state"] == "unknown_vat_base"
        assert _pair(row["class_median_per_sqm"]) == (D("1.2"), None)
        assert row["class_median_pct"] is None

    def test_an_unknown_base_with_a_single_rate_shows_the_median_in_it(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("140"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=None)
        stage.kp(part, D("150"))

        row = _participant(_ok(member_client, stage.tender, rnd, part, single_rate="20"), part)

        assert _pair(row["class_median_per_sqm"]) == (D("1.2"), D("1.44"))

    def test_an_object_without_area_has_the_median_but_no_percent(self, member_client, world, db_session, factories):
        stage_ = Stage(world, db_session, factories, area=None)
        stage_.history(D("100"))
        stage_.history(D("140"))
        rnd = stage_.round()
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
        stage_.kp(part, D("150"))

        row = _participant(_ok(member_client, stage_.tender, rnd, part), part)

        assert row["per_sqm_reason"] == "no_area"
        assert _pair(row["class_median_per_sqm"]) == (D("1.2"), D("1.2"))
        assert row["class_median_pct"] is None

    def test_no_class_contracts_gives_null(self, member_client, stage):
        stage.history(D("500"), rate_class=stage.f.RateClassFactory.create())  # чужой класс
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stage.kp(part, D("150"))

        row = _participant(_ok(member_client, stage.tender, rnd, part), part)

        assert row["class_median_per_sqm"] is None


class TestToLowestPct:
    """`line.to_lowest_pct` — процент к нашей самой низкой цене, строка `pct_str` без знака плюс (спека §2.2)."""

    @staticmethod
    def _work(stage_, member_client, kp_cost, **params):
        """Работа: история 100 и 140 (ставка 0 %), КП без НДС; цена КП за единицу `kp_cost`."""
        stage_.history(D("100"))
        stage_.history(D("140"))
        rnd = stage_.round()
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage_.kp(part, D(kp_cost))
        return _panel(member_client, stage_.tender, rnd, part, item, **params)["line"]

    def test_a_dearer_kp_has_a_percent_without_a_plus(self, member_client, stage):
        line = self._work(stage, member_client, "120")

        assert line["to_lowest_pct"] == "20.0"

    def test_a_cheaper_kp_has_a_negative_percent(self, member_client, stage):
        line = self._work(stage, member_client, "80")

        assert (line["state"], line["to_lowest_pct"]) == ("comparable", "-20.0")

    def test_an_equal_price_is_zero(self, member_client, stage):
        assert self._work(stage, member_client, "100")["to_lowest_pct"] == "0.0"

    def test_a_tiny_negative_difference_keeps_its_minus(self, member_client, stage):
        """99,96 против 100: −0,04 % печатается `-0.0` и на сервере не нормализуется."""
        assert self._work(stage, member_client, "99.96")["to_lowest_pct"] == "-0.0"

    def test_a_system_with_class_rates_is_counted_against_the_class_minimum(self, member_client, stage):
        _history(stage, D("1"), total=D("50000"), kind="SYSTEM", rate_class=stage.f.RateClassFactory.create())
        rnd, part, (small, large) = _system_scene(stage)  # класс: 100 и 140; группа КП — 120

        body = _ok(member_client, stage.tender, rnd, part)

        assert _line_of(body, small)["to_lowest_pct"] == _line_of(body, large)["to_lowest_pct"] == "20.0"

    def test_a_system_without_class_rates_is_counted_against_the_minimum_of_all_rates(self, member_client, stage):
        other = stage.f.RateClassFactory.create()
        for total in (50000, 80000):
            _history(stage, D("1"), total=D(total), kind="SYSTEM", rate_class=other)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = _put(stage, part.proposal, "R", D("1"), total=D("120000"), kind="SYSTEM")  # 120 за м²

        line = _panel(member_client, stage.tender, rnd, part, item)["line"]

        assert (line["state"], line["rung"]["level"], line["rung"]["scope"]) == ("comparable", "v", "all")
        assert line["to_lowest_pct"] == "140.0"  # (120 - 50) / 50

    def test_a_rung_change_in_the_panel_counts_against_the_new_minimum(self, member_client, stage):
        v2 = _second_variant(stage)
        _history(stage, D("1"), total=D("100000"), kind="SYSTEM")
        _history(stage, D("1"), total=D("140000"), kind="SYSTEM")
        _history(stage, D("1"), total=D("60000"), kind="SYSTEM", variant=v2)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        small = _put(stage, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
        _put(stage, part.proposal, "R", D("1"), total=D("90000"), kind="SYSTEM")

        auto = _panel(member_client, stage.tender, rnd, part, small)["line"]
        wide = _panel(member_client, stage.tender, rnd, part, small, level="f", scope="cls")["line"]

        assert auto["to_lowest_pct"] == "20.0"  # (120 - 100) / 100
        assert wide["to_lowest_pct"] == "100.0"  # (120 - 60) / 60

    def test_different_units_give_null(self, member_client, stage):
        line = self._work(stage, member_client, "840")  # в семь раз выше самой высокой

        assert (line["state"], line["to_lowest_pct"]) == ("unit_mismatch", None)

    def test_a_line_without_analogs_gives_null(self, member_client, stage):
        _history_pair(stage)
        family2, variant2 = _other_family(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = _put(stage, part.proposal, "R", D("144"), variant=variant2, family=family2)

        line = _panel(member_client, stage.tender, rnd, part, item)["line"]

        assert (line["state"], line["to_lowest_pct"]) == ("no_history", None)

    def test_the_percent_does_not_depend_on_the_single_rate(self, member_client, stage):
        rnd, part, item = _scene(stage)  # КП с НДС 20 %

        plain = _panel(member_client, stage.tender, rnd, part, item)["line"]
        single = _panel(member_client, stage.tender, rnd, part, item, single_rate="22")["line"]

        assert plain["to_lowest_pct"] == single["to_lowest_pct"] == "20.0"
        assert plain["to_lowest_unit"] != single["to_lowest_unit"]  # ставка показа действует, процент не меняется


class TestLineContextId:
    def test_line_without_variant_carries_its_context_id(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["context_id"] == item.context_id
        assert isinstance(line["context_id"], int)

    def test_line_without_membership_has_null_context_id(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        db_session.execute(sa.delete(ContextMember).where(ContextMember.position_item_id == item.id))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert (line["context_id"], line["unit_id"]) == (None, None)

    def test_line_carries_the_unit_of_its_catalog_row(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert line["unit_id"] == stage.world.unit_id
        assert isinstance(line["unit_id"], int)

    def test_panel_line_carries_the_same_context_id(self, member_client, stage):
        rnd, part, item = _scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["context_id"] == item.context_id
        assert panel["line"]["unit_id"] == stage.world.unit_id


class TestWaitingAdmin:
    def test_unresolved_suggestion_makes_a_no_variant_line_wait(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        waiting = stage.kp(part, D("100"), variant=False)
        quiet = stage.kp(part, D("100"), variant=False)
        _published(db_session, waiting.context_id, family_id=stage.family.id, confidence="0.5")

        body = _ok(member_client, stage.tender, rnd, part)

        line = _line_of(body, waiting)
        assert (line["state"], line["waiting_admin"]) == ("no_variant", True)
        assert line["suggestion_queue"] == "list"
        assert _line_of(body, quiet)["waiting_admin"] is False
        assert _line_of(body, quiet)["suggestion_queue"] is None
        assert body["progress"] == {"lines_total": 2, "in_progress": 0, "waiting_admin": 1}

    def test_a_new_family_suggestion_names_the_new_queue(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        _published(db_session, item.context_id, family_id=None, new_family_name="Иная семья")

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert (line["waiting_admin"], line["suggestion_queue"]) == (True, "new")

    def test_a_suggestion_the_queue_hides_does_not_make_the_line_wait(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        _published(db_session, item.context_id, family_id=stage.family.id, superseded=True)
        # Очередь скрывает ответ на прежний вход контекста (`answer_state = input`); ответ на
        # прежнюю настройку или список семей она показывает (спека пересмотра семей §3).
        _make_input_changed(db_session, item.context_id)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert (line["waiting_admin"], line["suggestion_queue"]) == (False, None)

    def test_a_stuck_job_without_a_suggestion_waits_but_has_nothing_open(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stuck = stage.kp(part, D("100"), variant=False)
        _job(db_session, "family_suggestion", "error", context_id=stuck.context_id)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), stuck)

        assert (line["waiting_admin"], line["suggestion_queue"]) == (True, None)

    def test_a_line_in_progress_does_not_claim_an_open_suggestion(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        _published(db_session, item.context_id, family_id=stage.family.id)
        _job(db_session, "family_suggestion", "pending", context_id=item.context_id)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert (line["state"], line["waiting_admin"], line["suggestion_queue"]) == ("in_progress", False, None)

    def test_a_line_in_progress_and_stuck_does_not_claim_an_open_suggestion(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        _published(db_session, item.context_id, family_id=stage.family.id)
        _job(db_session, "family_suggestion", "pending", context_id=item.context_id)
        _job(db_session, "family_suggestion", "error", context_id=item.context_id)

        line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert (line["state"], line["waiting_admin"], line["suggestion_queue"]) == ("in_progress", False, None)

    def test_no_variant_with_a_stuck_job_waits_for_the_admin(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stuck = stage.kp(part, D("100"), variant=False)
        quiet = stage.kp(part, D("100"), variant=False)
        _job(db_session, "family_suggestion", "error", context_id=stuck.context_id)

        body = _ok(member_client, stage.tender, rnd, part)

        assert _line_of(body, stuck)["waiting_admin"] is True
        assert _line_of(body, quiet)["waiting_admin"] is False
        assert body["progress"]["waiting_admin"] == 1

    def test_a_line_with_a_variant_does_not_wait_even_with_the_flag_up(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"))
        _job(db_session, "family_suggestion", "error", context_id=item.context_id)

        assert _line_of(_ok(member_client, stage.tender, rnd, part), item)["waiting_admin"] is False

    def test_a_line_in_progress_does_not_wait_even_with_a_stuck_job(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        _job(db_session, "family_suggestion", "pending", context_id=item.context_id)
        _job(db_session, "family_suggestion", "error", context_id=item.context_id)

        body = _ok(member_client, stage.tender, rnd, part)

        line = _line_of(body, item)
        assert (line["state"], line["waiting_admin"]) == ("in_progress", False)
        assert body["progress"] == {"lines_total": 1, "in_progress": 1, "waiting_admin": 0}

    def test_paused_claim_turns_a_live_job_into_waiting(self, member_client, stage, db_session):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)
        _job(db_session, "family_suggestion", "pending", context_id=item.context_id)
        _pause(db_session)

        body = _ok(member_client, stage.tender, rnd, part)

        line = _line_of(body, item)
        assert (line["state"], line["waiting_admin"]) == ("no_variant", True)
        assert body["progress"] == {"lines_total": 1, "in_progress": 0, "waiting_admin": 1}


class TestSystemGroups:
    def test_system_lines_of_one_family_form_a_group_with_shares(self, member_client, stage):
        rnd, part, (small, large) = _system_scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)

        first, second = _line_of(body, small), _line_of(body, large)
        assert (first["kind"], second["kind"]) == ("system", "system")
        assert (first["state"], second["state"]) == ("comparable", "comparable")
        for line, share in ((first, D("0.25")), (second, D("0.75"))):
            assert line["group"]["lines"] == 2
            assert D(line["group"]["share"]) == share
            assert _pair(line["group"]["kp_per_sqm"]) == (D("120"), D("120"))
        # группа: (120 - 100) * 1000 = 20 000; доли 0.25 и 0.75
        assert first["to_lowest"] == {"net": "5000.00", "shown": "5000.00"}
        assert second["to_lowest"] == {"net": "15000.00", "shown": "15000.00"}
        assert first["over_lowest"] == {"net": "5000.00", "shown": "5000.00"}
        assert first["rung"] == {"level": "v", "scope": "cls", "auto": True, "threshold_met": True}

    def test_group_money_uses_the_participant_rate(self, member_client, stage):
        for total in (100000, 140000):
            _history(stage, D("1"), total=D(total), kind="SYSTEM")
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("20"))
        gross = [_put(stage, part.proposal, "R", D("1"), total=D(t), kind="SYSTEM") for t in (36000, 108000)]

        line = _line_of(_ok(member_client, stage.tender, rnd, part), gross[0])

        # нетто 30 000 и 90 000: цена группы 120, ₽/м² в ставке КП — 144
        assert _pair(line["group"]["kp_per_sqm"]) == (D("120"), D("144"))
        assert line["to_lowest"] == {"net": "5000.00", "shown": "6000.00"}

    def test_group_price_and_share_are_not_rounded(self, member_client, stage):
        """Нетто строк 30 001,5 и 90 000: цена группы 120,0015 за м², доли — бесконечные
        дроби; квантование любой из них меняет число."""
        rnd, part, (small, _) = _system_scene(stage, kp_totals=("30001.5", "90000"))

        line = _line_of(_ok(member_client, stage.tender, rnd, part), small)

        assert D(line["group"]["kp_per_sqm"]["net"]) == D("120.0015")
        share = D(line["group"]["share"])
        assert abs(share - D("30001.5") / D("120001.5")) < TOLERANCE
        assert len(line["group"]["share"].split(".")[1]) > 2

    def test_group_is_present_on_a_system_line_without_history(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        lines = [_put(stage, part.proposal, "R", D("1"), total=D(t), kind="SYSTEM") for t in (30000, 90000)]

        body = _ok(member_client, stage.tender, rnd, part)

        for item, share in zip(lines, (D("0.25"), D("0.75")), strict=True):
            line = _line_of(body, item)
            assert line["state"] == "no_history"
            assert line["group"]["lines"] == 2
            assert D(line["group"]["share"]) == share
            assert _pair(line["group"]["kp_per_sqm"]) == (D("120"), D("120"))
            assert (line["to_lowest"], line["range"], line["lowest"]) == (None, None, None)

    def test_a_system_line_outside_every_group_has_no_group(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        priced = _put(stage, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
        free = _put(stage, part.proposal, "R", D("0"), total=D("0"), kind="SYSTEM")

        body = _ok(member_client, stage.tender, rnd, part)

        assert _line_of(body, priced)["group"] is not None
        outside = _line_of(body, free)
        assert (outside["state"], outside["kind"], outside["group"]) == ("no_price", "system", None)

    def test_a_work_line_never_has_a_group(self, member_client, stage):
        rnd, part, item = _scene(stage)

        assert _line_of(_ok(member_client, stage.tender, rnd, part), item)["group"] is None


# ---------------------------------------------------------------------------
#  Суммы: те же, что на экране этапа
# ---------------------------------------------------------------------------


def _totals_scene(stage_):
    """История 100 и 140. Статья R: нетто 120 и 130 (торг 200 и 300). Статья R2: нетто
    80 (ниже минимума) и 700 (разные единицы)."""
    stage_.history(D("100"))
    stage_.history(D("140"))
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А")
    stage_.kp(part, D("144"))
    stage_.kp(part, D("156"))
    stage_.kp(part, D("96"), cat="R2")
    stage_.kp(part, D("840"), cat="R2")
    return rnd, part


class TestTotals:
    def test_participant_totals_equal_the_round_screen_and_the_hand_numbers(self, member_client, stage):
        rnd, part = _totals_scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)
        round_body = _round_ok(member_client, stage.tender, rnd)

        (only,) = body["participants"]
        assert only["totals"] == _participant(round_body, part)["totals"]
        assert only["totals"] == {
            "over_lowest": {"net": "500.00", "shown": "600.00"},
            # у обоих договоров одна дата цены: самая свежая — по меньшей цене, то есть та же самая низкая
            "over_freshest": {"net": "500.00", "shown": "600.00"},
            "comparable_lines": 3,
            "freshest_lines": 3,
            "below": {"net": "-200.00", "shown": "-240.00"},
            "below_lines": 1,
            "unit_mismatch_lines": 1,
            "unit_mismatch_amount": {"net": "7000.00", "shown": "8400.00"},
            "not_comparable": {"total": {"net": "0.00", "shown": "0.00"}, "by_state": {}},
            "comparable_amount": {"net": "3300.00", "shown": "3960.00"},
            "kp_total": {"net": "10300.00", "shown": "12360.00"},
            "outside_lines": {"net": "0.00", "shown": "0.00"},
        }

    def test_lines_totals_of_an_article_sum_the_lines_of_that_article(self, member_client, stage):
        rnd, part = _totals_scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)

        zero = {"net": "0.00", "shown": "0.00"}
        assert _offer_article(body, stage, "R")["lines_totals"] == {
            "over_lowest": {"net": "500.00", "shown": "600.00"},
            "over_freshest": {"net": "500.00", "shown": "600.00"},
            "comparable_lines": 2,
            "freshest_lines": 2,
            "below": zero,
            "below_lines": 0,
            "unit_mismatch_lines": 0,
            "unit_mismatch_amount": zero,
            "not_comparable": {"total": zero, "by_state": {}},
            "comparable_amount": {"net": "2500.00", "shown": "3000.00"},
            "kp_total": None,
            "outside_lines": None,
        }
        assert _offer_article(body, stage, "R2")["lines_totals"] == {
            "over_lowest": zero,
            "over_freshest": zero,
            "comparable_lines": 1,
            "freshest_lines": 1,
            "below": {"net": "-200.00", "shown": "-240.00"},
            "below_lines": 1,
            "unit_mismatch_lines": 1,
            "unit_mismatch_amount": {"net": "7000.00", "shown": "8400.00"},
            "not_comparable": {"total": zero, "by_state": {}},
            "comparable_amount": {"net": "800.00", "shown": "960.00"},
            "kp_total": None,
            "outside_lines": None,
        }

    def test_not_comparable_amounts_are_summed_by_state_in_lines_totals(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        stage.kp(part, D("100"), variant=False)
        stage.kp(part, D("50"), variant=False, qty=D("2"))

        body = _ok(member_client, stage.tender, rnd, part)

        assert _offer_article(body, stage, "R")["lines_totals"]["not_comparable"] == {
            "total": {"net": "1100.00", "shown": "1100.00"},
            "by_state": {"no_variant": {"lines": 2, "amount": {"net": "1100.00", "shown": "1100.00"}}},
        }

    def test_article_fields_equal_the_cell_of_the_round_screen(self, member_client, stage):
        rnd, part = _totals_scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)
        round_body = _round_ok(member_client, stage.tender, rnd)

        assert [a["work_category_id"] for a in body["articles"]] == [stage.cats["R"].id, stage.cats["R2"].id]
        for cat in ("R", "R2"):
            mine, theirs = _offer_article(body, stage, cat), _cell(_article(round_body, stage, cat), part)
            for key in ("per_sqm", "whole", "unit_mismatch_lines", "ours_class_per_sqm"):
                assert mine[key] == theirs[key], (cat, key)
            round_article = _article(round_body, stage, cat)
            assert {k: mine[k] for k in ("code", "title", "sort_order")} == {
                k: round_article[k] for k in ("code", "title", "sort_order")
            }
        # нетто статьи R: 1200 + 1300 = 2500 на 1000 м²
        assert _pair(_offer_article(body, stage, "R")["per_sqm"]) == (D("2.5"), D("3"))

    def test_total_row_is_flat_and_equals_the_round_cell(self, member_client, stage):
        rnd, part = _totals_scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)
        round_cell = _cell(_round_ok(member_client, stage.tender, rnd)["total"], part)

        total = body["total"]
        assert (total["work_category_id"], total["title"]) == (None, "Итого на м² объекта")
        for key in ("per_sqm", "whole", "unit_mismatch_lines", "ours_class_per_sqm"):
            assert total[key] == round_cell[key], key
        assert "lines_totals" not in total

    def test_lines_of_a_group_split_between_articles_sum_to_the_participant_total(self, member_client, stage):
        for total in (100000, 140000):
            _history(stage, D("1"), total=D(total), kind="SYSTEM")
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        _put(stage, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
        _put(stage, part.proposal, "R2", D("1"), total=D("90000"), kind="SYSTEM")

        body = _ok(member_client, stage.tender, rnd, part)

        shares = [D(_offer_article(body, stage, cat)["lines_totals"]["over_lowest"]["net"]) for cat in ("R", "R2")]
        assert shares == [D("5000.00"), D("15000.00")]
        assert D(body["participants"][0]["totals"]["over_lowest"]["net"]) == sum(shares)

    def test_unit_mismatch_lines_of_the_article_count_only_that_article(self, member_client, stage):
        rnd, part = _totals_scene(stage)

        body = _ok(member_client, stage.tender, rnd, part)

        assert _offer_article(body, stage, "R2")["unit_mismatch_lines"] == 1
        assert _offer_article(body, stage, "R")["unit_mismatch_lines"] == 0
        assert body["total"]["unit_mismatch_lines"] == 1


# ---------------------------------------------------------------------------
#  Панель строки: авто, предпросмотр ступени, отказ ступени
# ---------------------------------------------------------------------------


ZONE_CHAIN_KEYS = {
    "id", "titles", "zone", "zone_source", "decided_at", "rows_kp", "rows_contracts",
    "model_state", "model_answer", "threshold",
}


class TestLinePanelZoneChain:
    def test_work_panel_carries_the_chain_of_its_line_in_the_spec_shape(self, member_client, stage):
        rnd, part, item = _scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, item)

        chain = panel["zone_chain"]
        assert chain["id"] == panel["line"]["section_chain_id"]
        assert set(chain) == ZONE_CHAIN_KEYS
        assert chain["zone"] == "whole" and chain["zone_source"] == "rule"
        assert chain["model_state"] is None and chain["threshold"] == "0.95"
        assert "zone_chain" not in panel["line"]

    def test_chain_counts_the_rows_of_all_estimates(self, member_client, stage):
        rnd, part, item = _scene(stage)

        chain = _panel(member_client, stage.tender, rnd, part, item)["zone_chain"]

        # две строки истории (договоры) и одна строка КП в общей цепочке сцены
        assert (chain["rows_kp"], chain["rows_contracts"]) == (1, 2)

    def test_system_panel_has_no_zone_chain(self, member_client, stage, db_session):
        rnd, part, items = _system_scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, items[0])

        stored = db_session.execute(
            sa.select(PositionItem.section_chain_id).where(PositionItem.id == items[0].id)
        ).scalar_one()
        assert stored is not None
        assert panel["line"]["kind"] == "system"
        assert panel["zone_chain"] is None

    def test_work_line_without_a_chain_is_200_with_a_null_zone_chain(
        self, member_client, stage, db_session
    ):
        rnd, part, item = _scene(stage)
        db_session.execute(
            sa.update(PositionItem).where(PositionItem.id == item.id).values(section_chain_id=None)
        )
        db_session.flush()

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["kind"] == "work"
        assert panel["line"]["section_chain_id"] is None
        assert panel["zone_chain"] is None


class TestLinePanelAuto:
    def test_panel_has_the_four_blocks_and_the_same_line_as_the_breakdown(self, member_client, stage):
        rnd, part, item = _scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, item)
        offer_line = _line_of(_ok(member_client, stage.tender, rnd, part), item)

        assert set(panel) == PANEL_KEYS
        assert "file_ours" in panel["line"]
        assert "file_ours" not in offer_line
        assert _breakdown_part(panel["line"]) == offer_line
        assert json.dumps(_breakdown_part(panel["line"]), sort_keys=False) == json.dumps(offer_line, sort_keys=False)
        assert panel["group_lines"] == []

    def test_panel_line_equals_the_breakdown_line_for_every_state(self, member_client, world, db_session, factories):
        stage_ = Stage(world, db_session, factories, area=None)
        stage_.history(D("100"))
        stage_.history(D("140"))
        rnd = stage_.round()
        part = stage_.participant(rnd, "Подрядчик А")
        items = [
            stage_.kp(part, D("144")),
            stage_.kp(part, D("840")),
            stage_.kp(part, D("144"), variant=False),
            stage_.kp(part, D("0"), total=D("0")),
            _put(stage_, part.proposal, "R", D("1"), total=D("5000"), kind="SYSTEM"),
        ]
        body = _ok(member_client, stage_.tender, rnd, part)

        for item in items:
            panel = _panel(member_client, stage_.tender, rnd, part, item)
            assert _breakdown_part(panel["line"]) == _line_of(body, item), item.id

    def test_analogs_of_the_work_carry_the_analog_card(self, member_client, stage):
        own = stage.participant(stage.round(), "Подрядчик Я")
        low, _, _ = _history(stage, D("100"), contractor=own.contractor)
        high, _, _ = _history(stage, D("140"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", package=own.offer.package)
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["contracts"] == [] and panel["group_lines"] == []
        first, second = panel["analogs"]
        assert set(first) == {
            "analog_id",
            "contract_id",
            "object_title",
            "number",
            "year",
            "period",
            "rate_class",
            "contractor_id",
            "contractor_title",
            "section_titles",
            "article",
            "chapter_path",
            "title",
            "unit",
            "price",
            "nominal",
            "is_lowest",
            "is_freshest",
            "outlier_ratio",
            "with_this_contractor",
            "place_match",
            "zone",
            "selectable",
            "released_values",
            "suspicion",
            "not_error",
        }
        assert first["contract_id"] == low.id
        assert first["object_title"] == low.object.title
        assert first["number"] == low.contract_number
        assert (first["year"], first["period"]) == (2025, "2025-04")
        assert first["rate_class"] == {"id": stage.rate_class.id, "title": "Класс Т"}
        assert first["contractor_id"] == low.contractor_id
        assert first["contractor_title"] == own.contractor.title
        assert second["contractor_title"] == high.contractor.title
        assert first["section_titles"] == ["Общий раздел"]
        assert first["unit"] == stage.db.get(UnitOfMeasure, stage.world.unit_id).symbol
        assert first["zone"] == "whole"
        assert first["title"]
        assert _pair(first["price"]) == (D("100"), D("120"))
        assert _pair(first["nominal"]) == (D("100"), D("120"))
        assert (first["is_lowest"], first["with_this_contractor"], first["outlier_ratio"], first["selectable"]) == (
            True,
            True,
            None,
            True,
        )
        assert second["contract_id"] == high.id
        assert _pair(second["price"]) == (D("140"), D("168"))
        assert (second["is_lowest"], second["with_this_contractor"]) == (False, False)

    def test_only_one_analog_is_the_lowest_even_when_prices_are_equal(self, member_client, stage):
        _history(stage, D("100"))
        _history(stage, D("100"))
        _history(stage, D("140"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("120"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert [a["is_lowest"] for a in panel["analogs"]].count(True) == 1
        lowest = next(a for a in panel["analogs"] if a["is_lowest"])
        assert panel["line"]["lowest"]["analog_id"] == lowest["analog_id"]
        assert panel["line"]["lowest"]["contract_id"] == lowest["contract_id"]

    def test_the_reference_holds_only_the_analogs_of_the_chosen_rung(self, member_client, stage, factories):
        """Ступень 1 — свой класс: договор чужого класса дешевле, но он ступенью ниже и в справке его нет."""
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        ours, _, _ = _history(stage, D("200"))
        _history(stage, D("100"), rate_class=other_class)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("150"), qty=D("1"))
        _as_rate(stage, item)

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert _pair(panel["line"]["lowest"]["value"]) == (D("200"), D("200"))
        assert [a["contract_id"] for a in panel["analogs"]] == [ours.id]

    def test_an_outlier_analog_is_shown_with_its_ratio_and_cannot_be_selected(self, member_client, stage):
        first, _, _ = _history(stage, D("100"))
        _history(stage, D("110"))
        wide, _, _ = _history(stage, D("700"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("120"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        by_contract = {a["contract_id"]: a for a in panel["analogs"]}
        assert [a["outlier_ratio"] is None for cid, a in by_contract.items() if cid != wide.id] == [True, True]
        assert abs(D(by_contract[wide.id]["outlier_ratio"]) - D("6.6666666666666666666666666667")) < TOLERANCE
        assert [a["selectable"] for a in panel["analogs"] if a["contract_id"] == wide.id] == [False]
        assert all(a["selectable"] for a in panel["analogs"] if a["contract_id"] != wide.id)
        assert by_contract[first.id]["is_lowest"] is True

    def test_line_that_did_not_reach_the_ladder_has_no_contracts_but_names_the_dropped_ones(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        silent = stage.kp(part, D("100"), variant=False)
        dropped, _, _ = _history(stage, D("100"), vat=None)  # единственный договор семьи выпал по базе НДС
        lonely = stage.kp(part, D("100"))

        panels = {item.id: _panel(member_client, stage.tender, rnd, part, item) for item in (silent, lonely)}

        for panel in panels.values():
            assert panel["line"]["rung"] is None
            assert (panel["contracts"], panel["group_lines"]) == ([], [])
        # строка без варианта ключа не имеет, называть нечего; у строки с ключом причина названа
        assert panels[silent.id]["vat_dropped"] == []
        assert [d["contract_id"] for d in panels[lonely.id]["vat_dropped"]] == [dropped.id]

    def test_unknown_base_participant_gets_a_panel_without_contracts(self, member_client, stage):
        stage.history(D("100"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=None)
        item = stage.kp(part, D("100"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["state"] == "unknown_vat_base"
        assert (panel["contracts"], panel["vat_dropped"]) == ([], [])

    def test_system_panel_lists_the_group_lines_and_the_group_contracts(self, member_client, stage):
        rnd, part, (small, large) = _system_scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, small)
        body = _ok(member_client, stage.tender, rnd, part)

        assert [line["position_item_id"] for line in panel["group_lines"]] == [small.id, large.id]
        assert panel["group_lines"] == [_line_of(body, small), _line_of(body, large)]
        assert [_pair(c["rate"]) for c in panel["contracts"]] == [(D("100"), D("100")), (D("140"), D("140"))]
        assert [c["is_lower_bound"] for c in panel["contracts"]] == [True, False]

    def test_group_lines_hold_every_group_line_of_the_family(self, member_client, stage):
        """Строки одной семьи на разных вариантах — разные группы: в `group_lines`
        попадают строки всех групп семьи, каждая в полной форме со своим `group`;
        системная строка без цены и строка другой семьи не входят."""
        v2 = _second_variant(stage)
        for total in (100000, 140000):
            _history(stage, D("1"), total=D(total), kind="SYSTEM")
            _history(stage, D("1"), total=D(total), kind="SYSTEM", variant=v2)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        mine = _put(stage, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
        mate = _put(stage, part.proposal, "R", D("1"), total=D("90000"), kind="SYSTEM")
        apart = _put(stage, part.proposal, "R", D("1"), total=D("50000"), kind="SYSTEM", variant=v2)
        _put(stage, part.proposal, "R", D("0"), total=D("0"), kind="SYSTEM")  # без цены: вне групп
        family2, variant2 = _other_family(stage)
        _put(stage, part.proposal, "R", D("1"), total=D("7000"), kind="SYSTEM", variant=variant2, family=family2)

        panel = _panel(member_client, stage.tender, rnd, part, mine)
        other = _panel(member_client, stage.tender, rnd, part, apart)
        body = _ok(member_client, stage.tender, rnd, part)

        expected = [mine.id, mate.id, apart.id]
        assert [line["position_item_id"] for line in panel["group_lines"]] == expected
        assert [line["position_item_id"] for line in other["group_lines"]] == expected
        assert panel["group_lines"] == [_line_of(body, item) for item in (mine, mate, apart)]
        groups = [line["group"]["lines"] for line in panel["group_lines"]]
        assert groups == [2, 2, 1]

    def test_panel_is_404_for_unknown_foreign_and_chapter_lines(self, member_client, stage, factories):
        rnd, part, item = _scene(stage)
        neighbour = stage.participant(rnd, "Подрядчик Б", vat=D("0"))
        foreign_line = stage.kp(neighbour, D("100"))
        chapter = stage.chapter(part.proposal, "R")

        class _Item:
            id = 987654321

        assert _panel_get(member_client, stage.tender, rnd, part, _Item).status_code == 404
        assert _panel_get(member_client, stage.tender, rnd, part, foreign_line).status_code == 404
        assert _panel_get(member_client, stage.tender, rnd, part, chapter).status_code == 404
        assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 200

    def test_panel_of_a_line_of_another_round_is_404(self, member_client, stage):
        rnd, part, _ = _scene(stage)
        other_round = stage.round()
        elsewhere = stage.participant(other_round, "Подрядчик В", vat=D("0"))
        item = stage.kp(elsewhere, D("100"))

        assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 404
        assert _panel_get(member_client, stage.tender, rnd, elsewhere, item).status_code == 404

    def test_panel_of_a_participant_without_an_estimate_is_404(self, member_client, stage):
        rnd, _, item = _scene(stage)
        empty = stage.participant(rnd, "Подрядчик Б", estimate=False)

        assert _panel_get(member_client, stage.tender, rnd, empty, item).status_code == 404

    def test_member_reads_the_panel(self, member_client, stage):
        rnd, part, item = _scene(stage)

        assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 200

    def test_the_panel_writes_nothing(self, member_client, stage, db_session):
        rnd, part, item = _scene(stage)
        with count_statements(db_session) as seen:
            assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 200
            assert _panel_get(member_client, stage.tender, rnd, part, item, level="f", scope="all").status_code == 422
            assert _panel_get(member_client, stage.tender, rnd, part, item, level="x", scope="all").status_code == 422

        writes = [s for s in seen if s.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))]
        assert seen and writes == []

    def test_panel_has_no_float_literal(self, member_client, stage):
        rnd, part, item = _scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["analogs"]  # `_json` падает на любом дробном литерале


class TestRungPreview:
    def test_a_work_preview_is_refused_because_a_work_has_no_rungs(self, member_client, stage):
        rnd, part, item = _scene(stage)
        before = _ok(member_client, stage.tender, rnd, part)

        response = _panel_get(member_client, stage.tender, rnd, part, item, level="v", scope="cls")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "unknown_rung"
        assert _ok(member_client, stage.tender, rnd, part) == before

    def test_system_preview_moves_the_whole_family_group(self, member_client, stage):
        v2 = _second_variant(stage)
        _history(stage, D("1"), total=D("100000"), kind="SYSTEM")
        _history(stage, D("1"), total=D("140000"), kind="SYSTEM")
        _history(stage, D("1"), total=D("60000"), kind="SYSTEM", variant=v2)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        small = _put(stage, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
        large = _put(stage, part.proposal, "R", D("1"), total=D("90000"), kind="SYSTEM")

        auto = _panel(member_client, stage.tender, rnd, part, small)
        wide = _panel(member_client, stage.tender, rnd, part, small, level="f", scope="cls")
        other_line = _panel(member_client, stage.tender, rnd, part, large, level="f", scope="cls")

        assert auto["line"]["rung"]["auto"] is True
        assert wide["line"]["rung"] == {"level": "f", "scope": "cls", "auto": False, "threshold_met": True}
        assert sorted(_pair(c["rate"])[0] for c in wide["contracts"]) == [D("60"), D("100"), D("140")]
        # группа: (120 - 60) * 1000 = 60 000; доля 0.25
        assert wide["line"]["to_lowest"] == {"net": "15000.00", "shown": "15000.00"}
        assert [line["position_item_id"] for line in wide["group_lines"]] == [small.id, large.id]
        # предпросмотр у системной строки — для всей семьи: у соседней строки та же ступень
        assert other_line["line"]["rung"] == wide["line"]["rung"]
        assert other_line["line"]["to_lowest"] == {"net": "45000.00", "shown": "45000.00"}

    @pytest.mark.parametrize(
        "params",
        [
            pytest.param({"level": "v"}, id="level-only"),
            pytest.param({"scope": "cls"}, id="scope-only"),
            pytest.param({"level": "x", "scope": "cls"}, id="bad-level"),
            pytest.param({"level": "v", "scope": "x"}, id="bad-scope"),
            pytest.param({"level": "V", "scope": "cls"}, id="upper-level"),
            pytest.param({"level": "", "scope": ""}, id="empty-both"),
            pytest.param({"level": "v", "scope": ""}, id="empty-scope"),
            pytest.param({"level": "p", "scope": "cls"}, id="p-cls-without-a-second-main"),
            pytest.param({"level": "p", "scope": "all"}, id="p-all-without-a-second-main"),
        ],
    )
    def test_unknown_rung_inputs_are_one_422_code(self, member_client, stage, params):
        rnd, part, item = _scene(stage)

        response = _panel_get(member_client, stage.tender, rnd, part, item, **params)

        assert response.status_code == 422
        detail = response.json()["detail"]
        assert detail["code"] == "unknown_rung"
        assert isinstance(detail["message"], str) and detail["message"]

    @pytest.mark.parametrize("level", ["v", "p", "f"])
    @pytest.mark.parametrize("scope", ["cls", "all"])
    def test_every_pair_is_unknown_rung_for_a_work(self, member_client, stage, level, scope):
        rnd, part, item = _scene(stage)

        response = _panel_get(member_client, stage.tender, rnd, part, item, level=level, scope=scope)

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "unknown_rung"

    def test_line_without_a_key_has_no_rung_to_choose(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("100"), variant=False)

        response = _panel_get(member_client, stage.tender, rnd, part, item, level="v", scope="cls")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "unknown_rung"
        assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 200

    def test_line_that_did_not_reach_the_ladder_has_no_rung_to_choose(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = stage.kp(part, D("0"), total=D("0"))  # ключ есть, цена не проходит

        response = _panel_get(member_client, stage.tender, rnd, part, item, level="v", scope="cls")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "unknown_rung"

    def test_unknown_rung_of_a_missing_line_stays_404(self, member_client, stage):
        rnd, part, _ = _scene(stage)

        class _Item:
            id = 987654321

        assert _panel_get(member_client, stage.tender, rnd, part, _Item, level="x", scope="cls").status_code == 404


# ---------------------------------------------------------------------------
#  Выпавшие из-за базы НДС договоры
# ---------------------------------------------------------------------------


class TestVatDropped:
    def test_a_contract_with_an_unknown_base_is_dropped_not_listed(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("140"))
        dropped, _, _ = _history(stage, D("120"), vat=None)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert dropped.id not in {c["contract_id"] for c in panel["contracts"]}
        assert panel["vat_dropped"] == [
            {
                "contract_id": dropped.id,
                "object_title": dropped.object.title,
                "number": dropped.contract_number,
                "year": 2025,
            }
        ]

    def test_without_dropped_contracts_the_list_is_empty(self, member_client, stage):
        rnd, part, item = _scene(stage)

        assert _panel(member_client, stage.tender, rnd, part, item)["vat_dropped"] == []

    def test_a_dropped_contract_of_another_class_is_named_only_when_the_other_class_rung_is_chosen(
        self, member_client, stage, factories
    ):
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        stage.history(D("100"))
        stage.history(D("140"))
        foreign, _, _ = _history(stage, D("120"), vat=None, rate_class=other_class)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        own_rung = _panel(member_client, stage.tender, rnd, part, item)

        assert own_rung["line"]["work_rung"]["no"] == 1
        assert own_rung["vat_dropped"] == []

    def test_a_dropped_contract_is_named_on_the_chosen_other_class_rung(self, member_client, stage, factories):
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        _history(stage, D("100"), rate_class=other_class)
        foreign, _, _ = _history(stage, D("120"), vat=None, rate_class=other_class)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["work_rung"] == {"no": 3, "released": [], "nearest": [], "other_class": True, "zone_scope": "own"}
        assert [d["contract_id"] for d in panel["vat_dropped"]] == [foreign.id]

    def test_a_dropped_contract_of_another_variant_is_not_on_the_variant_rung(self, member_client, stage):
        stage.history(D("100"))
        stage.history(D("140"))
        _history(stage, D("120"), vat=None, variant=_second_variant(stage))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        assert _panel(member_client, stage.tender, rnd, part, item)["vat_dropped"] == []

    def test_without_a_rung_the_dropped_contract_of_the_key_is_still_named(self, member_client, stage):
        dropped, _, _ = _history(stage, D("120"), vat=None)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["state"] == "no_history"
        assert panel["line"]["rung"] is None
        assert [d["contract_id"] for d in panel["vat_dropped"]] == [dropped.id]

    def test_without_a_rung_and_without_dropped_contracts_the_list_is_empty(self, member_client, stage):
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["state"] == "no_history"
        assert panel["vat_dropped"] == []

    def test_without_a_rung_a_dropped_contract_of_another_variant_is_not_named_without_released_params(
        self, member_client, stage
    ):
        """Другой вариант той же семьи — аналог только по ступеням 2 и 4, а у семьи сцены отпускаемых
        параметров нет: такого договора ни в одной ступени нет, называть нечего."""
        _history(stage, D("120"), vat=None, variant=_second_variant(stage))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["state"] == "no_history"
        assert panel["vat_dropped"] == []

    def test_without_a_rung_a_dropped_contract_of_another_class_is_named_only_from_the_all_scope(
        self, member_client, stage, factories
    ):
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        foreign, _, _ = _history(stage, D("120"), vat=None, rate_class=other_class)
        own_elsewhere, _, _ = _history(stage, D("120"), vat=None, variant=_second_variant(stage))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        # на ступени «вариант, класс» выпавших нет, на «вариант, все классы» — один чужого класса;
        # договор своего класса другого варианта лежит на ступени ниже и не называется
        assert panel["line"]["state"] == "no_history"
        assert [d["contract_id"] for d in panel["vat_dropped"]] == [foreign.id]
        assert own_elsewhere.id not in {d["contract_id"] for d in panel["vat_dropped"]}

    def test_without_a_rung_the_class_rung_names_only_the_tender_class(self, member_client, stage, factories):
        """Без ступени охват класса тот же, что у ступени: на ключе варианта выпали
        договоры обоих классов — ступень «вариант, класс» называет только свой."""
        other_class = factories.RateClassFactory.create(title="Класс Ч")
        own, _, _ = _history(stage, D("120"), vat=None)
        foreign, _, _ = _history(stage, D("120"), vat=None, rate_class=other_class)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        panel = _panel(member_client, stage.tender, rnd, part, item)

        assert panel["line"]["state"] == "no_history"
        assert [d["contract_id"] for d in panel["vat_dropped"]] == [own.id]
        assert foreign.id not in {d["contract_id"] for d in panel["vat_dropped"]}

    def test_other_states_without_a_rung_do_not_name_dropped_contracts(self, member_client, stage):
        _history(stage, D("120"), vat=None)
        rnd = stage.round()
        unknown_base = stage.participant(rnd, "Подрядчик А", vat=None)
        base_item = stage.kp(unknown_base, D("144"))
        priced = stage.participant(rnd, "Подрядчик Б")
        no_price_item = stage.kp(priced, D("0"), total=D("0"))

        base_panel = _panel(member_client, stage.tender, rnd, unknown_base, base_item)
        price_panel = _panel(member_client, stage.tender, rnd, priced, no_price_item)

        assert base_panel["line"]["state"] == "unknown_vat_base"
        assert price_panel["line"]["state"] == "no_price"
        assert base_panel["vat_dropped"] == []
        assert price_panel["vat_dropped"] == []

    def test_no_area_and_in_progress_lines_with_a_key_do_not_name_dropped_contracts(
        self, member_client, world, db_session, factories
    ):
        """Остальные состояния без ступени — тем же правилом: у системной строки без
        площади объекта и у строки с живым заданием каталога ключ есть, выпавшие
        договоры этого ключа есть, но причина «не сравнили» не в истории."""
        stage_ = Stage(world, db_session, factories, area=None)
        _history(stage_, D("1"), total=D("120000"), kind="SYSTEM", vat=None)
        _history(stage_, D("120"), vat=None)
        rnd = stage_.round()
        part = stage_.participant(rnd, "Подрядчик А")
        system = _put(stage_, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
        busy = stage_.kp(part, D("144"))
        _job(db_session, "family_suggestion", "pending", context_id=busy.context_id)
        db_session.flush()

        system_panel = _panel(member_client, stage_.tender, rnd, part, system)
        busy_panel = _panel(member_client, stage_.tender, rnd, part, busy)

        assert (system_panel["line"]["state"], system_panel["line"]["rung"]) == ("no_area", None)
        assert (busy_panel["line"]["state"], busy_panel["line"]["rung"]) == ("in_progress", None)
        assert system_panel["vat_dropped"] == []
        assert busy_panel["vat_dropped"] == []

    def test_system_panel_lists_the_dropped_contracts_of_the_group_key(self, member_client, stage):
        dropped, _, _ = _history(stage, D("1"), total=D("120000"), kind="SYSTEM", vat=None)
        rnd, part, (small, _) = _system_scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, small)

        assert [d["contract_id"] for d in panel["vat_dropped"]] == [dropped.id]
        assert dropped.id not in {c["contract_id"] for c in panel["contracts"]}


# ---------------------------------------------------------------------------
#  Статья без сумм
# ---------------------------------------------------------------------------


class TestArticleWithoutMoney:
    """Статья, у которой все суммы строк пусты, остаётся в разборе: её строки КП
    открываются только через статью."""

    def _scene(self, stage, db_session):
        _history_pair(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        empty = stage.kp(part, D("144"), cat="R")
        priced = stage.kp(part, D("144"), cat="R2")
        db_session.execute(sa.update(PositionItem).where(PositionItem.id == empty.id).values(total_cost_total=None))
        db_session.flush()
        return rnd, part, empty, priced

    def test_the_article_is_listed_with_an_empty_cell_and_its_lines(self, member_client, stage, db_session):
        rnd, part, empty, priced = self._scene(stage, db_session)

        body = _ok(member_client, stage.tender, rnd, part)

        assert stage.cats["R"].id in {a["work_category_id"] for a in body["articles"]}
        article = _offer_article(body, stage, "R")
        assert article["per_sqm"] is None
        assert article["whole"] is None
        assert article["lines_totals"] is not None
        in_article = [line for line in body["lines"] if line["article_id"] == stage.cats["R"].id]
        assert [line["position_item_id"] for line in in_article] == [empty.id]
        assert [a["work_category_id"] for a in body["articles"]] == [stage.cats["R"].id, stage.cats["R2"].id]
        assert _offer_article(body, stage, "R2")["per_sqm"] is not None

    def test_a_neighbouring_article_with_money_is_unchanged(self, member_client, stage, db_session):
        rnd, part, empty, priced = self._scene(stage, db_session)

        body = _ok(member_client, stage.tender, rnd, part)

        assert _pair(_offer_article(body, stage, "R2")["per_sqm"])[0] == D("1.2")

    def test_the_stage_screen_lists_the_same_article(self, member_client, stage, db_session):
        rnd, part, empty, priced = self._scene(stage, db_session)

        body = _round_ok(member_client, stage.tender, rnd)

        assert [a["work_category_id"] for a in body["articles"]] == [stage.cats["R"].id, stage.cats["R2"].id]
        cell = _cell(_article(body, stage, "R"), part)
        assert cell["per_sqm"] is None
        assert cell["whole"] is None

    def test_the_offer_lists_only_the_articles_of_its_own_estimate(self, member_client, stage, db_session):
        """Статьи разбора — по смете этого участника: статья без сумм, которая есть
        только у соседа по этапу, в разбор участника не попадает."""
        _history_pair(stage)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        neighbour = stage.participant(rnd, "Подрядчик Б")
        stage.kp(part, D("144"), cat="R")
        foreign = stage.kp(neighbour, D("144"), cat="R2")
        db_session.execute(sa.update(PositionItem).where(PositionItem.id == foreign.id).values(total_cost_total=None))
        db_session.flush()

        body = _ok(member_client, stage.tender, rnd, part)

        assert [a["work_category_id"] for a in body["articles"]] == [stage.cats["R"].id]


# ---------------------------------------------------------------------------
#  ИПЦ
# ---------------------------------------------------------------------------


def _inflation_scene(stage_, db_session, kind):
    """Сцена с одним из трёх отказов приведения (или без отказа): `(rnd, part, item, series_id)`."""
    if kind == "target":
        series_id = fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)
        stage_.history(D("100"))
        rnd = stage_.round(held_on=None)
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"), prepared=None)
    elif kind == "amendment":
        contract, _, _ = stage_.history(D("100"))
        amendment, _ = stage_.world.estimate(contract, amendment_no=1)
        amendment.data_prepared_on_date = None
        series_id = fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)
        rnd = stage_.round(held_on=dt.date(2026, 8, 10))
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
    elif kind == "years":
        _dated_history(stage_)
        series_id = fx.series_with_years(db_session, SERIES_NAME, {2026: "1.060"})
        rnd = stage_.round(held_on=dt.date(2026, 8, 10))
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
    else:
        _dated_history(stage_)
        series_id = fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)
        rnd = stage_.round(held_on=dt.date(2026, 8, 10))
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
    item = stage_.kp(part, D("120"))
    db_session.flush()
    return rnd, part, item, series_id


class TestInflation:
    @pytest.mark.parametrize(
        ("kind", "code"),
        [
            ("target", "inflation_target_missing"),
            ("amendment", "amendment_date_missing"),
            ("years", "missing_inflation_years"),
        ],
    )
    @pytest.mark.parametrize("endpoint", ["offer", "panel"])
    def test_refusals_are_the_codes_and_texts_of_the_round_screen(
        self, member_client, stage, db_session, kind, code, endpoint
    ):
        rnd, part, item, series_id = _inflation_scene(stage, db_session, kind)
        params = {"inflation_series_id": series_id}

        if endpoint == "offer":
            response = _get(member_client, stage.tender, rnd, part, **params)
        else:
            response = _panel_get(member_client, stage.tender, rnd, part, item, **params)
        reference = _round_get(member_client, stage.tender, rnd, **params)

        assert response.status_code == reference.status_code == 422
        detail = response.json()["detail"]
        assert detail["code"] == code
        assert detail == reference.json()["detail"]
        if kind == "target":
            assert detail["message"] == TARGET_MISSING_TEXT

    @pytest.mark.parametrize("kind", ["target", "amendment", "years"])
    @pytest.mark.parametrize("which", ["foreign-line", "chapter", "missing-line"])
    def test_missing_line_is_404_before_any_refusal(self, member_client, stage, db_session, kind, which):
        """Принадлежность строки проверяется раньше приведения: сцена, которая при
        своей строке отдала бы 422, при чужой строке, главе или несуществующей
        строке отдаёт 404."""
        rnd, part, item, series_id = _inflation_scene(stage, db_session, kind)
        params = {"inflation_series_id": series_id}
        if which == "foreign-line":
            # КП соседа без даты подготовки: иначе у этапа появился бы целевой месяц,
            # и сцена `target` перестала бы отказывать
            neighbour = stage.participant(rnd, "Подрядчик Б", vat=D("0"), prepared=None)
            target = stage.kp(neighbour, D("100"))
        elif which == "chapter":
            target = stage.chapter(part.proposal, "R")
        else:

            class _Missing:
                id = 987654321

            target = _Missing
        # та же сцена со своей строкой отказывает: 404 ниже — порядок проверок, а не
        # пропавший отказ
        assert _panel_get(member_client, stage.tender, rnd, part, item, **params).status_code == 422

        response = _panel_get(member_client, stage.tender, rnd, part, target, **params)

        assert response.status_code == 404
        assert isinstance(response.json()["detail"], str)

    @pytest.mark.parametrize("endpoint", ["offer", "panel"])
    def test_unknown_series_is_404(self, member_client, stage, endpoint):
        rnd, part, item = _scene(stage)

        if endpoint == "offer":
            response = _get(member_client, stage.tender, rnd, part, inflation_series_id=987654321)
        else:
            response = _panel_get(member_client, stage.tender, rnd, part, item, inflation_series_id=987654321)

        assert response.status_code == 404
        assert isinstance(response.json()["detail"], str)

    def test_without_a_series_the_answer_has_no_inflation_key_anywhere(self, member_client, stage, db_session):
        rnd, part, item, _ = _inflation_scene(stage, db_session, "ok")

        offer = _ok(member_client, stage.tender, rnd, part)
        panel = _panel(member_client, stage.tender, rnd, part, item)

        for body in (offer, panel):
            assert not {k for k in _keys(body) if "inflat" in k or k == "factor"}

    def test_with_a_series_the_panel_carries_the_inflation_of_the_breakdown(self, member_client, stage, db_session):
        rnd, part, item, series_id = _inflation_scene(stage, db_session, "ok")

        panel = _panel(member_client, stage.tender, rnd, part, item, inflation_series_id=series_id)
        body = _ok(member_client, stage.tender, rnd, part, inflation_series_id=series_id)

        assert panel["inflation"] == body["inflation"]
        assert panel["inflation"]["series_id"] == series_id

    def test_with_a_series_the_breakdown_carries_the_block_and_adjusted_history(self, member_client, stage, db_session):
        rnd, part, item, series_id = _inflation_scene(stage, db_session, "ok")

        body = _ok(member_client, stage.tender, rnd, part, inflation_series_id=series_id)
        nominal = _ok(member_client, stage.tender, rnd, part)

        assert body["inflation"]["series_id"] == series_id
        assert body["inflation"]["target_month"] == "2026-08"
        assert body["inflation"]["sentence"] == f"Цены приведены к августу 2026 по ряду «{SERIES_NAME}»."
        # ставка ступени приведена: (120 - 100 * k) * 10
        assert _line_of(nominal, item)["over_lowest"]["net"] == "200.00"
        assert _line_of(body, item)["over_lowest"]["net"] == "88.97"
        # КП не приводится
        assert _line_of(body, item)["kp"] == _line_of(nominal, item)["kp"]
        assert body["participants"][0]["per_sqm"] == nominal["participants"][0]["per_sqm"]

    def test_with_a_series_the_panel_analogs_are_adjusted(self, member_client, stage, db_session):
        rnd, part, item, series_id = _inflation_scene(stage, db_session, "ok")

        panel = _panel(member_client, stage.tender, rnd, part, item, inflation_series_id=series_id)

        (analog,) = panel["analogs"]
        assert abs(D(analog["price"]["net"]) - D("100") * FACTOR_FEB_2025) < D("1e-18")
        assert D(analog["nominal"]["net"]) == D("100")  # номинал без множителя
        assert panel["line"]["over_lowest"]["net"] == "88.97"

    def test_the_series_answer_of_the_panel_line_equals_the_breakdown_line(self, member_client, stage, db_session):
        rnd, part, item, series_id = _inflation_scene(stage, db_session, "ok")

        panel = _panel(member_client, stage.tender, rnd, part, item, inflation_series_id=series_id)
        body = _ok(member_client, stage.tender, rnd, part, inflation_series_id=series_id)

        assert _breakdown_part(panel["line"]) == _line_of(body, item)


# ---------------------------------------------------------------------------
#  Список ставок и месяц этапа в разборе (спека экранов тендера §2.3, §2.6)
# ---------------------------------------------------------------------------


def _vat_stage(stage_, bases):
    stage_.history(D("100"))
    rnd = stage_.round()
    parts = []
    for index, base in enumerate(bases):
        part = stage_.participant(rnd, f"Подрядчик {index}", vat=base)
        stage_.kp(part, D("144"))
        parts.append(part)
    return rnd, parts


class TestStageVatOptionsInTheBreakdown:
    @pytest.mark.parametrize(
        ("bases", "rates", "preselected"),
        [
            ([D("20"), D("22"), D("22")], [D("20"), D("22")], D("22")),
            ([D("20"), D("22")], [D("20"), D("22")], D("22")),
            ([D("20"), D("20"), D("22")], [D("20"), D("22")], D("20")),
            ([None, D("20")], [D("20")], D("20")),
            ([None, None], [], None),
        ],
    )
    def test_rates_and_preselected_are_the_same_on_the_round_and_on_every_participant(
        self, member_client, stage, bases, rates, preselected
    ):
        rnd, parts = _vat_stage(stage, bases)

        round_options = _round_ok(member_client, stage.tender, rnd)["vat_options"]

        assert [D(rate) for rate in round_options["rates"]] == rates
        assert (None if round_options["preselected"] is None else D(round_options["preselected"])) == preselected
        for part in parts:
            options = _ok(member_client, stage.tender, rnd, part)["vat_options"]
            assert options["rates"] == round_options["rates"]
            assert options["preselected"] == round_options["preselected"]
            assert options["single_rate"] is None

    def test_the_breakdown_keeps_the_single_rate_it_was_counted_in(self, member_client, stage):
        rnd, parts = _vat_stage(stage, [D("20"), D("22")])

        options = _ok(member_client, stage.tender, rnd, parts[0], single_rate="22")["vat_options"]

        assert D(options["single_rate"]) == D("22")
        assert [D(rate) for rate in options["rates"]] == [D("20"), D("22")]

    def test_the_breakdown_of_a_participant_without_a_base_still_lists_the_stage_rates(self, member_client, stage):
        rnd, parts = _vat_stage(stage, [None, D("20")])

        options = _ok(member_client, stage.tender, rnd, parts[0])["vat_options"]

        assert [D(rate) for rate in options["rates"]] == [D("20")]

    def test_statement_count_does_not_grow_with_participants(self, member_client, stage, db_session):
        rnd, parts = _vat_stage(stage, [D("20"), D("22")])
        with count_statements(db_session) as small:
            assert _get(member_client, stage.tender, rnd, parts[0]).status_code == 200

        for index in range(3):
            extra = stage.participant(rnd, f"Подрядчик {index}Я", vat=D("22"))
            stage.kp(extra, D("144"))
        with count_statements(db_session) as large:
            body = _ok(member_client, stage.tender, rnd, parts[0])

        assert len(_round_ok(member_client, stage.tender, rnd)["participants"]) == 5
        assert body["vat_options"]["rates"]
        assert len(small) == len(large)


class TestBreakdownTargetMonth:
    def test_the_month_is_the_same_as_on_the_round_with_and_without_a_series(self, member_client, stage, db_session):
        rnd, parts = _vat_stage(stage, [D("20")])
        series_id = fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)

        plain = _ok(member_client, stage.tender, rnd, parts[0])
        with_series = _ok(member_client, stage.tender, rnd, parts[0], inflation_series_id=series_id)

        assert plain["round"]["target_month"] == "2026-08"
        assert with_series["round"]["target_month"] == with_series["inflation"]["target_month"] == "2026-08"
        assert plain["round"] == _round_ok(member_client, stage.tender, rnd)["round"]

    def test_without_held_on_it_is_the_latest_preparation_month_and_without_both_null(self, member_client, stage):
        stage.history(D("100"))
        rnd = stage.round(held_on=None)
        late = stage.participant(rnd, "Подрядчик А", prepared=dt.date(2026, 5, 20))
        stage.kp(late, D("144"))
        early = stage.participant(rnd, "Подрядчик Б", prepared=dt.date(2026, 3, 5))
        stage.kp(early, D("144"))

        assert _ok(member_client, stage.tender, rnd, early)["round"]["target_month"] == "2026-05"

        bare = stage.round(held_on=None)
        lone = stage.participant(bare, "Подрядчик В", prepared=None)
        stage.kp(lone, D("144"))
        response = _get(member_client, stage.tender, bare, lone)

        assert response.status_code == 200
        assert _json(response)["round"]["target_month"] is None


# ---------------------------------------------------------------------------
#  Скорость
# ---------------------------------------------------------------------------


class TestQueryCount:
    def test_statement_count_does_not_grow_with_the_lines(self, member_client, stage, db_session):
        stage.history(D("100"))
        stage.history(D("140"))
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))
        with count_statements(db_session) as small:
            assert _get(member_client, stage.tender, rnd, part).status_code == 200
        with count_statements(db_session) as small_panel:
            assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 200

        for _ in range(12):
            stage.kp(part, D("120"))
            stage.kp(part, D("120"), cat="R2")
        with count_statements(db_session) as large:
            body = _ok(member_client, stage.tender, rnd, part)
        with count_statements(db_session) as large_panel:
            assert _panel_get(member_client, stage.tender, rnd, part, item).status_code == 200

        assert body["progress"]["lines_total"] == 25
        assert len(small) == len(large)
        assert len(small_panel) == len(large_panel)


# ---------------------------------------------------------------------------
#  Спека называет то, что делает код
# ---------------------------------------------------------------------------


class TestSpecNamesTheContract:
    SPEC = "docs/superpowers/specs/2026-10-23-our-price-design.md"

    def _section(self) -> str:
        text = (pathlib.Path(__file__).resolve().parents[3] / self.SPEC).read_text(encoding="utf-8")
        start = text.index("### 2.12.")
        end = text.index("\n### ", start + 1)
        return " ".join(text[start:end].split())

    def test_offer_form_names_the_new_fields(self):
        section = self._section()
        for name in ("waiting_admin: bool", "to_ours", "kp_per_sqm", "lines_totals", "progress"):
            assert name in section, name
        assert "`bargain` и `below` — только у `comparable`" in section

    def test_panel_answer_names_the_four_blocks_and_the_contract_card(self):
        section = self._section()
        assert "{line, group_lines, contracts, vat_dropped}" in section
        for name in ("is_lower_bound", "with_this_contractor", "contractor_id", "rate_class"):
            assert name in section, name

    def test_unknown_rung_is_one_code_for_three_inputs(self):
        section = self._section()
        assert "один код `unknown_rung`" in section
        for phrase in ("неполная пара", "неизвестное значение", "ступень вне доступных"):
            assert phrase in section, phrase

    def test_participant_without_an_estimate_is_named_as_404(self):
        assert "участник без сметы — 404" in self._section()


# ---------------------------------------------------------------------------
#  Файловая цель панели и счётчик отправленных файлов участника
# ---------------------------------------------------------------------------


class TestFileTargetAndSentFiles:
    def _system_stage(self, world, db_session, factories, *, quantity):
        """Объект 100 м²; единственный договор с системой 10 000 на 1000 м² (ставка 10 ₽/м²);
        КП без НДС с одной системной строкой нужного объёма: доля группы 1."""
        stage_ = Stage(world, db_session, factories, area=D("100"))
        _history(stage_, D("1"), total=D("10000"), kind="SYSTEM")
        rnd = stage_.round()
        part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
        item = _put(stage_, part.proposal, "R", D("1"), qty=quantity, total=D("3000"), kind="SYSTEM")
        return stage_, rnd, part, item

    def test_system_file_target_is_per_kp_unit_not_the_rate_per_sqm(self, member_client, world, db_session, factories):
        stage_, rnd, part, item = self._system_stage(world, db_session, factories, quantity=D("2"))

        line = _panel(member_client, stage_.tender, rnd, part, item)["line"]

        assert _pair(line["lowest"]["value"]) == (D("10"), D("10"))
        assert _pair(line["file_ours"]) == (D("500"), D("500"))

    def test_work_file_target_equals_ours(self, member_client, stage):
        rnd, part, item = _scene(stage)

        line = _panel(member_client, stage.tender, rnd, part, item)["line"]

        assert line["file_ours"] == line["lowest"]["value"]
        assert line["file_ours"] is not None

    def test_system_with_a_volume_that_fails_the_weight_predicate_has_no_file_target(
        self, member_client, world, db_session, factories
    ):
        stage_, rnd, part, item = self._system_stage(world, db_session, factories, quantity=D("0"))

        line = _panel(member_client, stage_.tender, rnd, part, item)["line"]

        assert line["lowest"] is not None
        assert line["file_ours"] is None

    def test_participant_without_an_estimate_counts_its_sent_files(self, member_client, stage, db_session, tmp_storage):
        from tests.integration.test_kp_file_lifecycle import _sent
        from tests.integration.test_kp_file_scene import _user

        rnd = stage.round()
        with_files = stage.participant(rnd, "Подрядчик А", estimate=False)
        without = stage.participant(rnd, "Подрядчик Б", estimate=False)
        user = _user(stage.f)
        _sent(db_session, tmp_storage, with_files.offer.id, user)
        _sent(db_session, tmp_storage, with_files.offer.id, user)

        body = _round_ok(member_client, stage.tender, rnd)

        counts = {p["offer_id"]: p["sent_files_count"] for p in body["participants"]}
        assert counts == {with_files.offer.id: 2, without.offer.id: 0}
        assert {p["state"] for p in body["participants"]} == {"no_estimate"}


# ---------------------------------------------------------------------------
#  Участники этапа в разборе одного КП
# ---------------------------------------------------------------------------


def _four_neighbours(stage_):
    """Этап: два посчитанных участника, участник без сметы и участник без базы НДС."""
    stage_.history(D("100"))
    rnd = stage_.round()
    parts = {
        "b": stage_.participant(rnd, "Подрядчик Б", vat=D("22")),
        "none": stage_.participant(rnd, "Подрядчик В", estimate=False),
        "a": stage_.participant(rnd, "Подрядчик А", vat=D("20")),
        "unknown": stage_.participant(rnd, "Подрядчик Г", vat=None),
    }
    stage_.kp(parts["a"], D("144"))
    stage_.kp(parts["b"], D("183"))
    stage_.kp(parts["b"], D("61"), cat="R2")
    stage_.kp(parts["unknown"], D("144"))
    return rnd, parts


def _neighbour(body: dict, part) -> dict:
    (found,) = (n for n in body["round_offers"] if n["offer_id"] == part.offer.id)
    return found


class TestRoundOffers:
    def test_every_participant_in_the_order_and_numbers_of_the_stage(self, member_client, stage):
        rnd, parts = _four_neighbours(stage)

        body = _ok(member_client, stage.tender, rnd, parts["b"])
        stage_body = _round_ok(member_client, stage.tender, rnd)

        assert [(n["no"], n["offer_id"]) for n in body["round_offers"]] == [
            (p["no"], p["offer_id"]) for p in stage_body["participants"]
        ]
        # номера — по порядку заведения участников, порядок строк — по названию
        assert [n["no"] for n in body["round_offers"]] == [3, 1, 2, 4]
        assert [n["offer_id"] for n in body["round_offers"]] == [
            parts[key].offer.id for key in ("a", "b", "none", "unknown")
        ]
        assert [n["contractor"] for n in body["round_offers"]] == [
            p["contractor"] for p in stage_body["participants"]
        ]

    @pytest.mark.parametrize("params", [{}, {"single_rate": "10"}], ids=["own-rates", "single-rate"])
    def test_the_sum_of_a_neighbour_is_its_own_kp_total(self, member_client, stage, params):
        rnd, parts = _four_neighbours(stage)

        body = _ok(member_client, stage.tender, rnd, parts["a"], **params)
        stage_body = _round_ok(member_client, stage.tender, rnd, **params)
        own = _ok(member_client, stage.tender, rnd, parts["b"], **params)

        for key in ("a", "b"):
            on_stage = _participant(stage_body, parts[key])["totals"]["kp_total"]
            assert _neighbour(body, parts[key])["kp_total"] == on_stage
        assert _neighbour(body, parts["b"])["kp_total"] == own["participants"][0]["totals"]["kp_total"]
        assert D(_neighbour(body, parts["b"])["kp_total"]["net"]) == D("2000")

    @pytest.mark.parametrize("params", [{}, {"single_rate": "10"}], ids=["own-rates", "single-rate"])
    def test_the_three_states(self, member_client, stage, params):
        rnd, parts = _four_neighbours(stage)

        body = _ok(member_client, stage.tender, rnd, parts["a"], **params)

        ok, empty, unknown = (_neighbour(body, parts[k]) for k in ("b", "none", "unknown"))
        assert (ok["state"], D(ok["vat_rate"])) == ("ok", D("22"))
        assert ok["kp_total"] is not None
        assert (empty["state"], empty["vat_rate"], empty["kp_total"]) == ("no_estimate", None, None)
        assert (unknown["state"], unknown["vat_rate"], unknown["kp_total"]) == ("unknown_vat_base", None, None)

    def test_neighbours_stay_out_of_the_breakdown(self, member_client, stage):
        rnd, parts = _four_neighbours(stage)

        body = _ok(member_client, stage.tender, rnd, parts["a"])

        assert [p["offer_id"] for p in body["participants"]] == [parts["a"].offer.id]
        assert body["progress"]["lines_total"] == 1
        assert [a["work_category_id"] for a in body["articles"]] == [stage.cats["R"].id]
        assert len(body["lines"]) == 1

    @pytest.mark.parametrize("with_kind", [False, True], ids=["without-work-type", "with-work-type"])
    def test_the_query_count_is_the_same_for_two_and_seven(
        self, member_client, stage, db_session, factories, with_kind
    ):
        if with_kind:
            stage.tender.work_type_id = factories.WorkTypeFactory.create().id
            db_session.flush()
        rnd, parts = _vat_stage(stage, [D("20"), D("22")])
        with count_statements(db_session) as two:
            assert _get(member_client, stage.tender, rnd, parts[0]).status_code == 200

        for index in range(5):
            extra = stage.participant(rnd, f"Подрядчик {index}Я", vat=D("22"))
            stage.kp(extra, D("144"))
            stage.kp(extra, D("120"), cat="R2")
        with count_statements(db_session) as seven:
            body = _ok(member_client, stage.tender, rnd, parts[0])

        assert len(body["round_offers"]) == 7
        assert len(two) == len(seven)

    @pytest.mark.parametrize("with_kind", [False, True], ids=["without-work-type", "with-work-type"])
    def test_neighbours_are_loaded_only_for_their_totals(
        self, stage, db_session, factories, monkeypatch, with_kind
    ):
        if with_kind:
            stage.tender.work_type_id = factories.WorkTypeFactory.create().id
            db_session.flush()
        rnd, parts = _four_neighbours(stage)
        own, round_ids = parts["a"].estimate.id, {parts[k].estimate.id for k in ("a", "b", "unknown")}
        seen: dict[str, list] = {}

        def spy(name, argument):
            real = getattr(our_price, name)

            def wrapped(*args, **kwargs):
                seen.setdefault(name, []).append(argument(args, kwargs))
                return real(*args, **kwargs)

            monkeypatch.setattr(our_price, name, wrapped)

        spy("kp_vat_bases", lambda args, kwargs: set(args[1]))
        spy("category_rows", lambda args, kwargs: set(args[1]))
        spy("load_kp_lines", lambda args, kwargs: list(args[1]))
        spy("load_decisions", lambda args, kwargs: list(args[1]))
        spy("build_section_scene", lambda args, kwargs: set(kwargs["round_estimates"]))

        scene = our_price._scene_for(db_session, stage.tender.id, rnd.id, parts["a"].offer.id, inflation_series_id=None)

        assert seen["kp_vat_bases"] == [round_ids]
        (summed,) = seen["category_rows"]
        assert round_ids <= summed
        assert seen["load_kp_lines"] == [[own]]
        assert seen["load_decisions"] == [[own]]
        assert [p.offer_id for p in scene.participants] == [parts["a"].offer.id]
        assert scene.kp_ids == [own]
        assert len(scene.round_offers) == 4
        assert seen.get("build_section_scene", []) == ([round_ids] if with_kind else [])

    def test_the_scene_of_the_stage_has_no_neighbours(self, stage, db_session):
        rnd, _ = _four_neighbours(stage)

        scene = our_price._scene_for(db_session, stage.tender.id, rnd.id, None, inflation_series_id=None)

        assert not scene.round_offers
        assert len(scene.participants) == 4


# ---------------------------------------------------------------------------
#  Вывод к цели у системы
# ---------------------------------------------------------------------------


def _bare_system_scene(stage_, totals=(30000, 90000)):
    """Две системные строки без цены за единицу и без количества; история — ₽/м² 100 и 140."""
    for total in (100000, 140000):
        _history(stage_, D("1"), total=D(total), kind="SYSTEM")
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
    items = []
    for total in totals:
        item = _put(stage_, part.proposal, "R", D("1"), total=D(total), kind="SYSTEM")
        item.unit_cost_total = None
        item.quantity = None
        item.suggested_quantity = None
        items.append(item)
    stage_.db.flush()
    return rnd, part, items


def _target_of(panel: dict) -> tuple | None:
    found = panel["to_target"]
    if found is None:
        return None
    total = None if found["total"] is None else D(found["total"]["net"])
    return found["kind"], D(found["unit"]["net"]), found["pct"], total


class TestSystemToTarget:
    def test_a_group_without_price_and_quantity_has_a_conclusion(self, member_client, stage):
        rnd, part, items = _bare_system_scene(stage)

        panels = [_panel(member_client, stage.tender, rnd, part, item) for item in items]

        assert [_target_of(p) for p in panels] == [
            ("lowest", D("20"), "20.0", D("5000")),
            ("lowest", D("20"), "20.0", D("15000")),
        ]
        for panel in panels:
            assert panel["line"]["kp"]["unit_price"] is None
            assert panel["line"]["file_ours"] is None

    def test_price_and_quantity_add_the_file_price_and_keep_the_conclusion(self, member_client, stage):
        rnd, part, items = _system_scene(stage)

        panels = [_panel(member_client, stage.tender, rnd, part, item) for item in items]

        assert [_target_of(p) for p in panels] == [
            ("lowest", D("20"), "20.0", D("5000")),
            ("lowest", D("20"), "20.0", D("15000")),
        ]
        assert all(panel["line"]["file_ours"] is not None for panel in panels)

    def test_one_line_is_the_whole_difference(self, member_client, stage):
        rnd, part, items = _bare_system_scene(stage, totals=(120000,))

        panel = _panel(member_client, stage.tender, rnd, part, items[0])

        assert _target_of(panel) == ("lowest", D("20"), "20.0", D("20000"))

    def test_an_incomparable_unit_has_no_conclusion(self, member_client, stage):
        rnd, part, items = _bare_system_scene(stage, totals=(90_000_000,))

        panel = _panel(member_client, stage.tender, rnd, part, items[0])

        assert panel["line"]["state"] == "unit_mismatch"
        assert panel["to_target"] is None

    def test_an_unknown_vat_base_has_no_conclusion(self, member_client, stage, db_session):
        rnd, part, items = _bare_system_scene(stage)
        part.proposal.vat_rate = None
        db_session.flush()

        assert _panel(member_client, stage.tender, rnd, part, items[0])["to_target"] is None

    def test_the_single_rate_moves_the_conclusion_and_not_the_percent(self, member_client, stage):
        rnd, part, items = _bare_system_scene(stage)

        panel = _panel(member_client, stage.tender, rnd, part, items[0], single_rate="10")

        found = panel["to_target"]
        assert (D(found["unit"]["shown"]), found["pct"], D(found["total"]["shown"])) == (D("22"), "20.0", D("5500"))

    def test_the_rung_preview_moves_the_conclusion_and_not_the_saved_answer(self, member_client, stage):
        v2 = _second_variant(stage)
        for total, extra in ((100000, {}), (140000, {}), (60000, {"variant": v2})):
            _history(stage, D("1"), total=D(total), kind="SYSTEM", **extra)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
        item = _put(stage, part.proposal, "R", D("1"), total=D("120000"), kind="SYSTEM")

        before = _panel(member_client, stage.tender, rnd, part, item)
        preview = _panel(member_client, stage.tender, rnd, part, item, level="f", scope="cls")
        after = _panel(member_client, stage.tender, rnd, part, item)

        assert _target_of(before) == ("lowest", D("20"), "20.0", D("20000"))
        assert _target_of(preview) == ("lowest", D("60"), "100.0", D("60000"))
        assert after == before
