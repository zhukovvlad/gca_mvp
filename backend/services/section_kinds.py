"""Виды разделов главного объёма статьи: чтение, начальные виды, правка, запросы модели,
подтверждения администратора и перенос семьи при слиянии (спека
`2026-12-23-article-main-volume-design.md` §1, §6).

Вид действует для своей статьи и своего вида работ; видов нет — приложение работает
без них. Транзакцией управляет вызывающий.
"""
from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Final, Literal

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from config import Settings
from crud.common import iso
from models import (
    FamilyStatus,
    SectionConfirmation,
    SectionKind,
    SectionKindFamily,
    SectionVolumeAttempt,
    SectionVolumeRequest,
    UnitOfMeasure,
    WorkCategory,
    WorkFamily,
    WorkType,
)

logger = logging.getLogger(__name__)

REFUSE_MERGE_SECTION_ROLE_CONFLICT: Final = "merge_section_role_conflict"
#: Начальные виды не заводятся: вид работ, статья или семья не найдены либо неоднозначны.
REFUSE_SEED_UNRESOLVED: Final = "section_seed_unresolved"

REFUSE_NOT_FOUND: Final = "section_not_found"
REFUSE_KIND_CHANGED: Final = "kind_changed"
REFUSE_FAMILY_UNIT: Final = "family_unit_mismatch"
REFUSE_FAMILY_INACTIVE: Final = "family_inactive"
REFUSE_FAMILY_ROLE: Final = "family_role_conflict"
REFUSE_UNIT_UNKNOWN: Final = "unit_unknown"
REFUSE_KIND_UNIT: Final = "kind_unit_mismatch"
REFUSE_EMPTY_TEXT: Final = "empty_text"
REFUSE_WRONG_STATUS: Final = "wrong_status"
REFUSE_COVERAGE_CHANGED: Final = "coverage_changed"
REFUSE_VOLUME_INVALID: Final = "volume_invalid"
REFUSE_NO_SOURCE_VOLUME: Final = "source_has_no_volume"
REFUSE_EXCLUDED_UNPRICED: Final = "excluded_unpriced"
REFUSE_TOTAL_MISSING: Final = "total_missing"
REFUSE_NOTHING_UNPRICED: Final = "nothing_unpriced"
#: Место цены у суммы строк спрашивается после объёма: без него недостача неизвестна.
REFUSE_VOLUME_FIRST: Final = "volume_first"
#: У вида `rows` меняются только описание и семьи сверки.
REFUSE_ROWS_KIND_FIELD: Final = "rows_kind_field"

SEED_WORK_TYPE: Final = "Нулевой цикл"
SEED_GENERAL_WORK_TYPE: Final = "Генеральный подряд"

#: Пределы объёма, вписанного администратором: вне их деньги на единицу и проценты не
#: округляются, и ответ разбора падает. Нижний предел — и наименьший шаг записи.
VOLUME_MIN: Final = Decimal("0.000001")
VOLUME_MAX: Final = Decimal("1000000000000")


class SectionKindError(Exception):
    """Отказ операции над видом раздела; `code` — машиночитаемая строка, `status` — HTTP."""

    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


VolumeMethod = Literal["model", "rows"]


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
    #: `model` — объём по ответу модели, `rows` — сумма объёмов строк семьи вида.
    volume_method: VolumeMethod = "model"

    @property
    def replaces_lines(self) -> bool:
        """Сравнённый раздел заменяет свои строки в суммах; у `rows` торг идёт по строкам."""
        return self.volume_method == "model"


@dataclass(frozen=True)
class KindChanges:
    """Правка вида; `None` — поле не меняется."""

    description: str | None = None
    unit_id: int | None = None
    unit_label: str | None = None
    check_families: frozenset[int] | None = None
    excluded_families: frozenset[int] | None = None


@dataclass(frozen=True)
class KindPreview:
    #: Сколько запросов вставит постановка после правки.
    requests: int
    reserve_usd: Decimal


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
    work_type: str = SEED_WORK_TYPE
    volume_method: VolumeMethod = "model"
    min_objects: int = 1


def _concrete_seed(category_code: str, title: str) -> _SeedKind:
    """Железобетон генподряда: части здания различаются только статьёй и названием."""
    return _SeedKind(
        category_code, title, "M3", "м³ бетона",
        "сумма объёмов строк „Устройство жб конструкций“, м³. Арматура и опалубка — внутри цены.",
        check=(("Устройство жб конструкций", "M3"),),
        work_type=SEED_GENERAL_WORK_TYPE,
        volume_method="rows",
        min_objects=2,
    )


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
    _concrete_seed("4.1", "Подземная часть. Конструктивные решения"),
    _concrete_seed("4.2", "Надземная часть. Конструктивные решения"),
)


def load_kinds(db: Session, work_type_id: int | None) -> list[KindSpec]:
    """Действующие виды разделов вида работ в порядке показа; без вида работ видов нет.

    Статьёй с видом `rows` владеет он: виды `model` той же статьи не отдаются. Штатно
    оба способа у статьи не заводятся, поэтому это ошибка в журнале.
    """
    kinds = _all_kinds(db, work_type_id)
    rows_articles = {k.work_category_id for k in kinds if k.volume_method == "rows"}
    shadowed = [
        k for k in kinds if k.volume_method == "model" and k.work_category_id in rows_articles
    ]
    if shadowed:
        logger.error(
            "У статьи оба способа объёма, виды по модели не считаются: %s",
            ", ".join(f"«{k.title}» (id {k.id})" for k in shadowed),
        )
    return [k for k in kinds if k not in shadowed]


def _all_kinds(db: Session, work_type_id: int | None) -> list[KindSpec]:
    """Все виды вида работ, и отодвинутые видом `rows`."""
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
            volume_method=kind.volume_method,
        )
        for kind, unit_code in rows
    ]


def seed_section_kinds(db: Session) -> SeedReport:
    """Заводит начальные виды нулевого цикла и генподряда. Существующий вид (та же статья,
    вид работ и название) не трогается, и его семьи не ищутся. Сначала разрешается всё
    нужное для всех недостающих видов, и только потом идёт запись.

    Raises:
        SectionKindError: вид работ, статья или семья не найдены, семья неоднозначна либо
            статья уже измеряется иначе (`REFUSE_SEED_UNRESOLVED`; сообщение называет
            каждую причину). Ничего не записано.
    """
    work_types = dict(
        db.execute(
            sa.select(WorkType.title, WorkType.id).where(
                WorkType.title.in_({seed.work_type for seed in _SEED})
            )
        ).all()
    )
    categories = dict(
        db.execute(
            sa.select(WorkCategory.code, WorkCategory.id).where(
                WorkCategory.code.in_({seed.category_code for seed in _SEED})
            )
        ).all()
    )
    units = dict(db.execute(sa.select(UnitOfMeasure.code, UnitOfMeasure.id)).all())

    # словарь, а не список: общая причина нескольких видов называется один раз
    problems: dict[str, None] = {}
    missing: list[tuple[int, _SeedKind, list[tuple[int, str]]]] = []
    skipped: list[str] = []
    for order, seed in enumerate(_SEED, start=1):
        work_type_id = work_types.get(seed.work_type)
        if work_type_id is None:
            problems[f"вид работ «{seed.work_type}» не найден"] = None
            continue
        category_id = categories.get(seed.category_code)
        if category_id is None:
            problems[f"статья {seed.category_code} не найдена"] = None
            continue
        present = db.execute(
            sa.select(SectionKind.title, SectionKind.volume_method).where(
                SectionKind.work_category_id == category_id,
                SectionKind.work_type_id == work_type_id,
            )
        ).all()
        if any(kind.volume_method != seed.volume_method for kind in present):
            problems[f"у статьи {seed.category_code} уже есть вид другого способа объёма"] = None
            continue
        if any(kind.title == seed.title for kind in present):
            skipped.append(seed.title)
            continue
        if seed.volume_method == "rows" and present:
            problems[f"у статьи {seed.category_code} уже есть вид суммы строк"] = None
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
            work_type_id=work_types[seed.work_type],
            title=seed.title,
            unit_id=units[seed.unit_code],
            unit_label=seed.unit_label,
            description=seed.description,
            divisor=seed.divisor,
            check_mode=seed.check_mode,
            min_objects=seed.min_objects,
            sort_order=sort_order,
            volume_method=seed.volume_method,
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
    db: Session, title: str, unit_code: str, unit_id: int, problems: dict[str, None]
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
        problems[f"семей «{title}» ({unit_code}) несколько: нужна одна"] = None
    elif not found or found[0].status != FamilyStatus.active.value:
        problems[f"действующая семья «{title}» ({unit_code}) не найдена"] = None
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


# ---------------------------------------------------------------------------
#  Чтение и правка видов
# ---------------------------------------------------------------------------


def kinds_view(db: Session, kind_id: int | None = None) -> list[dict]:
    """Виды с семьями в порядке показа; с `kind_id` — только он. `volume_method` есть
    только у вида `rows`."""
    query = (
        sa.select(SectionKind, UnitOfMeasure.code, WorkCategory, WorkType.title)
        .join(UnitOfMeasure, UnitOfMeasure.id == SectionKind.unit_id)
        .join(WorkCategory, WorkCategory.id == SectionKind.work_category_id)
        .join(WorkType, WorkType.id == SectionKind.work_type_id)
        .order_by(SectionKind.work_type_id, SectionKind.sort_order, SectionKind.id)
    )
    if kind_id is not None:
        query = query.where(SectionKind.id == kind_id)
    rows = db.execute(query).all()
    families: dict[tuple[int, str], list[dict]] = {}
    for link_kind, role, family_id, title, unit_code in db.execute(
        sa.select(
            SectionKindFamily.kind_id,
            SectionKindFamily.role,
            WorkFamily.id,
            WorkFamily.title,
            UnitOfMeasure.code,
        )
        .join(WorkFamily, WorkFamily.id == SectionKindFamily.family_id)
        .outerjoin(UnitOfMeasure, UnitOfMeasure.id == WorkFamily.unit_id)
        .where(SectionKindFamily.kind_id.in_([row[0].id for row in rows]))
        .order_by(WorkFamily.title, WorkFamily.id)
    ):
        families.setdefault((link_kind, role), []).append(
            {"id": family_id, "title": title, "unit_code": unit_code}
        )
    return [
        {
            "id": kind.id,
            "work_category_id": kind.work_category_id,
            "code": category.code,
            "article_title": category.title,
            "work_type_id": kind.work_type_id,
            "work_type_title": work_type_title,
            "title": kind.title,
            "unit_id": kind.unit_id,
            "unit_code": unit_code,
            "unit_label": kind.unit_label,
            "description": kind.description,
            "divisor": kind.divisor,
            "check_mode": kind.check_mode,
            "min_objects": kind.min_objects,
            "sort_order": kind.sort_order,
            "version": kind.version,
            "check_families": families.get((kind.id, "check"), []),
            "excluded_families": families.get((kind.id, "excluded"), []),
            **({"volume_method": "rows"} if kind.volume_method == "rows" else {}),
        }
        for kind, unit_code, category, work_type_title in rows
    ]


def _not_found(what: str) -> SectionKindError:
    return SectionKindError(REFUSE_NOT_FOUND, f"{what} не найден", 404)


def _spec_of(db: Session, kind_id: int) -> KindSpec:
    work_type_id = db.execute(
        sa.select(SectionKind.work_type_id).where(SectionKind.id == kind_id)
    ).scalar_one_or_none()
    if work_type_id is None:
        raise _not_found(f"вид раздела {kind_id}")
    return next(kind for kind in _all_kinds(db, work_type_id) if kind.id == kind_id)


def _changed_spec(db: Session, spec: KindSpec, changes: KindChanges) -> KindSpec:
    """Вид после правки, проверенный целиком: тексты, единица, семьи и их роли."""
    values: dict = {}
    for name in ("description", "unit_label"):
        text = getattr(changes, name)
        if text is not None:
            if not text.strip():
                raise SectionKindError(REFUSE_EMPTY_TEXT, "описание и подпись единицы не пусты")
            values[name] = text.strip()
    if changes.unit_id is not None:
        code = db.execute(
            sa.select(UnitOfMeasure.code).where(UnitOfMeasure.id == changes.unit_id)
        ).scalar_one_or_none()
        if code is None:
            raise SectionKindError(REFUSE_UNIT_UNKNOWN, f"единицы {changes.unit_id} нет")
        values["unit_code"] = code
    for name in ("check_families", "excluded_families"):
        if getattr(changes, name) is not None:
            values[name] = frozenset(getattr(changes, name))
    new = replace(spec, **values)

    if new.volume_method == "rows" and (
        new.excluded_families
        or (new.unit_code, new.unit_label) != (spec.unit_code, spec.unit_label)
    ):
        raise SectionKindError(
            REFUSE_ROWS_KIND_FIELD,
            "объём вида — сумма строк: вынесенных семей у него нет, единица и её подпись не меняются",
        )
    if new.divisor == "thickness" and new.unit_code != "M2":
        raise SectionKindError(
            REFUSE_KIND_UNIT, "объём делится на толщину: единица вида — только м²"
        )
    both = new.check_families & new.excluded_families
    if both:
        raise SectionKindError(
            REFUSE_FAMILY_ROLE,
            f"семья не может быть и сверкой, и вынесенной: {sorted(both)}",
        )
    wanted = sorted(new.check_families | new.excluded_families)
    found = {
        row.id: row
        for row in db.execute(
            sa.select(
                WorkFamily.id, WorkFamily.title, WorkFamily.status, UnitOfMeasure.code
            )
            .outerjoin(UnitOfMeasure, UnitOfMeasure.id == WorkFamily.unit_id)
            .where(WorkFamily.id.in_(wanted))
        )
    }
    for family_id in wanted:
        row = found.get(family_id)
        if row is None or row.status != FamilyStatus.active.value:
            name = family_id if row is None else f"«{row.title}»"
            raise SectionKindError(REFUSE_FAMILY_INACTIVE, f"семья {name} не действует")
    # при делении на толщину сверка складывает кубы, в чём бы ни измерялся сам вид
    unit_code = "M3" if new.divisor == "thickness" else new.unit_code
    for family_id in sorted(new.check_families):
        row = found[family_id]
        if row.code != unit_code:
            raise SectionKindError(
                REFUSE_FAMILY_UNIT,
                f"семья сверки «{row.title}» в другой единице: {row.code} вместо {unit_code}",
            )
    return new


def preview_kind(
    db: Session, kind_id: int, changes: KindChanges, *, settings: Settings
) -> KindPreview:
    """Сколько запросов поставит очередь после правки и их резерв; ничего не пишет."""
    from services.section_volume_runner import missing_requests, request_reserve

    new = _changed_spec(db, _spec_of(db, kind_id), changes)
    if new.volume_method == "rows":
        return KindPreview(requests=0, reserve_usd=Decimal(0))
    missing = missing_requests(db, settings=settings, replaced=new)
    return KindPreview(
        requests=len(missing),
        reserve_usd=sum((request_reserve(r, settings) for r in missing), Decimal(0)),
    )


def update_kind(
    db: Session, kind_id: int, changes: KindChanges, *, version: int, actor_id: int
) -> KindSpec:
    """Правка вида. Замки — как при слиянии семей: сначала семьи (`FOR SHARE`, по `id`),
    затем вид `FOR UPDATE`, иначе встречная блокировка.

    Raises:
        SectionKindError: вида нет, `version` устарела (`REFUSE_KIND_CHANGED`) либо правка
            не проходит проверку. Ничего не записано.
    """
    linked = db.execute(
        sa.select(SectionKindFamily.family_id).where(SectionKindFamily.kind_id == kind_id)
    ).scalars()
    family_ids = sorted(
        {*linked, *(changes.check_families or ()), *(changes.excluded_families or ())}
    )
    db.execute(
        sa.select(WorkFamily.id)
        .where(WorkFamily.id.in_(family_ids))
        .order_by(WorkFamily.id)
        .with_for_update(read=True)
    ).all()
    kind = db.execute(
        sa.select(SectionKind)
        .where(SectionKind.id == kind_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if kind is None:
        raise _not_found(f"вид раздела {kind_id}")
    if kind.version != version:
        raise SectionKindError(
            REFUSE_KIND_CHANGED, "вид изменён, пока вы его правили: откройте заново", 409
        )
    spec = _spec_of(db, kind_id)
    new = _changed_spec(db, spec, changes)

    kind.description = new.description
    kind.unit_label = new.unit_label
    if changes.unit_id is not None:
        kind.unit_id = changes.unit_id
    kind.version = version + 1
    kind.updated_by = actor_id
    kind.updated_at = sa.func.now()
    if (new.check_families, new.excluded_families) != (
        spec.check_families, spec.excluded_families
    ):
        db.execute(sa.delete(SectionKindFamily).where(SectionKindFamily.kind_id == kind_id))
        links = [(f, "check") for f in sorted(new.check_families)]
        links += [(f, "excluded") for f in sorted(new.excluded_families)]
        db.add_all(
            SectionKindFamily(kind_id=kind_id, family_id=family_id, role=role)
            for family_id, role in links
        )
    db.flush()
    return replace(new, version=version + 1)


# ---------------------------------------------------------------------------
#  Запросы модели
# ---------------------------------------------------------------------------


def request_view(db: Session, request_id: int) -> dict:
    """Запрос для администратора: состояние, найденные имена словаря, ошибка последней
    попытки и отправляемый текст."""
    request = db.get(SectionVolumeRequest, request_id)
    if request is None:
        raise _not_found(f"запрос {request_id}")
    error = db.execute(
        sa.select(SectionVolumeAttempt.error_text)
        .where(SectionVolumeAttempt.request_id == request_id)
        .order_by(SectionVolumeAttempt.id.desc())
        .limit(1)
    ).scalar_one_or_none()
    return {
        "id": request.id,
        "status": request.status,
        "attempts": request.attempts,
        "work_category_id": request.work_category_id,
        "privacy_matches": request.privacy_matches or [],
        "privacy_released_at": iso(request.privacy_released_at),
        "error": error,
        "text": request.body["messages"][0]["content"],
    }


def _locked_request(db: Session, request_id: int, status: str) -> SectionVolumeRequest:
    request = db.execute(
        sa.select(SectionVolumeRequest)
        .where(SectionVolumeRequest.id == request_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if request is None:
        raise _not_found(f"запрос {request_id}")
    if request.status != status:
        raise SectionKindError(
            REFUSE_WRONG_STATUS, f"запрос в состоянии {request.status}, нужно {status}", 409
        )
    return request


def retry_request(db: Session, request_id: int) -> None:
    """Неудавшийся запрос — снова в очередь, счётчик попыток с нуля."""
    request = _locked_request(db, request_id, "failed")
    request.status = "pending"
    request.attempts = 0
    request.next_attempt_at = sa.func.now()
    db.flush()


def release_request(db: Session, request_id: int, *, actor_id: int) -> None:
    """Отпустить задержанный словарём. Набор совпадений остаётся: захват сверяет с ним
    нынешний и задержит снова, если тот изменился."""
    request = _locked_request(db, request_id, "privacy_hold")
    request.status = "pending"
    request.privacy_released_by = actor_id
    request.privacy_released_at = sa.func.now()
    request.next_attempt_at = sa.func.now()
    db.flush()


# ---------------------------------------------------------------------------
#  Подтверждения администратора
# ---------------------------------------------------------------------------


def _current_section(db: Session, kind_id: int, estimate_id: int, subject: str, sent: str):
    """Раздел сметы под замком вида с проверенным отпечатком: правка вида и слияние семей
    ждут конца транзакции, ответ модели после записи не меняется."""
    from crud.section_scene import section_detail

    found = db.execute(
        sa.select(SectionKind.id).where(SectionKind.id == kind_id).with_for_update(read=True)
    ).scalar_one_or_none()
    if found is None:
        raise _not_found(f"вид раздела {kind_id}")
    detail = section_detail(db, kind_id=kind_id, estimate_id=estimate_id)
    mark = None if detail is None else detail.marks.get(subject)
    if mark is None or mark[0] != sent:
        raise SectionKindError(
            REFUSE_COVERAGE_CHANGED,
            "состав раздела изменился или ответа модели ещё нет: откройте заново",
            409,
        )
    return detail


def _store(db: Session, estimate_id: int, kind_id: int, subject: str, **values) -> None:
    values["confirmed_at"] = sa.func.now()
    db.execute(
        insert(SectionConfirmation)
        .values(estimate_id=estimate_id, kind_id=kind_id, subject=subject, **values)
        .on_conflict_do_update(constraint="uq_section_confirmations_subject", set_=values)
    )


def _manual_volume(raw: object) -> Decimal:
    """Число от `VOLUME_MIN` до `VOLUME_MAX` не более чем с шестью знаками после запятой."""
    try:
        value = Decimal(str(raw).strip())
    except (ValueError, ArithmeticError):
        value = None
    # пределы проверяются раньше округления: у огромного числа оно само падает
    if value is not None and value.is_finite() and VOLUME_MIN <= value <= VOLUME_MAX:
        rounded = value.quantize(VOLUME_MIN)
        if rounded == value:
            # хвост нулей длиннее шкалы `numeric` база не примет
            return rounded if value.as_tuple().exponent < -6 else value
    raise SectionKindError(
        REFUSE_VOLUME_INVALID,
        "объём — число от 0.000001 до 1000000000000, не больше 6 знаков после запятой",
    )


def confirm_volume(
    db: Session,
    *,
    kind_id: int,
    estimate_id: int,
    source: Literal["model", "check", "manual"],
    volume: object,
    fingerprint: str,
    actor_id: int,
) -> None:
    """Подтверждает объём раздела; `volume` читается только у `manual`. Повтор заменяет
    прежнюю запись."""
    detail = _current_section(db, kind_id, estimate_id, "volume", fingerprint)
    if source == "manual":
        value = _manual_volume(volume)
    else:
        figures = detail.figures.volume
        value = figures.model_volume if source == "model" else figures.check_volume
        if value is None:
            raise SectionKindError(REFUSE_NO_SOURCE_VOLUME, "у этого источника объёма нет")
    _store(
        db, estimate_id, kind_id, "volume",
        volume=value, volume_source=source, fingerprint=fingerprint,
        coverage=detail.marks["volume"][1], confirmed_by=actor_id,
    )


def confirm_price(
    db: Session,
    *,
    kind_id: int,
    estimate_id: int,
    place: Literal["inside", "elsewhere"],
    fingerprint: str,
    actor_id: int,
) -> None:
    """Где цена неоценённых строк раздела. Потерянная сумма своей строки местом цены не
    объясняется; `inside` недоступно и при неоценённой вынесенной."""
    detail = _current_section(db, kind_id, estimate_id, "price", fingerprint)
    unpriced: Sequence = detail.figures.price.unpriced
    if not unpriced:
        raise SectionKindError(REFUSE_NOTHING_UNPRICED, "строк без цены в разделе нет")
    if any(u.reason == "no_total" and not u.excluded for u in unpriced):
        raise SectionKindError(
            REFUSE_TOTAL_MISSING, "у строки есть цена, но потеряна сумма: нужна верная смета"
        )
    if place == "inside" and any(u.excluded for u in unpriced):
        raise SectionKindError(
            REFUSE_EXCLUDED_UNPRICED, "без цены вынесенная работа: она не внутри раздела"
        )
    if detail.facts is not None and detail.facts.missing is None:
        raise SectionKindError(REFUSE_VOLUME_FIRST, "сначала подтвердите объём раздела")
    _store(
        db, estimate_id, kind_id, "price",
        price_place=place, fingerprint=fingerprint,
        coverage=detail.marks["price"][1], confirmed_by=actor_id,
    )


def withdraw_confirmation(
    db: Session, *, kind_id: int, estimate_id: int, subject: Literal["volume", "price"]
) -> None:
    removed = db.execute(
        sa.delete(SectionConfirmation)
        .where(
            SectionConfirmation.kind_id == kind_id,
            SectionConfirmation.estimate_id == estimate_id,
            SectionConfirmation.subject == subject,
        )
        .returning(SectionConfirmation.id)
    ).all()
    if not removed:
        raise _not_found("подтверждение")
