"""Решения: ключ замечания, запись решения, правки ячеек (спека проверки ведомости §3.3)."""
from dataclasses import replace
from decimal import Decimal

import pytest

from services.sheet_decisions import (
    CellEdit,
    Decision,
    DecisionError,
    build_edits,
    check_decision,
    item_keys,
    row_composition,
)
from services.sheet_parse import parse_sheet
from services.sheet_rules import Article, Finding, run_rules
from tests.sheet_files import F, S, W, book

ARTICLES = (
    Article("1", "Подготовка"),
    Article("1.1", "Ограждение"),
    Article("1.1.1", "Ворота"),
    Article("1.1.1.1", "Засов"),
)


def rows(*items, **kwargs):
    return parse_sheet(book(*items, **kwargs), None).rows


def typo(row_no, was="кладк", now="кладка", column="title"):
    return Finding("typo", "typo", False, row_no, column, was, now, None, ())


def question(rule, row_no, column="quantity", inputs=(), fragment=None, replacement=None):
    return Finding(rule, "question", False, row_no, column, fragment, replacement, None, inputs)


def keys_of(items, findings_for, revision=1, **kwargs):
    parsed = rows(*items, **kwargs)
    found = findings_for(parsed)
    return item_keys(found, parsed, revision=revision)


# --- ключ --------------------------------------------------------------------


def program(card_area=None):
    area = None if card_area is None else Decimal(card_area)
    return lambda parsed: run_rules(parsed, articles=ARTICLES, card_area=area)


def keys_by_rule(items, card_area=None, extra=lambda parsed: ()):
    parsed = rows(*items)
    found = [*program(card_area)(parsed), *extra(parsed)]
    keys = item_keys(found, parsed, revision=1)
    return {(f.rule, f.column): key for f, key in zip(found, keys, strict=True)}


def _sheet(
    *,
    parent_title="Подготовка",
    parent_article="1. Подготовка",
    section_title="Ограждение",
    section_unit="компл",
    title="Кладк, общая площадь 500 м2",
    unit="м2",
    quantity=100,
    comment=None,
    other_unit="кг",
):
    return (
        S("1", parent_title, article=parent_article),
        S("1.1", section_title, unit=section_unit),
        W(title, unit, quantity, comment=comment),
        W("Сетка", other_unit, 3),
    )


def _model(parsed):
    """Замечания модели по строке кладки: опечатка и вопрос."""
    row = next(r for r in parsed if r.title.startswith("Кладк"))
    return (
        typo(row.row_no, was="Кладк", now="Кладка"),
        question("question", row.row_no, "title", (row.cells["quantity"].value,), "площадь"),
    )


BASE = {"card_area": "100", "extra": _model}

#: Замечания базовой ведомости. Строка кладки: quantity_in_title, area_differs, typo и
#: вопрос модели; разделу — article_missing и section_unit.
_SECTION = {("article_missing", "article"), ("section_unit", "unit")}
_WORK = {
    ("quantity_in_title", "quantity"),
    ("area_differs", "title"),
    ("typo", "title"),
    ("question", "title"),
}


def changed_rules(**change):
    before = keys_by_rule(_sheet(), **BASE)
    after = keys_by_rule(_sheet(**change), **BASE)
    assert set(before) == _SECTION | _WORK
    return {rule for rule in before if rule in after and before[rule] != after[rule]}


def test_row_inserted_above_keeps_keys():
    before = keys_by_rule(_sheet(), **BASE)
    after = keys_by_rule((W("Вставка", "шт", 2), *_sheet()), **BASE)
    assert before == after


def test_quantity_changes_quantity_findings_but_not_the_typo():
    assert changed_rules(quantity=120) == {
        ("quantity_in_title", "quantity"),
        ("question", "title"),  # вопрос модели: вход — количество
    }


def test_row_title_changes_only_that_row():
    assert changed_rules(title="Кладк, общая площадь 600 м2") == _WORK


def test_row_unit_changes_the_row_and_the_section_unit_set():
    # единица строки кладки: м2 → м3; правило «N м²» при этом молчит
    assert changed_rules(unit="м3") == {
        ("area_differs", "title"),
        ("typo", "title"),
        ("question", "title"),
        ("section_unit", "unit"),
    }


def test_row_comment_changes_only_that_row():
    assert changed_rules(comment="срочно") == _WORK


def test_chain_of_section_titles_is_part_of_the_row():
    assert changed_rules(section_title="Забор") == _WORK | _SECTION
    assert changed_rules(parent_title="Начало") == _WORK | _SECTION


def test_article_above_is_an_input_of_article_missing_only():
    assert changed_rules(parent_article="1. Подготовка площадки") == {
        ("article_missing", "article")
    }


def test_row_units_are_an_input_of_section_unit_only():
    assert changed_rules(other_unit="т") == {("section_unit", "unit")}


def test_section_unit_is_part_of_the_section_row():
    # единица раздела — и своя ячейка section_unit, и состав строки раздела
    assert changed_rules(section_unit="шт") == _SECTION


def test_card_area_is_an_input_of_area_differs_only():
    before = keys_by_rule(_sheet(), **BASE)
    after = keys_by_rule(_sheet(), card_area="200", extra=_model)
    assert {r for r in before if before[r] != after[r]} == {("area_differs", "title")}


def test_number_becoming_a_calculation_changes_the_key():
    finding = lambda parsed: (question("quantity_zero", parsed[0].row_no),)  # noqa: E731
    number = keys_of([W("Стяжка", "м2", 100)], finding)
    constant = keys_of([W("Стяжка", "м2", F("100", 100))], finding)
    calculated = keys_of([W("Стяжка", "м2", F("50*2", 100))], finding)
    assert number == constant
    assert number != calculated


def test_key_depends_on_rule_column_fragment_and_typo_replacement():
    parsed = rows(W("кладк стен"))
    base = typo(12)
    variants = [
        base,
        replace(base, rule="question"),
        replace(base, column="comment"),
        replace(base, fragment="стен"),
        replace(base, replacement="кладки"),
    ]
    assert len(set(item_keys(variants, parsed, revision=1))) == 5


def test_question_replacement_is_not_part_of_the_key():
    parsed = rows(W("кладк стен"))
    first = question("question", 12, "title", ("5",), "кладк", "кладка")
    second = replace(first, replacement="кладки")
    keys = item_keys([first, second], parsed, revision=1)
    assert keys[0] == keys[1]


def test_twin_rows_have_different_keys_that_move_with_revision():
    items = [W("кладк", "м3", 4), W("кладк", "м3", 4)]
    finding = lambda parsed: (typo(12), typo(13))  # noqa: E731
    first = keys_of(items, finding, revision=1)
    second = keys_of(items, finding, revision=2)
    assert first[0] != first[1]
    assert set(first).isdisjoint(second)


def test_twin_of_a_row_without_findings_is_still_a_twin():
    items = [W("кладк", "м3", 4), W("кладк", "м3", 4)]
    finding = lambda parsed: (typo(13),)  # noqa: E731
    assert keys_of(items, finding, revision=1) != keys_of(items, finding, revision=2)


def test_revision_does_not_touch_a_unique_row():
    items = [W("кладк", "м3", 4), W("кладк", "м2", 4)]
    finding = lambda parsed: (typo(12), typo(13))  # noqa: E731
    assert keys_of(items, finding, revision=1) == keys_of(items, finding, revision=2)


def test_rows_differing_in_the_edited_cell_are_not_twins():
    items = [W("Стяжка", "м2", 0), W("Стяжка", "м2", 1)]
    finding = lambda parsed: (question("quantity_zero", 12),)  # noqa: E731
    assert keys_of(items, finding, revision=1) == keys_of(items, finding, revision=2)


def test_row_composition():
    parsed = rows(S("1", "Верх"), S("1.1", "Низ"), W("Стяжка", "м2", comment="х"))
    by_row = {row.row_no: row for row in parsed}
    assert row_composition(parsed[2], by_row) == (("Верх", "Низ"), "Стяжка", "м2", "х")


# --- запись решения ----------------------------------------------------------


def one_row(**kwargs):
    values = {"title": "Кирпичная кладк стн", "unit": "м2", "quantity": 100} | kwargs
    return rows(W(**values))[0]


def decision(action, value=None, key="k1"):
    return Decision(key, action, value)


def decide(new, finding, row, existing=()):
    return check_decision(new, finding, row, existing, articles=ARTICLES)


def refused(new, finding, row, existing=()) -> str:
    with pytest.raises(DecisionError) as error:
        decide(new, finding, row, existing)
    return error.value.code


KLADK = typo(12)
STN = typo(12, was="стн", now="стен")


def test_accept_stores_the_replacement():
    assert decide(decision("accept"), KLADK, one_row()) == "кладка"


def test_accept_without_replacement_is_invalid():
    finding = question("quantity_one", 12)
    assert refused(decision("accept"), finding, one_row()) == "value_invalid"


def test_keep_stores_nothing():
    assert decide(decision("keep", "что-то"), KLADK, one_row()) is None


def test_overlapping_replacements():
    other = typo(12, was="кладк стн", now="кладка стен")
    existing = [(KLADK, decision("accept", "кладка", "k0"))]
    assert refused(decision("accept"), other, one_row(), existing) == "overlapping_edit"


def test_two_separate_replacements_in_one_cell():
    existing = [(KLADK, decision("accept", "кладка", "k0"))]
    assert decide(decision("accept"), STN, one_row(), existing) == "стен"


def test_touching_replacements_do_not_overlap():
    row = one_row(title="абвг")
    existing = [(typo(12, was="аб", now="x"), decision("accept", "x", "k0"))]
    assert decide(decision("accept"), typo(12, was="вг", now="y"), row, existing) == "y"


def test_accepting_the_same_remark_again_is_not_an_overlap():
    existing = [(KLADK, decision("accept", "кладка"))]
    assert decide(decision("accept"), KLADK, one_row(), existing) == "кладка"


def test_answer_over_a_replacement_overlaps():
    existing = [(KLADK, decision("accept", "кладка", "k0"))]
    finding = question("question", 12, "title")
    assert refused(decision("answer", "Кладка"), finding, one_row(), existing) == (
        "overlapping_edit"
    )


@pytest.mark.parametrize("action", ["answer", "accept"])
@pytest.mark.parametrize("key", ["k0", "k1"], ids=["other_remark", "same_remark"])
def test_answered_cell(action, key):
    existing = [(question("question", 12, "title"), decision("answer", "Стена", key))]
    assert refused(decision(action, "Другое"), KLADK, one_row(), existing) == "cell_answered"


def test_answer_on_another_cell_or_row_does_not_block():
    existing = [
        (question("quantity_one", 12), decision("answer", "5", "a")),
        (question("question", 13, "title"), decision("answer", "x", "b")),
    ]
    assert decide(decision("accept"), KLADK, one_row(), existing) == "кладка"


def test_kept_cell_does_not_block_an_answer():
    existing = [(KLADK, decision("keep", None, "k0"))]
    finding = question("question", 12, "title")
    assert decide(decision("answer", "Кладка"), finding, one_row(), existing) == "Кладка"


QUANTITY = question("quantity_one", 12)


@pytest.mark.parametrize(
    ("value", "stored"),
    [("12,5", "12.5"), (" 7 ", "7"), ("0.000001", "0.000001"), ("2.500000000", "2.5")],
)
def test_quantity_answer(value, stored):
    assert decide(decision("answer", value), QUANTITY, one_row()) == stored


@pytest.mark.parametrize(
    "value",
    ["0", "-1", "NaN", "Infinity", "1e3", "0.0000001", "", "много", None, "1234567890123456"],
)
def test_quantity_answer_invalid(value):
    assert refused(decision("answer", value), QUANTITY, one_row()) == "value_invalid"


ARTICLE = Finding("article_missing", "article", False, 12, "article", None, None, None, ())


def article_row():
    return rows(S("1", "Ограждение"))[0]


@pytest.mark.parametrize("value", ["1.1.1", "1.1.1."])
def test_article_answer_writes_code_and_title(value):
    assert decide(decision("answer", value), ARTICLE, article_row()) == "1.1.1. Ворота"


@pytest.mark.parametrize("value", ["1.1.1.1", "7.7", "Ограждение", ""])
def test_article_answer_invalid(value):
    assert refused(decision("answer", value), ARTICLE, article_row()) == "value_invalid"


NUMBER = question("number_repeat", 12, "number")


def test_number_answer():
    assert decide(decision("answer", "2.14"), NUMBER, article_row()) == "2.14"


@pytest.mark.parametrize("value", ["2,14", "два", "2..1", ".2"])
def test_number_answer_invalid(value):
    assert refused(decision("answer", value), NUMBER, article_row()) == "value_invalid"


TITLE = question("question", 12, "title")


@pytest.mark.parametrize("value", ["", "   ", "я" * 2001, "a\x01b"])
def test_text_answer_invalid(value):
    assert refused(decision("answer", value), TITLE, one_row()) == "value_invalid"


def test_text_answer_of_2000_characters():
    assert decide(decision("answer", "я" * 2000), TITLE, one_row()) == "я" * 2000


@pytest.mark.parametrize("action", ["accept", "answer"])
def test_calculation_cannot_be_edited(action):
    row = one_row(quantity=F("50*2", 100))
    finding = question("question", 12, replacement="5")
    assert refused(decision(action, "5"), finding, row) == "cell_is_formula"


@pytest.mark.parametrize("action", ["accept", "answer"])
def test_number_written_by_formula_cannot_be_edited(action):
    parsed = rows(S(F("1.1", 1.1), "Подготовка"))
    finding = question("number_repeat", 12, "number", replacement="1.2")
    assert refused(decision(action, "1.2"), finding, parsed[0]) == "cell_is_formula"
    assert build_edits([(finding, decision(action, "1.2"))], parsed) == ()


def test_calculation_can_be_kept():
    row = one_row(quantity=F("50*2", 100))
    assert decide(decision("keep"), QUANTITY, row) is None


# --- правки ------------------------------------------------------------------


def accept(finding, key="k"):
    return finding, decision("accept", finding.replacement, key)


def answer(finding, value, key="k"):
    return finding, decision("answer", value, key)


def test_replacements_apply_to_the_source_text_in_any_order():
    parsed = rows(W("Кирпичная кладк стн"))
    for decided in ([accept(KLADK), accept(STN)], [accept(STN), accept(KLADK)]):
        (edit,) = build_edits(decided, parsed)
        assert edit == CellEdit(
            12, "title", "D12", "Кирпичная кладк стн", "Кирпичная кладка стен", None
        )


def test_longer_replacement_does_not_shift_the_second():
    parsed = rows(W("ab cd"))
    decided = [accept(typo(12, was="ab", now="abababab")), accept(typo(12, was="cd", now="ef"))]
    assert build_edits(decided, parsed)[0].after == "abababab ef"


def test_fragment_is_replaced_as_a_separate_word_first():
    parsed = rows(W("кладк, накладк"))
    (edit,) = build_edits([accept(typo(12, was="кладк", now="кладка"))], parsed)
    assert edit.after == "кладка, накладк"


def test_answer_replaces_the_whole_cell():
    parsed = rows(W("Стяжка"))
    (edit,) = build_edits([answer(TITLE, "Стяжка пола")], parsed)
    assert (edit.before, edit.after) == ("Стяжка", "Стяжка пола")


def test_keep_makes_no_edit():
    parsed = rows(W("кладк"))
    assert build_edits([(KLADK, decision("keep"))], parsed) == ()


def quantity_edits(**kwargs):
    parsed = rows(W("Стяжка", "м2", **kwargs))
    return build_edits([answer(QUANTITY, "7")], parsed)


def test_offered_quantity_follows_an_equal_number():
    main, offered = quantity_edits(quantity=100)
    assert (main.column, main.ref, main.before, main.after, main.note) == (
        "quantity",
        "H12",
        "100",
        "7",
        None,
    )
    assert (offered.column, offered.ref, offered.before, offered.after, offered.note) == (
        "offered_quantity",
        "J12",
        "100",
        "7",
        None,
    )


@pytest.mark.parametrize("offered", [F("100", 100), "100"], ids=["constant", "text_number"])
def test_offered_quantity_equal_in_other_forms(offered):
    assert [e.column for e in quantity_edits(quantity=100, offered=offered)] == [
        "quantity",
        "offered_quantity",
    ]


@pytest.mark.parametrize("offered", [99, "", "по факту"], ids=["other", "empty", "text"])
def test_other_offered_quantity_is_untouched(offered):
    (edit,) = quantity_edits(quantity=100, offered=offered)
    assert (edit.column, edit.note) == ("quantity", None)


@pytest.mark.parametrize("cached", [100, 99], ids=["same_value", "other_value"])
def test_offered_formula_stays_and_is_noted(cached):
    (edit,) = quantity_edits(quantity=100, offered=F("H12", cached))
    assert (edit.column, edit.note) == ("quantity", "offered_is_formula")


def test_title_edit_does_not_touch_offered_quantity():
    parsed = rows(W("кладк", "м2", 100))
    assert [e.column for e in build_edits([accept(KLADK)], parsed)] == ["title"]


@pytest.mark.parametrize("decided", [answer(QUANTITY, "7"), answer(TITLE, "x")])
def test_decision_on_a_calculation_gives_no_edit(decided):
    parsed = rows(W(F("A1", "кладк"), "м2", F("50*2", 100), offered=100))
    assert build_edits([decided], parsed) == ()


def test_quantity_edit_without_offered_column():
    parsed = rows(W("Стяжка", "м2", 100), offered=False)
    assert [e.column for e in build_edits([answer(QUANTITY, "7")], parsed)] == ["quantity"]


def test_accept_of_a_replacement_with_a_control_character_is_invalid():
    finding = typo(12, now="кладка\x01")
    assert refused(decision("accept"), finding, one_row()) == "value_invalid"
