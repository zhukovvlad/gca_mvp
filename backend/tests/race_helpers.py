"""Общие помощники тестов гонок замков: пауза потока после оператора с замком и обёртка
потока со своей сессией. Перенесены из `test_object_class_race.py` без изменения тел."""
from __future__ import annotations

import threading

import sqlalchemy as sa

#: Потолок ожидания потока и паузы, секунды (как у соседних гонок).
JOIN_TIMEOUT = 20.0


def pause_after(session, *, table: str, lock: str | None, held: threading.Event, release: threading.Event):
    """Пауза потока сразу после ПЕРВОГО оператора по `table` с подстрокой `lock` (`FOR UPDATE`,
    `FOR KEY SHARE`; `None` — любой). Барьер — после того, как оператор исполнен и замок взят."""
    @sa.event.listens_for(session.connection(), "after_cursor_execute")
    def _pause(conn, cursor, statement, parameters, context, executemany):
        text = statement.upper()
        if f"FROM {table.upper()}" in text and (lock is None or lock in text) and not held.is_set():
            held.set()
            release.wait(timeout=JOIN_TIMEOUT)


def in_thread(s, fn, *, pause: tuple | None = None, lock_timeout: str | None = None):
    """Обёртка потока: своя сессия, необязательная пауза и `SET LOCAL lock_timeout`."""
    def run():
        session = s.sf()
        try:
            if pause is not None:
                table, lock, held, release = pause
                pause_after(session, table=table, lock=lock, held=held, release=release)
            if lock_timeout is not None:
                session.execute(sa.text(f"SET LOCAL lock_timeout = '{lock_timeout}'"))
            fn(session)
        finally:
            session.close()
    return run
