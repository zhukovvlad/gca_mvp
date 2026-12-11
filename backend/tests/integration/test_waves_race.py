"""Гонки запуска волны (спека `2026-12-04-reask-only-touched-design.md` §6.2, §2.4; план 2, задача
2): присоединение `running` против записи ответа, порядок замков с обычной сверкой, правка
справочника против запуска, отложенные контексты.

Чередование принудительное: барьер стоит на `after_cursor_execute` нужного запроса, ожидание
замка наблюдается опросом `pg_stat_activity.wait_event_type = 'Lock'`, а не сном. Потоки — с
`join(timeout=...)`: тест не виснет. Данные вымышлены.
"""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import datetime
import logging
import threading
import time

import pytest
import sqlalchemy as sa
from sqlalchemy import event

import services.work_families as work_families
from models import (
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    FamilyWave,
    SemanticEvent,
    SemanticJob,
    SemanticJobAttempt,
)
from services.family_change import acquire_family_locks
from services.family_waves import (
    LaunchOutcome,
    WavePlan,
    _handed_over,
    finish_waves,
    launch_deferred,
    launch_wave,
    mark_unit_edited,
    start_due_waves,
    tick_waves,
)
from services.semantic_decisions import confirm_unit_reask, preview_unit_reask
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


def _launch_body_holding_the_job(wave_id, context_ids, job_id, *, held, written):
    """Запуск в сессии, которая уже держит объект задания (как шаг тика, прочитавший задания
    волны): сначала читает объект (`running`) и сообщает `held`, потом ждёт `written` (запись
    закоммитила) и только затем запускает волну в той же сессии. Исход обязан читаться по строке
    под замком, а не по объекту из карты сессии."""

    def body(db):
        job = db.get(SemanticJob, job_id)
        assert job.status == "running"
        held.set()
        assert written.wait(_T), "запись не закоммитила"
        wave = db.execute(
            sa.select(FamilyWave).where(FamilyWave.id == wave_id).with_for_update()
        ).scalar_one()
        return launch_wave(db, wave, WavePlan(tuple(context_ids), frozenset()), source="wave")

    return body


def _next_pass(factory, wave_id):
    """Следующий проход доисполнения: волна под замком в новой сессии."""
    with factory() as db:
        wave = db.execute(
            sa.select(FamilyWave).where(FamilyWave.id == wave_id).with_for_update()
        ).scalar_one()
        outcome = launch_deferred(db, wave)
        db.commit()
    return outcome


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
        """Запись ответа держит замок задания: запуск его не ждёт (пробный замок), строка остаётся в
        отложенных; после коммита записи следующий проход даёт пропуск «отвечено», не присоединение."""
        factory = committing_session_factory
        scene, claim = _claimed_scene(committing_db, committing_factories)
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()

        writer = _Thread(factory, _record_body(claim, scene.family.id), gate_match=_locks_jobs)
        writer.start()
        assert writer.gate.reached.wait(_T), "запись не взяла замок задания"
        launcher = _Thread(factory, _launch_body(wave_id, scene.context_ids)).start()
        launcher.thread.join(_T)
        launcher_finished = not launcher.thread.is_alive()  # до отпускания записи
        writer.gate.release.set()
        writer.join()
        launcher.join()

        assert launcher_finished, "запуск ждал замка задания"
        assert writer.error is None and launcher.error is None, (writer.error, launcher.error)
        assert launcher.result == LaunchOutcome()
        with factory() as db:
            wave = db.get(FamilyWave, wave_id)
            assert wave.status == "running"
            assert wave.deferred_context_ids == sorted(scene.context_ids)
            assert (wave.attached_count, wave.skipped_answered) == (0, 0)

        assert _next_pass(factory, wave_id) == LaunchOutcome(skipped_answered=1)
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
        """Сессия запуска сначала читает объект задания (`running`), пока запись держит замок; запись
        коммитит, и только потом та же сессия запускает волну (ревью задачи 2: без `populate_existing`
        классификация взяла бы объект из карты сессии и присоединила бы отвеченное задание)."""
        factory = committing_session_factory
        scene, claim = _claimed_scene(committing_db, committing_factories)
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()

        held, written = threading.Event(), threading.Event()
        writer = _Thread(factory, _record_body(claim, scene.family.id), gate_match=_locks_jobs)
        writer.start()
        assert writer.gate.reached.wait(_T), "запись не взяла замок задания"
        launcher = _Thread(
            factory,
            _launch_body_holding_the_job(
                wave_id, scene.context_ids, scene.jobs[0].id, held=held, written=written
            ),
        ).start()
        try:
            assert held.wait(_T), "сессия запуска не прочла задание"
            writer.gate.release.set()
            writer.join()
        finally:
            written.set()  # запись закоммитила (или тест упал: поток не виснет)
        launcher.join()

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
        """R2: правка справочника держит замки контекстов и заданий и стоит на отметке единицы.
        Запуск не ждёт замков заданий (пробный замок): он завершается, пока правка стоит, и откладывает
        занятые строки; цикла нет и в две транзакции строка ждущей волны уже `running`, отметка
        заводит новую ждущую волну."""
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
        starter.join(_T)
        starter_finished = not starter.is_alive()  # правка ещё стоит на отметке
        try:
            assert starter_finished, "запуск ждал замков, держимых правкой"
            assert outcome["start"] == "ok" and outcome["started"] == 1, outcome
            _no_wave_errors(caplog)
            with factory() as db:
                running = db.execute(
                    sa.select(FamilyWave).where(
                        FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "running"
                    )
                ).scalar_one()
                assert running.deferred_context_ids == sorted(scene.context_ids)
                jobs = db.execute(
                    sa.select(SemanticJob.id).where(SemanticJob.context_id.in_(scene.context_ids))
                ).scalars().all()
                assert sorted(jobs) == sorted(job_ids)  # заданий по свежему отпечатку нет
        finally:
            go.set()
            editor.join(_T)
        assert not editor.is_alive()
        assert outcome["editor"] == "ok", outcome
        # тик: волна видит новую ждущую волну и отдаёт ей занятые строки
        finish_waves(factory, settings=_settings())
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
            # Запущенная волна: запуск отложил занятые строки (правка держала их задания и стояла на
            # отметке); после коммита правки тик увидел новую ждущую волну и отдал контексты ей:
            # запущенная волна без заданий - `done` (§6.2, шаг 5). Ни одного задания по свежему
            # отпечатку нет.
            started = db.execute(
                sa.select(FamilyWave).where(
                    FamilyWave.unit_id == scene.unit_id, FamilyWave.status.in_(("running", "done"))
                )
            ).scalar_one()
            assert edited not in started.edit_event_ids and started.id < waiting.id
            assert (started.status, started.planned_count, started.deferred_context_ids) == (
                "done", 0, [],
            )
            jobs = db.execute(
                sa.select(SemanticJob.id).where(SemanticJob.context_id.in_(scene.context_ids))
            ).scalars().all()
            assert sorted(jobs) == sorted(job_ids)  # только задания сцены, свежих сверка не оставила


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
        волны. Цикла нет, потому что фаза B не ждёт замка задания вовсе (пробный замок): она
        завершается, пока захват держит задание, а строка остаётся в списке до следующего прохода."""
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
                "skipped_error = 0, skipped_declined = 0, scope = 'full', scope_reason = 'policy1', "
                "deferred_context_ids = ARRAY[:c]::bigint[] "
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
            b_thread.join(_T)
            b_finished = not b_thread.is_alive()  # захват ещё стоит в воротах
            try:
                assert b_finished, "фаза B ждала замка задания"
                assert outcome["b"] == "ok", outcome
                with factory() as db:
                    wave = db.get(FamilyWave, wave_id)
                    assert wave.status == "running"
                    assert wave.deferred_context_ids == [context]
            finally:
                claimer.gate.release.set()
            claimer.join()

        assert claimer.error is None, repr(claimer.error)
        _no_wave_errors(caplog)
        with factory() as db:
            attempt = db.execute(
                sa.select(SemanticJobAttempt).where(SemanticJobAttempt.job_id == job_id)
                .order_by(SemanticJobAttempt.id.desc())
            ).scalars().first()
            assert attempt.wave_id == wave_id

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            finish_waves(factory, settings=_settings())
        _no_wave_errors(caplog)
        with factory() as db:
            wave = db.get(FamilyWave, wave_id)
            assert (wave.attached_count, wave.deferred_context_ids) == (1, [])


class TestOlderWaveDoesNotTakeTheJobOfANewerOne:
    """Codex, ревью 1, P1: отложенный контекст старой волны W1 не должен поставить задание по
    свежему отпечатку раньше тихого окна новой волны W2 и не должен забрать задание и открытую
    попытку у W2 (§6.2, шаг 5)."""

    QUIET_S = 600

    def _jobs(self, factory, context):
        with factory() as db:
            return list(
                db.execute(sa.select(SemanticJob).where(SemanticJob.context_id == context)).scalars()
            )

    def _scene_with_w1_deferring_c(self, factory, committing_db, committing_factories):
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        w1 = _wave(committing_db, scene.unit_id).id
        committing_db.commit()
        holder = factory()
        try:
            acquire_family_locks(holder, [(context, None)], release_on_failure=False)
            assert start_due_waves(factory, settings=_settings(), now=_now_plus_a_minute()) == 1
            with factory() as db:
                assert db.get(FamilyWave, w1).deferred_context_ids == [context]
            # правка единицы по настоящему пути отметки: W2 ждёт, тихое окно — QUIET_S
            quiet = _settings().model_copy(update={"SEMANTIC_WAVE_QUIET_S": self.QUIET_S})
            with factory() as db:
                w2 = mark_unit_edited(db, scene.unit_id, 1, settings=quiet)
                db.commit()
        finally:
            holder.rollback()
            holder.close()
        return scene, context, w1, w2

    def _w1_counters(self, factory, w1):
        with factory() as db:
            wave = db.get(FamilyWave, w1)
            return (
                wave.deferred_context_ids, wave.asked_count, wave.attached_count,
                wave.skipped_answered, wave.skipped_error, wave.skipped_declined,
            )

    def test_before_the_quiet_window_of_w2_ends_no_job_is_made_and_w1_drops_the_context(
        self, committing_session_factory, committing_factories, committing_db, caplog
    ):
        factory = committing_session_factory
        scene, context, w1, w2 = self._scene_with_w1_deferring_c(
            factory, committing_db, committing_factories
        )

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            tick_waves(factory, settings=_settings(), now=datetime.datetime.now(datetime.UTC))
        _no_wave_errors(caplog)

        assert self._jobs(factory, context) == []
        assert self._w1_counters(factory, w1) == ([], 0, 0, 0, 0, 0)
        with factory() as db:
            assert db.get(FamilyWave, w2).status == "waiting"

    def test_after_the_quiet_window_the_job_and_its_open_attempt_stay_with_w2(
        self, committing_session_factory, committing_factories, committing_db, caplog
    ):
        factory = committing_session_factory
        scene, context, w1, w2 = self._scene_with_w1_deferring_c(
            factory, committing_db, committing_factories
        )
        later = datetime.datetime.now(datetime.UTC) + datetime.timedelta(seconds=self.QUIET_S + 60)

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            tick_waves(factory, settings=_settings(), now=later)
        _no_wave_errors(caplog)

        (job,) = self._jobs(factory, context)
        assert (job.wave_id, job.wave_generation) == (w2, job.retry_generation)
        assert self._w1_counters(factory, w1) == ([], 0, 0, 0, 0, 0)

        with factory() as db:
            claim = claim_next(db, settings=S, now=later)
            db.commit()
        assert claim is not None and claim.job_id == job.id
        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            finish_waves(factory, settings=_settings())
            tick_waves(factory, settings=_settings(), now=later)
        _no_wave_errors(caplog)

        with factory() as db:
            current = db.get(SemanticJob, job.id)
            attempts = list(
                db.execute(
                    sa.select(SemanticJobAttempt).where(
                        SemanticJobAttempt.job_id == job.id, SemanticJobAttempt.finished_at.is_(None)
                    )
                ).scalars()
            )
            assert current.wave_id == w2 and len(attempts) == 1
            assert attempts[0].wave_id == w2
            assert db.get(FamilyWave, w2).status == "running"

    def test_a_job_owned_by_a_running_wave_started_later_is_not_taken_without_the_hand_over(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch
    ):
        """Защита 2 отдельно: W2 `running`, начата позже W1 и владеет заданием текущего отпечатка
        в `pending`. Передача (защита 1) заменена пустой: окно «правка между чтением передачи и
        сверкой» оставляет именно такое состояние."""
        calls: list[int] = []
        monkeypatch.setattr(
            "services.family_waves._handed_over", lambda *_a, **_k: calls.append(1) or set()
        )
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        now = datetime.datetime.now(datetime.UTC)
        plan = dict(
            planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
            skipped_answered=0, skipped_error=0, skipped_declined=0,
            scope="full", scope_reason="policy1",
        )
        w1 = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=now, deferred_context_ids=[context], **plan,
        )
        committing_db.add(w1)
        committing_db.flush()
        w2 = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=now + datetime.timedelta(seconds=5), **plan,
        )
        committing_db.add(w2)
        committing_db.flush()
        committing_db.commit()
        with factory() as db:
            reconcile_semantic_jobs(db, [context], cap=NO_CAP, source="operation")
            db.commit()
        (job,) = self._jobs(factory, context)
        with factory() as db:
            db.execute(
                sa.update(SemanticJob).where(SemanticJob.id == job.id).values(
                    wave_id=w2.id, wave_generation=SemanticJob.retry_generation
                )
            )
            db.commit()

        with factory() as db:
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == w1.id).with_for_update()
            ).scalar_one()
            outcome = launch_deferred(db, wave)
            db.commit()

        assert calls, "guard 1 stub was not called: the test no longer isolates guard 2"
        assert outcome == LaunchOutcome()
        (job,) = self._jobs(factory, context)
        assert job.wave_id == w2.id
        assert self._w1_counters(factory, w1.id) == ([], 0, 0, 0, 0, 0)

    def test_a_job_in_privacy_hold_of_a_finished_wave_started_later_is_not_taken(
        self, committing_session_factory, committing_factories, committing_db
    ):
        """Реревью: защита 2 без подмены защиты 1. W2 `done` (передача её не видит), начата позже
        W1 и владеет заданием текущего отпечатка в `privacy_hold` (волну `done` оно не держит,
        §6.2, шаг 5): W1 его не присоединяет и исхода не даёт."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        committing_db.execute(sa.delete(FamilyWave).where(FamilyWave.status == "waiting"))
        now = datetime.datetime.now(datetime.UTC)
        plan = dict(
            planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
            skipped_answered=0, skipped_error=0, skipped_declined=0,
            scope="full", scope_reason="policy1",
        )
        w1 = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=now, deferred_context_ids=[context], **plan,
        )
        committing_db.add(w1)
        committing_db.flush()
        later = now + datetime.timedelta(seconds=5)
        w2 = FamilyWave(
            unit_id=scene.unit_id, status="done", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=later, finished_at=later, **plan,
        )
        committing_db.add(w2)
        committing_db.flush()
        committing_db.commit()
        with factory() as db:
            reconcile_semantic_jobs(db, [context], cap=NO_CAP, source="operation")
            db.commit()
        (job,) = self._jobs(factory, context)
        with factory() as db:
            db.execute(
                sa.update(SemanticJob).where(SemanticJob.id == job.id).values(
                    status="privacy_hold", privacy_matches=[{"match": "x"}],
                    wave_id=w2.id, wave_generation=SemanticJob.retry_generation,
                )
            )
            db.commit()

        with factory() as db:
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == w1.id).with_for_update()
            ).scalar_one()
            assert _handed_over(db, wave, [context]) == set()  # передача здесь не срабатывает
            outcome = launch_deferred(db, wave)
            db.commit()

        assert outcome == LaunchOutcome()
        (job,) = self._jobs(factory, context)
        assert (job.status, job.wave_id) == ("privacy_hold", w2.id)
        assert self._w1_counters(factory, w1.id) == ([], 0, 0, 0, 0, 0)

    def test_a_job_of_a_wave_with_a_larger_id_but_started_earlier_is_attached(
        self, committing_session_factory, committing_factories, committing_db
    ):
        """Реревью: защита 2 упорядочивает по `(started_at, id)`, а не по `id`. Ревизия R создана
        позже W1 (больший `id`), но начата раньше: её задание текущего отпечатка W1 присоединяет,
        как задание более старой волны (§6.2, шаг 5)."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        committing_db.execute(sa.delete(FamilyWave).where(FamilyWave.status == "waiting"))
        now = datetime.datetime.now(datetime.UTC)
        plan = dict(
            planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
            skipped_answered=0, skipped_error=0, skipped_declined=0,
            scope="full", scope_reason="policy1",
        )
        w1 = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=now, deferred_context_ids=[context], **plan,
        )
        committing_db.add(w1)
        committing_db.flush()
        earlier = now - datetime.timedelta(seconds=5)
        revision = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="revision", policy_version=1,
            edit_event_ids=[], due_at=earlier, started_at=earlier, **{**plan, "scope_reason": "revision"},
        )
        committing_db.add(revision)
        committing_db.flush()
        assert revision.id > w1.id
        committing_db.commit()
        with factory() as db:
            reconcile_semantic_jobs(db, [context], cap=NO_CAP, source="operation")
            db.commit()
        (job,) = self._jobs(factory, context)
        with factory() as db:
            db.execute(
                sa.update(SemanticJob).where(SemanticJob.id == job.id).values(
                    wave_id=revision.id, wave_generation=SemanticJob.retry_generation
                )
            )
            db.commit()

        with factory() as db:
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == w1.id).with_for_update()
            ).scalar_one()
            outcome = launch_deferred(db, wave)
            db.commit()

        assert outcome == LaunchOutcome(attached=1)
        (job,) = self._jobs(factory, context)
        assert (job.wave_id, job.wave_generation) == (w1.id, job.retry_generation)

    def test_w1_finishing_after_the_request_of_w2_was_claimed_leaves_the_open_attempt_with_w2(
        self, committing_session_factory, committing_factories, committing_db, caplog
    ):
        """Ревью: развилка «после срока» тиком целиком завершает W1 раньше захвата, и попытка там
        не под угрозой. Здесь W1 ещё держит C в списке, когда запрос W2 уже взят захватом: без
        защит доисполнение W1 присоединило бы `running`-задание и перенесло бы открытую попытку."""
        factory = committing_session_factory
        scene, context, w1, w2 = self._scene_with_w1_deferring_c(
            factory, committing_db, committing_factories
        )
        later = datetime.datetime.now(datetime.UTC) + datetime.timedelta(seconds=self.QUIET_S + 60)

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            assert start_due_waves(factory, settings=_settings(), now=later) == 1
        _no_wave_errors(caplog)
        (job,) = self._jobs(factory, context)
        assert job.wave_id == w2
        with factory() as db:
            claim = claim_next(db, settings=S, now=later)
            db.commit()
        assert claim is not None and claim.job_id == job.id
        with factory() as db:  # сцена кражи: W1 идёт и всё ещё держит C
            wave = db.get(FamilyWave, w1)
            assert (wave.status, wave.deferred_context_ids) == ("running", [context])

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            finish_waves(factory, settings=_settings())
        _no_wave_errors(caplog)

        with factory() as db:
            current = db.get(SemanticJob, job.id)
            (attempt,) = db.execute(
                sa.select(SemanticJobAttempt).where(
                    SemanticJobAttempt.job_id == job.id, SemanticJobAttempt.finished_at.is_(None)
                )
            ).scalars()
            assert (current.status, current.wave_id) == ("running", w2)
            assert attempt.wave_id == w2
            assert db.get(FamilyWave, w2).status == "running"
        assert self._w1_counters(factory, w1) == ([], 0, 0, 0, 0, 0)

    @pytest.mark.parametrize(
        ("owner", "stale_generation"),
        [("older", False), ("newer", True)],
        ids=["owned-by-an-older-wave", "newer-owner-of-a-past-generation"],
    )
    def test_a_job_of_an_older_wave_or_of_a_past_generation_is_still_attached(
        self, committing_session_factory, committing_factories, committing_db, owner, stale_generation
    ):
        """Ревью: граница защиты 2. Задание старшей волны и задание более новой волны, но прежнего
        поколения («Повторить»), волна присоединяет, как прежде (§6.2, шаг 5)."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        # ждущая волна, заведённая активациями семей сцены, передала бы контекст до сверки
        committing_db.execute(sa.delete(FamilyWave).where(FamilyWave.status == "waiting"))
        now = datetime.datetime.now(datetime.UTC)
        plan = dict(
            planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
            skipped_answered=0, skipped_error=0, skipped_declined=0,
            scope="full", scope_reason="policy1",
        )

        def done_wave():
            return FamilyWave(
                unit_id=scene.unit_id, status="done", kind="auto", policy_version=1,
                edit_event_ids=[], due_at=now, started_at=now, finished_at=now, **plan,
            )

        older = (
            FamilyWave(
                unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
                edit_event_ids=[], due_at=now, started_at=now, **plan,
            )
            if owner == "older"
            else None
        )
        if older is not None:
            committing_db.add(older)
            committing_db.flush()
        w1 = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=now, deferred_context_ids=[context], **plan,
        )
        committing_db.add(w1)
        committing_db.flush()
        newer = done_wave() if owner == "newer" else None
        if newer is not None:
            committing_db.add(newer)
            committing_db.flush()
        owner_id = (older or newer).id
        committing_db.commit()
        with factory() as db:
            reconcile_semantic_jobs(db, [context], cap=NO_CAP, source="operation")
            db.commit()
        (job,) = self._jobs(factory, context)
        with factory() as db:
            db.execute(
                sa.update(SemanticJob).where(SemanticJob.id == job.id).values(
                    wave_id=owner_id,
                    wave_generation=SemanticJob.retry_generation,
                    retry_generation=SemanticJob.retry_generation + (1 if stale_generation else 0),
                )
            )
            db.commit()

        with factory() as db:
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == w1.id).with_for_update()
            ).scalar_one()
            outcome = launch_deferred(db, wave)
            db.commit()

        assert outcome == LaunchOutcome(attached=1)
        (job,) = self._jobs(factory, context)
        assert (job.wave_id, job.wave_generation) == (w1.id, job.retry_generation)


class TestHandOverMatchesTheUnitOfTheContext:
    """Ревью: защита 1 сопоставляет нынешнюю единицу контекста с единицей более новой волны так
    же, как `plan_wave`: `NULL` с `NULL`, другая единица контекст не забирает."""

    def test_null_matches_null_and_a_newer_wave_of_another_unit_does_not_take_the_context(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        db_session.execute(sa.delete(FamilyWave).where(FamilyWave.status == "waiting"))
        now = datetime.datetime.now(datetime.UTC)
        w1 = FamilyWave(
            unit_id=None, status="running", kind="auto", policy_version=1, edit_event_ids=[],
            due_at=now, started_at=now, deferred_context_ids=[context], planned_count=0,
            asked_count=0, attached_count=0, pinned_count=0, skipped_answered=0,
            skipped_error=0, skipped_declined=0, scope="full", scope_reason="policy1",
        )
        db_session.add(w1)
        db_session.flush()
        other_unit = FamilyWave(
            unit_id=scene.unit_id, status="waiting", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now,
        )
        db_session.add(other_unit)
        db_session.flush()
        assert _handed_over(db_session, w1, [context]) == {context}  # единица контекста — M2

        position_id = db_session.execute(
            sa.select(ContextBucket.catalog_position_id)
            .join(CatalogContext, CatalogContext.bucket_id == ContextBucket.id)
            .where(CatalogContext.id == context)
        ).scalar_one()
        db_session.execute(
            sa.update(CatalogPosition).where(CatalogPosition.id == position_id).values(unit_id=None)
        )
        db_session.flush()
        assert _handed_over(db_session, w1, [context]) == set()  # волна M2 контекст без единицы не забирает

        db_session.add(
            FamilyWave(
                unit_id=None, status="waiting", kind="auto", policy_version=1,
                edit_event_ids=[], due_at=now,
            )
        )
        db_session.flush()
        assert _handed_over(db_session, w1, [context]) == {context}


class TestHandOverAndRevision:
    """Ревью 1, I1 и m1: «новее» — ждущая волна или идущая, начатая позже; ревизии передача не
    касается."""

    def test_an_edit_merged_into_an_older_waiting_wave_while_a_revision_runs_is_asked_by_it(
        self, committing_session_factory, committing_factories, committing_db
    ):
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        waiting = _wave(committing_db, scene.unit_id, due_minutes=10).id
        committing_db.commit()

        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)
        report = confirm_unit_reask(
            committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )
        committing_db.commit()
        revision = report.wave_id
        assert revision is not None and revision > waiting

        with factory() as db:  # правка списка семей единицы, пока ревизия идёт
            update_family(
                db, family_id=scene.family_b.id, definition="changed after the revision",
                actor_id=scene.user.id,
            )
            db.commit()
        with factory() as db:
            assert db.get(FamilyWave, waiting).status == "waiting"
            assert preview_unit_reask(db, unit_id=scene.unit_id).context_count == 1

        far = datetime.datetime.now(datetime.UTC) + datetime.timedelta(days=1)
        tick_waves(factory, settings=_settings(), now=far)

        with factory() as db:
            wave = db.get(FamilyWave, waiting)
            assert wave.status == "running" and wave.asked_count == 1
            jobs = list(
                db.execute(
                    sa.select(SemanticJob).where(SemanticJob.context_id == context)
                ).scalars()
            )
            assert [j.wave_id for j in jobs if j.status == "pending"] == [waiting]
            assert preview_unit_reask(db, unit_id=scene.unit_id).context_count == 0

    def test_a_revision_launched_while_an_auto_wave_waits_still_asks_its_contexts(
        self, committing_session_factory, committing_factories, committing_db
    ):
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        waiting = _wave(committing_db, scene.unit_id, due_minutes=10).id
        committing_db.commit()

        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)
        report = confirm_unit_reask(
            committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )
        committing_db.commit()

        assert report.wave_id is not None
        with factory() as db:
            (job,) = list(
                db.execute(
                    sa.select(SemanticJob).where(SemanticJob.context_id == context)
                ).scalars()
            )
            assert job.wave_id == report.wave_id and job.wave_id != waiting
            wave = db.get(FamilyWave, report.wave_id)
            assert wave.asked_count == 1 and wave.deferred_context_ids == []


class TestEditBetweenTheHandOverCheckAndTheCommit:
    """Codex 2, P1: правка (список семей и ждущая волна W2 - одной транзакцией) коммитится после
    первой проверки передачи у W1, но до чтения входа сверкой. Повторная проверка после сверки
    откатывает записи сверки по контексту до коммита."""

    def test_the_reconcile_of_a_context_handed_over_meanwhile_is_rolled_back(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch
    ):
        import services.family_waves as family_waves

        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        committing_db.execute(sa.delete(FamilyWave).where(FamilyWave.status == "waiting"))
        now = datetime.datetime.now(datetime.UTC)
        w1 = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            edit_event_ids=[], due_at=now, started_at=now, deferred_context_ids=[context],
            planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
            skipped_answered=0, skipped_error=0, skipped_declined=0,
            scope="full", scope_reason="policy1",
        )
        committing_db.add(w1)
        committing_db.flush()
        w1_id = w1.id
        committing_db.commit()

        reached, release = threading.Event(), threading.Event()
        original = family_waves._handed_over
        calls: list[int] = []

        def paused_after_first_check(db, wave, context_ids):
            result = original(db, wave, context_ids)
            calls.append(1)
            if len(calls) == 1:
                reached.set()
                assert release.wait(_T), "барьер не отпустили"
            return result

        monkeypatch.setattr(family_waves, "_handed_over", paused_after_first_check)

        def body(db):
            wave = db.execute(
                sa.select(FamilyWave).where(FamilyWave.id == w1_id).with_for_update()
            ).scalar_one()
            return launch_deferred(db, wave)

        runner = _Thread(factory, body).start()
        try:
            assert reached.wait(_T), "W1 не дошла до первой проверки"
            with factory() as db:  # настоящая правка единицы: список семей и ждущая волна
                update_family(
                    db, family_id=scene.family_b.id, definition="changed meanwhile",
                    actor_id=scene.user.id,
                )
                db.commit()
        finally:
            release.set()
        runner.join()

        assert runner.error is None, repr(runner.error)
        assert len(calls) >= 2, "повторной проверки после сверки не было"
        with factory() as db:
            jobs = list(
                db.execute(sa.select(SemanticJob).where(SemanticJob.context_id == context)).scalars()
            )
            assert [j for j in jobs if j.status == "pending"] == []
            wave = db.get(FamilyWave, w1_id)
            assert wave.deferred_context_ids == []
            assert (wave.asked_count, wave.attached_count, wave.skipped_answered) == (0, 0, 0)
            waiting = db.execute(
                sa.select(FamilyWave).where(
                    FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "waiting"
                )
            ).scalar_one()
            assert waiting.id != w1_id
