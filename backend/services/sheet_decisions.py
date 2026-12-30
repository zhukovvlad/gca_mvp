"""Решения человека по замечаниям (спека проверки ведомости §3.3). Чистый модуль."""
from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from services.sheet_answer import find_span
from services.sheet_file import is_editable
from services.sheet_parse import (
    NOT_XML_RE,
    Column,
    SheetRow,
    number_text,
    parse_number,
)
from services.sheet_rules import Article, Finding, article_label

_MAX_TEXT = 2000
_MAX_DECIMALS = 6
#: Дальше ячейка .xlsx (double) теряет разряды: записанное прочиталось бы другим.
_MAX_DIGITS = 15


class DecisionError(Exception):
    def __init__(
        self,
        code: Literal[
            "overlapping_edit",
            "cell_answered",
            "value_invalid",
            "cell_is_formula",
            "question_needs_answer",
        ],
    ):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Decision:
    item_key: str
    action: Literal["accept", "keep", "answer"]
    value: str | None


@dataclass(frozen=True)
class CellEdit:
    row_no: int
    column: Column
    ref: str
    before: str | None
    after: str
    note: Literal["offered_is_formula"] | None


# --- Ключ -------------------------------------------------------------------


def row_composition(row: SheetRow, rows_by_no: Mapping[int, SheetRow]) -> tuple:
    """Состав строки: цепочка названий разделов, название, единица, комментарий."""
    chain: list[str] = []
    parent = row.parent
    while parent is not None:
        chain.append(rows_by_no[parent].title)
        parent = rows_by_no[parent].parent
    return (tuple(reversed(chain)), row.title, row.unit, row.comment)


def item_keys(
    findings: Sequence[Finding], rows: Sequence[SheetRow], *, revision: int
) -> tuple[str, ...]:
    """Ключ каждого замечания. Номер строки и ревизия входят только у одинаковых строк."""
    by_row = {row.row_no: row for row in rows}
    composition = {
        row.row_no: json.dumps(row_composition(row, by_row), ensure_ascii=False) for row in rows
    }

    def place(row: SheetRow, column: Column) -> tuple:
        cell = row.cells.get(column)
        value, is_formula = (cell.value, cell.is_formula) if cell else (None, False)
        return composition[row.row_no], value, is_formula

    twins: dict[Column, Counter] = {}
    keys = []
    for finding in findings:
        row = by_row[finding.row_no]
        column = finding.column
        if column not in twins:
            twins[column] = Counter(place(other, column) for other in rows)
        parts = [
            finding.rule,
            column,
            finding.fragment,
            finding.replacement if finding.rule == "typo" else None,
            *place(row, column),
            list(finding.inputs),
        ]
        if twins[column][place(row, column)] > 1:
            parts += [revision, row.row_no]
        text = json.dumps(parts, ensure_ascii=False)
        keys.append(hashlib.sha256(text.encode("utf-8")).hexdigest())
    return tuple(keys)


def standing(finding: Finding, decision: Decision | None) -> Decision | None:
    """Решение, если оно ещё относится к замечанию. «Принять» действует, пока предлагают то
    же самое: у вопроса модели замена в ключ не входит, а новый ответ бывает другим."""
    if (
        decision is not None
        and decision.action == "accept"
        and decision.value != finding.replacement
    ):
        return None
    return decision


# --- Запись решения ---------------------------------------------------------


def _span(finding: Finding, text: str) -> tuple[int, int]:
    """Какой кусок ячейки заменяет принятое замечание; без фрагмента — всю."""
    if finding.fragment is None:
        return 0, len(text)
    span = find_span(text, finding.fragment)
    if span is None:
        raise DecisionError("value_invalid")
    return span


def _text_value(value: str) -> str:
    text = value.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text or len(text) > _MAX_TEXT or NOT_XML_RE.search(text):
        raise DecisionError("value_invalid")
    return text


def _quantity_value(value: str) -> str:
    number: Decimal | None = parse_number(value)
    if number is None or number <= 0:
        raise DecisionError("value_invalid")
    text = number_text(number)
    decimals = len(text.partition(".")[2])
    if decimals > _MAX_DECIMALS or len(text.replace(".", "").strip("0")) > _MAX_DIGITS:
        raise DecisionError("value_invalid")
    return text


def _article_value(value: str, articles: Sequence[Article]) -> str:
    wanted = value.strip().rstrip(".")
    for article in articles:
        code = article.code.strip(".")
        if code == wanted and len(code.split(".")) <= 3:
            return article_label(article)
    raise DecisionError("value_invalid")


def _answer_value(column: Column, value: str | None, articles: Sequence[Article]) -> str:
    if value is None:
        raise DecisionError("value_invalid")
    if column in ("quantity", "offered_quantity"):
        return _quantity_value(value)
    if column == "article":
        return _article_value(value, articles)
    text = _text_value(value)
    if column == "number":
        text = text.rstrip(".")
        if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)*", text):
            raise DecisionError("value_invalid")
    return text


def check_decision(
    new: Decision,
    finding: Finding,
    row: SheetRow,
    existing: Sequence[tuple[Finding, Decision]],
    *,
    articles: Sequence[Article],
) -> str | None:
    """Значение, которое надо записать с решением; у «оставить» его нет.

    `existing` — уже принятые решения по ведомости, включая решения по этому же замечанию.

    Raises:
        DecisionError: решение записать нельзя.
    """
    if new.action == "keep":
        return None
    column = finding.column
    if not is_editable(row, column):
        raise DecisionError("cell_is_formula")
    cell = [
        (other, decision)
        for other, decision in existing
        if (other.row_no, other.column) == (row.row_no, column) and decision.action != "keep"
    ]
    if any(decision.action == "answer" for _, decision in cell):
        raise DecisionError("cell_answered")
    accepted = [other for other, decision in cell if decision.item_key != new.item_key]

    if new.action == "answer":
        value = _answer_value(column, new.value, articles)
        if accepted:
            raise DecisionError("overlapping_edit")
        return value

    if finding.replacement is None or NOT_XML_RE.search(finding.replacement):
        raise DecisionError("value_invalid")
    text = row.cells[column].value or ""
    start, end = _span(finding, text)
    for other in accepted:
        other_start, other_end = _span(other, text)
        if (other_start, other_end) == (start, end) or (start < other_end and other_start < end):
            raise DecisionError("overlapping_edit")
    return finding.replacement


# --- Правки -----------------------------------------------------------------


def _apply(text: str, accepted: Sequence[tuple[Finding, Decision]]) -> str:
    """Все принятые замены — по местам в исходном тексте, порядок принятия не важен."""
    spans = []
    for finding, decision in accepted:
        span = (0, len(text)) if finding.fragment is None else find_span(text, finding.fragment)
        if span is not None:
            spans.append((*span, decision.value))
    result, position = [], 0
    for start, end, value in sorted(spans):
        if start >= position:
            result += [text[position:start], value]
            position = end
    return "".join([*result, text[position:]])


def build_edits(
    decided: Sequence[tuple[Finding, Decision]], rows: Sequence[SheetRow]
) -> tuple[CellEdit, ...]:
    """Правки ячеек по решениям. Расчёт не меняется, откуда бы решение ни взялось."""
    by_row = {row.row_no: row for row in rows}
    cells: dict[tuple[int, Column], list[tuple[Finding, Decision]]] = {}
    for finding, decision in decided:
        if decision.action != "keep" and decision.value is not None:
            cells.setdefault((finding.row_no, finding.column), []).append((finding, decision))

    edits: list[CellEdit] = []
    for (row_no, column), items in cells.items():
        row = by_row.get(row_no)
        if row is None or not is_editable(row, column):
            continue
        cell = row.cells[column]
        answers = [decision.value for _, decision in items if decision.action == "answer"]
        after = answers[0] if answers else _apply(cell.value or "", items)
        if after == (cell.value or ""):
            continue
        note = None
        offered = row.cells.get("offered_quantity") if column == "quantity" else None
        if offered is not None and offered.is_formula:
            note = "offered_is_formula"
        edits.append(CellEdit(row_no, column, cell.ref, cell.value, after, note))
        if (
            offered is not None
            and not offered.is_formula
            and row.quantity is not None
            and parse_number(offered.value) == row.quantity
        ):
            edits.append(
                CellEdit(row_no, "offered_quantity", offered.ref, offered.value, after, None)
            )
    return tuple(sorted(edits, key=lambda edit: (edit.row_no, edit.column != "quantity", edit.ref)))
