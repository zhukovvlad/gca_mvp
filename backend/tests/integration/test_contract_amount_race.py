"""Гонки замков суммы договора из сметы (спека «Сумма договора из сметы» §3.1, критерии 9-11).

Порядок замков — смета → договор; договор — `FOR NO KEY UPDATE` (в правке НДС ещё и `NOWAIT`).
Каждый тест ставит ПЕРВЫЙ поток на паузу сразу ПОСЛЕ оператора, берущего замок договора, запускает
второй и проверяет, что он либо ждёт (свидетель — `pg_blocking_pids()` его backend'а И текст его
запроса к `contracts`, а не «кто-то ждёт», `docs/pitfalls/db.md`), либо отвечает сразу (отказ пришёл,
пока первый ещё держит паузу). После отпускания смотрится итог: ответы обоих и состояние БД свежей
сессией. Каждый поток обязан завершиться до `JOIN_TIMEOUT`.

Финал импорта в гонке представлен его последовательностью: поток вставляет смету помощником и зовёт
`apply_estimate_amount`; что конвейер зовёт её перед `finalize_done` и только для базовой сметы,
доказывают тесты `test_contract_amount_writes.py`. Данные вымышленные.
"""
from __future__ import annotations

import threading
import time
from contextlib import contextmanager
from decimal import Decimal
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

from crud import contracts as crud_contracts
from crud.common import DomainError
from crud.contract_amount import apply_estimate_amount
from models import Contract, Estimate, UserRole
from services.estimate_vat import EstimateVatError, set_vat_rates
from tests import factories as factories_module
from tests.contract_amount_helpers import estimate_with_totals
from tests.race_helpers import JOIN_TIMEOUT, in_thread

pytestmark = pytest.mark.integration

_CODE = "contract_amount_from_estimate"
_FOR_NO_KEY = "FOR NO KEY UPDATE"
_FOR_UPDATE = "FOR UPDATE"


@pytest.fixture
def s(committing_db, committing_factories, committing_session_factory):
    """Договор с суммой 50 без сметы и администратор для аудита правки НДС."""
    f = committing_factories
    contract = f.ContractFactory.create(total_amount=Decimal("50.00"))
    user = f.UserFactory.create(role=UserRole.admin)
    committing_db.commit()
    return SimpleNamespace(
        f=f, db=committing_db, sf=committing_session_factory, contract_id=contract.id,
        user_id=user.id, pids={}, out={},
    )


@pytest.fixture
def s_with_estimate(s):
    """Тот же договор, но с закоммиченной сметой: итог 1200 при заявленной ставке 20, сумма 1200."""
    contract = s.db.get(Contract, s.contract_id)
    contract.total_amount = Decimal("1200.00")
    estimate = estimate_with_totals(
        s.db, s.f, contract, totals=[Decimal("1200.00")], vat_rates=[Decimal("20")]
    )
    s.db.commit()
    s.estimate_id = estimate.id
    return s


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

@contextmanager
def _factories_on(s, session):
    """Фабрики на время вставки сметы потоком пишут в сессию потока, а не главную: смета
    должна быть невидима другим, пока поток не закоммитит.

    Держатель сессии фабрик ГЛОБАЛЬНЫЙ: пока блок открыт, главный поток и другие потоки
    фабрики звать НЕ должны — их объекты ушли бы в сессию этого потока."""
    factories_module._register_session(session)
    try:
        yield
    finally:
        factories_module._register_session(s.db)


def _record(s, key, fn) -> None:
    try:
        fn()
        s.out[key] = "ok"
    except EstimateVatError as exc:
        s.out[key] = exc.code
    except DomainError as exc:
        s.out[key] = exc.code or str(exc.status_code)
    except Exception as exc:  # noqa: BLE001 - любая иная ошибка (в том числе DeadlockDetected) проваливает тест
        s.out[key] = f"{type(exc).__name__}: {exc}"


def _pid(session) -> int:
    return session.execute(sa.text("SELECT pg_backend_pid()")).scalar_one()


def _manual(s, total: str, *, name="manual", **extra):
    def run(session):
        s.pids[name] = _pid(session)
        _record(s, name, lambda: crud_contracts.update_contract(
            session, s.contract_id, total_amount=Decimal(total), **extra))
    return run


def _vat(s, *, name="vat"):
    def run(session):
        s.pids[name] = _pid(session)

        def call():
            try:
                set_vat_rates(session, estimate_id=s.estimate_id, target=Decimal("22"), user_id=s.user_id)
                session.commit()
            except BaseException:
                session.rollback()
                raise
        _record(s, name, call)
    return run


def _import_final(s, *, name="import"):
    """Финал импорта: смета вставляется потоком (до коммита её никто не видит), затем
    `apply_estimate_amount` — как в конвейере перед `finalize_done`."""
    def run(session):
        s.pids[name] = _pid(session)

        def call():
            try:
                contract = session.get(Contract, s.contract_id)
                with _factories_on(s, session):
                    estimate_with_totals(
                        session, s.f, contract, totals=[Decimal("1200.00")], vat_rates=[Decimal("20")])
                apply_estimate_amount(session, s.contract_id)
                session.commit()
            except BaseException:
                session.rollback()
                raise
        _record(s, name, call)
    return run


def _import_stopped_before_apply(s, held, release, *, name="import"):
    """Импорт, остановленный между вставкой сметы и `apply_estimate_amount`: смета уже вставлена
    (поток держит `FOR KEY SHARE` на строке договора от внешнего ключа), но не закоммичена."""
    def run(session):
        s.pids[name] = _pid(session)

        def call():
            try:
                contract = session.get(Contract, s.contract_id)
                with _factories_on(s, session):
                    estimate_with_totals(
                        session, s.f, contract, totals=[Decimal("1200.00")], vat_rates=[Decimal("20")])
                held.set()
                release.wait(timeout=JOIN_TIMEOUT)
                apply_estimate_amount(session, s.contract_id)
                session.commit()
            except BaseException:
                session.rollback()
                raise
        _record(s, name, call)
    return run


def _delete(s, *, name="delete"):
    def run(session):
        s.pids[name] = _pid(session)
        _record(s, name, lambda: crud_contracts.delete_contract(session, s.contract_id))
    return run


def _blocked_on_contracts(
    s, waiter: str, blocker: str, *, timeout: float = 10.0, markers: tuple[str, ...] = ("from contracts",)
) -> bool:
    """Backend `waiter` ждёт именно backend `blocker`, и его запрос — к `contracts` (содержит одну
    из подстрок `markers`, без учёта регистра)."""
    deadline = time.monotonic() + timeout
    with s.sf() as probe:
        while time.monotonic() < deadline:
            if waiter in s.pids and blocker in s.pids:
                row = probe.execute(
                    sa.text(
                        "SELECT :blocker = ANY(pg_blocking_pids(:waiter)) AS blocked, "
                        "(SELECT query FROM pg_stat_activity WHERE pid = :waiter) AS query"
                    ),
                    {"blocker": s.pids[blocker], "waiter": s.pids[waiter]},
                ).one()
                probe.rollback()
                if row.blocked and any(m in (row.query or "").lower() for m in markers):
                    return True
            time.sleep(0.05)
    return False


def _race(
    s, first, second, *, held, release, holder: str, waiter: str, waits: bool,
    markers: tuple[str, ...] = ("from contracts",),
) -> None:
    """Первый поток доходит до паузы; второй либо ждёт его (`waits`), либо отвечает сразу, пока
    пауза держится. Потом пауза снимается, оба потока обязаны завершиться."""
    t_first = threading.Thread(target=first, daemon=True)
    t_second = threading.Thread(target=second, daemon=True)
    t_first.start()
    try:
        assert held.wait(timeout=10), "первый поток не дошёл до паузы"
        t_second.start()
        if waits:
            assert _blocked_on_contracts(s, waiter, holder, markers=markers), (
                "второй поток не встал на замок договора первого (pg_blocking_pids + запрос к contracts)")
            assert t_second.is_alive(), "второй поток прошёл, пока первый держит договор"
        else:
            t_second.join(timeout=10)
            assert not t_second.is_alive(), "второй поток не ответил сразу, пока первый держит договор"
            assert waiter in s.out, "второй поток завершился без ответа"
    finally:
        release.set()
        t_first.join(timeout=JOIN_TIMEOUT)
        if t_second.ident is not None:
            t_second.join(timeout=JOIN_TIMEOUT)
    assert not t_first.is_alive(), "первый поток не завершился до JOIN_TIMEOUT"
    assert not t_second.is_alive(), "второй поток не завершился до JOIN_TIMEOUT"


def _events() -> tuple[threading.Event, threading.Event]:
    return threading.Event(), threading.Event()


def _stored(s) -> tuple[Decimal | None, Decimal | None]:
    """(сумма договора, целевая ставка сметы) свежей сессией; ставка — `None`, если сметы нет."""
    with s.sf() as db:
        amount = db.execute(
            sa.select(Contract.total_amount).where(Contract.id == s.contract_id)
        ).scalar_one_or_none()
        target = db.execute(
            sa.select(Estimate.vat_rate_target).where(Estimate.contract_id == s.contract_id)
        ).scalar_one_or_none()
    return amount, target


def _pause(table="contracts", lock=_FOR_NO_KEY):
    held, release = _events()
    return held, release, (table, lock, held, release)


# ---------------------------------------------------------------------------
#  Критерий 9: финал импорта против ручной правки
# ---------------------------------------------------------------------------

def test_import_first_then_manual_edit_waits_and_is_refused(s):
    held, release, pause = _pause()
    first = in_thread(s, _import_final(s), pause=pause)
    second = in_thread(s, _manual(s, "999.00"))

    _race(s, first, second, held=held, release=release, holder="import", waiter="manual", waits=True)

    assert s.out == {"import": "ok", "manual": _CODE}, s.out
    assert _stored(s)[0] == Decimal("1200.00")


def test_manual_edit_first_then_import_waits_and_writes_the_total(s):
    held, release, pause = _pause()
    first = in_thread(s, _manual(s, "777.00"), pause=pause)
    second = in_thread(s, _import_final(s))

    _race(s, first, second, held=held, release=release, holder="manual", waiter="import", waits=True)

    assert s.out == {"manual": "ok", "import": "ok"}, s.out
    assert _stored(s)[0] == Decimal("1200.00")


def _stored_number(s) -> str:
    with s.sf() as db:
        return db.execute(
            sa.select(Contract.contract_number).where(Contract.id == s.contract_id)
        ).scalar_one()


def test_manual_edit_with_new_number_waits_for_uncommitted_import_without_deadlock(s):
    """Импорт вставил смету (держит `FOR KEY SHARE`) и стоит до `apply_estimate_amount`. Правка с
    суммой и НОВЫМ номером договора (колонка уникального индекса: UPDATE поднял бы замок до
    `FOR UPDATE`) берёт сильный замок сразу и ждёт импорт; с `FOR NO KEY UPDATE` вышел бы взаимный
    deadlock с `apply_estimate_amount` импорта."""
    old_number = _stored_number(s)
    held, release = _events()
    first = in_thread(s, _import_stopped_before_apply(s, held, release))
    second = in_thread(s, _manual(s, "999.00", contract_number="ДГ-ГОНКА-НОВЫЙ"))

    # Ожидание засчитывается на любом запросе к contracts: и `SELECT … FROM`, и `UPDATE` —
    # тест держит исход (без deadlock, 409, сумма сметы), а не форму запроса.
    _race(s, first, second, held=held, release=release, holder="import", waiter="manual", waits=True,
          markers=("from contracts", "update contracts"))

    assert s.out == {"import": "ok", "manual": _CODE}, s.out
    assert _stored(s)[0] == Decimal("1200.00")
    assert _stored_number(s) == old_number


def test_manual_edit_with_same_number_does_not_wait_for_uncommitted_import(s):
    """Форма шлёт тот же номер: он не меняется, замок прежний (`FOR NO KEY UPDATE`), правка не ждёт
    импорт, смета невидима — правка проходит; потом импорт пишет итог сметы (критерий 9)."""
    same_number = _stored_number(s)
    held, release = _events()
    first = in_thread(s, _import_stopped_before_apply(s, held, release))
    second = in_thread(s, _manual(s, "999.00", contract_number=f"  {same_number}  "))

    _race(s, first, second, held=held, release=release, holder="import", waiter="manual", waits=False)

    assert s.out == {"import": "ok", "manual": "ok"}, s.out
    assert _stored(s)[0] == Decimal("1200.00")
    assert _stored_number(s) == same_number


def test_manual_edit_with_number_renamed_in_window_before_the_lock_does_not_deadlock(s, monkeypatch):
    """Окно между ЛЮБЫМ чтением номера и замком: договор «А» переименован в «Б» и закоммичен, затем
    импорт вставил смету (`FOR KEY SHARE`). Правка шлёт номер «А» (форма читала его раньше): под слабым
    замком она видит «Б», пишет «А» — `UPDATE` ключа поднял бы замок до `FOR UPDATE` и взаимно ждал бы
    `apply_estimate_amount` импорта. Режим замка выбирается по номеру ПОД замком: слабый замок
    откатывается точкой сохранения, правка берёт `FOR UPDATE` и честно ждёт импорт."""
    old_number = _stored_number(s)
    renamed = "ДГ-ГОНКА-Б"
    held, release = _events()
    import_thread = threading.Thread(
        target=in_thread(s, _import_stopped_before_apply(s, held, release)), daemon=True)
    original = crud_contracts.lock_contract_for_amount
    first_call = threading.Event()

    def wrapped(db, contract_id, **kwargs):
        if not first_call.is_set():
            first_call.set()
            with s.sf() as other:                      # переименование в окне до замка
                other.execute(sa.update(Contract).where(Contract.id == contract_id)
                              .values(contract_number=renamed))
                other.commit()
            import_thread.start()                      # импорт вставляет смету уже после него
            assert held.wait(timeout=10), "импорт не дошёл до паузы"
        return original(db, contract_id, **kwargs)

    monkeypatch.setattr(crud_contracts, "lock_contract_for_amount", wrapped)
    manual_thread = threading.Thread(
        target=in_thread(s, _manual(s, "999.00", contract_number=old_number)), daemon=True)
    manual_thread.start()
    try:
        assert first_call.wait(timeout=10), "правка не дошла до замка"
        assert held.wait(timeout=10), "импорт не дошёл до паузы"
        assert _blocked_on_contracts(
            s, "manual", "import", markers=("from contracts", "update contracts")
        ), "правка не встала на импорт (pg_blocking_pids + запрос к contracts)"
        assert manual_thread.is_alive(), "правка прошла, пока импорт держит договор"
    finally:
        release.set()
        manual_thread.join(timeout=JOIN_TIMEOUT)
        if import_thread.ident is not None:
            import_thread.join(timeout=JOIN_TIMEOUT)
    assert not manual_thread.is_alive(), "правка не завершилась до JOIN_TIMEOUT"
    assert not import_thread.is_alive(), "импорт не завершился до JOIN_TIMEOUT"

    assert s.out == {"import": "ok", "manual": _CODE}, s.out
    assert _stored(s)[0] == Decimal("1200.00")
    assert _stored_number(s) == renamed


# ---------------------------------------------------------------------------
#  Критерий 10: правка НДС против ручной правки
# ---------------------------------------------------------------------------

def test_vat_edit_first_then_manual_edit_waits_and_is_refused(s_with_estimate):
    s = s_with_estimate
    held, release, pause = _pause()
    first = in_thread(s, _vat(s), pause=pause)
    second = in_thread(s, _manual(s, "999.00"))

    _race(s, first, second, held=held, release=release, holder="vat", waiter="manual", waits=True)

    assert s.out == {"vat": "ok", "manual": _CODE}, s.out
    assert _stored(s) == (Decimal("1220.00"), Decimal("22"))


def test_manual_edit_first_then_vat_edit_is_busy_at_once(s_with_estimate):
    s = s_with_estimate
    held, release, pause = _pause()
    first = in_thread(s, _manual(s, "999.00"), pause=pause)
    second = in_thread(s, _vat(s))

    _race(s, first, second, held=held, release=release, holder="manual", waiter="vat", waits=False)

    assert s.out == {"manual": _CODE, "vat": "contract_busy"}, s.out
    assert _stored(s) == (Decimal("1200.00"), None)   # ставки и сумма прежние


# ---------------------------------------------------------------------------
#  Критерий 10а: правка НДС против удаления договора
# ---------------------------------------------------------------------------

def test_delete_first_then_vat_edit_is_busy_at_once_and_delete_passes(s_with_estimate):
    s = s_with_estimate
    held, release, pause = _pause(lock=_FOR_UPDATE)
    first = in_thread(s, _delete(s), pause=pause)
    second = in_thread(s, _vat(s))

    _race(s, first, second, held=held, release=release, holder="delete", waiter="vat", waits=False)

    assert s.out == {"delete": "ok", "vat": "contract_busy"}, s.out
    assert _stored(s) == (None, None)   # договора и сметы нет


def test_vat_edit_first_then_delete_waits_and_passes(s_with_estimate):
    s = s_with_estimate
    held, release, pause = _pause()
    first = in_thread(s, _vat(s), pause=pause)
    second = in_thread(s, _delete(s))

    _race(s, first, second, held=held, release=release, holder="vat", waiter="delete", waits=True)

    assert s.out == {"vat": "ok", "delete": "ok"}, s.out
    assert _stored(s) == (None, None)


# ---------------------------------------------------------------------------
#  Критерий 11: чужая вставка сметы не ставит ручную правку ждать
# ---------------------------------------------------------------------------

def test_uncommitted_estimate_insert_does_not_block_the_manual_edit(s):
    """Поток А вставил смету договору и не коммитит: он держит `FOR KEY SHARE` на строке договора
    (внешний ключ). Ручная правка под `lock_timeout = 2s` берёт `FOR NO KEY UPDATE`, совместимый
    с ним, и завершается без ожидания; с `FOR UPDATE` упёрлась бы в таймаут."""
    held, release = _events()

    def inserter(session):
        s.pids["insert"] = _pid(session)
        try:
            contract = session.get(Contract, s.contract_id)
            with _factories_on(s, session):
                estimate_with_totals(
                    session, s.f, contract, totals=[Decimal("1200.00")], vat_rates=[Decimal("20")])
            held.set()
            release.wait(timeout=JOIN_TIMEOUT)
            session.commit()
            s.out["insert"] = "ok"
        except BaseException:
            session.rollback()
            raise

    first = in_thread(s, inserter)
    second = in_thread(s, _manual(s, "321.00"), lock_timeout="2s")
    t_first = threading.Thread(target=first, daemon=True)
    t_second = threading.Thread(target=second, daemon=True)
    t_first.start()
    try:
        assert held.wait(timeout=10), "вставка сметы не дошла до паузы"
        t_second.start()
        t_second.join(timeout=10)
        assert not t_second.is_alive(), "правка договора ждала вставку сметы"
        assert s.out.get("manual") == "ok", s.out
    finally:
        release.set()
        t_first.join(timeout=JOIN_TIMEOUT)
        if t_second.ident is not None:
            t_second.join(timeout=JOIN_TIMEOUT)
    assert not t_first.is_alive() and not t_second.is_alive()
    assert s.out == {"manual": "ok", "insert": "ok"}, s.out
    assert _stored(s)[0] == Decimal("321.00")
