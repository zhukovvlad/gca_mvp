"""Гонки вида работ пары «тендер — договор» (спека «Объект первым» §3.3,
«Сериализация вида работ пары», критерий 7).

Составной FK равенство видов не держит; его держат замки строк в порядке
«тендер → договор». Каждый тест ставит один поток на паузу ПОСЛЕ взятия замка
(слушатель `after_cursor_execute`), запускает второй и смотрит, что второй
ждёт, а после отпускания отвечает по перечитанной строке. Предусловие «второй
ждёт» проверяется явно: без замка тест краснел бы на нём или на итоге.
Приём — `test_update_races_a_link_and_answers_parties_locked`.

Ни один поток не получает исключения, кроме доменных отказов; в базе после
гонки нет привязанной пары с разными видами.
"""
from __future__ import annotations

import threading

import pytest
import sqlalchemy as sa

from crud import contracts as crud_contracts
from crud import tender_awards as crud_awards
from crud import tenders as crud_tenders
from crud.common import DomainError
from models import Contract, Tender, TenderAward

# Сцена, договор и действующая отметка — те же, что у гонки правки и привязки.
from tests.integration.test_tender_award_contract_side import (  # noqa: F401
    _JOIN_TIMEOUT,
    _award_id,
    _contract,
    scene,
)

pytestmark = pytest.mark.integration

_WAIT_FOR_LOCK = 3.0


def _work_type(s, title: str) -> int:
    wt = s.f.WorkTypeFactory.create(title=title)
    s.db.commit()
    return wt.id


def _set_types(s, *, tender: int | None = None, contract: int | None = None, contract_id: int | None = None):
    with s.sf() as db:
        db.execute(sa.update(Tender).where(Tender.id == s.tender_id).values(work_type_id=tender))
        if contract_id is not None:
            db.execute(sa.update(Contract).where(Contract.id == contract_id).values(work_type_id=contract))
        db.commit()


def _state(s, contract_id: int) -> dict:
    with s.sf() as db:
        tender_wt = db.execute(sa.select(Tender.work_type_id).where(Tender.id == s.tender_id)).scalar_one()
        contract_wt, award_id = db.execute(
            sa.select(Contract.work_type_id, Contract.tender_award_id).where(Contract.id == contract_id)
        ).one()
        mismatched = db.execute(
            sa.select(sa.func.count()).select_from(Contract)
            .join(TenderAward, TenderAward.id == Contract.tender_award_id)
            .join(Tender, Tender.id == TenderAward.tender_id)
            .where(Tender.work_type_id.is_distinct_from(Contract.work_type_id))
            .where(Tender.work_type_id.is_not(None), Contract.work_type_id.is_not(None))
        ).scalar_one()
    return {"tender": tender_wt, "contract": contract_wt, "award": award_id, "mismatched_pairs": mismatched}


def _pause_after(session, *, table: str, locking: bool | None, held: threading.Event, release: threading.Event):
    """Пауза потока сразу после первого оператора по `table` (с `FOR UPDATE`, без него или, при
    `locking=None`, любого): `None` ставит барьер после ПЕРВОГО чтения строки, каким бы оно ни было, —
    без замка тест краснеет на самой гонке, а не на том, что пауза не наступила."""
    @sa.event.listens_for(session.connection(), "after_cursor_execute")
    def _pause(conn, cursor, statement, parameters, context, executemany):
        text = statement.upper()
        if f"FROM {table.upper()}" in text and locking in (None, "FOR UPDATE" in text) and not held.is_set():
            held.set()
            release.wait(timeout=_JOIN_TIMEOUT)


def _outcome(fn, outcome: dict, key: str) -> None:
    try:
        fn()
        outcome[key] = "ok"
    except DomainError as exc:
        outcome[key] = exc.code or str(exc.status_code)
    except Exception as exc:  # noqa: BLE001 - любая иная ошибка (в том числе 500) проваливает тест ниже
        outcome[key] = f"{type(exc).__name__}: {exc}"


def _run_race(first, second, *, held: threading.Event, release: threading.Event) -> bool:
    """Запускает `first` до паузы, затем `second`; возвращает, ЗАВЕРШИЛСЯ ли `second`,
    пока `first` стоит на паузе (при верных замках — нет)."""
    t_first = threading.Thread(target=first, daemon=True)
    t_second = threading.Thread(target=second, daemon=True)
    t_first.start()
    second_done_while_paused = False
    try:
        assert held.wait(timeout=10), "первый поток не дошёл до паузы"
        t_second.start()
        t_second.join(timeout=_WAIT_FOR_LOCK)
        second_done_while_paused = not t_second.is_alive()
    finally:
        release.set()
        t_first.join(timeout=_JOIN_TIMEOUT)
        if t_second.ident is not None:
            t_second.join(timeout=_JOIN_TIMEOUT)
    assert not t_first.is_alive()
    assert not t_second.is_alive()
    return second_done_while_paused


def test_edit_first_then_link_waits_and_answers_mismatch(scene):  # noqa: F811
    """Правка вида договора взяла его строку и стоит на паузе; привязка к тендеру
    с другим видом ждёт замка договора и после правки отвечает `work_type_mismatch`."""
    award_id = _award_id(scene)
    tender_wt, new_wt = _work_type(scene, "Вид тендера"), _work_type(scene, "Новый вид договора")
    contract_id = _contract(scene, number="ГП-ВР-ГОНКА-1")
    _set_types(scene, tender=tender_wt, contract=None, contract_id=contract_id)
    held, release = threading.Event(), threading.Event()
    outcome: dict[str, str] = {}

    def edit():
        session = scene.sf()
        try:
            _pause_after(session, table="contracts", locking=None, held=held, release=release)
            _outcome(lambda: crud_contracts.update_contract(session, contract_id, work_type_id=new_wt), outcome, "edit")
        finally:
            session.close()

    def link():
        session = scene.sf()
        try:
            _outcome(
                lambda: crud_awards.link_contract(session, scene.tender_id, award_id, contract_id=contract_id),
                outcome, "link",
            )
        finally:
            session.close()

    assert not _run_race(edit, link, held=held, release=release), "привязка прошла, пока правка держит договор"
    assert outcome == {"edit": "ok", "link": "work_type_mismatch"}
    assert _state(scene, contract_id) == {
        "tender": tender_wt, "contract": new_wt, "award": None, "mismatched_pairs": 0,
    }


def test_edit_first_then_link_copies_the_work_type_to_a_tender_without_one(scene):  # noqa: F811
    """Тендер без вида: после правки привязка видит новый вид договора и
    переносит его тендеру; привязанной пары с разными видами нет."""
    award_id = _award_id(scene)
    new_wt = _work_type(scene, "Новый вид договора")
    contract_id = _contract(scene, number="ГП-ВР-ГОНКА-2")
    held, release = threading.Event(), threading.Event()
    outcome: dict[str, str] = {}

    def edit():
        session = scene.sf()
        try:
            _pause_after(session, table="contracts", locking=None, held=held, release=release)
            _outcome(lambda: crud_contracts.update_contract(session, contract_id, work_type_id=new_wt), outcome, "edit")
        finally:
            session.close()

    def link():
        session = scene.sf()
        try:
            _outcome(
                lambda: crud_awards.link_contract(session, scene.tender_id, award_id, contract_id=contract_id),
                outcome, "link",
            )
        finally:
            session.close()

    assert not _run_race(edit, link, held=held, release=release), "привязка прошла, пока правка держит договор"
    assert outcome == {"edit": "ok", "link": "ok"}
    assert _state(scene, contract_id) == {
        "tender": new_wt, "contract": new_wt, "award": award_id, "mismatched_pairs": 0,
    }


def test_link_first_then_work_type_edit_waits_and_answers_locked(scene):  # noqa: F811
    """Привязка взяла договор и стоит на паузе; правка вида ждёт замка и после
    привязки видит её и отвечает `contract_work_type_locked`; вид не меняется."""
    award_id = _award_id(scene)
    tender_wt, other_wt = _work_type(scene, "Вид тендера"), _work_type(scene, "Другой вид")
    contract_id = _contract(scene, number="ГП-ВР-ГОНКА-3")
    _set_types(scene, tender=tender_wt, contract=None, contract_id=contract_id)
    held, release = threading.Event(), threading.Event()
    outcome: dict[str, str] = {}

    def link():
        session = scene.sf()
        try:
            _pause_after(session, table="contracts", locking=True, held=held, release=release)
            _outcome(
                lambda: crud_awards.link_contract(session, scene.tender_id, award_id, contract_id=contract_id),
                outcome, "link",
            )
        finally:
            session.close()

    def edit():
        session = scene.sf()
        try:
            _outcome(lambda: crud_contracts.update_contract(session, contract_id, work_type_id=other_wt), outcome, "edit")
        finally:
            session.close()

    assert not _run_race(link, edit, held=held, release=release), "правка вида прошла, пока привязка держит договор"
    assert outcome == {"link": "ok", "edit": "contract_work_type_locked"}
    assert _state(scene, contract_id) == {
        "tender": tender_wt, "contract": tender_wt, "award": award_id, "mismatched_pairs": 0,
    }


def test_tender_edit_first_then_link_waits_for_the_tender_and_answers_mismatch(scene):  # noqa: F811
    """Смена вида тендера держит тендер; привязка договора со старым видом ждёт
    замка тендера и после смены отвечает `work_type_mismatch`."""
    award_id = _award_id(scene)
    old_wt, new_wt = _work_type(scene, "Старый вид"), _work_type(scene, "Новый вид")
    contract_id = _contract(scene, number="ГП-ВР-ГОНКА-4")
    _set_types(scene, tender=old_wt, contract=old_wt, contract_id=contract_id)
    held, release = threading.Event(), threading.Event()
    outcome: dict[str, str] = {}

    def edit_tender():
        session = scene.sf()
        try:
            _pause_after(session, table="tenders", locking=True, held=held, release=release)
            _outcome(lambda: crud_tenders.update_tender(session, scene.tender_id, work_type_id=new_wt), outcome, "tender")
        finally:
            session.close()

    def link():
        session = scene.sf()
        try:
            _outcome(
                lambda: crud_awards.link_contract(session, scene.tender_id, award_id, contract_id=contract_id),
                outcome, "link",
            )
        finally:
            session.close()

    assert not _run_race(edit_tender, link, held=held, release=release), "привязка прошла, пока тендер заперт"
    assert outcome == {"tender": "ok", "link": "work_type_mismatch"}
    assert _state(scene, contract_id) == {
        "tender": new_wt, "contract": old_wt, "award": None, "mismatched_pairs": 0,
    }


def test_link_first_then_tender_edit_carries_the_work_type_to_the_linked_contract(scene):  # noqa: F811
    """Привязка держит тендер и договор; смена вида тендера ждёт замка тендера, а
    затем переносит вид и на только что привязанный договор."""
    award_id = _award_id(scene)
    old_wt, new_wt = _work_type(scene, "Старый вид"), _work_type(scene, "Новый вид")
    contract_id = _contract(scene, number="ГП-ВР-ГОНКА-5")
    _set_types(scene, tender=old_wt, contract=old_wt, contract_id=contract_id)
    held, release = threading.Event(), threading.Event()
    outcome: dict[str, str] = {}

    def link():
        session = scene.sf()
        try:
            _pause_after(session, table="contracts", locking=True, held=held, release=release)
            _outcome(
                lambda: crud_awards.link_contract(session, scene.tender_id, award_id, contract_id=contract_id),
                outcome, "link",
            )
        finally:
            session.close()

    def edit_tender():
        session = scene.sf()
        try:
            _outcome(lambda: crud_tenders.update_tender(session, scene.tender_id, work_type_id=new_wt), outcome, "tender")
        finally:
            session.close()

    assert not _run_race(link, edit_tender, held=held, release=release), "смена вида тендера прошла при замке привязки"
    assert outcome == {"link": "ok", "tender": "ok"}
    assert _state(scene, contract_id) == {
        "tender": new_wt, "contract": new_wt, "award": award_id, "mismatched_pairs": 0,
    }
