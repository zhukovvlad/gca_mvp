"""План авто-волны по смыслу правки на базе (спека `2026-12-10-wave-scope-design.md` §3, §12: сцены
1, 2, 5, 8, 13, 20, 24, 25, 29, 30, 31): роли строк по реальным снимкам и заданиям, запись состава
волны, число запросов, гонка записи состава со слиянием семей. Данные вымышлены."""
# ruff: noqa: F811 — фикстуры, импортированные из соседних наборов
from __future__ import annotations

import threading
from contextlib import nullcontext

import pytest
import sqlalchemy as sa
from sqlalchemy import event

import services.family_waves as family_waves
import services.work_families as work_families
from config import settings as app_settings
from models import FamilySuggestion, FamilyWave, FamilyWaveMember
from services.family_waves import PlanInputs, current_job_states, launch_wave, plan_roles, plan_wave
from services.semantic_events import record_event
from services.work_families import merge_families
from tests.integration.test_semantic_queue_decisions import (
    _active_family,
    _make_input_changed,
    _published,
    _rendered,
    _simple_context,
)
from tests.integration.test_waves_launch import _answer_of, _job_in, _reload, _wave
from tests.integration.test_waves_race import (
    _now_plus_a_minute,
    _some_other_backend_waits_for_a_lock,
    _Thread,
)
from tests.integration.test_work_variants_family_change import (
    _bind_source,
    _pin_binding,
    _two_families,
    _unpublish,
)
from tests.snapshot_helpers import put_snapshot

pytestmark = pytest.mark.integration


def _cfg(**overrides):
    """Настройки плана: контроль отключён, частыми считаются основы строк больше трети единицы
    (на малой единице порог по умолчанию 0,02 сделал бы частой любую основу)."""
    values = {
        "SEMANTIC_WAVE_CONTROL_SHARE": 0.0,
        "SEMANTIC_WAVE_CONTROL_MIN": 0,
        "SEMANTIC_WAVE_FREQUENT_STEM_SHARE": 0.3,
    }
    values.update(overrides)
    return app_settings.model_copy(update=values)


def _bound(db, scene, context_id, family, *, answered="same", pinned=False):
    """Контекст привязан к `family`; `answered` — семья прошлого ответа (по умолчанию та же),
    `None` — без ответа. Ответ строится по нынешнему списку семей."""
    _bind_source(db, scene, context_id, family)
    if pinned:
        _pin_binding(db, scene, context_id)
    if answered is None:
        return None
    answered_family = family if answered == "same" else answered
    return _answer_of(db, context_id, answered_family, context_family=family.id)


def _roles(db, scene, *, settings=None, **wave_kwargs):
    wave = _wave(db, scene.unit_id, **wave_kwargs)
    plan = plan_wave(db, wave, settings=settings or _cfg())
    return wave, plan


_FILLER_TITLES = tuple(f"Окно {i}" for i in range(1, 7))


def _scene_with(db, factories, specs, *, fillers=_FILLER_TITLES):
    """Сцена: семьи A, B, C единицы M2 и контексты по `specs` (наименование) плюс филлеры — строки с
    семьёй A и ответом на неё. Возвращает сцену; номера контекстов — `scene.context_ids` по порядку
    `specs`, затем филлеры."""
    scene = _two_families(db, factories, titles=tuple(specs) + tuple(fillers))
    scene.named = scene.context_ids[: len(specs)]
    scene.fillers = scene.context_ids[len(specs):]
    return scene


def _answer_fillers(db, scene):
    for context_id in scene.fillers:
        _bound(db, scene, context_id, scene.family)


# ---------------------------------------------------------------------------
#  Сцены по правке справочника
# ---------------------------------------------------------------------------

class TestRolesOnTheDatabase:
    def test_scene_1_a_definition_edit_of_family_b(self, db_session, factories):
        scene = _scene_with(
            db_session, factories,
            ("Двери стальные", "Створка", "Без семьи", "Люки ревизионные"),
        )
        own_b, foreign_asked_b, no_family, searched = scene.named
        a, b = scene.family, scene.family_b
        _bound(db_session, scene, own_b, b)
        _bound(db_session, scene, foreign_asked_b, a, answered=b)
        _bound(db_session, scene, searched, a)
        _answer_fillers(db_session, scene)
        b.definition = "Входит: люки ревизионные"
        db_session.flush()

        wave, plan = _roles(db_session, scene)

        assert plan.scope == "narrow" and plan.scope_reason is None
        assert dict(plan.roles) == {
            own_b: "touched", foreign_asked_b: "touched", no_family: "touched", searched: "search",
        }
        assert plan.context_ids == tuple(sorted(plan.roles))
        assert set(plan.kept) == set(scene.fillers)
        assert plan.control_edits == {}
        # отпечаток `kept` — нынешний запрос строки, а не рендер по списку прошлого ответа
        for context_id, request_hash in plan.kept.items():
            assert request_hash == _rendered(db_session, context_id).request_hash

    def test_the_control_comes_from_the_rest_with_the_edited_families_and_merge_targets(
        self, db_session, factories
    ):
        scene = _scene_with(db_session, factories, ("Двери стальные",))
        (own_b,) = scene.named
        a, b, c = scene.family, scene.family_b, scene.family_c
        _bound(db_session, scene, own_b, b)
        _answer_fillers(db_session, scene)
        b.definition = "Входит: люки ревизионные"
        db_session.flush()
        merged = record_event(
            db_session, event_type="family_merged", family_id=a.id, actor_id=scene.user.id,
            payload={"into_family_id": c.id, "moved_contexts": 0, "source_title": "Старая"},
        )
        wave = _wave(db_session, scene.unit_id)
        wave.edit_event_ids = [merged.id]
        db_session.flush()

        plan = plan_wave(
            db_session, wave,
            settings=_cfg(
                SEMANTIC_WAVE_CONTROL_SHARE=0.5, SEMANTIC_WAVE_CONTROL_MIN=2,
                SEMANTIC_WAVE_CONTROL_MAX=2,
            ),
        )

        controls = {cid for cid, role in plan.roles.items() if role == "control"}
        assert len(controls) == 2 and controls <= set(scene.fillers)
        assert all(plan.control_edits[cid] == {b.id, c.id} for cid in controls)
        assert set(plan.kept) == set(scene.fillers) - controls

    def test_scene_2_a_new_family_searches_by_its_words_and_touches_the_new_family_answer(
        self, db_session, factories
    ):
        scene = _scene_with(
            db_session, factories, ("Перегородка гипсокартонная", "Лист гипсокартонный", "Нужна семья"),
        )
        searched, searched_by_included, asked_new = scene.named
        for context_id in (searched, searched_by_included):
            _bound(db_session, scene, context_id, scene.family)
        _bound(db_session, scene, asked_new, scene.family).answered_family_id = None
        _answer_fillers(db_session, scene)
        db_session.flush()
        _active_family(
            db_session, title="Перегородки", unit_name="M2", actor_id=scene.user.id,
            definition="Входит: гипсокартонные листы",
        )

        _wave_row, plan = _roles(db_session, scene)

        assert dict(plan.roles) == {
            searched: "search", searched_by_included: "search", asked_new: "touched",
        }
        assert set(plan.kept) == set(scene.fillers)

    def test_scene_5_more_than_sixty_percent_is_a_full_wave_exactly_sixty_is_narrow(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=tuple(f"Пол {i}" for i in range(5)))
        contexts = scene.context_ids
        _bound(db_session, scene, contexts[0], scene.family)
        _bound(db_session, scene, contexts[1], scene.family, answered=scene.family_b)
        _wave_row, plan = _roles(db_session, scene)  # без семьи — три из пяти: ровно 60 %
        assert plan.scope == "narrow" and set(plan.roles) == set(contexts[2:])

        scene.family_b.definition = "Входит: другое"  # ответ второй строки предлагал B
        db_session.flush()
        wave = _wave(db_session, scene.unit_id)
        plan = plan_wave(db_session, wave, settings=_cfg())  # четыре из пяти
        assert (plan.scope, plan.scope_reason) == ("full", "share"), dict(plan.roles)
        assert plan.context_ids == tuple(sorted(contexts))  # полный план: все незакреплённые
        assert set(plan.roles.values()) == {"full"} and plan.kept == {}

    def test_scene_8_a_pinned_untouched_row_is_in_no_role_and_never_in_the_control(
        self, db_session, factories
    ):
        scene = _scene_with(db_session, factories, ("Закреплена", "Закреплена про B", "Двери"))
        pinned_plain, pinned_touched, own_b = scene.named
        a, b = scene.family, scene.family_b
        _bound(db_session, scene, pinned_plain, a, pinned=True)
        _bound(db_session, scene, pinned_touched, a, answered=b, pinned=True)
        _bound(db_session, scene, own_b, b)
        _answer_fillers(db_session, scene)
        b.definition = "Входит: люки ревизионные"
        db_session.flush()

        _wave_row, plan = _roles(
            db_session, scene,
            settings=_cfg(
                SEMANTIC_WAVE_CONTROL_SHARE=1.0, SEMANTIC_WAVE_CONTROL_MIN=50,
                SEMANTIC_WAVE_FULL_SHARE=1.0,
            ),
        )

        assert pinned_plain not in plan.roles and pinned_plain not in plan.kept
        assert plan.roles[pinned_touched] == "touched" and plan.pinned_ids == {pinned_touched}
        assert {cid for cid, role in plan.roles.items() if role == "control"} == set(scene.fillers)

    def test_scene_13_a_lifted_exclusion_searches_by_the_lifted_words(self, db_session, factories):
        scene = _scene_with(db_session, factories, ("Люки смотровые", "Двери"))
        searched, own_b = scene.named
        a, b = scene.family, scene.family_b
        b.definition = "Входит: двери. Не входит: люки противопожарные"
        db_session.flush()
        _bound(db_session, scene, searched, a)
        _bound(db_session, scene, own_b, b)
        _answer_fillers(db_session, scene)
        b.definition = "Входит: двери."
        db_session.flush()

        _wave_row, plan = _roles(db_session, scene)

        assert dict(plan.roles) == {searched: "search", own_b: "touched"}

    def test_scene_24_a_dropped_restriction_makes_the_phrase_row_a_candidate(
        self, db_session, factories
    ):
        scene = _scene_with(db_session, factories, ("Алюминиевая дверь входной группы",))
        (phrase_row,) = scene.named
        b = scene.family_b
        b.definition = "Входит: только стальные двери входных групп"
        db_session.flush()
        _bound(db_session, scene, phrase_row, scene.family)
        _answer_fillers(db_session, scene)
        b.definition = "Входит: двери входных групп"
        db_session.flush()

        _wave_row, plan = _roles(db_session, scene)  # контроль отключён: строку он не берёт

        assert dict(plan.roles) == {phrase_row: "search"} and phrase_row not in plan.kept

    def test_scene_25_the_reverse_edit_searches_by_the_added_words_only(self, db_session, factories):
        scene = _scene_with(
            db_session, factories,
            ("Стальная дверь", "Алюминиевая дверь входной группы", "Двери"),
        )
        steel, aluminium, own_b = scene.named
        b = scene.family_b
        b.definition = "Входит: двери входных групп"
        db_session.flush()
        _bound(db_session, scene, steel, scene.family)
        _bound(db_session, scene, aluminium, scene.family)
        _bound(db_session, scene, own_b, b)
        _answer_fillers(db_session, scene)
        b.definition = "Входит: только стальные двери входных групп"
        db_session.flush()

        _wave_row, plan = _roles(db_session, scene)

        assert dict(plan.roles) == {steel: "search", own_b: "touched"}
        assert aluminium in plan.kept

    def test_scene_30_a_phrase_of_frequent_stems_gives_no_candidates(self, db_session, factories):
        scene = _two_families(
            db_session, factories, titles=tuple(f"Двери входные {i}" for i in range(6))
        )
        b = scene.family_b
        b.definition = "Входит: двери входные только"
        db_session.flush()
        for context_id in scene.context_ids:
            _bound(db_session, scene, context_id, scene.family)
        b.definition = "Входит: двери входные"
        db_session.flush()

        _wave_row, plan = _roles(db_session, scene)

        assert plan.roles == {} and set(plan.kept) == set(scene.context_ids)

    def test_a_unit_change_event_makes_a_full_wave_and_force_full_a_forced_one(
        self, db_session, factories
    ):
        scene = _scene_with(db_session, factories, ("Пол",))
        _answer_fillers(db_session, scene)
        _bound(db_session, scene, scene.named[0], scene.family)
        event_row = record_event(
            db_session, event_type="family_updated", family_id=scene.family_b.id,
            actor_id=scene.user.id,
            payload={"changed": [{"field": "unit_id", "from": scene.unit_id, "to": None}]},
        )
        title_edit = record_event(
            db_session, event_type="family_updated", family_id=scene.family_b.id,
            actor_id=scene.user.id,
            payload={"changed": [{"field": "title", "from": "a", "to": "b"}]},
        )
        wave = _wave(db_session, scene.unit_id)

        wave.edit_event_ids = [title_edit.id]
        db_session.flush()
        assert plan_wave(db_session, wave, settings=_cfg()).scope == "narrow"
        wave.edit_event_ids = [title_edit.id, event_row.id]
        db_session.flush()
        plan = plan_wave(db_session, wave, settings=_cfg())
        assert (plan.scope, plan.scope_reason) == ("full", "unit_change")
        assert set(plan.roles.values()) == {"full"} and plan.kept == {}

        wave.edit_event_ids = []
        wave.force_full = True
        db_session.flush()
        plan = plan_wave(db_session, wave, settings=_cfg())
        assert (plan.scope, plan.scope_reason) == ("full", "forced")

    def test_a_revision_plan_is_every_applicable_row_as_full(self, db_session, factories):
        scene = _scene_with(db_session, factories, ("Закреплена",))
        _bound(db_session, scene, scene.named[0], scene.family, pinned=True)
        _answer_fillers(db_session, scene)

        _wave_row, plan = _roles(db_session, scene, kind="revision")

        assert (plan.scope, plan.scope_reason) == ("full", "revision")
        assert plan.context_ids == tuple(sorted(scene.context_ids)) and plan.pinned_ids == frozenset()
        assert set(plan.roles.values()) == {"full"} and plan.kept == {}


# ---------------------------------------------------------------------------
#  Шаг 4 §3.3 и задания нынешнего отпечатка (шаг 1)
# ---------------------------------------------------------------------------

class TestStepFourAndCurrentJobs:
    def test_scene_20_a_title_edited_before_the_wave_is_touched_not_kept(self, db_session, factories):
        scene = _scene_with(db_session, factories, ("Пол старый",))
        (renamed,) = scene.named
        _bound(db_session, scene, renamed, scene.family)
        _answer_fillers(db_session, scene)
        _active_family(  # список изменился: без этого ответы покрывают строки и в состав не входят
            db_session, title="Хрустальные люстры", unit_name="M2", actor_id=scene.user.id,
            definition="Входит: хрустальные люстры",
        )
        _make_input_changed(db_session, renamed)

        _wave_row, plan = _roles(db_session, scene)

        assert dict(plan.roles) == {renamed: "touched"} and set(plan.kept) == set(scene.fillers)

    def test_a_list_and_a_model_changed_together_touch_every_answered_row(self, db_session, factories):
        scene = _scene_with(db_session, factories, ("Пол",))
        _bound(db_session, scene, scene.named[0], scene.family)
        _answer_fillers(db_session, scene)
        scene.family_c.definition = "Входит: что-то новое"
        db_session.flush()

        _wave_row, plan = _roles(
            db_session, scene, settings=_cfg(SEMANTIC_MODEL="anthropic/another-model")
        )

        assert (plan.scope, plan.scope_reason) == ("full", "share")  # ответ другой модели у всех

    @pytest.mark.parametrize(
        "state, role",
        [
            ("pending", "touched"),
            ("running", "touched"),
            ("privacy_hold", "touched"),
            ("error", "touched"),
            ("privacy_declined", "touched"),
            ("unpublished_done", "touched"),
            ("published_done", None),
            ("cancelled_other", "kept"),
            ("none", "kept"),
        ],
    )
    def test_the_job_of_the_current_fingerprint_decides_the_row_before_the_list_is_read(
        self, db_session, factories, state, role
    ):
        scene = _scene_with(db_session, factories, ("Пол",))
        (subject,) = scene.named
        earlier = _bound(db_session, scene, subject, scene.family)
        _answer_fillers(db_session, scene)
        _active_family(  # список изменился, строки прошлого ответа остались нетронутыми
            db_session, title="Хрустальные люстры", unit_name="M2", actor_id=scene.user.id,
            definition="Входит: хрустальные люстры",
        )
        a = scene.family
        if state in ("pending", "running", "privacy_hold"):
            _job_in(db_session, subject, state, unit_id=scene.unit_id)
        elif state == "error":
            _job_in(db_session, subject, "error", unit_id=scene.unit_id, last_error_class="permanent")
        elif state == "privacy_declined":
            _job_in(
                db_session, subject, "cancelled", cancel_reason="privacy_declined",
                unit_id=scene.unit_id,
            )
        elif state == "cancelled_other":
            _job_in(
                db_session, subject, "cancelled", cancel_reason="input_changed",
                unit_id=scene.unit_id,
            )
        elif state in ("unpublished_done", "published_done"):
            _unpublish(db_session, earlier)  # опубликованное предложение на контекст одно
            _published(db_session, subject, family_id=a.id, is_published=state == "published_done")

        _wave_row, plan = _roles(db_session, scene)

        if role is None:
            assert subject not in plan.roles and subject not in plan.kept
        elif role == "kept":
            assert subject in plan.kept and subject not in plan.roles
        else:
            assert plan.roles[subject] == role
        assert set(plan.kept) >= set(scene.fillers)  # вторая строка с тем же ответом и без заданий

    def test_current_job_states_reads_the_pairs_in_one_query_and_covering_beats_open(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Один", "Два", "Три"))
        first, second, third = scene.context_ids
        _job_in(db_session, first, "pending", unit_id=scene.unit_id)
        _published(db_session, second, family_id=scene.family.id)
        hashes = {
            first: _rendered(db_session, first).request_hash,
            second: _rendered(db_session, second).request_hash,
            third: _rendered(db_session, third).request_hash,
        }

        assert current_job_states(db_session, hashes) == {first: "open", second: "covered"}
        assert current_job_states(db_session, {}) == {}

    def test_scene_29_an_answer_unpublished_on_a_transition_comes_back_with_the_wave(
        self, db_session, factories
    ):
        scene = _scene_with(db_session, factories, ("Пол",))
        (returned,) = scene.named
        suggestion = _bound(db_session, scene, returned, scene.family)
        _answer_fillers(db_session, scene)
        _unpublish(db_session, suggestion)  # ответ на A снят при переходе на B; запрос снова A

        wave, plan = _roles(db_session, scene)

        assert dict(plan.roles) == {returned: "touched"}  # покрытые опубликованные строки — вне состава
        assert set(plan.kept) == set() and not set(scene.fillers) & set(plan.roles)
        launch_wave(db_session, wave, plan, source="wave")
        assert _reload(db_session, FamilySuggestion, suggestion.id).is_published is True


# ---------------------------------------------------------------------------
#  Запись состава волны (§2.2, §3.5)
# ---------------------------------------------------------------------------

def _members(db, wave_id):
    db.expire_all()
    return {
        row.context_id: row
        for row in db.execute(
            sa.select(FamilyWaveMember).where(FamilyWaveMember.wave_id == wave_id)
        ).scalars()
    }


class TestMembersWrittenWithTheWave:
    def _scene(self, db_session, factories):
        scene = _scene_with(db_session, factories, ("Двери стальные", "Без семьи"))
        own_b, _no_family = scene.named
        _bound(db_session, scene, own_b, scene.family_b)
        _answer_fillers(db_session, scene)
        scene.family_b.definition = "Входит: люки ревизионные"
        db_session.flush()
        return scene

    def test_a_narrow_wave_writes_scope_policy_roles_kept_and_control(self, db_session, factories):
        scene = self._scene(db_session, factories)
        wave, plan = _roles(
            db_session, scene,
            settings=_cfg(
                SEMANTIC_WAVE_CONTROL_SHARE=0.5, SEMANTIC_WAVE_CONTROL_MIN=2, SEMANTIC_WAVE_CONTROL_MAX=2,
            ),
        )

        launch_wave(db_session, wave, plan, source="wave")

        wave = _reload(db_session, FamilyWave, wave.id)
        assert (wave.scope, wave.scope_reason, wave.policy_version) == ("narrow", None, 2)
        members = _members(db_session, wave.id)
        assert {cid: m.role for cid, m in members.items() if m.role != "kept"} == dict(plan.roles)
        assert {cid: m.request_hash for cid, m in members.items() if m.role == "kept"} == plan.kept
        for context_id, edits in plan.control_edits.items():
            assert members[context_id].edited_family_ids == sorted(edits)
        assert all(
            (m.request_hash is not None) == (m.role == "kept")
            and (m.edited_family_ids is not None) == (m.role == "control")
            for m in members.values()
        )
        assert len(members) == len(scene.context_ids)  # каждая строка единицы рассмотрена

    def test_the_deferred_list_holds_only_the_asked_rows(self, db_session, factories, monkeypatch):
        scene = self._scene(db_session, factories)
        wave, plan = _roles(db_session, scene)
        pending: dict = {}
        original = family_waves.launch_deferred

        def spy(db, wave_row, **kwargs):
            pending["ids"] = list(wave_row.deferred_context_ids)
            return original(db, wave_row, **kwargs)

        monkeypatch.setattr(family_waves, "launch_deferred", spy)
        launch_wave(db_session, wave, plan, source="wave")

        assert pending["ids"] == list(plan.context_ids)
        assert not set(pending["ids"]) & set(plan.kept)

    def test_a_full_wave_writes_the_full_role_and_no_kept_rows(self, db_session, factories):
        scene = self._scene(db_session, factories)
        wave = _wave(db_session, scene.unit_id)
        wave.force_full = True
        db_session.flush()
        plan = plan_wave(db_session, wave, settings=_cfg())

        launch_wave(db_session, wave, plan, source="wave")

        wave = _reload(db_session, FamilyWave, wave.id)
        assert (wave.scope, wave.scope_reason) == ("full", "forced")
        members = _members(db_session, wave.id)
        assert {m.role for m in members.values()} == {"full"} and set(members) == set(plan.context_ids)

    def test_a_revision_writes_the_full_role_for_every_applicable_row(self, db_session, factories):
        scene = self._scene(db_session, factories)
        wave, plan = _roles(db_session, scene, kind="revision")

        launch_wave(db_session, wave, plan, source="unit_reask")

        wave = _reload(db_session, FamilyWave, wave.id)
        assert (wave.scope, wave.scope_reason) == ("full", "revision")
        members = _members(db_session, wave.id)
        assert {m.role for m in members.values()} == {"full"}
        assert set(members) == set(scene.context_ids)


# ---------------------------------------------------------------------------
#  Число запросов и чистота plan_roles
# ---------------------------------------------------------------------------

class TestQueryCount:
    def _count(self, db, wave):
        statements: list[str] = []

        def hook(_conn, _cursor, statement, _params, _ctx, _many):
            statements.append(statement)

        connection = db.connection()
        event.listen(connection, "before_cursor_execute", hook)
        try:
            plan_wave(db, wave, settings=_cfg())
        finally:
            event.remove(connection, "before_cursor_execute", hook)
        return len(statements)

    def test_the_number_of_queries_does_not_depend_on_rows_or_distinct_snapshots(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=tuple(f"Пол {i}" for i in range(20)))
        for context_id in scene.context_ids[:3]:
            _bound(db_session, scene, context_id, scene.family)  # три ответа, снимок один
        wave = _wave(db_session, scene.unit_id)
        small = self._count(db_session, wave)

        for number, context_id in enumerate(scene.context_ids[3:6]):
            # ещё три ответа на разные списки: у каждого свой снимок
            suggestion = _bound(db_session, scene, context_id, scene.family)
            suggestion.candidates_hash = put_snapshot(db_session, f"snapshot-{number}", [])
        db_session.flush()
        many = [
            _simple_context(
                db_session, factories, scene.proposal, unit_id=scene.unit_id, title=f"Кровля {i}"
            )
            for i in range(180)
        ]
        assert len(many) == 180
        big = self._count(db_session, wave)

        assert small == big

    def test_plan_roles_makes_no_database_call(self):
        empty = PlanInputs("auto", False, False, frozenset(), {}, frozenset(), {}, {}, {}, {})
        assert plan_roles(empty, wave_id=1, settings=_cfg()).context_ids == ()


# ---------------------------------------------------------------------------
#  Сцена 31: запись состава против слияния семей
# ---------------------------------------------------------------------------

class TestMembersWriteAgainstMerge:
    def test_phase_a_writes_the_members_while_a_merge_holds_the_contexts_and_waits_for_the_wave(
        self, committing_session_factory, committing_factories, committing_db, monkeypatch
    ):
        """Т1 — слияние: держит контексты источника `FOR UPDATE` и ждёт строку ждущей волны в отметке
        единицы. Т2 — фаза A: держит эту строку и пишет состав с теми же контекстами. Внешний ключ
        на контекст сделал бы здесь цикл (вставка берёт `KEY SHARE` на контексте); без него Т2
        завершается, Т1 после её коммита заводит новую ждущую волну."""
        factory = committing_session_factory
        scene = _two_families(committing_db, committing_factories, titles=("Пол один", "Пол два"))
        for context_id in scene.context_ids:
            _bind_source(committing_db, scene, context_id, scene.family)
        wave_id = _wave(committing_db, scene.unit_id).id
        committing_db.commit()
        marking, go = threading.Event(), threading.Event()
        real_mark = work_families.mark_unit_edited

        def slow_mark(db, unit_id, event_id, *, settings):
            if threading.current_thread().name == "merger":
                marking.set()
                assert go.wait(60), "слияние не отпустили"
            return real_mark(db, unit_id, event_id, settings=settings)

        monkeypatch.setattr(work_families, "mark_unit_edited", slow_mark)

        def merge(db):
            db.execute(sa.text("SET LOCAL lock_timeout = '5s'"))
            return merge_families(
                db, source_family_id=scene.family.id, target_family_id=scene.family_b.id,
                actor_id=scene.user.id,
            )

        def phase_a(db):
            db.execute(sa.text("SET LOCAL lock_timeout = '5s'"))
            return family_waves._start_phase_a(lambda: nullcontext(db), wave_id, _now_plus_a_minute())

        merger = _Thread(factory, merge)
        merger.thread.name = "merger"
        merger.start()
        assert marking.wait(60), "слияние не дошло до отметки единицы"
        writer = _Thread(
            factory, phase_a, gate_match=lambda statement: "INSERT INTO family_wave_members" in statement
        ).start()
        assert writer.gate.reached.wait(30), "фаза A не записала состав"
        assert writer.error is None, writer.error  # с внешним ключом здесь был бы таймаут блокировки
        go.set()
        waited = _some_other_backend_waits_for_a_lock(factory, exclude={writer.pid})
        writer.gate.release.set()
        writer.join()
        merger.join()

        assert waited, "слияние не ждёт строку волны"
        assert writer.error is None and merger.error is None, (writer.error, merger.error)
        with factory() as db:
            started = db.get(FamilyWave, wave_id)
            assert started.status == "running" and started.scope in ("narrow", "full")
            members = _members(db, wave_id)
            assert set(scene.context_ids) <= set(members)
            waiting = db.execute(
                sa.select(FamilyWave).where(
                    FamilyWave.unit_id == scene.unit_id, FamilyWave.status == "waiting"
                )
            ).scalar_one()
            assert waiting.id != wave_id
