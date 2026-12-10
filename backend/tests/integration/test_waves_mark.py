"""Отметка единицы `mark_unit_edited` (спека `2026-12-04-reask-only-touched` §6.1; план 2,
задача 1) и пять операций справочника, которые её зовут.

Время `now()` постоянно внутри транзакции, поэтому «сдвиг» и «старшая транзакция» проверяются на
настоящих сессиях с `commit`. Гонки — на потоках: ожидание замка — опросом
`pg_stat_activity.wait_event_type = 'Lock'` по `pid` второй сессии, а не сном; потоки — с
`join(timeout=...)`. Данные вымышлены.
"""
# ruff: noqa: F811 — `act` и `world` — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import threading
import time

import pytest
import sqlalchemy as sa

from config import Settings
from models import FamilyWave, SemanticEvent, WorkFamily
from services.family_waves import WAVE_POLICY_VERSION, mark_unit_edited
from services.semantic_decisions import create_family_from_suggestion
from services.work_families import (
    WorkFamilyError,
    activate_family,
    archive_family,
    create_family,
    merge_families,
    set_unit,
    update_family,
)
from tests.factories import seed_category_id
from tests.integration.test_catalog_discovery_activate import (  # noqa: F401
    _call,
    act,
    world,  # noqa: F401
)
from tests.integration.test_semantic_queue_api import _unit_id
from tests.integration.test_semantic_queue_decisions import _published, _scene

pytestmark = pytest.mark.integration

_KEY = "k" * 32
#: Страховочный предел от зависания, секунды, а не измерение.
_T = 60.0


def _settings(quiet: int = 300, tick: int = 0) -> Settings:
    return Settings(
        _env_file=None, SECRET_KEY=_KEY, SEMANTIC_WAVE_QUIET_S=quiet, SEMANTIC_WAVE_TICK_S=tick,
    )


def _waves(db, unit_id, *, status=None) -> list[FamilyWave]:
    query = sa.select(FamilyWave).where(
        FamilyWave.unit_id.is_(None) if unit_id is None else FamilyWave.unit_id == unit_id
    )
    if status is not None:
        query = query.where(FamilyWave.status == status)
    db.expire_all()
    return list(db.execute(query.order_by(FamilyWave.id)).scalars())


def _waiting(db, unit_id) -> FamilyWave:
    (wave,) = _waves(db, unit_id, status="waiting")
    return wave


def _event_ids(db, family_id: int, event_type: str) -> list[int]:
    return list(
        db.execute(
            sa.select(SemanticEvent.id)
            .where(SemanticEvent.family_id == family_id, SemanticEvent.event_type == event_type)
            .order_by(SemanticEvent.id)
        ).scalars()
    )


def _draft_family(db, actor_id, *, unit="M2", title="Семья для правки", definition="Опр"):
    return create_family(
        db, title=title, unit_name=unit, definition=definition, actor_id=actor_id,
        family_category_id=seed_category_id(db),
    )


# ---------------------------------------------------------------------------
#  Сама отметка
# ---------------------------------------------------------------------------

class TestMarkUnitEdited:
    def test_creates_a_waiting_wave_with_the_event_and_the_policy(self, db_session):
        unit = _unit_id(db_session, "M2")

        wave_id = mark_unit_edited(db_session, unit, 41, settings=_settings())

        wave = _waiting(db_session, unit)
        assert wave.id == wave_id
        assert (wave.kind, wave.status, wave.edit_event_ids) == ("auto", "waiting", [41])
        assert wave.policy_version == WAVE_POLICY_VERSION == 2
        assert wave.started_at is None and wave.finished_at is None
        assert (wave.due_at - wave.last_edit_at).total_seconds() == 300

    def test_a_unit_none_has_its_own_wave(self, db_session):
        wave_id = mark_unit_edited(db_session, None, 7, settings=_settings())

        assert _waiting(db_session, None).id == wave_id

    def test_the_quiet_period_comes_from_the_setting(self, db_session):
        mark_unit_edited(db_session, None, 7, settings=_settings(quiet=45))

        wave = _waiting(db_session, None)
        assert (wave.due_at - wave.last_edit_at).total_seconds() == 45

    def test_a_repeated_mark_in_one_transaction_keeps_the_wave_and_appends_the_event(
        self, db_session
    ):
        unit = _unit_id(db_session, "M2")

        first = mark_unit_edited(db_session, unit, 1, settings=_settings())
        second = mark_unit_edited(db_session, unit, 2, settings=_settings())

        assert first == second
        assert _waiting(db_session, unit).edit_event_ids == [1, 2]

    def test_fifteen_marks_in_a_row_make_one_waiting_wave_each_across_the_generic_plan(
        self, db_session
    ):
        """Арбитр с `COALESCE(unit_id, -1)` не должен перестать находить индекс у общего плана
        (`docs/insights/batch-larger-than-five.md`). psycopg готовит запрос после пяти
        исполнений, а PostgreSQL первые пять исполнений подготовленного запроса планирует с
        подставленными значениями; общий план, где параметр арбитра остаётся параметром, —
        с одиннадцатого вызова. Отметки `None` и единицы — разные подготовленные запросы (типы
        параметров разные), поэтому порог считается для каждой отдельно. Замер ревью: арбитр
        с параметром падает ровно на 11-м вызове, десять отметок его не видели."""
        unit = _unit_id(db_session, "M2")
        marks = range(1, 16)

        for event_id in marks:
            mark_unit_edited(db_session, None, event_id, settings=_settings())
            mark_unit_edited(db_session, unit, 100 + event_id, settings=_settings())

        assert _waiting(db_session, None).edit_event_ids == list(marks)
        assert _waiting(db_session, unit).edit_event_ids == [100 + i for i in marks]

    def test_with_the_tick_off_the_mark_still_writes_the_wave(self, db_session):
        assert _settings(tick=0).SEMANTIC_WAVE_TICK_S == 0

        mark_unit_edited(db_session, None, 9, settings=_settings(tick=0))

        assert _waiting(db_session, None).edit_event_ids == [9]

    def test_a_running_wave_of_the_unit_is_left_alone(self, db_session):
        unit = _unit_id(db_session, "M2")
        db_session.execute(
            sa.text(
                "INSERT INTO family_waves (unit_id, status, kind, last_edit_at, due_at, "
                " started_at, policy_version, edit_event_ids, planned_count, asked_count, "
                " attached_count, pinned_count, skipped_answered, skipped_error, skipped_declined, "
                " scope, scope_reason) "
                "VALUES (:u, 'running', 'auto', now(), now(), now(), 1, '{5}', 0, 0, 0, 0, 0, 0, 0, "
                " 'full', 'policy1')"
            ),
            {"u": unit},
        )

        mark_unit_edited(db_session, unit, 6, settings=_settings())

        (running,) = _waves(db_session, unit, status="running")
        assert running.edit_event_ids == [5]
        assert _waiting(db_session, unit).edit_event_ids == [6]


# ---------------------------------------------------------------------------
#  Настоящие транзакции: сдвиг, старшая транзакция, гонки
# ---------------------------------------------------------------------------

def _mark_committed(factory, unit_id, event_id, **kw) -> int:
    with factory() as session:
        wave_id = mark_unit_edited(session, unit_id, event_id, settings=_settings(**kw))
        session.commit()
        return wave_id


def _row(factory, wave_id):
    with factory() as session:
        return session.execute(
            sa.select(FamilyWave.last_edit_at, FamilyWave.due_at, FamilyWave.edit_event_ids)
            .where(FamilyWave.id == wave_id)
        ).one()


def _backend_waits_for_a_lock(factory, pid: int, *, timeout: float = 15.0) -> bool:
    deadline = time.monotonic() + timeout
    with factory() as probe:
        while time.monotonic() < deadline:
            waiting = probe.execute(
                sa.text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE pid = :pid AND wait_event_type = 'Lock'"
                ),
                {"pid": pid},
            ).scalar_one()
            probe.rollback()
            if waiting:
                return True
            time.sleep(0.05)
    return False


class TestCommittedMarks:
    def test_a_later_mark_moves_last_edit_and_due_by_the_setting(self, committing_session_factory):
        first_id = _mark_committed(committing_session_factory, None, 1, quiet=300)
        first = _row(committing_session_factory, first_id)

        second_id = _mark_committed(committing_session_factory, None, 2, quiet=300)
        second = _row(committing_session_factory, second_id)

        assert second_id == first_id
        assert second.last_edit_at > first.last_edit_at and second.due_at > first.due_at
        assert (second.due_at - second.last_edit_at).total_seconds() == 300
        assert second.edit_event_ids == [1, 2]

    def test_an_older_transaction_marking_later_does_not_move_the_times_back(
        self, committing_session_factory
    ):
        factory = committing_session_factory
        with factory() as older:
            older.execute(sa.text("SELECT 1"))  # транзакция начата: её now() меньше
            fresh_id = _mark_committed(factory, None, 1, quiet=300)
            fresh = _row(factory, fresh_id)

            older_id = mark_unit_edited(older, None, 2, settings=_settings(quiet=300))
            older.commit()

        after = _row(factory, fresh_id)
        assert older_id == fresh_id
        assert after.last_edit_at == fresh.last_edit_at and after.due_at == fresh.due_at
        assert after.edit_event_ids == [1, 2]

    def test_two_parallel_transactions_make_one_wave_with_both_events(
        self, committing_session_factory
    ):
        factory = committing_session_factory
        unit = _unit_id_committed(factory)
        outcome: dict[str, object] = {}
        pid_ready = threading.Event()

        def second():
            try:
                with factory() as session:
                    outcome["pid"] = session.execute(sa.text("SELECT pg_backend_pid()")).scalar_one()
                    pid_ready.set()
                    outcome["wave_id"] = mark_unit_edited(session, unit, 2, settings=_settings())
                    session.commit()
            except Exception as exc:  # noqa: BLE001 — исход потока читает главный
                outcome["error"] = exc
                pid_ready.set()

        with factory() as first:
            first_id = mark_unit_edited(first, unit, 1, settings=_settings())
            thread = threading.Thread(target=second, daemon=True)
            thread.start()
            assert pid_ready.wait(_T)
            assert "error" not in outcome, outcome.get("error")
            waited = _backend_waits_for_a_lock(factory, outcome["pid"])
            first.commit()
        thread.join(_T)

        assert waited, "вторая отметка не встала на замок"
        assert not thread.is_alive() and "error" not in outcome, outcome.get("error")
        assert outcome["wave_id"] == first_id
        with factory() as session:
            waiting = _waves(session, unit, status="waiting")
            assert len(waiting) == 1 and waiting[0].edit_event_ids == [1, 2]

    def test_a_mark_waits_for_a_tick_that_starts_the_wave_and_then_opens_a_new_one(
        self, committing_session_factory
    ):
        """Review Focus 2: параллельная транзакция держит ждущую волну `FOR UPDATE` и переводит
        её в `running`; отметка ждёт её коммита и заводит новую ждущую волну без исключения."""
        factory = committing_session_factory
        unit = _unit_id_committed(factory)
        old_id = _mark_committed(factory, unit, 1)
        outcome: dict[str, object] = {}
        pid_ready = threading.Event()

        def marker():
            try:
                with factory() as session:
                    outcome["pid"] = session.execute(sa.text("SELECT pg_backend_pid()")).scalar_one()
                    pid_ready.set()
                    outcome["wave_id"] = mark_unit_edited(session, unit, 2, settings=_settings())
                    session.commit()
            except Exception as exc:  # noqa: BLE001
                outcome["error"] = exc
                pid_ready.set()

        with factory() as tick:
            locked = tick.execute(
                sa.select(FamilyWave.id).where(FamilyWave.id == old_id).with_for_update()
            ).scalar_one()
            assert locked == old_id
            thread = threading.Thread(target=marker, daemon=True)
            thread.start()
            assert pid_ready.wait(_T)
            assert "error" not in outcome, outcome.get("error")
            tick.execute(
                sa.text(
                    "UPDATE family_waves SET status = 'running', started_at = now(), "
                    "scope = 'full', scope_reason = 'policy1', "
                    "planned_count = 0, asked_count = 0, attached_count = 0, pinned_count = 0, "
                    "skipped_answered = 0, skipped_error = 0, skipped_declined = 0 "
                    "WHERE id = :i"
                ),
                {"i": old_id},
            )
            waited = _backend_waits_for_a_lock(factory, outcome["pid"])
            tick.commit()
        thread.join(_T)

        assert waited, "отметка не встала на замок строки волны"
        assert not thread.is_alive() and "error" not in outcome, outcome.get("error")
        assert outcome["wave_id"] != old_id
        with factory() as session:
            (running,) = _waves(session, unit, status="running")
            (waiting,) = _waves(session, unit, status="waiting")
            assert running.id == old_id and running.edit_event_ids == [1]
            assert waiting.id == outcome["wave_id"] and waiting.edit_event_ids == [2]


def _unit_id_committed(factory) -> int:
    with factory() as session:
        return _unit_id(session, "M2")


# ---------------------------------------------------------------------------
#  Пять операций справочника
# ---------------------------------------------------------------------------

@pytest.fixture
def actor(db_session, factories):
    return factories.UserFactory.create().id


class TestActivateFamily:
    def test_marks_with_the_activation_event(self, db_session, actor):
        family = _draft_family(db_session, actor)
        unit = family.unit_id

        activate_family(db_session, family_id=family.id, actor_id=actor)

        events = _event_ids(db_session, family.id, "family_activated")
        assert len(events) == 1
        assert _waiting(db_session, unit).edit_event_ids == events

    def test_a_family_without_a_unit_marks_the_wave_without_a_unit(self, db_session, actor):
        family = _draft_family(db_session, actor, unit=None)

        activate_family(db_session, family_id=family.id, actor_id=actor)

        assert _waiting(db_session, None).edit_event_ids == _event_ids(
            db_session, family.id, "family_activated"
        )

    def test_a_refused_activation_does_not_mark(self, db_session, actor):
        family = _draft_family(db_session, actor, definition="Опр")
        family.definition = None
        db_session.flush()

        with pytest.raises(WorkFamilyError):
            activate_family(db_session, family_id=family.id, actor_id=actor)

        assert _waves(db_session, family.unit_id) == []


class TestUpdateFamily:
    def _active(self, db, actor, **kw):
        family = _draft_family(db, actor, **kw)
        activate_family(db, family_id=family.id, actor_id=actor)
        return family

    def test_a_new_title_of_an_active_family_marks_with_the_updated_event(self, db_session, actor):
        family = self._active(db_session, actor)
        unit = family.unit_id

        update_family(db_session, family_id=family.id, title="Другое имя", actor_id=actor)

        events = _event_ids(db_session, family.id, "family_updated")
        assert len(events) == 1
        assert _waiting(db_session, unit).edit_event_ids[-1] == events[0]
        assert len(_waiting(db_session, unit).edit_event_ids) == 2  # активация + правка

    def test_a_new_definition_of_an_active_family_marks(self, db_session, actor):
        family = self._active(db_session, actor)

        update_family(db_session, family_id=family.id, definition="Новое определение", actor_id=actor)

        assert len(_waiting(db_session, family.unit_id).edit_event_ids) == 2

    def test_only_the_category_of_an_active_family_does_not_mark(self, db_session, actor):
        family = self._active(db_session, actor)
        other = _other_category(db_session, family.family_category_id)
        before = list(_waiting(db_session, family.unit_id).edit_event_ids)

        update_family(db_session, family_id=family.id, family_category_id=other, actor_id=actor)

        assert _event_ids(db_session, family.id, "family_updated")  # правка была
        assert _waiting(db_session, family.unit_id).edit_event_ids == before

    def test_the_same_values_do_not_mark(self, db_session, actor):
        family = self._active(db_session, actor)
        before = list(_waiting(db_session, family.unit_id).edit_event_ids)

        update_family(
            db_session, family_id=family.id, title=family.title, definition=family.definition,
            actor_id=actor,
        )

        assert _waiting(db_session, family.unit_id).edit_event_ids == before

    def test_a_draft_does_not_mark(self, db_session, actor):
        family = _draft_family(db_session, actor)

        update_family(
            db_session, family_id=family.id, title="Другое имя", definition="Другое", actor_id=actor
        )

        assert _event_ids(db_session, family.id, "family_updated")
        assert _waves(db_session, family.unit_id) == []


class TestArchiveFamily:
    def test_an_active_family_marks_with_the_archived_event(self, db_session, actor):
        family = _draft_family(db_session, actor)
        activate_family(db_session, family_id=family.id, actor_id=actor)

        archive_family(db_session, family_id=family.id, actor_id=actor)

        events = _event_ids(db_session, family.id, "family_archived")
        assert len(events) == 1
        assert _waiting(db_session, family.unit_id).edit_event_ids[-1] == events[0]

    def test_a_draft_does_not_mark(self, db_session, actor):
        family = _draft_family(db_session, actor)

        archive_family(db_session, family_id=family.id, actor_id=actor)

        assert _event_ids(db_session, family.id, "family_archived")
        assert _waves(db_session, family.unit_id) == []


class TestMergeFamilies:
    def test_marks_the_unit_of_the_target_with_the_merged_event(self, db_session, actor):
        source = _draft_family(db_session, actor, title="Источник")
        target = _draft_family(db_session, actor, title="Цель")
        activate_family(db_session, family_id=source.id, actor_id=actor)
        activate_family(db_session, family_id=target.id, actor_id=actor)

        merge_families(
            db_session, source_family_id=source.id, target_family_id=target.id, actor_id=actor
        )

        (merged,) = _event_ids(db_session, source.id, "family_merged")
        events = _waiting(db_session, target.unit_id).edit_event_ids
        assert events[-1] == merged and len(events) == 3


class TestSetUnit:
    def test_an_active_family_marks_both_units_with_one_event(self, db_session, actor):
        family = _draft_family(db_session, actor, unit="M2")
        activate_family(db_session, family_id=family.id, actor_id=actor)
        old_unit = family.unit_id
        new_unit = _unit_id(db_session, "M3")

        set_unit(db_session, family_id=family.id, unit_name="M3", actor_id=actor)

        (updated,) = _event_ids(db_session, family.id, "family_updated")
        assert _waiting(db_session, old_unit).edit_event_ids[-1] == updated
        assert _waiting(db_session, new_unit).edit_event_ids == [updated]

    def test_a_draft_does_not_mark(self, db_session, actor):
        family = _draft_family(db_session, actor, unit="M2")
        old_unit = family.unit_id

        set_unit(db_session, family_id=family.id, unit_name="M3", actor_id=actor)

        assert _event_ids(db_session, family.id, "family_updated")
        assert _waves(db_session, old_unit) == []
        assert _waves(db_session, _unit_id(db_session, "M3")) == []

    def test_the_same_unit_does_not_mark(self, db_session, actor):
        family = _draft_family(db_session, actor, unit="M2")
        activate_family(db_session, family_id=family.id, actor_id=actor)
        before = list(_waiting(db_session, family.unit_id).edit_event_ids)

        set_unit(db_session, family_id=family.id, unit_name="M2", actor_id=actor)

        assert _waiting(db_session, family.unit_id).edit_event_ids == before


class TestOpposingSetUnit:
    def test_two_opposing_moves_do_not_deadlock(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch
    ):
        """Переносы X -> Y и Y -> X в параллельных транзакциях: единицы отмечаются в общем
        порядке. Между двумя отметками каждая транзакция ждёт, пока вторая не дойдёт до своей
        первой отметки или не встанет на замок: при порядке «старая, новая» это даёт цикл."""
        import services.work_families as wf

        factory = committing_session_factory
        user = committing_factories.UserFactory.create().id
        fam_x = _draft_family(committing_db, user, unit="M2", title="Семья в единице X")
        fam_y = _draft_family(committing_db, user, unit="M3", title="Семья в единице Y")
        for family in (fam_x, fam_y):
            activate_family(committing_db, family_id=family.id, actor_id=user)
        committing_db.commit()
        unit_x, unit_y = fam_x.unit_id, fam_y.unit_id
        plan = {"t1": (fam_x.id, "M3"), "t2": (fam_y.id, "M2")}

        real_mark = wf.mark_unit_edited
        state: dict[str, dict] = {"t1": {}, "t2": {}}

        def other(name):
            return "t2" if name == "t1" else "t1"

        def slow_mark(db, unit_id, event_id, *, settings):
            name = threading.current_thread().name
            first = "marked" not in state[name]
            result = real_mark(db, unit_id, event_id, settings=settings)
            state[name]["marked"] = True
            if first:
                deadline = time.monotonic() + 15
                peer = state[other(name)]
                while time.monotonic() < deadline:
                    if peer.get("marked"):
                        break
                    if peer.get("pid") and _backend_waits_for_a_lock(
                        factory, peer["pid"], timeout=0.2
                    ):
                        break
            return result

        monkeypatch.setattr(wf, "mark_unit_edited", slow_mark)
        outcome: dict[str, object] = {}

        def run(name):
            family_id, unit_name = plan[name]
            try:
                with factory() as session:
                    state[name]["pid"] = session.execute(
                        sa.text("SELECT pg_backend_pid()")
                    ).scalar_one()
                    set_unit(session, family_id=family_id, unit_name=unit_name, actor_id=user)
                    session.commit()
                outcome[name] = "ok"
            except Exception as exc:  # noqa: BLE001 — исход потока читает главный
                outcome[name] = type(exc).__name__

        threads = [threading.Thread(target=run, args=(n,), name=n, daemon=True) for n in plan]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(_T)

        assert not any(t.is_alive() for t in threads)
        assert outcome == {"t1": "ok", "t2": "ok"}
        with factory() as session:
            for unit in (unit_x, unit_y):
                events = _waiting(session, unit).edit_event_ids
                assert len(events) == 3  # своя активация + два переноса
                assert len(set(events)) == 3


class TestCreateFromSuggestionAndDiscovery:
    def test_create_family_from_suggestion_leaves_one_wave_with_the_activation(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        suggestion = _published(db_session, scene.context_ids[0], family_id=None)
        costs = seed_category_id(db_session)

        family_id = create_family_from_suggestion(
            db_session, suggestion_id=suggestion.id, title="Гарантийные работы",
            definition="О гарантии", family_category_id=costs, actor_id=scene.user.id,
        )

        (activated,) = _event_ids(db_session, family_id, "family_activated")
        wave = _waiting(db_session, scene.unit_id)
        assert wave.edit_event_ids[-1] == activated
        assert wave.edit_event_ids.count(activated) == 1
        # семья сцены тоже активировалась в той же единице: событий ровно по числу активаций
        assert len(wave.edit_event_ids) == 2

    def test_activate_discovery_leaves_one_wave_with_both_activations_in_order(self, act):
        _call(act, drafts=[act.d1.id, act.d2.id])

        wave = _waiting(act.db, act.unit)
        new_events = []
        for title in ("Новая семья один", "Новая семья два"):
            family_id = act.db.execute(
                sa.select(WorkFamily.id).where(WorkFamily.title == title)
            ).scalar_one()
            (event_id,) = _event_ids(act.db, family_id, "family_activated")
            new_events.append(event_id)
        assert wave.edit_event_ids[-2:] == new_events and new_events == sorted(new_events)
        assert len(_waves(act.db, act.unit, status="waiting")) == 1


def _other_category(db, current_id: int) -> int:
    from models import FamilyCategory

    return db.execute(
        sa.select(FamilyCategory.id).where(FamilyCategory.id != current_id).order_by(FamilyCategory.id)
    ).scalars().first()
