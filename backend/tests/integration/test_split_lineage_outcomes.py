"""Исходы ответов модели по родословной: проба, слияние в корень, защита подозрения (спека
разбиения по разделам §5.5 шаги 2-8, §7; критерии 9б, 11, 13, 19).

Сцены строятся настоящим путём (запись автоделения, `apply_values`), ответы модели подставные и
задаются по заголовку группы. Эталоны записаны руками: литералы причин, виды записей журнала,
значения. «Ничего не записано» сверяется снимком всех таблиц, которые пишет автоделение, включая
списки значений параметра, а не одним полем.
"""
from __future__ import annotations

import pytest
import sqlalchemy as sa

import services.auto_split as auto_split
from models import (
    ContextParameterValue,
    FamilyParameter,
    FamilyParameterSchema,
    FamilyParameterValue,
    FamilyValuePart,
)
from services.auto_split import (
    AutoSplitOutcome,
    _probe_answers,
    _protected_values,
    enqueue_auto_split,
    prepare_auto_split,
)
from services.semantic_answer import AnswerSchemaError
from services.split_lineage import lineage_of
from services.split_suspect import dismissal_hash, suspect_due
from services.variant_answer import ValueItem, ValuesAnswer
from services.variant_request import load_values_material, paths_hash_of
from tests.integration.test_simplify_auto_split import (
    _DEEPER_COLUMNS,
    _all_contexts,
    _answers_with_conflict,
    _apply,
    _conflict,
    _context,
    _journal_rows,
    _member_ids,
    _members,
    _prepared,
    _rules,
    _scene,
    _split,
    _state,
    _titles_of,
    _values,
    _write,
)
from tests.integration.test_split_lineage import (
    _action,
    _alive,
    _arm,
    _corpus_scene,
    _nested_scene,
)
from tests.integration.test_work_variants_core import _table_rows
from tests.integration.test_work_variants_schema_life import _jobs
from tests.integration.test_work_variants_worker import S

pytestmark = pytest.mark.integration

#: Корпус 1: «Стены», «Колонны»; корпус 2: «Балки» — три раздела, две части по корпусам.
_THREE = [
    (("Смета", "Корпус 1", "Стены"), 1),
    (("Смета", "Корпус 1", "Колонны"), 1),
    (("Смета", "Корпус 2", "Балки"), 1),
]
#: Две пары разделов под двумя корпусами: четыре группы по разделу, две части по корпусу.
_FOUR = [
    (("Смета", "Корпус 1", "Стены"), 1),
    (("Смета", "Корпус 1", "Балки"), 1),
    (("Смета", "Корпус 2", "Колонны"), 1),
    (("Смета", "Корпус 2", "Плиты"), 1),
]
_LOBBY = [(("Лобби", "Стены"), 1), (("Лобби", "Потолок"), 1)]
_VALUES = ("стены", "колонны", "балки", "плиты")
_BY_CORPUS = {"Корпус 1": "стены", "Корпус 2": "колонны"}
#: Ответ подставного `ask` на любую группу этих сцен (настоящие ответы задаёт тест).
_ANY = {"Стены": "стены", "Колонны": "колонны", "Балки": "балки", "Плиты": "плиты", "Потолок": "потолок"}


# ---------------------------------------------------------------------------
#  Ответы и сцены
# ---------------------------------------------------------------------------

def _v(text):
    return ValueItem(1, "value", text, "name")


def _new(text):
    return ValueItem(1, "new", text, "name")


def _several(*texts, combine="all"):
    return ValueItem(1, "several", None, "path", values=tuple(texts), combine=combine)


_NONE = ValueItem(1, "none", None, None)
_CONFLICT = ValueItem(1, "conflict", None, None)


def _answers(run, by_title):
    """Ответы по запросам групп: `{request_hash: {1: item}}` по заголовку группы."""
    return {
        request_hash: {1: by_title[title]}
        for request_hash, title in _titles_of(run.prepared).items()
    }


def _write_answers(db, scene, run, by_title) -> AutoSplitOutcome:
    return _write(db, scene, (run[0], run[1], _answers(run, by_title)))


def _closed(db, scene):
    db.execute(
        sa.update(FamilyParameter).where(FamilyParameter.id == scene.parameter_id).values(closed=True)
    )
    db.flush()
    db.expire_all()


def _two_parts(db, factories, specs=_THREE, values=_VALUES):
    """Корень R поделён записью A по корпусам на R («Корпус 1») и часть C («Корпус 2»);
    родословная снова «к делению», задание поставлено."""
    scene = _scene(db, factories, specs, values=values)
    assert _split(db, scene, _BY_CORPUS, level=1).status == "split"
    [entry] = _journal_rows(db)
    scene.a = entry.id
    scene.part = next(c for c in _all_contexts(db, scene) if c != scene.ctx)
    _arm(db, scene)
    return scene


def _everything(db):
    """Всё, что пишет автоделение, и списки значений параметра, одним сравнимым значением."""
    state = _state(db)
    for model in (FamilyParameterValue, FamilyParameter, FamilyParameterSchema, FamilyValuePart):
        state[model.__tablename__] = _table_rows(db, model)
    return state


def _kinds_since(db, before_ids):
    return [(row.kind, row.context_id) for row in _journal_rows(db) if row.id not in before_ids]


def _ids(db):
    return {row.id for row in _journal_rows(db)}


def _only_job(db, scene):
    return _jobs(db, "auto_split", context_id=scene.ctx)[-1]


def _suspect_scene(db, factories, specs=_LOBBY, values=("стены", "потолок", "колонны")):
    """Контекст с составным значением «стены + потолок» из путей двух разделов: подсказка
    `'path_suspect'`, задание подозрения поставлено."""
    scene = _scene(db, factories, specs, values=values)
    assert _apply(db, scene, ValuesAnswer(items=(_several("стены", "потолок"),))).applied
    assert _context(db, scene.ctx).variant_split_hint == "path_suspect"
    live = _jobs(db, "auto_split", context_id=scene.ctx)
    for job in live[:-1]:
        job.status, job.cancel_reason = "cancelled", "not_applicable"
    db.flush()
    return scene


def _values_rows(db, context_id):
    db.expire_all()
    return list(
        db.execute(
            sa.select(ContextParameterValue.value_id).where(
                ContextParameterValue.context_id == context_id
            )
        ).scalars()
    )


# ---------------------------------------------------------------------------
#  Проба разрешения (спека §5.5 шаг 2)
# ---------------------------------------------------------------------------

class TestProbe:
    @pytest.mark.parametrize(
        ("closed", "item", "expected"),
        [
            (False, _v("стены"), "definite"),
            (False, _new("Стены"), "definite"),
            (False, _new("Новый вид"), "definite"),
            (False, _new("Колонна"), "definite"),
            (False, _several("стены", "колонны"), "definite"),
            (False, _several("стены", "Новый вид"), "definite"),
            (False, _NONE, "none"),
            (False, _CONFLICT, "conflict"),
            (True, _v("колонны"), "definite"),
            (True, _new("колонны"), "definite"),
            (True, _new("Арка"), "off_list"),
            (True, _several("стены", "колонны"), "definite"),
            (True, _several("стены", "Арка"), "off_list"),
            (True, _NONE, "none"),
            (True, _CONFLICT, "conflict"),
        ],
    )
    def test_the_answer_of_a_group_is_classified_by_what_it_resolves_to(
        self, db_session, factories, closed, item, expected
    ):
        scene = _scene(db_session, factories)
        if closed:
            _closed(db_session, scene)

        kinds = _probe_answers(
            db_session, schema_id=scene.schema.id, context_id=scene.ctx,
            answers={"group": {1: item}}, main=[1],
        )

        assert kinds == {"group": {1: expected}}

    def test_every_group_gets_its_kinds_by_the_hash_of_its_request(self, db_session, factories):
        scene = _scene(db_session, factories)

        kinds = _probe_answers(
            db_session, schema_id=scene.schema.id, context_id=scene.ctx,
            answers={"first": {1: _v("стены")}, "second": {1: _NONE}, "third": {1: _CONFLICT}},
            main=[1],
        )

        assert kinds == {
            "first": {1: "definite"}, "second": {1: "none"}, "third": {1: "conflict"},
        }

    def test_the_savepoint_is_rolled_back_when_the_probe_resolved_everything(
        self, db_session, factories
    ):
        # Побочные записи пробы - добавленное значение, склейка, дубль - не остаются.
        scene = _scene(db_session, factories)
        before, ids = _everything(db_session), _ids(db_session)

        kinds = _probe_answers(
            db_session, schema_id=scene.schema.id, context_id=scene.ctx,
            answers={
                "added": {1: _new("Новый вид")}, "equated": {1: _new("Колонна")},
                "glued": {1: _several("стены", "балки")},
            },
            main=[1],
        )

        assert set(kinds) == {"added", "equated", "glued"}
        assert all(item == {1: "definite"} for item in kinds.values())
        assert _everything(db_session) == before
        assert _ids(db_session) == ids

    def test_the_savepoint_is_rolled_back_when_the_probe_failed(self, db_session, factories):
        scene = _scene(db_session, factories)
        before = _everything(db_session)

        with pytest.raises(AnswerSchemaError):
            _probe_answers(
                db_session, schema_id=scene.schema.id, context_id=scene.ctx,
                answers={
                    "added": {1: _new("Новый вид")}, "outside": {1: _v("нет в списке")},
                },
                main=[1],
            )

        assert _everything(db_session) == before


# ---------------------------------------------------------------------------
#  Защищённые значения (спека §7)
# ---------------------------------------------------------------------------

class TestProtectedValues:
    def test_a_composite_from_two_sections_is_protected_by_ordinal_per_context(
        self, db_session, factories
    ):
        scene = _suspect_scene(db_session, factories)

        protected = _protected_values(
            db_session, lineage_of(db_session, scene.ctx), scene.schema.id
        )

        assert protected == {scene.ctx: frozenset({1})}

    def test_a_context_without_a_suspect_composite_protects_nothing(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert _protected_values(
            db_session, lineage_of(db_session, scene.ctx), scene.schema.id
        ) == {}

    def test_the_dismissal_mark_does_not_lift_the_protection_of_the_value(
        self, db_session, factories
    ):
        # Отметка гасит подсказку, но не меняет самого значения: оно по-прежнему принятый ответ,
        # подозреваемый в склейке (спека §7, при любой причине запуска).
        scene = _suspect_scene(db_session, factories)
        material = load_values_material(db_session, [scene.ctx])[scene.ctx]
        value_id = _values_rows(db_session, scene.ctx)[0]
        _context(db_session, scene.ctx).split_suspect_dismissed = dismissal_hash(
            paths_hash_of(material.paths), [value_id]
        )
        db_session.flush()
        assert suspect_due(db_session, scene.ctx) == frozenset()

        assert _protected_values(
            db_session, lineage_of(db_session, scene.ctx), scene.schema.id
        ) == {scene.ctx: frozenset({1})}


# ---------------------------------------------------------------------------
#  Слияние в корень (критерий 9б)
# ---------------------------------------------------------------------------

class TestMergeBack:
    def test_three_groups_answering_conflict_write_nothing(self, db_session, factories):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        assert len(run[1].groups) == 3
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run, {"Стены": _CONFLICT, "Колонны": _CONFLICT, "Балки": _CONFLICT}
        )

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "conflict_persists",
        )
        assert _everything(db_session) == before
        assert _action(db_session, scene.a).undone_at is None
        assert _only_job(db_session, scene).status == "done"

    def test_one_definite_answer_merges_the_lineage_into_the_root_with_a_merge_back_record(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        original = sorted(_member_ids(db_session, scene.ctx) + _member_ids(db_session, scene.part))
        run = _prepared(db_session, scene, _ANY)
        ids = _ids(db_session)

        outcome = _write_answers(
            db_session, scene, run, {"Стены": _v("стены"), "Колонны": _v("стены"), "Балки": _v("стены")}
        )

        assert (outcome.status, outcome.reason) == ("resolved", None)
        [(kind, root)] = _kinds_since(db_session, ids)
        assert (kind, root) == ("merge_back", scene.ctx)
        record = _action(db_session, outcome.action_id)
        wall = db_session.execute(
            sa.select(FamilyParameterValue.id).where(
                FamilyParameterValue.parameter_id == scene.parameter_id,
                FamilyParameterValue.value == "стены",
            )
        ).scalar_one()
        assert record.kind == "merge_back" and record.undone_at is None
        assert record.payload == {"replaces": [scene.a], "value_ids": [wall], "members": original}
        old = _action(db_session, scene.a)
        assert old.undone_at is not None and old.undone_by is None
        assert old.payload["undo_decision"] == {"by": "auto_resplit", "action_id": record.id}
        assert _alive(db_session, scene) == [scene.ctx]
        assert _member_ids(db_session, scene.ctx) == original
        assert _member_ids(db_session, scene.part) == []
        assert _rules(db_session, scene) == []
        assert _values(db_session, scene.ctx) == [("стены", "path")]
        assert _context(db_session, scene.ctx).variant_split_hint is None
        assert _only_job(db_session, scene).status == "done"

    def test_a_nested_lineage_is_merged_back_with_both_of_its_records_replaced(
        self, db_session, factories
    ):
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        original = sorted(
            i for c in (scene.ctx, scene.part, scene.leaf) for i in _member_ids(db_session, c)
        )
        run = _prepared(db_session, scene, {"Стены": "стены", "Колонны": "стены"})

        outcome = _write_answers(db_session, scene, run, {"Стены": _v("стены"), "Колонны": _v("стены")})

        assert (outcome.status, outcome.reason) == ("resolved", None)
        record = _action(db_session, outcome.action_id)
        assert record.kind == "merge_back" and record.context_id == scene.ctx
        assert record.payload["replaces"] == [scene.a, scene.b]
        assert record.payload["members"] == original
        for old_id in (scene.a, scene.b):
            old = _action(db_session, old_id)
            assert old.undone_at is not None and old.undone_by is None
            assert old.payload["undo_decision"] == {"by": "auto_resplit", "action_id": record.id}
        assert _alive(db_session, scene) == [scene.ctx]

    def test_an_exception_inside_the_merge_leaves_everything_as_it_was(
        self, db_session, factories, monkeypatch
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        before = _everything(db_session)
        real = auto_split._apply_group_values

        def failing(*args, **kwargs):
            real(*args, **kwargs)
            raise RuntimeError("сбой посреди слияния")

        monkeypatch.setattr(auto_split, "_apply_group_values", failing)

        with pytest.raises(RuntimeError):
            _write_answers(
                db_session, scene, run,
                {"Стены": _v("стены"), "Колонны": _v("стены"), "Балки": _v("стены")},
            )

        assert _everything(db_session) == before
        assert _action(db_session, scene.a).undone_at is None

    def test_one_new_value_outside_the_closed_list_writes_nothing_and_adds_no_value(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        _closed(db_session, scene)
        run = _prepared(db_session, scene, _ANY)
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run, {"Стены": _new("Арка"), "Колонны": _new("Арка"), "Балки": _new("Арка")}
        )

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "conflict_persists",
        )
        assert _everything(db_session) == before
        assert _only_job(db_session, scene).status == "done"

    def test_one_group_with_none_keeps_the_lineage_as_it_is(self, db_session, factories):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run, {"Стены": _NONE, "Колонны": _NONE, "Балки": _NONE}
        )

        assert (outcome.status, outcome.reason) == ("not_split", "conflict_persists")
        assert _everything(db_session) == before


# ---------------------------------------------------------------------------
#  Значение без списка у родословной больше одного контекста (шаг 6)
# ---------------------------------------------------------------------------

class TestValueUnresolved:
    def test_two_groups_with_different_values_one_of_them_off_list_write_nothing(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        _closed(db_session, scene)
        run = _prepared(db_session, scene, _ANY)
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Колонны": _v("колонны"), "Балки": _new("Арка")},
        )

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "value_unresolved",
        )
        assert _everything(db_session) == before
        assert _action(db_session, scene.a).undone_at is None
        assert _only_job(db_session, scene).status == "done"

    def test_a_group_with_none_next_to_a_definite_one_writes_nothing(self, db_session, factories):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run, {"Стены": _v("стены"), "Колонны": _NONE, "Балки": _v("балки")}
        )

        assert (outcome.status, outcome.reason) == ("not_split", "value_unresolved")
        assert _everything(db_session) == before

    def test_a_group_with_a_conflict_answer_stays_for_splitting_and_the_rest_is_rebuilt(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Колонны": _CONFLICT, "Балки": _v("балки")},
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        columns = next(c for c in _alive(db_session, scene) if "Колонны" in _members(db_session, c))
        assert _values(db_session, columns) == [(None, "path_conflict")]
        assert _context(db_session, columns).variant_split_hint == "path_conflict"


def _auto_split_jobs(db, scene):
    return [(j.id, j.status, j.cancel_reason, j.request_hash)
            for j in _jobs(db, "auto_split", context_id=scene.ctx)]


def _with_the_last_done(jobs):
    """Те же задания, у последнего (выполненного сейчас) статус `done`."""
    job_id, _status, _reason, key = jobs[-1]
    return [*jobs[:-1], (job_id, "done", None, key)]


class TestPartLeftForSplittingQueuesTheRoot:
    """Спека §5.2, последний абзац: часть, оставшаяся «к делению», ставит задание корню обычной
    постановкой с дедупликацией — сразу после записи, в той же транзакции."""

    def test_a_conflict_group_next_to_a_new_value_queues_the_job_of_the_new_key(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        executed = _auto_split_jobs(db_session, scene)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Колонны": _CONFLICT, "Балки": _new("Арка")},
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        jobs = _auto_split_jobs(db_session, scene)
        assert jobs[:-1] == _with_the_last_done(executed)
        _job_id, status, cancel_reason, key = jobs[-1]
        assert (status, cancel_reason) == ("pending", None)
        # Список значений параметра вырос — вход модели другой, ключ новый и совпадает с нынешним.
        assert key != executed[-1][3]
        assert key == prepare_auto_split(
            db_session, scene.ctx, level=None, settings=S
        ).rendered.request_hash

    def test_a_conflict_group_next_to_a_listed_value_keeps_the_key_and_queues_nothing(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        executed = _auto_split_jobs(db_session, scene)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Колонны": _CONFLICT, "Балки": _v("балки")},
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert _auto_split_jobs(db_session, scene) == _with_the_last_done(executed)

    def test_a_resplit_with_a_chosen_level_queues_nothing_and_keeps_the_hint(
        self, db_session, factories
    ):
        # «Поправить» (задание с уровнем): уровень выбрал человек, план от ближайшего раздела
        # перекроил бы его платным вызовом — задание после записи не ставится (решение плана 14).
        scene = _scene(db_session, factories, _DEEPER_COLUMNS)
        run = _prepared(db_session, scene, level=2)
        executed = _auto_split_jobs(db_session, scene)

        outcome = _write(
            db_session, scene, (run[0], run[1], _answers_with_conflict(run, {"Колонны"}))
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert _auto_split_jobs(db_session, scene) == _with_the_last_done(executed)
        columns = next(c for c in _alive(db_session, scene) if "Блок А" in _members(db_session, c))
        assert _context(db_session, columns).variant_split_hint == "path_conflict"
        # Постановка вручную от ближайшего раздела по-прежнему возможна: ключ другой.
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is not None

    def test_a_split_without_a_conflict_queues_nothing(self, db_session, factories):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        executed = _auto_split_jobs(db_session, scene)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Колонны": _v("колонны"), "Балки": _new("Арка")},
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert _auto_split_jobs(db_session, scene) == _with_the_last_done(executed)

    @pytest.mark.parametrize(
        ("by_title", "status", "reason"),
        [
            ({"Стены": _v("стены"), "Колонны": _v("стены"), "Балки": _v("стены")}, "resolved", None),
            ({"Стены": _CONFLICT, "Колонны": _CONFLICT, "Балки": _CONFLICT},
             "not_split", "conflict_persists"),
        ],
        ids=["merge_back", "conflict_persists"],
    )
    def test_the_other_outcomes_queue_nothing(
        self, db_session, factories, by_title, status, reason
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        executed = _auto_split_jobs(db_session, scene)

        outcome = _write_answers(db_session, scene, run, by_title)

        assert (outcome.status, outcome.reason) == (status, reason)
        assert _auto_split_jobs(db_session, scene) == _with_the_last_done(executed)


# ---------------------------------------------------------------------------
#  Защита после ответов (критерий 11, сц. 6)
# ---------------------------------------------------------------------------

class TestSamePartitionAfterTheAnswers:
    def test_groups_merged_into_the_present_parts_write_nothing_and_queue_nothing(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories, _FOUR)
        run = _prepared(
            db_session, scene,
            {"Стены": "стены", "Балки": "стены", "Колонны": "колонны", "Плиты": "колонны"},
        )
        assert len(run[1].groups) == 4
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Балки": _v("стены"), "Колонны": _v("колонны"), "Плиты": _v("колонны")},
        )

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "same_partition",
        )
        assert _everything(db_session) == before
        assert _action(db_session, scene.a).undone_at is None
        assert _only_job(db_session, scene).status == "done"
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None


# ---------------------------------------------------------------------------
#  Защита подозрения (критерий 13, сц. 10, спека §7)
# ---------------------------------------------------------------------------

def _other_than_the_marks(state):
    """Состояние без полей контекста, которые пишет неподтверждённая сверка."""
    rows = []
    for row in state["catalog_contexts"]:
        rows.append(
            tuple(
                (name, value) for name, value in row
                if name not in ("variant_split_hint", "split_suspect_dismissed")
            )
        )
    return {**state, "catalog_contexts": rows}


class TestSuspectNotConfirmed:
    @pytest.mark.parametrize(
        "answers",
        [
            {"Стены": _NONE, "Потолок": _NONE},
            {"Стены": _CONFLICT, "Потолок": _CONFLICT},
            {"Стены": _v("стены"), "Потолок": _NONE},
            {"Стены": _NONE, "Потолок": _CONFLICT},
        ],
        ids=["two_none", "two_conflict", "value_and_none", "none_and_conflict"],
    )
    def test_an_unconfirmed_glue_keeps_the_values_drops_the_hint_and_writes_the_mark(
        self, db_session, factories, answers
    ):
        scene = _suspect_scene(db_session, factories)
        material = load_values_material(db_session, [scene.ctx])[scene.ctx]
        composite = _values_rows(db_session, scene.ctx)
        before, ids = _everything(db_session), _ids(db_session)
        run = _prepared(db_session, scene, _ANY)

        outcome = _write_answers(db_session, scene, run, answers)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "suspect_not_confirmed",
        )
        assert _values_rows(db_session, scene.ctx) == composite
        assert _values(db_session, scene.ctx) == [("стены + потолок", "path")]
        context = _context(db_session, scene.ctx)
        assert context.variant_split_hint is None
        assert context.split_suspect_dismissed == dismissal_hash(
            paths_hash_of(material.paths), composite
        )
        assert suspect_due(db_session, scene.ctx) == frozenset()
        assert _ids(db_session) == ids
        assert _other_than_the_marks(_everything(db_session)) == _other_than_the_marks(before)
        assert _only_job(db_session, scene).status == "done"
        assert _all_contexts(db_session, scene) == [scene.ctx]

    def test_a_confirmed_glue_is_split_by_the_ordinary_record(self, db_session, factories):
        scene = _suspect_scene(db_session, factories)
        run = _prepared(db_session, scene, _ANY)

        outcome = _write_answers(
            db_session, scene, run, {"Стены": _v("стены"), "Потолок": _v("потолок")}
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert _action(db_session, outcome.action_id).kind == "split"
        for context in _all_contexts(db_session, scene):
            assert _context(db_session, context).split_suspect_dismissed is None
            assert _context(db_session, context).variant_split_hint is None
        assert sorted(
            _values(db_session, c)[0][0] for c in _alive(db_session, scene)
        ) == ["потолок", "стены"]

    def test_a_several_answer_with_a_part_outside_the_closed_list_is_not_a_confirmation(
        self, db_session, factories
    ):
        scene = _suspect_scene(db_session, factories)
        _closed(db_session, scene)
        material = load_values_material(db_session, [scene.ctx])[scene.ctx]
        composite = _values_rows(db_session, scene.ctx)
        run = _prepared(db_session, scene, _ANY)
        before = _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Потолок": _several("потолок", "Арка")},
        )

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "suspect_not_confirmed",
        )
        assert _values(db_session, scene.ctx) == [("стены + потолок", "path")]
        assert _context(db_session, scene.ctx).variant_split_hint is None
        # Как `none`: отметка «сверка не подтвердила» записана.
        assert _context(db_session, scene.ctx).split_suspect_dismissed == dismissal_hash(
            paths_hash_of(material.paths), composite
        )
        assert _other_than_the_marks(_everything(db_session)) == _other_than_the_marks(before)

    def test_a_conflict_trigger_with_a_none_group_and_nothing_to_protect_behaves_as_before(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        run = _prepared(db_session, scene, _ANY)

        outcome = _write_answers(db_session, scene, run, {"Стены": _v("стены"), "Колонны": _NONE})

        assert (outcome.status, outcome.reason) == ("split", None)
        for context in _all_contexts(db_session, scene):
            assert _context(db_session, context).split_suspect_dismissed is None

    @pytest.mark.parametrize("columns", [_NONE, _CONFLICT], ids=["none", "conflict"])
    def test_a_mixed_lineage_keeps_the_protected_composite_and_writes_no_mark(
        self, db_session, factories, columns
    ):
        # Часть R - настоящий `path_conflict`, часть C - составное из путей двух разделов;
        # группа «Колонны» с членом C ответила неопределённо: причина запуска - `conflict`.
        # Без защиты §7 `none` остановил бы шаг 6, а `conflict` шаг 6 пропускает: родословная
        # была бы переделена, и составное значение части C пропало бы.
        scene = _corpus_scene(db_session, factories)
        part = scene.part
        assert _apply(
            db_session, scene, ValuesAnswer(items=(_several("стены", "колонны"),)), context_id=part
        ).applied
        assert _context(db_session, part).variant_split_hint == "path_suspect"
        assert _apply(db_session, scene, _conflict()).applied
        assert _context(db_session, scene.ctx).variant_split_hint == "path_conflict"
        run = _prepared(db_session, scene, _ANY)
        assert run.prepared.trigger == "conflict"
        composite = _values_rows(db_session, part)
        before = _everything(db_session)

        outcome = _write_answers(db_session, scene, run, {"Стены": _v("стены"), "Колонны": columns})

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "suspect_not_confirmed",
        )
        assert _everything(db_session) == before
        assert _values_rows(db_session, part) == composite
        for context in (scene.ctx, part):
            assert _context(db_session, context).split_suspect_dismissed is None
        assert _context(db_session, part).variant_split_hint == "path_suspect"
        assert _action(db_session, scene.a).undone_at is None
        assert _only_job(db_session, scene).status == "done"


# ---------------------------------------------------------------------------
#  Критерий 19: проба не оставляет записей разрешения
# ---------------------------------------------------------------------------

class TestResolutionRecordsAreWrittenOnce:
    def test_a_rebuild_resolving_with_a_duplicate_writes_exactly_one_equated_record(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        ids = _ids(db_session)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _v("стены"), "Колонны": _new("Колонна"), "Балки": _v("балки")},
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        columns = next(c for c in _alive(db_session, scene) if "Колонны" in _members(db_session, c))
        added = _kinds_since(db_session, ids)
        assert sorted(added) == sorted([("equated", columns), ("split", scene.ctx)])
        [equated] = [
            row for row in _journal_rows(db_session)
            if row.id not in ids and row.kind == "equated"
        ]
        assert equated.payload["text"] == "Колонна"
        assert equated.payload["context_ids"] == [columns]
        assert _values(db_session, columns) == [("колонны", "path")]

    def test_an_unresolved_rebuild_leaves_no_resolution_records_and_no_new_values(
        self, db_session, factories
    ):
        scene = _two_parts(db_session, factories)
        run = _prepared(db_session, scene, _ANY)
        ids, before = _ids(db_session), _everything(db_session)

        outcome = _write_answers(
            db_session, scene, run,
            {"Стены": _new("Колонна"), "Колонны": _NONE, "Балки": _new("Новый вид")},
        )

        assert (outcome.status, outcome.reason) == ("not_split", "value_unresolved")
        assert _kinds_since(db_session, ids) == []
        assert _everything(db_session) == before
        listed = db_session.execute(
            sa.select(FamilyParameterValue.value)
            .where(FamilyParameterValue.parameter_id == scene.parameter_id)
            .order_by(FamilyParameterValue.id)
        ).scalars().all()
        assert listed == list(_VALUES)
