"""Расширение суженной волны по сигналу контроля, передача остатка с переносом полноты (спека
`2026-12-10-wave-scope-design.md` §4.1-§4.3, §12: сцены 3, 4, 11, 12, 21, 22, 26, 27). Тик идёт
штатным `finish_waves` / `tick_waves`; барьер сцены 26 — подменой `_wave_is_held` (шаг «держит ли»).
Данные вымышлены."""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

import services.family_waves as family_waves
from models import (
    FamilySuggestion,
    FamilyWave,
    FamilyWaveMember,
    SemanticJob,
    SemanticJobAttempt,
)
from services.family_waves import expand_wave, expansion_signal, finish_waves, launch_deferred, tick_waves
from tests.integration.test_semantic_queue_decisions import _make_attempt, _rendered
from tests.integration.test_waves_launch import _answer_of, _job_in, _wave
from tests.integration.test_waves_tick import (
    _in_wave,
    _jobs_of,
    _now,
    _settings,
    _wave_row,
)
from tests.integration.test_work_variants_family_change import (
    _bind_source,
    _pin_binding,
    _two_families,
)
from tests.snapshot_helpers import put_snapshot

pytestmark = pytest.mark.integration

_TITLES = ("Контроль", "Задетая", "Остаток 1", "Остаток 2", "Вне состава")


# ---------------------------------------------------------------------------
#  Помощники сцены
# ---------------------------------------------------------------------------

def _wave_row_of(db, unit_id, *, scope, scope_reason=None, **extra) -> FamilyWave:
    """Идущая волна единицы с нужным охватом; ждущая волна единицы убрана (на неё ничто не ссылается)."""
    db.execute(
        sa.delete(FamilyWave).where(
            FamilyWave.status == "waiting",
            FamilyWave.unit_id.is_(None) if unit_id is None else FamilyWave.unit_id == unit_id,
        )
    )
    values = {
        "unit_id": unit_id, "status": "running", "kind": "auto", "policy_version": 2,
        "edit_event_ids": [], "due_at": _now() - dt.timedelta(hours=1), "started_at": _now(),
        "planned_count": 2, "asked_count": 2, "attached_count": 0, "pinned_count": 0,
        "skipped_answered": 0, "skipped_error": 0, "skipped_declined": 0,
        "scope": scope, "scope_reason": scope_reason, "deferred_context_ids": [],
    }
    if scope == "expanded":
        values.update(expanded_at=_now(), expansion_reason="control")
    values.update(extra)
    wave = FamilyWave(**values)
    db.add(wave)
    db.flush()
    return wave


def _member(db, wave, context_id, role, **extra) -> None:
    db.add(FamilyWaveMember(wave_id=wave.id, context_id=context_id, role=role, **extra))
    db.flush()


def _scene(db, factories, *, scope="narrow", scope_reason=None, control_job="pending"):
    """Единица с контекстами «Контроль» (роль `control`, правленая семья B, задание волны в
    `control_job`), «Задетая» (`touched`, задание в `error`), двумя оставленными (`kept`) и одним вне
    состава волны; все привязаны к семье A, не закреплены. Идущая волна — суженная (или иная)."""
    scene = _two_families(db, factories, titles=_TITLES)
    control, touched, kept_1, kept_2, outside = scene.context_ids
    scene.control, scene.touched = control, touched
    scene.kept, scene.outside = (kept_1, kept_2), outside
    for context_id in scene.context_ids:
        _bind_source(db, scene, context_id, scene.family)
    wave = _wave_row_of(db, scene.unit_id, scope=scope, scope_reason=scope_reason)
    _member(db, wave, control, "control", edited_family_ids=[scene.family_b.id])
    _member(db, wave, touched, "touched")
    for context_id in scene.kept:
        _member(db, wave, context_id, "kept", request_hash=_rendered(db, context_id).request_hash)
    touched_job = _job_in(db, touched, "error", last_error_class="x")
    _in_wave(db, touched_job, wave)
    if control_job is not None:
        scene.control_job = _job_in(db, control, control_job, last_error_class=(
            "x" if control_job == "error" else None
        ))
        _in_wave(db, scene.control_job, wave)
    scene.wave = wave
    return scene


def _record_answer(
    db, wave, context_id, *, answered, context_family, confidence="0.7", job=None
) -> FamilySuggestion:
    """Ответ модели по заданию волны: попытка несёт `wave_id`, подсказка — `answered_family_id` (семья,
    которую назвала модель, или `None` — «нужна новая семья») и `context_family_id`; задание `done`."""
    job = job or _job_in(db, context_id, "pending")
    attempt = _make_attempt(db, job.id)
    attempt.wave_id = wave.id
    put_snapshot(db, job.candidates_hash)
    suggestion = FamilySuggestion(
        context_id=context_id, job_id=job.id, attempt_id=attempt.id, request_hash=job.request_hash,
        candidates_hash=job.candidates_hash,
        family_id=None if answered is None else answered.id,
        new_family_name="Новая семья" if answered is None else None,
        confidence=Decimal(confidence), reason="проверочная причина", is_published=True,
        answered_family_id=None if answered is None else answered.id,
        context_family_id=context_family.id,
    )
    db.add(suggestion)
    db.flush()
    job.wave_id = wave.id
    job.wave_generation = job.retry_generation
    job.status = "done"
    job.result_suggestion_id = suggestion.id
    db.flush()
    return suggestion


def _roles(db, wave_id) -> dict[int, str]:
    db.expire_all()
    return dict(
        db.execute(
            sa.select(FamilyWaveMember.context_id, FamilyWaveMember.role).where(
                FamilyWaveMember.wave_id == wave_id
            )
        ).all()
    )


def _finish(factory) -> int:
    return finish_waves(factory, settings=_settings())


# ---------------------------------------------------------------------------
#  Сигнал и расширение на тике (сцены 3, 4, 11, 12, 27)
# ---------------------------------------------------------------------------

class TestExpansionOnTheTick:
    def test_scene_3_a_confident_answer_into_an_edited_family_expands_the_wave(
        self, committing_session_factory, committing_db, committing_factories
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        answer = _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family
        )
        db.commit()

        finished = _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert finished == 0 and row.status == "running"
        assert (row.scope, row.expansion_reason) == ("expanded", "control")
        assert row.expansion_suggestion_id == answer.id and row.expanded_at is not None
        assert row.expansion_source_wave_id is None
        roles = _roles(db, scene.wave.id)
        assert roles[scene.control] == "control" and roles[scene.touched] == "touched"
        for context_id in (*scene.kept, scene.outside):
            assert roles[context_id] == "expanded"
        assert "kept" not in roles.values()
        members = db.execute(
            sa.select(FamilyWaveMember).where(FamilyWaveMember.wave_id == scene.wave.id)
        ).scalars()
        assert all(member.request_hash is None for member in members)
        for context_id in (*scene.kept, scene.outside):  # поставлены остатком волны
            (job,) = (j for j in _jobs_of(db, context_id) if j.wave_id == scene.wave.id)
            assert job.status == "pending"
        assert row.deferred_context_ids == [] and row.asked_count == 2 + 3

    @pytest.mark.parametrize(("confidence", "expands"), [("0.6", True), ("0.59", False)])
    def test_the_confidence_boundary(
        self, committing_session_factory, committing_db, committing_factories, confidence, expands
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family,
            confidence=confidence,
        )
        db.commit()

        _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert (row.scope == "expanded") is expands
        assert (row.status == "done") is (not expands)

    @pytest.mark.parametrize("answer", ["unedited_family", "new_family", "same_family"])
    def test_scene_4_other_answers_do_not_expand_and_the_wave_finishes(
        self, committing_session_factory, committing_db, committing_factories, answer
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        answered, context_family = {
            "unedited_family": (scene.family_c, scene.family),
            "new_family": (None, scene.family),
            "same_family": (scene.family_b, scene.family_b),  # `answered = context_family`
        }[answer]
        _record_answer(
            db, scene.wave, scene.control, answered=answered, context_family=context_family
        )
        db.commit()

        finished = _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert finished == 1 and (row.status, row.scope) == ("done", "narrow")
        assert row.expanded_at is None and row.expansion_suggestion_id is None
        assert _roles(db, scene.wave.id)[scene.kept[0]] == "kept"
        assert _jobs_of(db, scene.kept[0]) == []

    def test_scene_11_a_confident_answer_that_already_changed_the_family_still_expands(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Автосмена семьи строки ответом контроля до тика сигнал не гасит: сравнение — с
        `context_family_id` подсказки, а не с нынешней семьёй строки."""
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family,
            confidence="0.95",
        )
        _bind_source(db, scene, scene.control, scene.family_b, source="auto_suggestion")
        db.commit()

        _finish(committing_session_factory)

        assert _wave_row(db, scene.wave.id).scope == "expanded"

    @pytest.mark.parametrize("status", ["error", "privacy_hold"])
    def test_scene_12_a_failed_or_held_control_job_neither_holds_nor_expands(
        self, committing_session_factory, committing_db, committing_factories, status
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=status)
        db.commit()

        finished = _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert finished == 1 and (row.status, row.scope) == ("done", "narrow")
        assert _jobs_of(db, scene.kept[0]) == []

    def test_scene_27_a_merge_of_the_named_family_keeps_the_signal(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Слияние переписало `family_id` подсказки (B -> C); сигнал читает `answered_family_id`."""
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        answer = _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family
        )
        db.execute(
            sa.update(FamilySuggestion)
            .where(FamilySuggestion.id == answer.id)
            .values(family_id=scene.family_c.id)
        )
        db.commit()

        _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert row.scope == "expanded" and row.expansion_suggestion_id == answer.id
        db.expire_all()
        assert db.get(FamilySuggestion, answer.id).answered_family_id == scene.family_b.id

    def test_a_context_that_is_not_a_control_row_gives_no_signal(
        self, committing_session_factory, committing_db, committing_factories
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        db.execute(sa.delete(SemanticJob).where(SemanticJob.context_id == scene.touched))
        _record_answer(  # роль `touched`: ответ в правленую семью сигналом не служит
            db, scene.wave, scene.touched, answered=scene.family_b, context_family=scene.family
        )
        _record_answer(
            db, scene.wave, scene.control, answered=scene.family_c, context_family=scene.family
        )
        db.commit()

        _finish(committing_session_factory)

        assert _wave_row(db, scene.wave.id).scope == "narrow"

    def test_an_answer_of_another_wave_gives_no_signal(
        self, committing_session_factory, committing_db, committing_factories
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        other = _wave_row_of(
            db, None, scope="full", scope_reason="policy1", status="done",
            finished_at=_now(), started_at=_now(),
        )
        answer = _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family
        )
        db.get(SemanticJobAttempt, answer.attempt_id).wave_id = other.id
        db.commit()

        _finish(committing_session_factory)

        assert _wave_row(db, scene.wave.id).scope == "narrow"

    def test_a_second_tick_does_not_expand_an_expanded_wave_again(
        self, committing_session_factory, committing_db, committing_factories
    ):
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family
        )
        db.commit()
        _finish(committing_session_factory)
        first = _wave_row(db, scene.wave.id)
        expanded_at, suggestion_id = first.expanded_at, first.expansion_suggestion_id
        roles_before = _roles(db, scene.wave.id)

        _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert (row.expanded_at, row.expansion_suggestion_id) == (expanded_at, suggestion_id)
        assert _roles(db, scene.wave.id) == roles_before

    def test_a_full_wave_does_not_check_the_signal(
        self, committing_session_factory, committing_db, committing_factories
    ):
        db = committing_db
        scene = _scene(db, committing_factories, scope="full", scope_reason="policy1", control_job=None)
        _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family
        )
        db.commit()

        finished = _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert finished == 1 and (row.status, row.scope) == ("done", "full")
        assert row.expansion_reason is None


class TestBarrierBetweenTheSignalAndTheHeldCheck:
    def test_scene_26_the_last_control_answer_committed_after_the_signal_check_expands_the_wave(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Ответ коммитится между шагом (1) «сигнал» и шагом (2) «держит ли»: шаг (2) видит `done`
        задания и не держит волну, шаг (3) видит подсказку - волна расширяется, а не `done`."""
        db = committing_db
        scene = _scene(db, committing_factories, control_job="pending")
        job_id = scene.control_job.id
        db.commit()
        original = family_waves._wave_is_held
        calls = {"n": 0}

        def answer_arrives_first(session, wave, thresholds):
            calls["n"] += 1
            if calls["n"] == 1:
                with committing_session_factory() as other:
                    _record_answer(
                        other, scene.wave, scene.control, answered=scene.family_b,
                        context_family=scene.family, job=other.get(SemanticJob, job_id),
                    )
                    other.commit()
            return original(session, wave, thresholds)

        monkeypatch.setattr(family_waves, "_wave_is_held", answer_arrives_first)

        _finish(committing_session_factory)

        row = _wave_row(db, scene.wave.id)
        assert calls["n"] >= 1
        assert (row.scope, row.status) == ("expanded", "running")
        assert row.expansion_suggestion_id is not None


# ---------------------------------------------------------------------------
#  expansion_signal и expand_wave без тика
# ---------------------------------------------------------------------------

class TestSignalAndExpandOnTheDatabase:
    def test_the_signal_is_the_first_matching_suggestion_by_id(self, db_session, factories):
        scene = _scene(db_session, factories, control_job=None)
        second = scene.kept[0]
        db_session.execute(
            sa.delete(FamilyWaveMember).where(
                FamilyWaveMember.wave_id == scene.wave.id, FamilyWaveMember.context_id == second
            )
        )
        _member(db_session, scene.wave, second, "control", edited_family_ids=[scene.family_b.id])
        first_answer = _record_answer(
            db_session, scene.wave, scene.control, answered=scene.family_b,
            context_family=scene.family,
        )
        _record_answer(
            db_session, scene.wave, second, answered=scene.family_b, context_family=scene.family
        )

        found = expansion_signal(db_session, scene.wave, confidence=Decimal("0.6"))

        assert found == first_answer.id
        assert expansion_signal(db_session, scene.wave, confidence=Decimal("0.71")) is None

    def test_expand_wave_returns_the_added_rows_and_keeps_a_pinned_untouched_row_out(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, control_job=None)
        _answer_of(db_session, scene.outside, scene.family, context_family=scene.family.id)
        _pin_binding(db_session, scene, scene.outside)  # закреплена и не задета: П6.3 её не берёт

        added = expand_wave(
            db_session, scene.wave, reason="control", suggestion_id=None, source_wave_id=None
        )

        assert added == 2  # два бывших `kept`
        roles = _roles(db_session, scene.wave.id)
        assert scene.outside not in roles
        assert {roles[c] for c in scene.kept} == {"expanded"}
        row = _wave_row(db_session, scene.wave.id)
        assert row.deferred_context_ids == sorted(scene.kept)
        assert (row.scope, row.expansion_reason) == ("expanded", "control")

    def test_a_kept_row_that_fell_out_of_the_full_plan_becomes_expanded_but_is_not_asked(
        self, db_session, factories
    ):
        """Строка `kept` закреплена между планом и расширением: роль `expanded` (отметок `kept` у
        расширенной волны нет), но полный план её не берёт - в отложенных её нет."""
        scene = _scene(db_session, factories, control_job=None)
        fallen, still_kept = scene.kept
        _answer_of(db_session, fallen, scene.family, context_family=scene.family.id)
        _pin_binding(db_session, scene, fallen)

        added = expand_wave(
            db_session, scene.wave, reason="control", suggestion_id=None, source_wave_id=None
        )

        roles = _roles(db_session, scene.wave.id)
        assert roles[fallen] == "expanded" and roles[still_kept] == "expanded"
        assert "kept" not in roles.values()
        row = _wave_row(db_session, scene.wave.id)
        assert fallen not in row.deferred_context_ids
        assert set(row.deferred_context_ids) == {still_kept, scene.outside}
        assert added == 3  # обе бывшие `kept` и строка вне состава
        member = db_session.get(FamilyWaveMember, (scene.wave.id, fallen))
        assert member.request_hash is None


# ---------------------------------------------------------------------------
#  Передача остатка и перенос полноты (сцены 21, 22)
# ---------------------------------------------------------------------------

def _giver(db, scene, *, scope, scope_reason=None, force_full=False):
    values = {"force_full": force_full, "deferred_context_ids": list(scene.context_ids),
              "started_at": _now() - dt.timedelta(hours=1)}
    return _wave_row_of(db, scene.unit_id, scope=scope, scope_reason=scope_reason, **values)


def _receiver(db, unit_id, *, scope, scope_reason=None, **extra):
    return _wave_row_of(
        db, unit_id, scope=scope, scope_reason=scope_reason, started_at=_now() + dt.timedelta(minutes=1),
        **extra,
    )


class TestHandOverCarriesCompleteness:
    def _plain_scene(self, db, factories):
        scene = _two_families(db, factories, titles=_TITLES)
        for context_id in scene.context_ids:
            _bind_source(db, scene, context_id, scene.family)
        return scene

    @pytest.mark.parametrize(
        ("scope", "reason", "force_full", "carries"),
        [
            ("expanded", None, False, True),
            ("full", "forced", True, True),
            ("full", "share", False, False),
            ("full", "unit_change", False, False),
            ("narrow", None, False, False),
        ],
    )
    def test_scenes_21_22_a_waiting_wave_takes_force_full_only_from_expanded_or_forced_givers(
        self, db_session, factories, scope, reason, force_full, carries
    ):
        scene = self._plain_scene(db_session, factories)
        giver = _giver(db_session, scene, scope=scope, scope_reason=reason, force_full=force_full)
        waiting = _wave(db_session, scene.unit_id, due_minutes=60)

        launch_deferred(db_session, giver)

        assert _wave_row(db_session, giver.id).released_count == len(scene.context_ids)
        assert _wave_row(db_session, waiting.id).force_full is carries

    def test_a_running_narrow_receiver_expands_as_inherited(self, db_session, factories):
        scene = self._plain_scene(db_session, factories)
        giver = _giver(db_session, scene, scope="expanded")
        receiver = _receiver(db_session, scene.unit_id, scope="narrow")

        launch_deferred(db_session, giver)

        row = _wave_row(db_session, receiver.id)
        assert (row.scope, row.expansion_reason) == ("expanded", "inherited")
        assert row.expansion_source_wave_id == giver.id and row.expansion_suggestion_id is None
        assert set(row.deferred_context_ids) == set(scene.context_ids)
        assert set(_roles(db_session, receiver.id).values()) == {"expanded"}
        assert _wave_row(db_session, giver.id).released_count == len(scene.context_ids)

    @pytest.mark.parametrize("scope", ["full", "expanded"])
    def test_a_full_or_expanded_receiver_is_left_alone(self, db_session, factories, scope):
        scene = self._plain_scene(db_session, factories)
        giver = _giver(db_session, scene, scope="expanded")
        reason = "policy1" if scope == "full" else None
        receiver = _receiver(db_session, scene.unit_id, scope=scope, scope_reason=reason)

        launch_deferred(db_session, giver)

        row = _wave_row(db_session, receiver.id)
        assert row.scope == scope and row.expansion_source_wave_id is None
        assert row.deferred_context_ids == [] and _roles(db_session, receiver.id) == {}

    def test_a_waiting_wave_is_newer_than_a_running_one(self, db_session, factories):
        scene = self._plain_scene(db_session, factories)
        giver = _giver(db_session, scene, scope="expanded")
        running = _receiver(db_session, scene.unit_id, scope="narrow")
        waiting = _wave(db_session, scene.unit_id, due_minutes=60)

        launch_deferred(db_session, giver)

        assert _wave_row(db_session, waiting.id).force_full is True
        assert _wave_row(db_session, running.id).scope == "narrow"

    def test_scene_21_one_tick_expands_hands_the_rest_over_and_the_next_wave_starts_full(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Сквозная сцена: волна расширилась, до отправки остатка новая правка (ждущая волна) -
        остаток передан, у ждущей `force_full`, после её старта `scope = 'full'`, причина `forced`."""
        db = committing_db
        scene = _scene(db, committing_factories, control_job=None)
        _record_answer(
            db, scene.wave, scene.control, answered=scene.family_b, context_family=scene.family
        )
        waiting = _wave(db, scene.unit_id, due_minutes=60)
        db.commit()

        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        giver = _wave_row(db, scene.wave.id)
        assert giver.scope == "expanded" and giver.released_count == 3
        assert giver.deferred_context_ids == [] and giver.asked_count == 2
        assert _wave_row(db, waiting.id).force_full is True
        for context_id in (*scene.kept, scene.outside):
            assert [j for j in _jobs_of(db, context_id) if j.wave_id == scene.wave.id] == []

        db.execute(
            sa.update(FamilyWave).where(FamilyWave.id == waiting.id)
            .values(due_at=_now() - dt.timedelta(minutes=1))
        )
        db.commit()
        tick_waves(committing_session_factory, settings=_settings(), now=_now())

        started = _wave_row(db, waiting.id)
        assert (started.status, started.scope, started.scope_reason) == ("running", "full", "forced")


class TestHandOverKeepsCompletenessWhenTheReceiverIsGone:
    """Передача состоялась, только если принявшая взяла строки (спека охвата §4.3); иначе они
    остаются у отдающей и не теряют полноту. Данные вымышлены."""

    def _scene(self, db, factories):
        scene = _two_families(db, factories, titles=_TITLES)
        for context_id in scene.context_ids:
            _bind_source(db, scene, context_id, scene.family)
        giver = _giver(db, scene, scope="expanded")
        receiver = _receiver(db, scene.unit_id, scope="narrow")
        return scene, giver, receiver

    @pytest.mark.parametrize("gone_after", ["_handed_over", "_receiving_waves"])
    def test_a_receiver_finished_before_the_lock_leaves_the_rows_with_the_giver(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch,
        gone_after,
    ):
        db = committing_db
        scene, giver, receiver = self._scene(db, committing_factories)
        giver_id, receiver_id = giver.id, receiver.id
        db.commit()
        original = getattr(family_waves, gone_after)

        def receiver_finishes_after(*args, **kwargs):
            result = original(*args, **kwargs)
            if result:
                with committing_session_factory() as other:
                    other.execute(
                        sa.update(FamilyWave).where(FamilyWave.id == receiver_id)
                        .values(status="done", finished_at=sa.func.now())
                    )
                    other.commit()
            return result

        monkeypatch.setattr(family_waves, gone_after, receiver_finishes_after)
        launch_deferred(db, db.get(FamilyWave, giver_id))
        db.commit()
        monkeypatch.undo()

        row = _wave_row(db, giver_id)
        assert set(row.deferred_context_ids) == set(scene.context_ids)
        assert row.released_count == 0 and row.status == "running"
        taken = _wave_row(db, receiver_id)
        assert taken.scope == "narrow" and taken.expansion_source_wave_id is None
        assert _roles(db, receiver_id) == {}

        # следующий тик: принявшей нет, отдающая спрашивает строки сама
        launch_deferred(db, db.get(FamilyWave, giver_id))
        db.commit()
        row = _wave_row(db, giver_id)
        assert row.released_count == 0 and row.deferred_context_ids == []
        for context_id in scene.context_ids:
            assert [j for j in _jobs_of(db, context_id) if j.wave_id == giver_id] != []

    def test_a_busy_receiver_is_skipped_without_waiting_and_taken_on_the_next_call(
        self, committing_session_factory, committing_db, committing_factories
    ):
        db = committing_db
        scene, giver, receiver = self._scene(db, committing_factories)
        giver_id, receiver_id = giver.id, receiver.id
        db.commit()

        with committing_session_factory() as other:
            other.execute(
                sa.select(FamilyWave.id).where(FamilyWave.id == receiver_id).with_for_update()
            ).all()
            db.execute(sa.text("SET LOCAL lock_timeout = '3s'"))  # тест не должен виснуть
            launch_deferred(db, db.get(FamilyWave, giver_id))
            db.commit()
            other.rollback()

        row = _wave_row(db, giver_id)
        assert set(row.deferred_context_ids) == set(scene.context_ids)
        assert row.released_count == 0
        for context_id in scene.context_ids:
            assert [j for j in _jobs_of(db, context_id) if j.wave_id == giver_id] == []

        launch_deferred(db, db.get(FamilyWave, giver_id))
        db.commit()

        row = _wave_row(db, giver_id)
        assert row.released_count == len(scene.context_ids) and row.deferred_context_ids == []
        taken = _wave_row(db, receiver_id)
        assert (taken.scope, taken.expansion_reason) == ("expanded", "inherited")
        assert taken.expansion_source_wave_id == giver_id

    def test_a_busy_receiver_found_by_the_recheck_after_the_reconcile_keeps_the_rows(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        """Принявшая появилась во время сверки: первая проверка передачи её не видит, повторная
        (после сверки) видит, круг откатывается, но принявшая занята - строки, отданные повторной
        проверкой, остаются в отложенных отдающей; следующий вызов передаёт их."""
        db = committing_db
        scene = _two_families(db, committing_factories, titles=_TITLES)
        for context_id in scene.context_ids:
            _bind_source(db, scene, context_id, scene.family)
        giver_id = _giver(db, scene, scope="expanded").id
        db.commit()
        holder = committing_session_factory()
        made: dict[str, int] = {}
        real = family_waves.reconcile_semantic_jobs

        def a_receiver_appears_and_is_held(*args, **kwargs):
            if not made:
                with committing_session_factory() as other:
                    made["id"] = _receiver(other, scene.unit_id, scope="narrow").id
                    other.commit()
                holder.execute(
                    sa.select(FamilyWave.id).where(FamilyWave.id == made["id"]).with_for_update()
                ).all()
            return real(*args, **kwargs)

        monkeypatch.setattr(family_waves, "reconcile_semantic_jobs", a_receiver_appears_and_is_held)
        try:
            db.execute(sa.text("SET LOCAL lock_timeout = '3s'"))  # тест не должен виснуть
            launch_deferred(db, db.get(FamilyWave, giver_id))
            db.commit()
        finally:
            holder.rollback()
            holder.close()
        monkeypatch.undo()

        assert made, "сверка не вызывалась: принявшая не появилась"
        row = _wave_row(db, giver_id)
        assert set(row.deferred_context_ids) == set(scene.context_ids)
        assert row.released_count == 0 and row.status == "running"
        for context_id in scene.context_ids:  # круг сверки откачен: заданий отдающей нет
            assert [j for j in _jobs_of(db, context_id) if j.wave_id == giver_id] == []
        assert _wave_row(db, made["id"]).scope == "narrow"

        launch_deferred(db, db.get(FamilyWave, giver_id))
        db.commit()

        row = _wave_row(db, giver_id)
        assert row.released_count == len(scene.context_ids) and row.deferred_context_ids == []
        taken = _wave_row(db, made["id"])
        assert (taken.scope, taken.expansion_reason) == ("expanded", "inherited")
        assert taken.expansion_source_wave_id == giver_id
