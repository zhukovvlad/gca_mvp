"""Замечания программы (спека проверки ведомости §3.1).

У каждого правила — срабатывание и молчание, отличающееся одним условием.
"""
from decimal import Decimal

import pytest

from services.sheet_parse import parse_sheet
from services.sheet_rules import RULES_VERSION, Article, is_place, run_rules
from tests.sheet_files import S, W, book

ARTICLES = (
    Article("1", "Подготовка"),
    Article("1.1", "Ограждение"),
    Article("1.1.1", "Ворота"),
    Article("1.2", "Мокап фасада"),
    Article("1.3", "Дороги"),
    Article("1.4", "Дороги"),
    Article("2", "Земля"),
)


def findings(*items, card_area=None, articles=ARTICLES):
    rows = parse_sheet(book(*items), None).rows
    return run_rules(rows, articles=articles, card_area=card_area)


def fired(rule, *items, **kwargs):
    return [f for f in findings(*items, **kwargs) if f.rule == rule]


# Четыре измеримые строки без замечаний: держат долю «1» ниже половины.
FILLER = tuple(W(f"Кладка {n}", "м3", 10 + n) for n in range(4))


def test_rules_version():
    assert RULES_VERSION == 2


# --- article_missing ---------------------------------------------------------


def _article(parent="1. Подготовка", title="Ограждение", own=None, number="1.1"):
    return S("1", "Подготовка", article=parent), S(number, title, article=own)


def test_article_missing_fires_with_the_only_namesake():
    (found,) = fired("article_missing", *_article())
    assert (found.kind, found.column, found.important) == ("article", "article", False)
    assert found.replacement == "1.1. Ограждение"
    assert found.inputs == ("1. Подготовка",)
    assert (found.fragment, found.row_no) == (None, 13)


def test_article_missing_silent_when_the_section_has_an_article():
    assert not fired("article_missing", *_article(own="1.1. Ограждение"))


def test_article_missing_silent_when_the_nearest_section_above_has_none():
    assert not fired("article_missing", *_article(parent=None))


def test_article_missing_takes_only_the_direct_parent():
    items = (
        S("1", "Подготовка", article="1. Подготовка"),
        S("1.1", "Прочее"),
        S("1.1.1", "Ворота"),
    )
    assert [f.row_no for f in fired("article_missing", *items)] == [13]


def test_article_missing_silent_when_parent_article_is_third_level():
    assert not fired(
        "article_missing",
        *_article(parent="1.1.1. Ворота"),
        articles=(*ARTICLES, Article("1.1.1.1", "Глубже")),
    )


def test_article_missing_fires_under_second_level_parent():
    (found,) = fired("article_missing", *_article(parent="1.1. Ограждение", title="Ворота"))
    assert found.replacement == "1.1.1. Ворота"


def test_article_missing_silent_without_subarticles():
    assert not fired("article_missing", *_article(parent="2. Земля"))


def test_article_missing_silent_for_a_place():
    assert not fired("article_missing", *_article(title="Корпус 2"))


def test_article_missing_silent_for_a_section_without_parent():
    assert not fired("article_missing", S("1", "Ограждение"))


def _header(*below):
    """Раздел без статьи и то, что стоит под ним."""
    return S("1", "Подготовка", article="1. Подготовка"), S("1.1", "Въезд и забор"), *below


GATES = S("1.1.1", "Ворота", article="1.1. Ограждение")


def test_article_missing_silent_for_a_header_of_sections_with_articles():
    roads = S("1.1.2", "Дороги", article="1.3. Дороги")
    assert not fired("article_missing", *_header(GATES, W("Монтаж", "шт", 5), roads))


@pytest.mark.parametrize(
    "below",
    [
        (),
        (W("Уборка", "шт", 5), GATES),
        (GATES, S("1.1.2", "Дороги")),
        (S("1.1.1", "Въезд"), S("1.1.1.1", "Ворота", article="1.1. Ограждение")),
    ],
    ids=["empty", "own_work", "one_without_article", "article_only_deeper"],
)
def test_article_missing_fires_when_not_every_section_below_has_an_article(below):
    assert [f.row_no for f in fired("article_missing", *_header(*below))] == [13]


@pytest.mark.parametrize("title", ["МОКАП, фасада!", "мокап фасада"])
def test_proposed_article_ignores_case_and_punctuation(title):
    (found,) = fired("article_missing", *_article(title=title))
    assert found.replacement == "1.2. Мокап фасада"


@pytest.mark.parametrize("title", ["Дороги", "Крыша"], ids=["two_namesakes", "none"])
def test_no_replacement_when_the_namesake_is_not_the_only_one(title):
    (found,) = fired("article_missing", *_article(title=title))
    assert found.replacement is None


# --- места -------------------------------------------------------------------


@pytest.mark.parametrize(
    "title",
    [
        "Корпус 2",
        "Корпус 1-3",
        "Секция №4",
        "Стилобат",
        "Башня 1",
        "Блок 2. Монолит",
        "Литер А",
        "Паркинг",
        "СТИЛОБАТ",
    ],
)
def test_places(title):
    assert is_place(title)


@pytest.mark.parametrize(
    "title",
    ["Подземная часть", "Корпусная мебель", "Блок дверной", "Паркинг и рампа", "Фасад корпус 2"],
)
def test_not_places(title):
    assert not is_place(title)


# --- quantity_one ------------------------------------------------------------


def test_quantity_one_fires():
    (found,) = fired("quantity_one", W("Стяжка", "м2", 1), *FILLER)
    assert (found.kind, found.column, found.important, found.row_no) == (
        "question",
        "quantity",
        True,
        12,
    )
    assert (found.replacement, found.fragment, found.inputs) == (None, None, ())


@pytest.mark.parametrize(
    "row",
    [W("Стяжка", "м2", 1, comment="по факту"), W("Стяжка", "шт", 1), W("Стяжка", "м2", 2)],
    ids=["comment", "unmeasurable", "not_one"],
)
def test_quantity_one_silent(row):
    assert not fired("quantity_one", row, *FILLER)


@pytest.mark.parametrize(
    "unit", ["м", "м2", "м²", "м3", "т", "кг", "пог.м", "м.п.", "мп", "кв.м", "тн"]
)
def test_measurable_unit_spellings(unit):
    assert fired("quantity_one", W("Стяжка", unit, 1), *FILLER)


def _shares(ones: int, total: int):
    items = [W(f"Один {n}", "м2", 1) for n in range(ones)]
    items += [W(f"Много {n}", "м2", 5) for n in range(total - ones)]
    return fired("quantity_one", *items)


def test_quantity_one_works_at_half_of_measurable_rows():
    assert len(_shares(50, 100)) == 50


def test_quantity_one_is_silent_above_half():
    assert _shares(51, 100) == []


def test_unmeasurable_rows_do_not_dilute_the_share():
    items = [W("Один", "м2", 1)] + [W(f"Штука {n}", "шт", 5) for n in range(10)]
    assert not fired("quantity_one", *items)


# --- quantity_zero -----------------------------------------------------------


@pytest.mark.parametrize("unit", ["шт", "м2", "компл", None])
def test_quantity_zero_fires_for_any_unit(unit):
    (found,) = fired("quantity_zero", W("Стяжка", unit, 0))
    assert (found.column, found.important) == ("quantity", False)


@pytest.mark.parametrize(
    "row",
    [W("Стяжка", "шт", 0, comment="не требуется"), W("Стяжка", "шт", 3), W("Стяжка", "шт", None)],
    ids=["comment", "not_zero", "empty"],
)
def test_quantity_zero_silent(row):
    assert not fired("quantity_zero", row)


# --- month_one ---------------------------------------------------------------


def test_month_one_fires():
    (found,) = fired("month_one", W("Кран", "мес", 1), W("Охрана", "мес", 24))
    assert (found.column, found.important, found.row_no) == ("quantity", True, 12)


@pytest.mark.parametrize(
    "items",
    [
        (W("Кран", "мес", 1, comment="разовый"), W("Охрана", "мес", 24)),
        (W("Кран", "мес", 1), W("Охрана", "мес", 1)),
        (W("Кран", "мес", 1), W("Охрана", "шт", 24)),
        (W("Кран", "мес", 2), W("Охрана", "мес", 24)),
    ],
    ids=["comment", "no_other_month_count", "other_is_not_months", "not_one"],
)
def test_month_one_silent(items):
    assert not fired("month_one", *items)


# --- quantity_in_title -------------------------------------------------------


def test_quantity_in_title_fires():
    (found,) = fired("quantity_in_title", W("Навес площадью 50 м²", "м2", 100))
    assert (found.column, found.important) == ("quantity", True)


@pytest.mark.parametrize(
    "row",
    [
        W("Навес площадью 50 м²", "м2", 50),
        W("Навес площадью 50 м²", "шт", 100),
        W("Навес плотностью 50 г/м²", "м2", 100),
        W("Навес площадью м²", "м2", 100),
        W("Навес площадью 50 м²", "м2", None),
    ],
    ids=["equal", "unit", "per_square_metre", "no_number", "no_quantity"],
)
def test_quantity_in_title_silent(row):
    assert not fired("quantity_in_title", row)


@pytest.mark.parametrize(
    ("title", "quantity", "fires"),
    [
        ("Мембрана 100 г/м²", 100.5, False),
        ("Мембрана 50 м²", 100, True),
        ("Мембрана 1 250,5 м2", 1250.5, False),
        ("Мембрана 1 250,5 м2", 250.5, True),
        ("Расход 1/100 м2", 7, False),
        ("Навес 20 м² и козырек 50 м²", 50, False),
    ],
)
def test_quantity_in_title_reads_amounts(title, quantity, fires):
    assert bool(fired("quantity_in_title", W(title, "м2", quantity))) is fires


# --- number_repeat -----------------------------------------------------------


def test_number_repeat_marks_the_later_section():
    (found,) = fired("number_repeat", S("1", "Первый"), S("1.", "Второй"))
    assert (found.column, found.row_no) == ("number", 13)


def test_number_repeat_silent_for_different_numbers():
    assert not fired("number_repeat", S("1", "Первый"), S("2", "Второй"))


def test_lot_row_does_not_make_a_repeat():
    assert not fired("number_repeat", S("1", "Лот №1 - Объект"), S("1", "Первый"))


# --- same_neighbours ---------------------------------------------------------


def test_same_neighbours_marks_the_second_row():
    items = (S("1", "Стены"), W("Кладка  стен", "м3", 4), W("кладка стен", "м³", 9))
    (found,) = fired("same_neighbours", *items)
    assert (found.column, found.row_no) == ("title", 14)


@pytest.mark.parametrize(
    "items",
    [
        (W("Кладка", "м3", 4), W("Кладка перегородок", "м3", 4)),
        (W("Кладка", "м3", 4), W("Кладка", "м2", 4)),
        (W("Кладка", "м3", 4), W("Кладка", "м3", 4, comment="секция 2")),
        (W("Кладка", "м3", 4), W("Засыпка", "м3", 4), W("Кладка", "м3", 4)),
        (W("Кладка", "м3", 4), S("1.1", "Этаж 2"), W("Кладка", "м3", 4)),
        (W("Труба 1,5", "м", 4), W("Труба 15", "м", 4)),
    ],
    ids=["title", "unit", "comment", "not_adjacent", "other_section", "decimal"],
)
def test_same_neighbours_silent(items):
    assert not fired("same_neighbours", S("1", "Стены"), *items)


# --- section_unit ------------------------------------------------------------


def test_section_unit_fires_with_row_units_as_inputs():
    items = (S("1", "Стены", unit="м2"), W("Кладка", "м3"), W("Сетка", "кг"), W("Ещё", "м³"))
    (found,) = fired("section_unit", *items)
    assert (found.column, found.row_no, found.inputs) == ("unit", 12, ("KG", "M3"))


@pytest.mark.parametrize(
    "items",
    [
        (S("1", "Стены", unit="м3"), W("Кладка", "м³"), W("Сетка", "кг")),
        (S("1", "Стены"), W("Кладка", "м3")),
        (S("1", "Стены", unit="м2"),),
        (S("1", "Стены", unit="м2"), W("Кладка", None)),
    ],
    ids=["one_row_has_it", "no_section_unit", "no_rows", "rows_without_units"],
)
def test_section_unit_silent(items):
    assert not fired("section_unit", *items)


# --- area_differs ------------------------------------------------------------


def _area(text: str, card: str | None):
    card_area = None if card is None else Decimal(card)
    return fired("area_differs", W(text, "шт"), card_area=card_area)


def test_area_differs_fires():
    (found,) = _area("Дом, общая площадь 10 101 м²", "10000")
    assert (found.column, found.inputs) == ("title", ("10000",))
    assert found.fragment == "общая площадь 10 101 м²"
    assert found.replacement is None


@pytest.mark.parametrize(
    ("text", "card"),
    [
        ("Дом, общая площадь 10100 м²", "10000"),
        ("Дом, общая площадь 9900 кв.м", "10000"),
        ("Дом, площадь застройки 20000 м²", "10000"),
        ("Дом, общая площадь 20000 м²", None),
    ],
    ids=["one_percent_above", "one_percent_below", "not_total_area", "no_object"],
)
def test_area_differs_silent(text, card):
    assert not _area(text, card)


def test_area_differs_from_one_point_zero_one_percent():
    assert _area("Дом, общая площадь 10101 м²", "10000")


def test_area_differs_reads_section_titles():
    rows = (S("1", "Корпус, общая площадь — 200 м2"),)
    assert fired("area_differs", *rows, card_area=Decimal("100"))


def test_findings_go_in_file_order():
    found = findings(S("1", "А"), W("Б", "шт", 0), S("1", "В"), W("Г", "шт", 0))
    assert [f.row_no for f in found] == [13, 14, 15]
