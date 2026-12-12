"""Родословная деления и ключ задания автоделения (спека разбиения по разделам §5.1, §6).

Предмет автоделения — не контекст, а родословная: исходная позиция (корень) и все части её не
отменённых системных делений. Модуль не знает ни базы моделей автоделения, ни его записи: его
импортирует `services/auto_split.py`, а не наоборот.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import CatalogAutoAction, CatalogContext


@dataclass(frozen=True)
class Lineage:
    """Корень, все контексты родословной и её не отменённые записи `split`.

    `context_ids` и `action_ids` — по возрастанию; корень входит в `context_ids`."""

    root_id: int
    context_ids: tuple[int, ...]
    action_ids: tuple[int, ...]

    @classmethod
    def single(cls, context_id: int) -> Lineage:
        """Один контекст без записей: область задания «Поправить» (спека §5.2) — оно делит
        только нынешних членов этого контекста и не трогает другие деления."""
        return cls(root_id=context_id, context_ids=(context_id,), action_ids=())


def part_ids(payload: Mapping) -> list[int]:
    """Контексты частей записи `split` по порядку групп; первый — контекст самой записи."""
    return [group["context_id"] for group in payload.get("groups", [])]


def lineage_of(db: Session, context_id: int) -> Lineage:
    """Родословная контекста (спека §5.1).

    Корень: если контекст — часть (не первая группа) не отменённой записи `split`, корень —
    `context_id` этой записи, и так вверх, пока корень сам не перестанет быть частью. Состав:
    корень, все части не отменённых записей с `context_id` из родословной (замыкание) и сами
    эти записи. Запись, отменённая человеком или автоматикой, и её части в родословную не
    входят. У корня без записей родословная — один контекст.

    Читает без блокировок: деление и отмена одной корзины идут под замком её строки каталога,
    и писатель вызывает функцию под ним."""
    bucket_id = db.execute(
        sa.select(CatalogContext.bucket_id).where(CatalogContext.id == context_id)
    ).scalar_one_or_none()
    if bucket_id is None:
        return Lineage.single(context_id)
    rows = db.execute(
        sa.select(CatalogAutoAction.id, CatalogAutoAction.context_id, CatalogAutoAction.payload)
        .where(
            CatalogAutoAction.kind == "split",
            CatalogAutoAction.undone_at.is_(None),
            CatalogAutoAction.context_id.in_(
                sa.select(CatalogContext.id).where(CatalogContext.bucket_id == bucket_id)
            ),
        )
        .order_by(CatalogAutoAction.id)
    ).all()
    records: dict[int, list[tuple[int, list[int]]]] = {}
    parent_of: dict[int, int] = {}
    for row in rows:
        parts = part_ids(row.payload)
        records.setdefault(row.context_id, []).append((row.id, parts))
        for part in parts:
            if part != row.context_id:
                parent_of[part] = row.context_id

    root = context_id
    seen = {root}
    while root in parent_of and parent_of[root] not in seen:
        root = parent_of[root]
        seen.add(root)

    contexts = {root}
    actions: set[int] = set()
    frontier = [root]
    while frontier:
        current = frontier.pop()
        for action_id, parts in records.get(current, ()):
            actions.add(action_id)
            for part in parts:
                if part not in contexts:
                    contexts.add(part)
                    frontier.append(part)
    return Lineage(root, tuple(sorted(contexts)), tuple(sorted(actions)))


#: Версия формы ключа: смена формы меняет все ключи (спека §6).
_KEY_VERSION = 2


def auto_split_key(
    trigger: Literal["conflict", "suspect"], group_request_hashes: Sequence[str]
) -> str:
    """`request_hash` задания автоделения — вход модели (спека §6): sha256 от
    `{"v": 2, "trigger": …, "groups": sorted(request_hash запроса каждой группы)}`. Функция
    только тел групп и причины запуска: перестановка групп ключ не меняет, смена причины —
    меняет."""
    text = json.dumps(
        {"v": _KEY_VERSION, "trigger": trigger, "groups": sorted(group_request_hashes)},
        ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    )
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
