"""Запрос модели по ведомости и чистые шаги подготовки текста (спека проверки ведомости
§4.1, §4.2). Все названия, адреса и реквизиты вымышленные."""
from __future__ import annotations

import dataclasses
import json
import re
import time
from decimal import Decimal
from pathlib import Path

import pytest

from config import Settings
from services import sheet_outgoing
from services.sheet_outgoing import find_marks, unfamiliar_words
from services.sheet_request import (
    PROMPT_VERSION,
    OutgoingRow,
    build_parts,
    estimate_usd,
    split_parts,
)

SPEC = (
    Path(__file__).resolve().parents[3]
    / "docs/superpowers/specs/2026-12-29-tender-sheet-check-design.md"
)


@pytest.fixture
def settings() -> Settings:
    return Settings(_env_file=None)


def work(row_no: int, title: str = "Кладка", *, parent=None, level=2, **kwargs) -> OutgoingRow:
    options = {"unit": "м2", "quantity": "5", "comment": None, "number": None} | kwargs
    return OutgoingRow(
        row_no=row_no,
        kind="work",
        title=title,
        sent=title is not None,
        level=level,
        parent=parent,
        starts_part=False,
        **options,
    )


def section(
    row_no: int, number: str, title: str | None = "Раздел", *, parent=None, level=1, starts=False
) -> OutgoingRow:
    return OutgoingRow(
        row_no=row_no,
        kind="section",
        number=number,
        title=title,
        unit=None,
        quantity=None,
        comment=None,
        sent=title is not None,
        level=level,
        parent=parent,
        starts_part=starts,
    )


def block(start: int, number: str, size: int, *, starts=True) -> list[OutgoingRow]:
    """Раздел статьи первого уровня из `size` строк вместе с заголовком."""
    head = section(start, number, starts=starts)
    return [head, *(work(start + i, f"Работа {start + i}", parent=start) for i in range(1, size))]


def sizes(rows) -> list[int]:
    return [len(piece) for piece in split_parts(rows)]


# --- Нарезка ----------------------------------------------------------------


def test_new_part_starts_at_first_level_article_section():
    rows = block(1, "1", 150) + block(151, "2", 150)
    assert split_parts(rows) == (tuple(range(1, 151)), tuple(range(151, 301)))


def test_section_without_the_mark_does_not_start_a_part():
    rows = block(1, "1", 150) + block(151, "2", 40, starts=False)
    assert sizes(rows) == [190]


def test_260_rows_stay_in_one_part():
    assert sizes(block(1, "1", 260)) == [260]


def test_261_rows_split_by_subsections():
    head = section(1, "1", starts=True)
    first = section(2, "1.1", parent=1, level=2)
    second = section(202, "1.2", parent=1, level=2)
    rows = [
        head,
        first,
        *(work(i, parent=2, level=3) for i in range(3, 202)),
        second,
        *(work(i, parent=202, level=3) for i in range(203, 262)),
    ]
    assert len(rows) == 261
    assert split_parts(rows) == (tuple(range(1, 202)), tuple(range(202, 262)))


def test_long_subsection_splits_by_its_own_subsections():
    head = section(1, "1", starts=True)
    sub = section(2, "1.1", parent=1, level=2)
    deep_a = section(3, "1.1.1", parent=2, level=3)
    deep_b = section(153, "1.1.2", parent=2, level=3)
    rows = [
        head,
        sub,
        deep_a,
        *(work(i, parent=3, level=4) for i in range(4, 153)),
        deep_b,
        *(work(i, parent=153, level=4) for i in range(154, 301)),
    ]
    pieces = split_parts(rows)
    assert [piece[0] for piece in pieces] == [1, 153]
    assert [len(piece) for piece in pieces] == [152, 148]


def test_without_subsections_splits_by_200():
    rows = block(1, "1", 261)
    assert sizes(rows) == [200, 61]


def test_small_neighbours_join_up_to_200():
    rows = block(1, "1", 100) + block(101, "2", 100) + block(201, "3", 1)
    assert sizes(rows) == [200, 1]


def test_neighbours_above_200_together_are_not_joined():
    rows = block(1, "1", 100) + block(101, "2", 101)
    assert sizes(rows) == [100, 101]


def test_every_row_is_in_exactly_one_part():
    rows = block(1, "1", 700) + block(701, "2", 30) + block(731, "3", 261)
    found = [row_no for piece in split_parts(rows) for row_no in piece]
    assert found == [row.row_no for row in rows]


def test_held_rows_do_not_move_the_borders():
    rows = block(1, "1", 261)
    held = [dataclasses.replace(r, title=None, sent=False) if r.row_no == 7 else r for r in rows]
    assert split_parts(held) == split_parts(rows)


# --- Тело и строки ----------------------------------------------------------


def one_part(rows, settings):
    parts = build_parts(rows, settings=settings)
    assert len(parts) == 1
    return parts[0]


def user_text(part) -> str:
    return part.body["messages"][1]["content"]


def test_line_has_ordinal_kind_and_fields(settings):
    rows = [section(10, "1.2", "Стены"), work(11, "Кладка", parent=10, comment="по проекту")]
    part = one_part(rows, settings)
    assert part.lines == ("1|раздел 1.2|Стены|||", "2|работа|Кладка|м2|5|по проекту")
    assert part.row_nos == (10, 11)


def test_ordinal_counts_sent_rows_only(settings):
    rows = [work(5, "Первая"), work(6, None), work(9, "Третья")]
    part = one_part(rows, settings)
    assert part.lines == ("1|работа|Первая|м2|5|", "2|работа|Третья|м2|5|")
    assert part.row_nos == (5, 9)


def test_part_with_nothing_to_send_is_dropped(settings):
    assert build_parts([work(5, None)], settings=settings) == ()


def test_body_fields_match_the_request_shape(settings):
    body = one_part([work(1)], settings).body
    assert set(body) == {
        "model", "max_tokens", "reasoning", "usage", "response_format", "messages"
    }
    assert body["model"] == "anthropic/claude-sonnet-5.6"
    assert body["max_tokens"] == 12000
    assert body["reasoning"] == {"effort": "medium"}
    assert body["usage"] == {"include": True}


def test_schema_is_strict_and_closed(settings):
    schema = one_part([work(1)], settings).body["response_format"]["json_schema"]
    assert schema["strict"] is True
    root = schema["schema"]
    item = root["properties"]["findings"]["items"]
    assert root["additionalProperties"] is False and item["additionalProperties"] is False
    assert item["required"] == ["rows", "kind", "field", "was", "now", "why"]
    assert item["properties"]["kind"]["enum"] == ["typo", "question"]
    assert item["properties"]["field"]["enum"] == ["name", "comment", "unit"]


def test_instruction_is_the_spec_appendix(settings):
    appendix = SPEC.read_text(encoding="utf-8").split("## Приложение. Инструкция модели", 1)[1]
    quoted = [line[1:] for line in appendix.splitlines() if line.startswith(">")]
    expected = " ".join(" ".join(quoted).split())
    sent = one_part([work(1)], settings).body["messages"][0]["content"]
    assert " ".join(sent.split()) == expected


def test_user_text_is_header_and_lines(settings):
    rows = [section(1, "1", "Стены"), *(work(i, parent=1) for i in range(2, 262))]
    first, second = build_parts(rows, settings=settings)
    assert first.header == ""
    assert user_text(first) == "\n".join(first.lines)
    assert second.header == "Разделы, в которых начинается эта часть: 1 Стены"
    assert user_text(second) == second.header + "\n\n" + "\n".join(second.lines)


def test_header_lists_ancestors_and_names_an_unsent_one(settings):
    rows = [
        section(1, "1", None),
        section(2, "1.1", "Перегородки", parent=1, level=2),
        *(work(i, parent=2, level=3) for i in range(3, 303)),
    ]
    header = build_parts(rows, settings=settings)[-1].header
    assert header == (
        "Разделы, в которых начинается эта часть: 1 раздел без названия > 1.1 Перегородки"
    )


# --- Отпечаток --------------------------------------------------------------


def base_rows() -> list[OutgoingRow]:
    return [section(1, "1", "Стены"), work(2, "Кладка", parent=1), work(3, "Штукатурка", parent=1)]


def fingerprint(rows, settings) -> str:
    return one_part(rows, settings).request_hash


@pytest.mark.parametrize(
    "change",
    [
        {"title": "Кладка стен"},
        {"quantity": "6"},
        {"comment": "по проекту"},
        {"unit": "м3"},
    ],
)
def test_hash_changes_with_the_sent_field(settings, change):
    rows = base_rows()
    changed = [rows[0], dataclasses.replace(rows[1], **change), rows[2]]
    assert fingerprint(changed, settings) != fingerprint(rows, settings)


def test_hash_changes_with_the_row_order(settings):
    rows = base_rows()
    assert fingerprint([rows[0], rows[2], rows[1]], settings) != fingerprint(rows, settings)


def test_hash_changes_with_the_part_header(settings):
    def rows(title):
        return [section(1, "1", title), *(work(i, parent=1) for i in range(2, 262))]

    before = build_parts(rows("Стены"), settings=settings)[-1]
    after = build_parts(rows("Полы"), settings=settings)[-1]
    assert before.lines == after.lines
    assert before.request_hash != after.request_hash


def test_hash_changes_with_the_model(settings):
    other = settings.model_copy(update={"SHEET_CHECK_MODEL": "anthropic/other"})
    assert fingerprint(base_rows(), other) != fingerprint(base_rows(), settings)


def test_hash_changes_with_the_prompt_version(settings, monkeypatch):
    before = fingerprint(base_rows(), settings)
    monkeypatch.setattr("services.sheet_request.PROMPT_VERSION", PROMPT_VERSION + 1)
    assert fingerprint(base_rows(), settings) != before


def test_hash_ignores_the_row_number_in_the_file(settings):
    moved = [
        dataclasses.replace(r, row_no=r.row_no + 40, parent=r.parent and r.parent + 40)
        for r in base_rows()
    ]
    assert fingerprint(moved, settings) == fingerprint(base_rows(), settings)


def test_row_inserted_into_another_part_keeps_the_hash(settings):
    first, second = block(1, "1", 150), block(1000, "2", 150)
    inserted = [*first, work(500, "Новая", parent=1), *second]
    before = build_parts(first + second, settings=settings)
    after = build_parts(inserted, settings=settings)
    assert after[1].request_hash == before[1].request_hash
    assert after[0].request_hash != before[0].request_hash


# --- Деньги -----------------------------------------------------------------


def test_reserve_is_body_bytes_and_answer_limit(settings):
    part = one_part([work(1)], settings)
    size = len(json.dumps(part.body, ensure_ascii=False).encode("utf-8"))
    assert part.reserve_usd == (Decimal(size) * 2 + Decimal(12000) * 10) / 1_000_000


def test_estimate_of_a_full_part_is_about_six_cents(settings):
    part = build_parts(block(1, "1", 200), settings=settings)[0]
    assert Decimal("0.03") < estimate_usd(part, settings) < Decimal("0.09")


# --- Признаки ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "guilty", "innocent"),
    [
        ("email", "писать на ivan.petrov@example.test", "кабель @ 20 °С"),
        ("phone", "звонить +7 (900) 000-00-00", "артикул М8 900 000 00 00"),
        ("phone", "тел.8 900 000-00-00", "блок 600х300х200, ГОСТ 8239-89"),
        ("phone", "контакт (495) 000-00-00", "лоток (600) 100 мм"),
        ("link", "см. https://example.test/x", "труба d.50 мм"),
        ("link", "образец на vendor-shop.ru", "толщина 3 мм, т.ч. рулон"),
        ("inn", "ИНН 7700000000", "инновационный состав 2 слоя"),
        ("inn", "ИНН/КПП: 7700000000/770000000", "ГОСТ 31359-2007"),
        ("ogrn", "ОГРН 1027700000000", "огрунтовка в 2 слоя"),
        ("account", "р/с 40702810000000000000", "блок р/б 1200х600"),
        ("account", "перевод на 40702810000000000001", "штрихкод 4600000000000"),
        ("address", "въезд с ул. Лесной", "стул. 2 шт"),
        ("address", "участок вл. 5", "ш. 200 мм, перекрытие"),
        ("address", "вдоль проспекта Мира", "освещение проспекта и двора"),
        ("address", "со стороны Ленинский проспект", "уличное освещение Тип 2"),
        ("organization", "поставка ООО «Ромашка»", "кабель АО-2"),
        ("organization", "монтаж силами ИП Петров", "щит IP65 и СЗ фасад"),
        ("money", "лимит 1 500 000 руб.", "2 рубильника"),
        ("money", "надбавка 5 тыс. ₽", "труба 2 шт, рубероид"),
        ("tender_number", "по тендеру 000-ТУ", "ТУ 2248-001-73504.5-2010"),
    ],
)
def test_mark_and_a_close_innocent_case(code, guilty, innocent):
    assert code in find_marks(guilty)
    assert find_marks(innocent) == ()


@pytest.mark.parametrize(
    "text",
    [
        "Бетон B25 W8 F150, ГОСТ 26633-2015",
        "Арматура A500С d12, 11700 мм",
        "Плита 1200х600х100, артикул 4607012345678",
    ],
)
def test_grades_standards_and_sizes_are_not_phones_or_inn(text):
    assert find_marks(text) == ()


def test_org_form_before_a_mask_is_not_a_mark():
    assert find_marks("поставка АО «[заказчик]»") == ()


# --- Незнакомые слова -------------------------------------------------------


def test_unfamiliar_words_are_capitalised_or_latin():
    rows = [work(1, "Плитка Норден и axis, прочая кладка", unit=None)]
    found = unfamiliar_words(rows, frozenset({"плитка"}))
    assert set(found) == {"Норден", "axis"}


def test_unfamiliar_word_lists_its_rows_in_any_case():
    rows = [work(1, "Плитка Норден"), work(2, "Затирка", comment="цвет норден")]
    assert unfamiliar_words(rows, frozenset({"плитка", "затирка"}))["Норден"].rows == (1, 2)


def test_unfamiliar_word_lists_every_spelling_of_its_rows():
    rows = [
        work(1, "Решётка и решетками", unit="РЕШЕТКА"),
        work(2, "Щит", comment="Р\u0435ш\u0065тка, Решётка"),
        work(3, None, comment="решЁтка"),
    ]
    found = unfamiliar_words(rows, frozenset({"щит", "решетками"}))
    assert found == {"Решётка": ((1, 2), ("Решётка", "РЕШЕТКА", "Р\u0435ш\u0065тка"))}


def test_title_spelling_is_listed_as_written_in_the_rows():
    rows = [work(1, "Щит ТЫ.К и ты.к"), work(2, "Щит", comment="\u0054Ы.К, ты.книга")]
    found = unfamiliar_words(rows, frozenset({"щит", "книга"}), frozenset({"ТЫ.К"}))
    assert found == {"ТЫ.К": ((1, 2), ("ТЫ.К", "ты.к", "\u0054Ы.К"))}


def test_known_word_ignores_case_and_yo():
    rows = [work(1, "Берёза", unit=None)]
    assert unfamiliar_words(rows, frozenset({"береза"})) == {}


def test_masks_and_unsent_rows_give_no_words():
    rows = [work(1, "[объект] [заказчик]", unit=None), work(2, None)]
    assert unfamiliar_words(rows, frozenset()) == {}


def test_two_letter_latin_is_not_a_word():
    rows = [work(1, "профиль CD", unit=None)]
    assert unfamiliar_words(rows, frozenset({"профиль"})) == {}


def test_outgoing_row_carries_no_source_text():
    names = {field.name for field in dataclasses.fields(OutgoingRow)}
    assert names == {
        "row_no", "kind", "number", "title", "unit", "quantity", "comment", "sent", "level",
        "parent", "starts_part",
    }
    assert not re.search("row|cells", " ".join(names - {"row_no"}))


# --- Ревью: заглавные буквы, типографские знаки, варианты написания ----------


@pytest.mark.parametrize(
    ("code", "text"),
    [
        ("address", "УЛИЦА ПОЛЕВАЯ"),
        ("address", "ПРОСПЕКТА МИРА"),
        ("address", "ул Полевая"),
        ("address", "Полевая ул., 5"),
        ("address", "ПОЛЕВАЯ УЛ."),
        ("money", "1500 РУБ"),
        ("money", "1500 РУБЛЕЙ"),
        ("link", "сайт ROMASHKA.RU"),
        ("organization", "ооо «ромашка»"),
        ("organization", "ООО «[объект] Девелопмент»"),
        ("organization", "ООО [объект] Девелопмент"),
        ("tender_number", "888-ту"),
        ("phone", "+7 900 000\u201300\u201300"),
        ("tender_number", "888\u2011ТУ"),
        ("phone", "+7\u00a0900\u00a0000\u201400\u201400"),
    ],
)
def test_mark_in_capitals_and_typographic_signs(code, text):
    assert code in find_marks(text)


def test_rouble_sign_before_the_number_is_money():
    assert "money" in find_marks("Доплата \u20bd 1500")


@pytest.mark.parametrize(
    "text",
    [
        "Сталь ст.3сп по ГОСТ 535-2005",
        "Арматура А500С, ст. 25Г2С",
        "Блок 600\u00d7300\u00d7200, ГОСТ 31359\u20132007",
        "пр. материалы и пр. работы",
        "Зооограждение тип 2",
        "ОСВЕЩЕНИЕ УЛИЦ И ПРОЕЗДОВ",
        "Модуль Стул офисный",
        "Извещатель ИП 212-45",
        "ТРУБА 2 ШТ, РУБЕРОИД",
        "АО «[объект]»",
    ],
)
def test_ordinary_lines_stay_clean(text):
    assert find_marks(text) == ()


@pytest.mark.parametrize(
    "piece", ["a", "я", "a.", "a-", "А-", "Ая ", "1 ", " ", "@", "8", "ул ", "a@a.", "ООО "]
)
def test_marks_are_linear(piece):
    text = (piece * 32_000)[:32_000]
    started = time.perf_counter()
    find_marks(text)
    assert time.perf_counter() - started < 1


#: По строке на каждый шаблон признаков, в порядке шаблонов.
_PATTERN_SAMPLES = (
    "a@romashka.ru", "WWW.romashka", "Romashka.RU", "ромашка.РФ", "+7 900 000-00-00",
    "8 900 000-00-00", "(495) 1 00-00", "ИНН 7700000000", "ОГРН 1027700000000", "БИК 044525000",
    "СЧЁТ 4070000000", "40700000000000000000", "ПРОСП. Мира", "УЛ Полевая", "Полевая УЛ",
    "ПЕР. Тихий", "ПР-КТ Мира", "УЛИЦА Полевая", "Мирный ПР-Т", "ООО «Ромашка»", "ооо Ромашка",
    "1500 RUB", "\u20bd 1500", "T.ME/romashka", "СЧЕТ 4070 2810 1000 0000",
    "АО Ромашка", "АО «[объект]» Девелопмент", "Проезд Полевой", "РУБ. 1500", "1500 Р.",
    "888-ту",
)


def test_every_mark_pattern_passes_its_substring_guard():
    """Неверная обязательная подстрока молча выключила бы признак."""
    assert len(_PATTERN_SAMPLES) == len(sheet_outgoing._MARK_PATTERNS)
    for sample, (code, needles, pattern) in zip(
        _PATTERN_SAMPLES, sheet_outgoing._MARK_PATTERNS, strict=True
    ):
        assert pattern.search(sample), (code, sample)
        assert any(needle in sample.casefold() for needle in needles), (code, sample)
        assert code in find_marks(sample), sample


# --- Повторное ревью: формы признаков таблицы §7 ----------------------------


@pytest.mark.parametrize(
    ("code", "text"),
    [
        ("money", "Лимит руб. 1500"),
        ("money", "не более РУБ 1500"),
        ("money", "1 500 000 р."),
        ("money", "1500000 р."),
        ("organization", "поставка АО Ромашка"),
        ("organization", "ООО «[объект]» Девелопмент"),
        ("organization", "АО «[заказчик]»-Инвест"),
        ("address", "въезд через проезд Полевой"),
        ("address", "ПРОЕЗД ПОЛЕВОЙ"),
        ("link", "сайт romashka.online"),
        ("link", "romashka.moscow"),
        ("link", "канал t.me/romashka"),
        ("account", "счет 4070 2810 1000 0000 0000"),
    ],
)
def test_second_review_marks(code, text):
    assert code in find_marks(text)


@pytest.mark.parametrize(
    "text",
    [
        "Сруб 6х6, рубероид 2 слоя",
        "уложить в 2 р. по месту",
        "р.п. 100 р.п. Полевой",
        "клапан АО-2 и АО 2",
        "АО «[объект]», монтаж Насосов",
        "на пожарном проезде Мраморная крошка",
        "ПРОЕЗД ДЛЯ ТЕХНИКИ",
        "проезд и тротуар",
        "Модель romashka.profi и план.pdf",
        "профиль t.me 20",
        "по счет 1000 2000 мм",
    ],
)
def test_second_review_close_innocent_cases(text):
    assert find_marks(text) == ()
