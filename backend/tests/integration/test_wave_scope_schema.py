"""Схема «Охвата волны по смыслу правки» (миграция 0038; спека `2026-12-10-wave-scope-design.md`
§2, §8, §9): таблица снимков кандидатов на отпечаток, состав волны, новые столбцы волн, запись
снимка обработчиком, чтение снимка из таблицы.

Каждый тест нарушения ловит `IntegrityError` и сверяет `diag.constraint_name`. Вход — по одному на
заявление. Данные вымышлены. `upgrade`/`downgrade` — на отдельной scratch-базе.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json

import pytest
import sqlalchemy as sa

import services.family_waves as family_waves
from models import (
    CK_FAMILY_WAVE_APPROVED,
    CK_FAMILY_WAVE_EXPANSION,
    CK_FAMILY_WAVE_MEMBER_CONTROL,
    CK_FAMILY_WAVE_MEMBER_KEPT,
    CK_FAMILY_WAVE_MEMBER_ROLE,
    CK_FAMILY_WAVE_SCOPE,
    CK_FAMILY_WAVE_SCOPE_REASON,
    FamilySuggestion,
    FamilyWave,
    FamilyWaveMember,
)
from services.family_waves import LastAnswer, WavePlan, load_snapshots
from services.semantic_request import _sha256_hex
from services.semantic_worker import store_snapshot
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_reask_migration import (
    _insert_bucket,
    _insert_context,
    _insert_family,
    _insert_suggestion,
    _insert_user,
)
from tests.integration.test_semantic_queue_schema import _suggestion
from tests.integration.test_simplify_schema import _live_constraints, _load
from tests.integration.test_waves_launch import _answer_of
from tests.integration.test_waves_launch import _wave as _waiting_wave
from tests.integration.test_work_variants_family_change import _two_families
from tests.integration.test_work_variants_schema import _scratch_alembic
from tests.snapshot_helpers import snapshot_rows

pytestmark = pytest.mark.integration

_FULL_OUTCOMES = dict(
    planned_count=0, asked_count=0, attached_count=0, pinned_count=0,
    skipped_answered=0, skipped_error=0, skipped_declined=0,
)


def _entry(family_id: int, title: str = "Тестовая семья A") -> dict:
    return {"id": family_id, "title": title, "unit_code": "M2", "definition": "Определение"}


def _wave(session, **overrides) -> FamilyWave:
    """Ждущая волна; тест нарушения меняет ровно одно поле."""
    values = dict(
        unit_id=None, status="waiting", kind="auto",
        due_at=dt.datetime.now(dt.UTC) + dt.timedelta(minutes=5), policy_version=1,
    )
    values.update(overrides)
    wave = FamilyWave(**values)
    session.add(wave)
    session.flush()
    return wave


def _started(session, **overrides) -> FamilyWave:
    values = dict(
        status="running", started_at=dt.datetime.now(dt.UTC), scope="full",
        scope_reason="policy1", **_FULL_OUTCOMES,
    )
    values.update(overrides)
    return _wave(session, **values)


def _member(session, wave, **overrides) -> FamilyWaveMember:
    values = dict(wave_id=wave.id, context_id=101, role="touched")
    values.update(overrides)
    member = FamilyWaveMember(**values)
    session.add(member)
    session.flush()
    return member


# ---------------------------------------------------------------------------
#  Таблицы и ограничения (§2.1–§2.3)
# ---------------------------------------------------------------------------

class TestTables:
    def test_the_constraints_exist_under_the_spec_names(self, db_session):
        assert {"pk_family_candidate_snapshots"} <= _live_constraints(
            db_session, "family_candidate_snapshots"
        )
        assert "fk_family_suggestions_snapshot" in _live_constraints(db_session, "family_suggestions")
        assert {
            "ck_family_wave_members_role", "ck_family_wave_members_kept",
            "ck_family_wave_members_control",
        } <= _live_constraints(db_session, "family_wave_members")
        assert {
            "ck_family_waves_scope", "ck_family_waves_scope_reason", "ck_family_waves_expansion",
            "ck_family_waves_approved",
        } <= _live_constraints(db_session, "family_waves")

    def test_the_index_of_the_member_context_exists(self, db_session):
        definition = db_session.execute(
            sa.text("SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_family_wave_members_context'")
        ).scalar_one()
        assert "(context_id, wave_id DESC)" in definition

    def test_the_suggestion_has_no_snapshot_column(self, db_session):
        columns = {
            row[0]
            for row in db_session.execute(
                sa.text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_name = 'family_suggestions'"
                )
            )
        }
        assert "candidates_snapshot" not in columns and "candidates_hash" in columns

    def test_the_member_context_has_no_foreign_key(self, db_session):
        targets = db_session.execute(
            sa.text(
                "SELECT confrelid::regclass::text FROM pg_constraint "
                "WHERE conrelid = 'family_wave_members'::regclass AND contype = 'f'"
            )
        ).scalars().all()
        assert targets == ["family_waves"]

    def test_a_member_of_an_unknown_context_is_accepted(self, db_session):
        wave = _wave(db_session)
        assert _member(db_session, wave, context_id=987654321).context_id == 987654321

    def test_the_members_go_with_their_wave(self, db_session):
        wave = _wave(db_session)
        _member(db_session, wave)
        db_session.execute(sa.text("DELETE FROM family_waves WHERE id = :i"), {"i": wave.id})
        assert db_session.execute(
            sa.text("SELECT count(*) FROM family_wave_members WHERE wave_id = :i"), {"i": wave.id}
        ).scalar_one() == 0


class TestMemberChecks:
    def test_a_kept_member_without_a_request_hash_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_wave_members_kept"):
            _member(db_session, _wave(db_session), role="kept")

    def test_a_request_hash_on_another_role_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_wave_members_kept"):
            _member(db_session, _wave(db_session), role="search", request_hash="h")

    def test_a_control_member_without_edited_families_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_wave_members_control"):
            _member(db_session, _wave(db_session), role="control")

    def test_edited_families_on_another_role_are_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_wave_members_control"):
            _member(db_session, _wave(db_session), role="touched", edited_family_ids=[1])

    def test_a_role_outside_the_six_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_wave_members_role"):
            _member(db_session, _wave(db_session), role="other")

    @pytest.mark.parametrize("role", ["touched", "search", "full", "expanded"])
    def test_the_plain_roles_are_accepted(self, db_session, role):
        assert _member(db_session, _wave(db_session), role=role).role == role

    def test_kept_with_a_hash_and_control_with_families_are_accepted(self, db_session):
        wave = _wave(db_session)
        _member(db_session, wave, context_id=1, role="kept", request_hash="h")
        _member(db_session, wave, context_id=2, role="control", edited_family_ids=[])


class TestWaveChecks:
    def test_a_started_wave_without_a_scope_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_scope"):
            _started(db_session, scope=None, scope_reason=None)

    def test_a_waiting_wave_with_a_scope_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_scope"):
            _wave(db_session, scope="narrow")

    def test_a_scope_outside_the_three_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_scope"):
            _started(db_session, scope="wide", scope_reason=None)

    def test_a_full_scope_without_a_reason_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_scope_reason"):
            _started(db_session, scope="full", scope_reason=None)

    def test_a_reason_on_a_narrow_scope_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_scope_reason"):
            _started(db_session, scope="narrow", scope_reason="forced")

    def test_a_reason_outside_the_five_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_scope_reason"):
            _started(db_session, scope="full", scope_reason="whim")

    def test_an_expanded_scope_without_expanded_at_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_expansion"):
            _started(db_session, scope="expanded", scope_reason=None, expansion_reason="control")

    def test_an_expanded_scope_without_a_reason_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_expansion"):
            _started(
                db_session, scope="expanded", scope_reason=None,
                expanded_at=dt.datetime.now(dt.UTC),
            )

    def test_an_expansion_time_on_a_narrow_scope_is_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_expansion"):
            _started(
                db_session, scope="narrow", scope_reason=None, expanded_at=dt.datetime.now(dt.UTC),
            )

    def test_an_expanded_wave_in_its_proper_shape_is_accepted(self, db_session):
        wave = _started(
            db_session, scope="expanded", scope_reason=None, expanded_at=dt.datetime.now(dt.UTC),
            expansion_reason="inherited",
        )
        assert wave.scope == "expanded"

    def test_approved_hashes_of_an_auto_wave_are_rejected(self, db_session):
        with rejected_by(db_session, "ck_family_waves_approved"):
            _wave(db_session, kind="auto", approved_hashes={})

    def test_approved_hashes_of_a_revision_are_accepted(self, db_session):
        wave = _wave(db_session, kind="revision", approved_hashes={"7": {"hash": "h", "paid": True}})
        assert wave.approved_hashes == {"7": {"hash": "h", "paid": True}}

    def test_the_new_columns_default(self, db_session):
        wave = _wave(db_session)
        db_session.refresh(wave)
        assert (wave.scope, wave.scope_reason, wave.force_full, wave.released_count) == (
            None, None, False, 0,
        )
        assert wave.expanded_at is None and wave.expansion_reason is None
        assert wave.expansion_suggestion_id is None and wave.expansion_source_wave_id is None
        assert wave.approved_hashes is None


def test_the_model_literals_match_the_migration():
    migration = _load("*0038-wave_scope.py", "_migration_0038_scope_test")
    assert migration.CK_FAMILY_WAVE_SCOPE == CK_FAMILY_WAVE_SCOPE
    assert migration.CK_FAMILY_WAVE_SCOPE_REASON == CK_FAMILY_WAVE_SCOPE_REASON
    assert migration.CK_FAMILY_WAVE_EXPANSION == CK_FAMILY_WAVE_EXPANSION
    assert migration.CK_FAMILY_WAVE_APPROVED == CK_FAMILY_WAVE_APPROVED
    assert migration.CK_FAMILY_WAVE_MEMBER_ROLE == CK_FAMILY_WAVE_MEMBER_ROLE
    assert migration.CK_FAMILY_WAVE_MEMBER_KEPT == CK_FAMILY_WAVE_MEMBER_KEPT
    assert migration.CK_FAMILY_WAVE_MEMBER_CONTROL == CK_FAMILY_WAVE_MEMBER_CONTROL


def test_the_domain_cleanup_lists_the_new_tables():
    from tests.conftest import _DOMAIN_TABLES

    assert {"family_candidate_snapshots", "family_wave_members"} <= set(_DOMAIN_TABLES)


# ---------------------------------------------------------------------------
#  Совместимость на границе миграции: запуск волны пишет охват (задача 1)
# ---------------------------------------------------------------------------

class TestBeginWaveWritesTheScope:
    def test_a_hand_made_plan_of_an_auto_wave_is_full_and_forced(self, db_session):
        """План без охвата (собранный вручную) — полный; причина `policy1` осталась только у волн,
        которым её записала миграция."""
        wave = _waiting_wave(db_session, None, kind="auto")
        family_waves._begin_wave(db_session, wave, WavePlan((), frozenset()))
        db_session.refresh(wave)
        assert (wave.scope, wave.scope_reason, wave.released_count) == ("full", "forced", 0)
        assert wave.policy_version == 2

    def test_a_revision_is_full_by_revision(self, db_session):
        wave = _waiting_wave(db_session, None, kind="revision")
        family_waves._begin_wave(db_session, wave, WavePlan((), frozenset()))
        db_session.refresh(wave)
        assert (wave.scope, wave.scope_reason) == ("full", "revision")


# ---------------------------------------------------------------------------
#  Снимок: запись обработчиком и чтение (§8)
# ---------------------------------------------------------------------------

class TestStoreSnapshot:
    def test_two_stores_of_one_list_leave_one_row(self, db_session):
        snapshot = [_entry(1), _entry(2, "Тестовая семья B")]
        digest = _sha256_hex(snapshot)
        store_snapshot(db_session, digest, snapshot)
        store_snapshot(db_session, digest, snapshot)
        assert snapshot_rows(db_session) == 1
        assert load_snapshots(db_session, [digest]) == {digest: snapshot}

    def test_a_snapshot_with_a_foreign_hash_is_refused_and_not_stored(self, db_session):
        with pytest.raises(ValueError):
            store_snapshot(db_session, "0" * 64, [_entry(1)])
        assert snapshot_rows(db_session) == 0

    def test_load_snapshots_returns_only_the_requested_known_hashes(self, db_session):
        first, second = [_entry(1)], [_entry(2, "Тестовая семья B")]
        store_snapshot(db_session, _sha256_hex(first), first)
        store_snapshot(db_session, _sha256_hex(second), second)
        loaded = load_snapshots(db_session, [_sha256_hex(first), "unknown"])
        assert loaded == {_sha256_hex(first): first}
        assert load_snapshots(db_session, []) == {}

    def test_a_suggestion_with_an_unknown_snapshot_is_rejected(self, db_session, factories):
        with rejected_by(db_session, "fk_family_suggestions_snapshot"):
            _suggestion(db_session, factories, candidates_hash="no-such-hash", with_snapshot=False)

    def test_a_snapshot_with_a_suggestion_cannot_be_deleted(self, db_session, factories):
        suggestion = _suggestion(db_session, factories)
        with rejected_by(db_session, "fk_family_suggestions_snapshot"):
            db_session.execute(
                sa.text("DELETE FROM family_candidate_snapshots WHERE candidates_hash = :h"),
                {"h": suggestion.candidates_hash},
            )


class TestLastAnswersReadTheTable:
    def test_a_last_answer_is_a_value_without_the_snapshot(self):
        last = LastAnswer(
            suggestion_id=1, request_hash="r", candidates_hash="c", context_family_id=2,
            answered_family_id=3, job_status="done", covering=True,
        )
        assert not hasattr(last, "candidates_snapshot")
        assert (last.candidates_hash, last.covering) == ("c", True)

    def test_the_orm_row_has_no_snapshot_attribute(self):
        assert not hasattr(FamilySuggestion, "candidates_snapshot")

    @pytest.mark.parametrize(
        ("job_status", "published", "decision", "covering"),
        [
            ("done", True, None, True),
            ("done", False, None, False),
            ("done", False, "rejected", True),
            ("error", True, None, False),
        ],
    )
    def test_last_answers_report_the_covering_flag_and_the_hash(
        self, db_session, factories, job_status, published, decision, covering
    ):
        scene = _two_families(db_session, factories)
        (context,) = scene.context_ids
        suggestion = _answer_of(
            db_session, context, scene.family, published=published, job_status=job_status
        )
        if decision:
            decided_by = factories.UserFactory.create().id
            suggestion.decision = decision
            suggestion.decided_by = decided_by
            suggestion.decided_at = dt.datetime.now(dt.UTC)
        db_session.flush()

        last = family_waves._last_answers(db_session, [context])[context]

        assert last.suggestion_id == suggestion.id
        assert (last.candidates_hash, last.request_hash) == (
            suggestion.candidates_hash, suggestion.request_hash,
        )
        assert (last.job_status, last.covering) == (job_status, covering)
        assert load_snapshots(db_session, [last.candidates_hash])[last.candidates_hash]


# ---------------------------------------------------------------------------
#  Миграция данных (§9): сцены на scratch-базе
# ---------------------------------------------------------------------------

def _canonical(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _digest(obj) -> str:
    return hashlib.sha256(_canonical(obj)).hexdigest()


def _seed_suggestion(conn, bucket, user, family, *, candidates_hash, snapshot):
    """Подсказка в схеме 0037: свой контекст, задание и попытка."""
    context = _insert_context(conn, bucket)
    suggestion_id = _insert_suggestion(conn, context, family, "accepted", user)
    conn.execute(
        sa.text(
            "UPDATE family_suggestions SET candidates_hash = :h, "
            "candidates_snapshot = CAST(:s AS jsonb) WHERE id = :i"
        ),
        {"h": candidates_hash, "s": json.dumps(snapshot, ensure_ascii=False), "i": suggestion_id},
    )
    return suggestion_id


def _seed_wave(conn, *, kind, started):
    columns = "status, kind, due_at, policy_version"
    values = f"'{'running' if started else 'waiting'}', '{kind}', now(), 1"
    if started:
        columns += (
            ", started_at, planned_count, asked_count, attached_count, pinned_count, "
            "skipped_answered, skipped_error, skipped_declined"
        )
        values += ", now(), 0, 0, 0, 0, 0, 0, 0"
    return conn.execute(
        sa.text(f"INSERT INTO family_waves ({columns}) VALUES ({values}) RETURNING id")
    ).scalar_one()


SNAP_A = [_entry(1), _entry(2, "Тестовая семья B")]
SNAP_B = [_entry(3, "Тестовая семья C")]


@pytest.mark.migration_roundtrip
class TestMigrationData:
    def test_three_suggestions_with_two_snapshots_give_two_rows(self):
        with _scratch_alembic("0038 data") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    user, bucket = _insert_user(conn), _insert_bucket(conn)
                    family = _insert_family(conn)
                    ids = [
                        _seed_suggestion(conn, bucket, user, family,
                                         candidates_hash=_digest(SNAP_A), snapshot=SNAP_A),
                        _seed_suggestion(conn, bucket, user, family,
                                         candidates_hash=_digest(SNAP_A), snapshot=SNAP_A),
                        _seed_suggestion(conn, bucket, user, family,
                                         candidates_hash=_digest(SNAP_B), snapshot=SNAP_B),
                    ]
                command.upgrade(cfg, "head")
                with engine.connect() as conn:
                    rows = conn.execute(
                        sa.text("SELECT candidates_hash, snapshot FROM family_candidate_snapshots")
                    ).all()
                    linked = conn.execute(
                        sa.text(
                            "SELECT count(*) FROM family_suggestions s "
                            "JOIN family_candidate_snapshots c USING (candidates_hash) "
                            "WHERE s.id = ANY(:ids)"
                        ),
                        {"ids": ids},
                    ).scalar_one()
                assert len(rows) == 2 and linked == 3
                assert {r.candidates_hash: _canonical(r.snapshot) for r in rows} == {
                    _digest(SNAP_A): _canonical(SNAP_A), _digest(SNAP_B): _canonical(SNAP_B),
                }
            finally:
                engine.dispose()

    def test_two_different_snapshots_with_one_hash_refuse_the_migration(self):
        with _scratch_alembic("0038 refusal pairs") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    user, bucket = _insert_user(conn), _insert_bucket(conn)
                    family = _insert_family(conn)
                    _seed_suggestion(conn, bucket, user, family,
                                     candidates_hash=_digest(SNAP_A), snapshot=SNAP_A)
                    _seed_suggestion(conn, bucket, user, family,
                                     candidates_hash=_digest(SNAP_A), snapshot=SNAP_B)
                with pytest.raises(RuntimeError, match=r"Лишних снимков при одном отпечатке: 1"):
                    command.upgrade(cfg, "head")
                self._assert_untouched(engine)
            finally:
                engine.dispose()

    def test_a_snapshot_with_a_foreign_hash_refuses_the_migration(self):
        with _scratch_alembic("0038 refusal hash") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    user, bucket = _insert_user(conn), _insert_bucket(conn)
                    family = _insert_family(conn)
                    _seed_suggestion(conn, bucket, user, family,
                                     candidates_hash="not-the-digest", snapshot=SNAP_A)
                with pytest.raises(RuntimeError, match=r"не равен хранимому: 1"):
                    command.upgrade(cfg, "head")
                self._assert_untouched(engine)
            finally:
                engine.dispose()

    @staticmethod
    def _assert_untouched(engine):
        with engine.connect() as conn:
            tables = conn.execute(
                sa.text(
                    "SELECT count(*) FROM information_schema.tables "
                    "WHERE table_name IN ('family_candidate_snapshots', 'family_wave_members')"
                )
            ).scalar_one()
            column = conn.execute(
                sa.text(
                    "SELECT count(*) FROM information_schema.columns "
                    "WHERE table_name = 'family_suggestions' AND column_name = 'candidates_snapshot'"
                )
            ).scalar_one()
            version = conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()
        assert (tables, column, version) == (0, 1, "0037")

    def test_started_waves_get_the_full_scope_and_waiting_ones_none(self):
        with _scratch_alembic("0038 waves") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    revision = _seed_wave(conn, kind="revision", started=True)
                    auto = _seed_wave(conn, kind="auto", started=True)
                    waiting = _seed_wave(conn, kind="auto", started=False)
                command.upgrade(cfg, "head")
                with engine.connect() as conn:
                    rows = {
                        r.id: (r.scope, r.scope_reason, r.released_count, r.force_full)
                        for r in conn.execute(
                            sa.text(
                                "SELECT id, scope, scope_reason, released_count, force_full "
                                "FROM family_waves"
                            )
                        )
                    }
                assert rows[revision] == ("full", "revision", 0, False)
                assert rows[auto] == ("full", "policy1", 0, False)
                assert rows[waiting] == (None, None, 0, False)
            finally:
                engine.dispose()

    def test_downgrade_restores_the_column_from_the_table_and_upgrade_repeats_it(self):
        with _scratch_alembic("0038 roundtrip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0037")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    user, bucket = _insert_user(conn), _insert_bucket(conn)
                    family = _insert_family(conn)
                    for snapshot in (SNAP_A, SNAP_A, SNAP_B):
                        _seed_suggestion(conn, bucket, user, family,
                                         candidates_hash=_digest(snapshot), snapshot=snapshot)
                    _seed_wave(conn, kind="auto", started=True)
                command.upgrade(cfg, "head")
                with engine.connect() as conn:
                    first = self._state(conn)
                command.downgrade(cfg, "0037")
                with engine.connect() as conn:
                    restored = [
                        (r.candidates_hash, _canonical(r.candidates_snapshot))
                        for r in conn.execute(
                            sa.text(
                                "SELECT candidates_hash, candidates_snapshot "
                                "FROM family_suggestions ORDER BY id"
                            )
                        )
                    ]
                    gone = conn.execute(
                        sa.text(
                            "SELECT count(*) FROM information_schema.tables "
                            "WHERE table_name IN ('family_candidate_snapshots', 'family_wave_members')"
                        )
                    ).scalar_one()
                    wave_columns = conn.execute(
                        sa.text(
                            "SELECT count(*) FROM information_schema.columns "
                            "WHERE table_name = 'family_waves' AND column_name IN "
                            "('scope', 'scope_reason', 'force_full', 'expanded_at', 'released_count', "
                            " 'approved_hashes', 'expansion_reason', 'expansion_suggestion_id', "
                            " 'expansion_source_wave_id')"
                        )
                    ).scalar_one()
                assert restored == [
                    (_digest(SNAP_A), _canonical(SNAP_A)), (_digest(SNAP_A), _canonical(SNAP_A)),
                    (_digest(SNAP_B), _canonical(SNAP_B)),
                ]
                assert (gone, wave_columns) == (0, 0)
                command.upgrade(cfg, "head")
                with engine.connect() as conn:
                    assert self._state(conn) == first
            finally:
                engine.dispose()

    @staticmethod
    def _state(conn):
        snapshots = sorted(
            (r.candidates_hash, _canonical(r.snapshot))
            for r in conn.execute(sa.text("SELECT candidates_hash, snapshot FROM family_candidate_snapshots"))
        )
        waves = conn.execute(
            sa.text("SELECT scope, scope_reason, released_count FROM family_waves ORDER BY id")
        ).all()
        return snapshots, [tuple(w) for w in waves]


def test_the_migration_does_not_import_application_code():
    from pathlib import Path

    path = next(Path(__file__).resolve().parents[2].glob("alembic/versions/*0038-wave_scope.py"))
    source = path.read_text(encoding="utf-8")
    for module in ("import models", "from models", "from services", "from crud", "import services"):
        assert module not in source
