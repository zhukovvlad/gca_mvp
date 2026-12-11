"""Волны пересмотра семей: отметка единицы, запуск, тик, состояние в статусе, сводка и откат
(спека `2026-12-04-reask-only-touched-design.md` §6.1-§6.7; план 2, задачи 1-4)."""
from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal, TypedDict

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import INTERVAL
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, aliased

from config import Settings
from config import settings as app_settings
from crud.common import DomainError
from models import (
    CatalogAutoAction,
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    FamilyCandidateSnapshot,
    FamilySuggestion,
    FamilyWave,
    FamilyWaveMember,
    SemanticCancelReason,
    SemanticEvent,
    SemanticJob,
    SemanticJobAttempt,
    SemanticJobKind,
    SemanticJobStatus,
    SemanticWorkerState,
    UnitOfMeasure,
    WorkFamily,
)
from services.semantic_reconcile import NO_CAP, reconcile_semantic_jobs
from services.semantic_request import (
    CandidateFamily,
    ContextRequestMaterial,
    RequestHasher,
    is_applicable,
    load_request_material,
)
from services.status_cache import status_cache
from services.wave_scope import (
    ListDiff,
    Role,
    control_sample,
    frequent_stems,
    is_search,
    list_diff,
    touched,
)

logger = logging.getLogger(__name__)

#: Версия правил волны на момент запуска: 2 — охват по смыслу правки (спека охвата §2.3).
WAVE_POLICY_VERSION = 2


def mark_unit_edited(db: Session, unit_id: int | None, event_id: int, *, settings: Settings) -> int:
    """Отмечает правку справочника единицы: находит ждущую волну единицы или создаёт её, ставит
    `last_edit_at = now()`, `due_at = now() + SEMANTIC_WAVE_QUIET_S` и дописывает `event_id`
    (событие правки, записанное той же транзакцией). Возвращает id ждущей волны.

    Одним `INSERT ... ON CONFLICT (COALESCE(unit_id, -1)) WHERE status = 'waiting' DO UPDATE`.
    Арбитр — `literal_column("-1")` и текстовый предикат, не параметры: иначе psycopg после
    пятого вызова готовит план, у которого выражение арбитра перестаёт совпадать с выражением
    индекса (`docs/insights/batch-larger-than-five.md`). `now()` — время транзакции; обе отметки
    времени берутся через `GREATEST`, поэтому старшая транзакция, отметившая позже, их назад не
    сдвигает. Если параллельная транзакция держит ждущую волну и переводит её в `running`,
    вставка ждёт её коммита и, не найдя конфликта, заводит новую ждущую волну.
    """
    quiet = sa.cast(sa.literal(f"{int(settings.SEMANTIC_WAVE_QUIET_S)} seconds"), INTERVAL)
    now = sa.func.now()
    insert = pg_insert(FamilyWave).values(
        unit_id=unit_id,
        status="waiting",
        kind="auto",
        last_edit_at=now,
        due_at=now + quiet,
        policy_version=WAVE_POLICY_VERSION,
        edit_event_ids=[event_id],
    )
    statement = insert.on_conflict_do_update(
        index_elements=[sa.func.coalesce(FamilyWave.unit_id, sa.literal_column("-1"))],
        index_where=sa.text("status = 'waiting'"),
        set_={
            "last_edit_at": sa.func.greatest(FamilyWave.last_edit_at, insert.excluded.last_edit_at),
            "due_at": sa.func.greatest(FamilyWave.due_at, insert.excluded.due_at),
            "edit_event_ids": sa.func.array_append(
                FamilyWave.edit_event_ids, sa.cast(event_id, sa.BigInteger)
            ),
        },
    ).returning(FamilyWave.id)
    return db.execute(statement).scalar_one()


# ---------------------------------------------------------------------------
#  План — охват Д5.3 (спека §6.3)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class WavePlan:
    """План волны (спека охвата §3.5). `context_ids` — спрашиваемые, по возрастанию; `pinned_ids` —
    закреплённые задетые из них; `scope` и `scope_reason` (у `full`: revision | share |
    unit_change | forced) пишутся в волну; `roles` — все рассмотренные контексты, кроме `kept`;
    `kept` — оставленные с прошлым ответом (контекст -> нынешний `request_hash`); `control_edits` —
    у контроля правленые семьи, ответ в которые даёт расширение. План, собранный вручную (тесты,
    без `roles`), — полный: `_begin_wave` назначит спрашиваемым роль `full`."""

    context_ids: tuple[int, ...]
    pinned_ids: frozenset[int]
    scope: Literal["narrow", "full"] = "full"
    scope_reason: str | None = None
    roles: Mapping[int, Role] = field(default_factory=dict)
    kept: Mapping[int, str] = field(default_factory=dict)
    control_edits: Mapping[int, frozenset[int]] = field(default_factory=dict)


@dataclass(frozen=True)
class LaunchOutcome:
    """Исходы одного запуска (или доисполнения) по таблице §6.2, шаг 3."""

    asked: int = 0
    attached: int = 0
    pinned: int = 0
    skipped_answered: int = 0
    skipped_error: int = 0
    skipped_declined: int = 0
    # Отпечатки поставленных (созданных или оживлённых) этим запуском заданий: пары
    # `(context_id, request_hash)`. Ревизия сверяет их с отпечатками предпросмотра (§6.6).
    asked_pairs: frozenset[tuple[int, str]] = field(default=frozenset(), compare=False)
    # Контексты, пропущенные веткой «задание держит более новая волна», у которых задание живое
    # (`pending` / `running`): передача живого задания считается снятием строки (`released_count`).
    handed_live: frozenset[int] = field(default=frozenset(), compare=False)


class ApprovedEntry(TypedDict):
    """Разрешения ревизии по отложенной строке (`family_waves.approved_hashes[str(context_id)]`,
    спека охвата §5): `hash` — отпечаток запроса, посчитанный подтверждением; к живому заданию с
    ним можно присоединиться. `paid` — пара `(контекст, hash)` входит в пары оценки: по этому
    отпечатку можно поставить новое платное задание."""

    hash: str
    paid: bool


def pinned_touched(
    material: ContextRequestMaterial,
    last: LastAnswer | None,
    current_family_id: int,
    snapshot: Sequence[Mapping] | None,
) -> bool:
    """Задет ли закреплённый контекст (§6.3) — по снимку кандидатов последнего ответа, а не по
    времени. `snapshot` — снимок из `family_candidate_snapshots` по `last.candidates_hash`
    (`load_snapshots`). Правило одно с `wave_scope.touched` (спека охвата §3.3.1): здесь оно
    считает разницу списков по паре «снимок — список». Идентификаторы — из неизменяемых столбцов
    `context_family_id` и `answered_family_id`, а не из `family_id`, который слияние переписывает."""
    if last is None:
        return True
    snapshot = snapshot or ()
    return touched(
        last,
        current_family_id,
        list_diff(snapshot, material.candidates),
        frozenset(candidate.id for candidate in material.candidates),
        frozenset(int(entry["id"]) for entry in snapshot),
    )


@dataclass(frozen=True)
class LastAnswer:
    """Последний ответ контекста без снимка кандидатов (снимок — по `candidates_hash`, см.
    `load_snapshots`). `covering` — задание `done`, а подсказка опубликована или решена (спека охвата
    §3.3, шаг 1)."""

    suggestion_id: int
    request_hash: str
    candidates_hash: str
    context_family_id: int | None
    answered_family_id: int | None
    job_status: str
    covering: bool


def load_snapshots(db: Session, hashes: Iterable[str]) -> dict[str, list[dict]]:
    """Снимки кандидатов по отпечаткам одним запросом: `{candidates_hash: снимок}`. Неизвестные
    отпечатки в ответ не попадают."""
    wanted = sorted(set(hashes))
    if not wanted:
        return {}
    rows = db.execute(
        sa.select(FamilyCandidateSnapshot.candidates_hash, FamilyCandidateSnapshot.snapshot).where(
            FamilyCandidateSnapshot.candidates_hash.in_(wanted)
        )
    ).all()
    return {row.candidates_hash: row.snapshot for row in rows}


def _last_answers(db: Session, context_ids: list[int]) -> dict[int, LastAnswer]:
    """Последний ответ контекста — предложение с наибольшим `id`, чьё задание не `cancelled`
    (отклонённое тоже считается). Снимок не читается: его берут `load_snapshots` по отпечатку."""
    if not context_ids:
        return {}
    rows = db.execute(
        sa.select(
            FamilySuggestion.context_id,
            FamilySuggestion.id,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            FamilySuggestion.context_family_id,
            FamilySuggestion.answered_family_id,
            FamilySuggestion.is_published,
            FamilySuggestion.decision,
            SemanticJob.status.label("job_status"),
        )
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .where(
            FamilySuggestion.context_id.in_(context_ids),
            SemanticJob.status != SemanticJobStatus.cancelled.value,
        )
        .distinct(FamilySuggestion.context_id)
        .order_by(FamilySuggestion.context_id, FamilySuggestion.id.desc())
    ).all()
    return {
        row.context_id: LastAnswer(
            suggestion_id=row.id,
            request_hash=row.request_hash,
            candidates_hash=row.candidates_hash,
            context_family_id=row.context_family_id,
            answered_family_id=row.answered_family_id,
            job_status=row.job_status,
            covering=(
                row.job_status == SemanticJobStatus.done.value
                and (row.is_published or row.decision is not None)
            ),
        )
        for row in rows
    }


#: Состояние задания нынешнего отпечатка строки (спека охвата §3.1, §3.3 шаг 1): `covered` — есть
#: задание `done` с нынешним `request_hash`, и его подсказка опубликована, решена или её нет (часть
#: `answered` предиката `_covers_context`); `open` — покрывающего нет, но есть задание или
#: подсказка нынешнего отпечатка (pending, running, privacy_hold, error, cancelled по отказу
#: приватности, done со снятой с публикации нерешённой подсказкой). Нет ключа — заданий нет;
#: задания `cancelled` по другим причинам не учитываются.
CurrentJob = Literal["covered", "open"]


@dataclass(frozen=True)
class PlanInputs:
    """Всё, что нужно плану (спека §3.1): читается `load_plan_inputs`, решается `plan_roles` без базы.
    `materials` — применимые неархивные контексты единицы; `snapshots` — по `candidates_hash`
    прошлых ответов; `current_hashes` — нынешний `request_hash` каждого применимого контекста."""

    kind: Literal["auto", "revision"]
    force_full: bool
    unit_change: bool
    merge_targets: frozenset[int]
    materials: Mapping[int, ContextRequestMaterial]
    pinned: frozenset[int]
    last: Mapping[int, LastAnswer]
    snapshots: Mapping[str, tuple[Mapping, ...]]
    current_hashes: Mapping[int, str]
    current_jobs: Mapping[int, CurrentJob]


def current_job_states(db: Session, hashes: Mapping[int, str]) -> dict[int, CurrentJob]:
    """Задания нынешнего отпечатка по парам `(context_id, request_hash)` одним запросом (спека §3.1).
    `covered` перебивает `open`: контекст с покрывающим заданием в состав не входит."""
    if not hashes:
        return {}
    rows = db.execute(
        sa.select(
            SemanticJob.context_id,
            SemanticJob.status,
            SemanticJob.cancel_reason,
            SemanticJob.result_suggestion_id,
            FamilySuggestion.is_published,
            FamilySuggestion.decision,
        )
        .outerjoin(FamilySuggestion, FamilySuggestion.id == SemanticJob.result_suggestion_id)
        .where(
            SemanticJob.kind == SemanticJobKind.family_suggestion.value,
            sa.tuple_(SemanticJob.context_id, SemanticJob.request_hash).in_(list(hashes.items())),
        )
    ).all()
    working = (
        SemanticJobStatus.pending.value,
        SemanticJobStatus.running.value,
        SemanticJobStatus.privacy_hold.value,
        SemanticJobStatus.error.value,
    )
    states: dict[int, CurrentJob] = {}
    for row in rows:
        if row.status == SemanticJobStatus.done.value:
            answered = (
                row.result_suggestion_id is None or row.is_published or row.decision is not None
            )
            state: CurrentJob | None = "covered" if answered else "open"
        elif row.status in working or (
            row.status == SemanticJobStatus.cancelled.value
            and row.cancel_reason == SemanticCancelReason.privacy_declined.value
        ):
            state = "open"
        else:
            state = None
        if state is not None and states.get(row.context_id) != "covered":
            states[row.context_id] = state
    return states


def load_plan_inputs(
    db: Session, wave: FamilyWave, *, settings: Settings = app_settings
) -> PlanInputs:
    """Входы плана волны: применимые неархивные контексты единицы с их материалом; для авто-волны —
    ещё последние ответы, снимки их кандидатов, нынешние отпечатки запроса, задания этих
    отпечатков и события правок волны (спека §3.1). Число запросов от числа строк и различных
    снимков не зависит: по одному на вид данных."""
    unit_filter = (
        CatalogPosition.unit_id.is_(None)
        if wave.unit_id is None
        else CatalogPosition.unit_id == wave.unit_id
    )
    rows = db.execute(
        sa.select(CatalogContext.id, CatalogContext.family_pinned_at.is_not(None).label("pinned"))
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .where(CatalogContext.archived_at.is_(None), unit_filter)
        .order_by(CatalogContext.id)
    ).all()
    material = load_request_material(db, [row.id for row in rows]) if rows else {}
    materials = {
        row.id: material[row.id]
        for row in rows
        if row.id in material and is_applicable(material[row.id])
    }
    kind = "revision" if wave.kind == "revision" else "auto"
    if kind == "revision" or not materials:
        return PlanInputs(
            kind=kind, force_full=bool(wave.force_full), unit_change=False,
            merge_targets=frozenset(), materials=materials, pinned=frozenset(), last={},
            snapshots={}, current_hashes={}, current_jobs={},
        )
    last = _last_answers(db, list(materials))
    snapshots = load_snapshots(db, (answer.candidates_hash for answer in last.values()))
    hasher = RequestHasher(next(iter(materials.values())), settings=settings)
    current_hashes = {cid: hasher.request_hash(m) for cid, m in materials.items()}
    unit_change, merge_targets = _edit_facts(db, wave)
    return PlanInputs(
        kind=kind,
        force_full=bool(wave.force_full),
        unit_change=unit_change,
        merge_targets=merge_targets,
        materials=materials,
        pinned=frozenset(row.id for row in rows if row.pinned and row.id in materials),
        last=last,
        snapshots={key: tuple(value) for key, value in snapshots.items()},
        current_hashes=current_hashes,
        current_jobs=current_job_states(db, current_hashes),
    )


def _edit_facts(db: Session, wave: FamilyWave) -> tuple[bool, frozenset[int]]:
    """Из событий правок волны: была ли смена единицы семьи (`family_updated` с полем `unit_id`) и
    в какие семьи слиты прочие (`into_family_id` событий `family_merged`)."""
    event_ids = list(wave.edit_event_ids or [])
    if not event_ids:
        return False, frozenset()
    unit_change = False
    targets: set[int] = set()
    for event_type, payload in db.execute(
        sa.select(SemanticEvent.event_type, SemanticEvent.payload).where(
            SemanticEvent.id.in_(event_ids),
            SemanticEvent.event_type.in_(("family_updated", "family_merged")),
        )
    ):
        if event_type == "family_updated":
            unit_change = unit_change or any(
                item.get("field") == "unit_id" for item in payload.get("changed", [])
            )
        elif payload.get("into_family_id") is not None:
            targets.add(int(payload["into_family_id"]))
    return unit_change, frozenset(targets)


class _Scope:
    """Разбор входов плана, общий для суженного и полного плана: разница списков и отпечатки
    «снимок — вид запроса» считаются один раз на снимок (спека §3.2, §3.3 шаг 4)."""

    def __init__(self, inputs: PlanInputs, settings: Settings) -> None:
        self.inputs = inputs
        self._settings = settings
        self._diffs: dict[str, ListDiff] = {}
        self._hashers: dict[str, RequestHasher] = {}

    def snapshot(self, context_id: int) -> tuple[Mapping, ...] | None:
        return self.inputs.snapshots.get(self.inputs.last[context_id].candidates_hash)

    def diff(self, context_id: int) -> ListDiff:
        key = self.inputs.last[context_id].candidates_hash
        if key not in self._diffs:
            self._diffs[key] = list_diff(
                self.inputs.snapshots.get(key, ()), self.inputs.materials[context_id].candidates
            )
        return self._diffs[key]

    def touched(self, context_id: int) -> bool:
        """Задетость по §3.3.1; без снимка — задета (снимка нет — сравнить не с чем)."""
        material = self.inputs.materials[context_id]
        snapshot = self.snapshot(context_id)
        if snapshot is None:
            return True
        return touched(
            self.inputs.last[context_id],
            material.work_family_id,
            self.diff(context_id),
            frozenset(candidate.id for candidate in material.candidates),
            frozenset(int(entry["id"]) for entry in snapshot),
        )

    def stale_beyond_list(self, context_id: int) -> bool:
        """Шаг 4 §3.3: запрос строки, построенный по нынешнему материалу со списком из снимка
        прошлого ответа, не равен `request_hash` ответа — вход, вид, модель, промпт или параметры
        изменились не только вместе со списком."""
        last = self.inputs.last[context_id]
        snapshot = self.snapshot(context_id)
        if snapshot is None:
            return True
        material = self.inputs.materials[context_id]
        hasher = self._hashers.get(last.candidates_hash)
        if hasher is None:
            seen = tuple(
                CandidateFamily(
                    id=int(entry["id"]), title=entry["title"], unit_code=entry.get("unit_code"),
                    definition=entry["definition"],
                )
                for entry in snapshot
            )
            hasher = RequestHasher(replace(material, candidates=seen), settings=self._settings)
            self._hashers[last.candidates_hash] = hasher
        return hasher.request_hash(material) != last.request_hash


def full_plan(inputs: PlanInputs, settings: Settings = app_settings) -> tuple[tuple[int, ...], frozenset[int]]:
    """Полный план (спека §3.5, правило П6.3): без семьи и незакреплённые — всегда, закреплённые —
    только задетые. Возвращает спрашиваемые по возрастанию и закреплённые задетые из них. Зовут
    `plan_roles` для `scope = 'full'` и расширение волны (задача 3 охвата) — правило одно."""
    scope = _Scope(inputs, settings)
    chosen: list[int] = []
    pinned_ids: set[int] = set()
    for context_id in sorted(inputs.materials):
        family_id = inputs.materials[context_id].work_family_id
        if family_id is None or context_id not in inputs.pinned:
            chosen.append(context_id)
        elif context_id not in inputs.last or scope.touched(context_id):
            chosen.append(context_id)
            pinned_ids.add(context_id)
    return tuple(chosen), frozenset(pinned_ids)


def _full_wave_plan(inputs: PlanInputs, reason: str, settings: Settings) -> WavePlan:
    context_ids, pinned_ids = full_plan(inputs, settings)
    return WavePlan(
        context_ids, pinned_ids, "full", reason, {context_id: "full" for context_id in context_ids}
    )


def plan_roles(inputs: PlanInputs, *, wave_id: int, settings: Settings) -> WavePlan:
    """Роли строк волны по входам, без базы (спека §3.3, §3.5). Ревизия — все применимые, `full`,
    `revision`. Авто-волна: `force_full` — `forced`, смена единицы семьи — `unit_change`, иначе
    суженный план — задетые, кандидаты поиска и контроль, остальные строки `kept`; если они больше
    `SEMANTIC_WAVE_FULL_SHARE` применимых — полный план с причиной `share`."""
    if inputs.kind == "revision":
        context_ids = tuple(sorted(inputs.materials))
        return WavePlan(
            context_ids, frozenset(), "full", "revision",
            {context_id: "full" for context_id in context_ids},
        )
    if inputs.force_full:
        return _full_wave_plan(inputs, "forced", settings)
    if inputs.unit_change:
        return _full_wave_plan(inputs, "unit_change", settings)

    scope = _Scope(inputs, settings)
    frequent = frequent_stems(
        (material.title for material in inputs.materials.values()),
        settings.SEMANTIC_WAVE_FREQUENT_STEM_SHARE,
    )
    roles: dict[int, Role] = {}
    rest: list[int] = []
    for context_id in sorted(inputs.materials):
        material = inputs.materials[context_id]
        job = inputs.current_jobs.get(context_id)
        if job == "covered":
            continue  # шаг 1: ответ на нынешний запрос покрывает строку
        if job == "open":
            roles[context_id] = "touched"
            continue
        if material.work_family_id is None or context_id not in inputs.last:
            roles[context_id] = "touched"  # шаг 2
            continue
        if context_id in inputs.pinned:  # шаг 3: закреплённая — только задетая
            if scope.touched(context_id):
                roles[context_id] = "touched"
            continue
        if scope.stale_beyond_list(context_id) or scope.touched(context_id):  # шаги 4, 5
            roles[context_id] = "touched"
        elif is_search(material.title, scope.diff(context_id), frequent):  # шаг 6
            roles[context_id] = "search"
        else:
            rest.append(context_id)  # шаг 7: остаток
    control = control_sample(
        rest, wave_id,
        share=settings.SEMANTIC_WAVE_CONTROL_SHARE,
        low=settings.SEMANTIC_WAVE_CONTROL_MIN,
        high=settings.SEMANTIC_WAVE_CONTROL_MAX,
    )
    control_edits = {
        context_id: scope.diff(context_id).edited | inputs.merge_targets for context_id in control
    }
    for context_id in control:
        roles[context_id] = "control"
    sampled = set(control)
    kept = {
        context_id: inputs.current_hashes[context_id]
        for context_id in rest
        if context_id not in sampled
    }
    # Доля сравнивается с запасом на плавающую запятую: ровно 60 % остаётся суженной волной.
    if len(roles) > round(settings.SEMANTIC_WAVE_FULL_SHARE * len(inputs.materials), 9):
        return _full_wave_plan(inputs, "share", settings)
    context_ids = tuple(sorted(roles))
    return WavePlan(
        context_ids,
        frozenset(
            context_id
            for context_id in context_ids
            if context_id in inputs.pinned and inputs.materials[context_id].work_family_id is not None
        ),
        "narrow", None, roles, kept, control_edits,
    )


def plan_wave(db: Session, wave: FamilyWave, *, settings: Settings = app_settings) -> WavePlan:
    """План волны: роли применимых неархивных контекстов единицы (спека охвата §3). Ревизия берёт
    все применимые."""
    return plan_roles(
        load_plan_inputs(db, wave, settings=settings),
        wave_id=wave.id if wave.id is not None else 0,
        settings=settings,
    )


# ---------------------------------------------------------------------------
#  Расширение суженной волны (спека охвата §4.1-§4.2)
# ---------------------------------------------------------------------------

def expansion_signal(db: Session, wave: FamilyWave, *, confidence: Decimal) -> int | None:
    """Первая по `id` подсказка-сигнал волны (спека охвата §4.1) или `None`: подсказка, чья попытка
    несёт `wave_id` волны, по контексту с ролью `control`, у которой `answered_family_id` входит в
    `edited_family_ids` строки, не равен `context_family_id` и уверенность не ниже `confidence`.
    Сравнивается `answered_family_id` (неизменяемый ответ модели), а не `family_id`, который слияние
    семей переписывает. Публикация и решение не важны. Один запрос, замков не берёт."""
    return db.execute(
        sa.select(FamilySuggestion.id)
        .join(SemanticJobAttempt, SemanticJobAttempt.id == FamilySuggestion.attempt_id)
        .join(
            FamilyWaveMember,
            sa.and_(
                FamilyWaveMember.wave_id == wave.id,
                FamilyWaveMember.context_id == FamilySuggestion.context_id,
                FamilyWaveMember.role == "control",
            ),
        )
        .where(
            SemanticJobAttempt.wave_id == wave.id,
            FamilySuggestion.answered_family_id == sa.any_(FamilyWaveMember.edited_family_ids),
            FamilySuggestion.answered_family_id.is_distinct_from(FamilySuggestion.context_family_id),
            FamilySuggestion.confidence >= confidence,
        )
        .order_by(FamilySuggestion.id)
        .limit(1)
    ).scalar_one_or_none()


def expand_wave(
    db: Session,
    wave: FamilyWave,
    *,
    reason: Literal["control", "inherited"],
    suggestion_id: int | None,
    source_wave_id: int | None,
    settings: Settings = app_settings,
) -> int:
    """Расширяет суженную волну до полного плана единицы (спека охвата §4.2); волна под замком
    вызывающего, транзакция его. Полный план — тот же `full_plan`, что у полной волны (правило
    П6.3 не дублируется). Строки без роли в составе волны получают роль `expanded` (вставка); её же
    получают ВСЕ бывшие `kept` (обновление с обнулением `request_hash`): у расширенной волны отметок
    `kept` нет. Строки с любой другой ролью остаются как были. В `deferred_context_ids` идут строки без
    роли из полного плана и бывшие `kept`, попавшие в него; бывшая `kept`, выпавшая из полного плана
    (закреплена и не задета после плана), роль получает, но не спрашивается. Закреплённые задетые
    прибавляются к `pinned_count`. Возвращает число строк, получивших `expanded`."""
    inputs = load_plan_inputs(db, wave, settings=settings)
    planned, pinned = full_plan(inputs, settings)
    roles = dict(
        db.execute(
            sa.select(FamilyWaveMember.context_id, FamilyWaveMember.role).where(
                FamilyWaveMember.wave_id == wave.id
            )
        ).all()
    )
    fresh = [cid for cid in planned if cid not in roles]
    revived = [cid for cid, role in roles.items() if role == "kept"]
    if revived:
        db.execute(
            sa.update(FamilyWaveMember)
            .where(FamilyWaveMember.wave_id == wave.id, FamilyWaveMember.context_id.in_(revived))
            .values(role="expanded", request_hash=None)
        )
    if fresh:
        db.execute(
            sa.insert(FamilyWaveMember),
            [
                {
                    "wave_id": wave.id, "context_id": cid, "role": "expanded",
                    "request_hash": None, "edited_family_ids": None,
                }
                for cid in fresh
            ],
        )
    asked = sorted(set(fresh) | (set(revived) & set(planned)))
    wave.deferred_context_ids = sorted(set(wave.deferred_context_ids or []) | set(asked))
    wave.pinned_count = (wave.pinned_count or 0) + len(pinned & set(asked))
    wave.scope = "expanded"
    wave.expanded_at = sa.func.now()
    wave.expansion_reason = reason
    wave.expansion_suggestion_id = suggestion_id
    wave.expansion_source_wave_id = source_wave_id
    db.flush()
    return len(fresh) + len(revived)


# ---------------------------------------------------------------------------
#  Запуск (спека §6.2, шаги 1-4)
# ---------------------------------------------------------------------------

_ZERO_PLAN_COLUMNS = {
    "planned_count": 0,
    "asked_count": 0,
    "attached_count": 0,
    "skipped_answered": 0,
    "skipped_error": 0,
    "skipped_declined": 0,
}


def _begin_wave(db: Session, wave: FamilyWave, plan: WavePlan) -> None:
    """Волна под замком вызывающего становится `running`: `started_at`, версия правил, семь
    исходов — нули, кроме `pinned_count`, и весь план в `deferred_context_ids`. Контексты плана
    доисполняет `launch_deferred`."""
    wave.status = "running"
    wave.started_at = sa.func.now()
    wave.policy_version = WAVE_POLICY_VERSION
    for column, value in _ZERO_PLAN_COLUMNS.items():
        setattr(wave, column, value)
    wave.pinned_count = len(plan.pinned_ids)
    wave.deferred_context_ids = list(plan.context_ids)
    wave.scope = plan.scope
    wave.scope_reason = (
        (plan.scope_reason or ("revision" if wave.kind == "revision" else "forced"))
        if plan.scope == "full"
        else None
    )
    wave.released_count = 0
    db.flush()
    _write_members(db, wave, plan)


def _write_members(db: Session, wave: FamilyWave, plan: WavePlan) -> None:
    """Состав волны той же транзакцией (спека §2.2, §3.5): роль каждого рассмотренного контекста,
    у `kept` — нынешний отпечаток запроса, у `control` — правленые семьи. Замков контекстов не
    берёт: у `family_wave_members.context_id` нет внешнего ключа (сцена 31)."""
    roles = dict(plan.roles)
    if not roles and plan.scope == "full":
        roles = {context_id: "full" for context_id in plan.context_ids}
    rows = [
        {
            "wave_id": wave.id,
            "context_id": context_id,
            "role": role,
            "request_hash": None,
            "edited_family_ids": (
                sorted(plan.control_edits.get(context_id, ())) if role == "control" else None
            ),
        }
        for context_id, role in roles.items()
    ]
    rows.extend(
        {
            "wave_id": wave.id, "context_id": context_id, "role": "kept",
            "request_hash": request_hash, "edited_family_ids": None,
        }
        for context_id, request_hash in plan.kept.items()
    )
    if rows:
        db.execute(sa.insert(FamilyWaveMember), rows)


def _attach_jobs(db: Session, wave: FamilyWave, jobs: list[SemanticJob]) -> None:
    """Задания плана (созданные, оживлённые, присоединённые) получают волну и поколение; у
    `running` открытая попытка текущего захвата идёт к той же волне (§2.4)."""
    if not jobs:
        return
    db.execute(
        sa.update(SemanticJob)
        .where(SemanticJob.id.in_([job.id for job in jobs]))
        .values(wave_id=wave.id, wave_generation=SemanticJob.retry_generation)
        .execution_options(synchronize_session=False)
    )
    for job in jobs:
        if job.status != SemanticJobStatus.running.value:
            continue
        db.execute(
            sa.update(SemanticJobAttempt)
            .where(
                SemanticJobAttempt.job_id == job.id,
                SemanticJobAttempt.claim_token == job.claim_token,
                SemanticJobAttempt.retry_generation == job.retry_generation,
                SemanticJobAttempt.finished_at.is_(None),
            )
            .values(wave_id=wave.id)
            .execution_options(synchronize_session=False)
        )


def _handed_over(db: Session, wave: FamilyWave, context_ids: list[int]) -> set[int]:
    """Контексты списка, чья нынешняя единица (`NULL` сопоставляется с `NULL`) имеет более новую
    волну: `waiting` (её план ещё впереди) либо `running`, начатую позже `wave` по паре
    `(started_at, id)`. Сравнение по одному `id` неверно: ревизия создаётся `running` с новым
    `id`, пока у единицы ждёт более старая волна. Один запрос на весь список."""
    newer = (
        sa.select(sa.literal(1))
        .select_from(FamilyWave)
        .where(
            FamilyWave.unit_id.is_not_distinct_from(CatalogPosition.unit_id),
            sa.or_(
                FamilyWave.status == "waiting",
                sa.and_(
                    FamilyWave.status == "running",
                    sa.tuple_(FamilyWave.started_at, FamilyWave.id)
                    > sa.tuple_(sa.literal(wave.started_at), sa.literal(wave.id)),
                ),
            ),
        )
        .exists()
    )
    return set(
        db.execute(
            sa.select(CatalogContext.id)
            .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
            .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
            .where(CatalogContext.id.in_(context_ids), newer)
        ).scalars()
    )


def _newer_owner_ids(db: Session, wave: FamilyWave, owner_ids: set[int]) -> set[int]:
    """Среди волн `owner_ids` — более новые, чем `wave`: `waiting` либо начатые (`running`,
    `done`) позже по паре `(started_at, id)`."""
    if not owner_ids:
        return set()
    rows = db.execute(
        sa.select(FamilyWave.id, FamilyWave.status, FamilyWave.started_at).where(
            FamilyWave.id.in_(owner_ids)
        )
    ).all()
    mine = (wave.started_at, wave.id)
    return {
        row.id
        for row in rows
        if row.status == "waiting"
        or (row.started_at is not None and (row.started_at, row.id) > mine)
    }


def _receiving_waves(db: Session, wave: FamilyWave, context_ids: set[int]) -> dict[int, int]:
    """Соответствие «контекст -> принявшая волна» (спека охвата §4.3): по единице контекста - самая
    новая волна по паре `(started_at, id)`, ждущая новее любой идущей (порядок `_handed_over`).
    Контекст, у единицы которого принявшей нет, в соответствие не попадает."""
    unit_of = dict(
        db.execute(
            sa.select(CatalogContext.id, CatalogPosition.unit_id)
            .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
            .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
            .where(CatalogContext.id.in_(context_ids))
        ).all()
    )
    receiver_of_unit: dict[int | None, int] = {}
    for unit_id in set(unit_of.values()):
        rows = db.execute(
            sa.select(FamilyWave.id, FamilyWave.status, FamilyWave.started_at).where(
                FamilyWave.unit_id.is_not_distinct_from(unit_id),
                sa.or_(
                    FamilyWave.status == "waiting",
                    sa.and_(
                        FamilyWave.status == "running",
                        sa.tuple_(FamilyWave.started_at, FamilyWave.id)
                        > sa.tuple_(sa.literal(wave.started_at), sa.literal(wave.id)),
                    ),
                ),
            )
        ).all()
        waiting = [row.id for row in rows if row.status == "waiting"]
        if waiting:
            receiver_of_unit[unit_id] = max(waiting)
        elif rows:
            receiver_of_unit[unit_id] = max(rows, key=lambda row: (row.started_at, row.id)).id
    return {
        context_id: receiver_of_unit[unit_id]
        for context_id, unit_id in unit_of.items()
        if unit_id in receiver_of_unit
    }


def _release_handed(db: Session, wave: FamilyWave, handed: set[int]) -> set[int]:
    """Отданные строки; возвращает те, чья передача СОСТОЯЛАСЬ, - только они считаются в
    `released_count`. Отдающая не расширенная и без `force_full` отдаёт все без замков. Расширенная
    или принудительно полная переносит полноту принявшей (спека охвата §4.3): принявшие берутся
    замком `SKIP LOCKED` (замков заданий уже нет: до сверки или после отката точки сохранения) по
    возрастанию `id`, статус читается заново: ждущая получает `force_full`, идущая суженная
    расширяется как `inherited`, полная и расширенная остаются. Принявшая завершилась (`done`),
    занята чужим замком или не найдена - передача не состоялась, строки остаются у отдающей
    (`launch_deferred` держит их в списке и доисполнит на следующем тике)."""
    if not handed:
        return set()
    if wave.scope != "expanded" and not wave.force_full:
        released = set(handed)
    else:
        receiver_of = _receiving_waves(db, wave, handed)
        accepted: set[int] = set()
        if receiver_of:
            receivers = db.execute(
                sa.select(FamilyWave)
                .where(FamilyWave.id.in_(set(receiver_of.values())))
                .order_by(FamilyWave.id)
                .with_for_update(key_share=True, skip_locked=True)
                .execution_options(populate_existing=True)
            ).scalars()
            for receiver in receivers:
                if receiver.status == "waiting":
                    receiver.force_full = True
                elif receiver.status == "running":
                    if receiver.scope == "narrow":
                        expand_wave(
                            db, receiver, reason="inherited", suggestion_id=None,
                            source_wave_id=wave.id,
                        )
                else:
                    continue
                accepted.add(receiver.id)
        released = {cid for cid, rid in receiver_of.items() if rid in accepted}
    wave.released_count = (wave.released_count or 0) + len(released)
    db.flush()
    return released


def _release_rows(wave: FamilyWave, context_ids: Iterable[int]) -> None:
    """Строки ревизии, снятые сверкой отпечатков, считаются в `released_count` (спека охвата §5)."""
    wave.released_count = (wave.released_count or 0) + len(set(context_ids))


def _changed_since_approval(db: Session, wave: FamilyWave, context_ids: list[int]) -> set[int]:
    """Строки ревизии до сверки: нынешний отпечаток запроса (`UnitHashes`, без рендера списка семей
    на каждую строку) не равен записанному `hash` или записи нет. Неприменимый контекст отпечатка не
    имеет и остаётся сверке (она уберёт его из списка без исхода). Ничего не пишет."""
    from services.family_change import UnitHashes  # цикл импорта через work_families

    approved = wave.approved_hashes or {}
    materials = load_request_material(db, context_ids)
    hashes = UnitHashes(db, settings=app_settings)
    changed: set[int] = set()
    for context_id in context_ids:
        material = materials.get(context_id)
        if material is None or not is_applicable(material):
            continue
        entry = approved.get(str(context_id))
        if entry is None or entry["hash"] != hashes.request_hash(material):
            changed.add(context_id)
    return changed


def _revision_violations(
    wave: FamilyWave, context_ids: list[int], report, outcome: LaunchOutcome
) -> set[int]:
    """Строки ревизии, нарушившие разрешения, по итогам сверки (спека охвата §5). Отпечаток, который
    посчитала сама сверка, сверяется с `hash` строки ДО любого исхода: поставлено, присоединено,
    задание держит более новая волна, «отвечено», ошибка, отказ — расхождение или отсутствие записи
    снимает строку при каком угодно исходе. При совпадении отпечатка поставленное (созданное или
    оживлённое) допустимо только при `paid`; присоединение — по `hash`; прочие исходы денег не стоят."""
    approved = wave.approved_hashes or {}
    asked = {context_id for context_id, _hash in outcome.asked_pairs}
    violations: set[int] = set()
    for context_id in context_ids:
        current = report.suggestion_request_hashes.get(context_id)
        if current is None:
            continue  # неприменим, архивен или исчез: исхода нет
        entry = approved.get(str(context_id))
        if entry is None or entry["hash"] != current or (context_id in asked and not entry["paid"]):
            violations.add(context_id)
    return violations


def _prune_approved(wave: FamilyWave) -> None:
    """Разрешения хранятся только за строками, оставшимися в отложенных."""
    if wave.approved_hashes is None:
        return
    keep = {str(context_id) for context_id in wave.deferred_context_ids or ()}
    wave.approved_hashes = {
        key: entry for key, entry in wave.approved_hashes.items() if key in keep
    }


def launch_deferred(db: Session, wave: FamilyWave, *, source: str = "wave") -> LaunchOutcome:
    """Доисполняет `deferred_context_ids` волны (волна `running` под `FOR NO KEY UPDATE` у вызывающего):
    сверка только подсказок с замком живых заданий текущего отпечатка, исход по заданию,
    взятому под замок (§6.2, шаг 3). Найденное задание — `attached`, созданное или оживлённое —
    `asked`, `done`/`error`/`declined` — пропуски; неприменимый или архивный контекст уходит из
    списка без исхода, занятый другой транзакцией остаётся. Исходы прибавляются к сохранённым;
    при `planned = 0` и пустом списке волна — `done`.

    Ревизия (`kind = 'revision'`, спека охвата §5) сверяет отпечатки вместо передачи новой волне:
    до сверки строка, чей нынешний отпечаток не равен `approved_hashes[..].hash`, снимается
    (`released_count`), после сверки (в том же SAVEPOINT) снимаются строки с расхождением отпечатка
    сверки при любом исходе и с постановкой без `paid`, а вся сверка откатывается к точке.

    Пробный замок `SKIP LOCKED` берётся в каждом круге до сверки: строка, чьё задание держит другая
    транзакция, ждёт следующего прохода и в сверку не идёт, замок живого задания не ожидается.

    Строки, отданные новой волне, но не переданные (принявшая завершилась или занята, спека охвата
    §4.3), и строки, занятые другой транзакцией, остаются в `deferred_context_ids` (`held`), в сверку
    этого вызова не идут и не дают волне стать `done`. Задание строки, которое держит более новая
    волна и живо, считается снятием строки."""
    pending = sorted(set(wave.deferred_context_ids))
    held: set[int] = set()
    outcome = LaunchOutcome(pinned=wave.pinned_count or 0)
    revision = wave.kind == "revision"
    if pending and revision:
        changed = _changed_since_approval(db, wave, pending)
        if changed:
            pending = [cid for cid in pending if cid not in changed]
            wave.deferred_context_ids = pending
            _release_rows(wave, changed)
    elif pending:
        # Передача новой волне (§6.2, шаг 5; ревизии не касается): контекст, чья нынешняя единица
        # имеет более новую волну (ждущую или начатую позже), уходит из списка без исхода, иначе
        # сверка поставила бы задание по свежему отпечатку раньше тихого окна новой волны.
        handed = _handed_over(db, wave, pending)
        if handed:
            pending = [cid for cid in pending if cid not in handed]
            held |= handed - _release_handed(db, wave, handed)
            wave.deferred_context_ids = sorted(set(pending) | held)
    while pending:
        # Сверка и разбор - в SAVEPOINT: правка справочника коммитит изменение списка семей и
        # ждущую волну одной транзакцией, поэтому если повторная проверка передачи (следующий
        # оператор под READ COMMITTED) новой волны не видит, правка не была закоммичена и к
        # моменту чтения входа сверкой - задание несёт старый отпечаток, это законно работа
        # этой волны; если видит - записи сверки по контексту откатываются до коммита, и захват
        # их не увидит. Каждый круг строго сужает список, цикл конечен. Откат к SAVEPOINT
        # снимает и замки, взятые внутри (строчные и advisory); следующий круг берёт их заново
        # в том же порядке. У ревизии то же самое по отпечаткам: сверка пишет не только новые
        # задания, но и отмены старых и повторную публикацию готовой подсказки текущего запроса,
        # поэтому при любом нарушении откатывается ВСЯ сверка, не одна строка.
        savepoint = db.begin_nested()
        # Пробный замок SKIP LOCKED до сверки: строки, чьё задание держит другая транзакция, в сверку
        # не идут (её замок `_lock_jobs` блокирующий) и ждут следующего прохода; взятые замки держатся
        # до конца круга, поэтому `_lock_jobs` берёт заново только свои строки, без ожидания.
        busy = _busy_contexts(db, pending)
        if busy:
            pending = [cid for cid in pending if cid not in busy]
            held |= busy
            wave.deferred_context_ids = sorted(set(pending) | held)
            if not pending:
                savepoint.commit()
                break
        report = reconcile_semantic_jobs(
            db, pending, cap=NO_CAP, source=source,
            kinds=frozenset({SemanticJobKind.family_suggestion}),
            lock_current_suggestions=True,
        )
        outcome, remaining = _classify(db, wave, pending, report)
        dropped = (
            _revision_violations(wave, pending, report, outcome)
            if revision
            else _handed_over(db, wave, pending)
        )
        if not dropped:
            savepoint.commit()
            wave.deferred_context_ids = sorted(set(remaining) | held)
            wave.released_count = (wave.released_count or 0) + len(outcome.handed_live)
            break
        savepoint.rollback()  # сессия сбрасывает состояние объектов; `wave` перечитается
        pending = [cid for cid in pending if cid not in dropped]
        outcome = LaunchOutcome(pinned=wave.pinned_count or 0)
        if revision:
            _release_rows(wave, dropped)
        else:
            held |= dropped - _release_handed(db, wave, dropped)
        wave.deferred_context_ids = sorted(set(pending) | held)
    if revision:
        _prune_approved(wave)
    wave.asked_count += outcome.asked
    wave.attached_count += outcome.attached
    wave.skipped_answered += outcome.skipped_answered
    wave.skipped_error += outcome.skipped_error
    wave.skipped_declined += outcome.skipped_declined
    wave.planned_count = wave.asked_count + wave.attached_count
    if wave.planned_count == 0 and not wave.deferred_context_ids:
        wave.status = "done"
        wave.finished_at = sa.func.now()
    db.flush()
    return outcome


def _busy_contexts(db: Session, context_ids: list[int]) -> set[int]:
    """Контексты, чьё задание подсказки семьи держит другая транзакция. Задания всех статусов, которые
    сверка может запереть (живые отменяет или присоединяет, `cancelled` оживляет), и `error`, исход
    которого читает `_classify`, берутся замком `FOR UPDATE SKIP LOCKED` в порядке `id`; замки
    остаются у транзакции до конца круга. Проба шире замков сверки: отпечаток не смотрит (долг 84).
    Контекст с заданием, не вернувшимся под замок, занят."""
    statuses = [
        SemanticJobStatus.pending.value,
        SemanticJobStatus.running.value,
        SemanticJobStatus.privacy_hold.value,
        SemanticJobStatus.cancelled.value,
        SemanticJobStatus.error.value,
    ]
    conditions = (
        SemanticJob.kind == SemanticJobKind.family_suggestion.value,
        SemanticJob.schema_id.is_(None),
        SemanticJob.context_id.in_(context_ids),
        SemanticJob.status.in_(statuses),
    )
    locked = {
        row.id
        for row in db.execute(
            sa.select(SemanticJob.id).where(*conditions).order_by(SemanticJob.id)
            .with_for_update(skip_locked=True)
        )
    }
    return {
        row.context_id
        for row in db.execute(sa.select(SemanticJob.id, SemanticJob.context_id).where(*conditions))
        if row.id not in locked
    }


def _classify(db: Session, wave: FamilyWave, context_ids: list[int], report):
    hashes = report.suggestion_request_hashes
    jobs = db.execute(
        sa.select(SemanticJob)
        .where(
            SemanticJob.kind == SemanticJobKind.family_suggestion.value,
            SemanticJob.schema_id.is_(None),
            SemanticJob.context_id.in_([cid for cid in context_ids if cid in hashes]),
        )
        .order_by(SemanticJob.id)
        # Задание, оживлённое между чтением плана и замком, берётся здесь же; занятое чужой
        # транзакцией пропускается, и контекст остаётся в списке до следующего прохода.
        .with_for_update(key_share=True, skip_locked=True)
        .execution_options(populate_existing=True)
    ).scalars()
    current = {job.context_id: job for job in jobs if job.request_hash == hashes[job.context_id]}
    newer_owners = _newer_owner_ids(
        db, wave,
        {job.wave_id for job in current.values() if job.wave_id not in (None, wave.id)},
    )
    asked: list[SemanticJob] = []
    attached: list[SemanticJob] = []
    answered = errors = declined = 0
    remaining: list[int] = []
    handed_live: set[int] = set()
    for context_id in context_ids:
        if context_id not in hashes:
            continue  # неприменим, архивен или исчез: исхода нет
        job = current.get(context_id)
        if job is None:
            remaining.append(context_id)  # вставку пропустила `_free_parents`
        elif (
            job.id not in report.suggestion_enqueued_ids
            and job.wave_id in newer_owners
            and job.wave_generation == job.retry_generation
        ):
            # задание держит более новая волна: владелец и попытки остаются за ней; живое
            # задание считается снятием строки (иначе ревизия потеряла бы её без следа)
            if job.status in (SemanticJobStatus.pending.value, SemanticJobStatus.running.value):
                handed_live.add(context_id)
            continue
        elif job.id in report.suggestion_enqueued_ids:
            asked.append(job)
        elif job.status in (
            SemanticJobStatus.pending.value,
            SemanticJobStatus.running.value,
            SemanticJobStatus.privacy_hold.value,
        ):
            attached.append(job)
        elif job.status == SemanticJobStatus.done.value:
            answered += 1
        elif job.status == SemanticJobStatus.error.value:
            errors += 1
        elif (
            job.status == SemanticJobStatus.cancelled.value
            and job.cancel_reason == SemanticCancelReason.privacy_declined.value
        ):
            declined += 1
        else:
            remaining.append(context_id)
    _attach_jobs(db, wave, asked + attached)
    return (
        LaunchOutcome(
            asked=len(asked), attached=len(attached), pinned=wave.pinned_count or 0,
            skipped_answered=answered, skipped_error=errors, skipped_declined=declined,
            asked_pairs=frozenset((job.context_id, job.request_hash) for job in asked),
            handed_live=frozenset(handed_live),
        ),
        remaining,
    )


def launch_wave(db: Session, wave: FamilyWave, plan: WavePlan, *, source: str) -> LaunchOutcome:
    """Запуск волны одной транзакцией (ревизия, §6.6): волна под `FOR NO KEY UPDATE` у вызывающего.
    Если она ещё не запущена — переводится в `running` по плану, затем доисполняются контексты.
    У уже запущенной волны `plan` не используется: доисполняется её `deferred_context_ids`."""
    if wave.started_at is None:
        _begin_wave(db, wave, plan)
    return launch_deferred(db, wave, source=source)


def _due_wave_ids(session_factory: Callable[[], Session], now: datetime) -> list[int]:
    with session_factory() as db:
        ids = list(
            db.execute(
                sa.select(FamilyWave.id)
                .where(FamilyWave.status == "waiting", FamilyWave.due_at <= now)
                .order_by(FamilyWave.due_at, FamilyWave.id)
            ).scalars()
        )
        db.rollback()
        return ids


def _start_phase_a(session_factory: Callable[[], Session], wave_id: int, now: datetime) -> bool:
    """Транзакция A: короткая. Строка ждущей волны держится только на время плана и перевода в
    `running`; замков заданий и контекстов она не берёт (иначе правка справочника, держащая их
    и ждущая строку в отметке, образовала бы цикл)."""
    with session_factory() as db:
        wave = db.execute(
            sa.select(FamilyWave)
            .where(
                FamilyWave.id == wave_id, FamilyWave.status == "waiting", FamilyWave.due_at <= now
            )
            .with_for_update(key_share=True, skip_locked=True)
        ).scalar_one_or_none()
        if wave is None:
            db.rollback()
            return False
        _begin_wave(db, wave, plan_wave(db, wave))
        db.commit()
    status_cache.invalidate()  # после коммита: кэш статуса не запомнит состояние до него
    return True


def _start_phase_b(session_factory: Callable[[], Session], wave_id: int) -> None:
    """Транзакция B: доисполнение списка под замком волны `running`. Сбой безопасен —
    список доисполнит шаг завершения тика."""
    with session_factory() as db:
        wave = db.execute(
            sa.select(FamilyWave)
            .where(FamilyWave.id == wave_id, FamilyWave.status == "running")
            .with_for_update(key_share=True, skip_locked=True)
        ).scalar_one_or_none()
        if wave is None:
            db.rollback()
            return
        launch_deferred(db, wave, source="wave")
        db.commit()
    status_cache.invalidate()


def start_due_waves(
    session_factory: Callable[[], Session], *, settings: Settings, now: datetime
) -> int:
    """Запускает ждущие волны с `due_at <= now` по возрастанию `due_at`: каждая — двумя
    транзакциями (A: `running` и список; B: доисполнение), сбой одной волны логируется и не
    мешает следующей. Волна, взятая другой транзакцией, пропускается. Возвращает число волн,
    переведённых в `running`."""
    started = 0
    for wave_id in _due_wave_ids(session_factory, now):
        try:
            if not _start_phase_a(session_factory, wave_id, now):
                continue
        except Exception:
            logger.exception("запуск волны %s не удался, она остаётся ждущей", wave_id)
            continue
        started += 1
        try:
            _start_phase_b(session_factory, wave_id)
        except Exception:
            logger.exception("доисполнение волны %s не удалось, список доисполнит тик", wave_id)
    return started


# ---------------------------------------------------------------------------
#  Завершение и тик (спека §6.2 шаги 0 и 5)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class TickReport:
    """Что сделал один тик: применено недоприменённых ответов, запущено волн, завершено волн."""

    reapplied: int
    started: int
    finished: int


def _running_wave_ids(session_factory: Callable[[], Session]) -> list[int]:
    with session_factory() as db:
        ids = list(
            db.execute(
                sa.select(FamilyWave.id)
                .where(FamilyWave.status == "running")
                .order_by(FamilyWave.id)
            ).scalars()
        )
        db.rollback()
        return ids


def _wave_is_held(db: Session, wave: FamilyWave, thresholds) -> bool:
    """Шаг (2) тика (спека охвата §4.1): держит ли что-то волну - непустой список, задание её
    поколения в `pending` / `running` или её недоприменённый ответ. `privacy_hold` и `error` не
    держат. Отдельная функция: между сигналом и этой проверкой последний ответ контроля может
    закоммититься (сцена 26), и тест вставляет барьер именно сюда."""
    from services.family_change import unapplied_suggestion_ids  # цикл импорта через work_families

    return bool(
        wave.deferred_context_ids
        or db.execute(
            sa.select(SemanticJob.id)
            .where(
                SemanticJob.wave_id == wave.id,
                SemanticJob.retry_generation == SemanticJob.wave_generation,
                SemanticJob.status.in_(
                    (SemanticJobStatus.pending.value, SemanticJobStatus.running.value)
                ),
            )
            .limit(1)
        ).first()
        is not None
        or unapplied_suggestion_ids(db, thresholds, wave_id=wave.id)
    )


def _expand_on_signal(db: Session, wave: FamilyWave, settings: Settings) -> bool:
    """Суженная волна с сигналом контроля расширяется и доисполняет остаток (спека охвата §4.1-§4.2);
    повторно и у `full` / `expanded` сигнал не проверяется. Возвращает `True`, если расширилась."""
    if wave.scope != "narrow":
        return False
    suggestion_id = expansion_signal(
        db, wave, confidence=Decimal(str(settings.SEMANTIC_WAVE_EXPAND_CONFIDENCE))
    )
    if suggestion_id is None:
        return False
    expand_wave(
        db, wave, reason="control", suggestion_id=suggestion_id, source_wave_id=None,
        settings=settings,
    )
    launch_deferred(db, wave, source="wave")
    return True


def _finish_one(
    session_factory: Callable[[], Session], wave_id: int, thresholds,
    settings: Settings = app_settings,
) -> bool:
    """Одна волна `running` в своей транзакции: доисполняет непустой `deferred_context_ids`
    (`launch_deferred`), затем (спека охвата §4.1): (1) сигнал контроля - есть, суженная волна
    расширяется и доисполняется; (2) «держит ли что-то волну»; (3) если не держит - сигнал ещё раз
    (последний ответ контроля мог закоммититься между (1) и (2)), и только без него - `done`.
    `privacy_hold` и `error` не держат. Замок строки - `FOR NO KEY UPDATE SKIP LOCKED`: вставка
    попытки волны берёт `KEY SHARE`, и с `FOR UPDATE` захват задания и завершение ждали бы друг
    друга."""
    with session_factory() as db:
        wave = db.execute(
            sa.select(FamilyWave)
            .where(FamilyWave.id == wave_id, FamilyWave.status == "running")
            .with_for_update(key_share=True, skip_locked=True)
        ).scalar_one_or_none()
        if wave is None:
            db.rollback()
            return False
        changed = bool(wave.deferred_context_ids)
        if wave.deferred_context_ids:
            launch_deferred(db, wave, source="wave")
        if wave.status != "done":
            changed = _expand_on_signal(db, wave, settings) or changed  # шаг (1)
            if _wave_is_held(db, wave, thresholds):  # шаг (2)
                db.commit()
                if changed:
                    status_cache.invalidate()
                return False
            if _expand_on_signal(db, wave, settings):  # шаг (3)
                db.commit()
                status_cache.invalidate()
                return False
            wave.status = "done"
            wave.finished_at = sa.func.now()
        db.commit()
    status_cache.invalidate()
    return True


def finish_waves(session_factory: Callable[[], Session], *, settings: Settings) -> int:
    """Завершает волны `running` по §6.2 шагу 5; сбой одной логируется и не мешает следующим.
    Возвращает число волн, получивших `done`."""
    from services.family_change import thresholds_from  # цикл импорта через work_families

    thresholds = thresholds_from(settings)
    finished = 0
    for wave_id in _running_wave_ids(session_factory):
        try:
            if _finish_one(session_factory, wave_id, thresholds, settings):
                finished += 1
        except Exception:
            logger.exception("завершение волны %s не удалось", wave_id)
    return finished


def tick_waves(
    session_factory: Callable[[], Session], *, settings: Settings, now: datetime
) -> TickReport:
    """Один тик волн (§6.2): шаг 0 - повтор недоприменённых ответов, опубликованных раньше
    `now - SEMANTIC_WAVE_TICK_S` (отсечка: применение недавнего ответа ещё может идти); запуск
    ждущих волн; завершение идущих. Каждая часть в своём `try`: сбой части логируется и не мешает
    следующей."""
    from services.semantic_worker import reapply_unapplied  # цикл импорта через work_families

    reapplied = started = finished = 0
    try:
        reapplied = reapply_unapplied(
            session_factory,
            settings=settings,
            published_before=now - timedelta(seconds=settings.SEMANTIC_WAVE_TICK_S),
        )
    except Exception:
        logger.exception("тик волн: повтор недоприменённых ответов не удался")
    try:
        started = start_due_waves(session_factory, settings=settings, now=now)
    except Exception:
        logger.exception("тик волн: запуск волн не удался")
    try:
        finished = finish_waves(session_factory, settings=settings)
    except Exception:
        logger.exception("тик волн: завершение волн не удалось")
    return TickReport(reapplied=reapplied, started=started, finished=finished)


# ---------------------------------------------------------------------------
#  Состояние, сводка, «Начать сейчас» (спека §6.4, §6.5)
# ---------------------------------------------------------------------------

CODE_WAVE_NOT_FOUND = "wave_not_found"
CODE_WAVE_NOT_WAITING = "wave_not_waiting"
CODE_WAVE_ROLLBACK_BUSY = "wave_rollback_busy"
CODE_PREVIEW_CHANGED = "preview_changed"

#: Волны старше этого срока (по завершению) в статусе не показываются (§6.4).
WAVE_VISIBLE_DAYS = 7

FAMILY_KINDS = ("family_assigned", "family_changed")


class WaveCounts(TypedDict):
    requests: int
    cost_usd: str
    checked: int
    pinned: int
    assigned: int
    changed: int
    pending: int
    queued: int
    queued_no_family: int
    queued_objection: int
    doubt: int
    yielded: int
    unfit: int
    confirmed: int
    unapplied: int
    stale: int
    asked: int
    attached: int
    skipped_answered: int
    skipped_error: int
    skipped_declined: int
    sending: int
    budget_wait: int
    held: int


class WaveComposition(TypedDict):
    touched: int
    search: int
    control: int
    full: int
    expanded: int
    kept: int


class WaveExpansion(TypedDict):
    reason: Literal["control", "inherited"]
    at: str
    family_id: int | None
    family_title: str | None
    source_wave_id: int | None


class WaveInfo(TypedDict):
    wave_id: int
    unit_id: int | None
    unit_code: str | None
    kind: Literal["auto", "revision"]
    state: Literal["waiting", "running", "budget", "done"]
    last_edit_at: str
    due_at: str
    started_at: str | None
    finished_at: str | None
    planned: int | None
    answered: int
    counts: WaveCounts
    scope: Literal["narrow", "full", "expanded"] | None
    scope_reason: Literal["revision", "share", "unit_change", "forced", "policy1"] | None
    composition: WaveComposition | None
    expansion: WaveExpansion | None
    released: int


class WaveEdit(TypedDict):
    event_id: int
    event_type: str
    family_id: int | None
    family_title: str | None
    created_at: str


class WaveRollbackState(TypedDict):
    allowed: bool
    reason: Literal["not_done", "running", "held", "unapplied"] | None
    count: int


class WaveSummary(WaveInfo):
    edits: list[WaveEdit]
    rollback: WaveRollbackState
    undoable: int


def _error(status_code: int, code: str, detail: str, **context) -> DomainError:
    return DomainError(status_code, detail, code=code, context=context)


def _wave_missing(wave_id: int) -> DomainError:
    return _error(404, CODE_WAVE_NOT_FOUND, f"волна {wave_id} не найдена")


def _iso(value: datetime | None) -> str | None:
    return None if value is None else value.isoformat()


def _record_wave(column=CatalogAutoAction.payload):
    """`payload.wave_id` записи журнала как число (JSON `null` и отсутствие дают SQL `NULL`)."""
    return column["wave_id"].astext.cast(sa.BigInteger)


def _blank_counts(wave: FamilyWave) -> WaveCounts:
    return WaveCounts(
        requests=0, cost_usd="0", checked=0, pinned=wave.pinned_count or 0,
        assigned=0, changed=0, pending=0, queued=0, queued_no_family=0, queued_objection=0,
        doubt=0, yielded=0, unfit=0, confirmed=0, unapplied=0, stale=0,
        asked=wave.asked_count or 0, attached=wave.attached_count or 0,
        skipped_answered=wave.skipped_answered or 0, skipped_error=wave.skipped_error or 0,
        skipped_declined=wave.skipped_declined or 0, sending=0, budget_wait=0, held=0,
    )


def wave_counts(
    db: Session, waves: Sequence[FamilyWave], *, now: datetime
) -> dict[int, WaveCounts]:
    """Разбивка сводки (§6.5; план 2, «Разбивка сводки») по волнам одним набором запросов.

    Расход и ответы - по попыткам с `wave_id` волны; текущая работа (`budget_wait`, `held`) - по
    заданиям волны её поколения (`pending` - `budget_wait` при блокировке захвата
    на `now`, иначе `sending`); исходы плана - столбцы самой волны. Каждый ответ волны
    (предложение, чья попытка несёт `wave_id`) считается один раз: решённый правилом с записью
    журнала - по записи (отменённая не считается), без записи (`auto_accepted`) - `confirmed`,
    решённый человеком - только в `checked`, опубликованный без решения - `unapplied` по
    единому предикату правила, иначе `stale` (состояние не `current`) или по `disposition`."""
    ids = [wave.id for wave in waves]
    result = {wave.id: _blank_counts(wave) for wave in waves}
    if not ids:
        return result
    attempts = db.execute(
        sa.select(
            SemanticJobAttempt.wave_id,
            sa.func.count(),
            sa.func.coalesce(sa.func.sum(SemanticJobAttempt.cost_usd), 0),
            sa.func.count().filter(SemanticJobAttempt.outcome == "ok"),
        )
        .where(SemanticJobAttempt.wave_id.in_(ids))
        .group_by(SemanticJobAttempt.wave_id)
    ).all()
    for wave_id, requests, cost, checked in attempts:
        result[wave_id]["requests"] = requests
        result[wave_id]["cost_usd"] = format(Decimal(cost), "f")
        result[wave_id]["checked"] = checked
    jobs = db.execute(
        sa.select(SemanticJob.wave_id, SemanticJob.status, sa.func.count())
        .where(
            SemanticJob.wave_id.in_(ids),
            SemanticJob.retry_generation == SemanticJob.wave_generation,
            SemanticJob.status.in_(
                (SemanticJobStatus.pending.value, SemanticJobStatus.privacy_hold.value)
            ),
        )
        .group_by(SemanticJob.wave_id, SemanticJob.status)
    ).all()
    # Пауза по факту - для любой волны с `pending` заданиями, а не только `running` (волна
    # `done` может получить задание обратно из `privacy_hold`); запрос паузы - один и только
    # если есть что делить.
    has_pending = any(status == SemanticJobStatus.pending.value for _w, status, _c in jobs)
    blocked = _budget_blocks(db, now) if has_pending else False
    for wave_id, status, count in jobs:
        pending_key = "budget_wait" if blocked else "sending"
        key = pending_key if status == SemanticJobStatus.pending.value else "held"
        result[wave_id][key] = count
    _count_answers(db, ids, result)
    return result


def _count_answers(db: Session, wave_ids: list[int], result: dict[int, WaveCounts]) -> None:
    from crud.semantic_queue import _verdicts  # цикл импорта: статус очереди зовёт сводку волн
    from services.family_change import UnitHashes, thresholds_from, unapplied_by_wave

    rows = db.execute(
        sa.select(
            FamilySuggestion.id,
            FamilySuggestion.context_id,
            FamilySuggestion.family_id,
            FamilySuggestion.confidence,
            FamilySuggestion.request_hash,
            FamilySuggestion.candidates_hash,
            FamilySuggestion.is_published,
            FamilySuggestion.decision,
            SemanticJob.input_hash.label("job_input_hash"),
            SemanticJob.prompt_version.label("job_prompt_version"),
            SemanticJobAttempt.wave_id,
        )
        .join(SemanticJobAttempt, SemanticJobAttempt.id == FamilySuggestion.attempt_id)
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .where(SemanticJobAttempt.wave_id.in_(wave_ids))
    ).all()
    if not rows:
        return
    records = {
        record.payload.get("suggestion_id"): record
        for record in db.execute(
            sa.select(CatalogAutoAction.kind, CatalogAutoAction.payload, CatalogAutoAction.undone_at)
            .where(CatalogAutoAction.kind.in_(FAMILY_KINDS), _record_wave().in_(wave_ids))
            .order_by(CatalogAutoAction.id)
        )
    }
    open_rows = [row for row in rows if row.is_published and row.decision is None]
    verdicts = {}
    unapplied: dict[int, set[int]] = {}
    if open_rows:
        materials = load_request_material(db, {row.context_id for row in open_rows})
        verdicts = _verdicts(db, open_rows, materials, UnitHashes(db, settings=app_settings))
        thresholds = thresholds_from(app_settings)
        wanted = sorted({row.wave_id for row in open_rows if row.family_id is not None})
        unapplied = {
            wave_id: set(ids)
            for wave_id, ids in unapplied_by_wave(db, thresholds, wave_ids=wanted).items()
        }
    rule_decisions = ("auto_accepted", "auto_pending")
    for row in rows:
        counts = result[row.wave_id]
        if row.decision in rule_decisions:
            record = records.get(row.id)
            if record is None:
                if row.decision == "auto_accepted":
                    counts["confirmed"] += 1
            elif record.undone_at is None:
                if record.kind == "family_assigned":
                    counts["assigned"] += 1
                elif record.payload.get("via_pending") and row.decision == "auto_pending":
                    counts["pending"] += 1
                else:
                    counts["changed"] += 1
            continue
        if row.decision is not None or not row.is_published:
            continue  # решён человеком или снят: только в `checked`
        verdict = verdicts[row.id]
        if row.id in unapplied.get(row.wave_id, ()):
            counts["unapplied"] += 1
        elif verdict.state != "current":
            counts["stale"] += 1
        elif verdict.disposition == "no_family":
            counts["queued"] += 1
            counts["queued_no_family"] += 1
        elif verdict.disposition == "objection":
            counts["queued"] += 1
            counts["queued_objection"] += 1
        elif verdict.disposition == "confirm":
            counts["confirmed"] += 1
        elif verdict.disposition in ("doubt", "yielded", "unfit"):
            counts[verdict.disposition] += 1
        # `auto` вне предиката правила (архивный контекст и т. п.) ни в одну строку не входит


def _budget_blocks(db: Session, now: datetime) -> bool:
    """Захват не берёт задания: действующая пауза по времени или исчерпанный суточный бюджет."""
    from services.semantic_cost import spent_last_24h

    state = db.get(SemanticWorkerState, 1)
    if state is not None and state.budget_paused_until is not None and state.budget_paused_until > now:
        return True
    return spent_last_24h(db, now=now) >= app_settings.SEMANTIC_DAILY_BUDGET_USD


def kept_marks(db: Session, current_hashes: Mapping[int, str]) -> set[int]:
    """Контексты с действующей отметкой «оставлена волной» (спека охвата §2.2): последняя строка
    контекста в `family_wave_members` по порядку начала волны `(started_at DESC, id DESC)` (не по
    `wave_id`: ревизия с большим `id` может стартовать раньше ждущей волны) имеет роль `kept` и её
    `request_hash` равен нынешнему отпечатку строки (`current_hashes`: контекст -> отпечаток). Одно
    чтение на весь набор (`DISTINCT ON`); число запросов от числа контекстов не зависит."""
    if not current_hashes:
        return set()
    rows = db.execute(
        sa.select(
            FamilyWaveMember.context_id, FamilyWaveMember.role, FamilyWaveMember.request_hash
        )
        .join(FamilyWave, FamilyWave.id == FamilyWaveMember.wave_id)
        .where(
            FamilyWaveMember.context_id.in_(list(current_hashes)),
            FamilyWave.started_at.is_not(None),
        )
        .distinct(FamilyWaveMember.context_id)
        .order_by(
            FamilyWaveMember.context_id, FamilyWave.started_at.desc(), FamilyWave.id.desc()
        )
    )
    return {
        context_id
        for context_id, role, request_hash in rows
        if role == "kept" and request_hash == current_hashes[context_id]
    }


def _unit_codes(db: Session, waves: Sequence[FamilyWave]) -> dict[int, str]:
    unit_ids = {wave.unit_id for wave in waves if wave.unit_id is not None}
    if not unit_ids:
        return {}
    return dict(
        db.execute(
            sa.select(UnitOfMeasure.id, UnitOfMeasure.code).where(UnitOfMeasure.id.in_(unit_ids))
        ).all()
    )


def _compositions(db: Session, wave_ids: Sequence[int]) -> dict[int, WaveComposition]:
    """Состав волн по ролям строк - один сгруппированный запрос на все показанные волны (§7.1)."""
    result = {
        wave_id: WaveComposition(touched=0, search=0, control=0, full=0, expanded=0, kept=0)
        for wave_id in wave_ids
    }
    if not result:
        return result
    for wave_id, role, count in db.execute(
        sa.select(FamilyWaveMember.wave_id, FamilyWaveMember.role, sa.func.count())
        .where(FamilyWaveMember.wave_id.in_(list(result)))
        .group_by(FamilyWaveMember.wave_id, FamilyWaveMember.role)
    ):
        result[wave_id][role] = count
    return result


def _expansions(db: Session, waves: Sequence[FamilyWave]) -> dict[int, WaveExpansion]:
    """Расширение расширенных волн (§7.1): семья - `answered_family_id` подсказки-сигнала
    (неизменяемый ответ модели; слитая семья читается по `id` как архивная), у `inherited` её нет.
    Подсказка и название семьи - одним запросом на все волны."""
    expanded = [wave for wave in waves if wave.scope == "expanded"]
    if not expanded:
        return {}
    signal_ids = [w.expansion_suggestion_id for w in expanded if w.expansion_suggestion_id]
    families: dict[int, tuple[int | None, str | None]] = {}
    if signal_ids:
        families = {
            suggestion_id: (family_id, title)
            for suggestion_id, family_id, title in db.execute(
                sa.select(
                    FamilySuggestion.id, FamilySuggestion.answered_family_id, WorkFamily.title
                )
                .outerjoin(WorkFamily, WorkFamily.id == FamilySuggestion.answered_family_id)
                .where(FamilySuggestion.id.in_(signal_ids))
            )
        }
    result: dict[int, WaveExpansion] = {}
    for wave in expanded:
        family_id, title = families.get(wave.expansion_suggestion_id, (None, None))
        result[wave.id] = WaveExpansion(
            reason=wave.expansion_reason,
            at=wave.expanded_at.isoformat(),
            family_id=family_id,
            family_title=title,
            source_wave_id=wave.expansion_source_wave_id,
        )
    return result


def _infos(
    db: Session, waves: Sequence[FamilyWave], *, now: datetime
) -> list[WaveInfo]:
    counts = wave_counts(db, waves, now=now)
    codes = _unit_codes(db, waves)
    compositions = _compositions(db, [wave.id for wave in waves if wave.scope is not None])
    expansions = _expansions(db, waves)
    infos: list[WaveInfo] = []
    for wave in waves:
        state = wave.status
        if state == "running" and counts[wave.id]["budget_wait"] > 0:
            state = "budget"
        infos.append(
            WaveInfo(
                wave_id=wave.id,
                unit_id=wave.unit_id,
                unit_code=codes.get(wave.unit_id) if wave.unit_id is not None else None,
                kind=wave.kind,
                state=state,
                last_edit_at=wave.last_edit_at.isoformat(),
                due_at=wave.due_at.isoformat(),
                started_at=_iso(wave.started_at),
                finished_at=_iso(wave.finished_at),
                planned=wave.planned_count,
                answered=counts[wave.id]["checked"],
                counts=counts[wave.id],
                scope=wave.scope,
                scope_reason=wave.scope_reason,
                composition=compositions.get(wave.id),
                expansion=expansions.get(wave.id),
                released=wave.released_count or 0,
            )
        )
    return infos


def wave_infos(db: Session, *, now: datetime) -> list[WaveInfo]:
    """Волны для шапки (§6.4, охвата §7.2): по каждой единице (и по контекстам без единицы) все
    незавершённые (`waiting`, `running`, в том числе `budget`); последняя `done` - только если
    незавершённых у единицы нет и она завершилась за последние `WAVE_VISIBLE_DAYS` дней. Отбор -
    в SQL (две выборки: открытые и `DISTINCT ON` по ключу единицы), вся история в память не
    читается. Отменённые не показываются. Порядок: по единице, внутри - идущая раньше ждущей.
    `budget` - `running` при действующей паузе по времени или исчерпанном суточном бюджете и
    заданиях волны в `pending`."""
    unit_key = sa.func.coalesce(FamilyWave.unit_id, sa.literal_column("-1"))
    open_status = ("waiting", "running")
    open_waves = list(
        db.execute(sa.select(FamilyWave).where(FamilyWave.status.in_(open_status))).scalars()
    )
    cutoff = now - timedelta(days=WAVE_VISIBLE_DAYS)
    other = aliased(FamilyWave)  # без автокорреляции с внешней выборкой
    open_units = sa.select(sa.func.coalesce(other.unit_id, sa.literal_column("-1"))).where(
        other.status.in_(open_status)
    )
    last_done = db.execute(
        sa.select(FamilyWave)
        .where(
            FamilyWave.status == "done",
            FamilyWave.finished_at >= cutoff,
            unit_key.not_in(open_units),
        )
        .distinct(unit_key)
        .order_by(unit_key, FamilyWave.id.desc())
    ).scalars().all()
    shown = sorted(
        [*open_waves, *last_done],
        key=lambda w: (-1 if w.unit_id is None else w.unit_id, w.status != "running", w.id),
    )
    return _infos(db, shown, now=now)


def _lock_wave(db: Session, wave_id: int) -> FamilyWave:
    """Строка волны под `FOR NO KEY UPDATE`: вставка попытки со ссылкой на волну берёт на ней
    `KEY SHARE`, и `FOR UPDATE` дал бы цикл с захватом задания."""
    wave = db.execute(
        sa.select(FamilyWave)
        .where(FamilyWave.id == wave_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if wave is None:
        raise _wave_missing(wave_id)
    return wave


def _read_wave(db: Session, wave_id: int) -> FamilyWave:
    wave = db.get(FamilyWave, wave_id)
    if wave is None:
        raise _wave_missing(wave_id)
    return wave


def _edits(db: Session, wave: FamilyWave) -> list[WaveEdit]:
    ids = list(wave.edit_event_ids or [])
    if not ids:
        return []
    found = {
        row.id: row
        for row in db.execute(
            sa.select(
                SemanticEvent.id, SemanticEvent.event_type, SemanticEvent.family_id,
                SemanticEvent.created_at, WorkFamily.title,
            )
            .outerjoin(WorkFamily, WorkFamily.id == SemanticEvent.family_id)
            .where(SemanticEvent.id.in_(ids))
        )
    }
    return [
        WaveEdit(
            event_id=event_id, event_type=found[event_id].event_type,
            family_id=found[event_id].family_id, family_title=found[event_id].title,
            created_at=found[event_id].created_at.isoformat(),
        )
        for event_id in ids
        if event_id in found
    ]


def _rollback_state(db: Session, wave: FamilyWave) -> WaveRollbackState:
    """Допустимость отката (§6.7): волна `done`, у неё нет заданий её поколения в `pending` /
    `running` (причина `running`) и `privacy_hold` (`held`), нет недоприменённых ответов
    (`unapplied`, тот же предикат, что у шага 0 тика)."""
    from services.family_change import thresholds_from, unapplied_suggestion_ids

    if wave.status != "done":
        return WaveRollbackState(allowed=False, reason="not_done", count=0)
    by_status = dict(
        db.execute(
            sa.select(SemanticJob.status, sa.func.count())
            .where(
                SemanticJob.wave_id == wave.id,
                SemanticJob.retry_generation == SemanticJob.wave_generation,
            )
            .group_by(SemanticJob.status)
        ).all()
    )
    running = by_status.get(SemanticJobStatus.pending.value, 0) + by_status.get(
        SemanticJobStatus.running.value, 0
    )
    if running:
        return WaveRollbackState(allowed=False, reason="running", count=running)
    held = by_status.get(SemanticJobStatus.privacy_hold.value, 0)
    if held:
        return WaveRollbackState(allowed=False, reason="held", count=held)
    unapplied = len(unapplied_suggestion_ids(db, thresholds_from(app_settings), wave_id=wave.id))
    if unapplied:
        return WaveRollbackState(allowed=False, reason="unapplied", count=unapplied)
    return WaveRollbackState(allowed=True, reason=None, count=0)


def wave_summary(db: Session, wave_id: int) -> WaveSummary:
    """Сводка волны без кэша (§6.5): состояние, разбивка, повод (события правок), допустимость
    отката и число записей, которые откат отменил бы сейчас. Чтение, ничего не пишет."""
    wave = _read_wave(db, wave_id)
    [info] = _infos(db, [wave], now=datetime.now(UTC))
    outcomes = _rollback_outcomes(db, _rollback_rows(db, wave.id))
    return WaveSummary(
        **info,
        edits=_edits(db, wave),
        rollback=_rollback_state(db, wave),
        undoable=sum(1 for outcome in outcomes.values() if outcome == "undo"),
    )


def start_wave_now(db: Session, wave_id: int, *, actor_id: int) -> FamilyWave:
    """«Начать сейчас» (§6.4): ждущая волна получает `due_at = now()`, следующий тик её запускает.
    Волна не `waiting` - 409 `wave_not_waiting`. Строка под `FOR NO KEY UPDATE`: тик, держащий
    её (`SKIP LOCKED`), либо запустит волну раньше, либо пропустит её до следующего тика.
    Коммитит вызывающий; кэш статуса сбрасывает прослойка запросов на изменение после ответа.
    `actor_id` - кто нажал (для журнала запросов вызывающего), в волне не хранится."""
    wave = _lock_wave(db, wave_id)
    if wave.status != "waiting":
        raise _error(
            409, CODE_WAVE_NOT_WAITING, f"волна {wave_id} уже запущена или завершена",
            status=wave.status,
        )
    wave.due_at = sa.func.now()
    db.flush()
    db.refresh(wave)
    return wave


# ---------------------------------------------------------------------------
#  Откат волны (спека §6.7)
# ---------------------------------------------------------------------------

_LOCK_KEYS = {
    "human": "locked_human", "later_ai": "locked_later_ai", "state_changed": "locked_state_changed",
}


def _rollback_rows(db: Session, wave_id: int, *, lock: bool = False) -> list[CatalogAutoAction]:
    """Неотменённые записи `family_assigned` / `family_changed` с `payload.wave_id` волны по
    возрастанию `id`. С `lock` - `FOR NO KEY UPDATE`: порядок «запись, затем контекст» общий с
    отменой одной записи, а проверка внешнего ключа деления (`KEY SHARE`) с ним совместима."""
    query = (
        sa.select(CatalogAutoAction)
        .where(
            CatalogAutoAction.kind.in_(FAMILY_KINDS),
            CatalogAutoAction.undone_at.is_(None),
            _record_wave() == wave_id,
        )
        .order_by(CatalogAutoAction.id)
    )
    if lock:
        query = query.with_for_update(key_share=True).execution_options(populate_existing=True)
    return list(db.execute(query).scalars())


def _rollback_outcomes(db: Session, rows: Sequence[CatalogAutoAction]) -> dict[int, str]:
    """Исход каждой записи: `undo` либо причина запертости (`family_action_locks`)."""
    from crud.ai_journal import family_action_locks

    locks = family_action_locks(db, rows)
    return {row.id: locks.get(row.id, "undo") for row in rows}


def _preview_of(outcomes: Mapping[int, str]) -> dict:
    counts = {"undone": 0, "locked_human": 0, "locked_later_ai": 0, "locked_state_changed": 0}
    for outcome in outcomes.values():
        counts["undone" if outcome == "undo" else _LOCK_KEYS[outcome]] += 1
    canonical = json.dumps(sorted([action_id, outcome] for action_id, outcome in outcomes.items()))
    return {**counts, "preview_hash": hashlib.sha256(canonical.encode()).hexdigest()}


def _require_rollback_allowed(db: Session, wave: FamilyWave) -> None:
    state = _rollback_state(db, wave)
    if not state["allowed"]:
        raise _error(
            409, CODE_WAVE_ROLLBACK_BUSY, "волну пока нельзя откатить",
            reason=state["reason"], count=state["count"],
        )


def rollback_preview(db: Session, wave_id: int) -> dict:
    """Предпросмотр отката: `{undone, locked_human, locked_later_ai, locked_state_changed,
    preview_hash}`. Хэш - sha256 канонического JSON отсортированных `(action_id, исход)`: одинаковые
    числа не подтвердят другой набор. Волна занята - 409 `wave_rollback_busy` с `{reason, count}`.
    Блокировок не берёт."""
    wave = _read_wave(db, wave_id)
    _require_rollback_allowed(db, wave)
    return _preview_of(_rollback_outcomes(db, _rollback_rows(db, wave_id)))


def rollback_wave(db: Session, wave_id: int, *, preview_hash: str, actor_id: int) -> dict:
    """Откат волны в одной транзакции (§6.7). Порядок замков: волна (`FOR NO KEY UPDATE`), записи
    волны по возрастанию `id` (`FOR NO KEY UPDATE`), контексты записей одним `acquire_family_locks`,
    затем задания волны по возрастанию `id` (`FOR NO KEY UPDATE`: выпуск из `privacy_hold`,
    «Повторить», «Вернуть в разбор» и захват берут ту же строку `FOR UPDATE`). Под замками
    допустимость и набор пересчитываются; не совпал хэш - 409 `preview_changed`. Незапертые записи
    отменяются в порядке убывания `id` (как одиночная отмена: закрепление или запрет), запертые -
    не трогаются и считаются по причинам. Коммитит вызывающий; кэш статуса сбрасывает прослойка
    запросов на изменение после ответа.

    От ответа нового поколения защищает правило поколения (§2.4), а не замок заданий: всякий
    переход задания `done` / `error` в `pending` идёт новым поколением и волне не принадлежит."""
    from crud.ai_journal import _undo_family, stamp_undone
    from services.family_change import FamilyLockMismatch, acquire_family_locks

    wave = _lock_wave(db, wave_id)
    rows = _rollback_rows(db, wave_id, lock=True)
    context_ids = sorted({row.context_id for row in rows if row.context_id is not None})
    if context_ids:
        unstable = acquire_family_locks(
            db, [(context_id, None) for context_id in context_ids], release_on_failure=True
        )
        if unstable:
            raise FamilyLockMismatch(sorted(unstable))
    db.execute(
        sa.select(SemanticJob.id)
        .where(SemanticJob.wave_id == wave_id)
        .order_by(SemanticJob.id)
        .with_for_update(key_share=True)
    ).all()
    _require_rollback_allowed(db, wave)
    outcomes = _rollback_outcomes(db, rows)
    if _preview_of(outcomes)["preview_hash"] != preview_hash:
        raise _error(
            409, CODE_PREVIEW_CHANGED, "набор записей волны изменился после предпросмотра"
        )
    result = {"undone": 0, "locked_human": 0, "locked_later_ai": 0, "locked_state_changed": 0}
    for row in sorted(rows, key=lambda r: r.id, reverse=True):
        reason = outcomes[row.id]
        if reason == "undo":
            try:
                with db.begin_nested():
                    decision = _undo_family(db, row, actor_id)
            except DomainError as exc:
                # Запись волны, отменённая раньше в этом же откате, могла запереть эту (цепочка
                # внутри одной волны): считается по причине, а не роняет откат.
                if exc.code != "journal_undo_locked":
                    raise
                reason = exc.context["locked_by"]
            else:
                stamp_undone(row, actor_id, decision)
                result["undone"] += 1
                continue
        result[_LOCK_KEYS[reason]] += 1
    db.flush()
    return result
