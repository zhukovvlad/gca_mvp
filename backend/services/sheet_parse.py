"""Разбор ведомости тендера из .xlsx (спека проверки ведомости §2). Без базы.

Значения и формулы читает openpyxl в режиме чтения, двумя проходами. Чего он не
отдаёт (объединения, общие и массивные формулы, номер последней строки), снимает
потоковый проход по XML листа — он же проверяет предел строк до чтения листа.
"""
from __future__ import annotations

import contextlib
import io
import posixpath
import re
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Literal
from xml.etree import ElementTree
from xml.parsers import expat

import openpyxl
from openpyxl.utils.cell import column_index_from_string, get_column_letter, range_boundaries

Column = Literal["number", "article", "title", "unit", "quantity", "offered_quantity", "comment"]

MAX_UNPACKED_BYTES = 200 * 1024 * 1024
MAX_ROWS = 20_000
_HEADER_ROWS = 60
_HEADER_COLUMNS = 100
#: Предел разворота объединений и массивов в адреса: настоящие файлы дальше единиц
#: тысяч не заходят, а наложенные друг на друга диапазоны растут квадратично.
_MAX_EXPANDED = 1_000_000

#: Число в тексте ячейки: «12», «12,5», «-3.0».
_NUMBER_TEXT_RE = re.compile(r"-?\d+(?:[.,]\d+)?")
#: Формула из одного числа в графе количества — константа, а не расчёт. В прочих графах
#: расчёт — любая формула: текст поверх формулы не пишется никогда.
CONSTANT_RE = re.compile(r"\s*-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*")
#: Чего не может быть в XML.
NOT_XML_RE = re.compile("[^\t\n\r\x20-\ud7ff\ue000-\ufffd\U00010000-\U0010ffff]")
_LOT_PREFIX = "лот №"
_MATERIALS = "материалы"
_PRICE_HEADER = "ценазаед"
_OFFER_ROWS = 10

#: графа → (название для отказа, начало названия без пробелов)
_REQUIRED: tuple[tuple[Column, str, str], ...] = (
    ("title", "Наименование работ", "наименованиеработ"),
    ("unit", "Ед. изм", "ед.изм"),
    ("number", "№ раздела", "№раздела"),
    ("article", "Статья", "статья"),
    ("comment", "Комментарий", "комментарий"),
    ("quantity", "Общее кол-во", "общеекол"),
)
_OFFERED_PREFIX = "предлагаемоеколичество"
_PARTICIPANT_PREFIX = "комментарийучастника"


class SheetFileError(Exception):
    """Файл нельзя принять; `details` — список листов либо название графы."""

    def __init__(
        self,
        code: Literal["not_xlsx", "too_large", "sheet_choice", "column_missing"],
        details: dict | None = None,
    ):
        super().__init__(code)
        self.code = code
        self.details = details or {}


@dataclass(frozen=True)
class SheetCell:
    ref: str  # адрес левой верхней ячейки
    value: str | None  # исходный текст; у количества — каноническая запись числа
    is_formula: bool  # расчёт; константа — False


@dataclass(frozen=True)
class SheetRow:
    row_no: int
    kind: Literal["section", "work"]
    number: str | None
    article: str | None
    title: str
    unit: str | None
    quantity: Decimal | None
    quantity_text: str | None
    comment: str | None
    parent: int | None  # номер строки раздела
    level: int  # глубина в дереве, верхний раздел — 1
    part: int | None  # номер строки раздела-части
    cells: Mapping[Column, SheetCell]


@dataclass(frozen=True)
class ParsedSheet:
    sheet_name: str
    layout: dict
    rows: tuple[SheetRow, ...]


def number_text(value: int | float | Decimal) -> str:
    """Каноническая запись числа: без экспоненты и хвостовых нулей."""
    number = value if isinstance(value, Decimal) else Decimal(repr(value))
    if not number.is_finite():
        return str(number)
    if number == 0:
        return "0"
    text = format(number, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def parse_number(text: str | None) -> Decimal | None:
    """Число из текста ячейки; не число — None."""
    if text is None:
        return None
    compact = text.strip()
    if not _NUMBER_TEXT_RE.fullmatch(compact):
        return None
    return Decimal(compact.replace(",", "."))


# --- Архив ------------------------------------------------------------------


class _RootReached(Exception):
    pass


def _has_doctype(stream) -> bool:
    """DTD объявляется только до корневого элемента, дальше него не читаем."""
    found = False
    parser = expat.ParserCreate()

    def doctype(*_):
        nonlocal found
        found = True
        raise _RootReached

    def start(*_):
        raise _RootReached

    parser.StartDoctypeDeclHandler = doctype
    parser.StartElementHandler = start
    # не XML (картинка) либо кодировка, которой не поймёт никто, — не наше дело
    with contextlib.suppress(_RootReached, expat.ExpatError, ValueError, LookupError):
        parser.ParseFile(stream)
    return found


def open_archive(data: bytes) -> zipfile.ZipFile:
    """Архив книги с проверкой объёма и без DTD в частях (внешние сущности).

    Raises:
        SheetFileError: `not_xlsx` или `too_large`.
    """
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        if sum(info.file_size for info in archive.infolist()) > MAX_UNPACKED_BYTES:
            raise SheetFileError("too_large")
        for info in archive.infolist():
            with archive.open(info) as stream:
                if _has_doctype(stream):
                    raise SheetFileError("not_xlsx")
    except SheetFileError:
        raise
    except Exception as exc:  # битый, зашифрованный или чужой архив
        raise SheetFileError("not_xlsx") from exc
    return archive


def _relations(archive: zipfile.ZipFile, part: str) -> dict[str, tuple[str, str]]:
    """Id связи части → (тип, путь цели в архиве)."""
    folder, name = posixpath.split(part)
    path = posixpath.join(folder, "_rels", f"{name}.rels")
    result: dict[str, tuple[str, str]] = {}
    for node in ElementTree.fromstring(archive.read(path)):
        target = node.get("Target", "")
        target = target[1:] if target.startswith("/") else posixpath.join(folder, target)
        result[node.get("Id", "")] = (node.get("Type", ""), posixpath.normpath(target))
    return result


def workbook_path(archive: zipfile.ZipFile) -> str:
    for kind, target in _relations(archive, "").values():
        if kind.endswith("/officeDocument"):
            return target
    raise SheetFileError("not_xlsx")


def sheet_path(archive: zipfile.ZipFile, sheet_name: str) -> str:
    """Часть архива с листом — по связям книги, а не по имени файла."""
    book = workbook_path(archive)
    relations = _relations(archive, book)
    for node in ElementTree.fromstring(archive.read(book)).iter():
        if node.tag.rsplit("}", 1)[-1] == "sheet" and node.get("name") == sheet_name:
            for key, value in node.attrib.items():
                if key.endswith("}id"):
                    return relations[value][1]
    raise KeyError(sheet_name)


# --- Проход по XML листа ----------------------------------------------------


@dataclass(frozen=True)
class _SheetScan:
    last_row: int  # последняя строка, где есть значение или формула
    merges: tuple[str, ...]
    grouped: tuple[str, ...]  # адреса и диапазоны общих, массивных и табличных формул


def _scan_sheet(archive: zipfile.ZipFile, path: str) -> _SheetScan:
    """Потоковый проход; на первой же строке сверх предела — отказ."""
    last_row = row = column = 0
    ref = ""
    merges: list[str] = []
    grouped: list[str] = []
    # Узлы `v`, `f`, `is` есть и вне ячеек (`xm:f` в `extLst`) — считаем только в них.
    in_data = in_cell = False

    def start(name: str, attrs: dict) -> None:
        nonlocal row, column, ref, last_row, in_data, in_cell
        local = name.rsplit(":", 1)[-1]
        if local == "sheetData":
            in_data = True
        elif local == "row" and in_data:
            row = int(attrs.get("r", row + 1))
            column = 0
        elif local == "c" and in_data:
            in_cell = True
            ref = attrs.get("r", "")
            if ref:
                column = column_index_from_string(ref.rstrip("0123456789"))
            else:
                column += 1
                ref = f"{get_column_letter(column)}{row}"
        elif local in ("v", "f", "is") and in_cell:
            if row > MAX_ROWS:
                raise SheetFileError("too_large")
            last_row = max(last_row, row)
            if local == "f" and attrs.get("t") in ("shared", "array", "dataTable"):
                grouped.append(ref)
                if "ref" in attrs and attrs["t"] != "shared":
                    grouped.append(attrs["ref"])
        elif local == "mergeCell" and "ref" in attrs:
            merges.append(attrs["ref"])

    def end(name: str) -> None:
        nonlocal in_data, in_cell
        local = name.rsplit(":", 1)[-1]
        if local == "c":
            in_cell = False
        elif local == "sheetData":
            in_data = False

    parser = expat.ParserCreate()
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    with archive.open(path) as stream:
        parser.ParseFile(stream)
    return _SheetScan(last_row, tuple(merges), tuple(grouped))


def _expand(ranges: Sequence[str], columns: frozenset[int], last_row: int):
    """(строка, графа, левая верхняя) для ячеек диапазонов в нужных графах."""
    budget = _MAX_EXPANDED
    for text in ranges:
        min_col, min_row, max_col, max_row = range_boundaries(text)
        anchor = f"{get_column_letter(min_col)}{min_row}"
        for column in columns:
            if not min_col <= column <= max_col:
                continue
            for row in range(min_row, min(max_row, last_row) + 1):
                budget -= 1
                if budget < 0:
                    raise SheetFileError("too_large")
                yield row, column, anchor


# --- Шапка ------------------------------------------------------------------


def _key(value: object) -> str:
    return "".join(value.split()).casefold() if isinstance(value, str) else ""


def _header(sheet) -> tuple[int, list[str], list[str]] | str | None:
    """(номер строки шапки, она, следующая); без шапки — название недостающей из двух
    опорных граф, а если нет обеих — None."""
    half: str | None = None
    iterator = sheet.iter_rows(
        max_row=_HEADER_ROWS + 1, max_col=_HEADER_COLUMNS, values_only=True
    )
    rows = [[_key(value) for value in row] for row in iterator]
    for number, cells in enumerate(rows[:_HEADER_ROWS], 1):
        title = any(cell.startswith(_REQUIRED[0][2]) for cell in cells)
        unit = any(cell.startswith(_REQUIRED[1][2]) for cell in cells)
        if title and unit:
            return number, cells, rows[number] if number < len(rows) else []
        if title or unit:
            half = half or _REQUIRED[1 if title else 0][1]
    return half


def _columns(header: list[str], below: list[str]) -> dict[Column, int]:
    """Графа → номер столбца (с 1)."""
    columns: dict[Column, int] = {}
    for name, label, prefix in _REQUIRED:
        for index, cell in enumerate(header, 1):
            if cell.startswith(prefix) and not cell.startswith(_PARTICIPANT_PREFIX):
                columns[name] = index
                break
        else:
            raise SheetFileError("column_missing", {"column": label})
    for cells in (header, below):
        for index, cell in enumerate(cells, 1):
            if cell.startswith(_OFFERED_PREFIX):
                columns.setdefault("offered_quantity", index)
    return columns


def _price_columns(header: list[str]) -> range:
    """Столбцы под «Цена за ед.»: до следующей названной графы."""
    for index, cell in enumerate(header, 1):
        if cell.startswith(_PRICE_HEADER):
            for after in range(index + 1, len(header) + 1):
                if header[after - 1]:
                    return range(index, after)
            return range(index, index + 1)
    return range(0)


# --- Строки -----------------------------------------------------------------


def _text(value: object) -> str | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, int | float):
        return number_text(value)
    return str(value)


def _cell(value_cell, formula_cell, ref: str, *, is_quantity: bool, grouped: bool) -> SheetCell:
    value = value_cell.value
    formula = formula_cell.value if formula_cell.data_type == "f" else None
    constant = (
        is_quantity
        and not grouped
        and isinstance(formula, str)
        and CONSTANT_RE.fullmatch(formula[1:]) is not None
    )
    is_formula = grouped or (formula_cell.data_type == "f" and not constant)
    if constant and value is None:  # сохранённого значения в файле нет
        value = float(formula[1:])
    text = _text(value)
    if is_quantity and (number := parse_number(text)) is not None:
        text = number_text(number)
    return SheetCell(ref=ref, value=text, is_formula=is_formula)


def _strip(value: str | None) -> str | None:
    return (value or "").strip() or None


@dataclass
class _Draft:
    row_no: int
    cells: dict[Column, SheetCell]
    quantity_text: str | None
    parent: int | None = None


def _tree(drafts: list[_Draft]) -> None:
    """Родители: у раздела — по номеру (последний такой выше), у работы — раздел над ней."""
    by_number: dict[tuple[str, ...], int] = {}
    current: int | None = None
    for draft in drafts:
        number = _number(draft.cells)
        if number is None:
            draft.parent = current
            continue
        parts = tuple(number.split("."))
        for length in range(len(parts) - 1, 0, -1):
            if parts[:length] in by_number:
                draft.parent = by_number[parts[:length]]
                break
        by_number[parts] = draft.row_no
        current = draft.row_no


def _number(cells: Mapping[Column, SheetCell]) -> str | None:
    return (cells["number"].value or "").strip().strip(".") or None


def _article_depth(article: str | None) -> int:
    match = re.match(r"\s*(\d+(?:\.\d+)*)", article or "")
    return len(match[1].split(".")) if match else 0


def _rows(drafts: list[_Draft]) -> tuple[SheetRow, ...]:
    _tree(drafts)
    parts = {
        draft.parent
        for draft in drafts
        if draft.parent is not None
        and _number(draft.cells) is not None
        and _article_depth(draft.cells["article"].value) == 1
    }
    parts &= {
        draft.row_no
        for draft in drafts
        if draft.parent is None and _strip(draft.cells["article"].value) is None
    }
    level: dict[int, int] = {}
    part_of: dict[int, int | None] = {}
    result: list[SheetRow] = []
    for draft in drafts:
        cells = draft.cells
        number = _number(cells)
        depth = level[draft.parent] + 1 if draft.parent is not None else 1
        inherited = part_of[draft.parent] if draft.parent is not None else None
        part = draft.row_no if draft.row_no in parts else inherited
        level[draft.row_no] = depth
        part_of[draft.row_no] = part
        result.append(
            SheetRow(
                row_no=draft.row_no,
                kind="section" if number else "work",
                number=number,
                article=_strip(cells["article"].value),
                title=(cells["title"].value or "").strip(),
                unit=_strip(cells["unit"].value),
                quantity=parse_number(cells["quantity"].value),
                quantity_text=draft.quantity_text,
                comment=_strip(cells["comment"].value),
                parent=draft.parent,
                level=depth,
                part=part,
                cells=cells,
            )
        )
    return tuple(result)


def _position(ref: str) -> tuple[int, int]:
    """«C12» → (строка, столбец)."""
    letters = ref.rstrip("0123456789")
    return int(ref[len(letters) :]), column_index_from_string(letters)


def _read(
    data: bytes,
    sheet_name: str,
    header_row: int,
    columns: Mapping[Column, int],
    prices: range,
    scan: _SheetScan,
) -> tuple[tuple[SheetRow, ...], list[str], int]:
    used = frozenset(columns.values())
    width = max([*used, *prices])
    anchors = {(row, col): ref for row, col, ref in _expand(scan.merges, used, scan.last_row)}
    grouped = {(row, col) for row, col, _ in _expand(scan.grouped, used, scan.last_row)}
    # Объединения в несколько строк: значение нижних строк — у левой верхней ячейки.
    tops = {ref: _position(ref) for (row, _), ref in anchors.items() if _position(ref)[0] != row}
    top_rows: dict[int, list[tuple[str, int]]] = {}
    for ref, (row, col) in tops.items():
        top_rows.setdefault(row, []).append((ref, col))
    top_cells: dict[str, tuple] = {}
    drafts: list[_Draft] = []
    lots: list[str] = []
    priced = 0
    books = [
        openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=data_only)
        for data_only in (True, False)
    ]
    try:
        values, formulas = (
            book[sheet_name].iter_rows(min_row=header_row + 1, max_row=scan.last_row, max_col=width)
            if scan.last_row > header_row
            else iter(())
            for book in books
        )
        for row_no, (row, formula_row) in enumerate(
            zip(values, formulas, strict=True), header_row + 1
        ):
            # Левая верхняя запоминается до пропуска: её строка может быть пропущена.
            for ref, col in top_rows.get(row_no, ()):
                if col <= width:
                    top_cells[ref] = (row[col - 1], formula_row[col - 1], (row_no, col) in grouped)
            title_cell = row[columns["title"] - 1]
            title = (_text(title_cell.value) or "").strip()
            if not title or title.casefold() == _MATERIALS:
                continue
            if title.casefold().startswith(_LOT_PREFIX):
                lots.append(title)
                continue
            cells: dict[Column, SheetCell] = {}
            raw: dict[Column, object] = {}
            for name, col in columns.items():
                ref = anchors.get((row_no, col), f"{get_column_letter(col)}{row_no}")
                below = name != "title" and ref in tops and tops[ref][0] != row_no
                if below:
                    value_cell, formula_cell, is_grouped = top_cells.get(ref, (None, None, False))
                    # Номер вниз не переносится: строка под разделом стала бы вторым разделом.
                    if name == "number":
                        value_cell = None
                else:
                    value_cell, formula_cell = row[col - 1], formula_row[col - 1]
                    is_grouped = (row_no, col) in grouped
                cell = SheetCell(ref, None, False)
                if value_cell is not None:
                    is_quantity = name in ("quantity", "offered_quantity")
                    cell = _cell(
                        value_cell, formula_cell, ref, is_quantity=is_quantity, grouped=is_grouped
                    )
                    raw[name] = value_cell.value
                # Править объединённую ячейку вправе только строка, где она стоит.
                cells[name] = replace(cell, is_formula=True) if below else cell
            source = _text(raw.get("quantity"))
            number = parse_number(source)
            if number is not None and not isinstance(raw["quantity"], str):
                source = number_text(number)
            drafts.append(_Draft(row_no, cells, source or cells["quantity"].value))
            priced += any(_positive(row[col - 1].value) for col in prices)
    finally:
        for book in books:
            book.close()
    return _rows(drafts), lots, priced


def _positive(value: object) -> bool:
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        return False
    number = parse_number(value) if isinstance(value, str) else Decimal(repr(value))
    return number is not None and number.is_finite() and number > 0


def parse_sheet(data: bytes, sheet_name: str | None) -> ParsedSheet:
    """Раскладка и строки ведомости.

    Raises:
        SheetFileError: файл не принят.
    """
    archive = open_archive(data)
    try:
        book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        try:
            headers = {sheet.title: _header(sheet) for sheet in book.worksheets}
        finally:
            book.close()
        suitable = [name for name, found in headers.items() if isinstance(found, tuple)]
        if sheet_name is None:
            if len(suitable) > 1:
                raise SheetFileError("sheet_choice", {"sheets": suitable})
            if not suitable:
                missing = next((found for found in headers.values() if found), _REQUIRED[0][1])
                raise SheetFileError("column_missing", {"column": missing})
            sheet_name = suitable[0]
        elif sheet_name not in headers:
            raise SheetFileError("sheet_choice", {"sheets": suitable})
        elif sheet_name not in suitable:
            raise SheetFileError(
                "column_missing", {"column": headers[sheet_name] or _REQUIRED[0][1]}
            )
        header_row, header, below = headers[sheet_name]
        columns = _columns(header, below)
        scan = _scan_sheet(archive, sheet_path(archive, sheet_name))
        rows, lots, priced = _read(
            data, sheet_name, header_row, columns, _price_columns(header), scan
        )
    except SheetFileError:
        raise
    except Exception as exc:  # openpyxl и XML отказывают самыми разными типами
        raise SheetFileError("not_xlsx") from exc
    layout = {
        "header_row": header_row,
        "columns": {name: get_column_letter(col) for name, col in columns.items()},
        "lot": ", ".join(lots) or None,
        "looks_like_offer": priced >= _OFFER_ROWS,
    }
    return ParsedSheet(sheet_name=sheet_name, layout=layout, rows=rows)


# --- Хранение ---------------------------------------------------------------


def rows_to_json(rows: Sequence[SheetRow]) -> list[dict]:
    return [
        {
            "row_no": row.row_no,
            "kind": row.kind,
            "number": row.number,
            "article": row.article,
            "title": row.title,
            "unit": row.unit,
            "quantity": None if row.quantity is None else str(row.quantity),
            "quantity_text": row.quantity_text,
            "comment": row.comment,
            "parent": row.parent,
            "level": row.level,
            "part": row.part,
            "cells": {
                name: {"ref": cell.ref, "value": cell.value, "is_formula": cell.is_formula}
                for name, cell in row.cells.items()
            },
        }
        for row in rows
    ]


def rows_from_json(data: Sequence[dict]) -> tuple[SheetRow, ...]:
    return tuple(
        SheetRow(
            **{key: value for key, value in item.items() if key not in ("quantity", "cells")},
            quantity=None if item["quantity"] is None else Decimal(item["quantity"]),
            cells={name: SheetCell(**cell) for name, cell in item["cells"].items()},
        )
        for item in data
    )
