"""Исправленный файл ведомости и список правок (спека проверки ведомости §3.4).

Файл правится на уровне XML: меняются только названные ячейки и, при правке объёма,
`calcPr` книги. openpyxl пересохранил бы всю книгу.
"""
from __future__ import annotations

import codecs
import io
import re
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING
from xml.parsers import expat
from xml.sax.saxutils import escape, quoteattr

import openpyxl
from openpyxl.styles import Alignment, Font
from openpyxl.utils.cell import column_index_from_string, get_column_letter, range_boundaries

from services.sheet_parse import (
    CONSTANT_RE,
    Column,
    SheetRow,
    open_archive,
    parse_number,
    sheet_path,
    workbook_path,
)

if TYPE_CHECKING:  # sheet_decisions импортирует отсюда is_editable
    from services.sheet_decisions import CellEdit

_QUANTITY = ("quantity", "offered_quantity")
#: Узлы книги, после последнего из которых по схеме стоит `calcPr`.
_BEFORE_CALC = ("sheets", "functionGroups", "externalReferences", "definedNames")
_LABELS = {
    "number": "№ раздела",
    "article": "Статья",
    "title": "Наименование работ",
    "unit": "Ед. изм",
    "quantity": "Общее кол-во",
    "offered_quantity": "Предлагаемое количество",
    "comment": "Комментарий",
}
_NOTES = {"offered_is_formula": "графа считается формулой, проверьте"}


def is_editable(row: SheetRow, column: Column) -> bool:
    """Можно ли править графу строки: расчётная формула не меняется никогда."""
    cell = row.cells.get(column)
    return cell is not None and not cell.is_formula


# --- Положения узлов в XML --------------------------------------------------


@dataclass
class _Node:
    name: str
    attrs: dict
    start: int
    end: int = 0
    empty: bool = False  # `<tag/>`
    children: list[_Node] = field(default_factory=list)
    text: str = ""

    @property
    def local(self) -> str:
        return self.name.rsplit(":", 1)[-1]


def _utf8(xml: bytes) -> bytes:
    """Вставки пишутся в UTF-8, поэтому часть в другой кодировке перекодируется целиком."""
    if xml[:2] in (b"\xff\xfe", b"\xfe\xff"):
        encoding = "utf-16"
    else:
        declared = re.match(rb"""(?:\xef\xbb\xbf)?<\?xml[^>]*encoding=["']([\w.-]+)""", xml)
        encoding = declared[1].decode() if declared else "utf-8"
    if codecs.lookup(encoding).name in ("utf-8", "ascii"):
        return xml
    text = xml.decode(encoding)
    return re.sub(r"""encoding=(["'])[^"']*\1""", 'encoding="UTF-8"', text, count=1).encode()


def _tag_end(xml: bytes, start: int) -> int:
    """Позиция за `>` тега, начавшегося в `start`; `>` внутри значений не в счёт."""
    quote = 0
    for index in range(start + 1, len(xml)):
        char = xml[index]
        if quote:
            if char == quote:
                quote = 0
        elif char in b"\"'":
            quote = char
        elif char == ord(">"):
            return index + 1
    raise ValueError("тег не закрыт")


def _tree(xml: bytes) -> _Node:
    """Дерево узлов с байтовыми границами каждого."""
    parser = expat.ParserCreate()
    stack: list[_Node] = []
    root: list[_Node] = []

    def start(name: str, attrs: dict) -> None:
        node = _Node(name, attrs, parser.CurrentByteIndex)
        if stack:
            stack[-1].children.append(node)
        else:
            root.append(node)
        stack.append(node)

    def end(_name: str) -> None:
        node = stack.pop()
        head = _tag_end(xml, node.start)
        if xml[head - 2 : head] == b"/>":
            node.empty, node.end = True, head
        else:
            node.end = _tag_end(xml, parser.CurrentByteIndex)

    def data(text: str) -> None:
        if stack and stack[-1].local == "f":
            stack[-1].text += text

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = data
    parser.Parse(xml, True)
    return root[0]


def _splice(xml: bytes, changes: Sequence[tuple[int, int, str]]) -> bytes:
    """Замены кусков, заданных границами, в исходных байтах."""
    result, position = [], 0
    for start, end, text in sorted(changes, key=lambda change: (change[0], change[1])):
        result += [xml[position:start], text.encode("utf-8")]
        position = end
    return b"".join([*result, xml[position:]])


def _open_tag(name: str, attrs: Mapping[str, str]) -> str:
    return f"<{name}" + "".join(f" {key}={quoteattr(value)}" for key, value in attrs.items())


# --- Лист -------------------------------------------------------------------


def _cell_xml(
    prefix: str, attrs: Mapping[str, str], edit: CellEdit, *, formula: bool = False
) -> str:
    kept = {key: value for key, value in attrs.items() if key != "t"}
    head = _open_tag(f"{prefix}c", kept)
    number = parse_number(edit.after) if edit.column in _QUANTITY else None
    if number is not None:
        kept_formula = f"<{prefix}f>{edit.after}</{prefix}f>" if formula else ""
        return f"{head}>{kept_formula}<{prefix}v>{edit.after}</{prefix}v></{prefix}c>"
    text = escape(edit.after).replace("\r", "&#13;")
    return (
        f'{head} t="inlineStr"><{prefix}is><{prefix}t xml:space="preserve">'
        f"{text}</{prefix}t></{prefix}is></{prefix}c>"
    )


def _is_calculation(cell: _Node, column: Column) -> bool:
    """Как при разборе: формула из одного числа — константа только у количества."""
    for child in cell.children:
        if child.local == "f":
            grouped = child.attrs.get("t") in ("shared", "array", "dataTable")
            constant = column in _QUANTITY and CONSTANT_RE.fullmatch(child.text) is not None
            return grouped or not constant
    return False


def _split_ref(ref: str) -> tuple[int, int]:
    letters = ref.rstrip("0123456789")
    return int(ref[len(letters) :]), column_index_from_string(letters)


def _patch_sheet(xml: bytes, edits: Sequence[CellEdit], *, listed: bool) -> bytes:
    """`listed` — у книги есть `calcChain`. Excel не открывает книгу, где ячейка из
    этого перечня осталась без формулы, поэтому константа остаётся формулой из числа:
    прочие части архива менять нельзя."""
    root = _tree(xml)
    prefix = root.name[: -len("worksheet")]
    data = next(node for node in root.children if node.local == "sheetData")

    rows: dict[int, _Node] = {}
    cells: dict[tuple[int, int], _Node] = {}
    cells_of: dict[int, list[tuple[int, _Node]]] = {}
    arrays: list[str] = []
    row_no = 0
    for row in data.children:
        row_no = int(row.attrs.get("r", row_no + 1))
        rows[row_no] = row
        column = 0
        for cell in row.children:
            ref = cell.attrs.get("r")
            column = _split_ref(ref)[1] if ref else column + 1
            cells[(row_no, column)] = cell
            cells_of.setdefault(row_no, []).append((column, cell))
            arrays += [
                f.attrs["ref"]
                for f in cell.children
                if f.local == "f" and f.attrs.get("t") in ("array", "dataTable") and "ref" in f.attrs
            ]
    boxes = [range_boundaries(ref) for ref in arrays]

    wanted = {_split_ref(edit.ref): edit for edit in edits}
    changes: list[tuple[int, int, str]] = []
    missing: dict[int, list[tuple[int, str]]] = {}
    for (number, column), edit in wanted.items():
        cell = cells.get((number, column))
        if any(a <= column <= c and b <= number <= d for a, b, c, d in boxes):
            continue  # формула массива: расчёт не трогаем
        if cell is None:
            attrs = {"r": f"{get_column_letter(column)}{number}"}
            missing.setdefault(number, []).append((column, _cell_xml(prefix, attrs, edit)))
        elif not _is_calculation(cell, edit.column):
            formula = listed and any(child.local == "f" for child in cell.children)
            text = _cell_xml(prefix, cell.attrs, edit, formula=formula)
            changes.append((cell.start, cell.end, text))

    new_rows: list[tuple[int, str]] = []
    for number, added in sorted(missing.items()):
        row = rows.get(number)
        added.sort()
        if row is None:
            body = "".join(text for _, text in added)
            new_rows.append((number, f'<{prefix}row r="{number}">{body}</{prefix}row>'))
        elif row.empty:
            body = "".join(text for _, text in added)
            head = _open_tag(row.name, row.attrs)
            changes.append((row.start, row.end, f"{head}>{body}</{row.name}>"))
        else:
            at: dict[int, str] = {}
            for column, text in added:
                after = next(
                    (cell.start for c, cell in cells_of.get(number, []) if c > column),
                    xml.rindex(b"</", row.start, row.end),
                )
                at[after] = at.get(after, "") + text
            changes += [(position, position, text) for position, text in at.items()]

    if new_rows:
        if data.empty:
            body = "".join(text for _, text in new_rows)
            changes.append((data.start, data.end, f"<{data.name}>{body}</{data.name}>"))
        else:
            at = {}
            for number, text in new_rows:
                after = next(
                    (row.start for r, row in sorted(rows.items()) if r > number),
                    xml.rindex(b"</", data.start, data.end),
                )
                at[after] = at.get(after, "") + text
            changes += [(position, position, text) for position, text in at.items()]
    return _splice(xml, changes)


# --- Книга ------------------------------------------------------------------


def _full_calc(xml: bytes) -> bytes:
    """`fullCalcOnLoad="1"` у `calcPr`; нет узла — добавляется на место по схеме."""
    root = _tree(xml)
    prefix = root.name[: -len("workbook")]
    calc = next((node for node in root.children if node.local == "calcPr"), None)
    if calc is None:
        position = max(node.end for node in root.children if node.local in _BEFORE_CALC)
        return _splice(xml, [(position, position, f'<{prefix}calcPr fullCalcOnLoad="1"/>')])
    head = _open_tag(calc.name, calc.attrs | {"fullCalcOnLoad": "1"})
    end = _tag_end(xml, calc.start)
    return _splice(xml, [(calc.start, end, head + ("/>" if calc.empty else ">"))])


def apply_edits(data: bytes, sheet_name: str, edits: Sequence[CellEdit]) -> bytes:
    """Исходный файл с названными ячейками. Без правок — те же байты."""
    if not edits:
        return data
    source = open_archive(data)
    sheet = sheet_path(source, sheet_name)
    book = workbook_path(source)
    recalc = any(edit.column in _QUANTITY for edit in edits)
    listed = any(name.rsplit("/", 1)[-1] == "calcChain.xml" for name in source.namelist())
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as target:
        for info in source.infolist():
            content = source.read(info)
            if info.filename == sheet:
                content = _patch_sheet(_utf8(content), edits, listed=listed)
            elif info.filename == book and recalc:
                content = _full_calc(_utf8(content))
            copy = zipfile.ZipInfo(info.filename, info.date_time)
            copy.compress_type = info.compress_type
            copy.external_attr = info.external_attr
            target.writestr(copy, content)
    return buffer.getvalue()


# --- Список правок ----------------------------------------------------------


def changes_book(
    edits: Sequence[CellEdit], authors: Mapping[tuple[int, Column], tuple[str, datetime]]
) -> bytes:
    """Книга со списком правок: строка, графа, было, стало, кто и когда."""
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = "Правки"
    sheet.append(["Строка", "Графа", "Было", "Стало", "Кто", "Когда", "Пометка"])
    for cell in sheet[1]:
        cell.font = Font(bold=True)
    for edit in edits:
        # «Предлагаемое количество» решения не имеет: автор — у объёма той же строки.
        author = authors.get((edit.row_no, edit.column))
        if author is None and edit.column == "offered_quantity":
            author = authors.get((edit.row_no, "quantity"))
        name, when = (author[0], author[1].strftime("%d.%m.%Y %H:%M")) if author else ("", "")
        values = [
            _LABELS[edit.column],
            edit.before or "",
            edit.after,
            name,
            when,
            _NOTES.get(edit.note, ""),
        ]
        sheet.append([edit.row_no, *values])
        for cell in sheet[sheet.max_row][1:]:
            cell.data_type = "s"  # текст из чужого файла не должен стать формулой
            cell.alignment = Alignment(wrap_text=True, vertical="top")
    for letter, width in zip("ABCDEFG", (8, 24, 50, 50, 24, 18, 36), strict=True):
        sheet.column_dimensions[letter].width = width
    buffer = io.BytesIO()
    book.save(buffer)
    return buffer.getvalue()
