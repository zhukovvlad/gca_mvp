"""Чтения класса — от объекта («Класс — свойство объекта», задача 2).

У договора и тендера своего класса для чтений больше нет: везде, где экран или отчёт показывает или
фильтрует класс договора или тендера, берётся класс ОБЪЕКТА (`objects.rate_class_id`). Тесты сцены
меняют класс объекта прямым `UPDATE objects` — записи договора и тендера не трогаются, поэтому любая
перемена в ответе доказывает, что чтение идёт от объекта, а не от колонок договора и тендера.

Названия и числа выдуманы.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.our_price as our_price
from crud import comparison as cmp
from crud import contracts as crud_contracts
from crud import dashboard as crud_dashboard
from crud import object_card as crud_object_card
from crud import references as crud_refs
from crud import tenders as crud_tenders
from crud.analytics import get_matrix
from crud.our_price_load import load_history
from crud.project_passport import get_project_passport
from crud.reports import bank_comparison, contract_summary
from models import (
    KpFamilyRung,
    KpLineAgreement,
    KpLineComment,
    KpLineTarget,
    KpSentFile,
    ObjectModel,
)
from tests.integration.test_analog_scene import _hist, _kp_part, _line
from tests.integration.test_analytics_api import _bare_position, _estimate_with, _position
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import _line_of
from tests.integration.test_our_price_round_api import Stage
from tests.integration.test_stage_cache_api import api, builds, caches, work_sc  # noqa: F401

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


# ---------------------------------------------------------------------------
#  Сцена: объект класса A с договором и тендером; класс объекта меняется прямым UPDATE
# ---------------------------------------------------------------------------


class Scene:
    """Объект класса `cls_a` с договором (смета, одна работа) и тендером (раунд)."""

    def __init__(self, db, factories):
        self.db = db
        self.f = factories
        self.cls_a = factories.RateClassFactory.create(title="Класс А")
        self.cls_b = factories.RateClassFactory.create(title="Класс Б")
        assert self.cls_a.id != self.cls_b.id
        self.obj = factories.ObjectFactory.create(
            rate_class=self.cls_a, area_aboveground_sp=D("100"), area_underground_sp=D("0")
        )
        self.contract = factories.ContractFactory.create(object=self.obj)
        self.tender = factories.TenderFactory.create(object=self.obj)
        self.rnd = factories.TenderRoundFactory.create(tender=self.tender, stage_no=1)
        _c, self.estimate, proposal = _estimate_with(factories, contract=self.contract)
        self.position = factories.CatalogPositionFactory.create()
        _position(factories, proposal, self.position, unit_cost="100", weight="10")
        db.flush()

    def reclass(self, rate_class):
        """Класс объекта — прямым `UPDATE`: договор и тендер не затронуты."""
        self.db.execute(
            sa.update(ObjectModel).where(ObjectModel.id == self.obj.id).values(rate_class_id=rate_class.id)
        )
        self.db.expire_all()


@pytest.fixture
def scene(db_session, factories):
    return Scene(db_session, factories)


def test_the_scene_rewrites_no_contract_or_tender_record(scene, db_session):
    """Предпосылка сцены: `UPDATE objects` не трогает ни одного поля строк договора и тендера
    (после `0034` своего класса у них нет — сравниваются строки целиком)."""
    rows = sa.text(
        "SELECT (SELECT to_jsonb(c) FROM contracts c WHERE id = :c), "
        "(SELECT to_jsonb(t) FROM tenders t WHERE id = :t)"
    )
    ids = {"c": scene.contract.id, "t": scene.tender.id}
    before = tuple(db_session.execute(rows, ids).one())

    scene.reclass(scene.cls_b)

    assert tuple(db_session.execute(rows, ids).one()) == before


# ---------------------------------------------------------------------------
#  Договор, тендер, «Против нашей цены»
# ---------------------------------------------------------------------------


def test_contract_row_and_card_follow_the_object_class(scene, db_session):
    scene.reclass(scene.cls_b)

    card = crud_contracts.get_contract_dict(db_session, scene.contract.id)
    listed = crud_contracts.list_contracts(db_session)["items"]

    assert (card["rate_class_id"], card["rate_class_title"]) == (scene.cls_b.id, "Класс Б")
    assert [(row["rate_class_id"], row["rate_class_title"]) for row in listed] == [(scene.cls_b.id, "Класс Б")]


def test_tender_list_and_card_follow_the_object_class(scene, db_session):
    scene.reclass(scene.cls_b)

    card = crud_tenders.get_tender_card(db_session, scene.tender.id)
    listed = crud_tenders.list_tenders(db_session)["items"]

    assert (card["rate_class_id"], card["rate_class_title"]) == (scene.cls_b.id, "Класс Б")
    assert [(row["rate_class_id"], row["rate_class_title"]) for row in listed] == [(scene.cls_b.id, "Класс Б")]


def test_our_price_head_and_history_contract_follow_the_object_class(scene, db_session):
    scene.reclass(scene.cls_b)

    head = our_price._load_head(db_session, scene.tender.id, scene.rnd.id)
    contracts, _lines = load_history(db_session, exclude_object_id=None)

    assert (head.rate_class_id, head.rate_class_title) == (scene.cls_b.id, "Класс Б")
    assert [(c.rate_class_id, c.rate_class_title) for c in contracts] == [(scene.cls_b.id, "Класс Б")]


# ---------------------------------------------------------------------------
#  Сравнение, матрица, отчёты, главная, паспорт
# ---------------------------------------------------------------------------


def test_comparison_column_follows_the_object_class(scene, db_session):
    scene.reclass(scene.cls_b)

    column = cmp.build_comparison(db_session, [scene.contract.id], vat_mode="net")["columns"][0]

    assert (column["rate_class_id"], column["rate_class_title"]) == (scene.cls_b.id, "Класс Б")


def test_matrix_column_and_rates_follow_the_object_class_filter_included(scene, db_session):
    """Фильтр класса B отдаёт колонку и ставки, фильтр A — нет."""
    scene.reclass(scene.cls_b)

    unfiltered = get_matrix(db_session)
    by_b = get_matrix(db_session, rate_class_id=scene.cls_b.id)
    by_a = get_matrix(db_session, rate_class_id=scene.cls_a.id)

    assert [(c["rate_class_id"], c["rate_class_title"]) for c in unfiltered["columns"]] == [
        (scene.cls_b.id, "Класс Б")
    ]
    assert [c["contract_id"] for c in by_b["columns"]] == [scene.contract.id]
    assert [cell["contract_id"] for row in by_b["rows"] for cell in row["cells"]] == [scene.contract.id]
    assert by_a["columns"] == [] and by_a["rows"] == []


def test_bank_report_row_and_totals_follow_the_object_class(scene, db_session):
    scene.f.RateStandardFactory.create(
        catalog_position=scene.position,
        rate_class=scene.cls_b,
        standard_unit_rate=D("90"),
        valid_from=dt.date(2020, 1, 1),
    )
    db_session.flush()
    scene.reclass(scene.cls_b)

    summary = contract_summary(db_session, scene.contract.id)
    bank = bank_comparison(db_session)
    by_a = bank_comparison(db_session, rate_class_id=scene.cls_a.id)

    assert summary["header"]["rate_class_title"] == "Класс Б"
    assert [(s["rate_class_id"], s["rate_class_title"]) for s in bank["sections"]] == [(scene.cls_b.id, "Класс Б")]
    assert [len(s["rows"]) for s in bank["sections"]] == [1]
    assert (bank["header"]["contracts"], bank["header"]["classes"]) == (1, 1)
    assert (by_a["header"]["contracts"], by_a["header"]["classes"], by_a["sections"]) == (0, 0, [])


def test_dashboard_ranking_follows_the_object_class(scene, db_session):
    scene.reclass(scene.cls_b)

    body = crud_dashboard.get_dashboard(db_session)
    card = next(c for c in body["ranking"] if c["object_id"] == scene.obj.id)

    assert (card["rate_class_id"], card["rate_class_title"]) == (scene.cls_b.id, "Класс Б")
    assert [lane["rate_class_id"] for lane in body["chart"]["classes"]] == [scene.cls_b.id]


def test_passport_follows_the_object_class(scene, db_session):
    scene.reclass(scene.cls_b)

    body = get_project_passport(db_session, scene.contract.id)

    assert body["contract"]["rate_class_title"] == "Класс Б"


# ---------------------------------------------------------------------------
#  Карточка объекта и справочник классов
# ---------------------------------------------------------------------------


def test_object_card_contract_row_has_no_rate_class_title(scene, db_session):
    body = crud_object_card.get_object_card(db_session, scene.obj.id)

    assert [row["id"] for row in body["contracts"]] == [scene.contract.id]
    assert "rate_class_title" not in body["contracts"][0]
    assert body["object"]["rate_class_id"] == scene.cls_a.id


def test_rate_class_contracts_count_is_the_contracts_of_its_objects(scene, db_session):
    """Договоры считаются по классу ОБЪЕКТА: у класса A два договора, у Б — ни одного; после смены наоборот."""
    scene.f.ContractFactory.create(object=scene.obj)
    db_session.flush()

    def counts():
        return {row["id"]: row["contracts_count"] for row in crud_refs.list_rate_classes(db_session)}

    before = counts()
    scene.reclass(scene.cls_b)
    after = counts()

    assert (before[scene.cls_a.id], before[scene.cls_b.id]) == (2, 0)
    assert (after[scene.cls_a.id], after[scene.cls_b.id]) == (0, 2)
    assert crud_refs.get_rate_class_dict(db_session, scene.cls_b.id)["contracts_count"] == 2


# ---------------------------------------------------------------------------
#  Критерий 14: фильтры класса — по классу объекта
# ---------------------------------------------------------------------------


def test_class_filters_select_by_the_object_class(db_session, factories):
    """Список договоров и сравнение (`ids` и `all=1`): договор объекта класса A не попадает в класс B."""
    cls_a = factories.RateClassFactory.create()
    cls_b = factories.RateClassFactory.create()
    in_a = factories.ContractFactory.create(object__rate_class=cls_a)
    in_b = factories.ContractFactory.create(object__rate_class=cls_b)
    db_session.flush()
    # Классы объектов меняются местами прямым UPDATE: колонки договоров хранят старые значения.
    for contract, new_class in ((in_a, cls_b), (in_b, cls_a)):
        db_session.execute(
            sa.update(ObjectModel).where(ObjectModel.id == contract.object_id).values(rate_class_id=new_class.id)
        )
    db_session.expire_all()

    listed = crud_contracts.list_contracts(db_session, rate_class_id=cls_b.id)["items"]
    by_all = cmp.resolve_selection(db_session, use_filter=True, rate_class_id=cls_b.id).contract_ids
    by_ids = cmp.resolve_selection(db_session, ids=[in_a.id, in_b.id], rate_class_id=cls_b.id).contract_ids

    assert [row["id"] for row in listed] == [in_a.id]
    assert by_all == [in_a.id]
    assert by_ids == [in_a.id]


def test_counter_of_classes_counts_distinct_object_classes(db_session, factories):
    """«Классов» на главной и в отчёте «для банка» — число различных классов объектов."""
    shared = factories.RateClassFactory.create()
    other = factories.RateClassFactory.create()
    merged = factories.RateClassFactory.create()
    object_ids = []
    for obj_class in (shared, shared, other):
        contract = factories.ContractFactory.create(object__rate_class=obj_class)
        _estimate_with(factories, contract=contract)
        object_ids.append(contract.object_id)
    db_session.flush()

    def counted():
        counters = crud_dashboard.base_counters(db_session, crud_dashboard.contract_layer(db_session))
        return counters["classes"], bank_comparison(db_session)["header"]["classes"]

    before = counted()
    # Все три объекта получают один класс прямым UPDATE: колонки договоров хранят прежние два.
    db_session.execute(sa.update(ObjectModel).where(ObjectModel.id.in_(object_ids)).values(rate_class_id=merged.id))
    db_session.expire_all()

    assert (before, counted()) == ((2, 2), (1, 1))


# ---------------------------------------------------------------------------
#  Критерий 10: норматив присутствия берётся по классу объекта
# ---------------------------------------------------------------------------


def test_presence_standard_follows_the_object_class(db_session, factories):
    cls_a = factories.RateClassFactory.create(title="Класс норматива А")
    cls_b = factories.RateClassFactory.create(title="Класс норматива Б")
    obj = factories.ObjectFactory.create(rate_class=cls_a)
    contract = factories.ContractFactory.create(object=obj)
    _c, _e, proposal = _estimate_with(factories, contract=contract, estimate_date=dt.date(2025, 6, 1))
    position = factories.CatalogPositionFactory.create()
    _bare_position(factories, proposal, position, price=None, weight=D("10"))
    for rate_class, rate in ((cls_a, "77"), (cls_b, "99")):
        factories.RateStandardFactory.create(
            catalog_position=position,
            rate_class=rate_class,
            standard_unit_rate=D(rate),
            valid_from=dt.date(2025, 1, 1),
            valid_to=dt.date(2025, 12, 31),
        )
    db_session.flush()

    def found():
        row = next(r for r in get_matrix(db_session)["rows"] if r["catalog_position_id"] == position.id)
        cell = next(c for c in row["cells"] if c["contract_id"] == contract.id)
        return D(cell["standard_unit_rate"])

    before = found()
    db_session.execute(sa.update(ObjectModel).where(ObjectModel.id == obj.id).values(rate_class_id=cls_b.id))
    db_session.expire_all()

    assert (before, found()) == (D("77"), D("99"))


# ---------------------------------------------------------------------------
#  Критерий 9: кэш сцены «Против нашей цены» не держит старый класс
# ---------------------------------------------------------------------------


def test_warm_stage_scene_picks_up_the_new_object_class(api, caches, builds, stage, world, db_session):  # noqa: F811
    sc = work_sc(stage, world)
    new_class = stage.f.RateClassFactory.create(title="Класс Н")
    caches.on()

    first = api.get(sc.offer_url).json()
    api.get(sc.offer_url)
    warm_builds = builds.n
    crud_refs.update_object(db_session, stage.tender.object_id, rate_class_id=new_class.id)
    after = api.get(sc.offer_url).json()
    rebuilt = builds.n
    round_body = api.get(sc.base).json()

    assert warm_builds == 1
    assert rebuilt == 2
    assert _line_of(first, sc.item)["work_rung"]["other_class"] is False
    assert _line_of(after, sc.item)["work_rung"]["other_class"] is True
    assert round_body["tender"]["rate_class"] == {"id": new_class.id, "title": "Класс Н"}


# ---------------------------------------------------------------------------
#  Критерий 11: смена класса тендерного объекта и решения строки
# ---------------------------------------------------------------------------


def test_reclassing_the_tender_object_keeps_decisions_and_resets_class_bound_choices(
    admin_client, stage, world, db_session, admin_user
):
    """Сцена спеки: один договор объекта класса A с аналогом X (работа) и системной строкой, тендер на
    объекте класса A; цель `analog` X и ступень семьи `Rung("v", "cls")`. После смены класса объекта на B
    решения целы, цель X активна (лестница — «другой класс»), ступень семьи неактивна `rung_empty`;
    возврат класса A — ступень снова активна."""
    # История: один договор объекта класса A — работа X и системная строка одного варианта.
    chain = world.chain(("Раздел А",), "whole")
    contract, estimate, analog = _hist(stage, D("100"), chain=chain)
    proposal = stage.db.get(type(analog.proposal), analog.proposal_id)
    _line(stage, proposal, D("1"), chain=chain, kind="SYSTEM", qty=D("100000"))
    # КП: работа (цена 160) и системная строка.
    rnd, part = _kp_part(stage)
    work = _line(stage, part.proposal, D("160"), chain=chain)
    system = _line(stage, part.proposal, D("1"), chain=chain, kind="SYSTEM", qty=D("90000"))
    db_session.flush()
    admin = admin_user
    db_session.add_all(
        [
            KpLineTarget(position_item_id=work.id, kind="analog", analog_position_item_id=analog.id, set_by=admin.id),
            KpFamilyRung(
                estimate_id=part.estimate.id, work_family_id=stage.family.id, level="v", scope="cls", set_by=admin.id
            ),
            KpLineAgreement(position_item_id=work.id, net_price=D("130"), set_by=admin.id),
            KpLineComment(position_item_id=work.id, text="Свой комментарий", set_by=admin.id),
            KpSentFile(
                offer_id=part.offer.id, file_key="sent-1", filename="КП.xlsx", file_sha256="0" * 64,
                size_bytes=4, vat_rate=D("0"), level_label="Уровень", created_by=admin.id,
            ),
        ]
    )
    db_session.commit()
    url = f"/api/v1/tenders/{stage.tender.id}/rounds/{rnd.id}/our-price/offers/{part.offer.id}"

    def offer():
        response = admin_client.get(url)
        assert response.status_code == 200, response.text
        return response.json()

    def decisions():
        return (
            db_session.execute(sa.select(KpLineAgreement.net_price, KpLineAgreement.position_item_id)).all(),
            db_session.execute(sa.select(KpLineComment.text)).scalars().all(),
            db_session.execute(sa.select(KpSentFile.file_key)).scalars().all(),
        )

    kept = decisions()
    before = offer()
    assert _line_of(before, work)["choice"]["active"] is True
    assert _line_of(before, work)["work_rung"]["other_class"] is False
    assert _line_of(before, system)["manual_rung"]["active"] is True

    tender_object_id = stage.tender.object_id
    other = stage.f.RateClassFactory.create(title="Класс В")
    crud_refs.update_object(db_session, tender_object_id, rate_class_id=other.id)
    after = offer()

    assert decisions() == kept
    assert _line_of(after, work)["choice"]["active"] is True
    assert _line_of(after, work)["work_rung"]["other_class"] is True
    manual = _line_of(after, system)["manual_rung"]
    assert (manual["active"], manual["reset_reason"]) == (False, "rung_empty")

    crud_refs.update_object(db_session, tender_object_id, rate_class_id=stage.rate_class.id)
    back = offer()
    assert _line_of(back, system)["manual_rung"]["active"] is True
    assert decisions() == kept
