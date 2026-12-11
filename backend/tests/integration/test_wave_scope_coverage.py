"""Список ревизии, дата полного прохода и статус волн в SQL (спека
`2026-12-10-wave-scope-design.md` §2.2, §6.1-§6.2, §7.1-§7.2, §12: сцены 6, 7, 9, 10, 14, 15, 19, 20,
27, 28). `_coverage_scan` отдаёт `kept` / `no_model_answer` / `last_full_pass_at` / `wave_open`,
предпросмотр ревизии единицы — `Preview.kept`, `wave_infos` — охват, состав, расширение и
`released`; `unapplied_by_wave` считает недоприменённые один раз на набор волн. Число запросов
считается счётчиком `before_cursor_execute`. Данные вымышлены.
"""
# ruff: noqa: F811 — фикстуры и помощники, импортированные из соседних наборов
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa
from sqlalchemy import event

from config import settings as app_settings
from crud.semantic_queue import _coverage_scan
from models import FamilySuggestion, FamilyWave, SemanticJob
from services.family_change import Thresholds, unapplied_by_wave, unapplied_suggestion_ids
from services.family_waves import wave_infos, wave_summary
from services.semantic_decisions import (
    confirm_unit_reask,
    preview_config_reask,
    preview_unit_reask,
)
from services.status_cache import status_cache
from services.work_families import merge_families, update_family
from tests.integration.test_semantic_queue_decisions import (
    _make_input_changed,
    _published,
    _rendered,
    _simple_context,
    _unit_id,
)
from tests.integration.test_wave_scope_expand import _member, _record_answer, _wave_row_of
from tests.integration.test_waves_launch import _job_in
from tests.integration.test_waves_summary import make_wave
from tests.integration.test_waves_tick import _wave_answer
from tests.integration.test_work_variants_family_change import _two_families

pytestmark = pytest.mark.integration

_THRESHOLD = Decimal("0.85")


@pytest.fixture(autouse=True)
def _threshold(monkeypatch):
    monkeypatch.setattr(app_settings, "SEMANTIC_AUTO_ACCEPT_THRESHOLD", _THRESHOLD)
    status_cache.invalidate()
    yield
    status_cache.invalidate()


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _no_waves(db) -> None:
    """Ждущую волну, заведённую активациями семей сцены, убираем (на неё ничто не ссылается)."""
    db.execute(sa.delete(FamilyWave))
    db.flush()


def _keep(db, wave, context_id) -> None:
    """Отметка «оставлена» с нынешним отпечатком строки."""
    _member(db, wave, context_id, "kept", request_hash=_rendered(db, context_id).request_hash)


def _scene(db, factories, titles=("Один", "Два", "Три")):
    scene = _two_families(db, factories, titles=titles)
    _no_waves(db)
    return scene


def _unit_info(db, unit_id) -> dict | None:
    units, _ = _coverage_scan(db)
    found = [unit for unit in units if unit["unit_id"] == unit_id]
    assert len(found) <= 1
    return found[0] if found else None


def _at(value: str | None) -> dt.datetime | None:
    """Дата из ответа API как момент времени (сравнение не зависит от пояса записи)."""
    return None if value is None else dt.datetime.fromisoformat(value)


def _other_unit(db) -> int:
    """Вторая единица измерения (внешний ключ волны требует настоящую)."""
    return _unit_id(db, "M3")


def _counted(db, action) -> int:
    """Сколько SQL-запросов выполнило `action()` в сессии."""
    statements: list[str] = []

    def _listener(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    connection = db.connection()
    event.listen(connection, "before_cursor_execute", _listener)
    try:
        action()
    finally:
        event.remove(connection, "before_cursor_execute", _listener)
    return len(statements)


# ---------------------------------------------------------------------------
#  Отметка «оставлена» в списке ревизии (сцены 6, 9, 10, 14, 20, 28)
# ---------------------------------------------------------------------------

class TestKeptMark:
    def test_scene_6_kept_rows_are_kept_not_unanswered_and_a_new_list_edit_returns_them(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        touched, kept_1, kept_2 = scene.context_ids
        wave = _wave_row_of(db_session, scene.unit_id, scope="narrow")
        _member(db_session, wave, touched, "touched")
        _keep(db_session, wave, kept_1)
        _keep(db_session, wave, kept_2)

        info = _unit_info(db_session, scene.unit_id)

        assert (info["unanswered"], info["kept"]) == (1, 2)

        update_family(
            db_session, family_id=scene.family.id, definition="Иное определение",
            actor_id=scene.user.id,
        )

        info = _unit_info(db_session, scene.unit_id)
        assert (info["unanswered"], info["kept"]) == (3, 0)

    def test_scene_9_an_edit_of_the_title_of_a_kept_row_makes_it_unanswered(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        wave = _wave_row_of(db_session, scene.unit_id, scope="narrow")
        for context_id in scene.context_ids:
            _keep(db_session, wave, context_id)
        assert _unit_info(db_session, scene.unit_id)["kept"] == 3

        _make_input_changed(db_session, scene.context_ids[0])

        info = _unit_info(db_session, scene.unit_id)
        assert (info["unanswered"], info["kept"]) == (1, 2)

    def test_scene_10_a_model_change_with_the_same_list_makes_the_kept_rows_unanswered(
        self, db_session, factories, monkeypatch
    ):
        scene = _scene(db_session, factories)
        wave = _wave_row_of(db_session, scene.unit_id, scope="narrow")
        for context_id in scene.context_ids:
            _keep(db_session, wave, context_id)
        assert _unit_info(db_session, scene.unit_id)["kept"] == 3

        monkeypatch.setattr(app_settings, "SEMANTIC_MODEL", "other-model-for-the-test")

        info = _unit_info(db_session, scene.unit_id)
        assert (info["unanswered"], info["kept"]) == (3, 0)

    def test_scene_14_a_unit_with_only_kept_rows_is_listed(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один", "Два"))
        wave = _wave_row_of(db_session, scene.unit_id, scope="narrow")
        for context_id in scene.context_ids:
            _keep(db_session, wave, context_id)

        units, _ = _coverage_scan(db_session)

        assert [(u["unanswered"], u["kept"], u["no_model_answer"]) for u in units] == [(0, 2, 0)]

    def test_a_later_wave_that_asked_the_row_takes_the_mark_off(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один", "Два"))
        asked, kept = scene.context_ids
        early = _wave_row_of(
            db_session, scene.unit_id, scope="narrow", started_at=_now() - dt.timedelta(hours=2)
        )
        _keep(db_session, early, asked)
        _keep(db_session, early, kept)
        late = _wave_row_of(
            db_session, scene.unit_id, scope="full", scope_reason="revision",
            started_at=_now() - dt.timedelta(hours=1),
        )
        _member(db_session, late, asked, "full")

        info = _unit_info(db_session, scene.unit_id)

        assert (info["unanswered"], info["kept"]) == (1, 1)

    def test_scene_28_a_waiting_wave_older_by_start_but_with_a_smaller_id_keeps_its_mark(
        self, db_session, factories
    ):
        """Ревизия R с большим `id` стартовала раньше ждущей W; W после смены запроса оставила
        строку: по порядку `(started_at, id)` отметка W действует, по порядку `wave_id` — нет."""
        scene = _scene(db_session, factories, titles=("Один",))
        (context_id,) = scene.context_ids
        wave_w = _wave_row_of(db_session, scene.unit_id, scope="narrow", started_at=_now())
        wave_r = _wave_row_of(
            db_session, scene.unit_id, scope="full", scope_reason="revision", kind="revision",
            started_at=_now() - dt.timedelta(hours=1),
        )
        assert wave_r.id > wave_w.id
        _member(db_session, wave_r, context_id, "full")
        _keep(db_session, wave_w, context_id)

        info = _unit_info(db_session, scene.unit_id)

        assert (info["unanswered"], info["kept"]) == (0, 1)


# ---------------------------------------------------------------------------
#  «Без ответа модели» (сцена 15)
# ---------------------------------------------------------------------------

class TestNoModelAnswer:
    def test_scene_15_a_single_row_held_by_privacy_is_listed_with_the_date_of_the_full_pass(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories)
        held, *answered = scene.context_ids
        for context_id in answered:
            _published(db_session, context_id, family_id=scene.family.id)
        _job_in(db_session, held, "privacy_hold")
        finished = _now() - dt.timedelta(days=2)
        make_wave(
            db_session, scene.unit_id, status="done", kind="auto", scope="expanded",
            scope_reason=None, expanded_at=finished, expansion_reason="control",
            finished_at=finished,
        )

        info = _unit_info(db_session, scene.unit_id)

        assert (info["unanswered"], info["kept"], info["no_model_answer"]) == (0, 0, 1)
        assert _at(info["last_full_pass_at"]) == finished

    @pytest.mark.parametrize(
        ("status", "cancel_reason", "error_class"),
        [
            ("error", None, "x"),
            ("privacy_hold", None, None),
            ("cancelled", "privacy_declined", None),
        ],
    )
    def test_each_kind_of_missing_answer_is_counted(
        self, db_session, factories, status, cancel_reason, error_class
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        (context_id,) = scene.context_ids
        _job_in(
            db_session, context_id, status, cancel_reason=cancel_reason,
            last_error_class=error_class,
        )

        info = _unit_info(db_session, scene.unit_id)

        assert (info["unanswered"], info["no_model_answer"]) == (0, 1)

    def test_a_working_current_job_is_neither_unanswered_nor_missing_answer(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        _job_in(db_session, scene.context_ids[0], "pending")

        assert _unit_info(db_session, scene.unit_id) is None


# ---------------------------------------------------------------------------
#  Дата полного прохода и открытая волна (§6.2)
# ---------------------------------------------------------------------------

class TestLastFullPass:
    @pytest.mark.parametrize(
        ("scope", "reason", "released", "gives_date"),
        [
            ("narrow", None, 0, False),
            ("full", "share", 2, False),
            ("full", "revision", 0, True),
            ("full", "policy1", 0, True),
            ("expanded", None, 0, True),
            ("expanded", None, 1, False),
        ],
    )
    def test_the_date_comes_from_a_done_full_or_expanded_wave_that_released_nothing(
        self, db_session, factories, scope, reason, released, gives_date
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        finished = _now() - dt.timedelta(days=3)
        extra = {"released_count": released, "finished_at": finished}
        if scope == "expanded":
            extra.update(expanded_at=finished, expansion_reason="control")
        make_wave(
            db_session, scene.unit_id, status="done", scope=scope, scope_reason=reason, **extra
        )

        info = _unit_info(db_session, scene.unit_id)

        assert _at(info["last_full_pass_at"]) == (finished if gives_date else None)

    def test_the_latest_finish_wins(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один",))
        old = _now() - dt.timedelta(days=9)
        new = _now() - dt.timedelta(days=1)
        make_wave(db_session, scene.unit_id, status="done", finished_at=old)
        make_wave(db_session, scene.unit_id, status="done", finished_at=new)

        assert _at(_unit_info(db_session, scene.unit_id)["last_full_pass_at"]) == new

    def test_the_date_is_per_unit(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один",))
        make_wave(db_session, _other_unit(db_session), status="done")

        assert _unit_info(db_session, scene.unit_id)["last_full_pass_at"] is None

    @pytest.mark.parametrize(
        ("status", "expected"),
        [("waiting", True), ("running", True), ("done", False)],
    )
    def test_wave_open_is_a_waiting_or_running_wave_of_the_unit(
        self, db_session, factories, status, expected
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        make_wave(db_session, scene.unit_id, status=status)

        assert _unit_info(db_session, scene.unit_id)["wave_open"] is expected

    def test_a_cancelled_wave_does_not_open_the_unit(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один",))
        db_session.add(
            FamilyWave(
                unit_id=scene.unit_id, status="cancelled", kind="auto", policy_version=1,
                edit_event_ids=[], due_at=_now(), finished_at=_now(),
            )
        )
        db_session.flush()

        assert _unit_info(db_session, scene.unit_id)["wave_open"] is False

    def test_the_open_wave_of_another_unit_does_not_open_this_one(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один",))
        make_wave(db_session, _other_unit(db_session), status="running")

        assert _unit_info(db_session, scene.unit_id)["wave_open"] is False


# ---------------------------------------------------------------------------
#  Число запросов `_coverage_scan` (§6.1)
# ---------------------------------------------------------------------------

class TestCoverageScanQueries:
    def test_the_number_of_queries_does_not_depend_on_the_number_of_contexts(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=tuple(f"Работа {i}" for i in range(20)))
        wave = _wave_row_of(db_session, scene.unit_id, scope="narrow")

        def populate(context_ids):
            for index, context_id in enumerate(context_ids):
                if index % 3 == 0:
                    _keep(db_session, wave, context_id)
                elif index % 3 == 1:
                    _job_in(db_session, context_id, "error", last_error_class="x")

        populate(scene.context_ids)
        few = _counted(db_session, lambda: _coverage_scan(db_session))

        extra = [
            _simple_context(
                db_session, factories, scene.proposal, unit_id=scene.unit_id, title=f"Ещё {i}"
            )
            for i in range(180)
        ]
        populate(extra)
        many = _counted(db_session, lambda: _coverage_scan(db_session))

        assert len(scene.context_ids) + len(extra) == 200
        assert _unit_info(db_session, scene.unit_id)["kept"] > 60
        assert many == few


# ---------------------------------------------------------------------------
#  Предпросмотр ревизии единицы (сцена 7)
# ---------------------------------------------------------------------------

class TestPreviewKept:
    def _kept_scene(self, db, factories):
        scene = _scene(db, factories)
        touched, kept_1, kept_2 = scene.context_ids
        wave = _wave_row_of(db, scene.unit_id, scope="narrow")
        _member(db, wave, touched, "touched")
        _keep(db, wave, kept_1)
        _keep(db, wave, kept_2)
        return scene

    def test_scene_7_the_unit_revision_preview_counts_the_kept_rows(self, db_session, factories):
        scene = self._kept_scene(db_session, factories)

        preview = preview_unit_reask(db_session, unit_id=scene.unit_id)

        assert (preview.context_count, preview.kept) == (3, 2)

    def test_the_preview_does_not_count_a_mark_that_the_request_outlived(
        self, db_session, factories
    ):
        scene = self._kept_scene(db_session, factories)
        _make_input_changed(db_session, scene.context_ids[1])

        preview = preview_unit_reask(db_session, unit_id=scene.unit_id)

        assert (preview.context_count, preview.kept) == (3, 1)

    def test_the_revision_asks_the_kept_rows(self, db_session, factories):
        scene = self._kept_scene(db_session, factories)
        preview = preview_unit_reask(db_session, unit_id=scene.unit_id)

        report = confirm_unit_reask(
            db_session, unit_id=scene.unit_id, preview_hash=preview.preview_hash,
            actor_id=scene.user.id,
        )

        db_session.expire_all()
        asked = {
            context_id
            for (context_id,) in db_session.execute(
                sa.select(SemanticJob.context_id).where(SemanticJob.kind == "family_suggestion")
            )
        }
        assert report.wave_id is not None
        assert asked == set(scene.context_ids)

    def test_other_estimates_have_no_kept_field(self, db_session, factories):
        _scene(db_session, factories)

        assert preview_config_reask(db_session).kept is None

    def test_the_route_returns_kept_only_for_the_unit_revision(
        self, admin_client, db_session, factories
    ):
        scene = self._kept_scene(db_session, factories)

        unit = admin_client.post(
            "/api/v1/semantic/unit-reask/preview", json={"unit_id": scene.unit_id}
        ).json()
        config = admin_client.post("/api/v1/semantic/reask-all/preview").json()

        assert unit["kept"] == 2 and unit["context_count"] == 3
        assert "kept" not in config


# ---------------------------------------------------------------------------
#  Статус волн: охват, состав, расширение (§7.1; сцена 27)
# ---------------------------------------------------------------------------

def _info_of(db, wave) -> dict:
    infos = [info for info in wave_infos(db, now=_now()) if info["wave_id"] == wave.id]
    assert len(infos) == 1
    return infos[0]


class TestWaveInfoScope:
    def test_a_narrow_wave_has_its_composition_by_roles_of_the_members(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("К", "З", "П", "Л1", "Л2"))
        control, touched, searched, kept_1, kept_2 = scene.context_ids
        wave = _wave_row_of(db_session, scene.unit_id, scope="narrow")
        _member(db_session, wave, control, "control", edited_family_ids=[scene.family_b.id])
        _member(db_session, wave, touched, "touched")
        _member(db_session, wave, searched, "search")
        _keep(db_session, wave, kept_1)
        _keep(db_session, wave, kept_2)

        info = _info_of(db_session, wave)

        assert (info["scope"], info["scope_reason"], info["released"]) == ("narrow", None, 0)
        assert info["composition"] == {
            "touched": 1, "search": 1, "control": 1, "full": 0, "expanded": 0, "kept": 2,
        }
        assert info["expansion"] is None

    def test_a_waiting_wave_has_no_scope_and_no_composition(self, db_session, factories):
        scene = _scene(db_session, factories, titles=("Один",))
        wave = make_wave(db_session, scene.unit_id, status="waiting")

        info = _info_of(db_session, wave)

        assert (info["scope"], info["scope_reason"], info["composition"], info["expansion"]) == (
            None, None, None, None,
        )
        assert info["released"] == 0

    def test_a_full_wave_carries_its_reason_and_the_number_of_released_rows(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        wave = make_wave(
            db_session, scene.unit_id, status="running", scope="full", scope_reason="share",
            released_count=3,
        )

        info = _info_of(db_session, wave)

        assert (info["scope"], info["scope_reason"], info["released"]) == ("full", "share", 3)

    def test_an_expanded_wave_names_the_family_that_the_control_answered(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Контроль",))
        (control,) = scene.context_ids
        wave = _wave_row_of(db_session, scene.unit_id, scope="expanded")
        _member(db_session, wave, control, "control", edited_family_ids=[scene.family_b.id])
        answer = _record_answer(
            db_session, wave, control, answered=scene.family_b, context_family=scene.family
        )
        wave.expansion_suggestion_id = answer.id
        db_session.flush()

        info = _info_of(db_session, wave)

        assert info["scope"] == "expanded"
        assert info["expansion"] == {
            "reason": "control",
            "at": wave.expanded_at.isoformat(),
            "family_id": scene.family_b.id,
            "family_title": "Семья B",
            "source_wave_id": None,
        }

    def test_scene_27_a_family_merged_after_the_signal_is_still_named_by_the_answer(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Контроль",))
        (control,) = scene.context_ids
        wave = _wave_row_of(db_session, scene.unit_id, scope="expanded")
        _member(db_session, wave, control, "control", edited_family_ids=[scene.family_b.id])
        answer = _record_answer(
            db_session, wave, control, answered=scene.family_b, context_family=scene.family
        )
        wave.expansion_suggestion_id = answer.id
        db_session.flush()
        merge_families(
            db_session, source_family_id=scene.family_b.id, target_family_id=scene.family_c.id,
            actor_id=scene.user.id,
        )
        db_session.expire_all()
        assert db_session.get(FamilySuggestion, answer.id).family_id == scene.family_c.id

        info = _info_of(db_session, wave)
        summary = wave_summary(db_session, wave.id)  # сводка волны идёт тем же `_infos`

        assert (info["expansion"]["family_id"], info["expansion"]["family_title"]) == (
            scene.family_b.id, "Семья B",
        )
        assert summary["expansion"] == info["expansion"]

    def test_an_inherited_expansion_has_no_family_and_names_the_source_wave(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        giver = make_wave(db_session, scene.unit_id, status="done", scope="expanded",
                          scope_reason=None, expanded_at=_now(), expansion_reason="control")
        wave = _wave_row_of(
            db_session, scene.unit_id, scope="expanded", expansion_reason="inherited",
            expansion_source_wave_id=giver.id,
        )

        info = _info_of(db_session, wave)

        assert info["expansion"] == {
            "reason": "inherited", "at": wave.expanded_at.isoformat(), "family_id": None,
            "family_title": None, "source_wave_id": giver.id,
        }


# ---------------------------------------------------------------------------
#  Отбор волн и число запросов (§7.2; сцена 19)
# ---------------------------------------------------------------------------

class TestWaveSelectionInSql:
    def test_scene_19_the_number_of_queries_does_not_depend_on_the_number_of_shown_waves(
        self, db_session, factories
    ):
        """Каждая показанная волна — расширенная, со своим сигналом (ответом без решения в своей
        единице): чтение расширения, состав и счёт ответов (`unapplied_by_wave`) работают на
        каждом шаге, поэтому лишний запрос на волну в любом из них заметен (ревью задачи 5)."""
        scene = _scene(db_session, factories, titles=("Один",))

        def expanded_wave_with_signal(unit_id, context_id):
            wave = make_wave(
                db_session, unit_id, status="running", scope="expanded", scope_reason=None,
                expanded_at=_now(), expansion_reason="control",
            )
            _member(db_session, wave, context_id, "control", edited_family_ids=[scene.family_b.id])
            signal = _record_answer(
                db_session, wave, context_id, answered=scene.family_b, context_family=scene.family
            )
            wave.expansion_suggestion_id = signal.id
            db_session.flush()

        expanded_wave_with_signal(scene.unit_id, scene.context_ids[0])
        one = _counted(db_session, lambda: wave_infos(db_session, now=_now()))
        assert len(wave_infos(db_session, now=_now())) == 1

        for index in range(1, 10):
            unit_id = _unit_id(db_session, f"ЕД{index}")
            context_id = _simple_context(
                db_session, factories, scene.proposal, unit_id=unit_id, title=f"Работа {index}"
            )
            expanded_wave_with_signal(unit_id, context_id)
        many = _counted(db_session, lambda: wave_infos(db_session, now=_now()))

        infos = wave_infos(db_session, now=_now())
        assert len(infos) == 10
        assert {info["expansion"]["family_id"] for info in infos} == {scene.family_b.id}
        assert all(info["composition"]["control"] == 1 for info in infos)
        assert many == one

    def test_scene_19_a_long_history_of_a_unit_shows_the_last_done_wave_within_seven_days(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        waves = [
            make_wave(db_session, scene.unit_id, status="done", finished_days_ago=20 - index // 2)
            for index in range(30)
        ]
        newest = max(waves, key=lambda w: w.id)
        stale_unit = make_wave(
            db_session, _other_unit(db_session), status="done", finished_days_ago=8
        )

        shown = wave_infos(db_session, now=_now())

        assert [info["wave_id"] for info in shown if info["unit_id"] == scene.unit_id] == [
            newest.id
        ]
        assert stale_unit.id not in [info["wave_id"] for info in shown]

    def test_open_waves_hide_the_done_one_and_the_running_goes_before_the_waiting(
        self, db_session, factories
    ):
        scene = _scene(db_session, factories, titles=("Один",))
        make_wave(db_session, scene.unit_id, status="done")
        waiting = make_wave(db_session, scene.unit_id, status="waiting")
        running = make_wave(db_session, scene.unit_id, status="running")

        shown = wave_infos(db_session, now=_now())

        assert [info["wave_id"] for info in shown] == [running.id, waiting.id]


# ---------------------------------------------------------------------------
#  `unapplied_by_wave` (§7.2)
# ---------------------------------------------------------------------------

class TestUnappliedByWave:
    def _scene_with_two_waves(self, db, factories):
        scene = _two_families(db, factories, titles=("Пол 1", "Пол 2", "Пол 3"))
        first = make_wave(db, scene.unit_id, status="done", scope="full", scope_reason="policy1")
        second = make_wave(db, scene.unit_id, status="done", scope="full", scope_reason="policy1")
        quiet = make_wave(db, scene.unit_id, status="done", scope="full", scope_reason="policy1")
        a = _wave_answer(db, scene.context_ids[0], scene.family_b, first)
        b = _wave_answer(db, scene.context_ids[1], scene.family_b, second)
        c = _wave_answer(db, scene.context_ids[2], scene.family_b, second)
        return scene, (first, second, quiet), (a, b, c)

    def test_it_gives_what_the_single_wave_function_gives_per_wave(self, db_session, factories):
        _scene, (first, second, quiet), (a, b, c) = self._scene_with_two_waves(
            db_session, factories
        )
        thresholds = Thresholds(_THRESHOLD, None)

        got = unapplied_by_wave(
            db_session, thresholds, wave_ids=[first.id, second.id, quiet.id]
        )

        assert got == {
            first.id: unapplied_suggestion_ids(db_session, thresholds, wave_id=first.id),
            second.id: unapplied_suggestion_ids(db_session, thresholds, wave_id=second.id),
            quiet.id: [],
        }
        assert got[first.id] == [a.id] and got[second.id] == [b.id, c.id]

    def test_a_wave_not_asked_for_is_absent_and_an_empty_request_is_empty(
        self, db_session, factories
    ):
        _scene, (first, second, _quiet), _answers = self._scene_with_two_waves(
            db_session, factories
        )
        thresholds = Thresholds(_THRESHOLD, None)

        assert set(unapplied_by_wave(db_session, thresholds, wave_ids=[first.id])) == {first.id}
        assert unapplied_by_wave(db_session, thresholds, wave_ids=[]) == {}
