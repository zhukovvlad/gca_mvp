"""Волны пересмотра семей: отметка единицы и запуск (спека `2026-12-04-reask-only-touched-design.md`
§6.1-§6.3; план 2, задачи 1 и 2). Тик, сводка и откат волны строят на ней следующие задачи."""
from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import INTERVAL
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from config import Settings
from models import (
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    FamilySuggestion,
    FamilyWave,
    SemanticCancelReason,
    SemanticJob,
    SemanticJobAttempt,
    SemanticJobKind,
    SemanticJobStatus,
)
from services.semantic_reconcile import NO_CAP, reconcile_semantic_jobs
from services.semantic_request import ContextRequestMaterial, is_applicable, load_request_material

logger = logging.getLogger(__name__)

#: Версия правил §4 спеки на момент запуска волны.
WAVE_POLICY_VERSION = 1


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
    """Контексты, которые волна спросит. `pinned_ids` — закреплённые задетые из них."""

    context_ids: tuple[int, ...]
    pinned_ids: frozenset[int]


@dataclass(frozen=True)
class LaunchOutcome:
    """Исходы одного запуска (или доисполнения) по таблице §6.2, шаг 3."""

    asked: int = 0
    attached: int = 0
    pinned: int = 0
    skipped_answered: int = 0
    skipped_error: int = 0
    skipped_declined: int = 0


def _same_record(candidate, snapshot: Mapping) -> bool:
    return (
        candidate.title == snapshot.get("title")
        and candidate.unit_code == snapshot.get("unit_code")
        and candidate.definition == snapshot.get("definition")
    )


def pinned_touched(
    material: ContextRequestMaterial, last: FamilySuggestion | None, current_family_id: int
) -> bool:
    """Задет ли закреплённый контекст (§6.3) — по снимку кандидатов последнего ответа, а не по
    времени. Идентификаторы — из неизменяемых столбцов `context_family_id` и
    `answered_family_id`, а не из `family_id`, который слияние переписывает."""
    if last is None:
        return True
    current = {candidate.id: candidate for candidate in material.candidates}
    snapshot = {entry["id"]: entry for entry in (last.candidates_snapshot or [])}

    def seen_unchanged(family_id: int) -> bool:
        return (
            family_id in current
            and family_id in snapshot
            and _same_record(current[family_id], snapshot[family_id])
        )

    if last.context_family_id is None or last.context_family_id != current_family_id:
        return True
    if not seen_unchanged(last.context_family_id):
        return True
    if last.answered_family_id is None:
        # «Нужна новая семья»: задет, если в списке появилась семья, которой модель не видела.
        return any(family_id not in snapshot for family_id in current)
    return not seen_unchanged(last.answered_family_id)


def _last_answers(db: Session, context_ids: list[int]) -> dict[int, FamilySuggestion]:
    """Последний ответ контекста — предложение с наибольшим `id`, чьё задание не `cancelled`
    (отклонённое тоже считается)."""
    if not context_ids:
        return {}
    rows = db.execute(
        sa.select(FamilySuggestion)
        .join(SemanticJob, SemanticJob.id == FamilySuggestion.job_id)
        .where(
            FamilySuggestion.context_id.in_(context_ids),
            SemanticJob.status != SemanticJobStatus.cancelled.value,
        )
        .distinct(FamilySuggestion.context_id)
        .order_by(FamilySuggestion.context_id, FamilySuggestion.id.desc())
    ).scalars()
    return {row.context_id: row for row in rows}


def plan_wave(db: Session, wave: FamilyWave) -> WavePlan:
    """Применимые неархивные контексты единицы волны, прошедшие охват: без семьи и незакреплённые
    — всегда, закреплённые — только задетые. `kind = revision` берёт все применимые."""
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
    if not rows:
        return WavePlan((), frozenset())
    material = load_request_material(db, [row.id for row in rows])
    applicable = [row for row in rows if row.id in material and is_applicable(material[row.id])]
    if wave.kind == "revision":
        return WavePlan(tuple(row.id for row in applicable), frozenset())
    maybe_pinned = [
        row.id for row in applicable if row.pinned and material[row.id].work_family_id is not None
    ]
    answers = _last_answers(db, maybe_pinned)
    pinned_ids: set[int] = set()
    chosen: list[int] = []
    for row in applicable:
        family_id = material[row.id].work_family_id
        if family_id is None or not row.pinned:
            chosen.append(row.id)
        elif pinned_touched(material[row.id], answers.get(row.id), family_id):
            chosen.append(row.id)
            pinned_ids.add(row.id)
    return WavePlan(tuple(chosen), frozenset(pinned_ids))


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
    db.flush()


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


def launch_deferred(db: Session, wave: FamilyWave, *, source: str = "wave") -> LaunchOutcome:
    """Доисполняет `deferred_context_ids` волны (волна `running` под `FOR NO KEY UPDATE` у вызывающего):
    сверка только подсказок с замком живых заданий текущего отпечатка, исход по заданию,
    взятому под замок (§6.2, шаг 3). Найденное задание — `attached`, созданное или оживлённое —
    `asked`, `done`/`error`/`declined` — пропуски; неприменимый или архивный контекст уходит из
    списка без исхода, занятый другой транзакцией остаётся. Исходы прибавляются к сохранённым;
    при `planned = 0` и пустом списке волна — `done`."""
    pending = sorted(set(wave.deferred_context_ids))
    outcome = LaunchOutcome(pinned=wave.pinned_count or 0)
    if pending:
        report = reconcile_semantic_jobs(
            db, pending, cap=NO_CAP, source=source,
            kinds=frozenset({SemanticJobKind.family_suggestion}),
            lock_current_suggestions=True,
        )
        outcome, remaining = _classify(db, wave, pending, report)
        wave.deferred_context_ids = remaining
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
    asked: list[SemanticJob] = []
    attached: list[SemanticJob] = []
    answered = errors = declined = 0
    remaining: list[int] = []
    for context_id in context_ids:
        if context_id not in hashes:
            continue  # неприменим, архивен или исчез: исхода нет
        job = current.get(context_id)
        if job is None:
            remaining.append(context_id)  # вставку пропустила `_free_parents`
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


def _finish_one(session_factory: Callable[[], Session], wave_id: int, thresholds) -> bool:
    """Одна волна `running` в своей транзакции: доисполняет непустой `deferred_context_ids`
    (`launch_deferred`), затем `done`, если список пуст, у волны нет заданий её поколения в
    `pending` / `running` и нет её недоприменённых ответов. `privacy_hold` и `error` не держат.
    Замок строки - `FOR NO KEY UPDATE SKIP LOCKED`: вставка попытки волны берёт `KEY SHARE`, и с
    `FOR UPDATE` захват задания и завершение ждали бы друг друга."""
    from services.family_change import unapplied_suggestion_ids  # цикл импорта через work_families

    with session_factory() as db:
        wave = db.execute(
            sa.select(FamilyWave)
            .where(FamilyWave.id == wave_id, FamilyWave.status == "running")
            .with_for_update(key_share=True, skip_locked=True)
        ).scalar_one_or_none()
        if wave is None:
            db.rollback()
            return False
        if wave.deferred_context_ids:
            launch_deferred(db, wave, source="wave")
        if wave.status != "done":
            held = (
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
            if held:
                db.commit()
                return False
            wave.status = "done"
            wave.finished_at = sa.func.now()
        db.commit()
        return True


def finish_waves(session_factory: Callable[[], Session], *, settings: Settings) -> int:
    """Завершает волны `running` по §6.2 шагу 5; сбой одной логируется и не мешает следующим.
    Возвращает число волн, получивших `done`."""
    from services.family_change import thresholds_from  # цикл импорта через work_families

    thresholds = thresholds_from(settings)
    finished = 0
    for wave_id in _running_wave_ids(session_factory):
        try:
            if _finish_one(session_factory, wave_id, thresholds):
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
