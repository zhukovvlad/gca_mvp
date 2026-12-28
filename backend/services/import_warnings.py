"""Замечания файла для истории загрузок: группы, свёртка повторов и перевод внутренних имён.

Всё делается при чтении: сохранённые тексты не переписываются, поэтому старые загрузки
получают группы наравне с новыми. Группа определяется по началу текста; начала объявлены
рядом с теми, кто пишет предупреждения. Незнакомый текст — `other`, а не `file`: новое
предупреждение не должно спрятаться среди безобидных.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal, get_args

from parser import layout, summary_block, vat_rate
from parser.estimate import EXTRA_SHEETS_PREFIX
from services import additional_works as works
from services import category_resolution as categories
from services import estimate_import as estimate
from services import round_import
from services.import_pipeline import KP_COPY_PREFIX
from services.maintenance import RETENTION_PREFIX
from services.matching import EMPTY_NAME_PREFIX
from services.unit_resolution import UNKNOWN_UNIT_PREFIX

WarningGroup = Literal["money", "vat", "card", "names", "file", "other"]
WARNING_GROUPS: tuple[WarningGroup, ...] = get_args(WarningGroup)


@dataclass(frozen=True)
class WarningItem:
    text: str
    count: int


@dataclass(frozen=True)
class _Rule:
    prefix: str
    group: WarningGroup
    #: Системные слова этого текста, которые заменяются при показе. Берётся последнее
    #: вхождение: перед ним может стоять название из файла.
    replacements: tuple[tuple[str, str], ...] = ()


_MONEY = (
    categories.UNKNOWN_CODE_PREFIX,
    categories.ARTICLE_CELL_PREFIX,
    categories.OUTSIDE_PREFIX,
    categories.UNASSIGNED_PREFIX,
    categories.STRUCTURE_PREFIX,
    works.SIMILAR_KEY_PREFIX,
    works.SVEDENIYA_PREFIX,
    works.OWNER_PREFIX,
    works.NO_TOTAL_PREFIX,
    works.PARSED_EXCEEDS_PREFIX,
    works.UNREADABLE_PREFIX,
    works.NO_REF_PREFIX,
    works.UNRESOLVED_PREFIX,
    works.REMAINDER_PREFIX,
    estimate.NO_PRICES_PREFIX,
    estimate.POSITION_VALUE_PREFIX,
    estimate.SUMMARY_VALUE_PREFIX,
    estimate.HIDDEN_VALUES_PREFIX,
    estimate.LOST_ARTICLE_DECISIONS_PREFIX,
    estimate.LOST_LUMP_SUM_PREFIX,
    estimate.LOST_MARKS_PREFIX,
    summary_block.NO_SUMMARY_PREFIX,
)
_VAT = (
    estimate.LOT_VALUE_PREFIX,
    estimate.VAT_OVERRIDE_DROPPED_PREFIX,
    summary_block.VAT_AMOUNT_EMPTY_PREFIX,
    summary_block.NO_GROSS_TOTAL_PREFIX,
    summary_block.VAT_ARITHMETIC_PREFIX,
    vat_rate.RATE_NOT_OBTAINED_PREFIX,
    vat_rate.RATES_DISAGREE_PREFIX,
    vat_rate.RATE_MISMATCH_PREFIX,
    vat_rate.RATE_UNVERIFIED_PREFIX,
)
_CARD = (
    *(f"{label}{estimate.HEADER_MISMATCH_INFIX}" for label in estimate.HEADER_LABELS),
    estimate.BAD_DATE_PREFIX,
)
_FILE = (
    EXTRA_SHEETS_PREFIX,
    layout.CONTRACTOR_COUNT_PREFIX,
    layout.LOT_COUNT_PREFIX,
    summary_block.UNRECOGNIZED_LABELS_PREFIX,
    summary_block.DUPLICATE_LABEL_PREFIX,
    estimate.ESTIMATE_REPLACED_PREFIX,
    estimate.UNEXPECTED_BASELINE_PREFIX,
    estimate.UNTITLED_PREFIX,
    estimate.LONG_TITLE_PREFIX,
    UNKNOWN_UNIT_PREFIX,
    EMPTY_NAME_PREFIX,
    RETENTION_PREFIX,
    KP_COPY_PREFIX,
)

_COLUMN_NAMES = (
    ("comment_contractor", "«Комментарий подрядчика»"),
    ("deviation_from_baseline_cost", "«Отклонение от расчётной стоимости»"),
    ("suggested_quantity", "«Предлагаемое количество»"),
    ("total_cost_for_organizer_quantity", "«Стоимость на объём организатора»"),
)

_RULES: tuple[_Rule, ...] = (
    *(_Rule(prefix, "money") for prefix in _MONEY),
    _Rule(round_import.LOST_OVERRIDES_PREFIX, "money", (("раунда", "этапа"),)),
    _Rule(round_import.LOST_DECISIONS_PREFIX, "money", (("раунда", "этапа"),)),
    *(_Rule(prefix, "vat") for prefix in _VAT),
    *(_Rule(prefix, "card") for prefix in _CARD),
    _Rule(categories.TITLE_MISMATCH_PREFIX, "names"),
    *(_Rule(prefix, "file") for prefix in _FILE),
    _Rule(layout.COLUMN_SET_PREFIX, "file"),
    _Rule(round_import.NEW_CONTRACTOR_PREFIX, "file", (("из файла раунда", "из файла этапа"),)),
    _Rule(round_import.ROUND_REPLACED_PREFIX, "file", (("Заменён раунд", "Заменён этап"),)),
    _Rule(round_import.BASELINE_PREFIX, "file", (
        ("в файле раунда", "в файле этапа"),
        ("baseline-смета не создана", "сравнения с ней не будет"),
        ("Baseline-смета создана", "Смета расчётной стоимости создана"),
    )),
)


def _rule_of(text: str) -> _Rule | None:
    return next((rule for rule in _RULES if text.startswith(rule.prefix)), None)


def group_of(text: str) -> WarningGroup:
    rule = _rule_of(text)
    return rule.group if rule else "other"


def _comparison_key(text: str) -> str:
    """Предупреждения о наборе колонок различаются колонками, а не подрядчиком."""
    title = layout.column_set_warning_block(text)
    if title is None:
        return text
    return layout.COLUMN_SET_PREFIX + text[len(layout.COLUMN_SET_PREFIX) + len(title):]


def _replace_last(text: str, old: str, new: str) -> str:
    head, found, tail = text.rpartition(old)
    return head + new + tail if found else text


def _shown(text: str) -> str:
    if layout.column_set_warning_block(text) is not None:
        # Название подрядчика стоит до этой части и остаётся как в файле.
        head, infix, tail = text.rpartition(layout.COLUMN_SET_INFIX)
        for name, shown in _COLUMN_NAMES:
            tail = tail.replace(name, shown)
        return head + infix + tail
    rule = _rule_of(text)
    for old, new in rule.replacements if rule else ():
        text = _replace_last(text, old, new)
    return text


def grouped_warnings(texts: Sequence[str]) -> list[tuple[WarningGroup, list[WarningItem]]]:
    """Непустые группы в порядке `WARNING_GROUPS`; одинаковые тексты — один со счётчиком."""
    found: dict[WarningGroup, dict[str, tuple[str, int]]] = {}
    for text in texts:
        items = found.setdefault(group_of(text), {})
        key = _comparison_key(text)
        first, count = items.get(key, (text, 0))
        items[key] = (first, count + 1)
    return [
        (group, [WarningItem(_shown(text), count) for text, count in found[group].values()])
        for group in WARNING_GROUPS
        if group in found
    ]
