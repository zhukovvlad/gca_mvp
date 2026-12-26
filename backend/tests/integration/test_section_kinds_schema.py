"""Виды разделов главного объёма статьи: схема 0041, начальные виды и правила
семей (спека `2026-12-23-article-main-volume-design.md` §1).

Все данные вымышленные; названия начальных видов и их семей — из таблицы спеки.
"""
from __future__ import annotations

import datetime as dt
import io
from contextlib import contextmanager
from decimal import Decimal

import pytest
import sqlalchemy as sa
from click.testing import CliRunner
from sqlalchemy.orm import Session

import cli
import models
from models import (
    CatalogContext,
    SectionConfirmation,
    SectionKind,
    SectionKindFamily,
    SectionVolumeAttempt,
    SectionVolumeRequest,
    WorkCategory,
    WorkFamily,
    WorkType,
)
from routers.semantic import _status_for_code
from services.section_kinds import SectionKindError, load_kinds, seed_section_kinds
from services.work_families import WorkFamilyError, archive_family, merge_families
from tests.integration.test_catalog_discovery_schema import rejected_by
from tests.integration.test_migration_pins_on_parts import _load
from tests.integration.test_work_variants_schema import _family, _scratch_alembic, _uid
from tests.integration.test_work_variants_schema_life import _active_world

pytestmark = pytest.mark.integration

NEW_TABLES = (
    "section_kinds",
    "section_kind_families",
    "section_volume_requests",
    "section_volume_attempts",
    "section_confirmations",
)

#: Таблица спеки §1: статья, название, единица, подпись, делитель, сверка,
#: семья сверки (имя, единица), вынесенные семьи.
SEED_TABLE = (
    ("2.3", "Распорная система", "TON", "т", "none", "sum",
     ("Монтаж распорной системы котлована", "TON"), ()),
    ("2.4", "Стена в грунте", "M2", "м² стены", "thickness", "sum",
     ("Бетонирование стены в грунте", "M3"),
     (
         ("Струйная цементация грунта (Jet)", "M"),
         ("Устройство грунтовых анкеров", "PCS"),
         ("Испытания грунтовых анкеров", "PCS"),
         ("Демонтаж грунтовых анкеров", "PCS"),
     )),
    ("2.4", "Буросекущиеся сваи", "M3", "м³ бетона", "none", "sum",
     ("Бетонирование буронабивных свай", "M3"), ()),
    ("2.4", "Форшахта", "M3", "м³", "none", "sum", ("Устройство форшахты", "M3"), ()),
    ("2.5", "Водопонижение", "MON", "месяц", "none", "max",
     ("Эксплуатация строительного водопонижения", "MON"), ()),
    ("2.6", "Земляные работы", "M3", "м³ вывоза", "none", "sum",
     ("Вывоз и утилизация грунта", "M3"), ()),
)

#: Начальные виды генподряда и их общая семья.
ROWS_TITLES = (
    "Подземная часть. Конструктивные решения",
    "Надземная часть. Конструктивные решения",
)
RC_FAMILY = "Устройство жб конструкций"

#: Описания дословно из замера.
DESCRIPTIONS = {
    "Распорная система": (
        "масса смонтированных конструкций распорной системы котлована (пояса, распорки, опоры, "
        "узлы, связи). Демонтаж той же массы не складывать с монтажом. Бурение и бетон не считать."
    ),
    "Стена в грунте": (
        "площадь стены: объём бетона стены, делённый на её толщину. Толщина — в названии раздела "
        "или строки. Траншея и бетон — один объём, не складывать. Участки разной толщины — "
        "отдельные группы. Холостую часть траншеи, засыпку, демонтаж, Jet и анкеры не считать."
    ),
    "Буросекущиеся сваи": (
        "объём бетона свай. Армированные и неармированные сваи складываются. Бурение и бетон — "
        "один объём, не складывать. Армирование не считать."
    ),
    "Форшахта": (
        "объём бетона форшахты. Разные участки складываются. Траншею, вывоз, засыпку и демонтаж "
        "не считать."
    ),
    "Водопонижение": "число месяцев эксплуатации. Одновременно работающие системы не складывать.",
    "Земляные работы": (
        "объём вывоза и утилизации грунта котлована. Разработка и вывоз — один грунт, не "
        "складывать. Ручную доработку и обратную засыпку не считать. Демонтаж подземной части и "
        "утилизация строительных отходов в этот вид не входят."
    ),
}


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------


def _unit_id(db, code: str) -> int:
    return db.execute(
        sa.text("SELECT id FROM units_of_measure WHERE code = :c"), {"c": code}
    ).scalar_one()


def _category_id(db, code: str) -> int:
    return db.execute(sa.select(WorkCategory.id).where(WorkCategory.code == code)).scalar_one()


def _work_type(db, title: str) -> WorkType:
    found = db.execute(sa.select(WorkType).where(WorkType.title == title)).scalar_one_or_none()
    if found is None:
        found = WorkType(title=title)
        db.add(found)
        db.flush()
    return found


def _work_type_id(db, title: str) -> int:
    """Вид работ без ORM: на схемах прошлых ревизий в `work_types` есть не все колонки модели."""
    found = db.execute(
        sa.text("SELECT id FROM work_types WHERE title = :t"), {"t": title}
    ).scalar_one_or_none()
    if found is None:
        found = db.execute(
            sa.text("INSERT INTO work_types (title) VALUES (:t) RETURNING id"), {"t": title}
        ).scalar_one()
    return found


def _seed_family(db, title: str, unit_code: str, *, status="active") -> WorkFamily:
    return _family(
        db, title=title, unit_id=_unit_id(db, unit_code), status=status, definition="Определение"
    )


def _seed_world(db, *, skip: str | None = None) -> dict[str, WorkFamily]:
    """Виды работ начальных видов и все их семьи (кроме `skip`)."""
    _work_type_id(db, "Нулевой цикл")
    _work_type_id(db, "Генеральный подряд")
    families = {}
    if skip != RC_FAMILY:
        families[RC_FAMILY] = _seed_family(db, RC_FAMILY, "M3")
    for *_, check, excluded in SEED_TABLE:
        for title, unit_code in (check, *excluded):
            if title != skip:
                families[title] = _seed_family(db, title, unit_code)
    return families


def _kind(db, **overrides) -> SectionKind:
    values = dict(
        work_category_id=_category_id(db, "2.4"),
        work_type_id=_work_type(db, "Нулевой цикл").id,
        title=f"Вид {_uid()}",
        unit_id=_unit_id(db, "M3"),
        unit_label="м³",
        description="Описание",
        divisor="none",
        check_mode="sum",
        min_objects=1,
        sort_order=10,
    )
    values.update(overrides)
    kind = SectionKind(**values)
    db.add(kind)
    db.flush()
    return kind


def _link(db, kind, family, role="check") -> None:
    db.add(SectionKindFamily(kind_id=kind.id, family_id=family.id, role=role))
    db.flush()


def _links(db, kind) -> list[tuple[int, str]]:
    return sorted(
        tuple(row)
        for row in db.execute(
            sa.select(SectionKindFamily.family_id, SectionKindFamily.role).where(
                SectionKindFamily.kind_id == kind.id
            )
        ).all()
    )


def _version(db, kind) -> int:
    return db.execute(
        sa.select(SectionKind.version).where(SectionKind.id == kind.id)
    ).scalar_one()


def _kind_count(db) -> int:
    return db.execute(sa.select(sa.func.count()).select_from(SectionKind)).scalar_one()


def _request(db, **overrides) -> SectionVolumeRequest:
    values = dict(
        request_hash=f"hash-{_uid()}",
        work_category_id=_category_id(db, "2.4"),
        body={"rows": []},
        status="pending",
    )
    values.update(overrides)
    request = SectionVolumeRequest(**values)
    db.add(request)
    db.flush()
    return request


def _confirmation(db, factories, **overrides) -> SectionConfirmation:
    values = dict(
        subject="volume",
        volume=Decimal("12.5"),
        volume_source="model",
        fingerprint="f",
        coverage={},
    )
    values.update(overrides)
    if "estimate_id" not in values:
        values["estimate_id"] = factories.EstimateFactory.create().id
    if "kind_id" not in values:
        values["kind_id"] = _kind(db).id
    if "confirmed_by" not in values:
        values["confirmed_by"] = factories.UserFactory.create().id
    confirmation = SectionConfirmation(**values)
    db.add(confirmation)
    db.flush()
    return confirmation


# ---------------------------------------------------------------------------
#  Миграция
# ---------------------------------------------------------------------------


def _revision(engine) -> str:
    with engine.connect() as conn:
        return conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()


def _tables(engine) -> set[str]:
    return set(sa.inspect(engine).get_table_names())


@contextmanager
def _scratch(label: str):
    with _scratch_alembic(label) as (command, cfg, url):
        engine = sa.create_engine(url)
        try:
            yield command, cfg, engine
        finally:
            engine.dispose()


@pytest.mark.migration_roundtrip
def test_empty_database_goes_up_down_up():
    with _scratch("section kinds empty") as (command, cfg, engine):
        command.upgrade(cfg, "0040")
        assert not set(NEW_TABLES) & _tables(engine)
        command.upgrade(cfg, "0041")
        assert set(NEW_TABLES) <= _tables(engine)
        command.downgrade(cfg, "0040")
        assert _revision(engine) == "0040"
        assert not set(NEW_TABLES) & _tables(engine)
        command.upgrade(cfg, "0041")
        assert _revision(engine) == "0041"


@pytest.mark.migration_roundtrip
def test_populated_database_goes_up_down_up_and_matches_the_models():
    from tests import factories as f

    with _scratch("section kinds populated") as (command, cfg, engine):
        command.upgrade(cfg, "0040")
        with Session(engine) as db:
            f._register_session(db)
            try:
                estimate_id = f.EstimateFactory.create().id
                _seed_world(db)
                db.commit()
                # команда заведения пишет все столбцы модели: ей нужна голова схемы
                command.upgrade(cfg, "head")

                seed_section_kinds(db)
                request = _request(db)
                db.add(SectionVolumeAttempt(request_id=request.id, reserve_usd=Decimal("0.5")))
                kind_id = load_kinds(db, _work_type_id(db, "Нулевой цикл"))[0].id
                _confirmation(db, f, estimate_id=estimate_id, kind_id=kind_id)
                db.commit()

                families_before = db.execute(sa.select(sa.func.count(WorkFamily.id))).scalar_one()
                # вид `rows` не даёт откатить столбец способа
                db.execute(sa.text("DELETE FROM section_kinds WHERE volume_method = 'rows'"))
                db.commit()
                command.downgrade(cfg, "0040")
                assert _revision(engine) == "0040"
                assert not set(NEW_TABLES) & _tables(engine)
                assert db.execute(
                    sa.select(sa.func.count(WorkFamily.id))
                ).scalar_one() == families_before
                assert db.get(models.Estimate, estimate_id) is not None
                db.commit()

                command.upgrade(cfg, "head")
                assert set(NEW_TABLES) <= _tables(engine)
                # расхождение метаданных моделей и схемы — исключение из check
                # stdout alembic запоминает при импорте, а pytest его к этому времени закрывает
                cfg.stdout = io.StringIO()
                command.check(cfg)
            finally:
                f._register_session(None)


@pytest.mark.parametrize(
    "table, name, constant",
    [
        ("section_kinds", "ck_section_kinds_min_objects", "CK_SECTION_KIND_MIN_OBJECTS"),
        ("section_kinds", "ck_section_kinds_divisor", "CK_SECTION_KIND_DIVISOR"),
        ("section_kinds", "ck_section_kinds_check_mode", "CK_SECTION_KIND_CHECK_MODE"),
        ("section_kind_families", "ck_section_kind_families_role", "CK_SECTION_FAMILY_ROLE"),
        ("section_volume_requests", "ck_section_volume_requests_status", "CK_SECTION_REQUEST_STATUS"),
        ("section_volume_requests", "ck_section_volume_requests_answer", "CK_SECTION_REQUEST_ANSWER"),
        ("section_confirmations", "ck_section_confirmations_subject", "CK_SECTION_CONFIRM_SUBJECT"),
        ("section_confirmations", "ck_section_confirmations_source", "CK_SECTION_CONFIRM_SOURCE"),
        ("section_confirmations", "ck_section_confirmations_place", "CK_SECTION_CONFIRM_PLACE"),
        ("section_confirmations", "ck_section_confirmations_volume", "CK_SECTION_CONFIRM_VOLUME"),
        ("section_confirmations", "ck_section_confirmations_price", "CK_SECTION_CONFIRM_PRICE"),
    ],
)
def test_the_model_declares_the_migration_checks(table, name, constant):
    """`alembic check` выражения CHECK не сравнивает."""
    migration = _load("*0041-section_kinds.py", "_migration_0041_test")
    declared = {
        c.name: str(c.sqltext)
        for c in models.Base.metadata.tables[table].constraints
        if isinstance(c, sa.CheckConstraint)
    }
    assert declared[name] == getattr(models, constant) == getattr(migration, constant)


# ---------------------------------------------------------------------------
#  Ограничения базы
# ---------------------------------------------------------------------------


def test_min_objects_below_one_is_rejected(db_session):
    _kind(db_session, min_objects=1)
    with rejected_by(db_session, "ck_section_kinds_min_objects"):
        _kind(db_session, min_objects=0)


@pytest.mark.parametrize(
    "field, value, constraint",
    [
        ("divisor", "width", "ck_section_kinds_divisor"),
        ("check_mode", "min", "ck_section_kinds_check_mode"),
    ],
)
def test_unknown_kind_mode_is_rejected(db_session, field, value, constraint):
    with rejected_by(db_session, constraint):
        _kind(db_session, **{field: value})


def test_second_kind_with_the_same_triple_is_rejected(db_session):
    first = _kind(db_session, title="Стена")
    _kind(db_session, title="Стена", work_category_id=_category_id(db_session, "2.3"))
    _kind(db_session, title="Стена", work_type_id=_work_type(db_session, "Фасады").id)
    assert first.version == 1
    with rejected_by(db_session, "uq_section_kinds_category_type_title"):
        _kind(db_session, title="Стена")


def test_family_cannot_take_two_roles_of_one_kind(db_session):
    kind, family = _kind(db_session), _family(db_session)
    _link(db_session, kind, family, "check")
    _link(db_session, _kind(db_session), family, "excluded")  # в другом виде — можно
    db_session.expire_all()
    with rejected_by(db_session, "pk_section_kind_families"):
        db_session.execute(
            sa.text(
                "INSERT INTO section_kind_families (kind_id, family_id, role) "
                "VALUES (:k, :f, 'excluded')"
            ),
            {"k": kind.id, "f": family.id},
        )


def test_unknown_family_role_is_rejected(db_session):
    kind, family = _kind(db_session), _family(db_session)
    with rejected_by(db_session, "ck_section_kind_families_role"):
        _link(db_session, kind, family, "other")


@pytest.mark.parametrize("status", ["pending", "running", "failed", "privacy_hold"])
def test_answer_is_allowed_only_when_done(db_session, status):
    _request(db_session, status=status)
    with rejected_by(db_session, "ck_section_volume_requests_answer"):
        _request(db_session, status=status, answer={"groups": []})


def test_done_requires_an_answer(db_session):
    _request(db_session, status="done", answer={"groups": []})
    with rejected_by(db_session, "ck_section_volume_requests_answer"):
        _request(db_session, status="done", answer=None)


def test_unknown_request_status_is_rejected(db_session):
    with rejected_by(db_session, "ck_section_volume_requests_status"):
        _request(db_session, status="cancelled")


def test_second_request_with_the_same_hash_is_rejected(db_session):
    _request(db_session, request_hash="one")
    with rejected_by(db_session, "uq_section_volume_requests_hash"):
        _request(db_session, request_hash="one")


def test_second_confirmation_of_one_subject_is_rejected(db_session, factories):
    first = _confirmation(db_session, factories)
    same = dict(estimate_id=first.estimate_id, kind_id=first.kind_id)
    _confirmation(
        db_session, factories, **same, subject="price", price_place="inside",
        volume=None, volume_source=None,
    )
    with rejected_by(db_session, "uq_section_confirmations_subject"):
        _confirmation(db_session, factories, **same)


@pytest.mark.parametrize(
    "overrides, constraint",
    [
        ({"volume": None}, "ck_section_confirmations_volume"),
        ({"volume_source": None}, "ck_section_confirmations_volume"),
        (
            {"subject": "price", "volume": None, "volume_source": None},
            "ck_section_confirmations_price",
        ),
        ({"subject": "total"}, "ck_section_confirmations_subject"),
        ({"volume_source": "guess"}, "ck_section_confirmations_source"),
        ({"price_place": "nowhere"}, "ck_section_confirmations_place"),
    ],
)
def test_incomplete_or_unknown_confirmation_is_rejected(db_session, factories, overrides, constraint):
    with rejected_by(db_session, constraint):
        _confirmation(db_session, factories, **overrides)


def test_deleting_the_estimate_deletes_its_confirmations(db_session, factories):
    first = _confirmation(db_session, factories)
    other = _confirmation(db_session, factories)
    ids = (first.id, other.id)
    db_session.execute(
        sa.text("DELETE FROM estimates WHERE id = :i"), {"i": first.estimate_id}
    )
    assert db_session.execute(
        sa.select(SectionConfirmation.id).where(SectionConfirmation.id.in_(ids))
    ).scalars().all() == [other.id]


# ---------------------------------------------------------------------------
#  Начальные виды
# ---------------------------------------------------------------------------


def test_seed_creates_the_initial_kinds_of_the_spec(db_session):
    families = _seed_world(db_session)
    report = seed_section_kinds(db_session)

    titles = tuple(row[1] for row in SEED_TABLE)
    assert report.created == titles + ROWS_TITLES
    assert report.skipped_existing == ()
    type_id = _work_type(db_session, "Нулевой цикл").id
    kinds = load_kinds(db_session, type_id)
    assert [k.title for k in kinds] == list(titles)
    for kind, row in zip(kinds, SEED_TABLE, strict=True):
        category, title, unit, label, divisor, mode, check, excluded = row
        assert kind.work_category_id == _category_id(db_session, category), title
        assert kind.work_type_id == type_id
        assert (kind.unit_code, kind.unit_label) == (unit, label), title
        assert (kind.divisor, kind.check_mode, kind.min_objects) == (divisor, mode, 1), title
        assert kind.version == 1
        assert kind.description == DESCRIPTIONS[title]
        assert kind.check_families == frozenset({families[check[0]].id}), title
        assert kind.excluded_families == frozenset(families[t].id for t, _ in excluded), title
    assert sum(len(k.check_families) for k in kinds) == 6
    assert [len(k.excluded_families) for k in kinds] == [0, 4, 0, 0, 0, 0]


def test_second_seed_run_changes_nothing(db_session):
    _seed_world(db_session)
    seed_section_kinds(db_session)
    db_session.execute(
        sa.update(SectionKind)
        .where(SectionKind.title == "Форшахта")
        .values(description="Правка человека")
    )
    report = seed_section_kinds(db_session)

    assert report.created == ()
    assert len(report.skipped_existing) == 8
    assert _kind_count(db_session) == 8
    assert db_session.execute(
        sa.select(SectionKind.description).where(SectionKind.title == "Форшахта")
    ).scalar_one() == "Правка человека"


def test_second_seed_run_does_not_need_the_families_of_existing_kinds(db_session):
    families = _seed_world(db_session)
    seed_section_kinds(db_session)
    families["Устройство форшахты"].title = "Переименованная семья"
    db_session.flush()

    assert len(seed_section_kinds(db_session).skipped_existing) == 8


@pytest.mark.parametrize("case", ["absent", "other_unit", "archived", "draft", "two"])
def test_unresolved_family_is_named_and_nothing_is_created(db_session, case):
    # семья последнего вида: проверки всех видов идут до первой записи
    name = "Вывоз и утилизация грунта"
    _seed_world(db_session, skip=name)
    if case == "other_unit":
        _seed_family(db_session, name, "TON")
    elif case in ("archived", "draft"):
        _seed_family(db_session, name, "M3", status=case)
    elif case == "two":
        _seed_family(db_session, name, "M3")
        _seed_family(db_session, name, "M3", status="draft")

    with pytest.raises(SectionKindError) as refusal:
        seed_section_kinds(db_session)

    assert refusal.value.code == "section_seed_unresolved"
    assert f"«{name}»" in str(refusal.value)
    assert ("две" in str(refusal.value) or "несколько" in str(refusal.value)) == (case == "two")
    assert _kind_count(db_session) == 0


def test_missing_work_type_is_named_and_nothing_is_created(db_session):
    _seed_world(db_session)
    _work_type(db_session, "Нулевой цикл").title = "Другой вид"
    db_session.flush()

    with pytest.raises(SectionKindError, match="«Нулевой цикл»"):
        seed_section_kinds(db_session)
    assert _kind_count(db_session) == 0


def test_load_kinds_without_work_type_or_for_general_contracting_is_empty(db_session):
    _seed_world(db_session)
    seed_section_kinds(db_session)

    assert load_kinds(db_session, None) == []
    assert load_kinds(db_session, _work_type(db_session, "Генподряд").id) == []


# ---------------------------------------------------------------------------
#  Команда
# ---------------------------------------------------------------------------


def test_command_persists_the_kinds(committing_session_factory, monkeypatch):
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setattr(cli, "SessionLocal", committing_session_factory)
    with committing_session_factory() as db:
        _seed_world(db)
        db.commit()

    first = CliRunner().invoke(cli.cli, ["seed-section-kinds"])
    second = CliRunner().invoke(cli.cli, ["seed-section-kinds"])

    assert first.exit_code == 0, f"{first.output}\n{first.exception!r}"
    assert "создано=8" in first.output and "пропущено (уже существуют)=0" in first.output
    assert "создано=0" in second.output and "пропущено (уже существуют)=8" in second.output
    with committing_session_factory() as db:
        assert _kind_count(db) == 8


def test_command_names_the_missing_family_and_fails(committing_session_factory, monkeypatch):
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setattr(cli, "SessionLocal", committing_session_factory)
    with committing_session_factory() as db:
        _seed_world(db, skip="Устройство форшахты")
        db.commit()

    result = CliRunner().invoke(cli.cli, ["seed-section-kinds"])

    assert result.exit_code != 0
    assert "Устройство форшахты" in result.output
    with committing_session_factory() as db:
        assert _kind_count(db) == 0


def test_command_checks_the_mutation_guard_first(monkeypatch):
    monkeypatch.setenv("APP_ENV", "dev")
    calls = []

    def _refuse(*_args):
        raise RuntimeError("guard")

    monkeypatch.setattr(cli, "ensure_mutation_allowed", _refuse)
    monkeypatch.setattr(cli, "SessionLocal", lambda: calls.append(1))

    result = CliRunner().invoke(cli.cli, ["seed-section-kinds"])

    assert str(result.exception) == "guard"
    assert calls == []


# ---------------------------------------------------------------------------
#  Слияние и архивация семей
# ---------------------------------------------------------------------------


def _active_pair(db) -> tuple[WorkFamily, WorkFamily]:
    return (
        _family(db, status="active", definition="а"),
        _family(db, status="active", definition="б"),
    )


def _merge(db, factories, source, target):
    return merge_families(
        db, source_family_id=source.id, target_family_id=target.id,
        actor_id=factories.UserFactory.create().id,
    )


def test_merge_moves_kind_links_to_the_target_and_bumps_only_their_kinds(db_session, factories):
    source, target = _active_pair(db_session)
    bystander = _family(db_session, status="active", definition="в")
    moved, deduped, with_target, unrelated = (_kind(db_session) for _ in range(4))
    _link(db_session, moved, source, "excluded")
    _link(db_session, moved, bystander, "check")
    _link(db_session, deduped, source, "check")
    _link(db_session, deduped, target, "check")
    _link(db_session, with_target, target, "check")
    _link(db_session, unrelated, bystander, "check")

    _merge(db_session, factories, source, target)

    assert _links(db_session, moved) == sorted([(target.id, "excluded"), (bystander.id, "check")])
    assert _links(db_session, deduped) == [(target.id, "check")]
    assert _links(db_session, with_target) == [(target.id, "check")]
    assert _links(db_session, unrelated) == [(bystander.id, "check")]
    assert [_version(db_session, k) for k in (moved, deduped, with_target, unrelated)] == [2, 2, 1, 1]


def test_merge_with_role_conflict_refuses_before_any_write(db_session, factories):
    world = _active_world(db_session, factories)
    source = world.family
    target = _family(db_session, status="active", definition="Цель", unit_id=source.unit_id)
    source.zone_required = True
    source.zone_required_changed_by = factories.UserFactory.create().id
    source.zone_required_changed_at = dt.datetime.now(dt.UTC)
    clean, conflicted = _kind(db_session), _kind(db_session)
    _link(db_session, clean, source, "check")
    _link(db_session, conflicted, source, "check")
    _link(db_session, conflicted, target, "excluded")

    with pytest.raises(WorkFamilyError) as refusal:
        _merge(db_session, factories, source, target)

    assert refusal.value.code == "merge_section_role_conflict"
    db_session.expire_all()
    assert (source.status, target.status, target.zone_required) == ("active", "active", False)
    assert db_session.get(CatalogContext, world.context_id).work_family_id == source.id
    assert _links(db_session, clean) == [(source.id, "check")]
    assert _links(db_session, conflicted) == sorted([(source.id, "check"), (target.id, "excluded")])
    assert (_version(db_session, clean), _version(db_session, conflicted)) == (1, 1)


@pytest.mark.parametrize("role", ["check", "excluded"])
def test_family_of_a_kind_cannot_be_archived(db_session, factories, role):
    family = _family(db_session, status="active", definition="а")
    _link(db_session, _kind(db_session), family, role)

    with pytest.raises(WorkFamilyError) as refusal:
        archive_family(db_session, family_id=family.id, actor_id=factories.UserFactory.create().id)

    assert refusal.value.code == "family_used_in_section_kind"
    db_session.expire_all()
    assert (family.status, family.archived_at) == ("active", None)


def test_family_outside_kinds_is_archived_as_before(db_session, factories):
    used, free = _active_pair(db_session)
    _link(db_session, _kind(db_session), used)

    archived = archive_family(
        db_session, family_id=free.id, actor_id=factories.UserFactory.create().id
    )

    assert archived.status == "archived"


@pytest.mark.parametrize("code", ["merge_section_role_conflict", "family_used_in_section_kind"])
def test_new_refusals_are_conflicts_for_the_api(code):
    assert _status_for_code(code) == 409
