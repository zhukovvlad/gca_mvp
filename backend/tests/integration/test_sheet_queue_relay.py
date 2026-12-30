"""Скрипт ручного прогона частей ведомости `scripts/sheet_relay.py` (спека проверки ведомости
§4.5): `dump` выгружает тела ждущих частей, `apply` проводит файлы ответов тем же путём, что
и поток.

Сеть не открывается: провайдера скрипт не зовёт. Все ведомости и названия вымышленные.
"""
from __future__ import annotations

import json
from decimal import Decimal

import httpx
import pytest
import sqlalchemy as sa
from click.testing import CliRunner

from models import SheetCheck, SheetModelRequest
from scripts import sheet_relay
from services.semantic_cost import spent_last_24h
from tests.integration.test_sheet_queue import (
    ONE,
    S,
    _answer,
    _finding,
    _now,
    _parts,
    _queued,
    _rename_object,
    _response,
    _spend,
    _worker_state,
    world,  # noqa: F401 — фикстура
)
from tests.sheet_files import W

pytestmark = pytest.mark.integration

URL = "postgresql+psycopg://someone:topsecret@localhost:5459/gca_fiction"


@pytest.fixture
def relay(world, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setattr(sheet_relay, "SessionLocal", world.factory)
    monkeypatch.setattr(sheet_relay, "settings", S.model_copy(update={"DATABASE_URL": URL}))

    def _no_network(*args, **kwargs):
        raise AssertionError("скрипт пошёл в сеть")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", _no_network)
    return Relay(tmp_path / "relay")


class Relay:
    def __init__(self, folder):
        self.folder = folder

    def run(self, *args):
        result = CliRunner().invoke(sheet_relay.cli, [*args, "--dir", str(self.folder)])
        if result.exception and not isinstance(result.exception, SystemExit):
            raise result.exception
        return result

    def dump(self, *args):
        result = self.run("dump", *args)
        assert result.exit_code == 0, result.output
        return result

    def apply(self):
        result = self.run("apply")
        assert result.exit_code == 0, result.output
        return result

    def files(self) -> list:
        return sorted(self.folder.glob("*.request.json"))

    def answer(self, check_id: int, request_hash: str, content: str, *, encoding="utf-8"):
        self.folder.mkdir(exist_ok=True)
        path = self.folder / f"{check_id}-{request_hash}.answer.json"
        path.write_text(content, encoding=encoding)
        return path


def _snapshot(world):  # noqa: F811
    with world.factory() as db:
        requests = db.execute(
            sa.select(SheetModelRequest.__table__).order_by(SheetModelRequest.id)
        ).all()
        parts_maps = db.scalars(sa.select(SheetCheck.parts_map).order_by(SheetCheck.id)).all()
    return requests, parts_maps, len(world.attempts()), _worker_state(world)


GOOD = _answer(_finding([1], "мусра", "мусора"))


class TestDump:
    def test_one_file_per_waiting_part_with_the_exact_body(self, world, relay):  # noqa: F811
        sheet_id = _queued(world, *_parts("альфа", "бета"))
        before = _snapshot(world)
        relay.dump()
        parts = world.built(sheet_id).parts
        assert [path.name for path in relay.files()] == sorted(
            f"{sheet_id}-{part.request_hash}.request.json" for part in parts
        )
        for part in parts:
            path = relay.folder / f"{sheet_id}-{part.request_hash}.request.json"
            assert json.loads(path.read_text("utf-8")) == {
                "check_id": sheet_id,
                "request_hash": part.request_hash,
                "rows": len(part.lines),
                "body": part.body,
            }
        assert _snapshot(world) == before

    def test_can_be_limited_to_one_sheet(self, world, relay):  # noqa: F811
        _queued(world)
        second = _queued(world, W("Кладка столбов"))
        relay.dump("--check-id", str(second))
        assert [path.name.split("-")[0] for path in relay.files()] == [str(second)]

    def test_empty_queue(self, world, relay):  # noqa: F811
        result = relay.dump()
        assert "Ждущих частей нет" in result.output
        assert not relay.files()


class TestApply:
    def test_answer_goes_the_same_way_as_the_model_one(self, world, relay):  # noqa: F811
        by_model = _queued(world, *ONE)
        world.run(_response(GOOD))
        expected = world.get(by_model)["groups"]
        by_hand = _queued(world, W("Вывоз мусра"), W("Кладка стен"), W("Кладка печи"))
        (part,) = world.hashes(by_hand)
        relay.answer(by_hand, part, GOOD, encoding="utf-8-sig")
        now = _now()
        _spend(world, Decimal("30"), started=now)  # денег на суточный бюджет не осталось
        with world.factory() as db:
            spent = spent_last_24h(db, now=now)
        state = _worker_state(world)

        result = relay.apply()

        (row,) = world.requests(by_hand)
        (model_row,) = world.requests(by_model)
        assert (row.status, row.answer) == ("done", model_row.answer)
        groups = world.get(by_hand)["groups"]
        assert [(g["rule"], g["kind"]) for g in groups] == [
            (g["rule"], g["kind"]) for g in expected
        ]
        assert any(g["rule"] == "typo" for g in groups)
        attempt = world.attempts()[-1]
        assert (attempt.reserve_usd, attempt.cost_usd, attempt.outcome) == (0, 0, "ok")
        assert attempt.actual_model == "claude-code-relay"
        with world.factory() as db:
            assert spent_last_24h(db, now=now) == spent
        assert _worker_state(world) == state
        assert "принят, замечаний: 1" in result.output

    @pytest.mark.parametrize(
        ("content", "reason"),
        [
            ("это не ответ", "не JSON"),
            ('{"findings": [], "note": 1}', "одним полем findings"),
            (_answer(_finding([1], "а", "б", kind="other")), "kind"),
            (_answer(_finding([3], "мусра", "мусора")), "номер строки вне части"),
        ],
    )
    def test_bad_answer_refuses_before_any_write(self, world, relay, content, reason):  # noqa: F811
        good = _queued(world, W("Кладка столбов"))
        bad = _queued(world, *ONE)
        relay.answer(good, world.hashes(good)[0], _answer())
        path = relay.answer(bad, world.hashes(bad)[0], content)
        before = _snapshot(world)
        result = relay.run("apply")
        assert result.exit_code == 1
        assert path.name in result.output and reason in result.output
        assert _snapshot(world) == before
        assert [r.status for r in world.requests()] == ["pending", "pending"]

    def test_not_utf8_is_refused_by_name(self, world, relay):  # noqa: F811
        sheet_id = _queued(world)
        path = relay.answer(
            sheet_id, world.hashes(sheet_id)[0], GOOD, encoding="cp1251"
        )
        result = relay.run("apply")
        assert result.exit_code == 1 and path.name in result.output
        assert world.attempts() == []

    def test_changed_text_is_outdated(self, world, relay):  # noqa: F811
        home = world.f.ObjectFactory.create(title="Дальний")
        world.f.ObjectFactory._meta.sqlalchemy_session.commit()
        sheet_id = world.make(W("Забор Кладка"), object_id=str(home.id))
        world.confirmed(sheet_id)
        relay.dump()
        (part,) = world.hashes(sheet_id)
        relay.answer(sheet_id, part, _answer())
        _rename_object(world, sheet_id)
        result = relay.apply()
        (row,) = world.requests()
        assert (row.status, row.answer) == ("outdated", None)
        assert world.attempts() == []
        assert "outdated" in result.output

    def test_answered_and_unknown_are_skipped_the_rest_applied(self, world, relay):  # noqa: F811
        done = _queued(world, *ONE)
        world.run(_response(GOOD))
        stored = world.requests(done)[0].answer
        waiting = _queued(world, W("Кладка столбов"))
        answered = relay.answer(done, world.hashes(done)[0], _answer())
        unknown = relay.answer(waiting, "0" * 64, _answer())
        relay.answer(waiting, world.hashes(waiting)[0], _answer())
        stray = relay.folder / "заметки.answer.json"
        stray.write_text("{}", encoding="utf-8")
        result = relay.apply()
        lines = result.output.splitlines()
        assert any(answered.name in line and "уже отвечена" in line for line in lines)
        assert any(unknown.name in line and "такой части нет" in line for line in lines)
        assert any(stray.name in line and "имя не разобрано" in line for line in lines)
        assert world.requests(done)[0].answer == stored
        assert world.requests(waiting)[0].status == "done"
        assert len(world.attempts()) == 2

    def test_parts_without_an_answer_stay_in_the_queue(self, world, relay):  # noqa: F811
        sheet_id = _queued(world, *_parts("альфа", "бета"))
        relay.answer(sheet_id, world.hashes(sheet_id)[1], _answer())
        relay.apply()
        assert [r.status for r in world.requests()] == ["pending", "done"]

    def test_no_answers(self, world, relay):  # noqa: F811
        _queued(world)
        relay.dump()
        assert "Ответов нет" in relay.apply().output
        assert world.attempts() == []

    def test_identical_parts_of_two_sheets(self, world, relay):  # noqa: F811
        first, second = _queued(world, *ONE), _queued(world, *ONE)
        (part,) = world.hashes(first)
        assert world.hashes(second) == [part]
        relay.answer(first, part, GOOD)
        relay.apply()
        ((mine,), (other,)) = world.requests(first), world.requests(second)
        assert mine.status == "done" and len(mine.answer["findings"]) == 1
        assert (other.status, other.attempts, other.answer) == ("pending", 0, None)
        assert len(world.attempts()) == 1
        relay.answer(second, part, _answer())
        relay.apply()
        (other,) = world.requests(second)
        assert (other.status, other.answer) == ("done", {"findings": []})

    def test_identical_parts_get_their_own_answers_in_one_run(self, world, relay):  # noqa: F811
        first, second = _queued(world, *ONE), _queued(world, *ONE)
        (part,) = world.hashes(first)
        relay.answer(first, part, _answer())
        relay.answer(second, part, GOOD)
        relay.apply()
        assert [len(r.answer["findings"]) for r in world.requests()] == [0, 1]

    @pytest.mark.parametrize("command", ["dump", "apply"])
    def test_without_customer_names_it_refuses(
        self, world, relay, monkeypatch, command  # noqa: F811
    ):
        sheet_id = _queued(world, *ONE)
        relay.answer(sheet_id, world.hashes(sheet_id)[0], _answer())
        monkeypatch.setattr(
            sheet_relay,
            "settings",
            S.model_copy(update={"DATABASE_URL": URL, "SHEET_CHECK_CUSTOMER_NAMES": " , "}),
        )
        result = relay.run(command)
        assert result.exit_code == 1 and "SHEET_CHECK_CUSTOMER_NAMES" in result.output
        assert not relay.files()
        assert [r.status for r in world.requests()] == ["pending"]


@pytest.mark.parametrize("command", ["dump", "apply"])
def test_the_target_database_is_named_without_the_password(world, relay, command):  # noqa: F811
    result = relay.run(command)
    assert "localhost:5459/gca_fiction" in result.output
    assert "topsecret" not in result.output and "someone" not in result.output


def test_apply_refuses_a_foreign_database(world, relay, monkeypatch):  # noqa: F811
    sheet_id = _queued(world)
    relay.answer(sheet_id, world.hashes(sheet_id)[0], _answer())
    monkeypatch.setenv("APP_ENV", "dev")
    monkeypatch.setenv("DB_EXTRA_TARGETS", "")
    monkeypatch.setattr(
        sheet_relay,
        "settings",
        S.model_copy(update={"DATABASE_URL": "postgresql+psycopg://u@db.example.test/gca"}),
    )
    result = CliRunner().invoke(sheet_relay.cli, ["apply", "--dir", str(relay.folder)])
    assert isinstance(result.exception, RuntimeError)
    assert world.attempts() == []
