"""Состояние волн в статусе, сводка волны, «Начать сейчас», журнал по волне (спека
`2026-12-04-reask-only-touched-design.md` §6.4, §6.5, §7.2, §8; план 2, задача 4).

Каждый ответ волны считается ровно в одной строке сводки; расход и ответы считают по попыткам с
`wave_id`, текущую работу - по заданиям волны (правило поколения). Данные вымышлены.
"""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

import services.family_waves as waves_module
from config import settings as app_settings
from crud import ai_journal as journal
from crud.common import DomainError
from models import (
    CatalogAutoAction,
    FamilySuggestion,
    FamilyWave,
    SemanticJob,
    SemanticJobAttempt,
    SemanticWorkerState,
)
from services.family_change import Thresholds, apply_publication_rules, request_family_change
from services.family_waves import (
    start_wave_now,
    tick_waves,
    wave_counts,
    wave_infos,
    wave_summary,
)
from services.semantic_decisions import retry_job
from services.status_cache import status_cache
from tests.integration.test_reask_journal import _actions
from tests.integration.test_semantic_queue_decisions import _make_attempt, _make_stale
from tests.integration.test_semantic_queue_worker import _active_family
from tests.integration.test_waves_launch import _job_in
from tests.integration.test_waves_tick import _running_wave, _settings
from tests.integration.test_work_variants_family_change import (
    _bind_source,
    _ctx,
    _pin_binding,
    _publish,
    _two_families,
    _with_variant,
)

pytestmark = pytest.mark.integration

BASE = "/api/v1/semantic"
_THRESHOLD = Decimal("0.85")

#: Строки исходов сводки: каждый ответ волны попадает ровно в одну (план 2, «Разбивка сводки»).
OUTCOME_ROWS = (
    "assigned", "changed", "pending", "queued", "doubt", "yielded", "unfit", "confirmed",
    "unapplied", "stale",
)
SUB_ROWS = ("queued_no_family", "queued_objection")


@pytest.fixture(autouse=True)
def _threshold(monkeypatch):
    monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", _THRESHOLD)
    status_cache.invalidate()
    yield
    status_cache.invalidate()


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


# ---------------------------------------------------------------------------
#  Помощники сцены
# ---------------------------------------------------------------------------

def make_wave(
    db, unit_id, *, status="done", kind="auto", finished_days_ago=0, due_minutes=-1, **cols
) -> FamilyWave:
    """Волна единицы в нужном состоянии (пары столбцов `CK` соблюдены). Ждущая волна единицы
    уникальна, поэтому заведённая активациями сцены убирается (на неё ничто не ссылается)."""
    if status == "waiting":
        db.execute(
            sa.delete(FamilyWave).where(
                FamilyWave.status == "waiting",
                FamilyWave.unit_id.is_(None) if unit_id is None else FamilyWave.unit_id == unit_id,
            )
        )
    plan = {}
    if status != "waiting":
        plan = {
            "started_at": _now() - dt.timedelta(days=finished_days_ago, hours=1),
            "planned_count": 0, "asked_count": 0, "attached_count": 0, "pinned_count": 0,
            "skipped_answered": 0, "skipped_error": 0, "skipped_declined": 0,
            "scope": "full", "scope_reason": "revision" if kind == "revision" else "policy1",
        }
    if status == "done":
        plan["finished_at"] = _now() - dt.timedelta(days=finished_days_ago)
    wave = FamilyWave(
        unit_id=unit_id, status=status, kind=kind, policy_version=1, edit_event_ids=[],
        due_at=_now() + dt.timedelta(minutes=due_minutes), **{**plan, **cols},
    )
    db.add(wave)
    db.flush()
    return wave


def answer_in(
    db, context_id, family_id, wave, *, confidence="0.9", cost="0.10", outcome="ok", **kwargs
) -> FamilySuggestion:
    """Опубликованный ответ, чья попытка несёт волну (запись журнала возьмёт её `wave_id`)."""
    suggestion = _publish(db, context_id, family_id=family_id, **kwargs)
    suggestion.confidence = Decimal(confidence)
    attempt = db.get(SemanticJobAttempt, suggestion.attempt_id)
    attempt.wave_id = wave.id
    attempt.outcome = outcome
    attempt.cost_usd = Decimal(cost)
    attempt.finished_at = _now()
    db.flush()
    return suggestion


def apply_rule(db, suggestion) -> None:
    apply_publication_rules(db, suggestion_id=suggestion.id, thresholds=Thresholds(_THRESHOLD, None))


def counts_of(db, wave):
    db.expire_all()
    return wave_counts(db, [wave], now=_now())[wave.id]


def _scene(db, factories, titles=("Пол 1",)):
    scene = _two_families(db, factories, titles=titles)
    scene.cid = scene.context_ids[0]
    return scene


# ---------------------------------------------------------------------------
#  Разбивка сводки: каждый исход - ровно одна строка
# ---------------------------------------------------------------------------

def _assigned(db, scene, wave):
    apply_rule(db, answer_in(db, scene.cid, scene.family_b.id, wave))
    return {"assigned": 1}


def _changed(db, scene, wave):
    _bind_source(db, scene, scene.cid, scene.family)
    apply_rule(db, answer_in(db, scene.cid, scene.family_b.id, wave))
    return {"changed": 1}


def _pending(db, scene, wave):
    _with_variant(db, scene, scene.cid, scene.family)
    apply_rule(db, answer_in(db, scene.cid, scene.family_b.id, wave))
    return {"pending": 1}


def _confirmed(db, scene, wave):
    _bind_source(db, scene, scene.cid, scene.family)
    apply_rule(db, answer_in(db, scene.cid, scene.family.id, wave))
    return {"confirmed": 1}


def _doubt(db, scene, wave):
    _bind_source(db, scene, scene.cid, scene.family)
    answer_in(db, scene.cid, scene.family_b.id, wave, confidence="0.5")
    return {"doubt": 1}


def _no_family(db, scene, wave):
    answer_in(db, scene.cid, scene.family_b.id, wave, confidence="0.5")
    return {"queued": 1, "queued_no_family": 1}


def _objection(db, scene, wave):
    _bind_source(db, scene, scene.cid, scene.family)
    _pin_binding(db, scene, scene.cid)
    answer_in(db, scene.cid, scene.family_b.id, wave)
    return {"queued": 1, "queued_objection": 1}


def _yielded(db, scene, wave):
    _with_variant(db, scene, scene.cid, scene.family)
    request_family_change(
        db, context_id=scene.cid, family_id=scene.family_c.id, actor_id=scene.user.id,
        source="manual",
    )
    assert _ctx(db, scene.cid).pending_family_source == "manual"
    answer_in(db, scene.cid, scene.family_b.id, wave)
    return {"yielded": 1}


def _unfit(db, scene, wave):
    other_unit = _active_family(db, title="Семья иной единицы", unit_name="M3", actor_id=scene.user.id)
    answer_in(db, scene.cid, other_unit.id, wave)
    return {"unfit": 1}


def _stale(db, scene, wave):
    _bind_source(db, scene, scene.cid, scene.family)
    answer_in(db, scene.cid, scene.family_b.id, wave)
    _make_stale(db, scene)
    return {"stale": 1}


def _unapplied(db, scene, wave):
    answer_in(db, scene.cid, scene.family_b.id, wave)
    return {"unapplied": 1}


def _human(db, scene, wave):
    answer_in(
        db, scene.cid, scene.family_b.id, wave, decision="accepted", decided_by=scene.user.id
    )
    return {}


def _undone(db, scene, wave):
    apply_rule(db, answer_in(db, scene.cid, scene.family_b.id, wave))
    [record] = _actions(db)
    journal.undo_action(db, record.id, user_id=scene.user.id)
    return {}


SCENARIOS = {
    "auto A": _assigned, "changed": _changed, "pending": _pending, "confirmed": _confirmed,
    "doubt": _doubt, "no_family": _no_family, "objection": _objection, "yielded": _yielded,
    "unfit": _unfit, "stale": _stale, "unapplied": _unapplied, "human": _human, "undone": _undone,
}


class TestOutcomeBreakdown:
    @pytest.mark.parametrize("name", list(SCENARIOS))
    def test_every_answer_is_counted_in_exactly_one_row(self, name, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)

        expected = SCENARIOS[name](db_session, scene, wave)

        counts = counts_of(db_session, wave)
        for row in (*OUTCOME_ROWS, *SUB_ROWS):
            assert counts[row] == expected.get(row, 0), f"{name}: {row}"
        assert counts["checked"] == 1 and counts["requests"] == 1
        assert Decimal(counts["cost_usd"]) == Decimal("0.10")

    def test_changed_and_pending_differ_and_a_switched_pending_moves_to_changed(
        self, db_session, factories
    ):
        from tests.integration.test_reask_journal import _apply_pending, _current_schema

        scene = _scene(db_session, factories)
        scene.context_id = scene.cid
        wave = make_wave(db_session, scene.unit_id)
        _pending(db_session, scene, wave)
        assert counts_of(db_session, wave)["pending"] == 1
        assert counts_of(db_session, wave)["changed"] == 0

        scene.schema_b = _current_schema(db_session, scene.family_b)
        _apply_pending(db_session, scene)

        counts = counts_of(db_session, wave)
        assert (counts["pending"], counts["changed"]) == (0, 1)

    def test_the_rows_of_a_mixed_wave_add_up_to_the_answers(self, db_session, factories):
        scene = _two_families(
            db_session, factories, titles=("Пол 1", "Пол 2", "Пол 3", "Пол 4")
        )
        wave = make_wave(db_session, scene.unit_id)
        first, second, third, fourth = scene.context_ids
        apply_rule(db_session, answer_in(db_session, first, scene.family_b.id, wave))
        answer_in(db_session, second, scene.family_b.id, wave, confidence="0.5")
        answer_in(db_session, third, scene.family_b.id, wave)
        answer_in(
            db_session, fourth, scene.family_b.id, wave, decision="accepted",
            decided_by=scene.user.id,
        )

        counts = counts_of(db_session, wave)

        assert counts["checked"] == 4
        assert (counts["assigned"], counts["queued"], counts["unapplied"]) == (1, 1, 1)
        assert sum(counts[row] for row in OUTCOME_ROWS) == 3  # решённый человеком - только в checked

    def test_the_unapplied_row_uses_the_single_predicate_of_the_rule(self, db_session, factories):
        from services.family_change import unapplied_suggestion_ids

        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        answer_in(db_session, scene.cid, scene.family_b.id, wave)

        ids = unapplied_suggestion_ids(db_session, Thresholds(_THRESHOLD, None), wave_id=wave.id)

        assert len(ids) == counts_of(db_session, wave)["unapplied"] == 1


# ---------------------------------------------------------------------------
#  Расход и текущая работа
# ---------------------------------------------------------------------------

class TestSpendAndWork:
    def test_the_spend_follows_the_attempts_of_each_wave(self, db_session, factories):
        """Критерий 28: W1 взяла J, попытка оплачена; `retry_job`; W2 присоединила J, вторая
        попытка оплачена. Расход каждой - её попытка, сумма сводок равна сумме попыток."""
        scene = _scene(db_session, factories)
        first = make_wave(db_session, scene.unit_id)
        second = make_wave(db_session, scene.unit_id)
        job = _job_in(db_session, scene.cid, "error", last_error_class="x")
        job.wave_id, job.wave_generation = first.id, 0
        one = _make_attempt(db_session, job.id)
        one.wave_id, one.outcome, one.cost_usd = first.id, "transient_error", Decimal("0.10")
        db_session.flush()
        retry_job(db_session, job_id=job.id, actor_id=scene.user.id)
        db_session.execute(
            sa.update(SemanticJob).where(SemanticJob.id == job.id).values(
                wave_id=second.id, wave_generation=SemanticJob.retry_generation
            )
        )
        two = _make_attempt(db_session, job.id)
        two.retry_generation = 1
        two.wave_id, two.outcome, two.cost_usd = second.id, "ok", Decimal("0.20")
        db_session.flush()

        one_counts, two_counts = counts_of(db_session, first), counts_of(db_session, second)

        assert (one_counts["requests"], Decimal(one_counts["cost_usd"])) == (1, Decimal("0.10"))
        assert (two_counts["requests"], Decimal(two_counts["cost_usd"])) == (1, Decimal("0.20"))
        assert (one_counts["checked"], two_counts["checked"]) == (0, 1)
        total = db_session.execute(
            sa.select(sa.func.sum(SemanticJobAttempt.cost_usd)).where(
                SemanticJobAttempt.job_id == job.id
            )
        ).scalar_one()
        assert Decimal(one_counts["cost_usd"]) + Decimal(two_counts["cost_usd"]) == total

    def test_an_open_attempt_of_an_attached_running_job_counts_for_the_new_wave(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        job = _job_in(db_session, scene.cid, "running")
        attempt = _make_attempt(db_session, job.id)
        attempt.wave_id = wave.id  # присоединение переносит открытую попытку текущего захвата
        db_session.flush()

        counts = counts_of(db_session, wave)

        assert (counts["requests"], counts["checked"], Decimal(counts["cost_usd"])) == (1, 0, 0)

    def test_attached_and_skips_stay_with_the_first_wave_after_the_job_moves_on(
        self, db_session, factories
    ):
        """Критерий 29: исходы плана хранятся в самой волне; задание, ушедшее к следующей, их не
        меняет."""
        scene = _scene(db_session, factories)
        first = make_wave(
            db_session, scene.unit_id, planned_count=2, asked_count=0, attached_count=2,
            skipped_answered=3, skipped_error=1, skipped_declined=4, pinned_count=5,
        )
        second = make_wave(db_session, scene.unit_id)
        job = _job_in(db_session, scene.cid, "pending")
        job.wave_id, job.wave_generation = second.id, 0
        db_session.flush()

        counts = counts_of(db_session, first)

        assert (counts["asked"], counts["attached"], counts["pinned"]) == (0, 2, 5)
        assert (counts["skipped_answered"], counts["skipped_error"], counts["skipped_declined"]) == (
            3, 1, 4,
        )
        assert counts_of(db_session, second)["sending"] == 1

    def test_pending_and_held_jobs_of_the_wave_generation_are_counted_others_are_not(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2", "Пол 3"))
        wave = make_wave(db_session, scene.unit_id)
        waiting, held, moved = scene.context_ids
        for context_id, status in ((waiting, "pending"), (held, "privacy_hold"), (moved, "pending")):
            job = _job_in(db_session, context_id, status)
            if context_id == waiting:
                waiting_job = job
            job.wave_id, job.wave_generation = wave.id, 0
        db_session.flush()
        db_session.execute(  # «Повторить»: новое поколение, волне задание больше не принадлежит
            sa.update(SemanticJob).where(SemanticJob.context_id == moved).values(retry_generation=1)
        )

        counts = counts_of(db_session, wave)

        assert (counts["sending"], counts["budget_wait"], counts["held"]) == (1, 0, 1)
        _pause_with(db_session, db_session.get(SemanticJob, waiting_job.id), on=True)
        blocked = counts_of(db_session, wave)
        assert (blocked["sending"], blocked["budget_wait"]) == (0, 1)


# ---------------------------------------------------------------------------
#  Состояние в статусе
# ---------------------------------------------------------------------------

def _paused(db, scene, *, until):
    attempt = _make_attempt(db, _job_in(db, scene.cid, "pending").id)
    db.execute(
        sa.update(SemanticWorkerState).where(SemanticWorkerState.id == 1).values(
            budget_paused_until=until, budget_pause_attempt_id=attempt.id,
            budget_pause_source="provider_credits",
        )
    )
    db.flush()


def _own_pending(db, wave, context_id):
    """Задание контекста (оно в `pending`) принадлежит волне её поколения."""
    db.execute(
        sa.update(SemanticJob)
        .where(SemanticJob.context_id == context_id)
        .values(wave_id=wave.id, wave_generation=SemanticJob.retry_generation)
    )
    db.flush()


def _pause_with(db, job, *, on):
    """Пауза по времени включается (её тройка требует попытку) или снимается целиком."""
    values = dict(
        budget_paused_until=None, budget_pause_attempt_id=None, budget_pause_source=None
    )
    if on:
        values = dict(
            budget_paused_until=_now() + dt.timedelta(hours=1),
            budget_pause_attempt_id=_make_attempt(db, job.id).id,
            budget_pause_source="provider_credits",
        )
    db.execute(sa.update(SemanticWorkerState).where(SemanticWorkerState.id == 1).values(**values))
    db.flush()


def _drop_waiting(db):
    """Ждущая волна, заведённая активациями семей сцены, убрана: тест строит волны сам."""
    db.execute(sa.delete(FamilyWave).where(FamilyWave.status == "waiting"))
    db.flush()


class TestWaveInfos:
    def test_the_last_wave_of_each_unit_is_shown_with_its_state_and_due_time(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        make_wave(db_session, scene.unit_id, status="done")
        waiting = make_wave(db_session, scene.unit_id, status="waiting", due_minutes=5)

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]

        assert info["wave_id"] == waiting.id and info["state"] == "waiting"
        assert info["kind"] == "auto" and info["unit_code"] == "M2"
        assert info["due_at"] == waiting.due_at.isoformat()
        assert info["started_at"] is None and info["finished_at"] is None and info["planned"] is None
        assert set(info["counts"]) >= {"requests", "cost_usd", "unapplied", "sending", "budget_wait", "held"}

    def test_waves_older_than_seven_days_are_hidden(self, db_session, factories):
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        make_wave(db_session, scene.unit_id, status="done", finished_days_ago=8)

        assert [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id] == []

        make_wave(db_session, scene.unit_id, status="done", finished_days_ago=6)
        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]
        assert info["state"] == "done"

    def test_a_running_wave_is_running_a_done_one_is_done(self, db_session, factories):
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        make_wave(db_session, scene.unit_id, status="running", planned_count=2, asked_count=2)

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]

        assert info["state"] == "running" and info["planned"] == 2
        assert info["started_at"] is not None

    def test_running_under_a_budget_pause_is_budget_and_a_waiting_one_stays_waiting(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        running = make_wave(db_session, scene.unit_id, status="running")
        _paused(db_session, scene, until=_now() + dt.timedelta(hours=1))
        _own_pending(db_session, running, scene.cid)

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]
        assert info["state"] == "budget"

        make_wave(db_session, scene.unit_id, status="waiting", due_minutes=5)
        both = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]
        assert [i["state"] for i in both] == ["budget", "waiting"]

    def test_a_budget_block_without_pending_jobs_is_not_budget_and_pending_splits_by_the_block(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        running = make_wave(db_session, scene.unit_id, status="running")
        job = _job_in(db_session, scene.cid, "running")
        job.wave_id, job.wave_generation = running.id, 0
        db_session.flush()
        _pause_with(db_session, job, on=True)

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]
        assert info["state"] == "running"  # блок есть, но `pending` нет

        job.status, job.claim_token = "pending", None
        db_session.flush()
        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]
        assert info["state"] == "budget"
        assert (info["counts"]["budget_wait"], info["counts"]["sending"]) == (1, 0)

        _pause_with(db_session, job, on=False)
        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]
        assert info["state"] == "running"
        assert (info["counts"]["budget_wait"], info["counts"]["sending"]) == (0, 1)

    @pytest.mark.parametrize(("paused", "expected"), [(True, (1, 0)), (False, (0, 1))])
    def test_a_done_wave_with_an_owned_pending_job_splits_by_the_actual_pause(
        self, db_session, factories, paused, expected
    ):
        """Codex 2, P2: волна `done` может получить задание обратно из `privacy_hold`; сводка
        одной такой волны делит `pending` по паузе, а состояние остаётся `done`."""
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        done = make_wave(db_session, scene.unit_id, status="done")
        job = _job_in(db_session, scene.cid, "pending")
        job.wave_id, job.wave_generation = done.id, job.retry_generation
        db_session.flush()
        if paused:
            _pause_with(db_session, job, on=True)

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]

        assert info["state"] == "done"
        assert (info["counts"]["budget_wait"], info["counts"]["sending"]) == expected

    def test_an_expired_pause_does_not_make_budget(self, db_session, factories):
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        make_wave(db_session, scene.unit_id, status="running")
        _paused(db_session, scene, until=_now() - dt.timedelta(hours=1))

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]

        assert info["state"] == "running"

    def test_an_exhausted_daily_budget_makes_budget(self, db_session, factories, monkeypatch):
        scene = _scene(db_session, factories)
        _drop_waiting(db_session)
        running = make_wave(db_session, scene.unit_id, status="running")
        job = _job_in(db_session, scene.cid, "pending")
        attempt = _make_attempt(db_session, job.id)
        attempt.cost_usd = Decimal("5")
        db_session.flush()
        _own_pending(db_session, running, scene.cid)
        monkeypatch.setattr(app_settings, "SEMANTIC_DAILY_BUDGET_USD", Decimal("5"))

        [info] = [i for i in wave_infos(db_session, now=_now()) if i["unit_id"] == scene.unit_id]

        assert info["state"] == "budget"

    def test_the_status_route_carries_the_waves(self, admin_client, db_session, factories):
        scene = _scene(db_session, factories)
        waiting = make_wave(db_session, scene.unit_id, status="waiting", due_minutes=5)

        body = admin_client.get(f"{BASE}/status").json()

        [info] = [w for w in body["waves"] if w["unit_id"] == scene.unit_id]
        assert (info["wave_id"], info["state"]) == (waiting.id, "waiting")

    def test_the_status_sees_the_new_state_without_waiting_for_the_cache_to_expire(
        self, admin_client, db_session, factories, monkeypatch
    ):
        monkeypatch.setattr(app_settings, "SEMANTIC_STATUS_CACHE_TTL_S", 3600)
        scene = _scene(db_session, factories)
        waiting = make_wave(db_session, scene.unit_id, status="waiting", due_minutes=60)
        before = admin_client.get(f"{BASE}/status").json()
        [shown] = [w for w in before["waves"] if w["unit_id"] == scene.unit_id]
        assert shown["due_at"] == waiting.due_at.isoformat()

        assert admin_client.post(f"{BASE}/waves/{waiting.id}/start-now").status_code == 200

        after = admin_client.get(f"{BASE}/status").json()
        [now_shown] = [w for w in after["waves"] if w["unit_id"] == scene.unit_id]
        assert now_shown["due_at"] != shown["due_at"]


# ---------------------------------------------------------------------------
#  Сброс кэша статуса вне HTTP: тик
# ---------------------------------------------------------------------------

class TestTickInvalidatesTheStatusCache:
    def _spy(self, monkeypatch):
        calls = []
        monkeypatch.setattr(waves_module.status_cache, "invalidate", lambda: calls.append(1))
        return calls

    def test_starting_a_due_wave_drops_the_cache(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _two_families(committing_db, committing_factories)
        committing_db.execute(
            sa.update(FamilyWave).where(FamilyWave.status == "waiting").values(
                due_at=_now() - dt.timedelta(hours=1)
            )
        )
        committing_db.commit()
        calls = self._spy(monkeypatch)

        report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report.started >= 1 and scene.unit_id is not None
        assert calls, "после запуска кэш статуса сброшен"

    def test_finishing_a_wave_drops_the_cache(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _two_families(committing_db, committing_factories)
        wave = _running_wave(committing_db, scene.unit_id, planned=0)
        committing_db.commit()
        calls = self._spy(monkeypatch)

        report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report.finished == 1
        committing_db.expire_all()
        assert committing_db.get(FamilyWave, wave.id).status == "done"
        assert calls, "после завершения кэш статуса сброшен"


# ---------------------------------------------------------------------------
#  «Начать сейчас»
# ---------------------------------------------------------------------------

class TestStartNow:
    def test_due_time_becomes_now_and_the_next_tick_starts_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _two_families(committing_db, committing_factories)
        wave = committing_db.execute(
            sa.select(FamilyWave).where(
                FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "waiting"
            )
        ).scalar_one()
        committing_db.execute(
            sa.update(FamilyWave).where(FamilyWave.id == wave.id).values(
                due_at=_now() + dt.timedelta(hours=1)
            )
        )
        committing_db.commit()
        assert tick_waves(committing_session_factory, settings=_settings(), now=_now()).started == 0

        start_wave_now(committing_db, wave.id, actor_id=scene.user.id)
        committing_db.commit()

        committing_db.expire_all()
        assert committing_db.get(FamilyWave, wave.id).due_at <= _now()
        assert tick_waves(committing_session_factory, settings=_settings(), now=_now()).started == 1
        committing_db.expire_all()
        assert committing_db.get(FamilyWave, wave.id).status == "running"

    @pytest.mark.parametrize("status", ["running", "done"])
    def test_a_wave_that_is_not_waiting_is_refused(self, status, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id, status=status)

        with pytest.raises(DomainError) as refused:
            start_wave_now(db_session, wave.id, actor_id=scene.user.id)

        assert (refused.value.status_code, refused.value.code) == (409, "wave_not_waiting")

    def test_an_unknown_wave_is_404(self, db_session, factories):
        scene = _scene(db_session, factories)

        with pytest.raises(DomainError) as refused:
            start_wave_now(db_session, 999_999, actor_id=scene.user.id)

        assert (refused.value.status_code, refused.value.code) == (404, "wave_not_found")

    def test_the_routes_answer_with_the_summary_and_the_codes(
        self, admin_client, db_session, factories
    ):
        scene = _scene(db_session, factories)
        waiting = make_wave(db_session, scene.unit_id, status="waiting", due_minutes=60)
        running = make_wave(db_session, scene.unit_id, status="running")

        started = admin_client.post(f"{BASE}/waves/{waiting.id}/start-now")
        refused = admin_client.post(f"{BASE}/waves/{running.id}/start-now")
        missing = admin_client.post(f"{BASE}/waves/999999/start-now")

        assert started.status_code == 200 and started.json()["wave_id"] == waiting.id
        assert refused.status_code == 409 and refused.json()["detail"]["code"] == "wave_not_waiting"
        assert missing.status_code == 404 and missing.json()["detail"]["code"] == "wave_not_found"


# ---------------------------------------------------------------------------
#  Сводка волны
# ---------------------------------------------------------------------------

class TestSummary:
    def test_edits_are_the_edit_events_of_the_wave_in_order_with_family_titles(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = db_session.execute(
            sa.select(FamilyWave).where(
                FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "waiting"
            )
        ).scalar_one()
        assert len(wave.edit_event_ids) >= 3

        summary = wave_summary(db_session, wave.id)

        assert [e["event_id"] for e in summary["edits"]] == list(wave.edit_event_ids)
        titles = {e["family_title"] for e in summary["edits"]}
        assert {"Семья B", "Семья C"} <= titles
        assert {e["event_type"] for e in summary["edits"]} == {"family_activated"}
        assert all(e["created_at"] for e in summary["edits"])

    def test_the_summary_carries_the_info_and_the_counts(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id, status="done")
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))

        summary = wave_summary(db_session, wave.id)

        assert summary["wave_id"] == wave.id and summary["state"] == "done"
        assert summary["answered"] == summary["counts"]["checked"] == 1
        assert summary["counts"]["assigned"] == 1 and summary["undoable"] == 1
        assert summary["rollback"] == {"allowed": True, "reason": None, "count": 0}

    def test_an_unknown_wave_is_404(self, db_session):
        with pytest.raises(DomainError) as refused:
            wave_summary(db_session, 999_999)

        assert (refused.value.status_code, refused.value.code) == (404, "wave_not_found")

    @pytest.mark.parametrize("status", ["waiting", "running"])
    def test_a_wave_that_is_not_done_cannot_be_rolled_back(self, status, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id, status=status)

        summary = wave_summary(db_session, wave.id)

        assert summary["rollback"]["allowed"] is False
        assert summary["rollback"]["reason"] == "not_done"

    def test_the_reason_is_running_held_or_unapplied_with_the_count(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        wave = make_wave(db_session, scene.unit_id)
        job = _job_in(db_session, first, "running")
        job.wave_id, job.wave_generation = wave.id, 0
        db_session.flush()

        running = wave_summary(db_session, wave.id)["rollback"]

        assert running == {"allowed": False, "reason": "running", "count": 1}

        job.status, job.claim_token = "error", None
        held = _job_in(db_session, second, "privacy_hold")
        held.wave_id, held.wave_generation = wave.id, 0
        db_session.flush()

        assert wave_summary(db_session, wave.id)["rollback"] == {
            "allowed": False, "reason": "held", "count": 1,
        }

        db_session.delete(held)
        db_session.flush()
        answer_in(db_session, first, scene.family_b.id, wave)

        assert wave_summary(db_session, wave.id)["rollback"] == {
            "allowed": False, "reason": "unapplied", "count": 1,
        }

    def test_the_summary_route_returns_the_summary_and_404(
        self, admin_client, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)

        found = admin_client.get(f"{BASE}/waves/{wave.id}")
        missing = admin_client.get(f"{BASE}/waves/999999")

        assert found.status_code == 200
        body = found.json()
        assert body["wave_id"] == wave.id
        assert {"edits", "rollback", "undoable", "counts", "answered"} <= set(body)
        assert missing.status_code == 404 and missing.json()["detail"]["code"] == "wave_not_found"

    def test_the_summary_route_requires_admin(self, member_client, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)

        assert member_client.get(f"{BASE}/waves/{wave.id}").status_code == 403
        assert member_client.post(f"{BASE}/waves/{wave.id}/start-now").status_code == 403


# ---------------------------------------------------------------------------
#  Журнал по волне
# ---------------------------------------------------------------------------

class TestJournalByWave:
    def test_the_filter_returns_only_the_records_of_the_wave_with_the_unit_code(
        self, admin_client, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, first, scene.family_b.id, wave))
        other = _publish(db_session, second, family_id=scene.family_b.id)  # без волны
        apply_rule(db_session, other)
        assert len(_actions(db_session)) == 2

        body = admin_client.get(f"{BASE}/journal", params={"wave_id": wave.id}).json()
        everything = admin_client.get(f"{BASE}/journal").json()

        assert [item["context"]["id"] for item in body["items"]] == [first]
        assert body["total"] == 1
        assert body["items"][0]["wave"] == {"wave_id": wave.id, "unit_code": "M2"}
        by_context = {item["context"]["id"]: item for item in everything["items"]}
        assert by_context[second]["wave"] is None
        assert everything["total"] == 2

    def test_a_single_record_carries_the_wave_too(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))
        [record] = _actions(db_session)

        item = journal.get_journal_item(db_session, record.id)

        assert item["wave"] == {"wave_id": wave.id, "unit_code": "M2"}
        assert db_session.get(CatalogAutoAction, record.id).payload["wave_id"] == wave.id
