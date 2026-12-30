"""Исправленный файл и список правок (спека проверки ведомости §3.4)."""
import io
import random
import re
import zipfile
from datetime import datetime

import openpyxl
import pytest

from services.sheet_decisions import CellEdit
from services.sheet_file import apply_edits, changes_book, is_editable
from services.sheet_parse import parse_sheet
from tests.sheet_files import CALC_PR, STYLE, F, S, W, book, sheet_cells, xlsx, zip_parts

SHEET = "xl/worksheets/sheet1.xml"
BOOK = "xl/workbook.xml"


def parts(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def cells(data: bytes, sheet="Лист1") -> dict[str, object]:
    ws = openpyxl.load_workbook(io.BytesIO(data))[sheet]
    return {c.coordinate: c.value for row in ws.iter_rows() for c in row if c.value is not None}


def edit(ref, after, column="title", before=None, note=None):
    return CellEdit(int(re.sub(r"\D", "", ref)), column, ref, before, after, note)


def source(**kwargs):
    return book(S("1", "Стены"), W("Кладк", "м3", F("100", 100)), W("Сетка"), **kwargs)


def differing(before: bytes, after: bytes) -> set[str]:
    a, b = cells(before), cells(after)
    return {ref for ref in a.keys() | b.keys() if a.get(ref) != b.get(ref)}


def test_is_editable():
    row = parse_sheet(book(W("Кладк", "м3", F("A1", 1))), None).rows[0]
    assert is_editable(row, "title")
    assert not is_editable(row, "quantity")
    bare = parse_sheet(book(W("Кладк"), offered=False), None).rows[0]
    assert not is_editable(bare, "offered_quantity")


def test_only_named_cells_change_and_other_parts_are_byte_equal():
    data = source()
    result = apply_edits(data, "Лист1", [edit("D13", "Кладка")])
    assert differing(data, result) == {"D13"}
    before, after = parts(data), parts(result)
    assert before.keys() == after.keys()
    assert {name for name in before if before[name] != after[name]} == {SHEET}


def test_no_edits_returns_the_source():
    data = source()
    assert apply_edits(data, "Лист1", []) == data


def test_quantity_edit_writes_a_number_and_asks_full_recalculation():
    data = source()
    result = apply_edits(
        data,
        "Лист1",
        [edit("H13", "12.5", "quantity"), edit("J13", "12.5", "offered_quantity")],
    )
    assert differing(data, result) == {"H13", "J13"}
    assert cells(result)["H13"] == 12.5 and cells(result)["J13"] == 12.5
    before, after = parts(data), parts(result)
    assert {name for name in before if before[name] != after[name]} == {SHEET, BOOK}
    stripped = after[BOOK].replace(b' fullCalcOnLoad="1"', b"")
    assert stripped == before[BOOK]
    assert after[BOOK].count(b'fullCalcOnLoad="1"') == 1
    assert b'<calcPr iterateCount="100"' in after[BOOK]


def test_existing_full_calc_flag_is_not_duplicated():
    data = source(calc_pr='<calcPr fullCalcOnLoad="0"/>')
    result = apply_edits(data, "Лист1", [edit("H13", "2", "quantity")])
    assert b'<calcPr fullCalcOnLoad="1"/>' in parts(result)[BOOK]


@pytest.mark.parametrize("tail", ["", "<definedNames/>"], ids=["after_sheets", "after_names"])
def test_missing_calc_pr_is_added_in_schema_order(tail):
    pieces = parts(source(calc_pr=None))
    pieces[BOOK] = pieces[BOOK].replace(b"</sheets>", f"</sheets>{tail}<extLst/>".encode())
    result = apply_edits(zip_parts(pieces), "Лист1", [edit("H13", "2", "quantity")])
    text = parts(result)[BOOK]
    before = tail.encode() or b"</sheets>"
    assert before + b'<calcPr fullCalcOnLoad="1"/><extLst/>' in text
    assert cells(result)["H13"] == 2


@pytest.mark.parametrize("calc_pr", [CALC_PR, None])
def test_text_edit_does_not_touch_the_workbook(calc_pr):
    data = source(calc_pr=calc_pr)
    result = apply_edits(data, "Лист1", [edit("D13", "Кладка")])
    assert parts(result)[BOOK] == parts(data)[BOOK]


@pytest.mark.parametrize(
    "text",
    ["a < b & c > d", 'кавычки "двойные" и \'одинарные\'', "две\nстроки", "  по краям  ", "1.2"],
)
def test_text_reads_back_as_written(text):
    result = apply_edits(source(), "Лист1", [edit("D13", text)])
    assert cells(result)["D13"] == text
    assert parse_sheet(result, None).rows[1].cells["title"].value == text


def test_style_of_the_cell_is_kept():
    result = apply_edits(source(), "Лист1", [edit("D13", "Кладка"), edit("H13", "2", "quantity")])
    ws = openpyxl.load_workbook(io.BytesIO(result))["Лист1"]
    assert ws["D13"].style_id and ws["H13"].style_id
    assert re.search(rb'<c r="D13" s="%d" t="inlineStr">' % STYLE, parts(result)[SHEET])
    assert f'<c r="H13" s="{STYLE}"><v>2</v></c>'.encode() in parts(result)[SHEET]


def test_cell_absent_in_the_file_is_added_in_column_order():
    data = source()
    result = apply_edits(data, "Лист1", [edit("F13", "пояснение"), edit("T13", "хвост")])
    assert differing(data, result) == {"F13", "T13"}
    row = re.search(rb'<row r="13">.*?</row>', parts(result)[SHEET])[0]
    refs = re.findall(rb'<c r="([A-Z]+)13"', row)
    assert refs == [b"A", b"D", b"F", b"G", b"H", b"J", b"T"]


def test_self_closed_cell_is_replaced():
    data = book(W("Кладк", comment=""))
    result = apply_edits(data, "Лист1", [edit("F12", "да")])
    assert differing(data, result) == {"F12"}


def test_sheet_is_chosen_by_relations_not_by_file_name():
    data = xlsx(
        {"Обложка": {"D12": "обложка"}, "Ведомость": sheet_cells([W("Кладк")])},
        files=["sheet2.xml", "sheet1.xml"],
    )
    result = apply_edits(data, "Ведомость", [edit("D12", "Кладка")])
    assert cells(result, "Ведомость")["D12"] == "Кладка"
    assert cells(result, "Обложка")["D12"] == "обложка"


@pytest.mark.parametrize(
    "formula",
    [
        F("50*2", 100),
        F("A1", 100),
        F("100", 100, t="shared", ref="H12:H13", si=0),
        F("100", 100, t="array", ref="H12:H12"),
    ],
    ids=["expression", "reference", "shared", "array"],
)
def test_calculation_is_never_overwritten(formula):
    data = book(W("Кладк", "м3", formula))
    result = apply_edits(data, "Лист1", [edit("H12", "7", "quantity")])
    assert parts(result)[SHEET] == parts(data)[SHEET]


def test_array_member_without_formula_element_is_not_overwritten():
    data = book(W("А", quantity=F("B1:B2", 1, t="array", ref="H12:H13")), W("Б", quantity=2))
    result = apply_edits(data, "Лист1", [edit("H13", "7", "quantity")])
    assert parts(result)[SHEET] == parts(data)[SHEET]


def test_dependent_total_formula_is_left_in_place():
    data = book(W("Кладк", "м3", F("100", 100), price=100), W("Итог", quantity=F("H12*K12", 10000)))
    result = apply_edits(data, "Лист1", [edit("H12", "12.5", "quantity")])
    assert cells(result)["H13"] == "=H12*K12"


def test_round_trip_of_random_edits_changes_exactly_those_cells():
    items = [S("1", "Стены"), S("1.1", "Низ", article="1. Подготовка")]
    items += [W(f"Работа {n}", "м2", 10 + n, comment=None if n % 3 else "есть") for n in range(30)]
    data = book(*items)
    original = parse_sheet(data, None).rows
    editable = [
        (row.row_no, column, cell.ref)
        for row in original
        for column, cell in row.cells.items()
        if is_editable(row, column)
    ]
    words = ["а", "<b>", "&amp;", '"', "'", " ", "\n", "]]>", "я", "7"]
    rng = random.Random(20261230)
    for _ in range(25):
        edits = []
        for row_no, column, ref in rng.sample(editable, rng.randint(1, 15)):
            if column in ("quantity", "offered_quantity"):
                after = str(rng.randint(1000, 10**9))
            else:
                after = "x" + "".join(rng.choice(words) for _ in range(rng.randint(1, 8))) + "x"
            edits.append(CellEdit(row_no, column, ref, None, after, None))
        fixed = parse_sheet(apply_edits(data, "Лист1", edits), None).rows
        assert [row.row_no for row in fixed] == [row.row_no for row in original]
        changed = {
            (a.row_no, column): b.cells[column].value
            for a, b in zip(original, fixed, strict=True)
            for column in a.cells
            if a.cells[column].value != b.cells[column].value
        }
        assert changed == {(e.row_no, e.column): e.after for e in edits}


CHAIN = "xl/calcChain.xml"


def _with_calc_chain(data: bytes) -> bytes:
    """Как у книги, сохранённой Excel: перечень ячеек с формулами отдельной частью."""
    pieces = parts(data)
    pieces[CHAIN] = b'<calcChain><c r="H12" i="1"/></calcChain>'
    return zip_parts(pieces)


@pytest.mark.parametrize(
    ("chain", "written"),
    [(True, b"<f>12.5</f><v>12.5</v>"), (False, b"<v>12.5</v>")],
    ids=["excel_saved", "no_calc_chain"],
)
def test_constant_formula_stays_a_formula_only_where_excel_lists_it(chain, written):
    # Убрать формулу у ячейки из calcChain нельзя: Excel такую книгу не открывает.
    data = book(W("Кладк", "м3", F("100", 100)))
    data = _with_calc_chain(data) if chain else data
    result = apply_edits(data, "Лист1", [edit("H12", "12.5", "quantity")])
    assert f'<c r="H12" s="{STYLE}">'.encode() + written + b"</c>" in parts(result)[SHEET]
    cell = parse_sheet(result, None).rows[0].cells["quantity"]
    assert (cell.value, cell.is_formula) == ("12.5", False)
    assert parts(result).get(CHAIN) == parts(data).get(CHAIN)


def test_text_is_never_written_over_a_formula_of_one_number():
    data = book(S(F("1.1", 1.1), "Подготовка"))
    result = apply_edits(data, "Лист1", [edit("B12", "2.2", "number")])
    assert parts(result)[SHEET] == parts(data)[SHEET]


def test_plain_number_stays_a_number_with_calc_chain():
    data = _with_calc_chain(book(W("Кладк", "м3", 100)))
    result = apply_edits(data, "Лист1", [edit("H12", "12.5", "quantity")])
    assert f'<c r="H12" s="{STYLE}"><v>12.5</v></c>'.encode() in parts(result)[SHEET]


# --- список правок -----------------------------------------------------------


def test_changes_book():
    edits = [
        CellEdit(13, "quantity", "H13", "100", "7", "offered_is_formula"),
        CellEdit(14, "quantity", "H14", None, "5", None),
        CellEdit(14, "offered_quantity", "J14", "1", "5", None),
        CellEdit(15, "title", "D15", "=1+1", "=HYPERLINK(1)", None),
    ]
    authors = {
        (13, "quantity"): ("Иванова", datetime(2026, 12, 30, 9, 5)),
        (14, "quantity"): ("Петров", datetime(2026, 12, 31, 18, 0)),
    }
    ws = openpyxl.load_workbook(io.BytesIO(changes_book(edits, authors))).active
    values = [[cell.value or "" for cell in row] for row in ws.iter_rows()]
    assert values[0] == ["Строка", "Графа", "Было", "Стало", "Кто", "Когда", "Пометка"]
    assert values[1] == [
        13,
        "Общее кол-во",
        "100",
        "7",
        "Иванова",
        "30.12.2026 09:05",
        "графа считается формулой, проверьте",
    ]
    assert values[2][4:6] == ["Петров", "31.12.2026 18:00"]
    assert values[3][1] == "Предлагаемое количество"
    assert values[3][4] == "Петров"
    assert values[4] == [15, "Наименование работ", "=1+1", "=HYPERLINK(1)", "", "", ""]
    assert [ws["C5"].data_type, ws["D5"].data_type] == ["s", "s"]


def test_sheet_in_a_legacy_encoding_is_rewritten_as_utf8():
    pieces = parts(book(W("Кладк", comment="старое")))
    sheet = pieces[SHEET].decode().replace('encoding="UTF-8"', 'encoding="windows-1251"')
    sheet = sheet.replace("</sheetData>", "</sheetData><!-- лист -->")
    pieces[SHEET] = sheet.encode("cp1251")
    result = apply_edits(zip_parts(pieces), "Лист1", [edit("D12", "Кладка")])
    assert cells(result)["D12"] == "Кладка"
    assert "<!-- лист -->" in parts(result)[SHEET].decode("utf-8")


def test_row_under_a_merged_article_does_not_rewrite_the_anchor():
    data = xlsx(
        {"Лист1": sheet_cells([S("1", "Первый", article="1.1. Ограждение"), S("2", "Второй")])},
        merges=["C12:C13"],
    )
    rows = parse_sheet(data, None).rows
    assert [is_editable(row, "article") for row in rows] == [True, False]
