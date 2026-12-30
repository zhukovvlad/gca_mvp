"""Очередь запросов модели по частям ведомостей: захват, вызов и потоки (спека проверки
ведомости §4.4).

Очередь своя: `claim_paused` не читается и не меняется, задания `semantic_jobs` и запросы
разделов не трогаются. Общие с каталогом и главным объёмом — деньги (`spent_last_24h`),
замок строки `semantic_worker_state`, которым захваты идут по одному, и пауза по деньгам
провайдера: она соблюдается, а ставит и снимает её только каталог.

Текст собирается вне замка (`sheet_view.cached_outgoing`): под замком считается только
отпечаток входов, и годится лишь сборка с тем же отпечатком. Клиенту уходит тело из этой
сборки, а не сохранённое в запросе.

Ручной прогон (`relay_ids`) идёт тем же путём, но только по названным запросам: ответ даёт
не провайдер, поэтому пауза по деньгам, отсрочка повтора и суточный бюджет не проверяются, а
резерв попытки — ноль. Что уйдёт, показывает `pending_bodies`.

Без названий заказчика (`customer_masked`) не захватывается ничего, и ручным прогоном тоже.

`PartsMapRefresher` живёт отдельно от платных потоков и моделью не пользуется.

ЗАВИСИТ ОТ ОДНОГО ПРОЦЕССА uvicorn (AGENTS.md §3): второй вернул бы в очередь запросы,
которые первый в этот момент выполняет.
"""
from __future__ import annotations

import copy
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import Settings
from crud import sheet_words
from models import SheetCheck, SheetModelAttempt, SheetModelRequest
from services import sheet_view
from services.section_volume_request import AnswerShapeError
from services.section_volume_runner import (
    _ERROR_TEXT_LIMIT,
    REFUSAL_DELAY,
    _fill,
    _storable,
)
from services.semantic_client import (
    ModelClient,
    ModelResponse,
    PermanentModelError,
    ProviderBudgetError,
    TransientModelError,
)
from services.semantic_cost import spent_last_24h
from services.semantic_worker import BUDGET_PAUSE_FLOOR, _lock_worker_state, _retry_delay
from services.sheet_answer import parse_answer
from services.sheet_outgoing import customer_masked, sendable_part
from services.sheet_request import minimum_reserve
from utils import utcnow_aware

logger = logging.getLogger(__name__)

#: Пауза потока, когда захватывать нечего или проход упал, секунды. Тесты подменяют.
IDLE_INTERVAL_S = 5.0
#: Как часто проверяется, не устарели ли сборки, секунды: на столько список и отстаёт.
REFRESH_INTERVAL_S = 30.0
#: Сколько раз захват пересобирает текст, пока входы меняются под ним.
_BUILD_ROUNDS = 3


@dataclass(frozen=True)
class PendingBody:
    check_id: int
    request_hash: str
    body: dict
    rows: int  # число строк части: по нему проверяется ответ


@dataclass(frozen=True)
class SheetClaim:
    request_id: int
    attempt_id: int
    body: dict


class SheetRecordLost(RuntimeError):
    """Не записались ни ответ, ни неудача: запрос остался `running`."""

    def __init__(self, claim: SheetClaim) -> None:
        super().__init__(f"запрос {claim.request_id}: итог вызова не записан")
        self.claim = claim


class CustomerNamesMissing(RuntimeError):
    """`SHEET_CHECK_CUSTOMER_NAMES` пуст: имя заказчика ушло бы в тексте."""


# ---------------------------------------------------------------------------
#  Захват
# ---------------------------------------------------------------------------


def _waiting(now: datetime, relay_ids: frozenset[int] | None, skipped: set[int]):
    """Ждущие запросы в порядке захвата, кроме `skipped`. Ручному прогону отсрочка не помеха: её ставят
    отказ и ошибка провайдера."""
    due = (
        SheetModelRequest.next_attempt_at <= now
        if relay_ids is None
        else SheetModelRequest.id.in_(sorted(relay_ids))
    )
    return (
        sa.select(SheetModelRequest)
        .where(
            SheetModelRequest.status == "pending",
            due,
            SheetModelRequest.id.not_in(sorted(skipped)),
        )
        .order_by(SheetModelRequest.next_attempt_at, SheetModelRequest.id)
    )


def _prebuild(
    db: Session,
    *,
    settings: Settings,
    now: datetime,
    relay_ids: frozenset[int] | None,
    skipped: set[int],
) -> None:
    """Текст первой ждущей ведомости — заранее, без замков."""
    request = db.execute(_waiting(now, relay_ids, skipped).limit(1)).scalar_one_or_none()
    if request is not None:
        check = db.get(SheetCheck, request.check_id, populate_existing=True)
        if check is not None:
            sheet_view.cached_outgoing(db, check, settings=settings)
    db.commit()


def _claim_locked(
    db: Session,
    *,
    settings: Settings,
    now: datetime,
    relay_ids: frozenset[int] | None,
    skipped: set[int],
) -> tuple[SheetClaim | None, bool]:
    """Захват одной транзакцией: замок → пауза → запрос (`SKIP LOCKED`) → сверка текста →
    бюджет → `running` и попытка с резервом. Второе значение — «нет готовой сборки».

    Часть, на резерв которой остатка не хватает, уходит в `skipped`, и очередь доходит до
    следующей: одна дорогая часть не держит остальные."""
    state = _lock_worker_state(db)
    paid = relay_ids is None
    if paid and state.budget_paused_until is not None and now < state.budget_paused_until:
        db.commit()
        return None, False
    left = settings.SEMANTIC_DAILY_BUDGET_USD - spent_last_24h(db, now=now) if paid else None
    while True:
        request = db.execute(
            _waiting(now, relay_ids, skipped)
            .limit(1)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if request is None:
            db.commit()
            return None, False
        check = db.get(SheetCheck, request.check_id, populate_existing=True)
        outgoing = sheet_view.peek_outgoing(db, check, settings=settings)
        if outgoing is None:
            db.commit()  # отмеченные `outdated` остаются
            return None, True

        part = sendable_part(outgoing, request.request_hash)
        if part is None:
            request.status = "outdated"
            db.flush()
            continue
        reserve = part.reserve_usd if paid else Decimal(0)
        if left is not None and reserve > left:
            if minimum_reserve(settings) > left:  # не хватит ни одной
                db.commit()
                return None, False
            skipped.add(request.id)
            continue

        body = copy.deepcopy(part.body)
        request.status = "running"
        request.attempts = request.attempts + 1
        request.body = body
        attempt = SheetModelAttempt(
            request_id=request.id, started_at=now, reserve_usd=reserve
        )
        db.add(attempt)
        db.flush()
        claim = SheetClaim(request_id=request.id, attempt_id=attempt.id, body=body)
        db.commit()
        return claim, False


def claim_sheet_request(
    db: Session,
    *,
    settings: Settings,
    now: datetime,
    should_stop: Callable[[], bool] = lambda: False,
    relay_ids: frozenset[int] | None = None,
) -> SheetClaim | None:
    """Захват одного запроса; коммитит сама. `None` — пауза по деньгам, нет готовых
    запросов, не хватает бюджета, не заданы названия заказчика или поток останавливается."""
    if not customer_masked(settings):
        return None
    skipped: set[int] = set()
    rounds = 0
    while rounds < _BUILD_ROUNDS:
        before = len(skipped)
        _prebuild(db, settings=settings, now=now, relay_ids=relay_ids, skipped=skipped)
        if should_stop():
            return None
        claim, unbuilt = _claim_locked(
            db, settings=settings, now=now, relay_ids=relay_ids, skipped=skipped
        )
        if not unbuilt:
            return claim
        rounds = 0 if len(skipped) > before else rounds + 1
    return None


def pending_bodies(db: Session, *, settings: Settings, now: datetime) -> tuple[PendingBody, ...]:
    """Ждущие части, которые ручной прогон взял бы прямо сейчас, в порядке захвата: тело —
    из нынешней сборки. Только чтение. `now` на отбор не влияет: отсрочку ручной прогон не
    соблюдает.

    Raises:
        CustomerNamesMissing: показывать текст нельзя.
    """
    if not customer_masked(settings):
        raise CustomerNamesMissing("не заданы названия заказчика: SHEET_CHECK_CUSTOMER_NAMES")
    found = []
    requests = db.scalars(
        sa.select(SheetModelRequest)
        .where(SheetModelRequest.status == "pending")
        .order_by(SheetModelRequest.next_attempt_at, SheetModelRequest.id)
    ).all()
    for request in requests:
        check = db.get(SheetCheck, request.check_id, populate_existing=True)
        if check is None:  # ведомость удалили после выборки
            continue
        outgoing = sheet_view.cached_outgoing(db, check, settings=settings)
        part = sendable_part(outgoing, request.request_hash)
        if part is not None:
            found.append(
                PendingBody(
                    request.check_id,
                    request.request_hash,
                    copy.deepcopy(part.body),
                    len(part.lines),
                )
            )
    return tuple(found)


# ---------------------------------------------------------------------------
#  Итог вызова
# ---------------------------------------------------------------------------


def _locked(
    db: Session, claim: SheetClaim
) -> tuple[SheetModelRequest | None, SheetModelAttempt] | None:
    """Запрос под замком и его попытка; запроса нет — ведомость удалили. `None` — попытку
    уже закрыли, писать нечего."""
    request = db.execute(
        sa.select(SheetModelRequest)
        .where(SheetModelRequest.id == claim.request_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    attempt = db.get(SheetModelAttempt, claim.attempt_id, populate_existing=True)
    if attempt is None or attempt.finished_at is not None:
        return None
    return request, attempt


def _record_answer(
    session_factory: Callable[[], Session],
    claim: SheetClaim,
    response: ModelResponse,
    answer: dict,
    *,
    now: datetime,
) -> None:
    with session_factory() as db:
        found = _locked(db, claim)
        if found is None:
            return
        request, attempt = found
        _fill(attempt, response)
        attempt.finished_at = now
        if request is not None and request.status == "running":
            attempt.outcome = "ok"
            request.status = "done"
            request.answer = answer
            request.answered_at = now
        else:
            attempt.outcome = "lost_claim"
        db.commit()


def _record_failure(
    session_factory: Callable[[], Session],
    claim: SheetClaim,
    error: Exception,
    *,
    settings: Settings,
    now: datetime,
    response: ModelResponse | None = None,
) -> None:
    """Неудача попытки. Неверная форма и временная ошибка — повтор до
    `SEMANTIC_MAX_ATTEMPTS`, постоянная — `failed` сразу. Отказ по деньгам попыткой не
    считается и откладывает ждущие запросы ведомостей — и только их."""
    refused = isinstance(error, ProviderBudgetError)
    with session_factory() as db:
        if refused:
            # Свой и ждущие — одним запросом по `id`: в этом порядке запросы берут и
            # повтор, подтверждение, удаление и `outdate_requests`.
            locked = db.scalars(
                sa.select(SheetModelRequest.id)
                .where(
                    sa.or_(
                        SheetModelRequest.id == claim.request_id,
                        SheetModelRequest.status == "pending",
                    )
                )
                .order_by(SheetModelRequest.id)
                .with_for_update()
            ).all()
        found = _locked(db, claim)
        if found is None:
            return
        request, attempt = found
        if response is not None:
            _fill(attempt, response)
        attempt.finished_at = now
        attempt.error_text = _storable(str(error))[:_ERROR_TEXT_LIMIT]
        if refused:
            attempt.cost_usd = Decimal(0)
        until = None
        if refused:
            until = (
                max(error.resets_at, now + BUDGET_PAUSE_FLOOR)
                if error.resets_at is not None
                else now + REFUSAL_DELAY
            )
        if refused:
            # И у удалённой ведомости: по исходу экран узнаёт об отказе провайдера.
            attempt.outcome = "budget_refused"
        if request is None or request.status != "running":
            if not refused:
                attempt.outcome = "lost_claim"
        elif refused:
            request.status = "pending"
            request.attempts = max(request.attempts - 1, 0)
            # Той же записью: вторая правка строки взяла бы замок на ведомость.
            request.next_attempt_at = max(request.next_attempt_at, until)
        else:
            if isinstance(error, PermanentModelError):
                attempt.outcome = "permanent_error"
            elif isinstance(error, AnswerShapeError):
                attempt.outcome = "bad_answer"
            else:
                attempt.outcome = "transient_error"
            if (
                attempt.outcome != "permanent_error"
                and request.attempts < settings.SEMANTIC_MAX_ATTEMPTS
            ):
                request.status = "pending"
                request.next_attempt_at = now + _retry_delay(request.attempts, lambda: 0.0)
            else:
                request.status = "failed"
        if refused:
            db.flush()
            others = [request_id for request_id in locked if request_id != claim.request_id]
            db.execute(
                sa.update(SheetModelRequest)
                .where(SheetModelRequest.id.in_(others))
                .values(
                    next_attempt_at=sa.func.greatest(SheetModelRequest.next_attempt_at, until)
                )
            )
        db.commit()


def _row_count(body: dict) -> int:
    """Число строк части в теле запроса: заголовок отделён пустой строкой."""
    return len(body["messages"][1]["content"].split("\n\n")[-1].split("\n"))


def process_sheet_request(
    session_factory: Callable[[], Session],
    client: ModelClient,
    *,
    settings: Settings,
    now: datetime,
    clock: Callable[[], datetime] | None = None,
    should_stop: Callable[[], bool] = lambda: False,
    relay_ids: frozenset[int] | None = None,
) -> bool:
    """Один запрос от захвата до записи итога; `False` — захватывать было нечего. Модель
    вызывается без открытой транзакции. `clock` — время окончания вызова; без него — `now`.

    Raises:
        SheetRecordLost: не удалась и запись неудачи.
    """
    with session_factory() as db:
        claim = claim_sheet_request(
            db,
            settings=settings,
            now=now,
            should_stop=should_stop,
            relay_ids=relay_ids,
        )
    if claim is None:
        return False
    response = None
    try:
        response = client.complete(claim.body, timeout_s=settings.SEMANTIC_CALL_TIMEOUT_S)
        findings = parse_answer(response.content, row_count=_row_count(claim.body))
        _record_answer(
            session_factory,
            claim,
            response,
            {"findings": list(findings)},
            now=clock() if clock else now,
        )
    except Exception as exc:  # noqa: BLE001 — запрос не должен остаться `running`
        if not isinstance(exc, AnswerShapeError | TransientModelError | PermanentModelError):
            logger.exception("Запрос ведомости %s: сбой попытки", claim.request_id)
        try:
            _record_failure(
                session_factory,
                claim,
                exc,
                settings=settings,
                now=clock() if clock else now,
                response=response,
            )
        except Exception as failure:
            raise SheetRecordLost(claim) from failure
    return True


def _return_lost(
    session_factory: Callable[[], Session],
    claim: SheetClaim,
    *,
    settings: Settings,
    now: datetime,
) -> None:
    """Возвращает в очередь свой запрос с незакрытой попыткой. Попытка засчитана и
    остаётся в расходе резервом: исчерпанный запрос уходит в `failed`."""
    with session_factory() as db:
        found = _locked(db, claim)
        if found is None:
            return
        request, attempt = found
        attempt.finished_at = now
        attempt.outcome = "interrupted"
        if request is not None and request.status == "running":
            if request.attempts < settings.SEMANTIC_MAX_ATTEMPTS:
                request.status = "pending"
                request.next_attempt_at = now + _retry_delay(request.attempts, lambda: 0.0)
            else:
                request.status = "failed"
        db.commit()


def recover_sheet_requests(db: Session, *, now: datetime) -> int:
    """`running` прошлого процесса → `pending`; незакрытые попытки, и удалённых ведомостей
    тоже, закрываются `interrupted` и остаются в расходе резервом. Не коммитит."""
    interrupted = db.scalars(
        sa.update(SheetModelRequest)
        .where(SheetModelRequest.status == "running")
        .values(status="pending")
        .returning(SheetModelRequest.id)
    ).all()
    db.execute(
        sa.update(SheetModelAttempt)
        .where(SheetModelAttempt.finished_at.is_(None))
        .values(finished_at=now, outcome="interrupted")
    )
    if interrupted:
        logger.warning("Восстановление очереди ведомостей: возвращено %d", len(interrupted))
    return len(interrupted)


def stale_parts_maps(db: Session) -> list[int]:
    """Проверки с ответами, чья сборка устарела по общим входам."""
    answered = sa.exists().where(
        SheetModelRequest.check_id == SheetCheck.id, SheetModelRequest.status == "done"
    )
    if not db.scalar(sa.select(sa.exists().where(SheetModelRequest.status == "done"))):
        return []  # отпечаток читает весь словарь приватности
    shared = sheet_view.shared_key(db)
    return list(
        db.scalars(
            sa.select(SheetCheck.id)
            .where(
                answered, SheetCheck.parts_map["shared"].astext.is_distinct_from(shared)
            )
            .order_by(SheetCheck.id)
        )
    )


def refresh_parts_map(db: Session, check_id: int, *, settings: Settings) -> None:
    check = db.get(SheetCheck, check_id, populate_existing=True)
    if check is None:  # удалили после выборки
        return
    sheet_view.parts_of(db, check, settings=settings)
    sheet_view.save_parts_maps(db)


# ---------------------------------------------------------------------------
#  Потоки
# ---------------------------------------------------------------------------


class SheetCheckRunner:
    """`SHEET_CHECK_CONCURRENCY` одинаковых потоков-демонов: каждый захватывает и исполняет
    сам. Одноразовый, как `SemanticRunner`."""

    def __init__(
        self,
        session_factory: Callable[[], Session],
        client: ModelClient,
        *,
        settings: Settings,
        clock: Callable[[], datetime] = utcnow_aware,
    ) -> None:
        self._session_factory = session_factory
        self._client = client
        self._settings = settings
        self._clock = clock
        self._stop_event = threading.Event()
        self._threads: list[threading.Thread] = []

    def start(self) -> None:
        if self._threads:
            raise RuntimeError(
                "SheetCheckRunner уже запускался: повторный start() не поддерживается"
            )
        self._threads = [
            threading.Thread(
                target=self._loop,
                name=f"sheet-check-{number}",
                daemon=True,
            )
            for number in range(self._settings.SHEET_CHECK_CONCURRENCY)
        ]
        for thread in self._threads:
            thread.start()

    def stop(self, *, timeout_s: float) -> None:
        """Новых захватов больше нет; текущие вызовы ждём не дольше `timeout_s` на всех."""
        self._stop_event.set()
        deadline = time.monotonic() + timeout_s
        for thread in self._threads:
            thread.join(max(deadline - time.monotonic(), 0))
        if any(thread.is_alive() for thread in self._threads):
            logger.warning("SheetCheckRunner: потоки не завершились за %s с", timeout_s)

    def _step(self, lost: list[SheetClaim]) -> bool:
        """Сначала возврат своих незаписанных захватов, затем один запрос."""
        while lost:
            _return_lost(
                self._session_factory, lost[0], settings=self._settings, now=self._clock()
            )
            lost.pop(0)
        try:
            return process_sheet_request(
                self._session_factory,
                self._client,
                settings=self._settings,
                now=self._clock(),
                clock=self._clock,
                should_stop=self._stop_event.is_set,
            )
        except SheetRecordLost as failure:
            lost.append(failure.claim)
            raise

    def _loop(self) -> None:
        lost: list[SheetClaim] = []
        while not self._stop_event.is_set():
            try:
                worked = self._step(lost)
            except Exception:  # noqa: BLE001 — упавший проход не должен убить поток
                logger.exception("Очередь ведомостей: сбой цикла")
                worked = False
            if worked:
                continue
            self._stop_event.wait(IDLE_INTERVAL_S)


class PartsMapRefresher:
    """Поток-демон, который держит свежим то, что иначе ждал бы человек: сборки ведомостей с
    ответами после смены общих входов — по ним считает список — и набор известных слов окна
    отправки. Работает и при выключенной платной очереди."""

    def __init__(
        self,
        session_factory: Callable[[], Session],
        *,
        settings: Settings,
        clock: Callable[[], datetime] = utcnow_aware,
    ) -> None:
        self._session_factory = session_factory
        self._settings = settings
        self._clock = clock
        self._stop_event = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="sheet-parts-map", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self, *, timeout_s: float) -> None:
        self._stop_event.set()
        self._thread.join(timeout_s)

    def _guarded(self, work: Callable[[Session], object]) -> object:
        """Упавшая работа не должна ни убить поток, ни задержать остальные."""
        try:
            with self._session_factory() as db:
                return work(db)
        except Exception:  # noqa: BLE001
            logger.exception("Ведомости: фоновое обновление не удалось")
            return None

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            self._guarded(lambda db: sheet_words.warm(db, now=self._clock()))
            for check_id in self._guarded(stale_parts_maps) or ():
                if self._stop_event.is_set():
                    return
                self._guarded(
                    lambda db, check_id=check_id: refresh_parts_map(
                        db, check_id, settings=self._settings
                    )
                )
            self._stop_event.wait(REFRESH_INTERVAL_S)
