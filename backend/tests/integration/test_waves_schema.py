"""Схема «Пересмотра семей, часть 2» (миграция 0037; спека `2026-12-04-reask-only-touched`
§2.3, §2.4): таблица `family_waves`, ссылки задания и попытки на волну, источник пачки `wave`.

Каждый тест нарушения ловит `IntegrityError` и сверяет `diag.constraint_name`: нарушение другого
ограничения не засчитывается. Вход — по одному на заявление (`docs/pitfalls/db.md`). Данные
вымышлены. `upgrade`/`downgrade` — на отдельной scratch-базе.
"""
from __future__ import annotations

import datetime as dt

import pytest
import sqlalchemy as sa

from models import (
    CK_FAMILY_WAVE_KIND,
    CK_FAMILY_WAVE_PLAN,
    CK_FAMILY_WAVE_STATUS,
    CK_FAMILY_WAVE_TIMES,
    CK_SEMANTIC_JOBS_WAVE_GENERATION,
    FAMILY_WAVE_KINDS,
    FAMILY_WAVE_STATUSES,
    RECONCILE_BATCH_SOURCES,
    FamilyWave,
    ReconcileBatchSource,
)
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_semantic_queue_api import _unit_id
from tests.integration.test_semantic_queue_schema import (
    _attempt,
    _batch,
    _job,
    _now,
)
from tests.integration.test_simplify_schema import _live_constraints
from tests.integration.test_work_variants_schema import _scratch_alembic

pytestmark = pytest.mark.integration

STATUS_CK = "ck_family_waves_status"
KIND_CK = "ck_family_waves_kind"
TIMES_CK = "ck_family_waves_times"
PLAN_CK = "ck_family_waves_plan"
UNIQUE_WAITING = "uq_family_waves_unit_waiting"

_OUTCOMES = (
    "planned_count", "asked_count", "attached_count", "pinned_count",
    "skipped_answered", "skipped_error", "skipped_declined",
)
_FULL_OUTCOMES = dict(
    planned_count=5, asked_count=3, attached_count=2, pinned_count=1,
    skipped_answered=4, skipped_error=0, skipped_declined=6,
)


def _wave(session, **overrides) -> FamilyWave:
    """Ждущая волна, прошедшая все равносильности; тест нарушения меняет ровно одно."""
    values = dict(
        unit_id=None, status="waiting", kind="auto", last_edit_at=_now(),
        due_at=_now() + dt.timedelta(minutes=5), policy_version=1,
    )
    values.update(overrides)
    if values.get("started_at") is not None:
        # начатая волна несёт охват (0038, `ck_family_waves_scope`); нарушение времени и плана
        # проверяют свои ограничения, а не это
        values.setdefault("scope", "full")
        values.setdefault("scope_reason", "policy1")
    wave = FamilyWave(**values)
    session.add(wave)
    session.flush()
    return wave


def _running(session, **overrides) -> FamilyWave:
    values = dict(status="running", started_at=_now(), **_FULL_OUTCOMES)
    values.update(overrides)
    return _wave(session, **values)


# ---------------------------------------------------------------------------
#  Статус, вид
# ---------------------------------------------------------------------------

class TestStatusAndKind:
    def test_the_closed_sets(self):
        assert FAMILY_WAVE_STATUSES == ("waiting", "running", "done", "cancelled")
        assert FAMILY_WAVE_KINDS == ("auto", "revision")

    def test_a_status_outside_the_four_is_rejected(self, db_session):
        with rejected_by(db_session, STATUS_CK):
            _wave(db_session, status="paused")

    def test_a_kind_outside_the_two_is_rejected(self, db_session):
        with rejected_by(db_session, KIND_CK):
            _wave(db_session, kind="manual")

    @pytest.mark.parametrize("kind", FAMILY_WAVE_KINDS)
    def test_both_kinds_are_accepted(self, db_session, kind):
        assert _wave(db_session, kind=kind).id is not None

    def test_defaults(self, db_session):
        wave = _wave(db_session)
        db_session.refresh(wave)
        assert wave.edit_event_ids == [] and wave.deferred_context_ids == []
        assert wave.created_at is not None
        assert all(getattr(wave, name) is None for name in _OUTCOMES)
        assert wave.started_at is None and wave.finished_at is None


# ---------------------------------------------------------------------------
#  Время: CK_FAMILY_WAVE_TIMES
# ---------------------------------------------------------------------------

class TestTimes:
    def test_waiting_with_started_at_is_rejected(self, db_session):
        with rejected_by(db_session, TIMES_CK):
            _wave(db_session, started_at=_now(), **_FULL_OUTCOMES)

    def test_running_without_started_at_is_rejected(self, db_session):
        with rejected_by(db_session, TIMES_CK):
            _wave(db_session, status="running", started_at=None)

    def test_running_with_finished_at_is_rejected(self, db_session):
        with rejected_by(db_session, TIMES_CK):
            _running(db_session, finished_at=_now())

    def test_done_without_finished_at_is_rejected(self, db_session):
        with rejected_by(db_session, TIMES_CK):
            _running(db_session, status="done")

    def test_cancelled_without_finished_at_is_rejected(self, db_session):
        with rejected_by(db_session, TIMES_CK):
            _wave(db_session, status="cancelled")

    def test_waiting_with_finished_at_is_rejected(self, db_session):
        with rejected_by(db_session, TIMES_CK):
            _wave(db_session, finished_at=_now())

    def test_the_four_statuses_in_their_proper_shape_are_accepted(self, db_session):
        _wave(db_session)
        _running(db_session)
        _running(db_session, status="done", finished_at=_now())
        _wave(db_session, status="cancelled", finished_at=_now())


# ---------------------------------------------------------------------------
#  План: CK_FAMILY_WAVE_PLAN
# ---------------------------------------------------------------------------

class TestPlan:
    def test_outcomes_on_a_waiting_wave_are_rejected(self, db_session):
        with rejected_by(db_session, PLAN_CK):
            _wave(db_session, **_FULL_OUTCOMES)

    @pytest.mark.parametrize("missing", _OUTCOMES)
    def test_six_of_the_seven_outcomes_are_rejected(self, db_session, missing):
        values = dict(_FULL_OUTCOMES)
        values[missing] = None
        with rejected_by(db_session, PLAN_CK):
            _running(db_session, **values)

    def test_started_without_outcomes_is_rejected(self, db_session):
        with rejected_by(db_session, PLAN_CK):
            _running(db_session, **dict.fromkeys(_OUTCOMES))

    def test_planned_not_equal_to_asked_plus_attached_is_rejected(self, db_session):
        with rejected_by(db_session, PLAN_CK):
            _running(db_session, planned_count=6)

    def test_all_zero_outcomes_are_accepted(self, db_session):
        assert _running(db_session, **dict.fromkeys(_OUTCOMES, 0)).id is not None

    def test_a_consistent_plan_is_accepted(self, db_session):
        assert _running(db_session).planned_count == 5


# ---------------------------------------------------------------------------
#  Одна ждущая волна единицы
# ---------------------------------------------------------------------------

class TestUniqueWaiting:
    def test_a_second_waiting_wave_of_the_unit_is_rejected(self, db_session):
        unit = _unit_id(db_session, "M2")
        _wave(db_session, unit_id=unit)
        with rejected_by(db_session, UNIQUE_WAITING):
            _wave(db_session, unit_id=unit)

    def test_a_second_waiting_wave_without_a_unit_is_rejected(self, db_session):
        _wave(db_session, unit_id=None)
        with rejected_by(db_session, UNIQUE_WAITING):
            _wave(db_session, unit_id=None)

    def test_waiting_waves_of_different_units_coexist(self, db_session):
        _wave(db_session, unit_id=_unit_id(db_session, "M2"))
        _wave(db_session, unit_id=_unit_id(db_session, "M3"))
        _wave(db_session, unit_id=None)

    def test_waiting_next_to_running_of_the_same_unit_is_accepted(self, db_session):
        unit = _unit_id(db_session, "M2")
        _running(db_session, unit_id=unit)
        _wave(db_session, unit_id=unit)

    def test_waiting_next_to_done_and_cancelled_is_accepted(self, db_session):
        _running(db_session, status="done", finished_at=_now())
        _wave(db_session, status="cancelled", finished_at=_now())
        _wave(db_session)

    def test_two_running_waves_of_the_unit_are_accepted(self, db_session):
        unit = _unit_id(db_session, "M2")
        _running(db_session, unit_id=unit)
        _running(db_session, unit_id=unit)


# ---------------------------------------------------------------------------
#  Ссылки задания и попытки
# ---------------------------------------------------------------------------

class TestReferences:
    def test_wave_generation_without_wave_is_rejected(self, db_session, factories):
        with rejected_by(db_session, "ck_semantic_jobs_wave_generation"):
            _job(db_session, factories, wave_generation=0)

    def test_wave_without_wave_generation_is_rejected(self, db_session, factories):
        wave = _wave(db_session)
        with rejected_by(db_session, "ck_semantic_jobs_wave_generation"):
            _job(db_session, factories, wave_id=wave.id)

    def test_the_pair_is_accepted_and_absent_pair_too(self, db_session, factories):
        wave = _wave(db_session)
        pair = _job(db_session, factories, wave_id=wave.id, wave_generation=2)
        none = _job(db_session, factories)
        assert (pair.wave_id, pair.wave_generation) == (wave.id, 2)
        assert (none.wave_id, none.wave_generation) == (None, None)

    def test_a_wave_with_a_job_cannot_be_deleted(self, db_session, factories):
        wave = _wave(db_session)
        job = _job(db_session, factories, wave_id=wave.id, wave_generation=0)
        with rejected_by(db_session, "fk_semantic_jobs_wave"):
            db_session.execute(sa.text("DELETE FROM family_waves WHERE id = :i"), {"i": wave.id})
        db_session.refresh(job)
        assert job.wave_id == wave.id and job.wave_generation == 0

    def test_a_wave_with_a_paid_attempt_cannot_be_deleted(self, db_session, factories):
        wave = _wave(db_session)
        attempt = _attempt(db_session, factories, wave_id=wave.id)
        with rejected_by(db_session, "fk_semantic_job_attempts_wave"):
            db_session.execute(sa.text("DELETE FROM family_waves WHERE id = :i"), {"i": wave.id})
        db_session.refresh(attempt)
        assert attempt.wave_id == wave.id

    def test_a_wave_without_references_is_deleted(self, db_session):
        wave = _wave(db_session)
        db_session.execute(sa.text("DELETE FROM family_waves WHERE id = :i"), {"i": wave.id})
        assert db_session.execute(
            sa.text("SELECT count(*) FROM family_waves WHERE id = :i"), {"i": wave.id}
        ).scalar_one() == 0

    def test_a_unit_with_a_wave_cannot_be_deleted(self, db_session):
        unit = _unit_id(db_session, "M2")
        _wave(db_session, unit_id=unit)
        with rejected_by(db_session, "fk_family_waves_unit"):
            db_session.execute(sa.text("DELETE FROM units_of_measure WHERE id = :i"), {"i": unit})

    def test_the_references_are_indexed(self, db_session):
        names = {
            row[0]
            for row in db_session.execute(
                sa.text(
                    "SELECT indexname FROM pg_indexes "
                    "WHERE tablename IN ('semantic_jobs', 'semantic_job_attempts', 'family_waves')"
                )
            )
        }
        assert {
            "idx_semantic_jobs_wave", "idx_semantic_job_attempts_wave", UNIQUE_WAITING,
        } <= names


# ---------------------------------------------------------------------------
#  Источник пачки
# ---------------------------------------------------------------------------

class TestBatchSource:
    def test_a_batch_with_the_source_wave_is_accepted(self, db_session, factories):
        assert ReconcileBatchSource.wave.value == "wave"
        assert _batch(db_session, factories, source="wave").source == "wave"

    def test_a_source_outside_the_set_is_rejected(self, db_session, factories):
        with rejected_by(db_session, "ck_semantic_reconcile_batches_source"):
            _batch(db_session, factories, source="nightly")


# ---------------------------------------------------------------------------
#  Очистка доменных таблиц: волны — явно
# ---------------------------------------------------------------------------

class TestDomainTablesCleanup:
    """`family_waves` ссылается на `units_of_measure`, которую очистка не трогает, а сама —
    цель ссылок заданий и попыток: `TRUNCATE ... CASCADE` до неё не дойдёт. Без явного
    упоминания волны переживали бы тесты с настоящими коммитами."""

    def test_the_table_is_listed_explicitly(self):
        from tests.conftest import _DOMAIN_TABLES

        assert "family_waves" in _DOMAIN_TABLES

    def test_truncate_clears_the_waves(self, db_engine, committing_session_factory):
        from tests.conftest import _truncate_domain_tables

        with committing_session_factory() as session:
            _wave(session, unit_id=_unit_id(session, "M2"))
            session.commit()

        def count() -> int:
            with db_engine.connect() as conn:
                return conn.execute(sa.text("SELECT count(*) FROM family_waves")).scalar_one()

        assert count() == 1
        _truncate_domain_tables(db_engine)
        assert count() == 0


# ---------------------------------------------------------------------------
#  Паритет моделей и миграции, живые ограничения
# ---------------------------------------------------------------------------

def _migration_0037():
    from tests.integration.test_simplify_schema import _load

    return _load("*0037-family_waves.py", "_migration_0037_waves_test")


def test_the_model_literals_match_the_migration():
    """Тестовая база строится миграциями, а не `models.py`: без паритета расхождение литерала
    модели с миграцией тесты ограничений не увидят."""
    migration = _migration_0037()
    assert migration.CK_FAMILY_WAVE_STATUS == CK_FAMILY_WAVE_STATUS
    assert migration.CK_FAMILY_WAVE_KIND == CK_FAMILY_WAVE_KIND
    assert migration.CK_FAMILY_WAVE_TIMES == CK_FAMILY_WAVE_TIMES
    assert migration.CK_FAMILY_WAVE_PLAN == CK_FAMILY_WAVE_PLAN
    assert migration.CK_SEMANTIC_JOBS_WAVE_GENERATION == CK_SEMANTIC_JOBS_WAVE_GENERATION
    for status in FAMILY_WAVE_STATUSES:
        assert f"'{status}'" in migration.CK_FAMILY_WAVE_STATUS
    for kind in FAMILY_WAVE_KINDS:
        assert f"'{kind}'" in migration.CK_FAMILY_WAVE_KIND
    assert migration.RECONCILE_BATCH_SOURCES == RECONCILE_BATCH_SOURCES
    for source in ReconcileBatchSource:
        assert f"'{source.value}'" in migration.RECONCILE_BATCH_SOURCES


def test_the_new_constraints_are_live(db_session):
    live = _live_constraints(db_session, "family_waves")
    assert {STATUS_CK, KIND_CK, TIMES_CK, PLAN_CK} <= live
    assert "ck_semantic_jobs_wave_generation" in _live_constraints(db_session, "semantic_jobs")


# ---------------------------------------------------------------------------
#  Миграция: upgrade, downgrade -> upgrade
# ---------------------------------------------------------------------------

def _tables(conn) -> set[str]:
    return {
        row[0]
        for row in conn.execute(
            sa.text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
        )
    }


def _columns(conn, table: str) -> set[str]:
    return {
        row[0]
        for row in conn.execute(
            sa.text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t"
            ),
            {"t": table},
        )
    }


def _source_check(conn) -> str:
    return conn.execute(
        sa.text(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conname = 'ck_semantic_reconcile_batches_source'"
        )
    ).scalar_one()


@pytest.mark.migration_roundtrip
class TestMigration:
    def test_upgrade_on_an_empty_database_then_downgrade_and_upgrade_again(self):
        with _scratch_alembic("0037 roundtrip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.connect() as conn:
                    assert "family_waves" in _tables(conn)
                    assert {"wave_id", "wave_generation"} <= _columns(conn, "semantic_jobs")
                    assert "wave_id" in _columns(conn, "semantic_job_attempts")
                    assert "'wave'" in _source_check(conn)
                    with_wave = _source_check(conn)

                command.downgrade(cfg, "0036")
                with engine.connect() as conn:
                    assert "family_waves" not in _tables(conn)
                    assert not {"wave_id", "wave_generation"} & _columns(conn, "semantic_jobs")
                    assert "wave_id" not in _columns(conn, "semantic_job_attempts")
                    previous = _source_check(conn)
                    assert "'wave'" not in previous
                    assert "'config_reask'" in previous and "'unit_reask'" in previous

                command.upgrade(cfg, "0037")
                with engine.connect() as conn:
                    assert "family_waves" in _tables(conn)
                    assert _source_check(conn) == with_wave
            finally:
                engine.dispose()

    def test_downgrade_refuses_while_a_batch_has_the_source_wave(self):
        with _scratch_alembic("0037 downgrade refusal") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    conn.execute(
                        sa.text(
                            "INSERT INTO semantic_reconcile_batches "
                            "(source, held_fingerprints, fingerprints_hash, contexts_count, "
                            " reserve_estimate_usd, cached_estimate_usd, status) "
                            "VALUES ('wave', CAST('[]' AS jsonb), 'h', 0, 1, 0, 'held')"
                        )
                    )
                with pytest.raises(RuntimeError):
                    command.downgrade(cfg, "0036")
                with engine.connect() as conn:
                    assert "family_waves" in _tables(conn)
                    assert "'wave'" in _source_check(conn)
            finally:
                engine.dispose()
