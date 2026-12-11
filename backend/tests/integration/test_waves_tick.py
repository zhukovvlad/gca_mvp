"""Тик волн пересмотра семей (спека `2026-12-04-reask-only-touched-design.md` §6.2 шаги 0 и 5, §7.1;
план 2, задача 3): SQL-предфильтр и отсечка повтора недоприменённых ответов, повтор в тике,
завершение волны, третья периодическая ветка `SemanticRunner`, `wave_id` записи журнала.

Данные вымышлены. Настоящие сессии (`committing_session_factory`): тик открывает свои.
"""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
import logging
import threading
from decimal import Decimal

import pytest
import sqlalchemy as sa

import services.family_waves as waves_module
import services.semantic_runner as runner_module
import services.semantic_worker as worker_module
from config import Settings
from config import settings as app_settings
from models import (
    CatalogAutoAction,
    CatalogContext,
    FamilySuggestion,
    FamilyWave,
    SemanticJob,
    SemanticJobAttempt,
)
from services.family_change import (
    RULE_ASSIGN,
    RULE_PENDING,
    Thresholds,
    UnitHashes,
    _load_candidates,
    answer_state,
    unapplied_suggestion_ids,
)
from services.family_waves import TickReport, finish_waves, load_snapshots, tick_waves
from services.semantic_decisions import retry_job
from services.semantic_reconcile import revive_answered_suggestion_job
from services.semantic_request import load_request_material
from services.semantic_worker import claim_next, process_one, record_result, sweep_semantic_queue
from services.work_families import update_family
from tests.integration.test_reask_disposition import _ban
from tests.integration.test_semantic_queue_decisions import _make_attempt, _make_stale, _published
from tests.integration.test_semantic_queue_sweep import _T0, _Clock, _runner
from tests.integration.test_semantic_queue_worker import (
    NOW,
    S,
    _answer,
    _FakeClient,
    _response,
    _suggestions,
)
from tests.integration.test_semantic_queue_worker import _active_family as _worker_family
from tests.integration.test_semantic_queue_worker import _scene as worker_scene
from tests.integration.test_waves_launch import _job_in, _reload
from tests.integration.test_work_variants_family_change import (
    _bind_source,
    _pin_binding,
    _publish,
    _two_families,
    _unpublish,
)

pytestmark = pytest.mark.integration

_KEY = "k" * 32
_THRESHOLD = Decimal("0.85")


def _settings(**over) -> Settings:
    values = {
        "SEMANTIC_WAVE_QUIET_S": 0, "SEMANTIC_WAVE_TICK_S": 0,
        "SEMANTIC_AUTO_ACCEPT_THRESHOLD": _THRESHOLD, **over,
    }
    return Settings(_env_file=None, SECRET_KEY=_KEY, **values)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


# ---------------------------------------------------------------------------
#  Помощники сцены
# ---------------------------------------------------------------------------

def _running_wave(db, unit_id, *, deferred=(), planned=1) -> FamilyWave:
    """Идущая волна без заданий: ждущая волна единицы, заведённая активациями семей сцены, убрана
    (на неё ничто не ссылается), чтобы тик не запускал лишнего."""
    db.execute(
        sa.delete(FamilyWave).where(
            FamilyWave.status == "waiting",
            FamilyWave.unit_id.is_(None) if unit_id is None else FamilyWave.unit_id == unit_id,
        )
    )
    wave = FamilyWave(
        unit_id=unit_id, status="running", kind="auto", policy_version=1, edit_event_ids=[],
        due_at=_now() - dt.timedelta(hours=1), started_at=_now(),
        planned_count=planned, asked_count=planned, attached_count=0, pinned_count=0,
        skipped_answered=0, skipped_error=0, skipped_declined=0, scope="full",
        scope_reason="policy1", deferred_context_ids=list(deferred),
    )
    db.add(wave)
    db.flush()
    return wave


def _in_wave(db, job, wave) -> None:
    job.wave_id = wave.id
    job.wave_generation = job.retry_generation
    db.flush()


def _wave_answer(db, context_id, family, wave) -> FamilySuggestion:
    """Опубликованный ответ без решения, чьё задание и попытка принадлежат волне."""
    suggestion = _publish(db, context_id, family_id=family.id)
    _in_wave(db, db.get(SemanticJob, suggestion.job_id), wave)
    db.get(SemanticJobAttempt, suggestion.attempt_id).wave_id = wave.id
    db.flush()
    return suggestion


def _unapplied_wave_scene(committing_db, committing_factories, titles=("Пол 1",)):
    """Контексты без семьи, у каждого опубликованный ответ семьи B (0.9 против порога 0.85) без
    решения и применения; идущая волна, которой принадлежат их задания и попытки."""
    scene = _two_families(committing_db, committing_factories, titles=titles)
    scene.wave = _running_wave(committing_db, scene.unit_id)
    scene.answers = [
        _wave_answer(committing_db, cid, scene.family_b, scene.wave) for cid in scene.context_ids
    ]
    committing_db.commit()
    return scene


def _wave_row(db, wave_id) -> FamilyWave:
    db.expire_all()
    return db.get(FamilyWave, wave_id)


def _family_of(db, context_id):
    db.expire_all()
    return db.get(CatalogContext, context_id).work_family_id


def _journal(db, context_id) -> list[CatalogAutoAction]:
    db.expire_all()
    return list(
        db.execute(
            sa.select(CatalogAutoAction)
            .where(
                CatalogAutoAction.context_id == context_id,
                CatalogAutoAction.kind.in_(("family_assigned", "family_changed")),
            )
            .order_by(CatalogAutoAction.id)
        ).scalars()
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


# ---------------------------------------------------------------------------
#  SQL-предфильтр, отсечка и отбор по волне (долг №81, §6.2 шаг 0)
# ---------------------------------------------------------------------------

def _grid_cases():
    """Входы правила: семья контекста, закрепление, ожидание, уверенность, ответ, годность семьи
    ответа, запрет. Вариант контекста исход `assign` / `pending` не меняет (оба проходят)."""
    for has_family in (False, True):
        for pinned in (False, True):
            if pinned and not has_family:
                continue
            for pending in (None, "auto_suggestion", "manual"):
                for confidence in (Decimal("0.5"), Decimal("0.95")):
                    for banned in (False, True):
                        answers = [("new", True)] + ([("own", True)] if has_family else [])
                        answers += [("other", True), ("other", False)]
                        for answer, fits in answers:
                            yield has_family, pinned, pending, confidence, banned, answer, fits


def _expected_by_rule(case, threshold):
    """Внешний оракул: правило §4.1 по условиям случая, не через `rule_outcome`."""
    has_family, pinned, pending, confidence, banned, answer, fits = case
    return (
        answer == "other"
        and fits
        and threshold is not None
        and confidence >= threshold
        and not banned
        and not (has_family and pinned)
        and pending in (None, "auto_suggestion")
    )


class TestPrefilterAndCutoff:
    def test_the_grid_prefilter_returns_exactly_what_the_rule_applies(
        self, db_session, factories
    ):
        cases = list(_grid_cases())
        scene = _two_families(
            db_session, factories, titles=tuple(f"Работа {n}" for n in range(len(cases)))
        )
        foreign = _worker_family(db_session, title="Семья другой единицы", unit_name="M3",
                                 actor_id=scene.user.id)
        expected: dict[int, tuple] = {}
        for context_id, case in zip(scene.context_ids, cases, strict=True):
            has_family, pinned, pending, confidence, banned, answer, fits = case
            if has_family:
                _bind_source(db_session, scene, context_id, scene.family, "manual")
            if pinned:
                _pin_binding(db_session, scene, context_id)
            answer_family = {
                "new": None, "own": scene.family,
                "other": scene.family_b if fits else foreign,
            }[answer]
            if pending is not None:
                held = _publish(
                    db_session, context_id, family_id=scene.family_c.id,
                    decision="auto_pending" if pending == "auto_suggestion" else "accepted_pending",
                    decided_by=None if pending == "auto_suggestion" else scene.user.id,
                )
                _unpublish(db_session, held)
                context = db_session.get(CatalogContext, context_id)
                context.pending_family_id = scene.family_c.id
                context.pending_family_source = pending
                context.pending_suggestion_id = None if pending == "manual" else held.id
                context.pending_by = scene.user.id if pending == "manual" else None
                context.pending_threshold = _THRESHOLD if pending == "auto_suggestion" else None
                context.pending_at = _now()
            if banned and answer_family is not None:
                _ban(db_session, scene, context_id, answer_family.id)
            suggestion = _publish(
                db_session, context_id, family_id=answer_family.id if answer_family else None
            )
            suggestion.confidence = confidence
            expected[suggestion.id] = case
        db_session.flush()

        nonempty = 0
        for thresholds in (
            Thresholds(None, None),
            Thresholds(Decimal("0.8"), None),
            Thresholds(Decimal("0.4"), Decimal("0.99")),
        ):
            before = [
                c.suggestion_id
                for c in _load_candidates(db_session, thresholds)
                if c.outcome in (RULE_ASSIGN, RULE_PENDING)
            ]
            got = unapplied_suggestion_ids(db_session, thresholds)

            assert got == before, thresholds
            oracle = sorted(
                sid for sid, case in expected.items() if _expected_by_rule(case, thresholds.work)
            )
            assert got == oracle, thresholds
            nonempty += bool(got)
        assert nonempty == 2, "сетка не пуста там, где порог задан и достижим"

    def test_the_prefilter_takes_the_threshold_of_the_context_kind_and_keeps_a_variant_pending(
        self, db_session, factories
    ):
        """Дополнение сетки: вид «система» (свой порог) и «не решено» (порог работ), контекст с
        вариантом (исход `pending`). Основная сетка их не перебирает: в ней только работы без
        варианта, и подмена порога систем порогом работ в SQL прошла бы незамеченной."""
        from tests.integration.test_work_variants_family_change import _with_variant

        cases = [
            ("SYSTEM", False, Decimal("0.95")),
            ("SYSTEM", False, Decimal("0.5")),
            ("UNKNOWN", False, Decimal("0.95")),
            ("WORK", True, Decimal("0.95")),
            ("SYSTEM", True, Decimal("0.95")),
            ("WORK", False, Decimal("0.95")),
        ]
        scene = _two_families(
            db_session, factories, titles=tuple(f"Работа {n}" for n in range(len(cases)))
        )
        expected: dict[int, tuple[str, Decimal]] = {}
        for context_id, (kind, with_variant, confidence) in zip(
            scene.context_ids, cases, strict=True
        ):
            db_session.get(CatalogContext, context_id).semantic_kind = kind
            db_session.flush()
            if with_variant:
                _with_variant(db_session, scene, context_id, scene.family)
            suggestion = _publish(db_session, context_id, family_id=scene.family_b.id)
            suggestion.confidence = confidence
            expected[suggestion.id] = (kind, confidence)
        db_session.flush()

        pending_seen: set[int] = set()
        for thresholds in (
            Thresholds(None, Decimal("0.8")),
            Thresholds(Decimal("0.8"), None),
            Thresholds(Decimal("0.99"), Decimal("0.4")),
            Thresholds(Decimal("0.4"), Decimal("0.99")),
        ):
            candidates = _load_candidates(db_session, thresholds)
            before = [
                c.suggestion_id for c in candidates if c.outcome in (RULE_ASSIGN, RULE_PENDING)
            ]
            pending_seen |= {c.suggestion_id for c in candidates if c.outcome == RULE_PENDING}
            got = unapplied_suggestion_ids(db_session, thresholds)

            assert got == before, thresholds

            def threshold_of(kind, thresholds=thresholds):
                return thresholds.system if kind == "SYSTEM" else thresholds.work

            oracle = sorted(
                sid for sid, (kind, confidence) in expected.items()
                if threshold_of(kind) is not None and confidence >= threshold_of(kind)
            )
            assert got == oracle, thresholds
        assert len(pending_seen) == 2, "оба контекста с вариантом дают `pending` и проходят"

    def test_an_answer_published_after_the_cutoff_is_not_taken(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        early = _publish(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        late = _publish(db_session, scene.context_ids[1], family_id=scene.family_b.id)
        cutoff = _now()
        early.created_at = cutoff - dt.timedelta(seconds=40)
        late.created_at = cutoff + dt.timedelta(seconds=5)
        db_session.flush()
        thresholds = Thresholds(_THRESHOLD, None)

        assert unapplied_suggestion_ids(db_session, thresholds) == [early.id, late.id]
        assert unapplied_suggestion_ids(db_session, thresholds, published_before=cutoff) == [early.id]

    def test_only_the_answers_of_the_named_wave_are_taken(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        wave = _running_wave(db_session, scene.unit_id)
        mine = _wave_answer(db_session, scene.context_ids[0], scene.family_b, wave)
        _publish(db_session, scene.context_ids[1], family_id=scene.family_b.id)
        thresholds = Thresholds(_THRESHOLD, None)

        assert unapplied_suggestion_ids(db_session, thresholds, wave_id=wave.id) == [mine.id]
        assert len(unapplied_suggestion_ids(db_session, thresholds)) == 2


# ---------------------------------------------------------------------------
#  Шаг 0 тика: повтор недоприменённых
# ---------------------------------------------------------------------------

class TestTickReapply:
    def test_an_unapplied_answer_is_applied_once_the_wave_is_not_finished_before_and_done_after(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Критерий 19."""
        scene = _unapplied_wave_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids

        assert finish_waves(committing_session_factory, settings=_settings()) == 0
        assert _wave_row(committing_db, scene.wave.id).status == "running"

        report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report == TickReport(reapplied=1, started=0, finished=1)
        (record,) = _journal(committing_db, cid)
        assert record.payload["wave_id"] == scene.wave.id
        assert record.payload["suggestion_id"] == scene.answers[0].id
        assert _family_of(committing_db, cid) == scene.family_b.id
        done = _wave_row(committing_db, scene.wave.id)
        assert done.status == "done" and done.finished_at is not None

        again = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert again == TickReport(0, 0, 0)
        assert len(_journal(committing_db, cid)) == 1

    def test_a_catalog_edit_between_publication_and_tick_leaves_the_answer_unapplied_and_moves_on(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _unapplied_wave_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids
        _make_stale(committing_db, scene)
        committing_db.commit()

        report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report == TickReport(reapplied=0, started=1, finished=1)
        assert _journal(committing_db, cid) == []
        assert _family_of(committing_db, cid) is None
        assert _wave_row(committing_db, scene.wave.id).status == "done"
        new_wave = committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.id != scene.wave.id)
        ).scalar_one()
        assert new_wave.status == "running" and new_wave.asked_count == 1
        fresh = [job for job in _jobs_of(committing_db, cid) if job.wave_id == new_wave.id]
        assert len(fresh) == 1 and fresh[0].status == "pending"

    def test_a_failing_application_keeps_its_answer_and_the_wave_and_the_next_one_goes_through(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch, caplog
    ):
        scene = _unapplied_wave_scene(committing_db, committing_factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.answers
        real = worker_module.apply_publication_rules

        def failing_for_first(db, *, suggestion_id, thresholds):
            if suggestion_id == first.id:
                raise RuntimeError("применение упало")
            return real(db, suggestion_id=suggestion_id, thresholds=thresholds)

        monkeypatch.setattr(worker_module, "apply_publication_rules", failing_for_first)

        with caplog.at_level(logging.ERROR, logger="services.semantic_worker"):
            report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report == TickReport(reapplied=1, started=0, finished=0)
        assert _family_of(committing_db, scene.context_ids[0]) is None
        assert _family_of(committing_db, scene.context_ids[1]) == scene.family_b.id
        assert _wave_row(committing_db, scene.wave.id).status == "running"
        # По аргументам записи, а не подстрокой текста: id 2 — подстрока «12».
        logged_ids = {arg for record in caplog.records for arg in (record.args or ())}
        assert first.id in logged_ids
        assert second.id not in logged_ids

    @pytest.mark.parametrize(
        ("module", "part", "logged"),
        [(worker_module, "reapply_unapplied", "повтор"), (waves_module, "start_due_waves", "запуск")],
    )
    def test_a_part_that_fails_is_logged_and_does_not_stop_the_next_parts(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch, caplog,
        module, part, logged,
    ):
        """Сцена, где каждая следующая часть видна по исходу: ждущая волна по сроку (запуск) и
        идущая волна только с `error` (завершение). Прежний вариант — волну держал её же
        недоприменённый ответ, ждущей волны не было — давал `(0, 0, 0)` и при общем `try` на
        весь тик (ревью задачи 3)."""
        scene, wave, _ = _wave_with_jobs(committing_db, committing_factories, ["error"])
        update_family(
            committing_db, family_id=scene.family.id, definition="Определение расширили",
            actor_id=scene.user.id,
        )
        committing_db.commit()

        def boom(*_a, **_kw):
            raise RuntimeError("часть тика упала")

        monkeypatch.setattr(module, part, boom)

        with caplog.at_level(logging.ERROR, logger="services.family_waves"):
            report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        started = 0 if part == "start_due_waves" else 1
        assert report == TickReport(reapplied=0, started=started, finished=1)
        assert any(logged in record.getMessage() for record in caplog.records)
        assert _wave_row(committing_db, wave.id).status == "done"

    def test_the_tick_leaves_a_fresh_answer_to_the_publisher(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Отсечка: ответ, записанный после `now - TICK_S`, ещё может применяться самим
        публикатором, тик его не трогает."""
        scene = _unapplied_wave_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids

        report = tick_waves(
            committing_session_factory, settings=_settings(SEMANTIC_WAVE_TICK_S=3600), now=_now()
        )

        assert report.reapplied == 0
        assert _family_of(committing_db, cid) is None
        assert _wave_row(committing_db, scene.wave.id).status == "running"


class TestSweepDoesNotReapply:
    def test_the_sweep_leaves_an_unapplied_answer_alone(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Настоящие функции, без подмены исключением: проход ловит `Exception` каждой части, и
        подменённый `reapply_unapplied`, возвращённый в проход в прежнем `try`, тест бы не уронил
        (ревью задачи 3). Порог настроек достижим: повтор применил бы ответ."""
        scene = _unapplied_wave_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids

        sweep_semantic_queue(committing_session_factory, settings=_settings())

        assert _family_of(committing_db, cid) is None
        assert _journal(committing_db, cid) == []
        assert _reload(committing_db, FamilySuggestion, scene.answers[0].id).decision is None


# ---------------------------------------------------------------------------
#  Критерии 18 и 7: правка при идущей волне
# ---------------------------------------------------------------------------

class TestEditDuringARunningWave:
    @pytest.mark.parametrize(
        ("old_status", "reason"), [("privacy_hold", "stale_hold"), ("pending", "input_changed")]
    )
    def test_the_next_wave_cancels_the_old_job_and_the_old_wave_does_not_hold_it(
        self, committing_session_factory, committing_db, committing_factories, old_status, reason
    ):
        """Критерий 18. Тик не читает бюджетную паузу: задание старого отпечатка снимается сверкой
        новой волны, конец паузы ждать не нужно."""
        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave1 = _running_wave(committing_db, scene.unit_id)
        old = _job_in(committing_db, cid, old_status, unit_id=scene.unit_id)
        _in_wave(committing_db, old, wave1)
        committing_db.commit()
        update_family(
            committing_db, family_id=scene.family.id, definition="Определение расширили",
            actor_id=scene.user.id,
        )
        committing_db.commit()

        report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report == TickReport(reapplied=0, started=1, finished=1)
        old = _reload(committing_db, SemanticJob, old.id)
        assert (old.status, old.cancel_reason) == ("cancelled", reason)
        wave2 = committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.id != wave1.id)
        ).scalar_one()
        assert wave2.status == "running" and wave2.asked_count == 1
        (fresh,) = (job for job in _jobs_of(committing_db, cid) if job.id != old.id)
        assert (fresh.status, fresh.wave_id, fresh.privacy_matches) == ("pending", wave2.id, None)
        assert _wave_row(committing_db, wave1.id).status == "done"

    def test_an_edit_during_a_wave_cancels_the_unsent_job_keeps_the_sent_answer_and_waits_for_quiet(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Критерий 7: отправленное доработало, ответ сохранён в состоянии `family_list` и
        автоматически не применён; следующая волна — после паузы, не раньше."""
        monkeypatch.setattr(app_settings, "SEMANTIC_WAVE_QUIET_S", 600)
        scene = worker_scene(committing_db, committing_factories, titles=("Пол 1", "Пол 2"))
        wave1 = _running_wave(committing_db, scene.unit_id, planned=2)
        for job in scene.jobs:
            _in_wave(committing_db, job, wave1)
        committing_db.commit()
        sent = claim_next(committing_db, settings=S, now=NOW)
        assert sent is not None
        update_family(
            committing_db, family_id=scene.family.id, definition="Определение расширили",
            actor_id=scene.user.id,
        )
        committing_db.commit()
        unsent_id = next(j.id for j in scene.jobs if j.id != sent.job_id)
        assert claim_next(committing_db, settings=S, now=NOW) is None
        record_result(
            committing_db, sent, _response(_answer(scene.family.id)), now=NOW, settings=S
        )

        unsent = _reload(committing_db, SemanticJob, unsent_id)
        assert (unsent.status, unsent.cancel_reason) == ("cancelled", "input_changed")
        job = committing_db.get(SemanticJob, sent.job_id)
        (answer,) = _suggestions(committing_db, job.context_id)
        material = load_request_material(committing_db, [answer.context_id])[answer.context_id]
        assert answer_state(
            material, answer, job, UnitHashes(committing_db, settings=app_settings)
        ) == "family_list"
        assert answer.decision is None and answer.is_published is False

        early = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert early == TickReport(reapplied=0, started=0, finished=1)
        waiting = committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.id != wave1.id)
        ).scalar_one()
        assert waiting.status == "waiting" and waiting.due_at > _now()

        later = tick_waves(
            committing_session_factory, settings=_settings(),
            now=_now() + dt.timedelta(seconds=601),
        )

        assert later.started == 1
        assert _wave_row(committing_db, waiting.id).status == "running"


# ---------------------------------------------------------------------------
#  Критерий 24 цепочкой: захват -> правка справочника -> ответ -> следующая волна
# ---------------------------------------------------------------------------

class TestPinnedContextAfterAStaleRenderedList:
    def test_an_answer_rendered_before_the_edit_makes_the_pinned_context_touched_for_the_next_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = worker_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids
        _bind_source(committing_db, scene, cid, scene.family, "manual")
        _pin_binding(committing_db, scene, cid)
        committing_db.commit()
        claim = claim_next(committing_db, settings=S, now=NOW)  # список семей отрендерен здесь
        assert claim is not None
        update_family(
            committing_db, family_id=scene.family.id, definition="Определение расширили",
            actor_id=scene.user.id,
        )
        committing_db.commit()
        record_result(
            committing_db, claim, _response(_answer(scene.family.id)), now=NOW, settings=S
        )
        (answer,) = _suggestions(committing_db, cid)
        assert answer.is_published is False, "ответ на старый список не публикуется"
        assert answer.answered_family_id == scene.family.id
        assert answer.context_family_id == scene.family.id
        snapshot = load_snapshots(committing_db, [answer.candidates_hash])[answer.candidates_hash]
        assert [e["definition"] for e in snapshot] == [
            "Определение семьи"
        ], "снимок хранит список, который видела модель"
        waiting = committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.status == "waiting")
        ).scalar_one()

        report = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert report.started == 1
        wave = _wave_row(committing_db, waiting.id)
        assert wave.status == "running"
        assert (wave.pinned_count, wave.asked_count) == (1, 1)


# ---------------------------------------------------------------------------
#  Завершение (§6.2 шаг 5)
# ---------------------------------------------------------------------------

def _wave_with_jobs(committing_db, committing_factories, statuses):
    scene = _two_families(
        committing_db, committing_factories, titles=tuple(f"Пол {n}" for n in range(len(statuses)))
    )
    wave = _running_wave(committing_db, scene.unit_id, planned=len(statuses))
    jobs = []
    for cid, status in zip(scene.context_ids, statuses, strict=True):
        job = _job_in(
            committing_db, cid, status, unit_id=scene.unit_id,
            last_error_class="x" if status == "error" else None,
        )
        _in_wave(committing_db, job, wave)
        jobs.append(job)
    committing_db.commit()
    return scene, wave, jobs


class TestFinishWaves:
    def test_privacy_hold_and_error_do_not_hold_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        _, wave, _ = _wave_with_jobs(
            committing_db, committing_factories, ["privacy_hold", "error"]
        )

        assert finish_waves(committing_session_factory, settings=_settings()) == 1

        row = _wave_row(committing_db, wave.id)
        assert row.status == "done" and row.finished_at is not None

    @pytest.mark.parametrize("status", ["pending", "running"])
    def test_a_pending_or_running_job_of_the_wave_generation_holds_the_wave(
        self, committing_session_factory, committing_db, committing_factories, status
    ):
        _, wave, _ = _wave_with_jobs(committing_db, committing_factories, ["error", status])

        assert finish_waves(committing_session_factory, settings=_settings()) == 0

        assert _wave_row(committing_db, wave.id).status == "running"

    def test_a_job_that_moved_to_a_newer_generation_does_not_hold_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        _, wave, (job,) = _wave_with_jobs(committing_db, committing_factories, ["pending"])
        job.retry_generation = 1  # «Повторить» увело задание из поколения волны
        committing_db.commit()

        assert finish_waves(committing_session_factory, settings=_settings()) == 1

        assert _wave_row(committing_db, wave.id).status == "done"

    def test_a_non_empty_deferred_list_holds_the_wave_until_the_context_is_free(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Review Focus 6: правок нет, очередной тик создаёт ровно одно задание."""
        from services.family_change import acquire_family_locks

        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id, planned=0, deferred=(cid,))
        committing_db.commit()
        holder = committing_session_factory()
        try:
            acquire_family_locks(holder, [(cid, None)], release_on_failure=False)

            busy = tick_waves(committing_session_factory, settings=_settings(), now=_now())

            assert busy.finished == 0
            row = _wave_row(committing_db, wave.id)
            assert (row.status, row.deferred_context_ids) == ("running", [cid])
            assert _jobs_of(committing_db, cid) == []
        finally:
            holder.rollback()
            holder.close()

        free = tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert free.finished == 0, "созданное задание держит волну"
        row = _wave_row(committing_db, wave.id)
        assert (row.status, row.deferred_context_ids, row.asked_count) == ("running", [], 1)
        (job,) = _jobs_of(committing_db, cid)
        assert (job.status, job.wave_id) == ("pending", wave.id)

        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        assert len(_jobs_of(committing_db, cid)) == 1

    def test_a_deferred_row_whose_live_job_is_held_by_another_transaction_is_not_waited_for(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Набор замков сверки без ожидания: строка с живым заданием, которое держит другая транзакция,
        остаётся в отложенных без ожидания (при ожидании `lock_timeout` дал бы ошибку); после
        отпускания замка тик присоединяет задание."""
        from services.family_waves import launch_deferred

        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id, planned=0, deferred=(cid,))
        job = _job_in(committing_db, cid, "pending", unit_id=scene.unit_id)
        committing_db.commit()
        holder = committing_session_factory()
        try:
            holder.execute(
                sa.select(SemanticJob.id).where(SemanticJob.id == job.id).with_for_update()
            ).all()

            with committing_session_factory() as other:
                other.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                locked = other.execute(
                    sa.select(FamilyWave).where(FamilyWave.id == wave.id)
                    .with_for_update(key_share=True)
                ).scalar_one()
                launch_deferred(other, locked, source="wave")
                other.commit()

            row = _wave_row(committing_db, wave.id)
            assert (row.status, row.deferred_context_ids) == ("running", [cid])
            assert (row.asked_count, row.attached_count) == (0, 0)
        finally:
            holder.rollback()
            holder.close()

        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        row = _wave_row(committing_db, wave.id)
        assert (row.status, row.deferred_context_ids, row.attached_count) == ("running", [], 1)
        (same,) = _jobs_of(committing_db, cid)
        assert (same.id, same.wave_id) == (job.id, wave.id)

    @pytest.mark.parametrize(
        ("status", "cancel_reason", "asked_attached"),
        [("privacy_hold", None, (0, 1)), ("cancelled", "input_changed", (1, 0))],
    )
    def test_a_held_job_of_any_status_the_reconcile_locks_is_not_waited_for(
        self, committing_session_factory, committing_db, committing_factories,
        status, cancel_reason, asked_attached,
    ):
        """Занятость — по всем статусам, которые запирает сверка, не только `pending`/`running`:
        живое `privacy_hold` (присоединяется) и `cancelled` по смене входа (сверка его оживляет).
        Задание держит другая транзакция — строка остаётся в отложенных без ожидания
        (`lock_timeout` дал бы ошибку); после отпускания тик доисполняет её."""
        from services.family_waves import launch_deferred

        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id, planned=0, deferred=(cid,))
        job = _job_in(
            committing_db, cid, status, cancel_reason=cancel_reason, unit_id=scene.unit_id
        )
        committing_db.commit()
        holder = committing_session_factory()
        try:
            holder.execute(
                sa.select(SemanticJob.id).where(SemanticJob.id == job.id).with_for_update()
            ).all()

            with committing_session_factory() as other:
                other.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                locked = other.execute(
                    sa.select(FamilyWave).where(FamilyWave.id == wave.id)
                    .with_for_update(key_share=True)
                ).scalar_one()
                launch_deferred(other, locked, source="wave")
                other.commit()

            row = _wave_row(committing_db, wave.id)
            assert (row.status, row.deferred_context_ids) == ("running", [cid])
            assert (row.asked_count, row.attached_count) == (0, 0)
        finally:
            holder.rollback()
            holder.close()

        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        row = _wave_row(committing_db, wave.id)
        assert (row.deferred_context_ids, (row.asked_count, row.attached_count)) == (
            [], asked_attached
        )
        (same,) = _jobs_of(committing_db, cid)
        assert (same.id, same.wave_id) == (job.id, wave.id)

    def test_a_job_created_and_held_between_the_input_read_and_the_reconcile_is_not_waited_for(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Окно, найденное ревью: задания строки не было при входе в сверку, перед её чтением его
        создала и держит другая транзакция. Сверка видит его в плане, берёт замки без ожидания и
        прерывает круг до записей: строка остаётся в отложенных (`lock_timeout` дал бы ошибку при
        ожидании); после отпускания тик присоединяет задание."""
        from services.family_waves import launch_deferred

        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id, planned=0, deferred=(cid,))
        committing_db.commit()
        real = waves_module.reconcile_semantic_jobs
        holders: list = []
        created: list[int] = []

        def racing(db, *args, **kwargs):
            if not holders:
                creator = committing_session_factory()
                holders.append(creator)
                job = _job_in(creator, cid, "pending", unit_id=scene.unit_id)
                creator.commit()
                created.append(job.id)
                creator.execute(
                    sa.select(SemanticJob.id).where(SemanticJob.id == job.id).with_for_update()
                ).all()
            return real(db, *args, **kwargs)

        monkeypatch.setattr(waves_module, "reconcile_semantic_jobs", racing)
        try:
            with committing_session_factory() as session:
                session.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                locked = session.execute(
                    sa.select(FamilyWave).where(FamilyWave.id == wave.id)
                    .with_for_update(key_share=True)
                ).scalar_one()
                launch_deferred(session, locked, source="wave")
                session.commit()

            row = _wave_row(committing_db, wave.id)
            assert (row.status, row.deferred_context_ids) == ("running", [cid])
            assert (row.asked_count, row.attached_count) == (0, 0)
            (only,) = _jobs_of(committing_db, cid)
            assert (only.id, only.wave_id) == (created[0], None)
        finally:
            for holder in holders:
                holder.rollback()
                holder.close()
        monkeypatch.setattr(waves_module, "reconcile_semantic_jobs", real)

        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        row = _wave_row(committing_db, wave.id)
        assert (row.deferred_context_ids, row.attached_count, row.asked_count) == ([], 1, 0)
        (same,) = _jobs_of(committing_db, cid)
        assert (same.id, same.wave_id) == (created[0], wave.id)

    def test_a_job_taken_between_the_plan_and_the_lock_set_aborts_the_round_before_any_write(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Занятость возникла после построения плана, перед набором замков сверки: круг прерывается
        без ожидания и без записей (ничего не присоединено и не создано), строка ждёт прохода."""
        import services.semantic_reconcile as reconcile_module
        from services.family_waves import launch_deferred

        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id, planned=0, deferred=(cid,))
        job = _job_in(committing_db, cid, "pending", unit_id=scene.unit_id)
        committing_db.commit()
        real = reconcile_module._lock_jobs
        holders: list = []

        def late(db, job_ids, **kwargs):
            if not holders:
                rival = committing_session_factory()
                holders.append(rival)
                rival.execute(
                    sa.select(SemanticJob.id).where(SemanticJob.id == job.id).with_for_update()
                ).all()
            return real(db, job_ids, **kwargs)

        monkeypatch.setattr(reconcile_module, "_lock_jobs", late)
        try:
            with committing_session_factory() as session:
                session.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                locked = session.execute(
                    sa.select(FamilyWave).where(FamilyWave.id == wave.id)
                    .with_for_update(key_share=True)
                ).scalar_one()
                launch_deferred(session, locked, source="wave")
                session.commit()

            row = _wave_row(committing_db, wave.id)
            assert (row.deferred_context_ids, row.asked_count, row.attached_count) == ([cid], 0, 0)
            (same,) = _jobs_of(committing_db, cid)
            assert (same.id, same.status, same.wave_id) == (job.id, "pending", None)
        finally:
            for holder in holders:
                holder.rollback()
                holder.close()

    def test_a_busy_job_outside_the_pending_rows_is_raised_not_looped(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Защита от бесконечного цикла: `JobsBusy` с контекстом не из наших строк поднимается."""
        from services.family_waves import launch_deferred
        from services.semantic_reconcile import JobsBusy

        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id, planned=0, deferred=(cid,))
        committing_db.commit()

        calls: list[int] = []

        def foreign(*args, **kwargs):
            calls.append(1)
            if len(calls) > 3:  # зацикливание: тест падает сразу, а не виснет
                raise AssertionError("круг повторяется без сужения")
            raise JobsBusy(frozenset({cid + 1_000_000}))

        monkeypatch.setattr(waves_module, "reconcile_semantic_jobs", foreign)
        with committing_session_factory() as session:
            locked = session.execute(
                sa.select(FamilyWave).where(FamilyWave.id == wave.id)
                .with_for_update(key_share=True)
            ).scalar_one()
            with pytest.raises(JobsBusy):
                launch_deferred(session, locked, source="wave")
            session.rollback()
        assert len(calls) == 1

    def test_a_busy_cancel_target_defers_its_row_and_the_other_row_is_done_in_the_same_call(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Две строки круга: у первой задание старого отпечатка (сверка его отменяет) держит другая
        транзакция, у второй живое задание текущего отпечатка свободно. `JobsBusy` — до первой
        записи (отмена занятого задания ждала бы замка, `lock_timeout` дал бы ошибку); круг
        повторяется без занятой строки, и вторая присоединяется в этом же вызове. После отпускания
        тик отменяет старое задание первой строки и ставит новое."""
        from services.family_waves import launch_deferred

        scene = _two_families(committing_db, committing_factories, titles=("Один", "Два"))
        busy_cid, free_cid = scene.context_ids
        wave = _running_wave(
            committing_db, scene.unit_id, planned=0, deferred=(busy_cid, free_cid)
        )
        stale = _job_in(
            committing_db, busy_cid, "pending", request_hash="old-hash-1", unit_id=scene.unit_id
        )
        live = _job_in(committing_db, free_cid, "pending", unit_id=scene.unit_id)
        committing_db.commit()
        holder = committing_session_factory()
        try:
            holder.execute(
                sa.select(SemanticJob.id).where(SemanticJob.id == stale.id).with_for_update()
            ).all()

            with committing_session_factory() as session:
                session.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                locked = session.execute(
                    sa.select(FamilyWave).where(FamilyWave.id == wave.id)
                    .with_for_update(key_share=True)
                ).scalar_one()
                outcome = launch_deferred(session, locked, source="wave")
                session.commit()

            assert (outcome.attached, outcome.asked) == (1, 0)
            row = _wave_row(committing_db, wave.id)
            assert (row.status, row.deferred_context_ids) == ("running", [busy_cid])
            assert (row.asked_count, row.attached_count) == (0, 1)
            (untouched,) = _jobs_of(committing_db, busy_cid)
            assert (untouched.id, untouched.status, untouched.wave_id) == (stale.id, "pending", None)
            (joined,) = _jobs_of(committing_db, free_cid)
            assert (joined.id, joined.wave_id) == (live.id, wave.id)
        finally:
            holder.rollback()
            holder.close()

        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        row = _wave_row(committing_db, wave.id)
        assert (row.deferred_context_ids, row.asked_count, row.attached_count) == ([], 1, 1)
        old, new = _jobs_of(committing_db, busy_cid)
        assert (old.id, old.status, old.cancel_reason) == (stale.id, "cancelled", "input_changed")
        assert (new.status, new.wave_id) == ("pending", wave.id)

    def test_the_wave_row_is_locked_in_a_mode_compatible_with_an_attempt_insert(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Вставка попытки со ссылкой на волну берёт `KEY SHARE` её строки. С `FOR UPDATE` тик
        пропустил бы волну (`SKIP LOCKED`), с `FOR NO KEY UPDATE` — завершает."""
        _, wave, (job,) = _wave_with_jobs(committing_db, committing_factories, ["error"])
        holder = committing_session_factory()
        try:
            attempt = _make_attempt(holder, job.id)
            attempt.wave_id = wave.id
            holder.flush()

            finished = finish_waves(committing_session_factory, settings=_settings())
        finally:
            holder.rollback()
            holder.close()

        assert finished == 1


# ---------------------------------------------------------------------------
#  Журнал: wave_id записи (§7.1)
# ---------------------------------------------------------------------------

_JOURNAL_SETTINGS = S.model_copy(update={"SEMANTIC_AUTO_ACCEPT_THRESHOLD": _THRESHOLD})


def _process(factory, family_id):
    client = _FakeClient(_response(_answer(family_id)))
    assert process_one(factory, client, settings=_JOURNAL_SETTINGS, clock=lambda: _now() + dt.timedelta(hours=1)) is True


class TestJournalWaveId:
    def test_the_answer_of_the_wave_generation_carries_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = worker_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id)
        _in_wave(committing_db, scene.jobs[0], wave)
        committing_db.commit()

        _process(committing_session_factory, scene.family.id)

        (record,) = _journal(committing_db, cid)
        assert record.payload["wave_id"] == wave.id

    def test_the_answer_after_retry_job_has_a_null_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = worker_scene(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id)
        job = scene.jobs[0]
        job.status, job.last_error_class = "error", "x"
        _in_wave(committing_db, job, wave)
        committing_db.commit()
        retry_job(committing_db, job_id=job.id, actor_id=scene.user.id)
        committing_db.commit()

        _process(committing_session_factory, scene.family.id)

        (record,) = _journal(committing_db, cid)
        assert record.payload["wave_id"] is None
        assert _reload(committing_db, SemanticJob, job.id).wave_id == wave.id

    def test_the_answer_after_a_revival_has_a_null_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _two_families(committing_db, committing_factories)
        (cid,) = scene.context_ids
        wave = _running_wave(committing_db, scene.unit_id)
        decided = _published(
            committing_db, cid, family_id=scene.family_b.id, decision="accepted",
            decided_by=scene.user.id,
        )
        job = committing_db.get(SemanticJob, decided.job_id)
        _in_wave(committing_db, job, wave)
        assert revive_answered_suggestion_job(committing_db, cid) == 1
        committing_db.commit()

        _process(committing_session_factory, scene.family.id)

        (record,) = _journal(committing_db, cid)
        assert record.payload["wave_id"] is None


# ---------------------------------------------------------------------------
#  Третья ветка SemanticRunner
# ---------------------------------------------------------------------------

class TestRunnerWavesBranch:
    def _recording(self, monkeypatch):
        calls: list[dt.datetime] = []
        monkeypatch.setattr(
            runner_module, "tick_waves",
            lambda factory, *, settings, now: calls.append(now) or TickReport(0, 0, 0),
        )
        return calls

    def test_the_first_call_only_assigns_the_due_time_and_the_tick_runs_when_it_comes(
        self, committing_session_factory, monkeypatch
    ):
        clock = _Clock()
        runner = _runner(committing_session_factory, clock, SEMANTIC_WAVE_TICK_S=30)
        calls = self._recording(monkeypatch)

        runner._waves_if_due()
        clock.advance(29)
        runner._waves_if_due()
        assert calls == []

        clock.advance(1)
        runner._waves_if_due()
        clock.advance(29)
        runner._waves_if_due()
        clock.advance(1)
        runner._waves_if_due()

        assert calls == [_T0 + dt.timedelta(seconds=30), _T0 + dt.timedelta(seconds=60)]

    def test_a_tick_in_progress_is_not_started_a_second_time_by_another_thread(
        self, committing_session_factory, monkeypatch
    ):
        clock = _Clock()
        runner = _runner(committing_session_factory, clock, SEMANTIC_WAVE_TICK_S=30)
        runner._waves_if_due()
        clock.advance(30)
        inside, release = threading.Event(), threading.Event()
        calls: list[int] = []

        def slow_tick(factory, *, settings, now):
            calls.append(1)
            inside.set()
            assert release.wait(30)
            return TickReport(0, 0, 0)

        monkeypatch.setattr(runner_module, "tick_waves", slow_tick)
        first = threading.Thread(target=runner._waves_if_due, daemon=True)
        first.start()
        assert inside.wait(30)

        runner._waves_if_due()  # второй поток: срок уже назначен вперёд

        release.set()
        first.join(30)
        assert not first.is_alive()
        assert calls == [1]

    def test_zero_tick_interval_switches_the_waves_off(
        self, committing_session_factory, monkeypatch
    ):
        clock = _Clock()
        runner = _runner(committing_session_factory, clock, SEMANTIC_WAVE_TICK_S=0)
        calls = self._recording(monkeypatch)

        runner._waves_if_due()
        clock.advance(10_000)
        runner._waves_if_due()

        assert calls == []

    def test_a_failing_tick_does_not_escape_the_loop_step_and_the_next_one_still_runs(
        self, committing_session_factory, monkeypatch, caplog
    ):
        clock = _Clock()
        runner = _runner(committing_session_factory, clock, SEMANTIC_WAVE_TICK_S=30)
        attempts: list[int] = []

        def boom(*_a, **_kw):
            attempts.append(1)
            raise RuntimeError("tick failed")

        monkeypatch.setattr(runner_module, "tick_waves", boom)

        with caplog.at_level(logging.ERROR, logger="services.semantic_runner"):
            runner._waves_if_due()
            clock.advance(30)
            runner._waves_if_due()
            clock.advance(30)
            runner._waves_if_due()

        assert attempts == [1, 1]
        assert len(caplog.records) == 2

    def test_a_due_wave_starts_through_the_runner(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _two_families(committing_db, committing_factories)
        committing_db.execute(
            sa.update(FamilyWave).where(FamilyWave.status == "waiting").values(due_at=_T0)
        )
        committing_db.commit()
        clock = _Clock()
        runner = _runner(committing_session_factory, clock, SEMANTIC_WAVE_TICK_S=30)

        runner._waves_if_due()
        clock.advance(30)
        runner._waves_if_due()

        committing_db.expire_all()
        wave = committing_db.execute(
            sa.select(FamilyWave).where(FamilyWave.unit_id == scene.unit_id)
        ).scalar_one()
        assert wave.status == "running"
