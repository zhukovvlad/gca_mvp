"""Что уходит модели: окно `/api/v1/sheets/{id}/outgoing` (спека проверки ведомости §4.2,
§4.3, §9 пп. 6-9, 14). Все объекты, компании, адреса и реквизиты вымышленные."""
from __future__ import annotations

import datetime as dt
import json
import logging
import time

import pytest
import sqlalchemy as sa

from config import settings
from crud import sheet_words
from models import SheetCheck, SheetDictionaryRelease, UserRole
from services import sheet_word_groups as groups_module
from services.sheet_outgoing import build_outgoing, sendable_part, unfamiliar_words
from tests.integration.test_sheets_api import (
    API,
    _client,
    decided,
    get,
    model,  # noqa: F401 — фикстура замечаний «модели»
    typos,
    upload,
)
from tests.sheet_files import S, W, book

pytestmark = pytest.mark.integration

FIRST = 12
LOT = "Лот №1_Речной квартал_Генподряд"


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    sheet_words.clear_cache()
    monkeypatch.setattr(settings, "SHEET_CHECK_CUSTOMER_NAMES", "")
    yield
    sheet_words.clear_cache()


@pytest.fixture
def client(db_session, factories, tmp_storage):
    user = factories.UserFactory.create(role=UserRole.member)
    db_session.commit()
    with _client(db_session, user, tmp_storage) as c:
        yield c


@pytest.fixture
def admin(db_session, factories):
    user = factories.UserFactory.create(role=UserRole.admin)
    db_session.commit()
    return user


@pytest.fixture
def home(db_session, factories):
    """Объект ведомости."""
    obj = factories.ObjectFactory.create(
        title="ЖК «Берег»",
        address="г. Москва, Примерная улица, 5",
        area_aboveground_sp=12345,
        area_underground_sp=0,
    )
    db_session.commit()
    return obj


def make(client, *items, **form) -> int:
    response = upload(client, book(*items), **form)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def window(client, sheet_id: int) -> dict:
    response = client.get(f"{API}/{sheet_id}/outgoing")
    assert response.status_code == 200, response.text
    return response.json()


def change(client, sheet_id: int, *, revision: int = 1, **body):
    return client.put(f"{API}/{sheet_id}/outgoing", json={"revision": revision, **body})


def changed(client, sheet_id: int, **body) -> dict:
    response = change(client, sheet_id, **body)
    assert response.status_code == 200, response.text
    return response.json()


def release(client, sheet_id: int, record: dict, *, revision: int = 1):
    body = {key: record[key] for key in ("kind", "text", "rows_hash")}
    return client.post(
        f"{API}/{sheet_id}/outgoing/release", json={"revision": revision, **body}
    )


def outgoing(db_session, sheet_id: int):
    check = db_session.get(SheetCheck, sheet_id, populate_existing=True)
    return build_outgoing(db_session, check, settings=settings)


def lines(data: dict) -> list[str]:
    return [line for part in data["parts"] for line in part["lines"]]


def bodies(db_session, sheet_id: int) -> str:
    """Всё изменяемое содержимое тел: сообщения пользователя."""
    built = outgoing(db_session, sheet_id)
    return "\n".join(part.body["messages"][1]["content"] for part in built.parts)


def titles(data: dict) -> list[str]:
    return [line.split("|")[2] for line in lines(data)]


def held(data: dict) -> dict[int, str]:
    return {item["row_no"]: item["reason"] for item in data["held"]}


def hashes(data: dict) -> list[str]:
    return [part["request_hash"] for part in data["parts"]]


# --- Закрытый список --------------------------------------------------------


def test_only_the_allowed_fields_go_out(client, db_session, home):
    items = [
        W("Лот №1_Меткалот_Генподряд"),
        S("1", "Меткараздел", article="9.9 Меткастатья", comment="Меткакомм"),
        W("Меткаимя", unit="меткаед", quantity=777123, comment="Меткапримечание", offered=888321,
          price=999555),
    ]
    data = book(*items, headers={"T": "Комментарий участника"})
    response = upload(client, data, name="Меткафайл.xlsx", object_id=str(home.id))
    sheet_id = response.json()["id"]
    body = json.dumps(
        [part.body["messages"][1] for part in outgoing(db_session, sheet_id).parts],
        ensure_ascii=False,
    )
    for allowed in ("Меткараздел", "Меткакомм", "Меткаимя", "меткаед", "777123",
                    "Меткапримечание"):
        assert allowed in body
    for forbidden in ("Меткалот", "Меткастатья", "888321", "999555", "Меткафайл", "Берег",
                      "Примерная", "12345", "Тендер", "Вымышленный"):
        assert forbidden not in body


def test_text_in_the_quantity_cell_does_not_go_out(client, db_session):
    sheet_id = make(client, W("Кладка", quantity="по смете Иванова"))
    assert lines(window(client, sheet_id)) == ["1|работа|Кладка|шт||"]


def test_text_in_the_number_cell_does_not_go_out(client, db_session):
    sheet_id = make(client, S("см. письмо Иванова", "Стены"))
    assert lines(window(client, sheet_id)) == ["1|раздел|Стены|||"]


def test_pipe_and_line_breaks_keep_the_field_layout(client, db_session):
    sheet_id = make(client, W("Кладка | стен\r\nв 2 слоя\u200b", comment="раз\n\nдва"))
    assert lines(window(client, sheet_id)) == ["1|работа|Кладка / стен / в 2 слоя|шт|5|раз / два"]


# --- Замены -----------------------------------------------------------------


def test_object_name_is_replaced_as_a_whole_word(client, db_session, home):
    sheet_id = make(
        client, W("Ограда ЖК «Берег» у БЕРЕГ"), W("Береговая полоса"), object_id=str(home.id)
    )
    assert titles(window(client, sheet_id)) == [
        "Ограда [объект] у [объект]", "Береговая полоса"
    ]


def test_object_name_is_replaced_in_the_unit_and_the_comment(client, db_session, home):
    sheet_id = make(
        client, W("Забор", unit="компл Берег", comment="у ЖК «Берег»"), object_id=str(home.id)
    )
    assert lines(window(client, sheet_id)) == ["1|работа|Забор|компл [объект]|5|у [объект]"]


def test_address_words_are_replaced_but_not_moscow(client, db_session, home):
    sheet_id = make(client, W("Въезд с Примерная, Москва"), object_id=str(home.id))
    assert titles(window(client, sheet_id)) == ["Въезд с [адрес], Москва"]


def test_name_from_the_lot_line_is_replaced(client, db_session):
    sheet_id = make(client, W(LOT), W("Забор речной квартал, генподряд"))
    assert titles(window(client, sheet_id)) == ["Забор [объект], генподряд"]


def test_customer_from_settings_is_replaced(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "SHEET_CHECK_CUSTOMER_NAMES", "Вымысел-Групп, Пример")
    sheet_id = make(client, W("Двери АО «ВЫМЫСЕЛ ГРУПП» и Пример"))
    data = window(client, sheet_id)
    assert titles(data) == ["Двери АО «[заказчик]» и [заказчик]"]
    assert data["held"] == []


def test_human_word_is_replaced_in_every_row_and_header(client, db_session):
    items = [S("1", "Корпус Заря"), *(W(f"Работа ЗАРЯ {i}") for i in range(300))]
    sheet_id = make(client, *items)
    before = window(client, sheet_id)
    after = changed(client, sheet_id, hide=["заря"])
    assert "заря" not in bodies(db_session, sheet_id).casefold()
    assert after["parts"][1]["header"].endswith("1 Корпус [скрыто]")
    assert len(before["parts"]) == len(after["parts"]) == 2


def test_hidden_word_does_not_touch_a_longer_word(client, db_session):
    sheet_id = make(client, W("Берег и Береговая"))
    assert titles(changed(client, sheet_id, hide=["Берег"])) == ["[скрыто] и Береговая"]


def test_hidden_word_glued_to_digits_is_hidden(client, db_session):
    sheet_id = make(client, W("Панель Norden25"))
    assert titles(changed(client, sheet_id, hide=["Norden"])) == ["Панель [скрыто]25"]


def test_hiding_a_word_that_is_not_in_the_sheet_is_refused(client, db_session):
    sheet_id = make(client, W("Кладка"))
    response = change(client, sheet_id, hide=["Заря"])
    assert response.status_code == 422 and response.json()["detail"]["code"] == "word_not_found"


def test_window_tells_what_was_hidden_and_by_whom(client, db_session, home):
    sheet_id = make(client, W("Забор Берег"), W("Щит Заря"), object_id=str(home.id))
    data = changed(client, sheet_id, hide=["Заря"])
    assert data["hidden"] == [
        {"word": "ЖК «Берег»", "mask": "[объект]", "rows": [FIRST], "manual": False},
        {"word": "Заря", "mask": "[скрыто]", "rows": [FIRST + 1], "manual": True},
    ]


def test_returning_a_word_restores_the_hashes(client, db_session):
    sheet_id = make(client, W("Щит Заря"))
    before = hashes(window(client, sheet_id))
    assert hashes(changed(client, sheet_id, hide=["Заря"])) != before
    assert hashes(changed(client, sheet_id, show=["ЗАРЯ"])) == before


# --- Признаки, словарь, убранные -------------------------------------------


def test_row_with_a_mark_is_held_and_others_go(client, db_session):
    sheet_id = make(client, W("Кладка"), W("Двери", comment="тел. +7 900 000-00-00"))
    data = window(client, sheet_id)
    assert titles(data) == ["Кладка"]
    assert held(data) == {FIRST + 1: "mark"}
    assert data["held"][0]["detail"] == "phone" and data["held"][0]["releasable"] is False
    assert "900" not in bodies(db_session, sheet_id)


def test_mark_split_by_a_line_break_is_held(client, db_session):
    sheet_id = make(client, W("Въезд с ул.\nЛесная"))
    assert held(window(client, sheet_id)) == {FIRST: "mark"}


def test_row_with_a_contractor_from_the_base_is_held(client, db_session, factories):
    factories.ContractorFactory.create(title="ООО «Северный Ветер»")
    db_session.commit()
    sheet_id = make(client, W("Монтаж северный ветер"), W("Кладка"))
    data = window(client, sheet_id)
    assert titles(data) == ["Кладка"]
    assert data["held"][0]["entry"] == {"kind": "contractor", "text": "северный ветер"}
    assert data["held"][0]["releasable"] is True
    row = data["rows"][0]
    assert (row["title"], row["held"]) == ("Монтаж северный ветер", "dictionary")


def test_skipped_rows_go_together_with_their_twins(client, db_session):
    sheet_id = make(client, W("Кладка"), W("Кладка"), W("Штукатурка"))
    data = changed(client, sheet_id, skip=[FIRST])
    assert titles(data) == ["Штукатурка"]
    assert held(data) == {FIRST: "skipped", FIRST + 1: "skipped"}
    assert held(changed(client, sheet_id, restore=[FIRST + 1])) == {}


def test_skip_stays_after_a_row_is_inserted_and_the_file_replaced(client, db_session):
    sheet_id = make(client, W("Кладка"), W("Штукатурка"))
    changed(client, sheet_id, skip=[FIRST + 1])
    response = client.put(
        f"{API}/{sheet_id}/file",
        files={"file": ("другой.xlsx", book(W("Новая"), W("Кладка"), W("Штукатурка")))},
        data={"revision": "1"},
    )
    assert response.status_code == 200, response.text
    data = window(client, sheet_id)
    assert titles(data) == ["Новая", "Кладка"] and held(data) == {FIRST + 2: "skipped"}


def test_unknown_row_cannot_be_skipped(client, db_session):
    sheet_id = make(client, W("Кладка"))
    assert change(client, sheet_id, skip=[999]).status_code == 404


def test_change_with_a_stale_revision_is_refused(client, db_session):
    sheet_id = make(client, W("Кладка"))
    response = change(client, sheet_id, revision=2, skip=[FIRST])
    assert response.status_code == 409 and response.json()["detail"]["code"] == "sheet_changed"
    assert held(window(client, sheet_id)) == {}


def test_change_does_not_raise_the_revision(client, db_session):
    sheet_id = make(client, W("Кладка"))
    assert changed(client, sheet_id, skip=[FIRST])["revision"] == 1


# --- Заголовок части ---------------------------------------------------------


def long_section(title: str, comment=None) -> list:
    return [S("1", title, comment=comment), *(W(f"Работа {i}") for i in range(300))]


def check_header(db_session, client, sheet_id: int, secret: str, expected: str):
    data = window(client, sheet_id)
    assert data["parts"][1]["header"] == f"Разделы, в которых начинается эта часть: {expected}"
    assert secret.casefold() not in bodies(db_session, sheet_id).casefold()


def test_header_of_a_section_held_by_the_dictionary(client, db_session, factories):
    factories.ContractorFactory.create(title="Северный Ветер")
    db_session.commit()
    sheet_id = make(client, *long_section("Работы Северный Ветер"))
    check_header(db_session, client, sheet_id, "Ветер", "1 раздел без названия")


def test_header_of_a_section_held_by_a_mark(client, db_session):
    sheet_id = make(client, *long_section("Дом на ул. Лесной"))
    check_header(db_session, client, sheet_id, "Лесной", "1 раздел без названия")


def test_header_of_a_section_removed_by_a_human(client, db_session):
    sheet_id = make(client, *long_section("Очередь Заря"))
    changed(client, sheet_id, skip=[FIRST])
    check_header(db_session, client, sheet_id, "Заря", "1 раздел без названия")


def test_header_of_a_section_with_a_hidden_word(client, db_session):
    sheet_id = make(client, *long_section("Очередь Заря"))
    changed(client, sheet_id, hide=["Заря"])
    check_header(db_session, client, sheet_id, "Заря", "1 Очередь [скрыто]")


def test_window_equals_the_request_body(client, db_session):
    sheet_id = make(client, *long_section("Очередь Заря"))
    data = changed(client, sheet_id, hide=["Заря"])
    built = outgoing(db_session, sheet_id)
    assert len(built.parts) == len(data["parts"]) == 2
    for part, shown in zip(built.parts, data["parts"], strict=True):
        content = part.body["messages"][1]["content"]
        expected = "\n".join(shown["lines"])
        if shown["header"]:
            expected = f"{shown['header']}\n\n{expected}"
        assert content == expected
        assert shown["request_hash"] == part.request_hash
    assert [p["request_hash"] for p in data["parts"]] == hashes(data)


# --- Последняя проверка и отправляемость ------------------------------------


def split_name(client, db_session, factories) -> int:
    """Имя подрядчика разорвано между названием и единицей: по графам его нет."""
    factories.ContractorFactory.create(title="Северный Ветер")
    db_session.commit()
    return make(client, W("Монтаж Северный", unit="Ветер", quantity=None), W("Кладка"))


def test_last_check_catches_a_name_split_between_fields(client, db_session, factories):
    sheet_id = split_name(client, db_session, factories)
    built = outgoing(db_session, sheet_id)
    assert built.held == ()
    assert built.blocked_parts == {built.parts[0].request_hash}
    data = window(client, sheet_id)
    assert data["parts"][0]["blocked"] is True and data["blocked_rows"] == [FIRST]


def test_last_check_catches_a_mark_split_between_fields(client, db_session):
    """По графам признака нет: «ИНН» в названии, число в комментарии."""
    items = W("ИНН", unit=None, quantity=None, comment="7700000000"), W("Кладка")
    sheet_id = make(client, *items)
    built = outgoing(db_session, sheet_id)
    assert built.held == ()
    assert built.blocked_parts == {built.parts[0].request_hash}
    assert built.blocked_rows == {FIRST}


def test_sendable_part_needs_a_current_hash(client, db_session):
    sheet_id = make(client, W("Щит Заря"))
    old = outgoing(db_session, sheet_id).parts[0]
    assert sendable_part(outgoing(db_session, sheet_id), old.request_hash).body == old.body
    changed(client, sheet_id, hide=["Заря"])
    assert sendable_part(outgoing(db_session, sheet_id), old.request_hash) is None


def test_sendable_part_refuses_a_blocked_part(client, db_session, factories):
    sheet_id = split_name(client, db_session, factories)
    built = outgoing(db_session, sheet_id)
    assert sendable_part(built, built.parts[0].request_hash) is None


def test_sendable_part_refuses_an_unknown_hash(client, db_session):
    sheet_id = make(client, W("Кладка"))
    assert sendable_part(outgoing(db_session, sheet_id), "0" * 64) is None


def test_new_entry_blocks_a_part_with_the_same_hash(client, db_session, factories):
    sheet_id = make(client, W("Монтаж Северный", unit="Ветер", quantity=None))
    old = outgoing(db_session, sheet_id).parts[0]
    assert sendable_part(outgoing(db_session, sheet_id), old.request_hash) is not None
    factories.ContractorFactory.create(title="Северный Ветер")
    db_session.commit()
    after = outgoing(db_session, sheet_id)
    assert after.parts[0].request_hash == old.request_hash
    assert sendable_part(after, old.request_hash) is None


# --- Незнакомые слова -------------------------------------------------------


def estimate_of(db_session, factories, title: str, *names: str, comment=None):
    """Смета договора объекта `title` со строками `names`."""
    obj = factories.ObjectFactory.create(title=title)
    contract = factories.ContractFactory.create(object=obj)
    proposal = factories.ProposalFactory.create(
        lot=factories.LotFactory.create(
            estimate=factories.EstimateFactory.create(contract=contract)
        )
    )
    for name in names:
        factories.PositionItemFactory.create(
            proposal=proposal, job_title_in_proposal=name, comment_organizer=comment
        )
    db_session.commit()
    return obj


def unknown(data: dict) -> set[str]:
    return {item["word"] for item in data["unfamiliar"]}


def test_word_of_another_object_is_familiar(client, db_session, factories, home):
    estimate_of(db_session, factories, "Дальний", "Плитка Норден", comment="марка Аксис")
    sheet_id = make(client, W("Плитка Норден Аксис Заря"), object_id=str(home.id))
    assert unknown(window(client, sheet_id)) == {"Заря"}


def test_word_of_the_own_object_is_unfamiliar(client, db_session, factories):
    own = estimate_of(db_session, factories, "Дальний", "Плитка Норден")
    sheet_id = make(client, W("Плитка Норден"), object_id=str(own.id))
    assert unknown(window(client, sheet_id)) == {"Плитка", "Норден"}


def test_object_named_in_the_lot_line_is_excluded(client, db_session, factories):
    estimate_of(db_session, factories, "Речной квартал", "Плитка Норден")
    sheet_id = make(client, W(LOT), W("Плитка Норден"))
    assert unknown(window(client, sheet_id)) == {"Плитка", "Норден"}


def test_known_words_are_read_once_an_hour(db_session, factories):
    estimate_of(db_session, factories, "Дальний", "Плитка Норден")
    start = dt.datetime(2026, 1, 1, tzinfo=dt.UTC)
    own = frozenset({0})
    first = sheet_words.known_words(db_session, own_objects=own, now=start)
    assert "норден" in first

    statements = []

    def record(*args):
        statements.append(args[2])

    connection = db_session.connection()
    sa.event.listen(connection, "before_cursor_execute", record)
    try:
        sheet_words.known_words(
            db_session, own_objects=frozenset(), now=start + dt.timedelta(minutes=59)
        )
        assert statements == []
        sheet_words.known_words(db_session, own_objects=own, now=start + dt.timedelta(minutes=61))
        assert statements
    finally:
        sa.event.remove(connection, "before_cursor_execute", record)


# --- «Это обычное слово» ----------------------------------------------------


@pytest.fixture
def common(db_session, factories):
    factories.ContractorFactory.create(title="Фасад")
    db_session.commit()


def release_all(client, admin, sheet_id: int):
    client.login(admin)
    record = window(client, sheet_id)["releasable"][0]
    response = release(client, sheet_id, record)
    assert response.status_code == 200, response.text
    return response.json()


def test_release_frees_every_shown_row_of_the_entry(client, db_session, admin, common):
    sheet_id = make(client, W("Фасад утеплить"), W("Фасад окрасить"))
    assert len(window(client, sheet_id)["releasable"][0]["rows"]) == 2
    data = release_all(client, admin, sheet_id)
    assert data["held"] == [] and titles(data) == ["Фасад утеплить", "Фасад окрасить"]
    assert data["parts"][0]["blocked"] is False


def test_release_does_not_cover_a_split_name_elsewhere(client, db_session, factories, admin):
    factories.ContractorFactory.create(title="Северный Ветер")
    db_session.commit()
    sheet_id = make(
        client, W("Северный Ветер"), W("Монтаж Северный", unit="Ветер", quantity=None)
    )
    data = release_all(client, admin, sheet_id)
    assert data["held"] == [] and data["blocked_rows"] == [FIRST + 1]


def test_changed_row_is_held_again(client, db_session, admin, common):
    sheet_id = make(client, W("Фасад Заря"))
    release_all(client, admin, sheet_id)
    data = changed(client, sheet_id, hide=["Заря"])
    assert held(data) == {FIRST: "dictionary"}


def test_new_row_with_the_entry_holds_all(client, db_session, admin, common):
    sheet_id = make(client, W("Фасад утеплить"), W("Фасад окрасить"))
    release_all(client, admin, sheet_id)
    check = db_session.get(SheetCheck, sheet_id)
    extra = dict(check.rows[0], row_no=99)
    extra["title"] = "Фасад новый"
    check.rows = [*check.rows, extra]
    db_session.commit()
    assert held(window(client, sheet_id)) == dict.fromkeys((FIRST, FIRST + 1, 99), "dictionary")
    assert titles(window(client, sheet_id)) == []


def test_replacing_with_the_same_file_holds_again(client, db_session, admin, common):
    data = book(W("Фасад утеплить"))
    sheet_id = upload(client, data).json()["id"]
    release_all(client, admin, sheet_id)
    response = client.put(
        f"{API}/{sheet_id}/file", files={"file": ("а.xlsx", data)}, data={"revision": "1"}
    )
    assert response.status_code == 200, response.text
    assert held(window(client, sheet_id)) == {FIRST: "dictionary"}


def test_release_is_for_one_sheet(client, db_session, admin, common):
    first = make(client, W("Фасад утеплить"))
    second = make(client, W("Фасад утеплить"))
    release_all(client, admin, first)
    assert held(window(client, second)) == {FIRST: "dictionary"}


def test_member_cannot_release(client, db_session, common):
    sheet_id = make(client, W("Фасад утеплить"))
    record = window(client, sheet_id)["releasable"][0]
    assert release(client, sheet_id, record).status_code == 403
    assert db_session.scalar(sa.select(sa.func.count()).select_from(SheetDictionaryRelease)) == 0


def test_release_of_rows_changed_since_shown_is_refused(client, db_session, admin, common):
    sheet_id = make(client, W("Фасад Заря"))
    record = window(client, sheet_id)["releasable"][0]
    changed(client, sheet_id, hide=["Заря"])
    client.login(admin)
    response = release(client, sheet_id, record)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "text_changed"
    assert held(window(client, sheet_id)) == {FIRST: "dictionary"}


def test_release_with_a_stale_revision_is_refused(client, db_session, admin, common):
    sheet_id = make(client, W("Фасад утеплить"))
    record = window(client, sheet_id)["releasable"][0]
    client.login(admin)
    response = release(client, sheet_id, record, revision=2)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "sheet_changed"


def test_release_can_be_repeated(client, db_session, admin, common):
    sheet_id = make(client, W("Фасад Заря"))
    release_all(client, admin, sheet_id)
    changed(client, sheet_id, hide=["Заря"])
    assert release_all(client, admin, sheet_id)["held"] == []


# --- Ответ и скорость -------------------------------------------------------


def test_window_has_parts_totals_and_price(client, db_session):
    sheet_id = make(client, *long_section("Стены"))
    data = window(client, sheet_id)
    assert data["totals"]["rows"] == 301 and data["totals"]["parts"] == 2
    assert [part["state"] for part in data["parts"]] == ["new", "new"]
    assert float(data["totals"]["price_usd"]) == pytest.approx(
        sum(float(part["price_usd"]) for part in data["parts"])
    )


def test_window_of_a_missing_sheet(client, db_session):
    assert client.get(f"{API}/999999/outgoing").status_code == 404


def test_window_of_1500_rows_with_no_known_words_is_fast(client, db_session, factories, home):
    for number in range(150):
        factories.ContractorFactory.create(title=f"Вымышленный подрядчик номер {number}")
        factories.ObjectFactory.create(title=f"Объект выдуманный {number}")
    db_session.commit()
    items = [W(f"Работа Норден{i} по устройству", comment="по проекту") for i in range(1500)]
    sheet_id = make(client, *items, object_id=str(home.id))
    started = time.perf_counter()
    data = window(client, sheet_id)
    assert time.perf_counter() - started < 3
    assert data["totals"]["rows"] == 1500


# --- Сборка не видит исходного текста; принятая правка ----------------------


def test_held_and_skipped_rows_have_no_text_in_the_assembly(client, db_session):
    sheet_id = make(client, W("Въезд с ул. Лесной", comment="ночью"), W("Щит", comment="Заря"))
    changed(client, sheet_id, skip=[FIRST + 1])
    built = outgoing(db_session, sheet_id)
    assert [(r.title, r.unit, r.quantity, r.comment, r.sent) for r in built.rows] == [
        (None, None, None, None, False)
    ] * 2


def test_accepted_typo_does_not_change_the_hashes(client, db_session, model):  # noqa: F811
    model.append(typos({"Кладко": "Кладка"}))
    sheet_id = make(client, W("Кладко стен"))
    before = hashes(window(client, sheet_id))
    sheet = get(client, sheet_id)
    decided(client, sheet, [sheet["groups"][0]["rows"][0]["key"]], "accept")
    assert hashes(window(client, sheet_id)) == before


def test_released_section_title_does_not_block_the_parts_under_it(
    client, db_session, factories, admin
):
    factories.ContractorFactory.create(title="Фасад")
    db_session.commit()
    sheet_id = make(client, *long_section("Фасад"))
    data = release_all(client, admin, sheet_id)
    assert data["parts"][1]["header"].endswith("1 Фасад")
    assert [part["blocked"] for part in data["parts"]] == [False, False]


def test_words_of_a_tender_round_are_read_too(client, db_session, factories):
    obj = factories.ObjectFactory.create(title="Дальний")
    tender = factories.TenderFactory.create(object=obj)
    tender_round = factories.TenderRoundFactory.create(tender=tender)
    proposal = factories.ProposalFactory.create(
        contractor=None,
        is_baseline=True,
        lot=factories.LotFactory.create(
            estimate=factories.EstimateFactory.create(contract=None, round_id=tender_round.id)
        ),
    )
    factories.PositionItemFactory.create(proposal=proposal, job_title_in_proposal="Норден")
    db_session.commit()
    estimate_of(db_session, factories, "Ближний", "Норден")
    sheet_id = make(client, W("Норден"))
    assert unknown(window(client, sheet_id)) == set()


# --- Ревью: заглавные буквы, типографские знаки, варианты написания ----------


def sent_text(db_session, sheet_id: int) -> str:
    """Тела только тех частей, которые вправе уйти."""
    built = outgoing(db_session, sheet_id)
    return "\n".join(
        part.body["messages"][1]["content"]
        for part in built.parts
        if sendable_part(built, part.request_hash) is not None
    )


@pytest.mark.parametrize(
    "title",
    [
        "УЛИЦА ПОЛЕВАЯ", "ПРОСПЕКТА МИРА", "1500 РУБ", "1500 РУБЛЕЙ", "сайт ROMASHKA.RU",
        "ооо «ромашка»", "888-ту", "+7 900 000\u201300\u201300", "888\u2011ТУ",
        "ул Полевая", "Полевая ул., 5",
    ],
)
def test_review_marks_hold_the_row_with_the_original_text(client, db_session, title):
    sheet_id = make(client, W(title))
    data = window(client, sheet_id)
    assert held(data) == {FIRST: "mark"} and lines(data) == []
    assert data["rows"][0]["title"] == title


def test_contract_and_tender_numbers_with_other_dashes_hold_rows(client, db_session, factories):
    factories.ContractFactory.create(contract_number="ГП-77/5")
    factories.TenderFactory.create(tender_number="Т-4455")
    db_session.commit()
    sheet_id = make(client, W("по ГП\u201177/5"), W("лот Т\u20134455"), W("Кладка"))
    assert held(window(client, sheet_id)) == {FIRST: "dictionary", FIRST + 1: "dictionary"}


def test_org_form_before_a_replaced_name_still_holds(client, db_session, home):
    sheet_id = make(client, W("ООО «Берег Девелопмент»"), object_id=str(home.id))
    assert held(window(client, sheet_id)) == {FIRST: "mark"}


@pytest.mark.parametrize(
    ("item", "secret"),
    [
        (W("ИНН", unit=None, quantity=7700000000), "7700000000"),
        (W("Телефон +7", unit=None, quantity=9000000000), "9000000000"),
        (W("ИНН", quantity=None, comment="7700000000"), "7700000000"),
        (W("Поставка ООО", unit=None, quantity=None, comment="«Ромашка»"), "Ромашка"),
        (W("Въезд с ул.", unit=None, quantity=None, comment="Полевая, 5"), "Полевая"),
        (W("Монтаж Северный", quantity=None, comment="Ветер"), "Ветер"),
    ],
)
def test_last_check_reads_the_body_and_the_glued_fields(
    client, db_session, factories, item, secret
):
    factories.ContractorFactory.create(title="Северный Ветер")
    db_session.commit()
    sheet_id = make(client, item)
    assert secret not in sent_text(db_session, sheet_id)


@pytest.mark.parametrize(
    "written",
    ["Б\u0045\u0050\u0045Г", "Бе\u0301рег", "Бе-\nрег", "БЕ-\r\nРЕГ"],
)
def test_object_name_written_otherwise_is_replaced(client, db_session, home, written):
    sheet_id = make(client, W(f"Ограда {written} новая"), object_id=str(home.id))
    assert titles(window(client, sheet_id)) == ["Ограда [объект] новая"]


@pytest.mark.parametrize(
    ("name", "written"),
    [("РОСА", "\u0050\u004f\u0043\u0041"), ("\u0050\u004f\u0043\u0041", "РОСА")],
)
def test_word_made_of_look_alikes_is_found_both_ways(client, db_session, name, written):
    sheet_id = make(client, W(f"Ограда {written}"), W(f"Щит {name}"))
    assert titles(changed(client, sheet_id, hide=[name])) == ["Ограда [скрыто]", "Щит [скрыто]"]


def test_original_text_goes_out_not_the_folded_one(client, db_session):
    title = "Ёмкость\u00a0\u2013 COP, 2\u20133 шт"
    sheet_id = make(client, W(title))
    assert titles(window(client, sheet_id)) == [title]


def test_dictionary_ignores_yo_and_look_alikes(client, db_session, factories):
    factories.ContractorFactory.create(title="Берёзка Строй")
    db_session.commit()
    sheet_id = make(client, W("Березка Строй"), W("Бер\u0065зка Стр\u006fй"))
    data = window(client, sheet_id)
    assert held(data) == {FIRST: "dictionary", FIRST + 1: "dictionary"}
    assert data["held"][0]["entry"] == {"kind": "contractor", "text": "берёзка строй"}


# --- Ревью: составное название и строка лота --------------------------------


@pytest.mark.parametrize(
    ("title", "written", "expected"),
    [
        ("26 ЗАРЕЧЬЕ", "Заречье 26", "[объект] 26"),
        ("RONA 1 оч UB2", "щит RONA", "щит [объект]"),
        ("Nordcity Tr. 1 UB8b", "щит Nordcity", "щит [объект]"),
        ("Заречье 3 этап корп. 2", "щит Заречье", "щит [объект]"),
    ],
)
def test_compound_object_name_is_found_without_numbers_and_codes(
    client, db_session, factories, title, written, expected
):
    obj = factories.ObjectFactory.create(title=title, address="")
    db_session.commit()
    sheet_id = make(client, W(written), object_id=str(obj.id))
    assert titles(window(client, sheet_id)) == [expected]


@pytest.mark.parametrize(
    ("title", "written"),
    [("Паркинг 2", "Паркинг подземный"), ("Фасады", "Фасадная система")],
)
def test_short_or_common_rest_of_a_name_is_not_searched_alone(
    client, db_session, factories, title, written
):
    obj = factories.ObjectFactory.create(title=title, address="")
    db_session.commit()
    sheet_id = make(client, W(written), object_id=str(obj.id))
    assert titles(window(client, sheet_id)) == [written]


@pytest.mark.parametrize(
    "lot",
    [
        "Лот №1_Генподряд ЖК Берег",
        "Лот № Берег_ГП",
        "Лот №2 - ЖК «Берег» Генеральный подряд",
        "Лот №3, выполнение работ по Берег",
    ],
)
def test_name_is_cut_out_of_the_lot_line(client, db_session, lot):
    sheet_id = make(client, W(lot), W("Забор Берег"))
    assert titles(window(client, sheet_id)) == ["Забор [объект]"]


def test_work_description_in_the_lot_line_is_not_a_name(client, db_session):
    lot = "Лот №1_Выполнение работ по устройству наружных сетей"
    sheet_id = make(client, W(lot), W("Прокладка наружных сетей"))
    assert titles(window(client, sheet_id)) == ["Прокладка наружных сетей"]


# --- Ревью: знакомые слова --------------------------------------------------


def test_without_an_object_a_word_needs_two_objects(client, db_session, factories):
    estimate_of(db_session, factories, "Дальний", "Плитка Норден")
    estimate_of(db_session, factories, "Ближний", "Плитка Аксис")
    sheet_id = make(client, W("Плитка Норден Аксис"))
    assert unknown(window(client, sheet_id)) == {"Норден", "Аксис"}


def test_words_of_object_titles_are_never_familiar(client, db_session, factories, home):
    estimate_of(db_session, factories, "Nordcity", "Щит Nordcity")
    estimate_of(db_session, factories, "Дальний", "Щит Nordcity")
    sheet_id = make(client, W("Щит Nordcity"), object_id=str(home.id))
    built = outgoing(db_session, sheet_id)
    known = sheet_words.known_words(
        db_session, own_objects=frozenset({home.id}), now=dt.datetime.now(dt.UTC)
    )
    assert "щит" in known and "nordcity" not in known and built.rows


def test_object_in_the_lot_line_is_recognised_through_latin_letters(
    client, db_session, factories
):
    estimate_of(db_session, factories, "МИРА", "Плитка Норден")
    estimate_of(db_session, factories, "Дальний", "Плитка")
    sheet_id = make(client, W("Лот №1 - МИ\u0052А_Генподряд"), W("Плитка Норден"))
    assert unknown(window(client, sheet_id)) == {"Норден"}


# --- Ревью: мелкие ----------------------------------------------------------


def test_long_digit_groups_are_not_a_section_number(client, db_session):
    sheet_id = make(client, S("8.900.000.0000", "Стены"))
    assert lines(window(client, sheet_id)) == ["1|раздел|Стены|||"]


def test_part_held_by_its_header_names_the_reason(client, db_session, factories):
    factories.ContractorFactory.create(title="Северный Ветер")
    db_session.commit()
    items = [
        S("1", "Участок Северный", unit=None),
        S("1.1", "Стены"),
        *(W(f"Работа {i}") for i in range(300)),
    ]
    sheet_id = make(client, *items)
    check = db_session.get(SheetCheck, sheet_id)
    rows = [dict(row) for row in check.rows]
    rows[1]["number"] = "см"  # номер не отправляется — названия в заголовке встают рядом
    rows[1]["title"] = "Ветер"
    check.rows = rows
    db_session.commit()
    data = window(client, sheet_id)
    part = data["parts"][1]
    assert part["blocked"] is True
    assert part["header_block"] == {
        "marks": [], "entries": [{"kind": "contractor", "text": "северный ветер"}]
    }
    assert data["parts"][0]["header_block"] is None


# --- Повторное ревью ----------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "written"),
    [
        ("Земляные", "Земляные траншеи"),
        ("Фасадные", "Фасадные панели"),
        ("Отделочные", "Отделочные материалы"),
        ("Кровельные", "Кровельные листы"),
    ],
)
def test_adjective_before_works_in_the_lot_line_is_not_a_name(client, db_session, kind, written):
    lot = f"Лот №1 - Норден 2 оч. SO1+SO2_{kind} работы"
    sheet_id = make(client, W(lot), W(written), W("Щит Норден"))
    assert titles(window(client, sheet_id)) == [written, "Щит [объект]"]


@pytest.mark.parametrize("written", ["Щит N\u043erden", "Щит N\u043erd\u0435n", "Щит Nord\u0435n"])
def test_latin_name_with_a_russian_letter_is_replaced(client, db_session, factories, written):
    obj = factories.ObjectFactory.create(title="Norden", address="")
    db_session.commit()
    sheet_id = make(client, W(written), W("Щит \u0421arbon"), object_id=str(obj.id))
    assert titles(window(client, sheet_id)) == ["Щит [объект]", "Щит \u0421arbon"]


def test_latin_contractor_with_a_russian_letter_holds_the_row(client, db_session, factories):
    factories.ContractorFactory.create(title="Norden Group")
    db_session.commit()
    sheet_id = make(client, W("Щит N\u043erden Gr\u043eup"), W("Щит"))
    assert list(held(window(client, sheet_id))) == [FIRST]


def test_latin_letter_with_an_accent_in_a_russian_word(client, db_session, home):
    sheet_id = make(
        client, W("Щит Бер\u00e9г"), W("Щит Бер\u00e9зовый"), object_id=str(home.id)
    )
    assert titles(window(client, sheet_id)) == ["Щит [объект]", "Щит Бер\u00e9зовый"]


def test_sum_in_the_quantity_cell_does_not_go_out(client, db_session):
    sheet_id = make(client, W("Лимит", unit="руб.", quantity=1500))
    data = window(client, sheet_id)
    assert [part["blocked"] for part in data["parts"]] == [True]


@pytest.mark.parametrize(
    "lot", ["Лот №1_ЖК норден_ГП", "Лот №1_«норден»_Генподряд", "Лот №1_мфк норден"]
)
def test_lowercase_name_in_the_lot_line(client, db_session, lot):
    sheet_id = make(client, W(lot), W("Забор Норден"))
    assert titles(window(client, sheet_id)) == ["Забор [объект]"]


@pytest.mark.parametrize(
    ("title", "written", "expected"),
    [
        ("FEN 2 оч. OF3a", "FEN винтов", "[объект] винтов"),
        ("Заречный 1 оч. Nordcity", "щит Nordcity", "щит [объект]"),
        ("Полевой НС", "щит Полевой", "щит [объект]"),
        ("Q5/RIND", "щит RIND", "щит [объект]"),
    ],
)
def test_significant_word_of_the_object_title_is_replaced(
    client, db_session, factories, title, written, expected
):
    obj = factories.ObjectFactory.create(title=title, address="")
    db_session.commit()
    sheet_id = make(client, W(written), object_id=str(obj.id))
    assert titles(window(client, sheet_id)) == [expected]


def test_title_words_of_the_object_from_the_lot_line(client, db_session, factories):
    factories.ObjectFactory.create(title="Заречный 1 оч. Nordcity", address="")
    db_session.commit()
    sheet_id = make(client, W("Лот №1_Заречный_Генподряд"), W("щит Nordcity"))
    assert titles(window(client, sheet_id)) == ["щит [объект]"]


@pytest.mark.parametrize(
    ("title", "written"),
    [("Парк Квартал Дом", "Дом у парка, квартал"), ("Полевой НС", "щит НС")],
)
def test_ordinary_or_short_title_word_is_not_replaced(
    client, db_session, factories, title, written
):
    obj = factories.ObjectFactory.create(title=title, address="")
    db_session.commit()
    sheet_id = make(client, W(written), object_id=str(obj.id))
    assert titles(window(client, sheet_id)) == [written]


def test_new_estimates_do_not_change_what_is_replaced(client, db_session, factories):
    """Замены не зависят от чужих смет: иначе загрузка сметы сменила бы отпечаток проверенной
    части и попросила бы новое подтверждение."""
    obj = factories.ObjectFactory.create(title="Tower Норден", address="")
    db_session.commit()
    sheet_id = make(client, W("Опора Tower, щит Норден"), object_id=str(obj.id))
    before = window(client, sheet_id)["parts"]
    estimate_of(db_session, factories, "Дальний", "Опора Tower")
    estimate_of(db_session, factories, "Ближний", "Стойка Tower")
    db_session.commit()
    sheet_words.clear_cache()
    data = window(client, sheet_id)
    assert titles(data) == ["Опора [объект], щит [объект]"]
    assert [part["request_hash"] for part in data["parts"]] == [
        part["request_hash"] for part in before
    ]


def test_dotted_name_of_any_object_is_unfamiliar(client, db_session, factories):
    factories.ObjectFactory.create(title="ТЫ.К 1 оч. UB 3,4,5")
    factories.ObjectFactory.create(title="Полевой НС")
    db_session.commit()
    sheet_id = make(client, W("Щит ТЫ.К, UB и НС"), W("ты к нам на ub"))
    assert unknown(window(client, sheet_id)) >= {"ТЫ.К", "UB", "НС"}
    found = {item["word"]: item for item in window(client, sheet_id)["unfamiliar"]}
    assert found["ТЫ.К"]["rows"] == [FIRST]


def test_short_words_without_such_an_object_are_not_shown(client, db_session):
    sheet_id = make(client, W("Щит ТЫ.К и НС"))
    assert unknown(window(client, sheet_id)) == {"Щит"}


# --- Группы незнакомых слов --------------------------------------------------


def grouped(data: dict) -> dict[str, str]:
    return {item["word"]: item["group"] for item in data["unfamiliar"]}


def rename(db_session, obj, title: str) -> None:
    obj.title = title
    db_session.commit()


def test_every_unfamiliar_word_has_a_group(client, db_session, factories, home):
    factories.ObjectFactory.create(title="Nordica UB")
    db_session.commit()
    sheet_id = make(
        client,
        W("Полка настенная, Абырвалг, UB, axis, Nordica"),
        W("Стеллаж\nКровля / Затирка", comment="1. Настил у Щит"),
        object_id=str(home.id),
    )
    assert grouped(window(client, sheet_id)) == {
        "Полка": "plain",
        "Абырвалг": "other",
        "axis": "latin",
        "Nordica": "name",
        "UB": "name",
        "Стеллаж": "plain",
        "Кровля": "plain",  # после переноса в ячейке
        "Затирка": "other",  # после знака «/», набранного в ячейке
        "Настил": "plain",
        "Щит": "other",
    }


def test_groups_do_not_change_the_words_their_rows_and_order(client, db_session):
    sheet_id = make(client, W("Полка Абырвалг axis"), W("Щит и Полка"))
    built = outgoing(db_session, sheet_id)
    expected = unfamiliar_words(built.rows, frozenset())
    shown = window(client, sheet_id)["unfamiliar"]
    assert [
        (item["word"], (tuple(item["rows"]), tuple(item["spellings"]))) for item in shown
    ] == list(expected.items())


def test_window_gives_the_spellings_of_a_word(client, db_session):
    sheet_id = make(client, W("Полка"), W("Щит ПОЛКА", comment="полка"))
    [item] = [i for i in window(client, sheet_id)["unfamiliar"] if i["word"] == "Полка"]
    assert item["rows"] == [FIRST, FIRST + 1]
    assert item["spellings"] == ["Полка", "ПОЛКА", "полка"]


def test_word_in_a_removed_row_does_not_count(client, db_session):
    sheet_id = make(client, W("Полка настенная"), W("Щит и Полка"))
    assert grouped(window(client, sheet_id))["Полка"] == "other"
    data = changed(client, sheet_id, skip=[FIRST + 1])
    assert grouped(data) == {"Полка": "plain"}


def test_word_in_a_held_row_does_not_count(client, db_session, factories):
    factories.ContractorFactory.create(title="Меткаподряд")
    db_session.commit()
    sheet_id = make(client, W("Полка настенная"), W("Щит Меткаподряд и Полка"))
    assert grouped(window(client, sheet_id)) == {"Полка": "plain"}


def test_renamed_object_takes_effect_before_the_known_words_refresh(
    client, db_session, factories, home
):
    other = estimate_of(db_session, factories, "Затирка Южная", "Плитка")
    sheet_id = make(client, W("Кровля"), W("Плитка"), W("Затирка"), object_id=str(home.id))
    before = grouped(window(client, sheet_id))
    assert before == {"Кровля": "plain", "Затирка": "name"}  # «Плитка» знакома
    rename(db_session, other, "Кровля Плитка")
    assert grouped(window(client, sheet_id)) == {
        "Кровля": "name",
        "Плитка": "name",
        "Затирка": "plain",
    }


def test_new_object_takes_effect_before_the_known_words_refresh(
    client, db_session, factories, home
):
    estimate_of(db_session, factories, "Дальний", "Плитка")
    sheet_id = make(client, W("Кровля"), W("Плитка"), object_id=str(home.id))
    assert grouped(window(client, sheet_id)) == {"Кровля": "plain"}
    factories.ObjectFactory.create(title="Кровля Плитка")
    db_session.commit()
    assert grouped(window(client, sheet_id)) == {"Кровля": "name", "Плитка": "name"}


@pytest.mark.parametrize("title", ["Кро\u0301вля Южная", "Кров\u00adля Южная", "Кров\u200bля Южная"])
def test_title_with_invisible_signs_is_still_a_name(client, db_session, factories, home, title):
    factories.ObjectFactory.create(title=title)
    db_session.commit()
    sheet_id = make(client, W("Кровля"), object_id=str(home.id))
    assert grouped(window(client, sheet_id)) == {"Кровля": "name"}


def test_object_titles_are_read_once_per_answer(client, db_session, factories, home):
    sheet_id = make(client, W("Полка"), object_id=str(home.id))
    window(client, sheet_id)
    statements = []

    def record(*args):
        statements.append(" ".join(args[2].split()))

    connection = db_session.connection()
    sa.event.listen(connection, "before_cursor_execute", record)
    try:
        window(client, sheet_id)
    finally:
        sa.event.remove(connection, "before_cursor_execute", record)
    # Один раз названия читает словарь приватности, один — ответ окна.
    assert statements.count("SELECT objects.title FROM objects") == 2


def test_texts_before_joining_stay_inside(client, db_session):
    sheet_id = make(client, W("Полка\nКровля"))
    built = outgoing(db_session, sheet_id)
    assert built.broken[FIRST][0] == "Полка\nКровля"
    response = client.get(f"{API}/{sheet_id}/outgoing")
    assert "broken" not in response.json()
    assert "Полка\\nКровля" not in response.text
    sent = json.dumps([part.body for part in built.parts], ensure_ascii=False)
    assert "Полка / Кровля" in sent
    assert "Полка\\nКровля" not in sent


def test_window_opens_without_the_dictionary(client, db_session, monkeypatch, caplog):
    def fail():
        raise RuntimeError("словарь не загрузился")

    groups_module._remembered.cache_clear()
    monkeypatch.setattr(groups_module, "_analyzer", fail)
    sheet_id = make(client, W("Полка Зюбринский axis"))
    with caplog.at_level(logging.WARNING, logger=groups_module.__name__):
        data = window(client, sheet_id)
    assert grouped(data) == {"Полка": "other", "Зюбринский": "name", "axis": "latin"}
    assert caplog.records
    assert "Полка" not in caplog.text and "полка" not in caplog.text
