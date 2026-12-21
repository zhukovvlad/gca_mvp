"""Правка состава из карточки семьи «Цен работ»: перенос в новую семью одной транзакцией
(`POST /contexts/{id}/new-family`) и отмена ожидания с отпечатком
(`DELETE /contexts/{id}/pending-family?expected_family_id=&expected_at=`) — спека
`2026-12-20-work-prices-design.md` §7.1–7.3. Данные вымышленные."""

from __future__ import annotations

import datetime as dt
import threading

import pytest
import sqlalchemy as sa

import services.family_change as family_change_module
import services.work_families as work_families_module
from models import CatalogContext, SemanticEvent, WorkFamily
from services.context_operations import ContextOperationError
from tests.factories import seed_category_id
from tests.integration.test_work_variants_core import _events, _set_pending
from tests.integration.test_work_variants_family_change import _two_families, _with_variant

pytestmark = pytest.mark.integration

BASE = "/api/v1/semantic"

NEW_TITLE = "Устройство тестовой стяжки"


def _detail(response) -> dict:
    body = response.json()
    assert isinstance(body["detail"], dict), body
    return body["detail"]


def _body(db, **override) -> dict:
    body = {
        "title": NEW_TITLE,
        "definition": "Вымышленная семья для проверки переноса",
        "family_category_id": seed_category_id(db),
    }
    body.update(override)
    return body


def _scene_with_variant(db, factories):
    """Контекст на семье A с вариантом (поэтому любая смена семьи — ожидание); B и C — другие семьи."""
    scene = _two_families(db, factories)
    context_id = scene.context_ids[0]
    _with_variant(db, scene, context_id, scene.family)
    db.commit()
    return scene, context_id


def _context(db, context_id) -> CatalogContext:
    db.expire_all()
    return db.get(CatalogContext, context_id)


def _families_titled(db, title) -> list[WorkFamily]:
    db.expire_all()
    return list(db.execute(sa.select(WorkFamily).where(WorkFamily.title == title)).scalars())


def _pending_with_microseconds(db, factories, context_id, family):
    """Ожидание с заведомо ненулевыми микросекундами: круг «ответ -> query» обязан их сохранить."""
    _set_pending(db, factories, context_id, family)
    context = db.get(CatalogContext, context_id)
    context.pending_at = dt.datetime(2026, 12, 20, 9, 30, 15, 123456, tzinfo=dt.UTC)
    db.commit()
    return context.pending_at


# ---------------------------------------------------------------------------
#  7.1: pending_at в ответе смены семьи
# ---------------------------------------------------------------------------


class TestPendingAtInFamilyChange:
    def test_family_change_with_a_variant_returns_pending_at_equal_to_the_column(
        self, admin_client, db_session, factories
    ):
        scene, context_id = _scene_with_variant(db_session, factories)

        response = admin_client.post(f"{BASE}/contexts/{context_id}/family", json={"family_id": scene.family_b.id})

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["outcome"] == "pending"
        context = _context(db_session, context_id)
        assert context.pending_at is not None
        assert dt.datetime.fromisoformat(body["pending_at"]) == context.pending_at

    def test_assigned_has_null_pending_at(self, admin_client, db_session, factories):
        scene = _two_families(db_session, factories)
        db_session.commit()

        response = admin_client.post(
            f"{BASE}/contexts/{scene.context_ids[0]}/family", json={"family_id": scene.family_b.id}
        )

        assert response.status_code == 200, response.text
        assert response.json()["outcome"] == "assigned"
        assert response.json()["pending_at"] is None


# ---------------------------------------------------------------------------
#  7.2: перенос в новую семью
# ---------------------------------------------------------------------------


class TestNewFamily:
    def test_with_a_variant_creates_an_active_family_and_sets_pending(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["outcome"] == "pending"
        family = db_session.get(WorkFamily, body["family_id"])
        db_session.refresh(family)
        assert (family.title, family.status) == (NEW_TITLE, "active")
        # Единица новой семьи — единица строки каталога контекста (M2), её не выбирают.
        assert family.unit_id == scene.unit_id
        context = _context(db_session, context_id)
        assert (context.pending_family_id, context.pending_family_source) == (family.id, "manual")
        assert context.work_family_id == scene.family.id
        assert dt.datetime.fromisoformat(body["pending_at"]) == context.pending_at
        assert len(_events(db_session, "family_created", family_id=family.id)) == 1

    def test_without_a_variant_moves_at_once(self, admin_client, db_session, factories):
        scene = _two_families(db_session, factories)
        context_id = scene.context_ids[0]
        db_session.commit()

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))

        assert response.status_code == 200, response.text
        body = response.json()
        assert (body["outcome"], body["pending_at"]) == ("assigned", None)
        assert _context(db_session, context_id).work_family_id == body["family_id"]

    def test_archived_context_is_409_and_leaves_no_family_or_event(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        db_session.execute(
            sa.text("UPDATE catalog_contexts SET archived_at = now() WHERE id = :c"),
            {"c": context_id},
        )
        db_session.commit()
        events_before = len(_events(db_session, "family_created"))

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))

        assert response.status_code == 409, response.text
        assert _detail(response)["code"] == "context_archived"
        assert _families_titled(db_session, NEW_TITLE) == []
        assert len(_events(db_session, "family_created")) == events_before
        assert _context(db_session, context_id).pending_family_id is None

    def test_duplicate_active_family_is_409_family_exists_with_its_id(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        events_before = len(_events(db_session, "family_created"))

        response = admin_client.post(
            f"{BASE}/contexts/{context_id}/new-family",
            json=_body(db_session, title=scene.family_b.title),
        )

        assert response.status_code == 409, response.text
        detail = _detail(response)
        assert detail["code"] == "family_exists"
        assert detail["family_id"] == scene.family_b.id
        assert len(_events(db_session, "family_created")) == events_before
        assert _context(db_session, context_id).pending_family_id is None
        assert len(_families_titled(db_session, scene.family_b.title)) == 1

    @pytest.mark.parametrize(
        "override,status,code",
        [
            ({"family_category_id": 999999999}, 409, "category_not_found"),
            ({"title": "   "}, 422, "blank_title"),
        ],
    )
    def test_input_refusals_keep_their_codes(self, override, status, code, admin_client, db_session, factories):
        _scene, context_id = _scene_with_variant(db_session, factories)

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session, **override))

        assert response.status_code == status, response.text
        assert _detail(response)["code"] == code
        assert _context(db_session, context_id).pending_family_id is None

    def test_blank_definition_is_422_and_writes_nothing(self, admin_client, db_session, factories):
        _scene, context_id = _scene_with_variant(db_session, factories)

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session, definition=" "))

        assert response.status_code == 422, response.text
        assert _families_titled(db_session, NEW_TITLE) == []

    def test_unknown_context_is_404(self, admin_client, db_session):
        response = admin_client.post(f"{BASE}/contexts/999999999/new-family", json=_body(db_session))

        assert response.status_code == 404, response.text
        assert _detail(response)["code"] == "context_not_found"

    @pytest.mark.parametrize("failing_step", ["activate_family", "request_family_change"])
    def test_a_failing_step_rolls_back_the_family_the_event_and_the_pending(
        self, failing_step, admin_client, db_session, factories, monkeypatch
    ):
        """Атомарность: отказ любого шага после `create_family` не оставляет ни семьи, ни
        события `family_created`, ни изменения контекста."""
        _scene, context_id = _scene_with_variant(db_session, factories)
        events_before = len(_events(db_session, "family_created"))

        def _fails(*_args, **_kwargs):
            raise work_families_module.WorkFamilyError(work_families_module.REFUSE_FAMILY_NOT_ACTIVE, "отказ шага")

        monkeypatch.setattr(family_change_module, failing_step, _fails)

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))

        assert response.status_code == 409, response.text
        assert _families_titled(db_session, NEW_TITLE) == []
        assert len(_events(db_session, "family_created")) == events_before
        context = _context(db_session, context_id)
        assert context.pending_family_id is None and context.pending_at is None

    def test_a_late_failure_after_activation_leaves_nothing(self, admin_client, db_session, factories, monkeypatch):
        """Отказ ПОСЛЕ успешных `create_family` и `activate_family` (семья уже активна в сессии):
        откат маршрута убирает и семью, и её события, и `family_activated`."""
        _scene, context_id = _scene_with_variant(db_session, factories)
        total_events = db_session.scalar(sa.select(sa.func.count()).select_from(SemanticEvent))

        def _fails(*_args, **_kwargs):
            raise work_families_module.WorkFamilyError(
                work_families_module.REFUSE_FAMILY_NOT_ACTIVE, "отказ запроса смены"
            )

        monkeypatch.setattr(family_change_module, "request_family_change", _fails)

        response = admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))

        assert response.status_code == 409, response.text
        assert _families_titled(db_session, NEW_TITLE) == []
        db_session.expire_all()
        assert db_session.scalar(sa.select(sa.func.count()).select_from(SemanticEvent)) == total_events

    def test_a_foreign_value_error_is_not_masked_as_422(self, admin_client, db_session, factories, monkeypatch):
        """В 422 переводится только ошибка ввода; прочий `ValueError` сервиса — дефект кода."""
        _scene, context_id = _scene_with_variant(db_session, factories)

        def _broken(*_args, **_kwargs):
            raise ValueError("дефект кода")

        monkeypatch.setattr(family_change_module, "request_family_change", _broken)

        with pytest.raises(ValueError, match="дефект кода"):
            admin_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))
        assert _families_titled(db_session, NEW_TITLE) == []

    def test_move_does_not_deadlock_with_an_edit_of_the_contexts_family(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Порядок замков: контекст и его семьи берутся до создания семьи. Иначе перенос раньше
        семьи контекста ждёт строку волны (через `activate_family`), а `update_family` держит семью
        `FOR UPDATE` и идёт к волне — взаимная блокировка."""
        from services.family_change import create_family_and_move
        from services.work_families import update_family
        from tests.integration.test_work_variants_concurrency import _Scene

        db = committing_db
        scene = _two_families(db, committing_factories)
        context_id = scene.context_ids[0]
        _with_variant(db, scene, context_id, scene.family)
        db.commit()
        a_id, user_id, category_id = scene.family.id, scene.user.id, seed_category_id(db)
        runner = _Scene(committing_session_factory)

        def edit(s):
            update_family(s, family_id=a_id, title="Переименованная A", actor_id=user_id)
            return "edited"

        def move(s):
            return create_family_and_move(
                s,
                context_id=context_id,
                title="Новая тестовая",
                definition="Определение",
                family_category_id=category_id,
                actor_id=user_id,
            )[1].kind

        try:
            runner.spawn("edit", edit, pause_on=lambda st: "FOR UPDATE" in st and "FROM work_families" in st)
            assert runner.wait_paused("edit")
            runner.spawn("move", move)
            runner.wait_settled("move", contains="work_families")
            runner.release["edit"].set()
            runner.done["edit"].wait(timeout=30)
            runner.done["move"].wait(timeout=30)
        finally:
            runner.finish()

        runner.assert_clean()
        assert runner.results == {"edit": "edited", "move": "pending"}

    def test_member_is_forbidden_and_writes_nothing(self, member_client, db_session, factories):
        _scene, context_id = _scene_with_variant(db_session, factories)

        response = member_client.post(f"{BASE}/contexts/{context_id}/new-family", json=_body(db_session))

        assert response.status_code == 403, response.text
        assert _families_titled(db_session, NEW_TITLE) == []


# ---------------------------------------------------------------------------
#  7.3: отмена ожидания с отпечатком
# ---------------------------------------------------------------------------


def _fingerprint(family_id, at: dt.datetime) -> dict:
    return {"expected_family_id": family_id, "expected_at": at.isoformat()}


class TestCancelWithFingerprint:
    def test_current_pending_is_cancelled_and_the_card_is_returned(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        at = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params=_fingerprint(scene.family_b.id, at),
        )

        assert response.status_code == 200, response.text
        assert response.json()["variant"]["pending"] is None
        context = _context(db_session, context_id)
        assert (context.pending_family_id, context.pending_at) == (None, None)
        assert context.work_family_id == scene.family.id

    def test_round_trip_of_pending_at_from_the_card_matches_to_the_microsecond(
        self, admin_client, db_session, factories
    ):
        """Клиент берёт `pending.at` из карточки (строка ответа) и возвращает его в query."""
        scene, context_id = _scene_with_variant(db_session, factories)
        _pending_with_microseconds(db_session, factories, context_id, scene.family_b)
        card = admin_client.get(f"{BASE}/contexts/{context_id}")
        assert card.status_code == 200, card.text
        pending = card.json()["variant"]["pending"]

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params={"expected_family_id": pending["family_id"], "expected_at": pending["at"]},
        )

        assert response.status_code == 200, response.text
        assert _context(db_session, context_id).pending_family_id is None

    def test_expected_at_without_an_offset_is_read_as_utc(self, admin_client, db_session, factories):
        """`expected_at` без пояса трактуется как UTC (решение реализации): тот же момент без
        смещения снимает ожидание, а не уходит в `pending_changed` из-за сравнения naive с aware."""
        scene, context_id = _scene_with_variant(db_session, factories)
        at = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params={
                "expected_family_id": scene.family_b.id,
                "expected_at": at.astimezone(dt.UTC).replace(tzinfo=None).isoformat(),
            },
        )

        assert response.status_code == 200, response.text
        assert _context(db_session, context_id).pending_family_id is None

    def test_one_microsecond_off_is_pending_changed(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        at = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params=_fingerprint(scene.family_b.id, at + dt.timedelta(microseconds=1)),
        )

        assert response.status_code == 409, response.text
        assert _detail(response)["code"] == "pending_changed"
        assert _context(db_session, context_id).pending_family_id == scene.family_b.id

    def test_replaced_pending_is_409_with_the_current_one_and_stays(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        first = admin_client.post(f"{BASE}/contexts/{context_id}/family", json={"family_id": scene.family_b.id})
        assert first.json()["outcome"] == "pending"
        at_a = dt.datetime.fromisoformat(first.json()["pending_at"])
        second = admin_client.post(f"{BASE}/contexts/{context_id}/family", json={"family_id": scene.family_c.id})
        assert second.json()["outcome"] == "pending"

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params=_fingerprint(scene.family_b.id, at_a),
        )

        assert response.status_code == 409, response.text
        detail = _detail(response)
        assert detail["code"] == "pending_changed"
        assert detail["pending"]["family_id"] == scene.family_c.id
        assert dt.datetime.fromisoformat(detail["pending"]["at"]) == dt.datetime.fromisoformat(
            second.json()["pending_at"]
        )
        assert _context(db_session, context_id).pending_family_id == scene.family_c.id

    def test_same_family_set_again_is_a_new_pending_and_the_old_fingerprint_fails(
        self, admin_client, db_session, factories
    ):
        """Семья та же, время другое: отпечаток различает постановки одной и той же семьи."""
        scene, context_id = _scene_with_variant(db_session, factories)
        at_old = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)
        context = _context(db_session, context_id)
        context.pending_at = at_old + dt.timedelta(minutes=5)
        db_session.commit()

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params=_fingerprint(scene.family_b.id, at_old),
        )

        assert response.status_code == 409, response.text
        assert _detail(response)["pending"]["family_id"] == scene.family_b.id
        assert _context(db_session, context_id).pending_family_id == scene.family_b.id

    def test_applied_pending_is_409_with_null_pending_and_context_unchanged(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        at = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)
        # Ожидание применено: семья переключена, колонки ожидания пусты.
        context = _context(db_session, context_id)
        for column in family_change_module._PENDING_COLUMNS:
            setattr(context, column, None)
        context.work_family_id = scene.family_b.id
        db_session.commit()
        events_before = len(_events(db_session, "context_family_pending"))

        response = admin_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params=_fingerprint(scene.family_b.id, at),
        )

        assert response.status_code == 409, response.text
        detail = _detail(response)
        assert detail["code"] == "pending_changed"
        assert detail["pending"] is None
        assert _context(db_session, context_id).work_family_id == scene.family_b.id
        assert len(_events(db_session, "context_family_pending")) == events_before

    @pytest.mark.parametrize("which", ["family", "at"])
    def test_only_one_of_the_two_parameters_is_422(self, which, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        at = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)
        params = {"expected_family_id": scene.family_b.id} if which == "family" else {"expected_at": at.isoformat()}

        response = admin_client.delete(f"{BASE}/contexts/{context_id}/pending-family", params=params)

        assert response.status_code == 422, response.text
        assert _detail(response)["code"] == "pending_fingerprint_incomplete"
        assert _context(db_session, context_id).pending_family_id == scene.family_b.id

    def test_without_parameters_cancels_as_before(self, admin_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        _pending_with_microseconds(db_session, factories, context_id, scene.family_b)

        response = admin_client.delete(f"{BASE}/contexts/{context_id}/pending-family")

        assert response.status_code == 200, response.text
        assert _context(db_session, context_id).pending_family_id is None

    def test_replacement_racing_the_cancel_is_seen_under_the_context_lock(
        self, committing_session_factory, committing_db, committing_factories
    ):
        """Гонка: другой администратор заменил ожидание B на C и ещё не закоммитил, а отмена
        с отпечатком B уже пришла. Сверка обязана идти под блокировкой контекста: отмена ждёт
        замка, после коммита замены видит C и отказывает `pending_changed`, C остаётся. Сверка
        до замка прочитала бы B, совпала бы и сняла бы чужое ожидание C."""
        from services.family_change import PendingFingerprint, cancel_pending_family, request_family_change
        from tests.integration.test_work_variants_concurrency import _Scene

        scene = _two_families(committing_db, committing_factories)
        context_id, user_id = scene.context_ids[0], scene.user.id
        _with_variant(committing_db, scene, context_id, scene.family)
        first = request_family_change(
            committing_db,
            context_id=context_id,
            family_id=scene.family_b.id,
            actor_id=user_id,
            source="manual",
        )
        b_id, c_id = scene.family_b.id, scene.family_c.id
        committing_db.commit()
        fingerprint = PendingFingerprint(b_id, first.pending_at)

        held, release = threading.Event(), threading.Event()
        runner = _Scene(committing_session_factory)

        def replace(db):
            request_family_change(db, context_id=context_id, family_id=c_id, actor_id=user_id, source="manual")
            held.set()
            assert release.wait(timeout=30), "замена не отпущена"
            return "replaced"

        def cancel(db):
            try:
                cancel_pending_family(db, context_id=context_id, actor_id=user_id, expected=fingerprint)
            except ContextOperationError as exc:
                return exc.code, (exc.pending or {}).get("family_id")
            return "cancelled"

        try:
            runner.spawn("replace", replace)
            assert held.wait(timeout=30), "замена не встала, держа контекст"
            runner.spawn("cancel", cancel)
            assert (
                runner.wait_settled("cancel", contains="FOR UPDATE") == "blocked"
            ), "отмена не встала в очередь на замок контекста"
            release.set()
        finally:
            runner.finish()

        runner.assert_clean()
        assert runner.results["cancel"] == ("pending_changed", c_id)
        committing_db.expire_all()
        assert committing_db.get(CatalogContext, context_id).pending_family_id == c_id

    def test_member_with_a_fingerprint_is_forbidden_and_pending_stays(self, member_client, db_session, factories):
        scene, context_id = _scene_with_variant(db_session, factories)
        at = _pending_with_microseconds(db_session, factories, context_id, scene.family_b)

        response = member_client.delete(
            f"{BASE}/contexts/{context_id}/pending-family",
            params=_fingerprint(scene.family_b.id, at),
        )

        assert response.status_code == 403, response.text
        assert _context(db_session, context_id).pending_family_id == scene.family_b.id
