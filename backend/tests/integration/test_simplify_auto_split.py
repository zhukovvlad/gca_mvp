"""Автоделение контекстов «к делению» и его отмена (спека упрощения каталога §2.5, §2.7).

Сцена строится настоящим путём: семья с параметром «Тип конструкции», контекст с членами под
разными разделами, ответ `conflict` через `apply_values` (он и ставит задание). Ответы модели
подставляются параметром `ask`. Эталоны — независимые литералы: заголовки, значения, виды
правил, коды отказа записаны руками, а не взяты из кода.

Устаревший ответ проверяется снимком строк домена и журнала до и после вызова, а не числом.
"""
from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

import crud.ai_journal as journal
import services.semantic_worker as worker
from crud.common import DomainError
from models import (
    CatalogAutoAction,
    CatalogContext,
    ContextMember,
    ContextParameterValue,
    ContextRoutingRule,
    FamilyParameterSchema,
    FamilyParameterValue,
    PositionItem,
    Proposal,
    SemanticCancelReason,
    SemanticEvent,
    SemanticJob,
    SemanticJobAttempt,
    SemanticJobKind,
    WorkVariant,
)
from services.auto_split import (
    AutoSplitOutcome,
    auto_split_context,
    auto_split_fingerprint,
    current_fingerprint,
    load_member_paths,
    plan_for_context,
    prepare_auto_split,
    run_auto_split_job,
)
from services.context_operations import move_members
from services.context_routing import route_position
from services.semantic_cost import reserve_for, tariffs_from
from services.variant_answer import ValueItem, ValuesAnswer
from services.work_variants import (
    apply_values,
    bump_revision,
    freeze_schema,
    rebuild_schema,
    values_key_of,
)
from tests.integration.test_work_variants_core import _parameter_in, _schema_answer, _table_rows, _world
from tests.integration.test_work_variants_schema_life import (
    _claim,
    _jobs,
    _paths_hash,
    _second_context,
)
from tests.integration.test_work_variants_worker import (
    NOW,
    S,
    _response,
)

pytestmark = pytest.mark.integration

BASE = "/api/v1/semantic/journal"

_TWO_HEADINGS = [(("Смета", "Корпус 2", "Стены"), 2), (("Смета", "Корпус 2", "Колонны"), 2)]
_TABLE = {"Стены": "стены", "Колонны": "колонны", "Балки": "колонны"}


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _conflict():
    return ValuesAnswer(items=(ValueItem(1, "conflict", None, None),))


def _apply(db, scene, answer, *, context_id=None, **extra):
    context_id = context_id or scene.ctx
    return apply_values(
        db, context_id=context_id, schema_id=scene.schema.id, answer=answer,
        paths_hash=_paths_hash(db, context_id), guard=None, settings=S, **extra,
    )


def _scene(db, factories, specs=_TWO_HEADINGS, values=("стены", "колонны", "балки")):
    """Контекст с членами под разделами `specs`, у которого ответ модели был `conflict`:
    подсказка «к делению» стоит, задание `auto_split` поставлено."""
    world = _world(
        db, factories, params=((1, "Тип конструкции", list(values)),), path_specs=specs,
    )
    world.family.status = "active"
    db.flush()
    scene = SimpleNamespace(
        world=world, family=world.family, schema=world.schema, ctx=world.context_id,
        parameter_id=world.parameters[1], actor=factories.UserFactory.create().id,
        factories=factories,
    )
    assert _apply(db, scene, _conflict()).applied
    # Сцена проверяет только очередь автоделения: прочие задания контекста не мешают захвату.
    _only_auto_split(db)
    return scene


def _only_auto_split(db):
    """Прочие открытые задания не мешают захвату: проверяется очередь автоделения."""
    db.execute(
        sa.update(SemanticJob)
        .where(SemanticJob.kind != "auto_split", SemanticJob.status == "pending")
        .values(status="cancelled", cancel_reason="not_applicable")
    )
    db.flush()


def _ask(table=_TABLE, calls=None):
    def ask(context_id, group):
        if calls is not None:
            calls.append((context_id, group.title))
        return {1: ValueItem(1, "value", table[group.title], "name")}

    return ask


def _members(db, ctx):
    """`{заголовок ближайшего раздела: [id позиций]}` членов контекста."""
    db.expire_all()
    chapter = sa.orm.aliased(PositionItem)
    rows = db.execute(
        sa.select(ContextMember.position_item_id, chapter.job_title_in_proposal)
        .join(PositionItem, PositionItem.id == ContextMember.position_item_id)
        .join(chapter, chapter.id == PositionItem.chapter_item_id)
        .where(ContextMember.context_id == ctx)
        .order_by(ContextMember.position_item_id)
    ).all()
    result: dict[str, list[int]] = {}
    for position_id, title in rows:
        result.setdefault(title, []).append(position_id)
    return result


def _member_ids(db, ctx) -> list[int]:
    return sorted(i for ids in _members(db, ctx).values() for i in ids)


def _context(db, context_id) -> CatalogContext:
    db.expire_all()
    return db.get(CatalogContext, context_id)


def _all_contexts(db, scene) -> list[int]:
    db.expire_all()
    bucket = db.get(CatalogContext, scene.ctx).bucket_id
    return list(
        db.execute(
            sa.select(CatalogContext.id)
            .where(CatalogContext.bucket_id == bucket)
            .order_by(CatalogContext.id)
        ).scalars()
    )


def _values(db, context_id):
    """`[(значение, источник)]` строк контекста по параметру."""
    db.expire_all()
    return db.execute(
        sa.select(FamilyParameterValue.value, ContextParameterValue.source)
        .select_from(ContextParameterValue)
        .outerjoin(FamilyParameterValue, FamilyParameterValue.id == ContextParameterValue.value_id)
        .where(ContextParameterValue.context_id == context_id)
    ).all()


def _rules(db, scene) -> list[ContextRoutingRule]:
    db.expire_all()
    bucket = db.get(CatalogContext, scene.ctx).bucket_id
    return list(
        db.execute(
            sa.select(ContextRoutingRule)
            .where(ContextRoutingRule.bucket_id == bucket)
            .order_by(ContextRoutingRule.ordinal)
        ).scalars()
    )


def _journal_rows(db) -> list[CatalogAutoAction]:
    db.expire_all()
    return list(db.execute(sa.select(CatalogAutoAction).order_by(CatalogAutoAction.id)).scalars())


def _events(db, event_type):
    db.expire_all()
    return list(
        db.execute(
            sa.select(SemanticEvent)
            .where(SemanticEvent.event_type == event_type)
            .order_by(SemanticEvent.id)
        ).scalars()
    )


def _state(db):
    """Всё, что автоделение пишет, одним сравнимым значением (журнал и домен)."""
    return {
        model.__tablename__: _table_rows(db, model)
        for model in (
            ContextMember, CatalogContext, ContextRoutingRule, ContextParameterValue,
            SemanticEvent, CatalogAutoAction, WorkVariant,
        )
    }


def _job(db, scene, **where):
    [job] = _jobs(db, "auto_split", context_id=scene.ctx, **where)
    return job


def _prepared(db, scene, table=_TABLE, level=None):
    """Захват задания, план и ответы модели: то, что есть у писателя к моменту записи."""
    job = _jobs(db, "auto_split", context_id=scene.ctx)[-1]
    plan = plan_for_context(db, scene.ctx, level=level)
    if level is not None:
        # Явный уровень — «Поправить»: он считается от корня, лежит в задании, а отпечаток
        # задания — отпечаток входа этого плана.
        job.split_level = level
        job.request_hash = current_fingerprint(db, scene.ctx, plan, settings=S)
        db.flush()
    guard = _claim(db, job)
    ask = _ask(table)
    answers = {index: ask(scene.ctx, group) for index, group in enumerate(plan.groups)}
    return guard, plan, answers


def _write(db, scene, prepared) -> AutoSplitOutcome:
    guard, plan, answers = prepared
    return auto_split_context(
        db, context_id=scene.ctx, answers=answers, plan=plan, guard=guard, settings=S
    )


def _split(db, scene, table=_TABLE, level=None) -> AutoSplitOutcome:
    return _write(db, scene, _prepared(db, scene, table, level))


def _refused(call) -> DomainError:
    with pytest.raises(DomainError) as raised:
        call()
    return raised.value


def _split_scene(db, factories, specs=_TWO_HEADINGS, table=_TABLE, level=None):
    scene = _scene(db, factories, specs)
    outcome = _split(db, scene, table, level)
    assert outcome.status == "split", outcome
    [entry] = _journal_rows(db)
    scene.entry = entry
    scene.new_ctx = [c for c in _all_contexts(db, scene) if c != scene.ctx and
                     _context(db, c).archived_at is None and _member_ids(db, c)][0]
    return scene


def _new_member(db, factories, scene, heading) -> int:
    """Позиция под тем же разделом, что у члена `heading`, пришедшая после деления."""
    members = {h: i for ctx in _all_contexts(db, scene) for h, i in _members(db, ctx).items()}
    template = db.get(PositionItem, members[heading][0])
    proposal = db.get(Proposal, template.proposal_id)
    position = factories.PositionItemFactory.create(
        proposal=proposal, is_chapter=False, job_title_in_proposal="Новая позиция",
        chapter_item_id=template.chapter_item_id, catalog_position_id=template.catalog_position_id,
    )
    return route_position(db, position_item_id=position.id).context_id, position.id


def _new_estimate_row(db, factories, scene, titles) -> tuple[int, int]:
    """Строка НОВОЙ сметы КП: своё предложение и свои строки разделов с заголовками `titles`
    (от корня), та же строка каталога. Маршрут — настоящий `route_position`."""
    from tests.integration.test_work_variants_material import _proposal

    template = db.get(PositionItem, _member_ids(db, scene.ctx)[0])
    proposal = _proposal(factories)
    parent_id = None
    for title in titles:
        parent_id = factories.PositionItemFactory.create(
            proposal=proposal, is_chapter=True, job_title_in_proposal=title,
            chapter_item_id=parent_id,
        ).id
    position = factories.PositionItemFactory.create(
        proposal=proposal, is_chapter=False, job_title_in_proposal="Строка новой сметы",
        chapter_item_id=parent_id, catalog_position_id=template.catalog_position_id,
    )
    return route_position(db, position_item_id=position.id).context_id, position.id


# ---------------------------------------------------------------------------
#  Постановка задания в apply_values
# ---------------------------------------------------------------------------

class TestQueueing:
    def test_a_conflict_answer_queues_one_auto_split_job_with_the_current_fingerprint(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)

        job = _job(db_session, scene)

        assert (job.kind, job.status, job.family_id, job.schema_id, job.split_level) == (
            "auto_split", "pending", None, None, None,
        )
        plan = plan_for_context(db_session, scene.ctx)
        assert job.request_hash == current_fingerprint(db_session, scene.ctx, plan, settings=S)

    def test_the_second_conflict_answer_does_not_queue_a_second_job(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert _apply(db_session, scene, _conflict()).applied

        assert len(_jobs(db_session, "auto_split", context_id=scene.ctx)) == 1

    def test_an_ordinary_answer_queues_nothing(self, db_session, factories):
        scene = _scene(db_session, factories)
        for job in _jobs(db_session, "auto_split"):
            db_session.delete(job)
        db_session.flush()

        assert _apply(db_session, scene, ValuesAnswer(items=(ValueItem(1, "value", "стены", "path"),))).applied

        assert _jobs(db_session, "auto_split") == []

    def test_an_ordinary_answer_cancels_the_standing_job(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert _apply(db_session, scene, ValuesAnswer(items=(ValueItem(1, "value", "стены", "path"),))).applied

        job = _job(db_session, scene)
        assert (job.status, job.cancel_reason, job.claim_token) == (
            "cancelled", "not_applicable", None,
        )

    def test_a_conflict_with_identical_paths_has_nothing_to_split_and_queues_nothing(
        self, db_session, factories
    ):
        _scene(db_session, factories, [(("Смета", "Корпус 2", "Стены"), 3)])

        assert _jobs(db_session, "auto_split") == []

    def test_a_blocked_context_gets_no_job_and_the_standing_one_is_cancelled(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        context = _context(db_session, scene.ctx)
        context.auto_split_blocked_at = dt.datetime.now(dt.UTC)
        context.auto_split_blocked_by = scene.actor
        db_session.flush()

        assert _apply(db_session, scene, _conflict()).applied

        job = _job(db_session, scene)
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")

    def test_a_blocked_context_gets_no_new_job(self, db_session, factories):
        scene = _scene(db_session, factories)
        for job in _jobs(db_session, "auto_split"):
            db_session.delete(job)
        context = _context(db_session, scene.ctx)
        context.auto_split_blocked_at = dt.datetime.now(dt.UTC)
        context.auto_split_blocked_by = scene.actor
        db_session.flush()

        assert _apply(db_session, scene, _conflict()).applied

        assert _jobs(db_session, "auto_split") == []


# ---------------------------------------------------------------------------
#  Деление
# ---------------------------------------------------------------------------

class TestSplit:
    def test_two_groups_split_the_context_and_each_part_gets_its_values(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        before = _members(db_session, scene.ctx)

        outcome = _split(db_session, scene)

        assert (outcome.status, outcome.reason) == ("split", None)
        new_ctx = [c for c in _all_contexts(db_session, scene) if c != scene.ctx][-1]
        assert _members(db_session, scene.ctx) == {"Стены": before["Стены"]}
        assert _members(db_session, new_ctx) == {"Колонны": before["Колонны"]}
        assert _values(db_session, scene.ctx) == [("стены", "path")]
        assert _values(db_session, new_ctx) == [("колонны", "path")]
        assert _context(db_session, new_ctx).work_family_id == scene.family.id
        assert _context(db_session, new_ctx).work_variant_id != _context(
            db_session, scene.ctx
        ).work_variant_id

    def test_the_hint_is_cleared_on_every_part_and_the_job_is_done(self, db_session, factories):
        scene = _scene(db_session, factories)
        assert _context(db_session, scene.ctx).variant_split_hint == "path_conflict"

        _split(db_session, scene)

        for ctx in _all_contexts(db_session, scene):
            assert _context(db_session, ctx).variant_split_hint is None
        job = _job(db_session, scene)
        assert (job.status, job.claim_token, job.cancel_reason) == ("done", None, None)

    def test_the_rule_is_written_by_the_system_and_is_not_a_level_rule(self, db_session, factories):
        scene = _scene(db_session, factories)

        _split(db_session, scene)

        [rule] = _rules(db_session, scene)
        new_ctx = [c for c in _all_contexts(db_session, scene) if c != scene.ctx][-1]
        assert rule.predicate == {"kind": "nearest_chapter_equals", "value": "Колонны"}
        assert (rule.created_by, rule.context_id, rule.ordinal) == (None, new_ctx, 1)
        moved = db_session.execute(
            sa.select(ContextMember.routed_by, ContextMember.routing_rule_id).where(
                ContextMember.context_id == new_ctx
            )
        ).all()
        assert moved == [("rule", rule.id)] * 2

    def test_the_events_of_the_system_have_no_actor(self, db_session, factories):
        scene = _scene(db_session, factories)
        before = len(_events(db_session, "context_split"))

        _split(db_session, scene)

        [split] = _events(db_session, "context_split")[before:]
        assert split.actor_id is None
        assert split.payload["moved_members"] == 2
        created = _events(db_session, "context_created")
        assert created[-1].actor_id is None

    def test_one_journal_record_carries_the_groups_the_rules_and_the_level(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        before = _members(db_session, scene.ctx)

        _split(db_session, scene)

        [entry] = _journal_rows(db_session)
        [rule] = _rules(db_session, scene)
        new_ctx = [c for c in _all_contexts(db_session, scene) if c != scene.ctx][-1]
        values = {
            text: value_id
            for text, value_id in db_session.execute(
                sa.select(FamilyParameterValue.value, FamilyParameterValue.id).where(
                    FamilyParameterValue.parameter_id == scene.parameter_id
                )
            )
        }
        assert (entry.kind, entry.family_id, entry.context_id) == (
            "split", scene.family.id, scene.ctx,
        )
        assert entry.payload["level"] == 0
        assert entry.payload["rule_ids"] == [rule.id]
        assert entry.payload["groups"] == [
            {
                "context_id": scene.ctx, "title": "Стены", "value_ids": [values["стены"]],
                "members": before["Стены"],
            },
            {
                "context_id": new_ctx, "title": "Колонны", "value_ids": [values["колонны"]],
                "members": before["Колонны"],
            },
        ]
        assert (entry.undone_at, entry.undone_by) == (None, None)

    def test_the_parts_are_filled_without_asking_the_model_again(self, db_session, factories):
        scene = _scene(db_session, factories)

        _split(db_session, scene)

        new_ctx = [c for c in _all_contexts(db_session, scene) if c != scene.ctx][-1]
        assert _jobs(db_session, "context_values", context_id=new_ctx) == []

    def test_groups_with_the_same_main_values_are_merged_and_get_a_rule_per_heading(
        self, db_session, factories
    ):
        specs = [
            (("Смета", "Корпус 2", "Стены"), 2),
            (("Смета", "Корпус 2", "Колонны"), 1),
            (("Смета", "Корпус 2", "Балки"), 1),
        ]
        scene = _scene(db_session, factories, specs)
        before = {h: i for h, i in _members(db_session, scene.ctx).items()}

        outcome = _split(db_session, scene)

        assert outcome.status == "split"
        parts = [c for c in _all_contexts(db_session, scene) if c != scene.ctx]
        assert len(parts) == 1
        assert _members(db_session, parts[0]) == {
            "Колонны": before["Колонны"], "Балки": before["Балки"],
        }
        rules = _rules(db_session, scene)
        assert sorted(r.predicate["value"] for r in rules) == ["Балки", "Колонны"]
        assert {r.context_id for r in rules} == {parts[0]}
        [entry] = _journal_rows(db_session)
        assert len(entry.payload["groups"]) == 2
        assert sorted(entry.payload["rule_ids"]) == sorted(r.id for r in rules)
        assert _values(db_session, parts[0]) == [("колонны", "path")]

    def test_a_context_split_by_rules_keeps_its_parts_after_a_rerouting_of_the_estimate(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        before = _members(db_session, scene.ctx)
        _split(db_session, scene)
        new_ctx = [c for c in _all_contexts(db_session, scene) if c != scene.ctx][-1]

        ids = before["Колонны"] + before["Стены"]
        for position_id in ids:
            route_position(db_session, position_item_id=position_id)

        assert _members(db_session, scene.ctx) == {"Стены": before["Стены"]}
        assert _members(db_session, new_ctx) == {"Колонны": before["Колонны"]}


_WITH_REST = [
    (("Смета", "Корпус 2", "Стены"), 1),
    (("Смета", "Корпус 2", "Колонны"), 1),
    (("Смета", "Корпус 2"), 1),
]


class TestRestGroup:
    def test_the_rest_group_stays_in_the_source_and_its_later_rows_come_there(
        self, db_session, factories
    ):
        # Член с короткой цепочкой («прочее») — не первый по id, но остаётся в исходном
        # контексте: правила у «прочего» быть не может, а исходный — контекст по умолчанию,
        # куда придут и его будущие строки (отчёт исполнителя Task 5, отступление).
        scene = _scene(db_session, factories, _WITH_REST)
        before = _members(db_session, scene.ctx)

        outcome = _split(
            db_session, scene, {"": "балки", "Стены": "стены", "Колонны": "колонны"}, level=2,
        )

        assert outcome.status == "split"
        assert _members(db_session, scene.ctx) == {"Корпус 2": before["Корпус 2"]}
        assert _values(db_session, scene.ctx) == [("балки", "path")]
        rules = _rules(db_session, scene)
        assert [r.predicate for r in rules] == [
            {"kind": "nearest_chapter_equals", "value": "Стены"},
            {"kind": "nearest_chapter_equals", "value": "Колонны"},
        ]
        part = {r.predicate["value"]: r.context_id for r in rules}
        assert scene.ctx not in part.values()
        assert _members(db_session, part["Стены"]) == {"Стены": before["Стены"]}
        assert _members(db_session, part["Колонны"]) == {"Колонны": before["Колонны"]}

        rest_ctx, _ = _new_estimate_row(db_session, factories, scene, ("Смета", "Корпус 2"))
        walls_ctx, _ = _new_estimate_row(
            db_session, factories, scene, ("Смета", "Корпус 2", "Стены")
        )

        assert (rest_ctx, walls_ctx) == (scene.ctx, part["Стены"])

    def test_from_the_nearest_a_chain_shorter_than_the_level_is_the_rest_group(
        self, db_session, factories
    ):
        # Основной путь (без уровня, от ближайшего раздела): уровень расхождения 1, член с
        # цепочкой из одного раздела — «прочее», остаётся в исходном контексте; у групп —
        # правила уровня 1, его будущие строки приходят в исходный.
        specs = [
            (("Смета", "Корпус 1", "Стены"), 1),
            (("Смета", "Корпус 2", "Стены"), 1),
            (("Стены",), 1),
        ]
        scene = _scene(db_session, factories, specs)
        [rest_id] = [m for m, path in load_member_paths(db_session, scene.ctx).items() if len(path) == 1]

        outcome = _split(
            db_session, scene, {"": "балки", "Корпус 1": "стены", "Корпус 2": "колонны"},
        )

        assert outcome.status == "split", outcome
        assert _member_ids(db_session, scene.ctx) == [rest_id]
        assert _values(db_session, scene.ctx) == [("балки", "path")]
        rules = _rules(db_session, scene)
        assert sorted((r.predicate["value"], r.predicate["kind"], r.predicate["level"]) for r in rules) == [
            ("Корпус 1", "chapter_level_equals", 1),
            ("Корпус 2", "chapter_level_equals", 1),
        ]
        part = {r.predicate["value"]: r.context_id for r in rules}
        assert scene.ctx not in part.values()

        rest_ctx, _ = _new_estimate_row(db_session, factories, scene, ("Стены",))
        first_ctx, _ = _new_estimate_row(
            db_session, factories, scene, ("Смета", "Корпус 1", "Стены")
        )

        assert (rest_ctx, first_ctx) == (scene.ctx, part["Корпус 1"])


class TestResolved:
    def test_one_group_after_merging_sets_the_values_and_clears_the_hint_without_a_journal(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        before = _state(db_session)
        contexts = _all_contexts(db_session, scene)

        outcome = _split(db_session, scene, {"Стены": "стены", "Колонны": "стены"})

        assert (outcome.status, outcome.action_id) == ("resolved", None)
        assert _all_contexts(db_session, scene) == contexts
        assert _journal_rows(db_session) == []
        assert _rules(db_session, scene) == []
        assert _values(db_session, scene.ctx) == [("стены", "path")]
        assert _context(db_session, scene.ctx).variant_split_hint is None
        assert before["context_members"] == _state(db_session)["context_members"]
        assert _job(db_session, scene).status == "done"


class TestNotSplit:
    def test_a_heading_found_in_the_chain_of_another_group_splits_by_the_level_rule(
        self, db_session, factories
    ):
        specs = [
            (("Смета", "Корпус", "Надземная часть", "Колонны"), 2),
            (("Смета", "Корпус", "Колонны"), 2),
        ]
        scene = _scene(db_session, factories, specs)
        before = _members(db_session, scene.ctx)

        outcome = _split(db_session, scene, {"Надземная часть": "стены", "Корпус": "колонны"})

        assert outcome.status == "split", outcome
        [rule] = _rules(db_session, scene)
        assert rule.predicate == {
            "kind": "chapter_level_equals", "value": "Корпус", "level": 1,
        }
        assert len(_member_ids(db_session, rule.context_id)) == 2
        assert sorted(_member_ids(db_session, rule.context_id) + _member_ids(db_session, scene.ctx)) == (
            sorted(i for ids in before.values() for i in ids)
        )

    def test_at_an_explicit_level_a_heading_in_the_chain_of_another_group_leaves_the_context(
        self, db_session, factories
    ):
        # «Поправить» (уровень от корня) выбирает правило по-прежнему: «Колонны» — ближайший
        # раздел и у членов другой группы, правила нет, контекст остаётся как был.
        specs = [
            (("Смета", "Корпус", "Надземная часть", "Колонны"), 2),
            (("Смета", "Корпус", "Колонны"), 2),
        ]
        scene = _scene(db_session, factories, specs)
        prepared = _prepared(
            db_session, scene, {"Надземная часть": "стены", "Колонны": "колонны"}, level=2,
        )
        assert prepared[1].basis == "root"
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.action_id, outcome.reason) == ("not_split", None, "no_rule")
        assert _state(db_session) == before
        assert _context(db_session, scene.ctx).variant_split_hint == "path_conflict"
        assert _job(db_session, scene).status == "done"

    def test_chains_of_different_depth_split_by_the_level_rule(self, db_session, factories):
        specs = [
            (("Смета", "Корпус", "Колонны"), 2),
            (("Смета", "Корпус", "Надземная часть", "Колонны"), 2),
        ]
        scene = _scene(db_session, factories, specs)
        before = _members(db_session, scene.ctx)

        outcome = _split(db_session, scene, {"Корпус": "колонны", "Надземная часть": "стены"})

        assert outcome.status == "split"
        [rule] = _rules(db_session, scene)
        assert rule.predicate == {
            "kind": "chapter_level_equals", "value": "Надземная часть", "level": 1,
        }
        new_ctx = rule.context_id
        assert len(_member_ids(db_session, new_ctx)) == 2
        assert len(_member_ids(db_session, scene.ctx)) == 2
        assert sorted(_member_ids(db_session, new_ctx) + _member_ids(db_session, scene.ctx)) == (
            sorted(i for ids in before.values() for i in ids)
        )

    def test_an_earlier_rule_of_the_bucket_that_takes_the_members_leaves_the_context(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        bucket = _context(db_session, scene.ctx).bucket_id
        db_session.add(
            ContextRoutingRule(
                bucket_id=bucket, ordinal=1, context_id=scene.ctx, created_by=scene.actor,
                predicate={"kind": "chapter_chain_contains", "value": "Корпус 2"},
            )
        )
        db_session.flush()
        prepared = _prepared(db_session, scene)
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.reason) == ("not_split", "no_rule")
        assert _state(db_session) == before

    def test_a_manually_placed_member_stops_the_split(self, db_session, factories):
        scene = _scene(db_session, factories)
        member_id = _members(db_session, scene.ctx)["Стены"][0]
        db_session.execute(
            sa.update(ContextMember)
            .where(ContextMember.position_item_id == member_id)
            .values(routed_by="manual")
        )
        db_session.flush()

        assert _job_is_not_applicable(db_session, scene)


def _job_is_not_applicable(db, scene) -> bool:
    """Захват отменяет задание: предмет неприменим."""
    claim = worker.claim_next(db, settings=S, now=NOW)
    job = _job(db, scene)
    return claim is None and (job.status, job.cancel_reason) == ("cancelled", "not_applicable")


# ---------------------------------------------------------------------------
#  Отпечаток: устаревший ответ не пишет ничего
# ---------------------------------------------------------------------------

def _chapter_of(db, scene, heading) -> int:
    position_id = _members(db, scene.ctx)[heading][0]
    return db.get(PositionItem, position_id).chapter_item_id


def _rename_chapter(db, scene, heading):
    """(а) Те же члены, у одного изменилась цепочка разделов."""
    db.get(PositionItem, _chapter_of(db, scene, heading)).job_title_in_proposal = "Перегородки"
    db.flush()


def _set_value_by_hand(db, scene, heading):
    """(б) Человек поставил значение параметра контекста вручную."""
    value_id = db.execute(
        sa.select(FamilyParameterValue.id).where(
            FamilyParameterValue.parameter_id == scene.parameter_id,
            FamilyParameterValue.value == "стены",
        )
    ).scalar_one()
    db.execute(
        sa.update(ContextParameterValue)
        .where(ContextParameterValue.context_id == scene.ctx)
        .values(value_id=value_id, source="manual")
    )
    db.flush()


def _freeze_new_schema(db, scene, heading):
    """(в) У семьи заморожена новая версия схемы."""
    new = rebuild_schema(db, family_id=scene.family.id, actor_id=scene.actor)
    [schema_job] = _jobs(db, "family_schema")
    outcome = freeze_schema(
        db, schema_id=new.id,
        answer=_schema_answer(_parameter_in(1, "Тип конструкции", "стены", "колонны", "балки")),
        guard=_claim(db, schema_job), settings=S,
    )
    assert outcome.applied


def _move_by_hand(db, scene, heading):
    """(г) Член перенесён вручную."""
    member_id = _members(db, scene.ctx)[heading][0]
    db.execute(
        sa.update(ContextMember)
        .where(ContextMember.position_item_id == member_id)
        .values(routed_by="manual", routing_rule_id=None)
    )
    db.flush()


def _block(db, scene, heading):
    """(д) Контексту поставлен `auto_split_blocked_at`."""
    context = _context(db, scene.ctx)
    context.auto_split_blocked_at = dt.datetime.now(dt.UTC)
    context.auto_split_blocked_by = scene.actor
    db.flush()


def _new_arrival(db, scene, heading):
    """Новый член в контексте после захвата."""
    ctx, _ = _new_member(db, scene.factories, scene, heading)
    assert ctx == scene.ctx


def _bump_revision_by_a_values_answer(db, scene, heading):
    """(ж) Другой контекст той же семьи получил ответ значений с новым значением списка: он
    дописывает значение в версию схемы и повышает её `revision`."""
    other = _second_context(db, scene.factories, scene.world)
    answer = ValuesAnswer(items=(ValueItem(1, "new", "перегородки", "name"),))
    assert _apply(db, scene, answer, context_id=other).applied


_CHANGES = {
    "values_answer_bumped_revision": _bump_revision_by_a_values_answer,
    "chain_changed": _rename_chapter,
    "value_set_by_hand": _set_value_by_hand,
    "new_schema_version": _freeze_new_schema,
    "member_moved_by_hand": _move_by_hand,
    "split_blocked": _block,
    "member_arrived": _new_arrival,
}


class TestStaleAnswer:
    def test_without_a_change_the_same_call_applies(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert _split(db_session, scene).status == "split"

    @pytest.mark.parametrize("change", list(_CHANGES))
    def test_a_change_between_the_model_call_and_the_write_writes_nothing(
        self, db_session, factories, change
    ):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _CHANGES[change](db_session, scene, "Колонны")
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.action_id) == ("input_changed", None)
        assert _state(db_session) == before
        job = _job(db_session, scene, status="cancelled")
        assert (job.status, job.cancel_reason, job.claim_token) == (
            "cancelled", "input_changed", None,
        )

    def test_a_pending_family_of_the_context_stops_the_write(self, db_session, factories):
        from tests.integration.test_work_variants_core import _set_pending
        from tests.integration.test_work_variants_schema import _family

        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _set_pending(
            db_session, factories, scene.ctx, _family(db_session, status="active", definition="Другая")
        )
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.action_id) == ("input_changed", None)
        assert _state(db_session) == before

    def test_a_context_that_became_not_a_work_is_not_split(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _context(db_session, scene.ctx).semantic_state = "NOT_APPLICABLE"
        db_session.flush()
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert _state(db_session) == before
        assert _job(db_session, scene).cancel_reason == "not_applicable"

    def test_an_answer_without_an_active_parameter_is_refused_before_any_write(
        self, db_session, factories
    ):
        from services.semantic_answer import AnswerSchemaError

        scene = _scene(db_session, factories)
        guard, plan, answers = _prepared(db_session, scene)
        answers[1] = {}
        before = _state(db_session)

        with pytest.raises(AnswerSchemaError) as raised:
            _write(db_session, scene, (guard, plan, answers))

        assert raised.value.code == "bad_ordinal"
        assert _state(db_session) == before

    def test_a_job_taken_over_by_another_attempt_writes_nothing_and_is_not_touched(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        taken = uuid.uuid4()
        _job(db_session, scene).claim_token = taken
        db_session.flush()
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.action_id) == ("lost_claim", None)
        assert _state(db_session) == before
        job = _job(db_session, scene)
        assert (job.status, job.claim_token) == ("running", taken)

    def test_a_cancelled_job_writes_nothing(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        job = _job(db_session, scene)
        job.status = "cancelled"
        job.cancel_reason = "not_applicable"
        job.claim_token = None
        db_session.flush()
        before = _state(db_session)

        outcome = _write(db_session, scene, prepared)

        assert outcome.status == "lost_claim"
        assert _state(db_session) == before


class TestFingerprintInputs:
    """Каждая составляющая отпечатка меняет его сама по себе (одна на вход)."""

    @staticmethod
    def _fingerprint(db, scene, hashes=("h1", "h2")):
        return auto_split_fingerprint(db, scene.ctx, group_request_hashes=list(hashes))

    def test_the_same_state_gives_the_same_fingerprint(self, db_session, factories):
        scene = _scene(db_session, factories)

        assert self._fingerprint(db_session, scene) == self._fingerprint(db_session, scene)

    def test_the_group_request_hashes_are_part_of_it_in_order(self, db_session, factories):
        scene = _scene(db_session, factories)

        base = self._fingerprint(db_session, scene)

        assert self._fingerprint(db_session, scene, ("h1", "h3")) != base
        assert self._fingerprint(db_session, scene, ("h2", "h1")) != base

    @pytest.mark.parametrize("change", list(_CHANGES))
    def test_the_state_changes_of_the_stale_cases_change_it(self, db_session, factories, change):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)

        _CHANGES[change](db_session, scene, "Колонны")

        assert self._fingerprint(db_session, scene) != base

    def test_the_routing_rule_of_a_member_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)
        bucket = _context(db_session, scene.ctx).bucket_id
        rule = ContextRoutingRule(
            bucket_id=bucket, ordinal=1, context_id=scene.ctx, created_by=scene.actor,
            predicate={"kind": "nearest_chapter_equals", "value": "Стены"},
        )
        db_session.add(rule)
        db_session.flush()
        member_id = _members(db_session, scene.ctx)["Стены"][0]
        db_session.execute(
            sa.update(ContextMember)
            .where(ContextMember.position_item_id == member_id)
            .values(routed_by="rule", routing_rule_id=rule.id)
        )
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base

    def test_the_variant_of_the_context_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)
        other = WorkVariant(
            family_id=scene.family.id, schema_id=scene.schema.id, values_key="1=999",
            status="active",
        )
        db_session.add(other)
        db_session.flush()
        _context(db_session, scene.ctx).work_variant_id = other.id
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base

    def test_the_hint_of_the_context_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)

        _context(db_session, scene.ctx).variant_split_hint = None
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base

    def test_the_archiving_of_the_context_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)

        _context(db_session, scene.ctx).archived_at = dt.datetime.now(dt.UTC)
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base

    def test_the_revision_of_the_schema_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)

        bump_revision(db_session, scene.schema.id)

        assert self._fingerprint(db_session, scene) != base

    def test_the_off_list_text_of_a_row_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)
        db_session.execute(
            sa.update(ContextParameterValue)
            .where(ContextParameterValue.context_id == scene.ctx)
            .values(source="off_list", off_list_text="что-то своё")
        )
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base

    def test_the_source_of_a_row_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)
        db_session.execute(
            sa.update(ContextParameterValue)
            .where(ContextParameterValue.context_id == scene.ctx)
            .values(source="none")
        )
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base

    def test_the_family_of_the_context_changes_it(self, db_session, factories):
        scene = _scene(db_session, factories)
        base = self._fingerprint(db_session, scene)
        from tests.integration.test_work_variants_schema import _family

        other = _family(db_session, status="active", definition="Другая семья")
        context = _context(db_session, scene.ctx)
        context.work_family_id = other.id
        db_session.flush()

        assert self._fingerprint(db_session, scene) != base


# ---------------------------------------------------------------------------
#  Ветка воркера
# ---------------------------------------------------------------------------

class TestWorkerBranch:
    def test_the_claim_renders_the_job_with_the_values_tariffs_and_the_fingerprint(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        job = _job(db_session, scene)

        claim = worker.claim_next(db_session, settings=S, now=NOW)

        assert claim is not None and claim.kind == SemanticJobKind.auto_split
        assert claim.rendered.request_hash == job.request_hash
        attempt = db_session.get(SemanticJobAttempt, claim.attempt_id)
        expected = reserve_for(
            db_session, claim.rendered, tariffs_from(S, SemanticJobKind.context_values),
            claim.rendered.body["max_tokens"],
        )
        suggestion = reserve_for(
            db_session, claim.rendered, tariffs_from(S, SemanticJobKind.family_suggestion),
            claim.rendered.body["max_tokens"],
        )
        assert attempt.reserve_usd == expected
        assert expected != suggestion
        assert tariffs_from(S, SemanticJobKind.auto_split) == tariffs_from(
            S, SemanticJobKind.context_values
        )

    def test_the_request_covers_every_group_for_the_privacy_check_and_the_reserve(
        self, db_session, factories
    ):
        _scene(db_session, factories)

        claim = worker.claim_next(db_session, settings=S, now=NOW)

        user_text = claim.rendered.body["messages"][1]["content"]
        assert "Смета / Корпус 2 / Стены" in user_text
        assert "Смета / Корпус 2 / Колонны" in user_text

    def test_the_job_of_a_blocked_context_is_cancelled_at_the_claim(self, db_session, factories):
        scene = _scene(db_session, factories)
        _block(db_session, scene, "Колонны")

        assert worker.claim_next(db_session, settings=S, now=NOW) is None

        job = _job(db_session, scene)
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")

    def test_the_job_whose_input_changed_is_cancelled_at_the_claim(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rename_chapter(db_session, scene, "Колонны")

        assert worker.claim_next(db_session, settings=S, now=NOW) is None

        job = _job(db_session, scene)
        assert (job.status, job.cancel_reason) == ("cancelled", "input_changed")

    def test_the_run_asks_every_group_once_and_splits(self, db_session, factories):
        scene = _scene(db_session, factories)
        claim = worker.claim_next(db_session, settings=S, now=NOW)
        calls: list = []

        outcome = run_auto_split_job(
            db_session, claim=claim, ask=_ask(calls=calls), settings=S
        )

        assert outcome.status == "split"
        assert calls == [(scene.ctx, "Стены"), (scene.ctx, "Колонны")]
        assert len(_all_contexts(db_session, scene)) == 2
        assert _job(db_session, scene).status == "done"

    def test_the_finish_hook_runs_in_the_same_transaction_before_the_commit(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        claim = worker.claim_next(db_session, settings=S, now=NOW)
        seen: list = []

        run_auto_split_job(
            db_session, claim=claim, ask=_ask(), settings=S,
            finish=lambda db, outcome: seen.append((outcome.status, len(_all_contexts(db, scene)))),
        )

        assert seen == [("split", 2)]

    def test_a_split_that_the_model_answers_the_same_for_every_group_resolves(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        claim = worker.claim_next(db_session, settings=S, now=NOW)

        outcome = run_auto_split_job(
            db_session, claim=claim, ask=_ask({"Стены": "балки", "Колонны": "балки"}), settings=S
        )

        assert outcome.status == "resolved"
        assert _values(db_session, scene.ctx) == [("балки", "path")]

    def test_the_run_of_a_lost_claim_changes_nothing(self, db_session, factories):
        scene = _scene(db_session, factories)
        claim = worker.claim_next(db_session, settings=S, now=NOW)
        _job(db_session, scene).claim_token = uuid.uuid4()
        db_session.flush()
        before = _state(db_session)

        outcome = run_auto_split_job(db_session, claim=claim, ask=_ask(), settings=S)

        assert outcome.status == "lost_claim"
        assert _state(db_session) == before


class TestWorkerEndToEnd:
    def test_the_worker_calls_the_model_per_group_closes_the_attempt_and_splits(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _scene(committing_db, committing_factories)
        committing_db.commit()
        bodies: list[dict] = []

        class _Client:
            def complete(self, body, *, timeout_s):
                bodies.append(body)
                heading = "колонны" if "Колонны" in body["messages"][1]["content"] else "стены"
                content = (
                    '{"values": [{"ordinal": 1, "kind": "value", "value": "'
                    + heading
                    + '", "source": "path"}]}'
                )
                return _response(content, cost=Decimal("0.01"))

        assert worker.process_one(
            committing_session_factory, _Client(), settings=S, clock=lambda: NOW
        ) is True

        assert len(bodies) == 2
        assert len(_all_contexts(committing_db, scene)) == 2
        job = _job(committing_db, scene)
        assert (job.status, job.claim_token) == ("done", None)
        committing_db.expire_all()
        [attempt] = committing_db.execute(
            sa.select(SemanticJobAttempt).where(SemanticJobAttempt.job_id == job.id)
        ).scalars()
        assert (attempt.outcome, attempt.cost_usd) == ("ok", Decimal("0.02"))
        assert [row.kind for row in _journal_rows(committing_db)] == ["split"]

    def test_a_failed_call_retries_and_writes_nothing(
        self, committing_session_factory, committing_db, committing_factories
    ):
        from services.semantic_client import TransientModelError

        scene = _scene(committing_db, committing_factories)
        committing_db.commit()

        class _Failing:
            def complete(self, body, *, timeout_s):
                raise TransientModelError("сбой", error_class="Timeout")

        assert worker.process_one(
            committing_session_factory, _Failing(), settings=S, clock=lambda: NOW
        ) is True

        job = _job(committing_db, scene)
        assert (job.status, job.claim_token) == ("pending", None)
        assert len(_all_contexts(committing_db, scene)) == 1
        assert _journal_rows(committing_db) == []


# ---------------------------------------------------------------------------
#  Отмена
# ---------------------------------------------------------------------------

def _undo(db, scene, **kwargs):
    return journal.undo_action(db, scene.entry.id, user_id=scene.actor, **kwargs)


class TestUndo:
    def test_the_current_members_come_back_including_the_rows_that_came_by_the_rule(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)
        before = {**_members(db_session, scene.ctx), **_members(db_session, scene.new_ctx)}
        arrived_ctx, arrived = _new_member(db_session, factories, scene, "Колонны")
        assert arrived_ctx == scene.new_ctx

        item = _undo(db_session, scene)

        assert item["state"] == "undone"
        assert _members(db_session, scene.ctx) == {
            "Стены": before["Стены"],
            "Колонны": before["Колонны"] + [arrived],
        }
        assert _member_ids(db_session, scene.new_ctx) == []
        assert _context(db_session, scene.new_ctx).archived_at is not None

    def test_rows_of_a_new_estimate_go_to_their_parts_and_the_undo_takes_them(
        self, db_session, factories
    ):
        # Review Focus п. 2: после деления пришла новая смета КП с теми же разделами —
        # свои строки разделов, другие `chapter_item_id`, те же заголовки.
        scene = _split_scene(db_session, factories)
        before = _member_ids(db_session, scene.ctx) + _member_ids(db_session, scene.new_ctx)
        walls_ctx, walls = _new_estimate_row(
            db_session, factories, scene, ("Смета", "Корпус 2", "Стены")
        )
        columns_ctx, columns = _new_estimate_row(
            db_session, factories, scene, ("Смета", "Корпус 2", "Колонны")
        )
        assert (walls_ctx, columns_ctx) == (scene.ctx, scene.new_ctx)
        parts = journal.get_journal_item(db_session, scene.entry.id)["details"]["parts"]
        assert [(p["members_now"], p["members_after"]) for p in parts] == [(3, 6), (3, 0)]

        _undo(db_session, scene)

        assert _member_ids(db_session, scene.ctx) == sorted(before + [walls, columns])
        assert _member_ids(db_session, scene.new_ctx) == []
        routed = db_session.execute(
            sa.select(ContextMember.routed_by, ContextMember.routing_rule_id).where(
                ContextMember.context_id == scene.ctx
            )
        ).all()
        assert routed == [("default", None)] * 6

    def test_only_the_rules_of_the_record_are_removed_and_their_members_are_unpinned(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        bucket = _context(db_session, scene.ctx).bucket_id
        db_session.add(
            ContextRoutingRule(
                bucket_id=bucket, ordinal=1, context_id=scene.ctx, created_by=scene.actor,
                predicate={"kind": "nearest_chapter_equals", "value": "Фасады"},
            )
        )
        db_session.flush()
        assert _split(db_session, scene).status == "split"
        [entry] = _journal_rows(db_session)
        scene.entry = entry
        assert len(_rules(db_session, scene)) == 2

        _undo(db_session, scene)

        [kept] = _rules(db_session, scene)
        assert kept.predicate == {"kind": "nearest_chapter_equals", "value": "Фасады"}
        rows = db_session.execute(
            sa.select(ContextMember.routed_by, ContextMember.routing_rule_id).where(
                ContextMember.context_id == scene.ctx
            )
        ).all()
        assert rows == [("default", None)] * 4

    def test_the_context_goes_back_to_the_path_conflict_with_the_block_mark(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)

        _undo(db_session, scene)

        context = _context(db_session, scene.ctx)
        assert context.variant_split_hint == "path_conflict"
        assert context.auto_split_blocked_by == scene.actor
        assert context.auto_split_blocked_at is not None
        assert _values(db_session, scene.ctx) == [(None, "path_conflict")]
        variant = db_session.get(WorkVariant, context.work_variant_id)
        assert variant.values_key == values_key_of({1: None})

    def test_the_undone_record_carries_the_author_and_no_job_is_queued(self, db_session, factories):
        scene = _split_scene(db_session, factories)

        item = _undo(db_session, scene)

        assert item["undone"]["by_email"] is not None
        row = _journal_rows(db_session)[0]
        assert (row.undone_by, row.undone_at is not None) == (scene.actor, True)
        assert [j.status for j in _jobs(db_session, "auto_split", context_id=scene.ctx)] == ["done"]

    def test_a_standing_job_is_cancelled_by_the_undo(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        standing = SemanticJob(
            kind="auto_split", context_id=scene.ctx, request_hash="standing", status="pending",
            prompt_version="1", model_requested="m", place_dictionary_version=1,
            candidates_hash="c", prefix_hash="p", input_hash="i",
            response_schema_version="1", serialization_version="1",
        )
        db_session.add(standing)
        db_session.flush()

        _undo(db_session, scene)

        db_session.refresh(standing)
        assert (standing.status, standing.cancel_reason) == ("cancelled", "not_applicable")

    def test_the_second_undo_is_refused(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        _undo(db_session, scene)

        refused = _refused(lambda: _undo(db_session, scene))

        assert (refused.status_code, refused.code) == (409, "journal_already_undone")

    def test_a_manual_move_into_a_part_locks_the_undo_and_names_who_did_it(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)
        mover = factories.UserFactory.create()
        member = _members(db_session, scene.ctx)["Стены"][0]
        move_members(
            db_session, position_item_ids=[member], target_context_id=scene.new_ctx,
            actor_id=mover.id, reason="manual",
        )
        before = _state(db_session)

        refused = _refused(lambda: _undo(db_session, scene))

        assert (refused.status_code, refused.code) == (409, "journal_undo_locked")
        locked_by = refused.context["locked_by"]
        assert (locked_by["event_type"], locked_by["actor_email"]) == ("members_moved", mover.email)
        assert locked_by["at"] is not None
        assert _state(db_session) == before

    @pytest.mark.parametrize(
        "event_type", ["context_split", "context_merged", "context_archived",
                       "context_variant_assigned", "context_family_assigned"],
    )
    def test_each_listed_human_event_after_the_record_locks_the_undo(
        self, db_session, factories, event_type
    ):
        scene = _split_scene(db_session, factories)
        db_session.add(
            SemanticEvent(
                context_id=scene.new_ctx, event_type=event_type, payload={"x": 1},
                actor_id=scene.actor,
            )
        )
        db_session.flush()

        refused = _refused(lambda: _undo(db_session, scene))

        assert (refused.status_code, refused.code) == (409, "journal_undo_locked")
        assert refused.context["locked_by"]["event_type"] == event_type

    def test_an_event_of_the_system_does_not_lock(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        db_session.add(
            SemanticEvent(
                context_id=scene.new_ctx, event_type="members_moved", payload={"x": 1},
                actor_id=None,
            )
        )
        db_session.flush()

        assert _undo(db_session, scene)["state"] == "undone"

    def test_an_event_of_a_human_of_another_kind_does_not_lock(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        db_session.add(
            SemanticEvent(
                context_id=scene.new_ctx, event_type="kind_set", payload={"x": 1},
                actor_id=scene.actor,
            )
        )
        db_session.flush()

        assert _undo(db_session, scene)["state"] == "undone"

    def test_an_event_of_a_human_before_the_record_does_not_lock(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        db_session.add(
            SemanticEvent(
                context_id=scene.new_ctx, event_type="members_moved", payload={"x": 1},
                actor_id=scene.actor, created_at=scene.entry.created_at - dt.timedelta(hours=1),
            )
        )
        db_session.flush()

        assert _undo(db_session, scene)["state"] == "undone"

    def test_an_archived_part_locks_the_undo(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        _context(db_session, scene.new_ctx).archived_at = dt.datetime.now(dt.UTC)
        db_session.flush()

        refused = _refused(lambda: _undo(db_session, scene))

        assert (refused.status_code, refused.code) == (409, "journal_undo_locked")
        assert refused.context["locked_by"] == {
            "event_type": None, "actor_email": None, "at": None,
        }

    def test_a_manual_member_in_a_part_locks_the_undo(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        member = _members(db_session, scene.new_ctx)["Колонны"][0]
        db_session.execute(
            sa.update(ContextMember)
            .where(ContextMember.position_item_id == member)
            .values(routed_by="manual", routing_rule_id=None)
        )
        db_session.flush()

        refused = _refused(lambda: _undo(db_session, scene))

        assert (refused.status_code, refused.code) == (409, "journal_undo_locked")

    def test_the_item_of_a_locked_record_says_so_and_the_list_filters_it(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)
        mover = factories.UserFactory.create()
        member = _members(db_session, scene.ctx)["Стены"][0]
        move_members(
            db_session, position_item_ids=[member], target_context_id=scene.new_ctx,
            actor_id=mover.id, reason="manual",
        )

        item = journal.get_journal_item(db_session, scene.entry.id)
        locked = journal.list_journal(
            db_session, kind=None, family_id=None, state="locked", q=None, limit=50, offset=0
        )
        active = journal.list_journal(
            db_session, kind=None, family_id=None, state="active", q=None, limit=50, offset=0
        )

        assert item["state"] == "locked"
        assert item["undo"]["available"] is False
        assert item["undo"]["locked_by"]["actor_email"] == mover.email
        assert [i["id"] for i in locked["items"]] == [scene.entry.id]
        assert [i["id"] for i in active["items"]] == []
        assert locked["items"][0]["state"] == "locked"

    def test_an_unlocked_record_is_active_and_undoable(self, db_session, factories):
        scene = _split_scene(db_session, factories)

        item = journal.get_journal_item(db_session, scene.entry.id)
        listed = journal.list_journal(
            db_session, kind=None, family_id=None, state="active", q=None, limit=50, offset=0
        )

        assert item["state"] == "active"
        assert item["undo"] == {"available": True, "locked_by": None}
        assert [i["id"] for i in listed["items"]] == [scene.entry.id]
        assert item["summary_values"] == ["Стены", "Колонны"]

    def test_the_item_gives_the_parts_with_the_current_numbers(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        _new_member(db_session, factories, scene, "Колонны")

        item = journal.get_journal_item(db_session, scene.entry.id)

        assert item["details"]["parts"] == [
            {"context_id": scene.ctx, "title": "Стены", "members_now": 2, "members_after": 5},
            {"context_id": scene.new_ctx, "title": "Колонны", "members_now": 3,
             "members_after": 0},
        ]

    def test_the_restore_removes_the_block_mark_of_the_undo(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        _undo(db_session, scene)

        item = journal.restore_auto(db_session, scene.entry.id, user_id=scene.actor)

        context = _context(db_session, scene.ctx)
        assert (context.auto_split_blocked_at, context.auto_split_blocked_by) == (None, None)
        assert item["restored_at"] is not None
        again = _refused(lambda: journal.restore_auto(db_session, scene.entry.id, user_id=scene.actor))
        assert again.code == "journal_already_restored"

    def test_the_restore_leaves_the_mark_of_a_resplit_alone(self, db_session, factories):
        scene = _split_scene(db_session, factories)
        journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=2)
        other = _context(db_session, scene.ctx)
        other.auto_split_blocked_at = dt.datetime.now(dt.UTC)
        other.auto_split_blocked_by = scene.actor
        db_session.flush()

        journal.restore_auto(db_session, scene.entry.id, user_id=scene.actor)

        context = _context(db_session, scene.ctx)
        assert context.auto_split_blocked_by == scene.actor


# ---------------------------------------------------------------------------
#  «Поправить»
# ---------------------------------------------------------------------------

_DEEP = [
    (("Смета", "Корпус", "Стены", "Бетон"), 1),
    (("Смета", "Корпус", "Стены", "Кирпич"), 1),
    (("Смета", "Корпус", "Колонны", "Бетон"), 1),
]
_DEEP_FIRST = {"Бетон": "стены", "Кирпич": "колонны", "Стены": "стены", "Колонны": "колонны"}


class TestResplit:
    def _scene(self, db, factories):
        scene = _split_scene(db, factories, _DEEP, _DEEP_FIRST, level=2)
        return scene

    def test_the_resplit_undoes_without_the_mark_and_queues_a_job_with_the_level(
        self, db_session, factories
    ):
        scene = self._scene(db_session, factories)

        item = journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=3)

        assert item["state"] == "undone"
        context = _context(db_session, scene.ctx)
        assert (context.auto_split_blocked_at, context.auto_split_blocked_by) == (None, None)
        assert context.variant_split_hint == "path_conflict"
        assert len(_member_ids(db_session, scene.ctx)) == 3
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.split_level) == ("pending", 3)
        assert [j.split_level for j in _jobs(db_session, "auto_split", context_id=scene.ctx)] == [
            2, 3,
        ]

    def test_the_new_job_splits_at_the_given_level_and_writes_a_new_record(
        self, db_session, factories
    ):
        scene = self._scene(db_session, factories)
        journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=3)
        _only_auto_split(db_session)

        claim = worker.claim_next(db_session, settings=S, now=NOW)
        outcome = run_auto_split_job(db_session, claim=claim, ask=_ask(_DEEP_FIRST), settings=S)

        assert outcome.status == "split", outcome
        rows = _journal_rows(db_session)
        assert [row.kind for row in rows] == ["split", "split"]
        assert rows[0].undone_at is not None and rows[1].undone_at is None
        assert rows[1].payload["level"] == 3
        assert [g["title"] for g in rows[1].payload["groups"]] == ["Бетон", "Кирпич"]
        assert rows[1].id == outcome.action_id

    def test_a_locked_record_is_not_resplit_and_nothing_is_queued(self, db_session, factories):
        scene = self._scene(db_session, factories)
        member = _members(db_session, scene.ctx)["Бетон"][0]
        move_members(
            db_session, position_item_ids=[member], target_context_id=scene.new_ctx,
            actor_id=scene.actor, reason="manual",
        )
        before = _state(db_session)
        jobs_before = len(_jobs(db_session, "auto_split"))

        refused = _refused(
            lambda: journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=3)
        )

        assert (refused.status_code, refused.code) == (409, "journal_undo_locked")
        assert _state(db_session) == before
        assert len(_jobs(db_session, "auto_split")) == jobs_before

    def test_a_level_that_gives_no_groups_is_refused_before_any_write(self, db_session, factories):
        scene = self._scene(db_session, factories)
        before = _state(db_session)

        refused = _refused(
            lambda: journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=9)
        )

        assert (refused.status_code, refused.code) == (409, "journal_resplit_no_groups")
        assert _state(db_session) == before

    def test_an_undone_record_is_not_resplit(self, db_session, factories):
        scene = self._scene(db_session, factories)
        _undo(db_session, scene)

        refused = _refused(
            lambda: journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=3)
        )

        assert (refused.status_code, refused.code) == (409, "journal_already_undone")

    def test_a_record_of_another_kind_is_not_resplit(self, db_session, factories):
        scene = _scene(db_session, factories)
        from services.ai_journal import record_action

        action_id = record_action(
            db_session, kind="value_added", family_id=scene.family.id,
            payload={"text": "а", "origin_context_id": None, "from_composite_id": None},
        )

        refused = _refused(
            lambda: journal.resplit_action(db_session, action_id, user_id=scene.actor, level=1)
        )

        assert (refused.status_code, refused.code) == (409, "journal_undo_not_applicable")

    def test_a_resplit_at_the_level_of_a_finished_job_reuses_the_job(self, db_session, factories):
        scene = self._scene(db_session, factories)

        journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=2)

        jobs = _jobs(db_session, "auto_split", context_id=scene.ctx)
        assert len(jobs) == 1
        assert (jobs[0].status, jobs[0].split_level) == ("pending", 2)


# ---------------------------------------------------------------------------
#  HTTP
# ---------------------------------------------------------------------------

class TestRoutes:
    def test_the_undo_route_returns_the_undone_item(self, admin_client, db_session, factories):
        scene = _split_scene(db_session, factories)
        db_session.commit()

        response = admin_client.post(f"{BASE}/{scene.entry.id}/undo")

        assert response.status_code == 200, response.text
        assert response.json()["state"] == "undone"
        assert _context(db_session, scene.ctx).auto_split_blocked_by == admin_client.user.id

    def test_the_locked_refusal_carries_the_code_and_who_locked(
        self, admin_client, db_session, factories
    ):
        scene = _split_scene(db_session, factories)
        mover = factories.UserFactory.create()
        member = _members(db_session, scene.ctx)["Стены"][0]
        move_members(
            db_session, position_item_ids=[member], target_context_id=scene.new_ctx,
            actor_id=mover.id, reason="manual",
        )
        db_session.commit()

        response = admin_client.post(f"{BASE}/{scene.entry.id}/undo")

        assert response.status_code == 409
        detail = response.json()["detail"]
        assert detail["code"] == "journal_undo_locked"
        assert detail["locked_by"]["event_type"] == "members_moved"
        assert detail["locked_by"]["actor_email"] == mover.email

    def test_the_resplit_route_takes_a_level(self, admin_client, db_session, factories):
        scene = _split_scene(db_session, factories, _DEEP, _DEEP_FIRST)
        db_session.commit()

        response = admin_client.post(f"{BASE}/{scene.entry.id}/resplit", json={"level": 3})

        assert response.status_code == 200, response.text
        assert response.json()["state"] == "undone"
        assert _jobs(db_session, "auto_split", context_id=scene.ctx)[-1].split_level == 3

    @pytest.mark.parametrize("body", [{"level": -1}, {}, {"level": "x"}, {"level": 1, "extra": 1}])
    def test_a_bad_resplit_body_is_422(self, admin_client, db_session, factories, body):
        scene = _split_scene(db_session, factories)
        db_session.commit()

        assert admin_client.post(f"{BASE}/{scene.entry.id}/resplit", json=body).status_code == 422

    def test_the_resplit_refusal_keeps_its_code(self, admin_client, db_session, factories):
        scene = _split_scene(db_session, factories)
        db_session.commit()

        response = admin_client.post(f"{BASE}/{scene.entry.id}/resplit", json={"level": 9})

        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "journal_resplit_no_groups"

    def test_the_restore_route_clears_the_mark(self, admin_client, db_session, factories):
        scene = _split_scene(db_session, factories)
        admin_client.post(f"{BASE}/{scene.entry.id}/undo")

        response = admin_client.post(f"{BASE}/{scene.entry.id}/restore-auto")

        assert response.status_code == 200, response.text
        assert _context(db_session, scene.ctx).auto_split_blocked_at is None

    def test_the_item_and_list_reads_write_nothing(self, admin_client, db_session, factories):
        scene = _split_scene(db_session, factories)
        db_session.commit()
        seen: list[str] = []

        def _tick(_conn, _cursor, statement, *_args, **_kwargs):
            if not statement.startswith(("SAVEPOINT", "RELEASE SAVEPOINT", "ROLLBACK TO SAVEPOINT")):
                seen.append(statement)

        engine = db_session.get_bind()
        sa.event.listen(engine, "before_cursor_execute", _tick)
        try:
            item = admin_client.get(f"{BASE}/{scene.entry.id}")
            listing = admin_client.get(BASE, params={"state": "locked"})
            active = admin_client.get(BASE, params={"state": "active"})
        finally:
            sa.event.remove(engine, "before_cursor_execute", _tick)

        assert (item.status_code, listing.status_code, active.status_code) == (200, 200, 200)
        assert item.json()["details"]["parts"][0]["members_now"] == 2
        assert seen and [
            s for s in seen if s.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))
        ] == []

    @pytest.mark.parametrize("suffix", ["/1/undo", "/1/resplit", "/1/restore-auto"])
    def test_a_member_is_refused_on_every_action(self, member_client, suffix):
        response = member_client.post(f"{BASE}{suffix}", json={"level": 1})

        assert response.status_code == 403


# ---------------------------------------------------------------------------
#  Первый круг правок ревью
# ---------------------------------------------------------------------------

def _capture_for_update(db):
    """Контекст-менеджер: `FOR UPDATE`-операторы по порядку их выполнения."""
    from contextlib import contextmanager

    @contextmanager
    def _cm():
        seen: list[str] = []

        def _tick(_conn, _cursor, statement, *_args, **_kwargs):
            if "FOR UPDATE" in statement:
                seen.append(statement)

        engine = db.get_bind()
        sa.event.listen(engine, "before_cursor_execute", _tick)
        try:
            yield seen
        finally:
            sa.event.remove(engine, "before_cursor_execute", _tick)

    return _cm()


def _first(seen, table):
    return next(i for i, s in enumerate(seen) if f"FROM {table}" in s)


class TestLockOrder:
    """Порядок замков записи тот же, что у слияния в Review и `apply_values`: строка каталога
    корзины раньше самой корзины (встречный порядок давал бы взаимную блокировку)."""

    def test_the_write_locks_the_catalog_row_before_the_bucket(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)

        with _capture_for_update(db_session) as seen:
            assert _write(db_session, scene, prepared).status == "split"

        assert _first(seen, "catalog_positions") < _first(seen, "context_buckets")

    def test_the_undo_locks_the_catalog_row_before_the_bucket(self, db_session, factories):
        scene = _split_scene(db_session, factories)

        with _capture_for_update(db_session) as seen:
            _undo(db_session, scene)

        assert _first(seen, "catalog_positions") < _first(seen, "context_buckets")


class TestPrivacyOfSentBodies:
    def test_a_changed_input_after_the_claim_sends_nothing_to_the_model(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _scene(committing_db, committing_factories)
        committing_db.commit()
        with committing_session_factory() as other:
            claim = worker.claim_next(other, settings=S, now=NOW)
        assert claim is not None and claim.kind == SemanticJobKind.auto_split
        chapter = committing_db.get(PositionItem, _chapter_of(committing_db, scene, "Колонны"))
        chapter.job_title_in_proposal = "Перегородки"
        committing_db.commit()
        before = _state(committing_db)
        calls: list = []

        class _Spy:
            def complete(self, body, *, timeout_s):
                calls.append(body)
                raise AssertionError("модель не должна вызываться")

        worker._run_auto_split_claim(
            committing_session_factory, _Spy(), claim, settings=S, clock=lambda: NOW
        )

        assert calls == []
        job = _job(committing_db, scene, status="cancelled")
        assert (job.status, job.cancel_reason, job.claim_token) == (
            "cancelled", "input_changed", None,
        )
        assert [j.status for j in _jobs(committing_db, "auto_split", context_id=scene.ctx)] == [
            "cancelled", "pending",
        ]
        assert _state(committing_db) == before
        committing_db.expire_all()
        [attempt] = committing_db.execute(
            sa.select(SemanticJobAttempt).where(SemanticJobAttempt.job_id == job.id)
        ).scalars()
        assert attempt.finished_at is not None


class TestResplitUnavailable:
    def test_a_context_that_cannot_queue_the_job_is_refused_before_the_undo(
        self, db_session, factories
    ):
        from tests.integration.test_work_variants_core import _set_pending
        from tests.integration.test_work_variants_schema import _family

        scene = _split_scene(db_session, factories)
        _set_pending(
            db_session, factories, scene.ctx,
            _family(db_session, status="active", definition="Другая"),
        )
        before = _state(db_session)

        refused = _refused(
            lambda: journal.resplit_action(db_session, scene.entry.id, user_id=scene.actor, level=2)
        )

        assert (refused.status_code, refused.code) == (409, "journal_resplit_unavailable")
        assert _state(db_session) == before
        assert _journal_rows(db_session)[0].undone_at is None


class TestMergedGroupTitle:
    def test_the_rest_group_merged_with_a_heading_does_not_leave_a_dangling_plus(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, _WITH_REST)

        assert _split(
            db_session, scene, {"": "балки", "Стены": "балки", "Колонны": "колонны"}, level=2,
        ).status == "split"

        [entry] = _journal_rows(db_session)
        assert [g["title"] for g in entry.payload["groups"]] == ["Стены", "Колонны"]

    def test_the_rest_group_alone_keeps_the_empty_title(self, db_session, factories):
        scene = _scene(db_session, factories, _WITH_REST)

        assert _split(
            db_session, scene, {"": "балки", "Стены": "стены", "Колонны": "колонны"}, level=2,
        ).status == "split"

        [entry] = _journal_rows(db_session)
        assert entry.payload["groups"][0]["title"] == ""


class TestRestoreQueuesTheSplit:
    def test_the_restore_queues_the_job_again_while_the_context_is_in_conflict(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)
        _undo(db_session, scene)
        assert [j.status for j in _jobs(db_session, "auto_split", context_id=scene.ctx)] == ["done"]

        journal.restore_auto(db_session, scene.entry.id, user_id=scene.actor)

        context = _context(db_session, scene.ctx)
        assert (context.auto_split_blocked_at, context.auto_split_blocked_by) == (None, None)
        assert [j.status for j in _jobs(db_session, "auto_split", context_id=scene.ctx)] == [
            "pending"
        ]

    def test_the_restore_queues_nothing_when_the_context_is_no_longer_in_conflict(
        self, db_session, factories
    ):
        scene = _split_scene(db_session, factories)
        _undo(db_session, scene)
        _context(db_session, scene.ctx).variant_split_hint = None
        db_session.flush()

        journal.restore_auto(db_session, scene.entry.id, user_id=scene.actor)

        assert [j.status for j in _jobs(db_session, "auto_split", context_id=scene.ctx)] == ["done"]


# ---------------------------------------------------------------------------
#  Части деления несут семью к моменту сверки очереди
# ---------------------------------------------------------------------------

class TestPartsCarryTheFamilyBeforeTheQueueIsReconciled:
    def test_an_auto_split_queues_no_family_suggestion_job_and_the_parts_have_the_family(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        # Семья контекста принята: часть наследует и это состояние, и ей предложение не нужно.
        _context(db_session, scene.ctx).semantic_state = "CONFIRMED"
        db_session.flush()

        assert _split(db_session, scene).status == "split"

        parts = _all_contexts(db_session, scene)
        assert len(parts) == 2
        for part in parts:
            assert _context(db_session, part).work_family_id == scene.family.id
        new_ctx = [c for c in parts if c != scene.ctx][0]
        assert [
            (job.status, job.cancel_reason)
            for job in _jobs(db_session, "family_suggestion", context_id=new_ctx)
        ] == [("cancelled", "not_applicable")]

    def test_a_suggestion_job_of_another_context_stays_live(self, db_session, factories):
        scene = _scene(db_session, factories)
        other = _second_context(db_session, factories, scene.world)
        from services.semantic_reconcile import NO_CAP, reconcile_semantic_jobs

        reconcile_semantic_jobs(db_session, [other], cap=NO_CAP, source="operation")
        live_before = [
            job.id for job in _jobs(db_session, "family_suggestion", context_id=other)
            if job.status == "pending"
        ]
        assert live_before, "у другого контекста есть живое задание предложения"

        assert _split(db_session, scene).status == "split"

        assert [
            job.id for job in _jobs(db_session, "family_suggestion", context_id=other)
            if job.status == "pending"
        ] == live_before

    def test_the_values_of_the_group_are_set_when_the_queue_is_reconciled(
        self, db_session, factories, monkeypatch
    ):
        import services.semantic_reconcile as reconcile_module

        seen: list[tuple] = []
        real = reconcile_module.reconcile_semantic_jobs

        def spy(db, context_ids, **kwargs):
            for context_id in context_ids:
                values = db.execute(
                    sa.select(FamilyParameterValue.value, ContextParameterValue.source)
                    .select_from(ContextParameterValue)
                    .outerjoin(
                        FamilyParameterValue, FamilyParameterValue.id == ContextParameterValue.value_id
                    )
                    .where(ContextParameterValue.context_id == context_id)
                ).all()
                family = db.execute(
                    sa.select(CatalogContext.work_family_id).where(CatalogContext.id == context_id)
                ).scalar_one()
                seen.append((context_id, values, family))
            return real(db, context_ids, **kwargs)

        monkeypatch.setattr(reconcile_module, "reconcile_semantic_jobs", spy)
        scene = _scene(db_session, factories)
        seen.clear()

        assert _split(db_session, scene).status == "split"

        by_context: dict[int, tuple] = {}
        for context_id, values, family in seen:
            by_context.setdefault(context_id, (values, family))  # первая сверка контекста
        new_ctx = [c for c in _all_contexts(db_session, scene) if c != scene.ctx][-1]
        assert by_context[new_ctx] == ([("колонны", "path")], scene.family.id)

    def test_a_manual_split_of_a_context_without_a_family_still_queues_a_suggestion(
        self, db_session, factories
    ):
        from tests.integration import test_semantic_queue_hooks_ops as ops

        scene = ops._scene(db_session, factories, [("Стены", 2), ("Пол", 1)])
        ops._settle(db_session, scene.context_id)

        new_context_id = ops._split_out(db_session, scene, "Стены")

        assert _context(db_session, new_context_id).work_family_id is None
        [job] = ops._jobs(db_session, new_context_id)
        assert (job.kind, job.status) == ("family_suggestion", "pending")


# ---------------------------------------------------------------------------
#  Потерянное деление: после input_changed ставится одно новое задание
# ---------------------------------------------------------------------------

_STILL_ELIGIBLE = (
    "values_answer_bumped_revision", "chain_changed", "value_set_by_hand",
    "new_schema_version", "member_arrived",
)
_NO_LONGER_ELIGIBLE = ("member_moved_by_hand", "split_blocked")


def _split_jobs(db, scene):
    return _jobs(db, "auto_split", context_id=scene.ctx)


class TestTheSplitIsNotLostWhenTheInputChanged:
    def test_a_values_answer_of_another_context_bumps_the_revision_and_stales_the_write(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        guard, plan, answers = _prepared(db_session, scene)
        revision = db_session.get(FamilyParameterSchema, scene.schema.id).revision

        _bump_revision_by_a_values_answer(db_session, scene, "Колонны")

        db_session.expire_all()
        assert db_session.get(FamilyParameterSchema, scene.schema.id).revision == revision + 1
        assert current_fingerprint(db_session, scene.ctx, plan, settings=S) != guard.expected_request_hash
        outcome = _write(db_session, scene, (guard, plan, answers))
        assert (outcome.status, outcome.reason) == ("input_changed", "input_changed")

    @pytest.mark.parametrize("change", _STILL_ELIGIBLE)
    def test_an_eligible_context_gets_one_new_job_with_the_fresh_fingerprint(
        self, db_session, factories, change
    ):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        old_hash = prepared[0].expected_request_hash
        _CHANGES[change](db_session, scene, "Колонны")

        outcome = _write(db_session, scene, prepared)

        assert outcome.status == "input_changed"
        old, new = _split_jobs(db_session, scene)
        assert (old.status, old.cancel_reason, old.claim_token) == ("cancelled", "input_changed", None)
        assert (new.status, new.cancel_reason, new.claim_token) == ("pending", None, None)
        current = prepare_auto_split(db_session, scene.ctx, level=None, settings=S)
        assert new.request_hash == current.rendered.request_hash != old_hash

    def test_the_new_job_is_taken_and_splits_the_context(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _bump_revision_by_a_values_answer(db_session, scene, "Колонны")
        assert _write(db_session, scene, prepared).status == "input_changed"
        _only_auto_split(db_session)

        claim = worker.claim_next(db_session, settings=S, now=NOW)
        outcome = run_auto_split_job(db_session, claim=claim, ask=_ask(), settings=S)

        assert outcome.status == "split"
        assert [job.status for job in _split_jobs(db_session, scene)] == ["cancelled", "done"]

    @pytest.mark.parametrize("change", _NO_LONGER_ELIGIBLE)
    def test_a_context_that_is_no_longer_eligible_gets_no_new_job(
        self, db_session, factories, change
    ):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _CHANGES[change](db_session, scene, "Колонны")

        outcome = _write(db_session, scene, prepared)

        assert outcome.status == "input_changed"
        [only] = _split_jobs(db_session, scene)
        assert (only.status, only.cancel_reason) == ("cancelled", "input_changed")

    def test_an_archived_context_gets_no_new_job(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _context(db_session, scene.ctx).archived_at = dt.datetime.now(dt.UTC)
        db_session.flush()

        outcome = _write(db_session, scene, prepared)

        assert outcome.status == "input_changed"
        assert [job.status for job in _split_jobs(db_session, scene)] == ["cancelled"]

    def test_a_lost_claim_queues_nothing(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _bump_revision_by_a_values_answer(db_session, scene, "Колонны")
        _job(db_session, scene).claim_token = uuid.uuid4()
        db_session.flush()

        outcome = _write(db_session, scene, prepared)

        assert outcome.status == "lost_claim"
        assert [job.status for job in _split_jobs(db_session, scene)] == ["running"]

    def test_a_context_that_became_not_a_work_gets_no_new_job(self, db_session, factories):
        scene = _scene(db_session, factories)
        prepared = _prepared(db_session, scene)
        _context(db_session, scene.ctx).semantic_state = "NOT_APPLICABLE"
        db_session.flush()

        outcome = _write(db_session, scene, prepared)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert [job.status for job in _split_jobs(db_session, scene)] == ["cancelled"]

    def test_the_worker_close_of_a_drifted_job_queues_the_new_one_too(self, db_session, factories):
        from services.auto_split import close_auto_split_job
        from services.work_variants import JobGuard

        scene = _scene(db_session, factories)
        guard, _plan, _answers = _prepared(db_session, scene)
        _bump_revision_by_a_values_answer(db_session, scene, "Колонны")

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
        assert [job.status for job in _split_jobs(db_session, scene)] == ["cancelled", "pending"]


# ---------------------------------------------------------------------------
#  Ответ группы остался конфликтом: подсказка не снимается
# ---------------------------------------------------------------------------

_DEEPER_COLUMNS = [
    (("Смета", "Корпус 2", "Стены"), 2),
    (("Смета", "Корпус 2", "Колонны", "Блок А"), 1),
    (("Смета", "Корпус 2", "Колонны", "Блок Б"), 1),
]
_COLUMNS_FIRST = [_DEEPER_COLUMNS[1], _DEEPER_COLUMNS[2], _DEEPER_COLUMNS[0]]
#: От ближайшего раздела: «Колонны» под разными блоками — одна группа, а внутри неё
#: остаётся различие на уровне 1 (часть сама «к делению»).
_NEAREST_COLUMNS = [
    (("Смета", "Корпус 2", "Стены"), 2),
    (("Смета", "Блок А", "Колонны"), 1),
    (("Смета", "Блок Б", "Колонны"), 1),
]
_NEAREST_COLUMNS_FIRST = [_NEAREST_COLUMNS[1], _NEAREST_COLUMNS[2], _NEAREST_COLUMNS[0]]


def _answers_with_conflict(plan, conflicting_titles):
    """Ответы по группам: у групп из `conflicting_titles` конфликт, у прочих — значение."""
    return {
        index: {
            1: (
                ValueItem(1, "conflict", None, None)
                if group.title in conflicting_titles
                else ValueItem(1, "value", "стены", "name")
            )
        }
        for index, group in enumerate(plan.groups)
    }


class TestConflictPersists:
    def test_one_group_with_a_conflict_answer_keeps_the_hint_and_queues_nothing(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        guard, plan, _ = _prepared(db_session, scene)
        answers = _answers_with_conflict(plan, {"Стены", "Колонны"})
        before = _state(db_session)

        outcome = _write(db_session, scene, (guard, plan, answers))

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "not_split", None, "conflict_persists",
        )
        assert _context(db_session, scene.ctx).variant_split_hint == "path_conflict"
        assert _values(db_session, scene.ctx) == [(None, "path_conflict")]
        assert _journal_rows(db_session) == []
        assert _rules(db_session, scene) == []
        assert _all_contexts(db_session, scene) == [scene.ctx]
        assert _state(db_session)["context_members"] == before["context_members"]
        [only] = _split_jobs(db_session, scene)
        assert (only.status, only.claim_token) == ("done", None)

    @pytest.mark.parametrize("specs", [_DEEPER_COLUMNS, _COLUMNS_FIRST])
    def test_a_part_that_stays_in_conflict_keeps_the_hint_and_queues_nothing(
        self, db_session, factories, specs
    ):
        scene = _scene(db_session, factories, specs)
        guard, plan, _ = _prepared(db_session, scene, level=2)
        answers = _answers_with_conflict(plan, {"Колонны"})

        outcome = _write(db_session, scene, (guard, plan, answers))

        assert (outcome.status, outcome.reason) == ("split", None)
        parts = _all_contexts(db_session, scene)
        assert len(parts) == 2
        columns = next(c for c in parts if "Блок А" in _members(db_session, c))
        walls = next(c for c in parts if c != columns)
        assert _members(db_session, walls).keys() == {"Стены"}
        assert _values(db_session, walls) == [("стены", "path")]
        assert _context(db_session, walls).variant_split_hint is None
        assert _values(db_session, columns) == [(None, "path_conflict")]
        assert _context(db_session, columns).variant_split_hint == "path_conflict"
        assert [job.status for job in _jobs(db_session, "auto_split", context_id=walls)] == (
            ["done"] if walls == scene.ctx else []
        )
        assert [job.status for job in _jobs(db_session, "auto_split", context_id=columns)] == (
            ["done"] if columns == scene.ctx else []
        )

    @pytest.mark.parametrize("specs", [_NEAREST_COLUMNS, _NEAREST_COLUMNS_FIRST])
    def test_from_the_nearest_a_part_that_stays_in_conflict_keeps_the_hint_and_queues_nothing(
        self, db_session, factories, specs
    ):
        scene = _scene(db_session, factories, specs)
        guard, plan, _ = _prepared(db_session, scene)
        assert (plan.basis, plan.level) == ("nearest", 0)
        answers = _answers_with_conflict(plan, {"Колонны"})

        outcome = _write(db_session, scene, (guard, plan, answers))

        assert (outcome.status, outcome.reason) == ("split", None)
        parts = _all_contexts(db_session, scene)
        assert len(parts) == 2
        columns = next(c for c in parts if "Колонны" in _members(db_session, c))
        walls = next(c for c in parts if c != columns)
        assert _members(db_session, walls).keys() == {"Стены"}
        assert len(_member_ids(db_session, columns)) == 2
        assert _values(db_session, walls) == [("стены", "path")]
        assert _context(db_session, walls).variant_split_hint is None
        assert _values(db_session, columns) == [(None, "path_conflict")]
        assert _context(db_session, columns).variant_split_hint == "path_conflict"
        assert [job.status for job in _jobs(db_session, "auto_split", context_id=walls)] == (
            ["done"] if walls == scene.ctx else []
        )
        assert [job.status for job in _jobs(db_session, "auto_split", context_id=columns)] == (
            ["done"] if columns == scene.ctx else []
        )


def test_the_split_and_its_undo_write_values_without_the_suspect_rule(
    db_session, factories, monkeypatch
):
    # Спека разбиения по разделам §3.2: внутри автоделения и отмены деления подсказки ставит
    # само автоделение, правило подозрения в `apply_values` выключено.
    import services.auto_split as auto_split

    real, calls = auto_split.apply_values, []

    def spy(*args, **kwargs):
        calls.append(kwargs.get("split_suspect", True))
        return real(*args, **kwargs)

    monkeypatch.setattr(auto_split, "apply_values", spy)

    scene = _split_scene(db_session, factories)
    assert calls and set(calls) == {False}

    calls.clear()
    _undo(db_session, scene)
    assert calls and set(calls) == {False}
