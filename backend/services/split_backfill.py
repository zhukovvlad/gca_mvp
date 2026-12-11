"""Разовый разбор «делить по разделам» по единице измерения (спека разбиения по разделам §9).

Два шага, оба без вызова модели и без перезапроса значений:

1. **Части прежних делений.** Контексты единицы с подсказкой «к делению» (`SPLIT_HINTS`), которые —
   части не отменённых записей `split`: задание `auto_split` ставится корню родословной
   (`enqueue_auto_split`), а не самой части. Два корня одной единицы — два задания.
2. **Лежащие склейки.** Контексты единицы без подсказки, у которых `suspect_due` не пуст
   (спека §3.2): подсказка `'path_suspect'` и задание корню. Контекст с действующей отметкой
   «сверка не подтвердила» (`split_suspect_dismissed`) `suspect_due` не возвращает — повторный
   запуск после неподтверждённой сверки подсказку и задание не ставит.

План строится только чтением (`prepare_auto_split`, для шага 2 — с допущением подсказки), поэтому
печать без `apply` называет те же корни, группы и правила, что ставит `apply`. Корень, у которого
задание нынешнего ключа уже есть (ждёт, идёт, выполнено), в разбор не попадает: `enqueue_auto_split`
его не поставил бы. Один корень — одно задание, даже если у его родословной несколько контекстов
шага 2; подсказка ставится каждому из них. Транзакцией владеет вызывающий.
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
class SplitSectionsReport:
    roots: tuple[SplitSectionsRoot, ...]
    queued: int  # 0 без apply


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


def _describe(
    db: Session, root_id: int, prepared: _Prepared, step: Literal["parts", "glued"]
) -> SplitSectionsRoot:
    title, family_title = db.execute(
        sa.select(CatalogPosition.standard_job_title, WorkFamily.title)
        .select_from(CatalogContext)
        .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
        .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
        .outerjoin(WorkFamily, WorkFamily.id == CatalogContext.work_family_id)
        .where(CatalogContext.id == root_id)
    ).one()
    kinds = plan_rule_kinds(db, prepared)
    return SplitSectionsRoot(
        root_id=root_id,
        title=title,
        family_title=family_title or "",
        step=step,
        groups=tuple(
            (group.title, kind or NO_RULE)
            for group, kind in zip(prepared.plan.groups, kinds, strict=True)
        ),
    )


def _plan(db: Session, unit_id: int, settings: Settings) -> list[_Entry]:
    """Корни обоих шагов в порядке постановки; читает, не пишет."""
    decided: dict[int, _Entry | None] = {}
    entries: list[_Entry] = []

    # Шаг 1: части не отменённых делений, оставшиеся «к делению».
    for context_id in _contexts_of_unit(
        db, unit_id, CatalogContext.variant_split_hint.in_(SPLIT_HINTS)
    ):
        root_id = lineage_of(db, context_id).root_id
        if root_id == context_id or root_id in decided:
            continue
        prepared = prepare_auto_split(db, root_id, level=None, settings=settings)
        entry = None
        if prepared is not None and _would_queue(db, root_id, prepared):
            entry = _Entry(_describe(db, root_id, prepared, "parts"))
            entries.append(entry)
        decided[root_id] = entry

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
            prepared = prepare_auto_split(
                db, context_id, level=None, settings=settings, assume_hint=True
            )
            entry = None
            if prepared is not None and _would_queue(db, root_id, prepared):
                entry = _Entry(_describe(db, root_id, prepared, "glued"))
                entries.append(entry)
            decided[root_id] = entry
        entry = decided[root_id]
        if entry is not None:
            entry.hint_contexts.append(context_id)
    return entries


def _apply(db: Session, entries: list[_Entry], settings: Settings) -> int:
    """Подсказки шага 2 и задания корням; число поставленных (созданных или оживлённых)."""
    if not entries:
        return 0
    locked = sorted(
        {entry.root.root_id for entry in entries}
        | {context_id for entry in entries for context_id in entry.hint_contexts}
    )
    db.execute(_lock_contexts_statement(locked)).all()
    queued = 0
    for entry in entries:
        if entry.hint_contexts:
            db.execute(
                sa.update(CatalogContext)
                .where(
                    CatalogContext.id.in_(entry.hint_contexts),
                    CatalogContext.variant_split_hint.is_(None),
                )
                .values(variant_split_hint="path_suspect")
            )
            db.flush()
            db.expire_all()
        if enqueue_auto_split(db, context_id=entry.root.root_id, settings=settings) is not None:
            queued += 1
    return queued


def split_sections(
    db: Session, *, unit_code: str, apply: bool, settings: Settings
) -> SplitSectionsReport:
    """Разовый разбор единицы `unit_code`. Без `apply` — только план (корни, группы, правила);
    с `apply` — те же корни получают подсказки (шаг 2) и задания. Транзакция вызывающего.

    Raises:
        UnknownUnit: единицы с таким кодом нет.
    """
    entries = _plan(db, _unit_id(db, unit_code), settings)
    roots = tuple(entry.root for entry in entries)
    queued = _apply(db, entries, settings) if apply else 0
    return SplitSectionsReport(roots=roots, queued=queued)
