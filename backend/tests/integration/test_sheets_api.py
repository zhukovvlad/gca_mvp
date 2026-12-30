"""Проверка ведомости до рассылки: адреса `/api/v1/sheets` до списка правок (спека
`2026-12-29-tender-sheet-check-design.md` §1, §3.3, §3.4, §6, §9 пп. 4, 5, 13, 14).

Все ведомости, объекты и названия вымышленные. Опечатки и вопросы модели подставляются
вместо `sheet_view._model_sources`, без очереди.
"""
from __future__ import annotations

import io
import re
import threading
import time
from contextlib import contextmanager
from decimal import Decimal
from types import SimpleNamespace
from urllib.parse import unquote
from zipfile import ZipFile

import openpyxl
import pytest
import sqlalchemy as sa

from auth import get_current_user
from config import settings
from crud import sheets as crud_sheets
from database import get_db
from main import app
from models import (
    ObjectModel,
    SheetCheck,
    SheetDecision,
    User,
    UserRole,
    WorkCategory,
)
from services import sheet_parse, sheet_view
from services.sheet_parse import parse_sheet, rows_to_json
from services.sheet_rules import Finding
from storage import get_storage
from tests.race_helpers import JOIN_TIMEOUT, in_thread
from tests.sheet_files import F, S, W, book, sheet_cells, xlsx

pytestmark = pytest.mark.integration

API = "/api/v1/sheets"
#: Первая строка ведомости: шапка в строках 10 и 11.
FIRST = 12


# ---------------------------------------------------------------------------
#  Фикстуры и помощники
# ---------------------------------------------------------------------------


@contextmanager
def _client(db_session, user, storage):
    from fastapi.testclient import TestClient

    holder = {"user": user}
    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_current_user] = lambda: holder["user"]
    app.dependency_overrides[get_storage] = lambda: storage
    token = "test-csrf-token"
    with TestClient(app, headers={"X-CSRF-Token": token}) as client:
        client.cookies.set("csrf_token", token)
        client.login = lambda other: holder.__setitem__("user", other)
        client.user = user
        yield client
    app.dependency_overrides.clear()


@pytest.fixture
def client(db_session, factories, tmp_storage):
    user = factories.UserFactory.create(role=UserRole.member)
    db_session.commit()
    with _client(db_session, user, tmp_storage) as c:
        yield c


@pytest.fixture
def stored(tmp_storage):
    """Сколько файлов лежит в хранилище."""
    return lambda: len(list(tmp_storage.root.iterdir())) if tmp_storage.root.exists() else 0


@pytest.fixture
def model(monkeypatch):
    """Замечания «модели»: функция от строк ведомости."""
    builders: list = []

    def sources(db, checks, **kwargs):
        def find(rows, program):
            return tuple(f for build in builders for f in build(rows))

        key = tuple(id(build) for build in builders)
        return {check.id: sheet_view._Model(key, find) for check in checks}

    monkeypatch.setattr(sheet_view, "_model_sources", sources)
    return builders


def typos(words: dict[str, str], *, kind: str = "typo", column: str = "title"):
    """Замечание на каждую строку, где в графе есть слово из словаря."""

    def build(rows):
        return [
            Finding(kind, kind, False, row.row_no, column, wrong, right, "так пишется", ())
            for row in rows
            for wrong, right in words.items()
            if wrong in (row.cells[column].value or "")
        ]

    return build


def upload(client, data: bytes, *, name="Ведомость пример.xlsx", **form):
    return client.post(API, files={"file": (name, data)}, data=form)


def uploaded(client, *items, **form) -> dict:
    response = upload(client, book(*items), **form)
    assert response.status_code == 201, response.text
    return response.json()


def get(client, sheet_id: int) -> dict:
    response = client.get(f"{API}/{sheet_id}")
    assert response.status_code == 200, response.text
    return response.json()


def decide(client, sheet, keys, action, value=None, *, revision=None):
    body = {"items": keys, "action": action, "value": value}
    body["revision"] = sheet["revision"] if revision is None else revision
    return client.post(f"{API}/{sheet['id']}/decisions", json=body)


def decided(client, sheet, keys, action, value=None) -> dict:
    response = decide(client, sheet, keys, action, value)
    assert response.status_code == 200, response.text
    return response.json()


def undo(client, sheet, keys, *, revision=None):
    body = {"items": keys, "revision": sheet["revision"] if revision is None else revision}
    return client.request("DELETE", f"{API}/{sheet['id']}/decisions", json=body)


def replace(client, sheet, data: bytes, *, revision=None, name="Ведомость пример.xlsx"):
    revision = sheet["revision"] if revision is None else revision
    return client.put(
        f"{API}/{sheet['id']}/file", files={"file": (name, data)}, data={"revision": revision}
    )


def group(sheet, rule: str, row_no: int | None = None) -> dict:
    found = [
        g
        for g in sheet["groups"]
        if g["rule"] == rule and (row_no is None or row_no in [r["row_no"] for r in g["rows"]])
    ]
    assert len(found) == 1, (rule, row_no, sheet["groups"])
    return found[0]


def keys_of(found: dict) -> list[str]:
    return [row["key"] for row in found["rows"]]


def decisions_of(sheet) -> dict[tuple[str, int], str]:
    return {
        (g["rule"], row["row_no"]): row["decision"]["action"]
        for g in sheet["groups"]
        for row in g["rows"]
        if row["decision"]
    }


def downloaded(client, sheet_id: int):
    response = client.get(f"{API}/{sheet_id}/file")
    assert response.status_code == 200, response.text
    return response


def cells(data: bytes, *, data_only=False) -> dict[str, object]:
    workbook = openpyxl.load_workbook(io.BytesIO(data), data_only=data_only)
    return {
        cell.coordinate: cell.value
        for row in workbook.active.iter_rows()
        for cell in row
        if cell.value is not None
    }


def count(db_session, model_class) -> int:
    return db_session.scalar(sa.select(sa.func.count()).select_from(model_class))


@pytest.fixture
def article(db_session) -> SimpleNamespace:
    """Статья первого уровня с подстатьями."""
    rows = db_session.execute(sa.select(WorkCategory.code, WorkCategory.title)).all()
    plain = {code.strip("."): title for code, title in rows}
    for code in sorted(plain):
        below = [c for c in plain if c.startswith(f"{code}.") and c.count(".") == 1]
        if "." not in code and len(below) > 1:
            return SimpleNamespace(
                code=code, label=f"{code}. {plain[code]}", below=below, titles=plain
            )
    raise AssertionError("в классификаторе нет статьи с подстатьями")


@pytest.fixture
def card(db_session, factories):
    """Объект с общей площадью 1 000 м²."""
    obj = factories.ObjectFactory.create(
        title="ЖК «Берег»", area_aboveground_sp=Decimal("800"), area_underground_sp=Decimal("200")
    )
    db_session.commit()
    return obj


ONE_QUESTION = (W("Кран башенный", "м", 1), W("Уборка", "м", 30), W("Вывоз", "м", 40))


# ---------------------------------------------------------------------------
#  Загрузка
# ---------------------------------------------------------------------------


class TestUpload:
    def test_with_object(self, client, card, stored):
        sheet = uploaded(client, *ONE_QUESTION, object_id=card.id)

        assert sheet["object"] == {"id": card.id, "title": "ЖК «Берег»", "area": "1000"}
        assert sheet["area"] is None
        assert sheet["filename"] == "Ведомость пример.xlsx"
        assert sheet["revision"] == 1
        assert sheet["sheet_name"] == "Лист1"
        assert sheet["looks_like_offer"] is False
        assert sheet["uploaded_by"] == {"id": client.user.id, "email": client.user.email}
        assert sheet["uploaded_at"]
        assert sheet["can_delete"] is True
        assert stored() == 1

    def test_with_manual_area(self, client):
        sheet = uploaded(client, *ONE_QUESTION, area="24000,5")

        assert (sheet["object"], sheet["area"]) == (None, "24000.5")

    def test_without_object_and_area(self, client):
        sheet = uploaded(client, *ONE_QUESTION)

        assert (sheet["object"], sheet["area"]) == (None, None)

    @pytest.mark.parametrize("area", ["0", "-5", "abc", "NaN", "1e9", "9" * 40])
    def test_bad_area(self, client, db_session, stored, area):
        response = upload(client, book(*ONE_QUESTION), area=area)

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "area_invalid"
        assert (count(db_session, SheetCheck), stored()) == (0, 0)

    def test_object_and_area_together(self, client, card, db_session, stored):
        response = upload(client, book(*ONE_QUESTION), object_id=card.id, area="10")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "area_invalid"
        assert (count(db_session, SheetCheck), stored()) == (0, 0)

    def test_unknown_object(self, client, db_session, stored):
        response = upload(client, book(*ONE_QUESTION), object_id=987654)

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "object_not_found"
        assert (count(db_session, SheetCheck), stored()) == (0, 0)

    def test_over_the_size_limit(self, client, db_session, stored, monkeypatch):
        monkeypatch.setattr(settings, "UPLOAD_MAX_SIZE_MB", 0)

        response = upload(client, book(*ONE_QUESTION))

        assert response.status_code == 413
        assert (count(db_session, SheetCheck), stored()) == (0, 0)

    @pytest.mark.parametrize(
        ("data", "name", "code", "detail"),
        [
            (b"not a zip", "a.xlsx", "not_xlsx", {}),
            (book(*ONE_QUESTION), "a.xls", "not_xlsx", {}),
            (book(*ONE_QUESTION, headers={"G": None}), "a.xlsx", "column_missing", {"column": "Ед. изм"}),
            (
                xlsx({"Один": sheet_cells(ONE_QUESTION), "Два": sheet_cells(ONE_QUESTION)}),
                "a.xlsx",
                "sheet_choice",
                {"sheets": ["Один", "Два"]},
            ),
        ],
        ids=["not_zip", "not_xlsx_name", "no_column", "two_sheets"],
    )
    def test_every_parse_refusal_leaves_nothing(
        self, client, db_session, stored, data, name, code, detail
    ):
        response = upload(client, data, name=name)

        assert response.status_code == 422, response.text
        body = response.json()["detail"]
        assert body["code"] == code
        assert detail.items() <= body.items()
        assert body["message"]
        assert (count(db_session, SheetCheck), stored()) == (0, 0)

    def test_too_many_rows(self, client, db_session, stored, monkeypatch):
        monkeypatch.setattr(sheet_parse, "MAX_ROWS", 12)

        response = upload(client, book(*ONE_QUESTION))

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "too_large"
        assert (count(db_session, SheetCheck), stored()) == (0, 0)

    def test_sheet_named_after_choice(self, client):
        data = xlsx({"Один": sheet_cells(ONE_QUESTION), "Два": sheet_cells(ONE_QUESTION)})

        response = upload(client, data, sheet_name="Два")

        assert response.status_code == 201
        assert response.json()["sheet_name"] == "Два"

    def test_priced_file_is_accepted_with_a_flag(self, client):
        sheet = uploaded(client, *[W(f"Работа {n}", price=100) for n in range(10)])

        assert sheet["looks_like_offer"] is True

    def test_failed_commit_removes_the_new_file(
        self, db_session, client, tmp_storage, stored, monkeypatch
    ):
        def fail():
            raise RuntimeError("коммит не прошёл")

        monkeypatch.setattr(db_session, "commit", fail)

        with pytest.raises(RuntimeError):
            crud_sheets.create_check(
                db_session,
                tmp_storage,
                data=book(*ONE_QUESTION),
                filename="a.xlsx",
                sheet_name=None,
                object_id=None,
                area=None,
                user=client.user,
            )

        assert stored() == 0

    def test_path_and_control_characters_are_cut_from_the_name(
        self, db_session, client, tmp_storage
    ):
        check = crud_sheets.create_check(
            db_session,
            tmp_storage,
            data=book(*ONE_QUESTION),
            filename="C:\\tmp\\Вед\x01омость.xlsx",
            sheet_name=None,
            object_id=None,
            area=None,
            user=client.user,
        )

        assert check.filename == "Ведомость.xlsx"


# ---------------------------------------------------------------------------
#  Проверка: состав ответа
# ---------------------------------------------------------------------------


def parts_book(article) -> tuple:
    return (
        S("1", "Корпус 1"),
        S("1.1", "Земля", article=article.label),
        S("1.1.1", article.titles[article.below[0]].upper()),
        W("Ручная разработка", "м³", 1),
        W("Вывоз грунта", "м³", 25),
        S("1.1.2", "Прочее"),
        W("Песок", "м³", 3),
    )


class TestDetail:
    def test_parts_and_top_sections(self, client, article):
        sheet = uploaded(client, *parts_book(article))

        assert sheet["work_rows"] == 3
        assert sheet["parts"] == [{"row_no": FIRST, "number": "1", "title": "Корпус 1"}]
        assert sheet["sections"] == [
            {"row_no": FIRST + 1, "number": "1.1", "title": "Земля", "part": FIRST}
        ]

    def test_sections_without_parts(self, client, article):
        sheet = uploaded(
            client,
            S("1", "Земля", article=article.label),
            S("1.1", "Котлован"),
            W("Разработка", "м³", 5),
            S("2", "Стены"),
        )

        assert sheet["parts"] == []
        assert [s["number"] for s in sheet["sections"]] == ["1", "2"]
        assert {s["part"] for s in sheet["sections"]} == {None}

    def test_file_without_sections(self, client):
        sheet = uploaded(client, *ONE_QUESTION)

        assert (sheet["parts"], sheet["sections"]) == ([], [])
        row = group(sheet, "quantity_one")["rows"][0]
        assert (row["section"], row["part"], row["chain"]) == (None, None, [])

    def test_group_and_row_fields(self, client, article):
        sheet = uploaded(client, *parts_book(article))

        question = group(sheet, "quantity_one")
        assert question["id"]
        assert question["kind"] == "question"
        assert question["important"] is True
        assert question["column"] == "quantity"
        assert (question["fragment"], question["replacement"], question["why"]) == (None, None, None)
        row = question["rows"][0]
        assert row["row_no"] == FIRST + 3
        assert row["chain"] == ["Корпус 1", "Земля", article.titles[article.below[0]].upper()]
        assert (row["title"], row["unit"], row["quantity"], row["comment"]) == (
            "Ручная разработка",
            "м³",
            "1",
            None,
        )
        assert row["text"] == "1"
        assert row["editable"] is True
        assert row["decision"] is None
        assert (row["section"], row["part"]) == (FIRST + 1, FIRST)
        assert [c["row_no"] for c in row["context"]] == [FIRST + n for n in (1, 2, 3, 4, 5)]
        assert row["context"][3]["quantity"] == "25"

    def test_article_with_ready_replacement_and_with_choices(self, client, article):
        sheet = uploaded(client, *parts_book(article))

        named = group(sheet, "article_missing", FIRST + 2)
        code = article.below[0]
        assert named["kind"] == "article"
        assert named["replacement"] == f"{code}. {article.titles[code]}"
        other = group(sheet, "article_missing", FIRST + 5)
        assert other["replacement"] is None
        choices = {c["code"]: c["label"] for c in other["rows"][0]["choices"]}
        assert set(article.below) <= set(choices)
        assert all(c.startswith(f"{article.code}.") and c.count(".") <= 2 for c in choices)
        assert choices[code] == f"{code}. {article.titles[code]}"
        assert group(sheet, "quantity_one")["rows"][0]["choices"] == []

    def test_counts_are_groups_left_by_kind(self, client, article, model):
        model.append(typos({"грунта": "грунта!"}))

        sheet = uploaded(client, *parts_book(article))

        assert sheet["counts"] == {"questions": 1, "typos": 1, "articles": 2, "open": 4, "total": 4}

    def test_same_remarks_are_one_group(self, client):
        sheet = uploaded(client, *[W("Кран", "м", 1)] * 6, *[W(f"Р{n}", "м", 9) for n in range(8)])

        assert len(group(sheet, "quantity_one")["rows"]) == 6
        assert sheet["counts"]["questions"] == len(sheet["groups"])

    def test_calculation_is_not_editable(self, client):
        sheet = uploaded(client, W("Кран", "м", F("2-1", cached=1)), *ONE_QUESTION[1:])

        row = group(sheet, "quantity_one")["rows"][0]
        assert row["editable"] is False

    def test_missing_sheet(self, client):
        assert client.get(f"{API}/999999").status_code == 404

    def test_money_and_quantities_are_strings(self, client, card):
        sheet = uploaded(client, *ONE_QUESTION, object_id=card.id)

        assert isinstance(sheet["object"]["area"], str)
        assert isinstance(group(sheet, "quantity_one")["rows"][0]["quantity"], str)


class TestList:
    def test_fields_and_order(self, client, card):
        first = uploaded(client, *ONE_QUESTION, area="10")
        second = uploaded(client, *ONE_QUESTION, object_id=card.id)

        listed = client.get(API).json()

        assert [item["id"] for item in listed] == [second["id"], first["id"]]
        item = listed[0]
        assert item["filename"] == "Ведомость пример.xlsx"
        assert item["object"]["title"] == "ЖК «Берег»"
        assert listed[1]["area"] == "10"
        assert item["counts"] == {"questions": 1, "typos": 0, "articles": 0, "open": 1, "total": 1}
        assert item["uploaded_by"]["email"] == client.user.email
        assert item["uploaded_at"] and item["can_delete"] is True

    def test_object_filter(self, client, card):
        uploaded(client, *ONE_QUESTION)
        mine = uploaded(client, *ONE_QUESTION, object_id=card.id)

        listed = client.get(API, params={"object_id": card.id}).json()

        assert [item["id"] for item in listed] == [mine["id"]]


# ---------------------------------------------------------------------------
#  Решения
# ---------------------------------------------------------------------------


class TestDecisions:
    def _counts(self, client, sheet, card):
        return (
            get(client, sheet["id"])["counts"],
            client.get(API).json()[0]["counts"],
            client.get(API, params={"object_id": card.id}).json()[0]["counts"],
        )

    def test_decision_is_seen_everywhere_and_undone_everywhere(self, client, card):
        sheet = uploaded(client, *ONE_QUESTION, object_id=card.id)
        before = self._counts(client, sheet, card)
        keys = keys_of(group(sheet, "quantity_one"))

        after_write = decided(client, sheet, keys, "answer", "12,50")

        assert after_write["counts"] == {"questions": 0, "typos": 0, "articles": 0, "open": 0, "total": 1}
        assert self._counts(client, sheet, card) == (after_write["counts"],) * 3
        decision = group(after_write, "quantity_one")["rows"][0]["decision"]
        assert (decision["action"], decision["value"]) == ("answer", "12.5")
        assert decision["by"] == client.user.email and decision["at"]

        response = undo(client, sheet, keys)

        assert response.status_code == 200
        assert self._counts(client, sheet, card) == before

    def test_keep(self, client):
        sheet = uploaded(client, *ONE_QUESTION)

        after = decided(client, sheet, keys_of(group(sheet, "quantity_one")), "keep")

        assert group(after, "quantity_one")["rows"][0]["decision"]["value"] is None
        assert after["counts"]["open"] == 0

    def test_keep_replaces_an_answer(self, client, db_session):
        sheet = uploaded(client, *ONE_QUESTION)
        keys = keys_of(group(sheet, "quantity_one"))
        decided(client, sheet, keys, "answer", "5")

        after = decided(client, sheet, keys, "keep")

        assert group(after, "quantity_one")["rows"][0]["decision"]["action"] == "keep"
        assert count(db_session, SheetDecision) == 1

    def test_accept_writes_the_replacement(self, client, model, db_session):
        model.append(typos({"гаранития": "гарантия"}))
        sheet = uploaded(client, W("Банковская гаранития", "м", 5))

        after = decided(client, sheet, keys_of(group(sheet, "typo")), "accept", "чужое значение")

        assert group(after, "typo")["rows"][0]["decision"]["value"] == "гарантия"
        stored = db_session.scalars(sa.select(SheetDecision)).one()
        assert (stored.kind, stored.row_no, stored.cell, stored.fragment) == (
            "typo",
            FIRST,
            "title",
            "гаранития",
        )

    def test_mass_accept_of_typos(self, client, model):
        model.append(typos({"гаранития": "гарантия", "мусра": "мусора"}))
        sheet = uploaded(client, W("гаранития", "м", 5), W("Вывоз мусра", "м", 6))
        keys = keys_of(group(sheet, "typo", FIRST)) + keys_of(group(sheet, "typo", FIRST + 1))

        after = decided(client, sheet, keys, "accept")

        assert after["counts"]["typos"] == 0

    def test_one_question_with_six_keys(self, client):
        sheet = uploaded(client, *[W("Кран", "м", 1)] * 6, *[W(f"Р{n}", "м", 9) for n in range(8)])
        keys = keys_of(group(sheet, "quantity_one"))
        assert len(keys) == 6

        after = decided(client, sheet, keys, "answer", "24")

        assert after["counts"]["open"] == sheet["counts"]["open"] - 1

    @pytest.mark.parametrize("action", ["accept", "answer", "keep"])
    def test_keys_of_two_questions(self, client, db_session, action):
        sheet = uploaded(client, W("Кран", "м", 1), W("Подъёмник", "м", 1), *ONE_QUESTION[1:])
        first, second = (g for g in sheet["groups"] if g["rule"] == "quantity_one")

        response = decide(client, sheet, keys_of(first) + keys_of(second), action, "24")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "question_needs_answer"
        assert count(db_session, SheetDecision) == 0

    def test_question_together_with_a_typo(self, client, model, db_session):
        model.append(typos({"мусра": "мусора"}))
        sheet = uploaded(client, W("Вывоз мусра", "м", 1), *ONE_QUESTION[1:])
        keys = keys_of(group(sheet, "typo")) + keys_of(group(sheet, "quantity_one"))

        response = decide(client, sheet, keys, "accept")

        assert response.json()["detail"]["code"] == "question_needs_answer"
        assert count(db_session, SheetDecision) == 0

    def test_one_bad_key_among_ten_writes_nothing(self, client, db_session):
        sheet = uploaded(client, *[W("Кран", "м", 1)] * 9, *[W(f"Р{n}", "м", 9) for n in range(12)])
        keys = keys_of(group(sheet, "quantity_one"))

        response = decide(client, sheet, [*keys, "0" * 64], "keep")

        assert response.status_code == 404
        assert response.json()["detail"]["code"] == "item_not_found"
        assert count(db_session, SheetDecision) == 0

    def test_refusal_on_a_later_key_writes_nothing(self, client, db_session, model):
        model.append(typos({"аб": "в"}))
        model.append(typos({"бг": "д"}))
        sheet = uploaded(client, W("абг", "м", 5))
        keys = [k for g in sheet["groups"] for k in keys_of(g)]

        response = decide(client, sheet, keys, "accept")

        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "overlapping_edit"
        assert count(db_session, SheetDecision) == 0

    def test_cell_already_answered(self, client):
        sheet = uploaded(client, *ONE_QUESTION)
        keys = keys_of(group(sheet, "quantity_one"))
        decided(client, sheet, keys, "answer", "5")

        response = decide(client, sheet, keys, "answer", "6")

        assert response.status_code == 409
        assert response.json()["detail"]["code"] == "cell_answered"

    @pytest.mark.parametrize("value", [None, "0", "-3", "пять"])
    def test_bad_value(self, client, db_session, value):
        sheet = uploaded(client, *ONE_QUESTION)

        response = decide(client, sheet, keys_of(group(sheet, "quantity_one")), "answer", value)

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "value_invalid"
        assert count(db_session, SheetDecision) == 0

    def test_article_is_answered_by_code(self, client, article):
        sheet = uploaded(client, *parts_book(article))
        found = group(sheet, "article_missing", FIRST + 5)
        code = article.below[1]

        after = decided(client, sheet, keys_of(found), "answer", code)

        value = group(after, "article_missing", FIRST + 5)["rows"][0]["decision"]["value"]
        assert value == f"{code}. {article.titles[code]}"

    def test_calculation_cannot_be_answered_but_can_be_kept(self, client, db_session):
        sheet = uploaded(client, W("Кран", "м", F("2-1", cached=1)), *ONE_QUESTION[1:])
        keys = keys_of(group(sheet, "quantity_one"))

        response = decide(client, sheet, keys, "answer", "5")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "cell_is_formula"
        assert count(db_session, SheetDecision) == 0
        assert decide(client, sheet, keys, "keep").status_code == 200

    def test_empty_items(self, client):
        sheet = uploaded(client, *ONE_QUESTION)

        assert decide(client, sheet, [], "keep").status_code == 422

    def test_undo_of_a_key_without_decision(self, client, db_session):
        sheet = uploaded(client, W("Кран", "м", 1), W("Подъёмник", "м", 1), *ONE_QUESTION[1:])
        first, second = (g for g in sheet["groups"] if g["rule"] == "quantity_one")
        decided(client, sheet, keys_of(first), "keep")

        response = undo(client, sheet, keys_of(first) + keys_of(second))

        assert response.status_code == 404
        assert count(db_session, SheetDecision) == 1

    @pytest.mark.parametrize("revision", [0, 2])
    def test_stale_revision_on_write_undo_and_replace(
        self, client, db_session, stored, revision
    ):
        sheet = uploaded(client, *ONE_QUESTION)
        keys = keys_of(group(sheet, "quantity_one"))

        responses = [
            decide(client, sheet, keys, "keep", revision=revision),
            undo(client, sheet, keys, revision=revision),
            replace(client, sheet, book(*ONE_QUESTION), revision=revision),
        ]

        for response in responses:
            assert response.status_code == 409, response.text
            assert response.json()["detail"]["code"] == "sheet_changed"
        assert count(db_session, SheetDecision) == 0
        assert stored() == 1


class TestConcurrentAnswers:
    def test_two_answers_on_one_cell(self, committing_db, committing_factories, tmp_storage):
        user = committing_factories.UserFactory.create()
        committing_db.commit()
        check = crud_sheets.create_check(
            committing_db,
            tmp_storage,
            data=book(*ONE_QUESTION),
            filename="a.xlsx",
            sheet_name=None,
            object_id=None,
            area=None,
            user=user,
        )
        key = sheet_view.load_view(committing_db, check).groups[0].keys[0]
        check_id, user_id = check.id, user.id
        committing_db.close()
        factory = SimpleNamespace(
            sf=lambda: sa.orm.Session(bind=committing_db.bind, autoflush=False)
        )
        outcomes: dict[str, str] = {}

        def answer(name, value):
            def run(session):
                try:
                    crud_sheets.write_decisions(
                        session,
                        check_id,
                        items=[key],
                        action="answer",
                        value=value,
                        revision=1,
                        user=session.get(User, user_id),
                    )
                    outcomes[name] = "written"
                except crud_sheets.SheetError as exc:
                    session.rollback()
                    outcomes[name] = exc.code

            return run

        held, release = threading.Event(), threading.Event()
        first = threading.Thread(
            target=in_thread(
                factory, answer("first", "5"), pause=("sheet_decisions", None, held, release)
            )
        )
        second = threading.Thread(target=in_thread(factory, answer("second", "6")))
        first.start()
        assert held.wait(JOIN_TIMEOUT)
        second.start()
        second.join(timeout=1.0)
        release.set()
        first.join(JOIN_TIMEOUT)
        second.join(JOIN_TIMEOUT)

        assert outcomes == {"first": "written", "second": "cell_answered"}
        with factory.sf() as session:
            assert session.scalars(sa.select(SheetDecision.value)).all() == ["5"]


# ---------------------------------------------------------------------------
#  Замена файла (§9 п. 4)
# ---------------------------------------------------------------------------


def area_book(quantity, *, above=()) -> bytes:
    """Ширина названа в названии («50 м²»), объём — другой."""
    return book(*above, W("Стяжка 50 м² под полы", "м²", quantity), W("Уборка", "м", 30))


class TestReplace:
    def _replaced(self, client, sheet, data) -> tuple[dict, dict]:
        response = replace(client, sheet, data)
        assert response.status_code == 200, response.text
        report = response.json()
        after = get(client, sheet["id"])
        assert report["revision"] == after["revision"] == sheet["revision"] + 1
        assert report["kept"] == len(decisions_of(after))
        return report, after

    def _answered(self, client, data: bytes) -> dict:
        sheet = upload(client, data).json()
        return decided(client, sheet, keys_of(group(sheet, "quantity_in_title")), "answer", "50")

    def test_new_quantity_drops_the_answer_and_stays_in_the_file(self, client):
        sheet = self._answered(client, area_book(100))

        report, after = self._replaced(client, sheet, area_book(120))

        assert (report["kept"], report["dropped"]) == (0, 1)
        assert group(after, "quantity_in_title")["rows"][0]["decision"] is None
        assert cells(downloaded(client, sheet["id"]).content)["H12"] == 120

    def test_number_that_became_a_calculation(self, client):
        sheet = self._answered(client, area_book(100))

        report, after = self._replaced(client, sheet, area_book(F("50*2", cached=100)))

        assert (report["kept"], report["dropped"]) == (0, 1)
        row = group(after, "quantity_in_title")["rows"][0]
        assert (row["decision"], row["editable"]) == (None, False)
        assert cells(downloaded(client, sheet["id"]).content)["H12"] == "=50*2"

    def test_same_file_again(self, client):
        data = book(
            W("Кран", "м", 1),
            *[W("Подъёмник", "м", 1)] * 2,
            *[W(f"Р{n}", "м", 9) for n in range(5)],
        )
        sheet = upload(client, data).json()
        decided(client, sheet, keys_of(group(sheet, "quantity_one", FIRST)), "keep")
        twins = 0
        for found in [g for g in sheet["groups"] if g["title"] == "Подъёмник"]:
            sheet = decided(client, sheet, keys_of(found), "keep")
            twins += len(found["rows"])
        assert twins == 3  # две строки «1» и повтор соседней
        assert len(decisions_of(sheet)) == twins + 1

        report, after = self._replaced(client, sheet, data)

        assert (report["kept"], report["dropped"]) == (1, twins)
        assert decisions_of(after) == {("quantity_one", FIRST): "keep"}

    def test_two_identical_rows_do_not_move(self, client):
        data = book(*[W("Кран", "м", 1)] * 2, *[W(f"Р{n}", "м", 9) for n in range(5)])
        sheet = upload(client, data).json()
        sheet = decided(client, sheet, keys_of(group(sheet, "quantity_one")), "answer", "24")

        report, _ = self._replaced(client, sheet, data)

        assert (report["kept"], report["dropped"]) == (0, 2)

    def test_row_inserted_above(self, client, db_session):
        sheet = self._answered(client, area_book(100))

        report, after = self._replaced(
            client, sheet, area_book(100, above=[W("Новая строка", "м", 7)])
        )

        assert (report["kept"], report["dropped"]) == (1, 0)
        assert decisions_of(after) == {("quantity_in_title", FIRST + 1): "answer"}
        assert db_session.scalars(sa.select(SheetDecision.row_no)).all() == [FIRST + 1]
        content = cells(downloaded(client, sheet["id"]).content)
        assert (content["H13"], content["J13"], content["H12"]) == (50, 50, 7)

    def test_typo_fixed_in_the_file(self, client, model):
        model.append(typos({"гаранития": "гарантия"}))
        sheet = upload(client, book(W("гаранития", "м", 5))).json()
        sheet = decided(client, sheet, keys_of(group(sheet, "typo")), "accept")

        report, after = self._replaced(client, sheet, book(W("гарантия", "м", 5)))

        assert (report["kept"], report["dropped"]) == (0, 1)
        assert after["groups"] == []
        assert cells(downloaded(client, sheet["id"]).content)["D12"] == "гарантия"

    def test_area_fixed_in_the_file(self, client):
        sheet = self._answered(client, area_book(100))

        report, after = self._replaced(client, sheet, area_book(50))

        assert after["groups"] == []
        assert (report["kept"], report["dropped"]) == (0, 1)

    def test_typo_decision_survives_a_new_quantity(self, client, model):
        model.append(typos({"мусра": "мусора"}))
        sheet = upload(client, book(W("Вывоз мусра", "м", 1), *ONE_QUESTION[1:])).json()
        sheet = decided(client, sheet, keys_of(group(sheet, "typo")), "accept")
        sheet = decided(client, sheet, keys_of(group(sheet, "quantity_one")), "answer", "8")

        report, after = self._replaced(
            client, sheet, book(W("Вывоз мусра", "м", 0), *ONE_QUESTION[1:])
        )

        assert (report["kept"], report["dropped"]) == (1, 1)
        assert decisions_of(after) == {("typo", FIRST): "accept"}
        content = cells(downloaded(client, sheet["id"]).content)
        assert (content["D12"], content["H12"]) == ("Вывоз мусора", 0)

    def test_old_file_is_removed_after_commit(self, client, tmp_storage, stored, db_session):
        sheet = uploaded(client, *ONE_QUESTION)
        old = db_session.scalar(sa.select(SheetCheck.file_key))

        response = replace(client, sheet, book(W("Другое", "м", 5)), name="Новая.xlsx")

        assert response.status_code == 200
        assert not tmp_storage.exists(old)
        assert stored() == 1
        after = get(client, sheet["id"])
        assert (after["filename"], after["work_rows"]) == ("Новая.xlsx", 1)

    def test_replacing_does_not_give_the_right_to_delete(self, client, factories, db_session):
        sheet = uploaded(client, *ONE_QUESTION)
        owner = client.user.id
        other = factories.UserFactory.create()
        db_session.commit()
        client.login(other)

        assert replace(client, sheet, book(*ONE_QUESTION)).status_code == 200

        after = get(client, sheet["id"])
        assert (after["uploaded_by"]["id"], after["can_delete"]) == (owner, False)
        assert client.delete(f"{API}/{sheet['id']}").status_code == 403

    def test_rollback_keeps_the_old_file_and_removes_the_new_one(
        self, client, db_session, tmp_storage, stored, monkeypatch
    ):
        sheet = uploaded(client, *ONE_QUESTION)
        old = db_session.scalar(sa.select(SheetCheck.file_key))

        def fail():
            raise RuntimeError("коммит не прошёл")

        with monkeypatch.context() as patch:
            patch.setattr(db_session, "commit", fail)
            with pytest.raises(RuntimeError):
                crud_sheets.replace_file(
                    db_session,
                    tmp_storage,
                    sheet["id"],
                    data=book(W("Другое", "м", 5)),
                    filename="b.xlsx",
                    sheet_name=None,
                    revision=1,
                )

        assert tmp_storage.exists(old) and stored() == 1
        assert get(client, sheet["id"])["revision"] == 1
        assert downloaded(client, sheet["id"]).content == book(*ONE_QUESTION)

    def test_refused_file_changes_nothing(self, client, stored):
        sheet = uploaded(client, *ONE_QUESTION)

        response = replace(client, sheet, b"not a zip")

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "not_xlsx"
        assert stored() == 1
        assert get(client, sheet["id"])["revision"] == 1


# ---------------------------------------------------------------------------
#  Объект, площадь, классификатор
# ---------------------------------------------------------------------------


def total_area_book() -> tuple:
    return (W("Уборка: общая площадь здания 1 200 м²", "компл", 1),)


class TestTarget:
    def put(self, client, sheet, **body):
        return client.put(f"{API}/{sheet['id']}/target", json=body)

    def test_object_area_and_nothing(self, client, card):
        sheet = uploaded(client, *ONE_QUESTION)

        with_object = self.put(client, sheet, object_id=card.id).json()
        with_area = self.put(client, sheet, area="12.5").json()
        nothing = self.put(client, sheet).json()

        assert (with_object["object"]["id"], with_object["area"]) == (card.id, None)
        assert (with_area["object"], with_area["area"]) == (None, "12.5")
        assert (nothing["object"], nothing["area"]) == (None, None)
        assert nothing["revision"] == 1

    @pytest.mark.parametrize(
        ("body", "code"),
        [
            ({"area": "0"}, "area_invalid"),
            ({"area": "x"}, "area_invalid"),
            ({"object_id": 999999}, "object_not_found"),
        ],
    )
    def test_refusals(self, client, body, code):
        sheet = uploaded(client, *ONE_QUESTION, area="5")

        response = self.put(client, sheet, **body)

        assert response.status_code == 422
        assert response.json()["detail"]["code"] == code
        assert get(client, sheet["id"])["area"] == "5"

    def test_both(self, client, card):
        sheet = uploaded(client, *ONE_QUESTION)

        assert self.put(client, sheet, object_id=card.id, area="5").status_code == 422

    def test_missing_sheet(self, client):
        assert self.put(client, {"id": 999999}, area="5").status_code == 404


class TestOutsideChanges:
    """Замечания считаются при каждом чтении: запись в саму ведомость не нужна."""

    def _same(self, client, sheet) -> dict:
        detail = get(client, sheet["id"])
        listed = client.get(API).json()[0]
        assert listed["counts"] == detail["counts"]
        assert listed["object"] == detail["object"]
        return detail

    def test_object_area_changed(self, client, card, db_session):
        sheet = uploaded(client, *total_area_book(), object_id=card.id)
        assert self._same(client, sheet)["counts"]["questions"] == 1

        obj = db_session.get(ObjectModel, card.id)
        obj.area_aboveground_sp = Decimal("1000")
        db_session.commit()

        assert self._same(client, sheet)["counts"]["questions"] == 0

    def test_object_deleted(self, client, card, db_session):
        sheet = uploaded(client, *total_area_book(), object_id=card.id)
        assert self._same(client, sheet)["counts"]["questions"] == 1

        db_session.delete(db_session.get(ObjectModel, card.id))
        db_session.commit()

        after = self._same(client, sheet)
        assert (after["object"], after["counts"]["questions"]) == (None, 0)
        assert after["revision"] == 1

    def test_article_renamed(self, client, article, db_session):
        sheet = uploaded(client, *parts_book(article))
        assert group(self._same(client, sheet), "article_missing", FIRST + 2)["replacement"]

        renamed = db_session.execute(
            sa.select(WorkCategory).where(
                WorkCategory.title == article.titles[article.below[0]]
            )
        ).scalars().first()
        renamed.title = "Переименованная статья"
        db_session.commit()

        after = self._same(client, sheet)
        assert group(after, "article_missing", FIRST + 2)["replacement"] is None


# ---------------------------------------------------------------------------
#  Удаление и доступ
# ---------------------------------------------------------------------------


class TestDelete:
    def _another(self, client, factories, db_session, role):
        other = factories.UserFactory.create(role=role)
        db_session.commit()
        client.login(other)

    def test_uploader_deletes(self, client, stored, db_session):
        sheet = uploaded(client, *ONE_QUESTION)
        decided(client, sheet, keys_of(group(sheet, "quantity_one")), "keep")

        response = client.delete(f"{API}/{sheet['id']}")

        assert response.status_code == 204
        assert (count(db_session, SheetCheck), count(db_session, SheetDecision), stored()) == (
            0,
            0,
            0,
        )

    def test_another_member_cannot(self, client, factories, db_session, stored):
        sheet = uploaded(client, *ONE_QUESTION)
        self._another(client, factories, db_session, UserRole.member)

        assert get(client, sheet["id"])["can_delete"] is False
        assert client.get(API).json()[0]["can_delete"] is False
        response = client.delete(f"{API}/{sheet['id']}")

        assert response.status_code == 403
        assert (count(db_session, SheetCheck), stored()) == (1, 1)

    def test_admin_deletes_a_foreign_sheet(self, client, factories, db_session):
        sheet = uploaded(client, *ONE_QUESTION)
        self._another(client, factories, db_session, UserRole.admin)

        assert get(client, sheet["id"])["can_delete"] is True
        assert client.delete(f"{API}/{sheet['id']}").status_code == 204

    def test_missing(self, client):
        assert client.delete(f"{API}/999999").status_code == 404

    def test_rollback_keeps_the_file(self, client, db_session, tmp_storage, stored, monkeypatch):
        sheet = uploaded(client, *ONE_QUESTION)

        def fail():
            raise RuntimeError("коммит не прошёл")

        with monkeypatch.context() as patch:
            patch.setattr(db_session, "commit", fail)
            with pytest.raises(RuntimeError):
                crud_sheets.delete_check(db_session, tmp_storage, sheet["id"], user=client.user)

        assert stored() == 1


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", ""),
        ("POST", ""),
        ("GET", "/1"),
        ("PUT", "/1/file"),
        ("PUT", "/1/target"),
        ("DELETE", "/1"),
        ("POST", "/1/decisions"),
        ("DELETE", "/1/decisions"),
        ("GET", "/1/file"),
        ("GET", "/1/changes"),
    ],
)
def test_without_login(anon_client, method, path):
    assert anon_client.request(method, API + path).status_code == 401


# ---------------------------------------------------------------------------
#  Скачивание (§3.4, §9 п. 5)
# ---------------------------------------------------------------------------


class TestDownload:
    def test_without_decisions_the_same_bytes_and_name(self, client):
        data = book(*ONE_QUESTION)
        sheet = uploaded(client, *ONE_QUESTION)

        response = downloaded(client, sheet["id"])

        assert response.content == data
        header = response.headers["content-disposition"]
        assert unquote(header.split("UTF-8''")[1]) == "Ведомость пример.xlsx"

    def test_only_named_cells_and_calc_pr_differ(self, client):
        sheet = uploaded(client, *ONE_QUESTION)
        decided(client, sheet, keys_of(group(sheet, "quantity_one")), "answer", "24")

        content = downloaded(client, sheet["id"]).content

        source = book(*ONE_QUESTION)
        before, after = cells(source), cells(content)
        assert {ref for ref in before if before[ref] != after[ref]} == {"H12", "J12"}
        with ZipFile(io.BytesIO(source)) as a, ZipFile(io.BytesIO(content)) as b:
            differ = {n for n in a.namelist() if a.read(n) != b.read(n)}
        assert differ == {"xl/worksheets/sheet1.xml", "xl/workbook.xml"}

    def test_changes_list(self, client, model, article):
        model.append(typos({"мусра": "мусора"}))
        sheet = uploaded(
            client,
            W("Вывоз мусра", "м", 1, offered=F("H12*1", cached=1)),
            *ONE_QUESTION[1:],
        )
        decided(client, sheet, keys_of(group(sheet, "typo")), "accept")
        decided(client, sheet, keys_of(group(sheet, "quantity_one")), "answer", "8")

        response = client.get(f"{API}/{sheet['id']}/changes")

        assert response.status_code == 200
        name = unquote(response.headers["content-disposition"].split("UTF-8''")[1])
        assert name == "Правки — Ведомость пример.xlsx"
        rows = [
            list(row)
            for row in openpyxl.load_workbook(io.BytesIO(response.content))
            .active.iter_rows(values_only=True)
        ]
        by_column = {row[1]: row for row in rows[1:]}
        assert set(by_column) == {"Общее кол-во", "Наименование работ"}
        quantity = by_column["Общее кол-во"]
        assert quantity[:4] == [12, "Общее кол-во", "1", "8"]
        assert quantity[4] == client.user.email
        assert re.fullmatch(r"\d\d\.\d\d\.\d{4} \d\d:\d\d", quantity[5])
        assert quantity[6] == "графа считается формулой, проверьте"
        assert by_column["Наименование работ"][2:4] == ["Вывоз мусра", "Вывоз мусора"]

    @pytest.mark.parametrize("path", ["file", "changes"])
    def test_missing_sheet(self, client, path):
        assert client.get(f"{API}/999999/{path}").status_code == 404

    def test_lost_file(self, client, tmp_storage, db_session):
        sheet = uploaded(client, *ONE_QUESTION)
        tmp_storage.delete(db_session.scalar(sa.select(SheetCheck.file_key)))

        assert client.get(f"{API}/{sheet['id']}/file").status_code == 410


# ---------------------------------------------------------------------------
#  Скорость (§9 п. 14)
# ---------------------------------------------------------------------------


def big_items() -> list:
    """1 500 строк: части, разделы, подразделы и понемногу замечаний."""
    items: list = []
    for part in range(1, 4):
        items.append(S(str(part), f"Корпус {part}"))
        for section in range(1, 11):
            items.append(S(f"{part}.{section}", f"Раздел {section}", article="2. Котлован"))
            for sub in range(1, 4):
                items.append(S(f"{part}.{section}.{sub}", f"Подраздел {sub}"))
                items += [
                    W(
                        f"Работа {part} {section} {sub} {n} по устройству основания",
                        "м²",
                        1 if n % 9 == 0 else 100 + n,
                        price=None,
                    )
                    for n in range(15)
                ]
    items += [W(f"Хвост {n}", "м", 10 + n) for n in range(1500 - len(items))]
    return items


@pytest.fixture(scope="module")
def big() -> bytes:
    data = book(*big_items())
    assert len(parse_sheet(data, None).rows) == 1500
    return data


@contextmanager
def queries(db_session):
    seen: list[str] = []

    def note(conn, cursor, statement, parameters, context, executemany):
        if "SAVEPOINT" not in statement:
            seen.append(statement)

    connection = db_session.connection()
    sa.event.listen(connection, "after_cursor_execute", note)
    try:
        yield seen
    finally:
        sa.event.remove(connection, "after_cursor_execute", note)


class TestSpeed:
    def test_upload_detail_and_download(self, client, big):
        started = time.perf_counter()
        response = upload(client, big)
        upload_s = time.perf_counter() - started
        assert response.status_code == 201
        sheet = response.json()
        key = keys_of(group(sheet, "article_missing", FIRST + 2))
        decided(client, sheet, key, "answer", "2.1")
        sheet_view.clear_cache()

        started = time.perf_counter()
        get(client, sheet["id"])
        detail_s = time.perf_counter() - started
        sheet_view.clear_cache()
        started = time.perf_counter()
        downloaded(client, sheet["id"])
        download_s = time.perf_counter() - started

        assert upload_s <= 5, upload_s
        assert detail_s <= 1, detail_s
        assert download_s <= 3, download_s

    def test_list_of_fifty_checks(self, client, db_session, big):
        parsed = parse_sheet(big, None)
        rows = rows_to_json(parsed.rows)

        def add(number: int) -> None:
            for n in range(number):
                db_session.add(
                    SheetCheck(
                        filename=f"Ведомость {n}.xlsx",
                        file_key="0" * 32,
                        file_sha256=f"{n:064d}",
                        size_bytes=len(big),
                        sheet_name=parsed.sheet_name,
                        layout=parsed.layout,
                        rows=rows,
                        uploaded_by=client.user.id,
                    )
                )
            db_session.commit()

        def keep_one_in_each() -> None:
            """По решению на ведомость: список считает ключи и по этим графам."""
            checks = db_session.scalars(sa.select(SheetCheck)).all()
            view = sheet_view.load_view(db_session, checks[0])
            key = view.groups[0].keys[0]
            db_session.add_all(
                SheetDecision(
                    check_id=check.id,
                    item_key=key,
                    kind=view.groups[0].findings[0].kind,
                    row_no=view.groups[0].findings[0].row_no,
                    cell=view.groups[0].findings[0].column,
                    action="keep",
                    decided_by=client.user.id,
                )
                for check in checks
            )
            db_session.commit()

        def listed() -> tuple[int, float]:
            sheet_view.clear_cache()
            db_session.expire_all()
            with queries(db_session) as seen:
                started = time.perf_counter()
                response = client.get(API)
                spent = time.perf_counter() - started
            assert response.status_code == 200
            return len(seen), spent

        add(2)
        few, _ = listed()
        add(48)
        many, spent = listed()

        started = time.perf_counter()
        assert len(client.get(API).json()) == 50
        repeated = time.perf_counter() - started
        assert repeated <= 0.5, repeated
        # Порог спеки — 4 с на стенде; здесь запас на раннер CI.
        assert spent <= 8, spent
        assert many == few, (few, many)

        keep_one_in_each()
        _, with_decisions = listed()
        assert with_decisions <= 8, with_decisions


class TestListCountsMatchDetail:
    """Список считает по урезанным строкам, проверка — по полным."""

    def test_with_decisions_in_several_columns(self, client, model, article):
        model.append(typos({"грунта": "грунта!"}))
        sheet = uploaded(client, *parts_book(article), W("Кран", "м", 1), W("Кран", "м", 1))
        for found in [
            group(sheet, "typo"),
            group(sheet, "article_missing", FIRST + 2),
            group(sheet, "same_neighbours"),
            *[g for g in sheet["groups"] if g["rule"] == "quantity_one" and g["title"] == "Кран"],
        ]:
            sheet = decided(client, sheet, keys_of(found), "keep")
        sheet_view.clear_cache()

        listed = client.get(API).json()[0]["counts"]

        sheet_view.clear_cache()
        assert listed == get(client, sheet["id"])["counts"] == sheet["counts"]
        assert listed["open"] < len(sheet["groups"])

    def test_calculation_in_a_decided_column(self, client):
        sheet = uploaded(client, W("Кран", "м", F("2-1", cached=1)), *ONE_QUESTION[1:])
        sheet = decided(client, sheet, keys_of(group(sheet, "quantity_one")), "keep")
        sheet_view.clear_cache()

        assert client.get(API).json()[0]["counts"]["open"] == 0


class TestCache:
    def test_second_read_does_not_recompute(self, client, monkeypatch):
        sheet = uploaded(client, *ONE_QUESTION)
        sheet_view.clear_cache()
        calls = []
        run_rules = sheet_view.run_rules
        monkeypatch.setattr(
            sheet_view, "run_rules", lambda *a, **k: calls.append(1) or run_rules(*a, **k)
        )

        get(client, sheet["id"])
        client.get(API)
        get(client, sheet["id"])

        assert len(calls) == 1
