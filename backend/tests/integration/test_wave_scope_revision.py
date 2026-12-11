"""Ревизия единицы: разрешения отложенных строк и сверка отпечатков (спека
`2026-12-10-wave-scope-design.md` §5, §12: сцены 18 и 23 с вариантами). Подтверждение больше не
отвечает 409 из-за занятой строки и хранит `approved_hashes` (`hash`, `paid`); тик ревизии снимает
строки, чей отпечаток сменился, откатывая всю сверку к точке. Данные вымышлены.

Отложенная строка получается штатно: контекст держит другая транзакция (`acquire_family_locks`), и
вставку задания сверка пропускает. Строку, которую держит обработчик (живое задание текущего
отпечатка), имитирует замок строки задания при выключенном `_lock_jobs`: в жизни подтверждение
сперва дождалось бы замка и присоединило задание, поэтому «строку держит обработчик» без подмены
замка в одной транзакции не воспроизвести. «Нет новой работы» доказывается счётом заданий и попыток
до и после, а не отсутствием исключения.
"""
# ruff: noqa: F811 — фикстуры и помощники, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
import hashlib
import json
from dataclasses import replace

import pytest
import sqlalchemy as sa

import services.family_waves as family_waves
import services.semantic_decisions as decisions
from crud.semantic_queue import _full_pass_dates
from models import FamilySuggestion, FamilyWave, SemanticJob, SemanticJobAttempt, SemanticJobKind
from services.family_change import acquire_family_locks
from services.family_waves import finish_waves
from services.semantic_decisions import (
    DecisionConflict,
    confirm_unit_reask,
    preview_unit_reask,
)
from services.semantic_reconcile import (
    NO_CAP,
    EnqueueEstimate,
    estimate_enqueue,
    estimate_enqueue_full,
    reconcile_semantic_jobs,
)
from services.work_families import update_family
from tests.integration.test_semantic_queue_decisions import _make_job, _published, _rendered
from tests.integration.test_wave_scope_expand import _wave_row_of
from tests.integration.test_waves_launch import _reload
from tests.integration.test_waves_tick import _in_wave, _settings
from tests.integration.test_work_variants_family_change import _two_families

pytestmark = pytest.mark.integration

_SUGGESTIONS = frozenset({SemanticJobKind.family_suggestion})


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _work(db) -> tuple[int, int]:
    """Сколько заданий и попыток (на них стоит резерв) сейчас в базе."""
    db.expire_all()
    return (
        db.execute(sa.select(sa.func.count()).select_from(SemanticJob)).scalar_one(),
        db.execute(sa.select(sa.func.count()).select_from(SemanticJobAttempt)).scalar_one(),
    )


def _jobs_of(db, context_id) -> list[SemanticJob]:
    db.expire_all()
    return list(
        db.execute(
            sa.select(SemanticJob)
            .where(SemanticJob.context_id == context_id, SemanticJob.kind == "family_suggestion")
            .order_by(SemanticJob.id)
        ).scalars()
    )


def _revision(db) -> FamilyWave:
    db.expire_all()
    return db.execute(sa.select(FamilyWave).where(FamilyWave.kind == "revision")).scalar_one()


def _edit_family(factory, scene, definition) -> None:
    """Правка справочника в другой транзакции: отпечаток каждого контекста единицы меняется."""
    with factory() as other:
        update_family(other, family_id=scene.family.id, definition=definition, actor_id=scene.user.id)
        other.commit()


def _scene(committing_db, committing_factories):
    scene = _two_families(committing_db, committing_factories, titles=("Один",))
    (scene.context,) = scene.context_ids
    committing_db.commit()
    return scene


def _confirm(db, scene, *, lock_timeout: str | None = None):
    preview = preview_unit_reask(db, unit_id=scene.unit_id)
    if lock_timeout:
        # ожидание замка даёт красный тест, а не зависание (действует до коммита)
        db.execute(sa.text(f"SET LOCAL lock_timeout = '{lock_timeout}'"))
    return confirm_unit_reask(
        db, unit_id=scene.unit_id, preview_hash=preview.preview_hash, actor_id=scene.user.id
    )


def _confirm_with_a_busy_context(factory, db, scene):
    """Подтверждение, пока контекст держит другая транзакция: строка уходит в отложенные."""
    holder = factory()
    try:
        acquire_family_locks(holder, [(scene.context, None)], release_on_failure=False)
        report = _confirm(db, scene)
        db.commit()
    finally:
        holder.rollback()
        holder.close()
    return report


def _tick(factory) -> int:
    return finish_waves(factory, settings=_settings())


def _before_reconcile(monkeypatch, action):
    """Подменяет сверку волны: один раз `action()` в другой сессии (после проверки отпечатков до
    сверки, до её чтения входа), затем настоящая сверка."""
    real = family_waves.reconcile_semantic_jobs
    fired: list[bool] = []

    def wrapper(*args, **kwargs):
        if not fired:
            fired.append(True)
            action()
        return real(*args, **kwargs)

    monkeypatch.setattr(family_waves, "reconcile_semantic_jobs", wrapper)
    return fired


def _busy_row_of_the_handler(factory, db, scene, monkeypatch=None):
    """Строка занята обработчиком: живое задание текущего отпечатка, его строку держит чужая
    транзакция, а штатное подтверждение (замок сверки не подменён) её пропускает: набор замков
    сверки берётся без ожидания; `lock_timeout` превращает ожидание в ошибку."""
    job = _make_job(db, scene.context, status="pending", unit_id=scene.unit_id)
    db.commit()
    holder = factory()
    try:
        holder.execute(
            sa.select(SemanticJob.id).where(SemanticJob.id == job.id).with_for_update()
        ).all()
        report = _confirm(db, scene, lock_timeout="3s")
        db.commit()
    finally:
        holder.rollback()
        holder.close()
    return job.id, report


# ---------------------------------------------------------------------------
#  Подтверждение: занятая строка — не 409, разрешения записаны (сцена 18)
# ---------------------------------------------------------------------------

class TestConfirmationWithABusyRow:
    def test_a_busy_context_is_not_409_and_the_row_keeps_its_hash_and_the_paid_flag(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _scene(committing_db, committing_factories)

        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        assert (wave.kind, wave.status) == ("revision", "running")
        assert wave.deferred_context_ids == [scene.context]
        assert wave.approved_hashes == {
            str(scene.context): {"hash": _rendered(committing_db, scene.context).request_hash,
                                 "paid": True}
        }
        assert (wave.asked_count, wave.released_count) == (0, 0)
        assert _work(committing_db) == (0, 0)

    def test_a_paid_row_is_placed_by_the_tick_by_its_hash(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)
        hash_ = _rendered(committing_db, scene.context).request_hash

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        (job,) = _jobs_of(committing_db, scene.context)
        assert (job.request_hash, job.wave_id, job.status) == (hash_, wave.id, "pending")
        assert (wave.asked_count, wave.released_count, wave.deferred_context_ids) == (1, 0, [])
        assert wave.approved_hashes == {}  # разрешения хранятся только за отложенными строками

    def test_scene_18_a_row_held_by_the_handler_is_joined_by_hash_with_no_new_work(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)

        job_id, report = _busy_row_of_the_handler(
            committing_session_factory, committing_db, scene, monkeypatch
        )

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        job = _reload(committing_db, SemanticJob, job_id)
        assert wave.deferred_context_ids == [scene.context]
        assert wave.approved_hashes == {str(scene.context): {"hash": job.request_hash, "paid": False}}
        before = _work(committing_db)
        assert before == (1, 0)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, wave.id)
        job = _reload(committing_db, SemanticJob, job_id)
        assert _work(committing_db) == before  # ни нового задания, ни попытки, ни резерва
        assert (job.wave_id, job.status) == (wave.id, "pending")
        assert (wave.attached_count, wave.asked_count, wave.released_count) == (1, 0, 0)
        assert wave.deferred_context_ids == []

    def test_scene_18_the_normal_confirmation_does_not_wait_for_the_lock_of_a_live_job(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Замок живого задания держит другая транзакция, замок сверки не подменён: подтверждение
        не ждёт (при ожидании `lock_timeout` дал бы ошибку), строка остаётся в отложенных."""
        scene = _scene(committing_db, committing_factories)
        job_id, report = _busy_row_of_the_handler(
            committing_session_factory, committing_db, scene
        )

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        job = _reload(committing_db, SemanticJob, job_id)
        assert (wave.kind, wave.status) == ("revision", "running")
        assert wave.deferred_context_ids == [scene.context]
        assert wave.approved_hashes == {str(scene.context): {"hash": job.request_hash, "paid": False}}
        assert (wave.asked_count, wave.attached_count, wave.released_count) == (0, 0, 0)
        assert _work(committing_db) == (1, 0)  # ни нового задания, ни попытки

        _tick(committing_session_factory)  # замок отпущен: тик присоединяет строку

        wave = _reload(committing_db, FamilyWave, wave.id)
        job = _reload(committing_db, SemanticJob, job_id)
        assert (wave.attached_count, wave.released_count, wave.deferred_context_ids) == (1, 0, [])
        assert (job.wave_id, job.status) == (wave.id, "pending")
        assert _work(committing_db) == (1, 0)

    def test_a_job_created_and_held_after_the_input_read_keeps_the_row_deferred_and_its_approval(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Окно, найденное ревью: строка ревизии отложена, задания не было; перед чтением входа
        сверки другая сессия создала живое задание с текущим отпечатком и держит его. Сверка видит
        его в плане, замки берёт без ожидания: строка отложена, разрешение на месте, работы
        не прибавилось; после отпускания тик присоединяет задание к ревизии."""
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)
        wave_id = report.wave_id
        approved = _reload(committing_db, FamilyWave, wave_id).approved_hashes
        holders: list = []
        created: list[int] = []

        def create_and_hold():
            other = committing_session_factory()
            holders.append(other)
            job = _make_job(other, scene.context, status="pending", unit_id=scene.unit_id)
            other.commit()
            created.append(job.id)
            other.execute(
                sa.select(SemanticJob.id).where(SemanticJob.id == job.id).with_for_update()
            ).all()

        _before_reconcile(monkeypatch, create_and_hold)
        try:
            with committing_session_factory() as session:
                session.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                locked = session.execute(
                    sa.select(FamilyWave).where(FamilyWave.id == wave_id)
                    .with_for_update(key_share=True)
                ).scalar_one()
                family_waves.launch_deferred(session, locked, source="wave")
                session.commit()

            wave = _reload(committing_db, FamilyWave, wave_id)
            assert wave.deferred_context_ids == [scene.context]
            assert wave.approved_hashes == approved
            assert (wave.asked_count, wave.attached_count, wave.released_count) == (0, 0, 0)
            assert _work(committing_db) == (1, 0)  # только созданное задание, попыток нет
        finally:
            for holder in holders:
                holder.rollback()
                holder.close()

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, wave_id)
        job = _reload(committing_db, SemanticJob, created[0])
        assert (wave.attached_count, wave.asked_count, wave.deferred_context_ids) == (1, 0, [])
        assert (job.wave_id, job.status) == (wave_id, "pending")
        assert _work(committing_db) == (1, 0)

    @pytest.mark.parametrize("job_status", ["pending", "done"])
    def test_scene_18_a_job_already_held_by_a_newer_auto_wave_counts_as_released_only_when_live(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch,
        job_status,
    ):
        """Задание текущего отпечатка уже у более новой авто-волны: строка уходит из списка, владелец и
        попытки остаются за ней. Живое задание - снятие (`released_count`, ревизия не датирует полный
        проход единицы); завершённое - нет."""
        scene = _scene(committing_db, committing_factories)
        job_id, report = _busy_row_of_the_handler(
            committing_session_factory, committing_db, scene, monkeypatch
        )
        revision = _reload(committing_db, FamilyWave, report.wave_id)
        newer = _wave_row_of(
            committing_db, scene.unit_id, scope="narrow",
            started_at=revision.started_at + dt.timedelta(minutes=5),
        )
        job = _reload(committing_db, SemanticJob, job_id)
        committing_db.execute(
            sa.update(SemanticJob).where(SemanticJob.id == job_id)
            .values(wave_id=newer.id, wave_generation=job.retry_generation, status=job_status)
        )
        committing_db.commit()
        before = _work(committing_db)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, revision.id)
        job = _reload(committing_db, SemanticJob, job_id)
        live = job_status == "pending"
        assert _work(committing_db) == before
        assert (job.wave_id, job.status) == (newer.id, job_status)
        assert wave.status == "done" and wave.deferred_context_ids == []
        assert (wave.asked_count, wave.attached_count) == (0, 0)
        assert wave.released_count == (1 if live else 0)
        key = scene.unit_id if scene.unit_id is not None else -1
        assert (key in _full_pass_dates(committing_db)) is (not live and wave.scope != "narrow")

    def test_a_live_job_of_a_newer_wave_counts_once_when_a_round_is_rolled_back(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Две строки без `paid`: живое задание первой уже у более новой авто-волны, задание второй
        отменено до тика (сверка оживила бы его вне пар - нарушение, круг откатывается). Первая
        считается снятием один раз - в принятом круге, откаченный круг ничего не прибавляет."""
        db = committing_db
        scene = _two_families(db, committing_factories, titles=("Один", "Два"))
        first, second = scene.context_ids
        jobs = [_make_job(db, cid, status="pending", unit_id=scene.unit_id) for cid in (first, second)]
        db.commit()
        holder = committing_session_factory()
        try:
            holder.execute(
                sa.select(SemanticJob.id)
                .where(SemanticJob.id.in_([job.id for job in jobs]))
                .with_for_update()
            ).all()
            report = _confirm(db, scene, lock_timeout="3s")
            db.commit()
        finally:
            holder.rollback()
            holder.close()
        revision = _reload(db, FamilyWave, report.wave_id)
        assert set(revision.deferred_context_ids) == {first, second}
        assert {entry["paid"] for entry in revision.approved_hashes.values()} == {False}
        newer = _wave_row_of(
            db, scene.unit_id, scope="narrow",
            started_at=revision.started_at + dt.timedelta(minutes=5),
        )
        db.execute(
            sa.update(SemanticJob).where(SemanticJob.id == jobs[0].id)
            .values(wave_id=newer.id, wave_generation=SemanticJob.retry_generation)
        )
        db.execute(
            sa.update(SemanticJob).where(SemanticJob.id == jobs[1].id)
            .values(status="cancelled", cancel_reason="input_changed")
        )
        db.commit()
        rounds: list[list[int]] = []
        real = family_waves.reconcile_semantic_jobs
        monkeypatch.setattr(
            family_waves, "reconcile_semantic_jobs",
            lambda session, ids, **kwargs: rounds.append(sorted(ids)) or real(session, ids, **kwargs),
        )

        _tick(committing_session_factory)

        assert rounds == [sorted((first, second)), [first]]  # первый круг откачен нарушением второй
        wave = _reload(db, FamilyWave, revision.id)
        assert wave.status == "done" and wave.deferred_context_ids == []
        assert (wave.asked_count, wave.attached_count) == (0, 0)
        assert wave.released_count == 2  # вторая - нарушение, первая - живое задание более новой волны
        assert _reload(db, SemanticJob, jobs[0].id).wave_id == newer.id
        assert _reload(db, SemanticJob, jobs[1].id).status == "cancelled"

    @pytest.mark.parametrize("final", ["done", "error"])
    def test_a_row_without_paid_whose_live_job_ended_before_the_tick_costs_nothing(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch, final
    ):
        scene = _scene(committing_db, committing_factories)
        job_id, report = _busy_row_of_the_handler(
            committing_session_factory, committing_db, scene, monkeypatch
        )
        extra = {"last_error_class": "x"} if final == "error" else {}
        committing_db.execute(
            sa.update(SemanticJob).where(SemanticJob.id == job_id).values(status=final, **extra)
        )
        committing_db.commit()
        before = _work(committing_db)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        assert _work(committing_db) == before
        assert _reload(committing_db, SemanticJob, job_id).status == final
        assert (wave.asked_count, wave.attached_count, wave.released_count) == (0, 0, 0)
        assert (wave.skipped_answered, wave.skipped_error) == (
            (1, 0) if final == "done" else (0, 1)
        )
        assert wave.deferred_context_ids == [] and wave.status == "done"

    def test_a_row_without_paid_is_not_asked_when_its_job_was_cancelled_before_the_tick(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)
        job_id, report = _busy_row_of_the_handler(
            committing_session_factory, committing_db, scene, monkeypatch
        )
        committing_db.execute(
            sa.update(SemanticJob)
            .where(SemanticJob.id == job_id)
            .values(status="cancelled", cancel_reason="input_changed")
        )
        committing_db.commit()
        before = _work(committing_db)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        job = _reload(committing_db, SemanticJob, job_id)
        assert _work(committing_db) == before  # сверка оживила бы задание: это платно, а не разрешено
        assert (job.status, job.cancel_reason) == ("cancelled", "input_changed")
        assert wave.released_count == 1 and wave.deferred_context_ids == []


# ---------------------------------------------------------------------------
#  Подтверждение: исполненное сверяется с отпечатками предпросмотра — 409
# ---------------------------------------------------------------------------

def _launch_after(monkeypatch, action):
    real = decisions.launch_wave

    def wrapper(db, wave, plan, *, source):
        action()
        return real(db, wave, plan, source=source)

    monkeypatch.setattr(decisions, "launch_wave", wrapper)


class TestConfirmationChecksTheExecuted:
    def test_a_job_attached_with_a_hash_not_from_the_preview_is_409_and_rolled_back(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)

        def edit_and_put_a_job():
            _edit_family(committing_session_factory, scene, "Определение, изменённое после")
            with committing_session_factory() as other:
                reconcile_semantic_jobs(other, [scene.context], cap=NO_CAP, source="operation")
                other.commit()

        _launch_after(monkeypatch, edit_and_put_a_job)
        with pytest.raises(DecisionConflict) as raised:
            confirm_unit_reask(
                committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
                actor_id=scene.user.id,
            )
        committing_db.rollback()

        assert raised.value.code == "preview_changed"
        assert not committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.kind == "revision")
        ).scalars().all()
        (job,) = _jobs_of(committing_db, scene.context)  # только чужое задание, ревизия не присоединила
        assert job.wave_id is None

    def test_a_job_put_outside_the_pairs_is_409_and_rolled_back(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)
        job = _make_job(committing_db, scene.context, status="pending", unit_id=scene.unit_id)
        committing_db.commit()
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)
        assert preview.context_count == 0  # живое задание: пар оценки нет

        def cancel_the_job():
            with committing_session_factory() as other:
                other.execute(
                    sa.update(SemanticJob)
                    .where(SemanticJob.id == job.id)
                    .values(status="cancelled", cancel_reason="input_changed")
                )
                other.commit()
            committing_db.expire_all()  # запрос подтверждения читает базу заново, а не прежний объект

        _launch_after(monkeypatch, cancel_the_job)  # сверка оживила бы его: платно, вне пар
        with pytest.raises(DecisionConflict) as raised:
            confirm_unit_reask(
                committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
                actor_id=scene.user.id,
            )
        committing_db.rollback()

        assert raised.value.code == "preview_changed"
        assert _reload(committing_db, SemanticJob, job.id).status == "cancelled"
        assert not committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.kind == "revision")
        ).scalars().all()


# ---------------------------------------------------------------------------
#  Тик: отпечаток сменился — снятие (сцена 23 и варианты)
# ---------------------------------------------------------------------------

class TestTickReleasesAChangedRow:
    def test_scene_23_a_directory_edit_before_the_row_is_handled_releases_it_before_the_reconcile(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)
        _edit_family(committing_session_factory, scene, "Определение после правки")
        before = _work(committing_db)
        calls: list[object] = []
        real = family_waves.reconcile_semantic_jobs
        monkeypatch.setattr(
            family_waves, "reconcile_semantic_jobs",
            lambda db, ids, **kwargs: calls.append(list(ids)) or real(db, ids, **kwargs),
        )

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        assert wave.released_count == 1 and wave.deferred_context_ids == []
        assert wave.approved_hashes == {}
        assert calls == []  # снято до сверки: по новому отпечатку ничего не читалось и не ставилось
        assert _work(committing_db) == before == (0, 0)
        assert (wave.asked_count, wave.attached_count) == (0, 0)

    def test_scene_23_variant_1_the_new_job_belongs_to_the_edit_auto_wave_and_stays_there(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)
        owner: dict[str, int] = {}

        def edit_and_hand_the_new_job_to_the_auto_wave():
            _edit_family(committing_session_factory, scene, "Определение после правки")
            with committing_session_factory() as other:
                auto = _wave_row_of(other, scene.unit_id, scope="full", scope_reason="policy1")
                reconcile_semantic_jobs(other, [scene.context], cap=NO_CAP, source="operation")
                (job,) = (
                    j for j in other.execute(sa.select(SemanticJob)).scalars()
                    if j.context_id == scene.context
                )
                _in_wave(other, job, auto)
                owner["wave"], owner["job"] = auto.id, job.id
                other.commit()

        _before_reconcile(monkeypatch, edit_and_hand_the_new_job_to_the_auto_wave)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        (job,) = _jobs_of(committing_db, scene.context)
        assert wave.released_count > 0 and wave.deferred_context_ids == []
        assert (job.id, job.wave_id, job.status) == (owner["job"], owner["wave"], "pending")
        assert (wave.asked_count, wave.attached_count) == (0, 0)

    def test_scene_23_variant_2_a_suggestion_unpublished_at_the_new_hash_stays_unpublished(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)
        made: dict[str, int] = {}

        def edit_and_leave_a_done_job_with_an_unpublished_suggestion():
            _edit_family(committing_session_factory, scene, "Определение после правки")
            with committing_session_factory() as other:
                suggestion = _published(
                    other, scene.context, family_id=scene.family.id, is_published=False
                )
                made["suggestion"], made["job"] = suggestion.id, suggestion.job_id
                other.commit()

        _before_reconcile(monkeypatch, edit_and_leave_a_done_job_with_an_unpublished_suggestion)
        # Без отката к точке сверка волны переопубликовала бы подсказку нового отпечатка.

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        suggestion = _reload(committing_db, FamilySuggestion, made["suggestion"])
        assert wave.released_count > 0 and wave.deferred_context_ids == []
        assert suggestion.is_published is False  # осталась снятой: работа принадлежит волне правки
        (job,) = _jobs_of(committing_db, scene.context)  # новых и отменённых заданий нет
        assert (job.id, job.status) == (made["job"], "done")
        assert _work(committing_db) == (1, 1)  # одно задание и его попытка из подготовки этого теста
        assert (wave.asked_count, wave.attached_count, wave.skipped_answered) == (0, 0, 0)

    def test_scene_23_variant_2_the_rolled_back_reconcile_cancels_no_job_of_the_row(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """«Отмен заданий строки нет»: у строки есть живое задание по одобренному отпечатку, правка
        его устаревает, и сверка волны отменила бы его (`input_changed`) вместе с повторной
        публикацией подсказки нового отпечатка. Откат всей сверки к точке оставляет обе записи
        как были; работа по новому отпечатку — волне правки."""
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)
        approved = _reload(committing_db, FamilyWave, report.wave_id).approved_hashes
        old_hash = approved[str(scene.context)]["hash"]
        made: dict[str, int] = {}

        def edit_with_an_old_live_job_and_an_unpublished_suggestion():
            _edit_family(committing_session_factory, scene, "Определение после правки")
            with committing_session_factory() as other:
                old = _make_job(
                    other, scene.context, status="pending", request_hash=old_hash,
                    unit_id=scene.unit_id,
                )
                suggestion = _published(
                    other, scene.context, family_id=scene.family.id, is_published=False
                )
                made["old"], made["suggestion"] = old.id, suggestion.id
                other.commit()

        _before_reconcile(monkeypatch, edit_with_an_old_live_job_and_an_unpublished_suggestion)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        old = _reload(committing_db, SemanticJob, made["old"])
        assert wave.released_count == 1 and wave.deferred_context_ids == []
        assert (old.request_hash, old.status, old.cancel_reason) == (old_hash, "pending", None)
        assert _reload(committing_db, FamilySuggestion, made["suggestion"]).is_published is False

    def test_a_row_released_with_an_answered_outcome_is_still_released(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Отпечаток сверки сравнивается до любого исхода: «отвечено» по новому отпечатку не
        превращается в молчаливый пропуск без `released_count`."""
        scene = _scene(committing_db, committing_factories)
        report = _confirm_with_a_busy_context(committing_session_factory, committing_db, scene)

        def edit_and_answer():
            _edit_family(committing_session_factory, scene, "Определение после правки")
            with committing_session_factory() as other:
                _published(other, scene.context, family_id=scene.family.id)  # опубликовано
                other.commit()

        _before_reconcile(monkeypatch, edit_and_answer)

        _tick(committing_session_factory)

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        assert wave.released_count == 1 and wave.skipped_answered == 0
        assert wave.deferred_context_ids == []


# ---------------------------------------------------------------------------
#  estimate_enqueue_full и неизменность предпросмотра
# ---------------------------------------------------------------------------

class TestEstimateEnqueueFull:
    def test_the_old_function_gives_the_same_fields_and_the_full_one_adds_the_hashes(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два", "Три"))
        _published(db_session, scene.context_ids[0], family_id=scene.family.id)  # ответ: в пары не входит

        pairs, reserve, cached = estimate_enqueue(
            db_session, scene.context_ids, kinds=_SUGGESTIONS
        )
        full = estimate_enqueue_full(db_session, scene.context_ids, kinds=_SUGGESTIONS)

        assert isinstance(full, EnqueueEstimate)
        assert (full.pairs, full.reserve_usd, full.cached_usd) == (pairs, reserve, cached)
        assert len(pairs) == 2
        assert dict(full.suggestion_request_hashes) == {
            cid: _rendered(db_session, cid).request_hash for cid in scene.context_ids
        }  # отпечатки и тех контекстов, что в пары не вошли

    def test_the_preview_hash_does_not_depend_on_the_request_hashes_and_is_the_old_formula(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        pairs, reserve, cached = estimate_enqueue(
            db_session, scene.context_ids, kinds=_SUGGESTIONS
        )
        canonical = json.dumps(
            {
                "fingerprints": [fingerprint.as_dict() for fingerprint in pairs],
                "reserve_usd": str(reserve),
                "cached_usd": str(cached),
                "tariffs": decisions._tariffs_of_kinds([fp.kind for fp in pairs]),
                "reserve_formula_version": decisions.RESERVE_FORMULA_VERSION,
            },
            ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        )

        preview, got_pairs, hashes = decisions._preview_and_pairs(
            db_session, scene.context_ids, kinds=_SUGGESTIONS
        )

        assert preview.preview_hash == hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        assert preview == replace(
            preview_unit_reask(db_session, unit_id=scene.unit_id), kept=None
        )  # `kept` - только у оценки ревизии единицы
        assert got_pairs == pairs
        assert dict(hashes) == {cid: _rendered(db_session, cid).request_hash for cid in scene.context_ids}
