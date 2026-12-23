"""Кэш пула «Цен работ» и метка версии (спека `2026-12-20-work-prices-design.md` §3.2).

ЗАВИСИТ ОТ ОДНОГО ПРОЦЕССА uvicorn (AGENTS.md §3): пул живёт в памяти процесса, и сброс,
сделанный в одном процессе, второй не увидит.

Правила (все под одним `threading.Condition`):

1. `invalidate()` увеличивает `generation` и забывает текущий пул.
2. Запрос запоминает `arrival = generation` и принимает только пул, чья сборка НАЧАЛАСЬ при
   `generation >= arrival`: пришедший после записи не получит снимок, начатый до неё.
3. Сборка одна за раз. Запрос, нашедший идущую сборку с началом `>= arrival`, ждёт её; если
   идущая началась раньше его прихода — ждёт её конца и затем сам начинает следующую (или
   присоединяется к ней).
4. Готовый пул становится текущим, только если `generation` за сборку не менялось; иначе он
   отдаётся ждавшим его запросам (честный снимок со своей меткой), но текущим не становится.
5. Метка — `f"{boot_id}:{seq}"`; `seq` растёт на каждую начатую сборку (метка берётся под замком
   до открытия снимка), поэтому две сборки не получают одну метку: одна метка — один объект
   пула — одни данные. Упавшая сборка оставляет в нумерации пропуск, пула с этой меткой нет.
6. Упавшая сборка будит ждавших и поднимает ошибку в запросе, который её вёл; ждавшие
   повторяют (начинают свою). Флаг «идёт сборка» снимается в `finally`.
7. `WORK_PRICES_POOL_ENABLED=False` — каждый `get_pool` собирает свежий пул, ничего не запоминая; метка
   честная и разная: `f"{boot_id}:uncached:{seq}"` (`seq` растёт на каждую сборку), чтобы снимки до и
   после записи не выглядели согласованными. Согласования частей ответа режим не обещает: от
   бесконечного перезапроса защищает предел пересогласований на фронте.

Сборщик — параметр конструктора: тесты подставляют свой, чтобы остановить сборку посередине.
"""

from __future__ import annotations

import logging
import secrets
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy.orm import Session

from config import settings

if TYPE_CHECKING:
    from services.work_prices import WorkPricesPool

logger = logging.getLogger(__name__)

#: Случайная строка процесса: метки разных запусков не совпадают.
BOOT_ID = secrets.token_hex(4)

Builder = Callable[[Callable[[], Session], str], "WorkPricesPool"]


def _default_builder(session_factory: Callable[[], Session], version: str) -> WorkPricesPool:
    # Ленивый импорт: загрузчик тянет почти все модули crud, а этот модуль подключает
    # `stage_cache` (слушатель записей) — цикла при импорте быть не должно.
    from crud.work_prices_load import build_work_prices_pool

    return build_work_prices_pool(session_factory, version=version)


@dataclass
class _Build:
    """Одна сборка: при каком поколении началась и чем кончилась."""

    started_generation: int
    version: str
    done: bool = False
    pool: WorkPricesPool | None = None


class WorkPricesPoolCache:
    def __init__(self, builder: Builder | None = None, *, boot_id: str = BOOT_ID) -> None:
        self.boot_id = boot_id
        self._builder = builder or _default_builder
        self._cond = threading.Condition()
        self._generation = 0
        self._seq = 0
        self._current: WorkPricesPool | None = None
        self._running: _Build | None = None

    def generation(self) -> int:
        with self._cond:
            return self._generation

    def invalidate(self) -> None:
        with self._cond:
            self._generation += 1
            self._current = None

    def _next_seq(self) -> int:
        # вызывается под замком
        self._seq += 1
        return self._seq

    def _next_version(self) -> str:
        return f"{self.boot_id}:{self._next_seq()}"

    def get_pool(self, session_factory: Callable[[], Session]) -> WorkPricesPool:
        if not settings.WORK_PRICES_POOL_ENABLED:
            with self._cond:
                version = f"{self.boot_id}:uncached:{self._next_seq()}"
            return self._builder(session_factory, version)
        with self._cond:
            arrival = self._generation
            while True:
                if self._current is not None:
                    return self._current
                running = self._running
                if running is None:
                    mine = _Build(self._generation, self._next_version())
                    self._running = mine
                    break
                while not running.done:
                    self._cond.wait()
                if running.pool is not None and running.started_generation >= arrival:
                    return running.pool
                # идущая сборка началась до прихода запроса или упала: ещё круг
        try:
            pool = self._builder(session_factory, mine.version)
        except BaseException:
            with self._cond:
                mine.done = True
                self._running = None
                self._cond.notify_all()
            raise
        with self._cond:
            mine.pool = pool
            mine.done = True
            self._running = None
            if self._generation == mine.started_generation:
                self._current = pool
            self._cond.notify_all()
        return pool

    def warm_in_background(self, session_factory: Callable[[], Session]) -> threading.Thread:
        """Прогрев при старте: сборка в фоновом потоке; запрос, пришедший раньше, ждёт её на том же замке."""

        def run() -> None:
            try:
                self.get_pool(session_factory)
            except Exception:
                logger.exception("Прогрев пула «Цен работ» не удался; первый запрос соберёт пул сам")

        thread = threading.Thread(target=run, name="work-prices-warmup", daemon=True)
        thread.start()
        return thread


work_prices_pool_cache = WorkPricesPoolCache()
