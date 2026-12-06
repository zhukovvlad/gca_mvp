"""Пересмотр семей, часть 1, задача 2 (спека `2026-12-04-reask-only-touched-design.md` §3, §4):
состояние ответа, правило с закреплением и запретом, разбор ответа (`disposition`), очереди,
перепроверка решений человека, две неизменяемые колонки предложения и повторное применение
недоприменённых ответов проходом очереди.

Закрепление в этих тестах ставится прямой записью столбцов: `pin_for` и `set_pin` появятся в
следующей задаче плана. Данные вымышленные.
"""
from __future__ import annotations

import datetime as dt
import itertools
from decimal import Decimal
from types import SimpleNamespace

import pytest

import services.semantic_worker as worker_module
from config import settings as app_settings
from crud.semantic_queue import list_suggestions, open_suggestion_queues
from models import (
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    ContextFamilyBan,
    FamilySuggestion,
    SemanticJob,
)
from services.family_change import (
    HUMAN_DECISION_STATES,
    Thresholds,
    UnitHashes,
    answer_state,
    apply_auto_accept,
    apply_publication_rules,
    disposition,
    preview_auto_accept,
    request_family_change,
    rule_outcome,
)
from services.family_pins import banned_families
from services.semantic_decisions import (
    DecisionConflict,
    assign_other_family,
    confirm_suggestions,
    create_family_from_suggestion,
    reject_suggestion,
)
from services.semantic_request import load_request_material
from services.semantic_worker import process_one, sweep_semantic_queue
from services.work_families import archive_family, merge_families
from tests.factories import seed_category_id
from tests.integration.test_semantic_queue_decisions import (
    _make_inapplicable,
    _make_job,
    _make_stale,
    _published,
)
from tests.integration.test_semantic_queue_worker import (
    NOW,
    _answer,
    _FakeClient,
    _response,
    _suggestions,
)
from tests.integration.test_semantic_queue_worker import S as WORKER_SETTINGS
from tests.integration.test_work_variants_core import _events
from tests.integration.test_work_variants_family_change import (
    THRESHOLD,
    _bind_source,
    _ctx,
    _publish,
    _sug,
    _two_families,
    _unpublish,
    _with_variant,
)

pytestmark = pytest.mark.integration


@pytest.fixture(autouse=True)
def _threshold(monkeypatch):
    monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", THRESHOLD)


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _pin(db, scene, context_id, family, source="manual"):
    """Контекст на семье `family` с закреплением прямой записью столбцов."""
    context = _bind_source(db, scene, context_id, family, source)
    context.family_pinned_at = dt.datetime.now(dt.UTC)
    context.family_pin_reason = "manual"
    context.family_pinned_by = scene.user.id
    db.flush()
    return context


def _ban(db, scene, context_id, family_id):
    db.add(ContextFamilyBan(context_id=context_id, family_id=family_id, created_by=scene.user.id))
    db.flush()


def _state_of(db, suggestion_id) -> str:
    db.expire_all()
    suggestion = db.get(FamilySuggestion, suggestion_id)
    material = load_request_material(db, [suggestion.context_id])[suggestion.context_id]
    job = db.get(SemanticJob, suggestion.job_id)
    return answer_state(material, suggestion, job, UnitHashes(db, settings=app_settings))


def _rows(db, queue):
    """Все строки очереди одним списком (группы раскрыты)."""
    result = list_suggestions(db, queue=queue)
    if queue == "new":
        return result["items"]
    return [row for group in result["groups"] for row in group["rows"]]


def _queued(db, context_id) -> dict[str, list]:
    """Строки контекста по очередям."""
    return {
        queue: [r for r in _rows(db, queue) if r["context_id"] == context_id]
        for queue in ("list", "new", "change")
    }


def _in_no_queue(db, context_id) -> bool:
    return not any(_queued(db, context_id).values())


def _assigned_events(db, context_id):
    return _events(db, "context_family_assigned", context_id=context_id)


def _rename_position(db, context_id, title):
    """Вход контекста (пользовательское сообщение запроса) меняется, список семей — нет."""
    context = db.get(CatalogContext, context_id)
    bucket = db.get(ContextBucket, context.bucket_id)
    position = db.get(CatalogPosition, bucket.catalog_position_id)
    position.standard_job_title = title
    db.flush()
    db.expire_all()


# ---------------------------------------------------------------------------
#  answer_state
# ---------------------------------------------------------------------------

class TestAnswerState:
    def test_same_request_hash_is_current(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)

        assert _state_of(db_session, sug.id) == "current"

    def test_inapplicable_context_is_not_applicable_even_with_the_same_hash(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _make_inapplicable(db_session, scene.context_ids[0])

        assert _state_of(db_session, sug.id) == "not_applicable"

    def test_other_input_with_the_same_family_list_is_input(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _rename_position(db_session, scene.context_ids[0], "Иное наименование работы")

        assert _state_of(db_session, sug.id) == "input"

    def test_other_family_list_with_the_same_input_is_family_list(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _make_stale(db_session, scene)

        assert _state_of(db_session, sug.id) == "family_list"

    def test_other_model_with_the_same_list_and_input_is_config(
        self, db_session, factories, monkeypatch
    ):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        monkeypatch.setattr(app_settings, "SEMANTIC_MODEL", "other/test-model")

        assert _state_of(db_session, sug.id) == "config"

    def test_a_kind_change_since_the_answer_is_input(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        context = db_session.get(CatalogContext, scene.context_ids[0])
        context.semantic_kind = "SYSTEM"
        db_session.flush()

        assert _state_of(db_session, sug.id) == "input"

    def test_input_and_family_list_diverged_together_is_input(self, db_session, factories):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        _make_stale(db_session, scene)
        _rename_position(db_session, scene.context_ids[0], "Иное наименование работы")

        assert _state_of(db_session, sug.id) == "input"

    def test_human_decision_states_are_the_three_where_a_human_decides(self):
        assert {"current", "family_list", "config"} == HUMAN_DECISION_STATES


# ---------------------------------------------------------------------------
#  rule_outcome и disposition
# ---------------------------------------------------------------------------

_T = dt.datetime(2026, 12, 6, tzinfo=dt.UTC)


def _grid():
    for (
        has_family, has_variant, pinned, banned, pending, confidence, threshold, fits, answer,
    ) in itertools.product(
        (False, True), (False, True), (False, True), (False, True),
        (None, "auto_suggestion", "manual"),
        (Decimal("0.5"), Decimal("0.95")), (None, Decimal("0.8")), (True, False),
        ("own", "other", "new"),
    ):
        if (pinned or has_variant or answer == "own") and not has_family:
            continue  # закрепление, вариант и «своя семья» без семьи контекста невозможны
        yield has_family, has_variant, pinned, banned, pending, confidence, threshold, fits, answer


class TestRuleOutcomeAndDisposition:
    def test_grid_assign_or_pending_is_auto_and_confirm_is_confirm(self):
        checked = 0
        for (
            has_family, has_variant, pinned, banned, pending, confidence, threshold, fits, answer,
        ) in _grid():
            context = SimpleNamespace(
                work_family_id=7 if has_family else None,
                family_pinned_at=_T if pinned else None,
                family_source="manual",
                work_variant_id=3 if has_variant else None,
                pending_family_id=9 if pending else None,
                pending_family_source=pending,
            )
            family_id = {"own": 7, "other": 8, "new": None}[answer]
            kwargs = dict(
                confidence=confidence, context=context, threshold=threshold, family_fits=fits,
                banned=banned,
            )
            got = disposition(
                family_id=family_id, human_pending=pending == "manual", **kwargs
            )
            checked += 1
            if family_id is None:
                # «Нужна новая»: правило не вызывается, разбор — `no_family` или `doubt`.
                assert got in ("no_family", "doubt"), (kwargs, got)
                assert (got == "no_family") == (not has_family), (kwargs, got)
                continue
            outcome = rule_outcome(family_id=family_id, **kwargs)
            assert (outcome in ("assign", "pending")) == (got == "auto"), (kwargs, answer, got)
            assert (outcome == "confirm") == (got == "confirm"), (kwargs, answer, got)
            if outcome == "none":
                assert got not in ("auto", "confirm")
        assert checked > 500

    def test_no_family_context_with_a_new_family_answer_is_no_family_not_confirm(self):
        """`None == None` не делает «нужна новая» подтверждением (Review Focus 1)."""
        context = SimpleNamespace(work_family_id=None, family_pinned_at=None)

        assert disposition(
            family_id=None, confidence=Decimal("0.9"), context=context, threshold=THRESHOLD,
            family_fits=True, banned=False, human_pending=False,
        ) == "no_family"

    def test_unfit_wins_over_objection_for_pinned_and_banned(self):
        pinned = SimpleNamespace(work_family_id=7, family_pinned_at=_T)
        plain = SimpleNamespace(work_family_id=7, family_pinned_at=None)
        base = dict(
            family_id=8, confidence=Decimal("0.95"), threshold=THRESHOLD, family_fits=False,
            human_pending=False,
        )

        assert disposition(context=pinned, banned=False, **base) == "unfit"
        assert disposition(context=plain, banned=True, **base) == "unfit"

    @pytest.mark.parametrize(
        ("row", "has_family", "pinned", "family_id", "confidence", "fits", "banned",
         "human_pending", "expected"),
        [
            (1, True, True, 7, Decimal("0.5"), False, True, True, "confirm"),
            (2, True, False, 8, Decimal("0.95"), False, False, False, "unfit"),
            (3, False, False, None, Decimal("0.95"), True, False, False, "no_family"),
            (3, False, False, 8, Decimal("0.5"), True, False, False, "no_family"),
            (3, False, False, 8, Decimal("0.95"), True, True, False, "no_family"),
            (4, True, False, 8, Decimal("0.95"), True, True, False, "objection"),
            (5, True, True, 8, Decimal("0.95"), True, False, True, "objection"),
            (6, True, False, 8, Decimal("0.95"), True, False, True, "yielded"),
            (7, True, True, None, Decimal("0.95"), True, False, False, "doubt"),
            (7, True, False, 8, Decimal("0.5"), True, True, True, "doubt"),
            (8, True, False, 8, Decimal("0.95"), True, False, False, "auto"),
            (8, False, False, 8, Decimal("0.95"), True, False, False, "auto"),
        ],
    )
    def test_each_row_of_the_table_gives_its_own_disposition(
        self, row, has_family, pinned, family_id, confidence, fits, banned, human_pending,
        expected,
    ):
        """Таблица спеки §4.2 строка в строку: перебор по сетке различает только `auto`,
        `confirm` и остальное, а очереди — только свою строку; здесь — каждое значение."""
        context = SimpleNamespace(
            work_family_id=7 if has_family else None, family_pinned_at=_T if pinned else None,
        )

        assert disposition(
            family_id=family_id, confidence=confidence, context=context, threshold=THRESHOLD,
            family_fits=fits, banned=banned, human_pending=human_pending,
        ) == expected, row

    def test_banned_family_is_read_in_one_query_per_set_of_contexts(self, db_session, factories):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        first, second = scene.context_ids
        _ban(db_session, scene, first, scene.family_b.id)

        bans = banned_families(db_session, [first, second])

        assert set(bans) == {first}
        assert set(bans[first]) == {scene.family_b.id}
        assert banned_families(db_session, []) == {}


# ---------------------------------------------------------------------------
#  Очереди
# ---------------------------------------------------------------------------

class TestQueuesFollowTheDisposition:
    def test_new_family_answer_for_a_no_family_context_goes_to_new_not_confirm(
        self, db_session, factories
    ):
        """Review Focus 1: строка в «Новой»."""
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        sug = _publish(db_session, cid, family_id=None)

        queued = _queued(db_session, cid)

        assert [r["suggestion_id"] for r in queued["new"]] == [sug.id]
        assert queued["list"] == [] and queued["change"] == []
        assert queued["new"][0]["answer_state"] == "current"

    def test_confident_banned_family_for_a_no_family_context_goes_to_list_with_the_mark(
        self, db_session, factories
    ):
        """Review Focus 2: «Семья из списка» с `banned_at`, в «Смене семьи» строки нет."""
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _ban(db_session, scene, cid, scene.family_b.id)
        sug = _publish(db_session, cid, family_id=scene.family_b.id)

        queued = _queued(db_session, cid)

        assert [r["suggestion_id"] for r in queued["list"]] == [sug.id]
        assert queued["list"][0]["banned_at"] is not None
        assert queued["list"][0]["pinned_at"] is None
        assert queued["change"] == [] and queued["new"] == []

    def test_pinned_context_with_a_confident_other_family_goes_to_change_with_pinned_at(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _pin(db_session, scene, cid, scene.family)
        sug = _publish(db_session, cid, family_id=scene.family_b.id)

        queued = _queued(db_session, cid)

        assert [r["suggestion_id"] for r in queued["change"]] == [sug.id]
        assert queued["change"][0]["pinned_at"] is not None
        assert queued["change"][0]["banned_at"] is None
        assert queued["list"] == [] and queued["new"] == []

    def test_confident_banned_family_for_a_bound_context_goes_to_change_with_banned_at(
        self, db_session, factories
    ):
        """Строка 4 таблицы: незакреплённый контекст с семьёй, уверенный ответ запрещённой
        семьей — `objection`, строка в «Смене семьи» с пометкой запрета (критерий 14)."""
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _bind_source(db_session, scene, cid, scene.family, "auto_suggestion")
        _ban(db_session, scene, cid, scene.family_b.id)
        sug = _publish(db_session, cid, family_id=scene.family_b.id)

        queued = _queued(db_session, cid)

        assert [r["suggestion_id"] for r in queued["change"]] == [sug.id]
        assert queued["change"][0]["banned_at"] is not None
        assert queued["change"][0]["pinned_at"] is None
        assert queued["list"] == [] and queued["new"] == []

    def test_unpinned_context_with_an_answer_below_the_threshold_is_in_no_queue(
        self, db_session, factories
    ):
        """`doubt`: журнал ИИ его покажет, очереди — нет."""
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _bind_source(db_session, scene, cid, scene.family, "manual")
        sug = _publish(db_session, cid, family_id=scene.family_b.id)
        sug.confidence = Decimal("0.5")
        db_session.flush()

        assert _in_no_queue(db_session, cid)

    def test_unpinned_confident_answer_waits_for_the_rule_and_is_in_no_queue(
        self, db_session, factories
    ):
        """`auto`: правило применимо, но ещё не применилось, очередь его не берёт."""
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _bind_source(db_session, scene, cid, scene.family, "suggestion")
        _publish(db_session, cid, family_id=scene.family_b.id)

        assert _in_no_queue(db_session, cid)

    def test_no_family_context_with_a_confident_answer_waits_for_the_rule_not_in_list(
        self, db_session, factories
    ):
        """`auto` у контекста без семьи: «Семья из списка» берёт только `no_family`. Ниже
        порога тот же ответ — `no_family`, он в очереди (сверка сцены)."""
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        auto_cid, low_cid = scene.context_ids
        _publish(db_session, auto_cid, family_id=scene.family_b.id)
        low = _publish(db_session, low_cid, family_id=scene.family_b.id)
        low.confidence = Decimal("0.5")
        db_session.flush()

        assert _in_no_queue(db_session, auto_cid)
        assert [r["suggestion_id"] for r in _queued(db_session, low_cid)["list"]] == [low.id]
        # Пометка строки сметы «ждёт решения в очереди» — на тех же условиях, что очереди.
        assert open_suggestion_queues(db_session, [auto_cid, low_cid]) == {low_cid: "list"}

    def test_own_family_below_the_threshold_is_confirm_and_in_no_queue(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _bind_source(db_session, scene, cid, scene.family, "manual")
        sug = _publish(db_session, cid, family_id=scene.family.id)
        sug.confidence = Decimal("0.5")
        db_session.flush()

        assert _in_no_queue(db_session, cid)

    def test_inactive_family_of_a_pinned_and_of_a_banned_context_is_in_no_queue(
        self, db_session, factories
    ):
        """`unfit`: семью ответа заархивировали после ответа (список семей изменился, ответ
        остаётся `family_list`, решать его по негодной семье нельзя)."""
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        pinned_cid, banned_cid = scene.context_ids
        _pin(db_session, scene, pinned_cid, scene.family)
        _ban(db_session, scene, banned_cid, scene.family_b.id)
        _publish(db_session, pinned_cid, family_id=scene.family_b.id)
        _publish(db_session, banned_cid, family_id=scene.family_b.id)
        archive_family(db_session, family_id=scene.family_b.id, actor_id=scene.user.id)

        assert _in_no_queue(db_session, pinned_cid)
        assert _in_no_queue(db_session, banned_cid)

    def test_a_stale_family_list_answer_is_shown_with_the_state_and_an_input_answer_is_not(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        listed_cid, input_cid = scene.context_ids
        _publish(db_session, listed_cid, family_id=scene.family_b.id).confidence = Decimal("0.5")
        _publish(db_session, input_cid, family_id=scene.family_b.id).confidence = Decimal("0.5")
        db_session.flush()
        _rename_position(db_session, input_cid, "Иное наименование работы")
        _make_stale(db_session, scene)

        listed = _queued(db_session, listed_cid)["list"]

        assert [r["answer_state"] for r in listed] == ["family_list"]
        assert _in_no_queue(db_session, input_cid)


# ---------------------------------------------------------------------------
#  Правило публикации и массовое автопринятие
# ---------------------------------------------------------------------------

def _rules(db, suggestion_id):
    return apply_publication_rules(
        db, suggestion_id=suggestion_id, thresholds=Thresholds(THRESHOLD, None)
    )


class TestRuleRespectsPinsAndBans:
    def test_publication_rule_does_not_assign_a_banned_family(self, db_session, factories):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _ban(db_session, scene, cid, scene.family_b.id)
        sug = _publish(db_session, cid, family_id=scene.family_b.id)

        assert _rules(db_session, sug.id) is None

        assert _ctx(db_session, cid).work_family_id is None
        assert _sug(db_session, sug.id).decision is None

    def test_publication_rule_does_not_change_a_pinned_assignment(self, db_session, factories):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _pin(db_session, scene, cid, scene.family, source="auto_suggestion")
        sug = _publish(db_session, cid, family_id=scene.family_b.id)

        assert _rules(db_session, sug.id) is None

        context = _ctx(db_session, cid)
        assert (context.work_family_id, context.family_source) == (
            scene.family.id, "auto_suggestion",
        )
        assert _sug(db_session, sug.id).decision is None

    def test_publication_rule_changes_an_unpinned_suggestion_assignment(
        self, db_session, factories
    ):
        """Прежнее «Принять» закрепления не ставило: автоматика его меняет."""
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        _bind_source(db_session, scene, cid, scene.family, "suggestion")
        sug = _publish(db_session, cid, family_id=scene.family_b.id)

        outcome = _rules(db_session, sug.id)

        assert outcome is not None and outcome.kind == "assigned"
        assert _ctx(db_session, cid).work_family_id == scene.family_b.id

    def test_own_family_below_the_threshold_confirms_and_supersedes_only_auto_pending(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        auto_cid, human_cid = scene.context_ids
        # Автоожидание семьи B у контекста с вариантом: ставит само правило.
        _with_variant(db_session, scene, auto_cid, scene.family, "auto_suggestion")
        first = _publish(db_session, auto_cid, family_id=scene.family_b.id)
        assert _rules(db_session, first.id).kind == "pending"
        _unpublish(db_session, first)
        own = _publish(db_session, auto_cid, family_id=scene.family.id)
        own.confidence = Decimal("0.5")
        db_session.flush()
        # Ожидание человека: ставит человек.
        _with_variant(db_session, scene, human_cid, scene.family, "manual")
        request_family_change(
            db_session, context_id=human_cid, family_id=scene.family_b.id,
            actor_id=scene.user.id, source="manual",
        )
        human_own = _publish(db_session, human_cid, family_id=scene.family.id)
        human_own.confidence = Decimal("0.5")
        db_session.flush()

        _rules(db_session, own.id)
        _rules(db_session, human_own.id)

        assert _ctx(db_session, auto_cid).pending_family_id is None
        assert _ctx(db_session, human_cid).pending_family_id == scene.family_b.id
        assert _sug(db_session, own.id).decision == "auto_accepted"

    def test_mass_auto_accept_skips_banned_and_pinned_and_changes_unpinned(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2", "Пол 3"))
        banned_cid, pinned_cid, plain_cid = scene.context_ids
        _ban(db_session, scene, banned_cid, scene.family_b.id)
        _pin(db_session, scene, pinned_cid, scene.family, source="auto_suggestion")
        _bind_source(db_session, scene, plain_cid, scene.family, "suggestion")
        for cid in scene.context_ids:
            _publish(db_session, cid, family_id=scene.family_b.id)

        preview = preview_auto_accept(db_session)
        applied = apply_auto_accept(db_session, preview_hash=preview.preview_hash)

        assert applied == {"confirm": 0, "assign": 1, "pending": 0}
        assert _ctx(db_session, banned_cid).work_family_id is None
        assert _ctx(db_session, pinned_cid).work_family_id == scene.family.id
        assert _ctx(db_session, plain_cid).work_family_id == scene.family_b.id

    def test_the_rule_and_mass_accept_ignore_an_answer_that_is_not_current(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        sug = _publish(db_session, cid, family_id=scene.family_b.id)
        _make_stale(db_session, scene)

        assert _rules(db_session, sug.id) is None
        assert preview_auto_accept(db_session).total == 0


# ---------------------------------------------------------------------------
#  Решения человека
# ---------------------------------------------------------------------------

class TestHumanDecisionsPassOnStaleAnswers:
    @pytest.mark.parametrize("state", ["family_list", "config"])
    def test_confirm_passes_and_the_event_carries_the_state(
        self, db_session, factories, monkeypatch, state
    ):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        sug = _published(db_session, cid, family_id=scene.family_b.id)
        if state == "family_list":
            _make_stale(db_session, scene)
        else:
            monkeypatch.setattr(app_settings, "SEMANTIC_MODEL", "other/test-model")

        report = confirm_suggestions(db_session, suggestion_ids=[sug.id], actor_id=scene.user.id)

        assert report.confirmed == [sug.id] and report.skipped == []
        (event,) = _assigned_events(db_session, cid)
        assert event.payload["answer_state"] == state
        assert _ctx(db_session, cid).work_family_id == scene.family_b.id

    def test_confirm_of_a_current_answer_has_no_answer_state_in_the_event(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        sug = _published(db_session, cid, family_id=scene.family_b.id)

        confirm_suggestions(db_session, suggestion_ids=[sug.id], actor_id=scene.user.id)

        (event,) = _assigned_events(db_session, cid)
        assert "answer_state" not in event.payload

    @pytest.mark.parametrize("state", ["family_list", "config"])
    def test_reject_passes(self, db_session, factories, monkeypatch, state):
        scene = _two_families(db_session, factories)
        sug = _published(db_session, scene.context_ids[0], family_id=scene.family_b.id)
        if state == "family_list":
            _make_stale(db_session, scene)
        else:
            monkeypatch.setattr(app_settings, "SEMANTIC_MODEL", "other/test-model")

        reject_suggestion(db_session, suggestion_id=sug.id, actor_id=scene.user.id)

        assert _sug(db_session, sug.id).decision == "rejected"

    def test_create_family_from_the_suggestion_passes_on_a_stale_family_list(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories)
        cid = scene.context_ids[0]
        sug = _published(db_session, cid, family_id=None)
        _make_stale(db_session, scene)

        family_id = create_family_from_suggestion(
            db_session, suggestion_id=sug.id, title="Семья из подсказки",
            definition="Что входит в семью", family_category_id=seed_category_id(db_session),
            actor_id=scene.user.id,
        )

        assert _ctx(db_session, cid).work_family_id == family_id
        assert _sug(db_session, sug.id).decision == "family_created"
        (event,) = _assigned_events(db_session, cid)
        assert event.payload["answer_state"] == "family_list"

    def test_input_state_is_still_a_conflict_for_confirm_reject_and_create_family(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2", "Пол 3"))
        sugs = [
            _published(db_session, cid, family_id=scene.family_b.id)
            for cid in scene.context_ids
        ]
        for cid in scene.context_ids:
            _rename_position(db_session, cid, f"Иное наименование {cid}")

        report = confirm_suggestions(
            db_session, suggestion_ids=[sugs[0].id], actor_id=scene.user.id
        )
        with pytest.raises(DecisionConflict) as rejected:
            reject_suggestion(db_session, suggestion_id=sugs[1].id, actor_id=scene.user.id)
        with pytest.raises(DecisionConflict) as created:
            create_family_from_suggestion(
                db_session, suggestion_id=sugs[2].id, title="Семья из подсказки",
                definition="Что входит в семью", family_category_id=seed_category_id(db_session),
                actor_id=scene.user.id,
            )

        assert report.confirmed == [] and report.skipped == [sugs[0].id]
        assert rejected.value.code == "suggestion_changed"
        assert created.value.code == "suggestion_changed"

    def test_other_family_passes_for_input_but_not_for_a_not_applicable_context(
        self, db_session, factories
    ):
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2"))
        input_cid, dead_cid = scene.context_ids
        input_sug = _published(db_session, input_cid, family_id=scene.family_b.id)
        dead_sug = _published(db_session, dead_cid, family_id=scene.family_b.id)
        _rename_position(db_session, input_cid, "Иное наименование работы")
        _make_inapplicable(db_session, dead_cid)

        assign_other_family(
            db_session, suggestion_id=input_sug.id, family_id=scene.family_c.id,
            actor_id=scene.user.id,
        )
        with pytest.raises(DecisionConflict) as caught:
            assign_other_family(
                db_session, suggestion_id=dead_sug.id, family_id=scene.family_c.id,
                actor_id=scene.user.id,
            )

        assert _ctx(db_session, input_cid).work_family_id == scene.family_c.id
        assert caught.value.code == "suggestion_changed"
        assert _ctx(db_session, dead_cid).work_family_id is None

    def test_three_families_in_a_row_from_suggestions_of_one_unit_all_pass(
        self, db_session, factories
    ):
        """Критерий 4: каждая новая семья меняет список, подсказки остальных контекстов
        становятся `family_list`, но решаются."""
        scene = _two_families(db_session, factories, titles=("Пол 1", "Пол 2", "Пол 3"))
        sugs = [_published(db_session, cid, family_id=None) for cid in scene.context_ids]

        created = [
            create_family_from_suggestion(
                db_session, suggestion_id=sug.id, title=f"Новая семья {index}",
                definition="Что входит в семью", family_category_id=seed_category_id(db_session),
                actor_id=scene.user.id,
            )
            for index, sug in enumerate(sugs, start=1)
        ]

        assert [_ctx(db_session, cid).work_family_id for cid in scene.context_ids] == created
        assert [_sug(db_session, sug.id).decision for sug in sugs] == ["family_created"] * 3


# ---------------------------------------------------------------------------
#  Колонки предложения
# ---------------------------------------------------------------------------

class TestSuggestionColumns:
    def test_the_suggestion_records_the_answered_family_and_the_family_read_by_the_claim(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _two_families(committing_db, committing_factories)
        cid = scene.context_ids[0]
        _make_job(committing_db, cid, unit_id=scene.unit_id)
        _bind_source(committing_db, scene, cid, scene.family, "manual")
        committing_db.commit()
        client = _FakeClient(_response(_answer(scene.family_b.id)))

        assert process_one(
            committing_session_factory, client, settings=WORKER_SETTINGS, clock=lambda: NOW
        ) is True

        (suggestion,) = _suggestions(committing_db, cid)
        assert suggestion.family_id == scene.family_b.id
        assert suggestion.answered_family_id == scene.family_b.id
        assert suggestion.context_family_id == scene.family.id

        # Слияние переписывает `family_id` ответа, но не неизменяемые колонки.
        merge_families(
            committing_db, source_family_id=scene.family_b.id,
            target_family_id=scene.family_c.id, actor_id=scene.user.id,
        )
        committing_db.commit()
        (merged,) = _suggestions(committing_db, cid)
        assert merged.family_id == scene.family_c.id
        assert merged.answered_family_id == scene.family_b.id
        assert merged.context_family_id == scene.family.id

    def test_a_no_family_context_records_none_in_context_family_id(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _two_families(committing_db, committing_factories)
        _make_job(committing_db, scene.context_ids[0], unit_id=scene.unit_id)
        committing_db.commit()
        client = _FakeClient(_response(_answer(scene.family.id)))

        process_one(committing_session_factory, client, settings=WORKER_SETTINGS, clock=lambda: NOW)

        (suggestion,) = _suggestions(committing_db, scene.context_ids[0])
        assert suggestion.answered_family_id == scene.family.id
        assert suggestion.context_family_id is None


# ---------------------------------------------------------------------------
#  Повторное применение недоприменённых ответов проходом очереди
# ---------------------------------------------------------------------------

_SWEEP_THRESHOLD = Decimal("0.85")
_SWEEP_SETTINGS = app_settings.model_copy(
    update={
        "SEMANTIC_SWEEP_INTERVAL_S": 300,
        "SEMANTIC_EVENT_MAX_CONTEXTS": 3000,
        "SEMANTIC_AUTO_ACCEPT_THRESHOLD": _SWEEP_THRESHOLD,
    }
)


def _unapplied_scene(committing_db, committing_factories):
    """Два контекста без семьи, у каждого опубликованный ответ семьи B с уверенностью 0.9:
    `current` и `auto`, решения нет; и контекст с семьёй, чтобы у сверки значений было окно."""
    scene = _two_families(
        committing_db, committing_factories, titles=("Пол 1", "Пол 2", "Пол 3")
    )
    first, second, bound = scene.context_ids
    _bind_source(committing_db, scene, bound, scene.family, "manual")
    scene.first = _publish(committing_db, first, family_id=scene.family_b.id)
    scene.second = _publish(committing_db, second, family_id=scene.family_b.id)
    committing_db.commit()
    scene.first_cid, scene.second_cid, scene.bound_cid = first, second, bound
    return scene


class TestSweepReappliesUnapplied:
    def test_a_failing_first_answer_does_not_stop_the_second_and_the_cursor_is_the_values_one(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _unapplied_scene(committing_db, committing_factories)
        real = worker_module.apply_publication_rules
        attempts: list[int] = []

        def failing_for_first(db, *, suggestion_id, thresholds):
            attempts.append(suggestion_id)
            if suggestion_id == scene.first.id:
                raise RuntimeError("применение упало")
            return real(db, suggestion_id=suggestion_id, thresholds=thresholds)

        values_cursors: list[int] = []
        real_values = worker_module._sweep_context_values

        def spy_values(*args, **kwargs):
            values_cursors.append(real_values(*args, **kwargs))
            return values_cursors[-1]

        schema_calls: list[int] = []
        real_schemas = worker_module._sweep_family_schemas

        def spy_schemas(*args, **kwargs):
            schema_calls.append(1)
            return real_schemas(*args, **kwargs)

        monkeypatch.setattr(worker_module, "apply_publication_rules", failing_for_first)
        monkeypatch.setattr(worker_module, "_sweep_context_values", spy_values)
        monkeypatch.setattr(worker_module, "_sweep_family_schemas", spy_schemas)
        monkeypatch.setattr(worker_module, "SWEEP_CONTEXT_LIMIT", 1)

        cursor = sweep_semantic_queue(committing_session_factory, settings=_SWEEP_SETTINGS)

        assert schema_calls == [1]
        assert cursor == values_cursors[0] == scene.bound_cid, "возвращён курсор значений"
        assert attempts == [scene.first.id, scene.second.id]
        committing_db.expire_all()
        assert _sug(committing_db, scene.first.id).decision is None
        assert _sug(committing_db, scene.second.id).decision == "auto_accepted"
        assert _ctx(committing_db, scene.second_cid).work_family_id == scene.family_b.id
        (event,) = _assigned_events(committing_db, scene.second_cid)
        assert event.payload["threshold"] == str(_SWEEP_THRESHOLD), (
            "порог — из настроек прохода, не из глобальных"
        )

    def test_a_repeated_sweep_does_not_touch_the_applied_answer_again(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _unapplied_scene(committing_db, committing_factories)
        real = worker_module.apply_publication_rules
        monkeypatch.setattr(
            worker_module, "apply_publication_rules",
            lambda db, *, suggestion_id, thresholds: (
                None if suggestion_id == scene.first.id
                else real(db, suggestion_id=suggestion_id, thresholds=thresholds)
            ),
        )

        sweep_semantic_queue(committing_session_factory, settings=_SWEEP_SETTINGS)
        sweep_semantic_queue(committing_session_factory, settings=_SWEEP_SETTINGS)

        assert len(_assigned_events(committing_db, scene.second_cid)) == 1

    def test_the_sweep_applies_every_unapplied_answer_once(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _unapplied_scene(committing_db, committing_factories)

        applied = worker_module.reapply_unapplied(
            committing_session_factory, settings=_SWEEP_SETTINGS
        )
        again = worker_module.reapply_unapplied(
            committing_session_factory, settings=_SWEEP_SETTINGS
        )

        assert (applied, again) == (2, 0)
        for cid in (scene.first_cid, scene.second_cid):
            assert _ctx(committing_db, cid).work_family_id == scene.family_b.id

    def test_an_auto_answer_that_stopped_being_current_is_not_applied(
        self, committing_session_factory, committing_db, committing_factories
    ):
        scene = _unapplied_scene(committing_db, committing_factories)
        _make_stale(committing_db, scene)
        committing_db.commit()

        applied = worker_module.reapply_unapplied(
            committing_session_factory, settings=_SWEEP_SETTINGS
        )

        assert applied == 0
        assert _sug(committing_db, scene.first.id).decision is None
        assert _ctx(committing_db, scene.first_cid).work_family_id is None

    def test_a_failure_of_the_whole_third_part_keeps_the_returned_cursor(
        self, committing_session_factory, committing_db, committing_factories, monkeypatch
    ):
        scene = _unapplied_scene(committing_db, committing_factories)
        monkeypatch.setattr(worker_module, "SWEEP_CONTEXT_LIMIT", 1)

        def boom(*args, **kwargs):
            raise RuntimeError("третья часть упала")

        monkeypatch.setattr(worker_module, "reapply_unapplied", boom)

        cursor = sweep_semantic_queue(committing_session_factory, settings=_SWEEP_SETTINGS)

        assert cursor == scene.bound_cid

    def test_no_thresholds_means_nothing_is_reapplied(
        self, committing_session_factory, committing_db, committing_factories
    ):
        _unapplied_scene(committing_db, committing_factories)
        no_threshold = _SWEEP_SETTINGS.model_copy(
            update={
                "SEMANTIC_AUTO_ACCEPT_THRESHOLD": None,
                "SEMANTIC_SYSTEM_AUTO_ACCEPT_THRESHOLD": None,
            }
        )

        assert worker_module.reapply_unapplied(
            committing_session_factory, settings=no_threshold
        ) == 0
