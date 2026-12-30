"""Проверка ведомости до рассылки: миграция 0044 и модели (спека
`2026-12-29-tender-sheet-check-design.md` §1). Все данные вымышленные."""
from __future__ import annotations

from decimal import Decimal

import pytest
import sqlalchemy as sa

import models
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from models import (
    SheetCheck,
    SheetDecision,
    SheetDictionaryRelease,
    SheetModelAttempt,
    SheetModelRequest,
)
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_work_variants_schema import _scratch_alembic

pytestmark = pytest.mark.integration

SHEET_TABLES = (
    "sheet_checks",
    "sheet_decisions",
    "sheet_model_requests",
    "sheet_model_attempts",
    "sheet_dictionary_releases",
)


@pytest.fixture
def user_id(factories) -> int:
    return factories.UserFactory.create().id


def _check(db, user_id: int, **overrides) -> SheetCheck:
    values = {
        "filename": "Ведомость.xlsx",
        "file_key": "0" * 32,
        "file_sha256": "0" * 64,
        "size_bytes": 10,
        "sheet_name": "Лист1",
        "layout": {},
        "rows": [],
        "uploaded_by": user_id,
    } | overrides
    check = SheetCheck(**values)
    db.add(check)
    db.flush()
    return check


def _decision(check_id: int, user_id: int, **overrides) -> SheetDecision:
    values = {
        "check_id": check_id,
        "item_key": "k1",
        "kind": "question",
        "row_no": 12,
        "cell": "quantity",
        "fragment": None,
        "action": "keep",
        "value": None,
        "decided_by": user_id,
    } | overrides
    return SheetDecision(**values)


def _request(check_id: int, user_id: int, **overrides) -> SheetModelRequest:
    values = {
        "check_id": check_id,
        "request_hash": "h1",
        "body": {},
        "confirmed_by": user_id,
        "confirmed_at": sa.func.now(),
    } | overrides
    return SheetModelRequest(**values)


class TestRejected:
    def test_object_together_with_manual_area(self, db_session, factories, user_id):
        object_id = factories.ObjectFactory.create().id

        with rejected_by(db_session, "ck_sheet_checks_target"):
            _check(db_session, user_id, object_id=object_id, area_manual=Decimal("100"))

    @pytest.mark.parametrize("area", [Decimal("0"), Decimal("-1")])
    def test_area_not_positive(self, db_session, user_id, area):
        with rejected_by(db_session, "ck_sheet_checks_area_manual"):
            _check(db_session, user_id, area_manual=area)

    def test_object_or_area_alone_is_accepted(self, db_session, factories, user_id):
        _check(db_session, user_id, object_id=factories.ObjectFactory.create().id)
        _check(db_session, user_id, area_manual=Decimal("0.5"))
        _check(db_session, user_id)

    def test_second_decision_with_the_same_key(self, db_session, user_id):
        check = _check(db_session, user_id)
        db_session.add(_decision(check.id, user_id))
        db_session.flush()
        db_session.expunge_all()

        with rejected_by(db_session, "pk_sheet_decisions"):
            db_session.add(_decision(check.id, user_id))

    @pytest.mark.parametrize(
        ("action", "value"), [("keep", "5"), ("accept", None), ("answer", None)]
    )
    def test_value_is_empty_only_for_keep(self, db_session, user_id, action, value):
        check = _check(db_session, user_id)

        with rejected_by(db_session, "ck_sheet_decisions_value"):
            db_session.add(_decision(check.id, user_id, action=action, value=value))

    def test_unknown_action(self, db_session, user_id):
        check = _check(db_session, user_id)

        with rejected_by(db_session, "ck_sheet_decisions_action"):
            db_session.add(_decision(check.id, user_id, action="drop", value="1"))

    @pytest.mark.parametrize(("status", "answer"), [("pending", {"a": 1}), ("done", None)])
    def test_answer_exactly_when_done(self, db_session, user_id, status, answer):
        check = _check(db_session, user_id)

        with rejected_by(db_session, "ck_sheet_model_requests_answer"):
            db_session.add(_request(check.id, user_id, status=status, answer=answer))

    def test_unknown_status(self, db_session, user_id):
        check = _check(db_session, user_id)

        with rejected_by(db_session, "ck_sheet_model_requests_status"):
            db_session.add(_request(check.id, user_id, status="lost"))

    def test_second_request_with_the_same_hash_in_one_check(self, db_session, user_id):
        check = _check(db_session, user_id)
        db_session.add(_request(check.id, user_id))
        db_session.flush()

        with rejected_by(db_session, "uq_sheet_model_requests_hash"):
            db_session.add(_request(check.id, user_id))

    def test_same_hash_in_another_check_is_accepted(self, db_session, user_id):
        first, second = _check(db_session, user_id), _check(db_session, user_id)

        db_session.add_all([_request(first.id, user_id), _request(second.id, user_id)])
        db_session.flush()


class TestDeletion:
    def test_deleting_the_check_takes_its_records_but_keeps_attempts(self, db_session, user_id):
        check = _check(db_session, user_id)
        request = _request(check.id, user_id)
        db_session.add_all(
            [
                _decision(check.id, user_id),
                request,
                SheetDictionaryRelease(
                    check_id=check.id,
                    entry_kind="object",
                    entry_text="берег",
                    revision=1,
                    rows_hash="h",
                    released_by=user_id,
                ),
            ]
        )
        db_session.flush()
        attempt = SheetModelAttempt(request_id=request.id, reserve_usd=Decimal("0.2"))
        db_session.add(attempt)
        db_session.flush()
        attempt_id = attempt.id

        db_session.execute(sa.delete(SheetCheck).where(SheetCheck.id == check.id))

        for model in (SheetDecision, SheetModelRequest, SheetDictionaryRelease):
            assert db_session.scalar(sa.select(sa.func.count()).select_from(model)) == 0
        left = db_session.execute(
            sa.select(SheetModelAttempt.request_id, SheetModelAttempt.reserve_usd).where(
                SheetModelAttempt.id == attempt_id
            )
        ).one()
        assert left == (None, Decimal("0.2"))

    def test_deleting_the_object_leaves_the_check_without_object(
        self, db_session, factories, user_id
    ):
        obj = factories.ObjectFactory.create()
        check = _check(db_session, user_id, object_id=obj.id)

        db_session.delete(obj)
        db_session.flush()

        db_session.refresh(check)
        assert check.object_id is None


class TestModelsMatchSchema:
    def test_autogenerate_sees_no_difference(self, db_engine):
        def include(obj, name, type_, reflected, compare_to):
            if type_ == "table":
                return name in SHEET_TABLES
            return obj.table.name in SHEET_TABLES

        with db_engine.connect() as connection:
            context = MigrationContext.configure(
                connection,
                opts={"include_object": include, "compare_type": True, "compare_server_default": True},
            )
            assert compare_metadata(context, models.Base.metadata) == []

    @pytest.mark.parametrize("table", SHEET_TABLES)
    def test_check_constraints_are_the_same(self, db_engine, table):
        in_base = {c["name"] for c in sa.inspect(db_engine).get_check_constraints(table)}
        in_model = {
            constraint.name
            for constraint in models.Base.metadata.tables[table].constraints
            if isinstance(constraint, sa.CheckConstraint)
        }

        assert in_base == in_model


class TestMigration:
    def test_upgrade_and_downgrade_on_an_empty_base(self):
        with _scratch_alembic("sheets empty") as (command, cfg, url):
            command.upgrade(cfg, "0043")
            command.upgrade(cfg, "0044")
            engine = sa.create_engine(url)
            try:
                assert set(SHEET_TABLES) <= set(sa.inspect(engine).get_table_names())
                command.downgrade(cfg, "0043")
                assert not set(SHEET_TABLES) & set(sa.inspect(engine).get_table_names())
                command.upgrade(cfg, "0044")
            finally:
                engine.dispose()

    def test_upgrade_and_downgrade_on_a_filled_base(self):
        with _scratch_alembic("sheets filled") as (command, cfg, url):
            command.upgrade(cfg, "0043")
            engine = sa.create_engine(url)
            try:
                with engine.begin() as conn:
                    conn.exec_driver_sql(
                        "INSERT INTO users (email, password_hash, is_active) "
                        "VALUES ('a@example.com', 'x', true)"
                    )
                command.upgrade(cfg, "0044")
                with engine.begin() as conn:
                    conn.exec_driver_sql(
                        "INSERT INTO sheet_checks (filename, file_key, file_sha256, size_bytes, "
                        "sheet_name, layout, rows, uploaded_by) SELECT 'v.xlsx', 'k', 's', 1, "
                        "'L', '{}', '[]', id FROM users"
                    )
                command.downgrade(cfg, "0043")
                with engine.connect() as conn:
                    assert conn.exec_driver_sql("SELECT count(*) FROM users").scalar_one() == 1
                assert not set(SHEET_TABLES) & set(sa.inspect(engine).get_table_names())
                command.upgrade(cfg, "0044")
            finally:
                engine.dispose()
