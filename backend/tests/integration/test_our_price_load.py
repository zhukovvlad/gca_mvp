"""Загрузчики экрана «КП против нашей цены» — `crud/our_price_load.py`
(спека 4а §2.3, §2.4, §2.8, §2.17, §2.18).

Сцены строятся фабриками, таблицы схемы параметров и варианты пишутся
литералами; все названия и числа выдуманы. Каждое правило имеет обе стороны:
вход, где оно срабатывает, и соседний вход, нарушающий ровно одно условие.
"""

from __future__ import annotations

import dataclasses
import datetime as dt
import threading
from contextlib import contextmanager
from decimal import Decimal

import pytest
import sqlalchemy as sa

from crud import our_price_load as load
from crud.our_price_load import (
    ArticleMeta,
    category_roots,
    category_rows,
    kp_vat_bases,
    load_history,
    load_kp_lines,
)
from crud.stage_summary import _rates_by_estimate
from models import (
    CatalogContext,
    CatalogPosition,
    ContextMember,
    ContextParameterValue,
    FamilyParameter,
    FamilyParameterSchema,
    FamilyParameterValue,
    LumpSumOverride,
    PositionItem,
    PriceErrorMark,
    SectionChain,
    UnitOfMeasure,
    ValueOrigin,
    WorkCategory,
)
from money.inflation import YearMonth
from money.price import is_price, is_weight
from services.context_routing import route_position
from services.our_price import HistoryContract, HistoryIndex, LineKey, evaluate_offer
from services.our_price_money import CategoryRow
from services.work_families import assign_family
from services.work_variants import get_or_create_value, get_or_create_variant
from services.zone_rules import chain_key
from tests.integration.test_semantic_queue_api import _active_family, _unit_id

pytestmark = pytest.mark.integration

#: Оракул правил «конечно и больше нуля» — свой литерал, по восьми входам.
TRUTH_TABLE = (
    ("пусто", None, False),
    ("ноль", Decimal("0"), False),
    ("отрицательное", Decimal("-1"), False),
    ("NaN", Decimal("NaN"), False),
    ("+Infinity", Decimal("Infinity"), False),
    ("-Infinity", Decimal("-Infinity"), False),
    ("копеечное", Decimal("0.0000001"), True),
    ("целое", Decimal("100"), True),
)


# ---------------------------------------------------------------------------
#  Предикаты цены и веса против независимого оракула
# ---------------------------------------------------------------------------


def _item_with(factories, *, unit_cost_total=Decimal("1"), suggested_quantity=Decimal("1")):
    estimate = factories.EstimateFactory.create()
    lot = factories.LotFactory.create(estimate=estimate)
    proposal = factories.ProposalFactory.create(lot=lot)
    return factories.PositionItemFactory.create(
        proposal=proposal,
        unit_cost_total=unit_cost_total,
        quantity=None,
        suggested_quantity=suggested_quantity,
    )


def _predicate_rows(db, ids, column, predicate):
    return {
        row.id: (row.value, row.ok)
        for row in db.execute(
            sa.select(PositionItem.id, column.label("value"), predicate(column).label("ok")).where(
                PositionItem.id.in_(ids)
            )
        ).all()
    }


def _same(stored, expected):
    if expected is None or stored is None:
        return stored is expected
    if expected.is_nan():
        return stored.is_nan()
    return stored == expected


class TestPricePredicatesAgreeWithTheOracle:
    def test_price_rule_matches_the_oracle_on_every_input(self, db_session, factories):
        by_id = {
            _item_with(factories, unit_cost_total=value).id: (name, value, expected)
            for name, value, expected in TRUTH_TABLE
        }
        db_session.flush()

        rows = _predicate_rows(db_session, list(by_id), PositionItem.unit_cost_total, load._price_ok)

        assert len(rows) == len(TRUTH_TABLE) == 8
        for position_id, (stored, ok) in rows.items():
            name, value, expected = by_id[position_id]
            assert _same(stored, value), f"доставка входа «{name}»"
            assert ok in (True, False), f"вход «{name}»: ответ не булев ({ok!r})"
            assert ok is expected, f"SQL, вход «{name}»"
            assert is_price(value) is expected, f"Python, вход «{name}»"

    def test_weight_predicate_matches_the_oracle_on_every_input(self, db_session, factories):
        by_id = {
            _item_with(factories, suggested_quantity=value).id: (name, value, expected)
            for name, value, expected in TRUTH_TABLE
        }
        db_session.flush()

        rows = _predicate_rows(db_session, list(by_id), PositionItem.suggested_quantity, load._weight_ok)

        assert len(rows) == 8
        for position_id, (stored, ok) in rows.items():
            name, value, expected = by_id[position_id]
            assert _same(stored, value), f"доставка входа «{name}»"
            assert ok in (True, False), f"вход «{name}»: ответ не булев ({ok!r})"
            assert ok is expected, f"SQL, вход «{name}»"
            assert is_weight(value) is expected, f"Python, вход «{name}»"

    def test_naive_greater_than_zero_lets_nan_through(self, db_session, factories):
        """Свидетель, зачем предикат не равен голому `> 0`: `'NaN'` ему проходит."""
        item = _item_with(factories, unit_cost_total=Decimal("NaN"))
        db_session.flush()

        naive = db_session.execute(
            sa.select(PositionItem.unit_cost_total > 0).where(PositionItem.id == item.id)
        ).scalar_one()
        ours = db_session.execute(
            sa.select(load._price_ok(PositionItem.unit_cost_total)).where(PositionItem.id == item.id)
        ).scalar_one()

        assert naive is True
        assert ours is False


# ---------------------------------------------------------------------------
#  Сцена: семьи, схемы, варианты, строки, договоры
# ---------------------------------------------------------------------------

D = Decimal
NOW = dt.datetime(2026, 1, 1, tzinfo=dt.UTC)
_DEFAULT_CHAIN = object()


class World:
    """Помощники сцены: всё через ORM-литералы, названия и числа выдуманы."""

    def __init__(self, db, factories, admin):
        self.db = db
        self.f = factories
        self.admin = admin
        self.unit_id = _unit_id(db, "M2")
        self._n = 0
        self._whole_chain: SectionChain | None = None

    # -- цепочки разделов -----------------------------------------------------

    def chain(self, titles=("Раздел",), zone="whole", *, proposed=None):
        """Цепочка разделов с зоной (`None` — не определена); ключ — по названиям."""
        chain = SectionChain(
            chain_key=chain_key(titles),
            titles=list(titles),
            zone=zone,
            zone_source=None if zone is None else "rule",
            proposed_zone=proposed,
            proposed_confidence=None if proposed is None else D("0.5"),
            proposed_reason=None if proposed is None else "причина",
        )
        self.db.add(chain)
        self.db.flush()
        return chain

    @property
    def whole_chain(self) -> SectionChain:
        """Цепочка по умолчанию: зона «вся», общая у всех строк сцены, где зона не названа."""
        if self._whole_chain is None:
            self._whole_chain = self.chain(("Общий раздел",), "whole")
        return self._whole_chain

    # -- семьи и схемы ------------------------------------------------------

    def family(self, title="Семья А"):
        family = _active_family(self.db, title=title, unit_name="M2", actor_id=self.admin.id)
        schema = self.db.execute(
            sa.select(FamilyParameterSchema).where(FamilyParameterSchema.family_id == family.id)
        ).scalar_one()
        return family, schema

    def param(self, schema, ordinal, name, *, role="main", archived=False):
        row = FamilyParameter(
            schema_id=schema.id,
            ordinal=ordinal,
            name=name,
            name_norm=name.lower(),
            role=role,
            archived_at=NOW if archived else None,
        )
        self.db.add(row)
        self.db.flush()
        return row

    def value(self, parameter, text):
        value_id, _ = get_or_create_value(self.db, parameter_id=parameter.id, text=text, origin=ValueOrigin.schema)
        return value_id

    def variant(self, family, schema, by_ordinal):
        variant, _ = get_or_create_variant(
            self.db, family_id=family.id, schema_id=schema.id, value_ids_by_ordinal=by_ordinal
        )
        return variant

    def supersede(self, family, schema):
        """Схема уходит в `superseded`, на её место встаёт новая `frozen` версия."""
        self.db.execute(
            sa.update(FamilyParameterSchema)
            .where(FamilyParameterSchema.id == schema.id)
            .values(status="superseded", superseded_at=NOW)
        )
        new = FamilyParameterSchema(
            family_id=family.id,
            version=schema.version + 1,
            status="frozen",
            origin="model",
            frozen_at=NOW,
        )
        self.db.add(new)
        self.db.flush()
        return new

    # -- договоры и сметы ---------------------------------------------------

    def contract(self, *, object_=None, area=D("1000"), year=2025, rate_class=None, contractor=None):
        self._n += 1
        # Класс — свойство объекта: `rate_class` кладётся на объект договора.
        obj = object_ or self.f.ObjectFactory.create(
            area_aboveground_sp=area, area_underground_sp=D("0") if area is not None else None,
            **({"rate_class": rate_class} if rate_class else {}),
        )
        if object_ is not None and rate_class:
            obj.rate_class = rate_class
        return self.f.ContractFactory.create(
            object=obj,
            signed_date=dt.date(year, 6, 1),
            **({"contractor": contractor} if contractor else {}),
        )

    def estimate(self, contract, *, amendment_no=None, override=None, vat_rate=D("20")):
        estimate = self.f.EstimateFactory.create(
            contract=contract, amendment_no=amendment_no, vat_rate_base_override=override
        )
        lot = self.f.LotFactory.create(estimate=estimate)
        proposal = self.f.ProposalFactory.create(lot=lot, contractor=contract.contractor, vat_rate=vat_rate)
        return estimate, proposal

    def offer_estimate(self, *, vat_rate=D("20")):
        """Смета оферты тендера: владелец — предложение, `contract_id IS NULL`."""
        rnd = self.f.TenderRoundFactory.create()
        offer = self.f.OfferFactory.create(round=rnd)
        estimate = self.f.EstimateFactory.create(contract=None, offer=offer)
        lot = self.f.LotFactory.create(estimate=estimate)
        proposal = self.f.ProposalFactory.create(lot=lot, vat_rate=vat_rate)
        return estimate, proposal

    # -- строки -------------------------------------------------------------

    def line(
        self,
        proposal,
        *,
        title=None,
        family=None,
        variant=None,
        kind=None,
        archived_context=False,
        unit_cost=D("100"),
        total=D("1000"),
        suggested=D("10"),
        quantity=D("10"),
        chapter=None,
        number=None,
        chain=_DEFAULT_CHAIN,
    ):
        """Строка с каталожной строкой и членством; семья и вариант — по желанию. Цепочка по
        умолчанию — общая с зоной «вся»: строки КП и истории сравниваются между собой; `chain=None`
        — строка без цепочки."""
        if chain is _DEFAULT_CHAIN:
            chain = self.whole_chain
        self._n += 1
        title = title or f"Работа {self._n}"
        cp = self.f.CatalogPositionFactory.create(unit_id=self.unit_id, standard_job_title=title)
        item = self.f.PositionItemFactory.create(
            proposal=proposal,
            is_chapter=False,
            job_title_in_proposal=title,
            catalog_position_id=cp.id,
            unit_id=self.unit_id,
            unit_cost_total=unit_cost,
            total_cost_total=total,
            suggested_quantity=suggested,
            quantity=quantity,
            chapter_item_id=chapter.id if chapter is not None else None,
            item_number_in_proposal=number,
            section_chain_id=None if chain is None else chain.id,
        )
        context_id = route_position(self.db, position_item_id=item.id).context_id
        if family is not None:
            assign_family(self.db, context_id=context_id, family_id=family.id, actor_id=self.admin.id)
        values = {}
        if variant is not None:
            values.update(work_variant_id=variant.id, variant_at=NOW, variant_paths_hash="h")
        if kind is not None:
            values["semantic_kind"] = kind
        if archived_context:
            values["archived_at"] = NOW
        if values:
            self.db.execute(sa.update(CatalogContext).where(CatalogContext.id == context_id).values(**values))
        self.db.flush()
        item.context_id = context_id
        return item

    def chapter(self, proposal, category_id, *, title="Раздел"):
        self._n += 1
        return self.f.PositionItemFactory.create(
            proposal=proposal,
            is_chapter=True,
            job_title_in_proposal=f"{title} {self._n}",
            unit_cost_total=None,
            total_cost_total=None,
            quantity=None,
            suggested_quantity=None,
            work_category_id=category_id,
            category_source="manual" if category_id is not None else None,
        )


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@contextmanager
def count_statements(db):
    """Число SQL-операторов сессии внутри блока (`before_cursor_execute`); точки
    сохранения тестовой обёртки не считаются: это не чтение данных."""
    box = [0]

    def _count(_conn, _cursor, statement, *_args, **_kwargs):
        if not statement.startswith(("SAVEPOINT", "RELEASE SAVEPOINT", "ROLLBACK TO SAVEPOINT")):
            box[0] += 1

    engine = db.get_bind()
    sa.event.listen(engine, "before_cursor_execute", _count)
    try:
        yield box
    finally:
        sa.event.remove(engine, "before_cursor_execute", _count)


def _simple_variant(world, family, schema, *, text="50 мм"):
    """Схема с одним главным параметром и вариантом по тексту значения."""
    param = world.param(schema, 1, "Толщина")
    return param, world.variant(family, schema, {1: world.value(param, text)})


# ---------------------------------------------------------------------------
#  История
# ---------------------------------------------------------------------------


def _history_of(db, contract):
    contracts, lines = load_history(db, exclude_object_id=-1)
    return (
        [c for c in contracts if c.contract_id == contract.id],
        [ln for ln in lines if ln.contract_id == contract.id],
    )


class TestHistoryComposition:
    def test_contract_header_carries_the_contract_class_object_area_and_year(self, world, db_session):
        rate_class = world.f.RateClassFactory.create(title="Класс Х")
        # площадь объекта — полная (надземная + подземная), а не одно слагаемое
        obj = world.f.ObjectFactory.create(area_aboveground_sp=D("2000"), area_underground_sp=D("500"))
        contract = world.contract(object_=obj, year=2024, rate_class=rate_class)
        estimate, _ = world.estimate(contract)
        estimate.data_prepared_on_date = dt.date(2024, 3, 15)
        db_session.flush()

        contracts, _ = _history_of(db_session, contract)

        assert contracts == [
            HistoryContract(
                contract_id=contract.id,
                estimate_id=estimate.id,
                number=contract.contract_number,
                object_title=contract.object.title,
                year=2024,
                rate_class_id=rate_class.id,
                rate_class_title="Класс Х",
                contractor_id=contract.contractor_id,
                contractor_title=contract.contractor.title,
                area=D("2500"),
                period=YearMonth(2024, 3),
                object_id=obj.id,
            )
        ]

    @pytest.mark.parametrize(
        ("amendment_no", "prepared", "expected"),
        [
            pytest.param(None, dt.date(2025, 3, 20), YearMonth(2025, 3), id="base_prepared_date"),
            pytest.param(None, None, YearMonth(2025, 6), id="base_falls_back_to_signed_date"),
            pytest.param(1, dt.date(2025, 9, 2), YearMonth(2025, 9), id="amendment_prepared_date"),
            pytest.param(1, None, None, id="amendment_without_date_has_no_period"),
        ],
    )
    def test_contract_period_is_the_price_period_of_its_latest_estimate(
        self, world, db_session, amendment_no, prepared, expected
    ):
        """Период договора — по последней смете без ряда ИПЦ: у ДС дата договора не подставляется."""
        contract = world.contract(year=2025)
        if amendment_no is not None:
            base, _ = world.estimate(contract)
            base.data_prepared_on_date = dt.date(2025, 1, 10)
        estimate, _ = world.estimate(contract, amendment_no=amendment_no)
        estimate.data_prepared_on_date = prepared
        db_session.flush()

        contracts, _ = _history_of(db_session, contract)

        assert [c.period for c in contracts] == [expected]

    def test_object_without_area_gives_none(self, world, db_session):
        contract = world.contract(area=None)
        world.estimate(contract)
        db_session.flush()

        contracts, _ = _history_of(db_session, contract)

        assert [c.area for c in contracts] == [None]

    def test_contract_class_is_the_current_object_class(self, world, db_session):
        """«Класс — свойство объекта»: класс `HistoryContract` — текущий класс объекта договора."""
        before = world.f.RateClassFactory.create(title="Класс до смены")
        after = world.f.RateClassFactory.create(title="Класс после смены")
        obj = world.f.ObjectFactory.create(rate_class_id=before.id)
        contract = world.contract(object_=obj)
        world.estimate(contract)
        db_session.flush()
        obj.rate_class_id = after.id
        db_session.flush()

        contracts, _ = _history_of(db_session, contract)

        assert [(c.rate_class_id, c.rate_class_title) for c in contracts] == [(after.id, "Класс после смены")]

    def test_only_the_latest_estimate_of_a_contract_is_read(self, world, db_session):
        """Допсоглашение: строки исходной сметы в ставку не входят."""
        contract = world.contract()
        _, original_proposal = world.estimate(contract, amendment_no=None)
        amended, amended_proposal = world.estimate(contract, amendment_no=1)
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        world.line(original_proposal, family=family, variant=variant, unit_cost=D("111"))
        world.line(amended_proposal, family=family, variant=variant, unit_cost=D("222"))
        db_session.flush()

        contracts, lines = _history_of(db_session, contract)

        assert [c.estimate_id for c in contracts] == [amended.id]
        assert [ln.unit_price for ln in lines] == [D("222")]

    def test_the_higher_amendment_wins_over_a_lower_one(self, world, db_session):
        contract = world.contract()
        world.estimate(contract, amendment_no=1)
        top, _ = world.estimate(contract, amendment_no=2)
        db_session.flush()

        contracts, _ = _history_of(db_session, contract)

        assert [c.estimate_id for c in contracts] == [top.id]

    def test_a_new_amendment_between_the_two_reads_does_not_mix_versions(self, world, db_session):
        """Договор и его строки читаются двумя запросами: допсоглашение, вставшее между
        ними, не должно дать строки новой сметы под метаданными старой. Допсоглашение
        «появляется» между запросами сменой номера — на том же соединении, в момент
        второго запроса (до его исполнения)."""
        contract = world.contract()
        current, current_proposal = world.estimate(contract, amendment_no=2, vat_rate=D("0"))
        coming, coming_proposal = world.estimate(contract, amendment_no=1, vat_rate=D("20"))
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        world.line(current_proposal, family=family, variant=variant, unit_cost=D("111"))
        world.line(coming_proposal, family=family, variant=variant, unit_cost=D("222"))
        db_session.flush()
        appeared = [False]

        def _amend(conn, _cursor, statement, _params, _context, _executemany):
            if appeared[0] or "position_items" not in statement:
                return
            appeared[0] = True
            conn.exec_driver_sql("UPDATE estimates SET amendment_no = 3 WHERE id = %s", (coming.id,))

        engine = db_session.get_bind()
        sa.event.listen(engine, "before_cursor_execute", _amend)
        try:
            contracts, lines = _history_of(db_session, contract)
        finally:
            sa.event.remove(engine, "before_cursor_execute", _amend)

        assert appeared[0]
        assert [c.estimate_id for c in contracts] == [current.id]
        assert [(ln.unit_price, ln.vat_base) for ln in lines] == [(D("111"), D("0"))]

    def test_offer_estimate_without_a_contract_is_not_history(self, world, db_session):
        estimate, proposal = world.offer_estimate()
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        contracts, lines = load_history(db_session, exclude_object_id=-1)

        assert estimate.id not in {c.estimate_id for c in contracts}
        assert lines == []

    def test_contract_of_the_tender_object_is_excluded_and_a_neighbour_is_not(self, world, db_session):
        own = world.contract()
        other = world.contract()
        world.estimate(own)
        world.estimate(other)
        db_session.flush()

        contracts, _ = load_history(db_session, exclude_object_id=own.object_id)

        ids = {c.contract_id for c in contracts}
        assert own.id not in ids
        assert other.id in ids

    def test_lines_of_the_tender_object_contract_are_excluded_too(self, world, db_session):
        own = world.contract()
        _, proposal = world.estimate(own)
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        _, lines = load_history(db_session, exclude_object_id=own.object_id)
        _, lines_other_object = load_history(db_session, exclude_object_id=-1)

        assert lines == []
        assert len(lines_other_object) == 1

    def test_without_an_excluded_object_every_contract_and_its_lines_are_loaded(self, world, db_session):
        first, second = world.contract(), world.contract()
        _, proposal_first = world.estimate(first)
        _, proposal_second = world.estimate(second)
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        world.line(proposal_first, family=family, variant=variant)
        world.line(proposal_second, family=family, variant=variant)
        db_session.flush()

        contracts, lines = load_history(db_session, exclude_object_id=None)
        contracts_excl, lines_excl = load_history(db_session, exclude_object_id=first.object_id)

        assert {first.id, second.id} <= {c.contract_id for c in contracts}
        assert len(lines) == 2
        assert first.id not in {c.contract_id for c in contracts_excl}
        assert len(lines_excl) == 1

    def test_signing_date_does_not_limit_the_history(self, world, db_session):
        future = world.contract(year=2090)
        world.estimate(future)
        db_session.flush()

        contracts, _ = _history_of(db_session, future)

        assert [c.year for c in contracts] == [2090]


class TestHistoryWorkType:
    """Вид работ и объект договора в истории (спека «Цены работ» §4.2)."""

    def test_contract_carries_object_and_work_type(self, world, db_session):
        work_type = world.f.WorkTypeFactory.create(title="Фасады")
        contract = world.contract()
        contract.work_type_id = work_type.id
        world.estimate(contract)
        db_session.flush()

        (loaded,), _ = _history_of(db_session, contract)

        assert loaded.object_id == contract.object_id
        assert loaded.work_type_id == work_type.id
        assert loaded.work_type_title == "Фасады"

    def test_contract_without_work_type_has_both_fields_none(self, world, db_session):
        contract = world.contract()
        assert contract.work_type_id is None
        world.estimate(contract)
        db_session.flush()

        (loaded,), _ = _history_of(db_session, contract)

        assert loaded.object_id == contract.object_id
        assert (loaded.work_type_id, loaded.work_type_title) == (None, None)

    def test_contract_without_work_type_is_not_dropped_by_the_join(self, world, db_session):
        typed = world.contract()
        typed.work_type_id = world.f.WorkTypeFactory.create().id
        plain = world.contract()
        world.estimate(typed)
        world.estimate(plain)
        db_session.flush()

        contracts, _ = load_history(db_session, exclude_object_id=-1)

        ids = [c.contract_id for c in contracts if c.contract_id in (typed.id, plain.id)]
        assert ids == sorted([typed.id, plain.id])


class TestHistoryLineMembership:
    def _contract_with_family(self, world, db_session):
        contract = world.contract()
        _, proposal = world.estimate(contract)
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        return contract, proposal, family, variant

    def test_line_with_a_variant_in_a_live_context_goes_in(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert [ln.key.variant_id for ln in lines] == [variant.id]
        assert [ln.key.family_id for ln in lines] == [family.id]

    def test_line_whose_context_has_no_variant_stays_out(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=None)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert lines == []

    def test_line_of_an_archived_context_stays_out(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, archived_context=True)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert lines == []

    def test_line_without_membership_stays_out(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.f.PositionItemFactory.create(proposal=proposal, is_chapter=False)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert lines == []

    def test_chapter_rows_never_enter(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        chapter = world.chapter(proposal, None)
        # раздел с пригодными ценой, суммой и весом: отсечь его может только
        # признак раздела, а не предикаты цены и веса
        chapter.unit_cost_total = D("100")
        chapter.total_cost_total = D("1000")
        chapter.suggested_quantity = D("10")
        # раздел с членством в контексте, несущем вариант, — всё равно не строка
        item = world.line(proposal, family=family, variant=variant)
        member = db_session.get(ContextMember, item.id)
        db_session.add(
            ContextMember(
                position_item_id=chapter.id,
                context_id=member.context_id,
                bucket_id=member.bucket_id,
                membership_state="CURRENT",
                routed_by="default",
            )
        )
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert len(lines) == 1, "в истории только обычная строка, не раздел"

    @pytest.mark.parametrize(("name", "value", "expected"), TRUTH_TABLE)
    def test_work_line_price_passes_the_predicate_in_sql(self, world, db_session, name, value, expected):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, unit_cost=value)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert (len(lines) == 1) is expected, name

    @pytest.mark.parametrize(("name", "value", "expected"), TRUTH_TABLE)
    def test_work_line_weight_passes_the_predicate_in_sql(self, world, db_session, name, value, expected):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, suggested=value, quantity=None)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert (len(lines) == 1) is expected, name

    def test_empty_suggested_quantity_falls_back_to_the_customer_quantity(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, suggested=None, quantity=D("3"))
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert [ln.weight for ln in lines] == [D("3")]

    def test_suggested_quantity_wins_over_the_customer_quantity(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, suggested=D("5"), quantity=D("3"))
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert [ln.weight for ln in lines] == [D("5")]

    @pytest.mark.parametrize(("name", "value", "expected"), TRUTH_TABLE)
    def test_system_line_is_judged_by_its_total_only(self, world, db_session, name, value, expected):
        """У системы предикат на сумме строки; цена и вес ей не нужны."""
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(
            proposal,
            family=family,
            variant=variant,
            kind="SYSTEM",
            unit_cost=None,
            suggested=None,
            quantity=None,
            total=value,
        )
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert (len(lines) == 1) is expected, name

    def test_work_line_is_not_judged_by_its_total(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, total=None)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert len(lines) == 1

    @pytest.mark.parametrize(("kind", "is_system"), [("SYSTEM", True), ("WORK", False), ("UNKNOWN", False)])
    def test_only_the_system_kind_marks_a_system_line(self, world, db_session, kind, is_system):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(proposal, family=family, variant=variant, kind=kind)
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert [ln.is_system for ln in lines] == [is_system]

    def test_line_carries_the_gross_numbers_of_the_row(self, world, db_session):
        contract, proposal, family, variant = self._contract_with_family(world, db_session)
        world.line(
            proposal,
            family=family,
            variant=variant,
            unit_cost=D("12.5"),
            total=D("125"),
            suggested=D("10"),
        )
        db_session.flush()

        _, lines = _history_of(db_session, contract)

        assert [(ln.unit_price, ln.total, ln.weight) for ln in lines] == [(D("12.5"), D("125"), D("10"))]


class TestHistoryVatBase:
    def _setup(self, world, *, override, vat_rate):
        contract = world.contract()
        _, proposal = world.estimate(contract, override=override, vat_rate=vat_rate)
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        world.line(proposal, family=family, variant=variant)
        world.db.flush()
        return contract

    def test_override_wins_over_the_proposal_rate(self, world, db_session):
        contract = self._setup(world, override=D("12"), vat_rate=D("20"))

        _, lines = _history_of(db_session, contract)

        assert [ln.vat_base for ln in lines] == [D("12")]

    def test_zero_override_is_a_base_not_an_absence(self, world, db_session):
        contract = self._setup(world, override=D("0"), vat_rate=D("20"))

        _, lines = _history_of(db_session, contract)

        assert [ln.vat_base for ln in lines] == [D("0")]

    def test_without_override_the_proposal_rate_is_the_base(self, world, db_session):
        contract = self._setup(world, override=None, vat_rate=D("22"))

        _, lines = _history_of(db_session, contract)

        assert [ln.vat_base for ln in lines] == [D("22")]

    def test_unknown_base_keeps_the_line_with_none(self, world, db_session):
        contract = self._setup(world, override=None, vat_rate=None)

        _, lines = _history_of(db_session, contract)

        assert [ln.vat_base for ln in lines] == [None]


class TestLineKeyFirstMain:
    def _two_mains(self, world):
        family, schema = world.family()
        first = world.param(schema, 1, "Толщина")
        second = world.param(schema, 2, "Материал")
        return family, schema, first, second

    def _first_main(self, world, db_session, variant, family):
        contract = world.contract()
        _, proposal = world.estimate(contract)
        world.line(proposal, family=family, variant=variant)
        db_session.flush()
        _, lines = _history_of(db_session, contract)
        assert len(lines) == 1
        return lines[0].key

    def test_first_main_is_the_value_of_the_lowest_ordinal_main_parameter(self, world, db_session):
        family, schema, first, second = self._two_mains(world)
        thick = world.value(first, "50 мм")
        variant = world.variant(family, schema, {1: thick, 2: world.value(second, "бетон")})

        key = self._first_main(world, db_session, variant, family)

        assert key == LineKey(family.id, variant.id, (first.id, thick))

    def test_unspecified_first_value_is_a_pair_with_none(self, world, db_session):
        family, schema, first, second = self._two_mains(world)
        variant = world.variant(family, schema, {1: None, 2: world.value(second, "бетон")})

        key = self._first_main(world, db_session, variant, family)

        assert key.first_main == (first.id, None)

    def test_a_single_main_parameter_gives_no_first_main(self, world, db_session):
        family, schema = world.family()
        only = world.param(schema, 1, "Толщина")
        variant = world.variant(family, schema, {1: world.value(only, "50 мм")})

        key = self._first_main(world, db_session, variant, family)

        assert key.first_main is None

    def test_secondary_and_archived_parameters_do_not_count_as_main(self, world, db_session):
        family, schema = world.family()
        main = world.param(schema, 1, "Толщина")
        world.param(schema, 2, "Цвет", role="secondary")
        world.param(schema, 3, "Марка", archived=True)
        variant = world.variant(family, schema, {1: world.value(main, "50 мм")})

        key = self._first_main(world, db_session, variant, family)

        assert key.first_main is None

    def test_the_lowest_ordinal_wins_over_the_creation_order(self, world, db_session):
        family, schema = world.family()
        late = world.param(schema, 7, "Материал")
        early = world.param(schema, 3, "Толщина")
        world.param(schema, 1, "Старый", archived=True)
        early_value = world.value(early, "50 мм")
        variant = world.variant(family, schema, {3: early_value, 7: world.value(late, "бетон")})

        key = self._first_main(world, db_session, variant, family)

        assert key.first_main == (early.id, early_value)

    def test_variant_on_a_superseded_schema_has_no_first_main(self, world, db_session):
        family, schema, first, second = self._two_mains(world)
        variant = world.variant(family, schema, {1: world.value(first, "50 мм"), 2: world.value(second, "бетон")})
        world.supersede(family, schema)

        key = self._first_main(world, db_session, variant, family)

        assert key == LineKey(family.id, variant.id, None)

    def test_the_same_variant_has_a_first_main_while_its_schema_is_current(self, world, db_session):
        """Парный вход к замещённой версии: тот же вариант на действующей версии."""
        family, schema, first, second = self._two_mains(world)
        variant = world.variant(family, schema, {1: world.value(first, "50 мм"), 2: world.value(second, "бетон")})

        key = self._first_main(world, db_session, variant, family)

        assert key.first_main is not None

    def test_a_building_next_version_does_not_displace_the_frozen_one(self, world, db_session):
        """Действующая версия — `frozen`, а не самая новая: пересборка схемы
        (`building`, версия выше) не отнимает уровень `p` у вариантов текущей."""
        family, schema, first, second = self._two_mains(world)
        thick = world.value(first, "50 мм")
        variant = world.variant(family, schema, {1: thick, 2: world.value(second, "бетон")})
        db_session.add(
            FamilyParameterSchema(family_id=family.id, version=schema.version + 1, status="building", origin="model")
        )
        db_session.flush()

        key = self._first_main(world, db_session, variant, family)

        assert key == LineKey(family.id, variant.id, (first.id, thick))


# ---------------------------------------------------------------------------
#  Строки КП с семантикой
# ---------------------------------------------------------------------------


def _categories(db):
    """Свои статьи: корень R, его потомок C и внук G; отдельный корень R2.
    Коды и порядок взяты выше всего, что уже есть в справочнике."""
    top = db.execute(sa.select(sa.func.max(WorkCategory.sort_order))).scalar_one() or 0
    made = {}
    for offset, (name, code, parent) in enumerate(
        (("R", "8801", None), ("C", "8801.1", "R"), ("G", "8801.1.1", "C"), ("R2", "8802", None)),
        start=1,
    ):
        row = WorkCategory(
            code=code,
            title=f"Статья {name}",
            parent_id=made[parent].id if parent else None,
            sort_order=top + offset,
        )
        db.add(row)
        db.flush()
        made[name] = row
    return made


def _kp(db, estimate):
    return load_kp_lines(db, [estimate.id])[estimate.id]


def _kp_scene(world, *, vat_rate=D("20"), family_title="Семья А"):
    """Смета КП (договор здесь только носитель сметы) и семья со схемой из
    двух главных параметров."""
    contract = world.contract()
    estimate, proposal = world.estimate(contract, vat_rate=vat_rate)
    family, schema = world.family(family_title)
    first = world.param(schema, 1, "Толщина")
    second = world.param(schema, 2, "Материал")
    return estimate, proposal, family, schema, first, second


class TestKpLines:
    def test_every_row_comes_back_even_with_an_unfit_price(self, world, db_session):
        """Предикаты пригодности ядру: загрузчик строки КП не отбрасывает."""
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal, unit_cost=D("NaN"), total=D("NaN"))
        world.line(proposal, unit_cost=None, total=None, suggested=None, quantity=None)
        world.line(proposal, unit_cost=D("0"), total=D("0"), suggested=D("0"))
        db_session.flush()

        rows = _kp(db_session, estimate)

        assert len(rows) == 3

    def test_chapter_rows_are_not_lines(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.chapter(proposal, None)
        world.line(proposal)
        db_session.flush()

        assert len(_kp(db_session, estimate)) == 1

    def test_estimates_without_lines_still_get_a_key(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        empty, _ = world.estimate(world.contract())
        world.line(proposal)
        db_session.flush()

        result = load_kp_lines(db_session, [estimate.id, empty.id])

        assert len(result[estimate.id]) == 1
        assert result[empty.id] == []

    def test_no_estimates_means_no_lines(self, db_session):
        assert load_kp_lines(db_session, []) == {}

    def test_lines_are_grouped_by_their_own_estimate(self, world, db_session):
        first, first_proposal, *_ = _kp_scene(world)
        second, second_proposal, *_ = _kp_scene(world, family_title="Семья Б")
        a = world.line(first_proposal)
        b = world.line(second_proposal)
        db_session.flush()

        result = load_kp_lines(db_session, [first.id, second.id])

        assert [r.line.position_item_id for r in result[first.id]] == [a.id]
        assert [r.line.position_item_id for r in result[second.id]] == [b.id]

    def test_row_carries_title_unit_quantity_and_gross_numbers(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        item = world.line(
            proposal,
            title="Устройство Х",
            unit_cost=D("12.5"),
            total=D("125"),
            suggested=D("10"),
            quantity=D("8"),
            number="3.2",
        )
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.title == "Устройство Х"
        assert row.unit == db_session.get(UnitOfMeasure, world.unit_id).symbol
        # объём строки — вес сравнения, а не заглушка файла
        assert row.quantity == D("10")
        assert row.section_ref == "3.2"
        assert (row.line.position_item_id, row.line.unit_price, row.line.total) == (
            item.id,
            D("12.5"),
            D("125"),
        )
        assert row.line.weight == D("10")

    def test_quantity_is_the_comparison_weight_not_the_file_placeholder(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal, suggested=D("2600"), quantity=D("1"))
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.quantity == D("2600")
        assert row.line.weight == D("2600")

    def test_quantity_without_a_suggested_quantity_is_the_customer_quantity(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal, suggested=None, quantity=D("3"))
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.quantity == D("3")

    def test_quantity_is_none_when_neither_quantity_is_known(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal, suggested=None, quantity=None)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.quantity is None

    def test_weight_falls_back_to_the_quantity(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal, suggested=None, quantity=D("3"))
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.line.weight == D("3")

    def test_row_without_a_unit_has_none(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        item = world.line(proposal)
        item.unit_id = None
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.unit is None

    def test_section_ref_falls_back_to_the_position_key(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        item = world.line(proposal, number=None)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.section_ref == item.position_key_in_proposal


class TestKpSemantics:
    def test_row_without_membership_has_no_key_label_family_or_flags(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.f.PositionItemFactory.create(proposal=proposal, is_chapter=False)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.line.key is None
        assert row.variant_label is None
        assert row.family_title is None
        assert row.params == ()
        assert row.line.is_system is False
        assert (row.line.in_progress, row.line.waiting_admin) == (False, False)

    def test_family_without_a_variant_names_the_family_but_has_no_key(self, world, db_session):
        estimate, proposal, family, *_ = _kp_scene(world)
        world.line(proposal, family=family, variant=None)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.family_title == "Семья А"
        assert row.line.key is None
        assert row.variant_label is None

    def test_row_with_a_variant_has_key_family_and_label(self, world, db_session):
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        thick = world.value(first, "50 мм")
        variant = world.variant(family, schema, {1: thick, 2: world.value(second, "бетон")})
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.line.key == LineKey(family.id, variant.id, (first.id, thick))
        assert row.family_title == "Семья А"
        assert row.variant_label == "Семья А · 50 мм · бетон"

    def test_unspecified_value_reads_as_not_specified(self, world, db_session):
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        variant = world.variant(family, schema, {1: None, 2: world.value(second, "бетон")})
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.variant_label == "Семья А · не уточнено · бетон"
        assert row.line.key.first_main == (first.id, None)

    def test_label_lists_only_active_main_parameters_in_ordinal_order(self, world, db_session):
        family, schema = world.family()
        late = world.param(schema, 5, "Материал")
        early = world.param(schema, 2, "Толщина")
        world.param(schema, 3, "Цвет", role="secondary")
        world.param(schema, 4, "Марка", archived=True)
        variant = world.variant(family, schema, {2: world.value(early, "50 мм"), 5: world.value(late, "бетон")})
        estimate, proposal = world.estimate(world.contract())
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.variant_label == "Семья А · 50 мм · бетон"

    def test_variant_on_a_superseded_schema_has_its_own_label_and_no_first_main(self, world, db_session):
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        variant = world.variant(family, schema, {1: world.value(first, "50 мм"), 2: world.value(second, "бетон")})
        world.supersede(family, schema)
        world.line(proposal, family=family, variant=variant)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.variant_label == "Семья А · 50 мм · бетон"
        assert row.line.key == LineKey(family.id, variant.id, None)

    @pytest.mark.parametrize(("kind", "is_system"), [("SYSTEM", True), ("WORK", False), ("UNKNOWN", False)])
    def test_only_the_system_kind_marks_a_system_row(self, world, db_session, kind, is_system):
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        variant = world.variant(family, schema, {1: world.value(first, "50 мм"), 2: world.value(second, "бетон")})
        world.line(proposal, family=family, variant=variant, kind=kind)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.line.is_system is is_system

    def test_archived_context_still_gives_the_key_of_its_variant(self, world, db_session):
        """У строки КП архивный контекст не отсекается (в отличие от истории):
        «без варианта» — только нет членства или нет варианта у контекста."""
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        thick = world.value(first, "50 мм")
        variant = world.variant(family, schema, {1: thick, 2: world.value(second, "бетон")})
        world.line(proposal, family=family, variant=variant, archived_context=True)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.line.key == LineKey(family.id, variant.id, (first.id, thick))
        assert row.variant_label == "Семья А · 50 мм · бетон"

    def test_system_flag_is_read_even_without_a_variant(self, world, db_session):
        estimate, proposal, family, *_ = _kp_scene(world)
        world.line(proposal, family=family, kind="SYSTEM")
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.line.is_system is True
        assert row.line.key is None

    def test_secondary_parameters_come_from_the_context_in_ordinal_order(self, world, db_session):
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        variant = world.variant(family, schema, {1: world.value(first, "50 мм"), 2: world.value(second, "бетон")})
        color = world.param(schema, 4, "Цвет", role="secondary")
        mark = world.param(schema, 3, "Марка", role="secondary")
        archived = world.param(schema, 6, "Старое", role="secondary", archived=True)
        item = world.line(proposal, family=family, variant=variant)
        for parameter, text in ((color, "серый"), (mark, "М300"), (archived, "x")):
            db_session.add(
                ContextParameterValue(
                    context_id=item.context_id,
                    schema_id=schema.id,
                    parameter_id=parameter.id,
                    value_id=world.value(parameter, text),
                    source="manual",
                )
            )
        # главный параметр в строках контекста во вторичные не попадает
        db_session.add(
            ContextParameterValue(
                context_id=item.context_id,
                schema_id=schema.id,
                parameter_id=first.id,
                value_id=world.value(first, "50 мм"),
                source="manual",
            )
        )
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        secondary = [(p.name, p.value) for p in row.params if p.role == "secondary"]
        assert secondary == [("Марка", "М300"), ("Цвет", "серый")]

    def test_secondary_value_not_specified_and_off_list_text(self, world, db_session):
        estimate, proposal, family, schema, first, second = _kp_scene(world)
        unspecified = world.param(schema, 3, "Марка", role="secondary")
        off_list = world.param(schema, 4, "Цвет", role="secondary")
        variant = world.variant(family, schema, {1: world.value(first, "50 мм"), 2: world.value(second, "бетон")})
        item = world.line(proposal, family=family, variant=variant)
        db_session.add_all(
            [
                ContextParameterValue(
                    context_id=item.context_id,
                    schema_id=schema.id,
                    parameter_id=unspecified.id,
                    value_id=None,
                    source="none",
                ),
                ContextParameterValue(
                    context_id=item.context_id,
                    schema_id=schema.id,
                    parameter_id=off_list.id,
                    value_id=None,
                    source="off_list",
                    off_list_text="зелёный",
                ),
            ]
        )
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        secondary = [(p.name, p.value, p.off_list, p.source) for p in row.params if p.role == "secondary"]
        assert secondary == [("Марка", None, None, "none"), ("Цвет", None, "зелёный", "off_list")]


class TestKpArticleRoot:
    def test_article_root_climbs_from_the_chapter_category_to_the_root(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        cats = _categories(db_session)
        deep = world.chapter(proposal, cats["G"].id)
        world.line(proposal, chapter=deep)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.article_root_id == cats["R"].id

    def test_a_root_category_is_its_own_root(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        cats = _categories(db_session)
        world.line(proposal, chapter=world.chapter(proposal, cats["R2"].id))
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.article_root_id == cats["R2"].id

    def test_row_without_a_chapter_has_no_article(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.article_root_id is None

    def test_chapter_without_a_category_gives_no_article(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        world.line(proposal, chapter=world.chapter(proposal, None))
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.article_root_id is None

    def test_article_comes_from_the_nearest_chapter_only(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        cats = _categories(db_session)
        outer = world.chapter(proposal, cats["R2"].id)
        inner = world.chapter(proposal, None)
        inner.chapter_item_id = outer.id
        db_session.flush()
        world.line(proposal, chapter=inner)
        db_session.flush()

        (row,) = _kp(db_session, estimate)

        assert row.article_root_id is None


class TestKpCatalogSignal:
    def test_flags_come_from_the_catalog_signal(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        idle = world.f.PositionItemFactory.create(proposal=proposal, is_chapter=False)
        busy = world.line(proposal)
        stuck = world.line(proposal)
        from tests.integration.test_our_price_signal import _job

        _job(db_session, "family_suggestion", "pending", context_id=busy.context_id)
        _job(db_session, "family_suggestion", "error", context_id=stuck.context_id)
        db_session.flush()

        rows = {r.line.position_item_id: r.line for r in _kp(db_session, estimate)}

        assert (rows[idle.id].in_progress, rows[idle.id].waiting_admin) == (False, False)
        assert (rows[busy.id].in_progress, rows[busy.id].waiting_admin) == (True, False)
        assert (rows[stuck.id].in_progress, rows[stuck.id].waiting_admin) == (False, True)


# ---------------------------------------------------------------------------
#  Базы НДС, суммы статей, дерево статей
# ---------------------------------------------------------------------------


def _estimate_with(world, rates, *, override=None):
    from tests.factories import estimate_with_proposals

    estimate = estimate_with_proposals(rates)
    estimate.vat_rate_base_override = override
    world.db.flush()
    return estimate


class TestKpVatBases:
    @pytest.mark.parametrize(
        ("name", "rates", "override", "expected"),
        [
            ("одна ставка", [D("20")], None, D("20")),
            ("две лота одной ставки", [D("22"), D("22")], None, D("22")),
            ("нулевая ставка — база", [D("0"), D("0")], None, D("0")),
            ("разногласие ставок", [D("20"), D("22")], None, None),
            ("часть ставок неизвестна", [D("20"), None], None, None),
            ("ставка неизвестна", [None], None, None),
            ("override поверх единой ставки", [D("20")], D("12"), D("12")),
            ("override поверх разногласия", [D("20"), D("22")], D("12"), D("12")),
            ("нулевой override — база", [D("20")], D("0"), D("0")),
            ("override поверх неизвестной ставки", [None], D("10"), D("10")),
        ],
    )
    def test_base_follows_override_then_unanimous_proposal_rates(
        self, world, db_session, name, rates, override, expected
    ):
        estimate = _estimate_with(world, rates, override=override)

        result = kp_vat_bases(db_session, [estimate.id])

        assert result == {estimate.id: expected}, name
        assert result == _rates_by_estimate(db_session, [estimate.id]), name

    def test_estimate_without_proposals_has_no_base(self, world, db_session):
        estimate = world.f.EstimateFactory.create()
        db_session.flush()

        assert kp_vat_bases(db_session, [estimate.id]) == {estimate.id: None}
        assert _rates_by_estimate(db_session, [estimate.id]) == {estimate.id: None}

    def test_many_estimates_agree_with_the_stage_summary_rule(self, world, db_session):
        estimates = [
            _estimate_with(world, [D("20")]),
            _estimate_with(world, [D("20"), D("22")]),
            _estimate_with(world, [D("20"), D("22")], override=D("5")),
            _estimate_with(world, [None]),
        ]
        ids = [e.id for e in estimates]

        assert kp_vat_bases(db_session, ids) == _rates_by_estimate(db_session, ids)
        assert kp_vat_bases(db_session, ids) == {
            ids[0]: D("20"),
            ids[1]: None,
            ids[2]: D("5"),
            ids[3]: None,
        }

    def test_no_estimates_means_no_bases(self, db_session):
        assert kp_vat_bases(db_session, []) == {}


class TestCategoryRows:
    def test_each_proposal_of_a_multi_lot_estimate_gives_its_own_row(self, world, db_session):
        """Накопление — дело ядра (`net_by_root`): загрузчик отдаёт строки VIEW
        по одной на предложение, ничего не складывая."""
        cats = _categories(db_session)
        estimate, first_proposal = world.estimate(world.contract())
        second_lot = world.f.LotFactory.create(estimate=estimate)
        second_proposal = world.f.ProposalFactory.create(
            lot=second_lot, contractor=first_proposal.contractor, vat_rate=D("20")
        )
        for proposal, total in ((first_proposal, D("1000")), (second_proposal, D("500"))):
            chapter = world.chapter(proposal, cats["C"].id)
            world.line(proposal, chapter=chapter, total=total)
        db_session.flush()

        rows = category_rows(db_session, [estimate.id])

        assert sorted((r.work_category_id, r.amount) for r in rows) == [
            (cats["C"].id, D("500")),
            (cats["C"].id, D("1000")),
        ]
        assert all(isinstance(r, CategoryRow) for r in rows)
        assert {r.estimate_id for r in rows} == {estimate.id}

    def test_negative_and_unallocated_amounts_come_through_unchanged(self, world, db_session):
        cats = _categories(db_session)
        estimate, proposal = world.estimate(world.contract())
        chapter = world.chapter(proposal, cats["R"].id)
        world.line(proposal, chapter=chapter, total=D("100"))
        world.line(proposal, chapter=chapter, total=D("-20"))
        world.line(proposal, total=D("7"))
        db_session.flush()

        rows = category_rows(db_session, [estimate.id])

        assert sorted(((r.work_category_id is None), r.amount) for r in rows) == [(False, D("80")), (True, D("7"))]

    def test_vat_base_is_the_override_else_the_proposal_rate(self, world, db_session):
        cats = _categories(db_session)
        plain, plain_proposal = world.estimate(world.contract(), vat_rate=D("22"))
        forced, forced_proposal = world.estimate(world.contract(), override=D("12"), vat_rate=D("22"))
        unknown, unknown_proposal = world.estimate(world.contract(), vat_rate=None)
        for proposal in (plain_proposal, forced_proposal, unknown_proposal):
            world.line(proposal, chapter=world.chapter(proposal, cats["R"].id))
        db_session.flush()

        rows = category_rows(db_session, [plain.id, forced.id, unknown.id])

        assert {r.estimate_id: r.vat_base for r in rows} == {
            plain.id: D("22"),
            forced.id: D("12"),
            unknown.id: None,
        }

    def test_only_the_asked_estimates_are_read(self, world, db_session):
        cats = _categories(db_session)
        asked, asked_proposal = world.estimate(world.contract())
        other, other_proposal = world.estimate(world.contract())
        for proposal in (asked_proposal, other_proposal):
            world.line(proposal, chapter=world.chapter(proposal, cats["R"].id))
        db_session.flush()

        rows = category_rows(db_session, [asked.id])

        assert {r.estimate_id for r in rows} == {asked.id}

    def test_no_estimates_means_no_rows(self, db_session):
        assert category_rows(db_session, []) == []


class TestCategoryRoots:
    def test_every_category_maps_to_its_root_and_a_root_to_itself(self, db_session):
        cats = _categories(db_session)

        root_of, _ = category_roots(db_session)

        assert root_of[cats["G"].id] == cats["R"].id
        assert root_of[cats["C"].id] == cats["R"].id
        assert root_of[cats["R"].id] == cats["R"].id
        assert root_of[cats["R2"].id] == cats["R2"].id

    def test_meta_describes_roots_only(self, db_session):
        cats = _categories(db_session)

        root_of, meta = category_roots(db_session)

        assert set(meta) == set(root_of.values())
        assert cats["C"].id not in meta
        assert meta[cats["R"].id] == ArticleMeta(
            id=cats["R"].id, code="8801", title="Статья R", sort_order=cats["R"].sort_order
        )

    def test_roots_order_by_their_sort_order(self, db_session):
        cats = _categories(db_session)

        _, meta = category_roots(db_session)

        assert meta[cats["R"].id].sort_order < meta[cats["R2"].id].sort_order

    def test_map_covers_the_whole_seeded_tree(self, db_session):
        root_of, meta = category_roots(db_session)
        parents = dict(db_session.execute(sa.select(WorkCategory.id, WorkCategory.parent_id)).all())

        assert set(root_of) == set(parents)
        assert all(parents[root] is None for root in meta)
        assert {root for root in meta} == {i for i, p in parents.items() if p is None}

    def test_a_cycle_in_the_tree_is_refused_instead_of_looping(self, db_session):
        """База запрещает только петлю на себя; цикл из двух статей обход обязан
        отвергнуть, а не крутиться без конца (обход — в потоке с таймаутом)."""
        top = db_session.execute(sa.select(sa.func.max(WorkCategory.sort_order))).scalar_one() or 0
        first = WorkCategory(code="8803", title="Статья цикла 1", parent_id=None, sort_order=top + 1)
        db_session.add(first)
        db_session.flush()
        second = WorkCategory(code="8803.1", title="Статья цикла 2", parent_id=first.id, sort_order=top + 2)
        db_session.add(second)
        db_session.flush()
        first.parent_id = second.id
        db_session.flush()
        outcome = {}

        def walk():
            try:
                category_roots(db_session)
            except ValueError as exc:
                outcome["refused"] = exc
            else:
                outcome["returned"] = True

        thread = threading.Thread(target=walk, daemon=True)
        thread.start()
        thread.join(timeout=30)

        assert not thread.is_alive(), "обход дерева статей зациклился"
        assert "refused" in outcome


# ---------------------------------------------------------------------------
#  Число операторов не растёт с числом строк
# ---------------------------------------------------------------------------


def _history_rows(world, family, schema, parameter, count, *, start):
    """`count` новых договоров с одной строкой на свой вариант, значением и
    второстепенным значением."""
    for index in range(start, start + count):
        contract = world.contract()
        _, proposal = world.estimate(contract)
        variant = world.variant(family, schema, {1: world.value(parameter, f"{index} мм")})
        world.line(proposal, family=family, variant=variant)
    world.db.flush()


class TestStatementCountDoesNotGrowWithRows:
    def test_load_history_runs_the_same_statements_for_2_and_20_lines(self, world, db_session):
        family, schema = world.family()
        parameter = world.param(schema, 1, "Толщина")
        _history_rows(world, family, schema, parameter, 2, start=0)
        with count_statements(db_session) as few:
            _, lines_few = load_history(db_session, exclude_object_id=-1)
        _history_rows(world, family, schema, parameter, 18, start=2)
        with count_statements(db_session) as many:
            _, lines_many = load_history(db_session, exclude_object_id=-1)

        assert (len(lines_few), len(lines_many)) == (2, 20)
        assert few[0] > 0
        assert many[0] == few[0]

    def _kp_rows(self, world, proposal, family, schema, parameter, secondary, chapter, count, start):
        for index in range(start, start + count):
            variant = world.variant(family, schema, {1: world.value(parameter, f"{index} мм")})
            item = world.line(proposal, family=family, variant=variant, chapter=chapter)
            db_session_add = world.db.add
            db_session_add(
                ContextParameterValue(
                    context_id=item.context_id,
                    schema_id=schema.id,
                    parameter_id=secondary.id,
                    value_id=world.value(secondary, f"цвет {index}"),
                    source="manual",
                )
            )
        world.db.flush()

    def test_load_kp_lines_runs_the_same_statements_for_2_and_20_lines(self, world, db_session):
        estimate, proposal = world.estimate(world.contract())
        family, schema = world.family()
        parameter = world.param(schema, 1, "Толщина")
        secondary = world.param(schema, 2, "Цвет", role="secondary")
        cats = _categories(db_session)
        chapter = world.chapter(proposal, cats["G"].id)
        self._kp_rows(world, proposal, family, schema, parameter, secondary, chapter, 2, 0)
        with count_statements(db_session) as few:
            rows_few = load_kp_lines(db_session, [estimate.id])[estimate.id]
        self._kp_rows(world, proposal, family, schema, parameter, secondary, chapter, 18, 2)
        with count_statements(db_session) as many:
            rows_many = load_kp_lines(db_session, [estimate.id])[estimate.id]

        assert (len(rows_few), len(rows_many)) == (2, 20)
        assert all(any(p.role == "secondary" for p in r.params) for r in rows_many)
        assert few[0] > 0
        assert many[0] == few[0]

    def test_kp_vat_bases_runs_the_same_statements_for_2_and_20_estimates(self, world, db_session):
        few_ids = [_estimate_with(world, [D("20")]).id for _ in range(2)]
        with count_statements(db_session) as few:
            kp_vat_bases(db_session, few_ids)
        many_ids = few_ids + [_estimate_with(world, [D("20"), D("22")]).id for _ in range(18)]
        with count_statements(db_session) as many:
            result = kp_vat_bases(db_session, many_ids)

        assert len(result) == 20
        assert few[0] > 0
        assert many[0] == few[0]

    def test_category_rows_runs_the_same_statements_for_2_and_20_estimates(self, world, db_session):
        cats = _categories(db_session)

        def estimates(count):
            made = []
            for _ in range(count):
                estimate, proposal = world.estimate(world.contract())
                world.line(proposal, chapter=world.chapter(proposal, cats["C"].id))
                made.append(estimate.id)
            db_session.flush()
            return made

        few_ids = estimates(2)
        with count_statements(db_session) as few:
            category_rows(db_session, few_ids)
        many_ids = few_ids + estimates(18)
        with count_statements(db_session) as many:
            rows = category_rows(db_session, many_ids)

        assert len(rows) == 20
        assert few[0] > 0
        assert many[0] == few[0]

    def test_load_kp_lines_runs_no_statements_without_estimates(self, db_session):
        with count_statements(db_session) as box:
            assert load_kp_lines(db_session, []) == {}

        assert box[0] == 0

    def test_category_rows_runs_no_statements_without_estimates(self, db_session):
        with count_statements(db_session) as box:
            assert category_rows(db_session, []) == []

        assert box[0] == 0

    def test_category_roots_is_one_statement(self, db_session):
        with count_statements(db_session) as once:
            category_roots(db_session)

        assert once[0] == 1


# ---------------------------------------------------------------------------
#  «Комплект или ставка»: признак проставляют загрузчики (спека строк-сумм §1 п. 4, §4 п. 4)
# ---------------------------------------------------------------------------


def _set_unit(db, item, code):
    """Единица каталожной позиции строки (для строки уже назначена семья: правило видит позицию)."""
    unit_id = None if code is None else _unit_id(db, code)
    db.execute(
        sa.update(CatalogPosition).where(CatalogPosition.id == item.catalog_position_id).values(unit_id=unit_id)
    )
    db.flush()


def _lump_world(world, db_session):
    """Договор-носитель пула: три ставки по 100 при весе 10 дают обычную ставку 100 ключа (семья, м²)."""
    contract = world.contract()
    estimate, proposal = world.estimate(contract, vat_rate=D("0"))
    family, schema = world.family()
    _, variant = _simple_variant(world, family, schema)
    for _ in range(3):
        world.line(proposal, family=family, variant=variant, unit_cost=D("100"), total=D("1000"))
    db_session.flush()
    return contract, estimate, family, variant


def _history_lines(db, contract, estimate):
    lines, _ = load.load_work_history(db, estimate_of={contract.id: estimate.id})
    return {ln.position_item_id: ln for ln in lines}


class TestLumpFlagInLoaders:
    def test_work_history_marks_a_weight_one_line_at_the_threshold_and_not_one_step_below(self, world, db_session):
        contract, estimate, family, variant = _lump_world(world, db_session)
        contract2 = world.contract()
        estimate2, proposal = world.estimate(contract2, vat_rate=D("0"))
        at = world.line(proposal, family=family, variant=variant, unit_cost=D("500"), suggested=D("1"), quantity=D("1"))
        below = world.line(
            proposal, family=family, variant=variant, unit_cost=D("499.99"), suggested=D("1"), quantity=D("1")
        )
        heavy = world.line(proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("2"))
        db_session.flush()
        lines = _history_lines(db_session, contract2, estimate2)

        assert lines[at.id].lump is True
        assert lines[below.id].lump is False
        assert lines[heavy.id].lump is False  # вес не 1 — ставка при любой цене

    def test_work_history_uses_the_base_of_the_contract_estimate(self, world, db_session):
        _, _, family, variant = _lump_world(world, db_session)
        contract = world.contract()
        estimate, proposal = world.estimate(contract, vat_rate=D("20"))
        gross_at = world.line(
            proposal, family=family, variant=variant, unit_cost=D("600"), suggested=D("1"), quantity=D("1")
        )
        gross_below = world.line(
            proposal, family=family, variant=variant, unit_cost=D("599.99"), suggested=D("1"), quantity=D("1")
        )
        db_session.flush()

        lines = _history_lines(db_session, contract, estimate)

        assert lines[gross_at.id].lump is True  # 600 / 1,2 = 500 нетто — ровно порог
        assert lines[gross_below.id].lump is False

    def test_work_history_unknown_base_or_no_unit_is_never_lump(self, world, db_session):
        _, _, family, variant = _lump_world(world, db_session)
        contract = world.contract()
        estimate, proposal = world.estimate(contract, vat_rate=None)
        unknown_base = world.line(
            proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        contract2 = world.contract()
        estimate2, proposal2 = world.estimate(contract2, vat_rate=D("0"))
        no_unit = world.line(
            proposal2, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        _set_unit(db_session, no_unit, None)

        assert _history_lines(db_session, contract, estimate)[unknown_base.id].lump is False
        assert _history_lines(db_session, contract2, estimate2)[no_unit.id].lump is False

    def test_the_correction_beats_the_rule_in_the_history_both_ways(self, world, db_session, admin_user):
        _, _, family, variant = _lump_world(world, db_session)
        contract = world.contract()
        estimate, proposal = world.estimate(contract, vat_rate=D("0"))
        priced_x100 = world.line(
            proposal, family=family, variant=variant, unit_cost=D("10000"), suggested=D("1"), quantity=D("1")
        )
        plain_rate = world.line(proposal, family=family, variant=variant, unit_cost=D("100"), suggested=D("10"))
        db_session.flush()

        assert _history_lines(db_session, contract, estimate)[priced_x100.id].lump is True

        db_session.add_all(
            [
                LumpSumOverride(position_item_id=priced_x100.id, verdict="rate", set_by=admin_user.id),
                LumpSumOverride(position_item_id=plain_rate.id, verdict="lump", set_by=admin_user.id),
            ]
        )
        db_session.flush()
        lines = _history_lines(db_session, contract, estimate)

        assert lines[priced_x100.id].lump is False  # «это ставка» у строки весом 1 и ценой ×100
        assert lines[plain_rate.id].lump is True  # «это комплект» у обычной ставки

    def test_kp_lines_carry_the_check_by_the_base_of_their_own_estimate_and_the_catalog_unit(
        self, world, db_session
    ):
        _, _, family, variant = _lump_world(world, db_session)  # пул — смета с базой 0 %
        estimate, proposal = world.offer_estimate(vat_rate=D("20"))  # у КП база 20 %
        at = world.line(
            proposal, family=family, variant=variant, unit_cost=D("600"), suggested=D("1"), quantity=D("1")
        )
        below = world.line(
            proposal, family=family, variant=variant, unit_cost=D("599.99"), suggested=D("1"), quantity=D("1")
        )
        db_session.flush()

        rows = {r.line.position_item_id: r.line for r in _kp(db_session, estimate)}

        assert rows[at.id].lump is not None and rows[at.id].lump.is_lump is True
        assert rows[at.id].lump.net == D("500")
        assert rows[below.id].lump is not None and rows[below.id].lump.is_lump is False
        assert rows[at.id].catalog_unit_id == world.unit_id

    def test_kp_line_outside_the_rule_has_no_check(self, world, db_session):
        _, _, family, variant = _lump_world(world, db_session)
        estimate, proposal = world.offer_estimate(vat_rate=D("0"))
        no_variant = world.line(proposal, family=family, unit_cost=D("5000"), suggested=D("1"), quantity=D("1"))
        system = world.line(
            proposal, family=family, variant=variant, kind="SYSTEM", unit_cost=D("5000"), suggested=D("1"),
            quantity=D("1"),
        )
        no_unit = world.line(
            proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        _set_unit(db_session, no_unit, None)
        no_price = world.line(
            proposal, family=family, variant=variant, unit_cost=None, total=None, suggested=D("1"), quantity=D("1")
        )
        no_weight = world.line(proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=None,
                               quantity=None)
        db_session.flush()

        rows = {r.line.position_item_id: r.line for r in _kp(db_session, estimate)}

        for item in (no_variant, system, no_unit, no_price, no_weight):
            assert rows[item.id].lump is None, item.job_title_in_proposal
        assert rows[no_unit.id].catalog_unit_id is None

    def test_kp_line_with_an_unknown_base_has_no_check(self, world, db_session):
        _, _, family, variant = _lump_world(world, db_session)
        estimate, proposal = world.offer_estimate(vat_rate=None)
        item = world.line(
            proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        db_session.flush()

        assert _kp(db_session, estimate)[0].line.lump is None and item.id

    def test_kp_line_without_a_family_ratio_is_lump_by_measure_unit_only(self, world, db_session):
        """Ставки ключа нет: мерная (м²) строка весом 1 — комплект, штучная — ставка."""
        contract = world.contract()
        _, proposal = world.estimate(contract, vat_rate=D("0"))
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        estimate, kp_proposal = world.offer_estimate(vat_rate=D("0"))
        measure = world.line(
            kp_proposal, family=family, variant=variant, unit_cost=D("5"), suggested=D("1"), quantity=D("1")
        )
        piece = world.line(
            kp_proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        _set_unit(db_session, piece, "PCS")
        assert proposal is not None

        rows = {r.line.position_item_id: r.line for r in _kp(db_session, estimate)}

        assert rows[measure.id].lump is not None and rows[measure.id].lump.is_lump is True
        assert rows[piece.id].lump is not None and rows[piece.id].lump.is_lump is False

    def test_the_correction_is_seen_by_kp_lines(self, world, db_session, admin_user):
        _, _, family, variant = _lump_world(world, db_session)
        estimate, proposal = world.offer_estimate(vat_rate=D("0"))
        big = world.line(
            proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        small = world.line(proposal, family=family, variant=variant, unit_cost=D("100"), suggested=D("10"))
        db_session.add_all(
            [
                LumpSumOverride(position_item_id=big.id, verdict="rate", set_by=admin_user.id),
                LumpSumOverride(position_item_id=small.id, verdict="lump", set_by=admin_user.id),
            ]
        )
        db_session.flush()

        rows = {r.line.position_item_id: r.line for r in _kp(db_session, estimate)}

        assert rows[big.id].lump.rule is True and rows[big.id].lump.is_lump is False
        assert rows[big.id].lump.override is not None and rows[big.id].lump.override.verdict == "rate"
        assert rows[small.id].lump.rule is False and rows[small.id].lump.is_lump is True
        assert rows[small.id].lump.override.set_by_email == admin_user.email

    def test_a_lump_contract_line_is_not_an_analog_until_it_is_corrected_to_a_rate(
        self, world, db_session, admin_user
    ):
        """Сквозной вход: загрузчик строк договора → пул → ступень строки КП (Review Focus 4)."""
        pool_contract, _, family, variant = _lump_world(world, db_session)
        contract = world.contract(rate_class=pool_contract.object.rate_class)
        _, proposal = world.estimate(contract, vat_rate=D("0"))
        kit = world.line(
            proposal, family=family, variant=variant, unit_cost=D("500"), suggested=D("1"), quantity=D("1")
        )
        estimate, kp_proposal = world.offer_estimate(vat_rate=D("0"))
        world.line(kp_proposal, family=family, variant=variant, unit_cost=D("120"), suggested=D("10"))
        db_session.flush()

        def analog_ids():
            contracts, _ = load_history(db_session, exclude_object_id=-1)
            estimate_of = {c.contract_id: c.estimate_id for c in contracts}
            lines, families = load.load_work_history(db_session, estimate_of=estimate_of)
            (row,) = _kp(db_session, estimate)
            evaluation = evaluate_offer(
                [dataclasses.replace(row.line, in_progress=False)],  # сигнал очереди каталога тут не предмет
                HistoryIndex(contracts, [], factor_by_estimate=None),
                work_history=lines,
                families=families,
                kp_vat_base=D("0"),
                tender_area=None,
                tender_class_id=pool_contract.object.rate_class_id,
                tender_contractor_id=-1,
                target_month=None,
                factors=None,
                not_analog={},
            )
            result = evaluation.lines[row.line.position_item_id]
            return {a.position_item_id for a in result.ladder.analogs}

        assert kit.id not in analog_ids()

        db_session.add(LumpSumOverride(position_item_id=kit.id, verdict="rate", set_by=admin_user.id))
        db_session.flush()

        assert kit.id in analog_ids()

    def test_the_new_reads_do_not_depend_on_the_number_of_lines(self, world, db_session):
        _, _, family, variant = _lump_world(world, db_session)
        estimate, proposal = world.offer_estimate(vat_rate=D("0"))
        world.line(proposal, family=family, variant=variant, unit_cost=D("100"), suggested=D("10"))
        db_session.flush()
        with count_statements(db_session) as few:
            _kp(db_session, estimate)
        for _ in range(5):
            world.line(proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"))
        db_session.flush()
        with count_statements(db_session) as many:
            _kp(db_session, estimate)

        assert many[0] == few[0]

    def test_kp_line_rule_takes_the_unit_of_its_catalog_position_not_of_the_context_bucket(self, world, db_session):
        """Единица правила у строки КП — `position_items.catalog_position_id -> catalog_positions.unit_id`
        (решение плана 3), а не единица корзины контекста (`KpLineRow.unit_id`). Ставки ключа нет: мерная
        строка весом 1 — комплект, штучная — ставка, поэтому ответ меняется, если взять не ту единицу."""
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)
        estimate, proposal = world.offer_estimate(vat_rate=D("0"))
        piece_item = world.line(
            proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        measure_item = world.line(
            proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
        )
        pcs = _unit_id(db_session, "PCS")
        # строка штучная, корзина мерная: строка уходит на свою позицию в штуках, корзина остаётся на м²
        _repoint_item_position(world, piece_item, pcs)
        # строка мерная, корзина штучная: строка уходит на свою позицию в м², прежняя позиция корзины — в штуки
        bucket_position_id = measure_item.catalog_position_id
        _repoint_item_position(world, measure_item, world.unit_id)
        db_session.execute(
            sa.update(CatalogPosition).where(CatalogPosition.id == bucket_position_id).values(unit_id=pcs)
        )
        db_session.flush()

        rows = {r.line.position_item_id: r for r in _kp(db_session, estimate)}

        piece, measure = rows[piece_item.id], rows[measure_item.id]
        # предпосылка: единицы строки и корзины действительно разные
        assert (piece.line.catalog_unit_id, piece.unit_id) == (pcs, world.unit_id)
        assert (measure.line.catalog_unit_id, measure.unit_id) == (world.unit_id, pcs)
        assert piece.line.lump is not None and piece.line.lump.is_lump is False
        assert piece.line.lump.unit_id == pcs and piece.line.lump.measure is False
        assert measure.line.lump is not None and measure.line.lump.is_lump is True
        assert measure.line.lump.unit_id == world.unit_id and measure.line.lump.measure is True

    def test_work_history_reads_do_not_depend_on_the_number_of_lines(self, world, db_session, admin_user):
        """Ставки и поправки строк договоров — одним чтением на набор, не на строку (спека строк-сумм §2 п. 3)."""
        contract = world.contract()
        estimate, proposal = world.estimate(contract, vat_rate=D("0"))
        family, schema = world.family()
        _, variant = _simple_variant(world, family, schema)

        def corrected_line():
            item = world.line(
                proposal, family=family, variant=variant, unit_cost=D("5000"), suggested=D("1"), quantity=D("1")
            )
            db_session.add(LumpSumOverride(position_item_id=item.id, verdict="rate", set_by=admin_user.id))
            db_session.flush()

        corrected_line()
        with count_statements(db_session) as few:
            assert len(_history_lines(db_session, contract, estimate)) == 1
        for _ in range(5):
            corrected_line()
        with count_statements(db_session) as many:
            lines = _history_lines(db_session, contract, estimate)

        # без поправки каждая из шести — комплект по правилу (м², ставки нет); поправка прочитана у всех
        assert len(lines) == 6 and not any(line.lump for line in lines.values())
        assert many[0] == few[0]


def _repoint_item_position(world, item, unit_id):
    """Строка сметы получает свою новую каталожную позицию с единицей `unit_id`; корзина её контекста
    остаётся на прежней позиции."""
    position = world.f.CatalogPositionFactory.create(unit_id=unit_id, standard_job_title=f"Позиция {item.id}")
    world.db.execute(
        sa.update(PositionItem).where(PositionItem.id == item.id).values(catalog_position_id=position.id)
    )
    world.db.flush()


class TestFormKeyOfKpLine:
    """Спека «Не аналог» §1 п. 2: ключ формы — нормализованное наименование строки КП и её единица."""

    def _set_item_unit(self, db, item, unit_id):
        db.execute(sa.update(PositionItem).where(PositionItem.id == item.id).values(unit_id=unit_id))
        db.flush()

    def test_title_is_normalized_and_unit_is_the_row_unit(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        item = world.line(proposal, title="Монтаж  Ёмкости")
        m3 = _unit_id(db_session, "M3")
        self._set_item_unit(db_session, item, m3)

        rows = _kp(db_session, estimate)

        assert [r.line.form_key for r in rows] == [("монтаж емкости", m3)]

    def test_a_line_without_a_unit_has_a_none_unit(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        item = world.line(proposal, title="Окраска стен")
        self._set_item_unit(db_session, item, None)

        rows = _kp(db_session, estimate)

        assert [r.line.form_key for r in rows] == [("окраска стен", None)]

    def test_only_one_line_load_gives_the_same_key(self, world, db_session):
        estimate, proposal, *_ = _kp_scene(world)
        item = world.line(proposal, title="Работа  А")
        db_session.flush()

        one = load_kp_lines(db_session, [estimate.id], only_position_item_id=item.id)[estimate.id]

        assert [r.line.form_key for r in one] == [("работа а", world.unit_id)]


class TestPriceErrorInWorkHistory:
    def test_marked_line_is_flagged_and_the_rest_are_not(self, world, db_session, admin_user):
        contract, estimate, family, variant = _lump_world(world, db_session)
        lines = _history_lines(db_session, contract, estimate)
        marked_id = sorted(lines)[0]
        db_session.add(PriceErrorMark(position_item_id=marked_id, reason="опечатка", set_by=admin_user.id))
        db_session.flush()

        after = _history_lines(db_session, contract, estimate)

        assert {i: ln.price_error for i, ln in after.items()} == {
            i: i == marked_id for i in after
        }
        assert not any(ln.price_error for ln in lines.values())

    def test_statement_count_is_the_same_with_and_without_marks(self, world, db_session, admin_user):
        contract, estimate, family, variant = _lump_world(world, db_session)
        lines = _history_lines(db_session, contract, estimate)  # прогрев кэша обычных ставок
        with count_statements(db_session) as plain:
            _history_lines(db_session, contract, estimate)
        for item_id in lines:
            db_session.add(PriceErrorMark(position_item_id=item_id, reason="опечатка", set_by=admin_user.id))
        db_session.flush()
        with count_statements(db_session) as marked:
            after = _history_lines(db_session, contract, estimate)

        assert all(ln.price_error for ln in after.values())
        assert marked[0] == plain[0]


class TestFamilyScales:
    """Шкалы главных параметров в сведениях семей для лестницы (спека ближайшего значения §1)."""

    def _scales(self, world, family):
        return load._family_ladder_infos(world.db)[family.id].scales

    def _mark(self, world, value_id, **columns):
        world.db.execute(
            sa.update(FamilyParameterValue).where(FamilyParameterValue.id == value_id).values(**columns)
        )
        world.db.flush()

    def test_a_main_exact_parameter_with_numbers_is_a_scale(self, world):
        family, schema = world.family()
        parameter = world.param(schema, 1, "Класс бетона")
        b25, b30 = world.value(parameter, "B25"), world.value(parameter, "B30")

        scales = self._scales(world, family)

        assert set(scales) == {parameter.id}
        assert dict(scales[parameter.id].numbers) == {b25: D("25"), b30: D("30")}
        assert dict(scales[parameter.id].texts) == {b25: "B25", b30: "B30"}

    def test_a_composite_value_does_not_take_part_and_does_not_break_the_scale(self, world):
        family, schema = world.family()
        parameter = world.param(schema, 1, "Класс бетона")
        b25, b30 = world.value(parameter, "B25"), world.value(parameter, "B30")
        either = world.value(parameter, "B25 или B30")
        self._mark(world, either, composite_kind="any", composite_key=f"any:{b25},{b30}")

        scales = self._scales(world, family)

        assert dict(scales[parameter.id].numbers) == {b25: D("25"), b30: D("30")}

    def test_a_retired_or_merged_value_does_not_take_part(self, world):
        family, schema = world.family()
        parameter = world.param(schema, 1, "Толщина")
        a, b = world.value(parameter, "50 мм"), world.value(parameter, "60 мм")
        retired, merged = world.value(parameter, "70 мм"), world.value(parameter, "65 мм")
        self._mark(world, retired, retired_at=NOW)
        self._mark(world, merged, merged_into_id=b)

        scales = self._scales(world, family)

        assert dict(scales[parameter.id].numbers) == {a: D("50"), b: D("60")}

    def test_after_the_other_values_are_gone_one_value_is_not_a_scale(self, world):
        family, schema = world.family()
        parameter = world.param(schema, 1, "Толщина")
        world.value(parameter, "50 мм")
        retired = world.value(parameter, "60 мм")
        self._mark(world, retired, retired_at=NOW)

        assert self._scales(world, family) == {}

    def test_a_non_numeric_parameter_is_not_in_the_scales(self, world):
        family, schema = world.family()
        scale = world.param(schema, 1, "Толщина")
        size = world.param(schema, 2, "Размер")
        world.value(scale, "50 мм")
        world.value(scale, "60 мм")
        world.value(size, "600×600")
        world.value(size, "800×800")

        assert set(self._scales(world, family)) == {scale.id}

    def test_secondary_archived_and_range_parameters_are_not_in_the_scales(self, world):
        family, schema = world.family()
        main = world.param(schema, 1, "Класс")
        secondary = world.param(schema, 2, "Марка", role="secondary")
        archived = world.param(schema, 3, "Старый", archived=True)
        ranged = world.param(schema, 4, "Диаметр")
        ranged.value_kind, ranged.closed = "range", True
        ranged.range_from, ranged.range_to, ranged.range_step = D("100"), D("200"), D("50")
        for parameter in (main, secondary, archived, ranged):
            world.value(parameter, "100")
            world.value(parameter, "150")
        world.db.flush()

        assert set(self._scales(world, family)) == {main.id}

    def test_a_parameter_of_a_version_that_is_not_current_is_not_in_the_scales(self, world):
        family, schema = world.family()
        old = world.param(schema, 1, "Класс")
        world.value(old, "B25")
        world.value(old, "B30")
        current = world.supersede(family, schema)
        fresh = world.param(current, 1, "Класс")
        world.value(fresh, "B25")
        world.value(fresh, "B30")

        scales = self._scales(world, family)

        assert set(scales) == {fresh.id}

    def test_scales_are_read_with_one_extra_statement_for_any_number_of_families(self, world, db_session):
        family, schema = world.family()
        world.value(world.param(schema, 1, "Класс"), "B25")
        with count_statements(db_session) as few:
            load._family_ladder_infos(db_session)
        for index in range(5):
            other, other_schema = world.family(f"Семья {index}")
            parameter = world.param(other_schema, 1, "Класс")
            world.value(parameter, "B25")
            world.value(parameter, "B30")
        with count_statements(db_session) as many:
            infos = load._family_ladder_infos(db_session)

        assert len(infos) == 6
        assert many[0] == few[0]
        assert sum(1 for info in infos.values() if info.scales) == 5
