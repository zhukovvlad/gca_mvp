"""Виды работ на действующих поверхностях (спека `2026-12-20-work-prices-design.md` §2.2, §2.3; план,
задача 2). Класс «Подозрительные строки»: строка сравнивается только с договорами своего вида, другие
виды показываются рядом (`other_types`) и подозрения не ставят.

Сцена — как в `test_suspicious_api`; названия объектов и числа выдуманы.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal
from functools import partial
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

import crud.our_price as crud_our_price
import crud.reference_search as crud_reference_search
import crud.suspicious_lines as crud_suspicious
from crud.our_price_inflation import plan_history_inflation
from models import Estimate
from money.inflation import YearMonth
from services.stage_cache import stage_scene_cache
from tests import comparison_fixtures as fx
from tests.integration.test_lump_sum_load import Scene
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import (
    _json,
    _ok,
    _pair,
    _panel,
    _panel_get,
    _url,
)
from tests.integration.test_our_price_round_api import (
    FULL_YEARS,
    SERIES_NAME,
    Stage,
)
from tests.integration.test_our_price_round_api import _get as _round_get
from tests.integration.test_suspicious_api import URL, _get, _item

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def scene(db_session, factories, admin_client):
    return Scene(db_session, factories, admin_client.user)


def _typed_contract(scene, work_type_id):
    """Договор с видом работ (или без: `None`) и его смета с КП."""
    contract = scene.f.ContractFactory.create(work_type_id=work_type_id)
    estimate = scene.f.EstimateFactory.create(contract=contract)
    lot = scene.f.LotFactory.create(estimate=estimate)
    proposal = scene.f.ProposalFactory.create(lot=lot, contractor=contract.contractor, vat_rate=D("0"))
    return SimpleNamespace(estimate=estimate, proposal=proposal, contract_id=contract.id)


def _strip_types(value):
    """Ответ без новых ключей `other_types` и `work_type` — для равенства прежнему."""
    if isinstance(value, dict):
        return {k: _strip_types(v) for k, v in value.items() if k not in ("other_types", "work_type")}
    if isinstance(value, list):
        return [_strip_types(v) for v in value]
    return value


def _without_work_types(monkeypatch):
    """Индекс как до фичи: карта видов не передаётся, все договоры — одна группа `None`."""
    real = crud_suspicious.build_suspicion_index
    monkeypatch.setattr(crud_suspicious, "build_suspicion_index", lambda lines, neighbors, **_: real(lines, neighbors))


def _three_with_outlier(scene, work_type_id):
    """Три договора «10, 100, 100» одного вида: дешёвая строка — выброс вниз."""
    contracts = [_typed_contract(scene, work_type_id) for _ in range(3)]
    cheap = _item(scene, contracts[0], D("10"))
    _item(scene, contracts[1], D("100"))
    _item(scene, contracts[2], D("100"))
    return SimpleNamespace(cheap=cheap, contracts=contracts)


class TestSuspiciousLinesByWorkType:
    @pytest.mark.parametrize("typed", [True, False], ids=["one_known_type", "all_without_type"])
    def test_single_group_equals_previous_answer(self, scene, admin_client, monkeypatch, typed):
        """Все договоры одного известного вида и все договоры без вида: ответ списка и панели равен
        прежнему после удаления `other_types` и `work_type`; «прежний» — индекс без карты видов."""
        wt = scene.f.WorkTypeFactory.create().id if typed else None
        fixture = _three_with_outlier(scene, wt)
        own = {fixture.cheap.id: fixture.contracts[0].contract_id}

        after_list = _get(admin_client, URL)
        after_panel = crud_suspicious.analog_suspicions(scene.db, own)
        _without_work_types(monkeypatch)
        before_list = _get(admin_client, URL)
        before_panel = crud_suspicious.analog_suspicions(scene.db, own)

        assert [row["position_item_id"] for row in after_list["unresolved"]] == [fixture.cheap.id]
        assert after_list["unresolved"][0]["prices"]["other_types"] == []
        assert after_panel[fixture.cheap.id]["suspicion"]["prices"]["other_types"] == []
        assert _strip_types(after_list) == _strip_types(before_list)
        assert _strip_types(after_panel) == _strip_types(before_panel)

    def _mixed(self, scene, finishing_prices):
        """3 генподряда по 100, отделки (`finishing_prices`, первая — строка-кандидат) и 1 без вида. Отделок
        пять, а не три: однородность группы требует `Q3 <= 2 * Q1` по ценам договоров, и выброс ×10 при
        трёх договорах группу сам же делает неоднородной."""
        general = scene.f.WorkTypeFactory.create(title="Генподряд")
        finishing = scene.f.WorkTypeFactory.create(title="Отделка")
        for _ in range(3):
            _item(scene, _typed_contract(scene, general.id), D("100"))
        finishing_contracts = [_typed_contract(scene, finishing.id) for _ in finishing_prices]
        items = [_item(scene, c, p) for c, p in zip(finishing_contracts, finishing_prices, strict=True)]
        _item(scene, _typed_contract(scene, None), D("55"))
        return SimpleNamespace(general=general, finishing=finishing, candidate=items[0])

    def test_price_ten_times_general_but_equal_to_finishing_is_not_suspicious(self, scene, admin_client):
        """Отделка по 1000 при генподряде по 100: ×10 к генподряду и ×1 к отделке."""
        self._mixed(scene, [D("1000")] * 5)

        response = _get(admin_client, URL)

        assert response["unresolved"] == []

    def test_price_ten_times_finishing_is_suspicious_and_shows_other_types(self, scene, admin_client):
        """Отделка 1000, 100 ×4: строка ×10 к отделке — выброс; генподряд (100) ей ×1, по нему
        подозрение не ставится, а группа есть в `other_types`; группа без вида — тоже, последней."""
        fx = self._mixed(scene, [D("1000")] + [D("100")] * 4)

        response = _get(admin_client, URL)

        assert [row["position_item_id"] for row in response["unresolved"]] == [fx.candidate.id]
        row = response["unresolved"][0]
        assert [f["direction"] for f in row["facts"]] == ["up"]
        assert row["facts"][0]["contracts"] == 5  # группа выброса — отделка, не генподряд
        other = row["prices"]["other_types"]
        assert [o["work_type"] for o in other] == [
            {"id": fx.general.id, "title": "Генподряд"},
            None,
        ]
        assert [len(o["contracts"]) for o in other] == [3, 1]
        assert other[0]["usual"] == "100"
        assert other[0]["homogeneous"] is True
        assert other[1]["usual"] is None
        assert {c["contract_id"] for o in other for c in o["contracts"]}.isdisjoint(
            {c["contract_id"] for c in row["prices"]["contracts"]}
        )

    def test_panel_matches_list_for_other_types(self, scene, admin_client):
        fx = self._mixed(scene, [D("1000")] + [D("100")] * 4)
        row = _get(admin_client, URL)["unresolved"][0]
        own_contract = row["contract"]["id"]

        panel = crud_suspicious.analog_suspicions(scene.db, {fx.candidate.id: own_contract})

        assert panel[fx.candidate.id]["suspicion"]["prices"] == row["prices"]

    def test_merged_group_would_be_homogeneous_but_types_are_split(self, scene, admin_client):
        """Против пустого прохождения: 16 генподрядов по 100 и 5 отделок по 1000 в одной группе были бы
        однородны (Q3 = 100) и дали бы выброс ×10 по отделке; по видам отделка равна себе — подозрения нет."""
        general = scene.f.WorkTypeFactory.create(title="Генподряд")
        finishing = scene.f.WorkTypeFactory.create(title="Отделка")
        for _ in range(16):
            _item(scene, _typed_contract(scene, general.id), D("100"))
        for _ in range(5):
            _item(scene, _typed_contract(scene, finishing.id), D("1000"))

        assert _get(admin_client, URL)["unresolved"] == []


# ---------------------------------------------------------------------------
#  «Против нашей цены»: свой вид и подключённые виды (задача 3)
# ---------------------------------------------------------------------------

_NEW_KEYS = frozenset({"tender_work_type", "available_work_types", "other_types", "work_type"})


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def _without_new_keys(value):
    """Ответ без ключей, которые завела задача: для равенства ответу «до»."""
    if isinstance(value, dict):
        return {k: _without_new_keys(v) for k, v in value.items() if k not in _NEW_KEYS}
    if isinstance(value, list):
        return [_without_new_keys(v) for v in value]
    return value


def _split_off(monkeypatch):
    """Сцена и поиск как до разбиения по видам: вся история, без отбора."""
    stage_scene_cache.invalidate()
    monkeypatch.setattr(crud_our_price, "_build_scene", partial(crud_our_price._build_scene, split_work_types=False))
    monkeypatch.setattr(
        crud_reference_search,
        "search_reference",
        partial(crud_reference_search.search_reference, split_work_types=False),
    )


def _typed_history(stage_, cost, work_type_id, *, dated=False, **kwargs):
    """Договор истории вида `work_type_id` (или без вида) с одной строкой; `dated` — период 2025-02."""
    contract, estimate, proposal = stage_.history(cost, **kwargs)
    contract.work_type_id = work_type_id
    if dated:
        contract.signed_date = dt.date(2025, 2, 20)
        estimate.data_prepared_on_date = None
    stage_.db.flush()
    return contract, estimate


def _line_url(stage_, rnd, part, item) -> str:
    return f"{_url(stage_.tender, rnd, part)}/lines/{item.id}"


def _search_json(client, stage_, rnd, part, item, **params) -> dict:
    stage_.db.flush()
    response = client.get(f"{_line_url(stage_, rnd, part, item)}/reference-search", params={"q": "Работа", **params})
    assert response.status_code == 200, response.text
    return _json(response)


def _surfaces(client, stage_, rnd, part, item, **params) -> dict:
    """Ответы четырёх поверхностей: этап, КП, панель строки и справочный поиск."""
    return {
        "stage": _json(_round_get(client, stage_.tender, rnd, **params)),
        "offer": _ok(client, stage_.tender, rnd, part, **params),
        "panel": _panel(client, stage_.tender, rnd, part, item, **params),
        "search": _search_json(client, stage_, rnd, part, item, **params),
    }


class TestWorkTypesEqualityOracle:
    """Однородная история: ответы равны ответам без разбиения по видам, за вычетом новых ключей."""

    @pytest.mark.parametrize("series", [False, True], ids=["nominal", "inflation"])
    @pytest.mark.parametrize("typed", [True, False], ids=["one_known_type", "all_without_type"])
    def test_answers_equal_to_unsplit_history(self, stage, admin_client, monkeypatch, typed, series):
        wt = stage.f.WorkTypeFactory.create().id if typed else None
        stage.tender.work_type_id = wt
        for cost in (D("100"), D("140"), D("120")):
            _typed_history(stage, cost, wt, dated=series)
        rnd = stage.round(held_on=dt.date(2026, 8, 10))
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))
        params = {}
        if series:
            params["inflation_series_id"] = fx.series_with_years(stage.db, SERIES_NAME, FULL_YEARS)
        stage.db.flush()

        after = _surfaces(admin_client, stage, rnd, part, item, **params)
        _split_off(monkeypatch)
        before = _surfaces(admin_client, stage, rnd, part, item, **params)

        # не пустое сравнение: панель нашла аналоги, поиск — строки, этап — договоры
        assert len(after["panel"]["analogs"]) == 3
        assert len(after["search"]["rows"]) == 3
        assert len(after["stage"]["history"]["contracts"]) == 3
        assert after["panel"]["other_types"] == []
        assert after["panel"]["available_work_types"] == []
        assert after["search"]["other_types"] == []
        for name in after:
            assert _without_new_keys(after[name]) == _without_new_keys(before[name]), name


class _Mixed:
    """Тендер на генподряде; история: три генподряда (100, 120, 140), две отделки (1000, 2000) и один без
    вида (5000); КП участника — нетто 120 за единицу."""

    def __init__(self, stage_, *, dated=False, finishing_undated=False):
        f = stage_.f
        self.stage = stage_
        self.general = f.WorkTypeFactory.create(title="Генподряд")
        self.finishing = f.WorkTypeFactory.create(title="Отделка")
        stage_.tender.work_type_id = self.general.id
        self.general_contracts = [
            _typed_history(stage_, cost, self.general.id, dated=dated)[0] for cost in (D("100"), D("120"), D("140"))
        ]
        self.finishing_contracts = [
            _typed_history(stage_, cost, self.finishing.id, dated=dated)[0] for cost in (D("1000"), D("2000"))
        ]
        self.untyped_contract = _typed_history(stage_, D("5000"), None, dated=dated)[0]
        if finishing_undated:
            amendment, _ = stage_.world.estimate(self.finishing_contracts[0], amendment_no=1)
            amendment.data_prepared_on_date = None
        self.rnd = stage_.round(held_on=dt.date(2026, 8, 10))
        self.part = stage_.participant(self.rnd, "Подрядчик А")
        self.item = stage_.kp(self.part, D("144"))
        stage_.db.flush()
        self.series = None
        if dated:
            self.series = fx.series_with_years(stage_.db, SERIES_NAME, FULL_YEARS)

    def params(self, **extra):
        return {**({} if self.series is None else {"inflation_series_id": self.series}), **extra}

    def panel(self, client, **extra):
        return _panel(client, self.stage.tender, self.rnd, self.part, self.item, **self.params(**extra))


class TestStageOwnType:
    def test_stage_and_offer_use_only_own_type_contracts(self, stage, admin_client):
        mixed = _Mixed(stage)
        general_ids = {c.id for c in mixed.general_contracts}

        for body in (
            _json(_round_get(admin_client, stage.tender, mixed.rnd)),
            _ok(admin_client, stage.tender, mixed.rnd, mixed.part),
        ):
            assert {c["id"] for c in body["history"]["contracts"]} == general_ids
            participant = body["participants"][0]
            # медиана класса: ₽/м² общих договоров 1,0 / 1,2 / 1,4 при площади 1000 — без отделок и «без вида»
            assert _pair(participant["class_median_per_sqm"])[0] == D("1.2")
            for article in body["articles"]:
                fork = (
                    article["ours_class_per_sqm"]
                    if "ours_class_per_sqm" in article
                    else article["cells"][0]["ours_class_per_sqm"]
                )
                if fork is not None:
                    assert _pair(fork["min"])[0] == D("1.0")
                    assert _pair(fork["max"])[0] == D("1.4")
            total_fork = body["total"].get("ours_class_per_sqm") or body["total"]["cells"][0]["ours_class_per_sqm"]
            assert _pair(total_fork["min"])[0] == D("1.0")
            assert _pair(total_fork["max"])[0] == D("1.4")

    def test_work_types_fields_of_stage_and_panel(self, stage, admin_client):
        mixed = _Mixed(stage)
        expected_available = [
            {"work_type": {"id": mixed.finishing.id, "title": "Отделка"}, "contracts": 2},
            {"work_type": None, "contracts": 1},
        ]
        body = _json(_round_get(admin_client, stage.tender, mixed.rnd))
        panel = mixed.panel(admin_client)

        for answer in (body, panel):
            assert answer["tender_work_type"] == {"id": mixed.general.id, "title": "Генподряд"}
            assert answer["available_work_types"] == expected_available

    def test_panel_has_only_own_type_ladder_without_the_parameter(self, stage, admin_client):
        mixed = _Mixed(stage)

        panel = mixed.panel(admin_client)

        general_ids = {c.id for c in mixed.general_contracts}
        assert {a["contract_id"] for a in panel["analogs"]} == general_ids
        rng = panel["line"]["range"]
        assert [_pair(rng[k])[0] for k in ("min", "max", "median")] == [D("100"), D("140"), D("120")]
        assert panel["other_types"] == []


class TestPanelOtherTypes:
    def test_connected_types_come_as_separate_elements_and_main_block_is_unchanged(self, stage, admin_client):
        mixed = _Mixed(stage)
        plain = mixed.panel(admin_client)

        panel = mixed.panel(admin_client, extra_work_types=f"{mixed.finishing.id},none")

        other = panel["other_types"]
        assert [o["work_type"] for o in other] == [{"id": mixed.finishing.id, "title": "Отделка"}, None]
        finishing, untyped = other
        assert (finishing["contracts"], finishing["analogs"]) == (2, 2)
        assert [_pair(finishing["range"][k])[0] for k in ("min", "max", "median")] == [D("1000"), D("2000"), D("1500")]
        assert finishing["rung"]["no"] in (1, 2, 3, 4)
        assert (untyped["contracts"], untyped["analogs"]) == (1, 1)
        assert [_pair(untyped["range"][k])[0] for k in ("min", "max", "median")] == [D("5000")] * 3
        assert finishing["refused"] is None and untyped["refused"] is None
        # медиана своего вида та же, что без параметра, и остальной ответ тот же
        assert panel["line"]["range"] == plain["line"]["range"]
        assert {k: v for k, v in panel.items() if k != "other_types"} == {
            k: v for k, v in plain.items() if k != "other_types"
        }

    def test_own_type_and_types_without_contracts_are_skipped(self, stage, admin_client):
        mixed = _Mixed(stage)
        empty = stage.f.WorkTypeFactory.create(title="Кровля")

        panel = mixed.panel(admin_client, extra_work_types=f"{mixed.general.id},{empty.id},{mixed.finishing.id}")

        assert [o["work_type"]["id"] for o in panel["other_types"]] == [mixed.finishing.id]

    def test_malformed_extra_work_types_is_422(self, stage, admin_client):
        mixed = _Mixed(stage)

        response = _panel_get(admin_client, stage.tender, mixed.rnd, mixed.part, mixed.item, extra_work_types="abc")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "work_types_invalid"

    def test_type_without_amendment_date_is_refused_alone(self, stage, admin_client):
        mixed = _Mixed(stage, dated=True, finishing_undated=True)

        stage_body = _json(_round_get(admin_client, stage.tender, mixed.rnd, **mixed.params()))
        panel = mixed.panel(admin_client, extra_work_types=f"{mixed.finishing.id},none")

        assert "inflation" in stage_body  # отделка без даты ДС приведение своего вида не срывает
        assert "inflation" in panel
        finishing, untyped = panel["other_types"]
        assert finishing["refused"]["code"] == "amendment_date_missing"
        assert finishing["refused"]["message"]
        assert finishing["range"] is None and finishing["rung"] is None
        assert (finishing["contracts"], finishing["analogs"]) == (0, 0)
        assert untyped["refused"] is None
        assert untyped["range"] is not None and untyped["analogs"] == 1


class TestTenderWithoutType:
    def test_no_own_ladder_and_connected_type_gives_prices(self, stage, admin_client):
        general = stage.f.WorkTypeFactory.create(title="Генподряд")
        for cost in (D("100"), D("140")):
            _typed_history(stage, cost, general.id)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))
        stage.db.flush()

        plain = _panel(admin_client, stage.tender, rnd, part, item)
        connected = _panel(admin_client, stage.tender, rnd, part, item, extra_work_types=str(general.id))

        assert plain["tender_work_type"] is None
        assert plain["contracts"] == [] and plain["analogs"] == []
        assert plain["line"]["work_rung"] is None
        assert plain["available_work_types"] == [
            {"work_type": {"id": general.id, "title": "Генподряд"}, "contracts": 2}
        ]
        (other,) = connected["other_types"]
        assert other["work_type"]["id"] == general.id
        assert [_pair(other["range"][k])[0] for k in ("min", "max", "median")] == [D("100"), D("140"), D("120")]
        assert other["refused"] is None

    def test_search_without_type_finds_no_typed_rows_and_connected_type_is_a_group(self, stage, admin_client):
        """Справочный поиск тендера без вида: свой вид — группа `None`, договоры генподряда в выдачу не идут;
        подключённый генподряд — группой со своими строками (тот же отбор, что у сцены)."""
        general = stage.f.WorkTypeFactory.create(title="Генподряд")
        for cost in (D("100"), D("140")):
            _typed_history(stage, cost, general.id)
        rnd = stage.round()
        part = stage.participant(rnd, "Подрядчик А")
        item = stage.kp(part, D("144"))

        plain = _search_json(admin_client, stage, rnd, part, item)
        connected = _search_json(admin_client, stage, rnd, part, item, extra_work_types=str(general.id))

        assert plain["rows"] == [] and plain["total_lines"] == 0
        assert plain["other_types"] == []
        assert connected["rows"] == []
        (group,) = connected["other_types"]
        assert group["work_type"] == {"id": general.id, "title": "Генподряд"}
        assert group["refused"] is None and len(group["rows"]) == 2


class TestReferenceSearchTypes:
    def test_default_is_own_type_and_connected_types_come_with_work_type(self, stage, admin_client):
        mixed = _Mixed(stage)

        plain = _search_json(admin_client, stage, mixed.rnd, mixed.part, mixed.item)
        wide = _search_json(
            admin_client, stage, mixed.rnd, mixed.part, mixed.item, extra_work_types=f"{mixed.finishing.id},none"
        )

        general_ids = {c.id for c in mixed.general_contracts}
        assert {row["contract"]["id"] for row in plain["rows"]} == general_ids
        assert {row["work_type"]["id"] for row in plain["rows"]} == {mixed.general.id}
        assert plain["other_types"] == []
        assert wide["rows"] == plain["rows"]
        assert [g["work_type"] for g in wide["other_types"]] == [{"id": mixed.finishing.id, "title": "Отделка"}, None]
        finishing, untyped = wide["other_types"]
        assert {row["contract"]["id"] for row in finishing["rows"]} == {c.id for c in mixed.finishing_contracts}
        assert {row["work_type"]["id"] for row in finishing["rows"]} == {mixed.finishing.id}
        assert [row["work_type"] for row in untyped["rows"]] == [None]
        assert (finishing["total_lines"], untyped["total_lines"]) == (2, 1)

    def test_rows_of_a_connected_type_are_adjusted_by_the_plan_of_its_own_type(self, stage, admin_client):
        mixed = _Mixed(stage, dated=True)
        wide = _search_json(
            admin_client,
            stage,
            mixed.rnd,
            mixed.part,
            mixed.item,
            **mixed.params(extra_work_types=str(mixed.finishing.id)),
        )

        (group,) = wide["other_types"]
        finishing_estimates = {
            row["contract"]["id"]: stage.db.execute(
                sa.select(Estimate.id).where(Estimate.contract_id == row["contract"]["id"])
            ).scalar_one()
            for row in group["rows"]
        }
        plan = plan_history_inflation(
            stage.db, list(finishing_estimates.values()), series_id=mixed.series, target_month=YearMonth(2026, 8)
        )
        assert len(group["rows"]) == 2
        for row in group["rows"]:
            factor = plan.factor_by_estimate[finishing_estimates[row["contract"]["id"]]]
            nominal, price = D(row["nominal"]["net"]), D(row["price"]["net"])
            assert factor != 1
            assert abs(price - nominal * factor) < D("1e-20")

    def test_type_without_amendment_date_is_a_refused_group(self, stage, admin_client):
        mixed = _Mixed(stage, dated=True, finishing_undated=True)

        wide = _search_json(
            admin_client,
            stage,
            mixed.rnd,
            mixed.part,
            mixed.item,
            **mixed.params(extra_work_types=f"{mixed.finishing.id},none"),
        )

        finishing, untyped = wide["other_types"]
        assert finishing["refused"]["code"] == "amendment_date_missing"
        assert finishing["rows"] == [] and finishing["total_lines"] == 0
        assert untyped["refused"] is None and len(untyped["rows"]) == 1
        assert len(wide["rows"]) == 3  # свой вид искали и нашли, как без параметра
