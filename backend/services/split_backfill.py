"""Разовый разбор «делить по разделам» по единице измерения (спека разбиения по разделам §9).

Два шага, оба без вызова модели и без перезапроса значений:

1. **Части прежних делений.** Контексты единицы с подсказкой «к делению» (`SPLIT_HINTS`), которые —
   части не отменённых записей `split`: задание `auto_split` ставится корню родословной
   (`enqueue_auto_split`), а не самой части. Два корня одной единицы — два задания.
2. **Лежащие склейки.** Контексты единицы без подсказки, у которых `suspect_due` не пуст
   (спека §3.2): подсказка `'path_suspect'` и задание корню. Подсказка ставится каждому такому
   контексту, как это делает `apply_values`, — и тогда, когда корню задания не будет (предмет
   неприменим или задание этого ключа уже обработано): такие контексты печатаются отдельно
   (`SplitSectionsHint`). Контекст с действующей отметкой «сверка не подтвердила»
   (`split_suspect_dismissed`) `suspect_due` не возвращает — повторный запуск после
   неподтверждённой сверки подсказку и задание не ставит.

План строится только чтением (`prepare_auto_split`, для шага 2 — с допущением подсказки), поэтому
печать без `apply` называет те же корни, группы, правила и подсказки, что ставит `apply`. Корень,
у которого задание нынешнего ключа уже есть (ждёт, идёт, выполнено), среди корней не печатается:
`enqueue_auto_split` его не поставил бы (шаг 1 называет его в `skipped` с причиной, контексты
шага 2 — в «подсказках без задания»). Один корень — одно задание, даже если у его родословной несколько контекстов шага 2;
подсказка ставится каждому из них. Транзакцией владеет вызывающий.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import Settings
from models import (
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    ContextParameterValue,
    FamilyParameterValue,
    SemanticJob,
    SemanticJobKind,
    UnitOfMeasure,
    ValueSource,
    WorkFamily,
)
from services.auto_split import (
    SPLIT_HINTS,
    _Prepared,
    enqueue_auto_split,
    plan_rule_kinds,
    prepare_auto_split,
)
from services.semantic_reconcile import _is_revivable
from services.split_lineage import lineage_of
from services.split_suspect import suspect_due
from services.work_variants import _lock_contexts_statement

#: Вид правила в печати, когда `choose_rule` правила не нашёл.
NO_RULE = "none"

#: Почему корню склейки задание не ставится: предмет неприменим / задание этого ключа уже есть.
NOT_APPLICABLE = "not_applicable"
JOB_EXISTS = "job_exists"


class UnknownUnit(ValueError):
    """Единицы с таким кодом нет."""


@dataclass(frozen=True)
class SplitSectionsRoot:
    """Корень родословной, которому разбор ставит задание: позиция, семья, шаг и группы плана
    (заголовок группы — пустой у группы «прочее» — и вид её правила маршрутизации)."""

    root_id: int
    title: str
    family_title: str
    step: Literal["parts", "glued"]
    groups: tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class SplitSectionsHint:
    """Лежащая склейка шага 2, которой ставится подсказка, а корню задание — нет: `reason` —
    `NOT_APPLICABLE` (предмет неприменим) либо `JOB_EXISTS` (задание нынешнего ключа уже есть)."""

    context_id: int
    root_id: int
    title: str
    family_title: str
    reason: str


@dataclass(frozen=True)
class SplitSectionsSkipped:
    """Корень шага 1, которому задание не ставится: `reason` — `NOT_APPLICABLE` либо `JOB_EXISTS`."""

    root_id: int
    title: str
    family_title: str
    reason: str


@dataclass(frozen=True)
class SplitSectionsReport:
    roots: tuple[SplitSectionsRoot, ...]
    queued: int  # 0 без apply
    hint_only: tuple[SplitSectionsHint, ...] = ()
    skipped: tuple[SplitSectionsSkipped, ...] = ()


@dataclass
class _Entry:
    root: SplitSectionsRoot
    #: Контексты шага 2, которым ставится подсказка `'path_suspect'`.
    hint_contexts: list[int] = field(default_factory=list)


def _unit_id(db: Session, unit_code: str) -> int:
    unit_id = db.execute(
        sa.select(UnitOfMeasure.id).where(
            sa.func.upper(UnitOfMeasure.code) == unit_code.strip().upper()
        )
    ).scalar_one_or_none()
    if unit_id is None:
        raise UnknownUnit(unit_code)
    return unit_id


def _contexts_of_unit(db: Session, unit_id: int, *where) -> list[int]:
    """Не архивные контексты единицы (по строке каталога корзины), `id` по возрастанию."""
    return list(
        db.execute(
            sa.select(CatalogContext.id)
            .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
            .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
            .where(
                CatalogPosition.unit_id == unit_id, CatalogContext.archived_at.is_(None), *where
            )
            .order_by(CatalogContext.id)
        ).scalars()
    )


def _would_queue(db: Session, root_id: int, prepared: _Prepared) -> bool:
    """`enqueue_auto_split` задание этого ключа поставил бы: его нет вовсе либо оно отменено по
    причине, которая не считается обработанным входом."""
    existing = db.execute(
        sa.select(SemanticJob).where(
            SemanticJob.kind == SemanticJobKind.auto_split.value,
            SemanticJob.context_id == root_id,
            SemanticJob.family_id.is_(None),
            SemanticJob.schema_id.is_(None),
            SemanticJob.section_chain_id.is_(None),
            SemanticJob.request_hash == prepared.rendered.request_hash,
        )
    ).scalar_one_or_none()
    return existing is None or _is_revivable(existing)


def _labels(db: Session, context_id: int) -> tuple[str, str]:
    """Наименование позиции и название семьи контекста (пусто, если семьи нет)."""
    title, family_title = db.execute(
        sa.select(CatalogPosition.standard_job_title, WorkFamily.title)
        .select_from(CatalogContext)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .outerjoin(WorkFamily, WorkFamily.id == CatalogContext.work_family_id)
        .where(CatalogContext.id == context_id)
    ).one()
    return title, family_title or ""


def _describe(
    db: Session, root_id: int, prepared: _Prepared, step: Literal["parts", "glued"]
) -> SplitSectionsRoot:
    title, family_title = _labels(db, root_id)
    kinds = plan_rule_kinds(db, prepared)
    return SplitSectionsRoot(
        root_id=root_id,
        title=title,
        family_title=family_title,
        step=step,
        groups=tuple(
            (group.title, kind or NO_RULE)
            for group, kind in zip(prepared.plan.groups, kinds, strict=True)
        ),
    )


@dataclass
class _Plan:
    entries: list[_Entry] = field(default_factory=list)
    hint_only: list[SplitSectionsHint] = field(default_factory=list)
    #: Корни шага 1, которым задание не ставится (один раз на корень).
    skipped: list[SplitSectionsSkipped] = field(default_factory=list)


def _plan(db: Session, unit_id: int, settings: Settings) -> _Plan:
    """Корни обоих шагов в порядке постановки и склейки, которым задание не ставится; читает,
    не пишет."""
    plan = _Plan()
    #: Корень -> его запись (задание будет) либо причина, по которой задания не будет.
    decided: dict[int, _Entry | str] = {}

    def decide(root_id: int, prepared: _Prepared | None, step: Literal["parts", "glued"]):
        if prepared is None:
            decided[root_id] = NOT_APPLICABLE
        elif not _would_queue(db, root_id, prepared):
            decided[root_id] = JOB_EXISTS
        else:
            entry = _Entry(_describe(db, root_id, prepared, step))
            plan.entries.append(entry)
            decided[root_id] = entry

    # Шаг 1: части не отменённых делений, оставшиеся «к делению».
    for context_id in _contexts_of_unit(
        db, unit_id, CatalogContext.variant_split_hint.in_(SPLIT_HINTS)
    ):
        root_id = lineage_of(db, context_id).root_id
        if root_id == context_id or root_id in decided:
            continue
        decide(root_id, prepare_auto_split(db, root_id, level=None, settings=settings), "parts")
        outcome = decided[root_id]
        if isinstance(outcome, str):
            title, family_title = _labels(db, root_id)
            plan.skipped.append(SplitSectionsSkipped(root_id, title, family_title, outcome))

    # Шаг 2: составные значения «из путей», которые план подозрения считает склейкой.
    glued = sa.exists().where(
        ContextParameterValue.context_id == CatalogContext.id,
        ContextParameterValue.source == ValueSource.path.value,
        FamilyParameterValue.id == ContextParameterValue.value_id,
        FamilyParameterValue.composite_kind.is_not(None),
    )
    for context_id in _contexts_of_unit(
        db, unit_id, CatalogContext.variant_split_hint.is_(None), glued
    ):
        if not suspect_due(db, context_id):
            continue
        root_id = lineage_of(db, context_id).root_id
        if root_id not in decided:
            decide(
                root_id,
                prepare_auto_split(db, context_id, level=None, settings=settings, assume_hint=True),
                "glued",
            )
        outcome = decided[root_id]
        if isinstance(outcome, _Entry):
            outcome.hint_contexts.append(context_id)
        else:
            title, family_title = _labels(db, context_id)
            plan.hint_only.append(
                SplitSectionsHint(context_id, root_id, title, family_title, outcome)
            )
    return plan


def _apply(db: Session, plan: _Plan, settings: Settings) -> int:
    """Подсказки шага 2 (каждому контексту склейки) и задания корням; число поставленных
    заданий (созданных или оживлённых)."""
    hinted = sorted(
        {context_id for entry in plan.entries for context_id in entry.hint_contexts}
        | {hint.context_id for hint in plan.hint_only}
    )
    locked = sorted({entry.root.root_id for entry in plan.entries} | set(hinted))
    if not locked:
        return 0
    db.execute(_lock_contexts_statement(locked)).all()
    if hinted:
        db.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.id.in_(hinted), CatalogContext.variant_split_hint.is_(None))
            .values(variant_split_hint="path_suspect")
        )
        db.flush()
        db.expire_all()
    queued = 0
    for entry in plan.entries:
        if enqueue_auto_split(db, context_id=entry.root.root_id, settings=settings) is not None:
            queued += 1
    return queued


def split_sections(
    db: Session, *, unit_code: str, apply: bool, settings: Settings
) -> SplitSectionsReport:
    """Разовый разбор единицы `unit_code`. Без `apply` — только план (корни, группы, правила,
    склейки без задания); с `apply` — те же контексты получают подсказки (шаг 2), а те же корни —
    задания. Транзакция вызывающего.

    Raises:
        UnknownUnit: единицы с таким кодом нет.
    """
    plan = _plan(db, _unit_id(db, unit_code), settings)
    roots = tuple(entry.root for entry in plan.entries)
    queued = _apply(db, plan, settings) if apply else 0
    return SplitSectionsReport(
        roots=roots,
        queued=queued,
        hint_only=tuple(plan.hint_only),
        skipped=tuple(plan.skipped),
    )
