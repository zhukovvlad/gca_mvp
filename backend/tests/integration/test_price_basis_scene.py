"""Признак вида работ `price_basis` в ответах этапа, разбора, панели, поиска и в файле подрядчику.

Данные вымышленные: история с НДС 0, КП — 0 % или 20 %. «Свой» класс — класс тендера.
"""
from __future__ import annotations

import inspect
import re
from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.our_price as our_price_module
import crud.reference_search as reference_search_module
from models import CatalogContext, PriceErrorMark, WorkFamily, WorkType
from services.stage_cache import stage_scene_cache
from tests import comparison_fixtures as fx
from tests.integration.test_kp_file_export import _preview
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import (
    _history,
    _line_of,
    _ok,
    _panel,
    _panel_get,
    _put,
)
from tests.integration.test_our_price_round_api import Stage, _participant
from tests.integration.test_our_price_round_api import _ok as _round_ok
from tests.integration.test_ref_analogs_panel import Linked
from tests.integration.test_section_scene import Sections
from tests.integration.test_simplify_target import _parts_scene

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def _work_type(db, stage_, basis, title="Вид Т"):
    work_type = WorkType(title=title, price_basis=basis)
    db.add(work_type)
    db.flush()
    stage_.tender.work_type_id = work_type.id
    db.flush()
    return work_type


def _typed(contract, work_type):
    contract.work_type_id = None if work_type is None else work_type.id


def _contract(stage_, price, work_type, *, other=False, **kwargs):
    rate_class = stage_.f.RateClassFactory.create() if other else "own"
    contract, _, _ = _history(stage_, D(price), rate_class=rate_class, **kwargs)
    _typed(contract, work_type)
    stage_.db.flush()
    return contract


def _work_scene(db, stage_, basis, *, title="Вид Т"):
    """Свой класс — 140, другой — 100; КП без НДС 120."""
    work_type = _work_type(db, stage_, basis, title)
    own = _contract(stage_, "140", work_type)
    other = _contract(stage_, "100", work_type, other=True)
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _put(stage_, part.proposal, "R", D("120"))
    return work_type, own, other, rnd, part, item


# -- класс работ -------------------------------------------------------------


@pytest.mark.parametrize(("basis", "analogs"), [("volume", 2), ("area", 1)])
def test_work_line_takes_the_other_class_only_by_volume(member_client, db_session, stage, basis, analogs):
    _, own, other, rnd, part, item = _work_scene(db_session, stage, basis)

    body = _ok(member_client, stage.tender, rnd, part)
    panel = _panel(member_client, stage.tender, rnd, part, item)

    assert body["tender"]["price_basis"] == basis
    assert body["tender"]["rate_class"] == {"id": stage.rate_class.id, "title": "Класс Т"}
    line = _line_of(body, item)
    expected_lowest = other if basis == "volume" else own
    assert line["work_rung"]["no"] == 1
    assert line["analogs_count"] == analogs
    assert [a["contract_id"] for a in panel["analogs"] if a["is_lowest"]] == [expected_lowest.id]
    assert line["to_lowest_pct"] == ("20.0" if basis == "volume" else "-14.3")


@pytest.mark.parametrize("basis", ["volume", "area"])
def test_round_view_has_the_basis_and_class_medians_only_by_area(member_client, db_session, stage, basis):
    _, _, _, rnd, part, _ = _work_scene(db_session, stage, basis)

    body = _round_ok(member_client, stage.tender, rnd)

    assert body["tender"]["price_basis"] == basis
    participant = _participant(body, part)
    by_area = basis == "area"
    assert (participant["class_median_pct"] is not None) is by_area
    assert (participant["class_median_per_sqm"] is not None) is by_area
    assert participant["per_sqm"] is not None


def test_a_renamed_volume_work_type_counts_the_same(member_client, db_session, stage):
    work_type, _, other, rnd, part, item = _work_scene(db_session, stage, "volume")
    work_type.title = "Переименованный вид Т"
    db_session.flush()

    body = _ok(member_client, stage.tender, rnd, part)

    assert body["tender"]["price_basis"] == "volume"
    assert _line_of(body, item)["to_lowest_pct"] == "20.0"


def test_the_title_alone_does_not_make_a_volume_type(member_client, db_session, stage):
    _, _, _, rnd, part, item = _work_scene(db_session, stage, "area", title="Нулевой цикл")

    body = _ok(member_client, stage.tender, rnd, part)

    assert body["tender"]["price_basis"] == "area"
    assert _line_of(body, item)["to_lowest_pct"] == "-14.3"


def test_a_tender_without_a_work_type_is_priced_by_area(member_client, stage):
    stage.tender.work_type_id = None
    _contract(stage, "140", None)
    _contract(stage, "100", None, other=True)
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _put(stage, part.proposal, "R", D("120"))

    body = _ok(member_client, stage.tender, rnd, part)

    assert body["tender"]["price_basis"] == "area"
    assert _line_of(body, item)["to_lowest_pct"] == "-14.3"


@pytest.mark.parametrize(
    ("basis", "connected", "rung"), [("area", "volume", 3), ("volume", "area", 1)]
)
def test_connected_work_types_follow_the_basis_of_the_tender(member_client, db_session, stage, basis, connected, rung):
    own_type = _work_type(db_session, stage, basis)
    extra = WorkType(title="Подключённый вид Т", price_basis=connected)
    db_session.add(extra)
    db_session.flush()
    _contract(stage, "140", own_type)
    _contract(stage, "100", extra, other=True)
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _put(stage, part.proposal, "R", D("120"))

    panel = _panel(member_client, stage.tender, rnd, part, item, extra_work_types=str(extra.id))

    (found,) = panel["other_types"]
    assert found["rung"]["no"] == rung


# -- блоки панели, поиск -----------------------------------------------------


@pytest.mark.parametrize(("basis", "rung", "other"), [("volume", 1, False), ("area", 3, True)])
def test_zone_block_of_the_panel(member_client, db_session, world, stage, basis, rung, other):
    work_type = _work_type(db_session, stage, basis)
    elsewhere = world.chain(("Раздел снаружи",), "territory")
    contract = world.contract(rate_class=stage.f.RateClassFactory.create())
    _typed(contract, work_type)
    _, proposal = world.estimate(contract, vat_rate=D("0"))
    _zone_line(stage, proposal, "100", elsewhere)
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _zone_line(stage, part.proposal, "120", world.chain(("Раздел сверху",), "aboveground"))
    db_session.execute(sa.update(WorkFamily).where(WorkFamily.id == stage.family.id).values(zone_required=True))

    panel = _panel(member_client, stage.tender, rnd, part, item)

    (group,) = panel["reference_zones"]
    assert (group["rung_no"], group["other_class"]) == (rung, other)


def _zone_line(stage_, proposal, price, chain):
    item = stage_.world.line(
        proposal, chapter=stage_.chapter(proposal, "R"), unit_cost=D(price), total=D(price) * 10,
        family=stage_.family, variant=stage_.variant, chain=chain,
    )
    stage_.db.execute(sa.text("DELETE FROM semantic_jobs WHERE context_id = :c"), {"c": item.context_id})
    return item


@pytest.mark.parametrize(("basis", "other"), [("volume", False), ("area", True)])
def test_link_block_of_the_panel(member_client, db_session, stage, basis, other):
    work_type = _work_type(db_session, stage, basis)
    scene = Linked(stage)
    _typed(scene.contract, work_type)
    scene.contract.object.rate_class = stage.f.RateClassFactory.create()
    db_session.flush()

    panel = _panel(member_client, stage.tender, scene.rnd, scene.part, scene.kp_item)

    (group,) = panel["reference_links"]
    assert group["other_class"] is other


@pytest.mark.parametrize(("basis", "rung"), [("volume", 1), ("area", 3)])
def test_excluded_trace_of_the_panel(member_client, db_session, stage, admin_user, basis, rung):
    work_type = _work_type(db_session, stage, basis)
    contracts = [_contract(stage, price, work_type, other=True) for price in ("100", "110")]
    marked = db_session.execute(
        sa.text(
            "SELECT p.id FROM position_items p JOIN proposals pr ON pr.id = p.proposal_id "
            "JOIN lots l ON l.id = pr.lot_id JOIN estimates e ON e.id = l.estimate_id "
            "WHERE e.contract_id = :c AND NOT p.is_chapter"
        ),
        {"c": contracts[0].id},
    ).scalar_one()
    db_session.add(PriceErrorMark(position_item_id=marked, reason="лишний ноль", set_by=admin_user.id))
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _put(stage, part.proposal, "R", D("120"))

    panel = _panel(member_client, stage.tender, rnd, part, item)

    assert [row["step"]["rung"] for row in panel["excluded"]] == [rung]


@pytest.mark.parametrize(("basis", "flagged"), [("volume", True), ("area", False)])
def test_search_outliers_follow_the_analogs_of_every_class(member_client, db_session, stage, basis, flagged):
    """Свой класс: 1000 и 1000. Другой: 100, 100, 100. По объёмам 1000 — выбросы."""
    work_type = _work_type(db_session, stage, basis)
    for _ in range(2):
        _contract(stage, "1000", work_type)
    for _ in range(3):
        _contract(stage, "100", work_type, other=True)
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _put(stage, part.proposal, "R", D("120"))

    response = member_client.get(
        f"/api/v1/tenders/{stage.tender.id}/rounds/{rnd.id}/our-price/offers/{part.offer.id}"
        f"/lines/{item.id}/reference-search",
        params={"q": "Работа"},
    )

    assert response.status_code == 200, response.text
    expensive = [r for r in response.json()["rows"] if D(r["price"]["net"]) == D(1000)]
    assert len(expensive) == 2
    assert [r["outlier_ratio"] is not None for r in expensive] == [flagged, flagged]


def test_every_selection_reads_the_calculation_class():
    """Настоящий класс объекта остаётся только для показа; подбор берёт `calc_class_id`."""
    source = inspect.getsource(our_price_module) + inspect.getsource(reference_search_module)
    assert "head.rate_class_id" in inspect.getsource(our_price_module._tender_view)
    assert len(re.findall(r"head\.rate_class_id", source)) == len(
        re.findall(r"head\.rate_class_id", inspect.getsource(our_price_module._tender_view))
    )


# -- строки-системы ----------------------------------------------------------


def _system_scene(db, stage_, basis, *, vat=D("0")):
    work_type = _work_type(db, stage_, basis)
    for total in (100000, 140000):
        _contract(stage_, "1", work_type, total=D(total), kind="SYSTEM")
    rnd = stage_.round()
    part = stage_.participant(rnd, "Подрядчик А", vat=vat)
    item = _put(stage_, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
    return rnd, part, item


def test_a_system_line_by_volume_has_no_comparison(member_client, db_session, stage):
    rnd, part, item = _system_scene(db_session, stage, "volume")

    body = _ok(member_client, stage.tender, rnd, part)
    panel = _panel(member_client, stage.tender, rnd, part, item)

    line = _line_of(body, item)
    assert line["state"] == "not_by_area"
    assert (line["rung"], line["rungs"], line["group"], line["range"], line["to_lowest"]) == (
        None, [], None, None, None,
    )
    assert (panel["comment"]["text"], panel["comment"]["template_text"]) == (None, None)
    assert (panel["contracts"], panel["vat_dropped"], line["target_kind"]) == ([], [], None)
    totals = _participant(body, part)["totals"]
    assert D(totals["not_comparable"]["by_state"]["not_by_area"]["amount"]["net"]) == D(30000)
    assert D(totals["comparable_amount"]["net"]) == D(0)


def test_a_system_line_by_area_is_compared(member_client, db_session, stage):
    rnd, part, item = _system_scene(db_session, stage, "area")

    assert _line_of(_ok(member_client, stage.tender, rnd, part), item)["state"] == "comparable"


@pytest.mark.parametrize(("basis", "status"), [("volume", 422), ("area", 200)])
def test_rung_preview_of_a_system_line(member_client, db_session, stage, basis, status):
    rnd, part, item = _system_scene(db_session, stage, basis)

    response = _panel_get(member_client, stage.tender, rnd, part, item, level="v", scope="cls")

    assert response.status_code == status, response.text
    if status == 422:
        assert response.json()["detail"]["code"] == "unknown_rung"


def test_a_system_line_of_an_unknown_vat_base_stays_unknown(member_client, db_session, stage):
    rnd, part, item = _system_scene(db_session, stage, "volume", vat=None)

    assert _line_of(_ok(member_client, stage.tender, rnd, part), item)["state"] == "unknown_vat_base"


# -- комплект и разделы ------------------------------------------------------


class Kit:
    """Нулевой цикл с разделом: работа 100 (2 × 50) и комплект 20 в статье раздела."""

    def __init__(self, world, stage_, db, factories, *, basis, min_objects=1, area=True):
        self.s = Sections(world, stage_, db, factories, with_kind=False)
        self.s.zc.price_basis = basis
        self.kind = self.s.add_kind("R", "Вид Р", min_objects=min_objects)
        self.s.kind = self.kind
        self.contract = self.s.contract((("1", "50"), ("1", "50")))
        self.part = self.s.kp("Подрядчик А", (("2", "50"),), vat=D("0"))
        self.work = self.part.rows[0]
        self.kit = self.s.row(self.part.proposal, "20", "1", family=None, title="Комплект вынесенная из объёма")
        db.execute(
            sa.update(CatalogContext).where(CatalogContext.id == self.kit.context_id).values(semantic_kind="SYSTEM")
        )
        db.flush()
        self.s.answer()


def _amounts(totals):
    return (
        D(totals["comparable_amount"]["net"]),
        D(totals["not_comparable"]["total"]["net"]),
        D(totals["kp_total"]["net"]),
    )


@pytest.mark.parametrize("area", [D("1000"), None], ids=["with-area", "without-area"])
def test_a_kit_inside_a_compared_section_goes_with_the_section(
    member_client, db_session, factories, world, area
):
    stage_ = Stage(world, db_session, factories, area=area)
    kit = Kit(world, stage_, db_session, factories, basis="volume")

    totals = kit.s.totals(member_client, kit.part)
    body = kit.s.offer_view(member_client, kit.part)

    assert _amounts(totals) == (D(120), D(0), D(120))
    assert totals["compared_sections"] == 1
    assert _line_of(body, kit.kit)["state"] == "not_by_area"
    assert _line_of(body, kit.kit)["section"] == {"kind_id": kit.kind.id, "compared": True}
    assert kit.s.result(kit.part).history.scope == "any"


@pytest.mark.parametrize("area", [D("1000"), None], ids=["with-area", "without-area"])
def test_a_kit_of_an_uncompared_section_is_not_comparable(member_client, db_session, factories, world, area):
    stage_ = Stage(world, db_session, factories, area=area)
    kit = Kit(world, stage_, db_session, factories, basis="volume", min_objects=2)

    totals = kit.s.totals(member_client, kit.part)

    assert _amounts(totals) == (D(100), D(20), D(120))
    assert totals["compared_sections"] == 0


def test_the_section_is_the_same_by_volume_and_by_area(member_client, db_session, factories, world, stage):
    kit = Kit(world, stage, db_session, factories, basis="volume")
    by_volume = kit.s.result(kit.part)
    kit.s.zc.price_basis = "area"
    db_session.flush()
    stage_scene_cache.invalidate()
    by_area = kit.s.result(kit.part)

    assert by_volume.figures == by_area.figures
    assert kit.kit.id in by_volume.figures.line_ids
    assert by_volume.figures.volume == by_area.figures.volume
    assert (by_volume.figures.unit_price, by_area.figures.unit_price) == (D("2.4"), D("2.4"))


def test_every_amount_of_the_kp_is_counted_once_with_additional_works(member_client, db_session, factories, world, stage):
    kit = Kit(world, stage, db_session, factories, basis="volume", min_objects=2)
    code = stage.cats["R2"].code
    fx.seed_additional_work(db_session, factories, proposal=kit.part.proposal, code=code, amount="7")

    totals = kit.s.totals(member_client, kit.part)

    assert _amounts(totals) == (D(100), D(20), D(127))
    assert D(totals["outside_lines"]["net"]) == D(7)
    assert D(totals["unit_mismatch_amount"]["net"]) == D(0)


def test_an_area_work_type_with_kinds_keeps_the_class_scope(member_client, db_session, factories, world, stage):
    kit = Kit(world, stage, db_session, factories, basis="area")
    kit.contract.object.rate_class = factories.RateClassFactory.create()
    db_session.flush()

    result = kit.s.result(kit.part)
    body = kit.s.offer_view(member_client, kit.part)

    assert result.history.scope == "other_class"
    assert body["tender"]["price_basis"] == "area"


# -- файл подрядчику ---------------------------------------------------------


@pytest.mark.parametrize("basis", ["volume", "area"])
def test_the_contractor_file_names_the_cheapest_contract(member_client, db_session, stage, basis):
    _, own, other, rnd, part, item = _work_scene(db_session, stage, basis)

    preview = _preview(member_client, stage, rnd, part)

    (row,) = (r for r in preview["rows"] if r.get("position_item_id") == item.id)
    named = other if basis == "volume" else own
    assert f"договор № {named.contract_number}," in row["source"]


# -- блок «по частям» и справочный поиск ---------------------------------------


@pytest.mark.parametrize(("basis", "other"), [("volume", False), ("area", True)])
def test_parts_block_of_the_panel(member_client, db_session, world, stage, basis, other):
    work_type = _work_type(db_session, stage, basis)
    _types, scene = _parts_scene(stage, world, db_session)
    for contract in scene.contracts.values():
        _typed(contract, work_type)
    db_session.flush()

    panel = _panel(member_client, stage.tender, scene.rnd, scene.part, scene.item)

    _plates, beams, _columns = panel["parts_reference"][0]["parts"]
    assert (beams["analogs"], beams["other_class"]) == (3, other)


@pytest.mark.parametrize(("basis", "flagged"), [("volume", True), ("area", False)])
def test_search_outliers_of_another_zone(member_client, db_session, world, stage, basis, flagged):
    work_type = _work_type(db_session, stage, basis)
    elsewhere = world.chain(("Раздел снаружи",), "territory")
    expensive = []
    for price, own in (("1000", True), ("1000", True), ("100", False), ("100", False), ("100", False)):
        contract = world.contract(rate_class=stage.rate_class if own else stage.f.RateClassFactory.create())
        _typed(contract, work_type)
        _, proposal = world.estimate(contract, vat_rate=D("0"))
        item = _zone_line(stage, proposal, price, elsewhere)
        if own:
            expensive.append(item.id)
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    item = _zone_line(stage, part.proposal, "120", world.chain(("Раздел сверху",), "aboveground"))
    db_session.execute(sa.update(WorkFamily).where(WorkFamily.id == stage.family.id).values(zone_required=True))

    response = member_client.get(
        f"/api/v1/tenders/{stage.tender.id}/rounds/{rnd.id}/our-price/offers/{part.offer.id}"
        f"/lines/{item.id}/reference-search", params={"q": "Работа"},
    )
    assert response.status_code == 200, response.text
    rows = {r["analog_id"]: r["outlier_ratio"] for r in response.json()["rows"]}
    assert [rows[i] is not None for i in expensive] == [flagged, flagged]
