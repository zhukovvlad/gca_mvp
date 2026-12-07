"""Гонки запуска волны (спека `2026-12-04-reask-only-touched-design.md` §6.2, §2.4; план 2, задача
2): присоединение `running` против записи ответа, порядок замков с обычной сверкой, правка
справочника против запуска, отложенные контексты.

Чередование принудительное: барьер стоит на `after_cursor_execute` нужного запроса, ожидание
замка наблюдается опросом `pg_stat_activity.wait_event_type = 'Lock'`, а не сном. Потоки — с
`join(timeout=...)`: тест не виснет. Данные вымышлены.
"""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import logging
import threading
import time

import pytest
import sqlalchemy as sa
from sqlalchemy import event

import services.work_families as work_families
from models import FamilyWave, SemanticEvent, SemanticJob, SemanticJobAttempt
from services.family_change import acquire_family_locks
from services.family_waves import LaunchOutcome, WavePlan, launch_deferred, launch_wave, start_due_waves
from services.semantic_reconcile import NO_CAP, _lock_jobs, reconcile_semantic_jobs
from services.work_families import update_family
from tests.integration.test_semantic_queue_decisions import _make_job
from tests.integration.test_semantic_queue_worker import (
    NOW,
    S,
    _answer,
    _response,
    claim_next,
    record_result,
)
from tests.integration.test_semantic_queue_worker import _scene as worker_scene
from tests.integration.test_waves_launch import _job_in, _settings, _wave
from tests.integration.test_waves_mark import _backend_waits_for_a_lock
from tests.integration.test_work_variants_family_change import _bind_source, _two_families

pytestmark = pytest.mark.integration

#: Страховочный предел от зависания, секунды, а не измерение.
_T = 60.0


def _no_wave_errors(caplog) -> None:
    """`start_due_waves` глотает сбой фазы и пишет его в лог: без этой проверки взаимоблокировка
    или падение фазы B давали бы то же состояние волны, что штатное доисполнение (ревью задачи 2)."""
    errors = [
        record.getMessage()
        for record in caplog.records
        if record.name == "services.family_waves" and record.levelno >= logging.ERROR
    ]
    assert not errors, errors


class _Gate:
    """Останавливает сессию после первого запроса, подходящего под `match`: `reached` — «дошла»,
    `release` — «отпускаю»."""

    def __init__(self, session, match):
        self.reached = threading.Event()
        self.release = threading.Event()
        self._match = match
        self._fired = False
        self._connection = session.connection()
        event.listen(self._connection, "after_cursor_execute", self._hook)

    def _hook(self, _conn, _cursor, statement, _params, _ctx, _many):
        if self._fired or not self._match(statement):
            return
        self._fired = True
        self.reached.set()
        assert self.release.wait(_T), "барьер не отпустили"

    def remove(self):
        event.remove(self._connection, "after_cursor_execute", self._hook)


def _locks_jobs(statement: str) -> bool:
    return "FROM semantic_jobs" in statement and "FOR UPDATE" in statement


def _reads_jobs_of_contexts(statement: str) -> bool:
    return (
        "FROM semantic_jobs" in statement
        and "context_id IN" in statement
        and "FOR UPDATE" not in statement
    )


class _Thread:
    """Поток с собственной сессией: `pid` его бэкенда, барьер, исход или исключение."""

    def __init__(self, factory, body, *, gate_match=None):
        self.factory = factory
        self.body = body
        self.gate_match = gate_match
        self.pid: int | None = None
        self.gate: _Gate | None = None
        self.result = None
        self.error: BaseException | None = None
        self.started = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self.thread.start()
        assert self.started.wait(_T), "поток не открыл сессию"
        return self

    def _run(self):
        try:
            with self.factory() as db:
                self.pid = db.execute(sa.text("SELECT pg_backend_pid()")).scalar_one()
                if self.gate_match is not None:
                    self.gate = _Gate(db, self.gate_match)
                self.started.set()
                self.result = self.body(db)
                db.commit()
        except BaseException as exc:  # noqa: BLE001 — исход потока читает главный
            self.error = exc
            if self.gate is not None:
                self.gate.reached.set()
        finally:
            self.started.set()

    def join(self):
        self.thread.join(_T)
        assert not self.thread.is_alive(), "поток завис"


def _launch_body(wave_id, context_ids):
    def body(db):
        wave = db.execute(
            sa.select(FamilyWave).where(FamilyWave.id == wave_id).with_for_update()
        ).scalar_one()
        return launch_wave(db, wave, WavePlan(tuple(context_ids), frozenset()), source="wave")

    return body


def _launch_body_holding_the_job(wave_id, context_ids, job_id):
    """Запуск в сессии, которая уже держит объект задания (как шаг тика, прочитавший задания
    волны): исход обязан читаться по строке под замком, а не по объекту из карты сессии."""

    def body(db):
        held = db.get(SemanticJob, job_id)
        assert held.status == "running"
        wave = db.execute(
            sa.select(FamilyWave).where(FamilyWave.id == wave_id).with_for_update()
        ).scalar_one()
        return launch_wave(db, wave, WavePlan(tuple(context_ids), frozenset()), source="wave")

    return body


def _record_body(claim, family_id):
    def body(db):
        return record_result(db, claim, _response(_answer(family_id)), now=NOW, settings=S)

    return body


def _claimed_scene(committing_db, committing_factories):
    scene = worker_scene(committing_db, committing_factories, titles=("Устройство пола",))
    committing_db.commit()
    claim = claim_next(committing_db, settings=S, now=NOW)
    assert claim is not None and claim.job_id == scene.jobs[0].id
    return scene, claim


class TestJoinRunningRaceWithRecordResult:
    def test_the_answer_written_first_makes_an_answered_skip_not_an_attachment(
        self, committing_session_factory, committing_factories, committing_db
    ):
        factory = committing_session_factory
        scene, claim = _claimed_scene(committing_db, committing_factories)
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()

        writer = _Thread(factory, _record_body(claim, scene.family.id), gate_match=_locks_jobs)
        writer.start()
        assert writer.gate.reached.wait(_T), "запись не взяла замок задания"
        launcher = _Thread(factory, _launch_body(wave_id, scene.context_ids)).start()
        waited = _backend_waits_for_a_lock(factory, launcher.pid)
        writer.gate.release.set()
        writer.join()
        launcher.join()

        assert waited, "запуск не встал на замок задания"
        assert writer.error is None and launcher.error is None, (writer.error, launcher.error)
        assert launcher.result == LaunchOutcome(skipped_answered=1)
        with factory() as db:
            job = db.get(SemanticJob, scene.jobs[0].id)
            attempt = db.execute(
                sa.select(SemanticJobAttempt).where(SemanticJobAttempt.job_id == job.id)
            ).scalar_one()
            wave = db.get(FamilyWave, wave_id)
            assert (job.status, job.wave_id) == ("done", None)
            assert attempt.wave_id is None
            assert (wave.status, wave.attached_count, wave.skipped_answered) == ("done", 0, 1)

    def test_the_answer_written_first_is_read_under_the_lock_even_if_the_session_holds_the_job(
        self, committing_session_factory, committing_factories, committing_db
    ):
        """Сессия запуска уже держит объект задания в статусе `running` (ревью задачи 2: без
        `populate_existing` классификация взяла бы его из карты сессии и присоединила бы
        отвеченное задание)."""
        factory = committing_session_factory
        scene, claim = _claimed_scene(committing_db, committing_factories)
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()

        writer = _Thread(factory, _record_body(claim, scene.family.id), gate_match=_locks_jobs)
        writer.start()
        assert writer.gate.reached.wait(_T), "запись не взяла замок задания"
        launcher = _Thread(
            factory, _launch_body_holding_the_job(wave_id, scene.context_ids, scene.jobs[0].id)
        ).start()
        waited = _backend_waits_for_a_lock(factory, launcher.pid)
        writer.gate.release.set()
        writer.join()
        launcher.join()

        assert waited, "запуск не встал на замок задания"
        assert writer.error is None and launcher.error is None, (writer.error, launcher.error)
        assert launcher.result == LaunchOutcome(skipped_answered=1)
        with factory() as db:
            job = db.get(SemanticJob, scene.jobs[0].id)
            assert (job.status, job.wave_id) == ("done", None)

    def test_the_wave_first_attaches_and_the_answer_lands_in_the_attempt_of_the_wave(
        self, committing_session_factory, committing_factories, committing_db
    ):
        factory = committing_session_factory
        scene, claim = _claimed_scene(committing_db, committing_factories)
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()

        launcher = _Thread(
            factory, _launch_body(wave_id, scene.context_ids), gate_match=_locks_jobs
        ).start()
        assert launcher.gate.reached.wait(_T), "запуск не взял замки заданий"
        writer = _Thread(factory, _record_body(claim, scene.family.id)).start()
        waited = _backend_waits_for_a_lock(factory, writer.pid)
        launcher.gate.release.set()
        launcher.join()
        writer.join()

        assert waited, "запись ответа не встала на замок задания"
        assert launcher.error is None and writer.error is None, (launcher.error, writer.error)
        assert launcher.result == LaunchOutcome(attached=1)
        with factory() as db:
            job = db.get(SemanticJob, scene.jobs[0].id)
            attempt = db.execute(
                sa.select(SemanticJobAttempt).where(SemanticJobAttempt.job_id == job.id)
            ).scalar_one()
            assert job.status == "done"
            assert attempt.finished_at is not None and attempt.wave_id == wave_id
            assert job.wave_id == wave_id


def _settled(factory, runner: _Thread, *, timeout: float = 20.0) -> None:
    """Ждёт, пока поток либо закончит, либо встанет на замок."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline and runner.thread.is_alive():
        if _backend_waits_for_a_lock(factory, runner.pid, timeout=0.2):
            return


class TestLockOrderAgainstPlainReconcile:
    @pytest.mark.parametrize("first", ["launcher", "reconciler"])
    def test_a_launch_and_a_plain_reconcile_of_an_a_b_a_context_do_not_deadlock(
        self, committing_session_factory, committing_factories, committing_db, first
    ):
        """Старое задание A (`cancelled/input_changed`, меньший `id`) снова на текущем отпечатке,
        новое B `pending` на прежнем. Запуск волны и обычная сверка оба прочитали план и стоят на
        барьере; их отпускают один за другим, второго - когда первый закончил или встал на замок:
        так цикл «A держит одна, B - другая» возможен, если замки берутся в разном порядке. Общий
        порядок по `id` его не допускает: A оживает один раз, B отменяется."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        job_a = _job_in(
            committing_db, context, "cancelled", cancel_reason="input_changed",
            unit_id=scene.unit_id,
        )
        job_b = _make_job(
            committing_db, context, request_hash="hash-of-the-middle", unit_id=scene.unit_id
        )
        assert job_a.id < job_b.id
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()

        def plain(db):
            return reconcile_semantic_jobs(db, [context], cap=NO_CAP, source="operation")

        runners = {
            "launcher": _Thread(
                factory, _launch_body(wave_id, [context]), gate_match=_reads_jobs_of_contexts
            ).start(),
            "reconciler": _Thread(factory, plain, gate_match=_reads_jobs_of_contexts).start(),
        }
        assert all(r.gate.reached.wait(_T) for r in runners.values())
        second = "reconciler" if first == "launcher" else "launcher"
        runners[first].gate.release.set()
        _settled(factory, runners[first])
        runners[second].gate.release.set()
        for runner in runners.values():
            runner.join()

        assert all(r.error is None for r in runners.values()), {
            name: repr(r.error) for name, r in runners.items()
        }
        with factory() as db:
            a = db.get(SemanticJob, job_a.id)
            b = db.get(SemanticJob, job_b.id)
            assert (a.status, a.retry_generation) == ("pending", 1)
            assert (b.status, b.cancel_reason) == ("cancelled", "input_changed")
            assert db.get(FamilyWave, wave_id).planned_count == 1


class TestEditRaceWithTwoStepStart:
    def test_a_registry_edit_holding_job_locks_and_a_wave_start_finish_without_deadlock(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch, caplog
    ):
        """R2: правка справочника держит замки контекстов и заданий, запуск ждёт их в доисполнении,
        а правка в конце отмечает единицу. Если бы запуск держал строку ждущей волны, пока ждёт
        замки заданий, это был бы цикл; в две транзакции строка ждущей волны уже `running`, и
        отметка заводит новую ждущую волну."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories, titles=("Пол один", "Пол два"))
        first, second = scene.context_ids
        job_ids = []
        for context in (first, second):
            _bind_source(committing_db, scene, context, scene.family)
            job_ids.append(_make_job(committing_db, context, unit_id=scene.unit_id).id)
        committing_db.execute(
            sa.update(FamilyWave).where(FamilyWave.status == "waiting").values(
                due_at=sa.func.now() - sa.text("interval '1 minute'")
            )
        )
        committing_db.commit()
        marking = threading.Event()
        go = threading.Event()
        real_mark = work_families.mark_unit_edited

        def slow_mark(db, unit_id, event_id, *, settings):
            if threading.current_thread().name == "editor":
                marking.set()
                assert go.wait(_T), "правку не отпустили"
            return real_mark(db, unit_id, event_id, settings=settings)

        monkeypatch.setattr(work_families, "mark_unit_edited", slow_mark)
        outcome: dict = {}

        def edit():
            try:
                with factory() as db:
                    outcome["editor_pid"] = db.execute(sa.text("SELECT pg_backend_pid()")).scalar_one()
                    # Замки, которые правка берёт в своей сверке до отметки: контексты и их задания.
                    acquire_family_locks(
                        db, [(c, None) for c in scene.context_ids], release_on_failure=False
                    )
                    _lock_jobs(db, job_ids)
                    update_family(
                        db, family_id=scene.family.id, definition="Определение переписано",
                        actor_id=scene.user.id,
                    )
                    db.commit()
                outcome["editor"] = "ok"
            except Exception as exc:  # noqa: BLE001
                outcome["editor"] = repr(exc)

        def start():
            try:
                outcome["started"] = start_due_waves(
                    factory, settings=_settings(), now=_now_plus_a_minute()
                )
                outcome["start"] = "ok"
            except Exception as exc:  # noqa: BLE001
                outcome["start"] = repr(exc)

        caplog.set_level(logging.ERROR, logger="services.family_waves")
        editor = threading.Thread(target=edit, name="editor", daemon=True)
        starter = threading.Thread(target=start, name="starter", daemon=True)
        editor.start()
        assert marking.wait(_T), "правка не дошла до отметки"
        starter.start()
        waited = _some_other_backend_waits_for_a_lock(factory, exclude={outcome["editor_pid"]})
        go.set()
        editor.join(_T)
        starter.join(_T)

        assert waited, "запуск не встал на замок, держимый правкой"
        assert not editor.is_alive() and not starter.is_alive()
        assert outcome["editor"] == "ok" and outcome["start"] == "ok", outcome
        assert outcome["started"] == 1
        _no_wave_errors(caplog)
        with factory() as db:
            edited = db.execute(
                sa.select(sa.func.max(SemanticEvent.id)).where(
                    SemanticEvent.family_id == scene.family.id,
                    SemanticEvent.event_type == "family_updated",
                )
            ).scalar_one()
            waiting = db.execute(
                sa.select(FamilyWave).where(
                    FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "waiting"
                )
            ).scalar_one()
            assert edited in waiting.edit_event_ids
            running = db.execute(
                sa.select(FamilyWave).where(
                    FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "running"
                )
            ).scalar_one()
            assert edited not in running.edit_event_ids


def _now_plus_a_minute():
    import datetime as dt

    return dt.datetime.now(dt.UTC) + dt.timedelta(minutes=1)


def _some_other_backend_waits_for_a_lock(factory, *, exclude, timeout: float = 20.0) -> bool:
    deadline = time.monotonic() + timeout
    with factory() as probe:
        while time.monotonic() < deadline:
            waiting = probe.execute(
                sa.text(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                    "AND wait_event_type = 'Lock' AND pid <> ALL(:excluded) "
                    "AND pid <> pg_backend_pid()"
                ),
                {"excluded": list(exclude)},
            ).scalar_one()
            probe.rollback()
            if waiting:
                return True
            time.sleep(0.02)
    return False


class TestDeferredContext:
    def _scene(self, committing_db, committing_factories):
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()
        return scene, context, wave_id

    def _jobs(self, factory, context):
        with factory() as db:
            return list(
                db.execute(sa.select(SemanticJob).where(SemanticJob.context_id == context)).scalars()
            )

    def test_a_context_held_by_another_transaction_is_deferred_then_asked_exactly_once(
        self, committing_session_factory, committing_factories, committing_db, caplog
    ):
        factory = committing_session_factory
        scene, context, wave_id = self._scene(committing_db, committing_factories)
        holder = factory()
        try:
            acquire_family_locks(holder, [(context, None)], release_on_failure=False)

            with caplog.at_level(logging.ERROR, logger="services.family_waves"):
                started = start_due_waves(
                    factory, settings=_settings(), now=_now_plus_a_minute()
                )
            # Состояние «running, весь план в списке» дала бы и упавшая фаза B: её отличает лог.
            _no_wave_errors(caplog)

            with factory() as db:
                wave = db.get(FamilyWave, wave_id)
                assert started == 1
                assert (wave.status, wave.deferred_context_ids) == ("running", [context])
                assert (wave.planned_count, wave.asked_count, wave.attached_count) == (0, 0, 0)
            assert self._jobs(factory, context) == []
        finally:
            holder.rollback()
            holder.close()

        with factory() as db:
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == wave_id).with_for_update()
            ).scalar_one()
            outcome = launch_deferred(db, wave)
            db.commit()

        assert outcome.asked == 1
        (job,) = self._jobs(factory, context)
        with factory() as db:
            wave = db.get(FamilyWave, wave_id)
            assert (wave.status, wave.deferred_context_ids, wave.planned_count) == ("running", [], 1)
            assert (job.wave_id, job.wave_generation) == (wave_id, 0)

    def test_a_holder_that_reconciled_the_context_itself_gives_an_attachment_not_a_second_job(
        self, committing_session_factory, committing_factories, committing_db, caplog
    ):
        factory = committing_session_factory
        scene, context, wave_id = self._scene(committing_db, committing_factories)
        holder = factory()
        try:
            acquire_family_locks(holder, [(context, None)], release_on_failure=False)
            with caplog.at_level(logging.ERROR, logger="services.family_waves"):
                start_due_waves(factory, settings=_settings(), now=_now_plus_a_minute())
            _no_wave_errors(caplog)
            reconcile_semantic_jobs(holder, [context], cap=NO_CAP, source="operation")
            holder.commit()
        finally:
            holder.close()

        with factory() as db:
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == wave_id).with_for_update()
            ).scalar_one()
            outcome = launch_deferred(db, wave)
            db.commit()

        assert (outcome.attached, outcome.asked) == (1, 0)
        (job,) = self._jobs(factory, context)
        with factory() as db:
            wave = db.get(FamilyWave, wave_id)
            assert wave.deferred_context_ids == [] and wave.attached_count == 1
            assert job.wave_id == wave_id



def _claims_a_job(statement: str) -> bool:
    return "FROM semantic_jobs" in statement and "SKIP LOCKED" in statement


class TestDeferredListAgainstClaimOfTheWaveJob:
    def test_the_second_phase_and_a_claim_of_a_job_already_in_the_wave_do_not_deadlock(
        self, committing_session_factory, committing_factories, committing_db, caplog
    ):
        """Вставка попытки в `claim_next` (`wave_id` -> внешний ключ) берёт `KEY SHARE` на строке
        волны. Фаза B держит волну и ждёт замок задания, захват держит задание и ждёт строку
        волны: при `FOR UPDATE` на волне это цикл, `FOR NO KEY UPDATE` с `KEY SHARE` совместим."""
        import services.family_waves as family_waves

        factory = committing_session_factory
        scene, _claim = _claimed_scene(committing_db, committing_factories)
        (context,) = scene.context_ids
        job_id = scene.jobs[0].id
        # вернуть задание в ждущие: захват из `_claimed_scene` нужен только для сцены
        committing_db.execute(
            sa.text(
                "UPDATE semantic_jobs SET status = 'pending', claim_token = NULL WHERE id = :j"
            ),
            {"j": job_id},
        )
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.execute(
            sa.text(
                "UPDATE family_waves SET status = 'running', started_at = now(), planned_count = 0, "
                "asked_count = 0, attached_count = 0, pinned_count = 0, skipped_answered = 0, "
                "skipped_error = 0, skipped_declined = 0, deferred_context_ids = ARRAY[:c]::bigint[] "
                "WHERE id = :w"
            ),
            {"c": context, "w": wave_id},
        )
        committing_db.execute(
            sa.text("UPDATE semantic_jobs SET wave_id = :w, wave_generation = retry_generation "
                    "WHERE id = :j"),
            {"w": wave_id, "j": job_id},
        )
        committing_db.commit()

        claimer = _Thread(
            factory, lambda db: claim_next(db, settings=S, now=NOW), gate_match=_claims_a_job
        ).start()
        assert claimer.gate.reached.wait(_T), "захват не взял задание"
        outcome: dict = {}

        def phase_b():
            try:
                family_waves._start_phase_b(factory, wave_id)
                outcome["b"] = "ok"
            except Exception as exc:  # noqa: BLE001
                outcome["b"] = repr(exc)

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            b_thread = threading.Thread(target=phase_b, daemon=True)
            b_thread.start()
            waited = _some_other_backend_waits_for_a_lock(factory, exclude={claimer.pid})
            claimer.gate.release.set()
            claimer.join()
            b_thread.join(_T)

        assert waited, "фаза B не встала на замок задания"
        assert not b_thread.is_alive() and outcome["b"] == "ok", outcome
        assert claimer.error is None, repr(claimer.error)
        _no_wave_errors(caplog)
        with factory() as db:
            attempt = db.execute(
                sa.select(SemanticJobAttempt).where(SemanticJobAttempt.job_id == job_id)
                .order_by(SemanticJobAttempt.id.desc())
            ).scalars().first()
            assert attempt.wave_id == wave_id
