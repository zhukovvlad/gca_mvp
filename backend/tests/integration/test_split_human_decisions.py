"""Решения человека, которых переделение родословной не затирает (ревью Codex реализации, круг 1;
спека разбиения по разделам §5.2, §5.4).

Две находки: ручное значение параметра (`context_parameter_values.source = 'manual'`, например
«Слить с…» для `off_list`) и ручной выбор семьи на дочерней части (закрепление, ожидание, другая
семья). Ключ задания — вход модели, этих решений в нём нет, поэтому защищает применимость §5.2:
она читается при постановке и заново — под замками записи (`_enter`).

Сцена — `test_split_lineage._corpus_scene`: корень R («Корпус 1») и часть C («Корпус 2»). Эталоны
записаны руками: исходы, коды причин, значения. «Ничего не записано» — снимок строк домена и
журнала до и после. Гонки идут на сессиях с настоящими коммитами; у сессий и потоков свои пределы
времени, чтобы снятая защита давала красный тест, а не зависание.
"""
from __future__ import annotations

import threading

import pytest
import sqlalchemy as sa

import crud.ai_journal as journal
import services.auto_split as auto_split
import services.family_change as family_change
import services.schema_edit as schema_edit
import services.semantic_worker as worker
from models import (
    ContextFamilyBan,
    ContextParameterValue,
    FamilyParameterValue,
    SemanticEvent,
)
from services.auto_split import (
    AutoSplitOutcome,
    auto_split_context,
    enqueue_auto_split,
    prepare_auto_split,
)
from services.family_change import FamilyChangeOutcome, request_family_change
from services.family_pins import lock_context, remove_ban, set_ban, set_pin
from services.work_families import WorkFamilyError
from services.work_variants import normalize_value
from tests.integration.test_simplify_auto_split import (
    _context,
    _journal_rows,
    _only_auto_split,
    _prepared,
    _scene,
    _split,
    _state,
    _values,
    _write,
)
from tests.integration.test_split_lineage import (
    _BY_CORPUS,
    _BY_SECTION,
    _action,
    _alive,
    _arm,
    _corpus_scene,
    _hint,
    _wait_until,
    _waiting_on_a_lock,
)
from tests.integration.test_work_variants_core import _set_pending
from tests.integration.test_work_variants_schema import _family
from tests.integration.test_work_variants_schema_life import _jobs
from tests.integration.test_work_variants_worker import NOW, S

pytestmark = pytest.mark.integration

_OFF_LIST = "Арка"


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _put_off_list(db, scene, context_id, text=_OFF_LIST):
    """Строка контекста по параметру — значение не из списка (то, что мог записать прежний ответ)."""
    db.execute(
        sa.update(ContextParameterValue)
        .where(
            ContextParameterValue.context_id == context_id,
            ContextParameterValue.parameter_id == scene.parameter_id,
        )
        .values(value_id=None, source="off_list", off_list_text=text)
    )
    db.flush()
    db.expire_all()


def _merge_with(db, scene, text=_OFF_LIST, target="балки"):
    """«Слить с…» человеком: настоящий `resolve_off_list`, строка получает источник `manual`."""
    target_id = db.execute(
        sa.select(FamilyParameterValue.id).where(
            FamilyParameterValue.parameter_id == scene.parameter_id,
            FamilyParameterValue.value == target,
        )
    ).scalar_one()
    schema_edit.resolve_off_list(
        db, family_id=scene.family.id, parameter_id=scene.parameter_id,
        text_norm=normalize_value(text), target_value_id=target_id, actor_id=scene.actor,
    )


def _manual_row(db, scene, context_id):
    """Ручное значение без побочных событий: только строка с источником `manual`."""
    db.execute(
        sa.update(ContextParameterValue)
        .where(
            ContextParameterValue.context_id == context_id,
            ContextParameterValue.parameter_id == scene.parameter_id,
        )
        .values(source="manual")
    )
    db.flush()
    db.expire_all()


def _other_family(db):
    return _family(db, status="active", definition="Другая семья")


def _pin_part(db, scene, context_id=None):
    """Человек закрепил текущую семью части: «выбрал ту же семью»."""
    return request_family_change(
        db, context_id=context_id or scene.part, family_id=_context(db, scene.ctx).work_family_id,
        actor_id=scene.actor, source="manual",
    )


def _choose_other_family(db, scene):
    """Человек выбрал для части другую семью: у части есть вариант — ставится ожидание."""
    other = _other_family(db)
    outcome = request_family_change(
        db, context_id=scene.part, family_id=other.id, actor_id=scene.actor, source="manual"
    )
    assert outcome.kind == "pending", outcome
    return other


def _ban_part(db, scene, other, context_id=None):
    """Запрет семьи части, как его ставит отмена записи журнала: под замками смены семьи."""
    context_id = context_id or scene.part
    lock_context(db, context_id, [other.id])
    set_ban(db, context_id, other.id, actor_id=scene.actor, action_id=scene.a)


def _bans(db, context_id):
    db.expire_all()
    return sorted(
        db.execute(
            sa.select(ContextFamilyBan.family_id).where(ContextFamilyBan.context_id == context_id)
        ).scalars()
    )


def _jobs_of(db, scene):
    return [(j.id, j.status, j.cancel_reason, j.request_hash)
            for j in _jobs(db, "auto_split", context_id=scene.ctx)]


def _untouched(db, scene, before, jobs_before=None):
    """Ничего не записано: домен и журнал те же, часть живая, запись деления цела."""
    assert _state(db) == before
    assert _context(db, scene.part).archived_at is None
    assert _action(db, scene.a).undone_at is None


# ---------------------------------------------------------------------------
#  Находка 1: ручное значение
# ---------------------------------------------------------------------------

class TestManualValue:
    @pytest.mark.parametrize("which", ["root", "part"])
    def test_a_lineage_with_a_manual_value_is_not_queued(self, db_session, factories, which):
        scene = _corpus_scene(db_session, factories)
        _manual_row(db_session, scene, scene.ctx if which == "root" else scene.part)
        _hint(db_session, scene.ctx)
        jobs = _jobs_of(db_session, scene)

        assert prepare_auto_split(db_session, scene.ctx, level=None, settings=S) is None
        assert prepare_auto_split(db_session, scene.part, level=None, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.part, settings=S) is None
        assert _jobs_of(db_session, scene) == jobs

    def test_a_job_queued_before_the_manual_value_is_cancelled_at_the_claim(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        _arm(db_session, scene)
        _manual_row(db_session, scene, scene.part)
        _only_auto_split(db_session)

        assert worker.claim_next(db_session, settings=S, now=NOW) is None

        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")

    @pytest.mark.parametrize("which", ["root", "part"])
    def test_a_value_merged_by_hand_between_the_answers_and_the_write_is_not_overwritten(
        self, db_session, factories, which
    ):
        # Сценарий Codex: ответ получен, затем «Слить с…» (`resolve_off_list`), затем запись.
        scene = _corpus_scene(db_session, factories)
        target = scene.ctx if which == "root" else scene.part
        _put_off_list(db_session, scene, target)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        _merge_with(db_session, scene)
        assert _values(db_session, target) == [("балки", "manual")]
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "input_changed", None, "not_applicable",
        )
        _untouched(db_session, scene, before)
        assert _values(db_session, target) == [("балки", "manual")]
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason, job.claim_token) == (
            "cancelled", "not_applicable", None,
        )
        # Постановка после записи: `None` здесь значит неприменимость, а не занятый ключ.
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None

    def test_a_manual_row_put_by_another_session_between_the_answers_and_the_write_stops_it(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _corpus_scene(committing_db, committing_factories)
        _arm(committing_db, scene)
        run = _prepared(committing_db, scene, _BY_SECTION)
        committing_db.commit()
        with committing_session_factory() as other:
            other.execute(
                sa.update(ContextParameterValue)
                .where(
                    ContextParameterValue.context_id == scene.part,
                    ContextParameterValue.parameter_id == scene.parameter_id,
                )
                .values(source="manual")
            )
            other.commit()
        before = _state(committing_db)

        outcome = _write(committing_db, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        _untouched(committing_db, scene, before)


# ---------------------------------------------------------------------------
#  Находка 2: ручной выбор семьи на дочерней части
# ---------------------------------------------------------------------------

class TestHumanFamilyChoiceOnAPart:
    def test_a_pin_chosen_by_hand_between_the_answers_and_the_write_stops_the_write(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        _pin_part(db_session, scene)
        pinned = _context(db_session, scene.part)
        assert (pinned.family_pin_reason, pinned.family_pinned_by) == ("manual", scene.actor)
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "input_changed", None, "not_applicable",
        )
        _untouched(db_session, scene, before)
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")

    def test_another_family_chosen_by_hand_between_the_answers_and_the_write_stops_the_write(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        other = _choose_other_family(db_session, scene)
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        _untouched(db_session, scene, before)
        part = _context(db_session, scene.part)
        assert (part.pending_family_id, part.pending_family_source) == (other.id, "manual")

    @pytest.mark.parametrize("how", ["pin", "pending"])
    def test_a_choice_made_before_the_job_is_queued_keeps_the_lineage_out_of_the_queue(
        self, db_session, factories, how
    ):
        scene = _corpus_scene(db_session, factories)
        if how == "pin":
            _pin_part(db_session, scene)
        else:
            _choose_other_family(db_session, scene)
        _hint(db_session, scene.ctx)
        jobs = _jobs_of(db_session, scene)

        assert prepare_auto_split(db_session, scene.ctx, level=None, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.part, settings=S) is None
        assert _jobs_of(db_session, scene) == jobs

    @pytest.mark.parametrize("how", ["pin", "pending"])
    def test_a_job_queued_before_the_choice_is_cancelled_at_the_claim(
        self, db_session, factories, how
    ):
        scene = _corpus_scene(db_session, factories)
        _arm(db_session, scene)
        if how == "pin":
            _pin_part(db_session, scene)
        else:
            _choose_other_family(db_session, scene)
        _only_auto_split(db_session)

        assert worker.claim_next(db_session, settings=S, now=NOW) is None

        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")
        assert _context(db_session, scene.part).archived_at is None

    # Решения без события человека: защищает сама применимость, а не замок записи.
    @pytest.mark.parametrize("how", ["migration_pin", "pending", "other_family"])
    def test_a_part_decision_without_an_event_makes_the_lineage_inapplicable(
        self, db_session, factories, how
    ):
        scene = _corpus_scene(db_session, factories)
        part = _context(db_session, scene.part)
        if how == "migration_pin":
            set_pin(db_session, part, reason="migration", actor_id=None)
        elif how == "pending":
            _set_pending(db_session, factories, scene.part, _other_family(db_session))
        else:
            part.work_family_id = _other_family(db_session).id
            db_session.flush()
        _hint(db_session, scene.ctx)
        assert not db_session.execute(
            sa.select(SemanticEvent.id).where(
                SemanticEvent.context_id == scene.part,
                SemanticEvent.event_type.in_(["context_family_pinned", "context_family_pending"]),
            )
        ).first()
        jobs = _jobs_of(db_session, scene)

        assert prepare_auto_split(db_session, scene.ctx, level=None, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert _jobs_of(db_session, scene) == jobs

    def test_the_pin_of_the_root_inherited_by_the_parts_does_not_stop_the_rebuild(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, [
            (("Смета", "Корпус 1", "Стены"), 1), (("Смета", "Корпус 1", "Колонны"), 1),
            (("Смета", "Корпус 2", "Стены"), 1), (("Смета", "Корпус 2", "Колонны"), 1),
        ])
        outcome = request_family_change(
            db_session, context_id=scene.ctx, family_id=_context(db_session, scene.ctx).work_family_id,
            actor_id=scene.actor, source="manual",
        )
        assert outcome.kind == "unchanged"
        # Событие закрепления написано до деления; в одной транзакции теста время у них одно.
        db_session.execute(
            sa.update(SemanticEvent)
            .where(SemanticEvent.event_type == "context_family_pinned")
            .values(created_at=sa.func.now() - sa.text("interval '1 hour'"))
        )
        assert _split(db_session, scene, _BY_CORPUS, level=1).status == "split"
        scene.part = next(c for c in _alive(db_session, scene) if c != scene.ctx)
        [entry] = _journal_rows(db_session)
        scene.a = entry.id
        pin = _context(db_session, scene.ctx)
        assert (pin.family_pin_reason, _context(db_session, scene.part).family_pinned_at) == (
            "manual", pin.family_pinned_at,
        )
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("split", None)
        alive = _alive(db_session, scene)
        assert len(alive) == 2
        for context_id in alive:
            context = _context(db_session, context_id)
            assert (context.family_pin_reason, context.family_pinned_by, context.family_pinned_at) == (
                "manual", scene.actor, pin.family_pinned_at,
            )

    def test_the_pin_of_the_root_after_the_split_does_not_lock_and_is_carried_to_the_new_parts(
        self, db_session, factories
    ):
        # Ревью Codex, круг 2: корень — первая группа записи, но его решение переделение сохраняет
        # (`_inherit_family` переносит закрепление), поэтому событие корня замком не служит.
        scene = _corpus_scene(db_session, factories)
        assert _pin_part(db_session, scene, scene.ctx).kind == "unchanged"
        root = _context(db_session, scene.ctx)
        assert (root.family_pin_reason, root.family_pinned_by) == ("manual", scene.actor)

        assert auto_split.split_lock(db_session, scene.a) is None
        item = journal.get_journal_item(db_session, scene.a)
        assert (item["state"], item["undo"]) == ("active", {"available": True, "locked_by": None})
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("split", None)
        alive = _alive(db_session, scene)
        assert len(alive) == 2
        for context_id in alive:
            context = _context(db_session, context_id)
            assert (context.family_pin_reason, context.family_pinned_by, context.family_pinned_at) == (
                "manual", scene.actor, root.family_pinned_at,
            )

    def test_the_pending_family_of_the_root_after_the_split_does_not_lock_but_stops_the_job(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        request_family_change(
            db_session, context_id=scene.ctx, family_id=_other_family(db_session).id,
            actor_id=scene.actor, source="manual",
        )
        assert _context(db_session, scene.ctx).pending_family_id is not None
        jobs = _jobs_of(db_session, scene)
        _hint(db_session, scene.ctx)

        assert auto_split.split_lock(db_session, scene.a) is None
        # Ожидание семьи на корне исключает автоделение применимостью §5.2, а не замком.
        assert prepare_auto_split(db_session, scene.ctx, level=None, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert _jobs_of(db_session, scene) == jobs

    def test_a_nested_record_counts_the_pin_of_its_own_root_only_for_the_record_above(
        self, db_session, factories
    ):
        from tests.integration.test_split_lineage import _nested_scene

        scene = _nested_scene(db_session, factories)
        # Часть C — корень записи B (первая группа) и часть записи A (не первая).
        assert _pin_part(db_session, scene, scene.part).kind == "unchanged"

        assert auto_split.split_lock(db_session, scene.b) is None
        lock = auto_split.split_lock(db_session, scene.a)
        assert lock is not None and lock["event_type"] == "context_family_pinned"

    @pytest.mark.parametrize(
        ("how", "event_type"),
        [("pin", "context_family_pinned"), ("pending", "context_family_pending")],
    )
    def test_the_choice_locks_the_undo_of_the_record(self, db_session, factories, how, event_type):
        scene = _corpus_scene(db_session, factories)
        if how == "pin":
            _pin_part(db_session, scene)
        else:
            _choose_other_family(db_session, scene)

        lock = auto_split.split_lock(db_session, scene.a)

        assert lock is not None and lock["event_type"] == event_type


# ---------------------------------------------------------------------------
#  Запреты семей на части (`context_family_bans`)
# ---------------------------------------------------------------------------

class TestFamilyBanOnAPart:
    """Запрет семьи (`set_ban` отменой записи журнала, `remove_ban` человеком) — ручное решение на
    части. Новые части получают запреты корня (`_inherit_family`), поэтому неприменима родословная,
    у части которой набор запрещённых семей иной, чем у корня."""

    def test_a_ban_put_between_the_answers_and_the_write_stops_the_write(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        other = _other_family(db_session)
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        _ban_part(db_session, scene, other)
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.action_id, outcome.reason) == (
            "input_changed", None, "not_applicable",
        )
        _untouched(db_session, scene, before)
        assert _bans(db_session, scene.part) == [other.id]
        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")

    def test_a_ban_put_before_the_job_is_queued_keeps_the_lineage_out_of_the_queue(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        other = _other_family(db_session)
        _ban_part(db_session, scene, other)
        _hint(db_session, scene.ctx)
        jobs = _jobs_of(db_session, scene)

        assert prepare_auto_split(db_session, scene.ctx, level=None, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.ctx, settings=S) is None
        assert enqueue_auto_split(db_session, context_id=scene.part, settings=S) is None
        assert _jobs_of(db_session, scene) == jobs
        assert _bans(db_session, scene.part) == [other.id]

    def test_a_job_queued_before_the_ban_is_cancelled_at_the_claim(self, db_session, factories):
        scene = _corpus_scene(db_session, factories)
        other = _other_family(db_session)
        _arm(db_session, scene)
        _ban_part(db_session, scene, other)
        _only_auto_split(db_session)

        assert worker.claim_next(db_session, settings=S, now=NOW) is None

        job = _jobs(db_session, "auto_split", context_id=scene.ctx)[-1]
        assert (job.status, job.cancel_reason) == ("cancelled", "not_applicable")
        assert _context(db_session, scene.part).archived_at is None

    def test_a_ban_of_the_root_removed_from_a_part_by_hand_stops_the_write(
        self, db_session, factories
    ):
        scene = _corpus_scene(db_session, factories)
        other = _other_family(db_session)
        for context_id in (scene.ctx, scene.part):
            db_session.add(
                ContextFamilyBan(context_id=context_id, family_id=other.id, created_by=scene.actor)
            )
        db_session.flush()
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)
        assert remove_ban(
            db_session, context_id=scene.part, family_id=other.id, actor_id=scene.actor
        )
        before = _state(db_session)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        _untouched(db_session, scene, before)
        assert (_bans(db_session, scene.ctx), _bans(db_session, scene.part)) == ([other.id], [])

    def test_the_bans_of_the_root_copied_to_the_parts_do_not_stop_the_rebuild(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, [
            (("Смета", "Корпус 1", "Стены"), 1), (("Смета", "Корпус 1", "Колонны"), 1),
            (("Смета", "Корпус 2", "Стены"), 1), (("Смета", "Корпус 2", "Колонны"), 1),
        ])
        other = _other_family(db_session)
        db_session.add(
            ContextFamilyBan(context_id=scene.ctx, family_id=other.id, created_by=scene.actor)
        )
        db_session.flush()
        assert _split(db_session, scene, _BY_CORPUS, level=1).status == "split"
        scene.part = next(c for c in _alive(db_session, scene) if c != scene.ctx)
        [entry] = _journal_rows(db_session)
        scene.a = entry.id
        # Копия запрета при делении пишет событие `context_family_ban_set` с автором запрета, но
        # замком отмены оно не служит: иначе заперлось бы каждое деление корня с запретом.
        assert auto_split.split_lock(db_session, scene.a) is None
        _arm(db_session, scene)
        run = _prepared(db_session, scene, _BY_SECTION)

        outcome = _write(db_session, scene, run)

        assert (outcome.status, outcome.reason) == ("split", None)
        for context_id in _alive(db_session, scene):
            assert _bans(db_session, context_id) == [other.id]


# ---------------------------------------------------------------------------
#  Гонки: общий замок записи и ручных решений
# ---------------------------------------------------------------------------

class TestRaceWithTheHumanDecisions:
    """Обе транзакции кончаются сами: пределы времени сессий и потоков короче зависания.

    Ручная запись значения (`schema_edit`: `_require_editable`) и смена семьи
    (`acquire_family_locks`) берут семью части — ту же, что запись автоделения берёт у корня
    (`_acquire_domain_locks`, `FOR UPDATE`). Второй участник ждёт коммита первого и видит его."""

    @staticmethod
    def _limited(db):
        db.execute(sa.text("SET LOCAL lock_timeout = '6s'"))
        db.execute(sa.text("SET LOCAL statement_timeout = '15s'"))

    def _scene(self, committing_db, committing_factories, *, off_list=False):
        scene = _corpus_scene(committing_db, committing_factories)
        scene.other = _other_family(committing_db)
        if off_list:
            _put_off_list(committing_db, scene, scene.part)
        _arm(committing_db, scene)
        run = _prepared(committing_db, scene, _BY_SECTION)
        committing_db.commit()
        return scene, run

    def _rebuild(self, factory, scene, run, results):
        guard, _plan, answers = run
        with factory() as db:
            try:
                self._limited(db)
                results["auto"] = auto_split_context(
                    db, root_id=scene.ctx, answers=answers, level=None, guard=guard, settings=S
                )
                db.commit()
            except Exception as exc:  # noqa: BLE001 — поток отдаёт исключение теста
                results["auto"] = exc
                db.rollback()

    def _human(self, factory, results, action):
        with factory() as db:
            try:
                self._limited(db)
                results["human"] = action(db)
                db.commit()
            except Exception as exc:  # noqa: BLE001
                results["human"] = exc
                db.rollback()

    def test_the_manual_value_holds_the_family_and_the_rebuild_waits_and_writes_nothing(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories, off_list=True)
        holding, release = threading.Event(), threading.Event()
        real = schema_edit.invalidate_values_jobs

        def paused(*args, **kwargs):
            outcome = real(*args, **kwargs)
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"
            return outcome

        monkeypatch.setattr(schema_edit, "invalidate_values_jobs", paused)
        results: dict = {}
        human = threading.Thread(
            target=self._human,
            args=(committing_session_factory, results, lambda db: _merge_with(db, scene)),
        )
        human.start()
        assert holding.wait(15), f"ручная запись не дошла до паузы: {results}"
        auto = threading.Thread(
            target=self._rebuild, args=(committing_session_factory, scene, run, results)
        )
        auto.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        human.join(30)
        auto.join(30)

        assert waited, f"переделение не ждёт ручной записи: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert results["human"] is None, results["human"]
        outcome = results["auto"]
        assert isinstance(outcome, AutoSplitOutcome), outcome
        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        committing_db.expire_all()
        assert _values(committing_db, scene.part) == [("балки", "manual")]
        assert _context(committing_db, scene.part).archived_at is None
        assert len(_journal_rows(committing_db)) == 1
        assert _action(committing_db, scene.a).undone_at is None

    def test_the_rebuild_holds_the_family_and_the_manual_value_waits_and_sees_the_result(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories, off_list=True)
        holding, release = threading.Event(), threading.Event()
        real = auto_split._lock_lineage_actions

        def paused(db, lineage):
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"
            return real(db, lineage)

        monkeypatch.setattr(auto_split, "_lock_lineage_actions", paused)
        results: dict = {}
        auto = threading.Thread(
            target=self._rebuild, args=(committing_session_factory, scene, run, results)
        )
        auto.start()
        assert holding.wait(15)
        human = threading.Thread(
            target=self._human,
            args=(committing_session_factory, results, lambda db: _merge_with(db, scene)),
        )
        human.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        auto.join(30)
        human.join(30)

        assert waited, f"ручная запись не ждёт замка семьи: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert isinstance(results["auto"], AutoSplitOutcome), results["auto"]
        assert results["auto"].status == "split"
        # Человек видит коммит переделения: строки `off_list` уже нет — «Слить с…» нечего сливать.
        refused = results["human"]
        assert isinstance(refused, WorkFamilyError), refused
        assert refused.code == "off_list_not_found"

    def test_the_family_choice_holds_the_family_and_the_rebuild_waits_and_writes_nothing(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories)
        holding, release = threading.Event(), threading.Event()
        real = family_change._pin_chosen_current

        def paused(db, context, *, actor_id):
            real(db, context, actor_id=actor_id)
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"

        monkeypatch.setattr(family_change, "_pin_chosen_current", paused)
        results: dict = {}
        human = threading.Thread(
            target=self._human,
            args=(committing_session_factory, results, lambda db: _pin_part(db, scene)),
        )
        human.start()
        assert holding.wait(15), f"закрепление не дошло до паузы: {results}"
        auto = threading.Thread(
            target=self._rebuild, args=(committing_session_factory, scene, run, results)
        )
        auto.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        human.join(30)
        auto.join(30)

        assert waited, f"переделение не ждёт выбора семьи: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert isinstance(results["human"], FamilyChangeOutcome), results["human"]
        outcome = results["auto"]
        assert isinstance(outcome, AutoSplitOutcome), outcome
        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        committing_db.expire_all()
        part = _context(committing_db, scene.part)
        assert (part.archived_at, part.family_pin_reason) == (None, "manual")
        assert len(_journal_rows(committing_db)) == 1
        assert _action(committing_db, scene.a).undone_at is None

    def test_the_rebuild_holds_the_family_and_the_family_choice_waits_without_a_deadlock(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories)
        holding, release = threading.Event(), threading.Event()
        real = auto_split._lock_lineage_actions

        def paused(db, lineage):
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"
            return real(db, lineage)

        monkeypatch.setattr(auto_split, "_lock_lineage_actions", paused)
        results: dict = {}
        auto = threading.Thread(
            target=self._rebuild, args=(committing_session_factory, scene, run, results)
        )
        auto.start()
        assert holding.wait(15)
        human = threading.Thread(
            target=self._human,
            args=(committing_session_factory, results, lambda db: _pin_part(db, scene)),
        )
        human.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        auto.join(30)
        human.join(30)

        assert waited, f"выбор семьи не ждёт замка семьи: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert isinstance(results["auto"], AutoSplitOutcome), results["auto"]
        assert results["auto"].status == "split"
        # Человек дождался коммита и закончил сам: ни взаимной блокировки, ни предела ожидания.
        assert isinstance(results["human"], FamilyChangeOutcome | WorkFamilyError), results["human"]

    def test_the_ban_holds_the_family_and_the_rebuild_waits_and_writes_nothing(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene, run = self._scene(committing_db, committing_factories)
        holding, release = threading.Event(), threading.Event()

        def ban_and_wait(db):
            _ban_part(db, scene, scene.other)
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"

        results: dict = {}
        human = threading.Thread(
            target=self._human, args=(committing_session_factory, results, ban_and_wait)
        )
        human.start()
        assert holding.wait(15), f"запрет не дошёл до паузы: {results}"
        auto = threading.Thread(
            target=self._rebuild, args=(committing_session_factory, scene, run, results)
        )
        auto.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        human.join(30)
        auto.join(30)

        assert waited, f"переделение не ждёт запрета: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert results["human"] is None, results["human"]
        outcome = results["auto"]
        assert isinstance(outcome, AutoSplitOutcome), outcome
        assert (outcome.status, outcome.reason) == ("input_changed", "not_applicable")
        assert _bans(committing_db, scene.part) == [scene.other.id]
        assert _context(committing_db, scene.part).archived_at is None
        assert len(_journal_rows(committing_db)) == 1
        assert _action(committing_db, scene.a).undone_at is None

    def test_the_rebuild_holds_the_family_and_the_ban_waits_without_a_deadlock(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene, run = self._scene(committing_db, committing_factories)
        holding, release = threading.Event(), threading.Event()
        real = auto_split._lock_lineage_actions

        def paused(db, lineage):
            holding.set()
            assert release.wait(15), "переделение не дождалось человека"
            return real(db, lineage)

        monkeypatch.setattr(auto_split, "_lock_lineage_actions", paused)
        results: dict = {}
        auto = threading.Thread(
            target=self._rebuild, args=(committing_session_factory, scene, run, results)
        )
        auto.start()
        assert holding.wait(15)
        human = threading.Thread(
            target=self._human,
            args=(committing_session_factory, results,
                  lambda db: _ban_part(db, scene, scene.other)),
        )
        human.start()
        waited = _wait_until(lambda: _waiting_on_a_lock(committing_session_factory))
        release.set()
        auto.join(30)
        human.join(30)

        assert waited, f"запрет не ждёт замка семьи: {results}"
        assert not auto.is_alive() and not human.is_alive()
        assert isinstance(results["auto"], AutoSplitOutcome), results["auto"]
        assert results["auto"].status == "split"
        # Человек дождался коммита и закончил сам: ни взаимной блокировки, ни предела ожидания.
        assert results["human"] is None or isinstance(results["human"], WorkFamilyError), results["human"]
