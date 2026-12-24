"""Разделы участников и договоров в сцене этапа и разбора: путь «запрос поставлен →
ответ записан → раздел сравнён», итоги без двойного счёта, кэш.

Данные вымышленные. История: класс тендера, НДС 0; КП — НДС 20 %. Вид раздела
«Вид Р» — статья R, единица м², сверка — семья сцены; объём раздела складывается из
строк с объёмом.
"""
from __future__ import annotations

import datetime as dt
import logging
import re
from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.section_scene as section_scene_module
from config import settings
from crud.our_price import _scene_for
from crud.section_scene import build_section_scene
from models import (
    Estimate,
    EstimateAdditionalWork,
    Lot,
    SectionConfirmation,
    SectionKind,
    SectionVolumeRequest,
    SemanticJob,
    WorkCategory,
)
from services.section_kinds import load_kinds
from services.section_volume import fingerprint
from services.section_volume_request import check_stored_answer
from services.section_volume_runner import enqueue_missing
from services.stage_cache import stage_scene_cache
from tests.comparison_fixtures import series_with_years
from tests.integration.test_our_price_load import World, count_statements
from tests.integration.test_our_price_round_api import Stage, _ok, _participant
from tests.integration.test_section_kinds_schema import _kind, _link, _unit_id, _work_type

D = Decimal
KIND = "Вид Р"


class Sections:
    """Тендер нулевого цикла с видом раздела на статье `R`."""

    def __init__(self, world, stage, db, factories, *, with_kind=True):
        self.world, self.stage, self.db, self.f = world, stage, db, factories
        self.zc = _work_type(db, "Нулевой цикл")
        stage.tender.work_type_id = self.zc.id
        db.flush()
        self.kind = None
        if with_kind:
            self.kind = self.add_kind("R", KIND)
        self._round = None

    def add_kind(self, cat, title, *, families=None, excluded=(), min_objects=1) -> SectionKind:
        kind = _kind(
            self.db,
            work_category_id=self.stage.cats[cat].id,
            work_type_id=self.zc.id,
            title=title,
            unit_id=_unit_id(self.db, "M2"),
            unit_label="м²",
            min_objects=min_objects,
        )
        for family in (self.stage.family,) if families is None else families:
            _link(self.db, kind, family)
        for family in excluded:
            _link(self.db, kind, family, "excluded")
        return kind

    @property
    def round(self):
        if self._round is None:
            self._round = self.stage.round()
        return self._round

    # -- сметы --------------------------------------------------------------

    def kp(self, title, rows=(("1440", "50"), ("1440", "50")), *, vat=D("20")):
        part = self.stage.participant(self.round, title, vat=vat)
        part.rows = [self.row(part.proposal, price, qty) for price, qty in rows]
        return part

    def contract(
        self, rows=(("800", "50"), ("1200", "50")), *, object_=None, rate_class=None,
        work_type="zc", vat=D("0"),
    ):
        contract = self.world.contract(
            object_=object_, area=D("1000"), rate_class=rate_class or self.stage.rate_class
        )
        contract.work_type_id = self.zc.id if work_type == "zc" else work_type
        estimate, proposal = self.world.estimate(contract, vat_rate=vat)
        contract.rows = [self.row(proposal, price, qty) for price, qty in rows]
        contract.estimate_id_ = estimate.id
        contract.proposal_ = proposal
        self.db.flush()
        return contract

    def row(self, proposal, price, qty, *, cat="R", family="stage", title=None):
        """Строка; `price=None` — без цены и итога. `family` — семья сцены, другая или без неё."""
        quantity = D(qty)
        unit = None if price is None else D(price)
        family = self.stage.family if family == "stage" else family
        item = self.world.line(
            proposal,
            chapter=self.stage.chapter(proposal, cat),
            title=title,
            unit_cost=unit,
            total=None if unit is None else unit * quantity,
            suggested=quantity,
            quantity=quantity,
            family=family,
            variant=self.stage.variant if family is self.stage.family else None,
        )
        # задания очереди, поставленные маршрутизацией, держали бы строку «в работе»
        self.db.execute(sa.delete(SemanticJob).where(SemanticJob.context_id == item.context_id))
        return item

    # -- ответы модели ------------------------------------------------------

    def enqueue(self) -> None:
        # без новых запросов постановка откатывает транзакцию: данные сцены закоммичены раньше
        self.db.commit()
        enqueue_missing(self.db, settings=settings)

    def requests_of(self, part_or_contract) -> list[SectionVolumeRequest]:
        estimate_id = getattr(part_or_contract, "estimate_id_", None)
        if estimate_id is None:
            estimate_id = part_or_contract.estimate.id
        scene = self.scene()
        if estimate_id in scene.offers:
            ids = [request_id for _, request_id in scene.offers[estimate_id].requests.values()]
        else:
            raise AssertionError("запросы договора сцена не отдаёт")
        return [self.db.get(SectionVolumeRequest, request_id) for request_id in ids]

    def answer(self, mode="full", *, only=None, status=None) -> None:
        """Поставить запросы и ответить на ждущие. `full` — все строки с объёмом, `partial` —
        только первая (расхождение со сверкой), `empty` — групп нет. `only` — отбор по телу.
        Строки с «вынесенной» в наименовании модель главным объёмом не называет."""
        self.enqueue()
        pending = self.db.execute(
            sa.select(SectionVolumeRequest).where(SectionVolumeRequest.status == "pending")
        ).scalars().all()
        for request in pending:
            text = request.body["messages"][0]["content"]
            if only is not None and only not in text:
                continue
            if status is not None:
                request.status = status
                continue
            title = re.search(r'^- "(.*?)", единица ', text, re.MULTILINE).group(1)
            sections = {f"S{n}": title for n in re.findall(r"^Раздел S(\d+)", text, re.MULTILINE)}
            rows = [
                int(n)
                for n, name in re.findall(r"^(\d+)\. (.*) \| \d+(?:\.\d+)?$", text, re.MULTILINE)
                if "вынесенная" not in name
            ]
            chosen = {"full": rows, "partial": rows[:1], "empty": []}[mode]
            content = {
                "sections": sections,
                "kinds": {title: {"groups": [{"row": n} for n in chosen], "reason": "строки"}},
            }
            request.answer = check_stored_answer(
                __import__("json").dumps(content, ensure_ascii=False), request.body
            )
            request.status = "done"
            request.answered_at = dt.datetime.now(dt.UTC)
        self.db.commit()

    # -- чтение -------------------------------------------------------------

    def scene(self, offer=None, *, series=None):
        scene = _scene_for(
            self.db, self.stage.tender.id, self.round.id,
            None if offer is None else offer.offer.id, inflation_series_id=series,
        )
        return scene.sections

    def result(self, part, scene=None):
        (found,) = (scene or self.scene()).offers[part.estimate.id].results
        return found

    def round_view(self, client):
        self.db.flush()
        return _ok(client, self.stage.tender, self.round)

    def offer_view(self, client, part):
        self.db.flush()
        response = client.get(
            f"/api/v1/tenders/{self.stage.tender.id}/rounds/{self.round.id}"
            f"/our-price/offers/{part.offer.id}"
        )
        assert response.status_code == 200, response.text
        return response.json()

    def totals(self, client, part) -> dict:
        return _participant(self.round_view(client), part)["totals"]


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def sections(world, stage, db_session, factories):
    return Sections(world, stage, db_session, factories)


def _net(totals: dict, field: str) -> Decimal:
    return D(totals[field]["net"])


def _article(body: dict, sections_: Sections, cat: str) -> dict:
    (found,) = (
        a for a in body["articles"] if a["work_category_id"] == sections_.stage.cats[cat].id
    )
    return found


def _numbers(body: dict) -> dict:
    """Ответ этапа или разбора без полей о разделах: деньги и счётчики строк."""
    found = {k: v for k, v in body.items() if k not in ("section_requests", "section_rows")}
    if "lines" in found:
        found["lines"] = [{k: v for k, v in line.items() if k != "section"} for line in body["lines"]]
    return found


# ---------------------------------------------------------------------------
#  Без видов
# ---------------------------------------------------------------------------


def _every_response(member_client, sections_, part):
    line = member_client.get(
        f"/api/v1/tenders/{sections_.stage.tender.id}/rounds/{sections_.round.id}"
        f"/our-price/offers/{part.offer.id}/lines/{part.rows[0].id}"
    )
    assert line.status_code == 200, line.text
    return (
        sections_.round_view(member_client),
        sections_.offer_view(member_client, part),
        line.json(),
    )


@pytest.mark.parametrize("tender_type", ["Генподряд", None])
def test_tender_outside_the_kinds_work_type_answers_as_without_kinds(
    member_client, world, stage, db_session, factories, tender_type
):
    s = Sections(world, stage, db_session, factories, with_kind=False)
    stage.tender.work_type_id = (
        None if tender_type is None else _work_type(db_session, tender_type).id
    )
    db_session.flush()
    other = None if tender_type is None else stage.tender.work_type_id
    s.contract(work_type=other)
    part = s.kp("Подрядчик А")
    before = _every_response(member_client, s, part)

    s.add_kind("R", KIND)
    s.answer()

    assert s.scene() is None
    assert _every_response(member_client, s, part) == before


def test_no_kinds_means_no_scene_after_one_query(sections, db_session, stage):
    db_session.execute(sa.delete(SectionKind))
    sections.kp("Подрядчик А")
    index = _scene_for(
        db_session, stage.tender.id, sections.round.id, None, inflation_series_id=None
    ).index
    db_session.flush()
    work_type_id, class_id = sections.zc.id, stage.rate_class.id
    with count_statements(db_session) as box:
        found = build_section_scene(
            db_session, work_type_id=work_type_id, round_estimates=[1], history=index,
            factors=None, tender_class_id=class_id, target_month=None,
        )
    assert found is None
    assert box[0] == 1


# ---------------------------------------------------------------------------
#  Путь «запрос → ответ → сцена»
# ---------------------------------------------------------------------------


def test_queued_request_answered_is_seen_by_the_scene(member_client, sections):
    contract = sections.contract()
    part = sections.kp("Подрядчик А")
    (category_id,) = [sections.kind.work_category_id]
    rows = tuple(item.id for item in part.rows)

    estimate = sections.scene().offers[part.estimate.id]
    assert estimate.results == ()
    assert estimate.requests == {category_id: (None, None)}
    assert estimate.rest_ids == {category_id: rows}

    sections.enqueue()
    estimate = sections.scene().offers[part.estimate.id]
    ((status, request_id),) = estimate.requests.values()
    assert status == "pending" and request_id is not None
    assert estimate.results == ()

    sections.answer()
    scene = sections.scene()
    result = sections.result(part, scene)
    assert result.compared and result.reason is None
    assert result.figures.line_ids == rows
    assert (result.figures.net_total, result.figures.volume.volume) == (D(120000), D(100))
    assert result.history.scope == "class"
    assert [r.contract_id for r in result.history.rates] == [contract.id]
    assert result.history.lowest == D(1000)
    assert result.over_lowest == D(20000)
    assert result.below is None
    assert scene.offers[part.estimate.id].rest_ids == {category_id: ()}

    totals = sections.totals(member_client, part)
    # раздел один раз: построчно было бы (1200 - 800) * 50 * 2 = 40000
    assert _net(totals, "over_lowest") == D("20000.00")
    assert _net(totals, "comparable_amount") == D("120000.00")
    assert totals["comparable_lines"] == 0
    assert (totals["compared_sections"], totals["compared_section_lines"]) == (1, 2)


def test_section_below_the_lowest_goes_to_below_with_a_minus(member_client, sections):
    sections.contract()
    part = sections.kp("Подрядчик А", (("1080", "50"), ("1080", "50")))
    sections.answer()

    result = sections.result(part)
    assert (result.over_lowest, result.below) == (D(0), D(-10000))
    totals = sections.totals(member_client, part)
    assert _net(totals, "below") == D("-10000.00")
    assert totals["below_lines"] == 0


def test_inflation_multiplies_the_contract_and_not_the_kp(sections, db_session, stage):
    contract = sections.contract()
    part = sections.kp("Подрядчик А")
    sections.answer()
    index = _scene_for(
        db_session, stage.tender.id, sections.round.id, None, inflation_series_id=None
    ).index

    found = build_section_scene(
        db_session, work_type_id=sections.zc.id, round_estimates=[part.estimate.id],
        history=index, factors={contract.estimate_id_: D("1.5")},
        tender_class_id=stage.rate_class.id, target_month=None,
    )

    (figures,) = [found.contracts[sections.kind.id][contract.id]]
    assert (figures.net_total, figures.unit_price) == (D(150000), D(1500))
    result = sections.result(part, found)
    assert result.figures.net_total == D(120000)
    assert (result.history.lowest, result.below) == (D(1500), D(-30000))


def _prepared(db, contract, date):
    """Ценовой период сметы договора — месяц её подготовки."""
    db.get(Estimate, contract.estimate_id_).data_prepared_on_date = date


def test_series_of_the_request_reaches_the_sections_on_both_screens(
    member_client, sections, db_session, stage
):
    """Договор — июнь 2025, этап — август 2026: 4 в степени 6/12 и 1 — ставка договора вдвое выше."""
    _prepared(db_session, sections.contract(), dt.date(2025, 6, 1))
    part = sections.kp("Подрядчик А")
    sections.answer()
    series_id = series_with_years(db_session, "Ряд вымышленный", {2025: "4", 2026: "1"})
    base = f"/api/v1/tenders/{stage.tender.id}/rounds/{sections.round.id}/our-price"

    for url in (base, f"{base}/offers/{part.offer.id}"):
        response = member_client.get(url, params={"inflation_series_id": series_id})
        assert response.status_code == 200, response.text
        totals = _participant(response.json(), part)["totals"]
        # КП 1200 против 2000: (1200 - 2000) * 100
        assert _net(totals, "below") == D("-80000.00")
        assert _net(totals, "over_lowest") == D("0.00")
        assert _net(totals, "comparable_amount") == D("120000.00")


def test_freshest_is_the_contract_nearest_to_the_round(member_client, sections, db_session):
    """Ближе к августу 2026 договор июля 2026 (1100), хотя июньский 2027 года (1000) новее."""
    near = sections.contract((("1100", "50"), ("1100", "50")))
    later = sections.contract((("1000", "50"), ("1000", "50")))
    _prepared(db_session, near, dt.date(2026, 7, 1))
    _prepared(db_session, later, dt.date(2027, 6, 1))
    part = sections.kp("Подрядчик А")
    sections.answer()

    totals = sections.totals(member_client, part)

    assert _net(totals, "over_lowest") == D("20000.00")
    assert _net(totals, "over_freshest") == D("10000.00")
    assert totals["freshest_lines"] == 0


# ---------------------------------------------------------------------------
#  Причины: раздел не сравнён — строки в итогах прежние
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "reason",
    [
        "unknown_vat_base", "volume_pending", "volume_failed", "volume_none",
        "volume_check", "price_none", "price_check", "no_history",
    ],
)
def test_uncompared_section_leaves_totals_as_line_by_line(member_client, sections, reason):
    rows = (("1440", "50"), ("1440", "50"))
    if reason == "price_none":
        rows = ((None, "50"), (None, "50"))
    if reason == "price_check":
        rows = (("1440", "50"), (None, "50"))
    contract = sections.contract()
    part = sections.kp(
        "Подрядчик А", rows, vat=None if reason == "unknown_vat_base" else D("20")
    )
    baseline_round = sections.round_view(member_client)
    baseline_offer = sections.offer_view(member_client, part)

    # тела запросов КП и договора различаются названиями разделов
    kp_chapter = sections.stage.chapter(part.proposal, "R").job_title_in_proposal
    contract_only = sections.stage.chapter(contract.proposal_, "R").job_title_in_proposal
    sections.enqueue()
    if reason == "volume_failed":
        sections.answer(only=kp_chapter, status="failed")
    elif reason == "volume_none":
        sections.answer("empty", only=kp_chapter)
    elif reason == "volume_check":
        sections.answer("partial", only=kp_chapter)
    elif reason != "volume_pending":
        sections.answer(only=kp_chapter)
    if reason != "no_history":
        sections.answer(only=contract_only)

    results = sections.scene().offers[part.estimate.id].results
    if reason in ("volume_pending", "volume_failed"):
        # без ответа вид раздела неизвестен: строк-видов нет
        assert results == ()
    else:
        (result,) = results
        assert (result.compared, result.reason) == (False, reason)
    assert sections.scene().contracts[sections.kind.id].keys() == (
        set() if reason == "no_history" else {contract.id}
    )
    assert _numbers(sections.round_view(member_client)) == _numbers(baseline_round)
    assert _numbers(sections.offer_view(member_client, part)) == _numbers(baseline_offer)


# ---------------------------------------------------------------------------
#  История
# ---------------------------------------------------------------------------


def test_unfit_contracts_own_object_and_other_work_types_are_not_in_history(
    sections, db_session, factories, stage
):
    good = sections.contract()
    mismatch = sections.contract((("10", "30"), ("10", "70")))
    no_price = sections.contract((("10", "50"), (None, "50")))
    no_base = sections.contract(vat=None)
    own = sections.contract((("10", "100"),), object_=stage.tender.object)
    genpodryad = sections.contract(
        (("10", "100"),), work_type=_work_type(db_session, "Генподряд").id
    )
    untyped = sections.contract((("10", "100"),), work_type=None)
    part = sections.kp("Подрядчик А")
    mismatch_chapter = sections.stage._chapters
    sections.enqueue()
    title = next(
        chapter.job_title_in_proposal
        for chapter in mismatch_chapter.values()
        if chapter.id == mismatch.rows[0].chapter_item_id
    )
    sections.answer("partial", only=title)
    sections.answer()

    scene = sections.scene()

    figures = scene.contracts[sections.kind.id]
    assert figures.keys() == {good.id, mismatch.id, no_price.id, no_base.id}
    assert figures[mismatch.id].volume.state == "check"
    assert figures[no_price.id].price.state == "check"
    assert figures[no_base.id].net_total is None
    history = sections.result(part, scene).history
    assert [r.contract_id for r in history.rates] == [good.id]
    assert own.id not in figures and genpodryad.id not in figures and untyped.id not in figures


@pytest.mark.parametrize(("same_object", "objects"), [(True, 1), (False, 2)])
def test_objects_are_counted_not_contracts(sections, factories, stage, same_object, objects):
    obj = factories.ObjectFactory.create(rate_class=stage.rate_class)
    twin = factories.ObjectFactory.create(rate_class=stage.rate_class)
    sections.contract(object_=obj)
    sections.contract(object_=obj if same_object else twin)
    part = sections.kp("Подрядчик А")
    sections.answer()

    history = sections.result(part).history
    assert (len(history.rates), history.objects) == (2, objects)


def test_other_classes_when_the_tender_class_is_not_enough(sections, factories, stage):
    sections.kind.min_objects = 2
    sections.contract()
    sections.contract(rate_class=factories.RateClassFactory.create(title="Класс другой"))
    part = sections.kp("Подрядчик А")
    sections.answer()

    result = sections.result(part)
    assert (result.history.scope, result.history.objects) == ("other_class", 2)
    assert result.compared


# ---------------------------------------------------------------------------
#  Каждая строка в итогах один раз
# ---------------------------------------------------------------------------


def _everything(sections_, world, factories, db):
    """Статья R — сравнённый раздел с вынесенной строкой и строкой разных единиц внутри,
    статья R2 — непроверенный раздел, статья C — обычные строки, ещё допработа."""
    jet = world.family("Семья вынесенная")[0]
    _link(db, sections_.kind, jet, "excluded")
    top = db.execute(sa.select(sa.func.max(WorkCategory.sort_order))).scalar_one()
    free = WorkCategory(code="8803", title="Статья без вида", sort_order=top + 1)
    db.add(free)
    db.flush()
    sections_.stage.cats["R3"] = free
    second = sections_.add_kind("R2", "Вид П")
    contract = sections_.contract()
    sections_.row(contract.proposal_, "1000", "10", cat="R2")
    sections_.row(contract.proposal_, "1000", "10", cat="R2")
    part = sections_.kp("Подрядчик А", (("12000", "2"), ("1440", "98")))
    extra_rows = {
        "jet": sections_.row(part.proposal, "600", "10", family=jet, title="Струйная вынесенная"),
        "check": [
            sections_.row(part.proposal, "1440", "10", cat="R2"),
            sections_.row(part.proposal, "1440", "30", cat="R2"),
        ],
        "plain": sections_.row(part.proposal, "2400", "10", cat="R3"),
        "mismatch": sections_.row(part.proposal, "12000", "2", cat="R3"),
    }
    db.add(
        EstimateAdditionalWork(
            proposal_id=part.proposal.id, ordinal=1, title="Дополнительные работы",
            total_amount=D("8400"),
        )
    )
    db.flush()
    return second, part, extra_rows


def _answer_everything(sections_, part):
    sections_.enqueue()
    title = sections_.stage.chapter(part.proposal, "R2").job_title_in_proposal
    sections_.answer("partial", only=title)
    sections_.answer()


def test_every_part_of_the_kp_is_counted_once(member_client, sections, world, factories, db_session):
    second, part, _ = _everything(sections, world, factories, db_session)
    _answer_everything(sections, part)

    results = sections.scene().offers[part.estimate.id].results
    assert [(r.figures.kind_id, r.compared) for r in results] == [
        (sections.kind.id, True), (second.id, False),
    ]
    totals = sections.totals(member_client, part)

    # раздел R: (12000 * 2 + 1440 * 98) / 1.2 = 137600; обычная строка R3: 2400 * 10 / 1.2 = 20000;
    # непроверенный раздел R2: 1440 * 40 / 1.2 = 48000
    assert _net(totals, "comparable_amount") == D("205600.00")
    # строка разных единиц вне разделов: 12000 * 2 / 1.2
    assert _net(totals, "unit_mismatch_amount") == D("20000.00")
    assert totals["unit_mismatch_lines"] == 1
    # вынесенная строка без варианта: 600 * 10 / 1.2
    assert D(totals["not_comparable"]["total"]["net"]) == D("5000.00")
    # дополнительная работа 8400 брутто
    assert _net(totals, "outside_lines") == D("7000.00")
    assert _net(totals, "kp_total") == D("237600.00")
    assert totals["comparable_lines"] == 3


def test_mismatch_lines_of_articles_add_up_to_the_total(
    member_client, sections, world, factories, db_session
):
    _, part, _ = _everything(sections, world, factories, db_session)
    _answer_everything(sections, part)

    body = sections.offer_view(member_client, part)

    total = body["total"]["unit_mismatch_lines"]
    assert total == 1
    assert sum(a["unit_mismatch_lines"] for a in body["articles"]) == total
    assert sum(a["lines_totals"]["unit_mismatch_lines"] for a in body["articles"]) == total
    assert _article(body, sections, "R")["unit_mismatch_lines"] == 0


def test_article_with_only_a_section_shows_its_below(member_client, sections):
    sections.contract()
    part = sections.kp("Подрядчик А", (("1080", "50"), ("1080", "50")))
    sections.answer()

    totals = _article(sections.offer_view(member_client, part), sections, "R")["lines_totals"]

    assert _net(totals, "below") == D("-10000.00")
    assert totals["below_lines"] == 0
    assert _net(totals, "comparable_amount") == D("90000.00")


# ---------------------------------------------------------------------------
#  Два экрана и другой участник этапа
# ---------------------------------------------------------------------------


def _same_row(db, *parts, index):
    """Одна строка заказчика у участников: ключ лота, ключ позиции и наименование."""
    for part in parts:
        db.execute(sa.update(Lot).where(Lot.estimate_id == part.estimate.id).values(lot_key="lot_1"))
        part.rows[index].position_key_in_proposal = "строка-заказчика"
        part.rows[index].job_title_in_proposal = "Струйная вынесенная"
    db.flush()


def test_round_and_offer_scenes_build_the_same_sections(member_client, sections, db_session):
    sections.contract()
    first = sections.kp("Подрядчик А", vat=D("20"))
    second = sections.kp("Подрядчик Б", (("1100", "50"), ("1100", "50")), vat=D("10"))
    sections.answer()

    whole = sections.scene()
    assert whole.offers.keys() == {first.estimate.id, second.estimate.id}
    for part in (first, second):
        single = sections.scene(part)
        assert single.contracts == whole.contracts
        assert single.offers == whole.offers
        offer_body = sections.offer_view(member_client, part)
        assert offer_body["participants"][0]["totals"] == sections.totals(member_client, part)
    assert whole.offers[second.estimate.id].results[0].figures.net_total == D(100000)


def test_row_priced_by_another_participant_makes_the_price_checked(
    member_client, sections, world, db_session
):
    jet = world.family("Семья вынесенная")[0]
    _link(db_session, sections.kind, jet, "excluded")
    sections.contract()
    priced = sections.kp("Подрядчик А", (("1440", "100"),))
    silent = sections.kp("Подрядчик Б", (("1440", "100"),))
    priced.rows.append(sections.row(priced.proposal, "600", "10", family=jet))
    silent.rows.append(sections.row(silent.proposal, None, "0", family=jet))
    for part in (priced, silent):
        # объёма заказчика по строке нет: предусмотренной её делает только чужая цена
        part.rows[1].quantity = None
    _same_row(db_session, priced, silent, index=1)
    sections.answer()

    for scene in (sections.scene(), sections.scene(silent)):
        price = sections.result(silent, scene).figures.price
        assert price.state == "check"
        assert [(u.position_item_id, u.excluded) for u in price.unpriced] == [(silent.rows[1].id, True)]
        assert sections.result(priced, scene).figures.price.state == "ok"

    silent.rows[1].job_title_in_proposal = "Другая вынесенная"
    db_session.commit()
    sections.answer()
    assert sections.result(silent).figures.price.state == "ok"


# ---------------------------------------------------------------------------
#  Нарушенный инвариант владельцев
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("breakage", ["lost_row", "doubled_row"])
def test_broken_ownership_compares_the_article_line_by_line(
    member_client, sections, monkeypatch, caplog, breakage
):
    sections.contract()
    part = sections.kp("Подрядчик А")
    baseline = _numbers(sections.round_view(member_client))
    sections.answer()
    assert _numbers(sections.round_view(member_client)) != baseline
    real = section_scene_module.assign_owners

    def broken(rows, answer, request, kinds):
        found = real(rows, answer, request, kinds)
        (kind_id, own), = found.by_kind.items()
        own = own[:-1] if breakage == "lost_row" else (*own, own[0])
        return type(found)({kind_id: own}, found.excluded, found.rest, found.unclear_kinds)

    monkeypatch.setattr(section_scene_module, "assign_owners", broken)
    with caplog.at_level(logging.ERROR, logger="crud.section_scene"):
        assert _numbers(sections.round_view(member_client)) == baseline
        estimate = sections.scene().offers[part.estimate.id]

    assert estimate.results == ()
    assert estimate.rest_ids == {sections.kind.work_category_id: tuple(r.id for r in part.rows)}
    assert any(r.levelno == logging.ERROR for r in caplog.records)


# ---------------------------------------------------------------------------
#  Подтверждения, кэш, число запросов
# ---------------------------------------------------------------------------


def _confirm(sections_, db, part, user, *, subject, stale=False, **values):
    """Подтверждение с нынешним отпечатком раздела, посчитанным тем же путём, что в сцене."""
    estimate_id = part.estimate.id
    kinds = load_kinds(db, sections_.zc.id)
    rows_of = section_scene_module.load_section_rows(db, [estimate_id], kinds)
    (article,) = section_scene_module._articles(db, rows_of, kinds)[estimate_id]
    figures = sections_.result(part).figures
    mark, coverage = fingerprint(
        article.kinds[0], article.ownership, article.request, article.answer, figures.volume,
        unpriced=figures.price.unpriced if subject == "price" else None,
    )
    db.add(
        SectionConfirmation(
            estimate_id=estimate_id, kind_id=sections_.kind.id, subject=subject,
            fingerprint="устаревший" if stale else mark, coverage=coverage,
            confirmed_by=user.id, **values,
        )
    )
    db.commit()


@pytest.mark.parametrize("stale", [False, True])
def test_volume_confirmation_holds_only_with_the_current_fingerprint(
    sections, db_session, admin_user, stale
):
    sections.contract()
    part = sections.kp("Подрядчик А")
    sections.answer("partial")
    assert sections.scene().offers[part.estimate.id].results[0].reason == "volume_check"

    _confirm(
        sections, db_session, part, admin_user, subject="volume", stale=stale,
        volume=D(200), volume_source="manual",
    )

    figures = sections.result(part).figures
    assert figures.volume.state == ("check" if stale else "confirmed_by_admin")
    assert figures.unit_price == (D(2400) if stale else D(600))


@pytest.mark.parametrize("stale", [False, True])
def test_price_confirmation_holds_only_with_the_current_fingerprint(
    sections, db_session, admin_user, stale
):
    sections.contract()
    part = sections.kp("Подрядчик А", (("1440", "50"), (None, "50")))
    sections.answer()

    _confirm(
        sections, db_session, part, admin_user, subject="price", stale=stale,
        price_place="inside",
    )

    result = sections.result(part)
    assert result.figures.price.state == ("check" if stale else "inside")
    assert result.compared is not stale


def test_answer_and_confirmation_reset_the_cache_and_a_line_decision_does_not(
    admin_client, sections, db_session, admin_user, monkeypatch
):
    monkeypatch.setattr(settings, "STAGE_SCENE_CACHE_TTL_S", 600)
    sections.contract()
    part = sections.kp("Подрядчик А")
    kp_chapter = sections.stage.chapter(part.proposal, "R").job_title_in_proposal
    db_session.commit()
    before = sections.totals(admin_client, part)

    sections.enqueue()
    sections.answer("partial", only=kp_chapter)
    sections.answer()
    checked = sections.totals(admin_client, part)
    assert sections.result(part).reason == "volume_check"

    _confirm(
        sections, db_session, part, admin_user, subject="volume",
        volume=D(100), volume_source="manual",
    )
    confirmed = sections.totals(admin_client, part)
    assert checked == before
    assert _net(confirmed, "over_lowest") == D("20000.00")

    generation = stage_scene_cache.generation()
    cached = sections.scene()
    response = admin_client.put(
        f"/api/v1/tenders/{sections.stage.tender.id}/rounds/{sections.round.id}"
        f"/our-price/offers/{part.offer.id}/lines/{part.rows[0].id}/comment",
        json={"text": "заметка"},
    )
    assert response.status_code in (200, 204), response.text
    assert stage_scene_cache.generation() == generation
    assert sections.scene() is cached


def test_scene_queries_do_not_depend_on_the_number_of_estimates(sections, db_session, stage):
    def build() -> int:
        db_session.flush()
        index = _scene_for(
            db_session, stage.tender.id, sections.round.id, None, inflation_series_id=None
        ).index
        estimates = [
            row
            for row in db_session.execute(
                sa.text(
                    "select e.id from estimates e join offers o on o.id = e.offer_id "
                    "where o.round_id = :round"
                ),
                {"round": sections.round.id},
            ).scalars()
        ]
        work_type_id, class_id = sections.zc.id, stage.rate_class.id
        with count_statements(db_session) as box:
            build_section_scene(
                db_session, work_type_id=work_type_id, round_estimates=estimates,
                history=index, factors=None, tender_class_id=class_id,
                target_month=None,
            )
        return box[0]

    sections.contract()
    sections.kp("Подрядчик А")
    sections.answer()
    one = build()
    for number in range(3):
        sections.contract()
        sections.kp(f"Подрядчик {number}")
    sections.answer()
    assert build() == one
