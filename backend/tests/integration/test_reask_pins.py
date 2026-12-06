"""Пересмотр семей, часть 1, задача 3 (спека `2026-12-04-reask-only-touched-design.md` §5):
правило закрепления `pin_for`, закрепление в точках назначения, «Закрепить» / «Открепить»,
запреты, позднее ожидание в `apply_values` и поля карточки. Данные вымышленные."""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa

from config import settings as app_settings
from models import (
    CatalogContext,
    ContextFamilyBan,
    ContextParameterValue,
    FamilySource,
    SuggestionDecision,
)
from services.auto_split import _inherit_family
from services.family_change import request_family_change
from services.family_pins import pin_context, pin_for, remove_ban, set_pin, unpin_context
from services.semantic_decisions import assign_other_family, confirm_suggestions
from services.work_families import WorkFamilyError, assign_family, merge_families
from tests.integration.test_work_variants_core import _events, _table_rows
from tests.integration.test_work_variants_family_change import (
    THRESHOLD,
    _apply_pending,
    _bind_source,
    _ctx,
    _pending_scene,
    _publish,
    _sug,
    _two_families,
    _with_variant,
)

pytestmark = pytest.mark.integration

BASE = "/api/v1/semantic"


@pytest.fixture(autouse=True)
def _threshold(monkeypatch):
    monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", THRESHOLD)


def _pin_raw(db, scene, context_id, reason="manual"):
    context = db.get(CatalogContext, context_id)
    context.family_pinned_at = dt.datetime.now(dt.UTC)
    context.family_pinned_by = None if reason == "migration" else scene.user.id
    context.family_pin_reason = reason
    db.flush()
    return context


def _ban(db, scene, context_id, family_id, action_id=None):
    db.add(
        ContextFamilyBan(
            context_id=context_id, family_id=family_id, created_by=scene.user.id,
            action_id=action_id,
        )
    )
    db.flush()


def _bans(db, context_id):
    db.expire_all()
    return sorted(
        db.execute(
            sa.select(ContextFamilyBan.family_id).where(ContextFamilyBan.context_id == context_id)
        ).scalars()
    )


def _decide(db, suggestion, decision, user_id=None):
    suggestion.decision = decision
    suggestion.decided_by = None if decision.startswith("auto") else user_id
    suggestion.decided_at = dt.datetime.now(dt.UTC)
    db.flush()


# ---------------------------------------------------------------------------
#  pin_for
# ---------------------------------------------------------------------------

class TestPinFor:
    @pytest.mark.parametrize(
        ("source", "decision", "action", "expected"),
        [
            ("manual", None, None, ("manual", None)),
            ("manual", None, 7, ("undo", 7)),
            ("suggestion", "family_created", None, ("family_created", None)),
            ("suggestion", "accepted", None, None),
            ("suggestion", "accepted_pending", None, None),
            ("auto_suggestion", "auto_accepted", None, None),
            ("auto_suggestion", "auto_pending", None, None),
        ],
    )
    def test_table(self, source, decision, action, expected):
        decision_value = SuggestionDecision(decision) if decision else None
        assert pin_for(FamilySource(source), decision_value, action) == expected

    def test_set_pin_records_actor_reason_and_action(self, db_session, factories):
        scene = _two_families(db_session, factories)
        context = _bind_source(db_session, scene, scene.context_ids[0], scene.family)
        set_pin(db_session, context, reason="button", actor_id=scene.user.id)
        assert (context.family_pin_reason, context.family_pinned_by) == ("button", scene.user.id)
        assert context.family_pin_action_id is None


# ---------------------------------------------------------------------------
#  Точки назначения
# ---------------------------------------------------------------------------

class TestAssignmentPoints:
    def test_manual_assignment_pins_with_reason_manual(self, db_session, factories):
        scene = _two_families(db_session, factories)
        request_family_change(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=scene.user.id, source="manual",
        )
        context = _ctx(db_session, scene.context_ids[0])
        assert (context.work_family_id, context.family_pin_reason) == (scene.family_b.id, "manual")
        assert context.family_pinned_by == scene.user.id

    def test_accepting_a_suggestion_does_not_pin(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _publish(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        report = confirm_suggestions(db_session, suggestion_ids=[sug.id], actor_id=scene.user.id)
        assert report.confirmed == [sug.id]
        context = _ctx(db_session, scene.context_ids[0])
        assert context.work_family_id == scene.family_b.id
        assert context.family_pinned_at is None

    def test_other_family_pins(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _publish(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        assign_other_family(
            db_session, suggestion_id=sug.id, family_id=scene.family_c.id, actor_id=scene.user.id
        )
        context = _ctx(db_session, scene.context_ids[0])
        assert (context.work_family_id, context.family_pin_reason) == (scene.family_c.id, "manual")

    def test_family_created_decision_pins(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _publish(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _decide(db_session, sug, "family_created", scene.user.id)
        assign_family(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=scene.user.id, source=FamilySource.suggestion, suggestion_id=sug.id,
        )
        assert _ctx(db_session, scene.context_ids[0]).family_pin_reason == "family_created"

    def test_automatic_assignment_does_not_pin(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _publish(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _decide(db_session, sug, "auto_accepted", scene.user.id)
        assign_family(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=None, source=FamilySource.auto_suggestion, suggestion_id=sug.id,
            threshold=THRESHOLD, confidence=Decimal("0.9"),
        )
        assert _ctx(db_session, scene.context_ids[0]).family_pinned_at is None

    def test_a_change_of_family_drops_the_old_pin_and_sets_by_table(self, db_session, factories):
        scene = _two_families(db_session, factories)
        _bind_source(db_session, scene, scene.context_ids[0], scene.family)
        _pin_raw(db_session, scene, scene.context_ids[0], "button")
        sug = _publish(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _decide(db_session, sug, "accepted", scene.user.id)
        assign_family(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=scene.user.id, source=FamilySource.suggestion, suggestion_id=sug.id,
        )
        assert _ctx(db_session, scene.context_ids[0]).family_pinned_at is None

    def test_removing_the_family_removes_the_pin(self, db_session, factories):
        scene = _two_families(db_session, factories)
        _bind_source(db_session, scene, scene.context_ids[0], scene.family)
        _pin_raw(db_session, scene, scene.context_ids[0])
        assign_family(
            db_session, context_id=scene.context_ids[0], family_id=None, actor_id=scene.user.id
        )
        context = _ctx(db_session, scene.context_ids[0])
        assert (context.work_family_id, context.family_pinned_at) == (None, None)

    def test_a_manual_pending_that_is_applied_pins(self, db_session, factories):
        scene = _pending_scene(db_session, factories, source="manual")
        assert _apply_pending(db_session, scene).applied
        assert _ctx(db_session, scene.context_id).family_pin_reason == "manual"

    def test_an_accepted_pending_that_is_applied_does_not_pin(self, db_session, factories):
        scene = _pending_scene(db_session, factories, source="suggestion")
        assert _apply_pending(db_session, scene).applied
        assert _ctx(db_session, scene.context_id).family_pinned_at is None

    def test_a_pending_set_by_an_undo_is_applied_with_reason_undo(self, db_session, factories):
        # Спека §5.1: причина `undo` и ссылка на запись журнала берутся из
        # `pending_pin_action_id` в момент переключения; столбец ожидания очищается.
        from tests.integration.test_simplify_schema import _action

        scene = _pending_scene(db_session, factories, source="manual")
        action = _action(db_session, scene.family_b)
        context = _ctx(db_session, scene.context_id)
        context.pending_pin_action_id = action.id
        db_session.flush()
        assert _apply_pending(db_session, scene).applied
        context = _ctx(db_session, scene.context_id)
        assert (context.family_pin_reason, context.family_pin_action_id) == ("undo", action.id)
        assert context.pending_pin_action_id is None

    def test_clearing_a_pending_set_by_an_undo_clears_its_action(self, db_session, factories):
        from services.family_change import clear_pending
        from tests.integration.test_simplify_schema import _action

        scene = _pending_scene(db_session, factories, source="manual")
        action = _action(db_session, scene.family_b)
        context = _ctx(db_session, scene.context_id)
        context.pending_pin_action_id = action.id
        db_session.flush()
        clear_pending(db_session, context, outcome="cancelled", actor_id=scene.user.id)
        db_session.flush()
        context = _ctx(db_session, scene.context_id)
        assert (context.pending_family_id, context.pending_pin_action_id) == (None, None)

    def test_auto_split_part_inherits_the_pin(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол А", "Пол Б"))
        source_id, target_id = scene.context_ids[0], scene.context_ids[1]
        _bind_source(db_session, scene, source_id, scene.family)
        _pin_raw(db_session, scene, source_id, "button")
        _inherit_family(db_session, source_id, target_id)
        target = _ctx(db_session, target_id)
        assert (target.work_family_id, target.family_pin_reason) == (scene.family.id, "button")

    def test_merge_keeps_the_pin_and_moves_bans_dropping_duplicates(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол А", "Пол Б"))
        first, second = scene.context_ids[0], scene.context_ids[1]
        _bind_source(db_session, scene, first, scene.family_b)
        _pin_raw(db_session, scene, first)
        _ban(db_session, scene, first, scene.family_c.id)
        _ban(db_session, scene, second, scene.family_c.id)
        _ban(db_session, scene, second, scene.family.id)
        merge_families(
            db_session, source_family_id=scene.family_c.id, target_family_id=scene.family.id,
            actor_id=scene.user.id,
        )
        assert _ctx(db_session, first).family_pin_reason == "manual"
        assert _bans(db_session, first) == [scene.family.id]
        assert _bans(db_session, second) == [scene.family.id]


# ---------------------------------------------------------------------------
#  Ручной выбор текущей семьи и запреты
# ---------------------------------------------------------------------------

class TestManualChoiceAndBans:
    def test_manual_assignment_of_a_banned_family_lifts_the_ban_and_pins(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        _ban(db_session, scene, scene.context_ids[0], scene.family_b.id)
        request_family_change(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=scene.user.id, source="manual",
        )
        assert _bans(db_session, scene.context_ids[0]) == []
        assert _ctx(db_session, scene.context_ids[0]).family_pin_reason == "manual"
        assert len(_events(db_session, "context_family_ban_removed")) == 1

    def test_manual_choice_of_the_current_family_pins_without_reassigning(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        variant = _with_variant(db_session, scene, context_id, scene.family)
        _ban(db_session, scene, context_id, scene.family.id)
        result = request_family_change(
            db_session, context_id=context_id, family_id=scene.family.id,
            actor_id=scene.user.id, source="manual",
        )
        assert result.kind == "unchanged"
        context = _ctx(db_session, context_id)
        assert context.family_pin_reason == "manual"
        assert context.work_variant_id == variant.id
        assert _bans(db_session, context_id) == []
        assert _events(db_session, "context_family_assigned", context_id=context_id) == []
        assert _events(db_session, "context_variant_assigned", context_id=context_id) == []

    def test_accepting_a_suggestion_of_the_current_family_does_not_pin(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _bind_source(db_session, scene, context_id, scene.family)
        sug = _publish(db_session, context_id, family_id=scene.family.id)
        _decide(db_session, sug, "accepted", scene.user.id)
        request_family_change(
            db_session, context_id=context_id, family_id=scene.family.id,
            actor_id=scene.user.id, source="suggestion", suggestion_id=sug.id,
        )
        assert _ctx(db_session, context_id).family_pinned_at is None

    def test_a_confident_suggestion_does_not_change_a_manually_chosen_current_family(
        self, db_session, factories
    ):
        from services.family_change import Thresholds, apply_publication_rules

        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _bind_source(db_session, scene, context_id, scene.family)
        request_family_change(
            db_session, context_id=context_id, family_id=scene.family.id,
            actor_id=scene.user.id, source="manual",
        )
        sug = _publish(db_session, context_id, family_id=scene.family_b.id)
        sug.confidence = Decimal("0.95")
        db_session.flush()
        apply_publication_rules(
            db_session, suggestion_id=sug.id, thresholds=Thresholds(THRESHOLD, None)
        )
        assert _ctx(db_session, context_id).work_family_id == scene.family.id

    def test_remove_ban_deletes_the_row_and_writes_the_event(self, db_session, factories):
        scene = _two_families(db_session, factories)
        _ban(db_session, scene, scene.context_ids[0], scene.family_b.id)
        assert remove_ban(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=scene.user.id,
        )
        assert _bans(db_session, scene.context_ids[0]) == []
        [event] = _events(db_session, "context_family_ban_removed")
        assert event.payload["family_id"] == scene.family_b.id
        assert not remove_ban(
            db_session, context_id=scene.context_ids[0], family_id=scene.family_b.id,
            actor_id=scene.user.id,
        )


# ---------------------------------------------------------------------------
#  «Закрепить» и «Открепить»
# ---------------------------------------------------------------------------

class TestPinAndUnpin:
    def test_pin_without_a_family_is_refused(self, db_session, factories):
        scene = _two_families(db_session, factories)
        with pytest.raises(WorkFamilyError) as raised:
            pin_context(db_session, context_id=scene.context_ids[0], actor_id=scene.user.id)
        assert raised.value.code == "pin_no_family"

    def test_pin_cancels_an_automatic_pending_with_the_author(self, db_session, factories):
        scene = _pending_scene(db_session, factories, source="auto_suggestion")
        pin_context(db_session, context_id=scene.context_id, actor_id=scene.user.id)
        context = _ctx(db_session, scene.context_id)
        assert context.pending_family_id is None
        assert (context.family_pin_reason, context.work_family_id) == ("button", scene.family.id)
        outcomes = [
            e.payload["outcome"]
            for e in _events(db_session, "context_family_pending", context_id=scene.context_id)
        ]
        assert outcomes[-1] == "cancelled"
        assert _sug(db_session, scene.suggestion.id).decided_by == scene.user.id

    def test_pin_leaves_a_human_pending_alone(self, db_session, factories):
        scene = _pending_scene(db_session, factories, source="manual")
        pin_context(db_session, context_id=scene.context_id, actor_id=scene.user.id)
        context = _ctx(db_session, scene.context_id)
        assert context.pending_family_id == scene.family_b.id
        assert context.family_pinned_at is not None

    def test_repeated_pin_is_a_no_op_without_new_events(self, db_session, factories):
        scene = _two_families(db_session, factories)
        _bind_source(db_session, scene, scene.context_ids[0], scene.family)
        pin_context(db_session, context_id=scene.context_ids[0], actor_id=scene.user.id)
        pin_context(db_session, context_id=scene.context_ids[0], actor_id=scene.user.id)
        assert len(_events(db_session, "context_family_pinned")) == 1

    def test_unpin_applies_the_rule_to_a_confident_current_answer(self, db_session, factories):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _bind_source(db_session, scene, context_id, scene.family)
        _pin_raw(db_session, scene, context_id)
        sug = _publish(db_session, context_id, family_id=scene.family_b.id)
        sug.confidence = Decimal("0.95")
        db_session.flush()
        unpin_context(
            db_session, context_id=context_id, actor_id=scene.user.id, settings=app_settings
        )
        context = _ctx(db_session, context_id)
        assert context.work_family_id == scene.family_b.id
        assert context.family_pinned_at is None
        assert context.family_source == "auto_suggestion"

    def test_unpin_with_a_variant_puts_the_change_on_hold(self, db_session, factories):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _with_variant(db_session, scene, context_id, scene.family)
        _pin_raw(db_session, scene, context_id)
        sug = _publish(db_session, context_id, family_id=scene.family_b.id)
        sug.confidence = Decimal("0.95")
        db_session.flush()
        unpin_context(
            db_session, context_id=context_id, actor_id=scene.user.id, settings=app_settings
        )
        context = _ctx(db_session, context_id)
        assert context.work_family_id == scene.family.id
        assert context.pending_family_id == scene.family_b.id

    def test_unpin_without_an_answer_only_unpins(self, db_session, factories):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _bind_source(db_session, scene, context_id, scene.family)
        _pin_raw(db_session, scene, context_id)
        unpin_context(
            db_session, context_id=context_id, actor_id=scene.user.id, settings=app_settings
        )
        context = _ctx(db_session, context_id)
        assert (context.work_family_id, context.family_pinned_at) == (scene.family.id, None)
        [event] = _events(db_session, "context_family_pinned")
        assert event.payload["pinned"] is False


# ---------------------------------------------------------------------------
#  Позднее ожидание в apply_values
# ---------------------------------------------------------------------------

def _frozen(db, context_id):
    context = _ctx(db, context_id)
    return (
        _table_rows(db, ContextParameterValue, ContextParameterValue.context_id == context_id),
        context.work_variant_id, context.work_family_id,
    )


def _no_domain_events(db, context_id):
    return (
        _events(db, "context_variant_assigned", context_id=context_id) == []
        and _events(db, "context_family_assigned", context_id=context_id) == []
    )


class TestLateValues:
    def test_values_after_the_pending_was_cancelled_by_a_pin_are_not_applied(
        self, db_session, factories
    ):
        scene = _pending_scene(db_session, factories, source="auto_suggestion")
        pin_context(db_session, context_id=scene.context_id, actor_id=scene.user.id)
        before = _frozen(db_session, scene.context_id)
        outcome = _apply_pending(db_session, scene)
        assert not outcome.applied
        assert _frozen(db_session, scene.context_id) == before
        assert _no_domain_events(db_session, scene.context_id)

    @pytest.mark.parametrize("way", ["pinned", "banned", "answer_changed"])
    def test_a_live_automatic_pending_that_is_no_longer_allowed_is_cancelled(
        self, db_session, factories, way
    ):
        scene = _pending_scene(db_session, factories, source="auto_suggestion")
        context_id = scene.context_id
        if way == "pinned":
            _pin_raw(db_session, scene, context_id, "migration")
        elif way == "banned":
            _ban(db_session, scene, context_id, scene.family_b.id)
        else:
            from tests.integration.test_reask_disposition import _rename_position

            _rename_position(db_session, context_id, "Иное наименование работы")
        before = _frozen(db_session, context_id)
        outcome = _apply_pending(db_session, scene)
        assert not outcome.applied
        assert outcome.unapplied_reason == "not_applicable"
        context = _ctx(db_session, context_id)
        assert context.pending_family_id is None
        assert _frozen(db_session, context_id) == before
        assert _no_domain_events(db_session, context_id)

    def test_a_human_pending_is_not_cancelled_by_the_check(self, db_session, factories):
        scene = _pending_scene(db_session, factories, source="manual")
        _pin_raw(db_session, scene, scene.context_id, "migration")
        _ban(db_session, scene, scene.context_id, scene.family_b.id)
        assert _apply_pending(db_session, scene).applied
        assert _ctx(db_session, scene.context_id).work_family_id == scene.family_b.id


# ---------------------------------------------------------------------------
#  Маршруты и карточка
# ---------------------------------------------------------------------------

class TestRoutesAndCard:
    def test_pin_routes_and_card_fields(self, db_session, factories, admin_client):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _bind_source(db_session, scene, context_id, scene.family)

        card = admin_client.post(f"{BASE}/contexts/{context_id}/pin").json()
        assert card["family_pin"]["reason"] == "button"
        assert card["family_history"][0]["event_type"] == "context_family_pinned"

        card = admin_client.delete(f"{BASE}/contexts/{context_id}/pin").json()
        assert card["family_pin"] is None

    def test_pin_without_a_family_is_409(self, db_session, factories, admin_client):
        scene = _two_families(db_session, factories)
        response = admin_client.post(f"{BASE}/contexts/{scene.context_ids[0]}/pin")
        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "pin_no_family"

    def test_ban_route_removes_the_ban_and_404s_on_a_missing_one(
        self, db_session, factories, admin_client
    ):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _ban(db_session, scene, context_id, scene.family_b.id)
        url = f"{BASE}/contexts/{context_id}/family-bans/{scene.family_b.id}"
        assert admin_client.get(f"{BASE}/contexts/{context_id}").json()["family_bans"][0][
            "family_title"
        ] == "Семья B"
        card = admin_client.delete(url).json()
        assert card["family_bans"] == []
        assert admin_client.delete(url).status_code == 404

    def test_history_is_five_events_newest_first(self, db_session, factories, admin_client):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        _bind_source(db_session, scene, context_id, scene.family)
        for _ in range(4):
            admin_client.post(f"{BASE}/contexts/{context_id}/pin")
            admin_client.delete(f"{BASE}/contexts/{context_id}/pin")
        history = admin_client.get(f"{BASE}/contexts/{context_id}").json()["family_history"]
        assert len(history) == 5
        assert history[0]["payload"]["pinned"] is False
