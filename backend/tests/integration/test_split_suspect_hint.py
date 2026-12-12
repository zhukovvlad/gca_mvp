"""Подсказка подозрения `'path_suspect'` при записи значений и отметка «сверка не
подтвердила» (спека разбиения по разделам §2, §3.2-§3.3; критерии 1, 2, 4, 15).

Сцена — активная семья с главным параметром «Тип конструкции» и контекстом, чьи члены лежат
под заданными разделами. Ответы модели подставные. Эталоны записаны руками.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest
import sqlalchemy as sa

import services.variant_request as variant_request
import services.work_variants as wv
from models import CatalogContext, ContextParameterValue, FamilyParameter
from services.semantic_reconcile import NO_CAP, reconcile_context_values
from services.split_suspect import dismissal_hash, suspect_due
from services.variant_answer import ValueItem, ValuesAnswer
from services.variant_request import load_values_material, paths_hash_of
from services.work_variants import apply_values
from tests.integration.test_work_variants_core import _world
from tests.integration.test_work_variants_schema_life import (
    _active_world,
    _jobs,
    _paths_hash,
)
from tests.integration.test_work_variants_worker import S

pytestmark = pytest.mark.integration

_LOBBY = [(("Лобби", "Стены"), 1), (("Лобби", "Потолок"), 1)]
_PARTS = ["стены", "потолок"]


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _scene(db, factories, specs=_LOBBY, parts=_PARTS, *, second=None):
    """Контекст под разделами `specs`; параметр 1 — «Тип конструкции» со значениями `parts`,
    `second` (`"main"` или `"secondary"`) добавляет параметр 2 с этой ролью."""
    params = [(1, "Тип конструкции", list(parts))]
    if second is not None:
        params.append((2, "Материал", ["бетон", "кирпич"]))
    world = _world(db, factories, params=tuple(params), path_specs=specs)
    world.family.status = "active"
    if second is not None:
        db.execute(
            sa.update(FamilyParameter)
            .where(FamilyParameter.id == world.parameters[2])
            .values(role=second)
        )
    db.flush()
    return SimpleNamespace(
        world=world, ctx=world.context_id, schema_id=world.schema.id,
        parameter_id=world.parameters[1],
    )


def _several(*values, combine="all", source="path"):
    return ValueItem(1, "several", None, source, values=tuple(values), combine=combine)


def _apply(db, scene, *items, **extra):
    return apply_values(
        db, context_id=scene.ctx, schema_id=scene.schema_id, answer=ValuesAnswer(items=items),
        paths_hash=_paths_hash(db, scene.ctx), guard=None, settings=S, **extra,
    )


def _context(db, scene) -> CatalogContext:
    db.expire_all()
    return db.get(CatalogContext, scene.ctx)


def _live_auto_split(db, scene):
    return [j for j in _jobs(db, "auto_split", context_id=scene.ctx) if j.status == "pending"]


def _row(db, scene) -> ContextParameterValue:
    db.expire_all()
    return db.execute(
        sa.select(ContextParameterValue).where(
            ContextParameterValue.context_id == scene.ctx,
            ContextParameterValue.parameter_id == scene.parameter_id,
        )
    ).scalar_one()


def _paths(db, scene) -> tuple[str, ...]:
    return load_values_material(db, [scene.ctx])[scene.ctx].paths


# ---------------------------------------------------------------------------
#  Критерий 4: ответ `several` из путей разных разделов
# ---------------------------------------------------------------------------

class TestSuspectHint:
    def test_several_from_two_sections_is_a_composite_with_the_suspect_hint_and_a_job(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)

        outcome = _apply(db_session, scene, _several("стены", "потолок"))

        assert outcome.applied
        row = _row(db_session, scene)
        assert row.source == "path"
        assert _context(db_session, scene).variant_split_hint == "path_suspect"
        assert len(_live_auto_split(db_session, scene)) == 1

    def test_an_answer_to_a_secondary_parameter_keeps_the_hint_and_the_job(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, second="secondary")
        _apply(db_session, scene, _several("стены", "потолок"), ValueItem(2, "value", "бетон", "name"))
        assert _context(db_session, scene).variant_split_hint == "path_suspect"

        _apply(
            db_session, scene, ValueItem(2, "value", "кирпич", "name"), requested_ordinals=(2,)
        )

        assert _context(db_session, scene).variant_split_hint == "path_suspect"
        # Строки значений входят в отпечаток задания: новое задание ставится, прежнее сверка
        # закроет при захвате (поведение `enqueue_auto_split` одно для обеих подсказок).
        assert _live_auto_split(db_session, scene)

    def test_the_any_combination_is_caught_like_all(self, db_session, factories):
        scene = _scene(db_session, factories)

        _apply(db_session, scene, _several("стены", "потолок", combine="any"))

        assert _context(db_session, scene).variant_split_hint == "path_suspect"
        assert len(_live_auto_split(db_session, scene)) == 1

    def test_a_correct_glue_names_nothing_literally_and_raises_no_hint(
        self, db_session, factories
    ):
        # Критерий 15 (сц. 4): оба пути под «АПТ и ВПВ», части названы не буквально.
        specs = [
            (("Раздел", "АПТ и ВПВ. Защищаемые помещения"), 1),
            (("Раздел", "АПТ и ВПВ. Насосная станция"), 1),
        ]
        scene = _scene(
            db_session, factories, specs, parts=["пожаротушение", "водопровод"]
        )

        _apply(db_session, scene, _several("пожаротушение", "водопровод"))

        assert _context(db_session, scene).variant_split_hint is None
        assert _live_auto_split(db_session, scene) == []

    def test_the_flag_off_skips_the_suspect_hint_but_not_the_path_conflict(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)

        _apply(db_session, scene, _several("стены", "потолок"), split_suspect=False)
        assert _context(db_session, scene).variant_split_hint is None
        assert _live_auto_split(db_session, scene) == []

        _apply(
            db_session, scene, ValueItem(1, "conflict", None, None), split_suspect=False
        )
        assert _context(db_session, scene).variant_split_hint == "path_conflict"

    def test_a_path_conflict_row_wins_over_the_suspect_one(self, db_session, factories):
        scene = _scene(db_session, factories, second="main")

        _apply(
            db_session, scene, _several("стены", "потолок"), ValueItem(2, "conflict", None, None)
        )

        assert _context(db_session, scene).variant_split_hint == "path_conflict"


# ---------------------------------------------------------------------------
#  Отметка «сверка не подтвердила» (спека §3.3)
# ---------------------------------------------------------------------------

class TestDismissal:
    def _suspected(self, db, factories):
        scene = _scene(db, factories)
        _apply(db, scene, _several("стены", "потолок"))
        assert _context(db, scene).variant_split_hint == "path_suspect"
        scene.value_id = _row(db, scene).value_id
        return scene

    def test_a_mark_with_the_current_hash_silences_the_hint_and_the_job(
        self, db_session, factories
    ):
        scene = self._suspected(db_session, factories)
        paths_hash = paths_hash_of(_paths(db_session, scene))
        _context(db_session, scene).split_suspect_dismissed = dismissal_hash(
            paths_hash, [scene.value_id]
        )
        db_session.flush()
        assert suspect_due(db_session, scene.ctx) == frozenset()

        _apply(db_session, scene, _several("стены", "потолок"))

        assert _context(db_session, scene).variant_split_hint is None
        assert _live_auto_split(db_session, scene) == []

    def test_a_mark_made_for_other_paths_does_not_silence_the_hint(self, db_session, factories):
        scene = self._suspected(db_session, factories)
        paths = _paths(db_session, scene)
        assert len(paths) == 2
        # Отметка поставлена, когда путь был один: путь добавился — хэш другой.
        _context(db_session, scene).split_suspect_dismissed = dismissal_hash(
            paths_hash_of(paths[:1]), [scene.value_id]
        )
        db_session.flush()
        assert suspect_due(db_session, scene.ctx) == frozenset({1})

        _apply(db_session, scene, _several("стены", "потолок"))

        assert _context(db_session, scene).variant_split_hint == "path_suspect"
        assert len(_live_auto_split(db_session, scene)) == 1

    def test_suspect_due_names_the_ordinals_of_the_main_parameters(self, db_session, factories):
        scene = self._suspected(db_session, factories)

        assert suspect_due(db_session, scene.ctx) == frozenset({1})

    def test_the_hash_depends_on_the_paths_and_on_the_values_but_not_on_their_order(self):
        base = dismissal_hash("a" * 64, [3, 5])

        assert len(base) == 64 and set(base) <= set("0123456789abcdef")
        assert base == dismissal_hash("a" * 64, [3, 5]) == dismissal_hash("a" * 64, [5, 3])
        assert base != dismissal_hash("b" * 64, [3, 5])
        assert base != dismissal_hash("a" * 64, [3, 6])
        assert base != dismissal_hash("a" * 64, [3])

    def test_clearing_the_variant_clears_the_mark(self, db_session, factories):
        scene = self._suspected(db_session, factories)
        _context(db_session, scene).split_suspect_dismissed = "f" * 64
        db_session.flush()

        wv.clear_variant(db_session, context_id=scene.ctx)

        context = _context(db_session, scene)
        assert (context.variant_split_hint, context.split_suspect_dismissed) == (None, None)


# ---------------------------------------------------------------------------
#  Критерий 2: смена текста промпта не плодит заданий значений
# ---------------------------------------------------------------------------

def test_a_prompt_text_change_creates_no_more_values_jobs_than_no_change(
    db_session, factories, monkeypatch
):
    def reconcile(*contexts):
        return reconcile_context_values(db_session, list(contexts), cap=NO_CAP, source="operation")

    plain_a, plain_b = (_active_world(db_session, factories) for _ in range(2))
    pending, held = (_active_world(db_session, factories) for _ in range(2))

    # Без смены текста: каждому контексту — одно задание.
    baseline = reconcile(plain_a.context_id, plain_b.context_id)
    assert baseline.created == 2

    # Со сменой: задания поставлены при прежнем тексте, одно из них удержано приватностью.
    monkeypatch.setattr(variant_request, "VALUES_PROMPT", "прежний текст промпта")
    assert reconcile(pending.context_id, held.context_id).created == 2
    [old_pending] = _jobs(db_session, "context_values", context_id=pending.context_id)
    [old_held] = _jobs(db_session, "context_values", context_id=held.context_id)
    old_held.status = "privacy_hold"
    old_held.privacy_matches = [{"match": "x"}]
    db_session.flush()
    monkeypatch.undo()

    changed = reconcile(pending.context_id, held.context_id)

    assert changed.created == baseline.created
    db_session.expire_all()
    assert (old_pending.status, old_pending.cancel_reason) == ("cancelled", "input_changed")
    assert (old_held.status, old_held.cancel_reason) == ("cancelled", "stale_hold")
    for context_id in (pending.context_id, held.context_id):
        fresh = [
            j for j in _jobs(db_session, "context_values", context_id=context_id)
            if j.id not in (old_pending.id, old_held.id)
        ]
        assert [j.status for j in fresh] == ["pending"]


def test_a_prompt_text_change_asks_the_same_contexts_as_no_change(
    db_session, factories, monkeypatch
):
    # Ревью задачи 3: то же состояние (отвеченный, ждущий, удержанный, новый контекст) сверяется
    # дважды — без смены текста и со сменой. Отвеченный не спрашивается ни там, ни там; живых
    # заданий значений у каждого контекста столько же; лишние созданные — ровно замены снятых.
    def reconcile(*contexts):
        return reconcile_context_values(db_session, list(contexts), cap=NO_CAP, source="operation")

    def scene():
        answered, pending, held, fresh = (_active_world(db_session, factories) for _ in range(4))
        items = tuple(
            ValueItem(ordinal, "value", min(t for (o, t) in answered.values if o == ordinal), "name")
            for ordinal in sorted(answered.parameters)
        )
        outcome = apply_values(
            db_session, context_id=answered.context_id, schema_id=answered.schema.id,
            answer=ValuesAnswer(items=items), paths_hash=_paths_hash(db_session, answered.context_id),
            guard=None, settings=S,
        )
        assert outcome.applied
        assert reconcile(pending.context_id, held.context_id).created == 2
        [job] = _jobs(db_session, "context_values", context_id=held.context_id)
        job.status = "privacy_hold"
        job.privacy_matches = [{"match": "x"}]
        db_session.flush()
        return {"answered": answered.context_id, "pending": pending.context_id,
                "held": held.context_id, "fresh": fresh.context_id}

    def live(context_id):
        return sum(
            j.status in ("pending", "privacy_hold", "running")
            for j in _jobs(db_session, "context_values", context_id=context_id)
        )

    plain_scene = scene()
    plain = reconcile(*plain_scene.values())

    monkeypatch.setattr(variant_request, "VALUES_PROMPT", "прежний текст промпта")
    changed_scene = scene()
    monkeypatch.undo()
    changed = reconcile(*changed_scene.values())

    expected = {"answered": 0, "pending": 1, "held": 1, "fresh": 1}
    assert {name: live(ctx) for name, ctx in plain_scene.items()} == expected
    assert {name: live(ctx) for name, ctx in changed_scene.items()} == expected
    assert _jobs(db_session, "context_values", context_id=changed_scene["answered"]) == []
    assert (plain.created, changed.created) == (1, 3)


def test_the_auto_split_hints_are_the_hints_the_schema_allows():
    # Ревью задачи 3: `SPLIT_HINTS` автоделения и CHECK подсказки — один набор.
    from models import VARIANT_SPLIT_HINTS, _sql_str_list
    from services.auto_split import SPLIT_HINTS

    assert _sql_str_list(SPLIT_HINTS) == VARIANT_SPLIT_HINTS
