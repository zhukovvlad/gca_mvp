"""Закрепление назначения семьи контексту (спека пересмотра семей §2.1).

Закрепление относится к текущему назначению, а не к семье: пока у контекста есть закреплённая
семья, автоматика её не меняет. Здесь — снятие закрепления в точках, где семья уходит из
контекста, и чтение запретов; постановка и остальные правила закрепления — в следующих задачах
плана.
"""
from __future__ import annotations

from collections.abc import Collection
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import CatalogContext, ContextFamilyBan


def clear_pin(db: Session, context: CatalogContext) -> None:
    """Обнуляет четыре столбца закрепления контекста.

    Вызывать там же, где `work_family_id := NULL`: закрепление без семьи нарушает
    `CK_CONTEXT_FAMILY_PIN`. Запись в базу и `commit` — за вызывающим; `db` нужен только для
    единообразия с соседними `clear_*` и ради будущих правил, которым понадобится сессия.
    """
    context.family_pinned_at = None
    context.family_pinned_by = None
    context.family_pin_reason = None
    context.family_pin_action_id = None


def banned_families(
    db: Session, context_ids: Collection[int]
) -> dict[int, dict[int, datetime]]:
    """Запреты набора контекстов одним запросом: `{context_id: {family_id: created_at}}`.
    Контекста без запретов в результате нет."""
    ids = list(dict.fromkeys(context_ids))
    if not ids:
        return {}
    result: dict[int, dict[int, datetime]] = {}
    for context_id, family_id, created_at in db.execute(
        sa.select(
            ContextFamilyBan.context_id, ContextFamilyBan.family_id, ContextFamilyBan.created_at
        ).where(ContextFamilyBan.context_id.in_(ids))
    ):
        result.setdefault(context_id, {})[family_id] = created_at
    return result
