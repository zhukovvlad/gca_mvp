"""Группы незнакомых слов окна отправки. Все названия вымышленные."""
from __future__ import annotations

import logging

import pytest

from services import sheet_word_groups as groups
from services.sheet_outgoing import TitleNames
from services.sheet_word_groups import word_groups

NOTHING = TitleNames(frozenset(), frozenset())


@pytest.fixture(autouse=True)
def _fresh_marks():
    groups._remembered.cache_clear()
    yield
    groups._remembered.cache_clear()


def one(word: str, *texts: str, titles: TitleNames = NOTHING) -> str:
    """Группа слова, стоящего в названиях строк `texts`."""
    broken = {no: (text, "", "") for no, text in enumerate(texts or (word,), 1)}
    return word_groups({word: tuple(broken)}, broken, titles=titles)[word]


def fields(word: str, title: str = "", unit: str = "", comment: str = "") -> str:
    return word_groups({word: (1,)}, {1: (title, unit, comment)}, titles=NOTHING)[word]


# --- Порядок групп ----------------------------------------------------------


def test_title_word_in_latin_is_a_name_not_latin():
    assert one("Nordica", titles=TitleNames(frozenset({"nordica"}), frozenset())) == "name"


def test_title_word_is_matched_by_the_word_key():
    titles = TitleNames(frozenset({"полка"}), frozenset())
    assert one("Пoлка", titles=titles) == "name"  # «o» латинская


def test_title_spelling_is_a_name():
    assert one("ТЫ.К", titles=TitleNames(frozenset(), frozenset({"ТЫ.К"}))) == "name"
    assert one("UB", titles=TitleNames(frozenset(), frozenset({"UB"}))) == "name"


@pytest.mark.parametrize("word", ["Вера", "Роза", "Орёл", "Кузнецов"])
def test_word_with_an_ordinary_and_a_proper_reading_is_a_name(word):
    assert one(word) == "name"


@pytest.mark.parametrize("word", ["Артем", "Артём", "Щелково", "Королев"])
def test_proper_reading_is_found_with_and_without_yo(word):
    assert one(word) == "name"


@pytest.mark.parametrize(
    "word",
    [
        "Зюбринский", "Зюбринского", "Зюбринскому", "Зюбринским", "Зюбринском", "Зюбринская",
        "Зюбринской", "Зюбринскую", "Зюбринское", "Зюбринские", "Зюбринских", "Зюбринскими",
    ],
)
def test_adjective_in_sky_is_a_name(word):
    assert one(word) == "name"


@pytest.mark.parametrize("word", ["Технический", "Греческая", "Технических"])
def test_adjective_in_cheskiy_is_not_a_name(word):
    assert one(word) == "plain"


def test_latin_look_alike_in_any_row_is_latin():
    assert one("Полка", "Полка", "Пoлка") == "latin"


def test_latin_word_is_latin():
    assert one("axis") == "latin"


def test_unknown_russian_word_is_other():
    assert one("Абырвалг") == "other"


def test_guess_about_an_unknown_word_is_not_a_mark():
    # словарь угадывает у незнакомого слова «имя», но это догадка
    assert one("Норден") == "other"


# --- Начало фразы -----------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "Полка настенная",
        "1. Полка",
        "12) Полка",
        "1.2 Полка",
        "1.2. Полка",
        "1.2) Полка",
        "– Полка",
        "1.2 – Полка",
        "- 1. - Полка",
        "  Полка",
        "Стеллаж\nПолка",
        "Стеллаж\r\nПолка",
        "Стеллаж\vПолка",
        "Стеллаж\u2028Полка",
        "Стеллаж\n– Полка",
    ],
)
def test_start_of_phrase(text):
    assert one("Полка", text) == "plain"


@pytest.mark.parametrize(
    "text",
    [
        "Стеллаж / Полка",
        "ул. Полка",
        "Цвет: Полка",
        "Плитка (Полка)",
        "“Полка”",
        ". Полка",
        "… Полка",
        "... Полка",
        ") Полка",
        "1.) Полка",
        "3 Полка",
        "1234. Полка",
        "[объект] Полка",
        "– – – Полка",
    ],
)
def test_middle_of_phrase(text):
    assert one("Полка", text) == "other"


# --- Все употребления -------------------------------------------------------


def test_first_in_title_but_inside_the_comment_is_other():
    assert fields("Полка", title="Полка", comment="цвет Полка") == "other"


def test_inside_the_unit_is_other():
    assert fields("Полка", title="Полка", unit="шт Полка") == "other"


def test_another_spelling_with_the_same_key_inside_is_other():
    assert one("Решетка", "Решетка", "Стеллаж и Решётка") == "other"


def test_another_spelling_inside_the_same_row_is_other():
    assert fields("Решетка", title="Решетка", comment="цвет Решётка") == "other"


def test_lowercase_inside_does_not_matter():
    assert one("Полка", "Полка", "новая полка") == "plain"


def test_one_shouted_use_is_other():
    assert one("Полка", "Полка", "ПОЛКА") == "other"


def test_dash_after_a_space_is_not_hyphenation():
    assert one("Полка", "Полка -\nнастенная") == "plain"


@pytest.mark.parametrize(
    ("word", "text"), [
        ("Сокол", "Сокол-\nов"),
        ("Сокол", "Сокол\u2011\vов"),
        ("Садов", "1. Садов-\r\n ников"),
        ("Полка", "Анто-\nПолка"),
    ]
)
def test_part_of_a_word_split_by_hyphenation_is_not_plain(word, text):
    assert one(word, text) == "other"  # целиком это фамилия


def test_latin_letter_with_a_mark_is_latin():
    assert one("Пол\u00ebт") == "latin"  # «ë» латинская


def test_word_that_is_not_found_in_a_row_is_other():
    assert word_groups({"Полка": (1, 2)}, {1: ("Полка", "", "")}, titles=NOTHING) == {
        "Полка": "other"
    }


def test_mask_is_not_a_use_of_a_word():
    assert fields("Объект", title="Объект", comment="у [объект] и [адрес]") == "plain"


def test_each_word_has_one_group():
    broken = {1: ("Полка Абырвалг axis Вера", "", "")}
    unfamiliar = {word: (1,) for word in ["Полка", "Абырвалг", "axis", "Вера"]}
    assert word_groups(unfamiliar, broken, titles=NOTHING) == {
        "Полка": "plain",
        "Абырвалг": "other",
        "axis": "latin",
        "Вера": "name",
    }


# --- Словарь ----------------------------------------------------------------


def _broken_dictionary():
    raise RuntimeError("Полка не разобрана")


class _FailingParse:
    def word_is_known(self, word):
        return True

    def parse(self, word):
        raise ValueError(word)


@pytest.mark.parametrize("analyzer", [_broken_dictionary, _FailingParse])
def test_without_the_dictionary_nothing_is_plain(monkeypatch, caplog, analyzer):
    monkeypatch.setattr(groups, "_analyzer", analyzer)
    unfamiliar = {word: (1,) for word in ["Полка", "Вера", "Зюбринский", "Берег", "axis"]}
    broken = {1: ("Полка Вера Зюбринский Берег axis", "", "")}
    titles = TitleNames(frozenset({"берег"}), frozenset())
    with caplog.at_level(logging.WARNING):
        found = word_groups(unfamiliar, broken, titles=titles)
    assert found == {
        "Полка": "other",
        "Вера": "other",
        "Зюбринский": "name",
        "Берег": "name",
        "axis": "latin",
    }
    assert caplog.records
    logged = caplog.text.casefold()
    assert not any(word.casefold() in logged for word in unfamiliar)


class _Counting:
    def __init__(self):
        self.asked = []

    def word_is_known(self, word):
        self.asked.append(word)
        return True

    def parse(self, word):
        return []


def test_marks_are_remembered(monkeypatch):
    analyzer = _Counting()
    monkeypatch.setattr(groups, "_analyzer", lambda: analyzer)
    assert one("Полка") == one("Полка") == "plain"
    assert analyzer.asked == ["полка"]


def test_long_word_is_not_remembered(monkeypatch):
    analyzer = _Counting()
    monkeypatch.setattr(groups, "_analyzer", lambda: analyzer)
    long, limit = "П" + "о" * 64, "П" + "о" * 63
    one(long), one(long), one(limit), one(limit)
    assert analyzer.asked == [long.casefold(), long.casefold(), limit.casefold()]
