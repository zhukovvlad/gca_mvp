"""Гонки замков класса объекта (спека «Класс — свойство объекта» §3.1, §3.7, критерий 6).

Порядок замков — договор → объект → класс. Каждый тест ставит ПЕРВЫЙ поток на паузу сразу
ПОСЛЕ оператора, берущего замок (слушатель `after_cursor_execute`: барьер стоит после чтения,
а не до него), запускает второй и проверяет, что второй ждёт; после отпускания смотрит на
итог: ответы обоих и состояние БД свежей сессией, а не только коды. Приём —
`test_work_type_race.py`. Без защищаемого замка тест краснеет на самой гонке: пауза не
наступает либо второй поток проходит, пока первый держит строку.

Данные вымышленные.
"""
from __future__ import annotations

import datetime as dt
import threading
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud import contracts as crud_contracts
from crud import references as crud_refs
from models import Contract, ObjectModel, RateClass
from tests.integration.test_work_type_race import _JOIN_TIMEOUT, _outcome, _run_race  # noqa: F401
from tests.object_class_helpers import orphan_class_rows

pytestmark = pytest.mark.integration

_SIGNED = dt.date(2026, 3, 1)


@pytest.fixture
def s(committing_db, committing_factories, committing_session_factory):
    f = committing_factories
    work_type = f.WorkTypeFactory.create()
    other_work_type = f.WorkTypeFactory.create()
    contractor = f.ContractorFactory.create()
    committing_db.commit()
    return SimpleNamespace(
        f=f, db=committing_db, sf=committing_session_factory, work_type_id=work_type.id,
        other_work_type_id=other_work_type.id, contractor_id=contractor.id,
        engine=committing_db.get_bind(),
    )


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _pause_after(session, *, table: str, lock: str | None, held: threading.Event, release: threading.Event):
    """Пауза потока сразу после ПЕРВОГО оператора по `table` с подстрокой `lock` (`FOR UPDATE`,
    `FOR KEY SHARE`; `None` — любой). Барьер — после того, как оператор исполнен и замок взят."""
    @sa.event.listens_for(session.connection(), "after_cursor_execute")
    def _pause(conn, cursor, statement, parameters, context, executemany):
        text = statement.upper()
        if f"FROM {table.upper()}" in text and (lock is None or lock in text) and not held.is_set():
            held.set()
            release.wait(timeout=_JOIN_TIMEOUT)


def _in_thread(s, fn, *, pause: tuple | None = None, lock_timeout: str | None = None):
    """Обёртка потока: своя сессия, необязательная пауза и `SET LOCAL lock_timeout`."""
    def run():
        session = s.sf()
        try:
            if pause is not None:
                table, lock, held, release = pause
                _pause_after(session, table=table, lock=lock, held=held, release=release)
            if lock_timeout is not None:
                session.execute(sa.text(f"SET LOCAL lock_timeout = '{lock_timeout}'"))
            fn(session)
        finally:
            session.close()
    return run


def _new_contract(session, s, obj_id: int, number: str, **extra) -> dict:
    return crud_contracts.create_contract(
        session, object_id=obj_id, contractor_id=s.contractor_id, contract_number=number,
        signed_date=_SIGNED, work_type_id=s.work_type_id, **extra,
    )


def _state(s) -> dict:
    with s.sf() as db:
        return {
            "classes": dict(db.execute(sa.select(ObjectModel.id, ObjectModel.rate_class_id)).all()),
            "contracts": sorted(db.execute(sa.select(Contract.contract_number, Contract.object_id)).all()),
            "class_ids": sorted(db.execute(sa.select(RateClass.id)).scalars().all()),
            "orphans": orphan_class_rows(db),
        }


def _classless(s):
    obj = s.f.ObjectFactory.create(rate_class=None)
    s.db.commit()
    return obj


def _event_pair():
    return threading.Event(), threading.Event()


# ---------------------------------------------------------------------------
#  Две формы с разными классами у бесклассового объекта
# ---------------------------------------------------------------------------

def test_two_forms_with_different_classes_first_wins_second_conflicts(s):
    obj = _classless(s)
    cls_a, cls_b = s.f.RateClassFactory.create(), s.f.RateClassFactory.create()
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}

    first = _in_thread(
        s, lambda ses: _outcome(
            lambda: _new_contract(ses, s, obj.id, "ГП-ГОН-1", object_rate_class_id=cls_a.id), out, "first"),
        pause=("objects", "FOR UPDATE", held, release),
    )
    second = _in_thread(
        s, lambda ses: _outcome(
            lambda: _new_contract(ses, s, obj.id, "ГП-ГОН-2", object_rate_class_id=cls_b.id), out, "second"),
    )

    assert not _run_race(first, second, held=held, release=release), "вторая форма прошла, пока первая держит объект"
    assert out == {"first": "ok", "second": "object_class_conflict"}
    state = _state(s)
    assert state["classes"][obj.id] == cls_a.id
    assert state["contracts"] == [("ГП-ГОН-1", obj.id)]
    assert state["orphans"] == []


# ---------------------------------------------------------------------------
#  «Стереть класс объекта» ∥ создание и перенос договора
# ---------------------------------------------------------------------------

def test_clear_class_first_then_create_contract_is_refused(s):
    obj, = [s.f.ObjectFactory.create()]
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}

    clear = _in_thread(
        s, lambda ses: _outcome(lambda: crud_refs.update_object(ses, obj.id, rate_class_id=None), out, "clear"),
        pause=("objects", "FOR UPDATE", held, release),
    )
    create = _in_thread(s, lambda ses: _outcome(lambda: _new_contract(ses, s, obj.id, "ГП-ГОН-3"), out, "create"))

    assert not _run_race(clear, create, held=held, release=release), "договор создан, пока объект заперт стиранием"
    assert out == {"clear": "ok", "create": "object_class_required"}
    state = _state(s)
    assert state["classes"][obj.id] is None
    assert state["contracts"] == []
    assert state["orphans"] == []


def test_create_contract_first_then_clear_class_is_refused(s):
    obj = s.f.ObjectFactory.create()
    s.db.commit()
    cls_before = obj.rate_class_id
    held, release = _event_pair()
    out: dict[str, str] = {}

    create = _in_thread(
        s, lambda ses: _outcome(lambda: _new_contract(ses, s, obj.id, "ГП-ГОН-4"), out, "create"),
        pause=("objects", "FOR UPDATE", held, release),
    )
    clear = _in_thread(
        s, lambda ses: _outcome(lambda: crud_refs.update_object(ses, obj.id, rate_class_id=None), out, "clear"),
    )

    assert not _run_race(create, clear, held=held, release=release), "класс стёрт, пока договор создаётся"
    assert out == {"create": "ok", "clear": "object_class_in_use"}
    state = _state(s)
    assert state["classes"][obj.id] == cls_before
    assert state["contracts"] == [("ГП-ГОН-4", obj.id)]
    assert state["orphans"] == []


def _contract_on_object(s, obj, number="ГП-ПЕР-0"):
    contract = s.f.ContractFactory.create(object=obj, contract_number=number)
    s.db.commit()
    return contract


def test_clear_class_first_then_transfer_contract_is_refused(s):
    source = s.f.ObjectFactory.create()
    target = s.f.ObjectFactory.create()
    contract = _contract_on_object(s, source)
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}

    clear = _in_thread(
        s, lambda ses: _outcome(lambda: crud_refs.update_object(ses, target.id, rate_class_id=None), out, "clear"),
        pause=("objects", "FOR UPDATE", held, release),
    )
    move = _in_thread(
        s, lambda ses: _outcome(lambda: crud_contracts.update_contract(ses, contract.id, object_id=target.id), out, "move"),
    )

    assert not _run_race(clear, move, held=held, release=release), "договор перенесён, пока объект заперт стиранием"
    assert out == {"clear": "ok", "move": "object_class_required"}
    state = _state(s)
    assert state["classes"][target.id] is None
    assert state["contracts"] == [("ГП-ПЕР-0", source.id)]
    assert state["orphans"] == []


def test_transfer_contract_first_then_clear_class_is_refused(s):
    source = s.f.ObjectFactory.create()
    target = s.f.ObjectFactory.create()
    contract = _contract_on_object(s, source)
    target_class = target.rate_class_id
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}

    move = _in_thread(
        s, lambda ses: _outcome(lambda: crud_contracts.update_contract(ses, contract.id, object_id=target.id), out, "move"),
        pause=("objects", "FOR UPDATE", held, release),
    )
    clear = _in_thread(
        s, lambda ses: _outcome(lambda: crud_refs.update_object(ses, target.id, rate_class_id=None), out, "clear"),
    )

    assert not _run_race(move, clear, held=held, release=release), "класс стёрт, пока договор переносится"
    assert out == {"move": "ok", "clear": "object_class_in_use"}
    state = _state(s)
    assert state["classes"][target.id] == target_class
    assert state["contracts"] == [("ГП-ПЕР-0", target.id)]
    assert state["orphans"] == []


# ---------------------------------------------------------------------------
#  Два PATCH одного договора на один объект: без взаимной блокировки
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("with_work_type_first", [True, False], ids=["with_work_type_first", "without_work_type_first"])
def test_two_patches_of_one_contract_to_one_object_do_not_deadlock(s, with_work_type_first):
    """Один PATCH с `work_type_id`, другой без; первый стоит на паузе после замка объекта.
    Без замка договора у правки без вида она держала бы объект и ждала договор, а правка с
    видом — наоборот: `40P01`. Оба ответа — `ok`, договор на целевом объекте."""
    source = s.f.ObjectFactory.create()
    target = s.f.ObjectFactory.create()
    contract = _contract_on_object(s, source)
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}

    def patch_with(ses):
        _outcome(lambda: crud_contracts.update_contract(
            ses, contract.id, object_id=target.id, work_type_id=s.other_work_type_id), out, "with")

    def patch_without(ses):
        _outcome(lambda: crud_contracts.update_contract(ses, contract.id, object_id=target.id), out, "without")

    pause = ("objects", "FOR UPDATE", held, release)
    if with_work_type_first:
        first, second = _in_thread(s, patch_with, pause=pause), _in_thread(s, patch_without)
    else:
        first, second = _in_thread(s, patch_without, pause=pause), _in_thread(s, patch_with)
    _run_race(first, second, held=held, release=release)

    assert out == {"with": "ok", "without": "ok"}, out
    state = _state(s)
    assert state["contracts"] == [("ГП-ПЕР-0", target.id)]
    assert state["orphans"] == []
    with s.sf() as db:
        assert db.execute(sa.select(Contract.work_type_id)).scalar_one() == s.other_work_type_id


# ---------------------------------------------------------------------------
#  Назначение класса ∥ удаление класса
# ---------------------------------------------------------------------------

def _assign_via_contract(s, obj, cls, out, number="ГП-НАЗ-1"):
    return lambda ses: _outcome(
        lambda: _new_contract(ses, s, obj.id, number, object_rate_class_id=cls.id), out, "assign")


def _assign_via_update_object(obj, cls, out):
    return lambda ses: _outcome(lambda: crud_refs.update_object(ses, obj.id, rate_class_id=cls.id), out, "assign")


def _delete_class(cls, out):
    return lambda ses: _outcome(lambda: crud_refs.delete_rate_class(ses, cls.id), out, "delete")


@pytest.mark.parametrize("via", ["contract", "update_object"])
def test_assignment_first_then_class_delete_waits_and_is_refused(s, via):
    """Назначение держит `FOR KEY SHARE` и стоит на паузе после `hold_rate_class`; удаление
    ждёт на строке класса, после коммита считает объект и отвечает `rate_class_in_use`."""
    obj = _classless(s)
    cls = s.f.RateClassFactory.create()
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}
    assign = _assign_via_contract(s, obj, cls, out) if via == "contract" else _assign_via_update_object(obj, cls, out)

    first = _in_thread(s, assign, pause=("rate_classes", "FOR KEY SHARE", held, release))
    second = _in_thread(s, _delete_class(cls, out))

    assert not _run_race(first, second, held=held, release=release), "класс удалён, пока назначение держит его"
    assert out == {"assign": "ok", "delete": "rate_class_in_use"}
    state = _state(s)
    assert state["classes"][obj.id] == cls.id
    assert cls.id in state["class_ids"]
    assert state["contracts"] == ([("ГП-НАЗ-1", obj.id)] if via == "contract" else [])
    assert state["orphans"] == []


@pytest.mark.parametrize("via", ["contract", "update_object"])
def test_class_delete_first_then_assignment_waits_and_answers_404(s, via):
    """Удаление держит `FOR UPDATE` и стоит на паузе после подсчёта; назначение ждёт в
    `hold_rate_class`, после коммита удаления строки нет — 404, договора нет, класс объекту
    не записан."""
    obj = _classless(s)
    cls = s.f.RateClassFactory.create()
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}
    assign = _assign_via_contract(s, obj, cls, out) if via == "contract" else _assign_via_update_object(obj, cls, out)

    first = _in_thread(s, _delete_class(cls, out), pause=("rate_standards", None, held, release))
    second = _in_thread(s, assign)

    assert not _run_race(first, second, held=held, release=release), "назначение прошло, пока класс удаляется"
    assert out == {"delete": "ok", "assign": "404"}
    state = _state(s)
    assert state["classes"][obj.id] is None
    assert cls.id not in state["class_ids"]
    assert state["contracts"] == []
    assert state["orphans"] == []


# ---------------------------------------------------------------------------
#  Страховки без гонки (в): ключ объекта и перевод в 404
# ---------------------------------------------------------------------------

def test_object_class_key_gives_rate_class_in_use_when_the_delete_check_is_bypassed(s, monkeypatch):
    """На объекте без договоров и тендеров (иначе удаление остановил бы ключ их колонки, а не
    ключ объекта): подсчёт подменён нулями — нарушение `objects_rate_class_id_fkey` отвечает
    `rate_class_in_use`, класс цел."""
    obj, cls = s.f.ObjectFactory.create(), None
    cls = obj.rate_class
    s.db.commit()
    monkeypatch.setattr(crud_refs, "_rate_class_usage", lambda db, class_id: (0, 0))
    out: dict[str, str] = {}

    with s.sf() as ses:
        _outcome(lambda: crud_refs.delete_rate_class(ses, cls.id), out, "delete")

    assert out == {"delete": "rate_class_in_use"}
    state = _state(s)
    assert state["classes"][obj.id] == cls.id
    assert cls.id in state["class_ids"]


def test_assignment_over_a_class_deleted_before_the_write_is_404_with_autoflush(s, monkeypatch):
    """`hold_rate_class` подменён чтением без замка, а класс удаляется до записи: ключ
    нарушается при сбросе сессии (здесь — autoflush тестовой сессии; в приложении он выключен,
    `autoflush=False` в database.py, и сброс идёт при commit), и область перевода
    обязана его охватывать — 404, договора нет, класс объекту не записан."""
    obj = _classless(s)
    cls = s.f.RateClassFactory.create()
    s.db.commit()
    cls_id = cls.id

    def plain_read_then_concurrent_delete(db, rate_class_id):
        found = db.get(RateClass, rate_class_id)
        with s.sf() as other:
            other.execute(sa.delete(RateClass).where(RateClass.id == rate_class_id))
            other.commit()
        return found

    monkeypatch.setattr(crud_refs, "hold_rate_class", plain_read_then_concurrent_delete)
    out: dict[str, str] = {}

    with Session(bind=s.engine) as ses:   # autoflush включён по умолчанию (в приложении выключен — database.py)
        _outcome(lambda: _new_contract(ses, s, obj.id, "ГП-НАЗ-9", object_rate_class_id=cls_id), out, "assign")

    assert out == {"assign": "404"}
    state = _state(s)
    assert state["classes"][obj.id] is None
    assert state["contracts"] == []
    assert state["orphans"] == []


# ---------------------------------------------------------------------------
#  Назначения одного класса разным объектам друг друга не ждут
# ---------------------------------------------------------------------------

def test_assignments_of_one_class_to_two_objects_do_not_wait_for_each_other(s):
    """Первая держит `hold_rate_class` и не коммитит; вторая проходит `hold_rate_class` под
    `lock_timeout = 2s` без ожидания. `FOR NO KEY UPDATE` (одно `key_share=True`) сам с собой
    несовместим — вторая упёрлась бы в таймаут."""
    first_obj, second_obj = _classless(s), _classless(s)
    cls = s.f.RateClassFactory.create()
    s.db.commit()
    held, release = _event_pair()
    out: dict[str, str] = {}

    first = _in_thread(
        s, lambda ses: _outcome(
            lambda: _new_contract(ses, s, first_obj.id, "ГП-ОДИН-1", object_rate_class_id=cls.id), out, "first"),
        pause=("rate_classes", "FOR KEY SHARE", held, release),
    )
    second = _in_thread(
        s, lambda ses: _outcome(
            lambda: _new_contract(ses, s, second_obj.id, "ГП-ОДИН-2", object_rate_class_id=cls.id), out, "second"),
        lock_timeout="2s",
    )

    assert _run_race(first, second, held=held, release=release), "вторая ждала первую на строке класса"
    assert out == {"first": "ok", "second": "ok"}, out
    state = _state(s)
    assert state["classes"][first_obj.id] == cls.id and state["classes"][second_obj.id] == cls.id
    assert state["contracts"] == [("ГП-ОДИН-1", first_obj.id), ("ГП-ОДИН-2", second_obj.id)]
    assert state["orphans"] == []
