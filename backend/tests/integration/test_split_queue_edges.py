"""Края очереди автоделения (спека разбиения по разделам §6, §8; критерии 14; Review Focus 2).

Захват: задание `auto_split` с несовпавшим ключом (поставлено до выкатки: ключ — прежний отпечаток,
предмет — часть) снимается `input_changed`, и в той же транзакции корню ставится задание нынешнего
ключа; у задания «Поправить» (есть `split_level`) новое задание ставится на тот же контекст с тем же
уровнем. «Отправить»: удержанное автоделение с несовпавшим ключом -> `cancelled / stale_hold`, новое
задание нынешнего ключа и `DecisionConflict(job_changed, keep=True)`; удержания других видов — прежний
отказ. Сцены строятся настоящим путём (`test_split_lineage._corpus_scene`); задание «старого вида»
получается подменой предмета и ключа готового задания литералами.
"""
from __future__ import annotations

import datetime as dt

import pytest
import sqlalchemy as sa

import services.semantic_worker as worker
from models import PositionItem, SemanticCancelReason, SemanticJob
from services.auto_split import close_auto_split_job, enqueue_auto_split, prepare_auto_split
from services.semantic_decisions import DecisionConflict, release_privacy_hold
from services.work_variants import JobGuard
from tests.integration.test_simplify_auto_split import (
    _context,
    _members,
    _only_auto_split,
    _rename_chapter,
    _scene,
)
from tests.integration.test_split_lineage import _corpus_scene, _hint
from tests.integration.test_work_variants_schema_life import _claim, _jobs
from tests.integration.test_work_variants_worker import NOW, S

pytestmark = pytest.mark.integration

BASE = "/api/v1/semantic"

#: Захват «в прошлом»: ждущее задание старого вида с давним сроком берётся, а поставленное им
#: новое (срок — настоящее «сейчас» базы) ещё не созрело, и состояние после первого захвата видно.
EARLY = dt.datetime(2000, 6, 1, tzinfo=dt.UTC)
_LONG_AGO = dt.datetime(2000, 1, 1, tzinfo=dt.UTC)

#: Ключ, которого нынешний рендер не даёт ни у одного задания (как отпечаток до выкатки).
_LEGACY = "0" * 64
_SHOWN = [{"text": "условный текст", "kind": "contractor", "where": "context"}]


# ---------------------------------------------------------------------------
#  Сцены
# ---------------------------------------------------------------------------

def _pending(db, **where) -> list[SemanticJob]:
    return [job for job in _jobs(db, "auto_split", **where) if job.status == "pending"]


def _legacy_job(db, scene, *, subject=None, level=None, on=None) -> SemanticJob:
    """Ждущее задание поделённой родословной в виде до выкатки: предмет — часть (или контекст
    уровня), ключ — прежний отпечаток. Поставлено настоящим `enqueue_auto_split`, затем
    подменены предмет и ключ. `on` — контекст, которому ставится задание (по умолчанию корень;
    с уровнем им может быть часть: контекст «Поправить» не обязан быть корнем родословной)."""
    _hint(db, scene.part)
    _hint(db, scene.ctx)
    job_id = enqueue_auto_split(
        db, context_id=scene.ctx if on is None else on, settings=S, level=level
    )
    assert job_id is not None
    job = db.get(SemanticJob, job_id)
    job.request_hash = _LEGACY
    job.next_attempt_at = _LONG_AGO
    if subject is not None:
        job.context_id = subject
    db.flush()
    return job


def _hold(db, job: SemanticJob, matches=None) -> SemanticJob:
    job.status = "privacy_hold"
    job.privacy_matches = matches if matches is not None else _SHOWN
    db.flush()
    return job


def _current_key(db, context_id, level=None) -> str:
    prepared = prepare_auto_split(db, context_id, level=level, settings=S)
    assert prepared is not None
    return prepared.rendered.request_hash


def _rename_chapter_of(db, context_id, heading) -> None:
    """У одного члена контекста `context_id` под разделом `heading` меняется цепочка разделов."""
    position_id = _members(db, context_id)[heading][0]
    chapter_id = db.get(PositionItem, position_id).chapter_item_id
    db.get(PositionItem, chapter_id).job_title_in_proposal = "Перегородки"
    db.flush()


def _reload(db, job_id) -> SemanticJob:
    db.expire_all()
    return db.get(SemanticJob, job_id)


# ---------------------------------------------------------------------------
#  Захват при несовпадении ключа (спека §6)
# ---------------------------------------------------------------------------

class TestClaimWithAStaleKey:
    def test_a_waiting_job_of_the_old_kind_is_cancelled_and_the_root_gets_the_current_key(
        self, db_session, factories
    ):
        # Review Focus 2: предмет — часть, ключ — прежний отпечаток.
        scene = _corpus_scene(db_session, factories)
        legacy = _legacy_job(db_session, scene, subject=scene.part)
        _only_auto_split(db_session)

        claim = worker.claim_next(db_session, settings=S, now=EARLY)

        assert claim is None
        old = _reload(db_session, legacy.id)
        assert (old.status, old.cancel_reason, old.claim_token) == (
            "cancelled", "input_changed", None,
        )
        [fresh] = _pending(db_session)
        assert fresh.id != legacy.id
        assert (fresh.context_id, fresh.split_level) == (scene.ctx, None)
        assert fresh.request_hash == _current_key(db_session, scene.ctx) != _LEGACY
        assert _jobs(db_session, "auto_split", context_id=scene.part) == [old]

    def test_the_next_claim_of_the_same_cycle_is_not_broken(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        legacy = _legacy_job(db_session, scene, subject=scene.part)
        other = _scene(db_session, factories)
        waiting = _pending(db_session, context_id=other.ctx)
        assert len(waiting) == 1
        # Порядок захвата — по `next_attempt_at`: сначала устаревшее задание, затем чужое, а
        # поставленное захватом новое (его срок — «сейчас») идёт после обоих.
        legacy.next_attempt_at = NOW.replace(year=2019)
        waiting[0].next_attempt_at = NOW.replace(year=2020)
        for job in (legacy, waiting[0]):
            job.unit_id = None
        db_session.flush()
        _only_auto_split(db_session)

        claim = worker.claim_next(db_session, settings=S, now=NOW)

        assert claim is not None and claim.job_id == waiting[0].id
        assert _reload(db_session, waiting[0].id).status == "running"
        assert _reload(db_session, legacy.id).cancel_reason == "input_changed"
        assert [job.context_id for job in _pending(db_session)] == [scene.ctx]

    def test_the_new_job_is_claimed_by_its_own_claim_and_the_key_matches(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        _legacy_job(db_session, scene, subject=scene.part)
        _only_auto_split(db_session)
        assert worker.claim_next(db_session, settings=S, now=EARLY) is None

        claim = worker.claim_next(db_session, settings=S, now=NOW)

        assert claim is not None
        assert claim.rendered.request_hash == _current_key(db_session, scene.ctx)
        assert _reload(db_session, claim.job_id).status == "running"

    def test_a_level_job_with_a_stale_key_is_requeued_to_the_same_context_with_its_level(
        self, db_session, factories
    ):
        # Решение оркестратора: «Поправить» — исключение §5, новое задание на тот же контекст.
        scene = _corpus_scene(db_session, factories)
        legacy = _legacy_job(db_session, scene, level=2)
        assert (legacy.context_id, legacy.split_level) == (scene.ctx, 2)
        _only_auto_split(db_session)

        assert worker.claim_next(db_session, settings=S, now=EARLY) is None

        assert _reload(db_session, legacy.id).cancel_reason == "input_changed"
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.ctx, 2)
        assert fresh.request_hash == _current_key(db_session, scene.ctx, level=2)
        assert fresh.request_hash != _current_key(db_session, scene.ctx)

    def test_a_level_job_on_a_part_is_requeued_to_the_part_not_to_the_root(
        self, db_session, factories
    ):
        # Контекст «Поправить» — часть, а не корень родословной: «тот же контекст» от «корня»
        # отличается.
        scene = _corpus_scene(db_session, factories)
        legacy = _legacy_job(db_session, scene, level=2, on=scene.part)
        assert (legacy.context_id, legacy.split_level) == (scene.part, 2)
        _only_auto_split(db_session)

        assert worker.claim_next(db_session, settings=S, now=EARLY) is None

        assert _reload(db_session, legacy.id).cancel_reason == "input_changed"
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.part, 2)
        assert fresh.request_hash == _current_key(db_session, scene.part, level=2)
        assert _pending(db_session, context_id=scene.ctx) == []

    def test_an_inapplicable_subject_gets_no_new_job(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        legacy = _legacy_job(db_session, scene, subject=scene.part)
        _hint(db_session, scene.part, None)
        _hint(db_session, scene.ctx, None)
        _only_auto_split(db_session)

        claim = worker.claim_next(db_session, settings=S, now=NOW)

        assert claim is None
        old = _reload(db_session, legacy.id)
        assert (old.status, old.cancel_reason) == ("cancelled", "not_applicable")
        assert _pending(db_session) == []

    def test_a_job_with_the_current_key_is_claimed_as_before(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        job = _legacy_job(db_session, scene)
        job.request_hash = _current_key(db_session, scene.ctx)
        db_session.flush()
        _only_auto_split(db_session)

        claim = worker.claim_next(db_session, settings=S, now=NOW)

        assert claim is not None and claim.job_id == job.id
        assert len(_jobs(db_session, "auto_split", context_id=scene.ctx)) == 2  # + прежнее, done


class TestTheWorkerCloseKeepsTheLevel:
    def test_the_requeue_after_a_drifted_level_job_keeps_the_level(self, db_session, factories):
        # Находка ревью задачи 4: `close_auto_split_job` терял уровень, `_closed` его передаёт.
        scene = _corpus_scene(db_session, factories)
        job = _legacy_job(db_session, scene, level=2)
        job.request_hash = _current_key(db_session, scene.ctx, level=2)
        db_session.flush()
        guard = _claim(db_session, job)
        _rename_chapter(db_session, scene, "Колонны")

        outcome = close_auto_split_job(
            db_session,
            JobGuard(
                job_id=guard.job_id, claim_token=guard.claim_token,
                expected_request_hash=guard.expected_request_hash,
            ),
            SemanticCancelReason.input_changed,
            settings=S,
        )

        assert outcome.status == "input_changed"
        assert _reload(db_session, job.id).cancel_reason == "input_changed"
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.ctx, 2)
        assert fresh.request_hash == _current_key(db_session, scene.ctx, level=2)


    def test_the_requeue_after_a_drifted_level_job_on_a_part_goes_to_the_part(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        job = _legacy_job(db_session, scene, level=2, on=scene.part)
        job.request_hash = _current_key(db_session, scene.part, level=2)
        db_session.flush()
        guard = _claim(db_session, job)
        _rename_chapter_of(db_session, scene.part, "Колонны")

        outcome = close_auto_split_job(
            db_session,
            JobGuard(
                job_id=guard.job_id, claim_token=guard.claim_token,
                expected_request_hash=guard.expected_request_hash,
            ),
            SemanticCancelReason.input_changed,
            settings=S,
        )

        assert outcome.status == "input_changed"
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.part, 2)
        assert fresh.request_hash == _current_key(db_session, scene.part, level=2)
        assert fresh.request_hash != job.request_hash
        assert _pending(db_session, context_id=scene.ctx) == []


# ---------------------------------------------------------------------------
#  «Отправить» на устаревшем удержании (спека §8; критерий 14)
# ---------------------------------------------------------------------------

def _release(db, job, actor_id):
    return release_privacy_hold(db, job_id=job.id, shown_matches=_SHOWN, actor_id=actor_id)


class TestReleaseOfAStaleHold:
    def test_a_hold_with_an_old_key_is_cancelled_as_stale_and_the_current_job_is_queued(
        self, db_session, factories
    ):
        # Критерий 14: ключ, собранный промптом версии 2.
        scene = _corpus_scene(db_session, factories)
        held = _hold(db_session, _legacy_job(db_session, scene, subject=scene.part))

        with pytest.raises(DecisionConflict) as caught:
            _release(db_session, held, scene.actor)

        assert caught.value.code == "job_changed" and caught.value.keep is True
        old = _reload(db_session, held.id)
        assert (old.status, old.cancel_reason) == ("cancelled", "stale_hold")
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.ctx, None)
        assert fresh.request_hash == _current_key(db_session, scene.ctx)
        assert fresh.privacy_released_matches is None

    def test_a_held_level_job_is_requeued_with_its_level(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        held = _hold(db_session, _legacy_job(db_session, scene, level=2))

        with pytest.raises(DecisionConflict) as caught:
            _release(db_session, held, scene.actor)

        assert caught.value.keep is True
        assert _reload(db_session, held.id).cancel_reason == "stale_hold"
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.ctx, 2)
        assert fresh.request_hash == _current_key(db_session, scene.ctx, level=2)

    def test_a_held_level_job_on_a_part_is_requeued_to_the_part_not_to_the_root(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        held = _hold(db_session, _legacy_job(db_session, scene, level=2, on=scene.part))
        assert (held.context_id, held.split_level) == (scene.part, 2)

        with pytest.raises(DecisionConflict) as caught:
            _release(db_session, held, scene.actor)

        assert caught.value.keep is True
        assert _reload(db_session, held.id).cancel_reason == "stale_hold"
        [fresh] = _pending(db_session)
        assert (fresh.context_id, fresh.split_level) == (scene.part, 2)
        assert fresh.request_hash == _current_key(db_session, scene.part, level=2)
        assert _pending(db_session, context_id=scene.ctx) == []

    def test_an_inapplicable_subject_is_closed_as_stale_without_a_new_job(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        held = _hold(db_session, _legacy_job(db_session, scene, subject=scene.part))
        _hint(db_session, scene.part, None)
        _hint(db_session, scene.ctx, None)

        with pytest.raises(DecisionConflict) as caught:
            _release(db_session, held, scene.actor)

        assert caught.value.code == "job_changed" and caught.value.keep is True
        assert _reload(db_session, held.id).cancel_reason == "stale_hold"
        assert _pending(db_session) == []

    def test_a_hold_of_another_kind_with_a_changed_input_keeps_the_plain_refusal(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        [split_job] = _jobs(db_session, "auto_split")
        # Задание автоделения прежнего ключа: постановка по нынешнему ключу не была бы пустой
        # (иначе «без постановки» держалось бы на уже стоящем задании того же ключа).
        split_job.request_hash = "1" * 64
        db_session.flush()
        assert prepare_auto_split(db_session, scene.ctx, level=None, settings=S) is not None
        values_job = SemanticJob(
            kind="context_values", context_id=scene.ctx, schema_id=scene.schema.id,
            request_hash=_LEGACY, status="privacy_hold", privacy_matches=_SHOWN,
            prompt_version="1", model_requested=split_job.model_requested,
            place_dictionary_version=split_job.place_dictionary_version,
            candidates_hash=split_job.candidates_hash, prefix_hash=split_job.prefix_hash,
            input_hash=split_job.input_hash, response_schema_version="1",
            serialization_version="1",
        )
        db_session.add(values_job)
        db_session.flush()
        before = [
            (job.id, job.status, job.request_hash) for job in _jobs(db_session, "auto_split")
        ]

        with pytest.raises(DecisionConflict) as caught:
            _release(db_session, values_job, scene.actor)

        assert caught.value.code == "job_changed" and caught.value.keep is False
        assert _reload(db_session, values_job.id).status == "privacy_hold"
        db_session.expire_all()
        assert [
            (job.id, job.status, job.request_hash) for job in _jobs(db_session, "auto_split")
        ] == before

    def test_the_router_answers_409_and_the_new_job_is_committed(
        self, admin_client, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        held = _hold(db_session, _legacy_job(db_session, scene, subject=scene.part))
        db_session.commit()

        response = admin_client.post(
            f"{BASE}/jobs/{held.id}/privacy-release", json={"shown_matches": _SHOWN}
        )

        assert response.status_code == 409, response.text
        assert response.json()["detail"]["code"] == "job_changed"
        # Откат после отказа стёр бы незакоммиченное: новое задание обязано пережить его.
        db_session.rollback()
        assert _reload(db_session, held.id).cancel_reason == "stale_hold"
        [fresh] = _pending(db_session)
        assert fresh.request_hash == _current_key(db_session, scene.ctx)
        assert _context(db_session, scene.ctx).variant_split_hint is not None
        assert db_session.execute(
            sa.select(sa.func.count()).select_from(SemanticJob).where(
                SemanticJob.kind == "auto_split", SemanticJob.status == "privacy_hold"
            )
        ).scalar_one() == 0
