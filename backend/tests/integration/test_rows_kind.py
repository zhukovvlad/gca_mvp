"""Способ объёма у вида раздела: `model` — по ответу модели, `rows` — сумма объёмов строк
(спека `2026-12-26-concrete-section-design.md` §1, §2, §5).

Все данные вымышленные; названия начальных видов и их семьи — из таблицы спеки.
"""
from __future__ import annotations

import io
import logging
from decimal import Decimal

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import Session

import models
from models import SectionKind, SectionVolumeRequest, WorkCategory
from services.section_kinds import (
    KindChanges,
    KindSpec,
    SectionKindError,
    kinds_view,
    load_kinds,
    preview_kind,
    seed_section_kinds,
    update_kind,
)
from services.section_volume_runner import enqueue_missing, missing_requests
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_migration_pins_on_parts import _load
from tests.integration.test_section_kinds_schema import (
    RC_FAMILY,
    _category_id,
    _kind,
    _kind_count,
    _link,
    _links,
    _merge,
    _scratch,
    _seed_family,
    _seed_world,
    _unit_id,
    _version,
    _work_type,
    _work_type_id,
)
from tests.integration.test_section_volume_queue import EARTH, S, World
from tests.integration.test_work_variants_schema import _family

pytestmark = pytest.mark.integration

GP = "Генеральный подряд"
UNDER = "Подземная часть. Конструктивные решения"
ABOVE = "Надземная часть. Конструктивные решения"
DESCRIPTION = (
    f"сумма объёмов строк „{RC_FAMILY}“, м³. Арматура и опалубка — внутри цены."
)


def _rows_kind(db, **overrides) -> SectionKind:
    values = dict(
        work_category_id=_category_id(db, "4.1"),
        work_type_id=_work_type(db, GP).id,
        volume_method="rows",
    )
    values.update(overrides)
    return _kind(db, **values)


def _snapshot(db) -> list[tuple]:
    db.flush()  # иначе `expire_all` выбросит незаписанную правку, и её не видно
    db.expire_all()
    return [
        tuple(row)
        for row in db.execute(
            sa.select(*SectionKind.__table__.columns).order_by(SectionKind.id)
        )
    ]


# ---------------------------------------------------------------------------
#  Миграция
# ---------------------------------------------------------------------------

_OLD_KIND = sa.text(
    "INSERT INTO section_kinds (work_category_id, work_type_id, title, unit_id, unit_label, "
    "description, divisor, check_mode, min_objects, sort_order, version) "
    "VALUES (:category, :type, :title, :unit, 'м³', 'Правка', :divisor, :mode, 3, 10, 7)"
)


def _old_kinds(db) -> None:
    """Два вида на схеме 0042, без ORM: столбца способа там ещё нет."""
    type_id = _work_type_id(db, "Нулевой цикл")
    for title, divisor, mode in (("А", "thickness", "sum"), ("Б", "none", "max")):
        db.execute(
            _OLD_KIND,
            dict(
                category=_category_id(db, "2.4"), type=type_id, title=title,
                unit=_unit_id(db, "M2"), divisor=divisor, mode=mode,
            ),
        )


def _raw_kinds(db) -> list[dict]:
    return [
        dict(row)
        for row in db.execute(sa.text("SELECT * FROM section_kinds ORDER BY id")).mappings()
    ]


@pytest.mark.migration_roundtrip
def test_upgrade_marks_old_kinds_as_model_and_matches_the_models():
    with _scratch("rows kind upgrade") as (command, cfg, engine):
        command.upgrade(cfg, "0042")
        with Session(engine) as db:
            _old_kinds(db)
            db.commit()
            before = _raw_kinds(db)
            db.commit()

            command.upgrade(cfg, "0043")

            after = _raw_kinds(db)
            db.commit()
        assert [row.pop("volume_method") for row in after] == ["model", "model"]
        assert after == before
        command.upgrade(cfg, "head")
        cfg.stdout = io.StringIO()
        command.check(cfg)


@pytest.mark.migration_roundtrip
def test_downgrade_refuses_while_a_rows_kind_exists():
    with _scratch("rows kind downgrade") as (command, cfg, engine):
        command.upgrade(cfg, "0042")
        with Session(engine) as db:
            _old_kinds(db)
            db.commit()
            command.upgrade(cfg, "0043")
            db.execute(
                sa.text(
                    "UPDATE section_kinds SET volume_method = 'rows', divisor = 'none', "
                    "check_mode = 'sum' WHERE title = 'А'"
                )
            )
            db.commit()

            with pytest.raises(Exception, match=r"rows.*: 1\b"):
                command.downgrade(cfg, "0042")
            assert db.execute(
                sa.text("SELECT version_num FROM alembic_version")
            ).scalar_one() == "0043"
            assert [row["volume_method"] for row in _raw_kinds(db)] == ["rows", "model"]

            db.execute(sa.text("DELETE FROM section_kinds WHERE volume_method = 'rows'"))
            db.commit()
            command.downgrade(cfg, "0042")

            assert "volume_method" not in _raw_kinds(db)[0]


@pytest.mark.parametrize(
    "name, constant",
    [
        ("ck_section_kinds_volume_method", "CK_SECTION_KIND_VOLUME_METHOD"),
        ("ck_section_kinds_rows_method", "CK_SECTION_KIND_ROWS_METHOD"),
    ],
)
def test_the_model_declares_the_migration_checks(name, constant):
    migration = _load("*0043-section_volume_method.py", "_migration_0043_test")
    declared = {
        c.name: str(c.sqltext)
        for c in models.Base.metadata.tables["section_kinds"].constraints
        if isinstance(c, sa.CheckConstraint)
    }
    assert declared[name] == getattr(models, constant) == getattr(migration, constant)


def test_the_model_declares_the_migration_partial_index():
    migration = _load("*0043-section_volume_method.py", "_migration_0043_index_test")
    (index,) = (
        i for i in SectionKind.__table__.indexes if i.name == "uq_section_kinds_rows_article"
    )
    assert index.unique
    assert [c.name for c in index.columns] == ["work_category_id", "work_type_id"]
    where = index.dialect_options["postgresql"]["where"]
    assert str(where) == migration.UQ_ROWS_ARTICLE_WHERE


# ---------------------------------------------------------------------------
#  Ограничения базы
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "overrides, constraint",
    [
        ({"volume_method": "sum"}, "ck_section_kinds_volume_method"),
        ({"divisor": "thickness"}, "ck_section_kinds_rows_method"),
        ({"check_mode": "max"}, "ck_section_kinds_rows_method"),
    ],
)
def test_database_rejects_an_impossible_method(db_session, overrides, constraint):
    with rejected_by(db_session, constraint):
        _rows_kind(db_session, **overrides)


def test_one_rows_kind_per_article_and_work_type(db_session):
    _rows_kind(db_session, title="Первый")
    _rows_kind(db_session, title="Другая статья", work_category_id=_category_id(db_session, "4.2"))
    _rows_kind(db_session, title="Другой вид работ", work_type_id=_work_type(db_session, "Фасады").id)
    _rows_kind(db_session, title="Модель 1", volume_method="model")
    _rows_kind(db_session, title="Модель 2", volume_method="model")
    with rejected_by(db_session, "uq_section_kinds_rows_article"):
        _rows_kind(db_session, title="Второй")


def test_kind_is_measured_by_model_unless_said_otherwise(db_session):
    kind = _kind(db_session)
    db_session.refresh(kind)
    assert kind.volume_method == "model"


# ---------------------------------------------------------------------------
#  Начальные виды
# ---------------------------------------------------------------------------


def test_seed_fills_the_two_general_contracting_kinds(db_session):
    families = _seed_world(db_session)
    report = seed_section_kinds(db_session)

    assert (len(report.created), report.skipped_existing) == (8, ())
    type_id = _work_type(db_session, GP).id
    kinds = load_kinds(db_session, type_id)
    assert [k.title for k in kinds] == [UNDER, ABOVE]
    for kind, code in zip(kinds, ("4.1", "4.2"), strict=True):
        assert kind.work_category_id == _category_id(db_session, code)
        assert (kind.unit_code, kind.unit_label) == ("M3", "м³ бетона")
        assert (kind.volume_method, kind.replaces_lines) == ("rows", False)
        assert (kind.divisor, kind.check_mode, kind.min_objects) == ("none", "sum", 2)
        assert kind.description == DESCRIPTION
        assert kind.check_families == frozenset({families[RC_FAMILY].id})
        assert kind.excluded_families == frozenset()
    zero = load_kinds(db_session, _work_type(db_session, "Нулевой цикл").id)
    assert {(k.volume_method, k.replaces_lines, k.min_objects) for k in zero} == {("model", True, 1)}


def test_seed_adds_two_kinds_to_the_base_with_six(db_session):
    _seed_world(db_session)
    seed_section_kinds(db_session)
    db_session.execute(sa.delete(SectionKind).where(SectionKind.volume_method == "rows"))
    db_session.execute(
        sa.update(SectionKind)
        .where(SectionKind.title == "Форшахта")
        .values(description="Правка человека", version=5)
    )
    before = _snapshot(db_session)

    report = seed_section_kinds(db_session)

    assert report.created == (UNDER, ABOVE)
    assert len(report.skipped_existing) == 6
    assert _snapshot(db_session)[:6] == before
    again = seed_section_kinds(db_session)
    assert (again.created, len(again.skipped_existing)) == ((), 8)
    assert _kind_count(db_session) == 8


def test_seed_takes_the_cubic_family_when_a_set_family_has_the_same_name(db_session):
    families = _seed_world(db_session)
    _seed_family(db_session, RC_FAMILY, "SET")

    seed_section_kinds(db_session)

    kinds = load_kinds(db_session, _work_type(db_session, GP).id)
    assert [k.check_families for k in kinds] == [frozenset({families[RC_FAMILY].id})] * 2


def _spoil(db, case: str) -> str:
    """Портит одно из нужного начальным видам; возвращает, что должен назвать отказ."""
    if case in ("family", "set_only"):
        return f"«{RC_FAMILY}»"
    if case == "work_type":
        _work_type(db, GP).title = "Другой вид"
        db.flush()
        return f"«{GP}»"
    db.execute(sa.update(WorkCategory).where(WorkCategory.code == "4.2").values(code="99.2"))
    return "4.2"


@pytest.mark.parametrize("case", ["family", "set_only", "work_type", "article"])
def test_seed_without_something_of_the_new_kinds_writes_nothing(db_session, case):
    _seed_world(db_session, skip=RC_FAMILY if case in ("family", "set_only") else None)
    if case == "set_only":
        _seed_family(db_session, RC_FAMILY, "SET")
    named = _spoil(db_session, case)

    with pytest.raises(SectionKindError) as refusal:
        seed_section_kinds(db_session)

    assert refusal.value.code == "section_seed_unresolved"
    assert named in str(refusal.value)
    assert _kind_count(db_session) == 0


@pytest.mark.parametrize("title", [UNDER, "Свой вид"])
def test_seed_refuses_an_article_measured_the_other_way(db_session, title):
    _seed_world(db_session)
    _rows_kind(db_session, title=title, volume_method="model")

    with pytest.raises(SectionKindError) as refusal:
        seed_section_kinds(db_session)

    assert refusal.value.code == "section_seed_unresolved"
    assert "4.1" in str(refusal.value)
    assert _kind_count(db_session) == 1


def test_seed_refuses_a_second_rows_kind_of_an_article(db_session):
    _seed_world(db_session)
    _rows_kind(db_session, title="Свой вид")

    with pytest.raises(SectionKindError) as refusal:
        seed_section_kinds(db_session)

    assert refusal.value.code == "section_seed_unresolved"
    assert "4.1" in str(refusal.value)
    assert _kind_count(db_session) == 1


# ---------------------------------------------------------------------------
#  Правка вида
# ---------------------------------------------------------------------------


def _rows_world(db) -> tuple[SectionKind, object, object]:
    """Вид `rows` с семьёй и вторая семья в м³."""
    first, second = (
        _family(db, status="active", definition=d, unit_id=_unit_id(db, "M3")) for d in "аб"
    )
    kind = _rows_kind(db)
    _link(db, kind, first)
    return kind, first, second


def _update(db, factories, kind, **changes) -> KindSpec:
    return update_kind(
        db, kind.id, KindChanges(**changes), version=kind.version,
        actor_id=factories.UserFactory.create().id,
    )


def test_rows_kind_takes_a_description_and_cubic_families(db_session, factories):
    kind, first, second = _rows_world(db_session)

    _update(
        db_session, factories, kind, description="Новое описание",
        unit_id=_unit_id(db_session, "M3"),
        check_families=frozenset({first.id, second.id}), excluded_families=frozenset(),
    )

    db_session.expire_all()
    assert (kind.description, kind.version, kind.volume_method) == ("Новое описание", 2, "rows")
    assert _links(db_session, kind) == sorted([(first.id, "check"), (second.id, "check")])


@pytest.mark.parametrize("field", ["excluded_families", "unit_id", "unit_label"])
def test_rows_kind_refuses_excluded_families_and_another_unit(db_session, factories, field):
    kind, _, second = _rows_world(db_session)
    value = {
        "excluded_families": frozenset({second.id}),
        "unit_id": _unit_id(db_session, "M2"),
        "unit_label": "м³ другой подписи",
    }[field]
    before = (_snapshot(db_session), _links(db_session, kind))
    changes = KindChanges(description="Новое описание", **{field: value})

    with pytest.raises(SectionKindError) as previewed:
        preview_kind(db_session, kind.id, changes, settings=S)
    with pytest.raises(SectionKindError) as refusal:
        _update(db_session, factories, kind, description="Новое описание", **{field: value})

    assert (refusal.value.code, refusal.value.status) == ("rows_kind_field", 422)
    assert previewed.value.code == "rows_kind_field"
    assert (_snapshot(db_session), _links(db_session, kind)) == before


def test_rows_kind_refuses_a_family_of_another_unit_as_before(db_session, factories):
    kind, first, _ = _rows_world(db_session)
    other = _family(db_session, status="active", definition="в", unit_id=_unit_id(db_session, "TON"))

    with pytest.raises(SectionKindError) as refusal:
        _update(db_session, factories, kind, check_families=frozenset({other.id}))

    assert refusal.value.code == "family_unit_mismatch"
    assert _links(db_session, kind) == [(first.id, "check")]


def test_model_kind_still_takes_excluded_families_and_another_unit(db_session, factories):
    kind = _kind(db_session)
    family = _family(db_session, status="active", definition="а", unit_id=_unit_id(db_session, "M3"))

    _update(
        db_session, factories, kind, unit_id=_unit_id(db_session, "M2"),
        excluded_families=frozenset({family.id}),
    )

    db_session.expire_all()
    assert kind.unit_id == _unit_id(db_session, "M2")
    assert _links(db_session, kind) == [(family.id, "excluded")]


def test_view_names_the_method_only_for_a_rows_kind(db_session):
    rows, model = _rows_kind(db_session), _kind(db_session)

    (of_rows,), (of_model,) = kinds_view(db_session, rows.id), kinds_view(db_session, model.id)

    assert of_rows["volume_method"] == "rows"
    assert set(of_model) == {
        "id", "work_category_id", "code", "article_title", "work_type_id", "work_type_title",
        "title", "unit_id", "unit_code", "unit_label", "description", "divisor", "check_mode",
        "min_objects", "sort_order", "version", "check_families", "excluded_families",
    }
    assert set(of_rows) == set(of_model) | {"volume_method"}


def test_merge_moves_the_family_of_a_rows_kind(db_session, factories):
    kind, source, target = _rows_world(db_session)

    _merge(db_session, factories, source, target)

    assert _links(db_session, kind) == [(target.id, "check")]
    assert _version(db_session, kind) == 2


# ---------------------------------------------------------------------------
#  Очередь модели
# ---------------------------------------------------------------------------


@pytest.fixture
def world(committing_db, committing_factories):
    return World(committing_db, committing_factories)


def _rows_of(world, code="4.1", title=UNDER) -> SectionKind:
    kind = world.add_kind(code, title, volume_method="rows")
    world.db.commit()
    return kind


def _hashes(world) -> set[str]:
    return {request.request_hash for request in missing_requests(world.db, settings=S)}


def _request_count(db) -> int:
    return db.execute(sa.select(sa.func.count()).select_from(SectionVolumeRequest)).scalar_one()


def test_rows_kind_with_lines_asks_the_model_nothing(committing_db, committing_factories):
    world = World(committing_db, committing_factories, with_kind=False)
    kind = _rows_of(world)
    world.kp([("4.1", ["Устройство плиты"])])
    world.contract_estimate([("4.1", ["Устройство стен"])])

    preview = preview_kind(world.db, kind.id, KindChanges(description="Другое"), settings=S)

    assert missing_requests(world.db, settings=S) == []
    assert enqueue_missing(world.db, settings=S) == 0
    assert (preview.requests, preview.reserve_usd) == (0, Decimal(0))
    assert _request_count(world.db) == 0


def test_rows_kind_does_not_change_the_requests_of_model_kinds(world):
    world.kp([("2.6", ["Разработка грунта"]), ("4.1", ["Устройство плиты"])])
    world.contract_estimate([("4.1", ["Устройство стен"])])
    before = _hashes(world)

    kind = _rows_of(world)

    assert len(before) == 1
    assert _hashes(world) == before
    # у вида `rows` запросов нет и тогда, когда у других видов они ждут постановки
    preview = preview_kind(world.db, kind.id, KindChanges(description="Другое"), settings=S)
    assert (preview.requests, preview.reserve_usd) == (0, Decimal(0))
    assert enqueue_missing(world.db, settings=S) == 1


def test_lines_of_a_nested_rows_article_do_not_reach_the_model(world):
    world.add_kind("4", "Конструкции")
    _rows_of(world)
    world.kp([("4", ["Монтаж ферм"])])
    alone = _hashes(world)

    world.kp([("4", ["Монтаж ферм"]), ("4.1", ["Устройство плиты"])])

    assert len(alone) == 1
    assert _hashes(world) == alone


def test_article_with_both_methods_belongs_to_the_rows_kind(world, caplog):
    other = world.add_kind("2.3", "Распорная система")
    world.db.commit()
    world.kp([("2.3", ["Монтаж пояса"]), ("2.6", ["Разработка грунта"])])
    by_article = {r.work_category_id: r.request_hash for r in missing_requests(world.db, settings=S)}
    rows = _rows_of(world, "2.6", "Сумма строк")

    with caplog.at_level(logging.ERROR, logger="services.section_kinds"):
        loaded = load_kinds(world.db, world.work_type.id)

    assert {(k.id, k.volume_method) for k in loaded} == {(other.id, "model"), (rows.id, "rows")}
    # в общем прогоне сюда попадают и записи других журналов
    (record,) = (r for r in caplog.records if r.name == "services.section_kinds")
    assert record.levelno == logging.ERROR
    assert EARTH in record.getMessage()
    assert _hashes(world) == {by_article[_category_id(world.db, "2.3")]}

    assert {v["id"] for v in kinds_view(world.db)} == {world.kind.id, other.id, rows.id}
    for kind in (world.kind, rows):
        update_kind(
            world.db, kind.id, KindChanges(description="Правка"), version=1,
            actor_id=world.user.id,
        )
        assert kinds_view(world.db, kind.id)[0]["description"] == "Правка"
