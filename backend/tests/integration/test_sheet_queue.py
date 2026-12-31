"""Очередь запросов модели по ведомости: подтверждение, захват с общим бюджетом, исходы
вызова, состояние для экрана, ответы в замечаниях и повтор (спека проверки ведомости §1,
§3.2, §4.3, §4.4, §9 пп. 8, 10, 11, 14).

Сеть не открывается: клиент модели поддельный. Все ведомости и названия вымышленные.
"""
from __future__ import annotations

import datetime as dt
import itertools
import json
import threading
import time
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

import services.sheet_check_runner as runner_module
from config import settings
from crud import sheet_words
from crud import sheets as crud_sheets
from database import get_db
from main import app
from models import (
    ObjectModel,
    SectionVolumeAttempt,
    SectionVolumeRequest,
    SemanticJob,
    SemanticJobAttempt,
    SemanticWorkerState,
    SheetCheck,
    SheetModelAttempt,
    SheetModelRequest,
    UserRole,
)
from services import sheet_view
from services.maintenance import run_startup_maintenance
from services.section_volume_runner import claim_section_request
from services.semantic_client import (
    BudgetAction,
    ModelResponse,
    PermanentModelError,
    ProviderBudgetError,
    TransientModelError,
)
from services.semantic_cost import budget_frees_at, spent_last_24h
from services.semantic_worker import claim_next
from services.sheet_check_runner import (
    CustomerNamesMissing,
    PartsMapRefresher,
    SheetCheckRunner,
    claim_sheet_request,
    pending_bodies,
    process_sheet_request,
    recover_sheet_requests,
)
from services.sheet_outgoing import build_outgoing
from services.sheet_parse import parse_sheet, rows_to_json
from tests.integration import test_section_volume_queue as sections
from tests.integration.test_semantic_queue_worker import (
    S as CATALOG_SETTINGS,
)
from tests.integration.test_semantic_queue_worker import (
    _expected_reserve,
    _lock_waiters,
    _pause,
    _rendered,
    _scene,
)
from tests.integration.test_sheets_api import API, _client, big_items
from tests.sheet_files import S as Section
from tests.sheet_files import W, book

pytestmark = pytest.mark.integration

TIMEOUT = 15
#: Без названий заказчика ничего не отправляется.
CUSTOMER = "Вымысел-Групп"
FIRST = 12

S = settings.model_copy(
    update={
        "RUN_SHEET_CHECK_WORKER": True,
        "SHEET_CHECK_CUSTOMER_NAMES": CUSTOMER,
        "SHEET_CHECK_PRICE_INPUT_PER_M": Decimal("2"),
        "SHEET_CHECK_PRICE_OUTPUT_PER_M": Decimal("10"),
        "SEMANTIC_DAILY_BUDGET_USD": Decimal("30"),
        "SEMANTIC_MAX_ATTEMPTS": 3,
        "SEMANTIC_CALL_TIMEOUT_S": 5,
    }
)


def _now() -> dt.datetime:
    """Чуть позже `now()` базы, которым ставится `next_attempt_at`."""
    return dt.datetime.now(dt.UTC) + dt.timedelta(minutes=1)


# ---------------------------------------------------------------------------
#  Мир и помощники
# ---------------------------------------------------------------------------


class World:
    def __init__(self, factory, f, client, user):
        self.factory, self.f, self.client, self.user = factory, f, client, user

    def make(self, *items, **form) -> int:
        response = self.client.post(
            API, files={"file": ("Ведомость пример.xlsx", book(*items))}, data=form
        )
        assert response.status_code == 201, response.text
        return response.json()["id"]

    def get(self, sheet_id: int) -> dict:
        response = self.client.get(f"{API}/{sheet_id}")
        assert response.status_code == 200, response.text
        return response.json()

    def window(self, sheet_id: int) -> dict:
        response = self.client.get(f"{API}/{sheet_id}/outgoing")
        assert response.status_code == 200, response.text
        return response.json()

    def hashes(self, sheet_id: int) -> list[str]:
        return [part["request_hash"] for part in self.window(sheet_id)["parts"]]

    def states(self, sheet_id: int) -> list[str]:
        return [part["state"] for part in self.window(sheet_id)["parts"]]

    def confirm(self, sheet_id: int, hashes=None):
        if hashes is None:
            data = self.window(sheet_id)
            hashes = [
                part["request_hash"]
                for part in data["parts"]
                if part["state"] in ("new", "outdated") and not part["blocked"]
            ]
        return self.client.post(f"{API}/{sheet_id}/model", json={"hashes": hashes})

    def confirmed(self, sheet_id: int, hashes=None) -> dict:
        response = self.confirm(sheet_id, hashes)
        assert response.status_code == 200, response.text
        return response.json()

    def retry(self, sheet_id: int, hashes):
        return self.client.post(f"{API}/{sheet_id}/model/retry", json={"hashes": hashes})

    def change(self, sheet_id: int, *, revision: int = 1, **body) -> dict:
        response = self.client.put(
            f"{API}/{sheet_id}/outgoing", json={"revision": revision, **body}
        )
        assert response.status_code == 200, response.text
        return response.json()

    def replace(self, sheet_id: int, *items, revision: int = 1):
        response = self.client.put(
            f"{API}/{sheet_id}/file",
            files={"file": ("Ведомость пример.xlsx", book(*items))},
            data={"revision": revision},
        )
        assert response.status_code == 200, response.text
        return response.json()

    def requests(self, sheet_id: int | None = None) -> list[SheetModelRequest]:
        with self.factory() as db:
            query = sa.select(SheetModelRequest).order_by(SheetModelRequest.id)
            if sheet_id is not None:
                query = query.where(SheetModelRequest.check_id == sheet_id)
            return list(db.scalars(query))

    def attempts(self) -> list[SheetModelAttempt]:
        with self.factory() as db:
            return list(db.scalars(sa.select(SheetModelAttempt).order_by(SheetModelAttempt.id)))

    def built(self, sheet_id: int):
        with self.factory() as db:
            return build_outgoing(db, db.get(SheetCheck, sheet_id), settings=S)

    def state(self, sheet_id: int, *, now=None, settings=S):
        with self.factory() as db:
            return crud_sheets.model_state(
                db, db.get(SheetCheck, sheet_id), settings=settings, now=now or _now()
            )

    def run(self, *script, now=None, settings=S) -> FakeClient:
        """Исполняет очередь, пока есть что захватывать."""
        client = FakeClient(*script)
        for _ in range(20):
            if not process_sheet_request(
                self.factory, client, settings=settings, now=now or _now()
            ):
                return client
        raise AssertionError("очередь не кончается")

    def execute(self, statement) -> None:
        with self.factory() as db:
            db.execute(statement)
            db.commit()

    def add(self, build) -> None:
        """Сущность, заведённая после подтверждения."""
        build(self.f)
        self.f.ContractorFactory._meta.sqlalchemy_session.commit()


def _finding(rows, was, now, *, kind="typo", field="name", why="так пишется") -> dict:
    return {"rows": rows, "kind": kind, "field": field, "was": was, "now": now, "why": why}


def _answer(*findings) -> str:
    return json.dumps({"findings": list(findings)}, ensure_ascii=False)


def _response(content=None, *, cost=Decimal("0.01")) -> ModelResponse:
    return ModelResponse(
        content=_answer() if content is None else content,
        actual_model="anthropic/claude-sonnet-5.6",
        provider=None,
        prompt_tokens=100,
        completion_tokens=50,
        cache_write_tokens=0,
        cached_tokens=0,
        cost_usd=cost,
    )


class FakeClient:
    def __init__(self, *script, probe=None):
        self.script = list(script)
        self.probe = probe
        self.calls: list[tuple[dict, float]] = []
        self._lock = threading.Lock()

    def complete(self, body, *, timeout_s):
        with self._lock:
            self.calls.append((body, timeout_s))
            item = self.script.pop(0) if self.script else _response()
        if self.probe is not None:
            self.probe()
        if isinstance(item, BaseException):
            raise item
        return item


def _refusal(resets_at=None) -> ProviderBudgetError:
    return ProviderBudgetError(
        "лимит провайдера", action=BudgetAction.pause, resets_at=resets_at
    )


def _user(user) -> SimpleNamespace:
    return SimpleNamespace(id=user.id, role=user.role, email=user.email)


@pytest.fixture
def world(committing_session_factory, committing_db, committing_factories, tmp_storage,
          monkeypatch):
    member = committing_factories.UserFactory.create(role=UserRole.member)
    committing_db.commit()
    user = _user(member)

    def override_get_db():
        with committing_session_factory() as db:
            yield db

    sheet_words.clear_cache()
    sheet_view.clear_cache()
    monkeypatch.setattr(settings, "SHEET_CHECK_CUSTOMER_NAMES", CUSTOMER)
    with _client(None, user, tmp_storage) as client:
        app.dependency_overrides[get_db] = override_get_db
        # после входа в клиент: lifespan не должен запускать настоящий поток
        monkeypatch.setattr(settings, "RUN_SHEET_CHECK_WORKER", True)
        yield World(committing_session_factory, committing_factories, client, user)
    sheet_words.clear_cache()
    sheet_view.clear_cache()


def _section(number: int, word: str, rows: int = 150, **kwargs) -> list:
    """Раздел статьи первого уровня: с него начинается новая часть."""
    return [
        Section(str(number), f"Раздел {word}", article="2. Котлован", **kwargs),
        *(W(f"Кладка {word} позиция {i}") for i in range(rows)),
    ]


def _parts(*words: str) -> list:
    return [item for number, word in enumerate(words, 1) for item in _section(number, word)]


ONE = (W("Вывоз мусра"), W("Кладка стен"))


def _rows_of(sheet: dict, rule: str) -> list[int]:
    return sorted(
        row["row_no"] for group in sheet["groups"] if group["rule"] == rule for row in group["rows"]
    )


# ---------------------------------------------------------------------------
#  Подтверждение
# ---------------------------------------------------------------------------


class TestConfirm:
    def test_every_new_part_is_queued_with_its_author(self, world):
        sheet_id = world.make(*_parts("альфа", "бета"))
        world.confirmed(sheet_id)
        rows = world.requests(sheet_id)
        built = world.built(sheet_id)
        assert [r.request_hash for r in rows] == [p.request_hash for p in built.parts]
        assert [r.body for r in rows] == [p.body for p in built.parts]
        assert {(r.status, r.attempts, r.confirmed_by) for r in rows} == {
            ("pending", 0, world.user.id)
        }
        assert world.states(sheet_id) == ["pending", "pending"]

    def test_word_hidden_between_the_window_and_sending_is_text_changed(self, world):
        sheet_id = world.make(*_parts("альфа", "бета"))
        seen = world.hashes(sheet_id)
        world.change(sheet_id, hide=["альфа"])
        response = world.confirm(sheet_id, seen)
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "text_changed"
        assert world.requests() == []

    @pytest.mark.parametrize("status", ["pending", "running", "done"])
    def test_confirming_again_queues_nothing(self, world, status):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        answer = {"findings": []} if status == "done" else None
        world.execute(sa.update(SheetModelRequest).values(status=status, answer=answer))
        before = [(r.id, r.status, r.confirmed_at) for r in world.requests()]
        world.confirmed(sheet_id, world.hashes(sheet_id))
        assert [(r.id, r.status, r.confirmed_at) for r in world.requests()] == before

    def test_outdated_returns_to_pending_in_the_same_row(self, world):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        first = world.requests()[0]
        world.execute(
            sa.update(SheetModelRequest).values(status="outdated", attempts=2)
        )
        other = world.f.UserFactory.create(role=UserRole.member)
        world.f.UserFactory._meta.sqlalchemy_session.commit()
        world.client.login(_user(other))
        world.confirmed(sheet_id)
        (row,) = world.requests()
        assert (row.id, row.status, row.attempts, row.confirmed_by) == (
            first.id, "pending", 0, other.id,
        )
        assert row.confirmed_at > first.confirmed_at

    def test_part_held_by_the_last_check_is_text_changed(self, world):
        sheet_id = world.make(W("Монтаж Северный", unit="Ветер", quantity=None))
        seen = world.hashes(sheet_id)
        world.add(lambda f: f.ContractorFactory.create(title="Северный Ветер"))
        assert world.hashes(sheet_id) == seen
        response = world.confirm(sheet_id, seen)
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "text_changed"
        assert world.requests() == []

    def test_a_part_the_person_has_not_seen_is_text_changed(self, world):
        sheet_id = world.make(*_parts("альфа", "бета"))
        response = world.confirm(sheet_id, world.hashes(sheet_id)[:1])
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "text_changed"
        assert world.requests() == []

    def test_worker_off_still_queues_and_calls_nobody(self, world, monkeypatch):
        sheet_id = world.make(*ONE)
        monkeypatch.setattr(settings, "RUN_SHEET_CHECK_WORKER", False)
        body = world.confirmed(sheet_id)["model"]
        assert (body["queued"], body["waiting_budget"], body["budget_frees_at"]) == (1, 0, None)
        assert body["worker_on"] is False
        assert [r.status for r in world.requests()] == ["pending"]
        assert world.attempts() == []

    def test_parts_waiting_for_the_worker_go_when_it_is_on(self, world, monkeypatch, fast):
        sheet_id = world.make(*ONE)
        monkeypatch.setattr(settings, "RUN_SHEET_CHECK_WORKER", False)
        world.confirmed(sheet_id)
        client = FakeClient()
        runner = _runner(world, client)
        runner.start()
        try:
            assert _wait_until(lambda: world.requests()[0].status == "done")
        finally:
            runner.stop(timeout_s=TIMEOUT)
        assert len(client.calls) == 1

    def test_confirmation_waits_for_a_file_being_replaced(self, world, monkeypatch):
        """Прежний текст не ставится в очередь, пока другой человек меняет файл."""
        sheet_id = world.make(*ONE)
        seen = world.hashes(sheet_id)
        real = crud_sheets.outdate_requests
        held, release = threading.Event(), threading.Event()

        def _hold(*args, **kwargs):
            result = real(*args, **kwargs)
            held.set()
            release.wait(TIMEOUT)
            return result

        monkeypatch.setattr(crud_sheets, "outdate_requests", _hold)
        codes: list[str] = []

        def _confirm():
            with world.factory() as db:
                try:
                    crud_sheets.confirm_parts(
                        db, sheet_id, hashes=seen, settings=S, user=world.user
                    )
                    codes.append("ok")
                except crud_sheets.SheetError as exc:
                    codes.append(exc.code)

        replacing = threading.Thread(
            target=world.replace, args=(sheet_id, W("Другая ведомость"))
        )
        confirming = threading.Thread(target=_confirm)
        waited = False
        replacing.start()
        try:
            assert held.wait(TIMEOUT)
            confirming.start()
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline and confirming.is_alive() and not waited:
                with world.factory() as observer:
                    waited = _lock_waiters(observer) >= 1
                time.sleep(0.05)
        finally:
            release.set()
            for thread in (replacing, confirming):
                if thread.ident is not None:
                    thread.join(TIMEOUT)
        assert waited and codes == ["text_changed"]
        assert world.requests() == []

    def test_missing_sheet(self, world):
        assert world.confirm(999999, ["0"]).status_code == 404
        assert world.retry(999999, ["0"]).status_code == 404


# ---------------------------------------------------------------------------
#  Перед отправкой
# ---------------------------------------------------------------------------


def _new_contractor(world, sheet_id):
    world.add(lambda f: f.ContractorFactory.create(title="Зелёный Мыс"))


def _rename_object(world, sheet_id):
    world.execute(sa.update(ObjectModel).values(title="Кладка"))


class TestBeforeSending:
    def _assert_not_sent(self, world):
        client = world.run()
        assert client.calls == []
        assert world.attempts() == []
        assert [r.status for r in world.requests()] == ["outdated"]

    def test_contractor_named_in_a_row_appears_after_confirmation(self, world):
        sheet_id = world.make(W("Кладка Зелёный Мыс"), W("Щит"))
        world.confirmed(sheet_id)
        _new_contractor(world, sheet_id)
        self._assert_not_sent(world)

    def test_object_renamed_after_confirmation(self, world):
        home = world.f.ObjectFactory.create(title="ЖК «Берег»")
        world.f.ObjectFactory._meta.sqlalchemy_session.commit()
        sheet_id = world.make(*ONE, object_id=str(home.id))
        world.confirmed(sheet_id)
        _rename_object(world, sheet_id)
        self._assert_not_sent(world)

    def test_release_removed_after_confirmation(self, world):
        world.add(lambda f: f.ContractorFactory.create(title="Фасад"))
        sheet_id = world.make(W("Фасад утеплить"), W("Щит"))
        admin = world.f.UserFactory.create(role=UserRole.admin)
        world.f.UserFactory._meta.sqlalchemy_session.commit()
        world.client.login(_user(admin))
        record = world.window(sheet_id)["releasable"][0]
        body = {key: record[key] for key in ("kind", "text", "rows_hash")}
        released = world.client.post(
            f"{API}/{sheet_id}/outgoing/release", json={"revision": 1, **body}
        )
        assert released.status_code == 200, released.text
        world.confirmed(sheet_id)
        with world.factory() as db:
            db.execute(sa.text("DELETE FROM sheet_dictionary_releases"))
            db.commit()
        self._assert_not_sent(world)

    def test_same_hash_but_the_body_is_held_by_the_last_check(self, world):
        sheet_id = world.make(W("Монтаж Северный", unit="Ветер", quantity=None))
        world.confirmed(sheet_id)
        hashes = world.hashes(sheet_id)
        world.add(lambda f: f.ContractorFactory.create(title="Северный Ветер"))
        assert world.hashes(sheet_id) == hashes
        response = world.confirm(sheet_id, hashes)
        assert response.status_code == 409
        self._assert_not_sent(world)
        with world.factory() as db:
            assert spent_last_24h(db, now=_now()) == 0

    def test_retry_of_a_body_held_by_the_last_check_is_text_changed(self, world):
        sheet_id = world.make(W("Монтаж Северный", unit="Ветер", quantity=None))
        world.confirmed(sheet_id)
        world.run(PermanentModelError("нет"))
        hashes = world.hashes(sheet_id)
        world.add(lambda f: f.ContractorFactory.create(title="Северный Ветер"))
        response = world.retry(sheet_id, hashes)
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "text_changed"
        assert [r.status for r in world.requests()] == ["outdated"]

    def test_client_gets_exactly_the_body_built_at_the_claim(self, world):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        world.execute(sa.update(SheetModelRequest).values(body={"stale": True}))
        client = world.run()
        (body, timeout_s), = client.calls
        assert body == world.built(sheet_id).parts[0].body
        assert timeout_s == 5
        assert world.requests()[0].body == body

    def test_provider_is_called_outside_any_transaction(self, world):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        seen = {}

        def _probe():
            with world.factory() as other:
                other.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                request = other.execute(
                    sa.select(SheetModelRequest).with_for_update(nowait=True)
                ).scalar_one()
                attempt = other.execute(sa.select(SheetModelAttempt)).scalar_one()
                other.execute(sa.select(SemanticWorkerState).with_for_update(nowait=True)).all()
                other.execute(sa.select(SheetCheck.id).with_for_update(nowait=True)).all()
                seen.update(status=request.status, finished=attempt.finished_at)
                other.rollback()

        client = FakeClient(probe=_probe)
        assert process_sheet_request(world.factory, client, settings=S, now=_now())
        assert seen == {"status": "running", "finished": None}


class TestBuildOutsideTheLock:
    def test_the_text_is_never_built_under_the_worker_lock(self, world, monkeypatch):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        sheet_view.clear_cache()
        real = sheet_view.build_outgoing
        free = []

        def _probe(db, check, **kwargs):
            with world.factory() as other:
                other.execute(sa.text("SET LOCAL lock_timeout = '2s'"))
                other.execute(sa.select(SemanticWorkerState).with_for_update(nowait=True)).all()
                other.rollback()
            free.append(True)
            return real(db, check, **kwargs)

        monkeypatch.setattr(sheet_view, "build_outgoing", _probe)
        client = world.run()
        assert free and len(client.calls) == 1

    def test_input_changed_between_the_build_and_the_lock(self, world, monkeypatch):
        """Сборка заранее устарела к захвату: уходит текст, собранный заново."""
        home = world.f.ObjectFactory.create(title="Берег")
        world.f.ObjectFactory._meta.sqlalchemy_session.commit()
        sheet_id = world.make(W("Забор Причал"), object_id=str(home.id))
        world.confirmed(sheet_id)
        real = runner_module._prebuild
        done = []

        def _then_change(db, **kwargs):
            real(db, **kwargs)
            if not done:
                done.append(True)
                world.execute(sa.update(ObjectModel).values(title="Причал"))

        monkeypatch.setattr(runner_module, "_prebuild", _then_change)
        client = world.run()
        assert client.calls == [] and world.attempts() == []
        assert [r.status for r in world.requests()] == ["outdated"]


def _mutate_setting(name, value):
    def apply(db, check, cfg):
        return cfg.model_copy(update={name: value})

    return apply


def _sql(statement, **params):
    def apply(db, check, cfg):
        db.execute(sa.text(statement), params)
        return cfg

    return apply


def _attribute(name, value):
    def apply(db, check, cfg):
        setattr(check, name, value)
        db.flush()
        return cfg

    return apply


def _rows_change(db, check, cfg):
    check.rows = [dict(check.rows[0], title="Другое"), *check.rows[1:]]
    db.flush()
    return cfg


def _lot_change(db, check, cfg):
    check.layout = dict(check.layout, lot="Лот №2_Дальний")
    db.flush()
    return cfg


def _factory(name, **values):
    def apply(db, check, cfg):
        from tests import factories as f

        previous = f.UserFactory._meta.sqlalchemy_session
        f._register_session(db)
        getattr(f, name).create(**values)
        db.flush()
        f._register_session(previous)
        return cfg

    return apply


def _release(db, check, cfg):
    db.execute(
        sa.text(
            "INSERT INTO sheet_dictionary_releases (check_id, entry_kind, entry_text, revision,"
            " rows_hash, released_by) VALUES (:id, 'object', 'берег', 1, 'h', :user)"
        ),
        {"id": check.id, "user": check.uploaded_by},
    )
    return cfg


INPUTS = {
    "revision": _attribute("revision", 2),
    "rows": _rows_change,
    "file": _attribute("file_sha256", "1" * 64),
    "sheet": _attribute("sheet_name", "Другой"),
    "lot": _lot_change,
    "object": _attribute("object_id", None),
    "object_title": _sql("UPDATE objects SET title = 'Дальний'"),
    "object_address": _sql("UPDATE objects SET address = 'Новая улица, 1'"),
    "hidden": _attribute("hidden_words", ["Кладка"]),
    "skipped": _attribute("skipped_rows", [[[], "Кладка стен", "шт", None]]),
    "release": _release,
    "dict_object": _factory("ObjectFactory", title="Выдуманный объект"),
    "dict_contractor": _factory("ContractorFactory", title="Выдуманный подрядчик"),
    "dict_contract": _factory("ContractFactory", contract_number="ВД-1"),
    "dict_tender": _factory("TenderFactory", tender_number="ВТ-1"),
    "work_types": _factory("WorkTypeFactory", title="Выдуманный вид"),
    "customer": _mutate_setting("SHEET_CHECK_CUSTOMER_NAMES", "Выдумка"),
    "model": _mutate_setting("SHEET_CHECK_MODEL", "x/y"),
    "max_tokens": _mutate_setting("SHEET_CHECK_MAX_TOKENS", 100),
    "effort": _mutate_setting("SHEET_CHECK_REASONING_EFFORT", "low"),
    "price_input": _mutate_setting("SHEET_CHECK_PRICE_INPUT_PER_M", Decimal("3")),
    "price_output": _mutate_setting("SHEET_CHECK_PRICE_OUTPUT_PER_M", Decimal("11")),
}


@pytest.mark.parametrize("name", sorted(INPUTS))
def test_every_input_of_the_assembly_changes_its_fingerprint(world, name):
    home = world.f.ObjectFactory.create(title="Берег", address="Примерная улица, 5")
    world.f.ObjectFactory._meta.sqlalchemy_session.commit()
    sheet_id = world.make(*ONE, object_id=str(home.id))
    with world.factory() as db:
        check = db.get(SheetCheck, sheet_id)
        before = sheet_view.input_key(db, check, settings=S)
        cfg = INPUTS[name](db, check, S)
        assert sheet_view.input_key(db, check, settings=cfg) != before
        db.rollback()


# ---------------------------------------------------------------------------
#  Ответ модели в замечаниях
# ---------------------------------------------------------------------------


def _no_names(value=""):
    return S.model_copy(update={"SHEET_CHECK_CUSTOMER_NAMES": value})


@pytest.mark.parametrize("names", ["", "   ", " , ,, ", "-, .;"])
class TestWithoutCustomerNames:
    def test_nothing_is_claimed_and_nothing_is_outdated(self, world, names):
        sheet_id = _queued(world, *ONE)
        assert world.run(settings=_no_names(names)).calls == []
        assert _relay(world, world.hashes(sheet_id), settings=_no_names(names)).calls == []
        assert world.attempts() == []
        assert [r.status for r in world.requests()] == ["pending"]
        state = world.state(sheet_id, settings=_no_names(names))
        assert state.customer_names_missing
        assert (state.queued, state.waiting_budget) == (1, 0)
        with world.factory() as db, pytest.raises(CustomerNamesMissing):
            pending_bodies(db, settings=_no_names(names), now=_now())

    def test_confirm_and_retry_are_refused_and_the_window_says_why(
        self, world, monkeypatch, names
    ):
        sheet_id = world.make(*ONE)
        monkeypatch.setattr(settings, "SHEET_CHECK_CUSTOMER_NAMES", names)
        assert world.window(sheet_id)["customer_names_missing"] is True
        assert world.get(sheet_id)["model"]["customer_names_missing"] is True
        for call in (world.confirm, world.retry):
            response = call(sheet_id, world.hashes(sheet_id))
            assert response.status_code == 409
            assert response.json()["detail"]["code"] == "customer_names_missing"
        assert world.requests() == []


class TestOneAssembly:
    def test_concurrent_callers_assemble_once(self, world, monkeypatch):
        sheet_id = world.make(*ONE)
        sheet_view.clear_cache()
        real = sheet_view.build_outgoing
        calls: list = []

        def _slow(db, check, **kwargs):
            calls.append(check.id)
            time.sleep(0.5)
            return real(db, check, **kwargs)

        monkeypatch.setattr(sheet_view, "build_outgoing", _slow)
        results: list = []

        def _assemble():
            with world.factory() as db:
                check = db.get(SheetCheck, sheet_id)
                results.append(sheet_view.cached_outgoing(db, check, settings=S))

        threads = [threading.Thread(target=_assemble, daemon=True) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(TIMEOUT)
        assert len(results) == 4 and calls == [sheet_id]

    @pytest.mark.parametrize("cleared", [False, True])
    def test_two_texts_of_one_sheet_do_not_share_the_stock_at_once(
        self, world, monkeypatch, cleared
    ):
        """Запас ответов меняется по ходу сборки: вторая сборка ведомости ждёт первую, даже
        если текст другой или память сбросили посреди сборки."""
        sheet_id = world.make(*ONE)
        sheet_view.clear_cache()
        real = sheet_view.build_outgoing
        inside, go = threading.Event(), threading.Event()
        busy: set[int] = set()
        overlaps: list = []

        def _held(db, check, *, checks, **kwargs):
            overlaps.append(id(checks) in busy or bool(busy))
            busy.add(id(checks))
            inside.set()
            assert go.wait(TIMEOUT)
            try:
                return real(db, check, checks=checks, **kwargs)
            finally:
                busy.discard(id(checks))

        monkeypatch.setattr(sheet_view, "build_outgoing", _held)
        results: dict[str, object] = {}

        def _assemble(name):
            with world.factory() as db:
                check = db.get(SheetCheck, sheet_id)
                results[name] = sheet_view.cached_outgoing(db, check, settings=S)

        first = threading.Thread(target=_assemble, args=("first",), daemon=True)
        first.start()
        assert inside.wait(TIMEOUT)
        world.execute(
            sa.update(SheetCheck).where(SheetCheck.id == sheet_id).values(hidden_words=["Вывоз"])
        )
        if cleared:
            sheet_view.clear_cache()
        second = threading.Thread(target=_assemble, args=("second",), daemon=True)
        second.start()
        second.join(0.5)
        go.set()
        for thread in (first, second):
            thread.join(TIMEOUT)
        assert len(overlaps) >= 2 and not any(overlaps)
        assert results["second"] == world.built(sheet_id)
        assert results["second"].hidden["Вывоз"]

    def test_parts_map_keeps_the_fingerprint_of_the_accepted_assembly(
        self, world, monkeypatch
    ):
        sheet_id = world.make(*ONE)
        sheet_view.clear_cache()
        real = sheet_view.build_outgoing
        calls: list = []

        def _changed_meanwhile(db, check, **kwargs):
            built = real(db, check, **kwargs)
            calls.append(check.id)
            if len(calls) == 1:
                world.add(lambda f: f.ContractorFactory.create(title="Выдуманный подрядчик"))
            return built

        monkeypatch.setattr(sheet_view, "build_outgoing", _changed_meanwhile)
        with world.factory() as db:
            check = db.get(SheetCheck, sheet_id)
            sheet_view.parts_of(db, check, settings=S)
            assert calls == [sheet_id] * 2
            assert check.parts_map["shared"] == sheet_view.shared_key(db)

    @pytest.mark.parametrize("module", ["sheet_decisions.py", "sheet_parse.py"])
    def test_code_version_covers_what_the_assembly_calls(self, monkeypatch, module):
        read: list[str] = []
        real = Path.read_bytes

        def _spy(path):
            read.append(path.name)
            return real(path)

        monkeypatch.setattr(Path, "read_bytes", _spy)
        sheet_view._code_version()
        assert module in read


class TestAnswers:
    def _checked(self, world, *items, **answer_of):
        sheet_id = world.make(*items)
        world.confirmed(sheet_id)
        world.run(_response(_answer(_finding([1], "мусра", "мусора"))))
        return sheet_id

    def test_finding_is_seen_in_the_check_the_list_and_the_counts(self, world):
        sheet_id = self._checked(world, *ONE)
        sheet = world.get(sheet_id)
        assert _rows_of(sheet, "typo") == [FIRST]
        assert sheet["counts"]["typos"] == 1
        (listed,) = world.client.get(API).json()
        assert listed["counts"] == sheet["counts"]

    def test_the_list_counts_from_slim_rows_the_same_as_the_check(self, world):
        sheet_id = self._checked(world, *ONE)
        sheet = world.get(sheet_id)
        sheet_view.clear_cache()
        (listed,) = world.client.get(API).json()
        assert listed["counts"] == sheet["counts"]

    def test_the_list_counts_decided_model_findings_like_the_check(self, world):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        world.run(
            _response(
                _answer(
                    _finding([1], "мусра", "мусора"),
                    _finding([2], "стен", "", kind="question"),
                )
            )
        )
        sheet = world.get(sheet_id)
        assert (sheet["counts"]["typos"], sheet["counts"]["questions"]) == (1, 1)
        for found in [g for g in sheet["groups"] if g["kind"] in ("typo", "question")]:
            response = world.client.post(
                f"{API}/{sheet_id}/decisions",
                json={"items": [found["rows"][0]["key"]], "action": "keep", "revision": 1},
            )
            assert response.status_code == 200, response.text
        counts = response.json()["counts"]
        assert (counts["typos"], counts["questions"]) == (0, 0)
        sheet_view.clear_cache()
        (listed,) = world.client.get(API).json()
        assert listed["counts"] == counts

    def test_two_parts_with_the_same_typo_are_one_group(self, world):
        sheet_id = world.make(
            *[
                item
                for number, word in ((1, "альфа"), (2, "бета"))
                for item in (
                    Section(str(number), f"Раздел {word}", article="2. Котлован"),
                    W("Вывоз мусра"),
                    *(W(f"Кладка {word} позиция {i}") for i in range(200)),
                )
            ]
        )
        world.confirmed(sheet_id)
        answer = _response(_answer(_finding([2], "мусра", "мусора")))
        world.run(answer, answer)
        sheet = world.get(sheet_id)
        (group,) = (g for g in sheet["groups"] if g["rule"] == "typo")
        assert [row["row_no"] for row in group["rows"]] == [FIRST + 1, FIRST + 203]

    def test_inserted_row_keeps_the_answer_and_the_decision(self, world):
        first = _section(1, "альфа", 150)
        second = [
            Section("2", "Раздел бета", article="2. Котлован"),
            W("Вывоз мусра"),
            *(W(f"Кладка бета позиция {i}") for i in range(150)),
        ]
        sheet_id = world.make(*first, *second)
        world.confirmed(sheet_id)
        world.run(_response(), _response(_answer(_finding([2], "мусра", "мусора"))))
        sheet = world.get(sheet_id)
        old_row = FIRST + len(first) + 1
        (group,) = (g for g in sheet["groups"] if g["rule"] == "typo")
        assert [row["row_no"] for row in group["rows"]] == [old_row]
        decided = world.client.post(
            f"{API}/{sheet_id}/decisions",
            json={"items": [group["rows"][0]["key"]], "action": "accept", "revision": 1},
        )
        assert decided.status_code == 200, decided.text

        world.replace(sheet_id, first[0], W("Новая строка"), *first[1:], *second)
        assert world.states(sheet_id)[1] == "done"
        sheet = world.get(sheet_id)
        assert sheet["model"]["needs_confirm"] == 1 and sheet["model"]["done"] == 1
        (group,) = (g for g in sheet["groups"] if g["rule"] == "typo")
        (row,) = group["rows"]
        assert row["row_no"] == old_row + 1 and row["decision"]["action"] == "accept"
        assert len(world.requests()) == 2 and len(world.attempts()) == 2
        data = world.client.get(f"{API}/{sheet_id}/file").content
        cells = _cells(data)
        assert cells[f"D{old_row + 1}"] == "Вывоз мусора"
        assert cells[f"D{old_row}"] == "Раздел бета"

    def test_an_accepted_question_reopens_when_the_model_offers_another_value(self, world):
        def ask(now):
            return _response(_answer(_finding([1], "50 мм", now, kind="question")))

        def decide(action, value=None, revision=1):
            (group,) = (
                g for g in world.get(sheet_id)["groups"] if g["rule"] == "question"
            )
            body = {
                "items": [group["rows"][0]["key"]], "action": action, "value": value,
                "revision": revision,
            }
            response = world.client.post(f"{API}/{sheet_id}/decisions", json=body)
            assert response.status_code == 200, response.text
            return body["items"]

        def question():
            sheet = world.get(sheet_id)
            sheet_view.clear_cache()
            (listed,) = world.client.get(API).json()
            assert listed["counts"] == sheet["counts"]
            (group,) = (g for g in sheet["groups"] if g["rule"] == "question")
            return group["rows"][0], sheet["counts"]["questions"]

        def cell():
            return _cells(world.client.get(f"{API}/{sheet_id}/file").content)[f"D{FIRST}"]

        sheet_id = world.make(W("Слой 50 мм"), W("Щит"))
        world.confirmed(sheet_id)
        world.run(ask("60 мм"))
        key = decide("accept")
        assert question()[1] == 0 and cell() == "Слой 60 мм"

        world.replace(sheet_id, W("Слой 50 мм"), W("Щит новый"))
        world.confirmed(sheet_id)
        world.run(ask("70 мм"))
        row, still_open = question()
        assert [row["key"]] == key  # ключ прежний, а предлагают другое
        assert row["decision"] is None and still_open == 1
        assert cell() == "Слой 50 мм"

        decide("accept", revision=2)
        assert question()[1] == 0 and cell() == "Слой 70 мм"

        # «Оставить» и свой ответ от предложения не зависят.
        decide("keep", revision=2)
        world.replace(sheet_id, W("Слой 50 мм"), W("Щит третий"), revision=2)
        world.confirmed(sheet_id)
        world.run(ask("80 мм"))
        assert question()[0]["decision"]["action"] == "keep"

    def test_two_identical_parts_share_one_request_and_price(self, world):
        def part():
            return [
                Section("1", "Раздел альфа", article="2. Котлован"),
                W("Вывоз мусра"),
                *(W(f"Кладка позиция {i}") for i in range(150)),
            ]

        sheet_id = world.make(*part(), *part())
        window = world.window(sheet_id)
        assert len(set(world.hashes(sheet_id))) == 1 and len(window["parts"]) == 2
        assert window["totals"]["price_usd"] == window["parts"][0]["price_usd"]
        world.confirmed(sheet_id)
        world.execute(sa.update(SheetModelRequest).values(status="outdated"))
        state = world.state(sheet_id)
        assert (state.total, state.needs_confirm) == (2, 2)
        assert state.price_usd.quantize(Decimal("0.0001")) == Decimal(
            window["parts"][0]["price_usd"]
        )
        world.confirmed(sheet_id)
        client = world.run(_response(_answer(_finding([2], "мусра", "мусора"))))
        assert len(client.calls) == 1 == len(world.requests()) == len(world.attempts())
        assert world.state(sheet_id).done == 2
        sheet = world.get(sheet_id)
        (group,) = (g for g in sheet["groups"] if g["rule"] == "typo")
        rows = group["rows"]
        assert [r["row_no"] for r in rows] == [FIRST + 1, FIRST + 153]
        assert rows[0]["key"] != rows[1]["key"]
        decided = world.client.post(
            f"{API}/{sheet_id}/decisions",
            json={"items": [rows[0]["key"]], "action": "accept", "revision": 1},
        )
        (group,) = (g for g in decided.json()["groups"] if g["rule"] == "typo")
        assert [r["decision"] is not None for r in group["rows"]] == [True, False]

    def test_the_answer_comes_back_when_the_text_returns(self, world):
        sheet_id = self._checked(world, *ONE)
        world.replace(sheet_id, W("Совсем другая ведомость"))
        sheet = world.get(sheet_id)
        assert _rows_of(sheet, "typo") == []
        assert [r.status for r in world.requests()] == ["done"]
        world.replace(sheet_id, *ONE, revision=2)
        assert _rows_of(world.get(sheet_id), "typo") == [FIRST]

    def test_answer_that_came_after_the_replacement_is_not_shown(self, world):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        client = FakeClient(
            _response(_answer(_finding([1], "мусра", "мусора"))),
            probe=lambda: world.replace(sheet_id, W("Вывоз мусра"), W("Другая строка")),
        )
        assert process_sheet_request(world.factory, client, settings=S, now=_now())
        assert [r.status for r in world.requests()] == ["done"]
        assert _rows_of(world.get(sheet_id), "typo") == []

    def test_replacement_outdates_waiting_and_failed_in_the_same_transaction(
        self, world, monkeypatch
    ):
        sheet_id = world.make(*_parts("альфа", "бета", "гамма"))
        world.confirmed(sheet_id)
        rows = world.requests()
        world.execute(
            sa.update(SheetModelRequest)
            .where(SheetModelRequest.id == rows[1].id)
            .values(status="failed")
        )
        world.execute(
            sa.update(SheetModelRequest)
            .where(SheetModelRequest.id == rows[2].id)
            .values(status="done", answer={"findings": []})
        )
        world.replace(sheet_id, W("Другая ведомость"))
        assert [r.status for r in world.requests()] == ["outdated", "outdated", "done"]

    def test_failed_replacement_outdates_nothing(self, world, monkeypatch):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        real = sheet_view.load_view
        calls = []

        def _broken(db, check, **kwargs):
            calls.append(1)
            if len(calls) > 1:
                raise RuntimeError("сбой после смены файла")
            return real(db, check, **kwargs)

        monkeypatch.setattr(sheet_view, "load_view", _broken)
        with pytest.raises(RuntimeError):
            world.replace(sheet_id, W("Другая ведомость"))
        assert [r.status for r in world.requests()] == ["pending"]

    @pytest.mark.parametrize("path", ["hide", "skip", "target"])
    def test_changing_the_text_outdates_at_once(self, world, path):
        sheet_id = world.make(W("Забор Дальний"), W("Щит"))
        world.confirmed(sheet_id)
        if path == "hide":
            world.change(sheet_id, hide=["Забор"])
        elif path == "skip":
            world.change(sheet_id, skip=[FIRST])
        else:
            home = world.f.ObjectFactory.create(title="Дальний")
            world.f.ObjectFactory._meta.sqlalchemy_session.commit()
            response = world.client.put(
                f"{API}/{sheet_id}/target", json={"object_id": home.id}
            )
            assert response.status_code == 200, response.text
        assert [r.status for r in world.requests()] == ["outdated"]
        assert world.get(sheet_id)["model"]["needs_confirm"] == 1


def _cells(data: bytes) -> dict:
    import io

    import openpyxl

    sheet = openpyxl.load_workbook(io.BytesIO(data)).active
    return {c.coordinate: c.value for row in sheet.iter_rows() for c in row if c.value is not None}


# ---------------------------------------------------------------------------
#  Последняя сборка частей (parts_map)
# ---------------------------------------------------------------------------


def _count_builds(monkeypatch) -> list:
    calls: list = []
    real = sheet_view.build_outgoing

    def _spy(db, check, **kwargs):
        calls.append(check.id)
        return real(db, check, **kwargs)

    monkeypatch.setattr(sheet_view, "build_outgoing", _spy)
    return calls


class TestPartsMap:
    def _checked(self, world):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        world.run(_response(_answer(_finding([1], "мусра", "мусора"))))
        world.get(sheet_id)
        return sheet_id

    def _stored(self, world, sheet_id):
        with world.factory() as db:
            return db.get(SheetCheck, sheet_id).parts_map

    def test_stored_with_hashes_rows_and_inputs(self, world):
        sheet_id = self._checked(world)
        stored = self._stored(world, sheet_id)
        part = world.built(sheet_id).parts[0]
        assert [(p["hash"], p["rows"]) for p in stored["parts"]] == [
            (part.request_hash, list(part.row_nos))
        ]
        assert stored["own"] and stored["shared"]

    def test_after_restart_nothing_is_built(self, world, monkeypatch):
        sheet_id = self._checked(world)
        sheet_view.clear_cache()
        calls = _count_builds(monkeypatch)
        world.client.get(API)
        world.get(sheet_id)
        assert calls == []

    def test_dictionary_change_list_keeps_the_last_assembly_the_check_renews(
        self, world, monkeypatch
    ):
        sheet_id = self._checked(world)
        before = self._stored(world, sheet_id)
        world.add(lambda f: f.ContractorFactory.create(title="Выдуманный подрядчик"))
        sheet_view.clear_cache()
        calls = _count_builds(monkeypatch)
        (listed,) = world.client.get(API).json()
        assert calls == [] and listed["counts"]["typos"] == 1
        world.get(sheet_id)
        assert calls == [sheet_id]
        assert self._stored(world, sheet_id)["shared"] != before["shared"]

    def test_own_input_change_makes_the_list_rebuild(self, world, monkeypatch):
        sheet_id = self._checked(world)
        world.execute(sa.update(SheetCheck).values(hidden_words=["мусра"]))
        sheet_view.clear_cache()
        calls = _count_builds(monkeypatch)
        (listed,) = world.client.get(API).json()
        assert calls == [sheet_id] and listed["counts"]["typos"] == 0

    def test_no_answers_no_assembly_in_the_list(self, world, monkeypatch):
        sheet_id = world.make(*ONE)
        world.confirmed(sheet_id)
        sheet_view.clear_cache()
        calls = _count_builds(monkeypatch)
        world.client.get(API)
        assert calls == []

    def _refreshed(self, world, monkeypatch, until):
        monkeypatch.setattr(runner_module, "REFRESH_INTERVAL_S", 0.05)
        refresher = PartsMapRefresher(
            world.factory,
            settings=S.model_copy(update={"RUN_SHEET_CHECK_WORKER": False}),
        )
        refresher.start()
        try:
            return _wait_until(until)
        finally:
            refresher.stop(timeout_s=TIMEOUT)

    def test_list_drops_a_dead_finding_with_the_worker_off_and_no_visit(
        self, world, monkeypatch
    ):
        home = world.f.ObjectFactory.create(title="Дальний")
        world.f.ObjectFactory._meta.sqlalchemy_session.commit()
        sheet_id = world.make(W("Вывоз мусра Зелёный Мыс"), W("Щит"), object_id=str(home.id))
        world.confirmed(sheet_id)
        world.run(_response(_answer(_finding([1], "мусра", "мусора"))))
        monkeypatch.setattr(settings, "RUN_SHEET_CHECK_WORKER", False)

        def typos():
            (listed,) = world.client.get(API).json()
            return listed["counts"]["typos"]

        world.get(sheet_id)
        assert typos() == 1
        _new_contractor(world, sheet_id)  # строка теперь задержана, части с ответом больше нет
        assert self._refreshed(world, monkeypatch, lambda: typos() == 0)
        assert world.get(sheet_id)["counts"]["typos"] == 0

    def test_a_sheet_that_fails_to_build_does_not_hold_the_others(self, world, monkeypatch):
        broken, good = self._checked(world), self._checked(world)
        before = self._stored(world, good)
        world.add(lambda f: f.ContractorFactory.create(title="Выдуманный подрядчик"))
        real = sheet_view.build_outgoing

        def _fails(db, check, **kwargs):
            if check.id == broken:
                raise RuntimeError("не собралась")
            return real(db, check, **kwargs)

        monkeypatch.setattr(sheet_view, "build_outgoing", _fails)
        assert self._refreshed(
            world, monkeypatch, lambda: self._stored(world, good)["shared"] != before["shared"]
        )

    def test_known_words_are_read_before_the_window_needs_them(self, world, monkeypatch):
        reads = []
        real = sheet_words._read
        monkeypatch.setattr(sheet_words, "_read", lambda db: reads.append(1) or real(db))
        now = _now()
        with world.factory() as db:
            sheet_words.warm(db, now=now)
            sheet_words.warm(db, now=now + dt.timedelta(minutes=54))
            assert len(reads) == 1
            sheet_words.warm(db, now=now + dt.timedelta(minutes=56))
            assert len(reads) == 2
            sheet_words.known_words(
                db, own_objects=frozenset(), now=now + dt.timedelta(minutes=100)
            )
            assert len(reads) == 2


# ---------------------------------------------------------------------------
#  Скорость (§9 п. 14) на ведомостях с ответами
# ---------------------------------------------------------------------------


class TestSpeedWithAnswers:
    def test_check_and_list(self, world):
        data = book(*big_items())
        response = world.client.post(API, files={"file": ("Ведомость.xlsx", data)})
        assert response.status_code == 201
        first = response.json()["id"]
        built = world.built(first)
        answers = {
            part.request_hash: {
                "findings": [_finding([n], "Работа", "Раббота") for n in range(1, 40, 4)]
            }
            for part in built.parts
        }
        parsed = parse_sheet(data, None)
        # Сборка уже сохранена, как после подтверждения: без неё мерился бы не список.
        with world.factory() as db:
            sheet_view.parts_of(db, db.get(SheetCheck, first), settings=settings)
            sheet_view.save_parts_maps(db)
        with world.factory() as db:
            stored = db.get(SheetCheck, first)
            assert stored.parts_map is not None
            for n in range(49):
                db.add(
                    SheetCheck(
                        filename=f"Ведомость {n}.xlsx",
                        file_key="0" * 32,
                        file_sha256=stored.file_sha256,
                        size_bytes=len(data),
                        sheet_name=parsed.sheet_name,
                        layout=parsed.layout,
                        rows=rows_to_json(parsed.rows),
                        parts_map=stored.parts_map,
                        uploaded_by=world.user.id,
                    )
                )
            db.flush()
            for check_id in db.scalars(sa.select(SheetCheck.id)).all():
                for part in built.parts:
                    db.add(
                        SheetModelRequest(
                            check_id=check_id,
                            request_hash=part.request_hash,
                            body={},
                            status="done",
                            answer=answers[part.request_hash],
                            confirmed_by=world.user.id,
                            confirmed_at=sa.func.now(),
                        )
                    )
            db.commit()

        sheet_view.clear_cache()
        started = time.perf_counter()
        sheet = world.get(first)
        opened = time.perf_counter() - started
        started = time.perf_counter()
        world.get(first)
        again = time.perf_counter() - started
        assert sheet["counts"]["typos"] > 0

        sheet_view.clear_cache()
        started = time.perf_counter()
        listed = world.client.get(API).json()
        first_list = time.perf_counter() - started
        started = time.perf_counter()
        world.client.get(API)
        second_list = time.perf_counter() - started
        assert len(listed) == 50 and all(item["counts"]["typos"] > 0 for item in listed)
        print(f"check {opened:.2f}/{again:.2f} list {first_list:.2f}/{second_list:.2f}")
        assert opened <= 4 and again <= 1, (opened, again)
        # Порог брифа — 4 с; здесь запас на раннер CI.
        assert first_list <= 8 and second_list <= 0.5, (first_list, second_list)


# ---------------------------------------------------------------------------
#  Бюджет
# ---------------------------------------------------------------------------


def _spend(world, amount, *, started, cost=True, finished=True) -> None:
    with world.factory() as db:
        db.add(
            SheetModelAttempt(
                reserve_usd=amount,
                cost_usd=amount if cost else None,
                started_at=started,
                finished_at=started if finished else None,
            )
        )
        db.commit()


def _queued(world, *items) -> int:
    sheet_id = world.make(*(items or ONE))
    world.confirmed(sheet_id)
    return sheet_id


def _reserve(world, sheet_id) -> Decimal:
    return world.built(sheet_id).parts[0].reserve_usd


def _claim(world, *, budget=Decimal("30"), now=None):
    cfg = S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": budget})
    with world.factory() as db:
        return claim_sheet_request(db, settings=cfg, now=now or _now())


@pytest.mark.parametrize("sheet_first", [True, False])
@pytest.mark.parametrize("other", ["catalog", "sections"])
def test_one_reserve_left_gives_exactly_one_attempt(world, other, sheet_first):
    """Первый захват стоит после чтения расхода, второй обязан ждать замок состояния."""
    sheet_id = _queued(world)
    sheet_reserve = _reserve(world, sheet_id)
    db = world.f.UserFactory._meta.sqlalchemy_session
    if other == "catalog":
        scene = _scene(db, world.f)
        db.commit()
        other_reserve = _expected_reserve(_rendered(db, scene.context_ids[0]))
    else:
        section_world = sections.World(db, world.f)
        request = sections._enqueued(section_world)
        other_reserve = (
            Decimal(len(request.body["messages"][0]["content"].encode())) * 2 + Decimal(60000)
        ) / Decimal(1_000_000)
    db.commit()
    now = _now()
    budget = max(other_reserve, sheet_reserve)

    def _sheet(session):
        return claim_sheet_request(
            session,
            settings=S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": budget}),
            now=now,
        )

    def _other(session):
        if other == "catalog":
            return claim_next(
                session,
                settings=CATALOG_SETTINGS.model_copy(
                    update={"SEMANTIC_DAILY_BUDGET_USD": budget}
                ),
                now=now,
            )
        return claim_section_request(
            session,
            settings=sections.S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": budget}),
            now=now,
        )

    claims = {"sheet": _sheet, other: _other}
    order = ("sheet", other) if sheet_first else (other, "sheet")
    read, release = threading.Event(), threading.Event()
    results: dict[str, object] = {}
    errors: list[BaseException] = []

    def _hold_after_spent_read(conn, cursor, statement, parameters, context, executemany):
        text = statement.lower()
        if (
            threading.current_thread().name == order[0]
            and "sum(" in text
            and "sheet_model_attempts" in text
        ):
            read.set()
            release.wait(timeout=TIMEOUT)

    def _run(name):
        session = world.factory()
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
    threads = {name: threading.Thread(target=_run, args=(name,), name=name) for name in order}
    waited = False
    try:
        threads[order[0]].start()
        assert read.wait(timeout=TIMEOUT), "первый захват не дошёл до чтения расхода"
        threads[order[1]].start()
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline and threads[order[1]].is_alive() and not waited:
            with world.factory() as observer:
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
    assert waited, "второй захват не ждал замка"
    assert results[order[0]] is not None and results[order[1]] is None
    with world.factory() as observer:
        total = sum(
            observer.scalar(sa.select(sa.func.count()).select_from(table))
            for table in (SheetModelAttempt, SemanticJobAttempt, SectionVolumeAttempt)
        )
    assert total == 1


class TestSpend:
    def test_less_than_a_reserve_left_means_no_attempt(self, world):
        sheet_id = _queued(world)
        assert _claim(world, budget=_reserve(world, sheet_id) - Decimal("0.000001")) is None
        assert world.attempts() == []
        assert _claim(world, budget=_reserve(world, sheet_id)) is not None

    def test_reserve_is_stored_on_the_attempt(self, world):
        sheet_id = _queued(world)
        claim = _claim(world)
        (attempt,) = world.attempts()
        assert attempt.id == claim.attempt_id and attempt.reserve_usd == _reserve(world, sheet_id)

    def test_deleted_sheet_does_not_change_the_daily_spend(self, world):
        sheet_id = _queued(world)
        world.run()
        with world.factory() as db:
            before = spent_last_24h(db, now=_now())
        assert before == Decimal("0.01")
        assert world.client.delete(f"{API}/{sheet_id}").status_code == 204
        with world.factory() as db:
            assert spent_last_24h(db, now=_now()) == before

    def test_timeout_without_a_price_counts_the_reserve_after_it_finished(self, world):
        sheet_id = _queued(world)
        world.run(TransientModelError("таймаут"))
        (attempt,) = world.attempts()
        assert attempt.finished_at is not None and attempt.cost_usd is None
        with world.factory() as db:
            assert spent_last_24h(db, now=_now()) == _reserve(world, sheet_id)

    def test_a_refusal_costs_nothing(self, world):
        _queued(world)
        world.run(_refusal())
        with world.factory() as db:
            assert spent_last_24h(db, now=_now()) == 0


class TestBudgetFreesAt:
    def _free(self, world, *, reserve, budget, now):
        with world.factory() as db:
            return budget_frees_at(db, reserve=reserve, budget=budget, now=now)

    def test_now_when_there_is_money(self, world):
        now = _now()
        assert self._free(world, reserve=Decimal(1), budget=Decimal(1), now=now) == now

    def test_reserve_above_the_whole_budget_never(self, world):
        assert self._free(world, reserve=Decimal(2), budget=Decimal(1), now=_now()) is None

    def test_right_after_the_attempt_leaves_the_window(self, world):
        now = _now()
        started = now - dt.timedelta(hours=3)
        _spend(world, Decimal("0.6"), started=now - dt.timedelta(hours=10))
        _spend(world, Decimal("0.4"), started=started)
        free = self._free(world, reserve=Decimal("0.7"), budget=Decimal(1), now=now)
        assert free == started + dt.timedelta(hours=24, microseconds=1)
        first = self._free(world, reserve=Decimal("0.5"), budget=Decimal(1), now=now)
        assert first == now + dt.timedelta(hours=14, microseconds=1)

    def test_the_window_edge_is_inclusive(self, world):
        sheet_id = _queued(world)
        budget = _reserve(world, sheet_id)
        now = _now()
        started = now - dt.timedelta(hours=24)
        _spend(world, Decimal("0.5"), started=started)
        assert _claim(world, budget=budget, now=now) is None
        free = self._free(world, reserve=budget, budget=budget, now=now)
        assert free == now + dt.timedelta(microseconds=1)
        state = world.state(
            sheet_id, now=now, settings=S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": budget})
        )
        assert state.budget_frees_at == free
        assert _claim(world, budget=budget, now=free) is not None


# ---------------------------------------------------------------------------
#  Чужие очереди
# ---------------------------------------------------------------------------


def _catalog_attempt(world) -> int:
    """Остановленный захват каталога с его попыткой: на неё ссылается и пауза."""
    db = world.f.UserFactory._meta.sqlalchemy_session
    scene = _scene(db, world.f)
    _pause(db, scene.context_ids[0])
    db.commit()
    return db.scalar(sa.select(SemanticJobAttempt.id))


def _money_pause(world, until) -> None:
    attempt_id = _catalog_attempt(world)
    world.execute(
        sa.text(
            "UPDATE semantic_worker_state SET claim_paused = false, paused_reason = NULL, "
            "paused_at = NULL, paused_attempt_id = NULL, budget_paused_until = :until, "
            "budget_pause_attempt_id = :aid, budget_pause_source = 'key' WHERE id = 1"
        ).bindparams(until=until, aid=attempt_id)
    )


def _worker_state(world) -> dict:
    with world.factory() as db:
        state = db.get(SemanticWorkerState, 1)
        return {c.name: getattr(state, c.name) for c in SemanticWorkerState.__table__.columns}


class TestOtherQueues:
    def test_stopped_catalog_claim_does_not_stop_sheets(self, world):
        _queued(world)
        _catalog_attempt(world)
        before = _worker_state(world)
        client = world.run()
        assert len(client.calls) == 1 and world.requests()[0].status == "done"
        assert _worker_state(world) == before

    def test_catalog_money_pause_is_respected_and_never_cleared(self, world):
        now = _now()
        until = now + dt.timedelta(hours=1)
        _queued(world)
        _money_pause(world, until)
        assert _claim(world, now=until - dt.timedelta(seconds=1)) is None
        assert world.attempts() == []
        assert _claim(world, now=until) is not None
        assert _worker_state(world)["budget_paused_until"] == until

    def test_money_refusal_delays_only_waiting_sheet_parts(self, world):
        sheet_id = _queued(world, *_parts("альфа", "бета", "гамма"))
        section_world = sections.World(world.f.UserFactory._meta.sqlalchemy_session, world.f)
        section_request = sections._enqueued(section_world)
        section_next = section_request.next_attempt_at
        state = _worker_state(world)
        with world.factory() as db:
            jobs = db.scalar(sa.select(sa.func.count()).select_from(SemanticJob))
        now = _now()
        client = FakeClient(_refusal(now + dt.timedelta(hours=2)))
        assert process_sheet_request(world.factory, client, settings=S, now=now)

        rows = world.requests(sheet_id)
        assert [r.status for r in rows] == ["pending"] * 3
        assert [r.attempts for r in rows] == [0, 0, 0]
        assert {r.next_attempt_at for r in rows} == {now + dt.timedelta(hours=2)}
        (attempt,) = world.attempts()
        assert attempt.outcome == "budget_refused" and attempt.cost_usd == 0
        assert _worker_state(world) == state
        with world.factory() as db:
            assert db.scalar(sa.select(sa.func.count()).select_from(SemanticJob)) == jobs
            (stored,) = db.scalars(sa.select(SectionVolumeRequest)).all()
            assert stored.next_attempt_at == section_next and stored.status == "pending"
        assert _claim(world, now=now + dt.timedelta(hours=1)) is None

    def test_refusal_without_a_term_waits_an_hour(self, world):
        _queued(world)
        now = _now()
        assert process_sheet_request(world.factory, FakeClient(_refusal()), settings=S, now=now)
        assert world.requests()[0].next_attempt_at == now + dt.timedelta(hours=1)


# ---------------------------------------------------------------------------
#  Исходы
# ---------------------------------------------------------------------------


def _drain_late(world, *script, settings=S) -> FakeClient:
    """Каждый проход — на час позже: отсрочки повторов проходят."""
    client = FakeClient(*script)
    for hour in range(10):
        if not process_sheet_request(
            world.factory, client, settings=settings, now=_now() + dt.timedelta(hours=hour)
        ):
            break
    return client


class TestOutcomes:
    def test_a_good_answer_is_stored_with_its_cost(self, world):
        _queued(world)
        world.run(_response(_answer(_finding([1], "мусра", "мусора"))))
        (row,) = world.requests()
        assert row.status == "done" and row.answered_at is not None
        assert row.answer == {"findings": [_finding([1], "мусра", "мусора")]}
        (attempt,) = world.attempts()
        assert attempt.outcome == "ok" and attempt.cost_usd == Decimal("0.01")

    @pytest.mark.parametrize(
        ("failure", "outcome"),
        [
            (TransientModelError("сеть"), "transient_error"),
            (_response("не JSON"), "bad_answer"),
            (_response(_answer(_finding([99], "а", "б"))), "bad_answer"),
        ],
    )
    def test_retried_up_to_the_limit_then_failed(self, world, failure, outcome):
        _queued(world)
        client = _drain_late(world, failure, failure, failure, failure)
        assert len(client.calls) == 3
        (row,) = world.requests()
        assert row.status == "failed" and row.attempts == 3 and row.answer is None
        assert [a.outcome for a in world.attempts()] == [outcome] * 3

    def test_retry_is_delayed(self, world):
        _queued(world)
        now = _now()
        client = FakeClient(TransientModelError("сеть"))
        assert process_sheet_request(world.factory, client, settings=S, now=now)
        assert world.requests()[0].next_attempt_at == now + dt.timedelta(seconds=30)
        assert _claim(world, now=now + dt.timedelta(seconds=29)) is None

    def test_permanent_error_fails_at_once(self, world):
        _queued(world)
        client = _drain_late(world, PermanentModelError("нет такой модели"))
        assert len(client.calls) == 1
        assert world.requests()[0].status == "failed"
        assert world.attempts()[0].outcome == "permanent_error"

    def test_running_of_the_previous_process_returns_after_start(self, world):
        _queued(world)
        claim = _claim(world)
        run_startup_maintenance(world.factory, None, retention_days=0)
        (row,) = world.requests()
        assert row.status == "pending"
        (attempt,) = world.attempts()
        assert attempt.id == claim.attempt_id and attempt.outcome == "interrupted"
        assert attempt.finished_at is not None and attempt.cost_usd is None

    def test_recovery_also_closes_attempts_of_deleted_sheets(self, world):
        sheet_id = _queued(world)
        _claim(world)
        assert world.client.delete(f"{API}/{sheet_id}").status_code == 204
        with world.factory() as db:
            assert recover_sheet_requests(db, now=_now()) == 0
            db.commit()
        assert world.attempts()[0].outcome == "interrupted"

    def test_late_result_does_not_overwrite_a_recovered_request(self, world):
        _queued(world)

        def _restart():
            with world.factory() as db:
                recover_sheet_requests(db, now=_now())
                db.commit()

        client = FakeClient(probe=_restart)
        assert process_sheet_request(world.factory, client, settings=S, now=_now())
        assert world.requests()[0].status == "pending"
        assert world.attempts()[0].outcome == "interrupted"

    @pytest.mark.parametrize(
        "result",
        [_response(), PermanentModelError("нет"), TransientModelError("сеть"), _refusal()],
    )
    def test_sheet_deleted_during_the_call(self, world, result):
        sheet_id = _queued(world)
        client = FakeClient(
            result,
            probe=lambda: world.client.delete(f"{API}/{sheet_id}").raise_for_status(),
        )
        assert process_sheet_request(world.factory, client, settings=S, now=_now())
        assert world.requests() == []
        (attempt,) = world.attempts()
        assert attempt.request_id is None and attempt.finished_at is not None
        if isinstance(result, ModelResponse):
            assert attempt.cost_usd == Decimal("0.01")
        other = _queued(world)
        world.run()
        assert world.requests(other)[0].status == "done"


# ---------------------------------------------------------------------------
#  Отказ по деньгам: признак и порядок замков
# ---------------------------------------------------------------------------


def _refuse(world, claim, *, now) -> None:
    runner_module._record_failure(world.factory, claim, _refusal(), settings=S, now=now)


class TestBudgetSkipsAnExpensivePart:
    def _two(self, world):
        """Дорогая часть первой ведомости стоит в очереди раньше дешёвой второй."""
        big = _queued(world, *_section(1, "альфа"))
        small = _queued(world, W("Кладка столбов"))
        reserves = [world.built(i).parts[0].reserve_usd for i in (big, small)]
        assert reserves[0] > reserves[1]
        return big, small, reserves

    def test_the_part_that_fits_goes_first(self, world):
        big, small, reserves = self._two(world)
        sheet_view.clear_cache()  # сборки второй ведомости заранее нет
        claim = _claim(world, budget=reserves[1])
        assert claim is not None and claim.request_id == world.requests(small)[0].id
        assert world.requests(big)[0].status == "pending"
        assert [a.reserve_usd for a in world.attempts()] == [reserves[1]]
        assert _claim(world, budget=reserves[1]) is None
        assert len(world.attempts()) == 1

    def test_more_expensive_parts_than_build_rounds(self, world):
        for word in ("альфа", "бета", "гамма", "дельта"):
            _queued(world, *_section(1, word))
        small = _queued(world, W("Кладка столбов"))
        budget = world.built(small).parts[0].reserve_usd
        sheet_view.clear_cache()
        claim = _claim(world, budget=budget)
        assert claim is not None and claim.request_id == world.requests(small)[0].id


class TestRefusalIsRemembered:
    def test_a_later_answer_of_an_earlier_call_does_not_hide_it(self, world):
        sheet_id = _queued(world, *_parts("альфа", "бета"))
        now = _now()
        first = _claim(world, now=now)
        second = _claim(world, now=now + dt.timedelta(seconds=1))
        _refuse(world, second, now=now + dt.timedelta(seconds=2))
        runner_module._record_answer(
            world.factory, first, _response(), {"findings": []},
            now=now + dt.timedelta(seconds=3),
        )
        state = world.state(sheet_id, now=now + dt.timedelta(seconds=4))
        assert (state.done, state.waiting_budget, state.queued) == (1, 1, 0)
        assert state.budget_frees_at == now + dt.timedelta(hours=1, seconds=2)

    def test_the_refused_sheet_was_deleted(self, world):
        gone = _queued(world)
        now = _now()
        claim = _claim(world, now=now)
        other = _queued(world, W("Кладка столбов"))
        assert world.client.delete(f"{API}/{gone}").status_code == 204
        _refuse(world, claim, now=now)
        assert world.attempts()[0].outcome == "budget_refused"
        state = world.state(other, now=now)
        assert (state.waiting_budget, state.queued) == (1, 0)


def _against_a_refusal(world, monkeypatch, claim, action) -> list:
    """Отказ по деньгам замирает, взяв свой запрос; `action` идёт, пока не встанет на
    замке. Возвращает упавшее с обеих сторон."""
    real = runner_module._locked
    held, release = threading.Event(), threading.Event()
    errors: list = []

    def _hold(*args, **kwargs):
        found = real(*args, **kwargs)
        held.set()
        release.wait(TIMEOUT)
        return found

    monkeypatch.setattr(runner_module, "_locked", _hold)

    def _guard(call):
        try:
            call()
        except Exception as exc:  # noqa: BLE001 — итог проверяет тест
            errors.append(exc)

    refusing = threading.Thread(
        target=_guard, args=(lambda: _refuse(world, claim, now=_now()),), daemon=True
    )
    acting = threading.Thread(target=_guard, args=(action,), daemon=True)
    waited = False
    refusing.start()
    try:
        assert held.wait(TIMEOUT)
        acting.start()
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline and acting.is_alive() and not waited:
            with world.factory() as observer:
                waited = _lock_waiters(observer) >= 1
            time.sleep(0.05)
    finally:
        release.set()
        for thread in (refusing, acting):
            if thread.ident is not None:
                thread.join(TIMEOUT)
    assert waited and not refusing.is_alive() and not acting.is_alive()
    return errors


def _later(world, request_id: int) -> None:
    world.execute(
        sa.update(SheetModelRequest)
        .where(SheetModelRequest.id == request_id)
        .values(next_attempt_at=_now() + dt.timedelta(days=1))
    )


def _set_status(world, request_id: int, status: str) -> None:
    world.execute(
        sa.update(SheetModelRequest)
        .where(SheetModelRequest.id == request_id)
        .values(status=status)
    )


class TestLockOrder:
    def test_refusal_and_retry_do_not_deadlock(self, world, monkeypatch):
        sheet_id = _queued(world, *_parts("альфа", "бета", "гамма"))
        failed, waiting, claimed = world.requests()
        _set_status(world, failed.id, "failed")
        _later(world, waiting.id)
        claim = _claim(world)
        assert claim.request_id == claimed.id

        def _retry():
            with world.factory() as db:
                crud_sheets.retry_parts(
                    db, sheet_id, hashes=[failed.request_hash], settings=S
                )

        assert _against_a_refusal(world, monkeypatch, claim, _retry) == []
        assert [r.status for r in world.requests()] == ["pending"] * 3
        assert world.attempts()[0].outcome == "budget_refused"

    def test_refusal_and_deletion_do_not_deadlock(self, world, monkeypatch):
        sheet_id = _queued(world, *_parts("альфа", "бета"))
        # Каскад удаляет по отпечатку или по месту строки: захвачена та, что в обоих
        # порядках идёт после ждущей.
        waiting, claimed = sorted(world.requests(), key=lambda r: r.request_hash)
        _later(world, waiting.id)
        claim = _claim(world)
        assert claim.request_id == claimed.id

        def _delete():
            with world.factory() as db:
                crud_sheets.delete_check(db, _NoStorage(), sheet_id, user=world.user)

        assert _against_a_refusal(world, monkeypatch, claim, _delete) == []
        assert world.requests() == []
        assert world.attempts()[0].outcome == "budget_refused"


class _NoStorage:
    def delete(self, key):
        pass


# ---------------------------------------------------------------------------
#  Повтор
# ---------------------------------------------------------------------------


class TestRetry:
    def _mixed(self, world):
        """Готовая, неудавшаяся, изменённая и ждущая денег части — по одной."""
        sheet_id = _queued(world, *_parts("альфа", "бета", "гамма", "дельта"))
        hashes = world.hashes(sheet_id)
        now = _now()
        _drain = FakeClient(_response(), PermanentModelError("нет"), _response(), _refusal())
        for _ in range(4):
            process_sheet_request(world.factory, _drain, settings=S, now=now)
        world.change(sheet_id, hide=["гамма"])
        return sheet_id, hashes, now

    def test_only_the_failed_part_is_queued_again(self, world):
        sheet_id, hashes, now = self._mixed(world)
        state = world.state(sheet_id, now=now)
        assert (state.done, state.failed, state.needs_confirm, state.waiting_budget) == (
            1, 1, 1, 1,
        )
        assert state.failed_hashes == (hashes[1],)
        assert state.retry_price_usd > 0
        before = {r.request_hash: (r.status, r.attempts) for r in world.requests()}
        other = world.f.UserFactory.create(role=UserRole.member)
        world.f.UserFactory._meta.sqlalchemy_session.commit()
        world.client.login(_user(other))
        response = world.retry(sheet_id, [hashes[1]])
        assert response.status_code == 200, response.text
        after = {r.request_hash: r for r in world.requests()}
        assert (after[hashes[1]].status, after[hashes[1]].attempts) == ("pending", 0)
        assert after[hashes[1]].confirmed_by == world.user.id
        for hash_ in hashes:
            if hash_ != hashes[1]:
                assert (after[hash_].status, after[hash_].attempts) == before[hash_]

    def test_done_hash_is_wrong_status(self, world):
        sheet_id, hashes, _ = self._mixed(world)
        response = world.retry(sheet_id, [hashes[1], hashes[0]])
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "wrong_status"
        assert [r.status for r in world.requests()][1] == "failed"

    def test_changed_text_is_text_changed(self, world):
        sheet_id, hashes, _ = self._mixed(world)
        world.change(sheet_id, hide=["бета"])
        response = world.retry(sheet_id, [hashes[1]])
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "text_changed"
        assert world.states(sheet_id)[1] == "new"

    def test_worker_off_still_queues_the_retry(self, world, monkeypatch):
        sheet_id, hashes, _ = self._mixed(world)
        monkeypatch.setattr(settings, "RUN_SHEET_CHECK_WORKER", False)
        attempts = len(world.attempts())
        response = world.retry(sheet_id, [hashes[1]])
        assert response.status_code == 200, response.text
        assert response.json()["model"]["queued"] == 2
        assert world.requests()[1].status == "pending"
        assert len(world.attempts()) == attempts


# ---------------------------------------------------------------------------
#  Состояние для экрана
# ---------------------------------------------------------------------------


def _total(state) -> int:
    return (
        state.done + state.running + state.queued + state.waiting_budget + state.needs_confirm
        + state.failed
    )


class TestState:
    def test_never_sent(self, world):
        sheet_id = world.make(*_parts("альфа", "бета"))
        state = world.state(sheet_id)
        assert state.never_sent
        assert (state.total, state.needs_confirm, state.price_usd) == (None, None, None)
        assert world.get(sheet_id)["model"] == {
            "total": None, "done": 0, "running": 0, "queued": 0, "waiting_budget": 0,
            "budget_frees_at": None, "needs_confirm": None, "never_sent": True, "failed": 0,
            "failed_hashes": [], "price_usd": None, "retry_price_usd": "0.0000",
            "worker_on": True, "customer_names_missing": False,
        }
        assert Decimal(world.window(sheet_id)["totals"]["price_usd"]) > 0

    def test_never_sent_is_never_assembled(self, world, monkeypatch):
        calls = _count_builds(monkeypatch)
        sheet_id = world.make(*ONE)
        world.get(sheet_id)
        sheet_view.clear_cache()
        world.add(lambda f: f.ContractorFactory.create(title="Выдуманный подрядчик"))
        world.get(sheet_id)
        world.client.get(API)
        assert calls == []

    def test_counters_add_up_to_total(self, world):
        sheet_id = _queued(world, *_parts("альфа", "бета", "гамма", "дельта"))
        _claim(world)
        _claim(world)
        rows = world.requests()
        world.execute(
            sa.update(SheetModelRequest)
            .where(SheetModelRequest.id == rows[0].id)
            .values(status="done", answer={"findings": []})
        )
        world.execute(
            sa.update(SheetModelRequest)
            .where(SheetModelRequest.id == rows[3].id)
            .values(status="failed")
        )
        state = world.state(sheet_id)
        assert (state.done, state.running, state.queued, state.failed) == (1, 1, 1, 1)
        assert not state.never_sent and _total(state) == state.total == 4

    def test_waiting_for_the_catalog_pause(self, world):
        sheet_id = _queued(world)
        now = _now()
        until = now + dt.timedelta(hours=1)
        _money_pause(world, until)
        state = world.state(sheet_id, now=now)
        assert (state.waiting_budget, state.queued, state.budget_frees_at) == (1, 0, until)

    def test_waiting_for_the_daily_budget(self, world):
        sheet_id = _queued(world)
        now = _now()
        started = now - dt.timedelta(hours=1)
        _spend(world, Decimal("30"), started=started)
        state = world.state(sheet_id, now=now)
        assert state.waiting_budget == 1
        assert state.budget_frees_at == started + dt.timedelta(hours=24, microseconds=1)

    def test_reserve_above_the_budget_has_no_time(self, world):
        sheet_id = _queued(world)
        cfg = S.model_copy(update={"SEMANTIC_DAILY_BUDGET_USD": Decimal("0.01")})
        state = world.state(sheet_id, settings=cfg)
        assert state.waiting_budget == 1 and state.budget_frees_at is None

    def test_waiting_after_a_money_refusal(self, world):
        sheet_id = _queued(world, *_parts("альфа", "бета"))
        now = _now()
        until = now + dt.timedelta(hours=2)
        process_sheet_request(
            world.factory, FakeClient(_refusal(until)), settings=S, now=now
        )
        state = world.state(sheet_id, now=now)
        assert (state.waiting_budget, state.budget_frees_at) == (2, until)
        _relay(world, world.hashes(sheet_id)[:1], now=now)
        assert world.state(sheet_id, now=now).waiting_budget == 1
        world.execute(
            sa.update(SheetModelRequest)
            .where(SheetModelRequest.status == "done")
            .values(status="pending", answer=None, next_attempt_at=until)
        )
        later = world.state(sheet_id, now=until)
        assert (later.waiting_budget, later.queued) == (0, 2)
        assert _claim(world, now=until) is not None

    def test_a_delay_after_a_temporary_error_is_queued(self, world):
        sheet_id = _queued(world)
        now = _now()
        process_sheet_request(
            world.factory, FakeClient(TransientModelError("сеть")), settings=S, now=now
        )
        state = world.state(sheet_id, now=now)
        assert (state.queued, state.waiting_budget, state.budget_frees_at) == (1, 0, None)


    @pytest.mark.parametrize("reason", ["pause", "budget", "refusal"])
    def test_worker_off_nothing_waits_for_money(self, world, reason):
        sheet_id = _queued(world)
        now = _now()
        if reason == "pause":
            _money_pause(world, now + dt.timedelta(hours=1))
        elif reason == "budget":
            _spend(world, Decimal("30"), started=now - dt.timedelta(hours=1))
        else:
            process_sheet_request(world.factory, FakeClient(_refusal()), settings=S, now=now)
        off = S.model_copy(update={"RUN_SHEET_CHECK_WORKER": False})
        state = world.state(sheet_id, now=now, settings=off)
        assert (state.queued, state.waiting_budget, state.budget_frees_at) == (1, 0, None)
        assert state.worker_on is False


# ---------------------------------------------------------------------------
#  Ручной прогон
# ---------------------------------------------------------------------------


def _ids(world, hashes) -> frozenset[int]:
    return frozenset(r.id for r in world.requests() if r.request_hash in set(hashes))


def _relay(world, hashes, *script, now=None, settings=S) -> FakeClient:
    client = FakeClient(*script)
    for _ in range(10):
        if not process_sheet_request(
            world.factory,
            client,
            settings=settings,
            now=now or _now(),
            relay_ids=_ids(world, hashes),
        ):
            return client
    raise AssertionError("очередь не кончается")


class TestRelay:
    def test_takes_only_the_named_parts(self, world):
        sheet_id = _queued(world, *_parts("альфа", "бета", "гамма"))
        hashes = world.hashes(sheet_id)
        client = _relay(world, [hashes[1]], _response(cost=Decimal(0)))
        assert [body for body, _ in client.calls] == [world.built(sheet_id).parts[1].body]
        assert [r.status for r in world.requests()] == ["pending", "done", "pending"]

    def test_no_names_takes_nothing(self, world):
        _queued(world)
        assert _relay(world, []).calls == []

    def test_money_pause_and_spent_budget_do_not_stop_it(self, world):
        sheet_id = _queued(world)
        now = _now()
        _money_pause(world, now + dt.timedelta(hours=1))
        _spend(world, Decimal("30"), started=now - dt.timedelta(hours=1))
        assert _claim(world, now=now) is None
        with world.factory() as db:
            before = spent_last_24h(db, now=now)
        state = _worker_state(world)
        _relay(world, world.hashes(sheet_id), _response(cost=Decimal(0)), now=now)
        assert world.requests()[0].status == "done"
        attempt = world.attempts()[-1]
        assert (attempt.reserve_usd, attempt.cost_usd, attempt.outcome) == (0, 0, "ok")
        assert attempt.actual_model == "anthropic/claude-sonnet-5.6"
        with world.factory() as db:
            assert spent_last_24h(db, now=now) == before
        assert _worker_state(world) == state

    def test_a_delay_after_a_refusal_does_not_stop_it(self, world):
        sheet_id = _queued(world)
        now = _now()
        process_sheet_request(world.factory, FakeClient(_refusal()), settings=S, now=now)
        _relay(world, world.hashes(sheet_id), now=now)
        assert world.requests()[0].status == "done"

    def test_changed_text_is_outdated_and_no_answer_is_written(self, world):
        home = world.f.ObjectFactory.create(title="Дальний")
        world.f.ObjectFactory._meta.sqlalchemy_session.commit()
        sheet_id = world.make(W("Забор Кладка"), object_id=str(home.id))
        world.confirmed(sheet_id)
        hashes = world.hashes(sheet_id)
        _rename_object(world, sheet_id)
        client = _relay(world, hashes)
        assert client.calls == [] and world.attempts() == []
        (row,) = world.requests()
        assert row.status == "outdated" and row.answer is None

    def test_wrong_shape_is_the_same_failed_attempt(self, world):
        sheet_id = _queued(world)
        now = _now()
        assert process_sheet_request(
            world.factory,
            FakeClient(_response("не JSON", cost=Decimal(0))),
            settings=S,
            now=now,
            relay_ids=_ids(world, world.hashes(sheet_id)),
        )
        (row,) = world.requests()
        assert (row.status, row.attempts, row.answer) == ("pending", 1, None)
        assert world.attempts()[0].outcome == "bad_answer"

    def test_catalog_and_sections_are_untouched(self, world):
        sheet_id = _queued(world)
        db = world.f.UserFactory._meta.sqlalchemy_session
        section = sections._enqueued(sections.World(db, world.f))
        before = (section.status, section.next_attempt_at)
        state = _worker_state(world)
        _relay(world, world.hashes(sheet_id))
        with world.factory() as other:
            (stored,) = other.scalars(sa.select(SectionVolumeRequest)).all()
            assert (stored.status, stored.next_attempt_at) == before
            assert other.scalar(sa.select(sa.func.count()).select_from(SemanticJob)) == 0
        assert _worker_state(world) == state

    def test_pending_bodies_shows_what_would_go_and_changes_nothing(self, world):
        sheet_id = _queued(world, *_parts("альфа", "бета", "гамма"))
        parts = world.built(sheet_id).parts
        rows = world.requests()
        world.execute(
            sa.update(SheetModelRequest)
            .where(SheetModelRequest.id == rows[0].id)
            .values(status="failed")
        )
        world.add(lambda f: f.ContractorFactory.create(title="Кладка бета позиция"))
        _money_pause(world, _now() + dt.timedelta(days=1))
        before = [(r.status, r.body) for r in world.requests()]
        with world.factory() as db:
            found = pending_bodies(db, settings=S, now=_now())
        assert [(f.check_id, f.request_hash, f.body, f.rows) for f in found] == [
            (sheet_id, parts[2].request_hash, parts[2].body, len(parts[2].lines))
        ]
        assert [(r.status, r.body) for r in world.requests()] == before
        assert world.attempts() == []


    def test_pending_bodies_skips_a_sheet_deleted_meanwhile(self, world, monkeypatch):
        kept = _queued(world)
        gone = _queued(world, W("Кладка столбов"))
        real = sheet_view.cached_outgoing

        def _delete_the_other(db, check, **kwargs):
            if check.id == kept:
                world.client.delete(f"{API}/{gone}")
            return real(db, check, **kwargs)

        monkeypatch.setattr(sheet_view, "cached_outgoing", _delete_the_other)
        with world.factory() as db:
            found = pending_bodies(db, settings=S, now=_now())
        assert [f.check_id for f in found] == [kept]


# ---------------------------------------------------------------------------
#  Поток
# ---------------------------------------------------------------------------


def _wait_until(predicate, timeout=TIMEOUT) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


def _threads() -> list[threading.Thread]:
    return [t for t in threading.enumerate() if t.name.startswith("sheet-check")]


@pytest.fixture
def fast(monkeypatch):
    monkeypatch.setattr(runner_module, "IDLE_INTERVAL_S", 0.05)


def _runner(world, client, **updates) -> SheetCheckRunner:
    return SheetCheckRunner(
        world.factory,
        client,
        settings=S.model_copy(update=updates),
        clock=lambda: dt.datetime.now(dt.UTC) + dt.timedelta(minutes=1),
    )


class _Gate:
    """Клиент, вызовы которого стоят, пока не открыт затвор."""

    def __init__(self):
        self.open = threading.Event()
        self.calls = 0
        self._lock = threading.Lock()

    def complete(self, body, *, timeout_s):
        with self._lock:
            self.calls += 1
        self.open.wait(TIMEOUT)
        return _response()


class TestThread:
    def _five(self, world):
        return _queued(world, *_parts("альфа", "бета", "гамма", "дельта", "эпсилон"))

    def test_four_calls_at_once_the_fifth_waits(self, world, fast):
        self._five(world)
        gate = _Gate()
        runner = _runner(world, gate)
        runner.start()
        try:
            assert _wait_until(lambda: gate.calls == 4)
            time.sleep(0.5)
            assert gate.calls == 4
            assert sorted(r.status for r in world.requests()) == ["pending"] + ["running"] * 4
            gate.open.set()
            assert _wait_until(lambda: all(r.status == "done" for r in world.requests()))
        finally:
            gate.open.set()
            runner.stop(timeout_s=TIMEOUT)
        assert _threads() == []

    def test_stop_makes_no_new_claims(self, world, fast):
        self._five(world)
        gate = _Gate()
        runner = _runner(world, gate)
        runner.start()
        assert _wait_until(lambda: gate.calls == 4)
        stopper = threading.Thread(target=runner.stop, kwargs={"timeout_s": TIMEOUT})
        stopper.start()
        time.sleep(0.2)
        gate.open.set()
        stopper.join(TIMEOUT)
        assert not stopper.is_alive() and _threads() == []
        assert gate.calls == 4
        assert sorted(r.status for r in world.requests()) == ["done"] * 4 + ["pending"]

    def test_stop_does_not_wait_longer_than_its_timeout(self, world, fast):
        _queued(world)
        gate = _Gate()
        runner = _runner(world, gate)
        runner.start()
        assert _wait_until(lambda: gate.calls == 1)
        started = time.monotonic()
        runner.stop(timeout_s=0.3)
        assert time.monotonic() - started < 3
        gate.open.set()
        assert _wait_until(lambda: _threads() == [])

    def test_a_failed_record_neither_kills_the_thread_nor_leaves_running(
        self, world, fast, monkeypatch
    ):
        sheet_id = _queued(world, *_parts("альфа", "бета"))
        real_answer, real_failure = runner_module._record_answer, runner_module._record_failure
        broken = []

        def _answer_once(*args, **kwargs):
            if not broken:
                raise RuntimeError("запись ответа")
            return real_answer(*args, **kwargs)

        def _failure_once(*args, **kwargs):
            if not broken:
                broken.append(True)
                raise RuntimeError("запись неудачи")
            return real_failure(*args, **kwargs)

        monkeypatch.setattr(runner_module, "_record_answer", _answer_once)
        monkeypatch.setattr(runner_module, "_record_failure", _failure_once)
        runner = _runner(world, FakeClient(), SHEET_CHECK_CONCURRENCY=1)
        # часы идут быстрее: отсрочка повтора проходит за один проход
        minutes = itertools.count(1)
        base = dt.datetime.now(dt.UTC)
        runner._clock = lambda: base + dt.timedelta(minutes=next(minutes))
        runner.start()
        try:
            assert _wait_until(
                lambda: all(r.status == "done" for r in world.requests(sheet_id))
            )
        finally:
            runner.stop(timeout_s=TIMEOUT)
        assert broken and "interrupted" in [a.outcome for a in world.attempts()]

    def test_the_second_start_is_refused(self, world, fast):
        runner = _runner(world, FakeClient())
        runner.start()
        try:
            with pytest.raises(RuntimeError):
                runner.start()
        finally:
            runner.stop(timeout_s=TIMEOUT)


class TestStartup:
    def _patch(self, monkeypatch, factory, *, enabled=True, api_key="k", maintenance=True):
        import main

        monkeypatch.setattr(main, "SessionLocal", factory)
        monkeypatch.setattr(main, "PoolSessionLocal", factory)
        monkeypatch.setattr(settings, "RUN_SHEET_CHECK_WORKER", enabled)
        monkeypatch.setattr(settings, "RUN_SEMANTIC_WORKER", False)
        monkeypatch.setattr(settings, "RUN_SECTION_VOLUME_WORKER", False)
        monkeypatch.setattr(settings, "RUN_STARTUP_MAINTENANCE", maintenance)
        monkeypatch.setattr(settings, "WORK_PRICES_POOL_ENABLED", False)
        monkeypatch.setattr(settings, "OPENROUTER_API_KEY", api_key)
        monkeypatch.setattr(settings, "SEMANTIC_SHUTDOWN_WAIT_S", 5)
        monkeypatch.setattr(main, "_make_semantic_client", lambda cfg: FakeClient())
        return main

    def test_flag_is_off_by_default(self):
        from config import Settings

        fields = Settings.model_fields
        assert fields["RUN_SHEET_CHECK_WORKER"].default is False
        assert fields["SHEET_CHECK_CONCURRENCY"].default == 4

    @pytest.mark.parametrize(
        ("kwargs", "message"),
        [
            ({"api_key": ""}, "OPENROUTER_API_KEY"),
            ({"maintenance": False}, "RUN_STARTUP_MAINTENANCE"),
        ],
    )
    def test_missing_requirement_fails_the_start(
        self, monkeypatch, committing_session_factory, kwargs, message
    ):
        from fastapi.testclient import TestClient

        main = self._patch(monkeypatch, committing_session_factory, **kwargs)
        with pytest.raises(RuntimeError, match=message), TestClient(main.app):
            pass
        assert _threads() == []

    def test_off_means_no_thread(self, monkeypatch, committing_session_factory):
        from fastapi.testclient import TestClient

        main = self._patch(monkeypatch, committing_session_factory, enabled=False, api_key="")
        with TestClient(main.app):
            assert _threads() == []

    def test_on_starts_the_threads_and_stops_them_on_exit(
        self, monkeypatch, committing_session_factory, fast
    ):
        from fastapi.testclient import TestClient

        main = self._patch(monkeypatch, committing_session_factory)
        with TestClient(main.app):
            assert len(_threads()) == settings.SHEET_CHECK_CONCURRENCY
        assert _threads() == []
