"""Исполнитель очереди семантических предложений: захват под блокировкой
состояния и бюджетом, запись результата, повторы и предохранитель (спека
`2026-09-28-semantic-suggestions-design.md` §2.5, §2.6, §2.8, §2.11).

Задача 10 фичи «Семантические предложения»
(`docs/superpowers/plans/2026-09-28-semantic-suggestions.md`). `claim_next`,
`record_result` и `record_failure` — каждая коммитит свою короткую транзакцию;
вызов модели стоит между ними, вне транзакции, и его делает только
`process_one`. Опросчик в потоке и запуск из `lifespan` — не этот модуль.

Задания `family_schema` и `context_values` (спека
`2026-10-02-catalog-variants-design.md` §2.3, §2.6) идут тем же захватом,
повторами и предохранителем; отличается предмет (рендер по виду задания) и
запись результата: она не берёт задание первой, а отдаёт охрану захвата
обработчикам `work_variants`, которые блокируют задание после доменных строк.
Задание значений схемы без параметров завершается без вызова модели и без
попытки (синтетический захват).
"""
from __future__ import annotations

import json
import logging
import random
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import UUID

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, aliased

from config import Settings
from config import settings as default_settings
from models import (
    CatalogContext,
    FamilyCandidateSnapshot,
    FamilyParameterSchema,
    FamilyStatus,
    FamilySuggestion,
    SchemaStatus,
    SectionChain,
    SemanticAttemptOutcome,
    SemanticCancelReason,
    SemanticJob,
    SemanticJobAttempt,
    SemanticJobKind,
    SemanticJobStatus,
    SemanticWorkerState,
    SuggestionUnpublishedReason,
    WorkFamily,
)
from services.auto_split import (
    close_auto_split_job,
    close_same_partition,
    enqueue_auto_split,
    prepare_auto_split,
    run_auto_split_job,
)
from services.discovery_result import apply_discovery
from services.family_change import (
    apply_publication_rules,
    thresholds_from,
    unapplied_suggestion_ids,
)
from services.family_discovery import (
    DiscoveryScope,
    chunk_bounds,
    chunk_sent_of,
    cleanup_numbers,
    cleanup_sent_of,
    discovery_scope,
    draft_refs_of,
    render_discovery_chunk,
    render_discovery_cleanup,
    render_discovery_request,
    reserve_of,
)
from services.releasable import (
    load_releasable_material,
    lock_inputs,
    parse_releasable_answer,
    record_releasable_result,
    render_releasable_material,
)
from services.semantic_answer import AnswerSchemaError, parse_model_answer
from services.semantic_client import (
    BudgetAction,
    ModelClient,
    ModelResponse,
    PermanentModelError,
    ProviderBudgetError,
    TransientModelError,
)
from services.semantic_cost import event_cap_from, reserve_for, spent_last_24h, tariffs_from
from services.semantic_privacy import (
    PrivacyDictionary,
    PrivacyMatch,
    build_privacy_dictionary,
    find_privacy_matches,
)
from services.semantic_reconcile import (
    _load_values_columns,
    _values_applicable,
    families_awaiting_schema,
    reconcile_after_values_batch,
    reconcile_context_values,
    reconcile_family_schemas,
    values_need,
    without_discarded_schemas,
    without_discarded_values,
)
from services.semantic_request import (
    CandidateFamily,
    RenderedRequest,
    _sha256_hex,
    is_applicable,
    load_request_material,
    render_context_request,
)
from services.variant_answer import (
    SchemaAnswer,
    ValuesAnswer,
    merge_chunks,
    parse_discovery_chunk,
    parse_schema_answer,
    parse_values_answer,
)
from services.variant_request import (
    EMPTY_NAMES_CANDIDATES_HASH,
    SchemaParameterIn,
    load_schema_material,
    load_schema_parameters,
    load_values_material,
    paths_hash_of,
    render_schema_request,
    render_values_request,
)
from services.work_variants import JobGuard, apply_values, freeze_schema
from services.zone_request import (
    parse_zone_answer,
    record_zone_result,
    render_zone_request,
)

logger = logging.getLogger(__name__)

__all__ = [
    "Claim",
    "JobRender",
    "ModelClient",
    "ModelResponse",
    "PermanentModelError",
    "TransientModelError",
    "claim_next",
    "complete_without_model",
    "process_one",
    "record_failure",
    "record_result",
    "render_job_request",
    "serialize_privacy_matches",
]

#: Первая отсрочка повтора, секунды; каждая следующая попытка поколения — вдвое
#: длиннее, к ней добавляется разброс из `[0, база/2)`.
_RETRY_BASE_SECONDS = 30

PAUSE_REASON_RESERVE_EXCEEDED = "reserve_exceeded"
#: Причины остановки при отказе провайдера по деньгам (спека паузы по лимиту §2.3);
#: значения — `stop_reason` клиента, `semantic_worker_state.paused_reason` их хранит как есть.
PAUSE_REASON_PROVIDER_CREDITS = "provider_credits"
PAUSE_REASON_PROVIDER_BUDGET_NO_RESET = "provider_budget_no_reset"
PAUSE_REASON_PROVIDER_REFUSAL_UNKNOWN = "provider_refusal_unknown"

#: Пауза по времени не короче: `resets_at` в прошлом (расхождение часов) иначе дал бы
#: мгновенный повтор и тот же отказ.
BUDGET_PAUSE_FLOOR = timedelta(seconds=60)

_ERROR_TEXT_LIMIT = 2000


@dataclass(frozen=True)
class Claim:
    """Захваченное задание: всё, что нужно вызову и записи результата. У
    синтетического захвата (`synthesized`: схема без параметров, вызова модели
    нет) нет ни попытки, ни тела запроса; `candidates` — только у предложений."""

    job_id: int
    attempt_id: int | None
    claim_token: UUID
    rendered: RenderedRequest | None
    candidates: tuple[CandidateFamily, ...]
    kind: SemanticJobKind
    synthesized: bool
    #: Семья контекста на момент захвата (только у предложений): читается тем же чтением, что и
    #: кандидаты, и пишется в `family_suggestions.context_family_id` для задетости.
    context_family_id: int | None = None
    #: Охват открытия (только у открытия семей): из него строятся тела порций и
    #: проверяются ссылки их ответов; между порциями базу опросчик не читает.
    scope: DiscoveryScope | None = None


def serialize_privacy_matches(matches: Sequence[PrivacyMatch]) -> list[dict]:
    """Набор совпадений в форме, в которой он лежит в `privacy_matches` и
    `privacy_released_matches`: список `{text, kind, where}` в порядке
    `find_privacy_matches`. Захват сравнивает набор с разрешённым, а решение
    `admin` фиксирует показанный набор — обоим нужна одна и та же форма."""
    return [{"text": m.text, "kind": m.kind, "where": m.where} for m in matches]


# ---------------------------------------------------------------------------
#  Блокировка состояния и предохранитель
# ---------------------------------------------------------------------------

def _lock_worker_state(db: Session) -> SemanticWorkerState:
    """`SELECT ... FOR UPDATE` единственной строки состояния: сериализует
    захваты между собой (спека §2.5), а предохранитель — с ними."""
    return db.execute(
        sa.select(SemanticWorkerState)
        .where(SemanticWorkerState.id == 1)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def _apply_fuse(db: Session, attempt: SemanticJobAttempt, *, now: datetime) -> None:
    """Сверка факта с резервом завершённой попытки (спека §2.11): факт больше
    резерва — попытка помечена, захват остановлен. Уже остановленный захват не
    переписывается: остаётся первая остановка. Стоимость неизвестна — попытка
    остаётся с резервом и не сверяется."""
    if attempt.cost_usd is None or attempt.cost_usd <= attempt.reserve_usd:
        return
    attempt.reserve_exceeded = True
    db.flush()
    # Порядок блокировок здесь «задание, затем состояние» — обратный захвату
    # («состояние, затем задание»). Взаимной блокировки нет только потому, что
    # захват берёт задания через SKIP LOCKED и на занятой строке не ждёт.
    state = _lock_worker_state(db)
    _stop_claim(state, reason=PAUSE_REASON_RESERVE_EXCEEDED, attempt_id=attempt.id, now=now)
    db.flush()


def _clear_budget_pause(state: SemanticWorkerState) -> None:
    state.budget_paused_until = None
    state.budget_pause_attempt_id = None
    state.budget_pause_source = None
    state.budget_limit_usd = None
    state.budget_spend_usd = None


def _stop_claim(
    state: SemanticWorkerState, *, reason: str, attempt_id: int, now: datetime
) -> None:
    """Остановка захвата до человека (замок состояния держит вызывающий). Уже
    остановленный захват не переписывается: остаётся первая остановка. Остановка
    сильнее паузы по времени и снимает её."""
    if state.claim_paused:
        return
    state.claim_paused = True
    state.paused_reason = reason
    state.paused_attempt_id = attempt_id
    state.paused_at = now
    _clear_budget_pause(state)


def _set_budget_pause(
    state: SemanticWorkerState,
    *,
    until: datetime,
    attempt_id: int,
    source: str | None,
    limit_usd: Decimal | None,
    spend_usd: Decimal | None,
) -> None:
    """Пауза захвата по времени (замок состояния держит вызывающий). Стоит остановка
    — не пишется: она сильнее. Стоит пауза с тем же или более поздним сроком —
    остаётся целиком (срок, попытка, источник, суммы); более ранней не сокращается."""
    if state.claim_paused:
        return
    if state.budget_paused_until is not None and state.budget_paused_until >= until:
        return
    state.budget_paused_until = until
    state.budget_pause_attempt_id = attempt_id
    state.budget_pause_source = source
    state.budget_limit_usd = limit_usd
    state.budget_spend_usd = spend_usd


# ---------------------------------------------------------------------------
#  Захват
# ---------------------------------------------------------------------------

def _next_pending_job(db: Session, *, now: datetime) -> SemanticJob | None:
    return db.execute(
        sa.select(SemanticJob)
        .where(
            SemanticJob.status == SemanticJobStatus.pending.value,
            SemanticJob.next_attempt_at <= now,
        )
        .order_by(SemanticJob.unit_id, SemanticJob.next_attempt_at, SemanticJob.id)
        .limit(1)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()


def _cancel(db: Session, job: SemanticJob, reason: SemanticCancelReason) -> None:
    job.status = SemanticJobStatus.cancelled.value
    job.cancel_reason = reason.value
    db.flush()


@dataclass(frozen=True)
class JobRender:
    """Текущий запрос предмета задания либо причина, по которой его нет.
    `without_model` — у задания значений контексту нечего спрашивать: схема без
    активных параметров или у него уже есть строки всех активных параметров
    (спека 3в §2.4, «завершение без модели»)."""

    rendered: RenderedRequest | None
    cancel_reason: SemanticCancelReason | None = None
    candidates: tuple[CandidateFamily, ...] = ()
    without_model: bool = False
    scope: DiscoveryScope | None = None
    context_family_id: int | None = None


def _not_renderable(reason: SemanticCancelReason) -> JobRender:
    return JobRender(rendered=None, cancel_reason=reason)


def render_job_request(db: Session, job: SemanticJob, *, settings: Settings) -> JobRender:
    """Рендерит ТЕКУЩИЙ запрос предмета задания по его виду; захват и
    перепроверка задержанного идут через одну функцию. Предмет неприменим —
    `not_applicable`; запрос задан по версии схемы, которая уже не та, —
    `input_changed`. Сравнение отпечатка с `job.request_hash` — за вызывающим.

    `family_schema`: семья `active` и версия задания в `building`;
    `context_values`: контекст применим по §2.5 без условия кандидатов, у него
    есть схема, и она — версия задания; `auto_split`: контекст «к делению» без
    пометки «автоделение не трогает», его члены делятся по разделам (сводный запрос
    всех групп, его `request_hash` — отпечаток входа)."""
    kind = job.kind
    if kind == SemanticJobKind.family_suggestion.value:
        # Контекст задания существует всегда (внешний ключ RESTRICT), а загрузчик
        # отдаёт каждый существующий контекст.
        material = load_request_material(db, [job.context_id])[job.context_id]
        if not is_applicable(material):
            return _not_renderable(SemanticCancelReason.not_applicable)
        return JobRender(
            rendered=render_context_request(material, settings=settings),
            candidates=material.candidates,
            context_family_id=material.work_family_id,
        )
    if kind == SemanticJobKind.family_schema.value:
        family_status = db.execute(
            sa.select(WorkFamily.status).where(WorkFamily.id == job.family_id)
        ).scalar_one_or_none()
        schema_status = db.execute(
            sa.select(FamilyParameterSchema.status).where(FamilyParameterSchema.id == job.schema_id)
        ).scalar_one_or_none()
        if (
            family_status != FamilyStatus.active.value
            or schema_status != SchemaStatus.building.value
        ):
            return _not_renderable(SemanticCancelReason.not_applicable)
        # Семья существует (статус прочитан выше), поэтому материал схемы есть
        # всегда и `SubjectNotRenderable` здесь недостижим.
        material = load_schema_material(db, job.family_id, job.schema_id)
        rendered = render_schema_request(material, settings=settings)
        if rendered.candidates_hash == EMPTY_NAMES_CANDIDATES_HASH:
            # Материал опустел (спека 3б §2.16 п. 2а): схема не строится из нуля
            # наименований; задание закрывается, версия остаётся `building`.
            return _not_renderable(SemanticCancelReason.not_applicable)
        # Десять параметров человека не оставляют модели места (спека 3в §2.8):
        # версия замораживается из них одних, модель не вызывается.
        return JobRender(rendered=rendered, without_model=material.model_limit == 0)
    if kind == SemanticJobKind.context_values.value:
        material = load_request_material(db, [job.context_id])[job.context_id]
        columns = _load_values_columns(db, [job.context_id])[job.context_id]
        values_material = load_values_material(
            db, [job.context_id], requested_ordinals=job.requested_ordinals
        ).get(job.context_id)
        if values_material is None or not _values_applicable(material, columns):
            return _not_renderable(SemanticCancelReason.not_applicable)
        if values_material.schema_id != job.schema_id:
            return _not_renderable(SemanticCancelReason.input_changed)
        # Модели нечего спрашивать, когда задание без явного подмножества, а у
        # контекста уже есть строки всех активных параметров и ему нужен вариант
        # (у схемы без активных параметров строк нет вовсе): задание только
        # назначает вариант. Задание с явным подмножеством (волна после
        # расширения) спрашивает модель всегда.
        need = values_need(db, job.context_id, values_material.schema_id)
        without_model = (
            job.requested_ordinals is None
            and not need.ordinals
            and (need.variant_due or not values_material.parameters)
        )
        return JobRender(
            rendered=render_values_request(values_material, settings=settings),
            without_model=without_model,
        )
    if kind == SemanticJobKind.family_discovery.value:
        # Предмет — единица. Охват пуст и семей без категории нет — открывать
        # нечего: задание неприменимо.
        scope = discovery_scope(db, job.unit_id)
        if not scope.names and not scope.uncategorized_family_ids:
            return _not_renderable(SemanticCancelReason.not_applicable)
        return JobRender(
            rendered=render_discovery_request(scope, db, settings=settings), scope=scope
        )
    if kind == SemanticJobKind.section_zone.value:
        # Зона цепочки, у которой она уже есть (решение человека, правило, прежний
        # ответ модели), не спрашивается: предмет неприменим.
        chain_zone = db.execute(
            sa.select(SectionChain.zone).where(SectionChain.id == job.section_chain_id)
        ).scalar_one()
        if chain_zone is not None:
            return _not_renderable(SemanticCancelReason.not_applicable)
        return JobRender(
            rendered=render_zone_request(db, job.section_chain_id, settings=settings)
        )
    if kind == SemanticJobKind.auto_split.value:
        prepared = prepare_auto_split(
            db, job.context_id, level=job.split_level, settings=settings
        )
        if prepared is None:
            return _not_renderable(SemanticCancelReason.not_applicable)
        # План совпал с нынешними частями родословной — модель не зовётся (спека §5.3).
        return JobRender(rendered=prepared.rendered, without_model=prepared.same_partition)
    if kind == SemanticJobKind.releasable_params.value:
        # Спрашивать нечего: версия не действующая, нет активных главных или все
        # главные уже размечены.
        material = load_releasable_material(db, job.family_id, job.schema_id)
        if material is None or not material.has_unmarked:
            return _not_renderable(SemanticCancelReason.not_applicable)
        return JobRender(rendered=render_releasable_material(material, settings=settings))
    raise ValueError(f"неизвестный вид задания: {kind!r}")


def _note_closed(closed_units: list[int | None] | None, job: SemanticJob) -> None:
    """Единица закрытого задания предложения — для сверки схем её семей. Задания
    других видов, в том числе открытие семей, единицу не отмечают."""
    if closed_units is not None and job.kind == SemanticJobKind.family_suggestion.value:
        closed_units.append(job.unit_id)


def _note_values_closed(
    db: Session, closed_families: list[int] | None, job: SemanticJob
) -> None:
    """Семья версии схемы закрытого задания значений — для проверки конца пачки
    (спека §2.4 п. 1). Задания других видов семью не отмечают."""
    if closed_families is not None and job.kind == SemanticJobKind.context_values.value:
        closed_families.append(
            db.execute(
                sa.select(FamilyParameterSchema.family_id).where(
                    FamilyParameterSchema.id == job.schema_id
                )
            ).scalar_one()
        )


def claim_next(
    db: Session,
    *,
    settings: Settings,
    now: datetime,
    closed_units: list[int | None] | None = None,
    closed_values_families: list[int] | None = None,
) -> Claim | None:
    """Захват одного задания — шаги спеки §2.5 строго по порядку; коммитит сама.
    `None` — захвата нет: остановка, нет готовых заданий или не хватает бюджета.
    В `closed_units` (если передан) попадают единицы заданий предложений, которые
    захват отменил или задержал: открытых заданий в такой единице могло не
    остаться, и схемы её семей ждут сверки. В `closed_values_families` — семьи
    заданий значений, которые захват отменил или задержал: пачка семьи могла
    кончиться, и контексты с нуждой ждут повтора."""
    state = _lock_worker_state(db)
    if state.claim_paused:
        db.commit()
        return None
    if state.budget_paused_until is not None:
        if now < state.budget_paused_until:
            db.commit()
            return None
        # Срок паузы прошёл: поля снимаются под тем же замком, захват идёт дальше.
        _clear_budget_pause(state)
        db.flush()

    dictionary: PrivacyDictionary | None = None
    while True:
        job = _next_pending_job(db, now=now)
        if job is None:
            db.commit()
            return None

        current = render_job_request(db, job, settings=settings)
        if current.cancel_reason is not None:
            _cancel(db, job, current.cancel_reason)
            _note_closed(closed_units, job)
            _note_values_closed(db, closed_values_families, job)
            continue
        rendered = current.rendered
        assert rendered is not None  # причины отмены нет — запрос отрендерен
        if rendered.request_hash != job.request_hash:
            _cancel(db, job, SemanticCancelReason.input_changed)
            if job.kind == SemanticJobKind.auto_split.value:
                # Для автоделения работа не теряется (спека разбиения по разделам §6): в той же
                # транзакции предмет получает задание нынешнего ключа. Без замков домена —
                # цикл захвата держит строки заданий; вставка идемпотентна по уникальному
                # индексу, а новое задание проверит свой захват. Задание «Поправить» (есть
                # уровень) ставится на тот же контекст с тем же уровнем, прочие — корню.
                enqueue_auto_split(
                    db, context_id=job.context_id, settings=settings, level=job.split_level
                )
            _note_closed(closed_units, job)
            _note_values_closed(db, closed_values_families, job)
            continue
        kind = SemanticJobKind(job.kind)

        if current.without_model:
            # Модели нечего спрашивать: тело никуда не уходит, поэтому ни
            # приватность, ни бюджет не применяются; попытки и резерва нет.
            token = uuid.uuid4()
            job.status = SemanticJobStatus.running.value
            job.claim_token = token
            db.flush()
            synthetic = Claim(
                job_id=job.id,
                attempt_id=None,
                claim_token=token,
                rendered=None,
                candidates=(),
                kind=kind,
                synthesized=True,
            )
            db.commit()
            return synthetic

        if dictionary is None:
            dictionary = build_privacy_dictionary(db)
        matches = serialize_privacy_matches(find_privacy_matches(dictionary, rendered))
        if matches and matches != job.privacy_released_matches:
            job.status = SemanticJobStatus.privacy_hold.value
            job.privacy_matches = matches
            db.flush()
            _note_closed(closed_units, job)
            _note_values_closed(db, closed_values_families, job)
            continue

        if kind == SemanticJobKind.family_discovery:
            # Резерв всего задания открытия (все порции): детерминирован от охвата
            # и настроек, наблюдавшиеся токены префикса не используются.
            assert current.scope is not None
            reserve = reserve_of(current.scope, rendered, settings)
        else:
            reserve = reserve_for(
                db, rendered, tariffs_from(settings, kind), rendered.body["max_tokens"]
            )
        if spent_last_24h(db, now=now) + reserve > settings.SEMANTIC_DAILY_BUDGET_USD:
            db.commit()
            return None

        token = uuid.uuid4()
        job.status = SemanticJobStatus.running.value
        job.claim_token = token
        job.attempts_in_generation = job.attempts_in_generation + 1
        attempt = SemanticJobAttempt(
            job_id=job.id,
            claim_token=token,
            retry_generation=job.retry_generation,
            # Волна владеет поколением задания (спека §2.4): после «Повторить» и
            # оживления сверкой `wave_id` задания не сброшен, а попытка идёт без волны.
            wave_id=(
                job.wave_id if job.retry_generation == job.wave_generation else None
            ),
            started_at=now,
            reserve_usd=reserve,
            prefix_hash=rendered.prefix_hash,
            privacy_dictionary_hash=dictionary.digest,
        )
        db.add(attempt)
        db.flush()
        # Загрузчик отдаёт кандидатов по `id`, как и снимок рендера.
        claim = Claim(
            job_id=job.id,
            attempt_id=attempt.id,
            claim_token=token,
            rendered=rendered,
            candidates=current.candidates,
            kind=kind,
            synthesized=False,
            context_family_id=current.context_family_id,
            scope=current.scope,
        )
        db.commit()
        return claim


# ---------------------------------------------------------------------------
#  Запись результата
# ---------------------------------------------------------------------------

def _lock_job(db: Session, job_id: int) -> SemanticJob:
    return db.execute(
        sa.select(SemanticJob)
        .where(SemanticJob.id == job_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def _share_domain_rows(db: Session, job_id: int, family_id: int | None) -> None:
    """`FOR KEY SHARE` на семью ответа (если есть), затем на контекст задания.
    Контекст задания неизменен, читается без блокировок."""
    context_id = db.execute(
        sa.select(SemanticJob.context_id).where(SemanticJob.id == job_id)
    ).scalar_one()
    if family_id is not None:
        db.execute(
            sa.select(WorkFamily.id)
            .where(WorkFamily.id == family_id)
            .with_for_update(read=True, key_share=True)
        ).all()
    db.execute(
        sa.select(CatalogContext.id)
        .where(CatalogContext.id == context_id)
        .with_for_update(read=True, key_share=True)
    ).all()


def _load_attempt(db: Session, attempt_id: int) -> SemanticJobAttempt:
    # `populate_existing`: охрана `record_failure` читает `finished_at` и обязана
    # видеть закоммиченное значение, даже когда попытка уже лежит в сессии
    # вызывающего загруженной.
    return db.execute(
        sa.select(SemanticJobAttempt)
        .where(SemanticJobAttempt.id == attempt_id)
        .execution_options(populate_existing=True)
    ).scalar_one()


def _owns_job(job: SemanticJob, claim: Claim) -> bool:
    # Токен непуст ровно при `running` (CHECK `(status = 'running') = (claim_token
    # IS NOT NULL)`), поэтому совпавший токен уже означает статус `running`.
    return job.claim_token == claim.claim_token


def _close_with_response(
    attempt: SemanticJobAttempt,
    response: ModelResponse,
    *,
    outcome: SemanticAttemptOutcome,
    now: datetime,
) -> None:
    attempt.finished_at = now
    attempt.outcome = outcome.value
    attempt.raw_response = response.content
    attempt.actual_model = response.actual_model
    attempt.provider = response.provider
    attempt.prompt_tokens = response.prompt_tokens
    attempt.completion_tokens = response.completion_tokens
    attempt.cache_write_tokens = response.cache_write_tokens
    attempt.cached_tokens = response.cached_tokens
    attempt.cost_usd = response.cost_usd


def _sum_known(values: Sequence):
    """Сумма известных значений; все `None` — `None`."""
    known = [v for v in values if v is not None]
    return sum(known) if known else None


def _fill_from_responses(
    attempt: SemanticJobAttempt, responses: Sequence[ModelResponse], *, calls_total: int
) -> None:
    """Поля попытки задания открытия по ответам выполненных порций: `raw_response`
    — JSON-массив сырых строк, токены — суммы известных (поле `None` у всех порций —
    `None`), модель и провайдер — у последней порции, стоимость — сумма, только
    если выполнены все `calls_total` вызовов и у каждого она известна."""
    last = responses[-1]
    attempt.raw_response = json.dumps([r.content for r in responses], ensure_ascii=False)
    attempt.actual_model = last.actual_model
    attempt.provider = last.provider
    attempt.prompt_tokens = _sum_known([r.prompt_tokens for r in responses])
    attempt.completion_tokens = _sum_known([r.completion_tokens for r in responses])
    attempt.cache_write_tokens = _sum_known([r.cache_write_tokens for r in responses])
    attempt.cached_tokens = _sum_known([r.cached_tokens for r in responses])
    costs = [r.cost_usd for r in responses]
    attempt.cost_usd = (
        sum(costs, Decimal(0)) if len(responses) == calls_total and None not in costs else None
    )


def _close_with_responses(
    attempt: SemanticJobAttempt,
    responses: Sequence[ModelResponse],
    *,
    outcome: SemanticAttemptOutcome,
    now: datetime,
    calls_total: int,
) -> None:
    attempt.finished_at = now
    attempt.outcome = outcome.value
    _fill_from_responses(attempt, responses, calls_total=calls_total)


def _candidates_snapshot(candidates: Sequence[CandidateFamily]) -> list[dict]:
    return [
        {"id": c.id, "title": c.title, "unit_code": c.unit_code, "definition": c.definition}
        for c in candidates
    ]


def store_snapshot(db: Session, candidates_hash: str, snapshot: list[dict]) -> None:
    """Снимок кандидатов один раз на отпечаток (спека охвата волны §8): `INSERT ... ON CONFLICT
    (candidates_hash) DO NOTHING` в транзакции вызывающего. Отпечаток снимка обязан быть равен
    `candidates_hash` задания: рассогласование рендера и снимка — дефект, не данные, поэтому
    `ValueError`, и подсказка не записывается."""
    if _sha256_hex(snapshot) != candidates_hash:
        raise ValueError(
            "отпечаток снимка кандидатов не равен candidates_hash задания: "
            f"{_sha256_hex(snapshot)} != {candidates_hash}"
        )
    db.execute(
        pg_insert(FamilyCandidateSnapshot)
        .values(candidates_hash=candidates_hash, snapshot=snapshot)
        .on_conflict_do_nothing(index_elements=[FamilyCandidateSnapshot.candidates_hash])
    )


def _publication_verdict(
    db: Session, job: SemanticJob, claim: Claim, settings: Settings
) -> SuggestionUnpublishedReason | None:
    """Спека §2.8: публикуется только ответ на ТЕКУЩИЙ отпечаток применимого
    контекста; `None` — публикуется, иначе причина, по которой нет."""
    # Контекст задания существует всегда (внешний ключ RESTRICT), а загрузчик
    # отдаёт каждый существующий контекст.
    material = load_request_material(db, [job.context_id])[job.context_id]
    if not is_applicable(material):
        return SuggestionUnpublishedReason.context_not_applicable
    current = render_context_request(material, settings=settings)
    assert claim.rendered is not None  # у предложения тело есть всегда
    if current.request_hash != claim.rendered.request_hash:
        return SuggestionUnpublishedReason.stale_fingerprint
    return None


def record_result(
    db: Session,
    claim: Claim,
    response: ModelResponse | Sequence[ModelResponse],
    *,
    now: datetime,
    settings: Settings,
) -> int | None:
    """Условная запись ответа модели (спека §2.5 шаг 3, §2.8); коммитит сама.
    Ответ разбирается здесь же строгим `parse_model_answer`. У открытия семей
    `response` — ответы всех порций по порядку (один ответ — открытие из одной порции). `settings` нужны
    для повторного рендера контекста при проверке отпечатка — те же, что и у
    захвата. Задания схемы и значений пишутся своим путём
    (`_record_variant_result`).

    Возвращает `id` опубликованного предложения (его правилам публикации
    предъявляет `process_one` отдельной транзакцией) либо `None`: ответ не
    опубликован, разобран с ошибкой или задание не наше. Семья ответа и
    контекст берутся `FOR KEY SHARE` до замка задания: порядок «задание ->
    домен» не возникает, ни явно, ни неявным замком внешнего ключа."""
    if claim.synthesized:
        raise ValueError("у синтетического захвата нет ответа модели")
    if claim.kind == SemanticJobKind.family_discovery:
        responses = [response] if isinstance(response, ModelResponse) else list(response)
        _record_discovery_result(db, claim, responses, now=now, settings=settings)
        return None
    assert isinstance(response, ModelResponse)  # несколько ответов — только у открытия
    if claim.kind == SemanticJobKind.section_zone:
        _record_zone_attempt(db, claim, response, now=now, settings=settings)
        return None
    if claim.kind == SemanticJobKind.releasable_params:
        _record_releasable_attempt(db, claim, response, now=now, settings=settings)
        return None
    if claim.kind != SemanticJobKind.family_suggestion:
        _record_variant_result(db, claim, response, now=now, settings=settings)
        return None
    assert claim.attempt_id is not None and claim.rendered is not None
    answer = None
    published_id: int | None = None
    schema_error: AnswerSchemaError | None = None
    try:
        answer = parse_model_answer(response.content, claim.candidates)
    except AnswerSchemaError as exc:
        schema_error = exc

    # Вставка предложения неявно берёт `FOR KEY SHARE` на контекст и семью
    # ответа (внешние ключи). Берём их явно ДО замка задания, в порядке домена
    # «семья -> контекст»: иначе порядок «задание -> домен» замыкается в цикл с
    # операцией, держащей контекст или семью и сверяющей это задание
    # (потерянный захват возвращает его в `pending`).
    _share_domain_rows(db, claim.job_id, answer.family_id if answer is not None else None)
    job = _lock_job(db, claim.job_id)
    attempt = _load_attempt(db, claim.attempt_id)
    owned = _owns_job(job, claim)

    if not owned:
        outcome = SemanticAttemptOutcome.lost_claim
        verdict: SuggestionUnpublishedReason | None = SuggestionUnpublishedReason.lost_claim
    elif schema_error is not None:
        outcome = SemanticAttemptOutcome.schema_error
        verdict = None
    else:
        outcome = SemanticAttemptOutcome.ok
        verdict = _publication_verdict(db, job, claim, settings)

    _close_with_response(attempt, response, outcome=outcome, now=now)
    if schema_error is not None:
        attempt.validation_error = schema_error.detail
    db.flush()

    if answer is not None:
        publish = verdict is None
        if publish:
            # Прежнее опубликованное снимается раньше вставки нового: частичный
            # уникальный индекс допускает одно опубликованное на контекст.
            db.execute(
                sa.update(FamilySuggestion)
                .where(
                    FamilySuggestion.context_id == job.context_id,
                    FamilySuggestion.is_published.is_(True),
                )
                .values(
                    is_published=False,
                    unpublished_reason=SuggestionUnpublishedReason.stale_fingerprint.value,
                )
            )
        store_snapshot(db, claim.rendered.candidates_hash, _candidates_snapshot(claim.candidates))
        suggestion = FamilySuggestion(
            context_id=job.context_id,
            job_id=job.id,
            attempt_id=attempt.id,
            request_hash=claim.rendered.request_hash,
            candidates_hash=claim.rendered.candidates_hash,
            family_id=answer.family_id,
            answered_family_id=answer.family_id,
            context_family_id=claim.context_family_id,
            new_family_name=answer.new_family_name,
            confidence=answer.confidence,
            reason=answer.reason,
            is_published=publish,
            unpublished_reason=None if publish else verdict.value,
        )
        db.add(suggestion)
        db.flush()
        if publish:
            published_id = suggestion.id
        if owned:
            job.status = SemanticJobStatus.done.value
            job.claim_token = None
            job.result_suggestion_id = suggestion.id
    elif owned:
        job.status = SemanticJobStatus.error.value
        job.claim_token = None
        job.last_error_class = "schema_error"

    db.flush()
    _apply_fuse(db, attempt, now=now)
    db.commit()
    return published_id


def _requested_parameters(
    db: Session, schema_id: int, requested_ordinals: Sequence[int] | None
) -> tuple[SchemaParameterIn, ...]:
    """Запрошенные параметры версии схемы и их текущие значения (слитые и
    выведенные исключены) — то, с чем сверяется ответ значений: `None` — все
    активные параметры версии, иначе только перечисленные (спека 3в §2.4). Версия
    замороженная, поэтому чтение без блокировки; значения могут только
    прибавляться."""
    parameters = load_schema_parameters(db, [schema_id])[schema_id]
    if requested_ordinals is None:
        return parameters
    wanted = set(requested_ordinals)
    return tuple(p for p in parameters if p.ordinal in wanted)


def _record_variant_result(
    db: Session,
    claim: Claim,
    response: ModelResponse,
    *,
    now: datetime,
    settings: Settings,
) -> None:
    """Запись результата `family_schema` / `context_values` (спека §2.6).

    Задание здесь первым НЕ берётся: обработчики `work_variants` блокируют
    доменные строки, затем задание, и сами выносят вердикт под блокировками
    (охрана `JobGuard` — из захвата). Обратный порядок «задание, затем домен»
    замкнулся бы в цикл со сверкой. Схемная ошибка разбора доменных блокировок
    не берёт — задание блокируется само, как у предложений. Ошибка схемы изнутри
    обработчика (пустое после нормализации) откатывает его точку сохранения и идёт
    тем же путём."""
    assert claim.attempt_id is not None and claim.rendered is not None
    subject = db.execute(
        sa.select(
            SemanticJob.context_id, SemanticJob.family_id, SemanticJob.schema_id,
            SemanticJob.paths_hash, SemanticJob.requested_ordinals,
        ).where(SemanticJob.id == claim.job_id)
    ).one()
    is_schema = claim.kind == SemanticJobKind.family_schema

    schema_error: AnswerSchemaError | None = None
    answer = None
    try:
        if is_schema:
            # Предел ответа — из того же материала, по которому `render_job_request`
            # воспроизводит тело задания (спека 3в §2.8).
            limit = load_schema_material(db, subject.family_id, subject.schema_id).model_limit
            answer = parse_schema_answer(response.content, limit=limit)
        else:
            answer = parse_values_answer(
                response.content,
                _requested_parameters(db, subject.schema_id, subject.requested_ordinals),
            )
    except AnswerSchemaError as exc:
        schema_error = exc

    if answer is not None:
        guard = JobGuard(
            job_id=claim.job_id,
            claim_token=claim.claim_token,
            expected_request_hash=claim.rendered.request_hash,
        )
        try:
            with db.begin_nested():
                if is_schema:
                    outcome = freeze_schema(
                        db, schema_id=subject.schema_id, answer=answer, guard=guard,
                        settings=settings,
                    )
                else:
                    outcome = apply_values(
                        db, context_id=subject.context_id, schema_id=subject.schema_id,
                        answer=answer, paths_hash=subject.paths_hash, guard=guard,
                        settings=settings,
                    )
        except AnswerSchemaError as exc:
            schema_error = exc
        else:
            attempt = _load_attempt(db, claim.attempt_id)
            _close_with_response(
                attempt,
                response,
                outcome=(
                    SemanticAttemptOutcome.lost_claim
                    if outcome.unapplied_reason == "lost_claim"
                    else SemanticAttemptOutcome.ok
                ),
                now=now,
            )
            db.flush()
            _apply_fuse(db, attempt, now=now)
            db.commit()
            return

    assert schema_error is not None
    _record_schema_error(db, claim, response, schema_error, now=now)


def _record_zone_attempt(
    db: Session,
    claim: Claim,
    response: ModelResponse,
    *,
    now: datetime,
    settings: Settings,
) -> None:
    """Запись результата `section_zone` (спека лестницы аналогов §2.5). Порядок
    замков — «домен раньше задания»: цепочка `FOR UPDATE`, затем задание. Зону пишет
    `record_zone_result` и только цепочке без зоны; у задания, которое уже не наше,
    ответ остаётся лишь в попытке. Ответ не по схеме — ошибка попытки, как у прочих
    видов. Коммитит сама."""
    assert claim.attempt_id is not None
    try:
        answer = parse_zone_answer(response.content)
    except AnswerSchemaError as exc:
        _record_schema_error(db, claim, response, exc, now=now)
        return

    chain_id = db.execute(
        sa.select(SemanticJob.section_chain_id).where(SemanticJob.id == claim.job_id)
    ).scalar_one()
    db.execute(
        sa.select(SectionChain.id).where(SectionChain.id == chain_id).with_for_update()
    ).all()
    job = _lock_job(db, claim.job_id)
    attempt = _load_attempt(db, claim.attempt_id)
    owned = _owns_job(job, claim)
    _close_with_response(
        attempt,
        response,
        outcome=SemanticAttemptOutcome.ok if owned else SemanticAttemptOutcome.lost_claim,
        now=now,
    )
    if owned:
        record_zone_result(db, job, answer, settings=settings)
    db.flush()
    _apply_fuse(db, attempt, now=now)
    db.commit()


def _record_releasable_attempt(
    db: Session,
    claim: Claim,
    response: ModelResponse,
    *,
    now: datetime,
    settings: Settings,
) -> None:
    """Запись результата `releasable_params` (спека лестницы аналогов §2.7). Порядок
    замков — «домен раньше задания»: входы запроса (`lock_inputs`: семья, версия,
    параметры — `FOR SHARE`), затем задание `FOR UPDATE`. Актуальность ответа
    определяет повторный рендер в `record_releasable_result`, а не статус задания.
    Ответ не по схеме, в том числе пропуск или повтор параметра, — ошибка попытки.
    Коммитит сама."""
    assert claim.attempt_id is not None
    try:
        answer = parse_releasable_answer(response.content)
    except AnswerSchemaError as exc:
        _record_schema_error(db, claim, response, exc, now=now)
        return

    subject = db.execute(
        sa.select(SemanticJob.family_id, SemanticJob.schema_id).where(SemanticJob.id == claim.job_id)
    ).one()
    lock_inputs(db, subject.family_id, subject.schema_id)
    job = _lock_job(db, claim.job_id)
    attempt = _load_attempt(db, claim.attempt_id)
    owned = _owns_job(job, claim)
    if owned:
        try:
            record_releasable_result(db, job, answer, settings=settings)
        except AnswerSchemaError as exc:
            # До любой записи: `record_releasable_result` проверяет состав ответа
            # после решений об устаревании и ничего не успевает записать.
            _record_schema_error(db, claim, response, exc, now=now)
            return
    _close_with_response(
        attempt,
        response,
        outcome=SemanticAttemptOutcome.ok if owned else SemanticAttemptOutcome.lost_claim,
        now=now,
    )
    db.flush()
    _apply_fuse(db, attempt, now=now)
    db.commit()


def _record_schema_error(
    db: Session,
    claim: Claim,
    response: ModelResponse,
    schema_error: AnswerSchemaError,
    *,
    now: datetime,
    responses: Sequence[ModelResponse] | None = None,
    calls_total: int = 1,
) -> None:
    """Схемная ошибка разбора: задание блокируется само (доменных блокировок
    разбор не берёт), попытка закрывается `schema_error` (или `lost_claim`, если
    задание уже не наше), задание — `error` без автоповтора; коммитит сама.
    `responses` — ответы всех выполненных порций открытия, включая ошибочный
    (`raw_response` попытки — массив); без них — единственный `response`."""
    assert claim.attempt_id is not None
    job = _lock_job(db, claim.job_id)
    attempt = _load_attempt(db, claim.attempt_id)
    owned = _owns_job(job, claim)
    outcome = (
        SemanticAttemptOutcome.schema_error if owned else SemanticAttemptOutcome.lost_claim
    )
    if responses is None:
        _close_with_response(attempt, response, outcome=outcome, now=now)
    else:
        _close_with_responses(
            attempt, responses, outcome=outcome, now=now, calls_total=calls_total
        )
    attempt.validation_error = schema_error.detail
    if owned:
        job.status = SemanticJobStatus.error.value
        job.claim_token = None
        job.last_error_class = "schema_error"
    db.flush()
    _apply_fuse(db, attempt, now=now)
    db.commit()


def _parse_discovery_chunks(
    claim: Claim, responses: Sequence[ModelResponse], *, settings: Settings
) -> tuple[list, AnswerSchemaError | None]:
    """Ответы по порядку, каждый — по тому, что ушло модели в его вызове (блок
    черновиков — собранный ответ предыдущих). Ответ после последней порции — ответ
    дочистки: его отправленные номера — первые по номеру номера остатка собранных
    порций (спека 3б §2.3.2). Первая схемная ошибка формы останавливает разбор; её
    `detail` несёт номер порции или слово «дочистка»."""
    assert claim.scope is not None
    scope = claim.scope
    names = len(scope.names)
    bounds = chunk_bounds(names, settings.SEMANTIC_DISCOVERY_CHUNK_NAMES)
    chunks: list = []
    for index, response in enumerate(responses):
        if index > len(bounds):
            raise ValueError(f"ответов {len(responses)}, а вызовов не больше {len(bounds) + 1}")
        merged = merge_chunks(chunks, names, max_drafts=settings.SEMANTIC_DISCOVERY_MAX_DRAFTS)
        drafts = draft_refs_of(merged)
        if index < len(bounds):
            sent = chunk_sent_of(scope, bounds=bounds[index], drafts=drafts, first=index == 0)
            where = f"порция {index + 1}"
        else:
            numbers = cleanup_numbers(merged.unassigned, settings=settings)
            sent = cleanup_sent_of(scope, numbers=numbers, drafts=drafts)
            where = "дочистка"
        try:
            chunks.append(parse_discovery_chunk(response.content, sent))
        except AnswerSchemaError as exc:
            return chunks, AnswerSchemaError(exc.code, f"{where}: {exc.detail}")
    return chunks, None


def _needed_calls(
    chunks: Sequence, scope: DiscoveryScope, *, settings: Settings
) -> int:
    """Сколько вызовов задание должно сделать по ответам порций `chunks` (первые
    `K` элементов; дочистка, если она есть, отбрасывается): `K`, если дочистка не
    нужна, и `K + 1`, если нужна — у собранных порций есть остаток, `N >= 1` и
    `CLEANUP_NAMES >= 1` (спека 3б §2.3.2)."""
    names = len(scope.names)
    portions = len(chunk_bounds(names, settings.SEMANTIC_DISCOVERY_CHUNK_NAMES))
    merged = merge_chunks(
        chunks[:portions], names, max_drafts=settings.SEMANTIC_DISCOVERY_MAX_DRAFTS
    )
    return portions + (1 if cleanup_numbers(merged.unassigned, settings=settings) else 0)


def _record_discovery_result(
    db: Session,
    claim: Claim,
    responses: Sequence[ModelResponse],
    *,
    now: datetime,
    settings: Settings,
) -> None:
    """Запись результата открытия семей: ответы порций разбираются по тому, что
    ушло модели в каждой, собираются в один ответ, затем `apply_discovery` — одна
    транзакция в общем порядке блокировок (домен, затем задание). Схемная ошибка
    формы любой порции доменных блокировок не берёт: задание `error`, черновиков
    нет. Попытка одна на задание и закрывается после обработки: `lost_claim` —
    задание не наше, иначе `ok` (в том числе когда охват успел измениться и
    задание отменено); `raw_response` — массив ответов, токены и стоимость —
    суммы по порциям; предохранитель «факт выше резерва» — как у остальных видов."""
    assert claim.attempt_id is not None and claim.scope is not None
    scope = claim.scope
    portions = len(chunk_bounds(len(scope.names), settings.SEMANTIC_DISCOVERY_CHUNK_NAMES))
    chunks, error = _parse_discovery_chunks(claim, responses, settings=settings)
    if error is not None:
        # Нужность дочистки при ошибке формы неизвестна: считаются порции, а ошибка
        # самой дочистки — вызов сверх них.
        _record_schema_error(
            db, claim, responses[-1], error, now=now, responses=responses,
            calls_total=max(portions, len(responses)),
        )
        return
    total = _needed_calls(chunks, scope, settings=settings)
    if len(responses) != total:
        raise ValueError(f"ответов {len(responses)}, а нужных вызовов {total}")
    answer = merge_chunks(
        chunks, len(scope.names), max_drafts=settings.SEMANTIC_DISCOVERY_MAX_DRAFTS
    )
    outcome = apply_discovery(
        db, job_id=claim.job_id, claim_token=claim.claim_token, answer=answer, settings=settings
    )
    attempt = _load_attempt(db, claim.attempt_id)
    _close_with_responses(
        attempt,
        responses,
        outcome=(
            SemanticAttemptOutcome.lost_claim
            if outcome.unapplied_reason == "lost_claim"
            else SemanticAttemptOutcome.ok
        ),
        now=now,
        calls_total=total,
    )
    db.flush()
    _apply_fuse(db, attempt, now=now)
    db.commit()


def complete_schema_without_model(
    db: Session, job: SemanticJob, *, claim_token: UUID | None = None,
    settings: Settings | None = None,
) -> None:
    """Замораживает версию задания схемы из одних параметров человека, не
    вызывая модель (спека 3в §2.8: параметров человека десять, модели места нет).
    Тот же обработчик заморозки, что у ответа модели: те же блокировки, вердикт
    и перенос параметров; ответ — пустой. `claim_token` — токен захвата (по
    умолчанию текущий токен задания); отпечаток — тот, что прошёл проверку при
    захвате. Не коммитит: транзакцией владеет вызывающий."""
    token = claim_token if claim_token is not None else job.claim_token
    if token is None:
        raise ValueError("у задания схемы нет захвата")
    freeze_schema(
        db,
        schema_id=job.schema_id,
        answer=SchemaAnswer(parameters=()),
        guard=JobGuard(
            job_id=job.id, claim_token=token, expected_request_hash=job.request_hash
        ),
        settings=settings if settings is not None else default_settings,
    )


def complete_without_model(
    db: Session, claim: Claim, *, now: datetime, settings: Settings | None = None
) -> None:
    """Завершает синтетический захват: пустой ответ по пустому подмножеству
    идёт в тот же обработчик результата, что и ответ модели, — те же
    блокировки, вердикт, вариант по сохранённым строкам активных главных
    параметров, переключение ожидающей семьи, промоушен и события; попытки и
    резерва нет.
    Коммитит сама. `expected_request_hash` — отпечаток задания, прошедший
    проверку при захвате. `now` — как у остальных записей исполнителя;
    `settings` по умолчанию — настройки приложения."""
    if not claim.synthesized:
        raise ValueError("завершение без модели — только для синтетического захвата")
    if claim.kind == SemanticJobKind.family_schema:
        # Без блокировки: порядок «семья, версия, задание» берёт сама заморозка.
        schema_job = db.get(SemanticJob, claim.job_id)
        assert schema_job is not None  # задание захвачено и не удаляется
        complete_schema_without_model(
            db, schema_job, claim_token=claim.claim_token, settings=settings
        )
        db.commit()
        return
    if claim.kind == SemanticJobKind.auto_split:
        job_hash = db.execute(
            sa.select(SemanticJob.request_hash).where(SemanticJob.id == claim.job_id)
        ).scalar_one()
        close_same_partition(
            db,
            JobGuard(
                job_id=claim.job_id, claim_token=claim.claim_token,
                expected_request_hash=job_hash,
            ),
            settings=settings,
        )
        db.commit()
        return
    subject = db.execute(
        sa.select(
            SemanticJob.context_id, SemanticJob.schema_id, SemanticJob.request_hash,
            SemanticJob.paths_hash,
        ).where(SemanticJob.id == claim.job_id)
    ).one()
    apply_values(
        db,
        context_id=subject.context_id,
        schema_id=subject.schema_id,
        answer=ValuesAnswer(items=()),
        requested_ordinals=(),
        # Пути варианта — пути задания; у схемы без активных параметров путей нет, и
        # обработчик сам подставляет константу пустого списка.
        paths_hash=subject.paths_hash or paths_hash_of(()),
        guard=JobGuard(
            job_id=claim.job_id,
            claim_token=claim.claim_token,
            expected_request_hash=subject.request_hash,
        ),
        settings=settings if settings is not None else default_settings,
    )
    db.commit()


# ---------------------------------------------------------------------------
#  Запись неудачи вызова
# ---------------------------------------------------------------------------

def _retry_delay(attempts_in_generation: int, rng: Callable[[], float]) -> timedelta:
    """`30 с x 2^(n - 1)` плюс разброс из `[0, база/2)`: следующая отсрочка
    (не меньше `2 x база`) всегда длиннее предыдущей (не больше `1,5 x база`)
    при любом разбросе."""
    base = _RETRY_BASE_SECONDS * 2 ** (attempts_in_generation - 1)
    return timedelta(seconds=base + base / 2 * rng())


def record_failure(
    db: Session,
    claim: Claim,
    error: TransientModelError | PermanentModelError,
    *,
    now: datetime,
    settings: Settings,
    rng: Callable[[], float] = random.random,
    completed: Sequence[ModelResponse] = (),
) -> None:
    """Запись неудачи вызова (ответа нет, стоимость неизвестна — попытка
    остаётся с резервом); коммитит сама. `completed` — ответы уже выполненных
    порций открытия: их сырые строки (массив) и суммы токенов остаются на
    попытке для аудита, стоимость `NULL` — суточный расход берёт резерв всего
    задания. Остальные виды `completed` не передают, их запись не меняется. Закрытую попытку не переписывает:
    ответ мог быть записан, а падение случилось уже после подтверждения.
    Временная ошибка — повтор с отсрочкой,
    пока попыток поколения меньше `SEMANTIC_MAX_ATTEMPTS`; постоянная и
    исчерпание попыток — `error`."""
    if claim.attempt_id is None:
        raise ValueError("у синтетического захвата нет попытки, неудачи вызова быть не может")
    job = _lock_job(db, claim.job_id)
    attempt = _load_attempt(db, claim.attempt_id)
    if attempt.finished_at is not None:
        db.commit()
        return
    owned = _owns_job(job, claim)
    if isinstance(error, ProviderBudgetError):
        _record_budget_refusal(db, claim, job, attempt, error, owned=owned, now=now, completed=completed)
        db.commit()
        return
    transient = isinstance(error, TransientModelError)
    error_class = getattr(error, "error_class", None) or type(error).__name__

    attempt.finished_at = now
    if completed:
        _fill_from_responses(attempt, completed, calls_total=len(completed) + 1)
    attempt.error_class = error_class
    attempt.error_text = str(error)[:_ERROR_TEXT_LIMIT]
    if not owned:
        attempt.outcome = SemanticAttemptOutcome.lost_claim.value
    else:
        attempt.outcome = (
            SemanticAttemptOutcome.transient_error.value
            if transient
            else SemanticAttemptOutcome.permanent_error.value
        )
        job.claim_token = None
        job.last_error_class = error_class
        if transient and job.attempts_in_generation < settings.SEMANTIC_MAX_ATTEMPTS:
            job.status = SemanticJobStatus.pending.value
            job.next_attempt_at = now + _retry_delay(job.attempts_in_generation, rng)
        else:
            job.status = SemanticJobStatus.error.value
    db.commit()


def _record_budget_refusal(
    db: Session,
    claim: Claim,
    job: SemanticJob,
    attempt: SemanticJobAttempt,
    error: ProviderBudgetError,
    *,
    owned: bool,
    now: datetime,
    completed: Sequence[ModelResponse],
) -> None:
    """Отказ провайдера по деньгам (спека паузы по лимиту §2.2–§2.3); коммитит
    вызывающий. Попытка закрывается `budget_refused` (`lost_claim`, если захват
    не наш); её стоимость — сумма стоимостей выполненных порций (их нет — 0,
    хоть одна неизвестна — `NULL`): отклонённый вызов ничего не стоил. Задание
    возвращается в `pending` без штрафа попытки. Затем предохранитель сверяет
    факт с резервом — до паузы: превышение ставит остановку, а она сильнее паузы."""
    error_class = getattr(error, "error_class", None) or type(error).__name__
    attempt.finished_at = now
    if completed:
        _fill_from_responses(attempt, completed, calls_total=len(completed) + 1)
        costs = [r.cost_usd for r in completed]
        attempt.cost_usd = None if None in costs else sum(costs, Decimal(0))
    else:
        attempt.cost_usd = Decimal(0)
    attempt.error_class = error_class
    attempt.error_text = str(error)[:_ERROR_TEXT_LIMIT]
    if owned:
        attempt.outcome = SemanticAttemptOutcome.budget_refused.value
        job.status = SemanticJobStatus.pending.value
        job.claim_token = None
        job.attempts_in_generation = max(job.attempts_in_generation - 1, 0)
        job.next_attempt_at = now
        job.last_error_class = error_class
    else:
        attempt.outcome = SemanticAttemptOutcome.lost_claim.value
    db.flush()
    _apply_fuse(db, attempt, now=now)
    # Порядок блокировок «задание, затем состояние» — как у предохранителя.
    state = _lock_worker_state(db)
    if error.action == BudgetAction.stop:
        _stop_claim(
            state,
            reason=error.stop_reason or PAUSE_REASON_PROVIDER_REFUSAL_UNKNOWN,
            attempt_id=attempt.id,
            now=now,
        )
    else:
        base = (
            error.resets_at
            if error.resets_at is not None
            else now + timedelta(seconds=error.retry_after_s or 0)
        )
        _set_budget_pause(
            state,
            until=max(base, now + BUDGET_PAUSE_FLOOR),
            attempt_id=attempt.id,
            source=error.limit_source,
            limit_usd=error.limit_usd,
            spend_usd=error.spend_usd,
        )
    db.flush()


# ---------------------------------------------------------------------------
#  Один проход
# ---------------------------------------------------------------------------

def _record_failure_in_new_session(
    session_factory: Callable[[], Session],
    claim: Claim,
    error: TransientModelError | PermanentModelError,
    *,
    settings: Settings,
    clock: Callable[[], datetime],
    completed: Sequence[ModelResponse] = (),
) -> None:
    with session_factory() as db:
        record_failure(db, claim, error, now=clock(), settings=settings, completed=completed)


def _park_in_error(db: Session, claim: Claim, exc: Exception) -> None:
    """Задание, которое не удалось завершить без модели: у него нет попытки,
    которую закрыла бы `record_failure`, поэтому оно уходит в `error` с классом
    исключения (ручное «Повторить» остаётся)."""
    job = _lock_job(db, claim.job_id)
    if _owns_job(job, claim):
        job.status = SemanticJobStatus.error.value
        job.claim_token = None
        job.last_error_class = type(exc).__name__
    db.commit()


def _complete_synthesized(
    session_factory: Callable[[], Session],
    claim: Claim,
    *,
    settings: Settings,
    clock: Callable[[], datetime],
) -> None:
    try:
        with session_factory() as db:
            complete_without_model(db, claim, now=clock(), settings=settings)
    except Exception as exc:  # noqa: BLE001 — исключение задания наружу не уходит
        logger.exception("Завершение задания %s без модели не удалось", claim.job_id)
        try:
            with session_factory() as db:
                _park_in_error(db, claim, exc)
        except Exception:  # noqa: BLE001 — задание вернёт восстановление при запуске
            logger.exception("Задание %s осталось захваченным", claim.job_id)


def _apply_rules_in_new_session(
    session_factory: Callable[[], Session], suggestion_id: int, *, settings: Settings
) -> None:
    """Правила публикации (спека вариантов §2.5) — отдельная транзакция после
    записи ответа. Её ошибка ответа не трогает: предложение остаётся
    опубликованным, а исключение не выходит из цикла исполнителя."""
    try:
        with session_factory() as db:
            apply_publication_rules(
                db, suggestion_id=suggestion_id, thresholds=thresholds_from(settings),
            )
    except Exception:  # noqa: BLE001 — исключение правил наружу не уходит
        logger.exception("Правила публикации предложения %s не применены", suggestion_id)


def _reconcile_schemas_of_unit(
    session_factory: Callable[[], Session], unit_id: int | None, *, settings: Settings
) -> None:
    """Сверка схем единицы после завершения задания предложения (спека §2.6,
    §2.7): когда последнее задание единицы закончилось любым исходом, семьи без
    текущей или с «не построенной» версии получают задание схемы, если у них
    есть наименования (спека 3б §2.16). Готовность единицы проверяет сама
    сверка (в единице ещё открытое задание или удержанная пачка — ничего не
    ставится). Отдельная транзакция после записи ответа и правил: её ошибка
    записанного не трогает, исключение не выходит из цикла исполнителя."""
    try:
        with session_factory() as db:
            unit_filter = (
                WorkFamily.unit_id.is_(None) if unit_id is None else WorkFamily.unit_id == unit_id
            )
            family_ids = (
                db.execute(
                    sa.select(WorkFamily.id).where(
                        WorkFamily.status == FamilyStatus.active.value, unit_filter
                    )
                )
                .scalars()
                .all()
            )
            if family_ids:
                reconcile_family_schemas(
                    db, family_ids, cap=event_cap_from(settings), source="operation"
                )
            db.commit()
    except Exception:  # noqa: BLE001 — исключение сверки наружу не уходит
        logger.exception("Сверка схем единицы %s не удалась", unit_id)


#: Сколько контекстов проход берёт на проверку нужности значений; остальные
#: достаются следующим проходам по курсору.
SWEEP_CONTEXT_LIMIT = 500


def _sweep_family_schemas(session_factory: Callable[[], Session], *, settings: Settings) -> None:
    with session_factory() as db:
        family_ids = without_discarded_schemas(db, families_awaiting_schema(db))
        if family_ids:
            reconcile_family_schemas(
                db, family_ids, cap=event_cap_from(settings), source="operation"
            )
        db.commit()


def _sweep_context_values(
    session_factory: Callable[[], Session], *, settings: Settings, after_context_id: int
) -> int:
    """Окно контекстов с семьёй (целевой или ожидаемой), без заданий значений в
    работе, по возрастанию `id` после курсора; нужность решает сама сверка.
    Возвращает новый курсор: `id` последнего контекста окна, а когда окно
    короче лимита, — `0`: круг пройден."""
    live_job = sa.exists().where(
        SemanticJob.context_id == CatalogContext.id,
        SemanticJob.kind == SemanticJobKind.context_values.value,
        SemanticJob.status.in_(
            (
                SemanticJobStatus.pending.value,
                SemanticJobStatus.running.value,
                SemanticJobStatus.privacy_hold.value,
            )
        ),
    )
    # Пачка семьи контекста в работе (спека §2.1): сверку отложит конец пачки.
    batch_job = aliased(SemanticJob)
    batch_schema = aliased(FamilyParameterSchema)
    batch_in_work = sa.exists().where(
        batch_job.kind == SemanticJobKind.context_values.value,
        batch_job.status.in_(
            (SemanticJobStatus.pending.value, SemanticJobStatus.running.value)
        ),
        batch_schema.id == batch_job.schema_id,
        batch_schema.family_id
        == sa.func.coalesce(CatalogContext.pending_family_id, CatalogContext.work_family_id),
    )
    with session_factory() as db:
        context_ids = (
            db.execute(
                sa.select(CatalogContext.id)
                .where(
                    CatalogContext.id > after_context_id,
                    CatalogContext.archived_at.is_(None),
                    sa.func.coalesce(
                        CatalogContext.pending_family_id, CatalogContext.work_family_id
                    ).is_not(None),
                    ~live_job,
                    ~batch_in_work,
                )
                .order_by(CatalogContext.id)
                .limit(SWEEP_CONTEXT_LIMIT)
            )
            .scalars()
            .all()
        )
        eligible = without_discarded_values(db, context_ids)
        if eligible:
            reconcile_context_values(
                db, eligible, cap=event_cap_from(settings), source="operation"
            )
        db.commit()
    return context_ids[-1] if len(context_ids) >= SWEEP_CONTEXT_LIMIT else 0


def reapply_unapplied(
    session_factory: Callable[[], Session],
    *,
    settings: Settings,
    published_before: datetime | None = None,
) -> int:
    """Повторное применение недоприменённых ответов (спека пересмотра семей §6.2, шаг 0):
    опубликован, без решения, `answer_state = current`, `disposition = auto`. Публикация и
    применение — разные транзакции; если применение не случилось, ответ остался бы скрытым
    навсегда (в очередь `auto` не идёт, нового запроса нет). Каждый кандидат — в своей сессии и
    транзакции, пороги — из настроек прохода; отказ одного логируется и не мешает следующим.
    Повтор идемпотентен: правило под блокировкой перепроверяет, что решения нет и ответ текущий.
    `published_before` - отсечка (долг №81): ответы, записанные позже, не берутся (применение ещё
    может идти). Зовёт его тик волн (`family_waves.tick_waves`), проход очереди - нет.
    Возвращает число применённых."""
    thresholds = thresholds_from(settings)
    if thresholds.work is None and thresholds.system is None:
        return 0
    with session_factory() as db:
        suggestion_ids = unapplied_suggestion_ids(
            db, thresholds, published_before=published_before
        )
    applied = 0
    for suggestion_id in suggestion_ids:
        try:
            with session_factory() as db:
                outcome = apply_publication_rules(
                    db, suggestion_id=suggestion_id, thresholds=thresholds
                )
        except Exception:  # noqa: BLE001 — отказ одного не мешает следующим
            logger.exception("Недоприменённый ответ %s не применён", suggestion_id)
            continue
        if outcome is not None:
            applied += 1
    return applied


def sweep_semantic_queue(
    session_factory: Callable[[], Session], *, settings: Settings, after_context_id: int = 0
) -> int:
    """Проход «по кругу» (спека вариантов §2.7): гарантированный повтор для
    предметов, которые сверка операции пропустила под замком (`SKIP LOCKED`) или
    не успела вызвать после записи. Две части, каждая в своей транзакции и со
    своим перехватом: схемы активных семей без строящейся версии, у которых нет
    текущей или она «не построена» (спека 3б §2.16; ставятся при наличии
    наименований); значения контекстов без задания в работе. Повтор недоприменённых ответов
    (`reapply_unapplied`) ушёл в тик волн (спека пересмотра семей §6.2, шаг 0). Потолок
    события — из настроек (сверх него — удержанная пачка, как всегда). Возвращает курсор
    следующего прохода по значениям; исключение наружу не уходит."""
    try:
        _sweep_family_schemas(session_factory, settings=settings)
    except Exception:  # noqa: BLE001 — исключение прохода наружу не уходит
        logger.exception("Проход очереди: сверка схем семей не удалась")
    cursor = after_context_id
    try:
        cursor = _sweep_context_values(
            session_factory, settings=settings, after_context_id=after_context_id
        )
    except Exception:  # noqa: BLE001 — исключение прохода наружу не уходит
        logger.exception("Проход очереди: сверка значений контекстов не удалась")
    return cursor


def _reconcile_values_of_family(
    session_factory: Callable[[], Session], family_id: int
) -> None:
    """Проверка конца пачки заданий значений семьи (спека §2.3, §2.4 п. 1) в
    отдельной транзакции после записи ответа: её ошибка записанного не трогает,
    исключение не выходит из цикла исполнителя."""
    try:
        with session_factory() as db:
            reconcile_after_values_batch(db, family_id=family_id)
            db.commit()
    except Exception:  # noqa: BLE001 — исключение проверки наружу не уходит
        logger.exception("Проверка конца пачки значений семьи %s не удалась", family_id)


def _values_family_of_job(session_factory: Callable[[], Session], job_id: int) -> int:
    with session_factory() as db:
        return db.execute(
            sa.select(FamilyParameterSchema.family_id)
            .join(SemanticJob, SemanticJob.schema_id == FamilyParameterSchema.id)
            .where(SemanticJob.id == job_id)
        ).scalar_one()


def _unit_of_job(session_factory: Callable[[], Session], job_id: int) -> int | None:
    with session_factory() as db:
        return db.execute(
            sa.select(SemanticJob.unit_id).where(SemanticJob.id == job_id)
        ).scalar_one_or_none()


def process_one(
    session_factory: Callable[[], Session],
    client: ModelClient,
    *,
    settings: Settings,
    clock: Callable[[], datetime],
) -> bool:
    """Захват, вызов, запись — по сессии на шаг, вызов модели вне транзакции.
    `False` — захватывать нечего. Иначе `True`, и исключение задания наружу не
    уходит: попытка закрывается ошибкой, цикл продолжается (спека §2.5, п. 4).
    После задания предложения (любой исход) — сверка схем его единицы; после
    задания значений (любой исход, в том числе отмены при захвате) — проверка
    конца пачки его семьи."""
    closed_units: list[int | None] = []
    closed_values_families: list[int] = []
    try:
        with session_factory() as db:
            claim = claim_next(
                db, settings=settings, now=clock(), closed_units=closed_units,
                closed_values_families=closed_values_families,
            )
        if claim is None:
            return False
        try:
            _run_claim(session_factory, client, claim, settings=settings, clock=clock)
        finally:
            if claim.kind == SemanticJobKind.family_suggestion:
                try:
                    closed_units.append(_unit_of_job(session_factory, claim.job_id))
                except Exception:  # noqa: BLE001 — исключение хука наружу не уходит
                    logger.exception("Единица задания %s не прочитана", claim.job_id)
            if claim.kind == SemanticJobKind.context_values:
                try:
                    closed_values_families.append(
                        _values_family_of_job(session_factory, claim.job_id)
                    )
                except Exception:  # noqa: BLE001 — исключение хука наружу не уходит
                    logger.exception("Семья задания %s не прочитана", claim.job_id)
        return True
    finally:
        for unit_id in dict.fromkeys(closed_units):
            _reconcile_schemas_of_unit(session_factory, unit_id, settings=settings)
        for family_id in dict.fromkeys(closed_values_families):
            _reconcile_values_of_family(session_factory, family_id)


def _run_claim(
    session_factory: Callable[[], Session],
    client: ModelClient,
    claim: Claim,
    *,
    settings: Settings,
    clock: Callable[[], datetime],
) -> None:
    """Вызов модели и запись результата захваченного задания."""
    if claim.synthesized:
        _complete_synthesized(session_factory, claim, settings=settings, clock=clock)
        return
    assert claim.rendered is not None
    if claim.kind == SemanticJobKind.family_discovery:
        _run_discovery_claim(session_factory, client, claim, settings=settings, clock=clock)
        return
    if claim.kind == SemanticJobKind.auto_split:
        _run_auto_split_claim(session_factory, client, claim, settings=settings, clock=clock)
        return

    try:
        try:
            response = client.complete(
                claim.rendered.body, timeout_s=settings.SEMANTIC_CALL_TIMEOUT_S
            )
        except (TransientModelError, PermanentModelError) as exc:
            _record_failure_in_new_session(
                session_factory, claim, exc, settings=settings, clock=clock
            )
            return
        except Exception as exc:  # noqa: BLE001 — любое исключение клиента временное
            _record_failure_in_new_session(
                session_factory,
                claim,
                TransientModelError(str(exc), error_class=type(exc).__name__),
                settings=settings,
                clock=clock,
            )
            return

        published_id: int | None = None
        try:
            with session_factory() as db:
                published_id = record_result(db, claim, response, now=clock(), settings=settings)
        except Exception as exc:  # noqa: BLE001 — запись не удалась: попытку закрыть
            logger.exception("Запись результата задания %s не удалась", claim.job_id)
            _record_failure_in_new_session(
                session_factory,
                claim,
                TransientModelError(str(exc), error_class=type(exc).__name__),
                settings=settings,
                clock=clock,
            )
        if published_id is not None:
            _apply_rules_in_new_session(session_factory, published_id, settings=settings)
    except Exception:  # noqa: BLE001 — закрыть попытку не удалось: задание вернёт восстановление
        logger.exception("Попытка задания %s осталась открытой", claim.job_id)


def _run_discovery_claim(
    session_factory: Callable[[], Session],
    client: ModelClient,
    claim: Claim,
    *,
    settings: Settings,
    clock: Callable[[], datetime],
) -> None:
    """Открытие семей: вызовы по порциям подряд внутри одного захвата (спека 3б
    §2.3.1). Тело порции строится из канонического тела и охвата захвата, блок
    черновиков — из собранного ответа предыдущих порций; база между порциями не
    читается. Сбой вызова порции — запись неудачи с ответами выполненных; схемная
    ошибка формы ответа порции останавливает цикл, и запись результата фиксирует
    её; после последней порции — один вызов дочистки пропущенных имён, если у
    собранного ответа порций есть остаток (спека 3б §2.3.2); ответ дочистки в цикле
    не разбирается — после него вызовов нет, его разбирает запись результата;
    ответы записываются одной попыткой."""
    assert claim.rendered is not None and claim.scope is not None
    scope = claim.scope
    names = len(scope.names)
    portions = chunk_bounds(names, settings.SEMANTIC_DISCOVERY_CHUNK_NAMES)
    responses: list[ModelResponse] = []
    chunks: list = []
    try:
        for index in range(len(portions) + 1):
            merged = merge_chunks(chunks, names, max_drafts=settings.SEMANTIC_DISCOVERY_MAX_DRAFTS)
            drafts = draft_refs_of(merged)
            if index < len(portions):
                body = render_discovery_chunk(
                    claim.rendered, scope, settings=settings, bounds=portions[index],
                    drafts=drafts, first=index == 0,
                )
                sent = chunk_sent_of(scope, bounds=portions[index], drafts=drafts, first=index == 0)
            else:
                numbers = cleanup_numbers(merged.unassigned, settings=settings)
                if not numbers:
                    break  # дочистка не нужна
                body = render_discovery_cleanup(
                    claim.rendered, scope, settings=settings, numbers=numbers, drafts=drafts
                )
            try:
                response = client.complete(body, timeout_s=settings.SEMANTIC_CALL_TIMEOUT_S)
            except (TransientModelError, PermanentModelError) as exc:
                _record_failure_in_new_session(
                    session_factory, claim, exc, settings=settings, clock=clock,
                    completed=responses,
                )
                return
            except Exception as exc:  # noqa: BLE001 — любое исключение клиента временное
                _record_failure_in_new_session(
                    session_factory,
                    claim,
                    TransientModelError(str(exc), error_class=type(exc).__name__),
                    settings=settings,
                    clock=clock,
                    completed=responses,
                )
                return
            responses.append(response)
            if index == len(portions):
                break  # ответ дочистки последний: разбирает его запись результата
            try:
                chunks.append(parse_discovery_chunk(response.content, sent))
            except AnswerSchemaError:
                break  # ошибку формы фиксирует запись результата
        try:
            with session_factory() as db:
                record_result(db, claim, responses, now=clock(), settings=settings)
        except Exception as exc:  # noqa: BLE001 — запись не удалась: попытку закрыть
            logger.exception("Запись результата задания %s не удалась", claim.job_id)
            _record_failure_in_new_session(
                session_factory,
                claim,
                TransientModelError(str(exc), error_class=type(exc).__name__),
                settings=settings,
                clock=clock,
                completed=responses,
            )
    except Exception:  # noqa: BLE001 — закрыть попытку не удалось: задание вернёт восстановление
        logger.exception("Попытка задания %s осталась открытой", claim.job_id)


def _run_auto_split_claim(
    session_factory: Callable[[], Session],
    client: ModelClient,
    claim: Claim,
    *,
    settings: Settings,
    clock: Callable[[], datetime],
) -> None:
    """Автоделение (спека упрощения каталога §2.5): по вызову модели на каждую группу путей
    подряд внутри одного захвата, вне транзакции; ответы записывает `run_auto_split_job` одной
    транзакцией, она же закрывает попытку (суммы по вызовам, как у открытия семей). Сбой
    вызова — запись неудачи с ответами выполненных; схемная ошибка ответа — ошибка задания."""
    responses: list[ModelResponse] = []
    calls = 0
    try:
        with session_factory() as db:
            subject = db.execute(
                sa.select(SemanticJob.context_id, SemanticJob.split_level).where(
                    SemanticJob.id == claim.job_id
                )
            ).one()
            prepared = prepare_auto_split(
                db, subject.context_id, level=subject.split_level, settings=settings
            )
        calls = 0 if prepared is None else len(prepared.requests)

        def ask(request):
            response = client.complete(request.body, timeout_s=settings.SEMANTIC_CALL_TIMEOUT_S)
            responses.append(response)
            answer = parse_values_answer(response.content, prepared.parameters)
            return {item.ordinal: item for item in answer.items}

        def finish(db, outcome):
            attempt = _load_attempt(db, claim.attempt_id)
            result = (
                SemanticAttemptOutcome.lost_claim
                if outcome.status == "lost_claim"
                else SemanticAttemptOutcome.ok
            )
            now = clock()
            if responses:
                _close_with_responses(attempt, responses, outcome=result, now=now, calls_total=calls)
            else:
                attempt.finished_at = now
                attempt.outcome = result.value
            db.flush()
            _apply_fuse(db, attempt, now=now)

        if prepared is not None and prepared.rendered.request_hash != claim.rendered.request_hash:
            # Тела групп собраны уже после захвата и приватность их не проверяла: наружу уходит
            # только то, что проверено при захвате (тот же отпечаток), иначе модель не зовётся.
            with session_factory() as db:
                stale = close_auto_split_job(
                    db,
                    JobGuard(
                        job_id=claim.job_id, claim_token=claim.claim_token,
                        expected_request_hash=claim.rendered.request_hash,
                    ),
                    SemanticCancelReason.input_changed,
                    settings=settings,
                )
                finish(db, stale)
                db.commit()
            return

        try:
            with session_factory() as db:
                run_auto_split_job(
                    db, claim=claim, prepared=prepared, ask=ask, settings=settings, finish=finish
                )
        except (TransientModelError, PermanentModelError) as exc:
            _record_failure_in_new_session(
                session_factory, claim, exc, settings=settings, clock=clock, completed=responses
            )
        except AnswerSchemaError as exc:
            with session_factory() as db:
                _record_schema_error(
                    db, claim, responses[-1], exc, now=clock(), responses=responses,
                    calls_total=max(calls, len(responses)),
                )
        except Exception as exc:  # noqa: BLE001 — любое исключение клиента или записи временное
            logger.exception("Автоделение по заданию %s не удалось", claim.job_id)
            _record_failure_in_new_session(
                session_factory,
                claim,
                TransientModelError(str(exc), error_class=type(exc).__name__),
                settings=settings,
                clock=clock,
                completed=responses,
            )
    except Exception:  # noqa: BLE001 — закрыть попытку не удалось: задание вернёт восстановление
        logger.exception("Попытка задания %s осталась открытой", claim.job_id)
