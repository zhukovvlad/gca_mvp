"""Проверка раскладки колонок сметы ГП.

Смысл колонки блока подрядчика разрешает `resolve_contractor` по подписям
двухъярусной шапки (спека §2.2, §2.6) — здесь этот смысл больше не выводится и
не проверяется. Этот модуль сверяет только НАБОР разрешённых ключей блока с
объявленным эталоном сметы ГП (`GP_EXPECTED_KEYS`) и считает подрядчиков и
лотов.

Опаснее всего первая колонка блока — `suggested_quantity`. На ней держится вес
позиции в средневзвешенной ставке (AGENTS.md §6, вывод фазы 0), то есть вся
сквозная матрица. Поэтому раскладка проверяется явно, а расхождения уходят
предупреждениями в `import_jobs.warnings` (AGENTS.md §5) — они не блокируют
импорт, но видны человеку.

Здесь только предупреждения: семантический контракт (неизвестная пара, повтор
ключа, пропуск обязательного) — отказ, и живёт только в `resolve_contractor`
(спека §2.6). До него же геометрию (объединение заголовка) проверяет
`estimate._validate_contractor_geometry`.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from .constants import (
    JSON_KEY_COMMENT_CONTRACTOR,
    JSON_KEY_ORGANIZER_QUANTITY_TOTAL_COST,
    JSON_KEY_SUGGESTED_QUANTITY,
    TABLE_PARSE_SUGGESTED_QUANTITY,
)
from .resolve_contractor import REQUIRED_COLUMN_KEYS, ResolvedContractor

#: Эталон набора ключей сметы ГП (спека §2.5): восемь обязательных денежных
#: плюс три из четырёх опциональных. deviation_from_baseline_cost сюда не
#: входит: его присутствие означает расчётную стоимость, которой у сметы ГП
#: нет (AGENTS.md §4) — лишний ключ даёт предупреждение.
GP_EXPECTED_KEYS = frozenset(REQUIRED_COLUMN_KEYS) | {
    JSON_KEY_SUGGESTED_QUANTITY,
    JSON_KEY_ORGANIZER_QUANTITY_TOTAL_COST,
    JSON_KEY_COMMENT_CONTRACTOR,
}


def contractor_count_warning(found: int) -> str:
    """Предупреждение «подрядчиков не один»; опознаётся `is_contractor_count_warning`."""
    return (
        f"{CONTRACTOR_COUNT_PREFIX}{found}. "
        "Разобраны все найденные блоки — проверьте файл."
    )


def is_contractor_count_warning(text: str) -> bool:
    """Текст — предупреждение `contractor_count_warning` (с любым числом блоков)."""
    return text.startswith(CONTRACTOR_COUNT_PREFIX)


def column_set_warning(title: object, parts: list[str]) -> str:
    """Предупреждение о наборе колонок блока `title`; опознаётся `column_set_warning_block`."""
    return (
        f"{COLUMN_SET_PREFIX}{title}{COLUMN_SET_INFIX}"
        f"для сметы ГП — {'; '.join(parts)}. Файл разобран по фактическим "
        "подписям шапки; вес позиции в сквозной матрице берётся из "
        f"«{TABLE_PARSE_SUGGESTED_QUANTITY}», проверьте файл."
    )


def column_set_warning_block(text: str) -> str | None:
    """Название блока из предупреждения `column_set_warning` либо `None`, если текст — другой."""
    if not text.startswith(COLUMN_SET_PREFIX):
        return None
    end = text.find(COLUMN_SET_INFIX, len(COLUMN_SET_PREFIX))
    if end < 0:
        return None
    return text[len(COLUMN_SET_PREFIX):end]


CONTRACTOR_COUNT_PREFIX = "В смете ГП ожидается один подрядчик, найдено "
LOT_COUNT_PREFIX = "В смете ожидается один лот, найдено "
COLUMN_SET_PREFIX = "Набор колонок блока подрядчика «"
COLUMN_SET_INFIX = "» не совпадает с ожидаемым "


def check_estimate_layout(
    contractors: Sequence[ResolvedContractor],
    lot_starts: list[dict[str, Any]],
) -> list[str]:
    """Сверяет разрешённые раскладки с эталоном сметы ГП.

    Только предупреждения: файл уже разобран по фактическим подписям, решение
    о нём принимает человек. Отказы живут в resolve_contractor (§2.6).
    Прежняя формулировка «блок занимает N колонок вместо 11» исчезла вместе с
    самой мыслью: число колонок больше ничего не значит.
    """
    warnings: list[str] = []

    if len(contractors) != 1:
        warnings.append(contractor_count_warning(len(contractors)))
    if len(lot_starts) != 1:
        warnings.append(
            f"{LOT_COUNT_PREFIX}{len(lot_starts)}. Проверьте файл."
        )

    for resolved in contractors:
        keys = set(resolved.layout.column_keys)
        missing = sorted(GP_EXPECTED_KEYS - keys)
        extra = sorted(keys - GP_EXPECTED_KEYS)
        if not missing and not extra:
            continue
        parts = []
        if missing:
            parts.append(f"отсутствуют: {', '.join(missing)}")
        if extra:
            parts.append(f"лишние: {', '.join(extra)}")
        title = resolved.geometry.get("value")
        warnings.append(column_set_warning(title, parts))
    return warnings
