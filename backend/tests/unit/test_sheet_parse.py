"""Разбор ведомости тендера (спека проверки ведомости §2)."""
import io
import json
import zipfile
from decimal import Decimal

import pytest

from services import sheet_parse
from services.sheet_parse import SheetFileError, parse_sheet, rows_from_json, rows_to_json
from tests.sheet_files import F, S, W, book, sheet_cells, xlsx, zip_parts

# Первая строка данных фикстуры: шапка в строке 10 и под ней подзаголовки.
FIRST = 12


def rows(*items, **kwargs):
    return parse_sheet(book(*items, **kwargs), None).rows


def parts(data) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def refused(data, name=None) -> SheetFileError:
    with pytest.raises(SheetFileError) as error:
        parse_sheet(data, name)
    return error.value


def test_two_parts_every_row_names_its_part():
    result = rows(
        S("1", "ПЕРВАЯ ЧАСТЬ"),
        S("1.1", "Подготовка", article="1. Подготовка"),
        W("Ограждение"),
        S("2", "ВТОРАЯ ЧАСТЬ"),
        S("2.1", "Котлован", article="2. Земля"),
        W("Выемка"),
    )
    assert [row.part for row in result] == [FIRST] * 3 + [FIRST + 3] * 3
    assert [row.level for row in result] == [1, 2, 3, 1, 2, 3]
    assert [row.parent for row in result] == [None, 12, 13, None, 15, 16]
    assert [row.kind for row in result] == ["section", "section", "work"] * 2


def test_sections_without_parts_have_no_part():
    result = rows(
        S("1", "Подготовка", article="1. Подготовка"),
        S("1.1", "Ограждение", article="1.1. Ограждение"),
        W("Забор"),
    )
    assert [row.part for row in result] == [None] * 3


def test_file_without_top_sections_is_read():
    result = rows(W("Забор"), W("Ворота"))
    assert [(row.kind, row.parent, row.part, row.level) for row in result] == [
        ("work", None, None, 1)
    ] * 2


def test_section_without_article_and_without_article_subsections_is_not_a_part():
    result = rows(S("1", "Разное"), S("1.1", "Мелочи", article="1.1. Мелочи"), W("Гвозди"))
    assert [row.part for row in result] == [None] * 3


def test_header_one_row_lower():
    parsed = parse_sheet(book(W("Забор"), header_row=11), None)
    assert parsed.layout["header_row"] == 11
    assert [(row.row_no, row.title) for row in parsed.rows] == [(13, "Забор")]


def test_header_below_sixty_rows_is_not_found():
    assert refused(book(W("Забор"), header_row=61)).code == "column_missing"


def test_participant_comment_is_not_the_comment_column():
    data = book(
        W("Забор", comment="важно"),
        headers={"E": "Комментарий участника", "T": None},
    )
    parsed = parse_sheet(data, None)
    assert parsed.layout["columns"]["comment"] == "F"
    assert parsed.rows[0].comment == "важно"


def test_offered_quantity_found_in_second_header_row():
    parsed = parse_sheet(book(W("Забор", quantity=7)), None)
    assert parsed.layout["columns"]["offered_quantity"] == "J"
    assert parsed.rows[0].cells["offered_quantity"].value == "7"


def test_file_without_offered_quantity_is_accepted():
    parsed = parse_sheet(book(W("Забор"), offered=False), None)
    assert "offered_quantity" not in parsed.layout["columns"]
    assert "offered_quantity" not in parsed.rows[0].cells


def test_two_suitable_sheets_ask_to_choose_and_named_sheet_is_read():
    data = xlsx({"Лот 1": sheet_cells([W("Забор")]), "Лот 2": sheet_cells([W("Ворота")])})
    error = refused(data)
    assert (error.code, error.details) == ("sheet_choice", {"sheets": ["Лот 1", "Лот 2"]})
    parsed = parse_sheet(data, "Лот 2")
    assert (parsed.sheet_name, parsed.rows[0].title) == ("Лот 2", "Ворота")


def test_only_suitable_sheet_is_taken_without_asking():
    data = xlsx({"Обложка": {"A1": "Тендер"}, "Ведомость": sheet_cells([W("Забор")])})
    assert parse_sheet(data, None).sheet_name == "Ведомость"


def test_unknown_sheet_name_lists_the_sheets():
    data = xlsx({"Лист1": sheet_cells([W("Забор")])})
    error = refused(data, "Лист9")
    assert (error.code, error.details) == ("sheet_choice", {"sheets": ["Лист1"]})


@pytest.mark.parametrize(
    ("column", "label"),
    [
        ("B", "№ раздела"),
        ("C", "Статья"),
        ("D", "Наименование работ"),
        ("F", "Комментарий"),
        ("G", "Ед. изм"),
        ("H", "Общее кол-во"),
    ],
)
def test_missing_column_is_named(column, label):
    error = refused(book(W("Забор"), headers={column: None}))
    assert (error.code, error.details) == ("column_missing", {"column": label})


@pytest.mark.parametrize(
    "data",
    [
        b"not an archive",
        zip_parts({"a.txt": "x"}),
        zip_parts({"_rels/.rels": "<broken"}),
    ],
)
def test_not_xlsx(data):
    assert refused(data).code == "not_xlsx"


def test_document_type_declaration_is_refused():
    pieces = parts(book(W("Забор")))
    sheet = pieces["xl/worksheets/sheet1.xml"].decode()
    declaration, _, body = sheet.partition("\n")
    pieces["xl/worksheets/sheet1.xml"] = (
        f'{declaration}\n<!DOCTYPE worksheet [<!ENTITY e SYSTEM "file:///etc/passwd">]>\n{body}'
    )
    assert refused(zip_parts(pieces)).code == "not_xlsx"


def test_unpacked_size_over_200_mb_is_refused_before_reading(monkeypatch):
    assert sheet_parse.MAX_UNPACKED_BYTES == 200 * 1024 * 1024
    data = zip_parts({"xl/big.bin": bytes(200 * 1024 * 1024 + 1)})
    monkeypatch.setattr(zipfile.ZipFile, "open", lambda *a, **k: pytest.fail("часть читали"))
    assert refused(data).code == "too_large"


def _long_book(last_row: int) -> bytes:
    cells = sheet_cells([])
    cells.update({f"D{n}": "Забор" for n in range(FIRST, last_row + 1)})
    return xlsx({"Лист1": cells})


def test_twenty_thousand_rows_are_read():
    assert len(parse_sheet(_long_book(20_000), None).rows) == 20_000 - FIRST + 1


def test_row_20001_is_refused_without_reading_the_sheet(monkeypatch):
    data = _long_book(20_001)
    monkeypatch.setattr(sheet_parse, "_read", lambda *a: pytest.fail("лист читали"))
    assert refused(data).code == "too_large"


def test_styled_empty_rows_do_not_count_as_rows():
    pieces = parts(book(W("Забор")))
    pieces["xl/worksheets/sheet1.xml"] = pieces["xl/worksheets/sheet1.xml"].replace(
        b"</sheetData>", b'<row r="1048576"><c r="A1048576" s="1"/></row></sheetData>'
    )
    assert len(parse_sheet(zip_parts(pieces), None).rows) == 1


def test_repeated_section_number_takes_the_last_section_above():
    result = rows(
        S("1", "Первый"),
        S("1.1", "Полы первого"),
        S("1", "Второй"),
        S("1.1", "Полы второго"),
        W("Стяжка"),
        S("1.1.1", "Плитка"),
    )
    assert [row.parent for row in result] == [None, 12, None, 14, 15, 15]


def test_materials_and_blank_rows_are_skipped_and_lot_goes_to_layout():
    parsed = parse_sheet(
        book(
            S("1", "Лот №1 - Вымышленный объект"),
            W("Материалы"),
            W("   "),
            S("1", "Подготовка"),
            W("Забор"),
        ),
        None,
    )
    assert [row.title for row in parsed.rows] == ["Подготовка", "Забор"]
    assert parsed.layout["lot"] == "Лот №1 - Вымышленный объект"
    assert parsed.rows[1].parent == parsed.rows[0].row_no


def test_without_lot_row_the_layout_says_so():
    assert parse_sheet(book(W("Забор")), None).layout["lot"] is None


@pytest.mark.parametrize(("priced", "offer"), [(9, False), (10, True)])
def test_looks_like_offer_from_ten_priced_rows(priced, offer):
    items = [W("Забор", price=100.5) for _ in range(priced)]
    items += [W("Ворота", price=0) for _ in range(5)]
    assert parse_sheet(book(*items), None).layout["looks_like_offer"] is offer


def test_price_computed_by_formula_counts():
    items = [W("Забор", price=F("1+1", 2)) for _ in range(10)]
    assert parse_sheet(book(*items), None).layout["looks_like_offer"] is True


def test_date_in_a_price_column_does_not_break_the_file():
    data = book(W("Забор", price=45000))
    pieces = parts(data)
    pieces["xl/styles.xml"] = pieces["xl/styles.xml"].replace(b'numFmtId="4"', b'numFmtId="14"')
    parsed = parse_sheet(zip_parts(pieces), None)
    assert parsed.layout["looks_like_offer"] is False


def test_constant_formula_is_a_value():
    row = rows(W("Забор", quantity=F("2493.8", 2493.8)))[0]
    cell = row.cells["quantity"]
    assert (cell.value, cell.is_formula, cell.ref) == ("2493.8", False, "H12")
    assert (row.quantity, row.quantity_text) == (Decimal("2493.8"), "2493.8")


@pytest.mark.parametrize("column", ["number", "article", "title", "unit", "comment"])
def test_formula_of_one_number_outside_quantity_is_a_calculation(column):
    values = {"title": "Подготовка", "unit": "компл", "article": None, "comment": None}
    values["number"] = "1"
    values[column] = F("1.1", 1.1)
    number = values.pop("number")
    row = rows(S(number, **values))[0]
    assert row.cells[column].is_formula is True


def test_offered_quantity_of_one_number_is_a_constant():
    row = rows(W("Забор", offered=F("5", 5)))[0]
    assert row.cells["offered_quantity"].is_formula is False


def test_constant_formula_without_saved_value_is_read_from_the_formula():
    row = rows(W("Забор", quantity=F("2493.8")))[0]
    assert (row.quantity, row.cells["quantity"].is_formula) == (Decimal("2493.8"), False)


@pytest.mark.parametrize(
    "formula",
    [
        F("A1", 5),
        F("2*3", 6),
        F("5", 5, t="shared", ref="H12:H13", si=0),
        F("5", 5, t="array", ref="H12:H12"),
    ],
    ids=["reference", "expression", "shared", "array"],
)
def test_calculation(formula):
    row = rows(W("Забор", quantity=formula))[0]
    assert row.cells["quantity"].is_formula is True
    assert row.quantity == Decimal(formula.cached)


def test_shared_formula_follower_and_array_member_are_calculations():
    result = rows(
        W("Забор", quantity=F("5", 5, t="shared", ref="H12:H13", si=0)),
        W("Ворота", quantity=F("", 5, t="shared", si=0)),
        W("Калитка", quantity=F("A1:A2", 1, t="array", ref="H14:H15")),
        W("Шлагбаум", quantity=2),
    )
    assert [row.cells["quantity"].is_formula for row in result] == [True] * 4


@pytest.mark.parametrize(
    ("source", "value", "quantity"),
    [
        (12, "12", Decimal("12")),
        (0.1, "0.1", Decimal("0.1")),
        ("12,50", "12.5", Decimal("12.50")),
        ("по проекту", "по проекту", None),
        (None, None, None),
    ],
)
def test_quantity_forms(source, value, quantity):
    row = rows(W("Забор", quantity=source))[0]
    assert (row.cells["quantity"].value, row.quantity) == (value, quantity)
    assert row.quantity is None or isinstance(row.quantity, Decimal)


def test_section_number_stored_as_number_is_text():
    result = rows(S(1.1, "Подготовка"))
    assert (result[0].number, result[0].cells["number"].value) == ("1.1", "1.1")


def test_cell_text_is_kept_as_in_the_file():
    row = rows(W("  Забор \nметаллический "))[0]
    assert row.cells["title"].value == "  Забор \nметаллический "
    assert row.title == "Забор \nметаллический"


def test_merged_cell_is_addressed_by_its_top_left():
    data = xlsx({"Лист1": sheet_cells([W("Забор")])}, merges=["D12:E12", "F11:F12"])
    cells = parse_sheet(data, None).rows[0].cells
    assert (cells["title"].ref, cells["comment"].ref) == ("D12", "F11")


def test_sheet_is_found_by_workbook_relations_not_by_file_name():
    data = xlsx(
        {"Обложка": {"A1": "x"}, "Ведомость": sheet_cells([W("Забор", quantity=F("A1", 1))])},
        files=["sheet2.xml", "sheet1.xml"],
    )
    parsed = parse_sheet(data, None)
    assert parsed.rows[0].cells["quantity"].is_formula is True


def test_rows_survive_json():
    result = rows(S("1", "Подготовка", article="1. Подготовка"), W("Забор", quantity=2.5))
    stored = json.loads(json.dumps(rows_to_json(result)))
    restored = rows_from_json(stored)
    assert restored == result
    assert isinstance(restored[1].quantity, Decimal)
    assert stored[1]["quantity"] == "2.5"


def _merged(*items, merges):
    return parse_sheet(xlsx({"Лист1": sheet_cells(list(items))}, merges=merges), None).rows


def test_cell_merged_from_the_row_above_takes_its_value_and_is_not_editable():
    first, second = _merged(
        S("1", "Первый", article="1.1. Ограждение"), S("2", "Второй"), merges=["C12:C13"]
    )
    assert (first.article, first.cells["article"].is_formula) == ("1.1. Ограждение", False)
    assert second.article == "1.1. Ограждение"
    cell = second.cells["article"]
    assert (cell.ref, cell.value, cell.is_formula) == ("C12", "1.1. Ограждение", True)


def test_calculation_of_the_merged_anchor_is_seen_in_every_row():
    result = _merged(
        W("А", quantity=F("A1", 5)), W("Б", quantity=None), merges=["H12:H13"]
    )
    assert [(r.quantity, r.cells["quantity"].is_formula) for r in result] == [(5, True)] * 2


def test_anchor_in_a_skipped_row_still_gives_the_value():
    (row,) = _merged(W("Материалы", comment="общий"), W("Б"), merges=["F12:F13"])
    assert (row.comment, row.cells["comment"].is_formula) == ("общий", True)


def test_row_under_a_merged_section_number_stays_a_work():
    section, work = _merged(S("1", "Первый"), W("Забор"), merges=["B12:B13"])

    assert (section.kind, work.kind) == ("section", "work")
    assert work.number is None and work.cells["number"].is_formula


def test_row_under_a_merged_title_is_skipped():
    result = _merged(W("Забор"), W(None), merges=["D12:D13"])
    assert [r.title for r in result] == ["Забор"]


def test_formula_outside_cells_does_not_count_as_a_row():
    pieces = parts(book(W("Забор")))
    pieces["xl/worksheets/sheet1.xml"] = pieces["xl/worksheets/sheet1.xml"].replace(
        b"</sheetData>",
        b'<row r="30000"><c r="A30000" s="1"/></row></sheetData>'
        b'<extLst><ext><x14:dataValidations xmlns:x14="urn:x14" xmlns:xm="urn:xm">'
        b"<x14:dataValidation><x14:formula1><xm:f>A1</xm:f></x14:formula1>"
        b"</x14:dataValidation></x14:dataValidations></ext></extLst>",
    )
    assert len(parse_sheet(zip_parts(pieces), None).rows) == 1
