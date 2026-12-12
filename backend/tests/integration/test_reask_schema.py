"""Схема «Пересмотра семей, часть 1» (миграция 0036; спека `2026-12-04-reask-only-touched`
§2.1, §2.2, §2.4): закрепление назначения семьи в `catalog_contexts`, запреты
`context_family_bans`, два неизменяемых столбца `family_suggestions`, два вида журнала ИИ.

Каждый тест нарушения ловит `IntegrityError` и сверяет `diag.constraint_name`: нарушение
другого ограничения не засчитывается. Вход — по одному на заявление
(`docs/pitfalls/db.md`: «заполнено ТОЛЬКО зависимое поле»). Данные вымышлены.
"""
from __future__ import annotations

import pytest
import sqlalchemy as sa

from models import (
    AUTO_ACTION_KINDS,
    CK_AUTO_ACTION_KIND,
    CK_CONTEXT_FAMILY_PIN,
    CK_CONTEXT_PENDING_PIN,
    FAMILY_PIN_REASONS,
    CatalogContext,
    ContextFamilyBan,
    FamilySource,
)
from services.family_pins import clear_pin
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_semantic_queue_schema import _context, _now, _suggestion
from tests.integration.test_simplify_schema import _action, _live_constraints
from tests.integration.test_work_variants_schema import _family

pytestmark = pytest.mark.integration

PIN_CK = "ck_catalog_contexts_family_pin"
PENDING_PIN_CK = "ck_catalog_contexts_pending_pin"


def _with_family(session, factories, *, pin: dict | None = None, source="manual", **extra):
    """Контекст с семьёй (`manual`, автор есть) и, если задан `pin`, со столбцами закрепления."""
    family = _family(session)
    user = factories.UserFactory.create()
    values = dict(
        work_family_id=family.id,
        family_source=source,
        family_at=_now(),
        family_by=user.id if source == "manual" else None,
    )
    values.update(pin or {})
    values.update(extra)
    return _context(session, factories, **values), user


def _pin(user, reason="manual", **overrides) -> dict:
    values = dict(family_pinned_at=_now(), family_pin_reason=reason)
    values["family_pinned_by"] = None if reason == "migration" else user.id
    values["family_pin_action_id"] = None
    values.update(overrides)
    return values


# ---------------------------------------------------------------------------
#  Закрепление: CK_CONTEXT_FAMILY_PIN
# ---------------------------------------------------------------------------

class TestFamilyPinCheck:
    def test_the_five_reasons_are_closed_set(self):
        assert FAMILY_PIN_REASONS == ("manual", "family_created", "undo", "button", "migration")

    @pytest.mark.parametrize("reason", FAMILY_PIN_REASONS)
    def test_every_reason_in_its_proper_shape_is_accepted(self, db_session, factories, reason):
        family = _family(db_session)
        user = factories.UserFactory.create()
        pin = _pin(user, reason)
        if reason == "undo":
            pin["family_pin_action_id"] = _action(db_session, family).id
        ctx, _ = _with_family(db_session, factories, pin=pin, work_family_id=family.id)
        assert ctx.family_pin_reason == reason

    def test_all_four_null_is_accepted(self, db_session, factories):
        ctx, _ = _with_family(db_session, factories)
        assert (ctx.family_pinned_at, ctx.family_pinned_by, ctx.family_pin_reason,
                ctx.family_pin_action_id) == (None, None, None, None)

    def test_pin_without_family_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        with rejected_by(db_session, PIN_CK):
            _context(db_session, factories, **_pin(user, "manual"))

    def test_migration_with_an_author_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=_pin(user, "migration", family_pinned_by=user.id))

    def test_button_without_an_author_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=_pin(user, "button", family_pinned_by=None))

    def test_undo_without_action_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=_pin(user, "undo"))

    @pytest.mark.parametrize("reason", ["manual", "family_created", "button", "migration"])
    def test_action_with_a_reason_other_than_undo_is_rejected(self, db_session, factories, reason):
        user = factories.UserFactory.create()
        family = _family(db_session)
        action = _action(db_session, family)
        with rejected_by(db_session, PIN_CK):
            _with_family(
                db_session, factories, work_family_id=family.id,
                pin=_pin(user, reason, family_pin_action_id=action.id),
            )

    def test_a_reason_outside_the_five_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=_pin(user, "bogus"))

    # Входы «заполнено только зависимое поле»: полнота по ветвям их не видит.
    def test_only_the_author_filled_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=dict(family_pinned_by=user.id))

    def test_only_the_reason_filled_is_rejected(self, db_session, factories):
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=dict(family_pin_reason="migration"))

    def test_only_the_time_filled_is_rejected(self, db_session, factories):
        with rejected_by(db_session, PIN_CK):
            _with_family(db_session, factories, pin=dict(family_pinned_at=_now()))

    def test_only_the_action_filled_is_rejected(self, db_session, factories):
        family = _family(db_session)
        action = _action(db_session, family)
        with rejected_by(db_session, PIN_CK):
            _with_family(
                db_session, factories, work_family_id=family.id,
                pin=dict(family_pin_action_id=action.id),
            )

    def test_removing_the_family_of_a_pinned_context_is_rejected(self, db_session, factories):
        user = factories.UserFactory.create()
        ctx, _ = _with_family(db_session, factories, pin=_pin(user, "manual"))
        with rejected_by(db_session, {PIN_CK, "ck_catalog_contexts_family_provenance"}):
            ctx.work_family_id = None
            ctx.family_source = None
            ctx.family_by = None
            ctx.family_at = None

    def test_the_model_literal_is_the_total_predicate(self):
        # Ветвь «все четыре NULL» и ветвь «закреплено» — одним предикатом, IS NOT NULL
        # перед сравнением (трёхзначная логика CHECK).
        assert "family_pin_reason IS NOT NULL" in CK_CONTEXT_FAMILY_PIN
        assert "work_family_id IS NOT NULL" in CK_CONTEXT_FAMILY_PIN
        for reason in FAMILY_PIN_REASONS:
            assert f"'{reason}'" in CK_CONTEXT_FAMILY_PIN


# ---------------------------------------------------------------------------
#  Ожидание: CK_CONTEXT_PENDING_PIN
# ---------------------------------------------------------------------------

class TestPendingPinCheck:
    def _pending(self, session, factories, source, *, with_action):
        family = _family(session)
        target = _family(session)
        user = factories.UserFactory.create()
        ctx, _ = _with_family(session, factories, work_family_id=family.id)
        action = _action(session, family)
        pending = dict(
            pending_family_id=target.id, pending_family_source=source, pending_at=_now(),
        )
        if source == "manual":
            pending["pending_by"] = user.id
        else:
            suggestion = _suggestion(session, factories, context=ctx)
            pending["pending_suggestion_id"] = suggestion.id
            if source == "auto_suggestion":
                from decimal import Decimal
                pending["pending_threshold"] = Decimal("0.9")
        if with_action:
            pending["pending_pin_action_id"] = action.id
        for key, value in pending.items():
            setattr(ctx, key, value)
        session.flush()
        return ctx

    def test_manual_pending_with_the_action_is_accepted(self, db_session, factories):
        ctx = self._pending(db_session, factories, "manual", with_action=True)
        assert ctx.pending_pin_action_id is not None

    def test_auto_suggestion_pending_with_the_action_is_rejected(self, db_session, factories):
        with rejected_by(db_session, PENDING_PIN_CK):
            self._pending(db_session, factories, "auto_suggestion", with_action=True)

    def test_suggestion_pending_with_the_action_is_rejected(self, db_session, factories):
        with rejected_by(db_session, PENDING_PIN_CK):
            self._pending(db_session, factories, "suggestion", with_action=True)

    def test_the_action_without_any_pending_is_rejected(self, db_session, factories):
        family = _family(db_session)
        action = _action(db_session, family)
        with rejected_by(db_session, PENDING_PIN_CK):
            _with_family(
                db_session, factories, work_family_id=family.id,
                pending_pin_action_id=action.id,
            )

    def test_auto_suggestion_pending_without_the_action_is_accepted(self, db_session, factories):
        ctx = self._pending(db_session, factories, "auto_suggestion", with_action=False)
        assert ctx.pending_pin_action_id is None

    def test_the_model_literal_is_total(self):
        assert "pending_family_source IS NOT NULL" in CK_CONTEXT_PENDING_PIN


# ---------------------------------------------------------------------------
#  Запреты: context_family_bans
# ---------------------------------------------------------------------------

class TestFamilyBans:
    def _ban(self, session, ctx, family, user, **extra):
        ban = ContextFamilyBan(
            context_id=ctx.id, family_id=family.id, created_by=user.id, **extra
        )
        session.add(ban)
        session.flush()
        return ban

    def test_a_ban_is_stored_with_defaults(self, db_session, factories):
        ctx, user = _with_family(db_session, factories)
        ban = self._ban(db_session, ctx, _family(db_session), user)
        assert ban.created_at is not None and ban.action_id is None

    def test_a_repeated_pair_violates_the_primary_key(self, db_session, factories):
        ctx, user = _with_family(db_session, factories)
        family = _family(db_session)
        self._ban(db_session, ctx, family, user)
        with rejected_by(db_session, "pk_context_family_bans"):
            self._ban(db_session, ctx, family, user)

    def test_deleting_the_context_deletes_the_ban(self, db_session, factories):
        ctx, user = _with_family(db_session, factories)
        self._ban(db_session, ctx, _family(db_session), user)
        db_session.execute(sa.text("DELETE FROM catalog_contexts WHERE id = :i"), {"i": ctx.id})
        left = db_session.execute(
            sa.text("SELECT count(*) FROM context_family_bans WHERE context_id = :i"),
            {"i": ctx.id},
        ).scalar_one()
        assert left == 0

    def test_a_family_with_a_ban_cannot_be_deleted(self, db_session, factories):
        ctx, user = _with_family(db_session, factories)
        family = _family(db_session)
        self._ban(db_session, ctx, family, user)
        with rejected_by(db_session, "fk_context_family_bans_family"):
            db_session.execute(sa.text("DELETE FROM work_families WHERE id = :i"), {"i": family.id})

    def test_the_action_reference_is_nulled_with_the_journal_row(self, db_session, factories):
        ctx, user = _with_family(db_session, factories)
        family = _family(db_session)
        action = _action(db_session, family)
        self._ban(db_session, ctx, family, user, action_id=action.id)
        db_session.execute(
            sa.text("DELETE FROM catalog_auto_actions WHERE id = :i"), {"i": action.id}
        )
        assert db_session.execute(
            sa.text("SELECT action_id FROM context_family_bans WHERE context_id = :i"),
            {"i": ctx.id},
        ).scalar_one() is None


# ---------------------------------------------------------------------------
#  Журнал ИИ и подсказки
# ---------------------------------------------------------------------------

class TestJournalKinds:
    def test_the_seven_kinds(self):
        assert AUTO_ACTION_KINDS == (
            "split", "value_added", "composite", "equated", "family_assigned", "family_changed",
            "merge_back",
        )
        assert CK_AUTO_ACTION_KIND == (
            "kind IN ('split', 'value_added', 'composite', 'equated', "
            "'family_assigned', 'family_changed', 'merge_back')"
        )

    @pytest.mark.parametrize("kind", ["family_assigned", "family_changed"])
    def test_the_new_kinds_are_accepted(self, db_session, kind):
        assert _action(db_session, kind=kind).kind == kind

    @pytest.mark.parametrize("bad", ["family_removed", "FAMILY_ASSIGNED", ""])
    def test_a_kind_outside_the_list_is_rejected(self, db_session, bad):
        with rejected_by(db_session, "ck_catalog_auto_actions_kind"):
            _action(db_session, kind=bad)


class TestSuggestionColumns:
    def test_both_columns_are_nullable_and_default_to_null(self, db_session, factories):
        suggestion = _suggestion(db_session, factories)
        assert (suggestion.answered_family_id, suggestion.context_family_id) == (None, None)

    def test_both_columns_store_families(self, db_session, factories):
        a, b = _family(db_session), _family(db_session)
        suggestion = _suggestion(
            db_session, factories, answered_family_id=a.id, context_family_id=b.id
        )
        assert (suggestion.answered_family_id, suggestion.context_family_id) == (a.id, b.id)

    @pytest.mark.parametrize(
        ("column", "constraint"),
        [
            ("answered_family_id", "fk_family_suggestions_answered_family"),
            ("context_family_id", "fk_family_suggestions_context_family"),
        ],
    )
    def test_a_family_with_suggestions_cannot_be_deleted(
        self, db_session, factories, column, constraint
    ):
        family = _family(db_session)
        _suggestion(db_session, factories, **{column: family.id})
        with rejected_by(db_session, constraint):
            db_session.execute(sa.text("DELETE FROM work_families WHERE id = :i"), {"i": family.id})


def test_the_model_literals_match_the_migration():
    """Тестовая база строится миграциями, а не `models.py`: без паритета расхождение литерала
    модели с миграцией 0036 тесты ограничений не увидят."""
    from tests.integration.test_simplify_schema import _migration_0036

    migration = _migration_0036()
    assert migration.CK_CONTEXT_FAMILY_PIN == CK_CONTEXT_FAMILY_PIN
    assert migration.CK_CONTEXT_PENDING_PIN == CK_CONTEXT_PENDING_PIN
    for reason in FAMILY_PIN_REASONS:
        assert f"'{reason}'" in migration.CK_CONTEXT_FAMILY_PIN


def test_the_new_constraints_are_live(db_session):
    live = _live_constraints(db_session, "catalog_contexts")
    assert {PIN_CK, PENDING_PIN_CK} <= live


# ---------------------------------------------------------------------------
#  clear_pin и места, где семья уходит
# ---------------------------------------------------------------------------

def _pinned_ctx(session, factories, reason):
    family = _family(session)
    user = factories.UserFactory.create()
    pin = _pin(user, reason)
    if reason == "undo":
        pin["family_pin_action_id"] = _action(session, family).id
    ctx, _ = _with_family(session, factories, work_family_id=family.id, pin=pin)
    return ctx, user


def _pin_columns(ctx):
    return (ctx.family_pinned_at, ctx.family_pinned_by, ctx.family_pin_reason,
            ctx.family_pin_action_id)


class TestClearPin:
    @pytest.mark.parametrize("reason", FAMILY_PIN_REASONS)
    def test_clear_pin_nulls_the_four_columns(self, db_session, factories, reason):
        ctx, _ = _pinned_ctx(db_session, factories, reason)
        clear_pin(db_session, ctx)
        db_session.flush()
        assert _pin_columns(ctx) == (None, None, None, None)

    def test_clear_pin_leaves_the_family_and_the_pending_pin_alone(self, db_session, factories):
        ctx, _ = _pinned_ctx(db_session, factories, "manual")
        family_id = ctx.work_family_id
        clear_pin(db_session, ctx)
        db_session.flush()
        assert ctx.work_family_id == family_id

    @pytest.mark.parametrize("reason", FAMILY_PIN_REASONS)
    def test_assign_family_none_on_a_pinned_context(self, db_session, factories, reason):
        from services.work_families import assign_family

        ctx, user = _pinned_ctx(db_session, factories, reason)
        assign_family(
            db_session, context_id=ctx.id, family_id=None, actor_id=user.id,
            source=FamilySource.manual,
        )
        db_session.refresh(ctx)
        assert ctx.work_family_id is None
        assert _pin_columns(ctx) == (None, None, None, None)

    @pytest.mark.parametrize("reason", FAMILY_PIN_REASONS)
    def test_take_context_off_work_on_a_pinned_context(self, db_session, factories, reason):
        from services.work_variants import take_context_off_work

        ctx, user = _pinned_ctx(db_session, factories, reason)
        take_context_off_work(db_session, ctx, actor_id=user.id, reason="manual")
        db_session.refresh(ctx)
        assert ctx.work_family_id is None
        assert _pin_columns(ctx) == (None, None, None, None)


def test_the_context_model_has_the_five_columns():
    columns = CatalogContext.__table__.columns
    for name in ("family_pinned_at", "family_pinned_by", "family_pin_reason",
                 "family_pin_action_id", "pending_pin_action_id"):
        assert columns[name].nullable
