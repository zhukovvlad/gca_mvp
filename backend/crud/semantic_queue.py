"""Чтение для экрана «Предложения» (спека `2026-09-28-semantic-suggestions-design.md`
§2.12, §2.13; план, задача 13): очереди предложений, задания в ошибке и
задержанные проверкой, сводка шапки.

Модуль ничего не пишет. Решения `admin` — `services/semantic_decisions.py`.

Число запросов очереди `list`/`new` не зависит от числа строк: строки выбираются
одним запросом, материал строк (название, единица, статья, путь) —
`load_request_material` (постоянное число запросов на весь набор), признаки
«многовладельческий» и «ранее отклонено» — один коррелированный подзапрос и один
запрос на весь набор.

«СИСТЕМА» определяется по сохранённому имени (`is_system_name`): колонки-признака
у предложения нет.
"""
from __future__ import annotations

import datetime as dt
from collections.abc import Collection
from dataclasses import dataclass
from decimal import Decimal
from types import SimpleNamespace
from typing import Literal, TypedDict

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from config import settings
from models import (
    CatalogContext,
    CatalogKind,
    CatalogPosition,
    ContextBucket,
    ContextMember,
    Estimate,
    FamilyParameterSchema,
    FamilySource,
    FamilyStatus,
    FamilySuggestion,
    FamilyWave,
    Lot,
    Offer,
    PositionItem,
    Proposal,
    ReconcileBatchStatus,
    SchemaStatus,
    SectionChain,
    SemanticCancelReason,
    SemanticJob,
    SemanticJobAttempt,
    SemanticJobKind,
    SemanticJobStatus,
    SemanticKind,
    SemanticReconcileBatch,
    SemanticState,
    SemanticWorkerState,
    TenderRound,
    UnitOfMeasure,
    WorkFamily,
)
from services.family_change import (
    HUMAN_DECISION_STATES,
    AnswerState,
    Disposition,
    UnitHashes,
    _fitting_families,
    answer_state,
    disposition,
    threshold_for,
    thresholds_from,
)
from services.family_discovery import discovery_scope, render_discovery_request
from services.family_pins import banned_families
from services.family_waves import WaveInfo, kept_marks, wave_infos
from services.releasable import current_proposals
from services.semantic_answer import is_system_name
from services.semantic_cost import spent_last_24h
from services.semantic_request import (
    PROMPT_VERSION,
    ContextRequestMaterial,
    is_applicable,
    load_request_material,
    top_path,
)
from services.variant_request import load_schema_material

Band = Literal["high", "mid", "low"]

#: Фильтр единицы очереди: id единицы, `"none"` — контексты без единицы, `None` — все.
UnitFilter = int | Literal["none"] | None

UNIT_NONE = "none"

#: Границы полос уверенности (спека §2.12): `high` — не ниже 0,9, `mid` — от 0,7
#: до 0,9 (0,9 не входит), `low` — ниже 0,7.
BAND_HIGH_MIN = Decimal("0.9")
BAND_MID_MIN = Decimal("0.7")

#: Разделитель звеньев пути в `ContextRequestMaterial.path_counts`.
_PATH_SEPARATOR = " / "


class RejectedMark(TypedDict):
    family_id: int
    family_title: str
    decided_at: str


class SuggestionRow(TypedDict):
    suggestion_id: int
    context_id: int
    title: str
    unit_code: str | None
    article: str | None
    path: list[str]
    confidence: str
    reason: str
    multi_owner: bool
    previously_rejected: RejectedMark | None
    semantic_kind: str
    #: Состояние ответа (спека пересмотра семей §3): у `family_list` и `config` экран ставит
    #: пометку «ответ на прежний список семей / прежнюю настройку».
    answer_state: AnswerState
    #: Контекст закреплён с этого момента (ISO) либо `None`.
    pinned_at: str | None
    #: Семью предложения запретили этому контексту с этого момента (ISO) либо `None`.
    banned_at: str | None


class SuggestionGroup(TypedDict):
    family_id: int
    family_title: str
    unit_code: str | None
    band: Band
    rows: list[SuggestionRow]
    total: int
    system_count: int


class NewRow(TypedDict):
    """Строка очереди «Новая»: `suggestion_id is None` — контекст единицы без
    активных семей (модель не спрашивали)."""

    suggestion_id: int | None
    context_id: int
    title: str
    unit_code: str | None
    article: str | None
    path: list[str]
    new_family_name: str | None
    is_system: bool
    confidence: str | None
    reason: str | None
    multi_owner: bool
    answer_state: AnswerState
    pinned_at: str | None
    banned_at: str | None


class ChangeGroup(TypedDict):
    """Группа очереди «Смена семьи»: семья контекста сейчас, семья предложения и
    полоса уверенности; у каждой группы ровно одна полоса."""

    from_family_id: int
    from_family_title: str
    family_id: int
    family_title: str
    unit_code: str | None
    band: Band
    rows: list[SuggestionRow]
    total: int


class SuggestionQueue(TypedDict):
    queue: Literal["list", "new", "change"]
    groups: list[SuggestionGroup] | list[ChangeGroup]
    items: list[NewRow]


class PausedInfo(TypedDict):
    reason: str
    attempt_id: int
    paused_at: str


class BudgetPauseInfo(TypedDict):
    until: str
    source: str | None
    limit_usd: str | None
    spend_usd: str | None
    attempt_id: int


class HeldBatchInfo(TypedDict):
    batch_id: int
    source: str
    import_job_id: int | None
    unit_id: int | None
    contexts_count: int
    reserve_usd: str
    expected_cached_usd: str
    created_at: str


class RevisionUnitInfo(TypedDict):
    """Единица, у которой у применимых контекстов нет ответа текущего отпечатка: окно «Ревизия
    единицы…» показывает её с числом контекстов, которые ревизия спросит."""

    unit_id: int | None
    unit_code: str | None
    unanswered: int  # без ответа текущего отпечатка и без действующей отметки «оставлена»
    kept: int  # с действующей отметкой «оставлена волной» (спека охвата §2.2)
    no_model_answer: int  # покрыты текущим заданием без ответа модели (ошибка, приватность)
    last_full_pass_at: str | None  # последний полный проход единицы (§6.2)
    wave_open: bool  # у единицы есть ждущая или идущая волна


class ConfigStaleInfo(TypedDict):
    stale_count: int
    prompt_version_current: int


class QueueStatus(TypedDict):
    spent_24h_usd: str
    daily_budget_usd: str
    claim_paused: PausedInfo | None
    budget_pause: BudgetPauseInfo | None
    held_batches: list[HeldBatchInfo]
    revision_units: list[RevisionUnitInfo]
    waves: list[WaveInfo]
    config_stale: ConfigStaleInfo | None
    catalog_to_review: int
    catalog_position: int
    contexts_with_variant: int
    contexts_pending: int
    families_without_schema: int
    zones_disputed: int
    releasable_open: int


class HeavyStatusParts(TypedDict):
    """Дорогие поля сводки: растут с каталогом, поэтому маршрут держит их в кэше
    (`services/status_cache.py`); типы — как у одноимённых полей `QueueStatus`."""

    revision_units: list[RevisionUnitInfo]
    waves: list[WaveInfo]
    config_stale: ConfigStaleInfo | None
    releasable_open: int


class JobRow(TypedDict):
    """Строка очереди ошибок и задержанных. `kind` — вид задания. Задание
    предложения и значений — по контексту (`context_id`, наименование, путь);
    `family_schema` — по семье: `context_id` пуст, `title` — имя семьи,
    `schema_version` и `names_count` — версия схемы и число наименований строк
    семьи в запросе. `family_id`/`schema_id` — столбцы самого задания, пусты там,
    где неприменимы."""

    job_id: int
    kind: str
    context_id: int | None
    family_id: int | None
    schema_id: int | None
    schema_version: int | None
    names_count: int | None
    title: str
    unit_id: int | None
    unit_code: str | None
    article: str | None
    path: list[str]
    status: str
    last_error_class: str | None
    error_text: str | None
    retry_generation: int
    attempts_in_generation: int
    matches: list[dict] | None
    updated_at: str


class UnitHoldGroup(TypedDict):
    """Задержанные одним и тем же набором совпадений в списке семей или в тексте
    промпта: «Список семей единицы м² содержит „…“ (семья N) — задержано K
    запросов». `place` — где совпадение: `family`, `prompt` или `mixed`;
    `family_id`/`family_title` заполнены, когда среди совпадений есть строка семьи."""

    unit_id: int | None
    unit_code: str | None
    place: Literal["family", "prompt", "mixed"]
    family_id: int | None
    family_title: str | None
    matches: list[dict]
    jobs_count: int


class JobsResponse(TypedDict):
    status: Literal["error", "privacy_hold"]
    items: list[JobRow]
    unit_groups: list[UnitHoldGroup]


def band_of(confidence: Decimal) -> Band:
    if confidence >= BAND_HIGH_MIN:
        return "high"
    if confidence >= BAND_MID_MIN:
        return "mid"
    return "low"


def money_str(value: Decimal) -> str:
    """Деньги строкой в фиксированной записи: `str(Decimal("1E+2"))` — `"1E+2"`,
    а экран разбирает деньги строкой без экспоненты."""
    return format(value, "f")


def _money_or_none(value: Decimal | None) -> str | None:
    return money_str(value) if value is not None else None


def _iso(value: dt.datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _unit_clause(unit: int | str):
    """Условие на единицу каталожной строки: `"none"` — без единицы."""
    if unit == UNIT_NONE:
        return CatalogPosition.unit_id.is_(None)
    return CatalogPosition.unit_id == unit


@dataclass(frozen=True)
class _Verdict:
    """Состояние ответа и его разбор (`disposition`) для строки очереди, а также метки
    закрепления и запрета."""

    state: AnswerState
    disposition: Disposition
    pinned_at: dt.datetime | None
    banned_at: dt.datetime | None


def _verdicts(
    db: Session,
    rows: Collection,
    materials: dict[int, ContextRequestMaterial],
    hashes: UnitHashes,
) -> dict[int, _Verdict]:
    """Вердикт по каждой строке предложений (`suggestion_id -> _Verdict`): состояние ответа и
    `disposition` по текущему состоянию контекста. Строка несёт `id`, `context_id`,
    `family_id`, `confidence`, `request_hash`, `candidates_hash` и `job_input_hash`. Запросов
    фиксированное число: контексты, запреты и пригодность семей читаются на весь набор."""
    if not rows:
        return {}
    context_ids = {row.context_id for row in rows}
    contexts = {
        c.id: c
        for c in db.execute(
            sa.select(
                CatalogContext.id,
                CatalogContext.work_family_id,
                CatalogContext.family_pinned_at,
                CatalogContext.pending_family_id,
                CatalogContext.pending_family_source,
                CatalogContext.semantic_kind,
            ).where(CatalogContext.id.in_(context_ids))
        )
    }
    bans = banned_families(db, context_ids)
    fitting = _fitting_families(
        db,
        {
            (row.family_id, materials[row.context_id].unit_id)
            for row in rows
            if row.family_id is not None
        },
    )
    thresholds = thresholds_from(settings)
    verdicts: dict[int, _Verdict] = {}
    for row in rows:
        material = materials[row.context_id]
        context = contexts[row.context_id]
        state = answer_state(
            material, row, SimpleNamespace(
                input_hash=row.job_input_hash, prompt_version=row.job_prompt_version
            ), hashes  # type: ignore[arg-type]
        )
        banned_at = (
            bans.get(row.context_id, {}).get(row.family_id) if row.family_id is not None else None
        )
        human_pending = (
            context.pending_family_id is not None
            and context.pending_family_source != FamilySource.auto_suggestion.value
        )
        verdicts[row.id] = _Verdict(
            state=state,
            disposition=disposition(
                family_id=row.family_id,
                confidence=row.confidence,
                context=context,
                threshold=threshold_for(context, thresholds),
                family_fits=row.family_id is None
                or (row.family_id, material.unit_id) in fitting,
                banned=banned_at is not None,
                human_pending=human_pending,
            ),
            pinned_at=context.family_pinned_at if context.work_family_id is not None else None,
            banned_at=banned_at,
        )
    return verdicts


def _shown(
    db: Session,
    rows: Collection,
    materials: dict[int, ContextRequestMaterial],
    hashes: UnitHashes,
    *,
    disposition_is: Disposition,
) -> tuple[list, dict[int, _Verdict]]:
    """Строки очереди: ответ в состоянии, где решает человек (`current`, `family_list`,
    `config`), и с `disposition`, который ведёт в эту очередь (спека §4.3). Остальные ответы
    очередь не показывает."""
    verdicts = _verdicts(db, rows, materials, hashes)
    kept = [
        row
        for row in rows
        if verdicts[row.id].state in HUMAN_DECISION_STATES
        and verdicts[row.id].disposition == disposition_is
    ]
    return kept, verdicts


def _path_list(material: ContextRequestMaterial) -> list[str]:
    if not material.path_counts:
        return []
    joined = top_path(material.path_counts)
    return joined.split(_PATH_SEPARATOR) if joined else []


# ---------------------------------------------------------------------------
#  Признаки строки
# ---------------------------------------------------------------------------

def _owner_count(context_id_column):
    """Число различных владельцев смет среди членов контекста: договор
    (`estimates.contract_id`) либо тендер (`tender_id` через предложение или раунд).
    Коррелированный скалярный подзапрос по колонке контекста внешнего запроса."""
    offer = aliased(Offer)
    rnd = aliased(TenderRound)
    owner_key = sa.case(
        (Estimate.contract_id.is_not(None), sa.func.concat("c", Estimate.contract_id)),
        else_=sa.func.concat("t", sa.func.coalesce(offer.tender_id, rnd.tender_id)),
    )
    return (
        sa.select(sa.func.count(sa.distinct(owner_key)))
        .select_from(ContextMember)
        .join(PositionItem, PositionItem.id == ContextMember.position_item_id)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(Estimate, Estimate.id == Lot.estimate_id)
        .outerjoin(offer, offer.id == Estimate.offer_id)
        .outerjoin(rnd, rnd.id == Estimate.round_id)
        .where(ContextMember.context_id == context_id_column)
        .scalar_subquery()
    )


def _rejected_marks(
    db: Session, pairs: set[tuple[int, int]]
) -> dict[tuple[int, int], dt.datetime]:
    """Последнее отклонение предложения той же семьи по контексту:
    `(context_id, family_id) -> decided_at`."""
    if not pairs:
        return {}
    rows = db.execute(
        sa.select(
            FamilySuggestion.context_id,
            FamilySuggestion.family_id,
            sa.func.max(FamilySuggestion.decided_at),
        )
        .where(
            FamilySuggestion.decision == "rejected",
            FamilySuggestion.context_id.in_({c for c, _ in pairs}),
            FamilySuggestion.family_id.in_({f for _, f in pairs}),
        )
        .group_by(FamilySuggestion.context_id, FamilySuggestion.family_id)
    ).all()
    return {(c, f): at for c, f, at in rows}


def _suggestion_row(
    r, material: ContextRequestMaterial, *, family_id: int, family_title: str,
    decided_at: dt.datetime | None, verdict: _Verdict,
) -> SuggestionRow:
    """Строка очередей `list` и `change`: одна форма на обе очереди."""
    return SuggestionRow(
        suggestion_id=r.id,
        context_id=r.context_id,
        title=material.title,
        unit_code=material.unit_code,
        article=material.article,
        path=_path_list(material),
        confidence=str(r.confidence),
        reason=r.reason,
        multi_owner=bool(r.multi_owner),
        previously_rejected=(
            RejectedMark(
                family_id=family_id,
                family_title=family_title,
                decided_at=decided_at.isoformat(),
            )
            if decided_at is not None
            else None
        ),
        semantic_kind=material.semantic_kind,
        answer_state=verdict.state,
        pinned_at=_iso(verdict.pinned_at),
        banned_at=_iso(verdict.banned_at),
    )


# ---------------------------------------------------------------------------
#  Очередь «Семья из списка»
# ---------------------------------------------------------------------------

def _list_queue(
    db: Session, *, unit_id: UnitFilter, band: Band | None, multi_owner_only: bool
) -> list[SuggestionGroup]:
    family = aliased(WorkFamily)
    family_unit = aliased(UnitOfMeasure)
    owners = _owner_count(FamilySuggestion.context_id)
    stmt = (
        sa.select(
            FamilySuggestion.id,
            FamilySuggestion.context_id,
            FamilySuggestion.family_id,
            FamilySuggestion.confidence,
            FamilySuggestion.reason,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            SemanticJob.input_hash.label("job_input_hash"),
            SemanticJob.prompt_version.label("job_prompt_version"),
            family.title.label("family_title"),
            family_unit.code.label("family_unit_code"),
            (owners >= 2).label("multi_owner"),
        )
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .join(family, family.id == FamilySuggestion.family_id)
        .outerjoin(family_unit, family_unit.id == family.unit_id)
        .where(
            FamilySuggestion.is_published.is_(True),
            FamilySuggestion.decision.is_(None),
        )
    )
    # Очередь контекстов БЕЗ семьи: предложение привязанному контексту живёт в
    # очереди «Смена семьи».
    stmt = (
        stmt.join(CatalogContext, CatalogContext.id == FamilySuggestion.context_id)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .where(CatalogContext.work_family_id.is_(None))
    )
    if unit_id is not None:
        stmt = stmt.where(_unit_clause(unit_id))
    if band == "high":
        stmt = stmt.where(FamilySuggestion.confidence >= BAND_HIGH_MIN)
    elif band == "mid":
        stmt = stmt.where(
            FamilySuggestion.confidence >= BAND_MID_MIN, FamilySuggestion.confidence < BAND_HIGH_MIN
        )
    elif band == "low":
        stmt = stmt.where(FamilySuggestion.confidence < BAND_MID_MIN)
    if multi_owner_only:
        stmt = stmt.where(owners >= 2)
    found = db.execute(stmt).all()
    if not found:
        return []

    # Ответ на прежний вход контекста (`input`) или неприменимый контекст решить нельзя: его
    # не показываем до нового ответа модели. Ответ на прежний список семей или настройку
    # (`family_list`, `config`) показывается с пометкой. В очередь идёт только `no_family`.
    materials = load_request_material(db, {row.context_id for row in found})
    found, verdicts = _shown(
        db, found, materials, UnitHashes(db, settings=settings), disposition_is="no_family"
    )
    if not found:
        return []
    rejected = _rejected_marks(db, {(row.context_id, row.family_id) for row in found})

    # Группа — пара (семья, полоса): у каждой группы ровно одна полоса.
    by_group: dict[tuple[int, Band], list] = {}
    for row in found:
        by_group.setdefault((row.family_id, band_of(row.confidence)), []).append(row)

    groups: list[SuggestionGroup] = []
    for (family_id, group_band), rows in by_group.items():
        rows.sort(key=lambda r: (-r.confidence, r.context_id))
        built: list[SuggestionRow] = []
        for r in rows:
            material = materials[r.context_id]
            decided_at = rejected.get((r.context_id, family_id))
            built.append(
                _suggestion_row(
                    r, material, family_id=family_id, family_title=r.family_title,
                    decided_at=decided_at, verdict=verdicts[r.id],
                )
            )
        groups.append(
            SuggestionGroup(
                family_id=family_id,
                family_title=rows[0].family_title,
                unit_code=rows[0].family_unit_code,
                band=group_band,
                rows=built,
                total=len(built),
                system_count=sum(
                    1 for row in built if row["semantic_kind"] == SemanticKind.SYSTEM.value
                ),
            )
        )
    band_order = {"high": 0, "mid": 1, "low": 2}
    groups.sort(
        key=lambda g: (g["family_title"].casefold(), g["family_id"], band_order[g["band"]])
    )
    return groups


# ---------------------------------------------------------------------------
#  Очередь «Смена семьи»
# ---------------------------------------------------------------------------

def _change_queue(
    db: Session, *, unit_id: UnitFilter, band: Band | None, multi_owner_only: bool
) -> list[ChangeGroup]:
    """Опубликованные предложения другой семьи контексту С семьёй, по которым ещё
    нет решения (`decision IS NULL`), с разбором `disposition = objection` (спека
    пересмотра семей §4.2, §4.3): уверенное возражение закреплённому назначению
    или назначению, на семью ответа которого стоит запрет. Ответ ниже порога
    (`doubt`), уступивший ожиданию человека (`yielded`), неприменимая семья
    (`unfit`) и ещё не применённый правилом (`auto`) сюда не идут. Показываются
    ответы в состояниях `current`, `family_list`, `config` (§3)."""
    current = aliased(WorkFamily)
    family = aliased(WorkFamily)
    family_unit = aliased(UnitOfMeasure)
    owners = _owner_count(FamilySuggestion.context_id)
    stmt = (
        sa.select(
            FamilySuggestion.id,
            FamilySuggestion.context_id,
            FamilySuggestion.family_id,
            FamilySuggestion.confidence,
            FamilySuggestion.reason,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            SemanticJob.input_hash.label("job_input_hash"),
            SemanticJob.prompt_version.label("job_prompt_version"),
            CatalogContext.work_family_id,
            CatalogContext.family_source,
            CatalogContext.work_variant_id,
            CatalogContext.pending_family_id,
            CatalogContext.pending_family_source,
            CatalogPosition.unit_id.label("context_unit_id"),
            current.title.label("from_family_title"),
            family.title.label("family_title"),
            family_unit.code.label("family_unit_code"),
            (owners >= 2).label("multi_owner"),
        )
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .join(CatalogContext, CatalogContext.id == FamilySuggestion.context_id)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .join(current, current.id == CatalogContext.work_family_id)
        .join(family, family.id == FamilySuggestion.family_id)
        .outerjoin(family_unit, family_unit.id == family.unit_id)
        .where(
            FamilySuggestion.is_published.is_(True),
            FamilySuggestion.decision.is_(None),
            FamilySuggestion.family_id != CatalogContext.work_family_id,
        )
    )
    if unit_id is not None:
        stmt = stmt.where(_unit_clause(unit_id))
    if band == "high":
        stmt = stmt.where(FamilySuggestion.confidence >= BAND_HIGH_MIN)
    elif band == "mid":
        stmt = stmt.where(
            FamilySuggestion.confidence >= BAND_MID_MIN, FamilySuggestion.confidence < BAND_HIGH_MIN
        )
    elif band == "low":
        stmt = stmt.where(FamilySuggestion.confidence < BAND_MID_MIN)
    if multi_owner_only:
        stmt = stmt.where(owners >= 2)
    found = db.execute(stmt).all()
    if not found:
        return []

    # Ответ, который решить нельзя, не показывается (см. `_list_queue`); в очередь идёт только
    # `objection`: закреплённое назначение или запрет, которым ответ возражает. Негодная семья
    # (`unfit`) в очередь не идёт.
    materials = load_request_material(db, {row.context_id for row in found})
    found, verdicts = _shown(
        db, found, materials, UnitHashes(db, settings=settings), disposition_is="objection"
    )
    if not found:
        return []
    rejected = _rejected_marks(db, {(row.context_id, row.family_id) for row in found})

    by_group: dict[tuple[int, int, Band], list] = {}
    for row in found:
        by_group.setdefault(
            (row.work_family_id, row.family_id, band_of(row.confidence)), []
        ).append(row)

    groups: list[ChangeGroup] = []
    for (from_family_id, family_id, group_band), rows in by_group.items():
        rows.sort(key=lambda r: (-r.confidence, r.context_id))
        groups.append(
            ChangeGroup(
                from_family_id=from_family_id,
                from_family_title=rows[0].from_family_title,
                family_id=family_id,
                family_title=rows[0].family_title,
                unit_code=rows[0].family_unit_code,
                band=group_band,
                rows=[
                    _suggestion_row(
                        r, materials[r.context_id], family_id=family_id,
                        family_title=r.family_title,
                        decided_at=rejected.get((r.context_id, family_id)),
                        verdict=verdicts[r.id],
                    )
                    for r in rows
                ],
                total=len(rows),
            )
        )
    band_order = {"high": 0, "mid": 1, "low": 2}
    groups.sort(
        key=lambda g: (
            g["from_family_title"].casefold(), g["from_family_id"],
            g["family_title"].casefold(), g["family_id"], band_order[g["band"]],
        )
    )
    return groups


# ---------------------------------------------------------------------------
#  Очередь «Новая»
# ---------------------------------------------------------------------------

def _new_queue(db: Session, *, unit_id: UnitFilter, multi_owner_only: bool) -> list[NewRow]:
    owners_of_suggestion = _owner_count(FamilySuggestion.context_id)
    suggestions_stmt = (
        sa.select(
            FamilySuggestion.id,
            FamilySuggestion.context_id,
            FamilySuggestion.new_family_name,
            FamilySuggestion.confidence,
            FamilySuggestion.reason,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            FamilySuggestion.family_id,
            SemanticJob.input_hash.label("job_input_hash"),
            SemanticJob.prompt_version.label("job_prompt_version"),
            (owners_of_suggestion >= 2).label("multi_owner"),
        )
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .where(
            FamilySuggestion.is_published.is_(True),
            FamilySuggestion.decision.is_(None),
            FamilySuggestion.family_id.is_(None),
        )
        .order_by(FamilySuggestion.confidence.desc(), FamilySuggestion.context_id)
    )
    suggestions_stmt = (
        suggestions_stmt.join(CatalogContext, CatalogContext.id == FamilySuggestion.context_id)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .where(CatalogContext.work_family_id.is_(None))
    )
    if unit_id is not None:
        suggestions_stmt = suggestions_stmt.where(_unit_clause(unit_id))
    if multi_owner_only:
        suggestions_stmt = suggestions_stmt.where(owners_of_suggestion >= 2)
    suggestion_rows = db.execute(suggestions_stmt).all()

    # Контексты единицы без активных семей: модель их не спрашивали, предложения
    # нет. Условия — применимость (спека §2.7) без последнего пункта (кандидаты).
    owners_of_context = _owner_count(CatalogContext.id)
    active_family = (
        sa.select(sa.literal(1))
        .select_from(WorkFamily)
        .where(
            WorkFamily.status == FamilyStatus.active.value,
            WorkFamily.unit_id.is_not_distinct_from(CatalogPosition.unit_id),
        )
        .correlate(CatalogPosition)
        .exists()
    )
    has_member = (
        sa.select(sa.literal(1))
        .select_from(ContextMember)
        .where(ContextMember.context_id == CatalogContext.id)
        .correlate(CatalogContext)
        .exists()
    )
    bare_stmt = (
        sa.select(CatalogContext.id, (owners_of_context >= 2).label("multi_owner"))
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .where(
            CatalogContext.archived_at.is_(None),
            CatalogContext.work_family_id.is_(None),
            CatalogContext.semantic_state != SemanticState.NOT_APPLICABLE.value,
            has_member,
            ~active_family,
        )
        .order_by(CatalogContext.id)
    )
    if unit_id is not None:
        bare_stmt = bare_stmt.where(_unit_clause(unit_id))
    if multi_owner_only:
        bare_stmt = bare_stmt.where(owners_of_context >= 2)
    bare_rows = db.execute(bare_stmt).all()

    materials = load_request_material(
        db, {r.context_id for r in suggestion_rows} | {r.id for r in bare_rows}
    )
    # Ответ, который решить нельзя, не показывается (см. `_list_queue`). «Нужна новая» у
    # контекста без семьи — всегда `no_family`.
    suggestion_rows, verdicts = _shown(
        db, suggestion_rows, materials, UnitHashes(db, settings=settings),
        disposition_is="no_family",
    )
    items: list[NewRow] = []
    for r in suggestion_rows:
        material = materials[r.context_id]
        items.append(
            NewRow(
                suggestion_id=r.id,
                context_id=r.context_id,
                title=material.title,
                unit_code=material.unit_code,
                article=material.article,
                path=_path_list(material),
                new_family_name=r.new_family_name,
                is_system=is_system_name(r.new_family_name),
                confidence=str(r.confidence),
                reason=r.reason,
                multi_owner=bool(r.multi_owner),
                answer_state=verdicts[r.id].state,
                pinned_at=None,
                banned_at=None,
            )
        )
    for r in bare_rows:
        material = materials[r.id]
        if material.path_broken:
            # Цикл разделов делает контекст неприменимым по другой причине: строка
            # «в единице нет активных семей» была бы неправдой.
            continue
        items.append(
            NewRow(
                suggestion_id=None,
                context_id=r.id,
                title=material.title,
                unit_code=material.unit_code,
                article=material.article,
                path=_path_list(material),
                new_family_name=None,
                is_system=False,
                confidence=None,
                reason=None,
                multi_owner=bool(r.multi_owner),
                answer_state="current",
                pinned_at=None,
                banned_at=None,
            )
        )
    return items


def open_suggestion_queues(db: Session, context_ids: Collection[int]) -> dict[int, Literal["list", "new"]]:
    """Контекст → очередь «Предложения», где администратор видит его открытое
    предложение: `list` (предложена существующая семья) или `new` (новая семья).
    Только контексты без семьи; предложение опубликовано, не решено, в состоянии, где решает
    человек, и `disposition = no_family` — те же условия, что у `_list_queue` и `_new_queue`.
    Контекстов, чьё предложение очередь скрывает, в ответе нет.

    Запросов фиксированное число, сколько бы контекстов ни спросили: выборка
    предложений и пакетная загрузка материала запроса.
    """
    ids = sorted(set(context_ids))
    if not ids:
        return {}
    found = db.execute(
        sa.select(
            FamilySuggestion.id,
            FamilySuggestion.context_id,
            FamilySuggestion.family_id,
            FamilySuggestion.confidence,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            SemanticJob.input_hash.label("job_input_hash"),
            SemanticJob.prompt_version.label("job_prompt_version"),
        )
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .join(CatalogContext, CatalogContext.id == FamilySuggestion.context_id)
        .where(
            FamilySuggestion.context_id.in_(ids),
            FamilySuggestion.is_published.is_(True),
            FamilySuggestion.decision.is_(None),
            CatalogContext.work_family_id.is_(None),
        )
    ).all()
    if not found:
        return {}
    materials = load_request_material(db, {row.context_id for row in found})
    shown, _verdicts_of = _shown(
        db, found, materials, UnitHashes(db, settings=settings), disposition_is="no_family"
    )
    return {
        row.context_id: "list" if row.family_id is not None else "new" for row in shown
    }


def list_suggestions(
    db: Session,
    *,
    queue: Literal["list", "new", "change"],
    unit_id: UnitFilter = None,
    band: Band | None = None,
    multi_owner_only: bool = False,
) -> SuggestionQueue:
    """Очередь предложений экрана. `band` относится к очередям `list` и `change`
    (у строк «новая» и «без семей» полосы нет)."""
    if queue == "list":
        return SuggestionQueue(
            queue="list",
            groups=_list_queue(db, unit_id=unit_id, band=band, multi_owner_only=multi_owner_only),
            items=[],
        )
    if queue == "change":
        return SuggestionQueue(
            queue="change",
            groups=_change_queue(
                db, unit_id=unit_id, band=band, multi_owner_only=multi_owner_only
            ),
            items=[],
        )
    return SuggestionQueue(
        queue="new",
        groups=[],
        items=_new_queue(db, unit_id=unit_id, multi_owner_only=multi_owner_only),
    )


# ---------------------------------------------------------------------------
#  Задания: ошибки и задержанные
# ---------------------------------------------------------------------------

def _family_id_of_where(where: str) -> int | None:
    prefix = "family:"
    if not where.startswith(prefix):
        return None
    tail = where[len(prefix):]
    return int(tail) if tail.isdigit() else None


def _is_unit_level_where(where: str) -> bool:
    return where == "prompt" or _family_id_of_where(where) is not None


def _unit_hold_groups(
    db: Session, jobs: list, unit_codes: dict[int | None, str | None]
) -> list[UnitHoldGroup]:
    """Задержанные, у которых ВСЕ совпадения лежат в строках семей или в тексте
    промпта: «Отправить все K» отправляет задания единицы с точно таким набором
    совпадений."""
    grouped: dict[tuple, list] = {}
    for job in jobs:
        matches = job.privacy_matches or []
        if not matches or not all(_is_unit_level_where(m["where"]) for m in matches):
            continue
        key = (job.unit_id, tuple((m["text"], m["kind"], m["where"]) for m in matches))
        grouped.setdefault(key, []).append(job)
    if not grouped:
        return []
    family_ids = {
        fid
        for js in grouped.values()
        for m in js[0].privacy_matches
        if (fid := _family_id_of_where(m["where"])) is not None
    }
    titles = (
        dict(
            db.execute(
                sa.select(WorkFamily.id, WorkFamily.title).where(WorkFamily.id.in_(family_ids))
            ).all()
        )
        if family_ids
        else {}
    )
    groups: list[UnitHoldGroup] = []
    for (unit_id, _sig), members in grouped.items():
        first = members[0].privacy_matches
        family_ids_in_group = [
            fid for m in first if (fid := _family_id_of_where(m["where"])) is not None
        ]
        family_id = family_ids_in_group[0] if family_ids_in_group else None
        if not family_ids_in_group:
            place = "prompt"
        elif len(family_ids_in_group) == len(first):
            place = "family"
        else:
            place = "mixed"
        groups.append(
            UnitHoldGroup(
                unit_id=unit_id,
                unit_code=unit_codes.get(unit_id),
                place=place,
                family_id=family_id,
                family_title=titles.get(family_id),
                matches=[dict(m) for m in first],
                jobs_count=len(members),
            )
        )
    groups.sort(key=lambda g: (g["unit_code"] or "", g["family_id"] or 0, g["place"]))
    return groups


def _zone_job_titles(db: Session, jobs: list) -> dict[int, str]:
    """Заголовок строки очереди ошибок у заданий `section_zone` — названия цепочки
    разделов сверху вниз через « / » (предмета-контекста у них нет)."""
    if not jobs:
        return {}
    titles = dict(
        db.execute(
            sa.select(SectionChain.id, SectionChain.titles).where(
                SectionChain.id.in_([job.section_chain_id for job in jobs])
            )
        ).all()
    )
    return {job.id: " / ".join(titles[job.section_chain_id]) for job in jobs}


def _releasable_job_titles(db: Session, jobs: list) -> dict[int, str]:
    """Заголовок строки очереди ошибок у заданий `releasable_params` — имя семьи
    (предмета-контекста у них нет)."""
    if not jobs:
        return {}
    titles = dict(
        db.execute(
            sa.select(WorkFamily.id, WorkFamily.title).where(
                WorkFamily.id.in_({job.family_id for job in jobs})
            )
        ).all()
    )
    return {job.id: titles[job.family_id] for job in jobs}


def _schema_job_rows(db: Session, jobs: list) -> dict[int, dict]:
    """Строки заданий `family_schema` — по семье: имя, номер версии и число
    наименований в запросе. Число наименований считается по заданию отдельным
    запросом (заданий схем в очереди ошибок единицы), имена и версии — одним на
    всех."""
    if not jobs:
        return {}
    versions = dict(
        db.execute(
            sa.select(FamilyParameterSchema.id, FamilyParameterSchema.version).where(
                FamilyParameterSchema.id.in_({job.schema_id for job in jobs})
            )
        ).all()
    )
    titles = dict(
        db.execute(
            sa.select(WorkFamily.id, WorkFamily.title).where(
                WorkFamily.id.in_({job.family_id for job in jobs})
            )
        ).all()
    )
    return {
        job.id: {
            "title": titles[job.family_id],
            "version": versions[job.schema_id],
            "names_count": len(load_schema_material(db, job.family_id, job.schema_id).names),
        }
        for job in jobs
    }


#: Подпись строки открытия семей в очередях: предмет — единица, а не контекст и не
#: семья, поэтому названия у задания нет.
DISCOVERY_JOB_TITLE = "Открытие семей"


def _discovery_job_rows(db: Session, jobs: list) -> dict[int, dict]:
    """Строки заданий `family_discovery` — по единице. Число различных имён
    показывается только тогда, когда оно описывает то, что отправлено: текущий
    `request_hash` охвата единицы (тот же рендер, что у запуска и обработки)
    равен `request_hash` задания; иначе охват уже изменился и число было бы
    неправдой — `None` (тело в задании не хранится)."""
    rows: dict[int, dict] = {}
    for job in jobs:
        scope = discovery_scope(db, job.unit_id)
        current = render_discovery_request(scope, db, settings=settings)
        rows[job.id] = {
            "title": DISCOVERY_JOB_TITLE,
            "names_count": (
                scope.counts.names if current.request_hash == job.request_hash else None
            ),
        }
    return rows


def list_jobs(db: Session, *, status: Literal["error", "privacy_hold"]) -> JobsResponse:
    """Задания в `error` или `privacy_hold`. Для `error` — последнее сообщение
    попытки (текст ошибки, а у схемной ошибки, где его нет, — причина из
    `validation_error`); для `privacy_hold` — набор совпадений и группировка по единице для
    совпадений в списке семей и в тексте промпта."""
    last_error_text = (
        sa.select(sa.func.coalesce(SemanticJobAttempt.error_text, SemanticJobAttempt.validation_error))
        .where(SemanticJobAttempt.job_id == SemanticJob.id)
        .order_by(SemanticJobAttempt.id.desc())
        .limit(1)
        .correlate(SemanticJob)
        .scalar_subquery()
    )
    jobs = db.execute(
        sa.select(SemanticJob, last_error_text.label("error_text"))
        .where(SemanticJob.status == status)
        .order_by(SemanticJob.id)
    ).all()
    if not jobs:
        return JobsResponse(status=status, items=[], unit_groups=[])

    materials = load_request_material(
        db, {job.context_id for job, _ in jobs if job.context_id is not None}
    )
    schema_rows = _schema_job_rows(
        db, [job for job, _ in jobs if job.kind == SemanticJobKind.family_schema.value]
    )
    unit_codes: dict[int | None, str | None] = {None: None}
    unit_ids = {job.unit_id for job, _ in jobs if job.unit_id is not None}
    if unit_ids:
        unit_codes.update(
            db.execute(
                sa.select(UnitOfMeasure.id, UnitOfMeasure.code).where(UnitOfMeasure.id.in_(unit_ids))
            ).all()
        )

    discovery_rows = _discovery_job_rows(
        db, [job for job, _ in jobs if job.kind == SemanticJobKind.family_discovery.value]
    )
    zone_titles = _zone_job_titles(
        db, [job for job, _ in jobs if job.kind == SemanticJobKind.section_zone.value]
    )
    releasable_titles = _releasable_job_titles(
        db, [job for job, _ in jobs if job.kind == SemanticJobKind.releasable_params.value]
    )
    items: list[JobRow] = []
    for job, error_text in jobs:
        family = schema_rows.get(job.id)
        discovery = discovery_rows.get(job.id)
        material = (
            None
            if (
                family is not None or discovery is not None or job.id in zone_titles
                or job.id in releasable_titles
            )
            else materials[job.context_id]
        )
        items.append(
            JobRow(
                job_id=job.id,
                kind=job.kind,
                context_id=job.context_id,
                family_id=job.family_id,
                schema_id=job.schema_id,
                schema_version=family["version"] if family is not None else None,
                names_count=(
                    family["names_count"]
                    if family is not None
                    else discovery["names_count"] if discovery is not None else None
                ),
                title=(
                    family["title"]
                    if family is not None
                    else discovery["title"] if discovery is not None
                    else zone_titles.get(
                        job.id,
                        releasable_titles.get(job.id, material.title if material else None),
                    )
                ),
                unit_id=job.unit_id,
                unit_code=unit_codes.get(job.unit_id),
                article=material.article if material is not None else None,
                path=_path_list(material) if material is not None else [],
                status=job.status,
                last_error_class=job.last_error_class,
                error_text=error_text,
                retry_generation=job.retry_generation,
                attempts_in_generation=job.attempts_in_generation,
                matches=job.privacy_matches if status == "privacy_hold" else None,
                updated_at=job.updated_at.isoformat(),
            )
        )
    unit_groups = (
        _unit_hold_groups(db, [job for job, _ in jobs], unit_codes)
        if status == SemanticJobStatus.privacy_hold.value
        else []
    )
    return JobsResponse(status=status, items=items, unit_groups=unit_groups)


# ---------------------------------------------------------------------------
#  Шапка
# ---------------------------------------------------------------------------

def _covers_context():
    """Условие над `SemanticJob` с внешним соединением `FamilySuggestion` по
    `result_suggestion_id`: задание покрывает контекст своего отпечатка (см.
    `_coverage_scan`). Зеркало того, что сверка оживляет или переопубликовывает."""
    working = SemanticJob.status.in_(
        [
            SemanticJobStatus.pending.value,
            SemanticJobStatus.running.value,
            SemanticJobStatus.privacy_hold.value,
            SemanticJobStatus.error.value,
        ]
    )
    answered = sa.and_(
        SemanticJob.status == SemanticJobStatus.done.value,
        sa.or_(
            SemanticJob.result_suggestion_id.is_(None),
            FamilySuggestion.is_published.is_(True),
            FamilySuggestion.decision.isnot(None),
        ),
    )
    declined = sa.and_(
        SemanticJob.status == SemanticJobStatus.cancelled.value,
        SemanticJob.cancel_reason == SemanticCancelReason.privacy_declined.value,
    )
    return sa.or_(working, answered, declined)


_NO_ANSWER_STATUSES = frozenset(
    {
        SemanticJobStatus.error.value,
        SemanticJobStatus.privacy_hold.value,
        SemanticJobStatus.cancelled.value,  # покрывает только отказ по приватности (`_covers_context`)
    }
)


def _unit_key(unit_id: int | None) -> int:
    return -1 if unit_id is None else unit_id


def _full_pass_dates(db: Session) -> dict[int, str]:
    """Дата полного прохода по ключу единицы (спека охвата §6.2): наибольший `finished_at` волн
    `done` со `scope IN ('full', 'expanded')` и `released_count = 0`. Одно чтение."""
    unit_key = sa.func.coalesce(FamilyWave.unit_id, sa.literal_column("-1"))
    return {
        key: finished.isoformat()
        for key, finished in db.execute(
            sa.select(unit_key, sa.func.max(FamilyWave.finished_at))
            .where(
                FamilyWave.status == "done",
                FamilyWave.scope.in_(("full", "expanded")),
                FamilyWave.released_count == 0,
            )
            .group_by(unit_key)
        )
    }


def _open_wave_units(db: Session) -> set[int]:
    """Ключи единиц с ждущей или идущей волной (`wave_open`). Одно чтение."""
    unit_key = sa.func.coalesce(FamilyWave.unit_id, sa.literal_column("-1"))
    return set(
        db.execute(
            sa.select(unit_key).where(FamilyWave.status.in_(("waiting", "running"))).distinct()
        ).scalars()
    )


def _coverage_scan(db: Session) -> tuple[list[RevisionUnitInfo], ConfigStaleInfo | None]:
    """Единицы для ревизии и устаревшая конфигурация по применимым контекстам (спека §3, §6.6;
    охвата §6.1-§6.2).

    Контекст «без ответа текущего отпечатка»: у него нет ПОКРЫВАЮЩЕГО задания с текущим
    `request_hash` (пробельная правка списка семей тело запроса не меняет, поэтому сравнивается
    именно `request_hash`). Такой контекст с действующей отметкой «оставлена волной»
    (`kept_marks`: последняя по `(started_at, id)` строка состава - `kept` с нынешним отпечатком)
    идёт в `kept`, остальные - в `unanswered` (число, которое спросит ревизия единицы вместе с
    `kept`). Контекст, покрытый текущим заданием в `error` / `privacy_hold` / отказом по
    приватности, при том что ни одно покрывающее текущее задание не `done`, - `no_model_answer`.
    Единица входит в список, если сумма трёх чисел положительна.

    Конфигурация изменена у контекста без ответа текущего отпечатка, если покрывающее задание
    есть с текущими `input_hash` и `candidates_hash` и тем же видом запроса (метка `system:` в
    `prompt_version`): модель, параметры или текст промпта поменяли тело при том же списке и
    входе. Смена списка семей (её берёт волна) и смена входа без нового задания сюда не попадают.

    Покрывает задание, которое ещё работает или чей ответ жив (`_covers_context`). Список семей
    рендерится один раз на единицу (`UnitHashes`); состав волн, даты полного прохода и открытые
    волны - по одному чтению на весь набор: число запросов к базе от числа контекстов не
    зависит."""
    context_ids = list(
        db.execute(
            sa.select(CatalogContext.id).where(CatalogContext.archived_at.is_(None))
        ).scalars()
    )
    materials = load_request_material(db, context_ids)
    applicable = {cid: m for cid, m in materials.items() if is_applicable(m)}
    if not applicable:
        return [], None

    covering: dict[int, list[tuple[str, str, str, str, str]]] = {}
    for context_id, request_hash, candidates_hash, input_hash, prompt_version, status in db.execute(
        sa.select(
            SemanticJob.context_id,
            SemanticJob.request_hash,
            SemanticJob.candidates_hash,
            SemanticJob.input_hash,
            SemanticJob.prompt_version,
            SemanticJob.status,
        )
        .outerjoin(FamilySuggestion, FamilySuggestion.id == SemanticJob.result_suggestion_id)
        .where(SemanticJob.context_id.in_(list(applicable)), _covers_context())
    ):
        covering.setdefault(context_id, []).append(
            (request_hash, candidates_hash, input_hash, prompt_version or "", status)
        )

    fingerprints = UnitHashes(db, settings=settings)
    uncovered: dict[int, str] = {}  # контекст без ответа текущего отпечатка -> нынешний отпечаток
    counts: dict[int | None, dict] = {}

    def entry(material) -> dict:
        return counts.setdefault(
            material.unit_id,
            {"code": material.unit_code, "unanswered": 0, "kept": 0, "no_model_answer": 0},
        )

    config_stale = 0
    for context_id, material in applicable.items():
        jobs = covering.get(context_id, [])
        current_request_hash = fingerprints.request_hash(material)
        current_jobs = [job for job in jobs if job[0] == current_request_hash]
        if current_jobs:
            statuses = {job[4] for job in current_jobs}
            if (
                SemanticJobStatus.done.value not in statuses
                and statuses & _NO_ANSWER_STATUSES
            ):
                entry(material)["no_model_answer"] += 1
            continue
        uncovered[context_id] = current_request_hash
        current_candidates = fingerprints.candidates_hash(material)
        current_input = fingerprints.input_hash(material)
        is_system = material.semantic_kind == SemanticKind.SYSTEM.value
        if any(
            job[1] == current_candidates
            and job[2] == current_input
            and job[3].startswith("system:") == is_system
            for job in jobs
        ):
            config_stale += 1

    kept = kept_marks(db, uncovered)
    for context_id in uncovered:
        entry(applicable[context_id])["kept" if context_id in kept else "unanswered"] += 1

    full_pass = _full_pass_dates(db)
    open_units = _open_wave_units(db)
    revision_units = [
        RevisionUnitInfo(
            unit_id=unit_id,
            unit_code=found["code"],
            unanswered=found["unanswered"],
            kept=found["kept"],
            no_model_answer=found["no_model_answer"],
            last_full_pass_at=full_pass.get(_unit_key(unit_id)),
            wave_open=_unit_key(unit_id) in open_units,
        )
        for unit_id, found in counts.items()
        if found["unanswered"] + found["kept"] + found["no_model_answer"] > 0
    ]
    revision_units.sort(key=lambda u: (u["unit_code"] is None, u["unit_code"] or "", u["unit_id"] or 0))
    return revision_units, (
        ConfigStaleInfo(stale_count=config_stale, prompt_version_current=PROMPT_VERSION)
        if config_stale
        else None
    )


def heavy_status_parts(db: Session) -> HeavyStatusParts:
    """Дорогие части сводки: единицы для ревизии, волны, изменённая конфигурация и число
    действующих предложений «Можно отпустить». Ничего не помнит."""
    revision_units, config_stale = _coverage_scan(db)
    return HeavyStatusParts(
        revision_units=revision_units,
        waves=wave_infos(db, now=dt.datetime.now(dt.UTC)),
        config_stale=config_stale,
        releasable_open=len(current_proposals(db, family_ids=None, page=None)),
    )


def queue_status(db: Session, *, heavy: HeavyStatusParts | None = None) -> QueueStatus:
    """Шапка экрана: расход за 24 часа против бюджета, остановка захвата,
    удержанные пачки, волны, единицы для ревизии и конфигурация. Деньги — строками.

    Дорогие части (`heavy`) маршрут подставляет из кэша; без них считаются здесь,
    так что прямой вызов отвечает свежо. Дешёвые поля — всегда заново."""
    now = dt.datetime.now(dt.UTC)
    state = db.get(SemanticWorkerState, 1)
    paused: PausedInfo | None = None
    if state is not None and state.claim_paused:
        paused = PausedInfo(
            reason=state.paused_reason,
            attempt_id=state.paused_attempt_id,
            paused_at=state.paused_at.isoformat(),
        )
    budget_pause: BudgetPauseInfo | None = None
    if (
        state is not None
        and state.budget_paused_until is not None
        and state.budget_paused_until > now
    ):
        budget_pause = BudgetPauseInfo(
            until=state.budget_paused_until.isoformat(),
            source=state.budget_pause_source,
            limit_usd=_money_or_none(state.budget_limit_usd),
            spend_usd=_money_or_none(state.budget_spend_usd),
            attempt_id=state.budget_pause_attempt_id,
        )
    batches = db.execute(
        sa.select(SemanticReconcileBatch)
        .where(SemanticReconcileBatch.status == ReconcileBatchStatus.held.value)
        .order_by(SemanticReconcileBatch.id)
    ).scalars()
    held = [
        HeldBatchInfo(
            batch_id=b.id,
            source=b.source,
            import_job_id=b.import_job_id,
            unit_id=b.unit_id,
            contexts_count=b.contexts_count,
            reserve_usd=money_str(b.reserve_estimate_usd),
            expected_cached_usd=money_str(b.cached_estimate_usd),
            created_at=b.created_at.isoformat(),
        )
        for b in batches
    ]
    if heavy is None:
        heavy = heavy_status_parts(db)
    promotion = _promotion_counters(db)
    return QueueStatus(
        spent_24h_usd=money_str(spent_last_24h(db, now=now)),
        daily_budget_usd=money_str(settings.SEMANTIC_DAILY_BUDGET_USD),
        claim_paused=paused,
        budget_pause=budget_pause,
        held_batches=held,
        revision_units=heavy["revision_units"],
        waves=heavy["waves"],
        config_stale=heavy["config_stale"],
        zones_disputed=db.execute(
            sa.select(sa.func.count(SectionChain.id)).where(
                SectionChain.zone.is_(None), SectionChain.proposed_zone.is_not(None)
            )
        ).scalar_one(),
        releasable_open=heavy["releasable_open"],
        **promotion,
    )


def _promotion_counters(db: Session) -> dict[str, int]:
    """Счётчики промоушена и ожиданий (спека вариантов §2.12): строки каталога
    `TO_REVIEW` и `POSITION`; живые контексты с вариантом и с ожидающим
    назначением; активные семьи без текущей версии схемы."""
    kinds = dict(
        db.execute(
            sa.select(CatalogPosition.kind, sa.func.count())
            .where(
                CatalogPosition.kind.in_(
                    (CatalogKind.TO_REVIEW.value, CatalogKind.POSITION.value)
                )
            )
            .group_by(CatalogPosition.kind)
        ).all()
    )
    with_variant, pending = db.execute(
        sa.select(
            sa.func.count().filter(CatalogContext.work_variant_id.is_not(None)),
            sa.func.count().filter(CatalogContext.pending_family_id.is_not(None)),
        ).where(CatalogContext.archived_at.is_(None))
    ).one()
    has_current = (
        sa.select(sa.literal(1))
        .select_from(FamilyParameterSchema)
        .where(
            FamilyParameterSchema.family_id == WorkFamily.id,
            FamilyParameterSchema.status == SchemaStatus.frozen.value,
        )
        .exists()
    )
    without_schema = db.execute(
        sa.select(sa.func.count(WorkFamily.id)).where(
            WorkFamily.status == FamilyStatus.active.value, ~has_current
        )
    ).scalar_one()
    return {
        "catalog_to_review": kinds.get(CatalogKind.TO_REVIEW.value, 0),
        "catalog_position": kinds.get(CatalogKind.POSITION.value, 0),
        "contexts_with_variant": with_variant,
        "contexts_pending": pending,
        "families_without_schema": without_schema,
    }
