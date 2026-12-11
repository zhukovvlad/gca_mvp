"""Схема «Строка в разных разделах — делить, а не склеивать» (миграция 0039; спека
`2026-12-11-split-by-sections-design.md` §3.3, §3.4, §11, критерий 18).

Новое: подсказка `'path_suspect'` у контекста, столбец `catalog_contexts.split_suspect_dismissed`,
вид журнала `'merge_back'`, отмена записи журнала автоматикой (маркер
`undo_decision.by = "auto_resplit"` вместо автора).

Каждый тест нарушения ловит `IntegrityError` и сверяет `diag.constraint_name`. Вход строится по
одному на каждое заявление проверки (`docs/pitfalls/db.md`): отмена без автора проверяется
отдельно при каждом из маркеров. Данные вымышлены. `upgrade` и `downgrade` — на отдельной
scratch-базе (`@pytest.mark.migration_roundtrip`).
"""
from __future__ import annotations

import pytest
import sqlalchemy as sa

from models import (
    AUTO_ACTION_KINDS,
    CK_AUTO_ACTION_KIND,
    CK_AUTO_ACTION_UNDONE_PAIR,
    UNDO_BY_AUTO_RESPLIT,
    VARIANT_SPLIT_HINTS,
    CatalogContext,
)
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_simplify_schema import (
    _action,
    _load,
    _user_id,
)
from tests.integration.test_work_variants_schema import (
    _assigned_context,
    _chain,
    _now,
    _scratch_alembic,
    _uid,
)

pytestmark = pytest.mark.integration

_UNDONE_PAIR = "ck_catalog_auto_actions_undone_pair"
_HINT_CHECK = "ck_catalog_contexts_variant_split_hint"

#: Текст CHECK отмены — спека §11, написан здесь независимо от миграции и модели.
_UNDONE_PAIR_TEXT = (
    "undone_at IS NULL AND undone_by IS NULL OR undone_at IS NOT NULL AND "
    "(undone_by IS NOT NULL OR (payload -> 'undo_decision' ->> 'by') IS NOT DISTINCT FROM "
    "'auto_resplit')"
)


def _migration_0039():
    return _load("*0039-split_by_sections.py", "_migration_0039_split_sections_test")


def _migration_0036():
    return _load("*0036-family_pins.py", "_migration_0036_split_sections_test")


def _migration_0025():
    return _load("*0025-catalog_simplify.py", "_migration_0025_split_sections_test")


def _hinted_context(session, factories, hint, **overrides) -> CatalogContext:
    family, _schema_row, _parameter, _value_row, variant = _chain(session, factories)
    values = dict(
        work_variant_id=variant.id, variant_at=_now(), variant_paths_hash=f"h-{_uid()}",
        variant_split_hint=hint,
    )
    values.update(overrides)
    return _assigned_context(session, factories, family, **values)


# ---------------------------------------------------------------------------
#  1. Подсказка и отметка «сверка не подтвердила»
# ---------------------------------------------------------------------------

class TestSplitHintAndDismissMark:
    def test_path_suspect_is_written(self, db_session, factories):
        context = _hinted_context(db_session, factories, "path_suspect")
        db_session.refresh(context)
        assert context.variant_split_hint == "path_suspect"

    def test_the_old_hint_is_still_written(self, db_session, factories):
        context = _hinted_context(db_session, factories, "path_conflict")
        db_session.refresh(context)
        assert context.variant_split_hint == "path_conflict"

    def test_a_hint_outside_the_two_is_rejected(self, db_session, factories):
        with rejected_by(db_session, _HINT_CHECK):
            _hinted_context(db_session, factories, "other")

    def test_the_dismiss_mark_is_a_nullable_text_column_empty_by_default(
        self, db_session, factories
    ):
        column = db_session.execute(
            sa.text(
                "SELECT data_type, is_nullable FROM information_schema.columns "
                "WHERE table_name = 'catalog_contexts' AND column_name = 'split_suspect_dismissed'"
            )
        ).one()
        assert tuple(column) == ("text", "YES")
        context = _hinted_context(db_session, factories, None)
        db_session.refresh(context)
        assert context.split_suspect_dismissed is None

    def test_the_dismiss_mark_takes_a_hash_text(self, db_session, factories):
        context = _hinted_context(
            db_session, factories, "path_suspect", split_suspect_dismissed="a" * 64
        )
        db_session.refresh(context)
        assert context.split_suspect_dismissed == "a" * 64


# ---------------------------------------------------------------------------
#  2. Журнал: вид `merge_back` и отмена автоматикой
# ---------------------------------------------------------------------------

class TestJournal:
    def test_merge_back_is_written(self, db_session):
        assert _action(db_session, kind="merge_back").kind == "merge_back"

    @pytest.mark.parametrize("bad", ["merge", "Merge_Back", ""])
    def test_a_kind_outside_the_list_is_rejected(self, db_session, bad):
        with rejected_by(db_session, "ck_catalog_auto_actions_kind"):
            _action(db_session, kind=bad)

    def test_undo_without_an_author_and_with_an_empty_payload_is_rejected(self, db_session):
        with rejected_by(db_session, _UNDONE_PAIR):
            _action(db_session, payload={}, undone_at=sa.func.now())

    def test_undo_without_an_author_and_with_a_json_null_marker_is_rejected(self, db_session):
        with rejected_by(db_session, _UNDONE_PAIR):
            _action(
                db_session, payload={"undo_decision": {"by": None}}, undone_at=sa.func.now()
            )

    def test_undo_without_an_author_and_with_the_user_marker_is_rejected(self, db_session):
        with rejected_by(db_session, _UNDONE_PAIR):
            _action(
                db_session, payload={"undo_decision": {"by": "user"}}, undone_at=sa.func.now()
            )

    def test_undo_without_an_author_and_without_undo_decision_is_rejected(self, db_session):
        with rejected_by(db_session, _UNDONE_PAIR):
            _action(db_session, payload={"level": 1}, undone_at=sa.func.now())

    def test_undo_without_an_author_with_the_auto_resplit_marker_is_accepted(self, db_session):
        row = _action(
            db_session, payload={"undo_decision": {"by": UNDO_BY_AUTO_RESPLIT}},
            undone_at=sa.func.now(),
        )
        db_session.refresh(row)
        assert (row.undone_at is not None, row.undone_by) == (True, None)

    def test_undo_with_an_author_and_without_the_marker_is_accepted(self, db_session, factories):
        row = _action(
            db_session, payload={}, undone_at=sa.func.now(), undone_by=_user_id(factories)
        )
        db_session.refresh(row)
        assert row.undone_by is not None

    def test_an_author_without_the_undo_time_is_rejected(self, db_session, factories):
        with rejected_by(db_session, _UNDONE_PAIR):
            _action(db_session, undone_by=_user_id(factories))

    def test_a_row_without_an_undo_is_accepted(self, db_session):
        row = _action(db_session, payload={})
        assert (row.undone_at, row.undone_by) == (None, None)


# ---------------------------------------------------------------------------
#  3. Паритет литералов миграции и модели
# ---------------------------------------------------------------------------

class TestParityWithMigration:
    def test_the_marker_constant_is_the_literal_of_the_check(self):
        assert UNDO_BY_AUTO_RESPLIT == "auto_resplit"

    def test_the_kind_list_of_the_migration_equals_the_model(self):
        assert AUTO_ACTION_KINDS == (
            "split", "value_added", "composite", "equated", "family_assigned", "family_changed",
            "merge_back",
        )
        migration = _migration_0039()
        assert migration.CK_AUTO_ACTION_KIND == CK_AUTO_ACTION_KIND
        assert migration.CK_AUTO_ACTION_KIND == (
            "kind IN ('split', 'value_added', 'composite', 'equated', "
            "'family_assigned', 'family_changed', 'merge_back')"
        )

    def test_the_hint_list_of_the_migration_equals_the_model(self):
        assert VARIANT_SPLIT_HINTS == "'path_conflict', 'path_suspect'"
        migration = _migration_0039()
        assert migration.VARIANT_SPLIT_HINTS == VARIANT_SPLIT_HINTS
        assert (
            f"variant_split_hint IS NULL OR variant_split_hint IN ({VARIANT_SPLIT_HINTS})"
            == migration.CK_VARIANT_SPLIT_HINT
        )

    def test_the_undo_check_of_the_migration_equals_the_model_and_the_spec_text(self):
        assert _migration_0039().CK_AUTO_ACTION_UNDONE_PAIR == CK_AUTO_ACTION_UNDONE_PAIR
        assert CK_AUTO_ACTION_UNDONE_PAIR == _UNDONE_PAIR_TEXT

    def test_the_model_declares_the_checks_with_the_same_text(self):
        from models import Base

        journal = {
            c.name: str(c.sqltext)
            for c in Base.metadata.tables["catalog_auto_actions"].constraints
            if isinstance(c, sa.CheckConstraint)
        }
        assert journal["ck_catalog_auto_actions_undone_pair"] == _UNDONE_PAIR_TEXT
        assert journal["ck_catalog_auto_actions_kind"] == CK_AUTO_ACTION_KIND
        contexts = {
            c.name: str(c.sqltext)
            for c in Base.metadata.tables["catalog_contexts"].constraints
            if isinstance(c, sa.CheckConstraint)
        }
        assert contexts[_HINT_CHECK] == _migration_0039().CK_VARIANT_SPLIT_HINT

    def test_the_previous_literals_kept_for_downgrade_equal_the_earlier_migrations(self):
        migration = _migration_0039()
        assert migration.PREVIOUS_CK_AUTO_ACTION_KIND == _migration_0036().CK_AUTO_ACTION_KIND
        assert migration.PREVIOUS_CK_AUTO_ACTION_UNDONE_PAIR == (
            _migration_0025().CK_AUTO_ACTION_UNDONE_PAIR
        )
        assert migration.PREVIOUS_CK_VARIANT_SPLIT_HINT == (
            "variant_split_hint IS NULL OR variant_split_hint IN ('path_conflict')"
        )

    def test_the_live_check_text_is_the_migration_text(self, db_session):
        live = _checks(db_session.connection(), *_CHECK_NAMES)
        assert "undone_at IS NOT NULL" in live[_UNDONE_PAIR]
        assert "auto_resplit" in live[_UNDONE_PAIR]
        assert "path_suspect" in live[_HINT_CHECK]
        assert "merge_back" in live["ck_catalog_auto_actions_kind"]
        assert "undone_at IS NULL" in live[_UNDONE_PAIR]


# ---------------------------------------------------------------------------
#  4. Миграция: вверх на 0038, вниз
# ---------------------------------------------------------------------------

_SEED_CONTEXT = (
    "INSERT INTO catalog_contexts "
    "(bucket_id, semantic_kind, semantic_kind_source, semantic_kind_at, name_role, "
    " name_role_source, name_role_at, place_dictionary_version, semantic_state{extra_columns}) "
    "VALUES (1, 'WORK', 'rule', now(), 'WORK', 'rule', now(), 1, 'SUGGESTED'{extra_values}) "
    "RETURNING id"
)
_SEED_HINTED_CONTEXT = _SEED_CONTEXT.format(
    extra_columns=", work_family_id, family_source, family_at, family_by, "
    "work_variant_id, variant_at, variant_paths_hash, variant_split_hint",
    extra_values=", 1, 'manual', now(), 1, 1, now(), 'h', 'path_suspect'",
)
_SEED_PLAIN_CONTEXT = _SEED_CONTEXT.format(extra_columns="", extra_values="")


def _seed_action(conn, kind: str, *, marker: bool = False, undone_by: int | None = None) -> int:
    """Запись журнала; внешние ключи отключены, цепочка родительских строк не нужна."""
    undo = "now()" if (marker or undone_by is not None) else "NULL"
    payload = '{"undo_decision": {"by": "auto_resplit"}}' if marker else "{}"
    return conn.execute(
        sa.text(
            "INSERT INTO catalog_auto_actions (kind, family_id, payload, undone_at, undone_by) "
            f"VALUES (:k, 1, CAST(:p AS jsonb), {undo}, :u) RETURNING id"
        ),
        {"k": kind, "p": payload, "u": undone_by},
    ).scalar_one()


def _revision(conn) -> str:
    return conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()


def _columns_of(conn, table: str) -> set[str]:
    return {
        row[0]
        for row in conn.execute(
            sa.text("SELECT column_name FROM information_schema.columns WHERE table_name = :t"),
            {"t": table},
        )
    }


def _checks(conn, *names) -> dict:
    rows = conn.execute(
        sa.text(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = ANY(:n)"
        ),
        {"n": list(names)},
    ).all()
    assert {row[0] for row in rows} == set(names)
    return dict(rows)


_CHECK_NAMES = (
    _HINT_CHECK, "ck_catalog_auto_actions_kind", _UNDONE_PAIR,
)


@pytest.mark.migration_roundtrip
class TestMigration:
    def test_upgrade_from_0038_keeps_rows_and_empties_the_new_column(self):
        with _scratch_alembic("0039 upgrade") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0038")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    conn.execute(sa.text("SET LOCAL session_replication_role = replica"))
                    conn.execute(sa.text(_SEED_PLAIN_CONTEXT))
                    conn.execute(sa.text(_SEED_PLAIN_CONTEXT))
                    seeded = conn.execute(sa.text("SELECT count(*) FROM catalog_contexts")).scalar_one()
                command.upgrade(cfg, "0039")
                with engine.connect() as conn:
                    assert _revision(conn) == "0039"
                    assert "split_suspect_dismissed" in _columns_of(conn, "catalog_contexts")
                    rows = conn.execute(
                        sa.text(
                            "SELECT count(*), count(split_suspect_dismissed) FROM catalog_contexts"
                        )
                    ).one()
                    assert tuple(rows) == (seeded, 0)
                    after = _checks(conn, *_CHECK_NAMES)
                assert "path_suspect" in after[_HINT_CHECK]
                assert "merge_back" in after["ck_catalog_auto_actions_kind"]
                assert "auto_resplit" in after[_UNDONE_PAIR]
            finally:
                engine.dispose()

    def test_downgrade_with_a_path_suspect_hint_passes_and_clears_it(self):
        with _scratch_alembic("0039 downgrade hint") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0038")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    before = _checks(conn, *_CHECK_NAMES)
                command.upgrade(cfg, "0039")
                with engine.begin() as conn:
                    conn.execute(sa.text("SET LOCAL session_replication_role = replica"))
                    context_id = conn.execute(sa.text(_SEED_HINTED_CONTEXT)).scalar_one()
                command.downgrade(cfg, "0038")
                with engine.connect() as conn:
                    assert _revision(conn) == "0038"
                    hint = conn.execute(
                        sa.text(
                            "SELECT variant_split_hint, work_variant_id FROM catalog_contexts "
                            "WHERE id = :i"
                        ),
                        {"i": context_id},
                    ).one()
                    assert tuple(hint) == (None, 1)
                    assert "split_suspect_dismissed" not in _columns_of(conn, "catalog_contexts")
                    assert _checks(conn, *_CHECK_NAMES) == before
            finally:
                engine.dispose()

    @pytest.mark.parametrize(
        ("label", "seed"),
        [
            ("merge_back", lambda conn: _seed_action(conn, "merge_back")),
            ("auto_undone", lambda conn: _seed_action(conn, "split", marker=True)),
        ],
    )
    def test_downgrade_is_refused_with_the_count_and_the_schema_stays_0039(self, label, seed):
        with _scratch_alembic(f"0039 refusal {label}") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0039")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    conn.execute(sa.text("SET LOCAL session_replication_role = replica"))
                    seed(conn)
                    # Запись с автором отмены и обычная запись не считаются.
                    _seed_action(conn, "split", undone_by=1)
                    _seed_action(conn, "split")
                    before = _checks(conn, *_CHECK_NAMES)
                    columns = _columns_of(conn, "catalog_contexts")
                with pytest.raises(RuntimeError, match=r"0039.*всего: 1\b"):
                    command.downgrade(cfg, "0038")
                with engine.connect() as conn:
                    assert _revision(conn) == "0039"
                    assert _checks(conn, *_CHECK_NAMES) == before
                    assert _columns_of(conn, "catalog_contexts") == columns
                    assert conn.execute(
                        sa.text("SELECT count(*) FROM catalog_auto_actions")
                    ).scalar_one() == 3
            finally:
                engine.dispose()

    def test_the_refusal_counts_both_kinds_of_records_together(self):
        with _scratch_alembic("0039 refusal both") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0039")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    conn.execute(sa.text("SET LOCAL session_replication_role = replica"))
                    _seed_action(conn, "merge_back")
                    _seed_action(conn, "merge_back")
                    _seed_action(conn, "split", marker=True)
                with pytest.raises(RuntimeError, match=r"0039.*всего: 3\b"):
                    command.downgrade(cfg, "0038")
            finally:
                engine.dispose()

    def test_upgrade_downgrade_upgrade_ends_on_the_same_schema(self):
        with _scratch_alembic("0039 round trip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0039")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.connect() as conn:
                    first = _checks(conn, *_CHECK_NAMES)
                command.downgrade(cfg, "0038")
                command.upgrade(cfg, "0039")
                with engine.connect() as conn:
                    assert _revision(conn) == "0039"
                    assert _checks(conn, *_CHECK_NAMES) == first
            finally:
                engine.dispose()
