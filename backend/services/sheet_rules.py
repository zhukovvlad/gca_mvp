"""Замечания программы к ведомости (спека проверки ведомости §3.1). Чистый модуль."""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from typing import Literal

from crud.units import ALIASES_SEED, normalize_unit_key
from services.sheet_parse import Column, SheetRow, number_text

RULES_VERSION: int = 2

_MEASURABLE = frozenset({"M", "M2", "M3", "TON", "KG"})
_PLACE_RE = re.compile(
    r"(?:корпус|секция|стилобат|башня|блок|паркинг)(?:\s*№?\s*\d+|\s+[IVX]+\b|\s*[.:]?\s*$)"
    r"|литера?(?:\s*№?\s*\d+|\s+[A-ZА-ЯЁ]\b|\s*[.:]?\s*$)",
    re.IGNORECASE,
)
#: Число с разделителями разрядов и дробной частью.
_AMOUNT = r"(?:\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,]\d+)?"
#: «50 м²». «100 г/м²» сюда не попадает: между числом и «м» стоит «г/».
_AREA_RE = re.compile(rf"(?<![\w.,/])({_AMOUNT})\s*м\s*[²2](?![\w²³])", re.IGNORECASE)
_TOTAL_AREA_RE = re.compile(
    rf"общ\w*\s+площад\w*[^\d]{{0,40}}?({_AMOUNT})\s*(?:м\s*[²2]|кв\.?\s*м)(?![\w²³])",
    re.IGNORECASE,
)
_AREA_TOLERANCE = Decimal("0.01")


@dataclass(frozen=True)
class Article:
    code: str
    title: str


@dataclass(frozen=True)
class Finding:
    rule: str  # правило §3.1, `typo` или `question`
    kind: Literal["article", "typo", "question"]
    important: bool
    row_no: int
    column: Column
    fragment: str | None
    replacement: str | None
    why: str | None
    inputs: tuple[str, ...]  # остальные входы правила, §3.3


def article_code(text: str | None) -> str | None:
    """Код статьи из текста ячейки «1.2. Название»."""
    match = re.match(r"\s*(\d+(?:\.\d+)*)", text or "")
    return match[1] if match else None


def article_label(article: Article) -> str:
    """Что пишется в ячейку статьи — как в строках файла."""
    return f"{article.code.strip('.')}. {article.title}"


#: Написаний единиц в ведомости десятки, а спрашивают их на каждой строке каждого чтения.
@lru_cache(maxsize=4096)
def unit_code(unit: str | None) -> str | None:
    """Код единицы, а для незнакомой — её нормализованное написание."""
    key = normalize_unit_key(unit)
    return ALIASES_SEED.get(key, key) or None


def is_place(title: str) -> bool:
    return _PLACE_RE.match(title.strip()) is not None


def _amount(text: str) -> Decimal:
    return Decimal(re.sub(r"[ \u00a0]", "", text).replace(",", "."))


@lru_cache(maxsize=4096)
def _plain(text: str) -> str:
    """Название без учёта регистра и знаков."""
    return "".join(char for char in text.casefold() if char.isalnum())


def _question(
    rule: str,
    row: SheetRow,
    column: Column,
    *,
    important: bool = False,
    fragment: str | None = None,
    inputs: tuple[str, ...] = (),
) -> Finding:
    return Finding(rule, "question", important, row.row_no, column, fragment, None, None, inputs)


def _is_header(below: Sequence[SheetRow]) -> bool:
    """Общий заголовок: прямо под ним только разделы, и статья есть у каждого."""
    return bool(below) and all(row.kind == "section" and row.article for row in below)


def _article_missing(
    row: SheetRow,
    parent: SheetRow | None,
    articles: Sequence[Article],
    below_of: dict[str, list[Article]],
) -> Finding | None:
    if row.article or parent is None or is_place(row.title):
        return None
    code = article_code(parent.article)
    if code is None or len(code.split(".")) >= 3:
        return None
    if code not in below_of:  # классификатор просматривается раз на код, а не на раздел
        below_of[code] = [a for a in articles if a.code.strip(".").startswith(f"{code}.")]
    below = below_of[code]
    if not below:
        return None
    named = [
        a
        for a in below
        if _plain(a.title) == _plain(row.title) and len(a.code.strip(".").split(".")) <= 3
    ]
    return Finding(
        "article_missing",
        "article",
        False,
        row.row_no,
        "article",
        None,
        article_label(named[0]) if len(named) == 1 else None,
        None,
        (parent.article,),
    )


def _quantity_rules(rows: Sequence[SheetRow]) -> list[Finding]:
    works = [row for row in rows if row.kind == "work"]
    measurable = [row for row in works if unit_code(row.unit) in _MEASURABLE]
    # «1» у большинства измеримых строк — манера заполнения, а не ошибка.
    ones_allowed = 2 * sum(row.quantity == 1 for row in measurable) > len(measurable)
    months_differ = any(
        unit_code(row.unit) == "MON" and row.quantity is not None and row.quantity != 1
        for row in works
    )
    found: list[Finding] = []
    for row in works:
        code = unit_code(row.unit)
        silent = row.comment is None
        if row.quantity == 1 and silent:
            if code in _MEASURABLE and not ones_allowed:
                found.append(_question("quantity_one", row, "quantity", important=True))
            if code == "MON" and months_differ:
                found.append(_question("month_one", row, "quantity", important=True))
        if row.quantity == 0 and silent:
            found.append(_question("quantity_zero", row, "quantity"))
        if code == "M2" and row.quantity is not None:
            named = [_amount(value) for value in _AREA_RE.findall(row.title)]
            if named and row.quantity not in named:
                found.append(_question("quantity_in_title", row, "quantity", important=True))
    return found


def _same(row: SheetRow) -> tuple:
    return (
        " ".join(row.title.split()).casefold(),
        unit_code(row.unit),
        " ".join((row.comment or "").split()).casefold(),
    )


def _area_differs(row: SheetRow, card_area: Decimal) -> Finding | None:
    for match in _TOTAL_AREA_RE.finditer(row.title):
        if abs(_amount(match[1]) - card_area) > card_area * _AREA_TOLERANCE:
            return _question(
                "area_differs",
                row,
                "title",
                fragment=match[0],
                inputs=(number_text(card_area),),
            )
    return None


def run_rules(
    rows: Sequence[SheetRow], *, articles: Sequence[Article], card_area: Decimal | None
) -> tuple[Finding, ...]:
    """Замечания по таблице §3.1, по порядку строк файла."""
    by_row = {row.row_no: row for row in rows}
    works_of: dict[int, list[SheetRow]] = {}
    rows_below: dict[int, list[SheetRow]] = {}
    for row in rows:
        if row.parent is None:
            continue
        rows_below.setdefault(row.parent, []).append(row)
        if row.kind == "work":
            works_of.setdefault(row.parent, []).append(row)

    found = _quantity_rules(rows)
    numbers: set[str] = set()
    below_of: dict[str, list[Article]] = {}
    previous: tuple[int | None, tuple] | None = None  # раздел и состав соседней строки
    for row in rows:
        if row.kind == "section":
            missing = _article_missing(row, by_row.get(row.parent), articles, below_of)
            if missing and not _is_header(rows_below.get(row.row_no, ())):
                found.append(missing)
            if row.number in numbers:
                found.append(_question("number_repeat", row, "number"))
            numbers.add(row.number)
            units = sorted(
                {code for work in works_of.get(row.row_no, []) if (code := unit_code(work.unit))}
            )
            if row.unit and units and unit_code(row.unit) not in units:
                found.append(_question("section_unit", row, "unit", inputs=tuple(units)))
            previous = None
        else:
            current = (row.parent, _same(row))
            if previous == current:
                found.append(_question("same_neighbours", row, "title"))
            previous = current
        if card_area is not None and card_area > 0:
            differs = _area_differs(row, card_area)
            if differs:
                found.append(differs)
    return tuple(sorted(found, key=lambda finding: finding.row_no))
