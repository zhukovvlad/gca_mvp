"""Вымышленные ведомости тендера: .xlsx собирается по частям, чтобы тесту были
доступны общие и массивные формулы, объединения и отсутствие `calcPr`."""
from __future__ import annotations

import io
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from xml.sax.saxutils import escape, quoteattr

from openpyxl.utils.cell import column_index_from_string

_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_PKG_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
#: У всех ячеек фикстуры один непустой стиль: по нему видно, что правка его не сняла.
STYLE = 1
CALC_PR = '<calcPr iterateCount="100" refMode="A1" iterate="false"/>'


@dataclass(frozen=True)
class F:
    """Формула с сохранённым значением."""

    text: str
    cached: object = None
    t: str | None = None
    ref: str | None = None
    si: int | None = None


@dataclass(frozen=True)
class S:
    number: str
    title: str
    article: str | None = None
    unit: object = None
    comment: object = None
    quantity: object = None


@dataclass(frozen=True)
class W:
    title: object
    unit: object = "шт"
    quantity: object = 5
    comment: object = None
    offered: object = ...  # по умолчанию — то же число, что в объёме
    price: object = None


def sheet_cells(
    items: Sequence[S | W],
    *,
    header_row: int = 10,
    offered: bool = True,
    headers: Mapping[str, str | None] | None = None,
) -> dict[str, object]:
    """Ячейки листа: шапка в две строки и строки ведомости с `header_row + 2`."""
    head = {
        "A": "№ п/п",
        "B": "№ раздела",
        "C": "Статья СМР",
        "D": "Наименование работ",
        "F": "Комментарий",
        "G": "Ед. изм ",
        "H": "Общее кол-во",
        "K": "Цена за ед. изм., RUB",
        "O": "Стоимость всего, RUB",
        "T": "Комментарий участника",
    } | dict(headers or {})
    cells: dict[str, object] = {"A2": "Предмет тендера:", "D2": "Вымышленный тендер"}
    cells.update({f"{col}{header_row}": text for col, text in head.items() if text})
    below = header_row + 1
    cells.update({f"K{below}": "Материалы", f"L{below}": "СМР", f"N{below}": "Всего"})
    cells[f"O{below}"] = "Материалы"
    if offered:
        cells[f"J{below}"] = "Предлагаемое количество"
    for row_no, item in enumerate(items, header_row + 2):
        cells[f"A{row_no}"] = str(row_no)
        if isinstance(item, S):
            values = {
                "B": item.number,
                "C": item.article,
                "D": item.title,
                "F": item.comment,
                "G": item.unit,
                "H": item.quantity,
            }
        else:
            values = {
                "D": item.title,
                "F": item.comment,
                "G": item.unit,
                "H": item.quantity,
                "K": item.price,
            }
            if offered:
                values["J"] = item.quantity if item.offered is ... else item.offered
        cells.update({f"{col}{row_no}": v for col, v in values.items() if v is not None})
    return cells


def _split(ref: str) -> tuple[int, int]:
    letters = ref.rstrip("0123456789")
    return int(ref[len(letters) :]), column_index_from_string(letters)


def _cell(ref: str, value: object, strings: list[str]) -> str:
    head = f'<c r="{ref}" s="{STYLE}"'
    if value == "":
        return head + "/>"
    if isinstance(value, F):
        attrs = "".join(
            f' {name}="{v}"'
            for name, v in (("t", value.t), ("ref", value.ref), ("si", value.si))
            if v is not None
        )
        formula = f"<f{attrs}>{escape(value.text)}</f>" if value.text else f"<f{attrs}/>"
        if value.cached is None:
            return f"{head}>{formula}</c>"
        if isinstance(value.cached, str):
            return f'{head} t="str">{formula}<v>{escape(value.cached)}</v></c>'
        return f"{head}>{formula}<v>{value.cached}</v></c>"
    if isinstance(value, str):
        strings.append(value)
        return f'{head} t="s"><v>{len(strings) - 1}</v></c>'
    return f"{head}><v>{value}</v></c>"


def _worksheet(cells: Mapping[str, object], merges: Sequence[str], strings: list[str]) -> str:
    rows: dict[int, list[tuple[int, str, object]]] = {}
    for ref, value in cells.items():
        row, column = _split(ref)
        rows.setdefault(row, []).append((column, ref, value))
    body = "".join(
        f'<row r="{row}">'
        + "".join(_cell(ref, value, strings) for _, ref, value in sorted(rows[row]))
        + "</row>"
        for row in sorted(rows)
    )
    merged = "".join(f'<mergeCell ref="{ref}"/>' for ref in merges)
    if merged:
        merged = f'<mergeCells count="{len(merges)}">{merged}</mergeCells>'
    return f'<worksheet xmlns="{_NS}"><sheetData>{body}</sheetData>{merged}</worksheet>'


def _styles() -> str:
    xf = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>'
    bold = '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>'
    return (
        f'<styleSheet xmlns="{_NS}"><fonts count="1"><font><sz val="11"/></font></fonts>'
        '<fills count="1"><fill><patternFill/></fill></fills>'
        '<borders count="1"><border/></borders>'
        f'<cellStyleXfs count="1">{xf}</cellStyleXfs>'
        f'<cellXfs count="2">{xf}{bold}</cellXfs>'
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
        "</styleSheet>"
    )


def zip_parts(parts: Mapping[str, bytes | str]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, content)
    return buffer.getvalue()


def xlsx(
    sheets: Mapping[str, Mapping[str, object]],
    *,
    merges: Sequence[str] = (),
    calc_pr: str | None = CALC_PR,
    files: Sequence[str] | None = None,
) -> bytes:
    """Книга из листов. `merges` — объединения первого листа, `files` — имена частей."""
    names = list(files or [f"sheet{n}.xml" for n in range(1, len(sheets) + 1)])
    strings: list[str] = []
    parts: dict[str, str] = {}
    entries, relations, overrides = [], [], []
    main = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    for number, ((title, cells), name) in enumerate(zip(sheets.items(), names, strict=True), 1):
        parts[f"xl/worksheets/{name}"] = _worksheet(
            cells, merges if number == 1 else (), strings
        )
        entries.append(f'<sheet name={quoteattr(title)} sheetId="{number}" r:id="rId{number}"/>')
        relations.append(
            f'<Relationship Id="rId{number}" Type="{_REL_NS}/worksheet" '
            f'Target="worksheets/{name}"/>'
        )
        overrides.append(
            f'<Override PartName="/xl/worksheets/{name}" ContentType="{main}.worksheet+xml"/>'
        )
    relations.append(f'<Relationship Id="rId90" Type="{_REL_NS}/styles" Target="styles.xml"/>')
    relations.append(
        f'<Relationship Id="rId91" Type="{_REL_NS}/sharedStrings" Target="sharedStrings.xml"/>'
    )
    for part, kind in (
        ("workbook.xml", "sheet.main"),
        ("styles.xml", "styles"),
        ("sharedStrings.xml", "sharedStrings"),
    ):
        overrides.append(f'<Override PartName="/xl/{part}" ContentType="{main}.{kind}+xml"/>')
    items = "".join(f'<si><t xml:space="preserve">{escape(s)}</t></si>' for s in strings)
    header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    package = {
        "[Content_Types].xml": (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/'
            'vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            f'{"".join(overrides)}</Types>'
        ),
        "_rels/.rels": (
            f'<Relationships xmlns="{_PKG_NS}"><Relationship Id="rId1" '
            f'Type="{_REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>'
        ),
        "xl/workbook.xml": (
            f'<workbook xmlns="{_NS}" xmlns:r="{_REL_NS}"><bookViews><workbookView/></bookViews>'
            f'<sheets>{"".join(entries)}</sheets>{calc_pr or ""}</workbook>'
        ),
        "xl/_rels/workbook.xml.rels": (
            f'<Relationships xmlns="{_PKG_NS}">{"".join(relations)}</Relationships>'
        ),
        "xl/styles.xml": _styles(),
        "xl/sharedStrings.xml": f'<sst xmlns="{_NS}">{items}</sst>',
        **parts,
    }
    return zip_parts({name: header + text for name, text in package.items()})


def book(*items: S | W, **kwargs) -> bytes:
    """Книга из одного листа со строками ведомости."""
    options = {k: kwargs.pop(k) for k in ("header_row", "offered", "headers") if k in kwargs}
    return xlsx({"Лист1": sheet_cells(items, **options)}, **kwargs)
