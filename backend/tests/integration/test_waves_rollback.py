"""Откат волны (спека `2026-12-04-reask-only-touched-design.md` §6.7, §7.2; план 2, задача 4):
допустимость, предпросмотр и хэш набора, отмена записей волны закреплением или запретом, цепочки
волн, запертость, гонка отката с «Повторить» (Review Focus 4). Данные вымышлены.
"""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

from config import settings as app_settings
from crud import ai_journal as journal
from crud.common import DomainError
from models import CatalogAutoAction, CatalogContext, ContextFamilyBan, FamilySuggestion, SemanticJob
from services.family_waves import rollback_preview, rollback_wave, wave_summary
from services.semantic_decisions import retry_job
from services.semantic_reconcile import revive_answered_suggestion_job
from services.semantic_worker import process_one
from services.work_families import merge_families
from tests.integration.test_reask_journal import _actions
from tests.integration.test_semantic_queue_decisions import _published
from tests.integration.test_semantic_queue_worker import S, _answer, _FakeClient, _response
from tests.integration.test_waves_launch import _job_in
from tests.integration.test_waves_mark import _backend_waits_for_a_lock
from tests.integration.test_waves_race import _T, _Thread
from tests.integration.test_waves_summary import (
    BASE,
    answer_in,
    apply_rule,
    make_wave,
)
from tests.integration.test_waves_tick import _journal, _now
from tests.integration.test_work_variants_family_change import (
    _apply_pending,
    _bind_source,
    _ctx,
    _current_schema,
    _two_families,
    _unpublish,
    _with_variant,
)

pytestmark = pytest.mark.integration

_THRESHOLD = Decimal("0.85")


@pytest.fixture(autouse=True)
def _threshold(monkeypatch):
    monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", _THRESHOLD)
    from services.status_cache import status_cache

    status_cache.invalidate()


def _scene(db, factories, titles=("Пол 1",)):
    scene = _two_families(db, factories, titles=titles)
    scene.cid = scene.context_ids[0]
    scene.context_id = scene.cid
    return scene


def _refused(call, *args, **kwargs) -> DomainError:
    with pytest.raises(DomainError) as refusal:
        call(*args, **kwargs)
    return refusal.value


def _rollback(db, scene, wave):
    preview = rollback_preview(db, wave.id)
    return preview, rollback_wave(
        db, wave.id, preview_hash=preview["preview_hash"], actor_id=scene.user.id
    )


def _free_hash(db, suggestion) -> None:
    """Задание ответа уступает отпечаток: рядом ставится задание текущего отпечатка."""
    db.execute(
        sa.update(SemanticJob).where(SemanticJob.id == suggestion.job_id).values(
            request_hash=f"older-{suggestion.id}"
        )
    )
    db.flush()


def _bans(db, context_id):
    db.expire_all()
    return list(
        db.execute(
            sa.select(ContextFamilyBan).where(ContextFamilyBan.context_id == context_id)
        ).scalars()
    )


def _two_wave_chain(db, scene, *, variant=False):
    """Волна 1: A -> B, волна 2: B -> C (оба правилом, обе `done`). С вариантом - через
    ожидание и переключение значений."""
    first = make_wave(db, scene.unit_id)
    second = make_wave(db, scene.unit_id)
    if variant:
        _with_variant(db, scene, scene.cid, scene.family)
    else:
        _bind_source(db, scene, scene.cid, scene.family)
    earlier = answer_in(db, scene.cid, scene.family_b.id, first)
    apply_rule(db, earlier)
    if variant:
        scene.schema_b = _current_schema(db, scene.family_b)
        _apply_pending(db, scene)
    _unpublish(db, earlier)
    apply_rule(db, answer_in(db, scene.cid, scene.family_c.id, second))
    if variant:
        scene.schema_b = _current_schema(db, scene.family_c)
        _apply_pending(db, scene)
    return first, second


# ---------------------------------------------------------------------------
#  Отмена записей волны
# ---------------------------------------------------------------------------

class TestUndoingTheWave:
    def test_an_assignment_from_nothing_is_undone_by_a_ban_on_the_family(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))
        [record] = _actions(db_session)

        preview, result = _rollback(db_session, scene, wave)

        assert {k: preview[k] for k in preview if k != "preview_hash"} == {
            "undone": 1, "locked_human": 0, "locked_later_ai": 0, "locked_state_changed": 0,
        }
        assert result == {
            "undone": 1, "locked_human": 0, "locked_later_ai": 0, "locked_state_changed": 0,
        }
        assert _ctx(db_session, scene.cid).work_family_id is None
        [ban] = _bans(db_session, scene.cid)
        assert (ban.family_id, ban.action_id) == (scene.family_b.id, record.id)
        assert db_session.get(CatalogAutoAction, record.id).undone_at is not None

    def test_a_change_is_undone_by_pinning_the_previous_family(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        _bind_source(db_session, scene, scene.cid, scene.family)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))
        assert _ctx(db_session, scene.cid).work_family_id == scene.family_b.id

        _, result = _rollback(db_session, scene, wave)

        context = _ctx(db_session, scene.cid)
        assert result["undone"] == 1
        assert context.work_family_id == scene.family.id
        assert context.family_pinned_at is not None and context.family_pin_reason == "undo"

    def test_records_of_other_waves_and_of_no_wave_are_not_touched(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2", "Пол 3"))
        first, second, third = scene.context_ids
        wave = make_wave(db_session, scene.unit_id)
        other = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, first, scene.family_b.id, wave))
        apply_rule(db_session, answer_in(db_session, second, scene.family_b.id, other))
        apply_rule(db_session, _published(db_session, third, family_id=scene.family_b.id))

        _, result = _rollback(db_session, scene, wave)

        assert result["undone"] == 1
        assert _ctx(db_session, first).work_family_id is None
        assert _ctx(db_session, second).work_family_id == scene.family_b.id
        assert _ctx(db_session, third).work_family_id == scene.family_b.id

    def test_an_already_undone_record_is_not_in_the_set(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))
        [record] = _actions(db_session)
        journal.undo_action(db_session, record.id, user_id=scene.user.id)

        preview = rollback_preview(db_session, wave.id)

        assert preview["undone"] == 0 and preview["locked_human"] == 0

    def test_chained_waves_roll_back_one_step_at_a_time(self, db_session, factories):
        """Критерии 10 и 20: откат волны 1 - `later_ai`, C на месте; откат волны 2 возвращает B
        закреплением `undo`; затем откат волны 1 - `human`, B на месте."""
        scene = _scene(db_session, factories)
        first, second = _two_wave_chain(db_session, scene)
        assert _ctx(db_session, scene.cid).work_family_id == scene.family_c.id

        preview, result = _rollback(db_session, scene, first)
        assert (preview["undone"], preview["locked_later_ai"]) == (0, 1)
        assert (result["undone"], result["locked_later_ai"]) == (0, 1)
        assert _ctx(db_session, scene.cid).work_family_id == scene.family_c.id

        _, result = _rollback(db_session, scene, second)
        assert result["undone"] == 1
        context = _ctx(db_session, scene.cid)
        assert context.work_family_id == scene.family_b.id
        assert context.family_pinned_at is not None and context.family_pin_reason == "undo"

        preview, result = _rollback(db_session, scene, first)
        assert (preview["undone"], preview["locked_human"]) == (0, 1)
        assert (result["undone"], result["locked_human"]) == (0, 1)
        assert _ctx(db_session, scene.cid).work_family_id == scene.family_b.id

    def test_with_a_variant_returning_the_family_waits_for_a_human_and_locks_the_earlier_wave(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        first, second = _two_wave_chain(db_session, scene, variant=True)
        assert _ctx(db_session, scene.cid).work_family_id == scene.family_c.id

        _, result = _rollback(db_session, scene, second)

        context = _ctx(db_session, scene.cid)
        assert result["undone"] == 1
        assert context.work_family_id == scene.family_c.id  # возврат B - ожидание человека
        assert (context.pending_family_id, context.pending_family_source) == (
            scene.family_b.id, "manual",
        )
        preview = rollback_preview(db_session, first.id)
        assert (preview["undone"], preview["locked_human"]) == (0, 1)

    def test_a_merge_that_absorbed_the_family_locks_by_state_in_preview_execution_and_answer(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        _bind_source(db_session, scene, scene.cid, scene.family)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))
        merge_families(
            db_session, source_family_id=scene.family_b.id, target_family_id=scene.family_c.id,
            actor_id=scene.user.id,
        )

        preview, result = _rollback(db_session, scene, wave)

        assert (preview["undone"], preview["locked_state_changed"]) == (0, 1)
        assert (result["undone"], result["locked_state_changed"]) == (0, 1)
        assert _ctx(db_session, scene.cid).work_family_id == scene.family_c.id


# ---------------------------------------------------------------------------
#  Допустимость
# ---------------------------------------------------------------------------

class TestAdmissibility:
    def test_a_wave_that_is_not_done_is_busy_not_done(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id, status="running")

        busy = _refused(rollback_preview, db_session, wave.id)

        assert (busy.status_code, busy.code) == (409, "wave_rollback_busy")
        assert busy.context == {"reason": "not_done", "count": 0}

    def test_a_running_job_of_the_wave_is_busy_running(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        job = _job_in(db_session, scene.cid, "running")
        job.wave_id, job.wave_generation = wave.id, 0
        db_session.flush()

        busy = _refused(rollback_preview, db_session, wave.id)
        confirm = _refused(rollback_wave, db_session, wave.id, preview_hash="x", actor_id=1)

        assert busy.context == confirm.context == {"reason": "running", "count": 1}

    def test_a_held_job_blocks_and_declining_it_opens_the_rollback(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        answer = answer_in(db_session, scene.cid, scene.family_b.id, wave)
        apply_rule(db_session, answer)
        _free_hash(db_session, answer)
        held = _job_in(db_session, scene.cid, "privacy_hold")
        held.wave_id, held.wave_generation = wave.id, 0
        db_session.flush()

        busy = _refused(rollback_preview, db_session, wave.id)

        assert busy.context == {"reason": "held", "count": 1}
        assert (busy.status_code, busy.code) == (409, "wave_rollback_busy")

        held.status, held.cancel_reason = "cancelled", "privacy_declined"
        db_session.flush()
        _, result = _rollback(db_session, scene, wave)

        assert result["undone"] == 1
        assert _reload_status(db_session, held.id) == "cancelled"

    def test_an_unapplied_answer_of_the_wave_is_busy_unapplied(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        answer_in(db_session, scene.cid, scene.family_b.id, wave)

        busy = _refused(rollback_preview, db_session, wave.id)

        assert busy.context == {"reason": "unapplied", "count": 1}

    def test_an_unknown_wave_is_404(self, db_session):
        assert _refused(rollback_preview, db_session, 999_999).code == "wave_not_found"
        assert _refused(
            rollback_wave, db_session, 999_999, preview_hash="x", actor_id=1
        ).code == "wave_not_found"

    def test_a_job_that_went_to_a_new_generation_does_not_hold_the_rollback(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        answer = answer_in(db_session, scene.cid, scene.family_b.id, wave)
        apply_rule(db_session, answer)
        _free_hash(db_session, answer)
        job = _job_in(db_session, scene.cid, "error", last_error_class="x")
        job.wave_id, job.wave_generation = wave.id, 0
        db_session.flush()
        before = rollback_preview(db_session, wave.id)
        retry_job(db_session, job_id=job.id, actor_id=scene.user.id)

        after = rollback_preview(db_session, wave.id)

        assert before["preview_hash"] == after["preview_hash"]
        assert after["undone"] == 1


def _reload_status(db, job_id):
    db.expire_all()
    return db.get(SemanticJob, job_id).status


# ---------------------------------------------------------------------------
#  Хэш набора
# ---------------------------------------------------------------------------

class TestPreviewHash:
    def test_the_hash_is_stable_and_confirm_accepts_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))

        first = rollback_preview(db_session, wave.id)
        second = rollback_preview(db_session, wave.id)

        assert first["preview_hash"] == second["preview_hash"]
        assert len(first["preview_hash"]) == 64

    def test_a_changed_set_with_the_same_numbers_is_preview_changed(self, db_session, factories):
        """Предпросмотр, затем одна запись заперлась, другая отпёрлась при тех же числах:
        подтверждение - 409 `preview_changed`."""
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        wave = make_wave(db_session, scene.unit_id)
        for cid in (first, second):
            apply_rule(db_session, answer_in(db_session, cid, scene.family_b.id, wave))
        # Вторая запись заперта по состоянию: семью сменили в обход операций.
        db_session.execute(
            sa.update(CatalogContext).where(CatalogContext.id == second).values(
                work_family_id=scene.family_c.id
            )
        )
        db_session.flush()
        preview = rollback_preview(db_session, wave.id)
        assert (preview["undone"], preview["locked_state_changed"]) == (1, 1)

        # Теперь наоборот: первая заперлась, вторая отпёрлась. Числа те же.
        db_session.execute(
            sa.update(CatalogContext).where(CatalogContext.id == first).values(
                work_family_id=scene.family_c.id
            )
        )
        db_session.execute(
            sa.update(CatalogContext).where(CatalogContext.id == second).values(
                work_family_id=scene.family_b.id
            )
        )
        db_session.flush()
        changed = rollback_preview(db_session, wave.id)
        assert (changed["undone"], changed["locked_state_changed"]) == (1, 1)

        refused = _refused(
            rollback_wave, db_session, wave.id, preview_hash=preview["preview_hash"],
            actor_id=scene.user.id,
        )

        assert (refused.status_code, refused.code) == (409, "preview_changed")
        assert changed["preview_hash"] != preview["preview_hash"]
        assert _ctx(db_session, second).work_family_id == scene.family_b.id  # ничего не отменено


# ---------------------------------------------------------------------------
#  Атомарность: сбой одной отмены откатывает весь откат (§6.7, «в одной транзакции»)
# ---------------------------------------------------------------------------

class TestAtomicity:
    def test_a_failing_undo_of_one_record_leaves_every_record_of_the_wave_in_place(
        self, committing_db, committing_factories, monkeypatch
    ):
        """Две записи волны; отмена старшей (она идёт первой) прошла, отмена младшей упала не
        запертостью, а иным отказом. Откат не глотает сбой: исключение летит вызывающему, его
        откат транзакции возвращает и первую запись. Ревью задачи 4."""
        db = committing_db
        scene = _two_families(db, committing_factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        wave = make_wave(db, scene.unit_id)
        for cid in (first, second):
            apply_rule(db, answer_in(db, cid, scene.family_b.id, wave))
        db.commit()
        older, newer = (record.id for record in _actions(db))
        preview = rollback_preview(db, wave.id)
        assert preview["undone"] == 2
        original = journal._undo_family
        seen: list[int] = []

        def failing_on_the_older(session, row, actor_id):
            seen.append(row.id)
            if row.id == older:
                raise DomainError(409, "сбой отмены", code="unexpected_failure")
            return original(session, row, actor_id)

        monkeypatch.setattr(journal, "_undo_family", failing_on_the_older)

        refused = _refused(
            rollback_wave, db, wave.id, preview_hash=preview["preview_hash"],
            actor_id=scene.user.id,
        )
        db.rollback()

        assert refused.code == "unexpected_failure"
        assert seen == [newer, older], "отмена старшей записи прошла до сбоя младшей"
        assert [record.undone_at for record in _actions(db)] == [None, None]
        assert _ctx(db, first).work_family_id == _ctx(db, second).work_family_id == (
            scene.family_b.id
        )
        assert _bans(db, first) == [] and _bans(db, second) == []


# ---------------------------------------------------------------------------
#  Маршруты
# ---------------------------------------------------------------------------

class TestRoutes:
    def test_preview_then_rollback_over_http(self, admin_client, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, scene.cid, scene.family_b.id, wave))

        preview = admin_client.post(f"{BASE}/waves/{wave.id}/rollback/preview")
        assert preview.status_code == 200
        assert preview.json()["undone"] == 1
        done = admin_client.post(
            f"{BASE}/waves/{wave.id}/rollback",
            json={"preview_hash": preview.json()["preview_hash"]},
        )

        assert done.status_code == 200
        assert done.json() == {
            "undone": 1, "locked_human": 0, "locked_later_ai": 0, "locked_state_changed": 0,
        }
        assert _ctx(db_session, scene.cid).work_family_id is None

    def test_a_stale_hash_and_a_busy_wave_are_409_with_codes(
        self, admin_client, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        wave = make_wave(db_session, scene.unit_id)
        apply_rule(db_session, answer_in(db_session, first, scene.family_b.id, wave))
        busy_wave = make_wave(db_session, scene.unit_id, status="running")

        # Отказ изменяющего маршрута откатывает транзакцию теста: он идёт последним.
        busy = admin_client.post(f"{BASE}/waves/{busy_wave.id}/rollback/preview")
        missing = admin_client.post(f"{BASE}/waves/999999/rollback/preview")
        stale = admin_client.post(f"{BASE}/waves/{wave.id}/rollback", json={"preview_hash": "0" * 64})

        assert stale.status_code == 409 and stale.json()["detail"]["code"] == "preview_changed"
        assert busy.status_code == 409
        assert busy.json()["detail"]["code"] == "wave_rollback_busy"
        assert busy.json()["detail"]["reason"] == "not_done"
        assert busy.json()["detail"]["count"] == 0
        assert missing.status_code == 404 and missing.json()["detail"]["code"] == "wave_not_found"

    def test_the_routes_require_admin(self, member_client, db_session, factories):
        scene = _scene(db_session, factories)
        wave = make_wave(db_session, scene.unit_id)

        for path, body in (
            (f"{BASE}/waves/{wave.id}/rollback/preview", None),
            (f"{BASE}/waves/{wave.id}/rollback", {"preview_hash": "x"}),
        ):
            assert member_client.post(path, json=body).status_code == 403


# ---------------------------------------------------------------------------
#  Ответы после отката: правило поколения (критерий 28, Review Focus 4)
# ---------------------------------------------------------------------------

_SETTINGS = S.model_copy(update={"SEMANTIC_AUTO_ACCEPT_THRESHOLD": _THRESHOLD})


def _process(factory, family_id):
    client = _FakeClient(_response(_answer(family_id)))
    assert process_one(
        factory, client, settings=_SETTINGS, clock=lambda: _now() + dt.timedelta(hours=1)
    ) is True


def _locks_wave_jobs(statement: str) -> bool:
    return "FROM semantic_jobs" in statement and "FOR NO KEY UPDATE" in statement


def _rollback_scene(db, factories):
    """Волна `done` с записью `∅ -> B` по контексту и заданием в `error` - тоже по контексту:
    «Повторить» поднимет его в новое поколение, вне волны."""
    scene = _two_families(db, factories)
    cid = scene.context_ids[0]
    wave = make_wave(db, scene.unit_id)
    apply_rule(db, answer_in(db, cid, scene.family_b.id, wave))
    db.execute(  # старое задание ответа уступает отпечаток заданию в `error`
        sa.update(SemanticJob).where(SemanticJob.context_id == cid).values(request_hash="older-x")
    )
    job = _job_in(db, cid, "error", last_error_class="x")
    job.wave_id, job.wave_generation = wave.id, 0
    db.commit()
    scene.wave_id, scene.cid, scene.job_id = wave.id, cid, job.id
    return scene


def _assert_new_generation_answer_is_outside_the_wave(db, scene):
    records = _journal(db, scene.cid)
    assert len(records) == 2
    rolled, later = records
    assert rolled.undone_at is not None
    assert later.payload["wave_id"] is None, "ответ нового поколения - вне волны"
    assert later.payload["to_family_id"] == scene.family_c.id
    [ban] = _bans(db, scene.cid)
    assert (ban.family_id, ban.action_id) == (scene.family_b.id, rolled.id)
    assert _ctx(db, scene.cid).work_family_id == scene.family_c.id
    summary = wave_summary(db, scene.wave_id)
    assert summary["counts"]["assigned"] == 0 and summary["counts"]["checked"] == 1
    assert rollback_preview(db, scene.wave_id)["undone"] == 0


class TestAnswersAfterTheRollback:
    def test_retry_job_after_the_rollback_gives_an_answer_outside_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _rollback_scene(committing_db, committing_factories)
        preview = rollback_preview(committing_db, scene.wave_id)
        rollback_wave(
            committing_db, scene.wave_id, preview_hash=preview["preview_hash"],
            actor_id=scene.user.id,
        )
        committing_db.commit()

        retry_job(committing_db, job_id=scene.job_id, actor_id=scene.user.id)
        committing_db.commit()
        _process(committing_session_factory, scene.family_c.id)

        _assert_new_generation_answer_is_outside_the_wave(committing_db, scene)

    def test_retry_job_committed_before_the_rollback_is_not_held_by_it(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Обратный порядок: «Повторить» закоммичено раньше - откат задание не держит и отменяет
        записи."""
        scene = _rollback_scene(committing_db, committing_factories)
        retry_job(committing_db, job_id=scene.job_id, actor_id=scene.user.id)
        committing_db.commit()

        preview = rollback_preview(committing_db, scene.wave_id)
        result = rollback_wave(
            committing_db, scene.wave_id, preview_hash=preview["preview_hash"],
            actor_id=scene.user.id,
        )
        committing_db.commit()
        assert result["undone"] == 1
        _process(committing_session_factory, scene.family_c.id)

        _assert_new_generation_answer_is_outside_the_wave(committing_db, scene)

    def test_retry_job_racing_the_confirmed_rollback_gives_an_answer_outside_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Review Focus 4: подтверждение отката взяло замки и остановлено; `retry_job` задания в
        `error` идёт параллельно (ждёт замка строки или проходит - исход один); откат коммитится."""
        scene = _rollback_scene(committing_db, committing_factories)
        preview = rollback_preview(committing_db, scene.wave_id)
        committing_db.rollback()
        factory = committing_session_factory

        def confirm(db):
            return rollback_wave(
                db, scene.wave_id, preview_hash=preview["preview_hash"], actor_id=scene.user.id
            )

        rolling = _Thread(factory, confirm, gate_match=_locks_wave_jobs).start()
        assert rolling.gate.reached.wait(_T), "откат не дошёл до замка заданий"
        retrying = _Thread(
            factory, lambda db: retry_job(db, job_id=scene.job_id, actor_id=scene.user.id)
        ).start()
        _backend_waits_for_a_lock(factory, retrying.pid, timeout=2.0)  # ждёт или нет - не важно
        rolling.gate.release.set()
        rolling.join()
        retrying.join()
        assert rolling.error is None and retrying.error is None, (rolling.error, retrying.error)
        assert rolling.result["undone"] == 1
        _process(factory, scene.family_c.id)

        _assert_new_generation_answer_is_outside_the_wave(committing_db, scene)

    def test_a_revived_answered_job_after_the_rollback_gives_an_answer_outside_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _two_families(committing_db, committing_factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        wave = make_wave(committing_db, scene.unit_id)
        apply_rule(committing_db, answer_in(committing_db, first, scene.family_b.id, wave))
        decided = answer_in(
            committing_db, second, scene.family_b.id, wave, decision="accepted",
            decided_by=scene.user.id,
        )
        job = committing_db.get(SemanticJob, decided.job_id)
        job.wave_id, job.wave_generation = wave.id, job.retry_generation
        committing_db.commit()
        preview = rollback_preview(committing_db, wave.id)
        rollback_wave(
            committing_db, wave.id, preview_hash=preview["preview_hash"], actor_id=scene.user.id
        )
        committing_db.commit()

        assert revive_answered_suggestion_job(committing_db, second) == 1
        committing_db.commit()
        _process(committing_session_factory, scene.family_c.id)

        [record] = _journal(committing_db, second)
        assert record.payload["wave_id"] is None
        assert _ctx(committing_db, second).work_family_id == scene.family_c.id
        suggestions = committing_db.execute(
            sa.select(FamilySuggestion).where(FamilySuggestion.context_id == second)
        ).scalars().all()
        assert len(suggestions) == 2
        assert wave_summary(committing_db, wave.id)["counts"]["assigned"] == 0
