"""API семантического контура — двадцать один маршрут семей и контекстов и
девятнадцать маршрутов экрана «Предложения» под `/api/v1/semantic`, все под
правом `admin` (спека `2026-09-22-catalog-families-design.md` §2.7, §2.10; план,
задача 12; чтение членств группы — спека `2026-09-25-families-screen-design.md`
§2.8 п. 3; пакетный перенос устаревшей группы — та же спека §2.6, §2.8 п. 4;
очередь предложений, задания, шапка и решения `admin` — спека
`2026-09-28-semantic-suggestions-design.md` §2.9, §2.10, §2.13).

HTTP-слой поверх готовых сервисов задач 4, 6-10 (`services/context_routing.py`,
`services/context_operations.py`, `services/work_families.py`) — они не
переписываются. Здесь: тела запросов/ответов, права, **управление
транзакцией** (образец — `routers/review.py`) и трансляция трёх доменных
исключений сервисов в HTTP через `raise_domain_error`
(`routers/domain_errors.py`). Решения `admin` над очередью предложений
(`services/semantic_decisions.py`) идут через `_deciding`: к тем же исключениям
добавляются `DecisionConflict` (`409` с кодом; у `family_exists` в теле есть
`family_id` существующей семьи, возможно `null`) и `LookupError` (`404`).

**Права.** Каждый маршрут несёт СВОЙ `Depends(require_admin)` (не общий
роутерный `dependencies=`) — так проверка «`member` отвергнут на КАЖДОМ»
(план, задача 12, «Утверждения») ловит случайно забытый параметр на одном
конкретном маршруте, а не молчит из-за общей защиты роутера.

**Трансляция отказов.** `WorkFamilyError`/`ContextOperationError` несут
`code` и контекст именованными атрибутами (не `DomainError.context`-словарём)
— `_domain_error` строит из них `DomainError` статусом по `_STATUS_BY_CODE`
(404/409/422 — по образцу соседних доменных отказов, `routers/domain_errors.py`).
`RoutingError` (`services/context_routing.py`) кодов не несёт вовсе (задача 4
не заводит для неё `REFUSE_*`) — переводится в `422` НЕКОДИРОВАННЫМ текстом
(`DomainError.code=None`), тем же путём, каким `raise_domain_error` уже
обрабатывает отказы без кода (`code is None` → `detail` строкой).

**Варианты и промоушен** (спека `2026-10-02-catalog-variants-design.md` §2.12):
схема семьи и её жизнь, варианты, смена семьи через `request_family_change`,
«не работа», глобальная пометка строки, массовое автопринятие, очередь «Смена
семьи». Отказы новых сервисов (`WorkFamilyError` с кодами схемы и пометки,
`FamilyLockMismatch`, `AutoAcceptError`) переводятся теми же `_STATUS_*`:
состояние мешает — `409`, неверный ввод — `422`, объекта нет — `404`; ни один
код отказа не уходит `500`.

**«Журнал ИИ»** (спека упрощения каталога §2.7): чтение списка и записи, отмена
склейки и приравнивания, «вернуть автоматику» — `crud/ai_journal.py`; отказы несут код
(`journal_*`) и статус в самой ошибке (`DomainError`).

**Транзакция.** `_mutating(db)` — контекстный менеджер одной транзакции на
маршрут: успешный выход коммитит, любое из трёх исключений сервисов
откатывает и транслирует в `HTTPException`, любое другое исключение
откатывает и пробрасывается дальше (та же дисциплина, что `except Exception:
db.rollback(); raise` в `routers/review.py`). Исключение — `DecisionConflict`
с `keep`: запись сервиса до отказа коммитится, отказ всё равно уходит `409`.
"""
from __future__ import annotations

import contextlib
import dataclasses
import datetime as dt
from decimal import Decimal, InvalidOperation
from typing import Literal

import sqlalchemy as sa
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy.orm import Session

import crud.ai_journal as crud_ai_journal
import crud.discovery as crud_discovery
import crud.section_chains as crud_section_chains
import crud.semantic as crud_semantic
import crud.semantic_queue as crud_semantic_queue
import crud.work_variants as crud_work_variants
from auth import get_current_user, require_admin
from config import settings as app_settings
from crud.common import DomainError
from database import get_db
from models import (
    NameRole,
    ParameterRole,
    ParameterValueKind,
    SemanticKind,
    SemanticState,
    User,
    WorkFamily,
)
from routers.domain_errors import raise_domain_error
from services import (
    composite_values,
    context_operations,
    discovery_drafts,
    family_categories,
    family_change,
    family_discovery,
    family_links,
    family_pins,
    family_waves,
    schema_edit,
    semantic_decisions,
    work_families,
    work_variants,
)
from services import releasable as releasable_module
from services import review as review_service
from services.context_operations import ContextOperationError
from services.context_routing import RoutingError
from services.family_change import AutoAcceptError, FamilyLockMismatch
from services.family_links import LinkInput
from services.semantic_decisions import CODE_PREVIEW_CHANGED, DecisionConflict
from services.semantic_reconcile import NO_CAP
from services.status_cache import status_cache
from services.work_families import WorkFamilyError

router = APIRouter(prefix="/api/v1/semantic", tags=["semantic"])

#: Потолок страницы `list_contexts` — тот же порядок величины, что у соседних
#: очередей (`routers/review.py::MAX_BATCH_SIZE`, `crud/common.py::MAX_PAGE_SIZE`).
MAX_PAGE_SIZE = 100

# ---------------------------------------------------------------------------
#  Статусы доменных отказов — по образцу соседних (404/409/422,
#  `routers/domain_errors.py`). Решение исполнителя (план, задача 12,
#  Interfaces не называет карту): «не найдено» → 404; «ресурс существует, но
#  не в нужном для операции состоянии» (архивирован/не активен/не draft/с
#  привязками/без конфликта/устарело/статья успела измениться) → 409;
#  «вход структурно не годится» (совпадение источника и цели, разные
#  корзины, неизвестная единица/вид/роль, пустой или битый список id) → 422.
# ---------------------------------------------------------------------------
_STATUS_NOT_FOUND = frozenset(
    {
        work_families.REFUSE_FAMILY_NOT_FOUND,
        work_families.REFUSE_CONTEXT_NOT_FOUND,
        family_pins.REFUSE_BAN_NOT_FOUND,
        context_operations.REFUSE_CONTEXT_NOT_FOUND,
        work_variants.REFUSE_PARAMETER_NOT_FOUND,
        work_variants.REFUSE_VALUE_NOT_FOUND,
        schema_edit.REFUSE_OFF_LIST_NOT_FOUND,
        review_service.REFUSE_POSITION_NOT_FOUND,
    }
)

_STATUS_CONFLICT = frozenset(
    {
        family_pins.REFUSE_PIN_NO_FAMILY,
        # Текст занят другим значением параметра: состояние, а не ввод (как journal_undo_conflict).
        schema_edit.REFUSE_VALUE_TEXT_TAKEN,
        work_families.REFUSE_UPDATE_ARCHIVED,
        work_families.REFUSE_ACTIVATE_NOT_DRAFT,
        work_families.REFUSE_ACTIVATE_WITHOUT_DEFINITION,
        work_families.REFUSE_CLEAR_DEFINITION_ACTIVE,
        work_families.REFUSE_DUPLICATE_ACTIVE_FAMILY,
        work_families.REFUSE_UNIT_MISMATCH,
        work_families.REFUSE_FAMILY_NOT_ACTIVE,
        work_families.REFUSE_UNIT_CHANGE_WITH_LINKS,
        work_families.REFUSE_ARCHIVE_WITH_LINKS,
        work_families.REFUSE_MERGE_UNIT_MISMATCH,
        work_families.REFUSE_MERGE_INACTIVE,
        work_families.REFUSE_CONTEXT_NOT_APPLICABLE,
        work_families.REFUSE_MERGE_SCHEMA_BUILDING,
        work_families.REFUSE_MERGE_SECTION_ROLE_CONFLICT,
        work_families.REFUSE_FAMILY_USED_IN_SECTION_KIND,
        # Справочник категорий (спека 3б §2.12): «категории нет» — `409`, а не `404`:
        # ссылающийся на удалённую категорию получает состояние, которое надо перечитать.
        family_categories.REFUSE_CATEGORY_NOT_FOUND,
        family_categories.REFUSE_CATEGORY_IN_USE,
        family_categories.REFUSE_CATEGORY_DUPLICATE,
        # Открытие семей (спека 3б §2.12): отказы запуска — состояние, которое надо перечитать.
        family_discovery.REFUSE_DISCOVERY_IN_PROGRESS,
        family_discovery.REFUSE_DISCOVERY_UNIT_BUSY,
        family_discovery.REFUSE_DISCOVERY_NOTHING_TO_DO,
        family_discovery.REFUSE_DISCOVERY_TOO_MANY_NAMES,
        family_discovery.REFUSE_DISCOVERY_INPUT_UNCHANGED,
        family_discovery.REFUSE_PREVIEW_CHANGED,
        # Черновики и возврат в разбор (спека 3б §2.12).
        discovery_drafts.REFUSE_DRAFT_NOT_OPEN,
        discovery_drafts.REFUSE_DRAFT_NOT_RESTORABLE,
        discovery_drafts.REFUSE_DISCOVERY_RUN_SUPERSEDED,
        work_variants.REFUSE_CONTEXT_NOT_REOPENABLE_STATE,
        work_variants.REFUSE_CONTEXT_NOT_APPLICABLE_BY_POSITION,
        work_variants.REFUSE_SCHEMA_NO_BUILDING,
        work_variants.REFUSE_SCHEMA_BUILDING,
        work_variants.REFUSE_SCHEMA_NO_CURRENT,
        work_variants.REFUSE_MERGE_SOURCE_MERGED,
        work_variants.REFUSE_MERGE_VALUE_RETIRED,
        schema_edit.REFUSE_SCHEMA_ORDINALS_EXHAUSTED,
        review_service.REFUSE_POSITION_NOT_POSITION,
        review_service.REFUSE_POSITION_HAS_STANDARDS,
        context_operations.REFUSE_CONTEXT_NOT_EMPTY,
        context_operations.REFUSE_INCOMING_RULES,
        context_operations.REFUSE_DEFAULT_WITHOUT_SUCCESSOR,
        context_operations.REFUSE_CONTEXT_ARCHIVED,
        context_operations.REFUSE_RULE_DOES_NOT_COVER,
        context_operations.REFUSE_NOT_CONFLICTED,
        context_operations.REFUSE_CATEGORY_CHANGED,
        context_operations.REFUSE_NOT_STALE,
        context_operations.REFUSE_CONFLICTED,
        context_operations.REFUSE_MEMBER_CONTEXT_CHANGED,
        # Отмена ожидания с отпечатком: ожидание успели заменить или применить.
        family_change.REFUSE_PENDING_CHANGED,
    }
)

_STATUS_UNPROCESSABLE = frozenset(
    {
        work_families.REFUSE_UNKNOWN_UNIT,
        work_families.REFUSE_INVALID_KIND,
        work_families.REFUSE_INVALID_NAME_ROLE,
        work_families.REFUSE_MERGE_SAME_FAMILY,
        work_families.REFUSE_BLANK_TITLE,
        work_families.REFUSE_ACTIVATE_WITHOUT_CATEGORY,
        work_families.REFUSE_CLEAR_CATEGORY_ACTIVE,
        family_categories.REFUSE_CATEGORY_BLANK_TITLE,
        family_categories.REFUSE_CATEGORY_BLANK_DEFINITION,
        discovery_drafts.REFUSE_DRAFT_BLANK_TITLE,
        discovery_drafts.REFUSE_DRAFT_BLANK_DEFINITION,
        discovery_drafts.REFUSE_DRAFT_WITHOUT_CATEGORY,
        discovery_drafts.REFUSE_CONTEXT_NOT_IN_GROUP,
        discovery_drafts.REFUSE_CATEGORY_NOT_PROPOSED,
        work_variants.REFUSE_SCHEMA_PARAMETER_RENAMED,
        work_variants.REFUSE_SCHEMA_VALUE_REMOVED,
        work_variants.REFUSE_SCHEMA_BLANK,
        work_variants.REFUSE_SCHEMA_BAD_ORDINALS,
        schema_edit.REFUSE_SCHEMA_TOO_MANY_PARAMETERS,
        schema_edit.REFUSE_SCHEMA_DUPLICATE_PARAMETER,
        schema_edit.REFUSE_SCHEMA_BAD_RANGE,
        schema_edit.REFUSE_SCHEMA_RANGE_TOO_MANY_VALUES,
        schema_edit.REFUSE_OFF_LIST_TARGET_INVALID,
        work_variants.REFUSE_MERGE_OTHER_PARAMETER,
        work_variants.REFUSE_MERGE_CYCLE,
        composite_values.REFUSE_MERGE_COMPOSITE_MISMATCH,
        composite_values.REFUSE_SCHEMA_COMPOSITE_TEXT,
        context_operations.REFUSE_DIFFERENT_BUCKET,
        context_operations.REFUSE_INVALID_MEMBERSHIP,
        context_operations.REFUSE_INVALID_NEW_DEFAULT,
        context_operations.REFUSE_SAME_CONTEXT,
        context_operations.REFUSE_INVALID_REASON,
    }
)


def _status_for_code(code: str) -> int:
    if code in _STATUS_NOT_FOUND:
        return status.HTTP_404_NOT_FOUND
    if code in _STATUS_CONFLICT:
        return status.HTTP_409_CONFLICT
    if code in _STATUS_UNPROCESSABLE:
        return status.HTTP_422_UNPROCESSABLE_CONTENT
    # Не молчаливый 500: неизвестный код — это код, который завели в сервисе
    # и забыли занести в одну из трёх карт выше, дефект ЭТОГО модуля.
    raise AssertionError(f"нет HTTP-статуса для кода отказа {code!r}")


def _json_safe(value: object) -> object:
    """Приводит значение контекста отказа к JSON-совместимому виду:
    `accept_transfer` кладёт в контекст `new_proposal`
    — `TransferProposal`, обычный `@dataclass`, не сериализуемый штатным
    JSON-кодером FastAPI/Starlette (`TypeError: Object of type
    TransferProposal is not JSON serializable`). Рекурсивно разворачивает dataclass-ы (включая вложенные и внутри
    списков/словарей) в обычные `dict`/`list` — а не точечно зовёт
    `_serialize_transfer_proposal` только для одного известного поля: любой
    БУДУЩИЙ контекст отказа, кладущий dataclass, ловится тем же путём, а не
    новым падением в проде."""
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return {
            field.name: _json_safe(getattr(value, field.name))
            for field in dataclasses.fields(value)
        }
    if isinstance(value, list):
        return [_json_safe(item) for item in value]
    if isinstance(value, dict):
        return {key: _json_safe(item) for key, item in value.items()}
    # Перечень нормативов в отказе глобальной пометки несёт даты периодов.
    if isinstance(value, dt.date):
        return value.isoformat()
    return value


def _domain_error(exc: WorkFamilyError | ContextOperationError) -> DomainError:
    """`WorkFamilyError`/`ContextOperationError` несут `code` и контекст
    именованными атрибутами (`**context` конструктора, не словарём) —
    `vars(exc)` минус `code` и есть контекст отказа. Каждое значение
    проходит через `_json_safe` (см. её докстринг) — контекст
    обязан долетать до `HTTPException` сериализуемым, а не падать в
    Starlette дальше по цепочке."""
    context = {
        key: _json_safe(value) for key, value in vars(exc).items() if key != "code"
    }
    return DomainError(_status_for_code(exc.code), str(exc), code=exc.code, context=context)


#: Код `409`: семья контекста сменилась между чтением и блокировкой и после
#: повтора (`FamilyLockMismatch`) — состояние изменилось, повторить операцию.
CODE_FAMILY_LOCK_MISMATCH = "family_lock_mismatch"

#: Отпечаток ожидания неполон (`422`) и дубль действующей семьи при переносе (`409`).
CODE_PENDING_FINGERPRINT_INCOMPLETE = "pending_fingerprint_incomplete"
CODE_FAMILY_EXISTS = semantic_decisions.CODE_FAMILY_EXISTS


@contextlib.contextmanager
def _mutating(db: Session):
    """Одна транзакция на маршрут:
    успех коммитит, отказ сервиса откатывает (отказ с `keep` — коммитит) и
    транслирует в `HTTPException`
    через `raise_domain_error`, любое другое исключение откатывает и летит
    дальше — тот же протокол, что `routers/review.py`."""
    try:
        yield
    except (WorkFamilyError, ContextOperationError) as exc:
        db.rollback()
        raise_domain_error(_domain_error(exc))
    except RoutingError as exc:
        db.rollback()
        # Без кода — тем же путём, что и `raise_domain_error` уже обрабатывает
        # отказы без кода: `detail` НЕКОДИРОВАННЫМ текстом (см. докстринг
        # модуля).
        raise_domain_error(DomainError(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)))
    except DecisionConflict as exc:
        # Отказ с `keep` оставляет запись сервиса (обновлённый набор задержанного
        # задания): коммит вместо отката, 409 отдаёт `_deciding`.
        if exc.keep:
            db.commit()
        else:
            db.rollback()
        raise
    except FamilyLockMismatch as exc:
        db.rollback()
        raise_domain_error(
            DomainError(
                status.HTTP_409_CONFLICT, str(exc), code=CODE_FAMILY_LOCK_MISMATCH,
                context={"context_ids": list(exc.context_ids)},
            )
        )
    except family_discovery.DiscoveryError as exc:
        db.rollback()
        raise_domain_error(
            DomainError(_status_for_code(exc.code), str(exc), code=exc.code)
        )
    except AutoAcceptError as exc:
        # Порог не задан и «состояние изменилось после показа» — состояние
        # сервера, а не ввод: оба `409`.
        db.rollback()
        raise_domain_error(DomainError(status.HTTP_409_CONFLICT, str(exc), code=exc.code))
    except DomainError as exc:
        # Кодированные отказы «Журнала ИИ» (`crud/ai_journal.py`): статус несёт сама ошибка.
        db.rollback()
        raise_domain_error(exc)
    except Exception:
        db.rollback()
        raise
    else:
        db.commit()


#: Код `404` для `LookupError` сервисов решений («не найдено»).
CODE_NOT_FOUND = "not_found"


@contextlib.contextmanager
def _deciding(db: Session):
    """`_mutating` для решений над очередью предложений: дополнительно переводит
    `DecisionConflict` в `409` с кодом (у `family_exists` — с `family_id`, он
    может быть `null`) и `LookupError` (предложение, задание или пачка не
    найдены) в `404`. Откат (или, для отказа с `keep`, коммит) уже сделал
    внутренний `_mutating`."""
    try:
        with _mutating(db):
            yield
    except DecisionConflict as exc:
        context = (
            {"family_id": exc.family_id} if exc.code == semantic_decisions.CODE_FAMILY_EXISTS else {}
        )
        raise_domain_error(
            DomainError(status.HTTP_409_CONFLICT, str(exc), code=exc.code, context=context)
        )
    except LookupError as exc:
        if isinstance(exc, KeyError | IndexError):
            # Это дефект кода, а не «предложение не найдено»: не маскировать под 404.
            raise
        raise_domain_error(DomainError(status.HTTP_404_NOT_FOUND, str(exc), code=CODE_NOT_FOUND))


def _read_domain_errors(fn, /, *args, **kwargs):
    """Обёртка ЧТЕНИЯ (не пишет, коммит/rollback не нужны): переводит те же
    три исключения в `HTTPException` — используется маршрутом
    `transfer-proposal` и КАЖДЫМ маршрутом, читающим `context_card` (сам
    `GET /contexts/{id}` и мутации вида/роли/семьи, отдающие карточку ПОСЛЕ
    своего `_mutating(db)`): цикл разделов, обнаруженный при построении
    `member_paths` (`chapter_paths`, `services/context_routing.py`), тем
    самым переводится в доменную `422` там же, где угодно читается карточка."""
    try:
        return fn(*args, **kwargs)
    except (WorkFamilyError, ContextOperationError) as exc:
        raise_domain_error(_domain_error(exc))
    except RoutingError as exc:
        raise_domain_error(DomainError(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)))


# ---------------------------------------------------------------------------
#  Сериализация
# ---------------------------------------------------------------------------

def _serialize_family(db: Session, family_id: int) -> dict:
    """Ответ мутации семьи — той же формы, что строка списка (`GET
    /families`, `crud/semantic.py::list_families`): `unit_code` и
    `context_count` читаются заново (мутация уже закоммичена к этому
    вызову), а не берутся с ORM-объекта, на котором их нет."""
    row = crud_semantic.get_family_row(db, family_id=family_id)
    assert row is not None, f"семья {family_id} исчезла между мутацией и сериализацией ответа"
    return row


def _serialize_transfer_proposal(proposal) -> dict | None:
    if proposal is None:
        return None
    return {
        "position_item_id": proposal.position_item_id,
        "current_context_id": proposal.current_context_id,
        "proposed_bucket_id": proposal.proposed_bucket_id,
        "proposed_context_id": proposal.proposed_context_id,
        "effective_category_id": proposal.effective_category_id,
    }


# ---------------------------------------------------------------------------
#  Тела запросов
# ---------------------------------------------------------------------------

class CreateFamilyRequest(BaseModel):
    title: str = Field(min_length=1)
    unit_name: str | None = None
    definition: str | None = None
    family_category_id: int | None = None


class UpdateFamilyRequest(BaseModel):
    """`unit_name`: спека §2.10
    описывает правку единицы семьи как операцию экрана («недоступна, пока
    привязки есть, и подпись называет их число»), а Task 12 не заводила ей
    отдельного маршрута из восемнадцати — эта задача не меняет их множество
    (план, задача 12, «Утверждения»: набор путей проверяется целиком), так
    правка единицы едет ЭТИМ же `PATCH`. `unit_name` отсутствует в теле и
    `unit_name` присутствует со значением `null` — РАЗНЫЕ входы (`не
    трогать` vs `снять единицу`); маршрут различает их через
    `model_fields_set`, не через `unit_name is None`."""

    title: str | None = None
    definition: str | None = None
    unit_name: str | None = None
    #: Как `definition` и `unit_name`: отсутствие поля и явный `null` РАЗЛИЧИМЫ
    #: (`model_fields_set`) — «не трогать» против «снять категорию» (у активной
    #: семьи снять нельзя, `clear_category_active`).
    family_category_id: int | None = None


class ZoneRequiredRequest(BaseModel):
    zone_required: bool


class CreateCategoryRequest(BaseModel):
    """Пустоту и пробельность имени и определения проверяет сервис
    (`category_blank_title`/`category_blank_definition`, `422` с кодом)."""

    title: str
    definition: str


class UpdateCategoryRequest(BaseModel):
    """Отсутствующее поле — «не трогать»; пустое значение — отказ сервиса."""

    title: str | None = None
    definition: str | None = None


class MergeFamilyRequest(BaseModel):
    target_family_id: int


class ConfirmKindRequest(BaseModel):
    kind: SemanticKind | None = None
    #: Обратный переход `CONFIRMED → SUGGESTED` (спека §2.5, таблица
    #: переходов) — тем же маршрутом, что и подтверждение: `True` зовёт
    #: `unconfirm_kind` (вид пересчитывается правилом), `kind` в этом случае
    #: не участвует.
    unconfirm: bool = False


class SetNameRoleRequest(BaseModel):
    role: NameRole


class AssignFamilyRequest(BaseModel):
    family_id: int | None = None


class RangeBody(BaseModel):
    """Границы диапазона параметра. Числа — только строками (`Decimal`, как деньги
    проекта): число JSON проходит через `float` до проверки точности, поэтому
    валидация его отклоняет."""

    start: str
    stop: str
    step: str


class SchemaParameterEdit(BaseModel):
    """Параметр в теле правки схемы (спека 3в §2.5): `ordinal = null` — новый."""

    ordinal: int | None = None
    name: str
    role: ParameterRole = ParameterRole.main
    value_kind: ParameterValueKind = ParameterValueKind.exact
    closed: bool = False
    values: list[str] = Field(default_factory=list)
    range: RangeBody | None = None
    #: «Можно отпустить» (спека лестницы аналогов §2.6): `null` — не размечен.
    releasable: bool | None = None


class EditSchemaRequest(BaseModel):
    """Предпросмотр правки: полное желаемое состояние активных параметров."""

    parameters: list[SchemaParameterEdit]


class UpdateSchemaRequest(EditSchemaRequest):
    """Сохранение правки: то же тело и `preview_hash` предпросмотра."""

    preview_hash: str


class MergeValuesRequest(BaseModel):
    parameter_id: int
    source_value_id: int
    target_value_id: int


class ResolveOffListRequest(BaseModel):
    """«Слить с…»: нормализованный текст не из списка параметра и значение списка
    (спека 3в §2.7, §2.10)."""

    parameter_id: int
    text_norm: str
    target_value_id: int


class SetPositionKindRequest(BaseModel):
    """`kind` проверяет сервис (`invalid_kind`, `422` с кодом): допустимы только
    `HEADER` и `TRASH`."""

    kind: str


class SplitRulePredicate(BaseModel):
    """Форма `context_routing_rules.predicate` (`services/context_routing.py`,
    `RulePredicate`) — `level` только у `chapter_level_equals`, форму и
    полноту проверяет сам сервис (`evaluate_predicate`, `RoutingError`)."""

    kind: str
    value: str
    level: int | None = None


class SplitContextRequest(BaseModel):
    position_item_ids: list[int] = Field(min_length=1)
    rule: SplitRulePredicate | None = None


class MergeContextRequest(BaseModel):
    target_context_id: int


class ArchiveContextRequest(BaseModel):
    new_default_context_id: int | None = None


class MoveMembersRequest(BaseModel):
    position_item_ids: list[int] = Field(min_length=1)
    target_context_id: int
    reason: str


class AcceptTransferRequest(BaseModel):
    expected_category_id: int | None = None


class AcceptTargetDecisionRequest(BaseModel):
    position_item_ids: list[int] = Field(min_length=1)


class StaleGroupTransferRequest(BaseModel):
    """Тело пакетного переноса устаревшей группы (спека §2.6, §2.8 п. 4,
    редакция 3): `chapter_item_ids` — РАЗДЕЛЫ группы (текст пути сливает
    разделы разных смет в одну группу экрана, `member_paths`/`stale_groups`,
    `crud/semantic.py`) — `null` — группа «без раздела» (то же значение, что
    несёт строка внимания экрана), а не «весь контекст» — второго смысла у
    `null` здесь нет, в отличие от `GroupSelector` чтения членств группы;
    пустой список — структурно бессмысленный вход (группа без разделов, не
    «без раздела вовсе») — `422`."""

    chapter_item_ids: list[int] | None
    expected_category_id: int | None

    @field_validator("chapter_item_ids")
    @classmethod
    def _chapter_item_ids_not_empty_list(cls, value: list[int] | None) -> list[int] | None:
        if value is not None and len(value) == 0:
            raise ValueError(
                "chapter_item_ids: пустой список запрещён; null — группа «без раздела»."
            )
        return value


# ---------------------------------------------------------------------------
#  Семьи
# ---------------------------------------------------------------------------

def _category_filter(value: str | None) -> int | Literal["none"] | None:
    """Фильтр `family_category_id`: число — id категории, `none` — семьи без
    категории; остальное — `422` некодированным текстом."""
    if value is None or value == "none":
        return value
    try:
        return int(value)
    except ValueError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "family_category_id: ожидается id категории или «none».",
        ) from None


@router.get("/families")
def list_families_route(
    status_: Literal["draft", "active", "archived"] | None = Query(default=None, alias="status"),
    unit_id: int | None = Query(default=None),
    family_category_id: str | None = Query(default=None),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return {
        "items": crud_semantic.list_families(
            db,
            status=status_,
            unit_id=unit_id,
            family_category_id=_category_filter(family_category_id),
        )
    }


@router.get("/unit-busy-jobs")
def unit_busy_jobs_route(
    unit_name: str | None = Query(default=None),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Единица по введённому имени (как её разрешит правка семьи) и число живых заданий
    предложений этой единицы — для предупреждения о сбросе перезапроса при смене единицы."""
    return crud_semantic.unit_busy_lookup(db, unit_name=unit_name)


@router.post("/families", status_code=status.HTTP_201_CREATED)
def create_family_route(
    body: CreateFamilyRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        family = work_families.create_family(
            db, title=body.title, unit_name=body.unit_name, definition=body.definition,
            actor_id=admin.id, family_category_id=body.family_category_id,
        )
    return _serialize_family(db, family.id)


@router.patch("/families/{family_id}")
def update_family_route(
    family_id: int,
    body: UpdateFamilyRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        # `definition` — та же дисциплина, что `unit_name`: отсутствие поля в
        # теле и явный `null` РАЗЛИЧИМЫ (`work_families.UNSET` — «не
        # трогать», иначе «явный вход», доменное решение о нём — внутри
        # `update_family`).
        definition_kwargs: dict[str, object] = {}
        if "definition" in body.model_fields_set:
            definition_kwargs["definition"] = body.definition
        if "family_category_id" in body.model_fields_set:
            definition_kwargs["family_category_id"] = body.family_category_id
        family = work_families.update_family(
            db, family_id=family_id, title=body.title, actor_id=admin.id, **definition_kwargs,
        )
        if "unit_name" in body.model_fields_set:
            family = work_families.set_unit(
                db, family_id=family_id, unit_name=body.unit_name, actor_id=admin.id
            )
    return _serialize_family(db, family.id)


@router.post("/families/{family_id}/activate")
def activate_family_route(
    family_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        family = work_families.activate_family(db, family_id=family_id, actor_id=admin.id)
    return _serialize_family(db, family.id)


@router.post("/families/{family_id}/archive")
def archive_family_route(
    family_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        family = work_families.archive_family(db, family_id=family_id, actor_id=admin.id)
    return _serialize_family(db, family.id)


@router.put("/families/{family_id}/zone-required")
def set_zone_required_route(
    family_id: int,
    body: ZoneRequiredRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Флажок семьи «зона обязательна» (спека зоны как предпочтения §4 п. 2)."""
    with _mutating(db):
        work_families.set_zone_required(
            db, family_id=family_id, value=body.zone_required, actor_id=admin.id
        )
    return _serialize_family(db, family_id)


@router.post("/families/{family_id}/merge")
def merge_families_route(
    family_id: int,
    body: MergeFamilyRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        work_families.merge_families(
            db, source_family_id=family_id, target_family_id=body.target_family_id,
            actor_id=admin.id,
        )
    # Ответ — строка ЦЕЛЕВОЙ (пережившей) семьи, той же формы, что список:
    # источник ушёл в архив, дальнейшая работа продолжается с целью.
    return _serialize_family(db, body.target_family_id)


# ---------------------------------------------------------------------------
#  Справочник категорий семей (спека 3б §2.9, §2.12)
# ---------------------------------------------------------------------------

def _serialize_category(db: Session, category_id: int) -> dict:
    row = crud_semantic.get_family_category_row(db, category_id=category_id)
    assert row is not None, f"категория {category_id} исчезла между мутацией и сериализацией"
    return row


# ---------------------------------------------------------------------------
#  Связи семей (спека справочных аналогов §2.16)
# ---------------------------------------------------------------------------

@router.get("/families/{family_id}/links")
def family_links_route(
    family_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Связи семьи, развёрнутые от неё; читают все. Чтение не пишет."""
    try:
        return {"items": family_links.family_links_view(db, family_id)}
    except DomainError as exc:
        raise_domain_error(exc)


@router.post("/family-links", status_code=status.HTTP_201_CREATED)
def create_family_link_route(
    body: LinkInput,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        link_id = family_links.create_link(db, body=body, actor_id=admin.id)
    return {"id": link_id}


@router.put("/family-links/{link_id}")
def update_family_link_route(
    link_id: int,
    body: LinkInput,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        family_links.update_link(db, link_id, body=body, actor_id=admin.id)
    return {"id": link_id}


@router.delete("/family-links/{link_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_family_link_route(
    link_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        family_links.delete_link(db, link_id)


@router.get("/family-categories")
def list_family_categories_route(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return {"items": crud_semantic.list_family_categories(db)}


@router.post("/family-categories", status_code=status.HTTP_201_CREATED)
def create_family_category_route(
    body: CreateCategoryRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        category = family_categories.create_category(
            db, title=body.title, definition=body.definition, actor_id=admin.id
        )
    return _serialize_category(db, category.id)


@router.patch("/family-categories/{category_id}")
def update_family_category_route(
    category_id: int,
    body: UpdateCategoryRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        fields: dict[str, object] = {}
        if "title" in body.model_fields_set:
            fields["title"] = body.title
        if "definition" in body.model_fields_set:
            fields["definition"] = body.definition
        family_categories.update_category(
            db, category_id=category_id, actor_id=admin.id, **fields
        )
    return _serialize_category(db, category_id)


@router.delete("/family-categories/{category_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_family_category_route(
    category_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        family_categories.delete_category(db, category_id=category_id, actor_id=admin.id)


# ---------------------------------------------------------------------------
#  Контексты — очередь и карточка
# ---------------------------------------------------------------------------

@router.get("/contexts")
def list_contexts_route(
    catalog_query: str | None = Query(default=None),
    work_category_id: int | None = Query(default=None),
    work_family_id: int | None = Query(default=None),
    semantic_kind: SemanticKind | None = Query(default=None),
    name_role: NameRole | None = Query(default=None),
    semantic_state: SemanticState | None = Query(default=None),
    has_stale_members: bool | None = Query(default=None),
    has_conflicting_members: bool | None = Query(default=None),
    has_no_members: bool | None = Query(default=None),
    variant_state: Literal["with", "without"] | None = Query(default=None),
    pending: bool | None = Query(default=None),
    split_hint: bool | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(default=0, ge=0),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    filters = crud_semantic.ContextFilters(
        catalog_query=catalog_query,
        work_category_id=work_category_id,
        work_family_id=work_family_id,
        semantic_kind=semantic_kind.value if semantic_kind is not None else None,
        name_role=name_role.value if name_role is not None else None,
        semantic_state=semantic_state.value if semantic_state is not None else None,
        has_stale_members=has_stale_members,
        has_conflicting_members=has_conflicting_members,
        has_no_members=has_no_members,
        variant_state=variant_state,
        pending=pending,
        split_hint=split_hint,
    )
    return crud_semantic.list_contexts(db, filters=filters, limit=limit, offset=offset)


@router.get("/contexts/{context_id}")
def context_card_route(
    context_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    card = _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)
    if card is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Контекст {context_id} не найден.")
    return card


def _group_selector(
    chapter_item_id: list[int] | None, no_chapter: bool
) -> crud_semantic.GroupSelector:
    """`chapter_item_id` — параметр запроса ПОВТОРЯЕТСЯ (редакция 3, спека
    §2.8 п. 2, 3): группа экрана — текст пути, и её галочка обязана раскрыть
    позиции ВСЕХ разделов, чей путь совпал (`member_paths.chapter_item_ids`),
    а не одного. Непустой `chapter_item_id` и `no_chapter=True` вместе —
    противоречие («разделы X, Y…» и «без раздела» разом невозможны, спека
    §2.8 п. 3) — `422` НЕКОДИРОВАННЫМ текстом, тем же путём, что и другие
    структурно неверные входы этого роутера (например, `split` с битым
    правилом)."""
    chapter_item_ids = tuple(chapter_item_id) if chapter_item_id else ()
    if chapter_item_ids and no_chapter:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "chapter_item_id и no_chapter=true нельзя передавать одновременно.",
        )
    return crud_semantic.GroupSelector(chapter_item_ids=chapter_item_ids, no_chapter=no_chapter)


@router.get("/contexts/{context_id}/members")
def list_group_members_route(
    context_id: int,
    chapter_item_id: list[int] | None = Query(default=None),
    no_chapter: bool = Query(default=False),
    state: crud_semantic.GroupState = Query(default="all"),
    limit: int = Query(default=50, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(default=0, ge=0),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Постраничный список членств ОДНОЙ группы контекста (спека §2.8 п. 3,
    редакция 3): галочка группы карточки раскрывает её позиции ИМЕННО этим
    запросом, а не обрезанным списком карточки. `chapter_item_id` повторяется
    — группа из нескольких разделов, отбираются позиции ЛЮБОГО из них. Без
    `chapter_item_id`/`no_chapter` — группа «весь контекст»."""
    selector = _group_selector(chapter_item_id, no_chapter)
    result = crud_semantic.list_group_members(
        db, context_id=context_id, selector=selector, state=state, limit=limit, offset=offset,
    )
    if result is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Контекст {context_id} не найден.")
    return result


@router.get("/contexts/{context_id}/member-ids")
def list_group_member_ids_route(
    context_id: int,
    chapter_item_id: list[int] | None = Query(default=None),
    no_chapter: bool = Query(default=False),
    state: crud_semantic.GroupState = Query(default="all"),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Полный список id членств группы, БЕЗ обрезки и без `limit`/`offset`
    (спека §2.8 п. 3, редакция 3 — `chapter_item_id` повторяется): тот же
    набор, что галочка группы передаёт целиком в «Разделить…»/«Перенести…»."""
    selector = _group_selector(chapter_item_id, no_chapter)
    result = crud_semantic.list_group_member_ids(
        db, context_id=context_id, selector=selector, state=state,
    )
    if result is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Контекст {context_id} не найден.")
    return result


# ---------------------------------------------------------------------------
#  Контексты — операции
# ---------------------------------------------------------------------------

@router.post("/contexts/{context_id}/kind")
def confirm_kind_route(
    context_id: int,
    body: ConfirmKindRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        if body.unconfirm:
            work_families.unconfirm_kind(db, context_id=context_id, actor_id=admin.id)
        else:
            work_families.confirm_kind(
                db, context_id=context_id, kind=body.kind.value if body.kind is not None else None,
                actor_id=admin.id,
            )
    # Мутация уже закоммичена строкой выше (`_mutating(db)` вышел без
    # исключения) — отказ ниже описывает ТОЛЬКО чтение карточки для ответа
    # (цикл разделов в `member_paths`), не саму мутацию: она остаётся в силе,
    # даже когда клиент получает 422 вместо тела карточки.
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.post("/contexts/{context_id}/name-role")
def set_name_role_route(
    context_id: int,
    body: SetNameRoleRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        work_families.set_name_role(
            db, context_id=context_id, role=body.role.value, actor_id=admin.id
        )
    # Та же дисциплина, что у `confirm_kind_route`: мутация уже закоммичена,
    # отказ ниже — только о чтении карточки, не о смене роли.
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.post("/contexts/{context_id}/family")
def assign_family_route(
    context_id: int,
    body: AssignFamilyRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    # Единая точка смены семьи: контекст без варианта получает семью сразу
    # (`assigned`), с вариантом — ожидающее назначение (`pending`), та же семья —
    # `unchanged`; `family_id: null` снимает семью вместе с вариантом и ожиданием.
    with _mutating(db):
        outcome = family_change.request_family_change(
            db, context_id=context_id, family_id=body.family_id, actor_id=admin.id,
            source="manual",
        )
    return {
        "outcome": outcome.kind,
        "context_id": outcome.context_id,
        "family_id": outcome.family_id,
        "superseded_suggestion_id": outcome.superseded_suggestion_id,
        "pending_at": outcome.pending_at,
    }


class NewFamilyRequest(BaseModel):
    title: str
    definition: str
    family_category_id: int


@router.post("/contexts/{context_id}/new-family")
def new_family_route(
    context_id: int,
    body: NewFamilyRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Перенос контекста в новую семью (единица — единица строки каталога контекста) одной
    транзакцией: создать, активировать, запросить смену. Исход — `pending` (у контекста с
    вариантом) либо `assigned`; при любом отказе не остаётся ничего."""
    with _mutating(db):
        try:
            family_id, outcome = family_change.create_family_and_move(
                db, context_id=context_id, title=body.title, definition=body.definition,
                family_category_id=body.family_category_id, actor_id=admin.id,
            )
        except family_change.NewFamilyInputError as exc:
            raise_domain_error(DomainError(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)))
        except WorkFamilyError as exc:
            if exc.code != work_families.REFUSE_DUPLICATE_ACTIVE_FAMILY:
                raise
            raise_domain_error(
                DomainError(
                    status.HTTP_409_CONFLICT, "такая семья уже есть", code=CODE_FAMILY_EXISTS,
                    context={"family_id": getattr(exc, "duplicate_family_id", None)},
                )
            )
    return {
        "family_id": family_id,
        "outcome": outcome.kind,
        "pending_at": outcome.pending_at,
    }


@router.post("/contexts/{context_id}/pin")
def pin_context_route(
    context_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Закрепить» назначение семьи (спека пересмотра семей §5.2)."""
    with _mutating(db):
        family_pins.pin_context(db, context_id=context_id, actor_id=admin.id)
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.delete("/contexts/{context_id}/pin")
def unpin_context_route(
    context_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Открепить»: правило публикации применяется к текущему точному ответу сразу."""
    with _mutating(db):
        family_pins.unpin_context(
            db, context_id=context_id, actor_id=admin.id, settings=app_settings
        )
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.delete("/contexts/{context_id}/family-bans/{family_id}")
def remove_family_ban_route(
    context_id: int,
    family_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Снять запрет» ИИ назначать семью контексту (спека §5.4)."""
    with _mutating(db):
        removed = family_pins.remove_ban(
            db, context_id=context_id, family_id=family_id, actor_id=admin.id
        )
        if not removed:
            raise WorkFamilyError(
                family_pins.REFUSE_BAN_NOT_FOUND,
                f"запрета семьи {family_id} у контекста {context_id} нет",
                context_id=context_id, family_id=family_id,
            )
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.delete("/contexts/{context_id}/pending-family")
def cancel_pending_family_route(
    context_id: int,
    expected_family_id: int | None = Query(default=None),
    expected_at: dt.datetime | None = Query(default=None),
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Без параметров — прежняя отмена. С `expected_family_id` и `expected_at` (оба) — только
    того ожидания, которое оператор видел: иначе `409 pending_changed`."""
    expected: family_change.PendingFingerprint | None = None
    if (expected_family_id is None) != (expected_at is None):
        raise_domain_error(
            DomainError(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "отпечаток ожидания: нужны оба параметра, expected_family_id и expected_at",
                code=CODE_PENDING_FINGERPRINT_INCOMPLETE,
            )
        )
    if expected_family_id is not None and expected_at is not None:
        if expected_at.tzinfo is None:
            expected_at = expected_at.replace(tzinfo=dt.UTC)
        expected = family_change.PendingFingerprint(expected_family_id, expected_at)
    with _mutating(db):
        family_change.cancel_pending_family(
            db, context_id=context_id, actor_id=admin.id, expected=expected
        )
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.post("/contexts/{context_id}/not-work")
def mark_not_work_route(
    context_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        work_variants.mark_context_not_work(db, context_id=context_id, actor_id=admin.id)
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.post("/contexts/{context_id}/reopen")
def reopen_context_route(
    context_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Вернуть в разбор» контекста «не работа» человека (спека 3б §2.8)."""
    with _mutating(db):
        work_variants.reopen_context(db, context_id=context_id, actor_id=admin.id)
    return _read_domain_errors(crud_semantic.context_card, db, context_id=context_id)


@router.post("/contexts/{context_id}/split")
def split_context_route(
    context_id: int,
    body: SplitContextRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    rule = body.rule.model_dump(exclude_none=True) if body.rule is not None else None
    with _mutating(db):
        result = context_operations.split_context(
            db, context_id=context_id, position_item_ids=body.position_item_ids, rule=rule,
            actor_id=admin.id,
        )
    return {
        "new_context_id": result.new_context_id,
        "moved_members": result.moved_members,
        "rule_id": result.rule_id,
        "default_replaced": result.default_replaced,
    }


@router.post("/contexts/{context_id}/merge")
def merge_contexts_route(
    context_id: int,
    body: MergeContextRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        moved = context_operations.merge_contexts(
            db, source_context_id=context_id, target_context_id=body.target_context_id,
            actor_id=admin.id,
        )
    return {"source_context_id": context_id, "target_context_id": body.target_context_id, "moved_members": moved}


@router.post("/contexts/{context_id}/archive")
def archive_context_route(
    context_id: int,
    body: ArchiveContextRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        context_operations.archive_context(
            db, context_id=context_id, new_default_context_id=body.new_default_context_id,
            actor_id=admin.id,
        )
    return {"context_id": context_id, "archived": True}


@router.post("/contexts/{context_id}/stale-groups/transfer")
def transfer_stale_group_route(
    context_id: int,
    body: StaleGroupTransferRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Пакетный перенос устаревшей группы одной строки внимания (спека §2.6,
    §2.8 п. 4, редакция 3): группа — `chapter_item_ids` (разделы группы,
    `null` — без раздела, пустой список отвергнут `StaleGroupTransferRequest`
    валидатором), `expected_category_id` — статья, которую оператор видел в
    строке внимания. Ответ несёт результат по КАЖДОЙ позиции пакета;
    частичный отказ — законный `200`, не ошибка (пачка не атомарна,
    `context_operations.transfer_stale_group`)."""
    with _mutating(db):
        result = context_operations.transfer_stale_group(
            db, context_id=context_id,
            chapter_item_ids=(
                tuple(body.chapter_item_ids) if body.chapter_item_ids is not None else None
            ),
            expected_category_id=body.expected_category_id, actor_id=admin.id,
        )
    return {
        "results": [
            {
                "position_item_id": item.position_item_id,
                "outcome": item.outcome,
                "target_context_id": item.target_context_id,
                "error_code": item.error_code,
                "message": item.message,
            }
            for item in result.results
        ],
        "moved": result.moved,
        "refused": result.refused,
    }


# ---------------------------------------------------------------------------
#  Членства
# ---------------------------------------------------------------------------

@router.post("/members/move")
def move_members_route(
    body: MoveMembersRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        moved = context_operations.move_members(
            db, position_item_ids=body.position_item_ids, target_context_id=body.target_context_id,
            actor_id=admin.id, reason=body.reason,
        )
    return {"target_context_id": body.target_context_id, "moved_members": moved}


@router.get("/members/{position_item_id}/transfer-proposal")
def transfer_proposal_route(
    position_item_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Только чтение (план, задача 12, «Утверждения»): ничего не пишет и не
    коммитит. `404`/доменный отказ, если у позиции нет членства вовсе —
    `ContextOperationError(REFUSE_INVALID_MEMBERSHIP)` сервиса переводится в
    `422` через `_read_domain_errors`; `CURRENT`-членство (переносить
    нечего) — законный ответ `proposal: null`, не отказ."""
    proposal = _read_domain_errors(
        context_operations.transfer_proposal, db, position_item_id=position_item_id
    )
    return {"position_item_id": position_item_id, "proposal": _serialize_transfer_proposal(proposal)}


@router.post("/members/{position_item_id}/transfer")
def accept_transfer_route(
    position_item_id: int,
    body: AcceptTransferRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        moved = context_operations.accept_transfer(
            db, position_item_id=position_item_id, expected_category_id=body.expected_category_id,
            actor_id=admin.id,
        )
    return {"position_item_id": position_item_id, "moved_members": moved}


@router.post("/members/accept-target-decision")
def accept_target_decision_route(
    body: AcceptTargetDecisionRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        updated = context_operations.accept_target_decision(
            db, position_item_ids=body.position_item_ids, actor_id=admin.id
        )
    return {"updated_members": updated}


# ---------------------------------------------------------------------------
#  Экран «Предложения»: тела запросов
# ---------------------------------------------------------------------------

class ConfirmSuggestionsRequest(BaseModel):
    suggestion_ids: list[int] = Field(min_length=1)


class OtherFamilyRequest(BaseModel):
    family_id: int


class CreateFamilyFromSuggestionRequest(BaseModel):
    title: str
    definition: str
    #: Категория обязательна (спека 3б §2.9, решение 10): без неё — `422`.
    family_category_id: int


class PrivacyMatchIn(BaseModel):
    text: str
    kind: str
    where: str


class PrivacyDecisionRequest(BaseModel):
    """`shown_matches` — набор совпадений, который экран показал: сервис
    сверяет его с текущей проверкой и при расхождении отвечает `409`."""

    shown_matches: list[PrivacyMatchIn]


class UnitPrivacyReleaseRequest(BaseModel):
    """`unit_id` обязателен и допускает `null` («задания без единицы»): нет ключа —
    `422`, чтобы «забыли передать» не читалось как «без единицы»."""

    unit_id: int | None
    shown_matches: list[PrivacyMatchIn]


class UnitReaskPreviewRequest(BaseModel):
    """`unit_id`: как в `UnitPrivacyReleaseRequest` — обязателен, `null` допустим."""

    unit_id: int | None


class UnitReaskRequest(BaseModel):
    unit_id: int | None
    preview_hash: str


class DiscoveryPreviewRequest(BaseModel):
    """`unit_id` обязателен и допускает `null` («без единицы»), как у перезапроса."""

    unit_id: int | None


class DiscoveryLaunchRequest(BaseModel):
    unit_id: int | None
    preview_hash: str


class PreviewHashRequest(BaseModel):
    preview_hash: str


class DraftEditRequest(BaseModel):
    """Правка черновика: переданные поля меняются, непереданные нет."""
    title: str | None = None
    definition: str | None = None
    family_category_id: int | None = None

    @field_validator("family_category_id")
    @classmethod
    def _category_not_null(cls, value: int | None) -> int | None:
        if value is None:
            raise ValueError("категорию можно сменить, но не снять")
        return value


class CategoryPairIn(BaseModel):
    family_id: int
    family_category_id: int


class ActivateRequest(BaseModel):
    """Отмеченное на экране черновиков: сервер получает списки (спека 3б §2.5)."""
    draft_ids: list[int] = Field(default_factory=list)
    not_work_context_ids: list[int] = Field(default_factory=list)
    family_categories: list[CategoryPairIn] = Field(default_factory=list)


class DraftMergeRequest(BaseModel):
    target_draft_id: int | None = None
    target_family_id: int | None = None

    @model_validator(mode="after")
    def _exactly_one_target(self) -> DraftMergeRequest:
        if (self.target_draft_id is None) == (self.target_family_id is None):
            raise ValueError("нужна ровно одна цель: target_draft_id или target_family_id")
        return self


def _shown(matches: list[PrivacyMatchIn]) -> list[dict]:
    return [match.model_dump() for match in matches]


def _serialize_preview(preview: semantic_decisions.Preview) -> dict:
    result = {
        "context_count": preview.context_count,
        "reserve_usd": crud_semantic_queue.money_str(preview.reserve_usd),
        "expected_cached_usd": crud_semantic_queue.money_str(preview.expected_cached_usd),
        "preview_hash": preview.preview_hash,
    }
    if preview.kept is not None:  # только оценка «Ревизия единицы»
        result["kept"] = preview.kept
    return result


def _serialize_reconcile(report) -> dict:
    """Прежняя форма отчёта сверки: служебные поля волн (`suggestion_enqueued_ids`,
    `suggestion_request_hashes`, `wave_id`) наружу не идут; `wave_id` добавляет «Ревизия единицы»."""
    result = dataclasses.asdict(report)
    for name in ("suggestion_enqueued_ids", "suggestion_request_hashes", "wave_id"):
        result.pop(name, None)
    return result


# ---------------------------------------------------------------------------
#  Экран «Предложения»: чтение
# ---------------------------------------------------------------------------

@router.get("/suggestions")
def list_suggestions_route(
    queue: Literal["list", "new", "change"] = Query(default="list"),
    unit: str | None = Query(default=None),
    band: Literal["high", "mid", "low"] | None = Query(default=None),
    multi_owner: bool = Query(default=False),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """`unit`: id единицы либо `none` (контексты без единицы); нет параметра — все
    единицы; иное значение — `422`."""
    unit_filter: crud_semantic_queue.UnitFilter
    if unit is None:
        unit_filter = None
    elif unit == crud_semantic_queue.UNIT_NONE:
        unit_filter = crud_semantic_queue.UNIT_NONE
    elif unit.isascii() and unit.isdigit():
        unit_filter = int(unit)
    else:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "unit: ожидается id единицы или `none` (контексты без единицы).",
        )
    return crud_semantic_queue.list_suggestions(
        db, queue=queue, unit_id=unit_filter, band=band, multi_owner_only=multi_owner
    )


@router.get("/jobs")
def list_jobs_route(
    status_: Literal["error", "privacy_hold"] = Query(alias="status"),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return crud_semantic_queue.list_jobs(db, status=status_)


@router.get("/status")
def queue_status_route(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    # Дорогие части — из кэша (долг №57); функцию зовём через модуль в момент
    # вызова, чтобы тест мог подменить её счётчиком.
    heavy = status_cache.get(lambda: crud_semantic_queue.heavy_status_parts(db))
    return crud_semantic_queue.queue_status(db, heavy=heavy)


# ---------------------------------------------------------------------------
#  Волны пересмотра семей (спека пересмотра семей §6.4, §6.5, §6.7)
# ---------------------------------------------------------------------------

class WaveRollbackRequest(BaseModel):
    """Подтверждение отката: хэш набора из предпросмотра."""
    model_config = ConfigDict(extra="forbid")

    preview_hash: str


@router.get("/waves/{wave_id}")
def wave_summary_route(
    wave_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Сводка волны без кэша (`WaveSummary`); нет волны — `404 wave_not_found`."""
    try:
        return family_waves.wave_summary(db, wave_id)
    except DomainError as exc:
        raise_domain_error(exc)


@router.post("/waves/{wave_id}/start-now")
def wave_start_now_route(
    wave_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Начать сейчас»: ждущая волна получает `due_at = now()`; не ждущая — `409
    wave_not_waiting`. Ответ — сводка волны."""
    with _mutating(db):
        family_waves.start_wave_now(db, wave_id, actor_id=admin.id)
        summary = family_waves.wave_summary(db, wave_id)
    return summary


@router.post("/waves/{wave_id}/rollback/preview")
def wave_rollback_preview_route(
    wave_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Предпросмотр отката: `{undone, locked_human, locked_later_ai, locked_state_changed,
    preview_hash}`; волна занята — `409 wave_rollback_busy` с `reason` и `count`."""
    try:
        return family_waves.rollback_preview(db, wave_id)
    except DomainError as exc:
        raise_domain_error(exc)


@router.post("/waves/{wave_id}/rollback")
def wave_rollback_route(
    wave_id: int,
    body: WaveRollbackRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Откат волны по хэшу предпросмотра: `{undone, locked_human, locked_later_ai,
    locked_state_changed}`; набор изменился — `409 preview_changed`."""
    with _mutating(db):
        result = family_waves.rollback_wave(
            db, wave_id, preview_hash=body.preview_hash, actor_id=admin.id
        )
    return result


# ---------------------------------------------------------------------------
#  Очередь «Зоны» (лестница аналогов, спека §2.17)
# ---------------------------------------------------------------------------

class SectionChainZoneRequest(BaseModel):
    """Решение администратора. `zone` — строка, а не закрытый `Literal`: неверная зона
    отвечает кодированным `422 invalid_zone`, а не безымянной ошибкой схемы."""

    zone: str


@router.get("/section-chains")
def list_section_chains_route(
    filter_: Literal["disputed", "undetermined", "rule", "model", "human", "all"] = Query(
        default="disputed", alias="filter"
    ),
    q: str | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return crud_section_chains.list_chains(db, filter=filter_, q=q, page=page)


@router.get("/section-chains/{chain_id}")
def get_section_chain_route(
    chain_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Одна цепочка в форме элемента списка (карточка входа по ссылке «ждёт решения»).
    Только чтение: коммита и отката нет."""
    try:
        return crud_section_chains.get_chain(db, chain_id)
    except DomainError as exc:
        raise_domain_error(exc)


@router.post("/section-chains/accept-all")
def accept_all_section_chains_route(
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Принять все конкретные предложения модели по зонам; «не знаю» остаётся в очереди.
    Коммиты — в `crud` (пачками)."""
    return crud_section_chains.accept_all_zones(db, actor_id=admin.id)


@router.put("/section-chains/{chain_id}/zone", status_code=status.HTTP_204_NO_CONTENT)
def decide_section_chain_zone_route(
    chain_id: int,
    body: SectionChainZoneRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Решение человека: зона с источником `human`, предложение снято. Транзакция на
    роутере: коммит на успехе, откат на отказе."""
    try:
        crud_section_chains.decide_zone(db, chain_id, body.zone, actor_id=admin.id)
        db.commit()
    except DomainError as exc:
        db.rollback()
        raise_domain_error(exc)
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------------------
#  Очередь «Можно отпустить» (лестница аналогов, спека §2.6, §2.7, §2.17)
# ---------------------------------------------------------------------------

class ReleasableDecisionRequest(BaseModel):
    """Решение администратора по главному параметру. `request_hash` — отпечаток
    предложения из очереди; без него решение принимается по текущему виду схемы."""

    releasable: bool
    request_hash: str | None = None


@router.get("/releasable-proposals")
def list_releasable_proposals_route(
    page: int = Query(default=1, ge=1),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Действующие предложения «можно отпустить» (по повторному рендеру, не по наличию
    строки): `{items, total}`, по семьям и номерам параметров."""
    everything = releasable_module.current_proposals(db, family_ids=None, page=None)
    start = (page - 1) * releasable_module.PAGE_SIZE
    return {
        "items": [
            {
                "family": {"id": view.family_id, "title": view.family_title},
                "parameter": {"id": view.parameter_id, "name": view.parameter_name},
                "values": list(view.values),
                "releasable": view.releasable,
                "confidence": str(view.confidence),
                "reason": view.reason,
                "request_hash": view.request_hash,
            }
            for view in everything[start:start + releasable_module.PAGE_SIZE]
        ],
        "total": len(everything),
    }


@router.post("/releasable-proposals/accept-all")
def accept_all_releasable_route(
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Принять все действующие предложения как решения человека; устаревшие
    пропускаются. Коммиты — в сервисе (по семье)."""
    return releasable_module.accept_all_proposals(db, actor_id=admin.id)


@router.put(
    "/families/{family_id}/parameters/{parameter_id}/releasable",
    status_code=status.HTTP_204_NO_CONTENT,
)
def decide_releasable_route(
    family_id: int,
    parameter_id: int,
    body: ReleasableDecisionRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Решение человека: `origin = human`, `revision + 1`, предложение снято. Транзакция
    на роутере: коммит на успехе, откат на отказе; `409 proposal_stale` коммитит
    удаление недействующего предложения и отвечает отказом."""
    try:
        releasable_module.decide_releasable(
            db, family_id, parameter_id, body.releasable,
            request_hash=body.request_hash, actor_id=admin.id,
        )
        db.commit()
    except DomainError as exc:
        if exc.code == releasable_module.CODE_PROPOSAL_STALE:
            db.commit()
        else:
            db.rollback()
        raise_domain_error(exc)
    except Exception:
        db.rollback()
        raise


# ---------------------------------------------------------------------------
#  Экран «Предложения»: решения по предложению
# ---------------------------------------------------------------------------

@router.post("/suggestions/confirm")
def confirm_suggestions_route(
    body: ConfirmSuggestionsRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        report = semantic_decisions.confirm_suggestions(
            db, suggestion_ids=body.suggestion_ids, actor_id=admin.id
        )
    return {"confirmed": report.confirmed, "skipped": report.skipped}


@router.post("/suggestions/{suggestion_id}/reject")
def reject_suggestion_route(
    suggestion_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.reject_suggestion(db, suggestion_id=suggestion_id, actor_id=admin.id)
    return {"suggestion_id": suggestion_id, "decision": "rejected"}


@router.post("/suggestions/{suggestion_id}/other-family")
def other_family_route(
    suggestion_id: int,
    body: OtherFamilyRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.assign_other_family(
            db, suggestion_id=suggestion_id, family_id=body.family_id, actor_id=admin.id
        )
    return {"suggestion_id": suggestion_id, "decision": "other_family", "family_id": body.family_id}


@router.post("/suggestions/{suggestion_id}/create-family")
def create_family_from_suggestion_route(
    suggestion_id: int,
    body: CreateFamilyFromSuggestionRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        try:
            family_id = semantic_decisions.create_family_from_suggestion(
                db, suggestion_id=suggestion_id, title=body.title,
                definition=body.definition, family_category_id=body.family_category_id,
                actor_id=admin.id,
            )
        except ValueError as exc:
            raise_domain_error(DomainError(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)))
    return {"suggestion_id": suggestion_id, "decision": "family_created", "family_id": family_id}


# ---------------------------------------------------------------------------
#  Экран «Предложения»: задания
# ---------------------------------------------------------------------------

@router.post("/jobs/{job_id}/retry")
def retry_job_route(
    job_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.retry_job(db, job_id=job_id, actor_id=admin.id)
    return {"job_id": job_id, "status": "pending"}


@router.post("/jobs/{job_id}/privacy-release")
def privacy_release_route(
    job_id: int,
    body: PrivacyDecisionRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.release_privacy_hold(
            db, job_id=job_id, shown_matches=_shown(body.shown_matches), actor_id=admin.id
        )
    return {"job_id": job_id, "status": "pending"}


@router.post("/jobs/{job_id}/privacy-decline")
def privacy_decline_route(
    job_id: int,
    body: PrivacyDecisionRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.decline_privacy_hold(
            db, job_id=job_id, shown_matches=_shown(body.shown_matches), actor_id=admin.id
        )
    return {"job_id": job_id, "status": "cancelled"}


@router.post("/unit-privacy-release")
def unit_privacy_release_route(
    body: UnitPrivacyReleaseRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        report = semantic_decisions.release_unit_privacy_holds(
            db, unit_id=body.unit_id, shown_matches=_shown(body.shown_matches), actor_id=admin.id
        )
    return {"confirmed": report.confirmed, "skipped": report.skipped}


# ---------------------------------------------------------------------------
#  Экран «Предложения»: перезапросы, пачки, остановка захвата
# ---------------------------------------------------------------------------

@router.post("/unit-reask/preview")
def unit_reask_preview_route(
    body: UnitReaskPreviewRequest,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return _serialize_preview(semantic_decisions.preview_unit_reask(db, unit_id=body.unit_id))


@router.post("/unit-reask")
def unit_reask_route(
    body: UnitReaskRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        report = semantic_decisions.confirm_unit_reask(
            db, unit_id=body.unit_id, preview_hash=body.preview_hash, actor_id=admin.id
        )
    # Прежняя форма ответа плюс `wave_id` (`null`, если спрашивать было нечего).
    return {**_serialize_reconcile(report), "wave_id": report.wave_id}


# ---------------------------------------------------------------------------
#  Открытие семей: блок, preview, запуск
# ---------------------------------------------------------------------------

@router.get("/discovery/units")
def discovery_units_route(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Блок «Открыть семьи»: строка на единицу с охватом или семьями без категории."""
    return {"units": crud_discovery.discovery_units(db, settings=app_settings)}


@router.post("/discovery/preview")
def discovery_preview_route(
    body: DiscoveryPreviewRequest,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    preview = family_discovery.preview_discovery(
        db, unit_id=body.unit_id, settings=app_settings
    )
    return {
        "unit_id": preview.unit_id,
        "counts": dataclasses.asdict(preview.counts),
        "active_families": preview.active_families,
        "reserve_usd": crud_semantic_queue.money_str(preview.reserve_usd),
        "expected_cached_usd": crud_semantic_queue.money_str(preview.expected_cached_usd),
        "preview_hash": preview.preview_hash,
    }


@router.post("/discovery")
def discovery_launch_route(
    body: DiscoveryLaunchRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        job = family_discovery.launch_discovery(
            db, unit_id=body.unit_id, preview_hash=body.preview_hash, actor_id=admin.id,
            settings=app_settings,
        )
        result = {"job_id": job.id, "status": job.status, "unit_id": job.unit_id}
    return result


def _serialize_draft(draft) -> dict:
    return {
        "id": draft.id,
        "job_id": draft.job_id,
        "unit_id": draft.unit_id,
        "grp": draft.grp,
        "status": draft.status,
        "title": draft.title,
        "definition": draft.definition,
        "family_category_id": draft.family_category_id,
        "merged_into_draft_id": draft.merged_into_draft_id,
        "merged_into_family_id": draft.merged_into_family_id,
    }


@router.get("/discovery/drafts")
def discovery_drafts_route(
    unit_id: int | None = Query(default=None),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Черновики последнего выполненного открытия единицы (`unit_id` не передан —
    единица «без единицы»); `drafts: null`, если выполненных открытий нет."""
    return {"unit_id": unit_id, "drafts": crud_discovery.discovery_drafts(db, unit_id=unit_id)}


@router.patch("/discovery/drafts/{draft_id}")
def draft_edit_route(
    draft_id: int,
    body: DraftEditRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    fields = {
        name: getattr(body, name)
        for name in ("title", "definition", "family_category_id")
        if name in body.model_fields_set
    }
    with _deciding(db):
        draft = discovery_drafts.edit_draft(db, draft_id=draft_id, actor_id=admin.id, **fields)
        result = _serialize_draft(draft)
    return result


@router.post("/discovery/drafts/{draft_id}/merge")
def draft_merge_route(
    draft_id: int,
    body: DraftMergeRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        draft = discovery_drafts.merge_draft(
            db, draft_id=draft_id, target_draft_id=body.target_draft_id,
            target_family_id=body.target_family_id, actor_id=admin.id,
        )
        result = _serialize_draft(draft)
    return result


@router.post("/discovery/drafts/{draft_id}/discard")
def draft_discard_route(
    draft_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        draft = discovery_drafts.discard_draft(db, draft_id=draft_id, actor_id=admin.id)
        result = _serialize_draft(draft)
    return result


@router.post("/discovery/drafts/{draft_id}/restore")
def draft_restore_route(
    draft_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        draft = discovery_drafts.restore_draft(db, draft_id=draft_id, actor_id=admin.id)
        result = _serialize_draft(draft)
    return result


@router.post("/discovery/{job_id}/activate")
def discovery_activate_route(
    job_id: int,
    body: ActivateRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Активировать отмеченные» (спека 3б §2.5): одна транзакция маршрута; отказ
    или сбой не оставляет записей."""
    with _deciding(db):
        outcome = discovery_drafts.activate_discovery(
            db,
            job_id=job_id,
            draft_ids=body.draft_ids,
            not_work_context_ids=body.not_work_context_ids,
            family_categories=[(p.family_id, p.family_category_id) for p in body.family_categories],
            actor_id=admin.id,
        )
        result = {
            "created_family_ids": list(outcome.created_family_ids),
            "categories_applied": list(outcome.categories_applied),
            "categories_skipped": list(outcome.categories_skipped),
            "not_work_applied": list(outcome.not_work_applied),
            "not_work_skipped": list(outcome.not_work_skipped),
        }
    return result


@router.post("/reask-all/preview")
def reask_all_preview_route(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return _serialize_preview(semantic_decisions.preview_config_reask(db))


@router.post("/reask-all")
def reask_all_route(
    body: PreviewHashRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        report = semantic_decisions.confirm_config_reask(
            db, preview_hash=body.preview_hash, actor_id=admin.id
        )
    return _serialize_reconcile(report)


@router.post("/batches/{batch_id}/preview")
def batch_preview_route(
    batch_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Preview удержанной пачки по текущим отпечаткам её контекстов: без него
    «Поставить…» не получит `preview_hash`."""
    with _deciding(db):
        preview = semantic_decisions.preview_batch(db, batch_id=batch_id)
    return _serialize_preview(preview)


@router.post("/batches/{batch_id}/approve")
def batch_approve_route(
    batch_id: int,
    body: PreviewHashRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        report = semantic_decisions.approve_batch(
            db, batch_id=batch_id, preview_hash=body.preview_hash, actor_id=admin.id
        )
    return _serialize_reconcile(report)


@router.post("/batches/{batch_id}/discard")
def batch_discard_route(
    batch_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.discard_batch(db, batch_id=batch_id, actor_id=admin.id)
    return {"batch_id": batch_id, "status": "discarded"}


@router.post("/worker/resume")
def worker_resume_route(
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _deciding(db):
        semantic_decisions.resume_worker(db, actor_id=admin.id)
    return {"claim_paused": False}


# ---------------------------------------------------------------------------
#  Схема семьи и варианты
# ---------------------------------------------------------------------------

def _family_not_found(family_id: int):
    raise_domain_error(
        _domain_error(
            WorkFamilyError(
                work_families.REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена",
                family_id=family_id,
            )
        )
    )


def _schema_response(db: Session, family_id: int) -> dict:
    schema = crud_work_variants.schema_out(db, family_id)
    if schema is None:
        _family_not_found(family_id)
    return schema


def _lock_family(db: Session, family_id: int) -> None:
    """Семья `FOR UPDATE` первой: подтверждение пересборки перепроверяет оценку
    под замком, и состав контекстов семьи не меняется до коммита."""
    found = db.execute(
        sa.select(WorkFamily.id).where(WorkFamily.id == family_id).with_for_update()
    ).scalar_one_or_none()
    if found is None:
        raise WorkFamilyError(
            work_families.REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена",
            family_id=family_id,
        )


@router.get("/families/{family_id}/schema")
def get_schema_route(
    family_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return _schema_response(db, family_id)


@router.post("/families/{family_id}/schema/rebuild/preview")
def rebuild_preview_route(
    family_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    preview = crud_work_variants.rebuild_preview(db, family_id)
    if preview is None:
        _family_not_found(family_id)
    return {
        "family_id": preview.family_id,
        "context_count": preview.context_count,
        "reserve_usd": crud_semantic_queue.money_str(preview.reserve_usd),
        "expected_cached_usd": crud_semantic_queue.money_str(preview.expected_cached_usd),
        "preview_hash": preview.preview_hash,
        "values_included": preview.values_included,
        "values_approximate": preview.values_approximate,
    }


@router.post("/families/{family_id}/schema/rebuild")
def rebuild_schema_route(
    family_id: int,
    body: PreviewHashRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Человек подтвердил стоимость в preview, поэтому задание пересборки не
    удерживается потолком события (`NO_CAP`); подтверждение перепроверяет
    оценку под замком семьи — `preview_changed`, если вход изменился."""
    with _deciding(db):
        _lock_family(db, family_id)
        current = crud_work_variants.rebuild_preview(db, family_id)
        if current is None or current.preview_hash != body.preview_hash:
            raise DecisionConflict(CODE_PREVIEW_CHANGED)
        schema = work_variants.rebuild_schema(
            db, family_id=family_id, actor_id=admin.id, cap=NO_CAP
        )
    return {
        "family_id": family_id,
        "schema_id": schema.id,
        "version": schema.version,
        "status": schema.status,
    }


def _decimal_of(value: str) -> Decimal:
    """Число границы диапазона из строки; не число и нефинитное
    (`NaN`, `Infinity`) — `schema_bad_range`."""
    try:
        number = Decimal(value.strip())
    except InvalidOperation:
        number = Decimal("NaN")
    if not number.is_finite():
        raise WorkFamilyError(
            schema_edit.REFUSE_SCHEMA_BAD_RANGE, "границы диапазона должны быть числами"
        )
    return number


def _drafts_of(body: EditSchemaRequest) -> list[schema_edit.ParameterDraft]:
    return [
        schema_edit.ParameterDraft(
            ordinal=parameter.ordinal,
            name=parameter.name,
            role=parameter.role,
            value_kind=parameter.value_kind,
            closed=parameter.closed,
            values=tuple(parameter.values),
            # Не прислано — сохранить текущее; явный `null` — снять признак (спека §2.6).
            releasable=(
                parameter.releasable
                if "releasable" in parameter.model_fields_set
                else work_families.UNSET
            ),
            range=None
            if parameter.range is None
            else schema_edit.RangeSpec(
                start=_decimal_of(parameter.range.start),
                stop=_decimal_of(parameter.range.stop),
                step=_decimal_of(parameter.range.step),
            ),
        )
        for parameter in body.parameters
    ]


@router.post("/families/{family_id}/schema/edit-preview")
def edit_preview_route(
    family_id: int,
    body: EditSchemaRequest,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Следствия правки по телу и `preview_hash` для сохранения; ничего не пишет."""
    with _mutating(db):
        summary = schema_edit.preview_schema_edit(
            db, family_id=family_id, drafts=_drafts_of(body)
        )
    return crud_work_variants.edit_summary_out(summary)


@router.patch("/families/{family_id}/schema")
def update_schema_route(
    family_id: int,
    body: UpdateSchemaRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Правка схемы на месте: тело и `preview_hash` предпросмотра; устаревший
    хэш — `409 preview_changed`."""
    with _mutating(db):
        schema_edit.apply_schema_edit(
            db, family_id=family_id, drafts=_drafts_of(body),
            preview_hash=body.preview_hash, actor_id=admin.id,
        )
    return _schema_response(db, family_id)


@router.post("/families/{family_id}/schema/off-list/resolve")
def resolve_off_list_route(
    family_id: int,
    body: ResolveOffListRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Слить с…»: строки с текстом не из списка получают значение списка; ответ —
    схема семьи."""
    with _mutating(db):
        schema_edit.resolve_off_list(
            db, family_id=family_id, parameter_id=body.parameter_id,
            text_norm=body.text_norm, target_value_id=body.target_value_id, actor_id=admin.id,
        )
    return _schema_response(db, family_id)


@router.post("/families/{family_id}/schema/cancel")
def cancel_schema_build_route(
    family_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        work_variants.cancel_schema_build(db, family_id=family_id, actor_id=admin.id)
    return _schema_response(db, family_id)


@router.post("/families/{family_id}/schema/values/merge")
def merge_values_route(
    family_id: int,
    body: MergeValuesRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Слияние синонимов одного параметра семьи; параметр чужой семьи — `404`."""
    with _mutating(db):
        if crud_work_variants.parameter_family_id(db, body.parameter_id) != family_id:
            raise WorkFamilyError(
                work_variants.REFUSE_PARAMETER_NOT_FOUND,
                f"параметр {body.parameter_id} не найден у семьи {family_id}",
                parameter_id=body.parameter_id,
            )
        merged = work_variants.merge_parameter_values(
            db, parameter_id=body.parameter_id, source_value_id=body.source_value_id,
            target_value_id=body.target_value_id, actor_id=admin.id,
        )
    return {
        "merged_variants": [
            {"source_variant_id": source, "target_variant_id": target}
            for source, target in sorted(merged.items())
        ]
    }


@router.get("/families/{family_id}/variants")
def list_variants_route(
    family_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    variants = crud_work_variants.variants_out(db, family_id)
    if variants is None:
        _family_not_found(family_id)
    return variants


# ---------------------------------------------------------------------------
#  Глобальная пометка строки каталога
# ---------------------------------------------------------------------------

@router.post("/positions/{position_id}/kind")
def set_position_kind_route(
    position_id: int,
    body: SetPositionKindRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        review_service.set_position_kind_global(
            db, position_id=position_id, kind=body.kind, actor_id=admin.id
        )
    return {"position_id": position_id, "kind": body.kind}


# ---------------------------------------------------------------------------
#  Массовое автопринятие
# ---------------------------------------------------------------------------

def _threshold_text(threshold) -> str | None:
    return None if threshold is None else format(threshold, "f")


@router.post("/auto-accept/preview")
def auto_accept_preview_route(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        preview = family_change.preview_auto_accept(db)
    return {
        "by_outcome": dict(preview.by_outcome),
        "total": preview.total,
        "preview_hash": preview.preview_hash,
        "threshold": _threshold_text(preview.threshold),
        "system_threshold": _threshold_text(preview.system_threshold),
    }


@router.post("/auto-accept")
def auto_accept_route(
    body: PreviewHashRequest,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    with _mutating(db):
        applied = family_change.apply_auto_accept(db, preview_hash=body.preview_hash)
    return {"applied": dict(applied)}


# ---------------------------------------------------------------------------
#  «Журнал ИИ» (спека упрощения каталога §2.7)
# ---------------------------------------------------------------------------

@router.get("/journal")
def list_journal_route(
    kind: list[
        Literal[
            "split", "value_added", "composite", "equated", "family_assigned", "family_changed",
            "merge_back",
        ]
    ] | None = Query(default=None),
    family_id: int | None = Query(default=None),
    state: Literal["active", "undone", "locked"] | None = Query(default=None),
    q: str | None = Query(default=None),
    wave_id: int | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(default=0, ge=0),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Страница журнала: `{items, total, counts}`; `counts` — по видам при всех отборах,
    кроме вида. `kind` можно повторять: `kind=family_assigned&kind=family_changed`; `wave_id` —
    записи одной волны (спека пересмотра семей §7.2)."""
    return crud_ai_journal.list_journal(
        db, kind=kind or None, family_id=family_id, state=state, q=q or None, limit=limit,
        offset=offset, wave_id=wave_id,
    )


@router.get("/journal/doubts")
def journal_doubts_route(
    unit_id: int | None = Query(default=None),
    family_id: int | None = Query(default=None),
    q: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=MAX_PAGE_SIZE),
    offset: int = Query(default=0, ge=0),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Отбор «ИИ сомневается»: `{items, total}` (спека пересмотра семей §7.3)."""
    return crud_ai_journal.list_doubts(
        db, unit_id=unit_id, family_id=family_id, q=q or None, limit=limit, offset=offset
    )


@router.get("/journal/{item_id}")
def journal_item_route(
    item_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    try:
        return crud_ai_journal.get_journal_item(db, item_id)
    except DomainError as exc:
        raise_domain_error(exc)


@router.post("/journal/{item_id}/undo")
def journal_undo_route(
    item_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Отмена склейки, приравнивания или автоделения; ответ — обновлённая запись."""
    with _mutating(db):
        item = crud_ai_journal.undo_action(db, item_id, user_id=admin.id)
    return item


class JournalResplitRequest(BaseModel):
    """Уровень нового деления: индекс звена цепочки разделов от корня, с нуля."""
    model_config = ConfigDict(extra="forbid")

    level: int = Field(ge=0)


@router.post("/journal/{item_id}/resplit")
def journal_resplit_route(
    item_id: int,
    body: JournalResplitRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Поправить» деление: отмена без пометки и задание автоделения на заданном уровне;
    ответ — отменённая запись, новая придёт отдельно."""
    with _mutating(db):
        item = crud_ai_journal.resplit_action(db, item_id, user_id=admin.id, level=body.level)
    return item


@router.post("/journal/{item_id}/restore-auto")
def journal_restore_auto_route(
    item_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """«Вернуть автоматику»: снимает решение, записанное отменой; ответ — запись."""
    with _mutating(db):
        item = crud_ai_journal.restore_auto(db, item_id, user_id=admin.id)
    return item
