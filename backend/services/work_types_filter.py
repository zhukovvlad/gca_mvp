"""Отбор договоров истории по виду работ (спека `2026-12-20-work-prices-design.md` §4.2).

Вид — `work_type_id` договора; договор без вида — ключ `None`. Чистый модуль, кроме
разбора строки запроса, который отказывает `DomainError` 422 `work_types_invalid`.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence

from crud.common import DomainError
from services.price_basis import HistoryContract

#: Ключ вида в отборе: идентификатор вида или `None` — договор без вида.
WorkTypeKey = int | None

CODE_WORK_TYPES_INVALID = "work_types_invalid"
_NONE_TOKEN = "none"


def contracts_of_types(
    contracts: Sequence[HistoryContract], types: Collection[WorkTypeKey] | None
) -> list[HistoryContract]:
    """Договоры нужных видов в прежнем порядке; `types=None` — без отбора."""
    if types is None:
        return list(contracts)
    return [contract for contract in contracts if contract.work_type_id in types]


def parse_work_types(raw: str | None) -> frozenset[WorkTypeKey] | None:
    """Разбор `?work_types=3,none,5`: `None` и пустая строка — отбора нет.

    Raises:
        DomainError 422 `work_types_invalid`: элемент не целое положительное и не `none`.
    """
    if raw is None or not raw.strip():
        return None
    keys: set[WorkTypeKey] = set()
    for token in raw.split(","):
        text = token.strip()
        if text.lower() == _NONE_TOKEN:
            keys.add(None)
        elif text.isascii() and text.isdigit() and int(text) > 0:
            keys.add(int(text))
        else:
            raise DomainError(
                422,
                f"Виды работ заданы неверно: «{text}». Ожидаются номера видов через запятую и «none».",
                code=CODE_WORK_TYPES_INVALID,
                context={"value": raw},
            )
    return frozenset(keys)
