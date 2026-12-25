"""Данные окна проверки объёма: строки объёмов, сумма раздела и цена за единицу.

Данные вымышленные. Сцена — из `test_section_scene`: вид «Вид Р» (м², сверка — семья сцены),
КП с НДС 20 %, договор без НДС. `partial` — модель назвала только первую строку, поэтому
объёмы модели и сверки различаются: у КП 50 и 100, нетто 120 000; у договора 50 и 100,
нетто 100 000.
"""
from __future__ import annotations

from decimal import Decimal

import pytest

import crud.section_load as section_load
from models import SectionConfirmation
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_round_api import Stage
from tests.integration.test_section_kinds_api import (
    API,
    _code,
    _confirmation_count,
    _entry,
    _kind_row,
    _offer,
    _put_volume,
    _window,
)
from tests.integration.test_section_kinds_schema import _unit_id
from tests.integration.test_section_scene import Sections

D = Decimal

NEW_FIELDS = {"net_total", "model_basis", "check_basis", "model_unit_price", "check_unit_price"}
OLD_FIELDS = {
    "estimate_id", "has_rows", "request_status", "request_id", "volume", "volume_state",
    "volume_reasons", "model_volume", "check_volume", "price_state", "unpriced", "fingerprint",
    "confirmations", "offer_id", "contract_id", "title", "number",
}


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def sections(world, stage, db_session, factories):
    return Sections(world, stage, db_session, factories)


def _scene(sections, *, mode="partial", **kp):
    contract = sections.contract()
    part = sections.kp("Подрядчик А", **kp)
    sections.answer(mode)
    return part, contract


def _pair(value: dict | None) -> tuple[Decimal, Decimal | None] | None:
    if value is None:
        return None
    assert set(value) == {"net", "shown"}
    return D(value["net"]), None if value["shown"] is None else D(value["shown"])


def _money(entry: dict) -> list:
    return [_pair(entry[k]) for k in ("net_total", "model_unit_price", "check_unit_price")]


def _basis(rows: list[dict]) -> list[tuple]:
    return [
        (r["position_item_id"], D(r["volume"]), r["unit_code"], r["thickness_mm"],
         r["thickness_from"])
        for r in rows
    ]


@pytest.mark.parametrize("price_basis", ["area", "volume"])
def test_kp_and_contract_carry_the_rows_and_the_money(
    admin_client, sections, db_session, price_basis
):
    sections.zc.price_basis = price_basis
    db_session.flush()
    part, contract = _scene(sections)

    window = _window(admin_client, sections)

    for source, rows, net, shown in (
        (part, part.rows, 120000, 144000),
        (contract, contract.rows, 100000, 100000),
    ):
        entry = _entry(window, source)
        assert set(entry) == OLD_FIELDS | NEW_FIELDS
        first, second = (item.id for item in rows)
        assert _basis(entry["model_basis"]) == [(first, D(50), "M2", None, None)]
        assert _basis(entry["check_basis"]) == [
            (first, D(50), "M2", None, None), (second, D(50), "M2", None, None),
        ]
        assert entry["model_basis"][0]["title"] == rows[0].job_title_in_proposal
        assert (D(entry["model_volume"]), D(entry["check_volume"])) == (D(50), D(100))
        assert _money(entry) == [
            (D(net), D(shown)),
            (D(net) / 50, D(shown) / 50),
            (D(net) / 100, D(shown) / 100),
        ]


def test_single_rate_changes_only_the_shown_money(admin_client, sections):
    part, contract = _scene(sections)

    response = admin_client.get(
        f"{API}/{sections.kind.id}/estimates",
        params={
            "tender_id": sections.stage.tender.id, "round_id": sections.round.id,
            "single_rate": "10",
        },
    )

    assert response.status_code == 200, response.text
    window = response.json()
    assert _money(_entry(window, part)) == [
        (D(120000), D(132000)), (D(2400), D(2640)), (D(1200), D(1320)),
    ]
    assert _money(_entry(window, contract)) == [
        (D(100000), D(110000)), (D(2000), D(2200)), (D(1000), D(1100)),
    ]


@pytest.mark.parametrize("rate", ["-1", "101"])
def test_bad_single_rate_is_refused_as_the_offer_view_refuses(admin_client, sections, rate):
    part, _ = _scene(sections)
    stage_url = f"/api/v1/tenders/{sections.stage.tender.id}/rounds/{sections.round.id}"
    offer = admin_client.get(
        f"{stage_url}/our-price/offers/{part.offer.id}", params={"single_rate": rate}
    )

    window = admin_client.get(
        f"{API}/{sections.kind.id}/estimates",
        params={
            "tender_id": sections.stage.tender.id, "round_id": sections.round.id,
            "single_rate": rate,
        },
    )

    assert offer.status_code == 400
    assert (window.status_code, window.json()) == (offer.status_code, offer.json())


@pytest.mark.parametrize("params", [{}, {"single_rate": "10"}])
def test_unknown_vat_base_has_rows_but_no_money(admin_client, sections, params):
    part, _ = _scene(sections, vat=None)

    sections.db.flush()
    response = admin_client.get(
        f"{API}/{sections.kind.id}/estimates",
        params={
            "tender_id": sections.stage.tender.id, "round_id": sections.round.id, **params,
        },
    )

    assert response.status_code == 200, response.text
    entry = _entry(response.json(), part)
    assert _money(entry) == [None, None, None]
    assert (len(entry["model_basis"]), len(entry["check_basis"])) == (1, 2)


def test_without_answer_there_are_no_rows_and_no_money(admin_client, sections):
    sections.contract()
    part = sections.kp("Подрядчик А")
    sections.enqueue()

    entry = _entry(_window(admin_client, sections), part)

    assert (entry["model_basis"], entry["check_basis"]) == ([], [])
    assert _money(entry) == [None, None, None]


def test_without_model_volume_only_its_price_is_empty(admin_client, sections):
    part, _ = _scene(sections, mode="empty")

    entry = _entry(_window(admin_client, sections), part)

    assert (entry["model_basis"], entry["model_unit_price"]) == ([], None)
    assert len(entry["check_basis"]) == 2
    assert _pair(entry["check_unit_price"]) == (D(1200), D(1440))


def test_max_check_gives_one_row(admin_client, sections, db_session):
    sections.kind.check_mode = "max"
    db_session.flush()
    part, _ = _scene(sections, rows=(("1440", "40"), ("1440", "60"), ("1440", "60")))

    entry = _entry(_window(admin_client, sections), part)

    assert _basis(entry["check_basis"]) == [(part.rows[1].id, D(60), "M2", None, None)]
    assert D(entry["check_volume"]) == D(60)


def test_wall_check_rows_carry_the_catalog_thickness(
    admin_client, sections, db_session, monkeypatch
):
    sections.kind.divisor = "thickness"
    monkeypatch.setattr(
        section_load, "_thickness", lambda db, ids: {i: D("600") for i in ids}
    )
    sections.contract()
    part = sections.kp("Подрядчик А", (("1440", "300"), ("1440", "300")))
    # кубы — только у строк сметы: семья сцены заведена в другой единице
    for item in part.rows:
        item.unit_id = _unit_id(db_session, "M3")
    sections.answer("partial")

    entry = _entry(_window(admin_client, sections), part)

    first, second = (item.id for item in part.rows)
    # объём строки — в кубах, объём сверки — после деления на толщину 0,6 м
    assert _basis(entry["check_basis"]) == [
        (first, D(300), "M3", 600, None), (second, D(300), "M3", 600, None),
    ]
    assert D(entry["check_volume"]) == D(1000)
    assert _pair(entry["check_unit_price"]) == (D(720), D(864))


@pytest.mark.parametrize("source", ["model", "check", "manual"])
def test_confirmed_volume_keeps_both_bases(admin_client, sections, source):
    part, _ = _scene(sections)
    before = _entry(_window(admin_client, sections), part)

    response = _put_volume(admin_client, sections, part, source=source, volume="80")

    assert response.status_code == 204, response.text
    entry = _entry(_window(admin_client, sections), part)
    expected = {"model": 50, "check": 100, "manual": 80}[source]
    assert (entry["volume_state"], D(entry["volume"])) == ("confirmed_by_admin", D(expected))
    for field in (*NEW_FIELDS, "fingerprint"):
        assert entry[field] == before[field], field


def test_a_changed_check_volume_comes_with_its_rows_and_fingerprint(
    admin_client, sections, db_session
):
    part, _ = _scene(sections, rows=(("1440", "620"), ("1440", "620")))
    old = _entry(_window(admin_client, sections), part)
    assert D(old["check_volume"]) == D(1240)

    changed = part.rows[1]
    changed.quantity = changed.suggested_quantity = D("680")
    changed.total_cost_total = D("1440") * 680
    sections.answer("partial")

    entry = _entry(_window(admin_client, sections), part)
    assert D(entry["check_volume"]) == D(1300)
    assert [D(r["volume"]) for r in entry["check_basis"]] == [D(620), D(680)]
    assert entry["fingerprint"]["volume"] != old["fingerprint"]["volume"]

    stale = _put_volume(
        admin_client, sections, part, source="check", mark=old["fingerprint"]["volume"]
    )
    assert _code(stale) == (409, "coverage_changed")
    assert _confirmation_count(db_session) == 0

    fresh = _put_volume(
        admin_client, sections, part, source="check", mark=entry["fingerprint"]["volume"]
    )
    assert fresh.status_code == 204, fresh.text
    assert db_session.query(SectionConfirmation.volume).scalar() == D(1300)


def test_member_reads_the_window_and_cannot_confirm(member_client, sections, db_session):
    part, _ = _scene(sections)

    entry = _entry(_window(member_client, sections), part)
    response = _put_volume(member_client, sections, part, source="check")

    assert _pair(entry["net_total"]) == (D(120000), D(144000))
    assert response.status_code == 403
    assert _confirmation_count(db_session) == 0


def test_the_offer_view_has_no_window_fields(admin_client, sections):
    part, _ = _scene(sections)

    row = _kind_row(_offer(admin_client, sections, part))

    assert not set(row) & (NEW_FIELDS - {"net_total"})
    assert [set(r) for r in row["basis"]] == [{
        "position_item_id", "title", "unit_code", "volume", "thickness_mm", "thickness_from",
    }]
