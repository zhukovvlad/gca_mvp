"""Очередь запросов главного объёма: постановка, захват, вызов модели и поток.

Очередь своя и ручная остановка захвата каталога её не касается: `claim_paused` не
читается и не меняется, задания `semantic_jobs` не трогаются. Общие с каталогом —
деньги (`spent_last_24h`), замок строки `semantic_worker_state`, которым захваты
идут по одному, и пауза по деньгам провайдера: она соблюдается, а снимает и
ставит её только каталог.

ЗАВИСИТ ОТ ОДНОГО ПРОЦЕССА uvicorn (AGENTS.md §3): второй вернул бы в очередь
запросы, которые первый в этот момент выполняет.
"""
from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from config import Settings
from crud.analytics import latest_estimates
from crud.section_load import load_section_rows
from models import (
    Contract,
    Estimate,
    Offer,
    SectionKind,
    SectionVolumeAttempt,
    SectionVolumeRequest,
    SemanticJobKind,
    Tender,
)
from services.section_kinds import KindSpec, load_kinds
from services.section_volume_request import (
    AnswerShapeError,
    SectionRequest,
    build_request,
    check_stored_answer,
    scanned_text,
)
from services.semantic_client import (
    ModelClient,
    ModelResponse,
    PermanentModelError,
    ProviderBudgetError,
    TransientModelError,
)
from services.semantic_cost import spent_last_24h, tariffs_from
from services.semantic_privacy import build_privacy_dictionary, scan_texts
from services.semantic_worker import (
    BUDGET_PAUSE_FLOOR,
    _lock_worker_state,
    _retry_delay,
    serialize_privacy_matches,
)
from services.stage_cache import stage_scene_cache
from utils import utcnow_aware

logger = logging.getLogger(__name__)

#: Пауза потока, когда захватывать нечего или проход упал, и период постановки,
#: секунды. Модульные константы: тесты подменяют их, чтобы не ждать.
IDLE_INTERVAL_S = 5.0
ENQUEUE_INTERVAL_S = 60.0

#: Отсрочка ждущих запросов после отказа провайдера по деньгам без срока сброса.
REFUSAL_DELAY = timedelta(hours=1)

_PER_MILLION = Decimal(1_000_000)
_ERROR_TEXT_LIMIT = 2000


@dataclass(frozen=True)
class SectionClaim:
    request_id: int
    attempt_id: int
    body: dict


class SectionRecordLost(RuntimeError):
    """Не записались ни ответ, ни неудача: запрос остался `running`."""

    def __init__(self, claim: SectionClaim) -> None:
        super().__init__(f"запрос {claim.request_id}: итог вызова не записан")
        self.claim = claim


def _storable(text: str) -> str:
    """Текст, который примет Postgres: без одиночных суррогатов и нулевого символа."""
    return text.encode("utf-8", "replace").decode("utf-8").replace("\x00", "\ufffd")


def _content(body: dict) -> str:
    return body["messages"][0]["content"]


def _reserve_of_body(body: dict, settings: Settings) -> Decimal:
    """Резерв до вызова: всё тело по тарифу входа (байтами UTF-8) и предел ответа по
    тарифу выхода. Кэшируемого префикса у запроса нет."""
    tariffs = tariffs_from(settings, SemanticJobKind.context_values)
    return (
        Decimal(len(_content(body).encode("utf-8"))) * tariffs.input_per_m
        + Decimal(body["max_tokens"]) * tariffs.output_per_m
    ) / _PER_MILLION


def request_reserve(request: SectionRequest, settings: Settings) -> Decimal:
    return _reserve_of_body(request.body, settings)


# ---------------------------------------------------------------------------
#  Постановка
# ---------------------------------------------------------------------------

def _estimate_ids(db: Session, work_type_id: int) -> list[int]:
    """Последние сметы договоров и все КП тендеров вида работ."""
    latest = latest_estimates()
    contracts = db.execute(
        sa.select(latest.c.estimate_id)
        .join(Contract, Contract.id == latest.c.contract_id)
        .where(Contract.work_type_id == work_type_id)
    ).scalars()
    offers = db.execute(
        sa.select(Estimate.id)
        .join(Offer, Offer.id == Estimate.offer_id)
        .join(Tender, Tender.id == Offer.tender_id)
        .where(Tender.work_type_id == work_type_id)
    ).scalars()
    return sorted({*contracts, *offers})


def _collect_requests(
    db: Session, *, settings: Settings, replaced: KindSpec | None = None
) -> dict[str, SectionRequest]:
    """Отпечаток → запрос по нынешним строкам всех пар «смета × статья». `replaced` — вид,
    который берётся вместо сохранённого (предпросмотр правки)."""
    found: dict[str, SectionRequest] = {}
    work_types = db.execute(
        sa.select(SectionKind.work_type_id).distinct().order_by(SectionKind.work_type_id)
    ).scalars().all()
    for work_type_id in work_types:
        kinds = [
            replaced if replaced is not None and kind.id == replaced.id else kind
            for kind in load_kinds(db, work_type_id)
        ]
        # объём вида `rows` — сумма строк: модель о нём не спрашивают
        summed = {kind.work_category_id for kind in kinds if kind.volume_method == "rows"}
        if all(kind.work_category_id in summed for kind in kinds):
            continue
        # строки грузятся по всем видам: владелец вложенной статьи тот же, что в сцене
        rows_of = load_section_rows(db, _estimate_ids(db, work_type_id), kinds)
        for rows in rows_of.values():
            by_category: dict[int, list] = {}
            for row in rows:
                by_category.setdefault(row.work_category_id, []).append(row)
            for category_id, category_rows in by_category.items():
                if category_id in summed:
                    continue
                request = build_request(
                    category_rows,
                    [kind for kind in kinds if kind.work_category_id == category_id],
                    settings=settings,
                )
                found.setdefault(request.request_hash, request)
    return found


def missing_requests(
    db: Session, *, settings: Settings, replaced: KindSpec | None = None
) -> list[SectionRequest]:
    """Запросы, которых в очереди ещё нет; только чтение."""
    found = _collect_requests(db, settings=settings, replaced=replaced)
    known = set(
        db.execute(
            sa.select(SectionVolumeRequest.request_hash).where(
                SectionVolumeRequest.request_hash.in_(list(found))
            )
        ).scalars()
    )
    return [request for key, request in found.items() if key not in known]


def enqueue_missing(db: Session, *, settings: Settings) -> int:
    """Ставит недостающие запросы и коммитит сама; возвращает число вставленных.

    Проход без новых запросов ничего не пишет: коммит записи сбросил бы кэш сцен, а
    поток по его поколению решает, нужен ли следующий проход.
    """
    missing = missing_requests(db, settings=settings)
    inserted = 0
    if missing:
        inserted = len(
            db.execute(
                insert(SectionVolumeRequest)
                .values(
                    [
                        {
                            "request_hash": request.request_hash,
                            "work_category_id": request.work_category_id,
                            "body": request.body,
                        }
                        for request in missing
                    ]
                )
                .on_conflict_do_nothing(index_elements=["request_hash"])
                .returning(SectionVolumeRequest.id)
            ).all()
        )
    if inserted:
        db.commit()
    else:
        db.rollback()
    return inserted


# ---------------------------------------------------------------------------
#  Захват
# ---------------------------------------------------------------------------

def claim_section_request(
    db: Session, *, settings: Settings, now: datetime
) -> SectionClaim | None:
    """Захват одного запроса одной транзакцией: замок строки состояния → запрос
    (`SKIP LOCKED`) → словарь → бюджет → `running` и попытка с резервом; коммитит сама.
    `None` — пауза по деньгам, нет готовых запросов или не хватает бюджета.
    """
    state = _lock_worker_state(db)
    if state.budget_paused_until is not None and now < state.budget_paused_until:
        db.commit()
        return None
    dictionary = None
    while True:
        request = db.execute(
            sa.select(SectionVolumeRequest)
            .where(
                SectionVolumeRequest.status == "pending",
                SectionVolumeRequest.next_attempt_at <= now,
            )
            .order_by(SectionVolumeRequest.next_attempt_at, SectionVolumeRequest.id)
            .limit(1)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if request is None:
            db.commit()
            return None

        if dictionary is None:
            dictionary = build_privacy_dictionary(db)
        matches = serialize_privacy_matches(
            scan_texts(dictionary, (scanned_text(request.body),), "body")
        )
        # Разрешение администратора относится к показанному ему набору совпадений.
        released = (
            request.privacy_released_at is not None and matches == request.privacy_matches
        )
        if matches and not released:
            request.status = "privacy_hold"
            request.privacy_matches = matches
            request.privacy_released_by = None
            request.privacy_released_at = None
            db.flush()
            continue

        reserve = _reserve_of_body(request.body, settings)
        if spent_last_24h(db, now=now) + reserve > settings.SEMANTIC_DAILY_BUDGET_USD:
            db.commit()
            return None

        request.status = "running"
        request.attempts = request.attempts + 1
        attempt = SectionVolumeAttempt(request_id=request.id, started_at=now, reserve_usd=reserve)
        db.add(attempt)
        db.flush()
        claim = SectionClaim(request_id=request.id, attempt_id=attempt.id, body=request.body)
        db.commit()
        return claim


# ---------------------------------------------------------------------------
#  Итог вызова
# ---------------------------------------------------------------------------

def _locked(
    db: Session, claim: SectionClaim
) -> tuple[SectionVolumeRequest, SectionVolumeAttempt] | None:
    """Запрос под замком и его попытка; `None` — попытку уже закрыли, писать нечего."""
    request = db.execute(
        sa.select(SectionVolumeRequest)
        .where(SectionVolumeRequest.id == claim.request_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    attempt = db.get(SectionVolumeAttempt, claim.attempt_id, populate_existing=True)
    if request is None or attempt is None or attempt.finished_at is not None:
        return None
    return request, attempt


def _fill(attempt: SectionVolumeAttempt, response: ModelResponse) -> None:
    attempt.cost_usd = response.cost_usd
    attempt.raw_response = _storable(response.content)
    attempt.actual_model = _storable(response.actual_model)
    attempt.prompt_tokens = response.prompt_tokens
    attempt.completion_tokens = response.completion_tokens


def _record_answer(
    session_factory: Callable[[], Session],
    claim: SectionClaim,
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
        if request.status == "running":
            attempt.outcome = "ok"
            request.status = "done"
            request.answer = answer
            request.answered_at = now
        else:
            attempt.outcome = "lost_claim"
        db.commit()


def _record_failure(
    session_factory: Callable[[], Session],
    claim: SectionClaim,
    error: Exception,
    *,
    settings: Settings,
    now: datetime,
    response: ModelResponse | None = None,
) -> None:
    """Неудача попытки. Неверная форма и временная ошибка — повтор до
    `SEMANTIC_MAX_ATTEMPTS`, постоянная — `failed` сразу. Отказ по деньгам попыткой
    не считается и откладывает все ждущие запросы."""
    refused = isinstance(error, ProviderBudgetError)
    with session_factory() as db:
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
        if request.status != "running":
            attempt.outcome = "lost_claim"
        elif refused:
            attempt.outcome = "budget_refused"
            request.status = "pending"
            request.attempts = max(request.attempts - 1, 0)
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
            until = (
                max(error.resets_at, now + BUDGET_PAUSE_FLOOR)
                if error.resets_at is not None
                else now + REFUSAL_DELAY
            )
            db.execute(
                sa.update(SectionVolumeRequest)
                .where(SectionVolumeRequest.status == "pending")
                .values(
                    next_attempt_at=sa.func.greatest(SectionVolumeRequest.next_attempt_at, until)
                )
            )
        db.commit()


def process_section_request(
    session_factory: Callable[[], Session],
    client: ModelClient,
    *,
    settings: Settings,
    now: datetime,
    clock: Callable[[], datetime] | None = None,
) -> bool:
    """Один запрос от захвата до записи итога; `False` — захватывать было нечего.
    Модель вызывается без открытой транзакции. `clock` — время окончания вызова;
    без него — `now`.

    Raises:
        SectionRecordLost: не удалась и запись неудачи.
    """
    with session_factory() as db:
        claim = claim_section_request(db, settings=settings, now=now)
    if claim is None:
        return False
    response = None
    try:
        response = client.complete(claim.body, timeout_s=settings.SEMANTIC_CALL_TIMEOUT_S)
        answer = check_stored_answer(response.content, claim.body)
        _record_answer(
            session_factory, claim, response, answer, now=clock() if clock else now
        )
    except Exception as exc:  # noqa: BLE001 — запрос не должен остаться `running`
        if not isinstance(exc, AnswerShapeError | TransientModelError | PermanentModelError):
            logger.exception("Запрос главного объёма %s: сбой попытки", claim.request_id)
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
            raise SectionRecordLost(claim) from failure
    return True


def _return_lost(
    session_factory: Callable[[], Session],
    claim: SectionClaim,
    *,
    settings: Settings,
    now: datetime,
) -> None:
    """Возвращает в очередь свой запрос с незакрытой попыткой. Попытка засчитана и
    остаётся в расходе резервом: исчерпанный запрос уходит в `failed`, а не на ещё один
    оплаченный вызов. Уже закрытую попытку и чужое состояние запроса не трогает."""
    with session_factory() as db:
        found = _locked(db, claim)
        if found is None:
            return
        request, attempt = found
        attempt.finished_at = now
        attempt.outcome = "interrupted"
        if request.status == "running":
            if request.attempts < settings.SEMANTIC_MAX_ATTEMPTS:
                request.status = "pending"
                request.next_attempt_at = now + _retry_delay(request.attempts, lambda: 0.0)
            else:
                request.status = "failed"
        db.commit()


def recover_section_requests(db: Session, *, now: datetime) -> int:
    """`running` прошлого процесса → `pending`; их открытые попытки закрываются
    `interrupted` и остаются в расходе резервом. Не коммитит."""
    interrupted = list(
        db.execute(
            sa.update(SectionVolumeRequest)
            .where(SectionVolumeRequest.status == "running")
            .values(status="pending")
            .returning(SectionVolumeRequest.id)
        ).scalars()
    )
    if interrupted:
        db.execute(
            sa.update(SectionVolumeAttempt)
            .where(
                SectionVolumeAttempt.request_id.in_(interrupted),
                SectionVolumeAttempt.finished_at.is_(None),
            )
            .values(finished_at=now, outcome="interrupted")
        )
        logger.warning("Восстановление очереди разделов: возвращено %d", len(interrupted))
    return len(interrupted)


# ---------------------------------------------------------------------------
#  Поток
# ---------------------------------------------------------------------------

class SectionVolumeRunner:
    """Один поток-демон: постановка и по запросу за раз. Одноразовый, как
    `SemanticRunner`."""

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
        self._thread: threading.Thread | None = None
        self._next_enqueue_at: datetime | None = None
        #: Поколение кэша сцен перед прошлой удачной постановкой.
        self._enqueued_generation: int | None = None
        #: Свои захваты, итог которых не записался.
        self._lost: list[SectionClaim] = []

    def start(self) -> None:
        if self._thread is not None:
            raise RuntimeError(
                "SectionVolumeRunner уже запускался: повторный start() не поддерживается"
            )
        self._thread = threading.Thread(
            target=self._loop, name="section-volume-runner", daemon=True
        )
        self._thread.start()

    def stop(self, *, timeout_s: float) -> None:
        """Новых захватов больше нет; текущий вызов ждём не дольше `timeout_s`."""
        self._stop_event.set()
        if self._thread is None:
            return
        self._thread.join(timeout_s)
        if self._thread.is_alive():
            logger.warning("SectionVolumeRunner: поток не завершился за %s с", timeout_s)

    def _enqueue_if_due(self) -> None:
        """Постановка при запуске и дальше раз в `ENQUEUE_INTERVAL_S`, если с прошлой
        были записи (поколение кэша сцен выросло)."""
        now = self._clock()
        if self._next_enqueue_at is not None and now < self._next_enqueue_at:
            return
        self._next_enqueue_at = now + timedelta(seconds=ENQUEUE_INTERVAL_S)
        # Поколение берётся до прохода: запись во время прохода вызовет следующий.
        generation = stage_scene_cache.generation()
        if (
            self._enqueued_generation is not None
            and generation <= self._enqueued_generation
        ):
            return
        with self._session_factory() as db:
            enqueue_missing(db, settings=self._settings)
        self._enqueued_generation = generation

    def _step(self) -> bool:
        """Сначала возврат своих незаписанных захватов, затем один запрос."""
        while self._lost:
            _return_lost(
                self._session_factory,
                self._lost[0],
                settings=self._settings,
                now=self._clock(),
            )
            self._lost.pop(0)
        try:
            return process_section_request(
                self._session_factory,
                self._client,
                settings=self._settings,
                now=self._clock(),
                clock=self._clock,
            )
        except SectionRecordLost as lost:
            self._lost.append(lost.claim)
            raise

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self._enqueue_if_due()
            except Exception:  # noqa: BLE001 — упавшая постановка не должна убить поток
                logger.exception("Очередь разделов: постановка не удалась")
            try:
                worked = not self._stop_event.is_set() and self._step()
            except Exception:  # noqa: BLE001 — упавший проход не должен убить поток
                logger.exception("Очередь разделов: сбой цикла")
                worked = False
            if not worked:
                self._stop_event.wait(IDLE_INTERVAL_S)
