"""Перепроверка ответа модели (спека проверки ведомости §3.2)."""
import json

import pytest

from services.section_volume_request import AnswerShapeError
from services.sheet_answer import MASKS, accepted_findings, parse_answer
from services.sheet_parse import parse_sheet
from services.sheet_rules import Finding
from tests.sheet_files import W, book


def rows(*items):
    return parse_sheet(book(*items), None).rows


def item(was="кладк", now="кладка", kind="typo", field="name", numbers=(1,), why=""):
    return {
        "rows": list(numbers),
        "kind": kind,
        "field": field,
        "was": was,
        "now": now,
        "why": why,
    }


def accepted(answer, part, program=()):
    return accepted_findings([answer], part, program)


PART = (W("Кирпичная кладк стен 4 м", "м3", 7, comment="марка М100 [скрыто]"),)


def test_masks():
    assert MASKS == ("[объект]", "[адрес]", "[заказчик]", "[скрыто]")


def test_good_typo_is_kept():
    (found,) = accepted(item(), rows(*PART))
    assert (found.rule, found.kind, found.column, found.row_no) == ("typo", "typo", "title", 12)
    assert (found.fragment, found.replacement, found.why) == ("кладк", "кладка", None)
    assert (found.important, found.inputs) == (False, ())


def test_question_keeps_why_and_carries_quantity():
    answer = item(kind="question", now="", why="Неясно")
    (found,) = accepted(answer, rows(*PART))
    assert (found.rule, found.kind, found.replacement, found.why) == (
        "question",
        "question",
        None,
        "Неясно",
    )
    assert found.inputs == ("7",)


@pytest.mark.parametrize("was", ["", "  ", "кладь", "Кладк"])
def test_fragment_must_be_in_the_named_column(was):
    assert not accepted(item(was=was), rows(*PART))


def test_fragment_of_another_column_is_not_accepted():
    assert not accepted(item(was="марка", now="марки"), rows(*PART))
    assert accepted(item(was="марка", now="марки", field="comment"), rows(*PART))


def test_rows_without_the_fragment_drop_out():
    part = rows(W("Кладк стен"), W("Засыпка"), W("Кладк перегородок"))
    found = accepted(item(was="Кладк", now="Кладка", numbers=(1, 2, 3)), part)
    assert [f.row_no for f in found] == [12, 14]


@pytest.mark.parametrize("now", ["", "кладк", "кладка2"])
def test_typo_needs_a_different_text_with_the_same_digits(now):
    assert not accepted(item(now=now), rows(*PART))


def test_typo_changing_a_digit_is_dropped():
    part = rows(W("Бетон В25"))
    assert not accepted(item(was="В25", now="В30"), part)


@pytest.mark.parametrize(
    ("was", "now"), [("4 м", "4 мм"), ("м", "мм")], ids=["with_number", "unit_alone"]
)
def test_changed_unit_after_number_is_a_question(was, now):
    part = rows(W("Труба 4 м"))
    (found,) = accepted(item(was=was, now=now), part)
    assert (found.rule, found.kind, found.replacement) == ("question", "question", now)


def test_changed_unit_exponent_is_a_question_not_a_dropped_typo():
    (found,) = accepted(item(was="100 м2", now="100 м3"), rows(W("Плита 100 м2")))
    assert found.kind == "question"


def test_same_unit_written_otherwise_stays_a_typo():
    (found,) = accepted(item(was="4 м2 стн", now="4 м² стен"), rows(W("Плита 4 м2 стн")))
    assert found.kind == "typo"


def test_word_after_number_is_not_a_unit():
    (found,) = accepted(item(was="этжа", now="этажа"), rows(W("Дом 3 этжа")))
    assert found.kind == "typo"


def test_changed_unit_column_is_a_question():
    (found,) = accepted(item(was="м", now="м2", field="unit"), rows(W("Стяжка", "м")))
    assert (found.kind, found.column) == ("question", "unit")


@pytest.mark.parametrize("mask", MASKS)
@pytest.mark.parametrize("side", ["was", "now"])
def test_masks_are_dropped(mask, side):
    part = rows(W(f"Ограждение {mask}"))
    values = {"was": "Ограждение", "now": "Забор", side: f"{mask} x"}
    if side == "was":
        values["was"] = mask
    assert not accepted(item(kind="question", **values), part)


def _program(kind, column="title", row_no=12):
    return Finding("same_neighbours", kind, False, row_no, column, None, None, None, ())


def test_program_finding_of_the_same_kind_on_the_cell_wins():
    answer = item(kind="question", now="")
    assert not accepted(answer, rows(*PART), (_program("question"),))


@pytest.mark.parametrize(
    "program",
    [_program("article"), _program("question", "quantity"), _program("question", row_no=13)],
    ids=["other_kind", "other_column", "other_row"],
)
def test_other_program_findings_do_not_hide_it(program):
    assert accepted(item(kind="question", now=""), rows(*PART), (program,))


def test_repeated_remark_is_one():
    part = rows(*PART)
    assert len(accepted_findings([item(), item()], part, ())) == 1


def test_no_good_remarks_is_a_success():
    assert accepted_findings([], rows(*PART), ()) == ()


# --- разбор по схеме ---------------------------------------------------------


def answer_text(*items, **extra):
    return json.dumps({"findings": list(items), **extra}, ensure_ascii=False)


def test_parse_answer_reads_plain_and_fenced_json():
    assert parse_answer(answer_text(item()), row_count=1) == (item(),)
    fenced = f"Вот ответ {{так}}:\n```json\n{answer_text(item())}\n```"
    assert parse_answer(fenced, row_count=1) == (item(),)


def test_parse_answer_empty_list():
    assert parse_answer('{"findings": []}', row_count=3) == ()


@pytest.mark.parametrize("number", [0, 4, 1.0, True, "1"])
def test_row_number_outside_the_part(number):
    with pytest.raises(AnswerShapeError):
        parse_answer(answer_text(item(numbers=(number,))), row_count=3)


def test_last_row_number_of_the_part_is_accepted():
    assert parse_answer(answer_text(item(numbers=(1, 3))), row_count=3)


@pytest.mark.parametrize(
    "content",
    [
        "нет json",
        "[]",
        "{}",
        '{"findings": {}}',
        answer_text(extra=1),
        answer_text({**item(), "extra": 1}),
        answer_text({k: v for k, v in item().items() if k != "why"}),
        answer_text({**item(), "rows": 1}),
        answer_text({**item(), "was": None}),
        answer_text({**item(), "kind": "article"}),
        answer_text({**item(), "field": "quantity"}),
        answer_text({**item(), "why": "\x00"}),
        '{"findings": [{"rows": [1], "kind": "typo", "field": "name", "was": "\\ud800", '
        '"now": "x", "why": ""}]}',
    ],
)
def test_answer_not_by_schema(content):
    with pytest.raises(AnswerShapeError):
        parse_answer(content, row_count=1)


@pytest.mark.parametrize(
    ("title", "was", "now"),
    [("Дверь Д2", "Д2", "Д3"), ("Опора С2", "С2", "С3"), ("Марка М2", "М2", "М3")],
)
def test_digit_of_a_mark_is_not_a_unit_exponent(title, was, now):
    assert not accepted(item(was=was, now=now), rows(W(title)))


@pytest.mark.parametrize(
    ("was", "now"), [("30 кг/м3", "30 кг/м2"), ("30 кг/м3", "30 кг/м"), ("м3", "м2")]
)
def test_changed_exponent_of_a_compound_unit_is_a_question(was, now):
    (found,) = accepted(item(was=was, now=now), rows(W("Утеплитель 30 кг/м3")))
    assert found.kind == "question"


def test_exponent_added_after_a_number_is_a_question():
    (found,) = accepted(item(was="м", now="м2"), rows(W("Плита 5 м")))
    assert found.kind == "question"


@pytest.mark.parametrize(
    ("title", "was", "now"),
    [("Поток 5 м/с", "5 м/с", "5 м/ч"), ("Балка 30 кг/м", "30 кг/м", "30 кг/мм")],
)
def test_changed_denominator_of_a_unit_is_a_question(title, was, now):
    (found,) = accepted(item(was=was, now=now), rows(W(title)))
    assert found.kind == "question"


def test_control_character_in_the_answer_is_not_by_schema():
    for key in ("was", "now", "why"):
        with pytest.raises(AnswerShapeError):
            parse_answer(answer_text({**item(), key: "кладка\x01"}), row_count=1)


@pytest.mark.parametrize("value", [["name"], {"a": 1}, None])
@pytest.mark.parametrize("key", ["field", "kind"])
def test_kind_and_field_of_a_wrong_type(key, value):
    with pytest.raises(AnswerShapeError):
        parse_answer(answer_text({**item(), key: value}), row_count=1)


@pytest.mark.parametrize("field", ["name", "comment"])
def test_slash_stands_for_a_line_break(field):
    text = "Кладк стен \nв осях"
    part = rows(W(text) if field == "name" else W("Стены", comment=text))
    answer = item(was="Кладк стен / в", now="Кладка стен / в", field=field)
    (found,) = accepted(answer, part)
    assert (found.fragment, found.replacement) == ("Кладк стен \nв", "Кладка стен \nв")


def test_literal_slash_in_the_file_still_works():
    (found,) = accepted(item(was="кладк / бетон", now="кладка / бетон"), rows(W("кладк / бетон")))
    assert (found.fragment, found.replacement) == ("кладк / бетон", "кладка / бетон")
