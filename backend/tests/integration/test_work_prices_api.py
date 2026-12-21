"""Маршруты «Цен работ» (спека `2026-12-20-work-prices-design.md` §3.2, §6, §9 п. 8; задача 6).

Сцена — 10 договоров одной семьи (вымышленные названия и цены), коммитится по-настоящему: пул
собирает отдельный снимок базы и чужих незакоммиченных данных не видит. Роль меняется через
`committing_client.auth_state["role"]`.
"""

from __future__ import annotations

import re
import time
from contextlib import contextmanager
from decimal import Decimal
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

from models import Contractor, UserRole
from services.context_routing import route_position
from services.work_prices_cache import work_prices_pool_cache
from tests import comparison_fixtures as fx
from tests.integration.test_our_price_load import World, _simple_variant
from tests.integration.test_our_price_round_api import FULL_YEARS

pytestmark = pytest.mark.integration

D = Decimal
BASE = "/api/v1/work-prices"
MONEY = re.compile(r"^\d+\.\d{2}$")
FAMILY_TITLE = "Утепление фасада"
LINE_TITLE = "Утепление стен"
EXTRA_TITLE = "Монтаж подсистемы"
CONTRACTS = 10
TARGET = "2026-08"


def _shared_line(world, proposal, first, *, unit_cost, title):
    """Ещё одна строка в контексте `first`: каталожная позиция та же (название и единица в каталоге
    уникальны), поэтому маршрутизация даёт тот же контекст и семья с вариантом уже стоят на нём."""
    item = world.f.PositionItemFactory.create(
        proposal=proposal,
        is_chapter=False,
        job_title_in_proposal=title,
        catalog_position_id=first.catalog_position_id,
        unit_id=world.unit_id,
        unit_cost_total=unit_cost,
        total_cost_total=D("1000"),
        suggested_quantity=D("10"),
        quantity=D("10"),
        section_chain_id=world.whole_chain.id,
    )
    context_id = route_position(world.db, position_item_id=item.id).context_id
    assert context_id == first.context_id
    item.context_id = context_id
    world.db.flush()
    return item


@pytest.fixture
def scene(committing_db, committing_factories):
    """Десять договоров с одной строкой «Утепление стен» по разным ценам; у трёх первых — ещё и
    строка «Монтаж подсистемы» (отдельный контекст); ряд индексов на 2024–2026."""
    admin = committing_factories.UserFactory.create(role=UserRole.admin)
    world = World(committing_db, committing_factories, admin)
    family, schema = world.family(FAMILY_TITLE)
    _, variant = _simple_variant(world, family, schema)
    contracts, items, extras = [], [], []
    for index in range(CONTRACTS):
        contract = world.contract()
        _, proposal = world.estimate(contract)
        cost = D(100) + 10 * index
        if index == 0:
            items.append(world.line(proposal, title=LINE_TITLE, family=family, variant=variant, unit_cost=cost))
            extras.append(world.line(proposal, title=EXTRA_TITLE, family=family, variant=variant, unit_cost=D("300")))
        else:
            items.append(_shared_line(world, proposal, items[0], unit_cost=cost, title=LINE_TITLE))
            if index < 3:
                extras.append(_shared_line(world, proposal, extras[0], unit_cost=D("300"), title=EXTRA_TITLE))
        contracts.append(contract)
    series_id = fx.series_with_years(committing_db, "Ряд проверки", FULL_YEARS)
    committing_db.commit()
    return SimpleNamespace(
        world=world,
        family=family,
        schema=schema,
        variant=variant,
        contracts=contracts,
        items=items,
        extras=extras,
        series_id=series_id,
    )


@pytest.fixture
def api(committing_client, committing_session_factory):
    """Клиент и прогретый пул: первый запрос теста не платит за сборку."""
    work_prices_pool_cache.get_pool(committing_session_factory)
    return committing_client


def _get(api, path, **params):
    return api.get(f"{BASE}{path}", params=params)


def _ok(api, path, **params):
    response = _get(api, path, **params)
    assert response.status_code == 200, response.text
    return response.json()


def _paths(scene, card):
    """Пять маршрутов раздела на одной сцене: (метка, путь)."""
    family = scene.family.id
    context = scene.items[0].context_id
    return [
        ("list", "/families"),
        ("card", f"/families/{family}"),
        ("contexts", f"/families/{family}/variants/{scene.variant.id}/contexts"),
        ("lines", f"/families/{family}/contexts/{context}/lines"),
        ("contracts", f"/families/{family}/contracts"),
    ]


class TestAccess:
    def test_any_signed_in_user_reads_all_five_routes_and_only_admin_can_edit(self, scene, api):
        for role, can_edit in ((UserRole.admin, True), (UserRole.member, False)):
            api.auth_state["role"] = role
            for label, path in _paths(scene, None):
                response = _get(api, path)
                assert response.status_code == 200, (role, label, response.text)
            assert _ok(api, f"/families/{scene.family.id}")["family"]["can_edit"] is can_edit

    def test_anonymous_gets_401_on_every_route(self, scene, anon_client):
        for label, path in _paths(scene, None):
            assert anon_client.get(f"{BASE}{path}").status_code == 401, label


class TestBuilderFactoryDependency:
    def test_every_route_builds_the_pool_through_the_builder_factory_not_the_request_one(
        self, scene, api, committing_session_factory, monkeypatch
    ):
        """Маршруты раздела берут фабрику сборщика зависимостью `get_pool_session_factory` (свой engine вне
        общего пула запросов, спека §3.2), а не `get_session_factory`: здесь фабрика общего пула запрещена,
        кэш выключен, и каждый из пяти маршрутов собирает пул через фабрику сборщика."""
        from config import settings
        from database import get_pool_session_factory, get_session_factory
        from main import app

        used: list[int] = []

        def forbidden():
            raise AssertionError("сборщик пула взял фабрику общего пула запросов")

        def counted():
            used.append(1)
            return committing_session_factory()

        monkeypatch.setattr(settings, "WORK_PRICES_POOL_ENABLED", False)
        overrides = app.dependency_overrides
        saved = {key: overrides[key] for key in (get_session_factory, get_pool_session_factory)}
        # не monkeypatch.setitem: его откат шёл бы после очистки подмен в `committing_client`
        overrides[get_session_factory] = lambda: forbidden
        overrides[get_pool_session_factory] = lambda: counted
        try:
            for label, path in _paths(scene, None):
                before = len(used)
                _ok(api, path)
                assert len(used) > before, label
        finally:
            overrides.update(saved)


@contextmanager
def _statements_after_pool(monkeypatch, db_engine):
    """Считает SQL-операторы с того мига, как `get_pool` вернул пул (до него — пользователь запроса)."""
    box = {"armed": False, "count": 0, "statements": []}
    original = work_prices_pool_cache.get_pool

    def wrapped(session_factory):
        pool = original(session_factory)
        box["armed"] = True
        return pool

    def count(_conn, _cursor, statement, *_args, **_kwargs):
        if box["armed"]:
            box["count"] += 1
            box["statements"].append(statement)

    monkeypatch.setattr(work_prices_pool_cache, "get_pool", wrapped)
    sa.event.listen(db_engine, "before_cursor_execute", count)
    try:
        yield box
    finally:
        sa.event.remove(db_engine, "before_cursor_execute", count)


class TestNoSqlAfterThePool:
    def test_the_counter_sees_a_statement_made_after_the_pool(self, scene, api, db_engine, monkeypatch):
        with _statements_after_pool(monkeypatch, db_engine) as box:
            _ok(api, "/families")
            assert box["armed"] and box["count"] == 0
            with db_engine.connect() as connection:
                connection.execute(sa.text("SELECT 1"))
        assert box["count"] == 1

    @pytest.mark.parametrize("with_q", [False, True])
    @pytest.mark.parametrize("with_inflation", [False, True])
    def test_no_route_runs_sql_after_the_pool(self, scene, api, db_engine, monkeypatch, with_q, with_inflation):
        params = {"vat_mode": "single"}
        if with_inflation:
            params |= {"inflation_series_id": scene.series_id, "target_month": TARGET}
        if with_q:
            params["q"] = "утепление"
        with _statements_after_pool(monkeypatch, db_engine) as box:
            for label, path in _paths(scene, None):
                response = _get(api, path, **params)
                assert response.status_code == 200, (label, response.text)
        assert box["armed"]
        assert box["count"] == 0, box["statements"]


def _detail(response):
    detail = response.json()["detail"]
    assert isinstance(detail, dict), detail
    return detail


class TestRefusals:
    def test_unknown_family_is_404_family_not_found_on_every_route(self, scene, api):
        for path in (
            "/families/999999",
            f"/families/999999/variants/{scene.variant.id}/contexts",
            f"/families/999999/contexts/{scene.items[0].context_id}/lines",
            "/families/999999/contracts",
        ):
            response = _get(api, path)
            assert response.status_code == 404, path
            assert _detail(response)["code"] == "family_not_found"

    def test_variant_and_context_missing_from_the_pool_are_404_not_in_pool_with_the_version(self, scene, api):
        version = _ok(api, f"/families/{scene.family.id}")["pool_version"]
        for path in (
            f"/families/{scene.family.id}/variants/999999/contexts",
            f"/families/{scene.family.id}/contexts/999999/lines",
        ):
            response = _get(api, path)
            assert response.status_code == 404, path
            detail = _detail(response)
            assert detail["code"] == "not_in_pool"
            assert detail["pool_version"] == version

    def test_a_variant_of_another_family_is_not_in_the_pool_of_this_one(self, scene, api):
        other, other_schema = scene.world.family("Другая семья")
        _, other_variant = _simple_variant(scene.world, other, other_schema, text="70 мм")
        scene.world.db.commit()
        response = _get(api, f"/families/{scene.family.id}/variants/{other_variant.id}/contexts")
        assert response.status_code == 404
        assert _detail(response)["code"] == "not_in_pool"

    @pytest.mark.parametrize("q", ["у", " у ", "а б", ""])
    def test_a_search_of_one_sign_is_422_search_query_invalid(self, scene, api, q):
        for path in ("/families", f"/families/{scene.family.id}"):
            response = _get(api, path, q=q)
            assert response.status_code == 422, (path, q)
            assert _detail(response)["code"] == "search_query_invalid"

    def test_bad_work_types_is_422_work_types_invalid_and_none_is_a_valid_word(self, scene, api):
        for path in ("/families", f"/families/{scene.family.id}", f"/families/{scene.family.id}/contracts"):
            response = _get(api, path, work_types="x")
            assert response.status_code == 422, path
            assert _detail(response)["code"] == "work_types_invalid"
            assert _get(api, path, work_types="none").status_code == 200

    def test_month_without_a_series_is_400_with_the_display_text(self, scene, api):
        for path in ("/families", f"/families/{scene.family.id}"):
            response = _get(api, path, target_month=TARGET)
            assert response.status_code == 400, path
            assert response.json()["detail"].startswith("Целевой месяц задан без ряда индексов")

    def test_other_bad_inputs_are_refused_before_the_pool(self, scene, api):
        family = f"/families/{scene.family.id}"
        assert _get(api, family, vat_mode="bad").status_code == 400
        assert _get(api, family, target_month="2026-13", inflation_series_id=scene.series_id).status_code == 400
        assert _get(api, family, period_from="x").status_code == 400
        assert _get(api, family, zone="nowhere").status_code == 422
        assert _get(api, "/families", sort="best").status_code == 422
        assert _get(api, "/families", dir="up").status_code == 422
        for key in ("title", "contracts", "lines", "usual", "spread", "period"):
            for direction in ("asc", "desc"):
                assert _get(api, "/families", sort=key, dir=direction).status_code == 200, (key, direction)
        for path, params, code in (
            ("/families", {"unit_id": "abc"}, "unit_id_invalid"),
            (family, {"values": "7"}, "values_invalid"),
            (family, {"values": "7:x"}, "values_invalid"),
        ):
            response = _get(api, path, **params)
            assert response.status_code == 422, params
            assert _detail(response)["code"] == code

    def test_a_contract_without_an_amendment_date_in_the_selection_is_422_with_its_number(
        self, scene, api, committing_db
    ):
        contract = scene.contracts[0]
        amendment, proposal = scene.world.estimate(contract, amendment_no=1)
        amendment.data_prepared_on_date = None
        _shared_line(scene.world, proposal, scene.items[0], unit_cost=D("150"), title=LINE_TITLE)
        committing_db.commit()
        params = {"inflation_series_id": scene.series_id, "target_month": TARGET}
        for _label, path in _paths(scene, None):
            response = _get(api, path, **params)
            assert response.status_code == 422, path
            detail = _detail(response)
            assert detail["code"] == "amendment_date_missing"
            assert contract.contract_number in detail["message"]
        assert _get(api, f"/families/{scene.family.id}").status_code == 200


class TestEnvelope:
    def test_every_route_carries_the_label_caption_and_display(self, scene, api):
        for label, path in _paths(scene, None):
            body = _ok(api, path)
            assert re.fullmatch(r"[0-9a-f]+:\d+", body["pool_version"]), label
            assert body["caption"] == {"vat": "Суммы показаны без НДС (нетто).", "inflation": None}, label
            assert body["inflation"] is None and body["target_month"] is None, label
            assert body["single_rate"] is None, label
            assert [D(rate) for rate in body["rate_options"]] == [D(20)], label

    def test_single_rate_without_a_value_gets_the_contracts_rate_and_the_caption_names_it(self, scene, api):
        for label, path in _paths(scene, None):
            body = _ok(api, path, vat_mode="single")
            assert D(body["single_rate"]) == 20, label
            assert "20 %" in body["caption"]["vat"], label

    def test_inflation_is_returned_echoed_and_captioned_on_every_route(self, scene, api):
        for label, path in _paths(scene, None):
            body = _ok(api, path, inflation_series_id=scene.series_id, target_month=TARGET)
            assert body["target_month"] == TARGET, label
            assert body["inflation"]["series_id"] == scene.series_id, label
            assert body["inflation"]["target_month"] == TARGET, label
            assert body["inflation"]["sentence"] == body["caption"]["inflation"], label
            assert "Цены приведены к августу 2026 по ряду «Ряд проверки»" in body["caption"]["inflation"], label

    def test_a_series_without_a_month_gets_the_current_month(self, scene, api):
        body = _ok(api, "/families", inflation_series_id=scene.series_id, target_month=TARGET)
        assert body["target_month"] == TARGET
        # без месяца умолчание разрешает сервер; текущий месяц может выйти за годы ряда проверки
        response = _get(api, "/families", inflation_series_id=scene.series_id)
        assert response.status_code in (200, 422)
        if response.status_code == 200:
            assert re.fullmatch(r"\d{4}-\d{2}", response.json()["target_month"])


class TestShapes:
    def test_card_money_is_strings_with_two_places_and_the_head_is_complete(self, scene, api):
        body = _ok(api, f"/families/{scene.family.id}")
        assert body["family"]["id"] == scene.family.id and body["family"]["title"] == FAMILY_TITLE
        assert body["family"]["unit"] and body["family"]["category_id"] is not None
        (types,) = body["types"]
        assert types["work_type_id"] == "none" and types["contracts"] == CONTRACTS
        for key in ("usual", "q1", "q3", "low", "high"):
            assert MONEY.match(types[key]), (key, types[key])
        assert body["cloud"] and all(MONEY.match(p["price"]) for p in body["cloud"])
        assert all(str(p["contract_id"]) in body["contract_refs"] for p in body["cloud"])
        ref = next(iter(body["contract_refs"].values()))
        assert {"id", "number", "object_title", "contractor_title", "month"} <= set(ref)
        assert body["excluded"] == {"total": 0, "by_reason": {}}
        assert body["query_applied"] is False
        (variant,) = body["variants"]
        assert variant["variant_id"] == scene.variant.id and variant["values"][0]["text"] == "50 мм"
        assert body["filters"]["work_types"] and "period" in body["filters"]

    def test_list_has_summary_units_categories_rows_and_dots(self, scene, api):
        body = _ok(api, "/families")
        assert body["summary"]["families_total"] == 1 and body["summary"]["lines_total"] == CONTRACTS + 3
        assert [u["title"] for u in body["units"][:5]] == ["м²", "м³", "шт", "м", "т"]
        assert body["categories"]
        (row,) = body["families"]
        assert row["family_id"] == scene.family.id and row["match"] is None
        assert row["dots"][0]["work_type_id"] == "none" and len(row["dots"][0]["ratios"]) == CONTRACTS
        assert MONEY.match(row["types"][0]["usual"])

    def test_contexts_lines_and_contracts_carry_the_contract_and_sort_by_price(self, scene, api):
        family = scene.family.id
        contexts = _ok(api, f"/families/{family}/variants/{scene.variant.id}/contexts")["contexts"]
        assert len(contexts) == 2
        wide = max(contexts, key=lambda c: len(c["contracts"]))
        assert len(wide["contracts"]) == CONTRACTS and wide["contracts"][0]["contract"]["number"]
        prices = [D(c["price"]) for c in wide["contracts"]]
        assert prices == sorted(prices)

        lines = _ok(api, f"/families/{family}/contexts/{wide['context_id']}/lines")["lines"]
        assert len(lines) == CONTRACTS
        line_prices = [D(line["price"]) for line in lines]
        assert line_prices == sorted(line_prices) and all(MONEY.match(line["price"]) for line in lines)
        assert {"number", "object_title", "contractor_title", "month"} <= set(lines[0]["contract"])
        assert {"position_item_id", "title", "section", "quantity", "unit", "ratio"} <= set(lines[0])

        body = _ok(api, f"/families/{family}/contracts")
        assert body["contracts"] == [] and len(body["early"]) == CONTRACTS
        assert {"contract_id", "contract", "deviation", "shared", "work_type_id"} <= set(body["early"][0])

    def test_facet_selection_through_values_and_none(self, scene, api):
        family = f"/families/{scene.family.id}"
        facet = _ok(api, family)["filters"]["facets"][0]
        value = facet["values"][0]
        chosen = _ok(api, family, values=f"{facet['parameter_id']}:{value['value_id']}")
        assert chosen["types"][0]["lines"] == CONTRACTS + 3
        unspecified = _ok(api, family, values=f"{facet['parameter_id']}:none")
        assert unspecified["types"] == []

    def test_cloud_keeps_points_outside_the_facet_dimmed_and_other_filters_stay_hard(self, scene, api):
        family = f"/families/{scene.family.id}"
        facet = _ok(api, family)["filters"]["facets"][0]
        value = facet["values"][0]
        plain = _ok(api, family)
        assert plain["cloud"] and all(p["in_filter"] is True for p in plain["cloud"])
        chosen = _ok(api, family, values=f"{facet['parameter_id']}:{value['value_id']}")
        assert len(chosen["cloud"]) == len(plain["cloud"]) and all(p["in_filter"] is True for p in chosen["cloud"])
        # фасет «не уточнено» отсекает все строки: плита пуста, а точки остаются, погасшими
        outside = _ok(api, family, values=f"{facet['parameter_id']}:none")
        assert outside["types"] == []
        assert len(outside["cloud"]) == len(plain["cloud"]) and all(p["in_filter"] is False for p in outside["cloud"])
        # вид и зона по-прежнему убирают точки
        assert _ok(api, family, values=f"{facet['parameter_id']}:none", zone="underground")["cloud"] == []
        assert _ok(api, family, work_types="99999")["cloud"] == []


class TestSearchQuery:
    def test_an_explicit_q_is_always_applied_to_the_card(self, scene, api):
        family = f"/families/{scene.family.id}"
        plain = _ok(api, family)
        by_title = _ok(api, family, q="фасада")
        by_line = _ok(api, family, q="подсистемы")
        assert (
            by_line["query_applied"] is True and by_title["query_applied"] is True and plain["query_applied"] is False
        )

        listed = _ok(api, "/families", q="фасада")["families"][0]["match"]
        assert listed["kind"] == "family"
        assert _ok(api, "/families", q="подсистемы")["families"][0]["match"]["kind"] == "line"

        # Название семьи не заменяет строку: список передаёт `q` в карточку лишь при совпадении строки (§8.2),
        # а явный `q` ссылки применяется всегда — выборка по строкам, которых нет, пуста.
        assert by_title["types"] == []
        assert by_line["types"][0]["lines"] == 3 and plain["types"][0]["lines"] == CONTRACTS + 3

    def test_the_same_rule_holds_for_the_expansions_and_the_contracts_tab(self, scene, api):
        family = scene.family.id
        title_only = _ok(api, f"/families/{family}/variants/{scene.variant.id}/contexts", q="фасада")
        assert title_only["contexts"] == []
        line_hit = _ok(api, f"/families/{family}/variants/{scene.variant.id}/contexts", q="подсистемы")
        assert [c["title"] for c in line_hit["contexts"]] == [EXTRA_TITLE]
        body = _ok(api, f"/families/{family}/contracts", q="подсистемы")
        assert len(body["early"]) == 3


class TestSearchQueryLinkSurvivesChanges:
    def test_the_link_with_q_stays_empty_after_the_matched_lines_are_gone(self, scene, api, committing_db):
        """Сценарий Codex: ссылка с q открыта, потом строки, совпавшие с q, ушли из пула (потеряли цену). Карточка по той же
        ссылке по-прежнему пуста (`query_applied`), а не показывает цены других работ."""
        family = f"/families/{scene.family.id}"
        before = _ok(api, family, q="подсистемы")
        assert before["types"][0]["lines"] == 3 and before["query_applied"] is True
        for extra in scene.extras:
            committing_db.get(type(extra), extra.id).unit_cost_total = None  # строка без цены уходит из пула
        committing_db.commit()
        after = _ok(api, family, q="подсистемы")
        assert after["types"] == [] and after["cloud"] == [] and after["query_applied"] is True
        contracts = _ok(api, f"{family}/contracts", q="подсистемы")
        assert contracts["contracts"] == [] and contracts["early"] == []


class TestSearchQueryUnderWorkTypes:
    def test_q_under_a_work_type_without_hits_gives_empty(self, scene, api, committing_db):
        """Строка, совпавшая с `q`, есть только у договоров другого вида: `q` применяется всегда, а под видом
        без совпадений выборка пуста (спека §4.6), а не все цены вида."""
        other = scene.world.f.WorkTypeFactory.create(title="Отделка")
        for contract in scene.contracts[:3]:
            contract.work_type_id = other.id
        committing_db.commit()
        family = f"/families/{scene.family.id}"
        assert _ok(api, "/families", q="подсистемы", work_types="none")["families"] == []
        card = _ok(api, family, q="подсистемы", work_types="none")
        assert card["types"] == [] and card["query_applied"] is True
        assert _ok(api, family, work_types="none")["types"][0]["lines"] == CONTRACTS - 3
        contracts = _ok(api, f"{family}/contracts", q="подсистемы", work_types="none")
        assert contracts["contracts"] == [] and contracts["early"] == []
        contexts = _ok(api, f"{family}/variants/{scene.variant.id}/contexts", q="подсистемы", work_types="none")
        assert contexts["contexts"] == []
        typed = _ok(api, family, q="подсистемы", work_types=str(other.id))
        assert typed["types"][0]["lines"] == 3


class TestLabels:
    def test_expansion_and_card_requested_without_a_write_between_carry_equal_labels(self, scene, api):
        family = scene.family.id
        card = _ok(api, f"/families/{family}")
        contexts = _ok(api, f"/families/{family}/variants/{scene.variant.id}/contexts")
        lines = _ok(api, f"/families/{family}/contexts/{scene.items[0].context_id}/lines")
        contracts = _ok(api, f"/families/{family}/contracts")
        listed = _ok(api, "/families")
        versions = {b["pool_version"] for b in (card, contexts, lines, contracts, listed)}
        assert len(versions) == 1

    def test_a_write_between_the_requests_gives_a_different_label(self, scene, api, committing_db):
        family = scene.family.id
        before = _ok(api, f"/families/{family}")["pool_version"]
        committing_db.add(Contractor(title="Новый", inn="7700000001", address="а", accreditation="да"))
        committing_db.commit()
        after = _ok(api, f"/families/{family}/variants/{scene.variant.id}/contexts")["pool_version"]
        assert before != after
        assert _ok(api, f"/families/{family}")["pool_version"] == after


class TestSpeed:
    def test_list_and_card_on_ten_contracts_answer_in_a_second_with_a_threefold_margin(self, scene, api):
        for path in ("/families", f"/families/{scene.family.id}"):
            started = time.perf_counter()
            response = _get(api, path, q="утепление")
            elapsed = time.perf_counter() - started
            assert response.status_code == 200
            assert elapsed < 3.0, (path, elapsed)
