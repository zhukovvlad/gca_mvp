"""Оркестратор задания импорта: две сессии, одна доменная транзакция (§5).

Транзакционная модель AGENTS.md §5, дословно:

* **сессия A** — промежуточные статусы `pending→parsing→importing→matching` и
  предупреждения парсера: отдельные короткие транзакции с немедленным commit,
  чтобы фронт видел прогресс. Статус `error` пишется сессией A ПОСЛЕ откатa
  домена и потому его переживает;
* **сессия B** — домен (смета, лоты, предложение, позиции, raw_data), матчинг и
  **финальный переход в `done` вместе с итоговыми счётчиками** — ОДНА атомарная
  транзакция. Состояния «смета в БД, а job не done» не существует: crash window
  закрыт.

Уточнение к §5, принятое фазой 4: предупреждения, ОПИСЫВАЮЩИЕ доменное состояние
(замена сметы, расхождение шапки, неизвестные единицы, эвристики), пишет сессия B
в той же транзакции, что и сами данные. Тем же аргументом, которым §5 требует
атомарности `done` со счётчиками: предупреждение о замене сметы не должно
существовать, если замены не произошло. Предупреждения парсера, наоборот, пишет
сессия A — они относятся к файлу, а не к домену, и обязаны переживать откат.

Мягкий таймаут (§3): прошедшее время проверяется НА ГРАНИЦАХ этапов. Никакого
жёсткого прерывания — оно оставило бы недописанную транзакцию и не дало бы
внятного сообщения.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from config import settings
from crud.contract_amount import apply_estimate_amount
from crud.section_chains import assign_section_chains
from models import (
    Contract,
    Contractor,
    ImportJob,
    ImportJobStatus,
    Offer,
    Tender,
    TenderAward,
    TenderRound,
)
from parser import EstimateParseError, parse_estimate
from parser.layout import column_set_warning_block, is_contractor_count_warning
from parser.sanitize_text import NormalizationUnavailableError
from services.category_resolution import CategoryResolver
from services.context_routing import RoutingError, route_positions
from services.estimate_import import EstimateImportError, import_estimate
from services.import_owners import contract_estimate_owner
from services.matching import MatchCounters, match_positions
from services.round_import import import_round, projection_for_inn
from services.semantic_cost import event_cap_from
from services.semantic_reconcile import contexts_of_estimates, reconcile_semantic_jobs
from services.status_cache import status_cache, suspicion_cache, typical_rates_cache
from services.unit_resolution import UnitResolver
from storage import Storage, StorageFileNotFound
from utils import utcnow_aware

log = logging.getLogger(__name__)

KP_COPY_PREFIX = "Смета — копия КП участника «"


class ImportSoftTimeout(Exception):
    """Пайплайн не успел в отведённое время (§3, мягкий таймаут)."""


@dataclass(frozen=True)
class JobContext:
    """Минимум данных о задании, нужный пайплайну (читается сессией A один раз).

    Владелец — договор ЛИБО раунд (спека контура §2.1); ровно одно из
    `contract_id`/`round_id` не None, это стережёт CHECK схемы.
    """

    job_id: int
    contract_id: int | None
    amendment_no: int | None
    round_id: int | None
    file_key: str
    filename: str
    #: Отметка победителя, по КП которой создано задание-копия (спека Б2 §2.5).
    source_award_id: int | None = None


# ---------------------------------------------------------------------------
#  Сессия A: статусы, предупреждения парсера, финальный error
# ---------------------------------------------------------------------------

def _warnings_concat(items: list[str]):
    """SQL-выражение `warnings || :items`.

    Дописывание делается в SQL, а не «прочитать-изменить-записать»: сессии A и B
    пишут в один и тот же массив в разные моменты, и чтение в Python потеряло бы
    то, что дописал другой.
    """
    return ImportJob.warnings.op("||")(sa.cast(sa.literal(json.dumps(items)), JSONB))


class StatusWriter:
    """Сессия A: каждый вызов — своя короткая транзакция с немедленным commit."""

    def __init__(self, session_factory: Callable[[], Session], job_id: int) -> None:
        self._session_factory = session_factory
        self.job_id = job_id

    def _run(self, values: dict) -> None:
        with self._session_factory() as db:
            db.execute(sa.update(ImportJob).where(ImportJob.id == self.job_id).values(**values))
            db.commit()

    def set_status(self, status: ImportJobStatus, **extra) -> None:
        self._run({"status": status.value, **extra})

    def add_warnings(self, items: list[str]) -> None:
        if not items:
            return
        self._run({"warnings": _warnings_concat(items)})

    def record_parse(self, data: dict, parser_version: str) -> None:
        """Точный ParseResult этого разбора — сессией A, сразу после парсинга,
        независимо от исхода импорта (спека контура §2.3): failed-job тоже
        показывает, какой разбор привёл к отказу."""
        self._run({"parsed_data": data, "parser_version": parser_version})

    def fail(self, error_text: str) -> None:
        """Статус `error` + текст. Пишется ПОСЛЕ откатa домена, поэтому выживает.

        Если сессия A в этот момент недоступна (БД упала, процесс убит), задание
        останется в незавершённом статусе — его вылечит startup-recovery при
        следующем запуске (§5). Поэтому исключение здесь только логируется:
        поверх пайплайна его никто не ждёт, а второй барьер уже есть.
        """
        try:
            self._run(
                {
                    "status": ImportJobStatus.error.value,
                    "error_text": error_text,
                    "finished_at": utcnow_aware(),
                }
            )
        except Exception:
            log.exception(
                "Задание %d: не удалось записать статус error; задание останется "
                "незавершённым до startup-recovery",
                self.job_id,
            )


# ---------------------------------------------------------------------------
#  Мягкий таймаут
# ---------------------------------------------------------------------------

class _Deadline:
    """Проверка прошедшего времени на границах этапов (§3)."""

    def __init__(self, minutes: int, *, now: datetime | None = None) -> None:
        self.started = now or utcnow_aware()
        self.limit = timedelta(minutes=minutes) if minutes > 0 else None

    def check(self, stage: str) -> None:
        if self.limit is None:
            return
        elapsed = utcnow_aware() - self.started
        if elapsed > self.limit:
            raise ImportSoftTimeout(
                f"Импорт не завершился за отведённые {self.limit.total_seconds() / 60:.0f} мин "
                f"(остановлено на этапе «{stage}», прошло "
                f"{elapsed.total_seconds() / 60:.1f} мин). Файл слишком большой либо "
                "сервер перегружен — попробуйте позже."
            )


# ---------------------------------------------------------------------------
#  Финал сессии B
# ---------------------------------------------------------------------------

def finalize_done(
    db: Session,
    job_id: int,
    *,
    counters: MatchCounters,
    warnings: list[str],
    now: datetime,
    estimates_created: int,
) -> None:
    """Переводит задание в `done` со счётчиками — ПОСЛЕДНЯЯ операция сессии B.

    Коммитится вместе с доменом (§5): смета и её `done`-статус неразделимы.

    `estimates_created` — сколько смет создал этот job: 1 у договора, N(+1) у
    раунда; нужен правилу текущего job раунда (§2.12).
    """
    values: dict = {
        "status": ImportJobStatus.done.value,
        "error_text": None,
        "finished_at": now,
        "estimates_created": estimates_created,
        **counters.as_dict(),
    }
    if warnings:
        values["warnings"] = _warnings_concat(warnings)
    db.execute(sa.update(ImportJob).where(ImportJob.id == job_id).values(**values))


# ---------------------------------------------------------------------------
#  Пайплайн
# ---------------------------------------------------------------------------

def load_job_context(db: Session, job_id: int) -> JobContext:
    row = db.execute(
        sa.select(
            ImportJob.id,
            ImportJob.contract_id,
            ImportJob.amendment_no,
            ImportJob.round_id,
            ImportJob.file_key,
            ImportJob.filename,
            ImportJob.source_award_id,
        ).where(ImportJob.id == job_id)
    ).one_or_none()
    if row is None:
        raise LookupError(f"Задание импорта {job_id} не найдено")
    return JobContext(*row)


def _award_copy_data(
    db: Session, contract: Contract, context: JobContext, parsed: dict,
) -> tuple[dict, str]:
    """Данные сметы-копии КП победителя и доменное предупреждение (спека Б2 §2.5).

    Отметка, её оферта, этап и подрядчик читаются заново в сессии B. КП участника
    опознаётся по ИНН блока файла, записанному в отметку (`kp_inn`, спека Б2
    §1.7), а не по ИНН карточки подрядчика: карточку правят, файл — нет.
    Baseline разреза отбрасывается.

    Raises:
        EstimateImportError: отметки нет, основание договора — не она, в файле
            нет КП с этим ИНН либо разрез файла отказывает.
    """
    award = db.get(TenderAward, context.source_award_id)
    if award is None or contract.tender_award_id != context.source_award_id:
        raise EstimateImportError(
            "Договор не опирается на отметку победителя, по которой создано задание, — смета-копия не "
            "создана. Загрузите смету в договор обычной формой."
        )
    title = db.execute(sa.select(Contractor.title).where(Contractor.id == award.contractor_id)).scalar_one()
    stage_no = db.execute(
        sa.select(TenderRound.stage_no).join(Offer, Offer.round_id == TenderRound.id)
        .where(Offer.id == award.offer_id)
    ).scalar_one()
    tender_number = db.execute(sa.select(Tender.tender_number).where(Tender.id == award.tender_id)).scalar_one()
    projection = projection_for_inn(parsed, award.kp_inn)
    if projection is None:
        raise EstimateImportError(f"В файле этапа {stage_no} нет КП участника «{title}» (ИНН {award.kp_inn})")
    warning = (
        f"{KP_COPY_PREFIX}{title}» этапа {stage_no} тендера № {tender_number} "
        f"(файл «{context.filename}»)"
    )
    return projection.data, warning


def _winner_block_title(session_factory: Callable[[], Session], context: JobContext, parsed: dict) -> str | None:
    """Название блока победителя в файле этапа для задания копии КП; `None` — не опознан.

    Читается до доменной транзакции короткой отдельной сессией: нужно только для
    фильтра предупреждений разбора, которые пишет сессия A. Победитель не опознан,
    если отметки нет, в ней нет `kp_inn`, в файле нет блока с этим ИНН либо разрез
    файла отказывает (`EstimateImportError`) — тогда задание всё равно упадёт в
    сессии B с понятной ошибкой.
    """
    with session_factory() as db:
        kp_inn = db.execute(
            sa.select(TenderAward.kp_inn).where(TenderAward.id == context.source_award_id)
        ).scalar_one_or_none()
    if not kp_inn:
        return None
    try:
        projection = projection_for_inn(parsed, kp_inn)
    except EstimateImportError:
        return None
    return None if projection is None else projection.title


def _own_parse_warnings(warnings: list[str], winner_title: str | None) -> list[str]:
    """Предупреждения разбора файла этапа, относящиеся к смете-копии.

    Отбрасываются только предупреждения о чужих блоках: «один подрядчик, найдено N»
    (в копии ровно один участник) и набор колонок блока, чьё название — не название
    блока победителя (блок «Расчетная стоимость» тоже чужой). Остальное остаётся.
    Опознание текстов — в `parser.layout`, рядом с их порождением.
    """
    own = (winner_title or "").strip()
    kept = []
    for text in warnings:
        if is_contractor_count_warning(text):
            continue
        block = column_set_warning_block(text)
        if block is not None and block.strip() != own:
            continue
        kept.append(text)
    return kept


def run_import_job(
    job_id: int,
    *,
    session_factory: Callable[[], Session],
    storage: Storage,
    replace: bool = False,
    soft_timeout_minutes: int | None = None,
    parse: Callable | None = None,
) -> None:
    """Выполняет задание импорта и по его окончании сбрасывает кэш сводки очереди.

    Сброс — при любом исходе (`done`, `error`, любое исключение), после коммита
    сессии B: прослойка запроса отвечает раньше фоновой задачи и импорт не
    покрывает (спека кэша сводки §2.4 п. 2). Сам импорт — `_run_import_job`.
    """
    try:
        _run_import_job(
            job_id,
            session_factory=session_factory,
            storage=storage,
            replace=replace,
            soft_timeout_minutes=soft_timeout_minutes,
            parse=parse,
        )
    finally:
        status_cache.invalidate()
        typical_rates_cache.invalidate()
        suspicion_cache.invalidate()


def _run_import_job(
    job_id: int,
    *,
    session_factory: Callable[[], Session],
    storage: Storage,
    replace: bool = False,
    soft_timeout_minutes: int | None = None,
    parse: Callable | None = None,
) -> None:
    """Выполняет задание импорта целиком. Исключения наружу не выпускает.

    Запускается из `BackgroundTasks` (§3: никаких брокеров), поэтому обязана сама
    довести задание либо до `done`, либо до `error` — наверху её никто не ждёт.

    Args:
        job_id: задание, созданное эндпоинтом загрузки.
        session_factory: фабрика сессий; отсюда берутся обе сессии, A и B.
        storage: хранилище, из которого читается исходный файл.
        replace: замена существующей сметы (§5, правило 3).
        soft_timeout_minutes: мягкий таймаут; по умолчанию из настроек.
        parse: точка внедрения парсера (тесты подают готовый `ParseResult`).
            Разрешается при вызове, а не в значении по умолчанию, — иначе
            `monkeypatch` модульного `parse_estimate` не имел бы силы.
    """
    parse = parse or parse_estimate
    minutes = (
        settings.IMPORT_SOFT_TIMEOUT_MINUTES
        if soft_timeout_minutes is None
        else soft_timeout_minutes
    )
    deadline = _Deadline(minutes)
    status = StatusWriter(session_factory, job_id)

    try:
        with session_factory() as db:
            context = load_job_context(db, job_id)

        status.set_status(ImportJobStatus.parsing, started_at=utcnow_aware())

        # --- Этап 2: парсинг (без БД) ---
        with storage.get(context.file_key) as handle:
            parse_result = parse(handle)
        # Предупреждение парсера относится к файлу и обязано пережить откат домена
        # (AGENTS.md §5), поэтому его пишет сессия A. У задания копии КП победителя
        # файл — весь этап: отфильтровываются предупреждения о чужих блоках
        # (`_own_parse_warnings`). Победитель не опознан — пишется весь список:
        # задание упадёт в сессии B, прятать нечего.
        warnings = list(parse_result.warnings)
        if context.source_award_id is not None:
            title = _winner_block_title(session_factory, context, parse_result.data)
            if title is not None:
                warnings = _own_parse_warnings(warnings, title)
        status.add_warnings(warnings)
        status.record_parse(parse_result.data, parse_result.parser_version)
        deadline.check("парсинг")

        status.set_status(ImportJobStatus.importing)

        # --- Этапы 3–4 и финал: ОДНА транзакция сессии B ---
        with session_factory() as db, db.begin():
            if context.contract_id is not None:
                contract = db.get(Contract, context.contract_id)
                if contract is None:
                    raise EstimateImportError(
                        f"Договор {context.contract_id} не найден — импортировать смету не к чему."
                    )
                data = parse_result.data
                copy_warnings: list[str] = []
                if context.source_award_id is not None:
                    data, copy_warning = _award_copy_data(
                        db, contract, context, parse_result.data,
                    )
                    copy_warnings.append(copy_warning)
                owner = contract_estimate_owner(
                    contract, context.amendment_no, source_award_id=context.source_award_id,
                )
                resolver = UnitResolver(db)
                category_resolver = CategoryResolver.from_db(db)
                outcome = import_estimate(
                    db,
                    owner=owner,
                    data=data,
                    parser_version=parse_result.parser_version,
                    import_job_id=job_id,
                    replace=replace,
                    unit_resolver=resolver,
                    category_resolver=category_resolver,
                )
                positions_to_match = outcome.positions_to_match
                domain_warnings = copy_warnings + outcome.warnings
                estimates_created = 1
                estimate_ids = [outcome.estimate_id]
                replaced_context_ids = set(outcome.replaced_context_ids)
            else:
                tender_round = db.get(TenderRound, context.round_id)
                if tender_round is None:
                    raise EstimateImportError(
                        f"Раунд {context.round_id} не найден — импортировать сводную таблицу не к чему."
                    )
                resolver = UnitResolver(db)
                category_resolver = CategoryResolver.from_db(db)
                round_outcome = import_round(
                    db, tender_round=tender_round, data=parse_result.data,
                    parser_version=parse_result.parser_version, import_job_id=job_id,
                    replace=replace, unit_resolver=resolver, category_resolver=category_resolver,
                )
                positions_to_match = round_outcome.positions_to_match
                domain_warnings = round_outcome.warnings
                estimates_created = round_outcome.estimates_created
                estimate_ids = round_outcome.estimate_ids
                replaced_context_ids = set(round_outcome.replaced_context_ids)
            deadline.check("импорт")

            # Статус пишет сессия A, пока транзакция B открыта. Блокировки нет:
            # вставка сметы взяла на строке job FOR KEY SHARE (это FK-ссылка),
            # а UPDATE неключевых колонок берёт FOR NO KEY UPDATE — эти режимы
            # в PostgreSQL совместимы.
            status.set_status(ImportJobStatus.matching)

            match = match_positions(db, positions_to_match)
            deadline.check("матчинг")

            # Цепочки разделов и зона (спека лестницы аналогов §2.19) — между
            # матчингом и маршрутизацией, в той же транзакции сессии B: шагу не нужно
            # совпадение в каталоге. Отказ (`RoutingError` — цикл в разделах) откатывает
            # импорт целиком. Пять счётчиков `import_jobs` не расширяются.
            chains_outcome = assign_section_chains(db, estimate_ids, settings=settings)

            # Членства строятся МЕЖДУ матчингом и финалом, в той же транзакции
            # сессии B (§5, план задачи 5): позиции уже сопоставлены с
            # каталогом (`catalog_position_id` заполнен), а `done` со
            # счётчиками ещё не записан. Отказ маршрутизации (`RoutingError`)
            # роняет job тем же путём, что и `EstimateImportError` — откат
            # домена целиком, включая уже вставленные членства.
            routing_outcome = route_positions(db, estimate_ids=estimate_ids)

            # Сверка очереди семантических предложений — после маршрутизации
            # (членства новых позиций уже есть) и до финала, в той же транзакции
            # (спека §2.7). Контексты вытесненных смет собраны до их удаления.
            # Удержанная пачка — не ошибка импорта: счётчики и предупреждения
            # `import_jobs` не расширяются.
            reconcile_report = reconcile_semantic_jobs(
                db,
                contexts_of_estimates(db, estimate_ids) | replaced_context_ids,
                cap=event_cap_from(settings),
                source="import",
                import_job_id=job_id,
            )

            if context.contract_id is not None and context.amendment_no is None:
                # Сумма договора — из итога базовой сметы (спека «Сумма договора из сметы»
                # §3.2): СТРОГО перед финалом, чтобы замок договора держался от этой точки
                # до коммита, а не весь импорт; отказ импорта откатывает и сумму.
                apply_estimate_amount(db, context.contract_id)

            finalize_done(
                db,
                job_id,
                counters=match.counters,
                warnings=domain_warnings + match.warnings,
                now=utcnow_aware(),
                estimates_created=estimates_created,
            )

        log.info(
            "Импорт задания %d завершён: estimate_ids=%s, счётчики=%s, цепочки=%s, "
            "маршрутизация=%s, сверка очереди=%s",
            job_id,
            estimate_ids,
            match.counters.as_dict(),
            chains_outcome,
            routing_outcome,
            reconcile_report,
        )

    except StorageFileNotFound:
        log.exception("Задание %d: исходный файл недоступен", job_id)
        status.fail(
            "Исходный файл задания недоступен в хранилище — загрузите смету повторно."
        )
    except EstimateParseError as exc:
        log.warning("Задание %d: файл не разобран: %s", job_id, exc)
        status.fail(str(exc))
    except EstimateImportError as exc:
        log.warning("Задание %d: смета не импортирована: %s", job_id, exc)
        status.fail(str(exc))
    except RoutingError as exc:
        log.warning("Задание %d: маршрутизация отказала: %s", job_id, exc)
        status.fail(str(exc))
    except NormalizationUnavailableError as exc:
        # Тихая деградация здесь недопустима: нелемматизированная строка развела бы
        # каталог, кэш и матчер (AGENTS.md §11). Джоб обязан упасть.
        log.exception("Задание %d: нормализация недоступна", job_id)
        status.fail(f"Матчинг невозможен: {exc}")
    except ImportSoftTimeout as exc:
        log.warning("Задание %d: мягкий таймаут: %s", job_id, exc)
        status.fail(str(exc))
    except Exception as exc:
        log.exception("Задание %d: непредвиденная ошибка импорта", job_id)
        status.fail(
            "Непредвиденная ошибка импорта, смета не сохранена. "
            f"Техническая причина: {type(exc).__name__}: {str(exc)[:500]}"
        )
