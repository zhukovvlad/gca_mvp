"""Быстрая сборка текста равна точному проходу (спека больших ведомостей §1). Эталон —
`scan_texts` по всем записям словаря без отбора и без памяти — живёт только здесь. Все
названия и номера вымышленные."""
from __future__ import annotations

import random
import re
import sys
from dataclasses import replace

import pytest

from config import settings
from models import Contractor, SheetDictionaryRelease
from services import semantic_privacy as sp
from services import sheet_outgoing as so
from services import sheet_view
from services.semantic_privacy import PrivacyDictionary, PrivacyEntry, scan_texts
from tests.integration.test_sheet_outgoing_api import (
    _clean,  # noqa: F401 — фикстура
    admin,  # noqa: F401 — фикстура
    client,  # noqa: F401 — фикстура
    long_section,
    make,
    outgoing,
    release_all,
)
from tests.sheet_files import S, W

pytestmark = pytest.mark.integration

ViewsMemory = so._ViewsMemory  # до подмен


# --- Эталон ------------------------------------------------------------------


def exact_find(lookup, texts):
    views = [view for text in texts for view, _ in so._views(text)]
    found = set()
    for match in scan_texts(lookup.dictionary, views, "sheet"):
        found |= lookup.originals[PrivacyEntry(match.kind, match.text)]
    return sorted(found)


def reference(db_session, sheet_id: int):
    """Сборка точным проходом: без отборов, без памяти представлений и без запаса ответов."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(so._Lookup, "narrowed", lambda self, texts, views_of=None: self)
        patch.setattr(so._Lookup, "find", lambda self, texts, views_of=None: exact_find(self, texts))
        patch.setattr(so, "_ViewsMemory", lambda: so._views)
        patch.setattr(so, "_needle", lambda phrase: "")
        return outgoing(db_session, sheet_id)


def limited(monkeypatch, limit: int) -> list:
    """Сборки с памятью на `limit` байт; список — памяти по порядку сборок."""
    made: list = []

    def memory():
        made.append(ViewsMemory(limit))
        return made[-1]

    monkeypatch.setattr(so, "_ViewsMemory", memory)
    return made


# --- Равенство точному проходу ----------------------------------------------


def seed(db_session, factories, *, contractors=(), objects=(), contracts=(), tenders=()):
    for title in contractors:
        factories.ContractorFactory.create(title=title)
    for title in objects:
        factories.ObjectFactory.create(title=title, address="")
    for number in contracts:
        factories.ContractFactory.create(contract_number=number)
    for number in tenders:
        factories.TenderFactory.create(tender_number=number)
    db_session.commit()


CASES = {
    "объект": ({"objects": ["Тихая Гавань"]}, [W("Забор у Тихая Гавань"), W("Кладка")]),
    "подрядчик": ({"contractors": ["ООО «Северный Ветер»"]}, [W("Монтаж Северный Ветер")]),
    "номер договора": ({"contracts": ["ГП-77/5"]}, [W("по ГП\u201177/5"), W("Кладка")]),
    "номер тендера": ({"tenders": ["Т-4455"]}, [W("лот Т\u20134455"), W("Кладка")]),
    "кавычки": ({"contractors": ["Дом «Синяя Птица»"]}, [W('Щит дом "Синяя" Птица')]),
    "апостроф": ({"contractors": ["O'Nordik"]}, [W("Насос O’Nordik")]),
    "слитно с числом": ({"objects": ["ЖК1"]}, [W("Корпус ЖК1")]),
    "число через пробел": ({"objects": ["ЖК1"]}, [W("Корпус ЖК 1")]),
    "число через дефис": ({"objects": ["ЖК1"]}, [W("Корпус ЖК-1")]),
    "форма внутри имени": (
        {"contractors": ["Северный Ветер"]}, [W("Двери Северный (ООО) Ветер")]
    ),
    "латинские двойники": ({"contractors": ["Берёзка"]}, [W("Щит Бер\u0065зк\u0061")]),
    "перенос внутри слова": ({"contractors": ["Северный Ветер"]}, [W("Монтаж Север-\nный Ветер")]),
    "стык названия и комментария": (
        {"contractors": ["Северный Ветер"]},
        [W("Монтаж Северный", comment="Ветер"), W("Кладка")],  # между ними единица
    ),
    "стык названия и единицы": (
        {"contractors": ["Северный Ветер"]},
        [W("Монтаж Северный", unit="Ветер", quantity=None), W("Кладка")],
    ),
    "стык строк тела": (
        {"contractors": ["Норден Работа"]},
        [W("Кладка", comment="Норден"), W("Штукатурка")],
    ),
}


@pytest.mark.parametrize("name", CASES)
def test_assembly_equals_the_exact_pass(client, db_session, factories, name):  # noqa: F811
    entries, items = CASES[name]
    seed(db_session, factories, **entries)
    sheet_id = make(client, *items)
    expected = reference(db_session, sheet_id)
    assert expected.held or expected.blocked_parts
    assert outgoing(db_session, sheet_id) == expected


def header_only_sheet(client, db_session, factories, *extra) -> int:  # noqa: F811
    """«Северный Ветер» складывается только в заголовке второй части."""
    seed(db_session, factories, contractors=["Северный Ветер"])
    items = [
        S("1", "Участок Северный", unit=None),
        S("1.1", "Стены"),
        *extra,
        *(W(f"Работа {i}") for i in range(300)),
    ]
    sheet_id = make(client, *items)
    check = db_session.get(so.SheetCheck, sheet_id)
    rows = [dict(row) for row in check.rows]
    rows[1]["number"] = "см"  # номер не отправляется — названия в заголовке встают рядом
    rows[1]["title"] = "Ветер"
    check.rows = rows
    db_session.commit()
    return sheet_id


def test_name_only_in_a_header_equals_the_exact_pass(client, db_session, factories):  # noqa: F811
    sheet_id = header_only_sheet(client, db_session, factories)
    expected = reference(db_session, sheet_id)
    assert expected.header_blocks and not expected.held
    assert outgoing(db_session, sheet_id) == expected


def test_entry_released_in_a_row_still_blocks_a_header(  # noqa: F811
    client, db_session, factories, admin  # noqa: F811
):
    """Проверка тела целиком отпущенную запись пропускает: ловит только проверка заголовка."""
    sheet_id = header_only_sheet(client, db_session, factories, W("Монтаж Северный Ветер"))
    release_all(client, admin, sheet_id)
    expected = reference(db_session, sheet_id)
    entry = ("contractor", "северный ветер")
    assert not expected.held and expected.releasable[entry].released
    assert [block.entries for block in expected.header_blocks.values()] == [(entry,)]
    assert expected.blocked_parts == {expected.parts[1].request_hash}
    assert outgoing(db_session, sheet_id) == expected


def test_released_entry_in_a_row_and_a_header(client, db_session, factories, admin):  # noqa: F811
    seed(db_session, factories, contractors=["Фасад"])
    sheet_id = make(client, *long_section("Фасад"))
    release_all(client, admin, sheet_id)
    expected = reference(db_session, sheet_id)
    assert [found.released for found in expected.releasable.values()] == [True]
    assert expected.parts[1].header.endswith("1 Фасад")
    assert outgoing(db_session, sheet_id) == expected


# --- Свойство ----------------------------------------------------------------

_ENTRIES = (
    ("contract", "гп-77/5"),
    ("contractor", "северный ветер"),
    ("contractor", "берёзка"),
    ("contractor", "o nordik"),
    ("object", "жк 1"),
    ("object", "роса"),
    ("tender", "т-4455"),
    ("tender", "888-ту"),
)

_PIECES = (
    "Северный", "СЕВЕР", "ный", "Ветер", "берёзка", "Березка", "Бер\u0065зка", "жк", "1", "7", "77",
    "5", "гп", "т", "4455", "888", "ту", "o", "nordik", "роса", "\u0050\u004f\u0043\u0041", "ООО",
    "кладка", "Гп-77/5", "Т-4455", "888-ТУ", "жк1", "O'Nordik", "Северный Ветер",
)
_GLUE = (" ", " ", " ", "", "-", "\u2013", "«", "»", '"', "'", "/", "\n", "-\n", " (ООО) ", ", ")


def random_texts(seed_value: int, count: int) -> list[str]:
    rnd = random.Random(seed_value)
    return [
        "".join(rnd.choice(_PIECES) + rnd.choice(_GLUE) for _ in range(rnd.randint(1, 7)))
        for _ in range(count)
    ]


def fictional_lookup():
    entries = tuple(PrivacyEntry(kind, text) for kind, text in _ENTRIES)
    return so._lookup(PrivacyDictionary(entries, "x"))


def test_find_equals_the_exact_pass_on_random_texts():
    lookup = fictional_lookup()
    texts = random_texts(1, 3000)
    hits, kinds = 0, set()
    for first, second in zip(texts, reversed(texts), strict=True):
        unit = (first, second[:9])
        expected = exact_find(lookup, unit)
        assert lookup.find(unit) == expected, unit
        assert lookup.narrowed(unit).find(unit) == expected, unit
        hits += bool(expected)
        kinds.update(kind for kind, _ in expected)
    assert hits >= len(texts) / 4
    assert kinds == {"contract", "contractor", "object", "tender"}


def test_runs_are_split_like_in_the_privacy_search():
    texts = random_texts(2, 2000) + ["a_b1в2 ǅ-x²³ ½ Ⅳ 五6"]
    for text in texts:
        for view in (text, text.casefold()):
            assert so._TOKEN_RE.findall(view) == sp._WORD_RUN_RE.findall(view), view


# --- Отбор на единице проверки ----------------------------------------------


def test_exact_search_gets_an_entry_only_where_all_its_runs_are(
    client, db_session, factories, monkeypatch  # noqa: F811
):
    seed(db_session, factories, contractors=["Северный Ветер"])
    items = [
        W("Монтаж Северный Ветер"),
        W("Ветер"),
        W("Северный фасад"),
        *(W(f"Работа {i}") for i in range(40)),
    ]
    sheet_id = make(client, *items)
    calls = []

    def spy(dictionary, texts, where):
        calls.append((dictionary.entries, "\n".join(texts).casefold()))
        return scan_texts(dictionary, texts, where)

    monkeypatch.setattr(so, "scan_texts", spy)
    built = outgoing(db_session, sheet_id)
    assert [item.row_no for item in built.held] == [built.rows[0].row_no]
    assert calls
    for entries, joined in calls:
        assert entries and "северный" in joined and "ветер" in joined
    # строка с именем и тело части: остальные сорок с лишним единиц точный поиск не видят
    assert len(calls) < 6


# --- Память представлений ----------------------------------------------------


@pytest.fixture
def computed(monkeypatch) -> list[str]:
    """Тексты, для которых представления считались заново."""
    seen: list[str] = []
    original = so._views

    def views(text):
        seen.append(text)
        return original(text)

    monkeypatch.setattr(so, "_views", views)
    return seen


def test_stored_views_are_not_computed_again(computed):
    memory = so._ViewsMemory()
    first = memory("Щит Заря")
    weight = memory.weight
    assert memory("Щит Заря") is first
    assert computed == ["Щит Заря"] and memory.weight == weight > 0


@pytest.mark.parametrize("text", ["Щит Заря", "Бе-\nрег", "a"])
def test_views_over_the_limit_are_not_stored(computed, text):
    memory = so._ViewsMemory(0)
    assert memory(text) == memory(text) == so._views(text)
    assert computed[:2] == [text, text] and memory.weight == 0


def test_what_is_stored_stays_when_the_limit_is_reached(computed):
    probe = so._ViewsMemory()
    probe("Кладка")
    memory = so._ViewsMemory(probe.weight)
    for text in ("Кладка", "Штукатурка", "Штукатурка", "Кладка"):
        memory(text)
    assert memory.weight == probe.weight
    assert computed == ["Кладка", "Кладка", "Штукатурка", "Штукатурка"]


def test_hyphenation_map_is_weighed():
    plain, broken = so._ViewsMemory(), so._ViewsMemory()
    plain("Перенос слова")
    broken("Пере-\nнос слова")
    places = sum(len(places) for _, places in so._views("Пере-\nнос слова") if places)
    assert places and broken.weight - plain.weight >= 36 * places


def hyphenated_sheet(client, db_session, factories) -> int:  # noqa: F811
    seed(db_session, factories, contractors=["Северный Ветер"])
    return make(
        client,
        W("Монтаж Север-\nный Ветер"),
        W("Кладка пере-\nгородок", comment="по про-\nекту"),
        *(W(f"Работа Норден {i}") for i in range(20)),
    )


def test_assembly_computes_the_views_of_a_text_once(client, db_session, factories, computed):  # noqa: F811
    sheet_id = hyphenated_sheet(client, db_session, factories)
    computed.clear()
    outgoing(db_session, sheet_id)
    assert computed and len(computed) == len(set(computed))


@pytest.mark.parametrize("share", [0, 0.3, 0.9])
def test_assembly_within_a_small_limit_equals_the_exact_pass(
    client, db_session, factories, monkeypatch, share  # noqa: F811
):
    sheet_id = hyphenated_sheet(client, db_session, factories)
    expected = reference(db_session, sheet_id)
    assert expected.held
    full = limited(monkeypatch, so._VIEWS_LIMIT)
    outgoing(db_session, sheet_id)
    limit = int(full[0].weight * share)
    made = limited(monkeypatch, limit)
    assert outgoing(db_session, sheet_id) == expected
    assert len(made) == 1 and made[0].weight <= limit
    assert made[0].weight < full[0].weight


def test_memory_does_not_outlive_the_assembly(client, db_session, factories, monkeypatch):  # noqa: F811
    sheet_id = hyphenated_sheet(client, db_session, factories)
    made = limited(monkeypatch, so._VIEWS_LIMIT)
    outgoing(db_session, sheet_id)
    clean = made[0].weight

    def fail(*args, **kwargs):
        raise RuntimeError("сборка прервана")

    with monkeypatch.context() as patch:
        patch.setattr(so, "build_parts", fail)
        with pytest.raises(RuntimeError):
            outgoing(db_session, sheet_id)
    outgoing(db_session, sheet_id)
    assert len(made) == 3 and len({id(memory) for memory in made}) == 3
    assert made[2].weight == clean > 0


# --- Запас ответов между сборками ---------------------------------------------


def built_with(db_session, sheet_id: int, checks):
    db_session.expire_all()
    check = db_session.get(so.SheetCheck, sheet_id)
    try:
        return so.build_outgoing(db_session, check, settings=settings, checks=checks)
    finally:
        checks.finish()


@pytest.fixture
def searched(monkeypatch) -> dict[str, list]:
    """Что проверялось заново: тексты признаков и единицы словаря."""
    seen: dict[str, list] = {"marks": [], "entries": []}
    marks, find = so.find_marks, so._Lookup.find

    def find_marks(text, *args):
        seen["marks"].append(text)
        return marks(text, *args)

    def find_entries(self, texts, *args):
        seen["entries"].append(tuple(texts))
        return find(self, texts, *args)

    monkeypatch.setattr(so, "find_marks", find_marks)
    monkeypatch.setattr(so._Lookup, "find", find_entries)
    return seen


def stocked_sheet(client, db_session, factories):  # noqa: F811
    """Ведомость с именем подрядчика и запас ответов после первой сборки."""
    seed(db_session, factories, contractors=["Северный Ветер"])
    sheet_id = make(
        client,
        W("Монтаж Северный Ветер"),
        W("Щит Заря", comment="Норден"),
        *(W(f"Работа {i}") for i in range(20)),
    )
    checks = so.Checks()
    built_with(db_session, sheet_id, checks)
    return sheet_id, checks


def test_unchanged_sheet_is_not_checked_again(client, db_session, factories, searched):  # noqa: F811
    sheet_id, checks = stocked_sheet(client, db_session, factories)
    assert searched["marks"] and searched["entries"]
    for seen in searched.values():
        seen.clear()
    built = built_with(db_session, sheet_id, checks)
    assert searched == {"marks": [], "entries": []}
    assert built == reference(db_session, sheet_id)


def test_hidden_word_rechecks_only_its_row_and_part(client, db_session, factories, searched):  # noqa: F811
    sheet_id, checks = stocked_sheet(client, db_session, factories)
    for seen in searched.values():
        seen.clear()
    db_session.get(so.SheetCheck, sheet_id).hidden_words = ["Заря"]
    db_session.commit()
    built = built_with(db_session, sheet_id, checks)
    assert searched["marks"] and searched["entries"]
    texts = [*searched["marks"], *("\n".join(unit) for unit in searched["entries"])]
    assert all("Щит" in text for text in texts)
    assert built.rows[1].title == "Щит [скрыто]"
    assert built == reference(db_session, sheet_id)


def test_new_dictionary_entry_is_found_in_an_unchanged_row(client, db_session, factories):  # noqa: F811
    sheet_id, checks = stocked_sheet(client, db_session, factories)
    seed(db_session, factories, contractors=["Норден"])
    built = built_with(db_session, sheet_id, checks)
    assert [item.row_no for item in built.held] == [row.row_no for row in built.rows[:2]]
    assert built == reference(db_session, sheet_id)


def test_removed_dictionary_entry_no_longer_holds_a_row(client, db_session, factories):  # noqa: F811
    sheet_id, checks = stocked_sheet(client, db_session, factories)
    contractor = db_session.scalars(
        so.sa.select(Contractor).where(Contractor.title == "Северный Ветер")
    ).one()
    contractor.title = "Тихая Гавань"
    db_session.commit()
    built = built_with(db_session, sheet_id, checks)
    assert not built.held and built == reference(db_session, sheet_id)


def test_changed_row_text_is_checked_again(client, db_session, factories):  # noqa: F811
    sheet_id, checks = stocked_sheet(client, db_session, factories)
    check = db_session.get(so.SheetCheck, sheet_id)
    rows = [dict(row) for row in check.rows]
    rows[2]["title"] = "ул. Садовая, 5"
    rows[3]["comment"] = "Северный Ветер"
    check.rows = rows
    db_session.commit()
    built = built_with(db_session, sheet_id, checks)
    assert len(built.held) == 3 and built == reference(db_session, sheet_id)


def test_release_with_stocked_answers(client, db_session, factories, admin):  # noqa: F811
    seed(db_session, factories, contractors=["Фасад"])
    sheet_id = make(client, *long_section("Фасад"))
    checks = so.Checks()
    assert built_with(db_session, sheet_id, checks).held
    release_all(client, admin, sheet_id)
    built = built_with(db_session, sheet_id, checks)
    assert not built.held and built == reference(db_session, sheet_id)


@pytest.mark.parametrize("share", [0, 0.3, 0.9])
def test_stock_within_a_small_limit_equals_the_exact_pass(client, db_session, factories, share):  # noqa: F811
    sheet_id, full = stocked_sheet(client, db_session, factories)
    limit = int(full.weight * share)
    checks = so.Checks(limit)
    expected = reference(db_session, sheet_id)
    assert expected.held
    for _ in range(3):
        assert built_with(db_session, sheet_id, checks) == expected
        assert checks.weight <= limit < full.weight


def test_stock_keeps_only_the_answers_of_the_last_assembly(client, db_session, factories):  # noqa: F811
    sheet_id, checks = stocked_sheet(client, db_session, factories)
    weight = checks.weight
    assert any("Заря" in text for text in checks._marks)
    db_session.get(so.SheetCheck, sheet_id).hidden_words = ["Заря"]
    db_session.commit()
    built_with(db_session, sheet_id, checks)
    assert not any("Заря" in text for text in checks._marks)
    assert not any("Заря" in text for unit in checks._entries for text in unit)
    db_session.get(so.SheetCheck, sheet_id).hidden_words = []
    db_session.commit()
    built_with(db_session, sheet_id, checks)
    assert checks.weight == weight > 0


def test_unexpected_text_is_searched_by_the_whole_dictionary():
    """Общий отбор сделан для других текстов: записи нового в нём нет."""
    checks = so.Checks()
    checks.start(fictional_lookup(), so._views)
    checks.expect([("кладка",)])
    assert checks.entries(("Берёзка",)) == (("contractor", "берёзка"),)


def test_stock_belongs_to_one_sheet_and_survives_a_failure(
    client, db_session, factories, monkeypatch  # noqa: F811
):
    seed(db_session, factories, contractors=["Северный Ветер"])
    first, second = (
        make(client, W("Монтаж Северный Ветер"), W(f"Кладка {name}")) for name in ("А1", "Б2")
    )
    sheet_view.clear_cache()
    real, used = sheet_view.build_outgoing, []

    def fail(*args, **kwargs):
        assert used[1][1]._lookup is not None
        raise RuntimeError("сборка прервана")

    def spy(db, check, *, checks, **kwargs):
        used.append((check.id, checks))
        with pytest.MonkeyPatch.context() as patch:
            if len(used) == 2:  # запас к этому месту уже начат
                patch.setattr(so, "build_parts", fail)
            return real(db, check, checks=checks, **kwargs)

    monkeypatch.setattr(sheet_view, "build_outgoing", spy)

    def build(sheet_id, hidden):
        check = db_session.get(so.SheetCheck, sheet_id)
        check.hidden_words = hidden
        db_session.commit()
        built = sheet_view.cached_outgoing(db_session, check, settings=settings)
        assert built == reference(db_session, sheet_id)

    build(first, [])
    with pytest.raises(RuntimeError):
        build(first, ["Монтаж"])
    assert used[1][1]._lookup is None  # и после ошибки прошлое отпущено
    build(first, ["Монтаж"])
    build(second, [])
    assert [sheet for sheet, _ in used] == [first, first, first, second]
    assert used[0][1] is used[1][1] is used[2][1] is not used[3][1]
    sheet_view.clear_cache()
    build(first, ["Монтаж"])
    assert used[4][1] is not used[0][1]


_WORDS = ("Северный", "Ветер", "Северный Ветер", "Заря", "кладка")
_NAMES = ("Северный Ветер", "Заря")
_ACTIONS = ("hide", "show", "text", "text", "swap", "add", "drop", "release", "release", "fail")


@pytest.mark.parametrize("limit", [so._CHECKS_LIMIT, 6000])
def test_any_sequence_of_actions_equals_the_exact_pass(
    client, db_session, factories, admin, limit  # noqa: F811
):
    """Один запас на все действия подряд, вместе с прерванными сборками."""
    seen: set[str] = set()
    for seed_value in (1, 2, 9):
        rnd = random.Random(seed_value)

        def text(rnd=rnd) -> str:
            return " ".join(rnd.choice(_WORDS) for _ in range(rnd.randint(1, 2)))

        items = []
        for number in range(1, 4):  # имя складывается и в заголовке второй части
            titles = ("Северный", "Ветер") if number == 3 else (text(), text())
            items += [S(str(number), titles[0], unit=None), S(f"{number}.1", titles[1], unit=None)]
            items += [W(text(), comment=rnd.choice([None, text()])) for _ in range(4)]
        sheet_id = make(client, *items, *(W(f"Кирпич {i}") for i in range(260)))
        check = db_session.get(so.SheetCheck, sheet_id)
        rows = [dict(row) for row in check.rows]
        for row in rows:
            if "." in (row["number"] or ""):
                row["number"] = "см"  # названия разделов в заголовке встают рядом
        check.rows = rows
        seed(db_session, factories, contractors=["Северный Ветер"])
        checks = so.Checks(limit)
        built = built_with(db_session, sheet_id, checks)
        for step in range(12):
            action = rnd.choice(_ACTIONS)
            check = db_session.get(so.SheetCheck, sheet_id)
            rows = [dict(row) for row in check.rows]
            first, second = rnd.sample(range(18), 2)
            if action == "hide":
                check.hidden_words = list({*check.hidden_words, rnd.choice(["Заря", "кладка", "Ветер"])})
            elif action == "show":
                check.hidden_words = check.hidden_words[1:]
            elif action == "text":
                rows[first]["title"] = text()
            elif action == "swap":
                rows[first]["title"], rows[second]["title"] = (
                    rows[second]["title"], rows[first]["title"]
                )
            elif action == "add":
                factories.ContractorFactory.create(title=rnd.choice(_NAMES))
            elif action == "drop":
                names = so.sa.select(Contractor).where(Contractor.title.in_(_NAMES))
                for contractor in db_session.scalars(names):
                    contractor.title = f"Прочее {contractor.id}"
            elif action == "release":
                for (kind, name), record in built.releasable.items():
                    db_session.merge(
                        SheetDictionaryRelease(
                            check_id=sheet_id,
                            entry_kind=kind,
                            entry_text=name,
                            revision=check.revision,
                            rows_hash=record.rows_hash,
                            released_by=admin.id,
                            released_at=so.sa.func.now(),
                        )
                    )
            check.rows = rows
            db_session.commit()
            if action == "fail":
                with pytest.MonkeyPatch.context() as patch:
                    patch.setattr(so, rnd.choice(["build_parts", "find_marks", "_scanned"]), None)
                    try:
                        built_with(db_session, sheet_id, checks)
                    except TypeError:
                        seen.add("fail")
            built = built_with(db_session, sheet_id, checks)
            expected = reference(db_session, sheet_id)
            assert built == expected, (seed_value, step, action)
            assert checks.weight <= limit
            seen |= {
                name
                for name, found in (
                    ("held", expected.held),
                    ("blocked", expected.blocked_rows),
                    ("header", expected.header_blocks),
                    ("released", any(r.released for r in expected.releasable.values())),
                )
                if found
            }
    assert seen == {"fail", "held", "blocked", "header", "released"}


# --- Предпроверка замен -------------------------------------------------------


def test_letters_equal_for_the_search_are_equal_for_the_needle():
    cased = "".join(
        char
        for char in map(chr, range(sys.maxunicode + 1))
        if char.lower() != char or char.upper() != char or char.casefold() != char
    )
    assert len(cased) > 2000
    for char in cased:
        for match in re.findall(re.escape(char), cased, re.IGNORECASE):
            assert so._lowered(match) == so._lowered(char), (char, match)


def test_replacement_with_the_needle_equals_the_one_without():
    texts = random_texts(3, 1500)
    phrases = ["Северный Ветер", "берёзка", "ЖК1", "PОCA", "o'Nordik", "7", "гп-77/5"]
    terms = [
        term for phrase in phrases for term in so._terms(phrase, [phrase], "[скрыто]", 4)
    ]
    plain = [replace(term, needle="") for term in terms]
    changed = 0
    for text in texts:
        found, expected = set(), set()
        assert so._replace(text, terms, found) == so._replace(text, plain, expected), text
        assert found == expected
        changed += bool(found)
    assert changed > len(texts) / 4
