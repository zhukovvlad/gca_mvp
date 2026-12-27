"""Правило подбора пользователя в панели строки: параметр `ignore` (спека А12 §2-§4, критерии 1-4, 7-10).

Сцена — как у `test_variant_params_api`: главные параметры «Толщина» (обязательный), «Марка» и «Отделка»
(отпускаемые, значит правило каталога — «не учитывать Марку и Отделку»). Названия и числа выдуманы; эталоны
посчитаны руками.
"""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

import crud.our_price as our_price
from models import ContextParameterValue, LumpSumOverride
from services.stage_cache import stage_scene_cache
from tests.integration import test_stage_cache_api as stage_cache_tests
from tests.integration.test_analog_scene import _hist, _kp_part, _line
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import _line_of, _ok, _panel, _panel_get, _system_scene, _url
from tests.integration.test_our_price_round_api import Stage
from tests.integration.test_ref_analogs_target import _body as _ref_body
from tests.integration.test_ref_analogs_target import _link_conversion, _linked, _panel_row
from tests.integration.test_stage_cache_api import Sc, fetch
from tests.integration.test_variant_params_api import _mains, _variant

pytestmark = pytest.mark.integration

D = Decimal

# фикстуры кэша этапа — те же, что у `test_stage_cache_api`: запись сцены закрепляется перед каждым запросом
api = stage_cache_tests.api
builds = stage_cache_tests.builds
caches = stage_cache_tests.caches

NOT_APPLICABLE = "Для этой строки подбор по своему правилу недоступен."
OLD_SCHEMA = "Строка на прежней версии схемы семьи: переключение доступно после пересчёта варианта."
WITH_RUNG = "Правило подбора и ступень системы не задаются вместе."


def _not_main(token) -> str:
    return f"Параметр {token} не главный параметр семьи строки."


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


def _ids(*parameters) -> str:
    return ",".join(str(p.id) for p in parameters)


def _scene(stage, world, db, history, kp=("t50", "mA", "fX")):
    """Договоры истории `(ключи варианта, цена)` и строка КП; у `rows` — строки договоров по порядку."""
    mains = _mains(stage, world, db)
    chain = world.chain(("Раздел А",), "whole")
    rows = [
        _hist(stage, cost, chain=chain, variant=_variant(stage, world, mains, *keys))[2] for keys, cost in history
    ]
    rnd, part = _kp_part(stage)
    item = _line(stage, part.proposal, D("120"), chain=chain, variant=_variant(stage, world, mains, *kp))
    db.flush()
    return SimpleNamespace(mains=mains, rnd=rnd, part=part, item=item, chain=chain, rows=rows)


def _get(client, stage, sc, ignore=None, **params):
    if ignore is not None:
        params["ignore"] = ignore
    return _panel_get(client, stage.tender, sc.rnd, sc.part, sc.item, **params)


def _preview(client, stage, sc, ignore, **params) -> dict:
    response = _get(client, stage, sc, ignore, **params)
    assert response.status_code == 200, response.text
    return _panel(client, stage.tender, sc.rnd, sc.part, sc.item, ignore=ignore, **params)


def _normal(client, stage, sc) -> dict:
    return _panel(client, stage.tender, sc.rnd, sc.part, sc.item)


def _analog_ids(panel: dict) -> list[int]:
    return [a["analog_id"] for a in panel["analogs"]]


def _refusal(response, text: str) -> None:
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "rule_not_applicable"
    assert detail["message"] == text


# ---------------------------------------------------------------------------
#  Критерий 1 и нормализация
# ---------------------------------------------------------------------------


class TestCatalogRuleIsNotAPreview:
    def test_the_catalog_rule_in_any_order_with_repeats_gives_the_same_text_as_no_ignore(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])
        mains = sc.mains
        plain = _get(member_client, stage, sc)
        assert plain.status_code == 200

        for raw in (
            _ids(mains.mark, mains.finish),
            _ids(mains.finish, mains.mark),
            _ids(mains.finish, mains.mark, mains.finish, mains.mark),
        ):
            same = _get(member_client, stage, sc, raw)
            assert same.status_code == 200
            assert same.text == plain.text, raw

        body = _normal(member_client, stage, sc)
        assert body["rule"] == {"catalog_ignored": [mains.mark.id, mains.finish.id], "preview": None}
        assert body["line"]["work_rung"]["no"] == 1

    def test_an_empty_ignore_of_a_family_without_a_catalog_rule_is_not_a_preview(
        self, member_client, stage, world, db_session
    ):
        chain = world.chain(("Раздел А",), "whole")
        _hist(stage, D("100"), chain=chain)
        rnd, part = _kp_part(stage)
        item = _line(stage, part.proposal, D("120"), chain=chain)
        db_session.flush()
        sc = SimpleNamespace(rnd=rnd, part=part, item=item)
        plain = _get(member_client, stage, sc)

        same = _get(member_client, stage, sc, "")

        assert same.status_code == 200 and same.text == plain.text
        body = _normal(member_client, stage, sc)
        assert body["rule"] == {"catalog_ignored": [], "preview": None}
        assert body["line"]["work_rung"]["no"] == 1


# ---------------------------------------------------------------------------
#  Критерии 2-4: просмотр
# ---------------------------------------------------------------------------


class TestPreview:
    def test_loosening_takes_the_pool_of_rung_two_instead_of_the_exact_analogs(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100")), (("t80", "mB", "fY"), D("130"))])
        mains = sc.mains
        before = _normal(member_client, stage, sc)
        assert before["line"]["work_rung"]["no"] == 1
        assert _analog_ids(before) == [sc.rows[0].id]

        panel = _preview(member_client, stage, sc, _ids(mains.thickness, mains.mark, mains.finish))

        assert panel["line"]["work_rung"]["no"] == 2
        assert sorted(_analog_ids(panel)) == sorted(row.id for row in sc.rows)
        assert panel["rule"]["catalog_ignored"] == [mains.mark.id, mains.finish.id]
        assert panel["rule"]["preview"] == {
            "ignored": [
                {"parameter_id": mains.thickness.id, "name": "Толщина", "by": "user"},
                {"parameter_id": mains.mark.id, "name": "Марка", "by": "catalog"},
                {"parameter_id": mains.finish.id, "name": "Отделка", "by": "catalog"},
            ],
            "required_by_user": [],
        }
        # снятая шкала (толщина) сужается до ближайших значений и в `released` не входит (спека А12 §3 п. 5)
        assert panel["line"]["work_rung"]["released"] == ["Марка", "Отделка"]
        assert [n["name"] for n in panel["line"]["work_rung"]["nearest"]] == ["Толщина"]
        assert [p["match"] for p in panel["line"]["params"]] == ["nearest", "ignored", "ignored"]
        assert [c["name"] for c in panel["analog_columns"]] == ["Толщина", "Марка", "Отделка"]
        assert all(len(a["released_values"]) == 3 for a in panel["analogs"])

    def test_tightening_drops_the_analog_with_another_value_and_names_the_required_parameter(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mB", "fX"), D("100")), (("t50", "mA", "fY"), D("110"))])
        mains = sc.mains
        before = _normal(member_client, stage, sc)
        assert sorted(_analog_ids(before)) == sorted(row.id for row in sc.rows)

        panel = _preview(member_client, stage, sc, str(mains.finish.id))

        assert panel["line"]["work_rung"]["no"] == 2
        assert _analog_ids(panel) == [sc.rows[1].id]
        assert panel["line"]["analogs_count"] == 1
        assert panel["rule"]["preview"] == {
            "ignored": [{"parameter_id": mains.finish.id, "name": "Отделка", "by": "catalog"}],
            "required_by_user": [{"parameter_id": mains.mark.id, "name": "Марка"}],
        }
        assert panel["line"]["work_rung"]["released"] == ["Отделка"]
        assert [c["name"] for c in panel["analog_columns"]] == ["Отделка"]

    def test_an_empty_ignore_of_a_family_with_a_catalog_rule_is_rung_two_on_all_values(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100")), (("t50", "mB", "fX"), D("90"))])
        mains = sc.mains
        assert _normal(member_client, stage, sc)["line"]["work_rung"]["no"] == 1

        panel = _preview(member_client, stage, sc, "")

        assert panel["line"]["work_rung"]["no"] == 2
        assert panel["line"]["work_rung"]["released"] == []
        assert _analog_ids(panel) == [sc.rows[0].id]
        assert panel["analog_columns"] == []
        assert panel["rule"]["preview"] == {
            "ignored": [],
            "required_by_user": [
                {"parameter_id": mains.mark.id, "name": "Марка"},
                {"parameter_id": mains.finish.id, "name": "Отделка"},
            ],
        }
        assert [p["match"] for p in panel["line"]["params"]] == ["required", "required", "required"]

    def test_params_of_the_preview_carry_the_ids_the_user_rule_match_and_the_catalog_releasable_flag(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t80", "mB", "fY"), D("100"))])
        mains = sc.mains

        panel = _preview(member_client, stage, sc, str(mains.thickness.id))

        params = panel["line"]["params"]
        assert [p["parameter_id"] for p in params] == [mains.thickness.id, mains.mark.id, mains.finish.id]
        assert [p["match"] for p in params] == ["ignored", "required", "required"]
        assert [p["releasable"] for p in params] == [False, True, True]
        assert panel["line"]["params_basis"] == "catalog"  # аналогов по правилу пользователя нет

    def test_a_preview_without_a_rung_takes_the_rule_by_the_user_catalog_setting(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t80", "mB", "fY"), D("100"))])
        mains = sc.mains

        panel = _preview(member_client, stage, sc, _ids(mains.mark, mains.finish))
        assert panel["rule"]["preview"] is None  # правило каталога — не просмотр

        panel = _preview(member_client, stage, sc, str(mains.finish.id))

        assert panel["line"]["state"] == "no_history"
        assert panel["line"]["work_rung"] is None
        assert panel["line"]["params_basis"] == "catalog"
        assert [p["match"] for p in panel["line"]["params"]] == ["required", "required", "ignored"]
        assert [p["releasable"] for p in panel["line"]["params"]] == [False, True, True]

    def test_the_blocks_of_the_normal_answer_that_the_rule_does_not_change_are_empty(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mB", "fX"), D("100"))])

        panel = _preview(member_client, stage, sc, "")

        assert panel["group_lines"] == []
        assert panel["reference_zones"] == []
        assert panel["reference_links"] == []
        assert panel["parts_reference"] == []
        assert "other_zones" not in panel["line"]

    def test_the_comment_and_the_zone_chain_are_as_in_the_normal_answer(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100")), (("t80", "mB", "fY"), D("130"))])
        mains = sc.mains
        before = _normal(member_client, stage, sc)

        panel = _preview(member_client, stage, sc, _ids(mains.thickness, mains.mark, mains.finish))

        assert panel["line"]["work_rung"]["no"] == 2
        assert panel["comment"] == before["comment"]
        assert panel["zone_chain"] == before["zone_chain"]
        assert panel["line"]["file_ours"] == before["line"]["file_ours"]

    def test_a_conflict_of_the_required_parameter_blocks_the_rung_and_the_answer_is_200(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])
        mains = sc.mains
        db_session.add(
            ContextParameterValue(
                context_id=sc.item.context_id,
                schema_id=stage.schema.id,
                parameter_id=mains.mark.id,
                value_id=None,
                source="path_conflict",
            )
        )
        db_session.flush()
        assert _normal(member_client, stage, sc)["line"]["work_rung"]["no"] == 2

        panel = _preview(member_client, stage, sc, str(mains.finish.id))

        assert panel["line"]["state"] == "no_history"
        assert panel["line"]["work_rung"] is None
        assert panel["analogs"] == []
        assert panel["rule"]["preview"]["required_by_user"] == [{"parameter_id": mains.mark.id, "name": "Марка"}]

    def test_a_member_gets_the_preview(self, member_client, stage, world, db_session):
        sc = _scene(stage, world, db_session, [(("t50", "mB", "fX"), D("100"))])

        assert _get(member_client, stage, sc, "").status_code == 200


# ---------------------------------------------------------------------------
#  Решения строки в просмотре (Review Focus 4)
# ---------------------------------------------------------------------------


class TestDecisionsStayOutOfThePreview:
    def test_the_saved_target_and_agreement_are_not_in_the_preview_and_come_back_in_the_normal_answer(
        self, api, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100")), (("t50", "mB", "fX"), D("90"))])
        url = f"/api/v1/tenders/{stage.tender.id}/rounds/{sc.rnd.id}/our-price/offers/{sc.part.offer.id}/lines/{sc.item.id}"
        assert api.put(f"{url}/target", json={"kind": "freshest"}).status_code == 204
        assert api.put(f"{url}/agreed", json={"value": "130", "basis": "net"}).status_code == 204
        before = _normal(api, stage, sc)
        assert before["line"]["agreed"] is not None
        assert before["line"]["choice"] is not None
        assert before["line"]["target_kind"] == "agreed"

        panel = _preview(api, stage, sc, "")

        assert panel["line"]["agreed"] is None
        assert panel["line"]["choice"] is None
        assert panel["line"]["target_kind"] == "lowest"
        # шаблон и файл подрядчику — из обычного расчёта с решениями (спека А12 §4.2): сцена просмотра решения
        # гасит в своей копии, а не в общих словарях сцены, которые читают шаблон и файл того же запроса
        assert panel["comment"] == before["comment"]
        assert panel["line"]["comment_kind"] == before["line"]["comment_kind"]
        assert panel["line"]["file_ours"] == before["line"]["file_ours"]
        assert _normal(api, stage, sc) == before

    def test_the_reference_target_is_not_in_the_preview_and_comes_back_in_the_normal_answer(
        self, admin_client, stage
    ):
        scene, ctx = _linked(stage)
        url = f"{_url(stage.tender, scene.rnd, scene.part)}/lines/{scene.kp_item.id}"
        row = _panel_row(ctx.panel(admin_client), scene.ref_item.id)
        body = _ref_body(scene.ref_item.id, origin="link", conversion=_link_conversion(row))
        assert admin_client.put(f"{url}/target", json=body).status_code == 204
        before = ctx.panel(admin_client)
        assert before["line"]["target_kind"] == "reference"
        assert before["line"]["choice"]["kind"] == "reference"
        assert before["reference_links"] != []
        catalog = before["rule"]["catalog_ignored"]
        ignore = "" if catalog else str(scene.kp_param.id)

        panel = _preview(admin_client, stage, SimpleNamespace(rnd=scene.rnd, part=scene.part, item=scene.kp_item), ignore)

        assert panel["rule"]["preview"] is not None
        assert panel["line"]["choice"] is None
        assert panel["line"]["target_kind"] != "reference"
        assert panel["reference_links"] == []
        assert panel["reference_zones"] == []
        assert panel["comment"] == before["comment"]
        assert panel["line"]["file_ours"] == before["line"]["file_ours"]
        assert ctx.panel(admin_client) == before


# ---------------------------------------------------------------------------
#  Критерий 7: отказы
# ---------------------------------------------------------------------------


class TestRefusals:
    def test_a_system_line_is_refused(self, member_client, stage):
        rnd, part, items = _system_scene(stage)
        sc = SimpleNamespace(rnd=rnd, part=part, item=items[0])

        _refusal(_get(member_client, stage, sc, ""), NOT_APPLICABLE)

    def test_a_lump_line_is_refused(self, member_client, stage, world, db_session):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])
        db_session.add(LumpSumOverride(position_item_id=sc.item.id, verdict="lump", set_by=world.admin.id))
        db_session.flush()

        _refusal(_get(member_client, stage, sc, ""), NOT_APPLICABLE)

    def test_a_line_without_a_variant_is_refused(self, member_client, stage, world, db_session):
        chain = world.chain(("Раздел А",), "whole")
        rnd, part = _kp_part(stage)
        item = _line(stage, part.proposal, D("120"), chain=chain, variant=None)
        db_session.flush()

        _refusal(_get(member_client, stage, SimpleNamespace(rnd=rnd, part=part, item=item), ""), NOT_APPLICABLE)

    def test_a_line_without_a_price_has_no_ladder_and_is_refused(self, member_client, stage, world, db_session):
        chain = world.chain(("Раздел А",), "whole")
        rnd, part = _kp_part(stage)
        item = _line(stage, part.proposal, D("0"), chain=chain)
        db_session.flush()

        _refusal(_get(member_client, stage, SimpleNamespace(rnd=rnd, part=part, item=item), ""), NOT_APPLICABLE)

    def test_a_line_on_the_previous_schema_is_refused_before_the_ids_are_read(
        self, member_client, stage, world, db_session
    ):
        """Без отказа 2 лестница «только значения» дала бы строке на старой схеме неверную причину «нет истории»."""
        chain = world.chain(("Раздел А",), "whole")
        _hist(stage, D("100"), chain=chain)
        rnd, part = _kp_part(stage)
        item = _line(stage, part.proposal, D("120"), chain=chain)
        db_session.flush()
        world.supersede(stage.family, stage.schema)
        sc = SimpleNamespace(rnd=rnd, part=part, item=item)

        _refusal(_get(member_client, stage, sc, ""), OLD_SCHEMA)
        _refusal(_get(member_client, stage, sc, "999999999"), OLD_SCHEMA)

    @pytest.mark.parametrize("token", ["999999999", "abc", "-1", "1.5"])
    def test_a_token_that_is_not_a_main_parameter_of_the_family_is_refused(
        self, member_client, stage, world, db_session, token
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])

        _refusal(_get(member_client, stage, sc, token), _not_main(token))
        _refusal(_get(member_client, stage, sc, f"{sc.mains.mark.id},{token}"), _not_main(token))

    def test_a_secondary_parameter_is_not_a_main_one(self, member_client, stage, world, db_session):
        color = world.param(stage.schema, 4, "Цвет", role="secondary")
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])

        _refusal(_get(member_client, stage, sc, str(color.id)), _not_main(color.id))

    @pytest.mark.parametrize("params", [{"level": "v", "scope": "cls"}, {"level": "v"}, {"scope": "all"}])
    def test_ignore_together_with_level_or_scope_is_refused(self, member_client, stage, world, db_session, params):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])

        _refusal(_get(member_client, stage, sc, str(sc.mains.mark.id), **params), WITH_RUNG)

    @pytest.mark.parametrize("params", [{"level": "v", "scope": "cls"}, {"scope": "all"}])
    def test_ignore_equal_to_the_catalog_rule_together_with_level_or_scope_is_refused_too(
        self, member_client, stage, world, db_session, params
    ):
        """Нормализация «набор каталога — не просмотр» идёт после отказа 4, а не вместо него."""
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])
        mains = sc.mains

        for raw in (_ids(mains.mark, mains.finish), _ids(mains.finish, mains.mark, mains.mark)):
            _refusal(_get(member_client, stage, sc, raw, **params), WITH_RUNG)

    def test_a_line_without_a_rule_is_refused_before_the_ids_are_read(self, member_client, stage, world, db_session):
        rnd, part, items = _system_scene(stage)
        _refusal(_get(member_client, stage, SimpleNamespace(rnd=rnd, part=part, item=items[0]), "abc"), NOT_APPLICABLE)

        chain = world.chain(("Раздел А",), "whole")
        rnd, part = _kp_part(stage)
        item = _line(stage, part.proposal, D("120"), chain=chain, variant=None)
        db_session.flush()
        _refusal(_get(member_client, stage, SimpleNamespace(rnd=rnd, part=part, item=item), "abc,1"), NOT_APPLICABLE)


# ---------------------------------------------------------------------------
#  Критерий 10: поле rule без ignore
# ---------------------------------------------------------------------------


class TestRuleField:
    def test_it_is_null_for_a_system_a_lump_a_row_without_a_variant_without_a_ladder_and_on_the_old_schema(
        self, member_client, stage, world, db_session
    ):
        rnd, part, items = _system_scene(stage)
        system = _normal(member_client, stage, SimpleNamespace(rnd=rnd, part=part, item=items[0]))
        assert system["rule"] is None

        chain = world.chain(("Раздел Б",), "whole")
        rnd, part = _kp_part(stage)
        lump = _line(stage, part.proposal, D("120"), chain=chain)
        db_session.add(LumpSumOverride(position_item_id=lump.id, verdict="lump", set_by=world.admin.id))
        no_variant = _line(stage, part.proposal, D("120"), chain=chain, variant=None)
        no_price = _line(stage, part.proposal, D("0"), chain=chain)
        old = _line(stage, part.proposal, D("120"), chain=chain)
        db_session.flush()
        world.supersede(stage.family, stage.schema)

        for item in (lump, no_variant, no_price, old):
            body = _normal(member_client, stage, SimpleNamespace(rnd=rnd, part=part, item=item))
            assert body["rule"] is None, item.id

    def test_a_work_has_the_catalog_rule_in_the_order_of_the_schema(self, member_client, stage, world, db_session):
        sc = _scene(stage, world, db_session, [])

        body = _normal(member_client, stage, sc)

        assert body["rule"] == {"catalog_ignored": [sc.mains.mark.id, sc.mains.finish.id], "preview": None}
        assert [p["parameter_id"] for p in body["line"]["params"]] == [
            sc.mains.thickness.id,
            sc.mains.mark.id,
            sc.mains.finish.id,
        ]

    def test_the_params_of_the_offer_row_carry_the_ids_too(self, member_client, stage, world, db_session):
        sc = _scene(stage, world, db_session, [])

        row = _line_of(_ok(member_client, stage.tender, sc.rnd, sc.part), sc.item)

        assert [p["parameter_id"] for p in row["params"]] == [
            sc.mains.thickness.id,
            sc.mains.mark.id,
            sc.mains.finish.id,
        ]


# ---------------------------------------------------------------------------
#  Оракул
# ---------------------------------------------------------------------------


def test_the_preview_line_equals_the_same_line_of_the_whole_offer_on_the_preview_scene(
    member_client, stage, world, db_session
):
    sc = _scene(
        stage,
        world,
        db_session,
        [(("t50", "mA", "fX"), D("100")), (("t80", "mB", "fY"), D("130")), (("t50", "mB", "fX"), D("110"))],
    )
    mains = sc.mains
    # в КП ещё строки: та же семья с другим вариантом и строка без варианта — оракул считает весь оффер
    _line(stage, sc.part.proposal, D("130"), chain=sc.chain, variant=_variant(stage, world, mains, "t80", "mB", "fY"))
    _line(stage, sc.part.proposal, D("90"), chain=sc.chain, variant=None)
    db_session.flush()
    ignore = frozenset({mains.thickness.id, mains.finish.id})
    panel = _preview(member_client, stage, sc, _ids(mains.thickness, mains.finish))

    scene = our_price._scene_for(
        db_session, stage.tender.id, sc.rnd.id, sc.part.offer.id, inflation_series_id=None
    )
    participant = scene.participants[0]
    info = scene.families[stage.family.id]
    preview_scene = our_price._rule_scene(scene, participant, stage.family.id, info, ignore)
    whole = our_price._evaluate(preview_scene, participant)
    assert len(whole.lines) == 3
    oracle = whole.lines[sc.item.id]

    assert oracle.ladder is not None and oracle.ladder.rung_no == 2
    assert [c["contract_id"] for c in panel["contracts"]] == [c.contract_id for c in oracle.contracts]
    assert panel["line"]["state"] == oracle.state.value
    assert panel["line"]["work_rung"]["no"] == oracle.ladder.rung_no
    assert _analog_ids(panel) == [a.position_item_id for a in oracle.ladder.analogs]
    assert panel["line"]["analogs_count"] == len(oracle.ladder.analogs)
    assert panel["line"]["lowest"]["analog_id"] == oracle.ladder.lowest.analog_id
    assert panel["line"]["freshest"]["analog_id"] == oracle.ladder.freshest.analog_id


# ---------------------------------------------------------------------------
#  Критерии 8 и 9: ничего не пишется, общая сцена не тронута
# ---------------------------------------------------------------------------

_WRITE_TABLES = (
    "kp_line_targets",
    "kp_line_agreements",
    "kp_line_comments",
    "kp_family_rungs",
    "kp_sent_files",
    "family_parameters",
)


def _counts(db) -> dict:
    """Число строк и полное содержимое таблиц записи: «не прибавилось и не изменилось» (критерий 8)."""
    out = {table: db.execute(sa.text(f"select count(*) from {table}")).scalar_one() for table in _WRITE_TABLES}
    out.update({f"{table}:rows": db.execute(sa.text(f"select * from {table} order by 1")).all() for table in _WRITE_TABLES})
    out["releasable"] = db.execute(sa.text("select id, releasable from family_parameters order by id")).all()
    return out


def test_a_series_of_previews_writes_nothing_keeps_the_generation_and_leaves_the_other_screens_as_they_were(
    api, stage, world, db_session, caches, builds
):
    sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100")), (("t80", "mB", "fY"), D("130"))])
    mains = sc.mains
    shared = Sc(stage, sc.rnd, sc.part, sc.item)
    # решения строки есть: просмотр, который их гасил бы или переписывал в базе, был бы виден по содержимому таблиц
    assert api.put(f"{shared.line_url}/target", json={"kind": "freshest"}).status_code == 204
    assert api.put(f"{shared.line_url}/agreed", json={"value": "130", "basis": "net"}).status_code == 204
    assert api.put(f"{shared.line_url}/comment", json={"text": "Просим снизить"}).status_code == 204
    caches.on()
    screens = fetch(api, shared, names={"round", "offer"})
    normal = api.get(shared.line_url).text
    built = builds.n
    generation = stage_scene_cache.generation()
    counts = _counts(db_session)

    for raw in ("", str(mains.mark.id), str(mains.finish.id), _ids(mains.thickness, mains.mark, mains.finish)):
        assert api.get(shared.line_url, params={"ignore": raw}).status_code == 200
    for raw in ("999999999", "abc"):
        assert api.get(shared.line_url, params={"ignore": raw}).status_code == 422

    assert stage_scene_cache.generation() == generation
    assert builds.n == built  # просмотры взяли сцену из кэша
    assert _counts(db_session) == counts
    assert fetch(api, shared, names={"round", "offer"}) == screens
    assert api.get(shared.line_url).text == normal


def test_the_normal_panel_after_a_preview_is_byte_equal_to_the_one_before_it(
    api, stage, world, db_session, caches
):
    """Пулы общей `WorkHistory` кэшированной сцены просмотр не подменяет."""
    sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100")), (("t80", "mB", "fY"), D("130"))])
    mains = sc.mains
    shared = Sc(stage, sc.rnd, sc.part, sc.item)
    caches.on()
    before = api.get(shared.line_url).text

    for raw in (_ids(mains.thickness, mains.mark, mains.finish), str(mains.finish.id), ""):
        assert api.get(shared.line_url, params={"ignore": raw}).status_code == 200
        assert api.get(shared.line_url).text == before

    caches.off()
    assert api.get(shared.line_url).text == before


class TestToTargetUnderARule:
    def test_a_preview_has_no_conclusion_and_the_catalog_rule_answers_as_usual(
        self, member_client, stage, world, db_session
    ):
        sc = _scene(stage, world, db_session, [(("t50", "mA", "fX"), D("100"))])
        mains = sc.mains
        plain = _normal(member_client, stage, sc)

        same = _preview(member_client, stage, sc, _ids(mains.mark, mains.finish))
        other = _preview(member_client, stage, sc, _ids(mains.mark))

        assert plain["to_target"] is not None
        assert same["to_target"] == plain["to_target"]
        assert other["rule"]["preview"] is not None
        assert other["to_target"] is None
