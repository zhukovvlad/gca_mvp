"""Жизненный цикл семей работ: создание, правка, активация и загрузка
идемпотентного seed-файла (спека `2026-09-22-catalog-families-design.md`
§1.14, §2.3, §2.7, §2.14; план, задача 7).

`draft -> active -> archived`. Активация требует непустого определения —
это держит `CHECK` схемы (`CK_FAMILY_ACTIVE_NEEDS_DEFINITION`), но проверка
здесь идёт ПЕРВОЙ ЛИНИЕЙ, в Python, ДО `flush`: отказ обязан быть
человекочитаемым `WorkFamilyError`, а не сырым `IntegrityError`. `CHECK`
остаётся ВТОРОЙ линией — прямая правка строки в обход этого модуля
по-прежнему не может создать активную семью без определения
(`test_work_families.py`, класс проверок CHECK).

Пустое/пробельное определение считается отсутствующим — так же, как и
`NULL` (то же самое, что делает `CHECK`, чьё выражение —
`definition IS NOT NULL AND btrim(definition) <> ''`): без этого правила
активация с определением из одних пробелов проходила бы код и падала бы
только на базе с непонятным `IntegrityError`.

Единица семьи (`unit_id`) резолвится из текста ЧЕРЕЗ `UnitResolver`
(`services/unit_resolution.py`) — как при импорте, тем же самым способом:
идентичность единицы не идентификатор строки `units_of_measurement`
(разный на разных базах), а её каноническое имя (`code`).

Коды отказов сверх плана (задача 7 заводит только `WorkFamilyError` и
`REFUSE_ACTIVATE_WITHOUT_DEFINITION` по имени из плана; остальные —
сверх плана):
`REFUSE_FAMILY_NOT_FOUND`, `REFUSE_UPDATE_ARCHIVED` (правка архивной семьи),
`REFUSE_ACTIVATE_NOT_DRAFT` (активация не из `draft`), `REFUSE_UNKNOWN_UNIT`
(ручное создание с единицей, которую `UnitResolver` не резолвит — семья без
единицы вообще допустима, `unit_name=None`, а вот НАЗВАННАЯ, но неизвестная
единица — молчаливая потеря идентичности, которую этот модуль не допускает).

Задача 8 (план, «Task 8: привязка семьи к контексту, слияние и
архивирование семей»; спека §2.3, §2.5, §2.7–§2.8, §2.14) дописывает
`assign_family`, `set_unit`, `archive_family`, `merge_families`,
`confirm_kind`, `unconfirm_kind`, `set_name_role` — шесть `REFUSE_*` из
плана (`REFUSE_UNIT_MISMATCH`, `REFUSE_FAMILY_NOT_ACTIVE`,
`REFUSE_UNIT_CHANGE_WITH_LINKS`, `REFUSE_ARCHIVE_WITH_LINKS`,
`REFUSE_MERGE_UNIT_MISMATCH`, `REFUSE_MERGE_INACTIVE`) плюс коды сверх
плана: `REFUSE_CONTEXT_NOT_FOUND`, `REFUSE_CONTEXT_NOT_APPLICABLE`
(вид/подтверждение вида на `NOT_APPLICABLE`-контексте — своя причина у
`confirm_kind`/`unconfirm_kind`, а не пересечение с шестью плановыми),
`REFUSE_MERGE_SAME_FAMILY`, `REFUSE_INVALID_KIND`, `REFUSE_INVALID_NAME_ROLE`.

Порядок блокировок «семья раньше контекста»:
`assign_family` берёт `FOR SHARE` на назначаемую семью (прежняя
семья контекста не блокируется — она не меняется и не проверяется) ДО
`FOR UPDATE` на контекст; `merge_families` берёт `FOR UPDATE` на обе семьи
по возрастанию `id`, затем `FOR UPDATE` на переводимые контексты, тоже по
`id`. `archive_family`/`set_unit` берут `FOR UPDATE` только на саму семью.
`confirm_kind`/`unconfirm_kind`/`set_name_role` берут `FOR UPDATE` на
строку контекста — гонок по ним план не утверждает, блокировка нужна ради
перечитывания состояния. Перечитывание — тот же приём задачи 6:
`db.expire_all()` сразу после лока, потому что identity map SQLAlchemy не
обновляет уже загруженный Python-объект данными нового `SELECT`
(докстрока `services/context_operations.py`).
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import Final, Literal

import sqlalchemy as sa
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import services.context_routing as context_routing_module
from config import settings as app_settings
from models import (
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    DecisionSource,
    FamilyParameterSchema,
    FamilySource,
    FamilyStatus,
    FamilySuggestion,
    NameRole,
    SchemaStatus,
    SectionKind,
    SectionKindFamily,
    SemanticKind,
    SemanticState,
    WorkFamily,
    WorkVariant,
)
from services.family_waves import mark_unit_edited
from services.releasable import refresh_family, refresh_inputs
from services.section_kinds import (
    REFUSE_MERGE_SECTION_ROLE_CONFLICT,  # noqa: F401 -- коды отказов семей читают отсюда
    SectionKindError,
    move_family,
)
from services.semantic_cost import event_cap_from
from services.semantic_events import record_event
from services.semantic_reconcile import (
    _ensure_building_version,
    reconcile_context_values,
    reconcile_family_schemas,
    reconcile_or_defer,
)
from services.semantic_rules import PLACE_DICTIONARY_VERSION, classify_kind
from services.unit_resolution import NO_UNIT_NORM, UnitResolver

#: `backend/seeds/work_families_initial.json` (план, задача 7, Interfaces).
SEED_PATH: Path = Path(__file__).resolve().parent.parent / "seeds" / "work_families_initial.json"

#: Сентинел «поле не передано вовсе» — отличим от `definition=None`
#: («передано явно, значит снять определение»), тот же приём, что
#: `crud/contracts.py::UNSET`. `update_family` по умолчанию остаётся
#: обратно совместимой: вызывающий, который просто передаёт `None`, не
#: зовя этот сентинел явно, получает СТАРОЕ поведение «не трогать» только
#: если использует сам сентинел как значение по умолчанию — HTTP-слой
#: (`routers/semantic.py`) различает вход через `model_fields_set`.
UNSET = object()


class WorkFamilyError(Exception):
    """Отказ операции над семьёй: `code` — машиночитаемая строка (задача 12
    превратит её в доменный отказ через `raise_domain_error`, тот же приём,
    что `ContextOperationError` задачи 6), контекст отказа доступен
    именованными атрибутами (**context), а не только текстом сообщения."""

    def __init__(self, code: str, message: str, **context: object) -> None:
        super().__init__(message)
        self.code = code
        for key, value in context.items():
            setattr(self, key, value)


#: Имя из плана (Task 7, Interfaces) — активация без определения.
REFUSE_ACTIVATE_WITHOUT_DEFINITION = "activate_without_definition"

#: Коды сверх плана (см. докстроку модуля).
REFUSE_FAMILY_NOT_FOUND = "family_not_found"
REFUSE_UPDATE_ARCHIVED = "update_archived"
REFUSE_ACTIVATE_NOT_DRAFT = "activate_not_draft"
REFUSE_UNKNOWN_UNIT = "unknown_unit"
#: Черновики МОГУТ делить нормализованные имя и единицу (частичный
#: уникальный индекс `uq_work_families_active_name_unit` держит их только
#: среди `active`) — активация ВТОРОГО такого черновика поэтому обычный,
#: достижимый вход, а не программная ошибка: доменный отказ ПЕРВОЙ линией
#: (проверка под тем же `FOR UPDATE`, что и перечитывание статуса), плюс
#: перехват `IntegrityError` именно этого индекса ВТОРОЙ линией — гонка
#: ДВУХ РАЗНЫХ черновиков, активируемых одновременно, не закрыта локом на
#: одну семью (`activate_family` блокирует только СВОЮ строку).
REFUSE_DUPLICATE_ACTIVE_FAMILY = "duplicate_active_family"
#: Пустое/пробельное имя семьи — доменный отказ ПЕРВОЙ линией (та же
#: дисциплина, что `_has_definition`/`CK_FAMILY_ACTIVE_NEEDS_DEFINITION`),
#: а не `IntegrityError` от `ck_work_families_title_not_blank`, дошедший до
#: `_mutating` непойманным 500: `CreateFamilyRequest.title` несёт
#: `min_length=1`, что пропускает `"   "`, `UpdateFamilyRequest.title` —
#: вовсе без ограничения.
REFUSE_BLANK_TITLE = "blank_title"

#: Шесть имён из плана (Task 8, Interfaces).
REFUSE_UNIT_MISMATCH = "unit_mismatch"
REFUSE_FAMILY_NOT_ACTIVE = "family_not_active"
REFUSE_UNIT_CHANGE_WITH_LINKS = "unit_change_with_links"
REFUSE_ARCHIVE_WITH_LINKS = "archive_with_links"
REFUSE_MERGE_UNIT_MISMATCH = "merge_unit_mismatch"
#: Один код на ТРИ домена входа (цель `draft`, цель `archived`, источник не
#: `active`) — план запрещает «один общий отказ» на уровне ВХОДОВ теста
#: («по входу на каждое из трёх состояний»), а не на уровне кода: Interfaces
#: задачи 8 заводит РОВНО одну константу. Различают домены атрибуты отказа
#: (`role='source'|'target'`, `status`), не отдельные коды.
REFUSE_MERGE_INACTIVE = "merge_inactive"

#: Коды сверх плана — задача 8.
REFUSE_CONTEXT_NOT_FOUND = "context_not_found"
#: Тот же код (то же строковое значение), что `context_operations.
#: REFUSE_CONTEXT_ARCHIVED` — архивный контекст «выведен из обращения»
#: (спека §2.8) одинаково для операций `context_operations` И операций ЭТОГО
#: модуля над контекстом (`assign_family`, `confirm_kind`, `unconfirm_kind`,
#: `set_name_role`): один факт, одна причина отказа, не два разных предиката
#: одного и того же.
REFUSE_CONTEXT_ARCHIVED = "context_archived"
#: `confirm_kind`/`unconfirm_kind` на `NOT_APPLICABLE`-контексте: решения о
#: виде для строк-разделов/мусора бессмысленны (спека §2.5) — своя причина,
#: не пересекается ни с одним из шести кодов плана.
REFUSE_CONTEXT_NOT_APPLICABLE = "context_not_applicable"
REFUSE_MERGE_SAME_FAMILY = "merge_same_family"
#: Слияние семей с версией схемы `building` у источника или цели (спека вариантов
#: §2.9): версии нечем заполнить `frozen_at`, а ждать внутри слияния нельзя.
REFUSE_MERGE_SCHEMA_BUILDING: Final = "merge_schema_building"
#: Семья стоит в виде раздела (сверкой или вынесенной): архивировать нельзя.
#: Второй отказ видов разделов, `REFUSE_MERGE_SECTION_ROLE_CONFLICT`, — из
#: `services.section_kinds`.
REFUSE_FAMILY_USED_IN_SECTION_KIND: Final = "family_used_in_section_kind"
#: `confirm_kind(kind=...)` с переопределением вне `SemanticKind` — первая
#: линия защиты в Python, до `CHECK` (та же дисциплина, что и остальные
#: домены модуля).
REFUSE_INVALID_KIND = "invalid_kind"
REFUSE_INVALID_NAME_ROLE = "invalid_name_role"
#: `update_family(definition=None)` — явная просьба снять определение (не
#: «не трогать», см. `UNSET`). У `active` семьи это разрушило бы
#: `CK_FAMILY_ACTIVE_NEEDS_DEFINITION` — доменный отказ ПЕРВОЙ линией, той
#: же дисциплиной, что `REFUSE_ACTIVATE_WITHOUT_DEFINITION`.
REFUSE_CLEAR_DEFINITION_ACTIVE = "clear_definition_active"
#: Категория обязательна при активации любой семьи (спека 3б §2.9, решение 10):
#: проверка первой линией, в Python; `CHECK`-а «активна ⟹ категория» нет — у ранее
#: активных семей поле пусто до прохода разметки.
REFUSE_ACTIVATE_WITHOUT_CATEGORY = "activate_without_category"
#: `update_family(family_category_id=None)` у активной семьи: категорию можно
#: сменить, но не снять (как `REFUSE_CLEAR_DEFINITION_ACTIVE`).
REFUSE_CLEAR_CATEGORY_ACTIVE = "clear_category_active"

#: Белые списки допустимых значений — сверка ПЕРЕД записью в базу, не после
#: отказа `CHECK` (докстрока модуля, задача 7, «первая линия защиты»).
_SEMANTIC_KIND_VALUES: frozenset[str] = frozenset(member.value for member in SemanticKind)
_NAME_ROLE_VALUES: frozenset[str] = frozenset(member.value for member in NameRole)


@dataclass(frozen=True)
class SeedReport:
    created: int
    skipped_existing: int
    with_definition: int


def _now() -> datetime:
    return datetime.now(UTC)


def _has_definition(value: str | None) -> bool:
    """Непустое, непробельное определение — то же правило, что и `CHECK`
    `CK_FAMILY_ACTIVE_NEEDS_DEFINITION` (`definition IS NOT NULL AND
    btrim(definition) <> ''`), выполненное в Python до обращения к базе."""
    return value is not None and value.strip() != ""


def _has_title(value: str | None) -> bool:
    """Непустое, непробельное имя — то же правило, что и `CHECK`
    `ck_work_families_title_not_blank` (`btrim(title) <> ''`), выполненное в
    Python до обращения к базе (та же дисциплина, что `_has_definition`)."""
    return value is not None and value.strip() != ""


def _duplicate_active_family_id(
    db: Session, *, family_id: int, title: str, unit_id: int | None
) -> int | None:
    """Id уже АКТИВНОЙ семьи с тем же нормализованным именем и единицей,
    исключая саму `family_id` — то же выражение, что частичный уникальный
    индекс `uq_work_families_active_name_unit` (`lower(btrim(title))`,
    `COALESCE(unit_id, -1)`, `WHERE status = 'active'`), выполненное в
    Python до `flush` (первая линия — `activate_family`)."""
    unit_clause = WorkFamily.unit_id.is_(None) if unit_id is None else WorkFamily.unit_id == unit_id
    return db.execute(
        sa.select(WorkFamily.id).where(
            WorkFamily.status == FamilyStatus.active.value,
            WorkFamily.id != family_id,
            sa.func.lower(sa.func.btrim(WorkFamily.title)) == sa.func.lower(sa.func.btrim(title)),
            unit_clause,
        )
    ).scalars().first()


def _normalize_definition(value: str | None) -> str | None:
    """Пустая/пробельная строка хранится как `NULL` — семья без определения
    не отличается тем, ПУСТУЮ строку ей приписали или вовсе ничего не
    приписывали."""
    return value if _has_definition(value) else None


def _require_category_shared(db: Session, category_id: int) -> None:
    """Берёт категорию `FOR SHARE` и проверяет, что она есть: категория — первая в
    общем порядке блокировок фичи, ссылающийся берёт её раньше своих строк
    (спека 3б §2.9, решение 20). Импорт внутри функции — разрыв цикла:
    `services/family_categories.py` сам берёт `UNSET` и `WorkFamilyError` отсюда.

    Raises:
        WorkFamilyError: `category_not_found` (код модуля справочника)."""
    from services import family_categories

    family_categories.require_category(db, category_id, exclusive=False)


def create_family(
    db: Session,
    *,
    title: str,
    unit_name: str | None,
    definition: str | None = None,
    actor_id: int,
    family_category_id: int | None = None,
    origin: Literal["operator", "discovery"] = "operator",
) -> WorkFamily:
    """Заводит семью вручную: `created_by=actor_id`, `seed_key=NULL`,
    `status='draft'`, `family_created` с `origin` (`operator` — человек из
    экрана, `discovery` — активация черновика открытия; прочие значения отвергает
    `record_event`; план, задача 7).

    `family_category_id` необязателен (спека 3б §2.9): категория, если названа,
    берётся `FOR SHARE` ДО строки семьи — первой в общем порядке блокировок.

    Raises:
        WorkFamilyError: `title` пуст/пробелен (`REFUSE_BLANK_TITLE`,
            проверяется ПЕРВЫМ, до чтения базы — та же дисциплина, что
            `REFUSE_INVALID_REASON` у `move_members`); `unit_name` задан, но
            `UnitResolver` не резолвит его (`REFUSE_UNKNOWN_UNIT`) — семья
            БЕЗ единицы (`unit_name=None`) допустима, а вот названная
            неизвестная единица молча потеряла бы идентичность (докстрока
            `services/unit_resolution.py`).
    """
    if origin not in ("operator", "discovery"):
        raise ValueError(f"origin семьи: ожидается 'operator' или 'discovery', получено {origin!r}")
    if not _has_title(title):
        raise WorkFamilyError(
            REFUSE_BLANK_TITLE, f"имя семьи пусто или состоит из пробелов: {title!r}", title=title
        )

    resolver = UnitResolver(db)
    resolved = resolver.resolve(unit_name)
    if resolved.is_unknown:
        raise WorkFamilyError(
            REFUSE_UNKNOWN_UNIT,
            f"единица {unit_name!r} не резолвится справочником единиц",
            unit_name=unit_name,
        )

    if family_category_id is not None:
        _require_category_shared(db, family_category_id)

    family = WorkFamily(
        seed_key=None,
        title=title,
        unit_id=resolved.unit_id,
        definition=_normalize_definition(definition),
        status=FamilyStatus.draft.value,
        created_by=actor_id,
        family_category_id=family_category_id,
    )
    db.add(family)
    db.flush()

    record_event(
        db,
        event_type="family_created",
        family_id=family.id,
        actor_id=actor_id,
        payload={"title": family.title, "unit": resolved.unit_norm, "origin": origin},
    )
    return family


def update_family(
    db: Session,
    *,
    family_id: int,
    title: str | None | object = None,
    definition: str | None | object = UNSET,
    actor_id: int,
    family_category_id: int | None | object = UNSET,
) -> WorkFamily:
    """Правит имя, определение и/или категорию семьи.

    `title`: `None` (как и `UNSET`) значит «не трогать это поле» — вызывающий
    передаёт только то, что реально меняется (план, задача 7: `changed` только по
    реально изменившимся полям, пустой аудит запрещён спекой §2.14).

    `family_category_id` (спека 3б §2.9): непереданный (`UNSET`) — «не трогать»;
    явный `None` — снять категорию: у `draft` проходит, у `active` — доменный
    отказ (категорию можно сменить, но не снять); id — сменить. Названная
    категория берётся `FOR SHARE` ДО строки семьи — первой в общем порядке
    блокировок. Смена пишет элемент `{field: "family_category_id", from, to}` в
    `family_updated.changed`, без смены события нет.

    `definition`: ТРИ различимых входа, не два. Непереданный параметр
    (значение по умолчанию `UNSET`) — «не трогать», как и `title=None`.
    Переданный явный `None` — «снять определение»: у `draft`-семьи снимает,
    у `active` — доменный отказ (`CK_FAMILY_ACTIVE_NEEDS_DEFINITION` не
    допускает активную семью без определения). Переданная строка — новое
    значение (пустая/пробельная нормализуется в `NULL`, как и везде в этом
    модуле). HTTP-слой (`routers/semantic.py::update_family_route`) строит
    этот вход из `body.model_fields_set`, тем же приёмом, что и `unit_name`.

    Допустима в любом статусе, КРОМЕ `archived`.

    Порядок проверок — та же дисциплина, что `activate_family`: семья
    найдена → `FOR UPDATE` на неё → перечитывание (`db.expire_all()`) →
    статус/определение проверяются по ПЕРЕЧИТАННОМУ, не по значению,
    прочитанному до лока. Без лока и перечитывания конкурентное
    архивирование, успевшее закоммититься МЕЖДУ первым чтением и этой
    правкой, осталось бы незамеченным: правка изменила бы имя/определение
    уже архивной семьи вопреки `REFUSE_UPDATE_ARCHIVED`.

    Переезд активной семьи в нормализованные имя+единицу, уже занятые ДРУГОЙ
    активной семьёй, — тот же класс отказа, что и у второго активируемого
    черновика (`REFUSE_DUPLICATE_ACTIVE_FAMILY`): первой линией — проверка
    под тем же локом, что и перечитывание статуса; второй линией — перехват
    `IntegrityError` именно `uq_work_families_active_name_unit` (гонка ДВУХ
    ПРАВОК разных активных семей навстречу друг другу мимо первой линии,
    каждая из которых держит `FOR UPDATE` только на СВОЮ семью).

    Raises:
        WorkFamilyError: `title` задан, но пуст/пробелен
            (`REFUSE_BLANK_TITLE`, проверяется ПЕРВЫМ, до чтения базы — `None`
            остаётся законным «не трогать это поле», а вот РЕАЛЬНО переданная
            пустая строка — попытка стереть обязательное имя); семья не
            найдена (`REFUSE_FAMILY_NOT_FOUND`); семья архивирована,
            ПЕРЕЧИТАННОЕ после лока (`REFUSE_UPDATE_ARCHIVED`); явный
            `definition=None` на `active` семье, перечитанное
            (`REFUSE_CLEAR_DEFINITION_ACTIVE`); `family_category_id=None` на
            `active` семье (`REFUSE_CLEAR_CATEGORY_ACTIVE`); названная
            категория не существует (`category_not_found`); переезд активной семьи в
            имя+единицу другой активной, перечитанное первой линией либо
            гонка второй (`REFUSE_DUPLICATE_ACTIVE_FAMILY`, называет
            `duplicate_family_id`).
    """
    if title is UNSET:
        title = None
    if title is not None and not _has_title(title):
        raise WorkFamilyError(
            REFUSE_BLANK_TITLE, f"имя семьи пусто или состоит из пробелов: {title!r}", title=title
        )

    family = db.get(WorkFamily, family_id)
    if family is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )

    if family_category_id is not UNSET and family_category_id is not None:
        _require_category_shared(db, family_category_id)  # FOR SHARE, раньше строки семьи
    _lock_families(db, [family_id], exclusive=True)  # FOR UPDATE
    db.expire_all()

    family = db.get(WorkFamily, family_id)  # ПЕРЕЧИТАННОЕ после лока
    if family.status == FamilyStatus.archived.value:
        raise WorkFamilyError(
            REFUSE_UPDATE_ARCHIVED,
            f"семья {family_id} архивирована — правка недоступна",
            family_id=family_id,
        )
    if definition is None and family.status == FamilyStatus.active.value:
        raise WorkFamilyError(
            REFUSE_CLEAR_DEFINITION_ACTIVE,
            f"семья {family_id} активна — снять определение нельзя",
            family_id=family_id,
        )
    if family_category_id is None and family.status == FamilyStatus.active.value:
        raise WorkFamilyError(
            REFUSE_CLEAR_CATEGORY_ACTIVE,
            "У активной семьи категорию можно сменить, но не снять.",
            family_id=family_id,
        )
    if family.status == FamilyStatus.active.value:
        effective_title = title if title is not None else family.title
        duplicate_id = _duplicate_active_family_id(
            db, family_id=family_id, title=effective_title, unit_id=family.unit_id
        )
        if duplicate_id is not None:
            raise WorkFamilyError(
                REFUSE_DUPLICATE_ACTIVE_FAMILY,
                f"семья {family_id}: переезд в имя и единицу уже занятые активной "
                f"семьёй {duplicate_id}",
                family_id=family_id,
                duplicate_family_id=duplicate_id,
            )

    changed: list[dict[str, object]] = []
    if title is not None and title != family.title:
        changed.append({"field": "title", "from": family.title, "to": title})
        family.title = title
    if definition is not UNSET:
        normalized = _normalize_definition(definition)
        if normalized != family.definition:
            changed.append({"field": "definition", "from": family.definition, "to": normalized})
            family.definition = normalized
    if family_category_id is not UNSET and family_category_id != family.family_category_id:
        changed.append(
            {
                "field": "family_category_id",
                "from": family.family_category_id,
                "to": family_category_id,
            }
        )
        family.family_category_id = family_category_id

    if not changed:
        # Пустой аудит запрещён спекой §2.14 — событие не пишется вовсе, а
        # не пишется с `changed=[]` (последнее и не прошло бы валидатор
        # `record_event`: `changed` обязан быть непустым списком).
        return family

    try:
        db.flush()
    except IntegrityError as exc:
        # Вторая линия — та же гонка, что у `activate_family` (докстрока
        # `REFUSE_DUPLICATE_ACTIVE_FAMILY`): проверка выше держит `FOR
        # UPDATE` только на СВОЮ семью, поэтому конкурентная правка ДРУГОЙ
        # активной семьи в то же имя+единицу может проскочить её и
        # столкнуться здесь.
        db.rollback()
        if "uq_work_families_active_name_unit" not in str(exc.orig):
            raise
        raise WorkFamilyError(
            REFUSE_DUPLICATE_ACTIVE_FAMILY,
            f"семья {family_id}: конфликт активного имени и единицы "
            "(параллельная правка)",
            family_id=family_id,
        ) from exc

    event = record_event(
        db,
        event_type="family_updated",
        family_id=family.id,
        actor_id=actor_id,
        payload={"changed": changed},
    )
    if any(item["field"] in ("title", "definition") for item in changed):
        # Имя и определение входят в запрос «можно отпустить» (спека лестницы
        # аналогов §2.7): уборка предложений и задания действующей версии.
        refresh_family(db, family_id, settings=app_settings)
        if family.status == FamilyStatus.active.value:
            # Правка активной семьи меняет список для единицы (спека пересмотра §6.1).
            mark_unit_edited(db, family.unit_id, event.id, settings=app_settings)
    return family


def activate_family(
    db: Session, *, family_id: int, actor_id: int, rollback_on_conflict: bool = True
) -> WorkFamily:
    """Переводит семью `draft -> active`, заполняя пару
    `activated_by`/`activated_at` целиком (план, задача 7).

    Порядок проверок: семья найдена → `FOR UPDATE` на неё, тем же локом, что
    `archive_family`/`set_unit`/`merge_families` (задача 8) →
    перечитывание (`db.expire_all()`) → статус `draft` → определение
    непусто. Без лока и перечитывания конкурентное архивирование, успевшее
    закоммититься МЕЖДУ первым чтением и обновлением, осталось бы
    незамеченным: активация переписала бы статус обратно на `active`,
    оставив `archived_at` заполненным — нарушение `draft -> active ->
    archived` (гонка «активация против архивирования», тот же класс, что
    «назначение против архивирования» у `assign_family`/`archive_family`).
    `CHECK` схемы (`CK_FAMILY_ACTIVE_NEEDS_DEFINITION`) — ВТОРАЯ линия,
    независимая от этой функции (прямой `UPDATE` в обход неё по-прежнему
    получает `IntegrityError`, `test_work_families.py`).

    `rollback_on_conflict=False` — вторая линия дубля не откатывает сессию:
    вызывающий держит активацию в точке сохранения и откатывает её сам (откат
    всей сессии внутри `begin_nested()` ломает менеджер контекста).

    Raises:
        WorkFamilyError: семья не найдена (`REFUSE_FAMILY_NOT_FOUND`); семья
            не в статусе `draft`, ПЕРЕЧИТАННОЕ после лока
            (`REFUSE_ACTIVATE_NOT_DRAFT`, покрывает и `active`, и `archived`
            — при трёх статусах всего второй код не нужен); определение
            пусто/пробельно/`NULL` (`REFUSE_ACTIVATE_WITHOUT_DEFINITION`); у
            семьи нет категории (`REFUSE_ACTIVATE_WITHOUT_CATEGORY`);
            уже есть активная семья с тем же нормализованным именем и
            единицей — первой линией через SELECT под локом, либо второй
            линией через перехват `IntegrityError` от
            `uq_work_families_active_name_unit` (`REFUSE_DUPLICATE_ACTIVE_FAMILY`
            в обоих случаях, см. докстроку константы).
    """
    family = db.get(WorkFamily, family_id)
    if family is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )

    _lock_families(db, [family_id], exclusive=True)  # FOR UPDATE
    db.expire_all()

    family = db.get(WorkFamily, family_id)  # ПЕРЕЧИТАННОЕ после лока
    if family.status != FamilyStatus.draft.value:
        raise WorkFamilyError(
            REFUSE_ACTIVATE_NOT_DRAFT,
            f"семья {family_id} не в статусе draft (текущий статус: {family.status})",
            family_id=family_id,
            status=family.status,
        )
    if not _has_definition(family.definition):
        raise WorkFamilyError(
            REFUSE_ACTIVATE_WITHOUT_DEFINITION,
            f"семья {family_id} не может быть активирована без определения",
            family_id=family_id,
        )
    if family.family_category_id is None:
        raise WorkFamilyError(
            REFUSE_ACTIVATE_WITHOUT_CATEGORY,
            "Сначала выберите категорию семьи.",
            family_id=family_id,
        )
    duplicate_id = _duplicate_active_family_id(
        db, family_id=family_id, title=family.title, unit_id=family.unit_id
    )
    if duplicate_id is not None:
        raise WorkFamilyError(
            REFUSE_DUPLICATE_ACTIVE_FAMILY,
            f"семья {family_id}: уже есть активная семья {duplicate_id} с тем же "
            "именем и единицей",
            family_id=family_id,
            duplicate_family_id=duplicate_id,
        )

    family.status = FamilyStatus.active.value
    family.activated_by = actor_id
    family.activated_at = _now()
    try:
        db.flush()
    except IntegrityError as exc:
        # Вторая линия — гонка ДВУХ РАЗНЫХ черновиков, активируемых
        # одновременно: проверка выше держит `FOR UPDATE` только на СВОЮ
        # семью, поэтому конкурентная активация другого черновика с тем же
        # именем/единицей может проскочить её и столкнуться здесь (см.
        # докстроку `REFUSE_DUPLICATE_ACTIVE_FAMILY`). Чужой `IntegrityError`
        # пробрасывается дальше НЕПЕРЕВЕДЁННЫМ — эта линия ловит ИМЕННО
        # нарушение `uq_work_families_active_name_unit`, не любой отказ базы.
        if rollback_on_conflict:
            db.rollback()
        if "uq_work_families_active_name_unit" not in str(exc.orig):
            raise
        raise WorkFamilyError(
            REFUSE_DUPLICATE_ACTIVE_FAMILY,
            f"семья {family_id}: конфликт активного имени и единицы "
            "(параллельная активация)",
            family_id=family_id,
        ) from exc

    unit_norm = family.unit.code if family.unit_id is not None else NO_UNIT_NORM
    event = record_event(
        db,
        event_type="family_activated",
        family_id=family.id,
        actor_id=actor_id,
        payload={"title": family.title, "unit": unit_norm},
    )
    mark_unit_edited(db, family.unit_id, event.id, settings=app_settings)
    return family


def load_seed(db: Session, *, path: Path = SEED_PATH) -> SeedReport:
    """Загружает `path` идемпотентно: совпадение при повторном запуске ищется
    ТОЛЬКО по `seed_key` (план, задача 7) — найдена
    запись — ни одно её поле не трогается (ни имя, ни определение, ни
    статус, ни единица): «не трогает правок пользователя». Поиск по паре
    «имя × единица» здесь не участвует вовсе: после переименования он завёл
    бы второй черновик (спека §2.7, `test_work_families.py` показывает это
    отдельным входом-свидетелем).

    `with_definition` — число записей ФАЙЛА с непустым определением: это
    утверждение о содержимом файла, а не о базе, поэтому оно одинаково и на
    первом, и на повторном запуске.

    Raises:
        WorkFamilyError: единица хотя бы одной записи не резолвится
            `UnitResolver` (`REFUSE_UNKNOWN_UNIT`, контекст — `seed_key` и
            `unit_name`). Проверяются ВСЕ записи файла ДО первой вставки —
            отказ на записи №K не должен оставить в базе записи №1..K-1: та
            же дисциплина «молчаливая потеря идентичности недопустима», что
            и в `create_family` (докстрока модуля).
    """
    records: list[dict[str, object]] = json.loads(Path(path).read_bytes().decode("utf-8"))

    resolver = UnitResolver(db)

    # Резолвим и проверяем единицы ВСЕХ записей ОДНИМ проходом до первой
    # записи в базу (см. Raises выше) — resolve() не трогает базу (карта
    # единиц уже построена в UnitResolver.__init__), поэтому этот проход не
    # производит побочных эффектов, которые пришлось бы откатывать.
    resolved_by_seed_key = {}
    for record in records:
        resolved = resolver.resolve(record["unit"])
        if resolved.is_unknown:
            raise WorkFamilyError(
                REFUSE_UNKNOWN_UNIT,
                f"seed {record['seed_key']!r}: единица {record['unit']!r} не "
                "резолвится справочником единиц",
                seed_key=record["seed_key"],
                unit_name=record["unit"],
            )
        resolved_by_seed_key[record["seed_key"]] = resolved

    created = 0
    skipped_existing = 0
    with_definition = sum(1 for record in records if _has_definition(record["definition"]))

    for record in records:
        seed_key = record["seed_key"]
        existing = db.execute(
            sa.select(WorkFamily.id).where(WorkFamily.seed_key == seed_key)
        ).scalar_one_or_none()
        if existing is not None:
            skipped_existing += 1
            continue

        resolved = resolved_by_seed_key[seed_key]
        family = WorkFamily(
            seed_key=seed_key,
            title=record["title"],
            unit_id=resolved.unit_id,
            # Пустое/пробельное определение — NULL, тем же правилом, что и
            # create_family/update_family.
            definition=_normalize_definition(record["definition"]),
            status=FamilyStatus.draft.value,
            created_by=None,
        )
        db.add(family)
        db.flush()
        record_event(
            db,
            event_type="family_created",
            family_id=family.id,
            actor_id=None,
            payload={"title": family.title, "unit": resolved.unit_norm, "origin": "seed"},
        )
        created += 1

    return SeedReport(created=created, skipped_existing=skipped_existing, with_definition=with_definition)


# ---------------------------------------------------------------------------
#  Задача 8: назначение семьи контексту, слияние и архивирование
#  (спека §2.3, §2.5, §2.7–§2.8, §2.14; план, задача 8)
# ---------------------------------------------------------------------------


def _lock_families_statement(family_ids: list[int], *, exclusive: bool):
    """Отдельно от исполнения — тест компилирует запрос в SQL и проверяет
    РЕЖИМ (`FOR SHARE` vs `FOR UPDATE`), а не намерение вызова
    (`docs/pitfalls/db.md`). `ORDER BY id` — порядок захвата по возрастанию
    (спека §2.8): единый порядок делает встречную блокировку невозможной по
    построению у `merge_families` (две семьи разом)."""
    stmt = sa.select(WorkFamily.id).where(WorkFamily.id.in_(family_ids)).order_by(WorkFamily.id)
    return stmt.with_for_update() if exclusive else stmt.with_for_update(read=True)


def _lock_families(db: Session, family_ids: list[int], *, exclusive: bool) -> None:
    """Блокирует существующие семьи по возрастанию `id`. `exclusive=False` —
    `FOR SHARE` (`assign_family`, совместима сама с собой — параллельные
    назначения друг другу не мешают). `exclusive=True` — `FOR UPDATE`
    (`set_unit`, `archive_family`, `merge_families`). Пустой список — no-op."""
    if not family_ids:
        return
    db.execute(_lock_families_statement(family_ids, exclusive=exclusive)).all()


def _lock_variants_statement(variant_ids: list[int]):
    """Варианты блокируются только `FOR UPDATE`, по возрастанию `id`: вариант
    берёт и тот, кто его меняет, и тот, кто считает на нём контексты, чтобы
    архивировать опустевший (`archive_variant_if_empty`)."""
    return (
        sa.select(WorkVariant.id)
        .where(WorkVariant.id.in_(variant_ids))
        .order_by(WorkVariant.id)
        .with_for_update()
    )


def _lock_variants(db: Session, variant_ids: list[int]) -> None:
    """Блокирует варианты по возрастанию `id`; пустой список — no-op."""
    if not variant_ids:
        return
    db.execute(_lock_variants_statement(variant_ids)).all()


def _lock_contexts_statement(context_ids: list[int]):
    """Контексты в этом модуле блокируются ТОЛЬКО `FOR UPDATE` — ни одна
    операция задачи 8 не читает контекст на общих правах."""
    return (
        sa.select(CatalogContext.id)
        .where(CatalogContext.id.in_(context_ids))
        .order_by(CatalogContext.id)
        .with_for_update()
    )


def _lock_contexts(db: Session, context_ids: list[int]) -> None:
    if not context_ids:
        return
    db.execute(_lock_contexts_statement(context_ids)).all()


def check_family_assignable(db: Session, context: CatalogContext, family_id: int) -> None:
    """Семья годится контексту: существует, `active` и её единица равна
    единице строки каталога контекста. Вызывается под блокировкой семьи и
    контекста, чтение свежее.

    Raises:
        WorkFamilyError: `REFUSE_FAMILY_NOT_FOUND`; `REFUSE_FAMILY_NOT_ACTIVE`
            (называет статус); `REFUSE_UNIT_MISMATCH` (называет обе единицы)."""
    family = db.execute(
        sa.select(WorkFamily).where(WorkFamily.id == family_id)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if family is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )
    if family.status != FamilyStatus.active.value:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_ACTIVE,
            f"семья {family_id} не активна (статус: {family.status})",
            family_id=family_id,
            status=family.status,
        )
    bucket = db.get(ContextBucket, context.bucket_id)
    catalog_position = db.get(CatalogPosition, bucket.catalog_position_id)
    family_unit_id = family.unit_id
    context_unit_id = catalog_position.unit_id
    # Прямое сравнение, БЕЗ сентинела COALESCE(unit_id,-1): это Python,
    # где `None == None` уже `True` (в отличие от SQL, где `NULL = NULL`
    # даёт `NULL`, а не `TRUE`, — ровно то, ради чего сентинел нужен на
    # уровне БД/SQL, `docs/pitfalls/db.md`, но не внутри интерпретатора).
    if family_unit_id != context_unit_id:
        raise WorkFamilyError(
            REFUSE_UNIT_MISMATCH,
            f"единица семьи {family_unit_id!r} не совпадает с единицей "
            f"контекста {context_unit_id!r}",
            family_unit_id=family_unit_id,
            context_unit_id=context_unit_id,
        )


def assign_family(
    db: Session,
    *,
    context_id: int,
    family_id: int | None,
    actor_id: int | None,
    source: FamilySource = FamilySource.manual,
    suggestion_id: int | None = None,
    threshold: Decimal | None = None,
    confidence: Decimal | None = None,
    event_extra: Mapping[str, object] | None = None,
) -> CatalogContext:
    """Назначает семью контексту либо снимает её (`family_id=None`) — спека
    §2.7 «Назначение семьи контексту».

    `source=suggestion` — подтверждённое предложение (спека §2.9): в контексте
    `family_source='suggestion'`, `family_by` пусто (`CK_CONTEXT_FAMILY_PROVENANCE`),
    в событии — `suggestion_id`, `actor_id` — подтвердивший.
    `source=auto_suggestion` — автопринятие по порогу (спека вариантов §2.5):
    `actor_id` пуст, `family_by` пусто, `suggestion_id`, `threshold` и
    `confidence` обязательны и уходят в событие (`Decimal` — строкой);
    у прочих источников `actor_id` обязателен, `threshold` и `confidence`
    запрещены.
    Все проверки ниже общие для всех источников.

    После записи и события в той же транзакции вызывается сверка очереди
    предложений для контекста (спека §2.7, инвариант); `commit` — за вызывающим.

    Порядок блокировок «семья раньше контекста»:
    `family_id` задан — `FOR SHARE` на НАЗНАЧАЕМУЮ семью (прежняя семья
    контекста, если была, НЕ блокируется — она не меняется и не проверяется),
    затем `FOR UPDATE` на контекст. Это и есть протокол, которым архивирование
    (`FOR UPDATE` на семью) задерживает назначение и наоборот — гонка
    «назначение против архивирования» (спека §2.7, «Архивирование семьи»).

    `family_id=None` (снятие) снимает и вариант контекста: ожидание, значения,
    `variant_split_hint` и сам вариант уходят вместе с семьёй, опустевший вариант
    архивируется, строка каталога остаётся как была (спека вариантов §2.5,
    §2.10). Блокировки там: текущая и ожидаемая семьи `FOR SHARE`, затем вариант
    и контекст `FOR UPDATE` (`acquire_family_locks`).

    Raises:
        ValueError: ошибка вызова, до любой блокировки и записи —
            `source=suggestion` без `suggestion_id`; `source=manual` с
            `suggestion_id`; `source=suggestion` при `family_id=None` (снятие
            семьи предложением не бывает); `actor_id` пуст не при
            `auto_suggestion` либо задан при ней; `auto_suggestion` без
            `suggestion_id`, `threshold` или `confidence`, либо с
            `family_id=None`; `threshold`/`confidence` при прочих источниках.
        WorkFamilyError: контекст не найден (`REFUSE_CONTEXT_NOT_FOUND`);
            контекст архивирован, ПЕРЕЧИТАННОЕ после лока
            (`REFUSE_CONTEXT_ARCHIVED` — архивный контекст выведен из
            обращения, спека §2.8, тем же кодом, что `context_operations`);
            семья не найдена (`REFUSE_FAMILY_NOT_FOUND`); семья не `active`,
            ПЕРЕЧИТАННОЕ после лока (`REFUSE_FAMILY_NOT_ACTIVE`, называет
            статус); единица семьи не совпадает с единицей каталожной строки
            контекста, прямым сравнением `unit_id` (`REFUSE_UNIT_MISMATCH`,
            называет ОБА значения).
    """
    if (actor_id is None) != (source == FamilySource.auto_suggestion):
        raise ValueError("actor_id пуст тогда и только тогда, когда source=auto_suggestion")
    if source in (FamilySource.suggestion, FamilySource.auto_suggestion):
        if suggestion_id is None:
            raise ValueError(f"source={source.value} требует suggestion_id")
        if family_id is None:
            raise ValueError(f"source={source.value} не снимает семью: family_id обязателен")
    elif suggestion_id is not None:
        raise ValueError("suggestion_id допустим только при source=suggestion и auto_suggestion")
    if source == FamilySource.auto_suggestion:
        if threshold is None or confidence is None:
            raise ValueError("source=auto_suggestion требует threshold и confidence")
    elif threshold is not None or confidence is not None:
        raise ValueError("threshold и confidence допустимы только при source=auto_suggestion")

    context = db.get(CatalogContext, context_id)
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )

    if family_id is not None:
        family = db.get(WorkFamily, family_id)
        if family is None:
            raise WorkFamilyError(
                REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
            )
        _lock_families(db, [family_id], exclusive=False)  # FOR SHARE — раньше контекста
        _lock_contexts(db, [context_id])  # FOR UPDATE
    else:
        # Снятие семьи снимает и вариант: текущая и ожидаемая семьи `FOR SHARE`,
        # затем вариант и контекст. Импорт здесь: `family_change` сам импортирует
        # этот модуль.
        from services.family_change import FamilyLockMismatch, acquire_family_locks

        unstable = acquire_family_locks(
            db, [(context_id, None)], release_on_failure=True, lock_variants=True
        )
        if unstable:
            raise FamilyLockMismatch(sorted(unstable))
    db.expire_all()  # см. докстроку модуля — иначе следующий db.get вернёт кэш

    context = db.get(CatalogContext, context_id)  # ПЕРЕЧИТАННОЕ после лока
    if context.archived_at is not None and family_id is not None:
        # Архивный контекст «выведен из обращения» для НАЗНАЧЕНИЯ семьи — но
        # СНЯТИЕ (`family_id=None`) обязано остаться доступным: контекст мог
        # архивироваться уже НЕСЯ семью (архивирование контекста смотрит
        # только на членства и правила, не на семью), и без этого выхода
        # привязка не разрывается никогда, а сама семья не архивируется.
        raise WorkFamilyError(
            REFUSE_CONTEXT_ARCHIVED,
            f"контекст {context_id} архивирован",
            context_id=context_id,
        )
    old_family_id = context.work_family_id
    now = _now()

    if family_id is None:
        from services.family_change import clear_pending
        from services.family_pins import clear_pin
        from services.work_variants import clear_variant

        # Ожидание, значения, подсказка о расхождении путей и вариант уходят
        # вместе с семьёй; вариант раньше семьи — иначе контекст остался бы с
        # вариантом без семьи (`CK_CONTEXT_VARIANT_NEEDS_FAMILY`).
        clear_pending(db, context, outcome="cancelled", actor_id=actor_id)
        clear_variant(db, context_id=context_id)
        context.work_family_id = None
        context.family_source = None
        context.family_by = None
        context.family_at = None
        clear_pin(db, context)  # закрепление относится к назначению, а семьи больше нет
    else:
        check_family_assignable(db, context, family_id)  # ПЕРЕЧИТАННОЕ после лока
        context.work_family_id = family_id
        context.family_source = source.value
        # Подтверждённое и автопринятое предложение не имеют назначившего в
        # контексте: `family_by NOT NULL` только при `manual`
        # (`CK_CONTEXT_FAMILY_PROVENANCE`).
        context.family_by = actor_id if source == FamilySource.manual else None
        context.family_at = now
        from services.family_pins import pin_on_become_current, suggestion_decision

        # Закрепление по способу назначения (спека пересмотра семей §5.1): прежнее снято.
        pin_on_become_current(
            db, context, source=source, actor_id=actor_id,
            decision=suggestion_decision(db, suggestion_id), pending_pin_action_id=None,
        )

    db.flush()
    payload: dict[str, object] = {
        "from_family_id": old_family_id,
        "to_family_id": family_id,
        "source": source.value,
    }
    if suggestion_id is not None:
        payload["suggestion_id"] = suggestion_id
    if source == FamilySource.auto_suggestion:
        payload["threshold"] = str(threshold)
        payload["confidence"] = str(confidence)
    if event_extra:
        payload.update(event_extra)  # например, `answer_state` решения по устаревшему ответу
    record_event(
        db,
        event_type="context_family_assigned",
        context_id=context_id,
        actor_id=actor_id,
        payload=payload,
    )
    # Назначение и снятие меняют применимость контекста — очередь сверяется в
    # этой же транзакции (настройки читаются в момент вызова).
    reconcile_or_defer(db, [context_id])
    return context


def _references_family(family_id: int):
    """Живая привязка к семье: текущая или ожидаемая (спека вариантов §2.5
    п. 6) — ожидаемая семья держит те же запреты, что текущая."""
    return sa.or_(
        CatalogContext.work_family_id == family_id,
        CatalogContext.pending_family_id == family_id,
    )


def set_unit(db: Session, *, family_id: int, unit_name: str | None, actor_id: int) -> WorkFamily:
    """Правит единицу семьи — запрещено при живых привязках (спека §2.7,
    «Единица семьи после привязки»): проверка держит инвариант «единица
    контекста = единица семьи», проверяемый при назначении, от порчи задним
    числом.

    `FOR UPDATE` на семью, перечитывание числа привязок ПОСЛЕ лока.

    Смена единицы АКТИВНОЙ семьи в пару (имя, новая единица), уже занятую
    ДРУГОЙ активной семьёй, — та же дисциплина, что переезд имени в
    `update_family`: без живых привязок единицу менять можно, но результат
    обязан остаться уникальным среди активных семей (`uq_work_families_
    active_name_unit`) — первой линией проверка под тем же локом, второй —
    перехват `IntegrityError`.

    Raises:
        WorkFamilyError: семья не найдена (`REFUSE_FAMILY_NOT_FOUND`); есть
            хотя бы один привязанный контекст, перечитанное
            (`REFUSE_UNIT_CHANGE_WITH_LINKS`, называет число); `unit_name`
            задан, но `UnitResolver` не резолвит его (`REFUSE_UNKNOWN_UNIT`);
            новая пара (имя, единица) активной семьи уже занята ДРУГОЙ
            активной, перечитанное первой линией либо гонка второй
            (`REFUSE_DUPLICATE_ACTIVE_FAMILY`, называет `duplicate_family_id`).
    """
    family = db.get(WorkFamily, family_id)
    if family is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )

    _lock_families(db, [family_id], exclusive=True)  # FOR UPDATE
    db.expire_all()

    family = db.get(WorkFamily, family_id)  # ПЕРЕЧИТАННОЕ после лока
    link_count = db.execute(
        sa.select(sa.func.count())
        .select_from(CatalogContext)
        .where(_references_family(family_id))
    ).scalar_one()
    if link_count > 0:
        raise WorkFamilyError(
            REFUSE_UNIT_CHANGE_WITH_LINKS,
            f"у семьи {family_id} есть привязанные контексты: {link_count}",
            family_id=family_id,
            count=link_count,
        )

    resolver = UnitResolver(db)
    resolved = resolver.resolve(unit_name)
    if resolved.is_unknown:
        raise WorkFamilyError(
            REFUSE_UNKNOWN_UNIT,
            f"единица {unit_name!r} не резолвится справочником единиц",
            unit_name=unit_name,
        )
    if family.status == FamilyStatus.active.value:
        duplicate_id = _duplicate_active_family_id(
            db, family_id=family_id, title=family.title, unit_id=resolved.unit_id
        )
        if duplicate_id is not None:
            raise WorkFamilyError(
                REFUSE_DUPLICATE_ACTIVE_FAMILY,
                f"семья {family_id}: новая единица занята активной семьёй "
                f"{duplicate_id} с тем же именем",
                family_id=family_id,
                duplicate_family_id=duplicate_id,
            )

    old_unit_id = family.unit_id
    family.unit_id = resolved.unit_id
    try:
        db.flush()
    except IntegrityError as exc:
        # Вторая линия — та же гонка, что у `activate_family`/`update_family`:
        # проверка выше держит `FOR UPDATE` только на СВОЮ семью.
        db.rollback()
        if "uq_work_families_active_name_unit" not in str(exc.orig):
            raise
        raise WorkFamilyError(
            REFUSE_DUPLICATE_ACTIVE_FAMILY,
            f"семья {family_id}: конфликт активного имени и единицы "
            "(параллельная правка)",
            family_id=family_id,
        ) from exc
    if old_unit_id != resolved.unit_id:
        # Пустой аудит запрещён спекой §2.14 — событие пишется, только если
        # значение реально изменилось (тот же приём, что `update_family`).
        event = record_event(
            db,
            event_type="family_updated",
            family_id=family_id,
            actor_id=actor_id,
            payload={"changed": [{"field": "unit_id", "from": old_unit_id, "to": resolved.unit_id}]},
        )
        # Единица входит в запрос «можно отпустить» (спека лестницы аналогов §2.7).
        refresh_family(db, family_id, settings=app_settings)
        if family.status == FamilyStatus.active.value:
            # Активная семья ушла из списка одной единицы в список другой: отмечаются обе, одним
            # событием (спека пересмотра §6.1). Порядок — по возрастанию `COALESCE(unit_id, -1)`:
            # два встречных переноса (X -> Y и Y -> X) иначе берут строки ждущих волн в разном
            # порядке и взаимно блокируются.
            for unit_id in sorted(
                {old_unit_id, resolved.unit_id}, key=lambda u: -1 if u is None else u
            ):
                mark_unit_edited(db, unit_id, event.id, settings=app_settings)
    return family


def archive_family(db: Session, *, family_id: int, actor_id: int) -> WorkFamily:
    """Архивирует семью — запрещено при живых привязках (спека §2.7,
    «Архивирование семьи»): без этого запрета архивирование дало бы чёрным
    ходом состояние, которое парадная дверь (назначение требует `active`) не
    пускает.

    `FOR UPDATE` на семью, перечитывание числа привязок ПОСЛЕ лока — это и
    держит гонку «назначение против архивирования» (`assign_family` берёт
    `FOR SHARE` на семью раньше контекста, спека §2.7).

    Raises:
        WorkFamilyError: семья не найдена (`REFUSE_FAMILY_NOT_FOUND`); семья
            уже архивирована, перечитанное (`REFUSE_FAMILY_NOT_ACTIVE`,
            называет статус `archived`:
            повторное архивирование иначе молча переустановило бы
            `archived_at` и записало бы второе `family_archived`); есть хотя
            бы один привязанный контекст, перечитанное
            (`REFUSE_ARCHIVE_WITH_LINKS`, называет число); семья стоит в виде
            раздела (`REFUSE_FAMILY_USED_IN_SECTION_KIND`, называет виды).
    """
    family = db.get(WorkFamily, family_id)
    if family is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )

    _lock_families(db, [family_id], exclusive=True)  # FOR UPDATE
    db.expire_all()

    family = db.get(WorkFamily, family_id)  # ПЕРЕЧИТАННОЕ после лока
    if family.status == FamilyStatus.archived.value:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_ACTIVE,
            f"семья {family_id} уже архивирована",
            family_id=family_id,
            status=family.status,
        )
    link_count = db.execute(
        sa.select(sa.func.count())
        .select_from(CatalogContext)
        .where(_references_family(family_id))
    ).scalar_one()
    if link_count > 0:
        raise WorkFamilyError(
            REFUSE_ARCHIVE_WITH_LINKS,
            f"у семьи {family_id} есть привязанные контексты: {link_count}",
            family_id=family_id,
            count=link_count,
        )
    kind_titles = db.execute(
        sa.select(SectionKind.title)
        .join(SectionKindFamily, SectionKindFamily.kind_id == SectionKind.id)
        .where(SectionKindFamily.family_id == family_id)
        .order_by(SectionKind.id)
    ).scalars().all()
    if kind_titles:
        raise WorkFamilyError(
            REFUSE_FAMILY_USED_IN_SECTION_KIND,
            f"семья {family_id} стоит в видах разделов: "
            + ", ".join(f"«{title}»" for title in kind_titles),
            family_id=family_id,
            kinds=list(kind_titles),
        )

    was_active = family.status == FamilyStatus.active.value
    family.status = FamilyStatus.archived.value
    family.archived_at = _now()
    db.flush()
    event = record_event(
        db,
        event_type="family_archived",
        family_id=family_id,
        actor_id=actor_id,
        payload={"reason": "operator"},
    )
    if was_active:
        mark_unit_edited(db, family.unit_id, event.id, settings=app_settings)
    return family


#: Два отложенных составных FK фичи вариантов: контекст -> вариант и вариант ->
#: версия схемы.
_DEFERRED_FOREIGN_KEYS = "fk_catalog_contexts_work_variant_family, fk_work_variants_schema_family"


def _lock_schemas(db: Session, family_ids: list[int]) -> list[FamilyParameterSchema]:
    """Версии схем семей `FOR UPDATE`, после семей. Статус читается под замком
    семьи: версию `building` заводит только тот, кто держит семью, поэтому
    порядок строк внутри запроса не важен."""
    return list(
        db.execute(
            sa.select(FamilyParameterSchema)
            .where(FamilyParameterSchema.family_id.in_(family_ids))
            .with_for_update()
        )
        .scalars()
        .all()
    )


def _move_schema_versions(
    schemas: list[FamilyParameterSchema],
    *,
    source_family_id: int,
    target_family_id: int,
    target_has_current: bool,
) -> bool:
    """Версии источника переезжают к цели с номерами `max(version цели) + k` в
    порядке их номеров (спека вариантов §2.9). Текущая версия источника при
    текущей у цели становится прошлой (`superseded`); при отсутствии текущей у
    цели остаётся текущей. Отменённые и прошлые сохраняют статус. Возвращает,
    стала ли версия источника текущей версией цели."""
    last_version = max(
        (schema.version for schema in schemas if schema.family_id == target_family_id), default=0
    )
    moving = sorted(
        (schema for schema in schemas if schema.family_id == source_family_id),
        key=lambda schema: schema.version,
    )
    became_current = False
    for offset, schema in enumerate(moving, start=1):
        if schema.status == SchemaStatus.frozen.value:
            if target_has_current:
                schema.status = SchemaStatus.superseded.value
                schema.superseded_at = _now()
            else:
                became_current = True
        schema.family_id = target_family_id
        schema.version = last_version + offset
    return became_current


def set_zone_required(
    db: Session, *, family_id: int, value: bool, actor_id: int
) -> WorkFamily:
    """Включает или снимает флажок семьи «зона обязательна» (спека зоны как предпочтения
    §4 п. 2). Строка семьи берётся `FOR UPDATE`, состояние перечитывается после лока. То же
    значение — без смены автора и времени; иначе пишутся значение, `actor_id` и `now()`.

    Raises:
        WorkFamilyError: семьи нет (`REFUSE_FAMILY_NOT_FOUND`); семья в архиве
            (`REFUSE_UPDATE_ARCHIVED`), перечитанное.
    """
    family = db.get(WorkFamily, family_id)
    if family is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )

    _lock_families(db, [family_id], exclusive=True)  # FOR UPDATE
    db.expire_all()

    family = db.get(WorkFamily, family_id)  # ПЕРЕЧИТАННОЕ после лока
    if family.status == FamilyStatus.archived.value:
        raise WorkFamilyError(
            REFUSE_UPDATE_ARCHIVED,
            f"семья {family_id} в архиве: флажок не меняется",
            family_id=family_id,
        )
    if family.zone_required == value:
        return family
    family.zone_required = value
    family.zone_required_changed_by = actor_id
    family.zone_required_changed_at = _now()
    db.flush()
    return family


def merge_families(
    db: Session, *, source_family_id: int, target_family_id: int, actor_id: int
) -> int:
    """Сливает `source_family_id` в `target_family_id` (спека §2.7,
    «Слияние семей»): ссылки контекстов переезжают на цель (тройка
    происхождения контекста НЕ трогается), источник архивируется, имя и
    определение цели не меняются.

    Блокировки — единый порядок «семья, затем контекст» (спека §2.8):
    `FOR UPDATE` на ОБЕ семьи по возрастанию `id` (спасает от дедлока двух
    встречных слияний), затем `FOR UPDATE` на переводимые контексты, тоже по
    `id` (спасает от дедлока «слияние держит семью и ждёт контекст ↔
    назначение держит контекст и ждёт семью» — общий порядок «семья раньше
    контекста» с `assign_family`). После лока — перечитывание статусов и
    единиц: проигравший гонку слияния видит уже архивированный источник либо
    цель и отказывает, а не выполняет слияние поверх законченного.

    Raises:
        WorkFamilyError: источник и цель совпадают (`REFUSE_MERGE_SAME_FAMILY`);
            семья не найдена (`REFUSE_FAMILY_NOT_FOUND`); единицы не совпадают
            (прямое сравнение `unit_id`), перечитанное
            (`REFUSE_MERGE_UNIT_MISMATCH`, называет ОБЕ единицы); цель не
            `active` либо источник не `active`, перечитанное
            (`REFUSE_MERGE_INACTIVE`, называет `role` — `source`/`target` — и
            статус); у источника или цели есть версия схемы `building`
            (`REFUSE_MERGE_SCHEMA_BUILDING`, называет `role`); цель стоит в виде
            раздела в другой роли, чем источник
            (`REFUSE_MERGE_SECTION_ROLE_CONFLICT`).
    """
    from services.family_change import PendingState, clear_pending, record_pending_outcome
    from services.human_decisions import transfer_family

    if source_family_id == target_family_id:
        raise WorkFamilyError(
            REFUSE_MERGE_SAME_FAMILY,
            f"источник и цель слияния совпадают: {source_family_id}",
            family_id=source_family_id,
        )

    source = db.get(WorkFamily, source_family_id)
    if source is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND,
            f"семья {source_family_id} не найдена",
            family_id=source_family_id,
        )
    target = db.get(WorkFamily, target_family_id)
    if target is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND,
            f"семья {target_family_id} не найдена",
            family_id=target_family_id,
        )

    ordered_ids = sorted([source_family_id, target_family_id])
    _lock_families(db, ordered_ids, exclusive=True)  # FOR UPDATE, по возрастанию id
    db.expire_all()

    source = db.get(WorkFamily, source_family_id)  # ПЕРЕЧИТАННОЕ после лока
    target = db.get(WorkFamily, target_family_id)

    source_unit_id = source.unit_id
    target_unit_id = target.unit_id
    # Прямое сравнение (см. комментарий в assign_family) — None == None уже
    # True в Python, сентинел COALESCE(unit_id,-1) здесь не нужен.
    if source_unit_id != target_unit_id:
        raise WorkFamilyError(
            REFUSE_MERGE_UNIT_MISMATCH,
            f"единицы семей не совпадают: источник {source_unit_id!r}, "
            f"цель {target_unit_id!r}",
            source_unit_id=source_unit_id,
            target_unit_id=target_unit_id,
        )
    if target.status != FamilyStatus.active.value:
        raise WorkFamilyError(
            REFUSE_MERGE_INACTIVE,
            f"цель слияния {target_family_id} не активна (статус: {target.status})",
            family_id=target_family_id,
            role="target",
            status=target.status,
        )
    if source.status != FamilyStatus.active.value:
        raise WorkFamilyError(
            REFUSE_MERGE_INACTIVE,
            f"источник слияния {source_family_id} не активен (статус: {source.status})",
            family_id=source_family_id,
            role="source",
            status=source.status,
        )

    # Порядок блокировок: семьи, версии схем, виды разделов, варианты, контексты,
    # предложения.
    schemas = _lock_schemas(db, ordered_ids)
    for family_id, role in ((source_family_id, "source"), (target_family_id, "target")):
        if any(
            schema.family_id == family_id and schema.status == SchemaStatus.building.value
            for schema in schemas
        ):
            raise WorkFamilyError(
                REFUSE_MERGE_SCHEMA_BUILDING,
                f"у семьи {family_id} идёт пересборка схемы: дождитесь её или отмените",
                family_id=family_id,
                role=role,
            )
    # Виды разделов — последний отказ и первая запись слияния.
    try:
        move_family(db, source_family_id=source_family_id, target_family_id=target_family_id)
    except SectionKindError as exc:
        raise WorkFamilyError(
            exc.code,
            str(exc),
            source_family_id=source_family_id,
            target_family_id=target_family_id,
        ) from exc
    # Флажок «зона обязательна» (спека зоны как предпочтения §4 п. 4): есть у источника,
    # нет у цели — переходит к цели; автор — сливающий, время — момент слияния.
    if source.zone_required and not target.zone_required:
        target.zone_required = True
        target.zone_required_changed_by = actor_id
        target.zone_required_changed_at = _now()
        db.flush()

    target_has_current = any(
        schema.family_id == target_family_id and schema.status == SchemaStatus.frozen.value
        for schema in schemas
    )
    became_current = _move_schema_versions(
        schemas,
        source_family_id=source_family_id,
        target_family_id=target_family_id,
        target_has_current=target_has_current,
    )
    db.flush()
    # Решения человека записаны по семье и нормам: переезжают на цель вместе с версиями.
    transfer_family(db, source_family_id=source_family_id, target_family_id=target_family_id)

    variant_ids = [
        row.id
        for row in db.execute(
            sa.select(WorkVariant.id)
            .where(WorkVariant.family_id == source_family_id)
            .order_by(WorkVariant.id)
        )
    ]
    _lock_variants(db, variant_ids)
    if variant_ids:
        db.execute(
            sa.update(WorkVariant)
            .where(WorkVariant.id.in_(variant_ids))
            .values(family_id=target_family_id)
        )

    # Кандидаты — списком id ДО лока контекстов (список нужен, чтобы знать,
    # что блокировать); membership по `work_family_id == source_family_id` и
    # `pending_family_id == source_family_id` ПЕРЕЧИТЫВАЕТСЯ ЕЩЁ РАЗ уже под
    # локом контекстов, в разбиении ниже — контекст мог уйти у источника МЕЖДУ
    # листингом и локом (например, `assign_family` успела его переназначить в
    # третью семью, взяв `FOR UPDATE` на тот же контекст раньше), и такой
    # контекст не должен попасть в перенос.
    candidate_ids = [
        row.id
        for row in db.execute(
            sa.select(CatalogContext.id)
            .where(
                sa.or_(
                    CatalogContext.work_family_id == source_family_id,
                    CatalogContext.pending_family_id == source_family_id,
                )
            )
            .order_by(CatalogContext.id)
        )
    ]
    contexts: list[CatalogContext] = []
    if candidate_ids:
        _lock_contexts(db, candidate_ids)  # FOR UPDATE, по возрастанию id
        db.expire_all()
        contexts = (
            db.execute(
                sa.select(CatalogContext)
                .where(CatalogContext.id.in_(candidate_ids))
                .order_by(CatalogContext.id)
            )
            .scalars()
            .all()
        )

    moved = [ctx for ctx in contexts if ctx.work_family_id == source_family_id]
    redirected = [
        (ctx, PendingState.of(ctx))
        for ctx in contexts
        if ctx.pending_family_id == source_family_id
    ]
    for ctx in moved:
        ctx.work_family_id = target_family_id
    for ctx, _state in redirected:
        ctx.pending_family_id = target_family_id
    db.flush()
    # Закрепление остаётся при контексте, запреты переходят на цель (спека пересмотра §2.2).
    from services.family_pins import move_bans

    move_bans(db, source_family_id, target_family_id)
    moved_count = len(moved)

    suggestion_ids = [
        row.id
        for row in db.execute(
            sa.select(FamilySuggestion.id)
            .where(FamilySuggestion.family_id == source_family_id)
            .order_by(FamilySuggestion.id)
            .with_for_update()
        )
    ]
    if suggestion_ids:
        db.execute(
            sa.update(FamilySuggestion)
            .where(FamilySuggestion.id.in_(suggestion_ids))
            .values(family_id=target_family_id)
        )
    db.flush()
    # Составные FK контекста и варианта отложены до `commit`: нарушение
    # всплывает здесь, внутри операции, а не на чужом `commit`. Режим
    # возвращается, чтобы следующая операция той же транзакции не оказалась
    # под немедленными проверками.
    db.execute(sa.text(f"SET CONSTRAINTS {_DEFERRED_FOREIGN_KEYS} IMMEDIATE"))
    db.execute(sa.text(f"SET CONSTRAINTS {_DEFERRED_FOREIGN_KEYS} DEFERRED"))

    source_title = source.title
    source.status = FamilyStatus.archived.value
    source.archived_at = _now()
    db.flush()

    merged_event = record_event(
        db,
        event_type="family_merged",
        family_id=source_family_id,
        actor_id=actor_id,
        payload={
            "into_family_id": target_family_id,
            "moved_contexts": moved_count,
            "source_title": source_title,
        },
    )
    record_event(
        db,
        event_type="family_archived",
        family_id=source_family_id,
        actor_id=actor_id,
        payload={"reason": "merged"},
    )
    mark_unit_edited(db, target_unit_id, merged_event.id, settings=app_settings)
    for ctx, state in redirected:
        record_pending_outcome(db, ctx.id, state, "redirected", actor_id=actor_id)
    # Ожидание, которое слияние сделало равным текущей семье (контекст цели,
    # ждавший источник, и контекст источника, ждавший цель), исполнено.
    for ctx in sorted({*moved, *(ctx for ctx, _state in redirected)}, key=lambda c: c.id):
        if ctx.pending_family_id is not None and ctx.pending_family_id == ctx.work_family_id:
            clear_pending(db, ctx, outcome="applied", actor_id=actor_id)

    has_current = target_has_current or became_current
    # Правка списка семей не перезапрашивает платные предложения (спека
    # предложений, решение 2): сверяются только задания значений.
    reconcile_ids = {ctx.id for ctx in moved} | {ctx.id for ctx, _state in redirected}
    if became_current:
        # Контексты цели получают задания по версии источника как по новой.
        reconcile_ids.update(
            db.execute(
                sa.select(CatalogContext.id).where(
                    CatalogContext.work_family_id == target_family_id
                )
            )
            .scalars()
            .all()
        )
    # Контексты других семей, ожидающие переезда в цель: у цели появилась
    # схема, и их задания значений ставятся по ней.
    reconcile_ids.update(
        db.execute(
            sa.select(CatalogContext.id).where(
                CatalogContext.pending_family_id == target_family_id
            )
        )
        .scalars()
        .all()
    )
    if not has_current:
        # Схемы нет ни у одной семьи: версия `building` и задание `family_schema`
        # тем же путём, что у пересборки.
        _ensure_building_version(db, target_family_id)
    cap = event_cap_from(app_settings)
    if reconcile_ids:
        reconcile_context_values(db, reconcile_ids, cap=cap, source="operation")
    if not has_current:
        reconcile_family_schemas(db, [target_family_id], cap=cap, source="operation")
    # Версии источника переехали к цели (или ушли из `frozen`): предложения «можно
    # отпустить», недействующие после переезда, убираются, задания версий
    # пересматриваются (спека лестницы аналогов §2.7).
    refresh_inputs(db, [schema.id for schema in schemas], settings=app_settings)
    return moved_count


def confirm_kind(
    db: Session, *, context_id: int, kind: str | None, actor_id: int
) -> CatalogContext:
    """Подтверждает текущий вид (`kind=None`) либо переопределяет его
    (`kind=X`): `SUGGESTED → CONFIRMED`, `semantic_kind_source='manual'` с
    автором и временем (спека §2.5, таблица переходов). `work_family_id` и
    `semantic_state`-независимая семья контекста этим вызовом НЕ трогаются —
    вид и семья разные оси (спека §2.5).

    Вызов на УЖЕ `CONFIRMED` контексте — НЕ-ОП, если `kind` не меняет фактическое значение (`kind=None` либо
    `kind` равен текущему `semantic_kind`): поле не трогается, событие не
    пишется. Единственный смысл повторного вызова на `CONFIRMED` —
    ПЕРЕОПРЕДЕЛИТЬ вид на ДРУГОЕ значение (тогда это обычная запись:
    `semantic_kind`/`source`/`by`/`at` обновляются, событие пишется). Из
    `SUGGESTED` вызов ВСЕГДА реален (это и есть переход таблицы §2.5), даже
    при `kind=None` — там меняются `source`/`state`, а не только `kind`.

    `FOR UPDATE` на строку контекста, перечитывание `semantic_state` ПОСЛЕ
    лока: гонок по этой операции план не утверждает,
    блокировка — ради перечитывания состояния, не ради сериализации.

    Raises:
        WorkFamilyError: контекст не найден (`REFUSE_CONTEXT_NOT_FOUND`);
            контекст архивирован, ПЕРЕЧИТАННОЕ после лока
            (`REFUSE_CONTEXT_ARCHIVED` — как в `context_operations`: архивный
            контекст выведен из обращения, спека §2.8); контекст
            `NOT_APPLICABLE`, перечитанное (`REFUSE_CONTEXT_NOT_APPLICABLE`
            — свой код сверх плана: решение о виде для строки-раздела/мусора
            бессмысленно, спека §2.5); `kind` задан, но вне `SemanticKind`
            (`REFUSE_INVALID_KIND`).
    """
    context = db.get(CatalogContext, context_id)
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )

    _lock_contexts(db, [context_id])  # FOR UPDATE
    db.expire_all()

    context = db.get(CatalogContext, context_id)  # ПЕРЕЧИТАННОЕ после лока
    if context.archived_at is not None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_ARCHIVED,
            f"контекст {context_id} архивирован",
            context_id=context_id,
        )
    if context.semantic_state == SemanticState.NOT_APPLICABLE.value:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_APPLICABLE,
            f"контекст {context_id}: вид работы неприменим (NOT_APPLICABLE)",
            context_id=context_id,
        )

    old_kind = context.semantic_kind
    new_kind = old_kind if kind is None else kind
    if new_kind not in _SEMANTIC_KIND_VALUES:
        raise WorkFamilyError(
            REFUSE_INVALID_KIND, f"недопустимый вид работы: {new_kind!r}", kind=new_kind
        )

    if context.semantic_state == SemanticState.CONFIRMED.value and new_kind == old_kind:
        # НЕ-ОП: уже CONFIRMED, реального переопределения нет (см. докстроку).
        return context

    context.semantic_kind = new_kind
    context.semantic_kind_source = DecisionSource.manual.value
    context.semantic_kind_by = actor_id
    context.semantic_kind_at = _now()
    context.semantic_state = SemanticState.CONFIRMED.value
    db.flush()

    record_event(
        db,
        event_type="kind_set",
        context_id=context_id,
        actor_id=actor_id,
        payload={"from": old_kind, "to": new_kind, "source": DecisionSource.manual.value},
    )
    reconcile_or_defer(db, [context_id])
    return context


def unconfirm_kind(db: Session, *, context_id: int, actor_id: int) -> CatalogContext:
    """Снимает подтверждение вида: `CONFIRMED → SUGGESTED`, вид
    ПЕРЕСЧИТЫВАЕТСЯ ПРАВИЛОМ (`classify_kind` от единицы каталожной строки
    контекста — НЕ сохраняется прежнее значение), `source='rule'`,
    автор/время очищены (спека §2.5, таблица переходов).

    Вызов на УЖЕ `SUGGESTED` контексте — НЕ-ОП: снимать нечего (подтверждения не было), поле не трогается,
    событие не пишется — без этой проверки повторный вызов молча
    переустановил бы `semantic_kind_at` и записал бы второе `kind_set` с
    `from == to`, хотя ничего в состоянии контекста не изменилось.

    `FOR UPDATE` на строку контекста, перечитывание `semantic_state` ПОСЛЕ
    лока — тот же протокол, что `confirm_kind`.

    Raises:
        WorkFamilyError: контекст не найден (`REFUSE_CONTEXT_NOT_FOUND`);
            контекст архивирован, ПЕРЕЧИТАННОЕ после лока
            (`REFUSE_CONTEXT_ARCHIVED` — как в `context_operations`); контекст
            `NOT_APPLICABLE`, перечитанное
            (`REFUSE_CONTEXT_NOT_APPLICABLE`).
    """
    context = db.get(CatalogContext, context_id)
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )

    _lock_contexts(db, [context_id])  # FOR UPDATE
    db.expire_all()

    context = db.get(CatalogContext, context_id)  # ПЕРЕЧИТАННОЕ после лока
    if context.archived_at is not None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_ARCHIVED,
            f"контекст {context_id} архивирован",
            context_id=context_id,
        )
    if context.semantic_state == SemanticState.NOT_APPLICABLE.value:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_APPLICABLE,
            f"контекст {context_id}: вид работы неприменим (NOT_APPLICABLE)",
            context_id=context_id,
        )
    if context.semantic_state == SemanticState.SUGGESTED.value:
        # НЕ-ОП: уже SUGGESTED, снимать нечего (см. докстроку).
        return context

    bucket = db.get(ContextBucket, context.bucket_id)
    catalog_position = db.get(CatalogPosition, bucket.catalog_position_id)
    unit_norm = context_routing_module._unit_norm_of(catalog_position)
    recomputed_kind = classify_kind(unit_norm)

    old_kind = context.semantic_kind
    context.semantic_kind = recomputed_kind
    context.semantic_kind_source = DecisionSource.rule.value
    context.semantic_kind_by = None
    context.semantic_kind_at = _now()
    context.semantic_state = SemanticState.SUGGESTED.value
    db.flush()

    record_event(
        db,
        event_type="kind_set",
        context_id=context_id,
        actor_id=actor_id,
        payload={"from": old_kind, "to": recomputed_kind, "source": DecisionSource.rule.value},
    )
    reconcile_or_defer(db, [context_id])
    return context


def set_name_role(db: Session, *, context_id: int, role: str, actor_id: int) -> CatalogContext:
    """Ручная роль имени: `name_role_source='manual'` с автором и временем;
    `place_dictionary_version` на контексте и в событии — ТЕКУЩАЯ константа
    словаря (`PLACE_DICTIONARY_VERSION`), а не сохранённое прежнее значение:
    это ручное решение оператора, принятое СЕЙЧАС, а не пересчёт по словарю
    задним числом.

    `FOR UPDATE` на строку контекста, перечитывание не несёт домена (роль не
    зависит от чужого перечитываемого состояния), но лок — той же дисциплины
    ради.

    Raises:
        WorkFamilyError: `role` вне `NameRole` (`REFUSE_INVALID_NAME_ROLE`,
            проверяется ПЕРВЫМ, до чтения базы); контекст не найден
            (`REFUSE_CONTEXT_NOT_FOUND`); контекст архивирован, ПЕРЕЧИТАННОЕ
            после лока (`REFUSE_CONTEXT_ARCHIVED` — как в
            `context_operations`).
    """
    if role not in _NAME_ROLE_VALUES:
        raise WorkFamilyError(
            REFUSE_INVALID_NAME_ROLE, f"недопустимая роль имени: {role!r}", role=role
        )

    context = db.get(CatalogContext, context_id)
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )

    _lock_contexts(db, [context_id])  # FOR UPDATE
    db.expire_all()

    context = db.get(CatalogContext, context_id)  # ПЕРЕЧИТАННОЕ после лока
    if context.archived_at is not None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_ARCHIVED,
            f"контекст {context_id} архивирован",
            context_id=context_id,
        )
    old_role = context.name_role
    context.name_role = role
    context.name_role_source = DecisionSource.manual.value
    context.name_role_by = actor_id
    context.name_role_at = _now()
    context.place_dictionary_version = PLACE_DICTIONARY_VERSION
    db.flush()

    record_event(
        db,
        event_type="name_role_set",
        context_id=context_id,
        actor_id=actor_id,
        payload={
            "from": old_role,
            "to": role,
            "source": DecisionSource.manual.value,
            "place_dictionary_version": PLACE_DICTIONARY_VERSION,
        },
    )
    return context
