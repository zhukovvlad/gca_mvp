"""Единая ставка показа на экранах «Против нашей цены» (спека экранов тендера §2.1, §2.2, §2.4):
параметр `single_rate` этапа, разбора, панели строки и поиска справочного.

Сцены строятся помощниками экрана этапа, панели и справочных блоков; названия и числа выдуманы.
Эталоны — числа, посчитанные руками, и точные величины из расчёта сцены (не из поля `net` ответа).
Ставки истории — 0 %; ставки КП — 0, 20, 22 %, а у одного участника база неизвестна.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
from sqlalchemy.orm import Session

import crud.our_price as our_price
from config import settings
from crud.common import DomainError
from crud.comparison import validate_single_rate
from money.vat import net_to_gross, quantize_money
from services.our_price_money import article_net, estimate_net_total, per_sqm
from services.stage_cache import stage_scene_cache
from services.status_cache import typical_rates_cache
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import (
    _history,
    _line_of,
    _ok,
    _panel,
    _put,
    _second_variant,
    _url,
)
from tests.integration.test_our_price_round_api import Stage, _article, _cell, _participant
from tests.integration.test_our_price_round_api import _get as _round_get
from tests.integration.test_our_price_round_api import _ok as _round_ok
from tests.integration.test_ref_analogs_panel import Linked
from tests.integration.test_ref_analogs_search import _search, _search_get

pytestmark = pytest.mark.integration

D = Decimal
TWENTY = D("20")
TWENTY_TWO = D("22")


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def api(admin_client, db_session):
    """Администратор; перед каждым запросом закрепляются записи сцены (как в наборе кэша этапа)."""
    send = admin_client.request

    def request(*args, **kwargs):
        Session.commit(db_session)
        return send(*args, **kwargs)

    admin_client.request = request
    return admin_client


@pytest.fixture
def builds(monkeypatch):
    """Шпион над `_build_scene`: сколько раз сцена собиралась холодным путём."""
    box = SimpleNamespace(n=0)
    real = our_price._build_scene

    def spy(*args, **kwargs):
        box.n += 1
        return real(*args, **kwargs)

    monkeypatch.setattr(our_price, "_build_scene", spy)
    return box


def _pair(value: dict | None) -> tuple[D, D]:
    assert value is not None
    return D(value["net"]), D(value["shown"])


def _shown(value: dict | None) -> D:
    return _pair(value)[1]


def _without_rate_keys(body: dict) -> dict:
    """Ответ без полей, называющих ставку показа: единственная разница ответа без `single_rate`."""
    return {key: value for key, value in body.items() if key not in ("vat_options", "single_rate")}


def _exact(db, stage_, rnd):
    """Сцена этапа из расчёта: точные нетто, ₽/м² и вилка — то, чем проверяются поля ответа."""
    return our_price._scene_for(db, stage_.tender.id, rnd.id, None, inflation_series_id=None)


# ---------------------------------------------------------------------------
#  Сцены
# ---------------------------------------------------------------------------


class Three:
    """Этап с тремя участниками (базы 20, 22 и неизвестна) и двумя договорами истории (₽ за ед. 100 и 140).

    КП участника с базой 22 — 100,01 ₽ с НДС, и точное нетто (81,975…) даёт сумму, у которой «округлённое
    нетто, умноженное на ставку» и «округлённая сумма в ставке» расходятся: 98,38 против 98,37 в 20 %."""

    def __init__(self, stage_):
        self.stage = stage_
        self.contracts = [stage_.history(D("100"))[0], stage_.history(D("140"))[0]]
        self.rnd = stage_.round()
        self.a = stage_.participant(self.rnd, "Подрядчик А", vat=D("20"))
        self.b = stage_.participant(self.rnd, "Подрядчик Б", vat=D("22"))
        self.c = stage_.participant(self.rnd, "Подрядчик В", vat=None)
        stage_.kp(self.a, D("144"))
        stage_.kp(self.b, D("10.001"), total=D("100.01"))
        stage_.kp(self.c, D("144"))
        stage_.db.flush()


class Work:
    """Участник с базой 22 и строка КП: 146,4 с НДС = 120 нетто за единицу (1200 по строке); история 100 и 140."""

    def __init__(self, stage_):
        self.stage = stage_
        stage_.history(D("100"))
        stage_.history(D("140"))
        self.rnd = stage_.round()
        self.part = stage_.participant(self.rnd, "Подрядчик А", vat=TWENTY_TWO)
        self.item = stage_.kp(self.part, D("146.4"))
        stage_.db.flush()

    def offer(self, client, **params) -> dict:
        return _ok(client, self.stage.tender, self.rnd, self.part, **params)

    def panel(self, client, **params) -> dict:
        return _panel(client, self.stage.tender, self.rnd, self.part, self.item, **params)

    def round(self, client, **params) -> dict:
        return _round_ok(client, self.stage.tender, self.rnd, **params)


# ---------------------------------------------------------------------------
#  Вход: границы
# ---------------------------------------------------------------------------


def _four_routes(stage_, client, value):
    """Ответы четырёх маршрутов на одну и ту же присланную ставку."""
    scene = Work(stage_)
    t, rnd, part, item = stage_.tender, scene.rnd, scene.part, scene.item
    base = _url(t, rnd, part)
    return {
        "round": _round_get(client, t, rnd, single_rate=value),
        "offer": client.get(base, params={"single_rate": value}),
        "panel": client.get(f"{base}/lines/{item.id}", params={"single_rate": value}),
        "search": client.get(f"{base}/lines/{item.id}/reference-search", params={"q": "Работа", "single_rate": value}),
    }


@pytest.mark.parametrize("value", ["-1", "101"])
def test_single_rate_out_of_range_is_a_400_with_the_comparison_text_on_all_four_routes(
    member_client, stage, value
) -> None:
    with pytest.raises(DomainError) as refusal:
        validate_single_rate(D(value))
    assert refusal.value.status_code == 400
    for route, response in _four_routes(stage, member_client, value).items():
        assert response.status_code == 400, route
        assert response.json()["detail"] == refusal.value.detail, route
    assert refusal.value.detail == f"Ставка НДС {value} вне допустимого диапазона 0…100."


@pytest.mark.parametrize("value", ["0", "100"])
def test_single_rate_bounds_are_accepted(member_client, stage, value) -> None:
    for route, response in _four_routes(stage, member_client, value).items():
        assert response.status_code == 200, route


# ---------------------------------------------------------------------------
#  Критерий 1: этап
# ---------------------------------------------------------------------------


def test_round_single_rate_shows_every_amount_as_the_exact_net_restated(member_client, stage, db_session) -> None:
    scene = Three(stage)
    exact = _exact(db_session, stage, scene.rnd)
    area = exact.head.area
    body = _round_ok(member_client, stage.tender, scene.rnd, single_rate="20")

    nets = {p.offer.id: estimate_net_total(exact.roots_by_estimate[p.estimate.id]) for p in (scene.a, scene.b)}
    # вход различает округления: «округлённое нетто × ставку» против «округлённая сумма в ставке»
    wrong = quantize_money(quantize_money(nets[scene.b.offer.id]) * D("1.2"))
    right = quantize_money(net_to_gross(nets[scene.b.offer.id], TWENTY))
    assert wrong != right

    for part in (scene.a, scene.b):
        net = nets[part.offer.id]
        view = _participant(body, part)
        assert D(view["vat_rate"]) == part.proposal.vat_rate  # база КП — не ставка показа
        assert _shown(view["totals"]["kp_total"]) == quantize_money(net_to_gross(net, TWENTY))
        assert _shown(view["per_sqm"]) == net_to_gross(per_sqm(net, area), TWENTY)
        cell = _cell(body["total"], part)
        value = per_sqm(net, area)
        assert _shown(cell["per_sqm"]) == net_to_gross(value, TWENTY)
        whole = our_price._whole(value, exact.total_fork, area)
        assert _shown(cell["whole"]) == quantize_money(net_to_gross(whole, TWENTY))
        # статья: тот же расчёт по статье
        root = stage.cats["R"].id
        article_value = per_sqm(article_net(exact.roots_by_estimate[part.estimate.id].get(root)), area)
        assert _shown(_cell(_article(body, stage, "R"), part)["per_sqm"]) == net_to_gross(article_value, TWENTY)
    assert _shown(_participant(body, scene.b)["totals"]["kp_total"]) == right

    # колонка «Наши договоры»
    assert D(body["history"]["shown_rate"]) == TWENTY
    for entry in body["history"]["per_sqm"]:
        assert _shown(entry) == net_to_gross(exact.history.total[entry["contract_id"]], TWENTY)
    low, high = exact.total_fork
    assert _shown(body["total"]["ours_class_per_sqm"]["min"]) == net_to_gross(low, TWENTY)
    assert _shown(body["total"]["ours_class_per_sqm"]["max"]) == net_to_gross(high, TWENTY)
    assert body["vat_options"]["single_rate"] == "20"


def test_round_without_single_rate_names_no_rate_and_keeps_each_participant_in_its_own(
    member_client, stage, db_session
) -> None:
    scene = Three(stage)
    exact = _exact(db_session, stage, scene.rnd)

    body = _round_ok(member_client, stage.tender, scene.rnd)

    assert body["vat_options"]["single_rate"] is None
    # две разные базы: общей колонки истории нет, у каждого участника — его ставка
    assert body["history"]["shown_rate"] is None
    net_b = estimate_net_total(exact.roots_by_estimate[scene.b.estimate.id])
    assert _shown(_participant(body, scene.b)["totals"]["kp_total"]) == quantize_money(net_to_gross(net_b, TWENTY_TWO))
    assert _shown(_participant(body, scene.a)["per_sqm"]) == D("1.44")


# ---------------------------------------------------------------------------
#  Критерий 5в: участник без базы
# ---------------------------------------------------------------------------


def test_unknown_base_participant_gets_the_class_fork_in_the_single_rate_and_nothing_else(
    member_client, stage, db_session
) -> None:
    scene = Three(stage)
    exact = _exact(db_session, stage, scene.rnd)
    low, high = exact.total_fork

    plain = _round_ok(member_client, stage.tender, scene.rnd)
    body = _round_ok(member_client, stage.tender, scene.rnd, single_rate="20")

    for article in (_article(plain, stage, "R"), plain["total"]):
        assert _cell(article, scene.c) == {
            "offer_id": scene.c.offer.id,
            "per_sqm": None,
            "whole": None,
            "amount": None,
            "whole_pct": None,
            "unit_mismatch_lines": 0,
            "ours_class_per_sqm": None,
        }
    for article in (_article(body, stage, "R"), body["total"]):
        cell = _cell(article, scene.c)
        assert (cell["per_sqm"], cell["whole"], cell["unit_mismatch_lines"]) == (None, None, 0)
        assert cell["ours_class_per_sqm"] is not None
    cell = _cell(body["total"], scene.c)
    assert _shown(cell["ours_class_per_sqm"]["min"]) == net_to_gross(low, TWENTY)
    assert _shown(cell["ours_class_per_sqm"]["max"]) == net_to_gross(high, TWENTY)
    blank = _participant(body, scene.c)
    assert (blank["state"], blank["vat_rate"], blank["per_sqm"], blank["totals"]) == (
        "unknown_vat_base",
        None,
        None,
        None,
    )


def test_unknown_base_offer_breakdown_has_the_history_and_the_fork_in_the_single_rate(
    member_client, stage, db_session
) -> None:
    scene = Three(stage)
    exact = _exact(db_session, stage, scene.rnd)
    low, _ = exact.total_fork

    plain = _ok(member_client, stage.tender, scene.rnd, scene.c)
    body = _ok(member_client, stage.tender, scene.rnd, scene.c, single_rate="20")

    assert plain["history"]["shown_rate"] is None
    assert all(entry["shown"] is None for entry in plain["history"]["per_sqm"])
    assert plain["total"]["ours_class_per_sqm"] is None
    assert D(body["history"]["shown_rate"]) == TWENTY
    for entry in body["history"]["per_sqm"]:
        assert _shown(entry) == net_to_gross(exact.history.total[entry["contract_id"]], TWENTY)
    for flat in (body["total"], *body["articles"]):
        assert (flat["per_sqm"], flat["whole"]) == (None, None)
        assert flat["ours_class_per_sqm"] is not None
    assert _shown(body["total"]["ours_class_per_sqm"]["min"]) == net_to_gross(low, TWENTY)
    # поля КП — null в любом режиме
    (view,) = body["participants"]
    assert (view["vat_rate"], view["per_sqm"], view["totals"]) == (None, None, None)
    assert all(line["kp"] == {"unit_price": None, "total": None} for line in body["lines"])
    assert body["vat_options"]["single_rate"] == "20"


# ---------------------------------------------------------------------------
#  Критерии 2, 4, 5б: разбор и панель
# ---------------------------------------------------------------------------


def test_offer_breakdown_single_rate_moves_the_history_the_lines_and_the_totals_but_not_the_kp_base(
    member_client, stage
) -> None:
    scene = Work(stage)

    body = scene.offer(member_client, single_rate="20")
    plain = scene.offer(member_client)

    (view,) = body["participants"]
    assert D(view["vat_rate"]) == TWENTY_TWO  # база КП — факт файла, единая ставка её не меняет
    assert D(body["history"]["shown_rate"]) == TWENTY
    assert [_pair(e) for e in body["history"]["per_sqm"]] == [(D("1"), D("1.2")), (D("1.4"), D("1.68"))]
    assert [_pair(e) for e in plain["history"]["per_sqm"]] == [(D("1"), D("1.22")), (D("1.4"), D("1.708"))]
    line = _line_of(body, scene.item)
    assert _pair(line["kp"]["unit_price"]) == (D("120"), D("144"))
    assert _pair(line["kp"]["total"]) == (D("1200"), D("1440"))
    assert _pair(line["lowest"]["value"]) == (D("100"), D("120"))
    assert _pair(line["range"]["max"]) == (D("140"), D("168"))
    assert _pair(line["to_lowest"]) == (D("200"), D("240"))
    assert _pair(line["to_lowest_unit"]) == (D("20"), D("24"))
    assert _pair(line["lump"]["unit_price"]) == (D("120"), D("144"))
    assert _pair(view["totals"]["kp_total"]) == (D("1200"), D("1440"))
    assert _pair(body["total"]["per_sqm"]) == (D("1.2"), D("1.44"))
    assert _pair(body["total"]["ours_class_per_sqm"]["min"]) == (D("1"), D("1.2"))
    # те же нетто без `single_rate`: только показанное идёт в ставке КП
    assert _pair(_line_of(plain, scene.item)["kp"]["unit_price"]) == (D("120"), D("146.4"))
    assert body["vat_options"]["single_rate"] == "20"


def test_offer_node_totals_take_the_net_in_the_kp_base_and_show_it_in_the_single_rate(member_client, stage) -> None:
    """Итоги узлов дерева разбора (`node_totals`): сумма КП с НДС переводится в нетто по базе КП (22), а
    показывается в единой ставке. Ставка показа не служит базой пересчёта брутто → нетто (спека §2.2)."""
    scene = Work(stage)
    root = str(stage.cats["R"].id)

    plain = scene.offer(member_client)
    body = scene.offer(member_client, single_rate="20")

    assert _pair(plain["node_totals"]["categories"][root]["kp_total"]) == (D("1200.00"), D("1464.00"))
    assert _pair(body["node_totals"]["categories"][root]["kp_total"]) == (D("1200.00"), D("1440.00"))
    for chapters in body["node_totals"]["chapters"].values():
        for node in chapters.values():
            assert _pair(node["kp_total"])[0] == D("1200.00")


def test_unknown_base_offer_node_totals_stay_empty_under_the_single_rate(member_client, stage) -> None:
    """У участника без базы нетто КП не определено: итоги узлов без суммы и при единой ставке (спека §2.2,
    «поля КП — null в любом режиме»)."""
    scene = Three(stage)
    root = str(stage.cats["R"].id)

    plain = _ok(member_client, stage.tender, scene.rnd, scene.c)
    body = _ok(member_client, stage.tender, scene.rnd, scene.c, single_rate="20")

    assert plain["node_totals"]["categories"][root]["kp_total"] is None
    assert body["node_totals"]["categories"][root]["kp_total"] is None
    assert body["node_totals"]["categories"][root]["lines"] == plain["node_totals"]["categories"][root]["lines"]


def test_panel_single_rate_moves_the_analogs_targets_and_differences(member_client, stage) -> None:
    scene = Work(stage)

    panel = scene.panel(member_client, single_rate="20")
    plain = scene.panel(member_client)

    assert panel["single_rate"] == "20"
    assert plain["single_rate"] is None
    line = panel["line"]
    assert _pair(line["kp"]["unit_price"]) == (D("120"), D("144"))
    assert _pair(line["to_lowest"]) == (D("200"), D("240"))
    assert _pair(line["to_freshest_unit"]) == (D("20"), D("24"))
    assert _pair(line["range"]["min"]) == (D("100"), D("120"))
    assert _pair(line["lowest"]["value"]) == (D("100"), D("120"))
    assert sorted(_pair(a["price"]) for a in panel["analogs"]) == [(D("100"), D("120")), (D("140"), D("168"))]
    assert sorted(_pair(a["nominal"]) for a in panel["analogs"]) == [(D("100"), D("120")), (D("140"), D("168"))]
    # цель, которую читает только блок выгрузки, остаётся в ставке КП
    assert _pair(line["file_ours"]) == (D("100"), D("122"))
    assert sorted(_pair(a["price"]) for a in plain["analogs"]) == [(D("100"), D("122")), (D("140"), D("170.8"))]


def test_panel_preview_of_a_rung_single_rate_moves_the_group_and_the_contracts(member_client, stage) -> None:
    v2 = _second_variant(stage)
    _history(stage, D("1"), total=D("100000"), kind="SYSTEM")
    _history(stage, D("1"), total=D("140000"), kind="SYSTEM")
    _history(stage, D("1"), total=D("60000"), kind="SYSTEM", variant=v2)
    rnd = stage.round()
    part = stage.participant(rnd, "Подрядчик А", vat=D("0"))
    small = _put(stage, part.proposal, "R", D("1"), total=D("30000"), kind="SYSTEM")
    _put(stage, part.proposal, "R", D("1"), total=D("90000"), kind="SYSTEM")

    for params in ({}, {"level": "f", "scope": "cls"}):
        plain = _panel(member_client, stage.tender, rnd, part, small, **params)
        body = _panel(member_client, stage.tender, rnd, part, small, single_rate="20", **params)
        assert body["single_rate"] == "20"
        assert _pair(body["line"]["to_lowest"]) == (
            _pair(plain["line"]["to_lowest"])[0],
            quantize_money(net_to_gross(_pair(plain["line"]["to_lowest"])[0], TWENTY)),
        )
        assert [_pair(c["rate"])[0] for c in body["contracts"]] == [_pair(c["rate"])[0] for c in plain["contracts"]]
        assert [_shown(c["rate"]) for c in body["contracts"]] == [
            net_to_gross(_pair(c["rate"])[0], TWENTY) for c in plain["contracts"]
        ]
        for group in body["group_lines"]:
            assert _shown(group["to_lowest"]) == quantize_money(net_to_gross(_pair(group["to_lowest"])[0], TWENTY))
    wide = _panel(member_client, stage.tender, rnd, part, small, single_rate="20", level="f", scope="cls")
    assert sorted(_pair(c["rate"]) for c in wide["contracts"]) == [
        (D("60"), D("72")),
        (D("100"), D("120")),
        (D("140"), D("168")),
    ]
    assert _pair(wide["line"]["to_lowest"]) == (D("15000"), D("18000"))


def test_export_fields_stay_in_the_kp_base_and_the_agreed_price_in_the_display_rate(api, stage) -> None:
    scene = Work(stage)
    url = f"{_url(stage.tender, scene.rnd, scene.part)}/lines/{scene.item.id}"
    assert api.put(f"{url}/agreed", json={"value": "100", "basis": "net"}).status_code == 204

    panel = scene.panel(api, single_rate="20")
    offer = scene.offer(api, single_rate="20")

    for line in (panel["line"], _line_of(offer, scene.item)):
        assert _pair(line["agreed"]) == (D("100"), D("120"))  # в ставке показа
        assert _pair(line["export_agreed"]) == (D("100"), D("122"))  # в ставке КП
        assert (line["agreed"]["set_by"], line["agreed"]["set_at"]) != (None, None)
    assert _pair(panel["line"]["file_ours"]) == (D("100"), D("122"))
    (view,) = offer["participants"]
    assert D(view["vat_rate"]) == TWENTY_TWO


def test_without_an_agreed_price_export_agreed_is_null(member_client, stage) -> None:
    scene = Work(stage)
    assert scene.panel(member_client, single_rate="20")["line"]["export_agreed"] is None
    assert _line_of(scene.offer(member_client), scene.item)["export_agreed"] is None


# ---------------------------------------------------------------------------
#  Критерий 3: без `single_rate` ничего не меняется
# ---------------------------------------------------------------------------


def test_the_single_base_scene_answers_the_same_with_and_without_the_rate_of_its_base(api, stage) -> None:
    """Участник с единственной базой 22: ответ без `single_rate` равен ответу при `single_rate=22`,
    кроме полей, называющих ставку (вход, где каждая точка показа проведена через `show_rate`)."""
    scene = Work(stage)
    url = f"{_url(stage.tender, scene.rnd, scene.part)}/lines/{scene.item.id}"
    assert api.put(f"{url}/agreed", json={"value": "100", "basis": "net"}).status_code == 204

    pairs = {
        "round": (scene.round(api), scene.round(api, single_rate="22")),
        "offer": (scene.offer(api), scene.offer(api, single_rate="22")),
        "panel": (scene.panel(api), scene.panel(api, single_rate="22")),
    }
    for name, (plain, same) in pairs.items():
        assert _without_rate_keys(plain) == _without_rate_keys(same), name
    # без `single_rate` пара в ставке КП и пара показа — одни и те же числа
    for line in (pairs["panel"][0]["line"], _line_of(pairs["offer"][0], scene.item)):
        assert line["agreed"] is not None
        assert {key: line["agreed"][key] for key in ("net", "shown")} == line["export_agreed"]
    assert pairs["round"][0]["vat_options"] == pairs["offer"][0]["vat_options"]
    assert pairs["round"][0]["vat_options"]["single_rate"] is None
    assert pairs["panel"][0]["single_rate"] is None


def test_the_search_without_a_rate_equals_the_search_in_the_rate_of_its_base(member_client, stage) -> None:
    scene = Linked(stage)  # база КП 20 %
    plain = _search(member_client, stage, scene.rnd, scene.part, scene.kp_item, "Подготовка")
    same = _search(member_client, stage, scene.rnd, scene.part, scene.kp_item, "Подготовка", single_rate="20")
    assert plain["single_rate"] is None
    assert same["single_rate"] == "20"
    assert _without_rate_keys(plain) == _without_rate_keys(same)
    for row in plain["rows"]:
        assert row["nominal"] == row["export_nominal"]
        assert row["kp_unit_nominal"] == row["export_kp_unit_nominal"]
    (link,) = (row for row in plain["rows"] if row["kp_unit_nominal"] is not None)
    assert _pair(link["kp_unit_nominal"]) == (D("11072.4"), D("13286.88"))


# ---------------------------------------------------------------------------
#  Справочный поиск и справочные блоки (ревью Codex, P2)
# ---------------------------------------------------------------------------


def test_reference_search_single_rate_shows_prices_in_it_and_exports_in_the_kp_base(member_client, stage) -> None:
    scene = Linked(stage)
    scene.part.proposal.vat_rate = TWENTY_TWO
    stage.db.flush()

    body = _search(member_client, stage, scene.rnd, scene.part, scene.kp_item, "Подготовка", single_rate="20")

    assert body["single_rate"] == "20"
    (row,) = body["rows"]
    assert _pair(row["price"]) == (D("1107.24"), D("1328.688"))
    assert _pair(row["nominal"]) == (D("1107.24"), D("1328.688"))
    assert _pair(row["kp_unit_price"]) == (D("11072.4"), D("13286.88"))
    assert _pair(row["kp_unit_nominal"]) == (D("11072.4"), D("13286.88"))
    assert _pair(row["export_nominal"]) == (D("1107.24"), D("1350.8328"))
    assert _pair(row["export_kp_unit_nominal"]) == (D("11072.4"), D("13508.328"))
    plain = _search(member_client, stage, scene.rnd, scene.part, scene.kp_item, "Подготовка")
    (plain_row,) = plain["rows"]
    assert _pair(plain_row["nominal"]) == _pair(plain_row["export_nominal"]) == (D("1107.24"), D("1350.8328"))


def test_panel_reference_rows_carry_the_export_fields_in_the_kp_base(member_client, stage) -> None:
    scene = Linked(stage)
    scene.part.proposal.vat_rate = TWENTY_TWO
    stage.db.flush()

    body = _panel(member_client, stage.tender, scene.rnd, scene.part, scene.kp_item, single_rate="20")

    (group,) = body["reference_links"]
    (row,) = group["rows"]
    assert _pair(row["price"]) == (D("1107.24"), D("1328.688"))
    assert _pair(row["export_nominal"]) == (D("1107.24"), D("1350.8328"))
    assert _pair(row["export_kp_unit_nominal"]) == (D("11072.4"), D("13508.328"))
    assert _shown(row["kp_unit_nominal"]) == D("13286.88")


def test_search_single_rate_out_of_range_is_refused_before_the_search_runs(member_client, stage) -> None:
    scene = Linked(stage)
    response = _search_get(member_client, stage, scene.rnd, scene.part, scene.kp_item, "x", single_rate="101")
    assert response.status_code == 400  # а не 422 «запрос не поискать»


# ---------------------------------------------------------------------------
#  Кеш сцены
# ---------------------------------------------------------------------------


@pytest.fixture
def scene_cache(monkeypatch):
    monkeypatch.setattr(settings, "STAGE_SCENE_CACHE_TTL_S", 600)
    monkeypatch.setattr(settings, "TYPICAL_RATES_CACHE_TTL_S", 600)
    typical_rates_cache.invalidate()
    stage_scene_cache.invalidate()
    yield
    stage_scene_cache.invalidate()
    typical_rates_cache.invalidate()


@pytest.mark.parametrize("route", ["round", "offer", "panel"])
def test_single_rate_does_not_change_the_scene_key_so_two_rates_build_the_scene_once(
    api, stage, builds, scene_cache, route
) -> None:
    scene = Work(stage)
    base = _url(stage.tender, scene.rnd, scene.part)
    path = {
        "round": f"/api/v1/tenders/{stage.tender.id}/rounds/{scene.rnd.id}/our-price",
        "offer": base,
        "panel": f"{base}/lines/{scene.item.id}",
    }[route]

    first = api.get(path, params={"single_rate": "20"})
    second = api.get(path, params={"single_rate": "10"})
    third = api.get(path)

    assert (first.status_code, second.status_code, third.status_code) == (200, 200, 200)
    assert builds.n == 1
    assert first.json() != second.json()  # ставка применена при сборке ответа, а не взята из кеша


def test_single_rate_restates_the_new_sums_and_the_neighbours(member_client, stage) -> None:
    scene = Three(stage)

    body = _round_ok(member_client, stage.tender, scene.rnd, single_rate="10")
    offer = _ok(member_client, stage.tender, scene.rnd, scene.a, single_rate="10")

    view = _participant(body, scene.a)
    for key in ("class_median_whole", "to_class_median"):
        assert _shown(view[key]) == D(view[key]["net"]) * D("1.1")
    cell = _cell(body["total"], scene.a)
    assert _shown(cell["amount"]) == D(cell["amount"]["net"]) * D("1.1")
    neighbours = {n["offer_id"]: n for n in offer["round_offers"]}
    assert neighbours[scene.b.offer.id]["kp_total"] == _participant(body, scene.b)["totals"]["kp_total"]
    assert D(neighbours[scene.b.offer.id]["vat_rate"]) == D("22")
    assert neighbours[scene.c.offer.id]["kp_total"] is None
