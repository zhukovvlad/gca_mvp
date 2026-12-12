"""Пересмотр семей, часть 1, задача 4 (спека `2026-12-04-reask-only-touched-design.md` §7):
записи «Журнала ИИ» `family_assigned` / `family_changed`, запертость, отмена, «вернуть
автоматику», список видов и отбор «ИИ сомневается». Данные вымышленные."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

from config import settings as app_settings
from crud import ai_journal as journal
from crud.common import DomainError
from crud.semantic_queue import _change_queue, _list_queue
from models import CatalogAutoAction, ContextFamilyBan, FamilySuggestion
from services.family_change import (
    Thresholds,
    apply_publication_rules,
    request_family_change,
)
from services.family_pins import pin_context, remove_ban, unpin_context
from services.work_families import merge_families
from services.work_variants import apply_values
from tests.integration.test_semantic_queue_decisions import _make_input_changed, _make_stale
from tests.integration.test_work_variants_core import _answer, _events
from tests.integration.test_work_variants_family_change import (
    THRESHOLD,
    _apply_pending,
    _bind_source,
    _ctx,
    _current_schema,
    _publish,
    _two_families,
    _unpublish,
    _with_variant,
)
from tests.integration.test_work_variants_material import _settings

pytestmark = pytest.mark.integration

BASE = "/api/v1/semantic"
FAMILY_KINDS = ["family_assigned", "family_changed"]


@pytest.fixture(autouse=True)
def _threshold(monkeypatch):
    monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", THRESHOLD)


def _rule(db, scene, family, confidence="0.9"):
    """Новое опубликованное предложение семьи `family` и правило публикации по нему."""
    previous = getattr(scene, "suggestion", None)
    if previous is not None and previous.is_published:
        _unpublish(db, previous)
    suggestion = _publish(db, scene.context_id, family_id=family.id)
    suggestion.confidence = Decimal(confidence)
    db.flush()
    apply_publication_rules(db, suggestion_id=suggestion.id, thresholds=Thresholds(THRESHOLD, None))
    scene.suggestion = suggestion
    return suggestion


def _actions(db, kind=None):
    db.expire_all()
    stmt = sa.select(CatalogAutoAction).order_by(CatalogAutoAction.id)
    if kind is not None:
        stmt = stmt.where(CatalogAutoAction.kind == kind)
    return list(db.execute(stmt).scalars())


def _rewind(db):
    """Всё, что случилось до сих пор, переезжает на час назад: время транзакции теста одно, а
    запертость сравнивает события с `created_at` записи строго."""
    for table in ("catalog_auto_actions", "semantic_events"):
        db.execute(sa.text(f"UPDATE {table} SET created_at = created_at - interval '1 hour'"))
    db.flush()


def _scene(db, factories, *, variant=False, bound=True, titles=("Устройство пола",)):
    scene = _two_families(db, factories, titles=titles)
    scene.context_id = scene.context_ids[0]
    if variant:
        _with_variant(db, scene, scene.context_id, scene.family)
    elif bound:
        _bind_source(db, scene, scene.context_id, scene.family)
    return scene


def _undo(db, scene, action_id):
    return journal.undo_action(db, action_id, user_id=scene.user.id)


def _restore(db, scene, action_id):
    return journal.restore_auto(db, action_id, user_id=scene.user.id)


# ---------------------------------------------------------------------------
#  Записи правила
# ---------------------------------------------------------------------------

class TestRecordsOfTheRule:
    def test_assigning_to_an_empty_context_writes_family_assigned(self, db_session, factories):
        scene = _scene(db_session, factories, bound=False)
        suggestion = _rule(db_session, scene, scene.family_b)

        [record] = _actions(db_session)
        assert record.kind == "family_assigned"
        assert (record.family_id, record.context_id) == (scene.family_b.id, scene.context_id)
        payload = record.payload
        assert payload["from_family_id"] is None
        assert payload["to_family_id"] == scene.family_b.id
        assert payload["suggestion_id"] == suggestion.id
        assert Decimal(payload["confidence"]) == Decimal("0.9")
        assert Decimal(payload["threshold"]) == THRESHOLD
        assert "wave_id" in payload and payload["wave_id"] is None
        assert payload["via_pending"] is False

    def test_an_immediate_change_writes_family_changed(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)

        [record] = _actions(db_session)
        assert record.kind == "family_changed"
        assert record.family_id == scene.family_b.id
        assert record.payload["from_family_id"] == scene.family.id
        assert record.payload["via_pending"] is False

    def test_a_pending_change_writes_one_record_when_it_is_set_and_none_on_the_switch(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)

        [record] = _actions(db_session)
        assert record.kind == "family_changed"
        assert record.payload["via_pending"] is True
        assert _ctx(db_session, scene.context_id).pending_family_id == scene.family_b.id

        scene.schema_b = _current_schema(db_session, scene.family_b)
        _apply_pending(db_session, scene)

        assert _ctx(db_session, scene.context_id).work_family_id == scene.family_b.id
        assert len(_actions(db_session)) == 1

    def test_confirm_and_none_write_nothing(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family)  # та же семья: RULE_CONFIRM
        _unpublish(db_session, scene.suggestion)
        _rule(db_session, scene, scene.family_b, confidence="0.5")  # ниже порога: RULE_NONE
        assert _actions(db_session) == []


# ---------------------------------------------------------------------------
#  Запертость
# ---------------------------------------------------------------------------

def _lock(db, action):
    db.expire_all()
    return journal.family_action_lock(db, db.get(CatalogAutoAction, action.id))


class TestLocks:
    def test_a_fresh_record_is_not_locked(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        assert _lock(db_session, record) is None

    def test_accepting_another_suggestion_with_a_pending_locks_as_human(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        _unpublish(db_session, scene.suggestion)
        other = _publish(db_session, scene.context_id, family_id=scene.family_c.id)
        other.decision = "accepted_pending"
        other.decided_by = scene.user.id
        other.decided_at = dt.datetime.now(dt.UTC)
        db_session.flush()
        request_family_change(
            db_session, context_id=scene.context_id, family_id=scene.family_c.id,
            actor_id=scene.user.id, source="suggestion", suggestion_id=other.id,
        )

        assert _lock(db_session, record) == "human"

    def test_a_pin_locks_as_human(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        pin_context(db_session, context_id=scene.context_id, actor_id=scene.user.id)

        assert _lock(db_session, record) == "human"

    def test_a_later_auto_change_of_another_answer_locks_as_later_ai(self, db_session, factories):
        scene = _scene(db_session, factories, variant=True)
        first = _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        _unpublish(db_session, first)
        _rule(db_session, scene, scene.family_c)

        assert len(_actions(db_session)) == 2
        assert _lock(db_session, record) == "later_ai"

    def test_switching_its_own_pending_does_not_lock(self, db_session, factories):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        scene.schema_b = _current_schema(db_session, scene.family_b)
        _apply_pending(db_session, scene)

        assert _lock(db_session, record) is None
        assert journal.get_journal_item(db_session, record.id)["undo"]["available"] is True

    def test_a_human_event_written_later_but_stamped_earlier_still_locks(
        self, db_session, factories
    ):
        from services.semantic_events import record_event

        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        # Транзакция человека началась раньше правила: время события меньше, `id` больше.
        event = record_event(
            db_session, event_type="context_family_pinned", context_id=scene.context_id,
            actor_id=scene.user.id,
            payload={"pinned": True, "reason": "button", "family_id": scene.family_b.id,
                     "action_id": None},
        )
        db_session.flush()
        db_session.execute(
            sa.text("UPDATE semantic_events SET created_at = created_at - interval '1 hour' "
                    "WHERE id = :id"), {"id": event.id},
        )
        assert event.id > record.payload["event_id"]
        assert _lock(db_session, record) == "human"

    def test_an_own_pending_with_a_changed_current_family_is_state_changed(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _bind_source(db_session, scene, scene.context_id, scene.family_c, "auto_suggestion")

        assert _lock(db_session, record) == "state_changed"

    def test_a_merge_that_swallowed_the_family_locks_as_state_changed(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        merge_families(
            db_session, source_family_id=scene.family_b.id, target_family_id=scene.family_c.id,
            actor_id=scene.user.id,
        )

        assert _lock(db_session, record) == "state_changed"
        with pytest.raises(DomainError) as refusal:
            _undo(db_session, scene, record.id)
        assert refusal.value.code == "journal_undo_locked"
        assert refusal.value.context == {"locked_by": "state_changed"}
        assert _ctx(db_session, scene.context_id).work_family_id == scene.family_c.id

    def test_the_unpin_in_the_same_transaction_does_not_lock_the_record_it_led_to(
        self, db_session, factories
    ):
        # «Открепить» пишет `context_family_pinned` и в той же транзакции применяет правило:
        # событие открепления не должно запирать запись, к которой оно привело (сравнение
        # времени строгое, у событий транзакции одно `now()`).
        scene = _scene(db_session, factories)
        pin_context(db_session, context_id=scene.context_id, actor_id=scene.user.id)
        answer = _publish(db_session, scene.context_id, family_id=scene.family_b.id)
        answer.confidence = Decimal("0.9")
        db_session.flush()
        _rewind(db_session)

        unpin_context(
            db_session, context_id=scene.context_id, actor_id=scene.user.id,
            settings=app_settings,
        )

        [record] = _actions(db_session)
        assert record.kind == "family_changed"
        assert _ctx(db_session, scene.context_id).work_family_id == scene.family_b.id
        assert _lock(db_session, record) is None
        assert journal.get_journal_item(db_session, record.id)["undo"]["available"] is True

    def test_a_locked_record_is_listed_as_locked_and_refused_over_http(
        self, db_session, factories, admin_client
    ):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        pin_context(db_session, context_id=scene.context_id, actor_id=scene.user.id)

        locked = journal.list_journal(
            db_session, kind=FAMILY_KINDS, family_id=None, state="locked", q=None, limit=50,
            offset=0,
        )
        active = journal.list_journal(
            db_session, kind=FAMILY_KINDS, family_id=None, state="active", q=None, limit=50,
            offset=0,
        )
        assert [i["id"] for i in locked["items"]] == [record.id]
        assert locked["items"][0]["state"] == "locked"
        assert locked["items"][0]["undo"] == {"available": False, "locked_by": "human"}
        assert active["items"] == []

        response = admin_client.post(f"{BASE}/journal/{record.id}/undo")
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "journal_undo_locked"
        assert response.json()["detail"]["locked_by"] == "human"


# ---------------------------------------------------------------------------
#  Отмена
# ---------------------------------------------------------------------------

class TestUndo:
    def test_undoing_an_immediate_change_returns_a_and_pins_it_as_undo(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        item = _undo(db_session, scene, record.id)

        context = _ctx(db_session, scene.context_id)
        assert context.work_family_id == scene.family.id
        assert (context.family_pin_reason, context.family_pin_action_id) == ("undo", record.id)
        assert item["state"] == "undone"
        assert _actions(db_session)[0].payload["undo_decision"] == {
            "pinned_family_id": scene.family.id
        }

    def test_undoing_a_change_whose_pending_is_not_switched_cancels_it_and_pins_a(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        _undo(db_session, scene, record.id)

        context = _ctx(db_session, scene.context_id)
        assert context.pending_family_id is None
        assert context.work_family_id == scene.family.id
        assert (context.family_pin_reason, context.family_pin_action_id) == ("undo", record.id)
        outcomes = [
            e.payload["outcome"]
            for e in _events(db_session, "context_family_pending", context_id=scene.context_id)
        ]
        assert outcomes[-1] == "cancelled"

    def test_undoing_a_switched_change_with_a_variant_waits_for_values_then_pins(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        scene.schema_b = _current_schema(db_session, scene.family_b)
        _apply_pending(db_session, scene)
        _rewind(db_session)

        _undo(db_session, scene, record.id)

        waiting = _ctx(db_session, scene.context_id)
        assert waiting.work_family_id == scene.family_b.id
        assert waiting.pending_family_id == scene.family.id
        assert waiting.pending_family_source == "manual"
        assert waiting.pending_pin_action_id == record.id
        assert _actions(db_session)[0].payload["undo_decision"] == {
            "pinned_family_id": scene.family.id, "via_pending": True
        }

        apply_values(
            db_session, context_id=scene.context_id,
            schema_id=_current_schema(db_session, scene.family).id, answer=_answer(),
            paths_hash="paths-1", guard=None, settings=_settings(),
        )
        done = _ctx(db_session, scene.context_id)
        assert done.work_family_id == scene.family.id
        assert (done.family_pin_reason, done.family_pin_action_id) == ("undo", record.id)
        assert done.pending_pin_action_id is None

    def test_undoing_an_assignment_removes_the_family_and_bans_it(self, db_session, factories):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)

        _undo(db_session, scene, record.id)

        context = _ctx(db_session, scene.context_id)
        assert context.work_family_id is None and context.family_pinned_at is None
        bans = db_session.execute(sa.select(ContextFamilyBan)).scalars().all()
        assert [(b.context_id, b.family_id, b.action_id) for b in bans] == [
            (scene.context_id, scene.family_b.id, record.id)
        ]
        assert _actions(db_session)[0].payload["undo_decision"] == {
            "ban_family_id": scene.family_b.id
        }
        [event] = _events(db_session, "context_family_ban_set")
        assert event.payload == {"family_id": scene.family_b.id, "action_id": record.id}

    def test_after_an_undone_assignment_a_confident_answer_goes_to_the_list_with_the_ban_mark(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)

        _unpublish(db_session, scene.suggestion)
        again = _publish(db_session, scene.context_id, family_id=scene.family_b.id)
        again.confidence = Decimal("0.95")
        db_session.flush()

        groups = _list_queue(db_session, unit_id=None, band=None, multi_owner_only=False)
        rows = [row for group in groups for row in group["rows"]]
        assert [(r["suggestion_id"], r["banned_at"] is not None) for r in rows] == [
            (again.id, True)
        ]
        assert _ctx(db_session, scene.context_id).work_family_id is None

    def test_after_the_rule_assigned_another_family_a_banned_answer_is_an_objection(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)
        _unpublish(db_session, scene.suggestion)
        again = _publish(db_session, scene.context_id, family_id=scene.family_b.id)
        again.confidence = Decimal("0.95")
        db_session.flush()
        _bind_source(db_session, scene, scene.context_id, scene.family_c, "auto_suggestion")

        groups = _change_queue(db_session, unit_id=None, band=None, multi_owner_only=False)
        rows = [row for group in groups for row in group["rows"]]
        assert [(r["suggestion_id"], r["banned_at"] is not None) for r in rows] == [
            (again.id, True)
        ]
        assert _ctx(db_session, scene.context_id).work_family_id == scene.family_c.id

    def test_a_second_undo_and_an_unknown_record_are_refused(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)
        with pytest.raises(DomainError) as again:
            _undo(db_session, scene, record.id)
        assert again.value.code == "journal_already_undone"


# ---------------------------------------------------------------------------
#  «Вернуть автоматику»
# ---------------------------------------------------------------------------

class TestRestoreAuto:
    def test_restoring_removes_its_own_pin(self, db_session, factories):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)

        item = _restore(db_session, scene, record.id)

        context = _ctx(db_session, scene.context_id)
        assert context.family_pinned_at is None and context.family_pin_action_id is None
        assert context.work_family_id == scene.family.id
        assert item["restored_at"] is not None
        pins = [e.payload for e in _events(db_session, "context_family_pinned")]
        assert pins[-1]["pinned"] is False and pins[-1]["action_id"] == record.id

    def test_a_first_restore_leaves_the_pin_and_ban_set_by_a_second_undo(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [first] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, first.id)
        unpin_context(
            db_session, context_id=scene.context_id, actor_id=scene.user.id,
            settings=app_settings,
        )
        _rewind(db_session)
        _unpublish(db_session, scene.suggestion)
        _rule(db_session, scene, scene.family_b)
        second = _actions(db_session, "family_changed")[-1]
        assert second.id != first.id
        _rewind(db_session)
        _undo(db_session, scene, second.id)
        assert _ctx(db_session, scene.context_id).family_pin_action_id == second.id

        _restore(db_session, scene, first.id)
        assert _ctx(db_session, scene.context_id).family_pin_action_id == second.id

        _restore(db_session, scene, second.id)
        assert _ctx(db_session, scene.context_id).family_pinned_at is None

    def test_a_first_restore_leaves_the_ban_of_a_second_undo(self, db_session, factories):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        [first] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, first.id)
        remove_ban(
            db_session, context_id=scene.context_id, family_id=scene.family_b.id,
            actor_id=scene.user.id,
        )
        _rewind(db_session)
        _unpublish(db_session, scene.suggestion)
        _rule(db_session, scene, scene.family_b)
        second = _actions(db_session, "family_assigned")[-1]
        assert second.id != first.id
        _rewind(db_session)
        _undo(db_session, scene, second.id)

        _restore(db_session, scene, first.id)
        assert [b.action_id for b in db_session.execute(sa.select(ContextFamilyBan)).scalars()] == [
            second.id
        ]

        _restore(db_session, scene, second.id)
        assert db_session.execute(sa.select(ContextFamilyBan)).scalars().all() == []
        assert len(_events(db_session, "context_family_ban_removed")) == 2

    def test_restoring_finds_its_ban_after_a_merge_moved_it_to_another_family(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)
        merge_families(
            db_session, source_family_id=scene.family_b.id, target_family_id=scene.family_c.id,
            actor_id=scene.user.id,
        )
        [moved] = db_session.execute(sa.select(ContextFamilyBan)).scalars().all()
        assert (moved.family_id, moved.action_id) == (scene.family_c.id, record.id)

        item = _restore(db_session, scene, record.id)

        assert db_session.execute(sa.select(ContextFamilyBan)).scalars().all() == []
        assert item["restored_at"] is not None
        [event] = _events(db_session, "context_family_ban_removed")
        assert event.payload == {"family_id": scene.family_c.id, "action_id": record.id}

    def test_restoring_leaves_a_foreign_ban_on_the_family_the_merge_dropped_into(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        [first] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, first.id)
        _rewind(db_session)
        _rule(db_session, scene, scene.family_c)
        second = _actions(db_session, "family_assigned")[-1]
        assert second.id != first.id
        _rewind(db_session)
        _undo(db_session, scene, second.id)
        # Запрет B (запись `first`) и чужой запрет C (запись `second`); слияние B -> C роняет
        # строку источника, строка C остаётся за своим владельцем.
        merge_families(
            db_session, source_family_id=scene.family_b.id, target_family_id=scene.family_c.id,
            actor_id=scene.user.id,
        )
        [kept] = db_session.execute(sa.select(ContextFamilyBan)).scalars().all()
        assert (kept.family_id, kept.action_id) == (scene.family_c.id, second.id)

        item = _restore(db_session, scene, first.id)

        [still] = db_session.execute(sa.select(ContextFamilyBan)).scalars().all()
        assert (still.family_id, still.action_id) == (scene.family_c.id, second.id)
        assert item["restored_at"] is not None
        assert _events(db_session, "context_family_ban_removed") == []

    def test_restoring_an_undo_through_a_pending_cancels_the_pending_and_keeps_b(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, variant=True)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        scene.schema_b = _current_schema(db_session, scene.family_b)
        _apply_pending(db_session, scene)
        _rewind(db_session)
        _undo(db_session, scene, record.id)

        _restore(db_session, scene, record.id)

        context = _ctx(db_session, scene.context_id)
        assert context.pending_family_id is None and context.pending_pin_action_id is None
        assert context.work_family_id == scene.family_b.id
        assert context.family_pinned_at is None

    def test_with_nothing_to_remove_the_answer_is_still_200_with_restored_at(
        self, db_session, factories, admin_client
    ):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)
        unpin_context(
            db_session, context_id=scene.context_id, actor_id=scene.user.id,
            settings=app_settings,
        )

        response = admin_client.post(f"{BASE}/journal/{record.id}/restore-auto")

        assert response.status_code == 200
        assert response.json()["restored_at"] is not None
        assert _ctx(db_session, scene.context_id).work_family_id == scene.family.id


# ---------------------------------------------------------------------------
#  Carry-over задачи 3
# ---------------------------------------------------------------------------

class TestManualChoiceRepinsUndo:
    def test_a_manual_choice_of_the_current_family_replaces_an_undo_pin(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        _rule(db_session, scene, scene.family_b)
        [record] = _actions(db_session)
        _rewind(db_session)
        _undo(db_session, scene, record.id)
        assert _ctx(db_session, scene.context_id).family_pin_reason == "undo"

        request_family_change(
            db_session, context_id=scene.context_id, family_id=scene.family.id,
            actor_id=scene.user.id, source="manual",
        )

        context = _ctx(db_session, scene.context_id)
        assert (context.family_pin_reason, context.family_pin_action_id) == ("manual", None)
        _restore(db_session, scene, record.id)
        assert _ctx(db_session, scene.context_id).family_pin_reason == "manual"


# ---------------------------------------------------------------------------
#  Список видов
# ---------------------------------------------------------------------------

class TestKindList:
    def test_the_kind_list_returns_both_family_kinds_and_counts_cover_every_kind(
        self, db_session, factories, admin_client
    ):
        scene = _scene(db_session, factories, bound=False)
        _rule(db_session, scene, scene.family_b)
        _unpublish(db_session, scene.suggestion)
        _rule(db_session, scene, scene.family_c)  # B закреплена не была: сменится на C
        kinds = sorted(a.kind for a in _actions(db_session))
        assert kinds == ["family_assigned", "family_changed"]

        body = admin_client.get(
            f"{BASE}/journal", params=[("kind", "family_assigned"), ("kind", "family_changed")]
        ).json()
        assert sorted(i["kind"] for i in body["items"]) == kinds
        assert body["total"] == 2
        assert set(body["counts"]) == {
            "split", "value_added", "composite", "equated", "family_assigned", "family_changed",
            "merge_back",
        }
        change = next(i for i in body["items"] if i["kind"] == "family_changed")["change"]
        assert change["from_family"]["title"] == "Семья B"
        assert change["to_family"]["title"] == "Семья C"
        assert change["wave_id"] is None

        one = admin_client.get(f"{BASE}/journal", params={"kind": "family_assigned"}).json()
        assert [i["kind"] for i in one["items"]] == ["family_assigned"]


# ---------------------------------------------------------------------------
#  «ИИ сомневается»
# ---------------------------------------------------------------------------

def _doubt_scene(db, factories):
    scene = _scene(
        db, factories, titles=("Устройство пола", "Монтаж плинтуса", "Окраска стен", "Побелка")
    )
    first, second, pinned, confirm = scene.context_ids
    for context_id in (first, second, pinned, confirm):
        _bind_source(db, scene, context_id, scene.family)
    _bind_source(db, scene, pinned, scene.family)
    scene.doubt_low = _publish(db, first, family_id=scene.family_b.id)
    scene.doubt_low.confidence = Decimal("0.5")
    scene.doubt_new = _publish(db, second, family_id=None)
    scene.doubt_new.confidence = Decimal("0.9")
    objection = _publish(db, pinned, family_id=scene.family_b.id)
    objection.confidence = Decimal("0.9")
    _publish(db, confirm, family_id=scene.family.id)
    db.flush()
    from models import CatalogContext

    db.get(CatalogContext, pinned).family_pinned_at = dt.datetime.now(dt.UTC)
    db.get(CatalogContext, pinned).family_pinned_by = scene.user.id
    db.get(CatalogContext, pinned).family_pin_reason = "manual"
    db.execute(
        sa.update(FamilySuggestion)
        .where(FamilySuggestion.id == scene.doubt_low.id)
        .values(created_at=dt.datetime.now(dt.UTC) - dt.timedelta(hours=2))
    )
    db.flush()
    return scene


class TestDoubts:
    def test_only_doubt_in_a_human_state_newest_first(self, db_session, factories, admin_client):
        scene = _doubt_scene(db_session, factories)

        body = admin_client.get(f"{BASE}/journal/doubts").json()

        assert [i["suggestion_id"] for i in body["items"]] == [
            scene.doubt_new.id, scene.doubt_low.id
        ]
        assert body["total"] == 2
        new, low = body["items"]
        assert new["suggested_family"] is None and new["new_family_name"] == "Новая семья"
        assert new["current_family"]["title"] == "Семья пола"
        assert new["wave_id"] is None and new["answer_state"] == "current"
        assert low["suggested_family"] == {
            "id": scene.family_b.id, "title": "Семья B"
        }
        assert Decimal(low["confidence"]) == Decimal("0.5")
        assert Decimal(low["threshold"]) == THRESHOLD
        assert low["context"]["id"] == scene.context_ids[0]
        assert low["reason"] == "проверочная причина"

    def test_total_ignores_pagination_and_the_filters_narrow_the_list(
        self, db_session, factories
    ):
        scene = _doubt_scene(db_session, factories)

        page = journal.list_doubts(
            db_session, unit_id=None, family_id=None, q=None, limit=1, offset=1
        )
        assert page["total"] == 2
        assert [i["suggestion_id"] for i in page["items"]] == [scene.doubt_low.id]

        by_family = journal.list_doubts(
            db_session, unit_id=None, family_id=scene.family_b.id, q=None, limit=50, offset=0
        )
        assert [i["suggestion_id"] for i in by_family["items"]] == [scene.doubt_low.id]
        assert by_family["total"] == 1

        by_text = journal.list_doubts(
            db_session, unit_id=None, family_id=None, q="плинтус", limit=50, offset=0
        )
        assert [i["suggestion_id"] for i in by_text["items"]] == [scene.doubt_new.id]

        by_unit = journal.list_doubts(
            db_session, unit_id=scene.unit_id, family_id=None, q=None, limit=50, offset=0
        )
        assert by_unit["total"] == 2
        other_unit = journal.list_doubts(
            db_session, unit_id=scene.unit_id + 10_000, family_id=None, q=None, limit=50,
            offset=0,
        )
        assert other_unit == {"items": [], "total": 0}

    def test_an_answer_to_an_older_family_list_stays_with_its_state_and_an_older_input_leaves(
        self, db_session, factories
    ):
        scene = _doubt_scene(db_session, factories)
        _make_stale(db_session, scene)
        _make_input_changed(db_session, scene.context_ids[1])

        body = journal.list_doubts(
            db_session, unit_id=None, family_id=None, q=None, limit=50, offset=0
        )

        assert [(i["suggestion_id"], i["answer_state"]) for i in body["items"]] == [
            (scene.doubt_low.id, "family_list")
        ]
        assert body["total"] == 1
