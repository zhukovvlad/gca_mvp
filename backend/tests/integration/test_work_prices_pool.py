"""Пул раздела «Цены работ» и его кэш (спека `2026-12-20-work-prices-design.md` §3.1–§3.3, §5).

Данные пула — на транзакционной сессии `db_session` (загрузчик только читает). Снимок базы и
записи во время сборки — на настоящих коммитах (`committing_*`), конкуренция — на потоках и
подставном сборщике, который останавливается на `Event`.
"""

from __future__ import annotations

import threading
import time
from decimal import Decimal
from fractions import Fraction
from unittest.mock import MagicMock

import pytest
import sqlalchemy as sa

from config import settings
from crud import lump_sum
from crud import our_price_load as load
from crud import work_prices_load as wl
from models import CatalogPosition, Contractor, KpLineAgreement, PositionItem, PriceErrorMark, UserRole
from services import work_prices_cache as cache_module
from services.stage_cache import mark_decision_write
from services.status_cache import typical_rates_cache
from services.work_prices import WorkPricesPool
from services.work_prices_cache import BOOT_ID, WorkPricesPoolCache
from tests.integration.test_our_price_load import World, _simple_variant
from tests.integration.test_semantic_queue_api import _unit_id

pytestmark = pytest.mark.integration

D = Decimal


# ---------------------------------------------------------------------------
#  Сцена
# ---------------------------------------------------------------------------


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


def _scene(world):
    """Один договор с последней сметой; семья с вариантом по одному главному параметру."""
    family, schema = world.family("Семья пула")
    _, variant = _simple_variant(world, family, schema)
    contract = world.contract()
    _, proposal = world.estimate(contract)
    return family, variant, contract, proposal


def _pool_of(db) -> WorkPricesPool:
    return wl.load_work_prices_pool(db, version="тест:1")


class TestAcceptanceOfLines:
    def test_a_normal_line_is_in_the_pool_with_exact_net_and_extras(self, world, db_session):
        family, variant, contract, proposal = _scene(world)
        chain = world.chain(("Корпус 1", "Фасады"), "whole")
        item = world.line(
            proposal, title="Утепление стен", family=family, variant=variant, chain=chain, unit_cost=D("120")
        )

        pool = _pool_of(db_session)

        line = next(ln for ln in pool.lines if ln.position_item_id == item.id)
        assert line.nominal_net == Fraction(120) * 100 / (100 + 20)
        assert line.vat_base == D("20")
        assert line.family_id == family.id and line.variant_id == variant.id
        assert line.context_id == item.context_id
        assert line.title == "Утепление стен"
        assert line.section == "Фасады"
        assert line.quantity == D("10")
        assert line.zone == "whole"
        assert pool.chains[chain.id] == ("Корпус 1", "Фасады")
        assert pool.contexts[line.context_id].title == "Утепление стен"
        assert pool.contexts[line.context_id].family_id == family.id
        assert pool.variants[variant.id].family_id == family.id
        assert pool.families[family.id].title == "Семья пула"
        assert [r for r in pool.rejected if r.position_item_id == item.id] == []

    def test_every_rejection_reason_goes_to_rejected_and_never_to_lines(self, world, db_session):
        family, variant, contract, proposal = _scene(world)
        kw = {"family": family, "variant": variant}
        marked = world.line(proposal, title="С отметкой", **kw)
        db_session.add(PriceErrorMark(position_item_id=marked.id, reason="опечатка", set_by=world.admin.id))
        lump = world.line(proposal, title="Комплект", suggested=D("1"), quantity=D("1"), **kw)
        cheap = world.line(proposal, title="Копейки", unit_cost=D("0.6"), **kw)
        no_unit = world.line(proposal, title="Без единицы", **kw)
        db_session.execute(
            sa.update(CatalogPosition).where(CatalogPosition.id == no_unit.catalog_position_id).values(unit_id=None)
        )
        _, other_proposal = world.estimate(world.contract(), vat_rate=None)
        no_base = world.line(other_proposal, title="Без базы НДС", **kw)
        fine = world.line(proposal, title="Нормальная", **kw)
        db_session.flush()

        pool = _pool_of(db_session)

        reasons = {r.position_item_id: r.reason for r in pool.rejected}
        assert reasons == {
            marked.id: "price_error",
            lump.id: "lump",
            cheap.id: "below_min",
            no_unit.id: "no_unit",
            no_base.id: "no_vat_base",
        }
        in_lines = {ln.position_item_id for ln in pool.lines}
        assert in_lines == {fine.id}
        rejected_row = next(r for r in pool.rejected if r.position_item_id == lump.id)
        assert (rejected_row.contract_id, rejected_row.family_id) == (contract.id, family.id)

    def test_price_error_mark_wins_over_the_other_reasons(self, world, db_session):
        family, variant, _, proposal = _scene(world)
        both = world.line(proposal, family=family, variant=variant, suggested=D("1"), quantity=D("1"))
        db_session.add(PriceErrorMark(position_item_id=both.id, reason="опечатка", set_by=world.admin.id))
        db_session.flush()

        pool = _pool_of(db_session)

        assert [(r.position_item_id, r.reason) for r in pool.rejected] == [(both.id, "price_error")]

    def test_net_of_half_a_ruble_is_below_min(self, world, db_session):
        family, variant, _, proposal = _scene(world)
        half = world.line(proposal, family=family, variant=variant, unit_cost=D("0.6"))

        pool = _pool_of(db_session)

        assert [(r.position_item_id, r.reason) for r in pool.rejected] == [(half.id, "below_min")]
        assert pool.lines == ()


class TestSqlExcluded:
    def test_one_counter_per_reason_each_in_its_own_bucket(self, world, db_session):
        family, variant, contract, proposal = _scene(world)
        kw = {"family": family}
        world.line(proposal, **kw)  # без варианта
        world.line(proposal, variant=variant, archived_context=True, **kw)
        world.line(proposal, variant=variant, kind="SYSTEM", **kw)
        world.line(proposal, variant=variant, unit_cost=None, **kw)
        world.line(proposal, variant=variant, suggested=None, quantity=None, **kw)
        world.line(proposal, variant=variant, chain=None, **kw)
        world.line(proposal, variant=variant, chain=None, **kw)
        chapter_like = world.line(proposal, variant=variant, chain=None, **kw)
        db_session.execute(sa.update(PositionItem).where(PositionItem.id == chapter_like.id).values(is_chapter=True))
        world.line(proposal, variant=variant, **kw)  # проходит все предикаты SQL — не считается
        # первая причина по порядку: архивный контекст без цены — `archived`, а не `no_price`
        world.line(proposal, variant=variant, archived_context=True, unit_cost=None, **kw)
        db_session.flush()

        pool = _pool_of(db_session)

        assert pool.sql_excluded == {
            family.id: {
                "chapter": 1,
                "no_variant": 1,
                "archived": 2,
                "system": 1,
                "no_price": 1,
                "no_weight": 1,
                "no_chain": 2,
            }
        }

    def test_lines_of_contexts_without_a_family_are_not_counted(self, world, db_session):
        _, _, _, proposal = _scene(world)
        world.line(proposal)  # контекст без семьи
        db_session.flush()

        assert _pool_of(db_session).sql_excluded == {}

    def test_edge_prices_and_weights_are_either_loaded_or_counted_like_the_loader(self, world, db_session):
        """Строка в контексте семьи либо приходит из загрузчика (в `lines` или `rejected`), либо
        считается в `sql_excluded`; края — там, где копия выражения цены или веса разошлась бы с
        загрузчиком: объём только предложенный, только заказчика, предложенный 0 при объёме
        заказчика, цена NaN и бесконечность (`'NaN' > 0` в Postgres истинно)."""
        family, variant, _, proposal = _scene(world)
        kw = {"family": family, "variant": variant}
        loaded_expected = {
            world.line(proposal, suggested=D("5"), quantity=None, **kw).id,
            world.line(proposal, suggested=D("7"), quantity=None, **kw).id,
            world.line(proposal, suggested=None, quantity=D("5"), **kw).id,
        }
        world.line(proposal, suggested=D("0"), quantity=D("10"), **kw)
        world.line(proposal, unit_cost=D("NaN"), **kw)
        world.line(proposal, unit_cost=D("Infinity"), **kw)
        db_session.flush()

        pool = _pool_of(db_session)

        loaded = {ln.position_item_id for ln in pool.lines} | {r.position_item_id for r in pool.rejected}
        assert loaded == loaded_expected
        assert pool.sql_excluded == {family.id: {"no_weight": 1, "no_price": 2}}
        # разбиение: каждая из шести строк — ровно в одном месте
        assert len(loaded) + sum(pool.sql_excluded[family.id].values()) == 6

    def test_price_and_weight_expressions_are_the_loaders_objects(self):
        assert wl._price_ok is load._price_ok
        assert wl._weight_ok is load._weight_ok
        assert wl._WEIGHT is load._WEIGHT


class TestPoolExtras:
    def test_series_dating_and_directories_are_read_into_the_pool(self, world, db_session):
        family, variant, contract, proposal = _scene(world)
        world.line(proposal, family=family, variant=variant)
        work_type = world.f.WorkTypeFactory.create(title="Фасады")
        contract.work_type_id = work_type.id
        db_session.flush()

        pool = _pool_of(db_session)

        (history,) = pool.contracts.values()
        assert history.work_type_title == "Фасады"
        assert history.estimate_id in pool.dating
        assert pool.dating[history.estimate_id].contract_number == contract.contract_number
        assert [(w.id, w.title) for w in pool.work_types] == [(work_type.id, "Фасады")]
        assert pool.rate_classes[history.rate_class_id] == history.rate_class_title
        assert pool.units[_unit_id(db_session, "M2")]
        assert pool.categories
        info = pool.families[family.id]
        assert info.normalized_title is None or info.normalized_title == info.normalized_title.lower()


# ---------------------------------------------------------------------------
#  Снимок: REPEATABLE READ, READ ONLY
# ---------------------------------------------------------------------------


class TestSnapshotTransaction:
    def test_build_runs_in_repeatable_read_read_only_and_sees_one_database(
        self, committing_session_factory, monkeypatch
    ):
        seen = {}

        def spy(db, *, version):
            seen["isolation"] = db.execute(sa.text("SHOW transaction_isolation")).scalar_one()
            seen["read_only"] = db.execute(sa.text("SHOW transaction_read_only")).scalar_one()
            seen["before"] = db.execute(sa.select(sa.func.count()).select_from(Contractor)).scalar_one()
            # запись другой сессии между двумя чтениями снимка
            other = committing_session_factory()
            other.add(Contractor(title="Т", inn="7700000101", address="а", accreditation="да"))
            other.commit()
            other.close()
            seen["after"] = db.execute(sa.select(sa.func.count()).select_from(Contractor)).scalar_one()
            try:
                db.execute(sa.text("UPDATE contractors SET title = title"))
            except sa.exc.DBAPIError as exc:
                seen["write_refused"] = "read-only" in str(exc)
            return version

        monkeypatch.setattr(wl, "load_work_prices_pool", spy)

        result = wl.build_work_prices_pool(committing_session_factory, version="тест:7")

        assert result == "тест:7"
        assert seen["isolation"] == "repeatable read"
        assert seen["read_only"] == "on"
        assert seen["after"] == seen["before"]
        assert seen["write_refused"] is True
        # и обычная сессия после сборки видит запись: снимок закрыт, соединение вернулось чистым
        with committing_session_factory() as check:
            assert check.execute(sa.select(sa.func.count()).select_from(Contractor)).scalar_one() == seen["before"] + 1
            assert check.execute(sa.text("SHOW transaction_isolation")).scalar_one() != "repeatable read"

    def test_the_snapshot_build_does_not_itself_reset_the_cache(self, committing_session_factory, monkeypatch):
        """`SET TRANSACTION` — не запись: сборка не сбрасывает кэши, которые питает."""
        cache = WorkPricesPoolCache(
            builder=lambda factory, version: wl.build_work_prices_pool(factory, version=version)
        )
        monkeypatch.setattr("services.stage_cache.work_prices_pool_cache", cache)
        before = cache.generation()

        cache.get_pool(committing_session_factory)

        assert cache.generation() == before


# ---------------------------------------------------------------------------
#  Кэш: метка, один сборщик, записи во время сборки
# ---------------------------------------------------------------------------


class TestBuilderOwnConnection:
    def test_build_passes_while_the_shared_pool_has_no_free_connection(self, db_engine, committing_session_factory):
        """Запросы раздела держат соединения общего пула; сборщик берёт своё, вне пула (спека §3.2)."""
        from sqlalchemy.orm import sessionmaker
        from sqlalchemy.pool import NullPool

        url = db_engine.url
        shared = sa.create_engine(url, pool_size=1, max_overflow=0, pool_timeout=1)
        builder_engine = sa.create_engine(url, poolclass=NullPool)
        try:
            with shared.connect() as held:  # единственное соединение общего пула занято «авторизацией»
                held.execute(sa.text("SELECT 1"))
                # контроль: сборка на общем пуле зависла бы до таймаута
                shared_factory = sessionmaker(bind=shared, autoflush=False, autocommit=False)
                with pytest.raises(sa.exc.TimeoutError):
                    wl.build_work_prices_pool(shared_factory, version="тест:общий")
                own_factory = sessionmaker(bind=builder_engine, autoflush=False, autocommit=False)
                pool = wl.build_work_prices_pool(own_factory, version="тест:свой")
            assert pool.version == "тест:свой"
        finally:
            shared.dispose()
            builder_engine.dispose()

    def test_the_default_builder_engine_is_outside_the_request_pool(self):
        import database

        assert isinstance(database.pool_engine.pool, sa.pool.NullPool)
        assert database.pool_engine is not database.engine
        assert database.get_pool_session_factory() is database.PoolSessionLocal
        assert database.pool_engine.url == database.engine.url


def _fake_pool(version: str, marker: str = "") -> WorkPricesPool:
    return WorkPricesPool(
        version=version,
        contracts={},
        lines=(),
        rejected=(),
        sql_excluded={},
        series={},
        dating={},
        rate_classes={0: marker},
    )


class Gate:
    """Сборщик, который читает базу, ждёт сигнала и только потом возвращает пул (запись
    между чтением и возвратом не попадает в пул — как во время настоящего снимка)."""

    def __init__(self, session_factory=None, *, hold: bool = True, fail_first: int = 0):
        self.session_factory = session_factory
        self.calls = 0
        self.started = threading.Semaphore(0)
        self.release = threading.Event()
        if not hold:
            self.release.set()
        self.fail_first = fail_first
        self._lock = threading.Lock()

    def __call__(self, session_factory, version):
        with self._lock:
            self.calls += 1
            number = self.calls
        marker = ""
        if self.session_factory is not None:
            with self.session_factory() as db:
                marker = str(db.execute(sa.select(sa.func.count()).select_from(Contractor)).scalar_one())
        self.started.release()
        assert self.release.wait(10), "сборщик не дождался сигнала"
        if number <= self.fail_first:
            raise RuntimeError("сборка упала")
        return _fake_pool(version, marker)


def _threaded(cache, factory, results, key):
    def run():
        try:
            results[key] = cache.get_pool(factory)
        except BaseException as exc:  # noqa: BLE001 - тест сверяет ошибку
            results[key] = exc

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def _contractor(inn: str) -> Contractor:
    return Contractor(title="Т", inn=inn, address="а", accreditation="да")


class TestLabels:
    def test_label_is_boot_id_and_seq_and_two_builds_never_share_one(self):
        cache = WorkPricesPoolCache(builder=Gate(hold=False))

        first = cache.get_pool(lambda: None)
        assert cache.get_pool(lambda: None) is first
        cache.invalidate()
        second = cache.get_pool(lambda: None)

        assert first.version == f"{BOOT_ID}:1"
        assert second.version == f"{BOOT_ID}:2"
        assert cache.boot_id == BOOT_ID

    def test_boot_id_differs_between_processes_by_construction(self):
        assert len(BOOT_ID) >= 8
        assert (
            cache_module.WorkPricesPoolCache(builder=Gate(hold=False), boot_id="abc").get_pool(lambda: None).version
            == "abc:1"
        )

    def test_disabled_cache_builds_a_fresh_pool_every_time_with_honest_distinct_labels(self, monkeypatch):
        monkeypatch.setattr(settings, "WORK_PRICES_POOL_ENABLED", False)
        gate = Gate(hold=False)
        cache = WorkPricesPoolCache(builder=gate)

        first, second = cache.get_pool(lambda: None), cache.get_pool(lambda: None)

        assert first is not second
        assert gate.calls == 2
        assert first.version != second.version
        assert first.version.startswith(f"{cache.boot_id}:uncached:")


class TestOneBuildAtATime:
    def test_two_parallel_requests_on_an_empty_cache_share_one_build(self):
        gate = Gate()
        cache = WorkPricesPoolCache(builder=gate)
        results: dict = {}
        first = _threaded(cache, lambda: None, results, "a")
        assert gate.started.acquire(timeout=5)
        second = _threaded(cache, lambda: None, results, "b")
        time.sleep(0.3)  # второй вошёл и ждёт на замке
        gate.release.set()
        first.join(10)
        second.join(10)

        assert gate.calls == 1
        assert results["a"] is results["b"]
        assert isinstance(results["a"], WorkPricesPool)

    def test_a_failed_build_wakes_waiters_raises_in_its_requester_and_the_waiter_retries(self):
        gate = Gate(fail_first=1)
        cache = WorkPricesPoolCache(builder=gate)
        results: dict = {}
        first = _threaded(cache, lambda: None, results, "a")
        assert gate.started.acquire(timeout=5)
        second = _threaded(cache, lambda: None, results, "b")
        time.sleep(0.3)
        gate.release.set()
        first.join(10)
        second.join(10)

        assert isinstance(results["a"], RuntimeError)
        assert isinstance(results["b"], WorkPricesPool)
        assert gate.calls == 2
        assert cache._running is None
        # дальше всё работает: флага «идёт сборка» не осталось
        assert cache.get_pool(lambda: None) is results["b"]


class TestWritesDuringBuild:
    @pytest.fixture
    def watched(self, committing_session_factory, monkeypatch):
        """Кэш с остановленным сборщиком, подключённый к слушателю записей вместо общего."""
        gate = Gate(committing_session_factory)
        cache = WorkPricesPoolCache(builder=gate)
        monkeypatch.setattr("services.stage_cache.work_prices_pool_cache", cache)
        return cache, gate, committing_session_factory

    def _write(self, factory, inn):
        db = factory()
        try:
            db.add(_contractor(inn))
            db.commit()
        finally:
            db.close()

    def test_waiter_gets_the_build_without_the_write_and_it_does_not_become_current(self, watched):
        cache, gate, factory = watched
        results: dict = {}
        starter = _threaded(cache, factory, results, "starter")
        assert gate.started.acquire(timeout=5)
        waiter = _threaded(cache, factory, results, "waiter")  # пришёл до записи
        time.sleep(0.3)
        generation = cache.generation()
        self._write(factory, "7700000201")  # коммит вне DECISION_TABLES: сброс
        assert cache.generation() == generation + 1
        gate.release.set()
        starter.join(10)
        waiter.join(10)

        assert results["waiter"] is results["starter"]
        first = results["waiter"]
        assert first.version == f"{BOOT_ID}:1"
        assert first.rate_classes[0] == "0"  # данные без записи
        # пул не стал текущим: следующий запрос собирает новый, уже с записью
        second = cache.get_pool(factory)
        assert second.version != first.version
        assert second.rate_classes[0] == "1"
        assert cache.get_pool(factory) is second

    def test_request_arriving_after_the_write_does_not_accept_the_older_build(self, watched):
        cache, gate, factory = watched
        results: dict = {}
        starter = _threaded(cache, factory, results, "starter")
        assert gate.started.acquire(timeout=5)
        self._write(factory, "7700000202")
        late = _threaded(cache, factory, results, "late")  # пришёл после записи, сборка началась до неё
        time.sleep(0.3)
        assert late.is_alive()
        gate.release.set()
        starter.join(10)
        late.join(10)

        assert results["starter"].rate_classes[0] == "0"
        assert results["late"] is not results["starter"]
        assert results["late"].version != results["starter"].version
        assert results["late"].rate_classes[0] == "1"
        assert gate.calls == 2
        assert cache.get_pool(factory) is results["late"]

    def test_decision_only_commit_keeps_the_label(self, watched):
        cache, gate, factory = watched
        gate.release.set()
        first = cache.get_pool(factory)
        generation = cache.generation()

        db = factory()
        try:
            mark_decision_write(db)
            db.execute(sa.delete(KpLineAgreement))
            db.commit()
        finally:
            db.close()

        assert cache.generation() == generation
        assert cache.get_pool(factory) is first

    def test_unmarked_write_to_the_decision_table_resets(self, watched):
        cache, gate, factory = watched
        gate.release.set()
        first = cache.get_pool(factory)

        db = factory()
        try:
            db.execute(sa.delete(KpLineAgreement))
            db.commit()
        finally:
            db.close()

        assert cache.get_pool(factory).version != first.version


# ---------------------------------------------------------------------------
#  Прогрев
# ---------------------------------------------------------------------------


class TestWarmUp:
    def test_request_during_warm_up_waits_on_the_lock_and_gets_the_warmed_pool(self):
        gate = Gate()
        cache = WorkPricesPoolCache(builder=gate)
        thread = cache.warm_in_background(lambda: None)
        assert thread.daemon
        assert gate.started.acquire(timeout=5)
        results: dict = {}
        waiter = _threaded(cache, lambda: None, results, "request")
        time.sleep(0.3)
        assert waiter.is_alive()
        gate.release.set()
        waiter.join(10)
        thread.join(10)

        assert gate.calls == 1
        assert results["request"] is cache.get_pool(lambda: None)

    def test_a_failed_warm_up_does_not_kill_the_process_and_the_next_request_builds(self):
        gate = Gate(hold=False, fail_first=1)
        cache = WorkPricesPoolCache(builder=gate)

        cache.warm_in_background(lambda: None).join(10)

        assert isinstance(cache.get_pool(lambda: None), WorkPricesPool)
        assert gate.calls == 2

    def test_lifespan_starts_the_warm_up_after_maintenance_only_when_maintenance_is_on(self, monkeypatch):
        from fastapi.testclient import TestClient

        import main

        fake = MagicMock()
        order = []
        monkeypatch.setattr(main, "work_prices_pool_cache", fake)
        monkeypatch.setattr(main, "run_startup_maintenance", lambda *a, **k: order.append("maintenance") or (0, 0))
        fake.warm_in_background.side_effect = lambda factory: order.append("warm")

        with TestClient(main.app):
            pass
        assert order == []  # в тестах обслуживание выключено, прогрева нет

        monkeypatch.setattr(settings, "RUN_STARTUP_MAINTENANCE", True)
        with TestClient(main.app):
            pass
        assert order == ["maintenance", "warm"]
        fake.warm_in_background.assert_called_once_with(main.PoolSessionLocal)


class TestDefaultBuilderEndToEnd:
    def test_real_build_through_the_cache_reads_committed_data(
        self, committing_db, committing_factories, committing_session_factory
    ):
        admin = committing_factories.UserFactory.create(role=UserRole.admin)
        world = World(committing_db, committing_factories, admin)
        family, variant, _, proposal = _scene(world)
        item = world.line(proposal, family=family, variant=variant)
        committing_db.commit()
        cache = WorkPricesPoolCache()

        pool = cache.get_pool(committing_session_factory)

        assert pool.version == f"{BOOT_ID}:1"
        assert [ln.position_item_id for ln in pool.lines] == [item.id]


class TestSnapshotDoesNotTouchTheSharedRatesCache:
    def test_build_crossing_a_write_does_not_leave_its_snapshot_in_the_shared_rates_cache(
        self, committing_session_factory, monkeypatch
    ):
        """Ставки сборки считаются внутри снимка напрямую: после записи общий кэш ставок
        описывает базу после записи, а не снимок сборки."""
        monkeypatch.setattr(settings, "TYPICAL_RATES_CACHE_TTL_S", 300)
        typical_rates_cache.invalidate()
        count = lambda db: db.execute(sa.select(sa.func.count()).select_from(Contractor)).scalar_one()  # noqa: E731
        seen: dict[int, int] = {}
        real_rates = lump_sum.load_typical_rates

        def tagged(db):
            rates = real_rates(db)
            seen[id(rates)] = count(db)
            return rates

        monkeypatch.setattr(lump_sum, "load_typical_rates", tagged)
        real_history = wl.load_history

        def history_then_write(db, **kw):
            result = real_history(db, **kw)  # первый оператор зафиксировал снимок
            other = committing_session_factory()
            try:
                other.add(_contractor("7700000301"))
                other.commit()  # слушатель сбрасывает typical_rates_cache
            finally:
                other.close()
            return result

        monkeypatch.setattr(wl, "load_history", history_then_write)

        wl.build_work_prices_pool(committing_session_factory, version="тест:1")

        with committing_session_factory() as fresh:
            now = count(fresh)
            rates = lump_sum.typical_rates(fresh)
        assert seen[id(rates)] == now

    def test_outside_the_snapshot_session_typical_rates_still_use_the_cache(self, committing_session_factory, monkeypatch):
        monkeypatch.setattr(settings, "TYPICAL_RATES_CACHE_TTL_S", 300)
        typical_rates_cache.invalidate()
        with committing_session_factory() as db:
            assert lump_sum.typical_rates(db) is lump_sum.typical_rates(db)


class TestWarmUpSwitch:
    def test_lifespan_does_not_warm_up_when_the_pool_cache_is_disabled(self, monkeypatch):
        from fastapi.testclient import TestClient

        import main

        fake = MagicMock()
        monkeypatch.setattr(main, "work_prices_pool_cache", fake)
        monkeypatch.setattr(main, "run_startup_maintenance", lambda *a, **k: (0, 0))
        monkeypatch.setattr(settings, "RUN_STARTUP_MAINTENANCE", True)
        monkeypatch.setattr(settings, "WORK_PRICES_POOL_ENABLED", False)

        with TestClient(main.app):
            pass

        fake.warm_in_background.assert_not_called()
