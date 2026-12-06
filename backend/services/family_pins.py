"""Закрепление назначения семьи контексту (спека пересмотра семей §2.1).

Закрепление относится к текущему назначению, а не к семье: пока у контекста есть закреплённая
семья, автоматика её не меняет. Здесь — только снятие закрепления в точках, где семья уходит из
контекста; постановка и остальные правила закрепления — в следующих задачах плана.
"""
from __future__ import annotations

from sqlalchemy.orm import Session

from models import CatalogContext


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
