"""Миграция 0033 «Класс — свойство объекта»: перенос классов в объекты, представление,
`RESTRICT` (спека §2.1 шаги 1-4 и 6; критерии 2, 3, 10).

Названия и числа выдуманы; ограничения проверяются по имени из `diag.constraint_name`.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError

from crud.analytics import DECLARED_VIEW_COLUMNS
from tests.integration.test_work_variants_schema import _scratch_alembic

pytestmark = pytest.mark.integration

# Состояние схемы 0032: у договоров и тендеров класс свой, у объекта — необязательный.
_SEED_0032 = """
INSERT INTO rate_classes (id, title) VALUES
    (951, 'Класс А'), (952, 'Класс Б'), (953, 'Класс В'), (954, 'Класс Г');
INSERT INTO objects (id, title, address, rate_class_id) VALUES
    (951, 'Корпус с классом', 'addr', 951),
    (952, 'Корпус без класса, один класс', 'addr', NULL),
    (953, 'Корпус без класса, только тендер', 'addr', NULL),
    (954, 'Корпус без класса, пустой', 'addr', NULL);
INSERT INTO contractors (id, title, inn, address, accreditation)
    VALUES (951, 'scratch A', '7700000951', 'addr', 'yes');
INSERT INTO contracts (id, object_id, contractor_id, rate_class_id, contract_number, signed_date)
VALUES
    (951, 951, 951, 952, 'CLS-1', '2026-01-01'),
    (952, 952, 951, 953, 'CLS-2', '2026-01-01');
INSERT INTO tenders (id, object_id, title, tender_number, rate_class_id) VALUES
    (952, 952, 'Тендер', 'CLS-T-2', 953),
    (953, 953, 'Тендер', 'CLS-T-3', 954);
"""

_SEED_DIVERGENT = """
INSERT INTO rate_classes (id, title) VALUES (961, 'Класс Д'), (962, 'Класс Е');
INSERT INTO objects (id, title, address, rate_class_id) VALUES
    (961, 'Корпус с двумя классами', 'addr', NULL),
    (962, 'Корпус с одним классом', 'addr', NULL);
INSERT INTO contractors (id, title, inn, address, accreditation)
    VALUES (961, 'scratch B', '7700000961', 'addr', 'yes');
INSERT INTO contracts (id, object_id, contractor_id, rate_class_id, contract_number, signed_date)
VALUES
    (961, 961, 961, 961, 'DIV-1', '2026-01-01'),
    (962, 961, 961, 962, 'DIV-2', '2026-01-01'),
    (963, 962, 961, 961, 'DIV-3', '2026-01-01');
"""

_OBJECT_CLASSES = "SELECT id, rate_class_id FROM objects ORDER BY id"
_FK_ACTION = (
    "SELECT confdeltype FROM pg_constraint WHERE conname = 'objects_rate_class_id_fkey'"
)
_VIEWDEF = "SELECT pg_get_viewdef('v_position_deviation_inputs', true)"
_VIEW_COLUMNS = (
    "SELECT column_name FROM information_schema.columns "
    "WHERE table_name = 'v_position_deviation_inputs' ORDER BY ordinal_position"
)


def _run(conn, script: str) -> None:
    for statement in filter(None, (s.strip() for s in script.split(";\n"))):
        conn.execute(sa.text(statement))


@pytest.mark.migration_roundtrip
class TestMigrationRoundtrip:
    def test_classes_move_into_objects_and_divergence_is_logged(self, capfd):
        with _scratch_alembic("0033 transfer") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0032")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _run(conn, _SEED_0032)
                command.upgrade(cfg, "0033")
                with engine.connect() as conn:
                    classes = dict(conn.execute(sa.text(_OBJECT_CLASSES)).all())
                    fk_action = conn.execute(sa.text(_FK_ACTION)).scalar_one()
            finally:
                engine.dispose()
        assert classes == {
            951: 951,    # класс объекта побеждает класс договора (Б)
            952: 953,    # у договора и тендера один класс (В) — он и переходит
            953: 954,    # только тендер (Г) — тоже переходит
            954: None,   # ни договоров, ни тендеров — без класса
        }
        assert fk_action == "r"
        # Журнал alembic выводит `fileConfig` из env.py на stderr: обработчики логгера и корня он
        # стирает, поэтому перехват — по дескриптору, а не `caplog`.
        warnings = [line for line in capfd.readouterr().err.splitlines() if line.startswith("WARNI")]
        assert len(warnings) == 1
        assert "951" in warnings[0] and "Корпус с классом" in warnings[0]
        assert "Класс А" in warnings[0] and "Класс Б" in warnings[0]

    def test_object_with_two_classes_refuses_and_schema_stays(self):
        with _scratch_alembic("0033 divergent") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0032")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _run(conn, _SEED_DIVERGENT)
                with pytest.raises(RuntimeError) as exc:
                    command.upgrade(cfg, "0033")
                text = str(exc.value)
                assert "961" in text and "Корпус с двумя классами" in text
                assert "Класс Д" in text and "Класс Е" in text
                with engine.connect() as conn:
                    version = conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()
                    fk_action = conn.execute(sa.text(_FK_ACTION)).scalar_one()
                    classes = dict(conn.execute(sa.text(_OBJECT_CLASSES)).all())
                assert version == "0032"
                assert fk_action == "n"
                # объект 962 шаг 1 перенёс бы: NULL значит, что откатилась вся транзакция
                assert classes == {961: None, 962: None}
            finally:
                engine.dispose()

    def test_downgrade_restores_view_and_key_and_keeps_moved_classes(self):
        with _scratch_alembic("0033 downgrade") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0032")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _run(conn, _SEED_0032)
                command.upgrade(cfg, "0033")
                with engine.connect() as conn:
                    assert "o.rate_class_id" in conn.execute(sa.text(_VIEWDEF)).scalar_one()
                command.downgrade(cfg, "0032")
                with engine.connect() as conn:
                    viewdef = conn.execute(sa.text(_VIEWDEF)).scalar_one()
                    fk_action = conn.execute(sa.text(_FK_ACTION)).scalar_one()
                    classes = dict(conn.execute(sa.text(_OBJECT_CLASSES)).all())
                    columns = [r[0] for r in conn.execute(sa.text(_VIEW_COLUMNS))]
                assert "c.rate_class_id" in viewdef and "o.rate_class_id" not in viewdef
                assert fk_action == "n"
                assert classes == {951: 951, 952: 953, 953: 954, 954: None}
                assert columns == list(DECLARED_VIEW_COLUMNS)
                command.upgrade(cfg, "0033")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_FK_ACTION)).scalar_one() == "r"
            finally:
                engine.dispose()


_COLUMN_EXISTS = (
    "SELECT table_name FROM information_schema.columns "
    "WHERE column_name = 'rate_class_id' AND table_name IN ('contracts', 'tenders') "
    "ORDER BY table_name"
)
_COLUMN_NULLABLE = (
    "SELECT table_name, is_nullable FROM information_schema.columns "
    "WHERE column_name = 'rate_class_id' AND table_name IN ('contracts', 'tenders') "
    "ORDER BY table_name"
)
_CLASS_KEYS = (
    "SELECT conname FROM pg_constraint WHERE conname IN "
    "('contracts_rate_class_id_fkey', 'fk_tenders_rate_class_id') ORDER BY conname"
)
_CLASS_INDEXES = (
    "SELECT indexname FROM pg_indexes WHERE indexname IN "
    "('ix_contracts_rate_class_id', 'ix_tenders_rate_class_id') ORDER BY indexname"
)
_ROW_CLASSES = (
    "SELECT 'c' AS kind, id, rate_class_id FROM contracts "
    "UNION ALL SELECT 't', id, rate_class_id FROM tenders ORDER BY 1, 2"
)


@pytest.mark.migration_roundtrip
class TestDropColumnsMigration0034:
    def test_upgrade_drops_the_columns_and_downgrade_restores_the_objects_class(self):
        with _scratch_alembic("0034 roundtrip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0032")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _run(conn, _SEED_0032)
                command.upgrade(cfg, "0034")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_COLUMN_EXISTS)).all() == []
                    assert conn.execute(sa.text(_CLASS_KEYS)).all() == []
                    assert conn.execute(sa.text(_CLASS_INDEXES)).all() == []
                command.downgrade(cfg, "0033")
                with engine.connect() as conn:
                    assert [tuple(r) for r in conn.execute(sa.text(_COLUMN_NULLABLE))] == [
                        ("contracts", "NO"), ("tenders", "NO"),
                    ]
                    assert [r[0] for r in conn.execute(sa.text(_CLASS_KEYS))] == [
                        "contracts_rate_class_id_fkey", "fk_tenders_rate_class_id",
                    ]
                    assert [r[0] for r in conn.execute(sa.text(_CLASS_INDEXES))] == [
                        "ix_contracts_rate_class_id", "ix_tenders_rate_class_id",
                    ]
                    # класс объекта: договор 951 — А (951), 952 — В (953); тендеры 952 — В, 953 — Г
                    assert [tuple(r) for r in conn.execute(sa.text(_ROW_CLASSES))] == [
                        ("c", 951, 951), ("c", 952, 953), ("t", 952, 953), ("t", 953, 954),
                    ]
                command.upgrade(cfg, "0034")
                with engine.connect() as conn:
                    assert conn.execute(sa.text(_COLUMN_EXISTS)).all() == []
            finally:
                engine.dispose()

    def test_downgrade_refuses_a_contract_on_a_classless_object_and_schema_stays(self):
        """Спека §2.2: договор на объекте без класса (по инварианту невозможен) —
        `RuntimeError` с перечнем, откат не проходит, схема остаётся на `0034`."""
        with _scratch_alembic("0034 refuse") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0032")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _run(conn, _SEED_0032)
                command.upgrade(cfg, "0034")
                with engine.begin() as conn:
                    conn.execute(sa.text("UPDATE objects SET rate_class_id = NULL WHERE id = 951"))
                with pytest.raises(RuntimeError) as exc:
                    command.downgrade(cfg, "0033")
                assert "contracts 951" in str(exc.value) and "объект 951" in str(exc.value)
                with engine.connect() as conn:
                    version = conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()
                    assert conn.execute(sa.text(_COLUMN_EXISTS)).all() == []
                assert version == "0034"
            finally:
                engine.dispose()

    def test_upgrade_keeps_object_classes_view_and_restrict_key(self):
        with _scratch_alembic("0034 keeps") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0032")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    _run(conn, _SEED_0032)
                command.upgrade(cfg, "0034")
                with engine.connect() as conn:
                    classes = dict(conn.execute(sa.text(_OBJECT_CLASSES)).all())
                    columns = [r[0] for r in conn.execute(sa.text(_VIEW_COLUMNS))]
                    viewdef = conn.execute(sa.text(_VIEWDEF)).scalar_one()
                    fk_action = conn.execute(sa.text(_FK_ACTION)).scalar_one()
            finally:
                engine.dispose()
        assert classes == {951: 951, 952: 953, 953: 954, 954: None}
        assert columns == list(DECLARED_VIEW_COLUMNS)
        assert "o.rate_class_id" in viewdef
        assert fk_action == "r"


class TestObjectKeyRestrict:
    def test_class_set_on_an_empty_object_cannot_be_deleted(self, factories, db_session):
        rate_class = factories.RateClassFactory.create()
        factories.ObjectFactory.create(rate_class=rate_class)
        db_session.flush()
        with pytest.raises(IntegrityError) as exc, db_session.begin_nested():
            db_session.execute(sa.text("DELETE FROM rate_classes WHERE id = :id"),
                               {"id": rate_class.id})
        assert exc.value.orig.diag.constraint_name == "objects_rate_class_id_fkey"

    def test_key_action_is_restrict(self, db_session):
        assert db_session.execute(sa.text(_FK_ACTION)).scalar_one() == "r"


def _deviation_row(session, item_id: int) -> sa.RowMapping:
    return session.execute(
        sa.text("SELECT * FROM v_position_deviation_inputs WHERE position_item_id = :id"),
        {"id": item_id},
    ).mappings().one()


def _item_on(factories, obj, *, date=dt.date(2025, 4, 1)):
    contract = factories.ContractFactory.create(object=obj)
    estimate = factories.EstimateFactory.create(contract=contract, data_prepared_on_date=date)
    lot = factories.LotFactory.create(estimate=estimate)
    proposal = factories.ProposalFactory.create(lot=lot, contractor=contract.contractor)
    return factories.PositionItemFactory.create(
        proposal=proposal, catalog_position=factories.CatalogPositionFactory.create(),
        unit_cost_total=Decimal("120.00"),
    )


class TestViewReadsTheObjectClass:
    def test_columns_and_order_match_the_declaration(self, db_session):
        columns = [r[0] for r in db_session.execute(sa.text(_VIEW_COLUMNS))]
        assert columns == list(DECLARED_VIEW_COLUMNS)

    def test_row_class_follows_the_object_after_a_direct_update(self, factories, db_session):
        first, second = (factories.RateClassFactory.create() for _ in range(2))
        obj = factories.ObjectFactory.create(rate_class=first)
        item = _item_on(factories, obj)
        db_session.flush()
        assert _deviation_row(db_session, item.id)["rate_class_id"] == first.id
        db_session.execute(sa.text("UPDATE objects SET rate_class_id = :c WHERE id = :o"),
                           {"c": second.id, "o": obj.id})
        assert _deviation_row(db_session, item.id)["rate_class_id"] == second.id

    def test_standard_follows_the_object_class_on_the_same_date(self, factories, db_session):
        first, second = (factories.RateClassFactory.create() for _ in range(2))
        obj = factories.ObjectFactory.create(rate_class=first)
        item = _item_on(factories, obj)
        # Разные интервалы с разными границами; дата сметы (2025-04-01) попадает в оба.
        std_first = factories.RateStandardFactory.create(
            catalog_position=item.catalog_position, rate_class=first,
            standard_unit_rate=Decimal("100.00"),
            valid_from=dt.date(2025, 1, 1), valid_to=dt.date(2025, 12, 1),
        )
        std_second = factories.RateStandardFactory.create(
            catalog_position=item.catalog_position, rate_class=second,
            standard_unit_rate=Decimal("80.00"),
            valid_from=dt.date(2025, 3, 1), valid_to=dt.date(2026, 6, 1),
        )
        db_session.flush()
        row = _deviation_row(db_session, item.id)
        assert (row["rate_standard_id"], row["standard_unit_rate"]) == (std_first.id, Decimal("100.00"))
        db_session.execute(sa.text("UPDATE objects SET rate_class_id = :c WHERE id = :o"),
                           {"c": second.id, "o": obj.id})
        row = _deviation_row(db_session, item.id)
        assert (row["rate_standard_id"], row["standard_unit_rate"]) == (std_second.id, Decimal("80.00"))
