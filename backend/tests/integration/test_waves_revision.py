"""«Ревизия единицы» волной, уход прежнего перезапроса и запреты при автоделении (спека
`2026-12-04-reask-only-touched-design.md` §1, §3, §5.1, §5.4, §6.6, §8; план 2, задача 5).

Ревизия — подтверждение `confirm_unit_reask`: волна `kind = revision` сразу `running`, только
подсказки, исполненное сверяется с подтверждённым. Список единиц для ревизии (`revision_units`)
считает `_coverage_scan`. Автоделение копирует части запреты исходного контекста с владельцем-записью;
«Вернуть автоматику» снимает их все.

Гонки идут через штатные входы (`restore_auto` и `auto_split_context`) с принудительным
чередованием: барьер на `after_cursor_execute`, ожидание замка — опросом
`pg_stat_activity.wait_event_type = 'Lock'`; потоки с `join(timeout)`. Данные вымышлены.
"""
# ruff: noqa: F811 — фикстуры и помощники, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
import time
from decimal import Decimal

import pytest
import sqlalchemy as sa

import crud.ai_journal as journal
import services.semantic_decisions as decisions
from config import Settings
from config import settings as app_settings
from crud.ai_journal import stamp_undone
from crud.semantic_queue import _coverage_scan, heavy_status_parts, list_suggestions
from models import (
    CatalogAutoAction,
    CatalogContext,
    ContextFamilyBan,
    FamilyWave,
    SemanticEvent,
    SemanticJob,
    SemanticJobKind,
)
from services.ai_journal import record_action
from services.auto_split import _inherit_family, auto_split_context
from services.family_change import (
    acquire_family_locks,
    banned_families,
    disposition,
)
from services.family_pins import remove_bans_of_action, set_ban, set_pin
from services.family_waves import tick_waves
from services.semantic_decisions import (
    DecisionConflict,
    confirm_unit_reask,
    preview_unit_reask,
)
from services.semantic_reconcile import NO_CAP, estimate_enqueue, reconcile_semantic_jobs
from services.semantic_worker import process_one
from services.work_families import update_family
from tests.integration.test_semantic_queue_decisions import (
    _active_family,
    _make_job,
    _make_stale,
    _published,
    _rendered,
)
from tests.integration.test_semantic_queue_decisions import _scene as _unit_scene
from tests.integration.test_semantic_queue_worker import S as WORKER_S
from tests.integration.test_semantic_queue_worker import (
    _answer,
    _FakeClient,
    _response,
)
from tests.integration.test_simplify_auto_split import _all_contexts, _context, _prepared
from tests.integration.test_simplify_auto_split import _scene as split_scene
from tests.integration.test_wave_scope_expand import _member, _record_answer, _wave_row_of
from tests.integration.test_waves_launch import _reload
from tests.integration.test_waves_mark import _backend_waits_for_a_lock
from tests.integration.test_waves_race import _T, _Thread
from tests.integration.test_work_variants_family_change import (
    _bind_source,
    _pin_binding,
    _two_families,
)
from tests.integration.test_work_variants_reconcile import _joint_scene
from tests.integration.test_work_variants_schema_life import _second_context

pytestmark = pytest.mark.integration

_KEY = "k" * 32
_SUGGESTIONS = frozenset({SemanticJobKind.family_suggestion})
_THRESHOLD = Decimal("0.85")


def _asked_units(units):
    """Единицы, где есть что спросить (`unanswered > 0`), в прежнем виде: счётчики охвата
    (`kept`, `no_model_answer`, дата, `wave_open`) проверяет `test_wave_scope_coverage.py`."""
    return [
        {key: unit[key] for key in ("unit_id", "unit_code", "unanswered")}
        for unit in units
        if unit["unanswered"] > 0
    ]


def _settings(**over) -> Settings:
    values = {
        "SEMANTIC_WAVE_QUIET_S": 0, "SEMANTIC_WAVE_TICK_S": 0,
        "SEMANTIC_AUTO_ACCEPT_THRESHOLD": _THRESHOLD, **over,
    }
    return Settings(_env_file=None, SECRET_KEY=_KEY, **values)


def _later() -> dt.datetime:
    return dt.datetime.now(dt.UTC) + dt.timedelta(minutes=1)


def _confirm(db, scene, *, actor=None):
    preview = preview_unit_reask(db, unit_id=scene.unit_id)
    return confirm_unit_reask(
        db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
        actor_id=actor or scene.user.id,
    )


def _revision_waves(db):
    db.expire_all()
    return list(
        db.execute(sa.select(FamilyWave).where(FamilyWave.kind == "revision")).scalars()
    )


def _jobs_of(db, context_id):
    db.expire_all()
    return list(
        db.execute(
            sa.select(SemanticJob)
            .where(SemanticJob.context_id == context_id, SemanticJob.kind == "family_suggestion")
            .order_by(SemanticJob.id)
        ).scalars()
    )


# ---------------------------------------------------------------------------
#  Предпросмотр и подтверждение: только подсказки, охват, волна
# ---------------------------------------------------------------------------

class TestRevisionPreviewAndConfirm:
    def test_the_preview_counts_only_suggestions_even_when_a_context_needs_values(
        self, db_session, factories
    ):
        world = _joint_scene(db_session, factories)

        everything, _, _ = estimate_enqueue(db_session, [world.a, world.b])
        only_suggestions, _, _ = estimate_enqueue(
            db_session, [world.a, world.b], kinds=_SUGGESTIONS
        )

        assert {SemanticJobKind(p.kind).value for p in everything} == {
            "family_suggestion", "context_values", "family_schema",
        }
        assert {SemanticJobKind(p.kind).value for p in only_suggestions} == {"family_suggestion"}
        assert not [p for p in only_suggestions if p.context_id == world.b]

    def test_a_context_with_a_current_answer_is_not_asked_and_the_wave_is_running(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        answered, open_ = scene.context_ids
        _published(db_session, answered, family_id=scene.family.id)
        preview = preview_unit_reask(db_session, unit_id=scene.unit_id)
        assert preview.context_count == 1

        report = confirm_unit_reask(
            db_session, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )

        wave = _reload(db_session, FamilyWave, report.wave_id)
        assert (wave.kind, wave.status, wave.unit_id) == ("revision", "running", scene.unit_id)
        assert (wave.asked_count, wave.attached_count, wave.skipped_answered) == (1, 0, 1)
        assert wave.deferred_context_ids == []
        (job,) = (j for j in _jobs_of(db_session, open_) if j.status == "pending")
        assert job.wave_id == wave.id
        assert [j.status for j in _jobs_of(db_session, answered)] == ["done"]

    def test_a_pinned_context_not_touched_with_a_stale_answer_is_asked_and_stays_pinned(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _bind_source(db_session, scene, context, scene.family)
        _pin_binding(db_session, scene, context)
        _make_job(db_session, context, status="done", request_hash="прежний-запрос")

        preview = preview_unit_reask(db_session, unit_id=scene.unit_id)
        report = confirm_unit_reask(
            db_session, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )

        assert preview.context_count == 1
        wave = _reload(db_session, FamilyWave, report.wave_id)
        assert (wave.asked_count, wave.pinned_count) == (1, 0)
        fresh = [j for j in _jobs_of(db_session, context) if j.request_hash != "прежний-запрос"]
        assert len(fresh) == 1 and fresh[0].wave_id == wave.id
        row = db_session.get(CatalogContext, context)
        assert row.work_family_id == scene.family.id and row.family_pinned_at is not None

    def test_a_revision_with_nothing_to_ask_keeps_no_wave(self, admin_client, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _published(db_session, context, family_id=scene.family.id)
        waves_before = db_session.execute(sa.select(sa.func.count()).select_from(FamilyWave)).scalar_one()
        status_before = admin_client.get("/api/v1/semantic/status").json()["waves"]
        preview = admin_client.post(
            "/api/v1/semantic/unit-reask/preview", json={"unit_id": scene.unit_id}
        ).json()

        response = admin_client.post(
            "/api/v1/semantic/unit-reask",
            json={"unit_id": scene.unit_id, "preview_hash": preview["preview_hash"]},
        )

        assert response.status_code == 200, response.text
        assert response.json()["wave_id"] is None
        assert db_session.execute(
            sa.select(sa.func.count()).select_from(FamilyWave)
        ).scalar_one() == waves_before
        assert admin_client.get("/api/v1/semantic/status").json()["waves"] == status_before

    def test_reask_all_does_not_give_the_wave_service_fields(
        self, admin_client, db_session, factories
    ):
        _two_families(db_session, factories)
        preview = admin_client.post("/api/v1/semantic/reask-all/preview").json()

        response = admin_client.post(
            "/api/v1/semantic/reask-all", json={"preview_hash": preview["preview_hash"]}
        )

        assert response.status_code == 200, response.text
        assert set(response.json()) == {
            "created", "revived", "cancelled", "republished", "unpublished", "held_batch_id",
        }

    def test_the_status_shows_the_revision_next_to_a_waiting_auto_wave_of_the_same_unit(
        self, admin_client, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        waiting = db_session.execute(
            sa.select(FamilyWave).where(FamilyWave.status == "waiting", FamilyWave.unit_id == scene.unit_id)
        ).scalar_one()
        report = _confirm(db_session, scene)

        waves = admin_client.get("/api/v1/semantic/status").json()["waves"]

        mine = [(w["wave_id"], w["kind"], w["state"]) for w in waves if w["unit_id"] == scene.unit_id]
        assert mine == [(report.wave_id, "revision", "running"), (waiting.id, "auto", "waiting")]

    def test_a_running_wave_and_a_new_waiting_one_are_both_shown_and_a_finished_one_only_alone(
        self, db_session, factories
    ):
        from services.family_waves import wave_infos

        scene = _two_families(db_session, factories)
        waiting = db_session.execute(
            sa.select(FamilyWave).where(FamilyWave.status == "waiting", FamilyWave.unit_id == scene.unit_id)
        ).scalar_one()
        running = FamilyWave(
            unit_id=scene.unit_id, status="running", kind="auto", policy_version=1,
            due_at=dt.datetime.now(dt.UTC), started_at=dt.datetime.now(dt.UTC), planned_count=0,
            asked_count=0, attached_count=0, pinned_count=0, skipped_answered=0, skipped_error=0,
            skipped_declined=0, deferred_context_ids=[1], scope="full", scope_reason="policy1",
        )
        db_session.add(running)
        db_session.flush()
        now = dt.datetime.now(dt.UTC)
        assert [w["wave_id"] for w in wave_infos(db_session, now=now) if w["unit_id"] == scene.unit_id]

        both = [(w["wave_id"], w["state"]) for w in wave_infos(db_session, now=now) if w["unit_id"] == scene.unit_id]
        assert both == [(running.id, "running"), (waiting.id, "waiting")]

        running.status, running.deferred_context_ids = "done", []
        running.finished_at = now
        waiting.status, waiting.started_at, waiting.finished_at = "done", now, now
        waiting.scope, waiting.scope_reason = "full", "policy1"
        waiting.planned_count = waiting.asked_count = waiting.attached_count = 0
        waiting.pinned_count = waiting.skipped_answered = waiting.skipped_error = 0
        waiting.skipped_declined = 0
        db_session.flush()

        assert [
            w["wave_id"] for w in wave_infos(db_session, now=now) if w["unit_id"] == scene.unit_id
        ] == [running.id]

    def test_the_route_answers_with_the_old_shape_plus_wave_id_and_the_wave_is_in_status(
        self, admin_client, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        preview = admin_client.post(
            "/api/v1/semantic/unit-reask/preview", json={"unit_id": scene.unit_id}
        ).json()

        response = admin_client.post(
            "/api/v1/semantic/unit-reask",
            json={"unit_id": scene.unit_id, "preview_hash": preview["preview_hash"]},
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert set(body) == {
            "created", "revived", "cancelled", "republished", "unpublished", "held_batch_id",
            "wave_id",
        }
        assert body["created"] == 2 and body["wave_id"] is not None
        status = admin_client.get("/api/v1/semantic/status").json()
        (wave,) = (w for w in status["waves"] if w["wave_id"] == body["wave_id"])
        assert (wave["kind"], wave["state"], wave["unit_id"]) == ("revision", "running", scene.unit_id)
        assert wave["counts"]["asked"] == 2

    def test_a_confirmation_with_an_old_hash_is_409_preview_changed_and_writes_nothing(
        self, admin_client, db_session, factories
    ):
        scene = _two_families(db_session, factories)

        response = admin_client.post(
            "/api/v1/semantic/unit-reask",
            json={"unit_id": scene.unit_id, "preview_hash": "0" * 64},
        )

        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "preview_changed"
        assert not _revision_waves(db_session)
        assert not db_session.execute(sa.select(SemanticJob)).scalars().all()


# ---------------------------------------------------------------------------
#  Подтверждение сверяет исполненное с подтверждённым (Codex, P1)
# ---------------------------------------------------------------------------

def _launch_after(monkeypatch, action):
    """Подменяет `launch_wave` ревизии: перед настоящим запуском — `action()` в другой сессии
    (после проверки `preview_hash`, до сверки)."""
    real = decisions.launch_wave

    def wrapper(db, wave, plan, *, source):
        action()
        return real(db, wave, plan, source=source)

    monkeypatch.setattr(decisions, "launch_wave", wrapper)


class TestConfirmReconcilesWhatWasExecuted:
    def _scene(self, committing_db, committing_factories, titles=("Один",)):
        scene = _two_families(committing_db, committing_factories, titles=titles)
        committing_db.commit()
        return scene

    def test_a_directory_edit_between_the_hash_check_and_the_launch_is_409(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = self._scene(committing_db, committing_factories)
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)

        def edit():
            with committing_session_factory() as other:
                update_family(
                    other, family_id=scene.family.id, definition="Определение, изменённое после",
                    actor_id=scene.user.id,
                )
                other.commit()

        _launch_after(monkeypatch, edit)
        with pytest.raises(DecisionConflict) as raised:
            confirm_unit_reask(
                committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
                actor_id=scene.user.id,
            )
        committing_db.rollback()

        assert raised.value.code == "preview_changed"
        assert not _revision_waves(committing_db)
        assert not committing_db.execute(sa.select(SemanticJob)).scalars().all()

    def test_without_an_intervention_the_confirmation_passes(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = self._scene(committing_db, committing_factories)

        report = _confirm(committing_db, scene)
        committing_db.commit()

        (wave,) = _revision_waves(committing_db)
        assert report.wave_id == wave.id and wave.asked_count == 1

    def test_a_job_put_after_the_hash_check_is_attached_not_a_refusal(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = self._scene(committing_db, committing_factories)
        (context,) = scene.context_ids
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)

        def other_operation():
            with committing_session_factory() as other:
                reconcile_semantic_jobs(other, [context], cap=NO_CAP, source="operation")
                other.commit()

        _launch_after(monkeypatch, other_operation)
        report = confirm_unit_reask(
            committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )
        committing_db.commit()

        wave = _reload(committing_db, FamilyWave, report.wave_id)
        assert (wave.asked_count, wave.attached_count) == (0, 1)
        assert len(_jobs_of(committing_db, context)) == 1

    def test_a_job_put_between_the_preview_and_the_confirmation_is_409_by_the_hash(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = self._scene(committing_db, committing_factories)
        (context,) = scene.context_ids
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)
        with committing_session_factory() as other:
            reconcile_semantic_jobs(other, [context], cap=NO_CAP, source="operation")
            other.commit()

        with pytest.raises(DecisionConflict) as raised:
            confirm_unit_reask(
                committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
                actor_id=scene.user.id,
            )
        committing_db.rollback()

        assert raised.value.code == "preview_changed"
        assert not _revision_waves(committing_db)


class TestRevisionWithABusyContext:
    def test_a_held_context_is_deferred_then_the_edit_releases_it_and_only_the_auto_wave_asks(
        self, committing_session_factory, committing_db, committing_factories
    ):
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories)
        (context,) = scene.context_ids
        committing_db.commit()
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)
        holder = factory()
        try:
            acquire_family_locks(holder, [(context, None)], release_on_failure=False)

            report = confirm_unit_reask(
                committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
                actor_id=scene.user.id,
            )
            committing_db.commit()
        finally:
            holder.rollback()
            holder.close()

        (revision,) = _revision_waves(committing_db)
        assert report.wave_id == revision.id and revision.deferred_context_ids == [context]
        assert not _jobs_of(committing_db, context)

        update_family(
            committing_db, family_id=scene.family.id, definition="Определение после правки",
            actor_id=scene.user.id,
        )
        committing_db.commit()
        tick_waves(factory, settings=_settings(), now=_later())

        (revision,) = _revision_waves(committing_db)
        assert revision.released_count == 1 and revision.deferred_context_ids == []
        jobs = _jobs_of(committing_db, context)
        assert len(jobs) == 1 and jobs[0].wave_id is not None
        assert jobs[0].wave_id != revision.id
        assert _reload(committing_db, FamilyWave, jobs[0].wave_id).kind == "auto"

        report = _confirm(committing_db, scene)
        committing_db.commit()
        assert report.wave_id is not None


# ---------------------------------------------------------------------------
#  revision_units и config_stale (§3)
# ---------------------------------------------------------------------------

class TestCoverageScan:
    def test_a_unit_with_contexts_without_a_current_job_is_listed_with_their_number(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два", "Три"))
        _make_job(db_session, scene.context_ids[0], status="done")

        units, config = _coverage_scan(db_session)

        assert _asked_units(units) == [{"unit_id": scene.unit_id, "unit_code": "M2", "unanswered": 2}]
        assert config is None

    def test_after_the_revision_the_unit_is_not_listed(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))
        assert _coverage_scan(db_session)[0]

        _confirm(db_session, scene)

        assert _coverage_scan(db_session) == ([], None)

    def test_a_model_change_with_the_same_list_and_input_counts_the_context_as_config_stale(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _make_job(db_session, context, status="done", request_hash="прежний-запрос")

        _, config = _coverage_scan(db_session)

        assert config == {"stale_count": 1, "prompt_version_current": 1}

    def test_a_changed_family_list_is_not_config_stale(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        _make_job(db_session, context, status="done")
        _make_stale(db_session, scene)

        units, config = _coverage_scan(db_session)

        assert units and config is None

    def test_a_changed_input_without_a_new_job_is_not_config_stale(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _make_job(db_session, context, status="done", request_hash="прежний-запрос")
        job.input_hash = "другой-вход"
        db_session.flush()

        units, config = _coverage_scan(db_session)

        assert units and config is None

    def test_a_job_of_another_request_kind_is_not_config_stale(self, db_session, factories):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        job = _make_job(db_session, context, status="done", request_hash="прежний-запрос")
        job.prompt_version = "system:1"
        db_session.flush()

        _, config = _coverage_scan(db_session)

        assert config is None

    def test_the_status_has_revision_units_and_no_stale_units(
        self, admin_client, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два"))

        status = admin_client.get("/api/v1/semantic/status").json()

        assert "stale_units" not in status
        assert _asked_units(status["revision_units"]) == [
            {"unit_id": scene.unit_id, "unit_code": "M2", "unanswered": 2}
        ]

    def test_the_activation_route_does_not_give_reask_unit_id(self):
        from services.discovery_drafts import ActivationOutcome

        assert "reask_unit_id" not in ActivationOutcome.__dataclass_fields__


class TestTransitionToWaves:
    def test_a_stale_unit_without_edits_gets_no_wave_and_no_jobs_until_the_human_asks(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Review Focus 5 и спека охвата §10: миграция и выкатка волн не заводят волну для уже
        устаревшей единицы B; в единице A идущая суженная волна расширяется по сигналу своего
        контроля, и тот же тик остаток единицы B не трогает."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories, titles=("Один", "Два", "Три"))
        old, answered, open_ = scene.context_ids
        scene_a = _unit_scene(
            committing_db, committing_factories, titles=("Контроль", "Остаток 1", "Остаток 2"),
            unit="M3",
        )
        family_b = _active_family(
            committing_db, title="Правленая семья", unit_name="M3", actor_id=scene_a.user.id
        )
        control, *rest = scene_a.context_ids
        for context_id in scene_a.context_ids:
            _bind_source(committing_db, scene_a, context_id, scene_a.family)
        committing_db.execute(sa.delete(FamilyWave))
        _make_job(committing_db, old, status="done", request_hash="прежний-запрос")
        _published(committing_db, answered, family_id=scene.family.id)
        wave_a = _wave_row_of(committing_db, scene_a.unit_id, scope="narrow")
        _member(committing_db, wave_a, control, "control", edited_family_ids=[family_b.id])
        for context_id in rest:
            _member(
                committing_db, wave_a, context_id, "kept",
                request_hash=_rendered(committing_db, context_id).request_hash,
            )
        _record_answer(
            committing_db, wave_a, control, answered=family_b, context_family=scene_a.family
        )
        committing_db.commit()

        def suggestion_jobs(context_ids):
            return committing_db.execute(
                sa.select(sa.func.count()).select_from(SemanticJob).where(
                    SemanticJob.kind == "family_suggestion", SemanticJob.context_id.in_(context_ids)
                )
            ).scalar_one()

        jobs_before = suggestion_jobs(scene.context_ids)

        report = tick_waves(factory, settings=_settings(), now=_later())

        assert report.started == 0
        waves = committing_db.execute(sa.select(FamilyWave)).scalars().all()
        assert [w.id for w in waves] == [wave_a.id], "у единицы B волны нет"
        committing_db.refresh(wave_a)
        assert (wave_a.scope, wave_a.expansion_reason) == ("expanded", "control")
        assert wave_a.asked_count == 2 + len(rest) and wave_a.deferred_context_ids == []
        for context_id in rest:  # остаток единицы A поставлен
            assert [j.wave_id for j in _jobs_of(committing_db, context_id)] == [wave_a.id]
        assert suggestion_jobs(scene.context_ids) == jobs_before
        units = heavy_status_parts(committing_db)["revision_units"]
        assert _asked_units([u for u in units if u["unit_id"] == scene.unit_id]) == [
            {"unit_id": scene.unit_id, "unit_code": "M2", "unanswered": 2}
        ]
        preview = preview_unit_reask(committing_db, unit_id=scene.unit_id)
        assert suggestion_jobs(scene.context_ids) == jobs_before
        assert preview.context_count == 2

        confirm_unit_reask(
            committing_db, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )
        committing_db.commit()

        assert len([j for j in _jobs_of(committing_db, old) if j.status == "pending"]) == 1
        assert len([j for j in _jobs_of(committing_db, open_) if j.status == "pending"]) == 1
        assert [j.status for j in _jobs_of(committing_db, answered)] == ["done"]


# ---------------------------------------------------------------------------
#  Сквозная сцена критерия 1: волна, отмена, объективное возражение, ревизия
# ---------------------------------------------------------------------------

class TestWaveUndoObjectionRevision:
    def test_the_pin_of_an_undo_survives_waves_and_revisions(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", _THRESHOLD)
        factory = committing_session_factory
        settings = _settings()
        scene = _scene_with_a_moved_context(committing_db, committing_factories)
        db, user, ctx = committing_db, scene.user, scene.context_ids[0]
        family_a, family_b = scene.family, scene.family_b

        def answer(family_id, confidence="0.9"):
            """Отвечает на одну подсказку; прочие задания контекста (значения) не мешают."""
            db.execute(
                sa.update(SemanticJob)
                .where(SemanticJob.kind != "family_suggestion", SemanticJob.status == "pending")
                .values(status="cancelled", cancel_reason="not_applicable")
            )
            db.commit()
            client = _FakeClient(_response(_answer(family_id, confidence)))
            assert process_one(
                factory, client,
                settings=WORKER_S.model_copy(update={"SEMANTIC_AUTO_ACCEPT_THRESHOLD": _THRESHOLD}),
                clock=lambda: dt.datetime.now(dt.UTC) + dt.timedelta(hours=1),
            )

        # Расширили определение семьи A: волна спрашивает контекст, ИИ уверенно переносит в B.
        update_family(db, family_id=family_a.id, definition="Определение шире", actor_id=user.id)
        db.commit()
        tick_waves(factory, settings=settings, now=_later())
        answer(family_b.id)
        db.expire_all()
        assert db.get(CatalogContext, ctx).work_family_id == family_b.id
        (moved,) = db.execute(
            sa.select(CatalogAutoAction).where(CatalogAutoAction.kind == "family_changed")
        ).scalars().all()

        # Человек отменяет перенос в журнале: A закреплена.
        journal.undo_action(db, moved.id, user_id=user.id)
        db.commit()
        pinned = db.get(CatalogContext, ctx)
        assert (pinned.work_family_id, pinned.family_pin_action_id) == (family_a.id, moved.id)

        # Правка справочника: следующая волна контекст спрашивает (задет), ответ B - возражение.
        update_family(db, family_id=family_b.id, definition="Определение B шире", actor_id=user.id)
        db.commit()
        tick_waves(factory, settings=settings, now=_later())
        answer(family_b.id, "0.95")
        db.expire_all()
        assert db.get(CatalogContext, ctx).work_family_id == family_a.id
        change_rows = [
            row["context_id"]
            for group in list_suggestions(db, queue="change")["groups"]
            for row in group["rows"]
        ]
        assert change_rows == [ctx]

        # Ревизия не спрашивает контекст, пока ответ current.
        jobs_before = len(_jobs_of(db, ctx))
        preview = preview_unit_reask(db, unit_id=scene.unit_id)
        assert preview.context_count == 0
        confirm_unit_reask(
            db, unit_id=scene.unit_id, preview_hash=preview.preview_hash, actor_id=user.id
        )
        db.commit()
        assert len(_jobs_of(db, ctx)) == jobs_before

        # После новой правки ревизия спрашивает, но поверх закрепления не пишет.
        update_family(db, family_id=family_a.id, definition="Определение А ещё шире", actor_id=user.id)
        db.commit()
        preview = preview_unit_reask(db, unit_id=scene.unit_id)
        assert preview.context_count == 1
        confirm_unit_reask(
            db, unit_id=scene.unit_id, preview_hash=preview.preview_hash, actor_id=user.id
        )
        db.commit()
        answer(family_b.id, "0.95")
        db.expire_all()
        assert db.get(CatalogContext, ctx).work_family_id == family_a.id
        assert db.execute(
            sa.select(sa.func.count()).select_from(CatalogAutoAction).where(
                CatalogAutoAction.kind == "family_changed"
            )
        ).scalar_one() == 1


def _scene_with_a_moved_context(committing_db, committing_factories):
    scene = _two_families(committing_db, committing_factories)
    (context,) = scene.context_ids
    _bind_source(committing_db, scene, context, scene.family, source="auto_suggestion")
    committing_db.execute(sa.delete(FamilyWave))
    committing_db.commit()
    return scene


# ---------------------------------------------------------------------------
#  Запреты при автоделении (долг №81, Codex P2)
# ---------------------------------------------------------------------------

def _record(db, family_id, context_id, *, kind="family_assigned", from_family_id=None):
    action_id = record_action(
        db, kind=kind, family_id=family_id, context_id=context_id,
        payload={"to_family_id": family_id, "from_family_id": from_family_id, "suggestion_id": None},
    )
    return action_id


def _undone(db, action_id, user_id, decision):
    row = db.get(CatalogAutoAction, action_id)
    stamp_undone(row, user_id, decision)
    db.flush()


def _bans(db, context_id):
    db.expire_all()
    return {
        ban.family_id: ban
        for ban in db.execute(
            sa.select(ContextFamilyBan).where(ContextFamilyBan.context_id == context_id)
        ).scalars()
    }


def _bans_of(db, action_id):
    db.expire_all()
    return sorted(
        db.execute(
            sa.select(ContextFamilyBan.context_id).where(ContextFamilyBan.action_id == action_id)
        ).scalars()
    )


def _parts(db, scene):
    return [c for c in _all_contexts(db, scene) if c != scene.ctx]


def _banned_scene(db, factories):
    """Контекст с семьёй B (`scene.family`), запретом семьи A записью X и запретом семьи A2
    записью Y; сцена автоделения готова к записи."""
    scene = split_scene(db, factories)
    user = scene.actor
    scene.family_a = _active_family(db, title="Семья А", unit_name="M2", actor_id=user)
    scene.family_a2 = _active_family(db, title="Семья А2", unit_name="M2", actor_id=user)
    scene.x = _record(db, scene.family_a.id, scene.ctx)
    scene.y = _record(db, scene.family_a2.id, scene.ctx)
    _undone(db, scene.x, user, {"ban_family_id": scene.family_a.id})
    set_ban(db, scene.ctx, scene.family_a.id, actor_id=user, action_id=scene.x)
    set_ban(db, scene.ctx, scene.family_a2.id, actor_id=user, action_id=scene.y)
    return scene


def _write(db, scene, prepared):
    guard, plan, answers = prepared
    return auto_split_context(
        db, context_id=scene.ctx, answers=answers, plan=plan, guard=guard, settings=_split_settings()
    )


def _split_settings():
    from tests.integration.test_work_variants_worker import S

    return S


class TestSplitCopiesBans:
    def test_a_part_gets_the_ban_with_the_owner_the_author_and_an_event(self, db_session, factories):
        scene = _banned_scene(db_session, factories)
        source = _bans(db_session, scene.ctx)[scene.family_a.id]

        outcome = _write(db_session, scene, _prepared(db_session, scene))

        assert outcome.status == "split"
        (part,) = _parts(db_session, scene)
        bans = _bans(db_session, part)
        assert sorted(bans) == sorted([scene.family_a.id, scene.family_a2.id])
        assert (bans[scene.family_a.id].action_id, bans[scene.family_a2.id].action_id) == (
            scene.x, scene.y
        )
        assert bans[scene.family_a.id].created_by == source.created_by
        assert bans[scene.family_a.id].created_at == source.created_at
        events = db_session.execute(
            sa.select(SemanticEvent.payload).where(
                SemanticEvent.event_type == "context_family_ban_set",
                SemanticEvent.context_id == part,
            )
        ).scalars().all()
        assert sorted((p["family_id"], p["action_id"]) for p in events) == sorted(
            [(scene.family_a.id, scene.x), (scene.family_a2.id, scene.y)]
        )

    def test_a_confident_answer_of_the_banned_family_for_a_part_is_an_objection(
        self, db_session, factories
    ):
        scene = _banned_scene(db_session, factories)
        _write(db_session, scene, _prepared(db_session, scene))
        (part,) = _parts(db_session, scene)
        context = _context(db_session, part)

        verdict = disposition(
            family_id=scene.family_a.id, confidence=Decimal("0.99"), context=context,
            threshold=Decimal("0.85"), family_fits=True,
            banned=scene.family_a.id in banned_families(db_session, [part]).get(part, {}),
            human_pending=False,
        )

        assert verdict == "objection"
        assert context.work_family_id == scene.family.id

    def test_a_nested_split_of_a_part_copies_the_bans_with_the_same_owner(
        self, db_session, factories
    ):
        scene = _banned_scene(db_session, factories)
        source = scene.ctx
        _write(db_session, scene, _prepared(db_session, scene))
        (part,) = _parts(db_session, scene)
        grandchild = _new_context_like(db_session, factories, scene)

        _inherit_family(db_session, part, grandchild)

        bans = _bans(db_session, grandchild)
        assert (bans[scene.family_a.id].action_id, bans[scene.family_a2.id].action_id) == (
            scene.x, scene.y
        )
        assert source != part

    def test_the_copy_of_a_context_without_a_family_is_checked_through_inherit_family(
        self, db_session, factories
    ):
        from tests.integration.test_work_variants_material import _chain_context

        scene = _banned_scene(db_session, factories)
        source, _ = _chain_context(db_session, factories, title="Без семьи", path_specs=[((), 1)])
        target, _ = _chain_context(db_session, factories, title="Часть", path_specs=[((), 1)])
        action = _record(db_session, scene.family_a.id, source)
        set_ban(db_session, source, scene.family_a.id, actor_id=scene.actor, action_id=action)
        assert _context(db_session, source).work_family_id is None

        _inherit_family(db_session, source, target)

        assert _context(db_session, target).work_family_id is None
        bans = _bans(db_session, target)
        assert list(bans) == [scene.family_a.id] and bans[scene.family_a.id].action_id == action

    def test_the_return_of_the_automatic_removes_the_copies_but_not_a_ban_taken_over_by_another_record(
        self, db_session, factories
    ):
        scene = _banned_scene(db_session, factories)
        _write(db_session, scene, _prepared(db_session, scene))
        (part,) = _parts(db_session, scene)
        other = _record(db_session, scene.family_a.id, part)
        set_ban(db_session, part, scene.family_a.id, actor_id=scene.actor, action_id=other)
        assert _bans_of(db_session, scene.x) == [scene.ctx]

        journal.restore_auto(db_session, scene.x, user_id=scene.actor)

        assert _bans_of(db_session, scene.x) == []
        assert _bans(db_session, part)[scene.family_a.id].action_id == other
        assert _bans(db_session, part)[scene.family_a2.id].action_id == scene.y
        assert _bans(db_session, scene.ctx)[scene.family_a2.id].action_id == scene.y
        assert scene.family_a.id not in _bans(db_session, scene.ctx)

    def test_remove_bans_of_action_counts_and_writes_an_event_per_ban(self, db_session, factories):
        scene = _banned_scene(db_session, factories)
        _write(db_session, scene, _prepared(db_session, scene))

        removed = remove_bans_of_action(db_session, scene.x, actor_id=scene.actor)

        assert removed == 2
        events = db_session.execute(
            sa.select(sa.func.count()).select_from(SemanticEvent).where(
                SemanticEvent.event_type == "context_family_ban_removed"
            )
        ).scalar_one()
        assert events == 2


def _new_context_like(db, factories, scene):
    return _second_context(db, factories, scene.world)


# ---------------------------------------------------------------------------
#  Деление и снятие запретов сериализуются (Codex, повторное и третье ревью)
# ---------------------------------------------------------------------------

def _settled(thread, factory, *, timeout: float = _T) -> str:
    """Поток дошёл до конца или встал на замок (опросом, а не сном)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not thread.thread.is_alive():
            return "done"
        if thread.pid is not None and _backend_waits_for_a_lock(factory, thread.pid, timeout=0.3):
            return "waiting"
    return "timeout"


def _matches_ban_read(statement: str) -> bool:
    flat = " ".join(statement.split())
    return (
        "SELECT context_family_bans.context_id FROM context_family_bans WHERE" in flat
        and "action_id" in flat
    )


def _matches_second_ban_read():
    """Барьер на перечитывании набора запретов: к нему возврат уже держит контекст записи."""
    seen = []

    def match(statement: str) -> bool:
        if not _matches_ban_read(statement):
            return False
        seen.append(statement)
        return len(seen) == 2

    return match


def _matches_journal_row_lock(statement: str) -> bool:
    flat = " ".join(statement.split()).rstrip()
    return "FROM catalog_auto_actions" in flat and (
        flat.endswith("FOR UPDATE") or flat.endswith("FOR NO KEY UPDATE")
    )


def _no_deadlock(*threads) -> None:
    for thread in threads:
        assert thread.error is None, repr(thread.error)
        assert "DeadlockDetected" not in repr(thread.error)


def _split_body(scene, prepared):
    guard, plan, answers = prepared

    def body(db):
        return auto_split_context(
            db, context_id=scene.ctx, answers=answers, plan=plan, guard=guard,
            settings=_split_settings(),
        )

    return body


def _restore_body(action_id, user_id):
    def body(db):
        return journal.restore_auto(db, action_id, user_id=user_id)

    return body


class TestSplitAgainstTheReturnOfTheAutomatic:
    def test_the_return_read_the_set_then_the_split_committed_a_new_part_and_it_has_no_copy_of_x(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Снятие X прочитало набор, деление контекста с запретами X и Y коммитит часть, снятие
        перечитывает набор под замками и снимает копию X у новой части; запрет Y остаётся."""
        factory = committing_session_factory
        scene = _banned_scene(committing_db, committing_factories)
        from tests.integration.test_work_variants_material import _chain_context

        # Контекст записи без семьи: возврат не берёт замка семьи, который делению нужен
        # исключительно (`FOR UPDATE`).
        record_context, _ = _chain_context(
            committing_db, committing_factories, title="Контекст записи", path_specs=[((), 1)]
        )
        owner_x = _record(committing_db, scene.family_a.id, record_context)
        _undone(committing_db, owner_x, scene.actor, {"ban_family_id": scene.family_a.id})
        set_ban(
            committing_db, record_context, scene.family_a.id, actor_id=scene.actor, action_id=owner_x
        )
        set_ban(committing_db, scene.ctx, scene.family_a.id, actor_id=scene.actor, action_id=owner_x)
        prepared = _prepared(committing_db, scene)
        committing_db.commit()

        restore = _Thread(
            factory, _restore_body(owner_x, scene.actor), gate_match=_matches_ban_read
        ).start()
        assert restore.gate.reached.wait(_T), "снятие не прочитало набор"
        split = _Thread(factory, _split_body(scene, prepared)).start()
        state = _settled(split, factory)
        restore.gate.release.set()
        restore.join()
        split.join()

        assert state == "done"
        _no_deadlock(restore, split)
        assert split.result.status == "split"
        (part,) = _parts(committing_db, scene)
        assert _bans_of(committing_db, owner_x) == []
        assert scene.family_a.id not in _bans(committing_db, part)
        assert _bans(committing_db, part)[scene.family_a2.id].action_id == scene.y
        assert _bans(committing_db, scene.ctx)[scene.family_a2.id].action_id == scene.y

    def test_the_split_waits_for_the_context_held_by_the_return_and_copies_no_ban_x(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Деление ждёт замка исходного контекста, который держит снятие X; после коммита снятия
        деление видит запрет X уже снятым и копирует только запрет Y."""
        factory = committing_session_factory
        scene = _banned_scene(committing_db, committing_factories)
        prepared = _prepared(committing_db, scene)
        committing_db.commit()

        restore = _Thread(
            factory, _restore_body(scene.x, scene.actor), gate_match=_matches_second_ban_read()
        ).start()
        assert restore.gate.reached.wait(_T), "снятие не перечитало набор под замками"
        split = _Thread(factory, _split_body(scene, prepared)).start()
        waited = _backend_waits_for_a_lock(factory, split.pid)
        restore.gate.release.set()
        restore.join()
        split.join()

        assert waited, "деление не встало на замок контекста"
        _no_deadlock(restore, split)
        assert split.result.status == "split"
        (part,) = _parts(committing_db, scene)
        assert _bans_of(committing_db, scene.x) == []
        assert sorted(_bans(committing_db, part)) == [scene.family_a2.id]
        assert _bans(committing_db, part)[scene.family_a2.id].action_id == scene.y

    def test_the_return_holds_the_record_and_waits_for_the_context_while_the_split_copies_the_pin(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Запись `family_changed` X уже отменена (отмена закрепила контекст с
        `family_pin_action_id = X`); `restore_auto(X)` держит запись и ждёт контекст, деление
        копирует части закрепление с тем же `family_pin_action_id`; обе завершаются."""
        factory = committing_session_factory
        scene = split_scene(committing_db, committing_factories)
        user = scene.actor
        action = _record(
            committing_db, scene.family.id, scene.ctx, kind="family_changed",
            from_family_id=scene.family.id,
        )
        _undone(committing_db, action, user, {"pinned_family_id": scene.family.id})
        set_pin(committing_db, _context(committing_db, scene.ctx), reason="undo", actor_id=user,
                action_id=action)
        prepared = _prepared(committing_db, scene)
        committing_db.commit()

        restore = _Thread(
            factory, _restore_body(action, user), gate_match=_matches_journal_row_lock
        ).start()
        assert restore.gate.reached.wait(_T), "возврат не взял запись"
        split = _Thread(factory, _split_body(scene, prepared)).start()
        state = _settled(split, factory)
        restore.gate.release.set()
        restore.join()
        split.join()

        assert state in ("done", "waiting")
        _no_deadlock(restore, split)
        assert split.result.status == "split"
        (part,) = _parts(committing_db, scene)
        copied = _context(committing_db, part)
        assert copied.family_pin_action_id == action and copied.family_pinned_at is not None
        assert _context(committing_db, scene.ctx).family_pinned_at is None

