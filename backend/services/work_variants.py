"""Ядро варианта работы: значения закрытого списка, варианты, заморозка схемы и
обработчик результата `context_values` с промоушеном строки каталога (спека
`2026-10-02-catalog-variants-design.md` §2.2, §2.4, §2.6, §2.10).

Порядок блокировок один на всю фичу (спека §2.6): строка каталога -> семьи по
возрастанию `id` -> версия схемы -> прежний вариант -> контекст -> задание
очереди. Задание берётся последним, как у сверки (`_lock_jobs` под доменными
блокировками): обратный порядок с ней замыкается в цикл. Все блокировки
`apply_values` и `freeze_schema` берёт один внутренний шаг на функцию
(`_acquire_domain_locks`, `_acquire_schema_locks`), до него идёт только чтение
без блокировок: что именно блокировать. Каждый оператор блокировки собран
отдельной функцией `*_statement`, чтобы тест компилировал SQL и проверял режим
(`FOR UPDATE` против `FOR SHARE`), а не намерение вызова.

Вердикт публикации (захват ещё наш, предмет применим, отпечаток текущий)
выносится ПОД блокировками: иначе между проверкой и записью другая транзакция
сменила бы ожидание или схему, и устаревший ответ применился бы. `lost_claim`
не трогает ничего: ни домен, ни задание нового владельца. `stale_fingerprint` и
`not_applicable` при своём захвате закрывают задание отменой; домен остаётся
как был.

Функции ничего не коммитят: транзакцией владеет вызывающий. Любое исключение
после взятия блокировок оставляет записи вызывающему на откат.
"""
from __future__ import annotations

import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from config import Settings
from config import settings as app_settings
from models import (
    CatalogContext,
    CatalogKind,
    CatalogPosition,
    ContextBucket,
    ContextMember,
    ContextParameterValue,
    DecisionSource,
    FamilyParameter,
    FamilyParameterSchema,
    FamilyParameterValue,
    FamilySource,
    FamilyStatus,
    FamilySuggestion,
    FamilyValuePart,
    ParameterOrigin,
    ParameterRole,
    ParameterValueKind,
    SchemaStatus,
    SemanticCancelReason,
    SemanticJob,
    SemanticJobKind,
    SemanticJobStatus,
    SemanticState,
    ValueOrigin,
    ValueSource,
    VariantStatus,
    WorkFamily,
    WorkVariant,
    WorkVariantValue,
)
from services.ai_journal import record_action
from services.context_routing import _NOT_APPLICABLE_CATALOG_KINDS
from services.family_change import (
    FamilyLockMismatch,
    PendingState,
    acquire_family_locks,
    clear_pending,
    record_pending_outcome,
    suggestion_answer_state,
)
from services.family_pins import (
    banned_families,
    clear_pin,
    pin_on_become_current,
    suggestion_decision,
)
from services.parameter_ranges import RangeValue, parse_single_number, range_for_number
from services.releasable import refresh_inputs
from services.semantic_answer import AnswerSchemaError
from services.semantic_cost import EventCap, event_cap_from
from services.semantic_events import record_event
from services.semantic_privacy import _replace_quotes_with_space
from services.semantic_reconcile import (
    _ensure_building_version,
    reconcile_family_schemas,
    reconcile_or_defer,
    reconcile_semantic_jobs,
    revive_answered_suggestion_job,
    schedule_extension_wave,
)
from services.split_suspect import suspect_due
from services.variant_answer import SchemaAnswer, ValuesAnswer
from services.variant_request import (
    EMPTY_NAMES_CANDIDATES_HASH,
    SubjectNotRenderable,
    paths_hash_of,
    render_request_for,
)
from services.work_families import (
    REFUSE_CONTEXT_ARCHIVED,
    REFUSE_CONTEXT_NOT_APPLICABLE,
    REFUSE_CONTEXT_NOT_FOUND,
    REFUSE_FAMILY_NOT_ACTIVE,
    REFUSE_FAMILY_NOT_FOUND,
    WorkFamilyError,
    _lock_families,
)

UnappliedReason = Literal["lost_claim", "stale_fingerprint", "not_applicable"]

_WHITESPACE_RE = re.compile(r"\s+")

#: Виды строки каталога, к которым применяются значения: `HEADER` и `TRASH`
#: не работа, `LOT_HEADER` — заголовок лота.
_APPLICABLE_CATALOG_KINDS = (CatalogKind.TO_REVIEW.value, CatalogKind.POSITION.value)


def _now() -> datetime:
    return datetime.now(UTC)


def _schema_error(code: str, detail: str) -> AnswerSchemaError:
    code_any: Any = code
    return AnswerSchemaError(code_any, detail)


# ---------------------------------------------------------------------------
#  Значения и варианты
# ---------------------------------------------------------------------------

def normalize_value(text: str) -> str:
    """Каноническая форма значения списка (спека §2.4): кавычки заменены
    пробелом (как в словаре приватности), нижний регистр, `ё` -> `е`,
    схлопнутые пробелы, без крайних пробелов."""
    folded = _replace_quotes_with_space(text).casefold().replace("ё", "е")
    return _WHITESPACE_RE.sub(" ", folded).strip()


def values_key_of(value_ids_by_ordinal: Mapping[int, int | None]) -> str:
    """Ключ набора значений: `"1=17|2=?|3=42"` — `ordinal` по возрастанию,
    `?` вместо пустого значения; для схемы без параметров — пустая строка."""
    return "|".join(
        f"{ordinal}={'?' if value_id is None else value_id}"
        for ordinal, value_id in sorted(value_ids_by_ordinal.items())
    )


def canonical_value_id(db: Session, value_id: int) -> int:
    """Идёт по цепочке `merged_into_id` до значения, которое никуда не слито."""
    seen = {value_id}
    current = value_id
    while True:
        target = db.execute(
            sa.select(FamilyParameterValue.merged_into_id).where(
                FamilyParameterValue.id == current
            )
        ).scalar_one()
        if target is None:
            return current
        if target in seen:
            raise ValueError(f"цепочка слияния значения {value_id} замкнута")
        seen.add(target)
        current = target


def get_or_create_value(
    db: Session, *, parameter_id: int, text: str, origin: ValueOrigin
) -> tuple[int, bool]:
    """Значение параметра по тексту: `(канонический value_id, создано ли)`.

    Вставка `ON CONFLICT (parameter_id, value_norm) DO NOTHING RETURNING`
    атомарна при параллельных обработчиках одной семьи; при конфликте читается
    существующая строка, и результат всегда разрешается по цепочке слияния
    до канонического значения: слитый синоним, названный заново, не
    воскресает.

    Raises:
        AnswerSchemaError: текст пуст после нормализации (`value_norm <> ''`
            держит и схема, но отказ обязан быть схемной ошибкой, а не сырой
            ошибкой базы).
    """
    norm = normalize_value(text)
    if not norm:
        raise _schema_error("empty_value", "значение пусто после нормализации")
    inserted = db.execute(
        pg_insert(FamilyParameterValue)
        .values(
            parameter_id=parameter_id, value=text.strip(), value_norm=norm, origin=origin.value
        )
        .on_conflict_do_nothing(index_elements=["parameter_id", "value_norm"])
        .returning(FamilyParameterValue.id)
    ).scalar_one_or_none()
    if inserted is not None:
        return inserted, True
    existing = db.execute(
        sa.select(FamilyParameterValue.id).where(
            FamilyParameterValue.parameter_id == parameter_id,
            FamilyParameterValue.value_norm == norm,
        )
    ).scalar_one()
    return canonical_value_id(db, existing), False


def _lock_variant_statement(variant_id: int):
    return (
        sa.select(WorkVariant)
        .where(WorkVariant.id == variant_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _lock_variant_by_key_statement(schema_id: int, values_key: str):
    return (
        sa.select(WorkVariant)
        .where(WorkVariant.schema_id == schema_id, WorkVariant.values_key == values_key)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _variant_count_statement(variant_id: int):
    return (
        sa.select(sa.func.count())
        .select_from(CatalogContext)
        .where(CatalogContext.work_variant_id == variant_id)
    )


@dataclass(frozen=True)
class _VariantResult:
    variant: WorkVariant
    created: bool
    reactivated: bool


def _parameter_ids_by_ordinal(db: Session, schema_id: int) -> dict[int, int]:
    return {
        row.ordinal: row.id
        for row in db.execute(
            sa.select(FamilyParameter.id, FamilyParameter.ordinal).where(
                FamilyParameter.schema_id == schema_id
            )
        ).all()
    }


def active_main_ordinals(db: Session, schema_id: int) -> dict[int, int]:
    """`{ordinal: parameter_id}` активных главных параметров версии: только они
    образуют вариант (спека 3в §2.3). Второстепенные и архивные в ключ не идут."""
    return {
        row.ordinal: row.id
        for row in db.execute(
            sa.select(FamilyParameter.id, FamilyParameter.ordinal).where(
                FamilyParameter.schema_id == schema_id,
                FamilyParameter.role == ParameterRole.main.value,
                FamilyParameter.archived_at.is_(None),
            )
        ).all()
    }


def bump_revision(db: Session, schema_id: int) -> int:
    """Увеличивает счётчик изменений версии на месте на единицу и возвращает
    новое значение (спека 3в §2.2). Версию вызывающий уже держит: запись
    версии на месте идёт под замком семьи `FOR UPDATE`, который берёт каждый её
    писатель первым, поэтому повышение `FOR SHARE` -> `FOR NO KEY UPDATE`
    этим `UPDATE` не встречает встречного повышения другой транзакции."""
    return db.execute(
        sa.update(FamilyParameterSchema)
        .where(FamilyParameterSchema.id == schema_id)
        .values(revision=FamilyParameterSchema.revision + 1)
        .returning(FamilyParameterSchema.revision)
        .execution_options(synchronize_session=False)
    ).scalar_one()


def mark_rows_for_refresh(db: Session, context_ids: Sequence[int], parameter_id: int) -> int:
    """Помечает «уточняется» (`refresh_requested_at`) строки параметра у
    контекстов: значение ждёт перезапроса этого параметра (спека 3в §2.2, §2.4).
    Уже помеченные не трогает; возвращает число помеченных строк."""
    return db.execute(
        sa.update(ContextParameterValue)
        .where(
            ContextParameterValue.context_id.in_(list(context_ids)),
            ContextParameterValue.parameter_id == parameter_id,
            ContextParameterValue.refresh_requested_at.is_(None),
        )
        .values(refresh_requested_at=sa.func.now())
        .execution_options(synchronize_session=False)
    ).rowcount


def _resolve_variant(
    db: Session, *, family_id: int, schema_id: int,
    value_ids_by_ordinal: Mapping[int, int | None],
) -> _VariantResult:
    parameter_ids = active_main_ordinals(db, schema_id)
    if set(parameter_ids) != set(value_ids_by_ordinal):
        raise ValueError(
            f"ordinal набора значений {sorted(value_ids_by_ordinal)} не совпадают с "
            f"активными главными параметрами схемы {sorted(parameter_ids)}"
        )
    key = values_key_of(value_ids_by_ordinal)
    inserted = db.execute(
        pg_insert(WorkVariant)
        .values(
            family_id=family_id, schema_id=schema_id, values_key=key,
            status=VariantStatus.active.value,
        )
        .on_conflict_do_nothing(index_elements=["schema_id", "values_key"])
        .returning(WorkVariant.id)
    ).scalar_one_or_none()
    created = inserted is not None
    if created:
        rows = [
            {
                "variant_id": inserted, "schema_id": schema_id,
                "parameter_id": parameter_ids[ordinal], "value_id": value_id,
            }
            for ordinal, value_id in value_ids_by_ordinal.items()
        ]
        if rows:
            db.execute(sa.insert(WorkVariantValue), rows)
    # Блокировка строки варианта сериализует «последний ушёл» и «новый пришёл»
    # (`archive_variant_if_empty`): без неё чтение статуса здесь и подсчёт
    # контекстов там не видели бы друг друга.
    variant = db.execute(_lock_variant_by_key_statement(schema_id, key)).scalar_one()
    seen = {variant.id}
    while variant.merged_into_id is not None:
        target_id = variant.merged_into_id
        if target_id in seen:
            raise ValueError(f"цепочка слияния варианта {variant.id} замкнута")
        seen.add(target_id)
        variant = db.execute(_lock_variant_statement(target_id)).scalar_one()
    reactivated = False
    if variant.status == VariantStatus.archived.value:
        variant.status = VariantStatus.active.value
        variant.archived_at = None
        db.flush()
        reactivated = True
    return _VariantResult(variant=variant, created=created, reactivated=reactivated)


def get_or_create_variant(
    db: Session, *, family_id: int, schema_id: int,
    value_ids_by_ordinal: Mapping[int, int | None],
) -> tuple[WorkVariant, bool]:
    """Вариант с таким набором значений в версии схемы: `(вариант, создан ли)`.

    Одинаковый набор — один вариант (`UNIQUE (schema_id, values_key)`, и
    архивный тоже). Вставка `ON CONFLICT DO NOTHING`, затем строка берётся
    `FOR UPDATE`: архивный неслитый вариант возвращается в `active`, слитый
    заменяется целью слияния (к цели то же правило). Вариант возвращается
    заблокированным до конца транзакции.

    Raises:
        ValueError: `ordinal` набора не совпадают с активными главными
            параметрами версии.
    """
    result = _resolve_variant(
        db, family_id=family_id, schema_id=schema_id, value_ids_by_ordinal=value_ids_by_ordinal
    )
    return result.variant, result.created


def archive_variant_if_empty(db: Session, variant_id: int) -> bool:
    """Архивирует вариант, на котором не осталось контекстов; `True`, если
    заархивирован этим вызовом.

    Вариант берётся `FOR UPDATE`, и подсчёт идёт под этой блокировкой: она
    сериализует два потока, уводящих последние контексты, и поток, который
    приводит новый контекст на тот же вариант (`get_or_create_variant` держит
    ту же строку). Без неё каждый поток видел бы чужую незафиксированную ссылку
    и оставил бы активный вариант без контекстов либо архивировал бы
    вариант, на который уже пришёл контекст."""
    variant = db.execute(_lock_variant_statement(variant_id)).scalar_one()
    if variant.status == VariantStatus.archived.value:
        return False
    if db.execute(_variant_count_statement(variant_id)).scalar_one() > 0:
        return False
    variant.status = VariantStatus.archived.value
    variant.archived_at = _now()
    db.flush()
    return True


def clear_variant(db: Session, *, context_id: int) -> int | None:
    """Снимает вариант с контекста: `work_variant_id`, `variant_at`,
    `variant_paths_hash`, `variant_split_hint` и отметка `split_suspect_dismissed` (спека
    разбиения по разделам §3.3) очищаются, значения контекста удаляются (текущее состояние, а не история — спека §2.4), опустевший прежний
    вариант архивируется. Возвращает прежний вариант (`None` — варианта не было).
    Семью, ожидание и состояние контекста не трогает: их снимает вызывающий.

    Вызывающий уже держит блокировки в порядке функции: семья, вариант,
    контекст (`acquire_family_locks(lock_variants=True)`); сама функция
    блокирует только прежний вариант, уже взятый им, — чтобы подсчёт контекстов
    при архивировании шёл под блокировкой."""
    db.flush()  # перечитывание ниже не должно затирать несброшенные правки
    context = db.execute(
        sa.select(CatalogContext)
        .where(CatalogContext.id == context_id)
        .execution_options(populate_existing=True)
    ).scalar_one()
    previous_variant_id = context.work_variant_id
    context.work_variant_id = None
    context.variant_at = None
    context.variant_paths_hash = None
    context.variant_split_hint = None
    context.split_suspect_dismissed = None
    db.execute(
        sa.delete(ContextParameterValue).where(ContextParameterValue.context_id == context_id)
    )
    db.flush()
    if previous_variant_id is not None:
        archive_variant_if_empty(db, previous_variant_id)
    return previous_variant_id


@dataclass(frozen=True)
class RecomputeResult:
    #: Активные варианты версии до и после пересчёта.
    variants_before: int
    variants_after: int
    moved_contexts: int
    #: Контексты без полного набора значений главных: остались в прежнем варианте.
    waiting_contexts: int


def _active_variant_count(db: Session, schema_id: int) -> int:
    return db.execute(
        sa.select(sa.func.count())
        .select_from(WorkVariant)
        .where(
            WorkVariant.schema_id == schema_id,
            WorkVariant.status == VariantStatus.active.value,
        )
    ).scalar_one()


def recompute_candidates(
    db: Session, *, family_id: int, schema_id: int, context_ids: Sequence[int] | None = None
) -> dict[int, int]:
    """`{context_id: work_variant_id}` неархивных контекстов семьи с вариантом
    версии `schema_id` (`context_ids` сужает выбор): те, кого пересчёт вариантов
    может перевести."""
    candidates = (
        sa.select(CatalogContext.id, CatalogContext.work_variant_id)
        .join(WorkVariant, WorkVariant.id == CatalogContext.work_variant_id)
        .where(
            CatalogContext.work_family_id == family_id,
            CatalogContext.archived_at.is_(None),
            WorkVariant.schema_id == schema_id,
        )
        .order_by(CatalogContext.id)
    )
    if context_ids is not None:
        candidates = candidates.where(CatalogContext.id.in_(list(context_ids)))
    return {row.id: row.work_variant_id for row in db.execute(candidates).all()}


def answered_main_rows(
    db: Session, context_ids: Collection[int], parameter_ids: Collection[int]
) -> dict[int, dict[int, int | None]]:
    """`{context_id: {parameter_id: value_id}}` строк значений параметров без
    отметки «уточняется»: из них пересчёт вариантов собирает ключ."""
    answered: dict[int, dict[int, int | None]] = {context_id: {} for context_id in context_ids}
    if answered and parameter_ids:
        for row in db.execute(
            sa.select(
                ContextParameterValue.context_id, ContextParameterValue.parameter_id,
                ContextParameterValue.value_id,
            ).where(
                ContextParameterValue.context_id.in_(list(answered)),
                ContextParameterValue.parameter_id.in_(list(parameter_ids)),
                ContextParameterValue.refresh_requested_at.is_(None),
            )
        ).all():
            answered[row.context_id][row.parameter_id] = row.value_id
    return answered


def project_recompute(
    db: Session, *, schema_id: int, previous_of: Mapping[int, int],
    main_ordinals: Collection[int], answered: Mapping[int, Mapping[int, int | None]],
) -> RecomputeResult:
    """Итог `recompute_variants`, ничего не записывая: `answered` — строки
    контекстов `{context_id: {ordinal: value_id}}` такими, какими они будут, а
    `main_ordinals` — активные главные параметры после правки. Целевой вариант
    ключа ищется так же, как `_resolve_variant` (цепочка слияния, архивный
    возвращается), число контекстов на вариантах — по всем контекстам, как у
    `archive_variant_if_empty`."""
    variants_before = _active_variant_count(db, schema_id)
    main = set(main_ordinals)
    key_of: dict[int, str] = {}
    waiting = 0
    for context_id in sorted(previous_of):
        values = answered.get(context_id, {})
        if set(values) != main:
            waiting += 1
            continue
        key_of[context_id] = values_key_of(values)

    target_of_key: dict[str, WorkVariant | None] = {}
    if key_of:
        found = {
            variant.values_key: variant
            for variant in db.execute(
                sa.select(WorkVariant).where(
                    WorkVariant.schema_id == schema_id,
                    WorkVariant.values_key.in_(sorted(set(key_of.values()))),
                )
            ).scalars()
        }
        for key in set(key_of.values()):
            variant = found.get(key)
            seen: set[int] = set()
            while variant is not None and variant.merged_into_id is not None:
                if variant.id in seen:
                    raise ValueError(f"цепочка слияния варианта {variant.id} замкнута")
                seen.add(variant.id)
                variant = db.get(WorkVariant, variant.merged_into_id)
            target_of_key[key] = variant

    moved_out: dict[int, int] = {}
    moved_in: dict[int, int] = {}
    new_keys: set[str] = set()
    moved = 0
    for context_id, key in key_of.items():
        target = target_of_key[key]
        if target is not None and target.id == previous_of[context_id]:
            continue
        moved += 1
        moved_out[previous_of[context_id]] = moved_out.get(previous_of[context_id], 0) + 1
        if target is None:
            new_keys.add(key)
        else:
            moved_in[target.id] = moved_in.get(target.id, 0) + 1

    involved = set(moved_out) | set(moved_in)
    totals = (
        dict(
            db.execute(
                sa.select(CatalogContext.work_variant_id, sa.func.count())
                .where(CatalogContext.work_variant_id.in_(sorted(involved)))
                .group_by(CatalogContext.work_variant_id)
            ).all()
        )
        if involved
        else {}
    )
    status_of = (
        {
            row.id: row.status
            for row in db.execute(
                sa.select(WorkVariant.id, WorkVariant.status).where(
                    WorkVariant.id.in_(sorted(involved))
                )
            ).all()
        }
        if involved
        else {}
    )
    after = variants_before + len(new_keys)
    for variant_id in involved:
        final = (
            totals.get(variant_id, 0) - moved_out.get(variant_id, 0) + moved_in.get(variant_id, 0)
        )
        active = status_of[variant_id] == VariantStatus.active.value
        if active and final == 0:
            after -= 1
        elif not active and final > 0:
            after += 1
    return RecomputeResult(
        variants_before=variants_before, variants_after=after, moved_contexts=moved,
        waiting_contexts=waiting,
    )


def recompute_variants(
    db: Session, *, family_id: int, schema_id: int, context_ids: Sequence[int] | None = None
) -> RecomputeResult:
    """Пересчёт вариантов после правки состава или значений главных параметров
    (спека 3в §2.3). Для каждого неархивного контекста семьи с вариантом
    действующей версии (`context_ids` сужает выбор), у которого у КАЖДОГО
    активного главного есть строка значения без `refresh_requested_at`,
    вычисляется ключ, вариант разрешается `_resolve_variant` (вставка, поиск,
    цепочка слияния, возврат архивного) и контекст переводится; контекст без
    полного набора остаётся в прежнем варианте и считается ожидающим. Опустевшие
    варианты архивируются без `merged_into_id` (`archive_variant_if_empty`).

    Вызывающий уже держит семью `FOR UPDATE` и версию схемы. Контексты
    блокируются по возрастанию `id`, варианты — тем, что делают
    `_resolve_variant` и `archive_variant_if_empty`. Ничего не коммитит и событий
    не пишет."""
    variants_before = _active_variant_count(db, schema_id)
    previous_of = recompute_candidates(
        db, family_id=family_id, schema_id=schema_id, context_ids=context_ids
    )
    if previous_of:
        db.execute(_lock_contexts_statement(sorted(previous_of))).all()

    main = active_main_ordinals(db, schema_id)
    ordinal_of_parameter = {parameter_id: ordinal for ordinal, parameter_id in main.items()}
    answered: dict[int, dict[int, int | None]] = {
        context_id: {
            ordinal_of_parameter[parameter_id]: value_id for parameter_id, value_id in rows.items()
        }
        for context_id, rows in answered_main_rows(
            db, list(previous_of), list(main.values())
        ).items()
    }

    moved = 0
    waiting = 0
    emptied: set[int] = set()
    target_of_key: dict[str, int] = {}
    for context_id in sorted(previous_of):
        values = answered[context_id]
        if set(values) != set(main):
            waiting += 1
            continue
        key = values_key_of(values)
        if key not in target_of_key:
            target_of_key[key] = _resolve_variant(
                db, family_id=family_id, schema_id=schema_id, value_ids_by_ordinal=values
            ).variant.id
        target_id = target_of_key[key]
        if target_id == previous_of[context_id]:
            continue
        db.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.id == context_id)
            .values(work_variant_id=target_id)
            .execution_options(synchronize_session=False)
        )
        emptied.add(previous_of[context_id])
        moved += 1
    db.flush()
    for variant_id in sorted(emptied):
        archive_variant_if_empty(db, variant_id)
    return RecomputeResult(
        variants_before=variants_before, variants_after=_active_variant_count(db, schema_id),
        moved_contexts=moved, waiting_contexts=waiting,
    )


# ---------------------------------------------------------------------------
#  Охрана задания и исходы
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class JobGuard:
    """Что известно писателю о задании, чей результат он применяет: сам
    захват и отпечаток запроса, на который пришёл ответ."""

    job_id: int
    claim_token: UUID
    expected_request_hash: str


@dataclass(frozen=True)
class FreezeOutcome:
    applied: bool
    unapplied_reason: UnappliedReason | None
    schema_id: int


@dataclass(frozen=True)
class ApplyValuesOutcome:
    applied: bool
    unapplied_reason: UnappliedReason | None
    variant_id: int | None
    previous_variant_id: int | None
    promoted: bool
    family_switched: bool
    values_added: tuple[int, ...]
    previous_archived: bool


def _unapplied_values(reason: UnappliedReason) -> ApplyValuesOutcome:
    return ApplyValuesOutcome(
        applied=False, unapplied_reason=reason, variant_id=None, previous_variant_id=None,
        promoted=False, family_switched=False, values_added=(), previous_archived=False,
    )


def _lock_job_statement(job_id: int):
    return (
        sa.select(SemanticJob)
        .where(SemanticJob.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _close_job_unapplied(job: SemanticJob, reason: UnappliedReason) -> None:
    """Своё задание, результат которого не применён: закрыто отменой. Чужое
    (`lost_claim`) не трогается."""
    if reason == "stale_fingerprint":
        cancel = SemanticCancelReason.input_changed
    else:
        cancel = SemanticCancelReason.not_applicable
    job.status = SemanticJobStatus.cancelled.value
    job.cancel_reason = cancel.value
    job.claim_token = None


def invalidate_values_jobs(
    db: Session, *, context_ids: Sequence[int], schema_id: int, ordinal: int
) -> int:
    """Открытые (`pending`, `running`, `privacy_hold`) задания значений версии
    `schema_id` у контекстов `context_ids`, которые запрашивают параметр `ordinal`, закрываются
    как устаревшие: `cancelled / input_changed`, токен снят — как закрывает свой
    результат `_close_job_unapplied`. Выполняющееся задание теряет захват, и его
    результат отбрасывается (`lost_claim`), так что ответ модели не затирает
    решение человека, принятое между захватом и ответом (спека 3в §2.7).
    Вызывающий держит замки контекстов; задания берутся `FOR UPDATE` по `id`, как
    их берёт сверка. Возвращает число закрытых заданий."""
    if not context_ids:
        return 0
    job_ids = db.execute(
        sa.select(SemanticJob.id)
        .where(
            SemanticJob.context_id.in_(list(context_ids)),
            SemanticJob.schema_id == schema_id,
            SemanticJob.status.in_(
                (
                    SemanticJobStatus.pending.value,
                    SemanticJobStatus.running.value,
                    SemanticJobStatus.privacy_hold.value,
                )
            ),
            sa.or_(
                SemanticJob.requested_ordinals.is_(None),
                SemanticJob.requested_ordinals.contains([ordinal]),
            ),
        )
        .order_by(SemanticJob.id)
        .with_for_update()
    ).scalars().all()
    if not job_ids:
        return 0
    db.execute(
        sa.update(SemanticJob)
        .where(SemanticJob.id.in_(job_ids))
        .values(
            status=SemanticJobStatus.cancelled.value,
            cancel_reason=SemanticCancelReason.input_changed.value,
            claim_token=None,
        )
    )
    db.flush()
    return len(job_ids)


def _owns(job: SemanticJob, guard: JobGuard) -> bool:
    # Токен непуст ровно при `running` (CHECK пары статуса и токена), поэтому
    # совпавший токен уже означает статус `running`.
    return job.claim_token == guard.claim_token


# ---------------------------------------------------------------------------
#  Заморозка схемы
# ---------------------------------------------------------------------------

def _lock_schema_statement(schema_id: int, *, share: bool):
    stmt = (
        sa.select(FamilyParameterSchema)
        .where(FamilyParameterSchema.id == schema_id)
        .execution_options(populate_existing=True)
    )
    return stmt.with_for_update(read=True) if share else stmt.with_for_update()


def _lock_current_schema_statement(family_id: int):
    return (
        sa.select(FamilyParameterSchema)
        .where(
            FamilyParameterSchema.family_id == family_id,
            FamilyParameterSchema.status == SchemaStatus.frozen.value,
        )
        .with_for_update()
    )


def _check_schema_answer(
    db: Session, answer: SchemaAnswer, current: FamilyParameterSchema | None
) -> None:
    """Ответ модели не пишется, если в нём пустое имя или значение после
    нормализации либо параметр с именем (по `normalize_value`) активного
    параметра человека действующей версии: человек уже задал такой параметр, и
    повтор — ошибка схемы ответа (спека 3в §2.8)."""
    human_names: set[str] = set()
    if current is not None:
        human_names = {
            normalize_value(name)
            for name in db.execute(
                sa.select(FamilyParameter.name).where(
                    FamilyParameter.schema_id == current.id,
                    FamilyParameter.origin == ParameterOrigin.human.value,
                    FamilyParameter.archived_at.is_(None),
                )
            ).scalars()
        }
    for parameter in answer.parameters:
        if normalize_value(parameter.name) in human_names:
            raise _schema_error(
                "duplicate_name",
                f"параметр {parameter.ordinal} повторяет параметр, заданный человеком",
            )
        if not normalize_value(parameter.name):
            raise _schema_error(
                "empty_value", f"имя параметра {parameter.ordinal} пусто после нормализации"
            )
        for value in parameter.values:
            if not normalize_value(value):
                raise _schema_error(
                    "empty_value",
                    f"значение параметра {parameter.ordinal} пусто после нормализации",
                )


def _carry_human_parameters(
    db: Session, *, schema: FamilyParameterSchema, current: FamilyParameterSchema
) -> tuple[dict[int, int], dict[int, int], list[dict[str, object]]]:
    """Параметры человека текущей версии переносятся в новую (спека 3в §2.8):
    номера уплотняются в 1..H по порядку прежних; роль, вид, границы, «только из
    списка», признак «можно отпустить», происхождение и активные значения (слитые и выведенные не
    переносятся) копируются. Параметры модели прежней версии не переносятся.
    Возвращает `({прежний id параметра: новый}, {прежний id значения: новый},
    описание параметров для события)`. Составные значения переносятся вторым
    проходом: части — через `value_map`, ключ состава пересобирается; составное,
    у которого переносится меньше двух частей, в `value_map` не попадает."""
    from services.composite_values import composite_key

    old_parameters = db.execute(
        sa.select(FamilyParameter)
        .where(
            FamilyParameter.schema_id == current.id,
            FamilyParameter.origin == ParameterOrigin.human.value,
            FamilyParameter.archived_at.is_(None),
        )
        .order_by(FamilyParameter.ordinal)
    ).scalars().all()
    parameter_map: dict[int, int] = {}
    value_map: dict[int, int] = {}
    described: list[dict[str, object]] = []
    for ordinal, old in enumerate(old_parameters, start=1):
        row = FamilyParameter(
            schema_id=schema.id, ordinal=ordinal, name=old.name, name_norm=old.name_norm,
            role=old.role, value_kind=old.value_kind, closed=old.closed,
            range_from=old.range_from, range_to=old.range_to, range_step=old.range_step,
            origin=ParameterOrigin.human.value, releasable=old.releasable,
        )
        db.add(row)
        db.flush()
        parameter_map[old.id] = row.id
        copied = 0
        active_values = db.execute(
            sa.select(FamilyParameterValue)
            .where(
                FamilyParameterValue.parameter_id == old.id,
                FamilyParameterValue.merged_into_id.is_(None),
                FamilyParameterValue.retired_at.is_(None),
            )
            .order_by(FamilyParameterValue.id)
        ).scalars().all()
        # Два прохода: сначала простые значения, затем составные — их части уже
        # получили новые `id` (спека упрощения каталога §2.3, место 5).
        for old_value in active_values:
            if old_value.composite_kind is not None:
                continue
            value_row = FamilyParameterValue(
                parameter_id=row.id, value=old_value.value, value_norm=old_value.value_norm,
                origin=old_value.origin, range_lo=old_value.range_lo, range_hi=old_value.range_hi,
            )
            db.add(value_row)
            db.flush()
            value_map[old_value.id] = value_row.id
            copied += 1
        for old_value in active_values:
            if old_value.composite_kind is None:
                continue
            old_parts = db.execute(
                sa.select(FamilyValuePart.part_value_id).where(
                    FamilyValuePart.value_id == old_value.id
                )
            ).scalars().all()
            new_parts = sorted(value_map[part] for part in old_parts if part in value_map)
            if len(new_parts) < 2:
                continue  # потерявшее части не переносится
            value_row = FamilyParameterValue(
                parameter_id=row.id, value=old_value.value, value_norm=old_value.value_norm,
                origin=old_value.origin, composite_kind=old_value.composite_kind,
                composite_key=composite_key(old_value.composite_kind, new_parts),
            )
            db.add(value_row)
            db.flush()
            db.add_all(
                FamilyValuePart(value_id=value_row.id, part_value_id=part, parameter_id=row.id)
                for part in new_parts
            )
            db.flush()
            value_map[old_value.id] = value_row.id
            copied += 1
        described.append({"name": row.name, "values": copied})
    return parameter_map, value_map, described


def _carry_human_rows(
    db: Session, *, schema: FamilyParameterSchema, current: FamilyParameterSchema,
    parameter_map: Mapping[int, int], value_map: Mapping[int, int],
) -> None:
    """Строки значений контекстов по параметрам человека копируются в новую
    версию с переводом идентификаторов (спека 3в §2.8): значение без отметки,
    «не уточнено», «разделы расходятся» и «не из списка» (с текстом). Строка
    «уточняется» не копируется: она ссылается на выведенное значение, которого в
    новой версии нет, и параметр становится недостающим. Значение строки без
    отметки всегда активно (спека 3в §2.2), поэтому перевод по `value_map`
    полон, кроме составного, не перенесённого за потерей частей: его строки
    становятся «не уточнено»."""
    if not parameter_map:
        return
    rows = db.execute(
        sa.select(ContextParameterValue)
        .where(
            ContextParameterValue.schema_id == current.id,
            ContextParameterValue.parameter_id.in_(list(parameter_map)),
            ContextParameterValue.refresh_requested_at.is_(None),
        )
        .order_by(ContextParameterValue.context_id, ContextParameterValue.parameter_id)
    ).scalars().all()
    # Составное, потерявшее части, не переносится: строки на нём становятся «не
    # уточнено» (спека упрощения каталога §2.3, место 5). Любая иная строка без
    # перевода — ошибка, как и раньше.
    dropped = {
        row.value_id for row in rows
        if row.value_id is not None and row.value_id not in value_map
    }
    if dropped:
        dropped = set(
            db.execute(
                sa.select(FamilyParameterValue.id).where(
                    FamilyParameterValue.id.in_(dropped),
                    FamilyParameterValue.composite_kind.is_not(None),
                )
            ).scalars()
        )
    copies = []
    for row in rows:
        carried_off = row.value_id in dropped
        copies.append(
            {
                "context_id": row.context_id, "schema_id": schema.id,
                "parameter_id": parameter_map[row.parameter_id],
                "value_id": (
                    None if row.value_id is None or carried_off else value_map[row.value_id]
                ),
                "source": ValueSource.none.value if carried_off else row.source,
                "job_id": None if carried_off else row.job_id, "created_at": row.created_at,
                "off_list_text": None if carried_off else row.off_list_text,
                "refresh_requested_at": None,
            }
        )
    if copies:
        db.execute(sa.insert(ContextParameterValue), copies)
        db.flush()


def _write_frozen_schema(
    db: Session, *, schema: FamilyParameterSchema, current: FamilyParameterSchema | None,
    answer: SchemaAnswer, job_id: int | None,
) -> None:
    """Общая часть заморозки: параметры человека текущей версии с их значениями
    и строками контекстов переносятся (номера 1..H), параметры ответа модели
    получают номера H+1..H+N (`origin = schema`), версия `building` -> `frozen`,
    прежняя текущая -> `superseded` (заморозка сохраняется), событие.
    Вызывающий уже взял блокировки и вынес вердикт."""
    from services.composite_values import find_or_create_composite
    from services.value_filters import glue_in_answer

    now = _now()
    described: list[dict[str, object]] = []
    carried = 0
    if current is not None:
        parameter_map, value_map, described = _carry_human_parameters(
            db, schema=schema, current=current
        )
        _carry_human_rows(
            db, schema=schema, current=current, parameter_map=parameter_map, value_map=value_map
        )
        carried = len(parameter_map)
    for parameter in answer.parameters:
        ordinal = carried + parameter.ordinal
        row = FamilyParameter(
            schema_id=schema.id, ordinal=ordinal, name=parameter.name.strip(),
            name_norm=normalize_value(parameter.name),
        )
        db.add(row)
        db.flush()
        seen: set[str] = set()
        texts: list[str] = []
        for text in parameter.values:
            norm = normalize_value(text)
            if norm in seen:
                continue  # дубль в ответе схлопывается: первое по порядку
            seen.add(norm)
            texts.append(text.strip())
        # Склейка, все части которой названы в этом же ответе, заводится составным
        # значением (спека упрощения каталога §2.3, место 5), а не простым.
        glue = glue_in_answer(texts)
        simple_rows: dict[int, FamilyParameterValue] = {}
        for index, text in enumerate(texts):
            if index in glue:
                continue
            simple_rows[index] = FamilyParameterValue(
                parameter_id=row.id, value=text, value_norm=normalize_value(text),
                origin=ValueOrigin.schema.value,
            )
            db.add(simple_rows[index])
        db.flush()
        for index, (kind, part_indexes) in glue.items():
            find_or_create_composite(
                db, parameter_id=row.id, kind=kind,
                part_ids=[simple_rows[part].id for part in part_indexes],
                context_id=None, source_text=texts[index],
            )
        described.append({"name": row.name, "values": len(seen)})
    db.flush()

    # Прежняя текущая версия уходит раньше: частичный уникальный индекс
    # допускает одну `frozen` на семью, и проверяется он сразу.
    if current is not None:
        current.status = SchemaStatus.superseded.value
        current.superseded_at = now
        db.flush()
    schema.status = SchemaStatus.frozen.value
    schema.frozen_at = now
    db.flush()
    record_event(
        db,
        event_type="family_schema_frozen",
        family_id=schema.family_id,
        payload={
            "schema_id": schema.id, "version": schema.version, "origin": schema.origin,
            "parameters": described, "job_id": job_id,
        },
    )


def _acquire_schema_locks(
    db: Session, *, schema_id: int, family_id: int, job_id: int | None
) -> tuple[FamilyParameterSchema, FamilyParameterSchema | None, SemanticJob | None]:
    """Семья `FOR UPDATE` -> версия `building` `FOR UPDATE` -> текущая `frozen`
    `FOR UPDATE` -> задание. Возвращает версию, текущую версию и задание."""
    _lock_families(db, [family_id], exclusive=True)
    schema = db.execute(_lock_schema_statement(schema_id, share=False)).scalar_one()
    current = db.execute(_lock_current_schema_statement(family_id)).scalar_one_or_none()
    job = db.execute(_lock_job_statement(job_id)).scalar_one() if job_id is not None else None
    return schema, current, job


def _family_context_ids(db: Session, family_id: int) -> list[int]:
    """Контексты, у которых семья (ожидаемая, а при её отсутствии текущая) —
    эта."""
    return list(
        db.execute(
            sa.select(CatalogContext.id).where(
                sa.func.coalesce(CatalogContext.pending_family_id, CatalogContext.work_family_id)
                == family_id
            )
        )
        .scalars()
        .all()
    )


def freeze_schema(
    db: Session, *, schema_id: int, answer: SchemaAnswer, guard: JobGuard | None,
    settings: Settings,
) -> FreezeOutcome:
    """Замораживает версию `building` по ответу `family_schema` (спека §2.6).

    Вердикт под блокировками: семья `active`, версия `building`, захват ещё
    наш, отпечаток текущий. Повторная заморозка уже `frozen`-версии —
    `not_applicable`. `guard=None` — вызов без задания, тогда вердикт — только
    состояние семьи и версии.

    Raises:
        AnswerSchemaError: имя или значение пусто после нормализации — до любой
            записи.
        ValueError: задание охраны не относится к этой версии схемы.
    """
    row = db.execute(
        sa.select(FamilyParameterSchema.family_id).where(FamilyParameterSchema.id == schema_id)
    ).one_or_none()
    if row is None:
        raise ValueError(f"версия схемы {schema_id} не найдена")
    family_id = row.family_id
    if guard is not None:
        subject = db.execute(
            sa.select(SemanticJob.kind, SemanticJob.family_id, SemanticJob.schema_id).where(
                SemanticJob.id == guard.job_id
            )
        ).one()
        if (subject.kind, subject.family_id, subject.schema_id) != (
            SemanticJobKind.family_schema.value, family_id, schema_id,
        ):
            raise ValueError(f"задание {guard.job_id} не относится к версии схемы {schema_id}")

    schema, current, job = _acquire_schema_locks(
        db, schema_id=schema_id, family_id=family_id,
        job_id=guard.job_id if guard is not None else None,
    )

    reason: UnappliedReason | None = None
    if job is not None and not _owns(job, guard):  # type: ignore[arg-type]
        reason = "lost_claim"
    else:
        family_status = db.execute(
            sa.select(WorkFamily.status).where(WorkFamily.id == family_id)
        ).scalar_one()
        if family_status != FamilyStatus.active.value or schema.status != SchemaStatus.building.value:
            reason = "not_applicable"
        elif job is not None:
            rendered = render_request_for(db, job, settings=settings)
            if rendered.request_hash != guard.expected_request_hash:  # type: ignore[union-attr]
                reason = "stale_fingerprint"
            elif rendered.candidates_hash == EMPTY_NAMES_CANDIDATES_HASH:
                # Задание ушло с пустым списком наименований: схема из нуля строк
                # не замораживается (спека 3б §2.16 п. 2а), версия остаётся
                # `building`.
                reason = "not_applicable"
    if reason is not None:
        if job is not None and reason != "lost_claim":
            _close_job_unapplied(job, reason)
            db.flush()
        return FreezeOutcome(applied=False, unapplied_reason=reason, schema_id=schema_id)

    _check_schema_answer(db, answer, current)
    _write_frozen_schema(
        db, schema=schema, current=current, answer=answer,
        job_id=job.id if job is not None else None,
    )
    if job is not None:
        job.status = SemanticJobStatus.done.value
        job.claim_token = None
        db.flush()
    # Прежняя версия ушла из `frozen`: её предложения и задание «можно отпустить»
    # убираются; новая версия с неразмеченным главным получает задание (спека
    # лестницы аналогов §2.7).
    refresh_inputs(
        db, [schema_id, *([current.id] if current is not None else [])], settings=settings
    )
    # Контексты семьи получают задания значений по новой версии (спека §2.6,
    # §2.7); сверка идёт в этой же транзакции, до коммита вызывающего.
    reconcile_or_defer(db, _family_context_ids(db, family_id))
    return FreezeOutcome(applied=True, unapplied_reason=None, schema_id=schema_id)


# ---------------------------------------------------------------------------
#  Обработка результата context_values
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class _Subject:
    """Что нужно блокировать: читается без блокировок до них и сверяется после."""

    catalog_position_id: int
    work_family_id: int | None
    pending_family_id: int | None
    work_variant_id: int | None


@dataclass(frozen=True)
class _Locked:
    subject: _Subject
    stale: bool
    context: CatalogContext
    catalog: CatalogPosition
    schema: FamilyParameterSchema | None
    job: SemanticJob | None


def _read_subject(db: Session, context_id: int) -> _Subject:
    row = db.execute(
        sa.select(
            ContextBucket.catalog_position_id,
            CatalogContext.work_family_id,
            CatalogContext.pending_family_id,
            CatalogContext.work_variant_id,
        )
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .where(CatalogContext.id == context_id)
    ).one_or_none()
    if row is None:
        raise ValueError(f"контекст {context_id} не найден")
    return _Subject(*row)


def _lock_catalog_row_statement(catalog_position_id: int):
    return (
        sa.select(CatalogPosition)
        .where(CatalogPosition.id == catalog_position_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _lock_context_statement(context_id: int):
    return (
        sa.select(CatalogContext)
        .where(CatalogContext.id == context_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _acquire_domain_locks(
    db: Session, *, context_id: int, schema_id: int, job_id: int | None
) -> _Locked:
    """Шаг (0) спеки §2.6: строка каталога `FOR UPDATE` -> семьи (текущая и
    ожидаемая) `FOR UPDATE` по возрастанию `id` -> версия схемы `FOR SHARE` ->
    прежний вариант `FOR UPDATE` -> контекст `FOR UPDATE` -> задание
    `FOR UPDATE`.

    Блокируется то, что прочитано до блокировок; после них чтение повторяется,
    и если контекст успел сменить строку каталога, семью, ожидание или вариант,
    результат помечается устаревшим (`stale`): полный перезахват здесь не
    нужен — отпечаток запроса всё равно разошёлся бы."""
    subject = _read_subject(db, context_id)
    catalog = db.execute(_lock_catalog_row_statement(subject.catalog_position_id)).scalar_one()
    family_ids = sorted(
        {fid for fid in (subject.work_family_id, subject.pending_family_id) if fid is not None}
    )
    _lock_families(db, family_ids, exclusive=True)
    schema = db.execute(_lock_schema_statement(schema_id, share=True)).scalar_one_or_none()
    if subject.work_variant_id is not None:
        db.execute(_lock_variant_statement(subject.work_variant_id)).all()
    context = db.execute(_lock_context_statement(context_id)).scalar_one()
    job = db.execute(_lock_job_statement(job_id)).scalar_one() if job_id is not None else None
    stale = _read_subject(db, context_id) != subject
    return _Locked(
        subject=subject, stale=stale, context=context, catalog=catalog, schema=schema, job=job
    )


def _is_applicable(db: Session, locked: _Locked) -> bool:
    """Применимость под блокировками: контекст не архивирован, есть членства,
    не `NOT_APPLICABLE`, строка каталога `TO_REVIEW` или
    `POSITION`, у контекста есть семья или ожидание, а `schema_id` — текущая
    версия этой семьи."""
    context = locked.context
    if context.archived_at is not None:
        return False
    if context.semantic_state == SemanticState.NOT_APPLICABLE.value:
        return False
    if locked.catalog.kind not in _APPLICABLE_CATALOG_KINDS:
        return False
    family_id = (
        context.pending_family_id
        if context.pending_family_id is not None
        else context.work_family_id
    )
    schema = locked.schema
    if (
        schema is None
        or schema.family_id != family_id
        or schema.status != SchemaStatus.frozen.value
    ):
        return False
    members = db.execute(
        sa.select(sa.func.count())
        .select_from(ContextMember)
        .where(ContextMember.context_id == context.id)
    ).scalar_one()
    return members > 0


def _pending_target_valid(db: Session, locked: _Locked) -> bool:
    """Ожидаемая семья — живая привязка (спека §2.5 п. 6): под её взятой
    блокировкой она `active`, а её единица равна единице строки каталога
    контекста (прямое сравнение, `None == None`)."""
    row = db.execute(
        sa.select(WorkFamily.status, WorkFamily.unit_id).where(
            WorkFamily.id == locked.context.pending_family_id
        )
    ).one_or_none()
    return (
        row is not None
        and row.status == FamilyStatus.active.value
        and row.unit_id == locked.catalog.unit_id
    )


def _pending_auto_still_allowed(db: Session, locked: _Locked) -> bool:
    """Автоматическое ожидание смены семьи ещё разрешено (спека пересмотра семей §5.3): текущее
    назначение не закреплено, на ожидаемую семью нет запрета, ответ, по которому поставлено
    ожидание, всё ещё `current`. Ожидание человека не проверяется (всегда `True`). Вызывается
    под блокировками семей и контекста, до первой доменной записи."""
    context = locked.context
    if context.pending_family_source != FamilySource.auto_suggestion.value:
        return True
    if context.work_family_id is not None and context.family_pinned_at is not None:
        return False
    if context.pending_family_id in banned_families(db, [context.id]).get(context.id, {}):
        return False
    if context.pending_suggestion_id is None:
        return True
    suggestion = db.get(FamilySuggestion, context.pending_suggestion_id)
    return suggestion is not None and suggestion_answer_state(db, suggestion) == "current"


def _values_verdict(
    db: Session, locked: _Locked, *, context_id: int, schema_id: int, guard: JobGuard | None,
    settings: Settings,
) -> UnappliedReason | None:
    """Шаг (1): `None` — результат применяется, иначе причина, по которой нет."""
    if guard is not None and not _owns(locked.job, guard):  # type: ignore[arg-type]
        return "lost_claim"
    if locked.stale:
        return "stale_fingerprint"
    if guard is not None and locked.job.schema_id != schema_id:  # type: ignore[union-attr]
        return "stale_fingerprint"
    if not _is_applicable(db, locked):
        return "not_applicable"
    if guard is not None:
        try:
            rendered = render_request_for(db, locked.job, settings=settings)  # type: ignore[arg-type]
        except SubjectNotRenderable:
            return "not_applicable"
        if rendered.request_hash != guard.expected_request_hash:
            return "stale_fingerprint"
    return None


def _listed_value_id(db: Session, *, parameter_id: int, text: str) -> int:
    """Значение списка параметра по точному тексту (слитые исключены)."""
    found = db.execute(
        sa.select(FamilyParameterValue.id).where(
            FamilyParameterValue.parameter_id == parameter_id,
            FamilyParameterValue.value == text,
            FamilyParameterValue.merged_into_id.is_(None),
            FamilyParameterValue.retired_at.is_(None),
        )
    ).scalar_one_or_none()
    if found is None:
        raise _schema_error("value_not_in_list", "значение не из списка параметра")
    return found


def _range_value_id(db: Session, *, parameter_id: int, text: str) -> int | None:
    """Значение диапазона параметра, которому принадлежит число из текста ответа
    (спека 3в §2.4, §2.6): среди активных (не слитых, не выведенных) значений, по
    границам. `None` — текст не одно число либо ни одно значение его не
    содержит."""
    number = parse_single_number(text)
    if number is None:
        return None
    rows = db.execute(
        sa.select(
            FamilyParameterValue.id, FamilyParameterValue.value,
            FamilyParameterValue.range_lo, FamilyParameterValue.range_hi,
        ).where(
            FamilyParameterValue.parameter_id == parameter_id,
            FamilyParameterValue.merged_into_id.is_(None),
            FamilyParameterValue.retired_at.is_(None),
        )
    ).all()
    id_of_label = {row.value: row.id for row in rows}
    try:
        target = range_for_number(
            [RangeValue(row.value, row.range_lo, row.range_hi) for row in rows], number
        )
    except ValueError:
        return None
    return id_of_label[target.label]


def _extend_with_value(
    db: Session, *, parameter_id: int, schema_id: int, family_id: int, context_id: int,
    text: str, added: list[int],
) -> int:
    """Значение ответа модели: найденное возвращается, новое расширяет список и
    увеличивает `revision` версии. `apply_values` держит версию `FOR SHARE`;
    повышение до `FOR NO KEY UPDATE` здесь безопасно, потому что единственный
    держатель `FOR SHARE` версии (запись ответа) берёт семью `FOR UPDATE`
    первым, а остальные писатели версии (правка, слияние значений) берут саму
    версию `FOR UPDATE`."""
    value_id, created = get_or_create_value(
        db, parameter_id=parameter_id, text=text, origin=ValueOrigin.extension
    )
    if not created:
        # Выведенное значение, названное заново, возвращается из истории (спека 3в
        # §2.6): строка контекста не должна ссылаться на значение вне списка.
        revived = db.execute(
            sa.update(FamilyParameterValue)
            .where(
                FamilyParameterValue.id == value_id,
                FamilyParameterValue.retired_at.is_not(None),
            )
            .values(retired_at=None)
            .execution_options(synchronize_session=False)
        )
        created = revived.rowcount > 0
    if created:
        bump_revision(db, schema_id)
        added.append(value_id)
        record_event(
            db,
            event_type="family_schema_value_added",
            family_id=family_id,
            payload={
                "parameter_id": parameter_id, "value_id": value_id, "value": text.strip(),
                "origin": ValueOrigin.extension.value, "context_id": context_id,
            },
        )
        record_action(
            db, kind="value_added", family_id=family_id, context_id=context_id,
            parameter_id=parameter_id, value_id=value_id,
            payload={
                "text": text.strip(), "origin_context_id": context_id,
                "from_composite_id": None,
            },
        )
    return value_id


def _switch_pending_family(db: Session, context: CatalogContext) -> int | None:
    """Шаг (5): ожидающая семья становится текущей, ожидание очищается, пишутся
    `context_family_assigned` и `context_family_pending` (`applied`), порождавшее
    предложение получает исход (`auto_pending` -> `auto_accepted`,
    `accepted_pending` -> `accepted`). Порог в событии — `pending_threshold`
    на момент решения, а не текущая настройка. Возвращает прежнюю семью."""
    pending = PendingState.of(context)
    assert pending is not None
    previous_family_id = context.work_family_id
    payload: dict[str, object] = {
        "from_family_id": previous_family_id,
        "to_family_id": context.pending_family_id,
        "source": context.pending_family_source,
    }
    source = context.pending_family_source
    if source in ("suggestion", "auto_suggestion"):
        payload["suggestion_id"] = context.pending_suggestion_id
    if source == "auto_suggestion":
        suggestion = db.get(FamilySuggestion, context.pending_suggestion_id)
        payload["threshold"] = str(context.pending_threshold)
        payload["confidence"] = str(suggestion.confidence)
    actor_id = context.pending_by
    # Закрепление ставится по способу назначения (спека пересмотра семей §5.1): решение
    # предложения и отмена-источник читаются до очистки ожидания.
    pin_decision = suggestion_decision(db, context.pending_suggestion_id)
    pin_action_id = context.pending_pin_action_id
    context.work_family_id = context.pending_family_id
    context.family_source = source
    context.family_by = context.pending_by
    context.family_at = _now()
    context.pending_family_id = None
    context.pending_family_source = None
    context.pending_suggestion_id = None
    context.pending_by = None
    context.pending_threshold = None
    context.pending_at = None
    context.pending_pin_action_id = None
    db.flush()
    pin_on_become_current(
        db, context, source=source, decision=pin_decision, pending_pin_action_id=pin_action_id,
        actor_id=actor_id,
    )
    record_event(
        db, event_type="context_family_assigned", context_id=context.id, actor_id=actor_id,
        payload=payload,
    )
    record_pending_outcome(db, context.id, pending, "applied", actor_id=None)
    return previous_family_id


def _reconcile_after_values(
    db: Session, context_id: int, *, guard: JobGuard | None, settings: Settings
) -> None:
    """Сверка контекста в конце `apply_values`. С охраной задания (ответ модели
    из исполнителя очереди) — с барьером: контекст, у семьи которого пачка в
    работе, повтор не получает, его подберёт проверка конца пачки (спека §2.4а).
    Без охраны — как у любой операции (`reconcile_or_defer`)."""
    if guard is None:
        reconcile_or_defer(db, [context_id])
        return
    reconcile_semantic_jobs(
        db, [context_id], cap=event_cap_from(settings), source="operation", values_barrier=True
    )


def apply_values(
    db: Session, *, context_id: int, schema_id: int, answer: ValuesAnswer, paths_hash: str,
    guard: JobGuard | None, settings: Settings,
    requested_ordinals: Sequence[int] | None = None,
    queue_auto_split: bool = True,
    split_suspect: bool = True,
) -> ApplyValuesOutcome:
    """Применяет результат `context_values` одной транзакцией (спека §2.6, шаги
    (0)-(8), 3в §2.4); коммит за вызывающим.

    (0) блокировки в порядке модуля; (1) вердикт публикации; (1а) состав
    `ordinal` ответа равен составу ЗАПРОШЕННЫХ параметров; (2) значения `new`
    вставляются, найденное разрешается до канонического (у закрытого параметра
    значение не из списка — строка `off_list`, у диапазона число относится к
    диапазону); (3) строки запрошенных параметров и строки других версий
    удаляются, строки запрошенных вставляются заново, строки остальных
    параметров действующей версии не меняются; (4) вариант по ключу набора
    активных главных из сохранённых и новых строк — если у главного всё ещё нет
    строки (или она «уточняется»), вариант и ожидающая семья остаются прежними;
    (5) переключение ожидающей семьи, вариант и подсказка о расхождении путей
    записываются контексту; (6) строка `TO_REVIEW` становится `POSITION`; (7)
    события и задание `done`; (8) прежний вариант архивируется, если на нём
    не осталось контекстов; затем волна перезапроса после расширений списка
    и сверка контекста.

    `requested_ordinals` — номера, на которые отвечает ответ: `None` — номера
    задания охраны (`NULL` у задания — все активные параметры), без задания —
    все активные; `()` — завершение без модели (ничего не запрошено, вариант
    назначается по сохранённым строкам).

    `queue_auto_split` — после назначения варианта ставить (или, при пометке «автоделение не
    трогает», снимать) задание автоделения контекста «к делению» (спека упрощения каталога
    §2.5). Само автоделение и отмена деления применяют значения с `False`: задание они ведут
    сами.

    `split_suspect` — считать ли подсказку `'path_suspect'` (спека разбиения по разделам §3.2):
    шаг (5) ставит `'path_conflict'`, если у главного параметра `source = path_conflict`; иначе
    `'path_suspect'`, если `split_suspect` и `suspect_due` не пуст; иначе подсказки нет. Внутри
    автоделения и отмены деления подсказки ставит само автоделение — они зовут с `False`.

    Raises:
        AnswerSchemaError: ответ не согласуется со схемой (состав `ordinal`,
            значение не из списка, пустое после нормализации) — до любой
            записи; вызывающий откатывает транзакцию.
        ValueError: задание охраны не относится к контексту.
    """
    from services.value_filters import assembled_text, resolve_new_value, resolve_several

    if guard is not None:
        subject = db.execute(
            sa.select(SemanticJob.kind, SemanticJob.context_id).where(
                SemanticJob.id == guard.job_id
            )
        ).one()
        if (subject.kind, subject.context_id) != (
            SemanticJobKind.context_values.value, context_id,
        ):
            raise ValueError(f"задание {guard.job_id} не относится к контексту {context_id}")

    locked = _acquire_domain_locks(
        db, context_id=context_id, schema_id=schema_id,
        job_id=guard.job_id if guard is not None else None,
    )
    reason = _values_verdict(
        db, locked, context_id=context_id, schema_id=schema_id, guard=guard, settings=settings
    )
    if reason is not None:
        if locked.job is not None and reason != "lost_claim":
            _close_job_unapplied(locked.job, reason)
            db.flush()
        return _unapplied_values(reason)

    context = locked.context
    if context.pending_family_id is not None and not _pending_target_valid(db, locked):
        # Ожидаемая семья архивирована в обход запретов либо сменила единицу:
        # результат не применяется, ожидание снято, контекст живёт прежним
        # решением; задание закрыто отменой.
        clear_pending(db, context, outcome="cancelled", actor_id=None)
        if locked.job is not None:
            _close_job_unapplied(locked.job, "not_applicable")
        db.flush()
        _reconcile_after_values(db, context_id, guard=guard, settings=settings)
        return _unapplied_values("not_applicable")
    if context.pending_family_id is not None and not _pending_auto_still_allowed(db, locked):
        # Автоматическое ожидание больше не разрешено: назначение закреплено иным путём, на
        # ожидаемую семью поставлен запрет либо ответ перестал быть текущим (спека пересмотра
        # семей §5.3). Путь тот же, что у неживой ожидаемой семьи.
        clear_pending(db, context, outcome="cancelled", actor_id=None)
        if locked.job is not None:
            _close_job_unapplied(locked.job, "not_applicable")
        db.flush()
        _reconcile_after_values(db, context_id, guard=guard, settings=settings)
        return _unapplied_values("not_applicable")
    schema = locked.schema
    family_id = (
        context.pending_family_id
        if context.pending_family_id is not None
        else context.work_family_id
    )
    parameters = db.execute(
        sa.select(
            FamilyParameter.id, FamilyParameter.ordinal, FamilyParameter.value_kind,
            FamilyParameter.closed, FamilyParameter.archived_at,
        ).where(FamilyParameter.schema_id == schema_id)
    ).all()
    parameter_ids = {row.ordinal: row.id for row in parameters}
    meta = {row.ordinal: row for row in parameters}
    active = {row.ordinal for row in parameters if row.archived_at is None}
    if requested_ordinals is not None:
        requested = set(requested_ordinals)
    elif locked.job is not None and locked.job.requested_ordinals is not None:
        requested = set(locked.job.requested_ordinals)
    else:
        requested = set(active)
    requested &= active
    items = {item.ordinal: item for item in answer.items}
    if len(items) != len(answer.items) or set(items) != requested:
        raise _schema_error(
            "bad_ordinal",
            f"ordinal ответа {sorted(i.ordinal for i in answer.items)} не совпадают с "
            f"запрошенными параметрами {sorted(requested)}",
        )
    listed: dict[int, int] = {}
    for item in answer.items:
        if item.kind == "new" and not normalize_value(item.value or ""):
            raise _schema_error(
                "empty_value", f"ordinal {item.ordinal}: значение пусто после нормализации"
            )
        if item.kind == "several" and not all(normalize_value(text) for text in item.values or ()):
            raise _schema_error(
                "empty_value", f"ordinal {item.ordinal}: значение пусто после нормализации"
            )
        if item.kind == "value":
            listed[item.ordinal] = _listed_value_id(
                db, parameter_id=parameter_ids[item.ordinal], text=item.value or ""
            )

    # (2) значения
    added: list[int] = []
    extended_parameter_ids: set[int] = set()
    value_ids: dict[int, int | None] = {}
    sources: dict[int, str] = {}
    off_list_text: dict[int, str] = {}
    for ordinal in sorted(items):
        item = items[ordinal]
        parameter = meta[ordinal]
        if item.kind == "value":
            value_ids[ordinal] = listed[ordinal]
            sources[ordinal] = item.source or ""
        elif item.kind in ("new", "several"):
            text = (
                (item.value or "").strip() if item.kind == "new"
                else assembled_text(item.combine or "all", item.values or ())
            )
            if parameter.value_kind == ParameterValueKind.range.value:
                # Параметр-диапазон: число в ответе система относит к диапазону
                # сама; не число (и любое `several`) — значение не из списка.
                range_value_id = (
                    _range_value_id(db, parameter_id=parameter_ids[ordinal], text=text)
                    if item.kind == "new" else None
                )
                if range_value_id is not None:
                    value_ids[ordinal] = range_value_id
                    sources[ordinal] = item.source or ""
                    continue
            else:
                if item.kind == "new":
                    resolved = resolve_new_value(
                        db, parameter_id=parameter_ids[ordinal], text=text, context_id=context_id
                    )
                else:
                    resolved = resolve_several(
                        db, parameter_id=parameter_ids[ordinal], combine=item.combine or "all",
                        texts=item.values or (), context_id=context_id,
                    )
                added.extend(resolved.added_ids)
                if resolved.added_ids:
                    extended_parameter_ids.add(parameter_ids[ordinal])
                if resolved.action == "none":
                    value_ids[ordinal] = None
                    sources[ordinal] = ValueSource.none.value
                    continue
                if resolved.action != "off_list":
                    value_ids[ordinal] = resolved.value_id
                    sources[ordinal] = item.source or ""
                    continue
                text = resolved.text or text
            value_ids[ordinal] = None
            sources[ordinal] = ValueSource.off_list.value
            off_list_text[ordinal] = text
        else:
            value_ids[ordinal] = None
            sources[ordinal] = (
                ValueSource.path_conflict.value if item.kind == "conflict"
                else ValueSource.none.value
            )

    # (3) строки запрошенных параметров заменяются, строки других версий
    # удаляются, строки остальных параметров действующей версии остаются как есть
    requested_parameter_ids = [parameter_ids[ordinal] for ordinal in sorted(requested)]
    db.execute(
        sa.delete(ContextParameterValue).where(
            ContextParameterValue.context_id == context_id,
            sa.or_(
                ContextParameterValue.schema_id != schema_id,
                ContextParameterValue.parameter_id.in_(requested_parameter_ids),
            ),
        )
    )
    rows = [
        {
            "context_id": context_id, "schema_id": schema_id,
            "parameter_id": parameter_ids[ordinal], "value_id": value_ids[ordinal],
            "source": sources[ordinal], "job_id": guard.job_id if guard is not None else None,
            "off_list_text": off_list_text.get(ordinal),
        }
        for ordinal in sorted(items)
    ]
    if rows:
        db.execute(sa.insert(ContextParameterValue), rows)

    # Строки всех параметров действующей версии после записи: сохранённые и новые.
    stored = {
        row.ordinal: row
        for row in db.execute(
            sa.select(
                FamilyParameter.ordinal, ContextParameterValue.value_id,
                ContextParameterValue.source, ContextParameterValue.refresh_requested_at,
            )
            .join(FamilyParameter, FamilyParameter.id == ContextParameterValue.parameter_id)
            .where(
                ContextParameterValue.context_id == context_id,
                ContextParameterValue.schema_id == schema_id,
            )
        ).all()
        if row.ordinal in active
    }
    kept_ordinals = sorted(ordinal for ordinal in stored if ordinal not in requested)

    # (4) вариант: в ключ идут значения активных главных параметров из строк
    # контекста; без полного набора (нет строки или она «уточняется») контекст
    # остаётся в прежнем решении
    previous_variant_id = context.work_variant_id
    main_ordinals = active_main_ordinals(db, schema_id)
    if any(
        ordinal not in stored or stored[ordinal].refresh_requested_at is not None
        for ordinal in main_ordinals
    ):
        resolved = None
    else:
        resolved = _resolve_variant(
            db, family_id=family_id, schema_id=schema_id,
            value_ids_by_ordinal={ordinal: stored[ordinal].value_id for ordinal in main_ordinals},
        )

    switched = False
    promoted = False
    previous_archived = False
    variant_id = previous_variant_id
    if resolved is not None:
        variant = resolved.variant
        variant_id = variant.id

        # (5) ожидание, вариант, подсказка
        switched = context.pending_family_id is not None
        if switched:
            _switch_pending_family(db, context)
        context.work_variant_id = variant.id
        context.variant_at = _now()
        # Схема без активных параметров: путей у варианта нет, хэш — константа
        # пустого списка.
        context.variant_paths_hash = paths_hash if active else paths_hash_of(())
        if any(row.source == ValueSource.path_conflict.value for row in stored.values()):
            context.variant_split_hint = "path_conflict"
        elif split_suspect and suspect_due(db, context_id):
            context.variant_split_hint = "path_suspect"
        else:
            context.variant_split_hint = None
        db.flush()

        # (6) промоушен
        promoted = locked.catalog.kind == CatalogKind.TO_REVIEW.value
        if promoted:
            locked.catalog.kind = CatalogKind.POSITION.value
            db.flush()

        # (7) событие
        record_event(
            db,
            event_type="context_variant_assigned",
            context_id=context_id,
            payload={
                "from_variant_id": previous_variant_id,
                "to_variant_id": variant.id,
                "schema_version": schema.version,
                "values": {
                    str(ordinal): {"value_id": value_ids[ordinal], "source": sources[ordinal]}
                    for ordinal in sorted(items)
                },
                "answered_ordinals": sorted(items),
                "kept_ordinals": kept_ordinals,
                "promoted": promoted,
                "reactivated_variant": resolved.reactivated,
            },
        )
    if locked.job is not None:
        locked.job.status = SemanticJobStatus.done.value
        locked.job.claim_token = None
        db.flush()

    # (8) прежний вариант
    if previous_variant_id is not None:
        previous_archived = archive_variant_if_empty(db, previous_variant_id)

    # Волна перезапроса после расширений списка (спека §2.6, §2.8): собственное
    # задание уже `done` (шаг 7) и в счёт не входит; затем сверка самого контекста
    # в той же транзакции.
    for parameter_id in sorted(extended_parameter_ids):
        schedule_extension_wave(db, family_id=family_id, parameter_id=parameter_id)
    if added:
        # Список значений параметра — вход запроса «можно отпустить» (спека лестницы
        # аналогов §2.7): предложения и задание версии пересматриваются.
        refresh_inputs(db, [schema_id], settings=settings)
    _reconcile_after_values(db, context_id, guard=guard, settings=settings)
    if resolved is not None and queue_auto_split:
        from services.auto_split import schedule_auto_split

        schedule_auto_split(db, context_id=context_id, settings=settings)

    return ApplyValuesOutcome(
        applied=True, unapplied_reason=None, variant_id=variant_id,
        previous_variant_id=previous_variant_id, promoted=promoted, family_switched=switched,
        values_added=tuple(added), previous_archived=previous_archived,
    )


def mark_context_not_work(db: Session, *, context_id: int, actor_id: int) -> None:
    """«Не работа» контексту (спека §2.10): `semantic_state := NOT_APPLICABLE`;
    семья, ожидание, вариант, значения и `variant_split_hint` сняты; событие
    `context_not_work` (`reason = manual`). Строка каталога не меняется.
    Задания контекста снимает сверка очереди, вызванная здесь же, до `commit`
    вызывающего.

    Блокировки: текущая и ожидаемая семьи `FOR SHARE`, затем вариант и контекст
    `FOR UPDATE`; строка каталога не нужна — её вид не меняется.

    Состояние терминально, как у `set_kind(HEADER|TRASH)` (спека 1 §2.5):
    повтор на `NOT_APPLICABLE` контексте — отказ, а не «ничего».

    Raises:
        WorkFamilyError: контекст не найден (`REFUSE_CONTEXT_NOT_FOUND`);
            архивирован (`REFUSE_CONTEXT_ARCHIVED`); уже `NOT_APPLICABLE`
            (`REFUSE_CONTEXT_NOT_APPLICABLE`).
        FamilyLockMismatch: семья контекста сменилась при захвате дважды.
    """
    unstable = acquire_family_locks(
        db, [(context_id, None)], release_on_failure=True, lock_variants=True
    )
    if unstable:
        raise FamilyLockMismatch(sorted(unstable))
    context = db.execute(
        sa.select(CatalogContext)
        .where(CatalogContext.id == context_id)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )
    if context.archived_at is not None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_ARCHIVED, f"контекст {context_id} архивирован", context_id=context_id
        )
    if context.semantic_state == SemanticState.NOT_APPLICABLE.value:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_APPLICABLE,
            f"контекст {context_id} уже помечен как не работа (NOT_APPLICABLE)",
            context_id=context_id,
        )

    take_context_off_work(db, context, actor_id=actor_id, reason="manual")
    reconcile_or_defer(db, [context_id])


def take_context_off_work(
    db: Session, context: CatalogContext, *, actor_id: int, reason: str
) -> None:
    """Переход контекста в «не работа» под уже взятыми блокировками вызывающего
    (семьи, вариант, контекст — порядок фичи): ожидание снято, вариант и значения
    сняты (опустевший вариант архивирован), семья снята, `semantic_state :=
    NOT_APPLICABLE`, событие `context_not_work` с `reason`. Сверку очереди
    вызывает вызывающий: он знает весь набор затронутых контекстов.

    Контекст, уже `NOT_APPLICABLE` и ничего не несущий (ни семьи, ни ожидания;
    вариант без семьи невозможен — `ck_catalog_contexts_variant_needs_family`),
    остаётся как есть и события не получает."""
    was_clean = (
        context.semantic_state == SemanticState.NOT_APPLICABLE.value
        and context.work_family_id is None
        and context.pending_family_id is None
    )
    cleared_family_id = context.work_family_id
    clear_pending(db, context, outcome="cancelled", actor_id=actor_id)
    cleared_variant_id = clear_variant(db, context_id=context.id)
    context.work_family_id = None
    context.family_source = None
    context.family_by = None
    context.family_at = None
    clear_pin(db, context)  # закрепление относится к назначению, а семьи больше нет
    context.semantic_state = SemanticState.NOT_APPLICABLE.value
    db.flush()
    if was_clean:
        return
    record_event(
        db,
        event_type="context_not_work",
        context_id=context.id,
        actor_id=actor_id,
        payload={
            "reason": reason,
            "cleared_family_id": cleared_family_id,
            "cleared_variant_id": cleared_variant_id,
        },
    )


REFUSE_CONTEXT_NOT_REOPENABLE_STATE = "context_not_reopenable_state"
REFUSE_CONTEXT_NOT_APPLICABLE_BY_POSITION = "context_not_applicable_by_position"


def is_reopenable(*, semantic_state: str, catalog_kind: str, archived: bool) -> bool:
    """Можно ли вернуть контекст в разбор (спека 3б §2.8, решение 12): он не
    архивирован, `NOT_APPLICABLE`, а его строка каталога вне `HEADER`,
    `LOT_HEADER`, `TRASH`. Для `NOT_APPLICABLE` контекста вне этого множества
    строк это равносильно «неприменим по решению человека» (спека §1.5): вид
    строки выходит из множества нигде, поэтому строка в нём — решение Review.

    Чистая функция: её зовут `reopen_context` под блокировками и карточка
    контекста по прочитанному, и решение у них одно."""
    return (
        not archived
        and semantic_state == SemanticState.NOT_APPLICABLE.value
        and catalog_kind not in _NOT_APPLICABLE_CATALOG_KINDS
    )


def reopen_context(db: Session, *, context_id: int, actor_id: int) -> CatalogContext:
    """«Вернуть в разбор» (спека 3б §2.8): контекст «не работа» человека снова в
    разборе — `semantic_state := CONFIRMED`, если вид поставил человек
    (`semantic_kind_source = manual`), иначе `SUGGESTED`; семья, вариант и значения
    остаются пустыми; событие `context_reopened`; сверка очереди той же
    транзакцией ставит задание предложения применимому контексту; выполненное
    задание текущего отпечатка с предложением, разобранным любым решением, кроме
    отклонения, возвращается в `pending` (решение остаётся в истории), с
    отклонённым — нет, с неразобранным — предложение публикуется повторно.

    Блокировки — порядок фичи «строка -> семья -> вариант -> контекст»: строка
    каталога `FOR SHARE` (глобальная пометка берёт её `FOR UPDATE`, поэтому вид
    не меняется под нами), затем `acquire_family_locks` контекста. Проверки — после
    блокировок, по перечитанному: до блокировки читается только то, какую
    строку блокировать.

    Raises:
        WorkFamilyError: контекст не найден (`context_not_found`); архивирован
            (`context_archived`); не `NOT_APPLICABLE`
            (`context_not_reopenable_state`); строка размечена в Review
            (`context_not_applicable_by_position`).
        FamilyLockMismatch: семья контекста сменилась при захвате дважды.
    """
    position_id = db.execute(
        sa.select(ContextBucket.catalog_position_id)
        .join(CatalogContext, CatalogContext.bucket_id == ContextBucket.id)
        .where(CatalogContext.id == context_id)
    ).scalar_one_or_none()
    if position_id is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )
    catalog_kind = db.execute(
        sa.select(CatalogPosition.kind)
        .where(CatalogPosition.id == position_id)
        .with_for_update(read=True)
    ).scalar_one()

    unstable = acquire_family_locks(
        db, [(context_id, None)], release_on_failure=True, lock_variants=True
    )
    if unstable:
        raise FamilyLockMismatch(sorted(unstable))
    context = db.execute(
        sa.select(CatalogContext)
        .where(CatalogContext.id == context_id)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if context is None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_FOUND, f"контекст {context_id} не найден", context_id=context_id
        )
    if context.archived_at is not None:
        raise WorkFamilyError(
            REFUSE_CONTEXT_ARCHIVED, f"контекст {context_id} архивирован", context_id=context_id
        )
    if context.semantic_state != SemanticState.NOT_APPLICABLE.value:
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_REOPENABLE_STATE,
            "Контекст не отмечен «не работа» — возвращать нечего.",
            context_id=context_id,
        )
    if not is_reopenable(
        semantic_state=context.semantic_state, catalog_kind=catalog_kind, archived=False
    ):
        raise WorkFamilyError(
            REFUSE_CONTEXT_NOT_APPLICABLE_BY_POSITION,
            f"Строка каталога размечена в Review как «{catalog_kind}» — её вид решается там.",
            context_id=context_id,
            catalog_kind=catalog_kind,
        )

    to_state = (
        SemanticState.CONFIRMED.value
        if context.semantic_kind_source == DecisionSource.manual.value
        else SemanticState.SUGGESTED.value
    )
    context.semantic_state = to_state
    db.flush()
    record_event(
        db,
        event_type="context_reopened",
        context_id=context_id,
        actor_id=actor_id,
        payload={"from_state": SemanticState.NOT_APPLICABLE.value, "to_state": to_state},
    )
    # Выполненное задание с уже разобранным предложением обычная сверка не
    # перезапускает; на возврате это нужно (спека §2.8) — единственный такой путь.
    revive_answered_suggestion_job(db, context_id)
    reconcile_or_defer(db, [context_id])
    return context


#: Коды отказов жизни схемы (доменная ошибка `WorkFamilyError`); HTTP-коды
#: назначает слой маршрутов.
REFUSE_SCHEMA_NO_BUILDING = "schema_no_building"
REFUSE_SCHEMA_BUILDING = "schema_building"
REFUSE_SCHEMA_NO_CURRENT = "schema_no_current"
REFUSE_SCHEMA_PARAMETER_RENAMED = "schema_parameter_renamed"
REFUSE_SCHEMA_VALUE_REMOVED = "schema_value_removed"
REFUSE_SCHEMA_BLANK = "schema_blank"
REFUSE_SCHEMA_BAD_ORDINALS = "schema_bad_ordinals"
REFUSE_PARAMETER_NOT_FOUND = "parameter_not_found"
REFUSE_VALUE_NOT_FOUND = "value_not_found"
REFUSE_MERGE_OTHER_PARAMETER = "merge_values_other_parameter"
REFUSE_MERGE_SOURCE_MERGED = "merge_source_merged"
REFUSE_MERGE_CYCLE = "merge_value_cycle"
REFUSE_MERGE_VALUE_RETIRED = "merge_value_retired"

def _lock_family_for_schema_life(
    db: Session, family_id: int, *, require_active: bool
) -> None:
    """Семья `FOR UPDATE` первой в каждой операции жизни схемы."""
    _lock_families(db, [family_id], exclusive=True)
    status = db.execute(
        sa.select(WorkFamily.status).where(WorkFamily.id == family_id)
    ).scalar_one_or_none()
    if status is None:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_FOUND, f"семья {family_id} не найдена", family_id=family_id
        )
    if require_active and status != FamilyStatus.active.value:
        raise WorkFamilyError(
            REFUSE_FAMILY_NOT_ACTIVE, f"семья {family_id} не активна", family_id=family_id
        )


def _lock_building_schema_statement(family_id: int):
    return (
        sa.select(FamilyParameterSchema)
        .where(
            FamilyParameterSchema.family_id == family_id,
            FamilyParameterSchema.status == SchemaStatus.building.value,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def cancel_building_version(db: Session, schema: FamilyParameterSchema) -> None:
    """Единственный переход версии `building` -> `cancelled`: незавершённые
    задания версии (`pending`, `privacy_hold`, `error`) отменяются как
    `not_applicable` в той же транзакции; `running` не трогается — его результат
    заморозка отвергнет, потому что версия уже не `building`.

    Вызывающий держит семью и версию `FOR UPDATE`; задания блокируются здесь,
    после доменных строк."""
    schema.status = SchemaStatus.cancelled.value
    schema.cancelled_at = _now()
    open_jobs = [
        job_id
        for (job_id,) in db.execute(
            sa.select(SemanticJob.id)
            .where(
                SemanticJob.kind == SemanticJobKind.family_schema.value,
                SemanticJob.schema_id == schema.id,
                SemanticJob.status.in_(
                    (
                        SemanticJobStatus.pending.value,
                        SemanticJobStatus.privacy_hold.value,
                        SemanticJobStatus.error.value,
                    )
                ),
            )
            .order_by(SemanticJob.id)
            .with_for_update()
        )
    ]
    if open_jobs:
        db.execute(
            sa.update(SemanticJob)
            .where(SemanticJob.id.in_(open_jobs))
            .values(
                status=SemanticJobStatus.cancelled.value,
                cancel_reason=SemanticCancelReason.not_applicable.value,
            )
        )


def rebuild_schema(
    db: Session, *, family_id: int, actor_id: int, cap: EventCap | object | None = None
) -> FamilyParameterSchema:
    """Пересборка схемы семьи (спека §2.8): версия `building` и задание
    `family_schema`. Версия `building` уже есть — возвращается она же
    (идемпотентно); версию заводит та же функция, что сверку (параллельные
    вызовы одной семьи сериализует замок семьи, а частичный UNIQUE стережёт
    версию), задание ставит сверка семьи в этой же транзакции.

    `cap` — потолок события сверки: по умолчанию (`None`) из настроек;
    `NO_CAP` — задание не удерживается потолком (человек подтвердил его
    стоимость в preview).

    `actor_id` в записи не участвует: версия `building` создаётся как у сверки
    (`origin='model'`), кто её заморозит — решает заморозка."""
    del actor_id
    _lock_family_for_schema_life(db, family_id, require_active=True)
    schema_id = _ensure_building_version(db, family_id)
    assert schema_id is not None  # вставка либо перечитывание победившей версии
    schema = db.execute(_lock_schema_statement(schema_id, share=False)).scalar_one()
    # Сверка по семье, а не по контекстам: у семьи без контекстов задание
    # схемы иначе не появилось бы, и версия `building` висела бы без работы.
    reconcile_family_schemas(
        db, [family_id], cap=event_cap_from(app_settings) if cap is None else cap,
        source="operation",
    )
    return schema


def cancel_schema_build(db: Session, *, family_id: int, actor_id: int) -> None:
    """Отмена пересборки (спека §2.8): версия `building` -> `cancelled` и
    отмена её заданий одним переходом. Сверка не вызывается: переход ничего
    не меняет в запросах контекстов.

    Raises:
        WorkFamilyError: семьи нет; у семьи нет версии `building`."""
    del actor_id
    _lock_family_for_schema_life(db, family_id, require_active=False)
    schema = db.execute(_lock_building_schema_statement(family_id)).scalar_one_or_none()
    if schema is None:
        raise WorkFamilyError(
            REFUSE_SCHEMA_NO_BUILDING, f"у семьи {family_id} нет пересборки схемы",
            family_id=family_id,
        )
    cancel_building_version(db, schema)
    db.flush()


def _lock_values_statement(value_ids: Sequence[int]):
    return (
        sa.select(FamilyParameterValue)
        .where(FamilyParameterValue.id.in_(list(value_ids)))
        .order_by(FamilyParameterValue.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _lock_variants_statement(variant_ids: Sequence[int]):
    return (
        sa.select(WorkVariant)
        .where(WorkVariant.id.in_(list(variant_ids)))
        .order_by(WorkVariant.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _lock_contexts_statement(context_ids: Sequence[int]):
    return (
        sa.select(CatalogContext.id)
        .where(CatalogContext.id.in_(list(context_ids)))
        .order_by(CatalogContext.id)
        .with_for_update()
    )


def merge_parameter_values(
    db: Session, *, parameter_id: int, source_value_id: int, target_value_id: int,
    actor_id: int | None, cascade: bool = False, keep_origin: bool = False,
) -> Mapping[int, int]:
    """Слияние синонимов значений одного параметра (спека §2.8): источник
    становится синонимом цели. Возвращает отображение «вариант-источник ->
    вариант-цель» по слитым вариантам.

    Порядок блокировок: семья, версия схемы, значения, варианты по `id`,
    контексты по `id`. Цель канонизируется по цепочке слияния; цель, ставшая
    источником, — отказ (цикл). Вариант с источником, набор которого с целью
    уже есть, сливается с ним: контексты переводятся, источник архивируется
    с `merged_into_id`, его ключ и построчные значения остаются историей;
    архивный вариант-цель с пришедшими контекстами возвращается в `active`.
    Без такого набора ключ и строки варианта переписываются, он остаётся тем
    же. Варианты, уже слитые раньше, — история и не трогаются. `keep_origin` —
    системное слияние: происхождение параметра остаётся прежним (человек слияние не делал).

    Raises:
        WorkFamilyError: параметра нет или он архивный; значения нет; значения разных
            параметров; источник уже слит; каноническая цель — сам источник
            или его предок; источник или каноническая цель выведены из
            списка (`REFUSE_MERGE_VALUE_RETIRED`); составное и простое значение либо
            составные разного вида (`merge_values_composite_mismatch`). Слияние,
            которое делает сам сервис составных (`cascade`), пары составное -> простое
            не отказывает: часть слили с другой частью, и составное стало ею.
    """
    from services.composite_values import REFUSE_MERGE_COMPOSITE_MISMATCH, rebuild_after_part_merge
    from services.human_decisions import rewrite_after_merge

    located = db.execute(
        sa.select(
            FamilyParameter.schema_id, FamilyParameterSchema.family_id, FamilyParameter.role
        )
        .join(FamilyParameterSchema, FamilyParameterSchema.id == FamilyParameter.schema_id)
        .where(FamilyParameter.id == parameter_id)
    ).one_or_none()
    if located is None:
        raise WorkFamilyError(
            REFUSE_PARAMETER_NOT_FOUND, f"параметр {parameter_id} не найден",
            parameter_id=parameter_id,
        )
    schema_id, family_id, _unlocked_role = located
    _lock_families(db, [family_id], exclusive=True)
    # Слияние всегда пишет в версию (`revision`), поэтому версия берётся
    # `FOR UPDATE` сразу, а не `FOR SHARE` с повышением.
    db.execute(_lock_schema_statement(schema_id, share=False)).scalar_one()
    # Архивный параметр схема не отдаёт, а слияние переписало бы историю вариантов;
    # признак и роль перечитываются под замками: правка архивирует параметр и меняет
    # его роль под замком семьи, а от роли зависит, трогает ли слияние варианты.
    parameter_role, archived_at = db.execute(
        sa.select(FamilyParameter.role, FamilyParameter.archived_at).where(
            FamilyParameter.id == parameter_id
        )
    ).one()
    if archived_at is not None:
        raise WorkFamilyError(
            REFUSE_PARAMETER_NOT_FOUND, f"параметр {parameter_id} не найден",
            parameter_id=parameter_id,
        )

    found = {
        row.id: row
        for row in db.execute(
            sa.select(
                FamilyParameterValue.id, FamilyParameterValue.parameter_id,
                FamilyParameterValue.merged_into_id,
            ).where(FamilyParameterValue.id.in_([source_value_id, target_value_id]))
        ).all()
    }
    for value_id in (source_value_id, target_value_id):
        if value_id not in found:
            raise WorkFamilyError(
                REFUSE_VALUE_NOT_FOUND, f"значение {value_id} не найдено", value_id=value_id
            )
        if found[value_id].parameter_id != parameter_id:
            raise WorkFamilyError(
                REFUSE_MERGE_OTHER_PARAMETER,
                f"значение {value_id} не из параметра {parameter_id}", value_id=value_id,
            )
    if found[source_value_id].merged_into_id is not None:
        raise WorkFamilyError(
            REFUSE_MERGE_SOURCE_MERGED, f"значение {source_value_id} уже слито",
            value_id=source_value_id,
        )
    canonical_id = canonical_value_id(db, target_value_id)
    if canonical_id == source_value_id:
        raise WorkFamilyError(
            REFUSE_MERGE_CYCLE,
            f"цель {target_value_id} совпадает с источником {source_value_id} или слита в него",
            value_id=target_value_id,
        )
    locked_values = {
        value.id: value
        for value in db.execute(_lock_values_statement({source_value_id, canonical_id})).scalars()
    }
    source_value = locked_values[source_value_id]
    if not cascade and source_value.composite_kind != locked_values[canonical_id].composite_kind:
        raise WorkFamilyError(
            REFUSE_MERGE_COMPOSITE_MISMATCH,
            f"значения {source_value_id} и {canonical_id}: составное сливается только с "
            "составным того же вида",
            value_id=source_value_id,
        )
    for retired_id in (source_value_id, canonical_id):
        if locked_values[retired_id].retired_at is not None:
            raise WorkFamilyError(
                REFUSE_MERGE_VALUE_RETIRED, f"значение {retired_id} выведено из списка",
                value_id=retired_id,
            )

    # Варианты с источником и существующие варианты с набором «с целью».
    ordinal_of = {
        row.id: row.ordinal
        for row in db.execute(
            sa.select(FamilyParameter.id, FamilyParameter.ordinal).where(
                FamilyParameter.schema_id == schema_id
            )
        ).all()
    }
    # Варианты образуют главные параметры: слияние значений второстепенного
    # вариантов не касается, меняются только строки контекстов и само значение.
    source_variant_ids = (
        sorted(
            db.execute(
                sa.select(WorkVariantValue.variant_id)
                .join(WorkVariant, WorkVariant.id == WorkVariantValue.variant_id)
                .where(
                    WorkVariantValue.schema_id == schema_id,
                    WorkVariantValue.value_id == source_value_id,
                    WorkVariant.merged_into_id.is_(None),
                )
                .distinct()
            )
            .scalars()
            .all()
        )
        if parameter_role == ParameterRole.main.value
        else []
    )
    new_key_of: dict[int, str] = {}
    for variant_id in source_variant_ids:
        sets: dict[int, int | None] = {}
        for row in db.execute(
            sa.select(WorkVariantValue.parameter_id, WorkVariantValue.value_id).where(
                WorkVariantValue.variant_id == variant_id
            )
        ).all():
            sets[ordinal_of[row.parameter_id]] = (
                canonical_id if row.value_id == source_value_id else row.value_id
            )
        new_key_of[variant_id] = values_key_of(sets)
    existing_by_key = (
        {
            row.values_key: row.id
            for row in db.execute(
                sa.select(WorkVariant.id, WorkVariant.values_key).where(
                    WorkVariant.schema_id == schema_id,
                    WorkVariant.values_key.in_(list(new_key_of.values())),
                )
            ).all()
        }
        if new_key_of
        else {}
    )
    lock_ids = sorted(set(source_variant_ids) | set(existing_by_key.values()))
    variants = (
        {v.id: v for v in db.execute(_lock_variants_statement(lock_ids)).scalars()}
        if lock_ids
        else {}
    )

    context_ids = set(
        db.execute(
            sa.select(CatalogContext.id).where(
                CatalogContext.work_variant_id.in_(source_variant_ids)
            )
        )
        .scalars()
        .all()
    ) | set(
        db.execute(
            sa.select(ContextParameterValue.context_id).where(
                ContextParameterValue.parameter_id == parameter_id,
                ContextParameterValue.value_id == source_value_id,
            )
        )
        .scalars()
        .all()
    )
    if context_ids:
        db.execute(_lock_contexts_statement(sorted(context_ids))).all()

    merged: dict[int, int] = {}
    for variant_id in source_variant_ids:
        variant = variants[variant_id]
        existing_id = existing_by_key.get(new_key_of[variant_id])
        if existing_id is None:
            db.execute(
                sa.update(WorkVariantValue)
                .where(
                    WorkVariantValue.variant_id == variant_id,
                    WorkVariantValue.parameter_id == parameter_id,
                    WorkVariantValue.value_id == source_value_id,
                )
                .values(value_id=canonical_id)
            )
            variant.values_key = new_key_of[variant_id]
            db.flush()
            continue
        target_variant = variants[existing_id]
        moved = db.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.work_variant_id == variant_id)
            .values(work_variant_id=target_variant.id)
        ).rowcount
        if moved and target_variant.status == VariantStatus.archived.value:
            target_variant.status = VariantStatus.active.value
            target_variant.archived_at = None
        if variant.status != VariantStatus.archived.value:
            variant.status = VariantStatus.archived.value
            variant.archived_at = _now()
        variant.merged_into_id = target_variant.id
        db.flush()
        merged[variant_id] = target_variant.id

    db.execute(
        sa.update(ContextParameterValue)
        .where(
            ContextParameterValue.parameter_id == parameter_id,
            ContextParameterValue.value_id == source_value_id,
        )
        .values(value_id=canonical_id)
    )
    source_value.merged_into_id = canonical_id
    # Правка значений человеком делает параметр модели параметром человека
    # (спека 3в §2.5): пересборка такой параметр сохраняет (§2.8). Системное слияние
    # (`keep_origin`, первый прогон упрощения каталога) происхождения не меняет.
    if not keep_origin:
        db.execute(
            sa.update(FamilyParameter)
            .where(FamilyParameter.id == parameter_id)
            .values(origin=ParameterOrigin.human.value)
        )
    db.flush()
    # Решения человека и составные значения следуют за слиянием в той же транзакции
    # (спека упрощения каталога §2.3 место 2, §2.6).
    rewrite_after_merge(
        db, parameter_id=parameter_id, source_value_id=source_value_id,
        canonical_value_id=canonical_id,
    )
    rebuild_after_part_merge(
        db, parameter_id=parameter_id, source_id=source_value_id, canonical_id=canonical_id,
        actor_id=actor_id,
    )
    bump_revision(db, schema_id)
    record_event(
        db,
        event_type="family_variants_merged",
        family_id=family_id,
        actor_id=actor_id,
        payload={
            "parameter_id": parameter_id, "source_value_id": source_value_id,
            "target_value_id": canonical_id,
            "merged_variants": [[source, target] for source, target in sorted(merged.items())],
        },
    )
    # Слитое значение ушло из запроса «можно отпустить» (спека лестницы аналогов §2.7).
    refresh_inputs(db, [schema_id], settings=app_settings)
    # Список значений в запросе контекстов семьи изменился: задания со старым
    # отпечатком заменяет сверка.
    reconcile_or_defer(db, _family_context_ids(db, family_id))
    return merged


__all__: Sequence[str] = (
    "ApplyValuesOutcome",
    "FreezeOutcome",
    "JobGuard",
    "UnappliedReason",
    "RecomputeResult",
    "active_main_ordinals",
    "answered_main_rows",
    "apply_values",
    "archive_variant_if_empty",
    "bump_revision",
    "cancel_building_version",
    "cancel_schema_build",
    "canonical_value_id",
    "clear_variant",
    "freeze_schema",
    "get_or_create_value",
    "invalidate_values_jobs",
    "get_or_create_variant",
    "mark_context_not_work",
    "mark_rows_for_refresh",
    "merge_parameter_values",
    "normalize_value",
    "project_recompute",
    "rebuild_schema",
    "recompute_candidates",
    "recompute_variants",
    "take_context_off_work",
    "values_key_of",
)
