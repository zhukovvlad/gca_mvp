"""Очередь запросов главного объёма: загрузка строк разделов, постановка, захват с общим
бюджетом, исходы вызова, восстановление и поток.

Сеть не открывается: клиент модели поддельный. Данные вымышленные.
"""
from __future__ import annotations

import datetime as dt
import json
import threading
import time
from decimal import Decimal

import pytest
import sqlalchemy as sa

import services.section_volume_runner as runner_module
from config import settings
from crud.section_load import load_section_rows
from models import (
    CatalogContext,
    FamilyParameterValue,
    PositionItem,
    SectionKind,
    SectionVolumeAttempt,
    SectionVolumeRequest,
    SemanticJob,
    SemanticJobAttempt,
    SemanticWorkerState,
)
from services.maintenance import run_startup_maintenance
from services.section_kinds import load_kinds
from services.section_volume_request import build_request
from services.section_volume_runner import (
    SectionVolumeRunner,
    claim_section_request,
    enqueue_missing,
    process_section_request,
    recover_section_requests,
    request_reserve,
)
from services.semantic_client import (
    BudgetAction,
    ModelResponse,
    PermanentModelError,
    ProviderBudgetError,
    TransientModelError,
)
from services.semantic_cost import spent_last_24h
from services.semantic_worker import claim_next
from services.stage_cache import stage_scene_cache
from tests.integration.test_catalog_parameters_schema import _context_value, _param
from tests.integration.test_section_kinds_schema import (
    _category_id,
    _kind,
    _seed_family,
)
from tests.integration.test_semantic_queue_worker import (
    NOW as CATALOG_NOW,
)
from tests.integration.test_semantic_queue_worker import (
    S as CATALOG_SETTINGS,
)
from tests.integration.test_semantic_queue_worker import (
    _expected_reserve,
    _lock_waiters,
    _pause,
    _rendered,
    _scene,
    _simple_context,
    _unit_id,
)

S = settings.model_copy(
    update={
        "SECTION_VOLUME_MODEL": "anthropic/claude-sonnet-5.5",
        "SECTION_VOLUME_REASONING_EFFORT": "low",
        "SECTION_VOLUME_MAX_TOKENS": 6000,
        "SEMANTIC_VALUES_PRICE_INPUT_PER_M": Decimal("2"),
        "SEMANTIC_VALUES_PRICE_OUTPUT_PER_M": Decimal("10"),
        "SEMANTIC_DAILY_BUDGET_USD": Decimal("30"),
        "SEMANTIC_MAX_ATTEMPTS": 3,
        "SEMANTIC_CALL_TIMEOUT_S": 5,
    }
)

EARTH = "Земляные работы"
TIMEOUT = 15


def _now() -> dt.datetime:
    """Чуть позже `now()` базы, которым ставится `next_attempt_at` новых запросов."""
    return dt.datetime.now(dt.UTC) + dt.timedelta(minutes=1)


class World:
    """Вид работ с видом раздела «Земляные работы» (статья 2.6) и сметы к нему."""

    def __init__(self, db, f, *, with_kind=True):
        self.db, self.f = db, f
        self.work_type = f.WorkTypeFactory.create(title="Нулевой цикл")
        self.other_type = f.WorkTypeFactory.create(title="Генподряд")
        self.user = f.UserFactory.create()
        self.kind = self.add_kind("2.6", EARTH) if with_kind else None
        db.commit()

    def add_kind(self, code, title, **overrides) -> SectionKind:
        return _kind(
            self.db,
            work_category_id=_category_id(self.db, code),
            work_type_id=self.work_type.id,
            title=title,
            description=f"описание: {title}",
            **overrides,
        )

    def tender(self, work_type=None):
        return self.f.TenderFactory.create(work_type_id=(work_type or self.work_type).id)

    def kp(self, sections=None, *, tender=None) -> int:
        tender = tender or self.tender()
        offer = self.f.OfferFactory.create(
            round=self.f.TenderRoundFactory.create(tender=tender)
        )
        return self._estimate(sections, contract=None, offer=offer)

    def contract_estimate(self, sections=None, *, contract=None, amendment_no=None,
                          work_type=None) -> int:
        contract = contract or self.f.ContractFactory.create(
            work_type_id=(work_type or self.work_type).id
        )
        return self._estimate(sections, contract=contract, amendment_no=amendment_no)

    def _estimate(self, sections, **owner) -> int:
        estimate = self.f.EstimateFactory.create(**owner)
        lot = self.f.LotFactory.create(estimate=estimate)
        proposal = self.f.ProposalFactory.create(lot=lot)
        for section in sections if sections is not None else [("2.6", ["Разработка грунта"])]:
            code, titles = section
            chapter = self.chapter(proposal, f"Раздел {code}", code)
            for title in titles:
                self.row(proposal, chapter, title)
        self.db.commit()
        return estimate.id

    def chapter(self, proposal, title, code=None, parent=None, source="file"):
        return self.f.PositionItemFactory.create(
            proposal=proposal,
            is_chapter=True,
            job_title_in_proposal=title,
            chapter_item_id=parent.id if parent else None,
            work_category_id=_category_id(self.db, code) if code else None,
            category_source=source if code else None,
            quantity=None,
            suggested_quantity=None,
            unit_cost_total=None,
            total_cost_total=None,
        )

    def row(self, proposal, chapter, title, **kwargs):
        values = dict(unit_id=_unit_id(self.db, "M3"), suggested_quantity=Decimal("300"))
        values.update(kwargs)
        return self.f.PositionItemFactory.create(
            proposal=proposal,
            chapter_item_id=chapter.id if chapter else None,
            job_title_in_proposal=title,
            **values,
        )

    def proposal(self, *, lot_key="lot_1", estimate=None):
        estimate = estimate or self.f.EstimateFactory.create()
        lot = self.f.LotFactory.create(estimate=estimate, lot_key=lot_key)
        return estimate, self.f.ProposalFactory.create(lot=lot)


@pytest.fixture
def world(committing_db, committing_factories):
    return World(committing_db, committing_factories)


def _requests(db) -> list[SectionVolumeRequest]:
    db.expire_all()
    return list(
        db.execute(sa.select(SectionVolumeRequest).order_by(SectionVolumeRequest.id)).scalars()
    )


def _attempts(db) -> list[SectionVolumeAttempt]:
    db.expire_all()
    return list(
        db.execute(sa.select(SectionVolumeAttempt).order_by(SectionVolumeAttempt.id)).scalars()
    )


def _enqueued(world, sections=None) -> SectionVolumeRequest:
    world.kp(sections)
    assert enqueue_missing(world.db, settings=S) == 1
    return _requests(world.db)[-1]


def _answer(kind=EARTH, sections=1) -> str:
    return json.dumps(
        {
            "sections": {f"S{n}": kind for n in range(1, sections + 1)},
            "kinds": {
                kind: {
                    "groups": [{"row": 1, "thickness_mm": None, "thickness_from": None}],
                    "reason": "одна строка",
                }
            },
        },
        ensure_ascii=False,
    )


def _response(content=None, *, cost=Decimal("0.01")) -> ModelResponse:
    return ModelResponse(
        content=_answer() if content is None else content,
        actual_model="anthropic/claude-test",
        provider="P1",
        prompt_tokens=900,
        completion_tokens=70,
        cache_write_tokens=0,
        cached_tokens=0,
        cost_usd=cost,
    )


class Client:
    """Сценарий по очереди — ответ или исключение; `probe` смотрит на базу в момент вызова."""

    def __init__(self, *script, probe=None):
        self.script = list(script)
        self.calls: list[tuple[dict, float]] = []
        self.probe = probe

    def complete(self, body, *, timeout_s):
        self.calls.append((body, timeout_s))
        if self.probe is not None:
            self.probe()
        item = self.script.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item


def _process(factory, client, *, now=None, settings=S) -> bool:
    return process_section_request(factory, client, settings=settings, now=now or _now())


def _state(db) -> SemanticWorkerState:
    db.expire_all()
    return db.get(SemanticWorkerState, 1)


def _spend(db, request_id, amount, *, now):
    db.add(
        SectionVolumeAttempt(
            request_id=request_id, started_at=now, finished_at=now,
            reserve_usd=amount, cost_usd=amount, outcome="ok",
        )
    )
    db.commit()


# ---------------------------------------------------------------------------
#  Загрузка строк
# ---------------------------------------------------------------------------

class TestLoad:
    def test_working_rows_of_the_branch_in_estimate_order_with_path_from_the_article(
        self, world
    ):
        db = world.db
        estimate, first = world.proposal(lot_key="lot_b")
        _, second = world.proposal(lot_key="lot_a", estimate=estimate)
        outer = world.chapter(first, "Корпус по адресу")
        top = world.chapter(first, "Котлован", "2.6", parent=outer)
        inner = world.chapter(first, "Выемка", "2.6", parent=top)
        late_top = world.chapter(second, "Котлован второго лота", "2.6")
        other = world.chapter(first, "Фундамент", "2.4")
        # строка второго лота создана раньше: порядок задаёт лот, а не `id` строки
        late = world.row(second, late_top, "Поздняя")
        one = world.row(
            first, inner, "Первая", quantity=Decimal("7"), suggested_quantity=Decimal("5"),
            unit_cost_total=Decimal("11"), total_cost_total=Decimal("55"),
            comment_contractor="учтено в другой строке",
        )
        two = world.row(first, top, "Вторая")
        world.row(first, other, "Чужая статья")
        world.row(first, outer, "Без статьи")
        world.row(first, None, "Вне разделов")
        db.commit()

        rows = load_section_rows(db, [estimate.id], load_kinds(db, world.work_type.id))

        assert list(rows) == [estimate.id]
        found = rows[estimate.id]
        assert [row.position_item_id for row in found] == [one.id, two.id, late.id]
        got = found[0]
        assert got.path == ("Котлован", "Выемка")
        assert got.chapter_chain == (outer.id, top.id, inner.id)
        assert got.chapter_item_id == inner.id
        assert (got.lot_key, got.position_key) == ("lot_b", one.position_key_in_proposal)
        assert (got.title, got.unit_code) == ("Первая", "M3")
        assert (got.customer_qty, got.own_qty) == (Decimal("7"), Decimal("5"))
        assert (got.unit_price, got.total) == (Decimal("11"), Decimal("55"))
        assert got.comment == "учтено в другой строке"
        assert got.work_category_id == world.kind.work_category_id
        assert (got.is_system, got.family_id, got.family_title, got.thickness_mm) == (
            False, None, None, None,
        )
        assert found[1].path == ("Котлован",)

    def test_manual_reassignment_of_the_chapter_is_respected(self, world):
        db = world.db
        estimate, proposal = world.proposal()
        chapter = world.chapter(proposal, "Грунт", "2.4")
        item = world.row(proposal, chapter, "Вывоз грунта")
        db.commit()
        kinds = load_kinds(db, world.work_type.id)
        assert load_section_rows(db, [estimate.id], kinds)[estimate.id] == []

        chapter.work_category_id = _category_id(db, "2.6")
        chapter.category_source = "manual"
        db.commit()

        assert [
            row.position_item_id for row in load_section_rows(db, [estimate.id], kinds)[estimate.id]
        ] == [item.id]

    def test_nested_kind_articles_give_the_row_to_the_deepest_one(self, world):
        db = world.db
        world.add_kind("2", "Подземная часть", sort_order=20)
        estimate, proposal = world.proposal()
        root = world.chapter(proposal, "Подземная часть", "2")
        nested = world.chapter(proposal, "Грунт", "2.6", parent=root)
        outer_row = world.row(proposal, root, "Прочее")
        inner_row = world.row(proposal, nested, "Вывоз")
        db.commit()

        rows = load_section_rows(db, [estimate.id], load_kinds(db, world.work_type.id))

        found = {row.position_item_id: row for row in rows[estimate.id]}
        assert found[outer_row.id].work_category_id == _category_id(db, "2")
        assert found[outer_row.id].path == ("Подземная часть",)
        assert found[inner_row.id].work_category_id == _category_id(db, "2.6")
        assert found[inner_row.id].path == ("Грунт",)

    def _context(self, world, proposal, chapter, title, *, family=None, kind=None):
        db = world.db
        context_id = _simple_context(
            db, world.f, proposal, unit_id=_unit_id(db, "M3"), title=title
        )
        item = db.execute(
            sa.select(PositionItem).where(PositionItem.job_title_in_proposal == title)
        ).scalar_one()
        item.chapter_item_id = chapter.id
        values = {}
        if family is not None:
            values = dict(
                work_family_id=family.id, family_source="manual", family_by=world.user.id,
                family_at=dt.datetime.now(dt.UTC),
            )
        if kind is not None:
            values["semantic_kind"] = kind
        if values:
            db.execute(
                sa.update(CatalogContext).where(CatalogContext.id == context_id).values(**values)
            )
        db.flush()
        return db.get(CatalogContext, context_id), item

    def test_family_system_flag_and_thickness_by_parameter_name(self, world):
        db = world.db
        family = _seed_family(db, "Бетонирование стены", "M3")
        estimate, proposal = world.proposal()
        chapter = world.chapter(proposal, "Грунт", "2.6")
        schema = self._schema(db, family)
        thickness = _param(db, schema, 1, name="Толщина  стены, ММ")
        thickness.name_norm = "толщина стены, мм"
        other = _param(db, schema, 2, name="Высота, мм")
        got = {}
        for title, text, parameter, kind in (
            ("Стена 600", "600", thickness, "SYSTEM"),
            ("Стена с запятой", "1 200,5", thickness, None),
            ("Стена не числом", "разная", thickness, None),
            ("Стена нулевая", "0", thickness, None),
            ("Другой параметр", "800", other, None),
        ):
            context, item = self._context(
                world, proposal, chapter, title, family=family, kind=kind
            )
            _context_value(
                db, context, schema, parameter, source="off_list", off_list_text=text
            )
            got[title] = item.id
        context, item = self._context(world, proposal, chapter, "Стена из списка", family=family)
        value = FamilyParameterValue(
            parameter_id=thickness.id, value="800", value_norm="800", origin="schema"
        )
        db.add(value)
        db.flush()
        _context_value(db, context, schema, thickness, source="name", value_id=value.id)
        got["Стена из списка"] = item.id
        db.commit()

        rows = load_section_rows(db, [estimate.id], load_kinds(db, world.work_type.id))

        found = {row.position_item_id: row for row in rows[estimate.id]}
        assert {title: found[i].thickness_mm for title, i in got.items()} == {
            "Стена 600": Decimal("600"),
            "Стена с запятой": Decimal("1200.5"),
            "Стена не числом": None,
            "Стена нулевая": None,
            "Другой параметр": None,
            "Стена из списка": Decimal("800"),
        }
        assert found[got["Стена 600"]].is_system is True
        assert found[got["Стена не числом"]].is_system is False
        assert found[got["Стена 600"]].family_id == family.id
        assert found[got["Стена 600"]].family_title == "Бетонирование стены"

    def _schema(self, db, family):
        from models import FamilyParameterSchema

        schema = FamilyParameterSchema(
            family_id=family.id, version=1, status="building", origin="model"
        )
        db.add(schema)
        db.flush()
        return schema

    def test_query_count_does_not_grow_with_the_number_of_estimates(self, world):
        db = world.db
        ids = [world.kp() for _ in range(3)]
        kinds = load_kinds(db, world.work_type.id)
        statements: list[str] = []

        def _count(conn, cursor, statement, *args):
            statements.append(statement)

        engine = db.get_bind()
        sa.event.listen(engine, "before_cursor_execute", _count)
        try:
            one = load_section_rows(db, ids[:1], kinds)
            few = len(statements)
            statements.clear()
            many = load_section_rows(db, ids, kinds)
        finally:
            sa.event.remove(engine, "before_cursor_execute", _count)

        assert [len(rows) for rows in one.values()] == [1]
        assert [len(rows) for rows in many.values()] == [1, 1, 1]
        assert len(statements) == few


# ---------------------------------------------------------------------------
#  Постановка
# ---------------------------------------------------------------------------

class TestEnqueue:
    def test_identical_offers_give_one_request_and_the_second_pass_writes_nothing(self, world):
        db = world.db
        estimate_id = world.kp()
        world.kp()

        assert enqueue_missing(db, settings=S) == 1

        (request,) = _requests(db)
        rows = load_section_rows(db, [estimate_id], load_kinds(db, world.work_type.id))
        expected = build_request(
            rows[estimate_id], load_kinds(db, world.work_type.id), settings=S
        )
        assert request.request_hash == expected.request_hash
        assert request.body == expected.body
        assert request.work_category_id == world.kind.work_category_id
        assert (request.status, request.attempts) == ("pending", 0)

        generation = stage_scene_cache.generation()
        assert enqueue_missing(db, settings=S) == 0
        assert stage_scene_cache.generation() == generation
        assert len(_requests(db)) == 1

    def test_the_body_carries_no_prices_contractor_object_or_customer_volume(self, world):
        db = world.db
        obj = world.f.ObjectFactory.create(title="Объект-метка")
        contractor = world.f.ContractorFactory.create(title="Подрядчик-метка")
        contract = world.f.ContractFactory.create(
            work_type_id=world.work_type.id, object=obj, contractor=contractor,
            contract_number="НОМЕР-МЕТКА",
        )
        estimate = world.f.EstimateFactory.create(contract=contract)
        _, proposal = world.proposal(estimate=estimate)
        chapter = world.chapter(proposal, "Котлован", "2.6")
        world.row(
            proposal, chapter, "Вывоз грунта", quantity=Decimal("987654"),
            suggested_quantity=Decimal("12"), unit_cost_total=Decimal("7777"),
            total_cost_total=Decimal("93324"),
        )
        db.commit()

        assert enqueue_missing(db, settings=S) == 1

        body = json.dumps(_requests(db)[0].body, ensure_ascii=False)
        for mark in ("987654", "7777", "93324", "метка", "МЕТКА"):
            assert mark not in body

    def test_each_article_of_an_estimate_gets_its_own_request_with_its_kinds(self, world):
        db = world.db
        world.add_kind("2.5", "Водопонижение", sort_order=30)
        world.kp([("2.6", ["Вывоз"]), ("2.5", ["Откачка"])])

        assert enqueue_missing(db, settings=S) == 2

        contents = {
            request.work_category_id: request.body["messages"][0]["content"]
            for request in _requests(db)
        }
        earth = contents[_category_id(db, "2.6")]
        water = contents[_category_id(db, "2.5")]
        assert "Вывоз" in earth and "Водопонижение" not in earth and "Откачка" not in earth
        assert "Откачка" in water and f'- "{EARTH}"' not in water

    def test_later_passes_catch_a_new_estimate_reassignment_type_change_and_description(
        self, world
    ):
        db = world.db
        assert enqueue_missing(db, settings=S) == 0

        world.kp()
        assert enqueue_missing(db, settings=S) == 1

        estimate, proposal = world.proposal(
            estimate=world.f.EstimateFactory.create(
                contract=world.f.ContractFactory.create(work_type_id=world.work_type.id)
            )
        )
        chapter = world.chapter(proposal, "Грунт", "2.4")
        world.row(proposal, chapter, "Перенесённая работа")
        db.commit()
        assert enqueue_missing(db, settings=S) == 0
        chapter.work_category_id = _category_id(db, "2.6")
        chapter.category_source = "manual"
        db.commit()
        assert enqueue_missing(db, settings=S) == 1

        tender = world.tender(world.other_type)
        world.kp([("2.6", ["Работа генподряда"])], tender=tender)
        assert enqueue_missing(db, settings=S) == 0
        tender.work_type_id = world.work_type.id
        db.commit()
        assert enqueue_missing(db, settings=S) == 1

        world.kind.description = "новое описание"
        db.commit()
        # три разных набора строк — три запроса с новым описанием
        assert enqueue_missing(db, settings=S) == 3

    def test_other_work_type_gives_no_requests(self, world):
        world.kp(tender=world.tender(world.other_type))
        world.contract_estimate(work_type=world.other_type)

        assert enqueue_missing(world.db, settings=S) == 0
        assert _requests(world.db) == []

    def test_only_the_latest_estimate_of_a_contract_counts(self, world):
        contract = world.f.ContractFactory.create(work_type_id=world.work_type.id)
        world.contract_estimate([("2.6", ["Новая редакция"])], contract=contract, amendment_no=1)
        world.contract_estimate([("2.6", ["Исходная редакция"])], contract=contract)

        assert enqueue_missing(world.db, settings=S) == 1

        content = _requests(world.db)[0].body["messages"][0]["content"]
        assert "Новая редакция" in content and "Исходная редакция" not in content

    def test_no_kinds_no_requests(self, committing_db, committing_factories):
        world = World(committing_db, committing_factories, with_kind=False)
        world.kp()

        assert enqueue_missing(committing_db, settings=S) == 0


# ---------------------------------------------------------------------------
#  Захват: деньги, каталог, транзакция
# ---------------------------------------------------------------------------

class TestClaim:
    def test_reserve_is_body_bytes_by_input_plus_answer_limit_by_output(self, world):
        estimate_id = world.kp()
        kinds = load_kinds(world.db, world.work_type.id)
        request = build_request(
            load_section_rows(world.db, [estimate_id], kinds)[estimate_id], kinds, settings=S
        )
        size = len(request.body["messages"][0]["content"].encode("utf-8"))

        assert request_reserve(request, S) == (
            Decimal(size) * 2 + Decimal(6000) * 10
        ) / Decimal(1_000_000)

    def test_stopped_catalog_does_not_stop_sections_and_stays_untouched(
        self, world, committing_session_factory
    ):
        db = world.db
        _, proposal = world.proposal()
        context_id = _simple_context(
            db, world.f, proposal, unit_id=_unit_id(db, "M2"), title="Работа каталога"
        )
        _pause(db, context_id)
        db.commit()
        _enqueued(world)

        def _catalog():
            db.expire_all()
            state = _state(db)
            jobs = [
                tuple(row)
                for row in db.execute(sa.select(SemanticJob.__table__).order_by(SemanticJob.id))
            ]
            return state.claim_paused, state.paused_reason, state.paused_at, jobs

        before = _catalog()

        assert _process(committing_session_factory, Client(_response())) is True

        assert _requests(db)[0].status == "done"
        assert _catalog() == before
        assert before[:2] == (True, "manual")

    def test_section_spend_reduces_the_catalog_budget(self, world):
        db = world.db
        request = _enqueued(world)
        scene = _scene(db, world.f)
        db.commit()
        now = CATALOG_NOW
        _spend(db, request.id, Decimal("7"), now=now)
        reserve = _expected_reserve(_rendered(db, scene.context_ids[0]))
        assert spent_last_24h(db, now=now) == Decimal("7")

        tight = CATALOG_SETTINGS.model_copy(
            update={"SEMANTIC_DAILY_BUDGET_USD": Decimal("7") + reserve - Decimal("0.000001")}
        )
        assert claim_next(db, settings=tight, now=now) is None
        exact = CATALOG_SETTINGS.model_copy(
            update={"SEMANTIC_DAILY_BUDGET_USD": Decimal("7") + reserve}
        )
        assert claim_next(db, settings=exact, now=now) is not None

    def test_budget_boundary_exactly_equal_passes_one_unit_over_does_not(self, world):
        db = world.db
        request = _enqueued(world)
        now = _now()
        _spend(db, request.id, Decimal("1.5"), now=now)
        reserve = (
            Decimal(len(request.body["messages"][0]["content"].encode())) * 2 + Decimal(60000)
        ) / Decimal(1_000_000)
        limit = Decimal("1.5") + reserve

        over = S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": limit - Decimal("0.000001")})
        assert claim_section_request(db, settings=over, now=now) is None
        assert _requests(db)[0].status == "pending"
        assert len(_attempts(db)) == 1

        exact = S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": limit})
        claim = claim_section_request(db, settings=exact, now=now)
        assert claim is not None
        assert claim.body == request.body
        assert _attempts(db)[-1].reserve_usd == reserve

    def test_catalog_budget_pause_is_respected_until_its_term_and_never_cleared(self, world):
        db = world.db
        _, proposal = world.proposal()
        context_id = _simple_context(
            db, world.f, proposal, unit_id=_unit_id(db, "M2"), title="Работа каталога"
        )
        _pause(db, context_id)
        attempt_id = db.execute(sa.select(SemanticJobAttempt.id)).scalar_one()
        until = _now() + dt.timedelta(hours=2)
        db.execute(
            sa.text(
                "UPDATE semantic_worker_state SET claim_paused = false, paused_reason = NULL, "
                "paused_at = NULL, paused_attempt_id = NULL, budget_paused_until = :until, "
                "budget_pause_attempt_id = :aid, budget_pause_source = 'key' WHERE id = 1"
            ),
            {"until": until, "aid": attempt_id},
        )
        db.commit()
        _enqueued(world)

        assert claim_section_request(db, settings=S, now=until - dt.timedelta(seconds=1)) is None
        assert _attempts(db) == []
        assert claim_section_request(db, settings=S, now=until) is not None
        assert _state(db).budget_paused_until == until

    def test_provider_is_called_outside_any_transaction(
        self, world, committing_session_factory
    ):
        _enqueued(world)
        seen = {}

        def _probe():
            with committing_session_factory() as other:
                other.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                request = other.execute(
                    sa.select(SectionVolumeRequest).with_for_update(nowait=True)
                ).scalar_one()
                attempt = other.execute(sa.select(SectionVolumeAttempt)).scalar_one()
                other.execute(sa.select(SemanticWorkerState).with_for_update(nowait=True)).all()
                seen.update(
                    status=request.status, reserve=attempt.reserve_usd,
                    finished=attempt.finished_at,
                )
                other.rollback()

        client = Client(_response(), probe=_probe)
        assert _process(committing_session_factory, client) is True

        assert seen["status"] == "running"
        assert seen["reserve"] > 0 and seen["finished"] is None
        assert client.calls[0][1] == 5
        assert _requests(world.db)[0].status == "done"


@pytest.mark.parametrize("first", ["catalog", "sections"])
def test_one_reserve_left_gives_exactly_one_attempt_whoever_claims_first(
    world, committing_session_factory, first
):
    """Первый захват стоит после чтения расхода, второй обязан ждать замок состояния:
    без общего замка он прочитал бы тот же расход и тоже захватил."""
    db = world.db
    request = _enqueued(world)
    scene = _scene(db, world.f)
    db.commit()
    now = _now()
    catalog_reserve = _expected_reserve(_rendered(db, scene.context_ids[0]))
    section_reserve = (
        Decimal(len(request.body["messages"][0]["content"].encode())) * 2 + Decimal(60000)
    ) / Decimal(1_000_000)
    budget = max(catalog_reserve, section_reserve)
    claims = {
        "catalog": lambda session: claim_next(
            session,
            settings=CATALOG_SETTINGS.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": budget}),
            now=now,
        ),
        "sections": lambda session: claim_section_request(
            session,
            settings=S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": budget}),
            now=now,
        ),
    }
    second = "sections" if first == "catalog" else "catalog"
    read, release = threading.Event(), threading.Event()
    results: dict[str, object] = {}
    errors: list[BaseException] = []

    def _hold_after_spent_read(conn, cursor, statement, parameters, context, executemany):
        text = statement.lower()
        if (
            threading.current_thread().name == first
            and "sum(" in text
            and "section_volume_attempts" in text
        ):
            read.set()
            release.wait(timeout=TIMEOUT)

    def _run(name):
        session = committing_session_factory()
        try:
            session.execute(sa.text("SET LOCAL lock_timeout = '20s'"))
            results[name] = claims[name](session)
        except BaseException as exc:  # noqa: BLE001 — поток обязан не потерять исключение
            session.rollback()
            errors.append(exc)
        finally:
            session.close()

    engine = db.get_bind()
    sa.event.listen(engine, "after_cursor_execute", _hold_after_spent_read)
    threads = {name: threading.Thread(target=_run, args=(name,), name=name)
               for name in (first, second)}
    waited = False
    try:
        threads[first].start()
        assert read.wait(timeout=TIMEOUT), "первый захват не дошёл до чтения расхода"
        threads[second].start()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and threads[second].is_alive() and not waited:
            with committing_session_factory() as observer:
                waited = _lock_waiters(observer) >= 1
            time.sleep(0.05)
    finally:
        release.set()
        for thread in threads.values():
            if thread.ident is not None:
                thread.join(timeout=TIMEOUT)
        sa.event.remove(engine, "after_cursor_execute", _hold_after_spent_read)

    assert not any(t.is_alive() for t in threads.values()), "поток завис"
    assert not errors, errors
    total = sum(
        db.execute(sa.select(sa.func.count()).select_from(model)).scalar_one()
        for model in (SemanticJobAttempt, SectionVolumeAttempt)
    )
    assert total == 1
    assert waited, "второй захват не ждал замок состояния"
    assert results[first] is not None and results[second] is None


# ---------------------------------------------------------------------------
#  Исходы
# ---------------------------------------------------------------------------

def _drain(factory, client, settings=S, limit=10) -> int:
    """Проходы с часами, уходящими вперёд за отсрочку повтора."""
    now, done = _now(), 0
    while done < limit and _process(factory, client, now=now, settings=settings):
        done += 1
        now += dt.timedelta(hours=1)
    return done


class TestOutcomes:
    def test_no_request_no_call(self, world, committing_session_factory):
        client = Client()

        assert _process(committing_session_factory, client) is False
        assert client.calls == []

    def test_a_good_answer_is_stored_with_its_cost(self, world, committing_session_factory):
        request = _enqueued(world)
        client = Client(_response(f"```json\n{_answer()}\n```", cost=Decimal("0.0123")))

        assert _process(committing_session_factory, client) is True

        assert client.calls[0][0] == request.body
        (stored,) = _requests(world.db)
        assert (stored.status, stored.attempts) == ("done", 1)
        assert stored.answer == json.loads(_answer())
        assert stored.answered_at is not None
        (attempt,) = _attempts(world.db)
        assert (attempt.outcome, attempt.cost_usd) == ("ok", Decimal("0.0123"))
        assert (attempt.prompt_tokens, attempt.completion_tokens) == (900, 70)
        assert attempt.actual_model == "anthropic/claude-test"
        assert attempt.raw_response.startswith("```json")
        assert attempt.finished_at is not None

    @pytest.mark.parametrize(
        "content",
        [
            "не JSON",
            '{"sections": {}, "kinds": {}}',
            _answer(kind="Неизвестный вид"),
            _answer().replace('"одна строка"', '"a\\u0000b"'),
            _answer().replace('"row": 1', '"row": NaN'),
        ],
        ids=["text", "no-section", "unknown-kind", "nul", "nan"],
    )
    def test_wrong_shape_is_retried_up_to_the_limit_and_then_failed(
        self, world, committing_session_factory, content
    ):
        _enqueued(world)
        client = Client(*[_response(content)] * 3)

        assert _drain(committing_session_factory, client) == 3

        (stored,) = _requests(world.db)
        assert (stored.status, stored.attempts, stored.answer) == ("failed", 3, None)
        assert [a.outcome for a in _attempts(world.db)] == ["bad_answer"] * 3
        assert [a.cost_usd for a in _attempts(world.db)] == [Decimal("0.01")] * 3

    def test_transient_error_is_retried_after_a_delay_and_keeps_the_reserve(
        self, world, committing_session_factory
    ):
        _enqueued(world)
        client = Client(TransientModelError("429"), _response())
        now = _now()

        assert _process(committing_session_factory, client, now=now) is True
        (stored,) = _requests(world.db)
        assert (stored.status, stored.attempts) == ("pending", 1)
        assert stored.next_attempt_at == now + dt.timedelta(seconds=30)
        (attempt,) = _attempts(world.db)
        assert (attempt.outcome, attempt.cost_usd, attempt.error_text) == (
            "transient_error", None, "429",
        )
        assert spent_last_24h(world.db, now=now) == attempt.reserve_usd
        assert _process(committing_session_factory, client, now=now) is False

        assert _process(
            committing_session_factory, client, now=now + dt.timedelta(seconds=30)
        ) is True
        assert _requests(world.db)[0].status == "done"

    @pytest.mark.parametrize(
        ("error", "calls", "outcome"),
        [
            (TransientModelError("x"), 3, "transient_error"),
            (PermanentModelError("x"), 1, "permanent_error"),
            (RuntimeError("x"), 3, "transient_error"),
        ],
        ids=["transient", "permanent", "unexpected"],
    )
    def test_errors_end_in_failed(
        self, world, committing_session_factory, error, calls, outcome
    ):
        _enqueued(world)
        client = Client(*[error] * calls)

        assert _drain(committing_session_factory, client) == calls

        assert _requests(world.db)[0].status == "failed"
        assert [a.outcome for a in _attempts(world.db)] == [outcome] * calls

    @pytest.mark.parametrize("known_reset", [True, False], ids=["reset", "no-reset"])
    def test_budget_refusal_is_not_an_attempt_and_postpones_all_pending(
        self, world, committing_session_factory, known_reset
    ):
        db = world.db
        world.kp([("2.6", ["Первая"])])
        world.kp([("2.6", ["Вторая"])])
        assert enqueue_missing(db, settings=S) == 2
        now = _now()
        resets = now + dt.timedelta(hours=5) if known_reset else None
        client = Client(
            ProviderBudgetError("лимит", action=BudgetAction.pause, resets_at=resets)
        )

        assert _process(committing_session_factory, client, now=now) is True

        until = resets or now + dt.timedelta(hours=1)
        assert [(r.status, r.attempts, r.next_attempt_at) for r in _requests(db)] == [
            ("pending", 0, until)
        ] * 2
        (attempt,) = _attempts(db)
        assert (attempt.outcome, attempt.cost_usd) == ("budget_refused", Decimal(0))
        state = _state(db)
        assert (state.claim_paused, state.budget_paused_until) == (False, None)
        assert _process(
            committing_session_factory, client, now=until - dt.timedelta(seconds=1)
        ) is False

    def test_budget_refusal_does_not_shorten_a_later_delay(
        self, world, committing_session_factory
    ):
        db = world.db
        world.kp([("2.6", ["Первая"])])
        world.kp([("2.6", ["Вторая"])])
        assert enqueue_missing(db, settings=S) == 2
        now = _now()
        later = now + dt.timedelta(hours=3)
        waiting = _requests(db)[1]
        waiting.next_attempt_at = later
        db.commit()
        client = Client(ProviderBudgetError("лимит", action=BudgetAction.pause))

        assert _process(committing_session_factory, client, now=now) is True

        assert [r.next_attempt_at for r in _requests(db)] == [
            now + dt.timedelta(hours=1), later
        ]

    @pytest.mark.parametrize("late", ["answer", "error"])
    def test_a_late_result_does_not_overwrite_a_recovered_request(
        self, world, committing_session_factory, late
    ):
        _enqueued(world)

        def _restart():
            with committing_session_factory() as other:
                assert recover_section_requests(other, now=_now()) == 1
                other.commit()

        item = _response() if late == "answer" else PermanentModelError("поздно")
        assert _process(committing_session_factory, Client(item, probe=_restart)) is True

        (stored,) = _requests(world.db)
        assert (stored.status, stored.answer) == ("pending", None)
        assert [a.outcome for a in _attempts(world.db)] == ["interrupted"]

    @pytest.mark.parametrize(
        ("item", "cost"),
        [(_response(), Decimal("0.01")), (TransientModelError("поздно"), None)],
        ids=["answer", "error"],
    )
    def test_a_request_taken_out_of_running_keeps_its_state_and_closes_the_attempt(
        self, world, committing_session_factory, item, cost
    ):
        _enqueued(world)

        def _take():
            with committing_session_factory() as other:
                other.execute(sa.update(SectionVolumeRequest).values(status="failed"))
                other.commit()

        assert _process(committing_session_factory, Client(item, probe=_take)) is True

        (stored,) = _requests(world.db)
        assert (stored.status, stored.answer) == ("failed", None)
        (attempt,) = _attempts(world.db)
        assert (attempt.outcome, attempt.cost_usd) == ("lost_claim", cost)
        assert attempt.finished_at is not None

    def test_a_failed_write_of_the_answer_returns_the_request_and_keeps_the_cost(
        self, world, committing_session_factory, monkeypatch
    ):
        _enqueued(world)

        def _broken(*args, **kwargs):
            raise RuntimeError("запись не удалась")

        monkeypatch.setattr(runner_module, "_record_answer", _broken)

        assert _process(committing_session_factory, Client(_response())) is True

        (stored,) = _requests(world.db)
        assert (stored.status, stored.attempts, stored.answer) == ("pending", 1, None)
        (attempt,) = _attempts(world.db)
        assert (attempt.outcome, attempt.cost_usd) == ("transient_error", Decimal("0.01"))

    @pytest.mark.parametrize(
        "content",
        [
            _answer().replace("одна строка", "\ud83d"),
            _answer().replace("одна строка", "\\ud83d"),
        ],
        ids=["raw", "escaped"],
    )
    def test_a_lone_surrogate_is_a_bad_answer_and_the_raw_text_is_stored(
        self, world, committing_session_factory, content
    ):
        _enqueued(world)

        assert _process(committing_session_factory, Client(_response(content))) is True

        (stored,) = _requests(world.db)
        assert (stored.status, stored.attempts, stored.answer) == ("pending", 1, None)
        (attempt,) = _attempts(world.db)
        assert (attempt.outcome, attempt.cost_usd) == ("bad_answer", Decimal("0.01"))
        assert '"row": 1' in attempt.raw_response

    def test_nul_and_surrogate_in_texts_of_the_attempt_are_replaced(
        self, world, committing_session_factory
    ):
        _enqueued(world)
        response = _response("a\x00b\ud83dc")
        client = Client(TransientModelError("x\x00y\ud83dz"), response)
        now = _now()

        assert _process(committing_session_factory, client, now=now) is True
        assert _process(
            committing_session_factory, client, now=now + dt.timedelta(hours=1)
        ) is True

        first, second = _attempts(world.db)
        assert (first.outcome, first.error_text) == ("transient_error", "x\ufffdy?z")
        assert (second.outcome, second.raw_response) == ("bad_answer", "a\ufffdb?c")
        assert _requests(world.db)[0].status == "pending"


class _Database:
    """Фабрика сессий, которую можно «уронить»."""

    def __init__(self, factory):
        self.factory = factory
        self.down = False

    def __call__(self):
        if self.down:
            raise sa.exc.OperationalError("connect", {}, Exception("база недоступна"))
        return self.factory()

    def fail(self):
        self.down = True


class TestLostRecord:
    """Не записались ни ответ, ни неудача: поток возвращает свой запрос сам."""

    def _lost(self, world, factory, *, settings=S):
        _enqueued(world)
        database = _Database(factory)
        clock = [_now()]
        client = Client(_response(), probe=database.fail)
        runner = SectionVolumeRunner(
            database, client, settings=settings, clock=lambda: clock[0]
        )
        with pytest.raises(Exception, match="запрос"):
            runner._step()
        (stored,) = _requests(world.db)
        assert stored.status == "running"
        return runner, database, client, clock

    def test_the_next_pass_returns_it_with_the_attempt_counted_and_the_reserve_spent(
        self, world, committing_session_factory
    ):
        runner, database, client, clock = self._lost(world, committing_session_factory)
        # пока базы нет, долг не теряется
        with pytest.raises(sa.exc.OperationalError):
            runner._step()
        database.down = False

        assert runner._step() is False

        (stored,) = _requests(world.db)
        assert (stored.status, stored.attempts) == ("pending", 1)
        assert stored.next_attempt_at == clock[0] + dt.timedelta(seconds=30)
        (attempt,) = _attempts(world.db)
        assert (attempt.outcome, attempt.cost_usd, attempt.finished_at) == (
            "interrupted", None, clock[0],
        )
        assert spent_last_24h(world.db, now=clock[0]) == attempt.reserve_usd
        assert len(client.calls) == 1

    def test_the_last_attempt_ends_in_failed_not_in_another_paid_call(
        self, world, committing_session_factory
    ):
        settings_one = S.model_copy(update={"SEMANTIC_MAX_ATTEMPTS": 1})
        runner, database, client, clock = self._lost(
            world, committing_session_factory, settings=settings_one
        )
        database.down = False
        clock[0] += dt.timedelta(hours=1)

        assert runner._step() is False

        assert _requests(world.db)[0].status == "failed"
        assert len(client.calls) == 1

    def test_a_state_changed_by_someone_else_is_kept(self, world, committing_session_factory):
        runner, database, _client, _clock_ = self._lost(world, committing_session_factory)
        world.db.execute(sa.update(SectionVolumeRequest).values(status="privacy_hold"))
        world.db.commit()
        database.down = False

        runner._step()

        assert _requests(world.db)[0].status == "privacy_hold"
        assert _attempts(world.db)[0].outcome == "interrupted"

    def test_a_request_taken_again_after_recovery_is_left_to_its_owner(
        self, world, committing_session_factory
    ):
        runner, database, _client, clock = self._lost(world, committing_session_factory)
        assert recover_section_requests(world.db, now=clock[0]) == 1
        world.db.commit()
        assert claim_section_request(world.db, settings=S, now=clock[0]) is not None
        database.down = False

        runner._step()

        assert _requests(world.db)[0].status == "running"
        assert [a.finished_at is None for a in _attempts(world.db)] == [False, True]

    def test_the_thread_itself_returns_the_request(
        self, world, committing_session_factory, runners
    ):
        _enqueued(world)
        database = _Database(committing_session_factory)
        raised = threading.Event()

        def _drop():
            database.fail()
            raised.set()

        runner = SectionVolumeRunner(
            database, Client(_response(), probe=_drop), settings=S, clock=_now
        )
        runners.append(runner)
        runner.start()
        assert raised.wait(timeout=TIMEOUT)
        time.sleep(0.2)
        database.down = False

        assert _wait_until(lambda: [r.status for r in _requests(world.db)] == ["pending"])
        assert [a.outcome for a in _attempts(world.db)] == ["interrupted"]


# ---------------------------------------------------------------------------
#  Приватность
# ---------------------------------------------------------------------------

class TestPrivacy:
    def _release(self, world):
        (request,) = _requests(world.db)
        request.status = "pending"
        request.privacy_released_by = world.user.id
        request.privacy_released_at = dt.datetime.now(dt.UTC)
        world.db.commit()

    def test_a_name_in_a_row_title_holds_until_released(
        self, world, committing_session_factory
    ):
        world.f.ObjectFactory.create(title="Лазурный берег")
        _enqueued(world, [("2.6", ["Вывоз грунта Лазурный берег"])])
        client = Client(_response())

        assert _process(committing_session_factory, client) is False

        (stored,) = _requests(world.db)
        assert stored.status == "privacy_hold"
        assert stored.privacy_matches == [
            {"text": "лазурный берег", "kind": "object", "where": "body"}
        ]
        assert client.calls == [] and _attempts(world.db) == []

        self._release(world)
        assert _process(committing_session_factory, client) is True
        assert client.calls[0][0] == stored.body
        assert _requests(world.db)[0].status == "done"

    def test_a_new_match_after_release_holds_again(self, world, committing_session_factory):
        world.f.ObjectFactory.create(title="Лазурный берег")
        _enqueued(world, [("2.6", ["Вывоз Лазурный берег силами Вымпел Строй"])])
        assert _process(committing_session_factory, Client()) is False
        self._release(world)
        world.f.ContractorFactory.create(title="Вымпел Строй")
        world.db.commit()

        assert _process(committing_session_factory, Client()) is False

        (stored,) = _requests(world.db)
        assert stored.status == "privacy_hold"
        assert stored.privacy_released_at is None and stored.privacy_released_by is None
        assert [m["kind"] for m in stored.privacy_matches] == ["contractor", "object"]

    def test_row_numbers_and_volumes_are_not_read_as_contract_numbers(
        self, world, committing_session_factory
    ):
        # «12» — номер последней строки, «300» — объём строк
        for number in ("12", "300"):
            world.f.ContractFactory.create(contract_number=number)
        _enqueued(world, [("2.6", [f"Вывоз грунта, участок {chr(1040 + i)}" for i in range(12)])])

        assert _process(committing_session_factory, Client(_response())) is True

        assert _requests(world.db)[0].status == "done"

    @pytest.mark.parametrize(
        "title", ["Вывоз по договору 300", "Вывоз | 300", "300 | м³ | 5"]
    )
    def test_the_same_number_inside_a_title_holds(
        self, world, committing_session_factory, title
    ):
        world.f.ContractFactory.create(contract_number="300")
        _enqueued(world, [("2.6", [title])])

        assert _process(committing_session_factory, Client()) is False

        assert _requests(world.db)[0].status == "privacy_hold"

    def test_a_name_in_a_kind_description_holds_and_the_next_request_goes(
        self, world, committing_session_factory
    ):
        db = world.db
        water = world.add_kind("2.5", "Водопонижение", sort_order=30)
        water.description = "месяцы, как на объекте Лазурный берег"
        world.f.ObjectFactory.create(title="Лазурный берег")
        world.kp([("2.5", ["Откачка"])])
        assert enqueue_missing(db, settings=S) == 1
        world.kp([("2.6", ["Вывоз"])])
        assert enqueue_missing(db, settings=S) == 1
        client = Client(_response())

        assert _process(committing_session_factory, client) is True

        assert [r.status for r in _requests(db)] == ["privacy_hold", "done"]


# ---------------------------------------------------------------------------
#  Перезапуск
# ---------------------------------------------------------------------------

class TestRecovery:
    def test_running_returns_to_pending_and_its_reserve_stays_spent(self, world):
        db = world.db
        _enqueued(world)
        now = _now()
        assert claim_section_request(db, settings=S, now=now) is not None

        assert recover_section_requests(db, now=now) == 1
        db.commit()

        assert _requests(db)[0].status == "pending"
        (attempt,) = _attempts(db)
        assert (attempt.outcome, attempt.finished_at, attempt.cost_usd) == (
            "interrupted", now, None,
        )
        assert spent_last_24h(db, now=now) == attempt.reserve_usd
        assert recover_section_requests(db, now=now) == 0

    def test_startup_maintenance_recovers_sections(self, world, committing_session_factory):
        _enqueued(world)
        assert claim_section_request(world.db, settings=S, now=_now()) is not None

        run_startup_maintenance(committing_session_factory, object(), retention_days=30)

        assert _requests(world.db)[0].status == "pending"
        assert _attempts(world.db)[0].outcome == "interrupted"


# ---------------------------------------------------------------------------
#  Поток и запуск
# ---------------------------------------------------------------------------

def _wait_until(predicate, timeout=TIMEOUT) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return False


def _threads() -> list[threading.Thread]:
    return [t for t in threading.enumerate() if t.name == "section-volume-runner"]


@pytest.fixture
def runners(monkeypatch):
    monkeypatch.setattr(runner_module, "IDLE_INTERVAL_S", 0.02)
    started: list[SectionVolumeRunner] = []
    yield started
    for item in started:
        item.stop(timeout_s=TIMEOUT)


class TestRunner:
    def test_the_thread_enqueues_on_start_and_answers(
        self, world, committing_session_factory, runners
    ):
        world.kp()
        runner = SectionVolumeRunner(committing_session_factory, Client(_response()), settings=S,
                                     clock=_now)
        runners.append(runner)

        runner.start()

        assert _wait_until(
            lambda: [r.status for r in _requests(world.db)] == ["done"]
        )
        runner.stop(timeout_s=TIMEOUT)
        assert _threads() == []
        with pytest.raises(RuntimeError):
            runner.start()

    def test_enqueue_runs_each_interval_only_after_a_write(
        self, world, committing_session_factory, monkeypatch
    ):
        passes = []
        monkeypatch.setattr(
            runner_module, "enqueue_missing", lambda db, *, settings: passes.append(1) or 0
        )
        clock = [_now()]
        runner = SectionVolumeRunner(
            committing_session_factory, Client(), settings=S, clock=lambda: clock[0]
        )

        runner._enqueue_if_due()
        assert len(passes) == 1
        clock[0] += dt.timedelta(seconds=60)
        runner._enqueue_if_due()
        assert len(passes) == 1, "без записей прохода нет"
        stage_scene_cache.invalidate()
        clock[0] += dt.timedelta(seconds=59)
        runner._enqueue_if_due()
        assert len(passes) == 1, "раньше срока прохода нет"
        clock[0] += dt.timedelta(seconds=1)
        runner._enqueue_if_due()
        assert len(passes) == 2

    def test_a_failing_pass_does_not_kill_the_thread(
        self, committing_session_factory, monkeypatch, runners
    ):
        monkeypatch.setattr(runner_module, "ENQUEUE_INTERVAL_S", 0)
        calls = {"enqueue": 0, "process": 0}

        def _broken(name):
            def _call(*args, **kwargs):
                calls[name] += 1
                raise RuntimeError("сбой")

            return _call

        monkeypatch.setattr(runner_module, "enqueue_missing", _broken("enqueue"))
        monkeypatch.setattr(runner_module, "process_section_request", _broken("process"))
        runner = SectionVolumeRunner(committing_session_factory, Client(), settings=S)
        runners.append(runner)

        runner.start()

        assert _wait_until(lambda: calls["enqueue"] >= 3 and calls["process"] >= 3)
        assert len(_threads()) == 1

    def test_stop_does_not_wait_longer_than_its_timeout(
        self, world, committing_session_factory, runners
    ):
        world.kp()
        entered, release = threading.Event(), threading.Event()

        def _hang():
            entered.set()
            release.wait(timeout=TIMEOUT)

        runner = SectionVolumeRunner(
            committing_session_factory, Client(_response(), probe=_hang), settings=S, clock=_now
        )
        runners.append(runner)
        runner.start()
        try:
            assert entered.wait(timeout=TIMEOUT)
            started = time.monotonic()
            runner.stop(timeout_s=0.2)
            assert time.monotonic() - started < 3
            assert len(_threads()) == 1
        finally:
            release.set()


class TestLifespan:
    def _patch(self, monkeypatch, factory, *, enabled, api_key="k", maintenance=True,
               client=None, made=None):
        import main

        monkeypatch.setattr(main.settings, "RUN_SEMANTIC_WORKER", False)
        monkeypatch.setattr(main.settings, "RUN_SECTION_VOLUME_WORKER", enabled)
        monkeypatch.setattr(main.settings, "RUN_STARTUP_MAINTENANCE", maintenance)
        monkeypatch.setattr(main, "run_startup_maintenance", lambda *a, **k: (0, 0))
        monkeypatch.setattr(main.settings, "WORK_PRICES_POOL_ENABLED", False)
        monkeypatch.setattr(main.settings, "OPENROUTER_API_KEY", api_key)
        monkeypatch.setattr(main.settings, "SEMANTIC_SHUTDOWN_WAIT_S", 7)
        monkeypatch.setattr(main, "SessionLocal", factory)

        def _make(cfg):
            if made is not None:
                made.append(cfg)
            return client or Client()

        monkeypatch.setattr(main, "_make_semantic_client", _make)

    def test_flag_is_off_by_default_and_off_means_no_thread(
        self, committing_session_factory, monkeypatch
    ):
        from fastapi.testclient import TestClient

        from config import Settings
        from main import app

        assert Settings.model_fields["RUN_SECTION_VOLUME_WORKER"].default is False
        made = []
        self._patch(monkeypatch, committing_session_factory, enabled=False, made=made)

        with TestClient(app):
            assert _threads() == []
        assert made == []

    @pytest.mark.parametrize(
        ("api_key", "maintenance", "named"),
        [("", True, "OPENROUTER_API_KEY"), ("k", False, "RUN_STARTUP_MAINTENANCE")],
    )
    def test_missing_requirement_fails_the_start(
        self, committing_session_factory, monkeypatch, api_key, maintenance, named
    ):
        from fastapi.testclient import TestClient

        from main import app

        made = []
        self._patch(
            monkeypatch, committing_session_factory, enabled=True, api_key=api_key,
            maintenance=maintenance, made=made,
        )

        with pytest.raises(RuntimeError, match=named), TestClient(app):
            pass
        assert made == [] and _threads() == []

    def test_works_without_the_catalog_worker_and_stops_on_exit(
        self, world, committing_session_factory, monkeypatch
    ):
        from fastapi.testclient import TestClient

        import main

        monkeypatch.setattr(runner_module, "IDLE_INTERVAL_S", 0.02)
        world.kp()
        closed, budgets = [], []
        client = Client(_response())
        client.close = lambda: closed.append(True)
        self._patch(monkeypatch, committing_session_factory, enabled=True, client=client)
        real_stop = main.SectionVolumeRunner.stop

        def _spy(runner, *, timeout_s):
            budgets.append(timeout_s)
            real_stop(runner, timeout_s=timeout_s)

        monkeypatch.setattr(main.SectionVolumeRunner, "stop", _spy)

        with TestClient(main.app):
            assert len(_threads()) == 1
            assert not [t for t in threading.enumerate() if t.name.startswith("semantic-runner")]
            # запрос ставит сам поток; `next_attempt_at` базы уже позади его часов
            assert _wait_until(lambda: [r.status for r in _requests(world.db)] == ["done"])

        assert budgets == [7] and closed == [True]
        assert _threads() == []

