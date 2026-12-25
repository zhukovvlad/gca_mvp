"""Миграция 0042: признак `work_types.price_basis`.

Названия выдуманы, кроме «Нулевого цикла»: миграция ставит признак по нему.
"""
from __future__ import annotations

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError

from models import WorkType
from tests.integration.test_work_variants_schema import _scratch_alembic

pytestmark = pytest.mark.integration

_BASIS = "SELECT title, price_basis FROM work_types ORDER BY id"
_COLUMN = (
    "SELECT is_nullable, column_default FROM information_schema.columns "
    "WHERE table_name = 'work_types' AND column_name = 'price_basis'"
)
_CHECK = (
    "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'ck_work_types_price_basis'"
)


def _insert(conn, *titles):
    for title in titles:
        conn.execute(sa.text("INSERT INTO work_types (title) VALUES (:t)"), {"t": title})


@pytest.mark.migration_roundtrip
class TestMigrationRoundtrip:
    def test_only_the_zero_cycle_becomes_volume_and_downgrade_drops_the_column(self):
        with _scratch_alembic("0042 zero cycle") as (command, cfg, url):
            command.upgrade(cfg, "0041")
            engine = sa.create_engine(url)
            try:
                with engine.begin() as conn:
                    conn.execute(sa.text("DELETE FROM work_types"))
                    _insert(conn, " нулевой ЦИКЛ ", "Нулевой цикл 2", "Общие работы Т")
                command.upgrade(cfg, "0042")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_BASIS)).all() == [
                        (" нулевой ЦИКЛ ", "volume"), ("Нулевой цикл 2", "area"), ("Общие работы Т", "area"),
                    ]
                    nullable, default = conn.execute(sa.text(_COLUMN)).one()
                    assert (nullable, default) == ("NO", "'area'::text")
                    assert conn.execute(sa.text(_CHECK)).scalar_one() is not None
                command.downgrade(cfg, "0041")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_COLUMN)).all() == []
                    assert conn.execute(sa.text(_CHECK)).all() == []
                command.upgrade(cfg, "0042")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_BASIS)).first() == (" нулевой ЦИКЛ ", "volume")
            finally:
                engine.dispose()

    def test_without_such_a_work_type_the_migration_passes(self):
        with _scratch_alembic("0042 no zero cycle") as (command, cfg, url):
            command.upgrade(cfg, "0041")
            engine = sa.create_engine(url)
            try:
                with engine.begin() as conn:
                    conn.execute(sa.text("DELETE FROM work_types"))
                    _insert(conn, "Общие работы Т")
                command.upgrade(cfg, "0042")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_BASIS)).all() == [("Общие работы Т", "area")]
            finally:
                engine.dispose()


def test_model_and_schema_agree(db_session):
    column = WorkType.__table__.c.price_basis
    assert (column.nullable, str(column.server_default.arg)) == (False, "area")
    (check,) = (c for c in WorkType.__table__.constraints if c.name == "ck_work_types_price_basis")
    assert str(check.sqltext) == "price_basis IN ('area', 'volume')"
    nullable, default = db_session.execute(sa.text(_COLUMN)).one()
    assert (nullable, default) == ("NO", "'area'::text")
    definition = db_session.execute(sa.text(_CHECK)).scalar_one()
    assert "'area'" in definition and "'volume'" in definition


def test_a_new_work_type_is_priced_by_area(db_session):
    work_type = WorkType(title="Общие работы Т")
    db_session.add(work_type)
    db_session.flush()
    db_session.refresh(work_type)
    assert work_type.price_basis == "area"


def test_the_database_refuses_a_value_outside_the_list(db_session):
    db_session.add(WorkType(title="Общие работы Т", price_basis="weight"))
    with pytest.raises(IntegrityError) as caught:
        db_session.flush()
    assert caught.value.orig.diag.constraint_name == "ck_work_types_price_basis"
