"""Запуск волны пересмотра семей (спека `2026-12-04-reask-only-touched-design.md` §6.2 шаги 1-4,
§6.3, §2.4; план 2, задача 2): задетость закреплённого, план по охвату, исходы по заданию
текущего отпечатка, присоединение, поколение задания и попытки, `start_due_waves`.

Данные вымышлены. Гонки с записью ответа и порядок замков — в `test_waves_race.py`.
"""
# ruff: noqa: F811 — `world` и фикстуры, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
import logging
import threading
import uuid
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

import services.family_waves as family_waves
from config import Settings
from config import settings as app_settings
from models import (
    CatalogContext,
    FamilyWave,
    SemanticJob,
    SemanticJobAttempt,
)
from services.family_waves import (
    LastAnswer,
    LaunchOutcome,
    WavePlan,
    launch_deferred,
    launch_wave,
    pinned_touched,
    plan_wave,
    start_due_waves,
)
from services.semantic_reconcile import ALL_RECONCILE_KINDS, NO_CAP, reconcile_semantic_jobs
from services.semantic_request import CandidateFamily, _sha256_hex, load_request_material
from tests.integration.test_semantic_queue_decisions import (
    _make_attempt,
    _make_inapplicable,
    _make_job,
    _published,
    _scene,
)
from tests.integration.test_work_variants_family_change import (
    _bind_source,
    _pin_binding,
    _publish,
    _two_families,
    _unpublish,
)
from tests.integration.test_work_variants_reconcile import _joint_scene
from tests.snapshot_helpers import put_snapshot

pytestmark = pytest.mark.integration

_KEY = "k" * 32


def _settings() -> Settings:
    return Settings(_env_file=None, SECRET_KEY=_KEY, SEMANTIC_WAVE_QUIET_S=0, SEMANTIC_WAVE_TICK_S=0)


# ---------------------------------------------------------------------------
#  pinned_touched — чистая функция по снимку (§6.3)
# ---------------------------------------------------------------------------

def _candidate(family_id, *, title="Семья", unit_code="M2", definition="Опр"):
    return CandidateFamily(id=family_id, title=title, unit_code=unit_code, definition=definition)


def _entry(candidate):
    return {
        "id": candidate.id, "title": candidate.title, "unit_code": candidate.unit_code,
        "definition": candidate.definition,
    }


def _material(*candidates):
    return SimpleNamespace(candidates=tuple(candidates))


def _last(*seen, context_family_id=1, answered_family_id=1):
    """Прошлый ответ и его снимок из таблицы: пара, которую `plan_wave` собирает по отпечатку."""
    answer = LastAnswer(
        suggestion_id=1, request_hash="r", candidates_hash="h",
        context_family_id=context_family_id, answered_family_id=answered_family_id,
        job_status="done", covering=True,
    )
    return answer, [_entry(c) for c in seen]


def _touched(material, last, current_family_id):
    answer, snapshot = (None, None) if last is None else last
    return pinned_touched(material, answer, current_family_id, snapshot)


class TestPinnedTouched:
    def test_no_answer_is_touched_conservatively(self):
        assert _touched(_material(_candidate(1)), None, 1)

    def test_a_snapshot_equal_to_the_current_list_is_not_touched(self):
        a, b = _candidate(1), _candidate(2, title="Вторая")
        assert not _touched(_material(a, b), _last(a, b, answered_family_id=2), 1)

    def test_an_unknown_context_family_of_the_answer_is_touched(self):
        a = _candidate(1)
        assert _touched(_material(a), _last(a, context_family_id=None), 1)

    def test_a_context_family_that_changed_since_the_answer_is_touched(self):
        a, b = _candidate(1), _candidate(2, title="Вторая")
        assert _touched(_material(a, b), _last(a, b, context_family_id=1), 2)

    @pytest.mark.parametrize("field", ["title", "definition", "unit_code"])
    def test_a_changed_record_of_the_context_family_is_touched(self, field):
        seen = _candidate(1)
        now = _candidate(1, **{field: "Иначе" if field != "unit_code" else "M3"})
        assert _touched(_material(now), _last(seen), 1)

    def test_a_context_family_gone_from_the_list_is_touched(self):
        a, b = _candidate(1), _candidate(2, title="Вторая")
        assert _touched(_material(b), _last(a, b), 1)

    def test_a_context_family_missing_from_the_snapshot_is_touched(self):
        a, b = _candidate(1), _candidate(2, title="Вторая")
        assert _touched(_material(a, b), _last(b, context_family_id=1, answered_family_id=2), 1)

    def test_an_answered_family_gone_from_the_list_is_touched(self):
        """Слияние A->B при неизменной B: `answered_family_id` — A, и её в списке нет."""
        a, b = _candidate(1), _candidate(2, title="Вторая")
        assert _touched(_material(b), _last(a, b, context_family_id=2, answered_family_id=1), 2)

    def test_a_changed_record_of_the_answered_family_is_touched(self):
        a, b = _candidate(1), _candidate(2, title="Вторая")
        now_b = _candidate(2, title="Вторая", definition="Расширена")
        assert _touched(
            _material(a, now_b), _last(a, b, context_family_id=1, answered_family_id=2), 1
        )

    def test_a_third_family_without_merges_is_not_touched(self):
        a, b, c = _candidate(1), _candidate(2, title="Вторая"), _candidate(3, title="Третья")
        assert not _touched(
            _material(a, b, c), _last(a, b, c, context_family_id=1, answered_family_id=2), 1
        )

    def test_a_new_family_answer_is_touched_by_a_new_id_in_the_list(self):
        a, b = _candidate(1), _candidate(2, title="Вторая")
        assert _touched(
            _material(a, b), _last(a, context_family_id=1, answered_family_id=None), 1
        )

    def test_a_new_family_answer_stays_untouched_when_the_list_has_no_new_id(self):
        a = _candidate(1)
        assert not _touched(
            _material(a), _last(a, context_family_id=1, answered_family_id=None), 1
        )


# ---------------------------------------------------------------------------
#  Помощники сцены
# ---------------------------------------------------------------------------

def _wave(db, unit_id, *, kind="auto", status="waiting", due_minutes=-1):
    """Волна единицы. Активации семей сцены уже завели ждущую волну: у единицы она одна, поэтому
    прежнюю ждущую волну убираем (на неё ничто не ссылается)."""
    if status == "waiting":
        db.execute(
            sa.delete(FamilyWave).where(
                FamilyWave.status == "waiting",
                FamilyWave.unit_id.is_(None) if unit_id is None else FamilyWave.unit_id == unit_id,
            )
        )
    wave = FamilyWave(
        unit_id=unit_id, status=status, kind=kind, policy_version=1, edit_event_ids=[],
        due_at=dt.datetime.now(dt.UTC) + dt.timedelta(minutes=due_minutes),
    )
    db.add(wave)
    db.flush()
    return wave


def _reload(db, model, row_id):
    db.expire_all()
    return db.get(model, row_id)


def _answer_of(db, context_id, family, *, answered=None, context_family=None, job_status="done",
               snapshot=None, published=True):
    """Ответ на текущий список: снимок = то, что модель видела сейчас."""
    suggestion = _publish(db, context_id, family_id=family.id, is_published=published)
    material = load_request_material(db, [context_id])[context_id]
    snapshot = snapshot if snapshot is not None else [_entry(c) for c in material.candidates]
    suggestion.candidates_hash = put_snapshot(db, _sha256_hex(snapshot), snapshot)
    suggestion.answered_family_id = family.id if answered is None else answered
    suggestion.context_family_id = family.id if context_family is None else context_family
    db.get(SemanticJob, suggestion.job_id).status = job_status
    if job_status == "cancelled":
        db.get(SemanticJob, suggestion.job_id).cancel_reason = "input_changed"
    db.flush()
    return suggestion


def _job_in(db, context_id, status, *, cancel_reason=None, unit_id=None, **extra):
    """Задание текущего отпечатка в нужном состоянии: пара «статус - причина/замок» проверяется
    при записи, поэтому создаётся ждущим и переводится."""
    job = _make_job(db, context_id, unit_id=unit_id, **extra)
    job.status = status
    if cancel_reason is not None:
        job.cancel_reason = cancel_reason
    if status == "running":
        job.claim_token = uuid.uuid4()
    if status == "privacy_hold" and job.privacy_matches is None:
        job.privacy_matches = [{"match": "x"}]
    db.flush()
    return job


# ---------------------------------------------------------------------------
#  plan_wave — охват Д5.3
# ---------------------------------------------------------------------------

class TestPlanWave:
    def test_a_context_without_a_family_and_an_unpinned_one_are_in_the_plan(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол один", "Пол два"))
        first, second = scene.context_ids
        _bind_source(db_session, scene, second, scene.family)  # с семьёй, но не закреплён
        wave = _wave(db_session, scene.unit_id)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == tuple(sorted((first, second)))
        assert plan.pinned_ids == frozenset()

    def test_a_pinned_context_with_an_unchanged_snapshot_is_not_in_the_plan(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _bind_source(db_session, scene, context, scene.family)
        _pin_binding(db_session, scene, context)
        _answer_of(db_session, context, scene.family)
        wave = _wave(db_session, scene.unit_id)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == () and plan.pinned_ids == frozenset()

    def test_a_touched_pinned_context_is_in_the_plan_and_counted_as_pinned(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _bind_source(db_session, scene, context, scene.family)
        _pin_binding(db_session, scene, context)
        _answer_of(db_session, context, scene.family)
        scene.family.definition = "Определение расширили"
        db_session.flush()
        wave = _wave(db_session, scene.unit_id)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == (context,) and plan.pinned_ids == frozenset({context})

    def test_a_pinned_context_without_any_answer_is_in_the_plan(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _bind_source(db_session, scene, context, scene.family)
        _pin_binding(db_session, scene, context)
        wave = _wave(db_session, scene.unit_id)

        plan = plan_wave(db_session, wave)

        assert plan.pinned_ids == frozenset({context})

    def test_the_last_answer_skips_suggestions_of_a_cancelled_job(self, db_session, factories):
        """Последний ответ — с наибольшим `id`, чьё задание не `cancelled`: более поздний ответ
        отменённого задания в расчёт не идёт."""
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _bind_source(db_session, scene, context, scene.family)
        _pin_binding(db_session, scene, context)
        _answer_of(db_session, context, scene.family)
        # более поздний ответ с чужим снимком, но задание отменено
        _answer_of(
            db_session, context, scene.family, snapshot=[], job_status="cancelled", published=False
        )
        wave = _wave(db_session, scene.unit_id)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == ()

    def test_the_last_answer_is_the_newest_one_not_an_earlier_answer_on_an_old_list(
        self, db_session, factories
    ):
        """Ревью задачи 2: из двух ответов неотменённых заданий берётся новейший. Ранний ответ
        видел другой список (здесь — пустой снимок) и задел бы контекст; новейший видел
        текущий список, поэтому закреплённый контекст не задет."""
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _bind_source(db_session, scene, context, scene.family)
        _pin_binding(db_session, scene, context)
        earlier = _answer_of(db_session, context, scene.family, snapshot=[])
        _unpublish(db_session, earlier)
        _answer_of(db_session, context, scene.family)
        wave = _wave(db_session, scene.unit_id)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == ()

    def test_inapplicable_archived_and_foreign_unit_contexts_are_not_in_the_plan(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два", "Три"))
        inapplicable, archived, plain = scene.context_ids
        _make_inapplicable(db_session, inapplicable)
        db_session.get(CatalogContext, archived).archived_at = dt.datetime.now(dt.UTC)
        db_session.flush()
        wave = _wave(db_session, scene.unit_id)
        other = _wave(db_session, None)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == (plain,)
        assert plan_wave(db_session, other).context_ids == ()

    def test_a_wave_of_the_unitless_contexts_plans_the_contexts_without_a_unit(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, unit=None)
        wave = _wave(db_session, None)

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == tuple(scene.context_ids)

    def test_a_revision_takes_every_applicable_context_including_untouched_pinned(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        pinned, plain = scene.context_ids
        _bind_source(db_session, scene, pinned, scene.family)
        _pin_binding(db_session, scene, pinned)
        _answer_of(db_session, pinned, scene.family)
        wave = _wave(db_session, scene.unit_id, kind="revision")

        plan = plan_wave(db_session, wave)

        assert plan.context_ids == tuple(sorted((pinned, plain)))
        assert plan.pinned_ids == frozenset()


# ---------------------------------------------------------------------------
#  Сверка: `kinds` и отчёт
# ---------------------------------------------------------------------------

class TestReconcileKindsAndReport:
    def test_all_kinds_is_the_default_set(self):
        assert {kind.value for kind in ALL_RECONCILE_KINDS} == {
            "family_suggestion", "context_values", "family_schema",
        }

    def test_kinds_limited_to_suggestions_plans_no_values_or_schema_job(self, db_session, factories):
        world = _joint_scene(db_session, factories)

        report = reconcile_semantic_jobs(
            db_session, [world.a, world.b], cap=NO_CAP, source="wave",
            kinds=frozenset({next(k for k in ALL_RECONCILE_KINDS if k.value == "family_suggestion")}),
        )

        kinds = db_session.execute(
            sa.select(SemanticJob.kind).where(SemanticJob.status == "pending")
        ).scalars().all()
        assert report.created == 1 and kinds == ["family_suggestion"]

    def test_the_report_names_created_and_revived_jobs_and_the_current_hashes(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Новый", "Оживлённый"))
        fresh, revived = scene.context_ids
        job = _job_in(
            db_session, revived, "cancelled", cancel_reason="input_changed", unit_id=scene.unit_id
        )

        report = reconcile_semantic_jobs(
            db_session, scene.context_ids, cap=NO_CAP, source="wave",
            kinds=frozenset({k for k in ALL_RECONCILE_KINDS if k.value == "family_suggestion"}),
        )

        created = db_session.execute(
            sa.select(SemanticJob.id).where(SemanticJob.context_id == fresh)
        ).scalar_one()
        assert report.suggestion_enqueued_ids == {created, job.id}
        assert set(report.suggestion_request_hashes) == set(scene.context_ids)
        assert report.suggestion_request_hashes[revived] == job.request_hash

    def test_the_new_report_fields_do_not_take_part_in_report_equality(self, db_session, factories):
        scene = _two_families(db_session, factories)

        report = reconcile_semantic_jobs(db_session, scene.context_ids, cap=NO_CAP, source="wave")

        assert report.suggestion_enqueued_ids and report.suggestion_request_hashes
        assert report == type(report)(
            created=report.created, revived=0, cancelled=0, republished=0, unpublished=0,
            held_batch_id=None,
        )


# ---------------------------------------------------------------------------
#  launch_wave — исходы по заданию текущего отпечатка (§6.2 шаг 3)
# ---------------------------------------------------------------------------

def _launch(db, scene, wave, *, pinned=frozenset(), context_ids=None):
    plan = WavePlan(tuple(sorted(context_ids or scene.context_ids)), frozenset(pinned))
    outcome = launch_wave(db, wave, plan, source="wave")
    db.expire_all()
    return outcome


class TestLaunchOutcomes:
    def test_contexts_without_a_job_get_new_jobs_marked_asked(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(asked=2)
        jobs = db_session.execute(sa.select(SemanticJob)).scalars().all()
        assert {job.context_id for job in jobs} == set(scene.context_ids)
        assert all(
            job.wave_id == wave.id and job.wave_generation == job.retry_generation == 0
            for job in jobs
        )

    def test_the_wave_goes_running_with_counts_policy_and_started_at(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        wave = _wave(db_session, scene.unit_id)

        _launch(db_session, scene, wave, pinned={scene.context_ids[0]})

        wave = _reload(db_session, FamilyWave, wave.id)
        assert (wave.status, wave.policy_version) == ("running", 2)
        assert wave.started_at is not None and wave.finished_at is None
        assert (
            wave.planned_count, wave.asked_count, wave.attached_count, wave.pinned_count,
            wave.skipped_answered, wave.skipped_error, wave.skipped_declined,
        ) == (2, 2, 0, 1, 0, 0, 0)
        assert wave.deferred_context_ids == []

    def test_a_job_cancelled_by_input_change_is_revived_as_asked_with_the_new_generation(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _job_in(
            db_session, context, "cancelled", cancel_reason="input_changed", unit_id=scene.unit_id
        )
        old_wave = _wave(db_session, scene.unit_id, status="waiting")
        job.wave_id = old_wave.id
        job.wave_generation = 0
        db_session.flush()
        # прежний владелец завершён: ждущая волна единицы передала бы контекст новой волне (§6.2)
        db_session.execute(
            sa.update(FamilyWave).where(FamilyWave.id == old_wave.id).values(
                status="done", started_at=sa.func.now(), finished_at=sa.func.now(),
                planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
                skipped_answered=0, skipped_error=0, skipped_declined=0,
                scope="full", scope_reason="policy1",
            )
        )
        db_session.flush()
        wave = _wave(db_session, None)  # другая единица: не мешает уникальности ждущих

        outcome = _launch(db_session, scene, wave)

        job = _reload(db_session, SemanticJob, job.id)
        assert outcome == LaunchOutcome(asked=1)
        assert job.status == "pending" and job.retry_generation == 1
        assert (job.wave_id, job.wave_generation) == (wave.id, 1)

    @pytest.mark.parametrize("status", ["pending", "privacy_hold"])
    def test_a_job_already_alive_is_attached_not_recreated(self, db_session, factories, status):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _job_in(db_session, context, status, unit_id=scene.unit_id)
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(attached=1)
        job = _reload(db_session, SemanticJob, job.id)
        assert (job.wave_id, job.wave_generation) == (wave.id, job.retry_generation)
        assert db_session.execute(sa.select(sa.func.count()).select_from(SemanticJob)).scalar_one() == 1
        assert _reload(db_session, FamilyWave, wave.id).planned_count == 1

    def test_a_running_job_is_attached_and_its_open_attempt_moves_to_the_wave(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _job_in(db_session, context, "running", unit_id=scene.unit_id)
        old = _wave(db_session, None)
        closed = _make_attempt(db_session, job.id)
        closed.claim_token = uuid.uuid4()
        closed.finished_at = dt.datetime.now(dt.UTC)
        closed.wave_id = old.id
        open_attempt = _make_attempt(db_session, job.id)
        open_attempt.claim_token = job.claim_token
        db_session.flush()
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(attached=1)
        assert _reload(db_session, SemanticJobAttempt, open_attempt.id).wave_id == wave.id
        assert _reload(db_session, SemanticJobAttempt, closed.id).wave_id == old.id

    def test_an_error_job_is_skipped_and_keeps_no_wave(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _job_in(
            db_session, context, "error", unit_id=scene.unit_id, last_error_class="permanent"
        )
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(skipped_error=1)
        assert _reload(db_session, SemanticJob, job.id).wave_id is None

    def test_a_declined_by_privacy_job_is_skipped_not_revived(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _job_in(
            db_session, context, "cancelled", cancel_reason="privacy_declined", unit_id=scene.unit_id
        )
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        job = _reload(db_session, SemanticJob, job.id)
        assert outcome == LaunchOutcome(skipped_declined=1)
        assert (job.status, job.wave_id, job.retry_generation) == ("cancelled", None, 0)

    def test_a_done_job_is_an_answered_skip_with_no_new_job(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        suggestion = _published(db_session, context, family_id=scene.family.id)
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(skipped_answered=1)
        job = _reload(db_session, SemanticJob, suggestion.job_id)
        assert job.wave_id is None
        assert db_session.execute(sa.select(sa.func.count()).select_from(SemanticJob)).scalar_one() == 1

    def test_planned_is_asked_plus_attached_across_all_outcomes(self, db_session, factories):
        scene = _two_families(
            db_session, factories, titles=("а один", "б два", "в три", "г четыре", "д пять")
        )
        fresh, alive, failed, declined, answered = scene.context_ids
        _make_job(db_session, alive, unit_id=scene.unit_id)
        _job_in(db_session, failed, "error", unit_id=scene.unit_id, last_error_class="x")
        _job_in(
            db_session, declined, "cancelled", cancel_reason="privacy_declined",
            unit_id=scene.unit_id,
        )
        _published(db_session, answered, family_id=scene.family.id)
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave, pinned={fresh, alive})

        assert outcome == LaunchOutcome(
            asked=1, attached=1, pinned=2, skipped_answered=1, skipped_error=1, skipped_declined=1
        )
        wave = _reload(db_session, FamilyWave, wave.id)
        assert wave.planned_count == wave.asked_count + wave.attached_count == 2
        assert wave.pinned_count == 2

    def test_an_empty_plan_finishes_the_wave_at_once(self, db_session, factories):
        scene = _two_families(db_session, factories)
        wave = _wave(db_session, scene.unit_id)

        outcome = launch_wave(db_session, wave, WavePlan((), frozenset()), source="wave")

        wave = _reload(db_session, FamilyWave, wave.id)
        assert outcome == LaunchOutcome()
        assert (wave.status, wave.planned_count) == ("done", 0)
        assert wave.started_at is not None and wave.finished_at is not None

    def test_a_plan_of_only_answered_contexts_finishes_the_wave_at_once(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _published(db_session, context, family_id=scene.family.id)
        wave = _wave(db_session, scene.unit_id)

        _launch(db_session, scene, wave)

        wave = _reload(db_session, FamilyWave, wave.id)
        assert (wave.status, wave.planned_count, wave.skipped_answered) == ("done", 0, 1)

    def test_a_wave_with_planned_jobs_stays_running(self, db_session, factories):
        scene = _two_families(db_session, factories)
        wave = _wave(db_session, scene.unit_id)

        _launch(db_session, scene, wave)

        assert _reload(db_session, FamilyWave, wave.id).status == "running"

    def test_an_inapplicable_context_of_the_plan_drops_out_with_no_outcome(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        gone, kept = scene.context_ids
        db_session.get(CatalogContext, gone).archived_at = dt.datetime.now(dt.UTC)
        db_session.flush()
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(asked=1)
        wave = _reload(db_session, FamilyWave, wave.id)
        assert wave.deferred_context_ids == []
        assert db_session.execute(
            sa.select(SemanticJob.context_id)
        ).scalars().all() == [kept]

    def test_old_fingerprint_jobs_are_cancelled_and_values_are_not_planned(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        held, waiting = scene.context_ids
        stale_pending = _make_job(
            db_session, waiting, request_hash="old-hash-1", unit_id=scene.unit_id
        )
        stale_hold = _job_in(
            db_session, held, "privacy_hold", request_hash="old-hash-2", unit_id=scene.unit_id,
            privacy_matches=[{"x": 1}],
        )
        wave = _wave(db_session, scene.unit_id)

        outcome = _launch(db_session, scene, wave)

        assert outcome == LaunchOutcome(asked=2)
        pending = _reload(db_session, SemanticJob, stale_pending.id)
        hold = _reload(db_session, SemanticJob, stale_hold.id)
        assert (pending.status, pending.cancel_reason) == ("cancelled", "input_changed")
        assert (hold.status, hold.cancel_reason) == ("cancelled", "stale_hold")
        kinds = set(db_session.execute(sa.select(SemanticJob.kind)).scalars())
        assert kinds == {"family_suggestion"}


class TestRevisionLaunch:
    def test_a_revision_wave_launches_in_one_call_from_its_own_plan(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        from services.family_change import UnitHashes  # цикл импорта через work_families

        wave = _wave(db_session, scene.unit_id, kind="revision")
        plan = plan_wave(db_session, wave)
        # Ревизию запускает подтверждение, и оно пишет разрешения до запуска (спека охвата §5); без
        # них тик снял бы каждую строку. Здесь — то, что записало бы подтверждение по оценке.
        hashes = UnitHashes(db_session, settings=app_settings)
        materials = load_request_material(db_session, list(plan.context_ids))
        wave.approved_hashes = {
            str(cid): {"hash": hashes.request_hash(materials[cid]), "paid": True}
            for cid in plan.context_ids
        }

        outcome = launch_wave(db_session, wave, plan, source="unit_reask")

        wave = _reload(db_session, FamilyWave, wave.id)
        assert outcome == LaunchOutcome(asked=2)
        assert (wave.status, wave.kind, wave.planned_count, wave.pinned_count) == (
            "running", "revision", 2, 0
        )


class TestDeferredContexts:
    def test_launch_deferred_adds_to_the_saved_outcomes(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        first, second = scene.context_ids
        wave = _wave(db_session, scene.unit_id)
        launch_wave(db_session, wave, WavePlan((first,), frozenset()), source="wave")
        wave.deferred_context_ids = [second]
        db_session.flush()

        outcome = launch_deferred(db_session, wave)

        wave = _reload(db_session, FamilyWave, wave.id)
        assert outcome.asked == 1
        assert (wave.asked_count, wave.planned_count) == (2, 2)
        assert wave.deferred_context_ids == []

    def test_a_context_held_by_a_stranger_transaction_stays_in_the_list(
        self, committing_session_factory, committing_factories, committing_db
    ):
        """Контекст, который держит другая транзакция (`acquire_family_locks`), `_free_parents`
        пропускает: исхода нет, контекст остаётся в списке, волна `running`."""
        from services.family_change import acquire_family_locks

        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        wave = _wave(committing_db, scene.unit_id)
        committing_db.commit()
        holder = committing_session_factory()
        try:
            acquire_family_locks(holder, [(context, None)], release_on_failure=False)
            with committing_session_factory() as db:
                locked = db.get(FamilyWave, wave.id)
                outcome = launch_wave(
                    db, locked, WavePlan((context,), frozenset()), source="wave"
                )
                db.commit()
            with committing_session_factory() as db:
                row = db.get(FamilyWave, wave.id)
                assert outcome == LaunchOutcome()
                assert (row.status, row.deferred_context_ids, row.planned_count) == (
                    "running", [context], 0
                )
                assert not db.execute(sa.select(SemanticJob)).scalars().all()
        finally:
            holder.rollback()
            holder.close()


# ---------------------------------------------------------------------------
#  Поколение задания и попытки (§2.4)
# ---------------------------------------------------------------------------

class TestWaveGeneration:
    def _claimed(self, db, factories, *, wave_generation, retry_generation, wave_id=None):
        from tests.integration.test_semantic_queue_worker import NOW, S, claim_next

        scene = _scene(db, factories, titles=("Устройство пола",))
        (context,) = scene.context_ids
        job = _make_job(db, context, unit_id=scene.unit_id, retry_generation=retry_generation)
        if wave_id is not None:
            job.wave_id = wave_id
            job.wave_generation = wave_generation
        db.flush()
        claim = claim_next(db, settings=S, now=NOW)
        assert claim is not None and claim.job_id == job.id
        return job, claim

    def _wave_row(self, db):
        return _wave(db, None, status="waiting", due_minutes=60).id

    def test_the_attempt_of_a_wave_job_carries_the_wave(self, db_session, factories):
        wave_id = self._wave_row(db_session)

        job, claim = self._claimed(
            db_session, factories, wave_generation=0, retry_generation=0, wave_id=wave_id
        )

        attempt = db_session.get(SemanticJobAttempt, claim.attempt_id)
        assert attempt.wave_id == wave_id

    def test_a_later_generation_takes_a_wave_free_attempt_and_keeps_the_job_wave(
        self, db_session, factories
    ):
        wave_id = self._wave_row(db_session)

        job, claim = self._claimed(
            db_session, factories, wave_generation=0, retry_generation=1, wave_id=wave_id
        )

        attempt = db_session.get(SemanticJobAttempt, claim.attempt_id)
        assert attempt.wave_id is None
        assert _reload(db_session, SemanticJob, job.id).wave_id == wave_id

    def test_a_job_without_a_wave_gives_a_wave_free_attempt(self, db_session, factories):
        job, claim = self._claimed(db_session, factories, wave_generation=0, retry_generation=0)

        assert db_session.get(SemanticJobAttempt, claim.attempt_id).wave_id is None

    def test_recovery_of_interrupted_jobs_leaves_the_wave_columns_alone(self, db_session, factories):
        from services.semantic_runner import recover_semantic_jobs
        from tests.integration.test_semantic_queue_worker import NOW

        wave_id = self._wave_row(db_session)
        job, claim = self._claimed(
            db_session, factories, wave_generation=0, retry_generation=0, wave_id=wave_id
        )

        assert recover_semantic_jobs(db_session, now=NOW) == 1

        job = _reload(db_session, SemanticJob, job.id)
        assert job.status == "pending"
        assert (job.wave_id, job.wave_generation) == (wave_id, 0)
        assert _reload(db_session, SemanticJobAttempt, claim.attempt_id).wave_id == wave_id

    def test_retry_job_and_revival_do_not_reset_wave_id_and_leave_new_attempts_wave_free(
        self, db_session, factories
    ):
        from services.semantic_decisions import retry_job
        from services.semantic_reconcile import revive_answered_suggestion_job

        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        wave_id = self._wave_row(db_session)
        errored = _job_in(
            db_session, context, "error", unit_id=scene.unit_id, last_error_class="x"
        )
        errored.wave_id, errored.wave_generation = wave_id, 0
        db_session.flush()

        retry_job(db_session, job_id=errored.id, actor_id=scene.user.id)

        job = _reload(db_session, SemanticJob, errored.id)
        assert (job.status, job.retry_generation, job.wave_id, job.wave_generation) == (
            "pending", 1, wave_id, 0
        )

        # место для выполненного задания того же отпечатка
        db_session.delete(job)
        db_session.flush()
        suggestion = _published(db_session, context, family_id=scene.family.id, decision=None)
        answered = db_session.get(SemanticJob, suggestion.job_id)
        answered.wave_id, answered.wave_generation = wave_id, 0
        suggestion.decision = "accepted"
        suggestion.decided_by = scene.user.id
        suggestion.decided_at = dt.datetime.now(dt.UTC)
        db_session.flush()
        assert revive_answered_suggestion_job(db_session, context) == 1
        revived = _reload(db_session, SemanticJob, answered.id)
        assert (revived.retry_generation, revived.wave_id, revived.wave_generation) == (1, wave_id, 0)


# ---------------------------------------------------------------------------
#  start_due_waves
# ---------------------------------------------------------------------------

def _commit_scene(committing_db, committing_factories, titles=("Устройство пола",)):
    scene = _two_families(committing_db, committing_factories, titles=titles)
    committing_db.commit()
    return scene


def _wave_committed(factory, unit_id, *, due_minutes=-1):
    with factory() as db:
        wave = _wave(db, unit_id, due_minutes=due_minutes)
        db.commit()
        return wave.id


def _row(factory, wave_id):
    with factory() as db:
        return db.get(FamilyWave, wave_id)


class TestStartDueWaves:
    def test_a_due_wave_starts_in_two_steps_and_asks_the_context(
        self, committing_session_factory, committing_factories, committing_db
    ):
        scene = _commit_scene(committing_db, committing_factories, titles=("Один", "Два"))
        wave_id = _wave_committed(committing_session_factory, scene.unit_id)
        committing_db.commit()

        started = start_due_waves(
            committing_session_factory, settings=_settings(), now=dt.datetime.now(dt.UTC)
        )

        row = _row(committing_session_factory, wave_id)
        assert started == 1
        assert (row.status, row.planned_count, row.asked_count) == ("running", 2, 2)
        assert row.deferred_context_ids == [] and row.started_at is not None

    def test_a_wave_not_yet_due_is_left_alone(
        self, committing_session_factory, committing_factories, committing_db
    ):
        scene = _commit_scene(committing_db, committing_factories)
        wave_id = _wave_committed(committing_session_factory, scene.unit_id, due_minutes=10)
        committing_db.commit()

        started = start_due_waves(
            committing_session_factory, settings=_settings(), now=dt.datetime.now(dt.UTC)
        )

        assert started == 0
        assert _row(committing_session_factory, wave_id).status == "waiting"

    def test_due_waves_start_in_due_order(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch
    ):
        scene = _commit_scene(committing_db, committing_factories)
        later = _wave_committed(committing_session_factory, scene.unit_id, due_minutes=-1)
        earlier = _wave_committed(committing_session_factory, None, due_minutes=-5)
        committing_db.commit()
        order: list[int] = []
        real = family_waves._start_phase_a

        def spy(factory, wave_id, now):
            order.append(wave_id)
            return real(factory, wave_id, now)

        monkeypatch.setattr(family_waves, "_start_phase_a", spy)

        started = start_due_waves(
            committing_session_factory, settings=_settings(), now=dt.datetime.now(dt.UTC)
        )

        assert started == 2 and order == [earlier, later]

    def test_a_wave_taken_by_another_transaction_is_skipped(
        self, committing_session_factory, committing_factories, committing_db
    ):
        scene = _commit_scene(committing_db, committing_factories)
        taken = _wave_committed(committing_session_factory, scene.unit_id)
        free = _wave_committed(committing_session_factory, None, due_minutes=-2)
        committing_db.commit()

        with committing_session_factory() as holder:
            holder.execute(
                sa.select(FamilyWave.id).where(FamilyWave.id == taken).with_for_update()
            ).all()
            # Без `SKIP LOCKED` запуск встал бы на замок: поток с таймаутом даёт падение, а не
            # зависание теста.
            result: dict = {}
            runner = threading.Thread(
                target=lambda: result.update(
                    started=start_due_waves(
                        committing_session_factory, settings=_settings(),
                        now=dt.datetime.now(dt.UTC),
                    )
                ),
                daemon=True,
            )
            runner.start()
            runner.join(30)
            hung = runner.is_alive()
            holder.rollback()
        runner.join(30)

        assert not hung, "запуск встал на замок волны, которую держит другая транзакция"
        started = result["started"]
        assert started == 1
        assert _row(committing_session_factory, taken).status == "waiting"
        assert _row(committing_session_factory, free).status != "waiting"

    def test_a_failing_wave_is_logged_stays_waiting_and_the_next_one_starts(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch, caplog
    ):
        scene = _commit_scene(committing_db, committing_factories)
        broken = _wave_committed(committing_session_factory, scene.unit_id, due_minutes=-5)
        healthy = _wave_committed(committing_session_factory, None, due_minutes=-1)
        committing_db.commit()
        real = family_waves.plan_wave

        def failing(db, wave):
            if wave.id == broken:
                raise RuntimeError("сбой плана")
            return real(db, wave)

        monkeypatch.setattr(family_waves, "plan_wave", failing)

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            started = start_due_waves(
                committing_session_factory, settings=_settings(), now=dt.datetime.now(dt.UTC)
            )

        assert started == 1
        assert _row(committing_session_factory, broken).status == "waiting"
        assert _row(committing_session_factory, healthy).status == "done"  # пустая единица
        assert any(str(broken) in record.getMessage() for record in caplog.records)

    def test_a_unitless_wave_starts_the_same_way(
        self, committing_session_factory, committing_factories, committing_db
    ):
        scene = _scene(committing_db, committing_factories, unit=None)
        committing_db.commit()
        wave_id = _wave_committed(committing_session_factory, None)

        started = start_due_waves(
            committing_session_factory, settings=_settings(), now=dt.datetime.now(dt.UTC)
        )

        row = _row(committing_session_factory, wave_id)
        assert started == 1 and (row.status, row.asked_count) == ("running", len(scene.context_ids))

    def test_a_phase_b_failure_leaves_the_wave_running_with_the_whole_list(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch
    ):
        scene = _commit_scene(committing_db, committing_factories)
        wave_id = _wave_committed(committing_session_factory, scene.unit_id)
        committing_db.commit()

        def boom(*_a, **_kw):
            raise RuntimeError("сбой доисполнения")

        monkeypatch.setattr(family_waves, "launch_deferred", boom)

        started = start_due_waves(
            committing_session_factory, settings=_settings(), now=dt.datetime.now(dt.UTC)
        )

        row = _row(committing_session_factory, wave_id)
        assert started == 1
        assert (row.status, row.planned_count) == ("running", 0)
        assert row.deferred_context_ids == list(scene.context_ids)
        assert (row.asked_count, row.pinned_count) == (0, 0)

