"""Родословная деления, ключ задания и переделение одной транзакцией (спека разбиения по
разделам §5, §6; критерии 7, 8, 9, 9а, 9в, 10, 12).

Сцена строится настоящим путём (`test_simplify_auto_split._scene` и запись автоделения): корень
делится записью A по корпусам (уровень от корня), и родословная из двух контекстов получает
подсказку «к делению». Вложенное деление части (запись B на части записи A) собирается из двух
настоящих записей: правило A подменено безвредным предикатом — настоящее перехватило бы строки
части раньше правила B, и сегодняшний выбор правил такую запись не создал бы. Эталоны — литералы:
заголовки, значения, `undo_decision` и виды правил записаны руками.

Гонки идут на сессиях с настоящими коммитами; у сессий и потоков свои пределы времени, чтобы
снятая защита давала красный тест, а не зависание.
"""
from __future__ import annotations

import hashlib
import re
import threading
import time
from contextlib import contextmanager

import pytest
import sqlalchemy as sa

import crud.ai_journal as journal
import services.auto_split as auto_split
import services.semantic_worker as worker
from crud.common import DomainError
from models import (
    CatalogAutoAction,
    CatalogContext,
    ContextMember,
    ContextRoutingRule,
    PositionItem,
    SemanticJob,
    SemanticJobAttempt,
)
from services.auto_split import (
    AutoSplitOutcome,
    auto_split_context,
    close_same_partition,
    enqueue_auto_split,
    prepare_auto_split,
    run_auto_split_job,
)
from services.split_lineage import Lineage, auto_split_key, lineage_of, part_ids
from tests.integration.test_simplify_auto_split import (
    _all_contexts,
    _apply,
    _ask_for,
    _bump_revision_by_a_values_answer,
    _chapter_of,
    _conflict,
    _context,
    _job,
    _journal_rows,
    _member_ids,
    _members,
    _new_estimate_row,
    _new_member,
    _only_auto_split,
    _prepared,
    _rename_chapter,
    _rules,
    _scene,
    _split,
    _split_scene,
    _state,
    _undo,
    _values,
    _write,
)
from tests.integration.test_work_variants_schema_life import _claim, _jobs
from tests.integration.test_work_variants_worker import NOW, S, _response

pytestmark = pytest.mark.integration

_CORPUS = [
    (("Смета", "Корпус 1", "Стены"), 1),
    (("Смета", "Корпус 1", "Колонны"), 1),
    (("Смета", "Корпус 2", "Стены"), 1),
    (("Смета", "Корпус 2", "Колонны"), 1),
]
_BY_CORPUS = {"Корпус 1": "стены", "Корпус 2": "колонны"}
_BY_SECTION = {"Стены": "стены", "Колонны": "колонны"}


# ---------------------------------------------------------------------------
#  Сцены
# ---------------------------------------------------------------------------

def _hint(db, context_id, value="path_conflict"):
    db.execute(
        sa.update(CatalogContext).where(CatalogContext.id == context_id)
        .values(variant_split_hint=value)
    )
    db.flush()
    db.expire_all()


def _run_job(db, context_id, table, *, level=None, calls=None) -> AutoSplitOutcome:
    """Захват очередного задания автоделения и его выполнение подставными ответами."""
    _only_auto_split(db)
    claim = worker.claim_next(db, settings=S, now=NOW)
    assert claim is not None, "задание автоделения не захвачено"
    prepared = prepare_auto_split(db, context_id, level=level, settings=S)
    return run_auto_split_job(
        db, claim=claim, prepared=prepared, ask=_ask_for(prepared, table, calls, context_id),
        settings=S,
    )


def _corpus_scene(db, factories):
    """Корень R поделён записью A по корпусам (уровень от корня): у R «Корпус 1», у части C —
    «Корпус 2»."""
    scene = _scene(db, factories, _CORPUS)
    assert _split(db, scene, _BY_CORPUS, level=1).status == "split"
    [entry] = _journal_rows(db)
    scene.a = entry.id
    scene.part = next(c for c in _all_contexts(db, scene) if c != scene.ctx)
    return scene


def _arm(db, scene, hint="path_conflict"):
    """Корень снова «к делению»: задание родословной поставлено."""
    _hint(db, scene.ctx, hint)
    job_id = enqueue_auto_split(db, context_id=scene.ctx, settings=S)
    assert job_id is not None
    return job_id


def _nested_scene(db, factories):
    """Запись A (R -> R + C) и запись B на её части (C -> C + D): родословная из трёх контекстов."""
    scene = _corpus_scene(db, factories)
    rule_a = _rules(db, scene)[0]
    rule_a.predicate = {"kind": "nearest_chapter_equals", "value": "Корпус 2"}
    db.flush()
    _hint(db, scene.part)
    assert enqueue_auto_split(db, context_id=scene.part, settings=S, level=2) is not None
    outcome = _run_job(db, scene.part, {"Стены": "колонны", "Колонны": "балки"}, level=2)
    assert outcome.status == "split", outcome
    scene.b = outcome.action_id
    scene.leaf = next(
        c for c in _all_contexts(db, scene)
        if c not in (scene.ctx, scene.part) and _context(db, c).archived_at is None
    )
    return scene


def _action(db, action_id) -> CatalogAutoAction:
    db.expire_all()
    return db.get(CatalogAutoAction, action_id)


def _alive(db, scene) -> list[int]:
    return [c for c in _all_contexts(db, scene) if _context(db, c).archived_at is None]


# ---------------------------------------------------------------------------
#  Родословная (спека §5.1)
# ---------------------------------------------------------------------------

class TestLineage:
    def test_a_context_without_records_is_its_own_lineage(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert lineage_of(db_session, scene.ctx) == Lineage(scene.ctx, (scene.ctx,), ())

    def test_single_is_one_context_without_records(self):
        assert Lineage.single(7) == Lineage(root_id=7, context_ids=(7,), action_ids=())

    def test_part_ids_follow_the_groups_of_the_record(self):
        payload = {"groups": [{"context_id": 5}, {"context_id": 3}, {"context_id": 9}]}

        assert part_ids(payload) == [5, 3, 9]
        assert part_ids({}) == []

    def test_nested_records_make_one_lineage_seen_from_any_of_its_contexts(
        self, db_session, factories
    ):
        # Критерий 7: A делит R на R и C, B делит C на C и D.
        scene = _nested_scene(db_session, factories)
        expected = Lineage(
            scene.ctx, tuple(sorted((scene.ctx, scene.part, scene.leaf))),
            tuple(sorted((scene.a, scene.b))),
        )

        for context_id in (scene.ctx, scene.part, scene.leaf):
            assert lineage_of(db_session, context_id) == expected

    def test_a_record_undone_by_a_human_leaves_the_lineage_with_its_parts(
        self, db_session, factories
    ):
        scene = _nested_scene(db_session, factories)
        journal.undo_action(db_session, scene.b, user_id=scene.actor)

        expected = Lineage(
            scene.ctx, tuple(sorted((scene.ctx, scene.part))), (scene.a,)
        )
        assert lineage_of(db_session, scene.ctx) == expected
        assert lineage_of(db_session, scene.part) == expected
        assert lineage_of(db_session, scene.leaf) == Lineage.single(scene.leaf)

    def test_a_part_left_for_splitting_queues_the_job_to_the_root_not_to_itself(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)

        assert _apply(db_session, scene, _conflict(), context_id=scene.part).applied

        [job] = [j for j in _jobs(db_session, "auto_split") if j.status == "pending"]
        assert job.context_id == scene.ctx
        assert _jobs(db_session, "auto_split", context_id=scene.part) == []

    def test_the_job_of_the_lineage_is_one_whichever_context_asks(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        _hint(db_session, scene.part)

        first = enqueue_auto_split(db_session, context_id=scene.part, settings=S)
        again = enqueue_auto_split(db_session, context_id=scene.ctx, settings=S)

        assert first is not None and again is None
        assert [j.context_id for j in _jobs(db_session, "auto_split") if j.status == "pending"] == [
            scene.ctx
        ]

    def test_a_part_with_the_hint_alone_is_enough_for_the_lineage(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        _hint(db_session, scene.part, "path_suspect")

        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)

        assert prepared is not None
        assert prepared.lineage.root_id == scene.ctx
        assert prepared.trigger == "suspect"


# ---------------------------------------------------------------------------
#  Ключ — вход модели (спека §6)
# ---------------------------------------------------------------------------

class TestKey:
    def test_the_key_is_the_sha256_of_the_literal_form(self):
        text = '{"groups":["a","b"],"trigger":"conflict","v":2}'

        assert auto_split_key("conflict", ["b", "a"]) == hashlib.sha256(
            text.encode("utf-8")
        ).hexdigest()

    def test_the_order_of_the_groups_does_not_change_the_key_but_the_trigger_does(self):
        base = auto_split_key("conflict", ["h1", "h2", "h3"])

        assert auto_split_key("conflict", ["h3", "h1", "h2"]) == base
        assert auto_split_key("suspect", ["h1", "h2", "h3"]) != base
        assert auto_split_key("conflict", ["h1", "h2"]) != base

    def test_the_job_key_is_a_function_of_the_group_bodies_and_the_trigger(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        _hint(db_session, scene.ctx, "path_conflict")
        conflict = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        _hint(db_session, scene.ctx, "path_suspect")
        suspect = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)

        hashes = [request.request_hash for request in conflict.requests]
        assert conflict.rendered.request_hash == auto_split_key("conflict", hashes)
        assert suspect.rendered.request_hash == auto_split_key("suspect", hashes)
        assert conflict.rendered.request_hash != suspect.rendered.request_hash

    def test_the_key_has_no_context_numbers_in_it(self, db_session, factories):
        # Тело запроса группы не несёт номеров контекстов, правил и значений: те же члены под
        # теми же путями дают тот же ключ у любого предмета.
        scene = _corpus_scene(db_session, factories)
        _hint(db_session, scene.ctx)
        from_root = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        from_part = prepare_auto_split(db_session, scene.part, level=None, settings=S)

        assert from_root.rendered.request_hash == from_part.rendered.request_hash


# ---------------------------------------------------------------------------
#  Переделение родословной (спека §5.5; критерии 8, 9)
# ---------------------------------------------------------------------------

class TestRebuild:
    def test_the_lineage_is_split_by_the_nearest_section_and_the_old_records_are_undone_by_the_system(
        self, db_session, factories
    ):
        # Критерий 8 (сц. 3).
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)

        outcome = _run_job(db_session, scene.ctx, _BY_SECTION)

        assert (outcome.status, outcome.reason) == ("split", None)
        new = _action(db_session, outcome.action_id)
        assert new.kind == "split" and new.undone_at is None
        assert new.payload["level_basis"] == "nearest"
        assert new.payload["replaces"] == [scene.a, scene.b]
        for old_id in (scene.a, scene.b):
            old = _action(db_session, old_id)
            assert old.undone_at is not None and old.undone_by is None
            assert old.payload["undo_decision"] == {"by": "auto_resplit", "action_id": new.id}
        alive = _alive(db_session, scene)
        assert len(alive) == 2 and scene.ctx in alive
        other = next(c for c in alive if c != scene.ctx)
        assert sorted(_members(db_session, scene.ctx)) == ["Стены"]
        assert sorted(_members(db_session, other)) == ["Колонны"]
        assert len(_member_ids(db_session, scene.ctx)) == 2
        assert len(_member_ids(db_session, other)) == 2
        assert _values(db_session, scene.ctx) == [("стены", "path")]
        assert _values(db_session, other) == [("колонны", "path")]

    def test_the_rules_of_the_old_records_are_gone_and_their_members_are_in_the_new_rules(
        self, db_session, factories
    ):
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)

        outcome = _run_job(db_session, scene.ctx, _BY_SECTION)

        [rule] = _rules(db_session, scene)
        other = next(c for c in _alive(db_session, scene) if c != scene.ctx)
        assert rule.predicate == {"kind": "nearest_chapter_equals", "value": "Колонны"}
        assert (rule.context_id, rule.created_by) == (other, None)
        assert _action(db_session, outcome.action_id).payload["rule_ids"] == [rule.id]
        routed = db_session.execute(
            sa.select(ContextMember.context_id, ContextMember.routed_by, ContextMember.routing_rule_id)
            .where(ContextMember.context_id.in_(_alive(db_session, scene)))
        ).all()
        assert sorted(routed) == sorted(
            [(scene.ctx, "default", None)] * 2 + [(other, "rule", rule.id)] * 2
        )

    def test_the_old_parts_are_merged_into_their_records_contexts_and_archived(
        self, db_session, factories
    ):
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)

        _run_job(db_session, scene.ctx, _BY_SECTION)

        for gone in (scene.part, scene.leaf):
            assert _context(db_session, gone).archived_at is not None
            assert _member_ids(db_session, gone) == []

    def test_a_group_without_a_rule_changes_nothing(self, db_session, factories):
        # Критерий 9: прежние части, правила, значения и записи журнала те же.
        scene = _nested_scene(db_session, factories)
        bucket = _context(db_session, scene.ctx).bucket_id
        last = max(rule.ordinal for rule in _rules(db_session, scene))
        db_session.add(
            ContextRoutingRule(
                bucket_id=bucket, ordinal=last + 1, context_id=scene.ctx, created_by=scene.actor,
                predicate={"kind": "chapter_chain_contains", "value": "Смета"},
            )
        )
        db_session.flush()
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "no_rule",
        )
        assert _state(db_session) == before
        assert _jobs(db_session, "auto_split", context_id=scene.ctx)[-1].status == "done"

    def test_an_exception_inside_the_write_leaves_everything_as_it_was(
        self, db_session, factories, monkeypatch
    ):
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        before = _state(db_session)
        real, calls = auto_split._apply_group_values, []

        def failing(*args, **kwargs):
            calls.append(1)
            if len(calls) == 2:
                raise RuntimeError("сбой посреди записи")
            return real(*args, **kwargs)

        monkeypatch.setattr(auto_split, "_apply_group_values", failing)

        with pytest.raises(RuntimeError):
            _write(db_session, scene, run)

        assert len(calls) == 2
        assert _state(db_session) == before
        for old_id in (scene.a, scene.b):
            assert _action(db_session, old_id).undone_at is None

    def test_one_final_group_of_a_lineage_of_several_contexts_writes_nothing(
        self, db_session, factories
    ):
        # Одна итоговая группа с неопределённым ответом у родословной больше одного контекста:
        # `not_split / conflict_persists`, прежние части, правила, значения и записи не тронуты
        # (определённый ответ - слияние в корень, `test_split_lineage_outcomes`).
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, {"Стены": "стены", "Колонны": "стены"})
        conflict = {1: auto_split.ValueAnswer(1, "conflict", None, None)}
        run = (run[0], run[1], {request_hash: conflict for request_hash in run[2]})
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "conflict_persists",
        )
        assert _state(db_session) == before
        assert _jobs(db_session, "auto_split", context_id=scene.ctx)[-1].status == "done"

    def test_the_new_record_is_written_before_the_old_ones_are_marked(
        self, db_session, factories
    ):
        # Одним UPDATE: `undone_at`, `undone_by = NULL` и маркер — CHECK журнала видит их в
        # одной строке; новая запись к этому моменту уже есть.
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        seen: list[str] = []

        def _tick(_conn, _cursor, statement, *_args, **_kwargs):
            if "catalog_auto_actions" in statement and statement.lstrip().upper().startswith(
                ("INSERT", "UPDATE")
            ):
                seen.append(statement.lstrip().split()[0].upper())

        engine = db_session.get_bind()
        sa.event.listen(engine, "before_cursor_execute", _tick)
        try:
            assert _write(db_session, scene, run).status == "split"
        finally:
            sa.event.remove(engine, "before_cursor_execute", _tick)

        assert seen == ["INSERT", "UPDATE", "UPDATE"]


# ---------------------------------------------------------------------------
#  Применимость под замками (спека §5.2; критерий 9а; Review Focus 1, 4)
# ---------------------------------------------------------------------------

class TestApplicability:
    def test_a_nested_record_undone_by_a_human_with_the_mark_stops_the_job_of_every_context(
        self, db_session, factories
    ):
        # Критерий 9а.
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)

        journal.undo_action(db_session, scene.b, user_id=scene.actor)
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "input_changed", None, "not_applicable",
        )
        assert _state(db_session) == before
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason, job.claim_token) == (
            "cancelled", "not_applicable", None,
        )
        assert _action(db_session, scene.a).undone_at is None
        # Постановка проверяется ПОСЛЕ записи: ждущее задание того же ключа дало бы `None` и
        # у применимой родословной, а отменённое `not_applicable` применимая постановка оживила
        # бы (ключ прежний) — `None` здесь значит именно неприменимость.
        for context_id in (scene.ctx, scene.part, scene.leaf):
            assert enqueue_auto_split(db_session, context_id=context_id, settings=S) is None
        assert [(j.status, j.cancel_reason) for j in _jobs(db_session, "auto_split")
                if j.id == job.id] == [("cancelled", "not_applicable")]

    def test_a_manual_member_of_a_part_makes_the_lineage_inapplicable(self, db_session, factories):
        # Review Focus 4: у части D ручной член.
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        member = _member_ids(db_session, scene.leaf)[0]
        db_session.execute(
            sa.update(ContextMember).where(ContextMember.position_item_id == member)
            .values(routed_by="manual", routing_rule_id=None)
        )
        db_session.flush()
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert _state(db_session) == before
        # После записи задание того же ключа отменено `not_applicable`: применимая постановка
        # оживила бы его, `None` — неприменимость, а не занятый ключ.
        assert enqueue_auto_split(db_session, context_id=scene.leaf, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert _jobs(db_session, "auto_split", context_id=scene.ctx)[-1].status == "cancelled"

    def test_a_locked_record_of_the_lineage_makes_it_inapplicable(self, db_session, factories):
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        mover = factories.UserFactory.create()
        db_session.add(_event(scene.leaf, mover.id))
        db_session.flush()
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert _state(db_session) == before

    def test_another_family_of_the_root_between_the_answers_and_the_write_stops_the_write(
        self, db_session, factories
    ):
        # Замена удалённого случая отпечатка «семья контекста»: семья корня сменилась на
        # семью без действующей схемы — применимость под замками, ничего не записано.
        from tests.integration.test_work_variants_schema import _family

        scene = _corpus_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        other = _family(db_session, status="active", definition="Другая семья")
        _context(db_session, scene.ctx).work_family_id = other.id
        db_session.flush()
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "input_changed", None, "not_applicable",
        )
        assert _state(db_session) == before
        assert _action(db_session, scene.a).undone_at is None

    def test_a_mark_put_by_another_session_between_the_answers_and_the_write_stops_the_write(
        self, committing_session_factory, committing_db, committing_factories
    ):
        # Review Focus 1: барьер после чтения — ответы получены, другая сессия коммитит, запись.
        scene = _corpus_scene(committing_db, committing_factories)
        _arm(committing_db, scene)
        run = _prepared(committing_db, scene, _BY_SECTION)
        committing_db.commit()
        with committing_session_factory() as other:
            other.execute(
                sa.update(CatalogContext).where(CatalogContext.id == scene.part)
                .values(auto_split_blocked_at=sa.func.now(), auto_split_blocked_by=scene.actor)
            )
            other.commit()
        before = _state(committing_db)

        outcome = _write(committing_db, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert _state(committing_db) == before
        assert _action(committing_db, scene.a).undone_at is None

    def test_a_row_moved_by_hand_between_the_answers_and_the_write_stops_the_write(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _corpus_scene(committing_db, committing_factories)
        _arm(committing_db, scene)
        run = _prepared(committing_db, scene, _BY_SECTION)
        member = _member_ids(committing_db, scene.part)[0]
        committing_db.commit()
        with committing_session_factory() as other:
            other.execute(
                sa.update(ContextMember).where(ContextMember.position_item_id == member)
                .values(routed_by="manual", routing_rule_id=None)
            )
            other.commit()
        before = _state(committing_db)

        outcome = _write(committing_db, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert _state(committing_db) == before


def _event(context_id, actor_id):
    from models import SemanticEvent

    return SemanticEvent(
        context_id=context_id, event_type="members_moved", payload={"x": 1}, actor_id=actor_id,
    )


# ---------------------------------------------------------------------------
#  Ответы по запросам, ключ при изменениях входа (спека §5.4; критерий 9в)
# ---------------------------------------------------------------------------

class TestAnswersFollowTheRequests:
    def test_a_row_under_a_path_already_in_the_group_gets_its_part_without_a_second_question(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        claim = worker.claim_next(db_session, settings=S, now=NOW)
        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        calls: list = []
        base = _ask_for(prepared, {"Стены": "стены", "Колонны": "колонны"}, calls, scene.ctx)
        arrivals: list[int] = []

        def ask(request):
            answer = base(request)
            if len(calls) == len(prepared.requests):
                _ctx, position = _new_member(db_session, factories, scene, "Колонны")
                arrivals.append(position)
            return answer

        outcome = run_auto_split_job(
            db_session, claim=claim, prepared=prepared, ask=ask, settings=S
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert len(calls) == 2
        part = next(c for c in _alive(db_session, scene) if c != scene.ctx)
        assert arrivals[0] in _members(db_session, part)["Колонны"]
        assert _values(db_session, part) == [("колонны", "path")]

    def test_a_row_under_a_rare_path_outside_the_first_ten_takes_the_answer_of_its_group(
        self, db_session, factories
    ):
        specs = [(("Смета", "Корпус 1", "Стены"), 2)] + [
            (("Смета", f"Корпус {number}", "Колонны"), 2) for number in range(1, 12)
        ]
        scene = _scene(db_session, factories, specs)
        claim = worker.claim_next(db_session, settings=S, now=NOW)
        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        key = prepared.rendered.request_hash
        calls: list = []
        base = _ask_for(prepared, {"Стены": "стены", "Колонны": "колонны"}, calls, scene.ctx)
        arrivals: list[int] = []

        def ask(request):
            answer = base(request)
            if len(calls) == len(prepared.requests):
                ctx, position = _new_estimate_row(
                    db_session, factories, scene, ("Смета", "Корпус 99", "Колонны")
                )
                assert ctx == scene.ctx
                arrivals.append(position)
            return answer

        outcome = run_auto_split_job(
            db_session, claim=claim, prepared=prepared, ask=ask, settings=S
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert len(calls) == 2 and key == claim.rendered.request_hash
        part = next(c for c in _alive(db_session, scene) if c != scene.ctx)
        assert arrivals[0] in _member_ids(db_session, part)
        assert _values(db_session, part) == [("колонны", "path")]

    def test_a_new_path_inside_the_first_ten_changes_the_key_and_queues_the_new_job(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        claim = worker.claim_next(db_session, settings=S, now=NOW)
        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        calls: list = []
        base = _ask_for(prepared, _BY_SECTION, calls, scene.ctx)

        def ask(request):
            answer = base(request)
            if len(calls) == len(prepared.requests):
                _new_estimate_row(db_session, factories, scene, ("Смета", "Корпус 3", "Колонны"))
            return answer

        outcome = run_auto_split_job(
            db_session, claim=claim, prepared=prepared, ask=ask, settings=S
        )

        assert (outcome.status, outcome.reason) == ("input_changed", "input_changed")
        old, new = _jobs(db_session, "auto_split", context_id=scene.ctx)
        assert (old.status, old.cancel_reason) == ("cancelled", "input_changed")
        assert (new.status, new.claim_token) == ("pending", None)
        current = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        assert new.request_hash == current.rendered.request_hash != old.request_hash

    def test_a_key_that_came_back_revives_the_cancelled_job_instead_of_staying_silent(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        first = _job(db_session, scene)
        chapter_id = _chapter_of(db_session, scene, "Колонны")
        _rename_chapter(db_session, scene, "Колонны")
        run = _prepared(db_session, scene, {"Стены": "стены", "Перегородки": "колонны"})
        first_key = first.request_hash
        assert _write(db_session, scene, run).status == "input_changed"
        db_session.get(PositionItem, chapter_id).job_title_in_proposal = "Колонны"
        db_session.flush()
        _jobs(db_session, "auto_split")  # сброс кэша сессии

        revived = enqueue_auto_split(db_session, context_id=scene.ctx, settings=S)

        assert revived == first.id
        db_session.refresh(first)
        assert first.request_hash == first_key
        assert (first.status, first.cancel_reason, first.retry_generation) == (
            "pending", None, 1,
        )

    def test_each_answer_goes_to_the_group_whose_request_received_it(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        # Ответ подписан отправленным запросом: тела групп поменялись местами при прежнем ключе.
        scene = _scene(committing_db, committing_factories)
        committing_db.commit()
        chapters = {h: _chapter_of(committing_db, scene, h) for h in ("Стены", "Колонны")}
        walls_members = list(_members(committing_db, scene.ctx)["Стены"])
        events: list[str] = []
        real_worker, real_module = worker.prepare_auto_split, auto_split.prepare_auto_split

        def worker_prepare(*args, **kwargs):
            events.append("prepare:worker")
            return real_worker(*args, **kwargs)

        def module_prepare(*args, **kwargs):
            events.append("prepare:module")
            return real_module(*args, **kwargs)

        monkeypatch.setattr(worker, "prepare_auto_split", worker_prepare)
        monkeypatch.setattr(auto_split, "prepare_auto_split", module_prepare)

        class _Client:
            def complete(self, body, *, timeout_s):
                events.append("call")
                text = body["messages"][1]["content"]
                heading = "колонны" if "Колонны" in text else "стены"
                if events.count("call") == 2:
                    with committing_session_factory() as other:
                        other.get(PositionItem, chapters["Стены"]).job_title_in_proposal = "Колонны"
                        other.get(PositionItem, chapters["Колонны"]).job_title_in_proposal = "Стены"
                        other.commit()
                content = (
                    '{"values": [{"ordinal": 1, "kind": "value", "value": "'
                    + heading + '", "source": "path"}]}'
                )
                return _response(content)

        assert worker.process_one(
            committing_session_factory, _Client(), settings=S, clock=lambda: NOW
        ) is True

        last_worker = max(i for i, event in enumerate(events) if event == "prepare:worker")
        assert events[last_worker + 1:] == ["call", "call", "prepare:module"]
        committing_db.expire_all()
        assert _job(committing_db, scene).status == "done"
        assert _member_ids(committing_db, scene.ctx) == sorted(walls_members)
        assert _values(committing_db, scene.ctx) == [("колонны", "path")]
        part = next(c for c in _alive(committing_db, scene) if c != scene.ctx)
        assert _values(committing_db, part) == [("стены", "path")]


# ---------------------------------------------------------------------------
#  Защита до вызова (спека §5.3; критерий 10)
# ---------------------------------------------------------------------------

def _same_partition_scene(db, factories):
    """Корень поделён по разделам, и подсказка вернулась: план совпал с нынешними частями."""
    scene = _split_scene(db, factories)
    _hint(db, scene.ctx)
    assert enqueue_auto_split(db, context_id=scene.ctx, settings=S, revive=True) is not None
    return scene


class TestSamePartition:
    def test_the_plan_equal_to_the_parts_is_marked_without_a_model(self, db_session, factories):
        scene = _same_partition_scene(db_session, factories)

        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)

        assert prepared.same_partition is True
        assert len(prepared.lineage.context_ids) == 2

    def test_a_context_of_one_never_has_a_same_partition(self, db_session, factories):
        scene = _scene(db_session, factories)

        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)

        assert prepared.same_partition is False

    def test_the_claim_closes_the_job_without_a_model_and_without_a_privacy_check(
        self, committing_session_factory, committing_db, committing_factories
    ):
        specs = [(("Смета", "Корпус 2", "Стены"), 2), (("Смета", "Корпус 2", "Ромашка Строй"), 2)]
        scene = _split_scene(
            committing_db, committing_factories, specs,
            {"Стены": "стены", "Ромашка Строй": "колонны"},
        )
        _hint(committing_db, scene.ctx)
        job_id = enqueue_auto_split(
            committing_db, context_id=scene.ctx, settings=S, revive=True
        )
        assert job_id is not None
        committing_factories.ContractorFactory.create(title="ООО «Ромашка Строй»")
        _only_auto_split(committing_db)
        committing_db.commit()
        before = _state(committing_db)
        calls: list = []

        class _Spy:
            def complete(self, body, *, timeout_s):
                calls.append(body)
                raise AssertionError("модель не должна вызываться")

        assert worker.process_one(
            committing_session_factory, _Spy(), settings=S, clock=lambda: NOW
        ) is True

        committing_db.expire_all()
        job = committing_db.get(SemanticJob, job_id)
        assert (job.status, job.claim_token, job.cancel_reason) == ("done", None, None)
        assert job.privacy_matches is None
        assert job.attempts_in_generation == 0
        assert committing_db.execute(
            sa.select(sa.func.count()).select_from(SemanticJobAttempt)
            .where(SemanticJobAttempt.job_id == job_id)
        ).scalar_one() == 0
        assert calls == []
        assert _state(committing_db) == before

    def test_closing_a_same_partition_job_reports_it(self, db_session, factories):
        scene = _same_partition_scene(db_session, factories)
        guard = _claim(db_session, _jobs(db_session, "auto_split", context_id=scene.ctx)[-1])
        before = _state(db_session)

        outcome = close_same_partition(db_session, guard, settings=S)

        assert outcome == AutoSplitOutcome("not_split", None, "same_partition")
        assert _state(db_session) == before
        assert _jobs(db_session, "auto_split", context_id=scene.ctx)[-1].status == "done"

    def test_a_partition_that_stopped_being_the_same_queues_the_job_of_the_current_input(
        self, db_session, factories
    ):
        scene = _same_partition_scene(db_session, factories)
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        guard = _claim(db_session, job)
        generation = job.retry_generation
        _ctx, arrival = _new_member(db_session, factories, scene, "Колонны")
        db_session.execute(
            sa.update(ContextMember).where(ContextMember.position_item_id == arrival)
            .values(context_id=scene.ctx, routed_by="default", routing_rule_id=None)
        )
        db_session.flush()
        before = _state(db_session)

        outcome = close_same_partition(db_session, guard, settings=S)

        assert (outcome.status, outcome.reason) == ("input_changed", "input_changed")
        assert _state(db_session) == before
        db_session.refresh(job)
        assert (job.status, job.cancel_reason, job.retry_generation) == ("pending", None, generation + 1)

    def test_the_run_of_a_same_partition_job_does_not_ask_the_model(self, db_session, factories):
        scene = _same_partition_scene(db_session, factories)
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        guard = _claim(db_session, job)
        prepared = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        claim = type("C", (), {
            "job_id": guard.job_id, "claim_token": guard.claim_token, "rendered": prepared.rendered,
        })()

        def ask(request):
            raise AssertionError("модель не должна вызываться")

        outcome = run_auto_split_job(
            db_session, claim=claim, prepared=prepared, ask=ask, settings=S
        )

        assert outcome == AutoSplitOutcome("not_split", None, "same_partition")
        assert _jobs(db_session, "auto_split", context_id=scene.ctx)[-1].status == "done"


# ---------------------------------------------------------------------------
#  Постановка: ключ (спека §6; критерий 12; решение 10)
# ---------------------------------------------------------------------------

class TestEnqueue:
    def test_after_a_split_the_same_model_input_queues_no_job(self, db_session, factories):
        # Критерий 12 (сц. 9).
        scene = _split_scene(db_session, factories)
        done = _jobs(db_session, "auto_split", context_id=scene.ctx)
        _hint(db_session, scene.ctx)

        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None

        assert [(j.id, j.status) for j in _jobs(db_session, "auto_split", context_id=scene.ctx)] == [
            (done[0].id, "done")
        ]

    def test_a_new_prompt_text_queues_a_job(self, db_session, factories, monkeypatch):
        import services.variant_request as variant_request

        scene = _split_scene(db_session, factories)
        _hint(db_session, scene.ctx)
        monkeypatch.setattr(
            variant_request, "VALUES_PROMPT", variant_request.VALUES_PROMPT + "\nДополнение."
        )

        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is not None

    def test_a_changed_value_list_of_the_schema_queues_a_job(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        _hint(db_session, scene.ctx)
        _bump_revision_by_a_values_answer(db_session, scene, "Колонны")

        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is not None

    def test_revive_returns_a_done_job_of_the_same_key_to_pending(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        _hint(db_session, scene.ctx)
        [done] = _jobs(db_session, "auto_split", context_id=scene.ctx)

        revived = enqueue_auto_split(db_session, context_id=scene.ctx, settings=S, revive=True)

        assert revived == done.id
        db_session.refresh(done)
        assert (done.status, done.retry_generation, done.attempts_in_generation) == (
            "pending", 1, 0,
        )

    def test_a_cancelled_job_with_a_revivable_reason_is_revived_without_the_flag(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        job = _job(db_session, scene)
        job.status, job.cancel_reason = "cancelled", "stale_hold"
        db_session.flush()

        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) == job.id

        db_session.refresh(job)
        assert (job.status, job.cancel_reason, job.retry_generation) == ("pending", None, 1)

    def test_a_cancelled_job_with_another_reason_is_not_revived(self, db_session, factories):
        scene = _scene(db_session, factories)
        job = _job(db_session, scene)
        job.status, job.cancel_reason = "cancelled", "privacy_declined"
        db_session.flush()

        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None

        db_session.refresh(job)
        assert (job.status, job.cancel_reason) == ("cancelled", "privacy_declined")

    def test_a_live_job_of_the_same_key_is_left_alone(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert len(_jobs(db_session, "auto_split", context_id=scene.ctx)) == 1


# ---------------------------------------------------------------------------
#  «Поправить» остаётся в своей области (решение плана 14)
# ---------------------------------------------------------------------------

class TestResplitKeepsItsScope:
    def test_the_resplit_of_a_nested_record_divides_only_its_own_context(
        self, db_session, factories
    ):
        scene = _nested_scene(db_session, factories)
        rule_a = _rules(db_session, scene)[0]
        part_a_before = _members(db_session, scene.ctx)

        journal.resplit_action(db_session, scene.b, user_id=scene.actor, level=2)
        job = _jobs(db_session, "auto_split", context_id=scene.part)[-1]
        assert (job.status, job.split_level) == ("pending", 2)
        outcome = _run_job(db_session, scene.part, {"Стены": "колонны", "Колонны": "балки"}, level=2)

        assert (outcome.status, outcome.reason) == ("split", None)
        new = _action(db_session, outcome.action_id)
        assert (new.context_id, new.payload["level_basis"], new.payload["replaces"]) == (
            scene.part, "root", [],
        )
        assert _action(db_session, scene.a).undone_at is None
        assert _members(db_session, scene.ctx) == part_a_before
        assert db_session.get(ContextRoutingRule, rule_a.id) is not None
        assert _action(db_session, scene.b).undone_at is not None
        assert _action(db_session, scene.b).undone_by == scene.actor

    def test_the_other_live_division_of_the_same_context_is_not_touched(
        self, db_session, factories
    ):
        specs = [
            (("Смета", "Корпус", "Стены"), 1),
            (("Смета", "Корпус", "Колонны"), 1),
            (("Смета", "Корпус", "Балки"), 1),
        ]
        scene = _scene(db_session, factories, specs)
        # B: Колонны уходят в D; Стены и Балки остаются в C (значения Стен и Балок те же).
        outcome_b = _split(
            db_session, scene, {"Стены": "стены", "Колонны": "колонны", "Балки": "стены"}, level=2
        )
        assert outcome_b.status == "split"
        scene.b = outcome_b.action_id
        scene.d = next(c for c in _alive(db_session, scene) if c != scene.ctx)
        # E: Балки уходят в F, Стены остаются.
        _hint(db_session, scene.ctx)
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S, level=2) is not None
        outcome_e = _run_job(db_session, scene.ctx, {"Стены": "стены", "Балки": "балки"}, level=2)
        assert outcome_e.status == "split", outcome_e
        scene.e = outcome_e.action_id
        scene.f = next(c for c in _alive(db_session, scene) if c not in (scene.ctx, scene.d))
        f_members = _member_ids(db_session, scene.f)
        rule_e = _action(db_session, scene.e).payload["rule_ids"]

        journal.resplit_action(db_session, scene.b, user_id=scene.actor, level=2)
        members_of_c = _members(db_session, scene.ctx)
        outcome = _run_job(
            db_session, scene.ctx, {"Стены": "стены", "Колонны": "колонны"}, level=2
        )

        assert sorted(members_of_c) == ["Колонны", "Стены"]  # в плане — только члены C после слияния D
        assert (outcome.status, outcome.reason) == ("split", None)
        assert _action(db_session, scene.e).undone_at is None
        assert _member_ids(db_session, scene.f) == f_members
        assert [r.id for r in _rules(db_session, scene) if r.id in rule_e] == rule_e
        new = _action(db_session, outcome.action_id)
        assert (new.payload["level_basis"], new.payload["replaces"]) == ("root", [])

    def test_the_resplit_plan_holds_only_the_members_of_its_context_and_keeps_the_other_division(
        self, db_session, factories
    ):
        # То же, что выше, но второе деление E собрано руками (`split_context` + запись
        # журнала), а не заданием с уровнем: подготовка сцены не зависит от того, как задание
        # «Поправить» строит родословную, и снятие `Lineage.single` краснеет на самом
        # свойстве — план и запись E, а не на постройке сцены.
        from services.ai_journal import record_action
        from services.context_operations import split_context

        specs = [
            (("Смета", "Корпус", "Стены"), 1),
            (("Смета", "Корпус", "Колонны"), 1),
            (("Смета", "Корпус", "Балки"), 1),
        ]
        scene = _scene(db_session, factories, specs)
        outcome_b = _split(
            db_session, scene, {"Стены": "стены", "Колонны": "колонны", "Балки": "стены"}, level=2
        )
        assert outcome_b.status == "split"
        scene.b = outcome_b.action_id
        beams = _members(db_session, scene.ctx)["Балки"]
        result = split_context(
            db_session, context_id=scene.ctx, position_item_ids=list(beams),
            rule={"kind": "nearest_chapter_equals", "value": "Балки"}, actor_id=None,
        )
        scene.f = result.new_context_id
        scene.e = record_action(
            db_session, kind="split", family_id=scene.family.id, context_id=scene.ctx,
            payload={
                "level": 2, "rule_ids": [result.rule_id], "level_basis": "root", "replaces": [],
                "groups": [
                    {"context_id": scene.ctx, "title": "Стены", "value_ids": [],
                     "members": sorted(_member_ids(db_session, scene.ctx))},
                    {"context_id": scene.f, "title": "Балки", "value_ids": [],
                     "members": sorted(beams)},
                ],
            },
        )
        db_session.flush()
        f_members = _member_ids(db_session, scene.f)
        _hint(db_session, scene.ctx)

        journal.resplit_action(db_session, scene.b, user_id=scene.actor, level=2)
        members_of_c = set(_member_ids(db_session, scene.ctx))
        prepared = prepare_auto_split(db_session, scene.ctx, level=2, settings=S)
        assert {m for g in prepared.plan.groups for m in g.member_ids} == members_of_c
        assert prepared.lineage == Lineage.single(scene.ctx)
        outcome = _run_job(
            db_session, scene.ctx,
            {"Стены": "стены", "Колонны": "колонны", "Балки": "балки"}, level=2,
        )

        assert (outcome.status, outcome.reason) == ("split", None)
        assert _action(db_session, scene.e).undone_at is None
        assert _member_ids(db_session, scene.f) == f_members
        assert db_session.get(ContextRoutingRule, result.rule_id) is not None
        assert _action(db_session, outcome.action_id).payload["replaces"] == []


# ---------------------------------------------------------------------------
#  Порядок замков и гонка (Review Focus 5; решение плана 13)
# ---------------------------------------------------------------------------

@contextmanager
def _row_locks(db):
    """Операторы с блокировкой строк в порядке выполнения."""
    seen: list[str] = []

    def _tick(_conn, _cursor, statement, *_args, **_kwargs):
        if re.search(r"FOR (NO KEY )?UPDATE", statement):
            seen.append(statement)

    engine = db.get_bind()
    sa.event.listen(engine, "before_cursor_execute", _tick)
    try:
        yield seen
    finally:
        sa.event.remove(engine, "before_cursor_execute", _tick)


def _first(seen, table):
    return next(i for i, s in enumerate(seen) if f"FROM {table}" in s)


class TestLockOrder:
    def test_the_manual_undo_takes_the_catalog_the_bucket_then_the_record(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)

        with _row_locks(db_session) as seen:
            _undo(db_session, scene)

        assert (
            _first(seen, "catalog_positions")
            < _first(seen, "context_buckets")
            < _first(seen, "catalog_auto_actions")
        )

    def test_the_manual_resplit_takes_the_catalog_the_bucket_then_the_record(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)

        with _row_locks(db_session) as seen:
            journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=2)

        assert (
            _first(seen, "catalog_positions")
            < _first(seen, "context_buckets")
            < _first(seen, "catalog_auto_actions")
        )

    def test_the_rebuild_takes_the_records_after_the_catalog_and_the_bucket(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)

        with _row_locks(db_session) as seen:
            assert _write(db_session, scene, run).status == "split"

        assert (
            _first(seen, "catalog_positions")
            < _first(seen, "context_buckets")
            < _first(seen, "catalog_auto_actions")
        )

    def test_the_rebuild_locks_the_records_of_the_lineage_in_ascending_order(
        self, db_session, factories, monkeypatch
    ):
        scene = _nested_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        taken: list = []
        real = auto_split._lock_lineage_actions

        def spy(db, lineage):
            taken.append(lineage.action_ids)
            return real(db, lineage)

        monkeypatch.setattr(auto_split, "_lock_lineage_actions", spy)

        assert _write(db_session, scene, run).status == "split"

        assert taken == [tuple(sorted((scene.a, scene.b)))]


def _waiting_on_a_lock(factory) -> bool:
    with factory() as probe:
        return probe.execute(
            sa.text(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE datname = current_database() AND wait_event_type = 'Lock'"
            )
        ).scalar_one() > 0


def _wait_until(predicate, seconds=8.0) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return False


class TestRaceOfTheManualUndoAndTheRebuild:
    """Обе транзакции кончаются сами: пределы времени сессий и потоков короче зависания."""

    @staticmethod
    def _limited(db):
        db.execute(sa.text("SET LOCAL lock_timeout = '6s'"))
        db.execute(sa.text("SET LOCAL statement_timeout = '15s'"))

    def _scene(self, committing_db, committing_factories):
        scene = _corpus_scene(committing_db, committing_factories)
        _arm(committing_db, scene)
        run = _prepared(committing_db, scene, _BY_SECTION)
        committing_db.commit()
        return scene, run

    def test_the_rebuild_holds_the_catalog_and_the_manual_undo_waits_for_it(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories)
        guard, _plan, answers = run
        holding, release = threading.Event(), threading.Event()
        real = auto_split._lock_lineage_actions

        def paused(db, lineage):
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"
            return real(db, lineage)

        monkeypatch.setattr(auto_split, "_lock_lineage_actions", paused)
        results: dict = {}

        def rebuild():
            with committing_session_factory() as db:
                try:
                    self._limited(db)
                    results["auto"] = auto_split_context(
                        db, root_id=scene.ctx, answers=answers, level=None, guard=guard,
                        settings=S,
                    )
                    db.commit()
                except Exception as exc:  # noqa: BLE001 — поток отдаёт исключение теста
                    results["auto"] = exc
                    db.rollback()

        def undo():
            with committing_session_factory() as db:
                try:
                    self._limited(db)
                    journal.undo_action(db, scene.a, user_id=scene.actor)
                    db.commit()
                    results["human"] = "undone"
                except Exception as exc:  # noqa: BLE001
                    results["human"] = exc
                    db.rollback()

        auto = threading.Thread(target=rebuild)
        auto.start()
        assert holding.wait(15)
        human = threading.Thread(target=undo)
        human.start()
        # Ожидание проверяется после того, как потоки отпущены и дождались: иначе при промахе
        # переделение висело бы на `release` до своего предела, а причина промаха (исход
        # человека) терялась бы.
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        auto.join(30)
        human.join(30)

        assert waited, f"человек не ждёт замка каталога: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert isinstance(results["auto"], AutoSplitOutcome), results["auto"]
        assert results["auto"].status == "split"
        refused = results["human"]
        assert isinstance(refused, DomainError), refused
        assert (refused.status_code, refused.code) == (409, "journal_already_undone")
        committing_db.expire_all()
        old = committing_db.get(CatalogAutoAction, scene.a)
        assert old.undone_by is None
        assert old.payload["undo_decision"]["by"] == "auto_resplit"

    def test_the_manual_undo_holds_the_catalog_and_the_rebuild_writes_nothing(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories)
        guard, _plan, answers = run
        holding, release = threading.Event(), threading.Event()
        real = journal._undo_split

        def paused(db, row, user_id, *, block):
            holding.set()
            assert release.wait(15), "человек не дождался переделения"
            return real(db, row, user_id, block=block)

        monkeypatch.setattr(journal, "_undo_split", paused)
        results: dict = {}

        def undo():
            with committing_session_factory() as db:
                try:
                    self._limited(db)
                    journal.undo_action(db, scene.a, user_id=scene.actor)
                    db.commit()
                    results["human"] = "undone"
                except Exception as exc:  # noqa: BLE001
                    results["human"] = exc
                    db.rollback()

        def rebuild():
            with committing_session_factory() as db:
                try:
                    self._limited(db)
                    results["auto"] = auto_split_context(
                        db, root_id=scene.ctx, answers=answers, level=None, guard=guard,
                        settings=S,
                    )
                    db.commit()
                except Exception as exc:  # noqa: BLE001
                    results["auto"] = exc
                    db.rollback()

        human = threading.Thread(target=undo)
        human.start()
        assert holding.wait(15)
        auto = threading.Thread(target=rebuild)
        auto.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        human.join(30)
        auto.join(30)

        assert waited, f"переделение не ждёт замка каталога: {results}"

        assert not auto.is_alive() and not human.is_alive()
        assert results["human"] == "undone", results["human"]
        assert isinstance(results["auto"], AutoSplitOutcome), results["auto"]
        # Отмена снимает живое задание корня (задание не наше: lost_claim) либо переделение
        # видит неприменимый корень; записи нет ни в том, ни в другом случае.
        assert results["auto"].status in ("lost_claim", "input_changed"), results["auto"]
        committing_db.expire_all()
        old = committing_db.get(CatalogAutoAction, scene.a)
        assert old.undone_by == scene.actor
        assert old.payload["undo_decision"].get("by") != "auto_resplit"
        assert committing_db.get(CatalogContext, scene.ctx).auto_split_blocked_by == scene.actor
        assert len(_journal_rows(committing_db)) == 1
