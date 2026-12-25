"""Схема «Объект первым»: миграция 0032, таблицы `work_types` и `object_images`, три ссылки
(спека §2.1–§2.3, критерии 1–2).

Названия и числа выдуманы; ограничения проверяются по имени из `diag.constraint_name`.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError

from models import ObjectImage, WorkType
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_work_variants_schema import _scratch_alembic

pytestmark = pytest.mark.integration

BACKEND_ROOT = Path(__file__).resolve().parents[2]

SEED_TITLES = {
    "Благоустройство", "Генеральный подряд", "Инженерные системы", "Отделка", "Фасады",
}


def _migration_0032():
    path = next(BACKEND_ROOT.glob("alembic/versions/*0032-object_first.py"))
    spec = importlib.util.spec_from_file_location("_migration_0032_object_first_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _names(conn, table: str) -> tuple[set[str], set[str]]:
    constraints = {
        row[0]
        for row in conn.execute(sa.text(
            "SELECT conname FROM pg_constraint WHERE conrelid = CAST(:t AS regclass)"
        ), {"t": table})
    }
    indexes = {
        row[0]
        for row in conn.execute(sa.text("SELECT indexname FROM pg_indexes WHERE tablename = :t"),
                                {"t": table})
    }
    return constraints, indexes


class TestSchema:
    def test_columns(self, db_session):
        def columns(table):
            return {
                row[0]: (row[1], row[2])
                for row in db_session.execute(sa.text(
                    "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
                    "WHERE table_name = :t"), {"t": table})
            }

        timestamp = ("timestamp with time zone", "NO")
        assert columns("work_types") == {
            "id": ("bigint", "NO"), "title": ("text", "NO"), "price_basis": ("text", "NO"),
            "created_at": timestamp, "updated_at": timestamp,
        }
        assert columns("object_images") == {
            "id": ("bigint", "NO"), "title": ("text", "NO"),
            "cover_key": ("text", "NO"), "preview_key": ("text", "NO"),
            "width": ("integer", "NO"), "height": ("integer", "NO"),
            "cover_bytes": ("integer", "NO"), "preview_bytes": ("integer", "NO"),
            "source_sha256": ("text", "NO"), "uploaded_by": ("integer", "NO"),
            "created_at": timestamp, "updated_at": timestamp,
        }
        for table, column in (
            ("tenders", "work_type_id"), ("contracts", "work_type_id"), ("objects", "image_id"),
        ):
            assert columns(table)[column] == ("bigint", "YES")

    def test_constraint_and_index_names_exist(self, db_session):
        conn = db_session.connection()
        wt_constraints, wt_indexes = _names(conn, "work_types")
        assert {"ck_work_types_title_not_blank"} <= wt_constraints
        assert "uq_work_types_title_ci" in wt_indexes
        oi_constraints, _ = _names(conn, "object_images")
        assert {
            "ck_object_images_title_not_blank", "ck_object_images_dims",
            "uq_object_images_cover_key", "uq_object_images_preview_key",
            "uq_object_images_source_sha256", "fk_object_images_uploaded_by",
        } <= oi_constraints
        for table, fk, ix in (
            ("tenders", "fk_tenders_work_type", "ix_tenders_work_type_id"),
            ("contracts", "fk_contracts_work_type", "ix_contracts_work_type_id"),
            ("objects", "fk_objects_image", "ix_objects_image_id"),
        ):
            constraints, indexes = _names(conn, table)
            assert fk in constraints
            assert ix in indexes

    @pytest.mark.parametrize("title", ["", "  "])
    def test_blank_work_type_title_is_rejected(self, db_session, title):
        with rejected_by(db_session, "ck_work_types_title_not_blank"):
            db_session.add(WorkType(title=title))

    def test_work_type_title_is_unique_ignoring_case_and_edge_spaces(self, factories, db_session):
        factories.WorkTypeFactory.create(title="Фасады")
        with rejected_by(db_session, "uq_work_types_title_ci"):
            db_session.add(WorkType(title="  фасады "))

    @pytest.mark.parametrize("width,height", [(0, 900), (1600, 0), (-1, 900)])
    def test_image_dims_must_be_positive(self, factories, db_session, width, height):
        with rejected_by(db_session, "ck_object_images_dims"):
            factories.ObjectImageFactory.create(width=width, height=height)

    def test_image_title_must_not_be_blank(self, factories, db_session):
        with rejected_by(db_session, "ck_object_images_title_not_blank"):
            factories.ObjectImageFactory.create(title="  ")

    def test_image_keys_and_fingerprint_are_unique(self, factories, db_session):
        first = factories.ObjectImageFactory.create()
        for field, name in (
            ("cover_key", "uq_object_images_cover_key"),
            ("preview_key", "uq_object_images_preview_key"),
            ("source_sha256", "uq_object_images_source_sha256"),
        ):
            with rejected_by(db_session, name):
                factories.ObjectImageFactory.create(**{field: getattr(first, field)})

    def test_used_work_type_cannot_be_deleted_by_tender_or_contract(self, factories, db_session):
        used_by_tender = factories.WorkTypeFactory.create()
        used_by_contract = factories.WorkTypeFactory.create()
        factories.TenderFactory.create(work_type_id=used_by_tender.id)
        factories.ContractFactory.create(work_type_id=used_by_contract.id)
        for wt, name in (
            (used_by_tender, "fk_tenders_work_type"),
            (used_by_contract, "fk_contracts_work_type"),
        ):
            with pytest.raises(IntegrityError) as exc, db_session.begin_nested():
                db_session.execute(sa.delete(WorkType).where(WorkType.id == wt.id))
            assert exc.value.orig.diag.constraint_name == name

    def test_used_image_cannot_be_deleted(self, factories, db_session):
        image = factories.ObjectImageFactory.create()
        factories.ObjectFactory.create(image_id=image.id)
        with pytest.raises(IntegrityError) as exc, db_session.begin_nested():
            db_session.execute(sa.delete(ObjectImage).where(ObjectImage.id == image.id))
        assert exc.value.orig.diag.constraint_name == "fk_objects_image"

    def test_uploader_cannot_be_deleted(self, factories, db_session):
        image = factories.ObjectImageFactory.create()
        with pytest.raises(IntegrityError) as exc, db_session.begin_nested():
            db_session.execute(sa.text("DELETE FROM users WHERE id = :id"),
                               {"id": image.uploaded_by})
        assert exc.value.orig.diag.constraint_name == "fk_object_images_uploaded_by"


class TestParityWithMigration:
    def test_revision_chain(self):
        module = _migration_0032()
        assert (module.revision, module.down_revision) == ("0032", "0031")


_SEED_BEFORE_0032 = """
INSERT INTO users (id, email, password_hash, role) VALUES (901, 'scratch@example.com', 'x', 'admin');
INSERT INTO rate_classes (id, title) VALUES (901, 'scratch class');
INSERT INTO objects (id, title, address) VALUES (901, 'scratch object', 'addr');
INSERT INTO contractors (id, title, inn, address, accreditation)
    VALUES (901, 'scratch A', '7700000901', 'addr', 'yes'), (902, 'scratch B', '7700000902', 'addr', 'yes');
INSERT INTO tenders (id, object_id, title, tender_number, rate_class_id) VALUES
    (901, 901, 'Генподряд по корпусу 1', 'SCR-T-1', 901),
    (902, 901, 'Договор генерального подряда', 'SCR-T-2', 901),
    (903, 901, 'Фасады', 'SCR-T-3', 901),
    (904, 901, 'Генеральный подряд', 'SCR-T-4', 901),
    (905, 901, 'Генеральный субподряд', 'SCR-T-5', 901);
INSERT INTO tender_rounds (id, tender_id, stage_no) VALUES (901, 901, 1), (903, 903, 1);
INSERT INTO offer_packages (id, tender_id, contractor_id) VALUES (901, 901, 901), (903, 903, 902);
INSERT INTO offers (id, tender_id, round_id, package_id) VALUES (901, 901, 901, 901), (903, 903, 903, 903);
INSERT INTO estimates (id, offer_id, title) VALUES (902, 901, 'kp a'), (904, 903, 'kp c');
INSERT INTO tender_awards (id, tender_id, object_id, offer_id, package_id, contractor_id,
                           estimate_id, kp_inn, awarded_by) VALUES
    (901, 901, 901, 901, 901, 901, 902, '7700000901', 901),
    (903, 903, 901, 903, 903, 902, 904, '7700000902', 901);
INSERT INTO contracts (id, object_id, contractor_id, rate_class_id, contract_number, signed_date,
                       title, tender_award_id) VALUES
    (901, 901, 901, 901, 'SCR-1', '2026-01-01', 'Договор на корпус', 901),
    (902, 901, 901, 901, 'SCR-2', '2026-01-01', 'Генподряд, корпус 2', NULL),
    (903, 901, 901, 901, 'SCR-3', '2026-01-01', NULL, NULL),
    (904, 901, 902, 901, 'SCR-4', '2026-01-01', 'Генподряд по фасадам', 903),
    (905, 901, 901, 901, 'SCR-5', '2026-01-01', 'Отделка корпуса', NULL),
    (906, 901, 901, 901, 'SCR-6', '2026-01-01', 'Генеральный подряд, корпус 3', NULL);
"""

_KINDS = """
SELECT 'tender', t.id, w.title FROM tenders t LEFT JOIN work_types w ON w.id = t.work_type_id
UNION ALL
SELECT 'contract', c.id, w.title FROM contracts c LEFT JOIN work_types w ON w.id = c.work_type_id
"""

_EXISTS = (
    "SELECT to_regclass('public.work_types') IS NOT NULL, "
    "to_regclass('public.object_images') IS NOT NULL, "
    "(SELECT count(*) FROM information_schema.columns WHERE "
    " (table_name, column_name) IN (('tenders', 'work_type_id'), ('contracts', 'work_type_id'), "
    "  ('objects', 'image_id')))"
)


@pytest.mark.migration_roundtrip
class TestMigrationRoundtrip:
    def test_markup_of_tenders_and_contracts_and_seed(self):
        with _scratch_alembic("0032 markup") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0031")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    for statement in filter(None, (s.strip() for s in _SEED_BEFORE_0032.split(";\n"))):
                        conn.execute(sa.text(statement))
                command.upgrade(cfg, "0032")
                with engine.connect() as conn:
                    seeded = {r[0] for r in conn.execute(sa.text("SELECT title FROM work_types"))}
                    kinds = {(r[0], r[1]): r[2] for r in conn.execute(sa.text(_KINDS))}
                assert seeded == SEED_TITLES
                general = "Генеральный подряд"
                assert kinds == {
                    ("tender", 901): general,
                    ("tender", 902): general,
                    ("tender", 903): None,
                    ("tender", 904): general,   # «Генеральный подряд» — так названы тендеры стенда
                    ("tender", 905): None,      # «субподряд» не генподряд
                    ("contract", 901): general,   # привязан к первому тендеру
                    ("contract", 902): general,   # непривязанный, «Генподряд…»
                    ("contract", 903): None,      # непривязанный, без названия
                    ("contract", 904): None,      # привязан к «Фасады» (NULL), хоть название и «Генподряд…»
                    ("contract", 905): None,      # непривязанный, не подошёл
                    ("contract", 906): general,   # непривязанный, «Генеральный подряд…»
                }
            finally:
                engine.dispose()

    def test_downgrade_drops_tables_and_columns_and_roundtrips(self):
        with _scratch_alembic("0032 roundtrip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0031")
            engine = sa.create_engine(scratch_url)
            try:
                def state():
                    with engine.connect() as conn:
                        return tuple(conn.execute(sa.text(_EXISTS)).one())

                assert state() == (False, False, 0)
                command.upgrade(cfg, "0032")
                assert state() == (True, True, 3)
                command.downgrade(cfg, "0031")
                assert state() == (False, False, 0)
                command.upgrade(cfg, "0032")
                assert state() == (True, True, 3)
            finally:
                engine.dispose()
