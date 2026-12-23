"""Виды разделов главного объёма статьи: чтение, начальные виды и перенос семьи при
слиянии (спека `2026-12-23-article-main-volume-design.md` §1).

Вид действует для своей статьи и своего вида работ; видов нет — приложение работает
без них. Транзакцией управляет вызывающий.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Final, Literal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import (
    FamilyStatus,
    SectionKind,
    SectionKindFamily,
    UnitOfMeasure,
    WorkCategory,
    WorkFamily,
    WorkType,
)

REFUSE_MERGE_SECTION_ROLE_CONFLICT: Final = "merge_section_role_conflict"
#: Начальные виды не заводятся: вид работ, статья или семья не найдены либо неоднозначны.
REFUSE_SEED_UNRESOLVED: Final = "section_seed_unresolved"

SEED_WORK_TYPE: Final = "Нулевой цикл"


class SectionKindError(Exception):
    """Отказ операции над видом раздела; `code` — машиночитаемая строка."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class KindSpec:
    id: int
    work_category_id: int
    work_type_id: int
    title: str
    unit_code: str
    unit_label: str
    description: str
    divisor: Literal["none", "thickness"]
    check_mode: Literal["sum", "max"]
    min_objects: int
    sort_order: int
    version: int
    check_families: frozenset[int]
    excluded_families: frozenset[int]


@dataclass(frozen=True)
class SeedReport:
    created: tuple[str, ...]
    skipped_existing: tuple[str, ...]


@dataclass(frozen=True)
class _SeedKind:
    category_code: str
    title: str
    unit_code: str
    unit_label: str
    description: str
    #: (наименование семьи, код единицы)
    check: tuple[tuple[str, str], ...]
    excluded: tuple[tuple[str, str], ...] = ()
    divisor: str = "none"
    check_mode: str = "sum"


_SEED: Final[tuple[_SeedKind, ...]] = (
    _SeedKind(
        "2.3", "Распорная система", "TON", "т",
        "масса смонтированных конструкций распорной системы котлована (пояса, распорки, опоры, "
        "узлы, связи). Демонтаж той же массы не складывать с монтажом. Бурение и бетон не считать.",
        check=(("Монтаж распорной системы котлована", "TON"),),
    ),
    _SeedKind(
        "2.4", "Стена в грунте", "M2", "м² стены",
        "площадь стены: объём бетона стены, делённый на её толщину. Толщина — в названии раздела "
        "или строки. Траншея и бетон — один объём, не складывать. Участки разной толщины — "
        "отдельные группы. Холостую часть траншеи, засыпку, демонтаж, Jet и анкеры не считать.",
        check=(("Бетонирование стены в грунте", "M3"),),
        excluded=(
            ("Струйная цементация грунта (Jet)", "M"),
            ("Устройство грунтовых анкеров", "PCS"),
            ("Испытания грунтовых анкеров", "PCS"),
            ("Демонтаж грунтовых анкеров", "PCS"),
        ),
        divisor="thickness",
    ),
    _SeedKind(
        "2.4", "Буросекущиеся сваи", "M3", "м³ бетона",
        "объём бетона свай. Армированные и неармированные сваи складываются. Бурение и бетон — "
        "один объём, не складывать. Армирование не считать.",
        check=(("Бетонирование буронабивных свай", "M3"),),
    ),
    _SeedKind(
        "2.4", "Форшахта", "M3", "м³",
        "объём бетона форшахты. Разные участки складываются. Траншею, вывоз, засыпку и демонтаж "
        "не считать.",
        check=(("Устройство форшахты", "M3"),),
    ),
    _SeedKind(
        "2.5", "Водопонижение", "MON", "месяц",
        "число месяцев эксплуатации. Одновременно работающие системы не складывать.",
        check=(("Эксплуатация строительного водопонижения", "MON"),),
        check_mode="max",
    ),
    _SeedKind(
        "2.6", "Земляные работы", "M3", "м³ вывоза",
        "объём вывоза и утилизации грунта котлована. Разработка и вывоз — один грунт, не "
        "складывать. Ручную доработку и обратную засыпку не считать. Демонтаж подземной части и "
        "утилизация строительных отходов в этот вид не входят.",
        check=(("Вывоз и утилизация грунта", "M3"),),
    ),
)


def load_kinds(db: Session, work_type_id: int | None) -> list[KindSpec]:
    """Виды разделов вида работ в порядке показа; без вида работ видов нет."""
    if work_type_id is None:
        return []
    rows = db.execute(
        sa.select(SectionKind, UnitOfMeasure.code)
        .join(UnitOfMeasure, UnitOfMeasure.id == SectionKind.unit_id)
        .where(SectionKind.work_type_id == work_type_id)
        .order_by(SectionKind.sort_order, SectionKind.id)
    ).all()
    if not rows:
        return []
    families: dict[tuple[int, str], set[int]] = {}
    for kind_id, family_id, role in db.execute(
        sa.select(
            SectionKindFamily.kind_id, SectionKindFamily.family_id, SectionKindFamily.role
        ).where(SectionKindFamily.kind_id.in_([kind.id for kind, _ in rows]))
    ):
        families.setdefault((kind_id, role), set()).add(family_id)
    return [
        KindSpec(
            id=kind.id,
            work_category_id=kind.work_category_id,
            work_type_id=kind.work_type_id,
            title=kind.title,
            unit_code=unit_code,
            unit_label=kind.unit_label,
            description=kind.description,
            divisor=kind.divisor,
            check_mode=kind.check_mode,
            min_objects=kind.min_objects,
            sort_order=kind.sort_order,
            version=kind.version,
            check_families=frozenset(families.get((kind.id, "check"), ())),
            excluded_families=frozenset(families.get((kind.id, "excluded"), ())),
        )
        for kind, unit_code in rows
    ]


def seed_section_kinds(db: Session) -> SeedReport:
    """Заводит начальные виды нулевого цикла. Существующий вид (та же статья, вид работ и
    название) не трогается, и его семьи не ищутся. Сначала разрешается всё нужное для всех
    недостающих видов, и только потом идёт запись.

    Raises:
        SectionKindError: вид работ, статья или семья не найдены либо семья неоднозначна
            (`REFUSE_SEED_UNRESOLVED`; сообщение называет каждую). Ничего не записано.
    """
    work_type_id = db.execute(
        sa.select(WorkType.id).where(WorkType.title == SEED_WORK_TYPE)
    ).scalar_one_or_none()
    if work_type_id is None:
        raise SectionKindError(
            REFUSE_SEED_UNRESOLVED, f"вид работ «{SEED_WORK_TYPE}» не найден"
        )
    categories = dict(
        db.execute(
            sa.select(WorkCategory.code, WorkCategory.id).where(
                WorkCategory.code.in_({seed.category_code for seed in _SEED})
            )
        ).all()
    )
    units = dict(db.execute(sa.select(UnitOfMeasure.code, UnitOfMeasure.id)).all())

    problems: list[str] = []
    missing: list[tuple[int, _SeedKind, list[tuple[int, str]]]] = []
    skipped: list[str] = []
    for order, seed in enumerate(_SEED, start=1):
        category_id = categories.get(seed.category_code)
        if category_id is None:
            problems.append(f"статья {seed.category_code} не найдена")
            continue
        exists = db.execute(
            sa.select(SectionKind.id).where(
                SectionKind.work_category_id == category_id,
                SectionKind.work_type_id == work_type_id,
                SectionKind.title == seed.title,
            )
        ).scalar_one_or_none()
        if exists is not None:
            skipped.append(seed.title)
            continue
        links: list[tuple[int, str]] = []
        for role, wanted in (("check", seed.check), ("excluded", seed.excluded)):
            for title, unit_code in wanted:
                family_id = _resolve_family(db, title, unit_code, units[unit_code], problems)
                if family_id is not None:
                    links.append((family_id, role))
        missing.append((order * 10, seed, links))
    if problems:
        raise SectionKindError(REFUSE_SEED_UNRESOLVED, "; ".join(problems))

    for sort_order, seed, links in missing:
        kind = SectionKind(
            work_category_id=categories[seed.category_code],
            work_type_id=work_type_id,
            title=seed.title,
            unit_id=units[seed.unit_code],
            unit_label=seed.unit_label,
            description=seed.description,
            divisor=seed.divisor,
            check_mode=seed.check_mode,
            min_objects=1,
            sort_order=sort_order,
        )
        db.add(kind)
        db.flush()
        db.add_all(
            SectionKindFamily(kind_id=kind.id, family_id=family_id, role=role)
            for family_id, role in links
        )
        db.flush()
    return SeedReport(
        created=tuple(seed.title for _, seed, _ in missing), skipped_existing=tuple(skipped)
    )


def _resolve_family(
    db: Session, title: str, unit_code: str, unit_id: int, problems: list[str]
) -> int | None:
    """Действующая семья по точному наименованию и единице. Черновик с тем же именем и
    единицей делает выбор неоднозначным; архивные не в счёт."""
    found = db.execute(
        sa.select(WorkFamily.id, WorkFamily.status).where(
            WorkFamily.title == title,
            WorkFamily.unit_id == unit_id,
            WorkFamily.status != FamilyStatus.archived.value,
        )
    ).all()
    if len(found) > 1:
        problems.append(f"семей «{title}» ({unit_code}) несколько: нужна одна")
    elif not found or found[0].status != FamilyStatus.active.value:
        problems.append(f"действующая семья «{title}» ({unit_code}) не найдена")
    else:
        return found[0].id
    return None


def move_family(db: Session, *, source_family_id: int, target_family_id: int) -> None:
    """Переносит семью в видах разделов при слиянии: ссылка источника переходит на цель,
    у цели в той же роли того же вида остаётся одна запись, `version` затронутых видов
    растёт. Затронутые виды берутся `FOR UPDATE` по возрастанию `id`; замки семей держит
    вызывающий.

    Raises:
        SectionKindError: цель стоит в том же виде в другой роли
            (`REFUSE_MERGE_SECTION_ROLE_CONFLICT`); ничего не записано.
    """
    kind_ids = list(
        db.execute(
            sa.select(SectionKind.id)
            .where(
                SectionKind.id.in_(
                    sa.select(SectionKindFamily.kind_id).where(
                        SectionKindFamily.family_id == source_family_id
                    )
                )
            )
            .order_by(SectionKind.id)
            .with_for_update()
        ).scalars()
    )
    if not kind_ids:
        return
    roles: dict[tuple[int, int], str] = {
        (kind_id, family_id): role
        for kind_id, family_id, role in db.execute(
            sa.select(
                SectionKindFamily.kind_id, SectionKindFamily.family_id, SectionKindFamily.role
            ).where(
                SectionKindFamily.kind_id.in_(kind_ids),
                SectionKindFamily.family_id.in_([source_family_id, target_family_id]),
            )
        )
    }
    conflicts = [
        kind_id
        for kind_id in kind_ids
        if roles.get((kind_id, target_family_id), roles[kind_id, source_family_id])
        != roles[kind_id, source_family_id]
    ]
    if conflicts:
        titles = db.execute(
            sa.select(SectionKind.title)
            .where(SectionKind.id.in_(conflicts))
            .order_by(SectionKind.id)
        ).scalars()
        raise SectionKindError(
            REFUSE_MERGE_SECTION_ROLE_CONFLICT,
            "семья-цель стоит в другой роли в видах разделов: "
            + ", ".join(f"«{title}»" for title in titles),
        )
    already = [kind_id for kind_id in kind_ids if (kind_id, target_family_id) in roles]
    db.execute(
        sa.update(SectionKindFamily)
        .where(
            SectionKindFamily.family_id == source_family_id,
            SectionKindFamily.kind_id.not_in(already),
        )
        .values(family_id=target_family_id)
    )
    db.execute(
        sa.delete(SectionKindFamily).where(SectionKindFamily.family_id == source_family_id)
    )
    db.execute(
        sa.update(SectionKind)
        .where(SectionKind.id.in_(kind_ids))
        .values(version=SectionKind.version + 1)
    )
