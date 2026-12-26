"""Разделы «сумма строк» в сцене этапа: сравнение, отсечение от денег, признак комплекта
и подтверждения (спека `2026-12-26-concrete-section-design.md` §1–§5).

Все данные вымышленные. Договоры — НДС 0, КП — 20 %. Виды стоят на статьях 4.1 и 4.2
генподряда, единица — м³; объём раздела складывается из строк семьи «жб».
"""
from __future__ import annotations

from contextlib import contextmanager
from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.section_scene as section_scene_module
from crud.our_price import _scene_for
from crud.our_price_load import load_kp_lines
from crud.section_load import load_section_rows
from crud.section_scene import build_section_scene, section_detail, section_requests
from models import (
    CatalogContext,
    SectionConfirmation,
    SectionVolumeRequest,
    SemanticJob,
)
from services.section_kinds import load_kinds
from services.section_rows import row_volume
from services.status_cache import typical_rates_cache
from tests.integration.test_our_price_load import World, count_statements
from tests.integration.test_our_price_round_api import Stage, _participant
from tests.integration.test_section_kinds_schema import (
    _category_id,
    _kind,
    _link,
    _unit_id,
    _work_type,
)
from tests.integration.test_section_scene import Sections
from tests.integration.test_semantic_queue_api import _active_family

pytestmark = pytest.mark.integration

D = Decimal
API = "/api/v1/section-kinds"
GP = "Генеральный подряд"


class _Category:
    def __init__(self, category_id):
        self.id = category_id


class Concrete(Sections):
    """Тендер генподряда с видами «сумма строк» на статьях 4.1 и 4.2."""

    CODES = ("4", "4.1", "4.1.1", "4.1.2", "4.1.3", "4.2", "4.2.1", "4.3", "4.99")

    def __init__(self, world, stage, db, factories, *, with_kinds=True):
        super().__init__(world, stage, db, factories, with_kind=False)
        self.zc = _work_type(db, GP)
        stage.tender.work_type_id = self.zc.id
        for code in self.CODES:
            stage.cats[code] = _Category(_category_id(db, code))
        self.m2, self.m3, self.ton = (_unit_id(db, code) for code in ("M2", "M3", "TON"))
        self.concrete, self.cube = self._family("Семья жб")
        self.foreign, self.foreign_variant = self._family("Семья чужая")
        db.flush()
        self.under = self.above = None
        if with_kinds:
            self.add_kinds()

    def _family(self, title):
        family = _active_family(
            self.db, title=title, unit_name="M3", actor_id=self.world.admin.id
        )
        schema = self.db.execute(
            sa.text("SELECT id FROM family_parameter_schemas WHERE family_id = :f"),
            {"f": family.id},
        ).scalar_one()

        class _Schema:
            id = schema

        param = self.world.param(_Schema, 1, "Толщина")
        variant = self.world.variant(
            family, _Schema, {1: self.world.value(param, "300 мм")}
        )
        return family, variant

    def add_kinds(self):
        self.under = self.rows_kind("4.1", "Подземная часть", sort_order=70)
        self.above = self.rows_kind("4.2", "Надземная часть", sort_order=80)
        self.kind = self.under

    def rows_kind(self, code, title, *, sort_order=70):
        kind = _kind(
            self.db,
            work_category_id=self.stage.cats[code].id,
            work_type_id=self.zc.id,
            title=title,
            unit_id=self.m3,
            unit_label="м³ бетона",
            volume_method="rows",
            min_objects=2,
            sort_order=sort_order,
        )
        _link(self.db, kind, self.concrete)
        return kind

    # -- строки -------------------------------------------------------------

    def put(
        self, proposal, cat="4.1", *, price="12000", qty="100", customer="same",
        total="auto", family="concrete", unit="M3", key=None, variant=True,
    ):
        """Строка; `price=None` — без расценки, итог тогда только явный."""
        quantity = None if qty is None else D(qty)
        unit_price = None if price is None else D(price)
        if total == "auto":
            total = None if unit_price is None or quantity is None else unit_price * quantity
        elif total is not None:
            total = D(total)
        found = {
            "concrete": (self.concrete, self.cube),
            "foreign": (self.foreign, self.foreign_variant),
            None: (None, None),
        }[family]
        self.world.unit_id = {"M2": self.m2, "M3": self.m3, "TON": self.ton}[unit]
        item = self.world.line(
            proposal,
            chapter=self.stage.chapter(proposal, cat),
            unit_cost=unit_price,
            total=total,
            suggested=quantity,
            quantity=quantity if customer == "same" else None if customer is None else D(customer),
            family=found[0],
            variant=found[1] if variant else None,
        )
        self.world.unit_id = self.m2
        if key is not None:
            item.job_title_in_proposal = f"Строка заказчика {key}"
            item.position_key_in_proposal = f"key-{key}"
            proposal.lot.lot_key = "lot-1"
        self.db.execute(sa.delete(SemanticJob).where(SemanticJob.context_id == item.context_id))
        self.db.flush()
        return item

    def bid(self, title, *specs, vat=D("20")):
        """КП участника этапа; `specs` — аргументы `put`."""
        part = self.stage.participant(self.round, title, vat=vat)
        part.rows = [self.put(part.proposal, **spec) for spec in specs or ({},)]
        return part

    def past(self, *specs, object_=None, rate_class=None, work_type=None):
        """Договор истории генподряда с НДС 0; по умолчанию 100 м³ по 10 000."""
        contract = self.world.contract(
            object_=object_, area=D("1000"), rate_class=rate_class or self.stage.rate_class
        )
        contract.work_type_id = work_type or self.zc.id
        estimate, proposal = self.world.estimate(contract, vat_rate=D("0"))
        contract.rows = [self.put(proposal, **spec) for spec in specs or ({"price": "10000"},)]
        contract.estimate_id_ = estimate.id
        contract.proposal_ = proposal
        self.db.flush()
        return contract

    # -- чтение -------------------------------------------------------------

    def results(self, part, scene=None):
        scene = scene or self.scene()
        return {r.figures.kind_id: r for r in scene.offers[part.estimate.id].results}

    def got(self, part, kind=None, scene=None):
        return self.results(part, scene)[(kind or self.under).id]

    def detail(self, part, kind=None, scene=None):
        estimate_id = getattr(part, "estimate_id_", None)
        scene = scene or self.scene()
        kind = kind or self.under
        if estimate_id is None:
            return scene.offers[part.estimate.id].details[kind.id]
        contract_id = part.id
        return scene.history[contract_id].details[kind.id]


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def gp(world, stage, db_session, factories):
    return Concrete(world, stage, db_session, factories)


def _estimate_of(part) -> int:
    return getattr(part, "estimate_id_", None) or part.estimate.id


def _put(client, gp_, part, subject, *, kind=None, mark=None, **body):
    """Подтверждение через маршрут с нынешним отпечатком сцены."""
    gp_.db.commit()
    kind = kind or gp_.under
    if mark is None:
        mark = gp_.detail(part, kind).marks[subject][0]
    return client.put(
        f"{API}/{kind.id}/estimates/{_estimate_of(part)}/{subject}",
        json={**body, "fingerprint": mark},
    )


def _ok_put(*args, **kwargs):
    response = _put(*args, **kwargs)
    assert response.status_code == 204, response.text


def _code(response) -> tuple[int, str]:
    return response.status_code, response.json()["detail"]["code"]


def _count(db, model) -> int:
    return db.execute(sa.select(sa.func.count()).select_from(model)).scalar_one()


@contextmanager
def _statements(db):
    found: list[str] = []

    def _keep(_conn, _cursor, statement, *_args, **_kwargs):
        if not statement.startswith(("SAVEPOINT", "RELEASE SAVEPOINT", "ROLLBACK TO SAVEPOINT")):
            found.append(statement)

    engine = db.get_bind()
    sa.event.listen(engine, "before_cursor_execute", _keep)
    try:
        yield found
    finally:
        sa.event.remove(engine, "before_cursor_execute", _keep)


# ---------------------------------------------------------------------------
#  Состав разделов и признак комплекта
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "owner"),
    [
        ("4.1", "under"), ("4.1.1", "under"), ("4.1.2", "under"), ("4.1.3", "under"),
        ("4.2", "above"), ("4.2.1", "above"), ("4.3", None), ("4", None),
    ],
)
def test_lines_of_substages_belong_to_the_section_of_their_article(gp, code, owner):
    part = gp.bid("Подрядчик А", {"cat": code})

    results = gp.results(part)

    held = [k for k, r in results.items() if part.rows[0].id in r.figures.line_ids]
    assert held == ([] if owner is None else [getattr(gp, owner).id])


def _flags(gp_, part) -> tuple[list[bool], list[bool]]:
    """Признак комплекта строк КП: в разделе и в разборе."""
    gp_.db.flush()
    estimate_id = part.estimate.id
    kinds = load_kinds(gp_.db, gp_.zc.id)
    of_section = {
        row.position_item_id: row.is_lump
        for row in load_section_rows(gp_.db, [estimate_id], kinds)[estimate_id]
    }
    of_breakdown = {
        row.line.position_item_id: row.line.lump is not None and row.line.lump.is_lump
        for row in load_kp_lines(gp_.db, [estimate_id])[estimate_id]
    }
    ids = [item.id for item in part.rows]
    return [of_section[i] for i in ids], [of_breakdown[i] for i in ids]


def _set_lump(client, gp_, item, verdict):
    gp_.db.commit()
    response = client.put(f"/api/v1/position-items/{item.id}/lump-sum", json={"verdict": verdict})
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    ("qty", "override", "lump"),
    [
        ("1", None, True), ("1", "rate", False), ("1", "lump", True),
        ("100", None, False), ("100", "lump", True),
    ],
)
def test_lump_flag_of_a_priced_variant_line_matches_the_breakdown(
    admin_client, gp, qty, override, lump
):
    part = gp.bid("Подрядчик А", {"price": "5000000", "qty": qty})
    if override is not None:
        _set_lump(admin_client, gp, part.rows[0], override)

    assert _flags(gp, part) == ([lump], [lump])


def test_empty_own_volume_with_a_customer_unit_is_lump_in_both_places(gp):
    part = gp.bid("Подрядчик А", {"price": "5000000", "qty": None, "customer": "1", "total": "5000000"})

    assert _flags(gp, part) == ([True], [True])
    (row,) = load_section_rows(gp.db, [part.estimate.id], load_kinds(gp.db, gp.zc.id))[
        part.estimate.id
    ]
    assert row_volume(row) is None


@pytest.mark.parametrize(
    "spec",
    [
        {"price": None, "qty": "1", "total": "50000000"},
        {"price": "5000000", "qty": "1", "variant": False},
    ],
    ids=["rate-from-total", "family-without-variant"],
)
def test_the_section_sees_a_lump_where_the_breakdown_does_not(gp, spec):
    part = gp.bid("Подрядчик А", spec)

    assert _flags(gp, part) == ([True], [False])


def test_a_stub_rate_does_not_hide_a_lump_from_the_section(gp):
    # обычная ставка семьи известна: по расценке 0,01 строка комплектом не выглядит
    usual = [{"price": "12000", "qty": "100"}] * 3
    part = gp.bid("Подрядчик А", *usual, {"price": "0.01", "qty": "1", "total": "50000000"})

    assert _flags(gp, part) == ([False, False, False, True], [False] * 4)


def test_a_line_without_family_or_of_a_system_is_not_a_lump(gp, db_session):
    part = gp.bid(
        "Подрядчик А",
        {"price": "5000000", "qty": "1", "family": None},
        {"price": "5000000", "qty": "1"},
    )
    db_session.execute(
        sa.update(CatalogContext)
        .where(CatalogContext.id == part.rows[1].context_id)
        .values(semantic_kind="SYSTEM")
    )

    assert _flags(gp, part) == ([False, False], [False, False])


def test_lump_flag_is_read_only_for_rows_sections(gp, db_session, factories):
    gp.stage.cats["2.6"] = _Category(_category_id(db_session, "2.6"))
    gp.add_kind("2.6", "Вид модели")
    part = gp.bid(
        "Подрядчик А",
        {"price": "5000000", "qty": "1"},
        {"cat": "2.6", "price": "5000000", "qty": "1"},
    )

    rows = load_section_rows(db_session, [part.estimate.id], load_kinds(db_session, gp.zc.id))

    assert [r.is_lump for r in rows[part.estimate.id]] == [True, False]


def test_model_kinds_alone_load_rows_with_the_same_statements(gp, db_session):
    db_session.delete(gp.under)
    db_session.delete(gp.above)
    db_session.flush()
    gp.stage.cats["2.6"] = _Category(_category_id(db_session, "2.6"))
    gp.add_kind("2.6", "Вид модели")
    part = gp.bid("Подрядчик А", {"cat": "2.6", "price": "5000000", "qty": "1"})
    kinds = load_kinds(db_session, gp.zc.id)
    estimate_id = part.estimate.id
    typical_rates_cache.invalidate()

    with _statements(db_session) as found:
        load_section_rows(db_session, [estimate_id], kinds)

    # дерево статей, главы, строки, толщины, база НДС
    assert len(found) == 6
    assert not any("lump_sum_overrides" in s or "price_error_marks" in s for s in found)


# ---------------------------------------------------------------------------
#  Сцена и отсечение от денег
# ---------------------------------------------------------------------------


def test_compared_rows_section_has_a_median_and_no_money_deviations(gp):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А")

    result = gp.got(part)

    assert (result.compared, result.reason, result.replaces_lines) == (True, None, False)
    assert result.median_pct == D(0)
    assert (result.over_lowest, result.over_freshest, result.below) == (None, None, None)
    assert (result.figures.net_total, result.figures.unit_price) == (D(1000000), D(10000))
    assert gp.detail(part).facts.divisor == D(100)


def test_uncompared_rows_section_does_not_replace_lines_either(gp):
    part = gp.bid("Подрядчик А")

    result = gp.got(part)

    assert (result.compared, result.reason, result.replaces_lines) == (False, "no_history", False)


@pytest.mark.parametrize("family", ["concrete", None])
def test_section_nobody_priced_has_the_price_reason_not_the_volume_one(gp, family):
    part = gp.bid("Подрядчик А", {"price": None, "qty": "100", "family": family})

    result = gp.got(part)

    assert (result.figures.volume.state, result.figures.price.state) == ("none", "none")
    assert result.reason == "price_none"


def test_rows_sections_make_no_model_requests(gp, db_session, monkeypatch):
    def _refuse(*_args, **_kwargs):
        raise AssertionError("запрос модели для вида rows не собирается")

    monkeypatch.setattr(section_scene_module, "build_request", _refuse)
    gp.past()
    part = gp.bid("Подрядчик А")
    db_session.flush()

    with _statements(db_session) as found:
        scene = gp.scene()

    sections = scene.offers[part.estimate.id]
    assert set(sections.details) == {gp.under.id}
    assert (sections.requests, sections.hashes) == ({}, {})
    assert section_requests(scene, worker_on=True) == {
        "waiting": 0, "held": 0, "failed": 0, "worker_on": True,
    }
    assert not any("section_volume_requests" in s for s in found)
    assert _count(db_session, SectionVolumeRequest) == 0


def test_unit_price_is_the_cost_by_the_divisor_and_absent_without_it(admin_client, gp):
    # 100 м³ и 30 явных без цены: цена на проверке, объём известен, ставки нет
    part = gp.bid("Подрядчик А", {}, {"price": None, "qty": "30"})
    checked = gp.got(part)
    assert (checked.figures.volume.volume, checked.figures.unit_price) == (D(100), None)
    assert checked.reason == "price_check"

    _ok_put(admin_client, gp, part, "price", place="inside")

    inside = gp.got(part)
    assert gp.detail(part).facts.divisor == D(130)
    assert inside.figures.unit_price.quantize(D("0.01")) == D("7692.31")


def test_contract_cost_takes_the_inflation_factor(gp, db_session, stage):
    contract = gp.past()
    part = gp.bid("Подрядчик А")
    db_session.flush()
    index = _scene_for(db_session, stage.tender.id, gp.round.id, None, inflation_series_id=None).index

    found = build_section_scene(
        db_session, work_type_id=gp.zc.id, round_estimates=[part.estimate.id], history=index,
        factors={contract.estimate_id_: D("1.5")}, tender_class_id=stage.rate_class.id,
        target_month=None,
    )

    figures = found.contracts[gp.under.id][contract.id]
    assert (figures.net_total, figures.unit_price) == (D(1500000), D(15000))
    assert found.offers[part.estimate.id].results[0].figures.net_total == D(1000000)


@pytest.mark.parametrize(
    ("classes", "same_object", "scope"),
    [
        (("own", "own"), False, "class"),
        (("own", "other"), False, "other_class"),
        (("own", "own"), True, None),
    ],
)
def test_history_takes_the_class_at_two_objects(gp, factories, stage, classes, same_object, scope):
    obj = factories.ObjectFactory.create(rate_class=stage.rate_class)
    other = factories.RateClassFactory.create(title="Класс другой")
    for rate_class in classes:
        gp.past(
            object_=obj if same_object else None,
            rate_class=other if rate_class == "other" else None,
        )
    part = gp.bid("Подрядчик А")

    history = gp.got(part).history

    assert (None if history is None else history.scope) == scope


@pytest.mark.parametrize(
    ("extra", "reason"),
    [
        ({"price": None, "qty": "30"}, "price"),
        ({"price": "9000000", "qty": "1"}, "volume"),
    ],
    ids=["missing", "lump"],
)
def test_unfit_contract_stays_out_of_the_range(gp, extra, reason):
    good = [gp.past(), gp.past()]
    unfit = gp.past({"price": "10000"}, extra)
    part = gp.bid("Подрядчик А")

    history = gp.got(part).history

    assert [r.contract_id for r in history.rates] == [c.id for c in good]
    figures = gp.scene().contracts[gp.under.id][unfit.id]
    assert getattr(figures, reason).state == "check"


def test_contract_returns_to_the_range_after_the_place_is_inside(admin_client, gp):
    gp.past()
    gp.past()
    unfit = gp.past({"price": "10000"}, {"price": None, "qty": "30"})
    part = gp.bid("Подрядчик А")

    _ok_put(admin_client, gp, unfit, "price", place="elsewhere")
    assert len(gp.got(part).history.rates) == 2

    _ok_put(admin_client, gp, unfit, "price", place="inside")

    rates = {r.contract_id: r.net for r in gp.got(part).history.rates}
    assert rates[unfit.id].quantize(D("0.01")) == D("7692.31")


# ---------------------------------------------------------------------------
#  Ответы: деньги и строки прежние
# ---------------------------------------------------------------------------

_NEW_KEYS = {"section_requests", "section_rows", "compared_sections", "compared_section_lines",
             "covered_by_sections",
             "section", "ours_class_median", "ours_class_contracts", "ours_class_median_pct",
             # растёт от самой выгрузки, а не от видов
             "sent_files_count"}


def _money_only(value):
    if isinstance(value, dict):
        return {k: _money_only(v) for k, v in value.items() if k not in _NEW_KEYS}
    if isinstance(value, list):
        return [_money_only(v) for v in value]
    return value


def _responses(client, gp_, part):
    gp_.db.commit()
    base = (
        f"/api/v1/tenders/{gp_.stage.tender.id}/rounds/{gp_.round.id}/our-price"
        f"/offers/{part.offer.id}"
    )
    line = client.get(f"{base}/lines/{part.rows[0].id}")
    preview = client.get(f"{base}/export-preview")
    export = client.post(f"{base}/export")
    for response in (line, preview, export):
        assert response.status_code == 200, response.text
    return gp_.round_view(client), gp_.offer_view(client, part), line.json(), preview.json()


def test_adding_rows_kinds_keeps_every_money_figure(member_client, world, stage, db_session, factories):
    s = Concrete(world, stage, db_session, factories, with_kinds=False)
    for _ in range(2):
        s.past({"price": "10000"}, {"cat": "4.2", "price": "10000"})
    part = s.bid(
        "Подрядчик А",
        {"price": "18000"},
        # в семь раз дороже договоров — «разные единицы»
        {"price": "84000"},
        {"cat": "4.2", "price": "12000"},
    )
    before = _responses(member_client, s, part)
    assert _participant(before[0], part)["totals"]["unit_mismatch_lines"] == 1

    s.add_kinds()
    assert s.got(part, s.above).compared
    after = _responses(member_client, s, part)

    round_, offer, line, preview = after
    assert _money_only(round_) == _money_only(before[0])
    assert _money_only(offer) == _money_only(before[1])
    assert _money_only(line) == _money_only(before[2])
    assert preview == before[3]
    assert ["section" in row for row in offer["lines"]] == [False, False, False]
    assert "section" not in line["line"]
    assert {r["type"] for r in offer["section_rows"]} == {"kind"}
    assert _participant(round_, part)["totals"]["comparable_lines"] > 0


def test_volume_verdict_takes_the_model_section_whole_and_rows_lines_one_by_one(
    member_client, gp, db_session, stage
):
    gp.zc.price_basis = "volume"
    gp.stage.cats["2.6"] = _Category(_category_id(db_session, "2.6"))
    model = gp.add_kind("2.6", "Вид модели", families=(gp.concrete,))
    model.unit_id = gp.m3
    model.unit_label = "м³"
    db_session.flush()
    spec = ({"cat": "2.6"}, {"cat": "2.6"}, {"price": "14400"})
    gp.past({"cat": "2.6", "price": "10000"}, {"price": "10000"})
    gp.past({"cat": "2.6", "price": "10000"}, {"price": "10000"})
    part = gp.bid("Подрядчик А", *spec)
    gp.answer()

    results = gp.results(part)
    assert results[model.id].compared and results[gp.under.id].compared
    assert (results[model.id].replaces_lines, results[gp.under.id].replaces_lines) == (True, False)
    body = gp.offer_view(member_client, part)

    (participant,) = body["participants"]
    parts = participant["volume_parts"]
    assert {p["kind_id"] for p in parts if p.get("kind_id") is not None} == {model.id}
    verdict = participant["volume_verdict"]
    # раздел модели 2 000 000 против 2 000 000, строка `rows` 1 200 000 против 1 000 000
    assert D(verdict["amount"]["net"]) == D("3200000.00")
    assert D(verdict["ours"]["net"]) == D("3000000.00")
    assert {r.get("kind_id") for r in body["section_rows"] if r["type"] == "kind"} == {
        model.id, gp.under.id,
    }
    lines = {row["position_item_id"]: row["section"] for row in body["lines"]}
    assert lines[part.rows[0].id] == {"kind_id": model.id, "compared": True}
    assert lines[part.rows[2].id] is None
    totals = participant["totals"]
    assert (totals["compared_sections"], totals["comparable_lines"]) == (1, 1)


def test_both_methods_on_one_article_put_each_line_into_the_rows_section(
    world, stage, db_session, factories
):
    s = Concrete(world, stage, db_session, factories, with_kinds=False)
    s.stage.cats["2.6"] = _Category(_category_id(db_session, "2.6"))
    shadowed = s.add_kind("4.1", "Модель 4.1")
    other = s.add_kind("2.6", "Модель 2.6")
    part = s.bid("Подрядчик А", {}, {}, {"cat": "2.6", "unit": "M2", "family": None})
    s.answer()
    before = s.results(part)
    assert set(before) == {shadowed.id, other.id}

    s.add_kinds()

    scene = s.scene()
    after = s.results(part, scene)
    assert set(after) == {s.under.id, other.id}
    assert after[other.id].figures == before[other.id].figures
    held = [i for r in after.values() for i in r.figures.line_ids]
    assert sorted(held) == sorted(item.id for item in part.rows)
    assert after[s.under.id].figures.line_ids == (part.rows[0].id, part.rows[1].id)
    assert _count(db_session, SectionVolumeRequest) == 2


def test_the_window_of_a_model_kind_and_rows_detail_give_one_fingerprint(gp, db_session):
    """Медиана других участников и под замком считается по тем же строкам."""
    contract = gp.past()
    shared = {"price": None, "qty": None, "customer": None, "key": "плита"}
    part = gp.bid("Подрядчик А", {"qty": "1000", "key": "стены"}, shared)
    gp.bid("Подрядчик Б", {"qty": "1000", "key": "стены"}, {"qty": "500", "key": "плита"})
    scene = gp.scene()

    for owner, detail in (
        (part, gp.detail(part, scene=scene)),
        (contract, gp.detail(contract, scene=scene)),
    ):
        again = section_detail(db_session, kind_id=gp.under.id, estimate_id=_estimate_of(owner))
        assert again.marks == detail.marks
        assert again.facts == detail.facts
    assert gp.detail(part, scene=scene).facts.missing == D(500)


@pytest.mark.parametrize("estimates", [2, 6])
def test_scene_statements_do_not_grow_with_estimates(gp, db_session, stage, estimates):
    for n in range(estimates):
        gp.bid(f"Подрядчик {n}", {}, {"price": "9000000", "qty": "1"})
    db_session.flush()
    index = _scene_for(db_session, stage.tender.id, gp.round.id, None, inflation_series_id=None).index
    ids = [r for r in db_session.execute(sa.text("SELECT id FROM estimates")).scalars()]
    work_type_id, class_id = gp.zc.id, stage.rate_class.id
    typical_rates_cache.invalidate()

    with count_statements(db_session) as box:
        build_section_scene(
            db_session, work_type_id=work_type_id, round_estimates=ids, history=index,
            factors=None, tender_class_id=class_id, target_month=None,
        )

    # виды и семьи, дерево, главы, строки, толщины, типы конструкций, базы, ставки с единицами, поправки, решения
    assert box[0] == 13


# ---------------------------------------------------------------------------
#  Подтверждения
# ---------------------------------------------------------------------------


def _tons(gp_, *, extra="30"):
    """100 м³ и 30 м³ чужой семьи: объём `check`."""
    return gp_.bid("Подрядчик А", {}, {"family": "foreign", "qty": extra})


@pytest.mark.parametrize(
    ("source", "body", "volume"),
    [("check", {}, "100"), ("manual", {"volume": "170"}, "170")],
)
def test_volume_confirmation_acts_at_once_and_is_withdrawn(admin_client, gp, source, body, volume):
    part = _tons(gp)
    assert gp.got(part).figures.volume.reasons == ("other_rows",)

    _ok_put(admin_client, gp, part, "volume", source=source, **body)

    got = gp.got(part)
    assert (got.figures.volume.state, got.figures.volume.volume) == ("confirmed_by_admin", D(volume))
    assert gp.detail(part).facts.volume_source == source

    response = admin_client.delete(f"{API}/{gp.under.id}/estimates/{part.estimate.id}/volume")
    assert response.status_code == 204, response.text
    assert gp.got(part).figures.volume.state == "check"


def test_stale_fingerprint_is_refused(admin_client, gp, db_session):
    part = _tons(gp)
    db_session.commit()

    response = _put(admin_client, gp, part, "volume", source="check", mark="чужой")

    assert _code(response) == (409, "coverage_changed")
    assert _count(db_session, SectionConfirmation) == 0


_LUMP = {"price": "9000000", "qty": "1"}
_LOST = {"price": "12000", "total": None}
_UNPRICED = {"price": None, "qty": "30"}


@pytest.mark.parametrize(
    ("specs", "subject", "body", "code"),
    [
        (({},), "volume", {"source": "model"}, "source_has_no_volume"),
        (({"family": "foreign"},), "volume", {"source": "check"}, "source_has_no_volume"),
        (({}, _LOST), "price", {"place": "inside"}, "total_missing"),
        (({},), "price", {"place": "inside"}, "nothing_unpriced"),
        (({}, _LUMP, _UNPRICED), "price", {"place": "inside"}, "volume_first"),
        (({"family": "foreign"}, _UNPRICED), "price", {"place": "elsewhere"}, "volume_first"),
    ],
    ids=["model", "check-without-sum", "lost", "nothing", "lump", "empty-sum"],
)
def test_refused_confirmation_writes_nothing(admin_client, gp, db_session, specs, subject, body, code):
    part = gp.bid("Подрядчик А", *specs)

    response = _put(admin_client, gp, part, subject, **body)

    assert _code(response) == (422, code)
    assert _count(db_session, SectionConfirmation) == 0


def test_price_place_is_taken_after_the_volume_of_a_lump_section(admin_client, gp):
    part = gp.bid("Подрядчик А", {}, _LUMP, _UNPRICED)
    _ok_put(admin_client, gp, part, "volume", source="manual", volume="1000")

    _ok_put(admin_client, gp, part, "price", place="inside")

    assert gp.got(part).figures.price.state == "inside"


def test_price_place_is_taken_in_the_ok_state_and_for_lines_nobody_expects(admin_client, gp):
    """Без цены только «1» у участника при 0 у заказчика: кубов они не прячут."""
    contract = gp.past({"price": "10000"}, {"price": None, "qty": "1", "customer": "0"})
    part = gp.bid("Подрядчик А", {}, {"price": None, "qty": "5"})
    assert gp.detail(part).figures.price.state == "ok"
    assert gp.detail(contract).figures.price.state == "ok"

    _ok_put(admin_client, gp, part, "price", place="inside")
    _ok_put(admin_client, gp, contract, "price", place="elsewhere")

    assert gp.detail(part).figures.price.state == "inside"
    assert gp.detail(contract).figures.price.state == "check"


def test_change_of_a_line_family_drops_the_confirmation(admin_client, gp, db_session):
    part = _tons(gp)
    _ok_put(admin_client, gp, part, "volume", source="check")

    db_session.execute(
        sa.update(CatalogContext)
        .where(CatalogContext.id == part.rows[1].context_id)
        .values(work_family_id=gp.concrete.id, work_variant_id=gp.cube.id)
    )
    db_session.commit()

    assert gp.got(part).figures.volume.state == "confirmed"


def test_lump_override_drops_the_confirmation_at_once(admin_client, gp):
    part = _tons(gp)
    _ok_put(admin_client, gp, part, "volume", source="check")

    _set_lump(admin_client, gp, part.rows[0], "lump")

    assert gp.got(part).figures.volume.state == "check"


def test_new_bid_that_leaves_the_missing_keeps_the_price_decision(admin_client, gp):
    part = gp.bid(
        "Подрядчик А", {"qty": "1000", "key": "стены"},
        {"price": None, "qty": None, "customer": "500", "key": "балки"},
    )
    _ok_put(admin_client, gp, part, "price", place="inside")

    # пустую строку соперник не оценил: в медиану не входит
    gp.bid("Подрядчик Б", {"qty": "1100", "key": "стены"})
    gp.db.commit()

    assert gp.detail(part).facts.missing == D(500)
    assert gp.got(part).figures.price.state == "inside"


def test_new_bid_that_caps_the_missing_drops_the_price_decision(admin_client, gp):
    part = gp.bid(
        "Подрядчик А", {"qty": "1000", "key": "стены"},
        {"price": None, "qty": "500", "key": "плита"},
        {"price": None, "qty": None, "customer": "500", "key": "балки"},
    )
    _ok_put(admin_client, gp, part, "price", place="inside")
    assert gp.got(part).figures.price.state == "inside"

    # у соперника всего 1 600 м³: пустые кубы ограничены 100
    gp.bid(
        "Подрядчик Б", {"qty": "1100", "key": "стены"}, {"qty": "500", "key": "балки"}
    )
    gp.db.commit()

    assert gp.detail(part).facts.missing == D(600)
    assert gp.got(part).figures.price.state == "check"


def test_confirmation_of_a_stage_is_seen_by_the_cached_scene(admin_client, gp, monkeypatch):
    from config import settings

    monkeypatch.setattr(settings, "STAGE_SCENE_CACHE_TTL_S", 600)
    part = _tons(gp)
    gp.db.commit()

    def shown() -> str:
        (row,) = (r for r in gp.offer_view(admin_client, part)["section_rows"] if r["type"] == "kind")
        return row["volume_state"]

    assert shown() == "check"
    _ok_put(admin_client, gp, part, "volume", source="check")
    assert shown() == "confirmed_by_admin"
    _set_lump(admin_client, gp, part.rows[0], "lump")
    assert shown() == "check"


def test_a_peer_row_of_another_article_does_not_lift_the_cap(gp):
    """Ограничение недостачи считается по той же статье соперника, а не по всем разделам."""
    part = gp.bid(
        "Подрядчик А", {"qty": "1000", "key": "стены"},
        {"price": None, "qty": None, "customer": "500", "key": "плита"},
    )
    gp.bid(
        "Подрядчик Б", {"qty": "700", "key": "стены"}, {"qty": "500", "key": "плита"},
        {"cat": "4.2", "qty": "3000", "key": "башня"},
    )

    facts = gp.detail(part).facts

    # у соперника в 4.1 всего 1 200 м³: пустые кубы ограничены 200
    assert (facts.peers_median, facts.missing) == (D(1200), D(200))


def test_a_foreign_rate_change_drops_the_decision_only_with_the_lump_flag(admin_client, gp):
    """Обычная ставка семьи складывается и из чужих смет; отпечаток хранит признак, а не ставку."""
    usual = [{"price": "12000", "qty": "100"}] * 3
    part = gp.bid(
        "Подрядчик А", *usual, {"price": "100000", "qty": "1"}, {"family": "foreign", "qty": "90"}
    )
    _ok_put(admin_client, gp, part, "volume", source="check")

    gp.past(*[{"price": "13000", "qty": "50"}] * 4)
    gp.db.commit()
    assert [r.is_lump for r in gp.detail(part).rows] == [False, False, False, True, False]
    assert gp.got(part).figures.volume.state == "confirmed_by_admin"

    # ставка выросла: 100 000 уже не в пять раз выше неё
    gp.past(*[{"price": "40000", "qty": "50"}] * 9)
    gp.db.commit()
    assert not any(r.is_lump for r in gp.detail(part).rows)
    assert gp.got(part).figures.volume.state == "check"
