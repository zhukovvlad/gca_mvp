import logging
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from auth import CSRF_COOKIE_NAME, CSRF_HEADER_NAME, get_current_user
from config import settings
from logging_config import setup_logging
from responses import DecimalJSONResponse

setup_logging()
logger = logging.getLogger(__name__)

from database import PoolSessionLocal, SessionLocal
from routers import admin as admin_router
from routers import analytics as analytics_router
from routers import auth as auth_router
from routers import catalog as catalog_router
from routers import category_overrides as category_overrides_router
from routers import contracts as contracts_router
from routers import estimate_vat as estimate_vat_router
from routers import estimates as estimates_router
from routers import import_jobs as import_jobs_router
from routers import inflation_series as inflation_series_router
from routers import lump_sum as lump_sum_router
from routers import not_analog as not_analog_router
from routers import object_images as object_images_router
from routers import rate_standards as rate_standards_router
from routers import references as references_router
from routers import reports as reports_router
from routers import review as review_router
from routers import section_kinds as section_kinds_router
from routers import semantic as semantic_router
from routers import settings as settings_router
from routers import sheets as sheets_router
from routers import suspicious_lines as suspicious_lines_router
from routers import tenders as tenders_router
from routers import units
from routers import work_prices as work_prices_router
from services.maintenance import run_startup_maintenance
from services.section_volume_runner import SectionVolumeRunner
from services.semantic_client import ModelClient, OpenRouterClient
from services.semantic_runner import SemanticRunner
from services.sheet_check_runner import PartsMapRefresher, SheetCheckRunner
from services.status_cache import status_cache, typical_rates_cache
from services.work_prices_cache import work_prices_pool_cache
from storage import get_storage


def _make_semantic_client(cfg) -> ModelClient:
    """Клиент модели для очереди семантических предложений; тесты подменяют."""
    return OpenRouterClient(api_key=cfg.OPENROUTER_API_KEY)


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Обслуживание при старте: recovery зависших джобов + ретенция файлов.

    ИНВАРИАНТ (AGENTS.md §3, §5): корректно ровно при ОДНОМ worker-процессе
    uvicorn. Второй worker при подъёме перевёл бы в `error` задания, которые
    первый в этот момент выполняет.

    **Исключение НЕ подавляется.** Recovery — обязательное условие работы, а не
    удобство: без него незавершённые задания продолжают держать лок пары
    `uq_import_jobs_active_pair`, и повторная загрузка вечно отвечает 409. Если
    recovery не выполнился, приложение не должно подняться. Ошибку ретенции
    гасит сам `run_startup_maintenance` — она на работоспособность не влияет.

    Опросчик семантической очереди (`SemanticRunner`) поднимается здесь же, после
    обслуживания, при `RUN_SEMANTIC_WORKER=true` и останавливается на выходе
    (`SEMANTIC_SHUTDOWN_WAIT_S` — бюджет ожидания текущих вызовов; HTTP-клиент
    провайдера закрывается после остановки). Пустой `OPENROUTER_API_KEY` при
    включённом флаге — ошибка старта; так же `RUN_STARTUP_MAINTENANCE=false`:
    без восстановления при старте задания, прерванные прошлым процессом, остались
    бы `running` навсегда. Правило одного
    worker-процесса относится и к опросчику: второй процесс вернул бы в очередь
    задания, которые первый в этот момент выполняет.

    Поток запросов главного объёма (`SectionVolumeRunner`) — при
    `RUN_SECTION_VOLUME_WORKER=true`, с теми же требованиями, клиентом того же вида и
    тем же порядком остановки; от `RUN_SEMANTIC_WORKER` не зависит. Так же — очередь
    проверки ведомостей (`SheetCheckRunner`) при `RUN_SHEET_CHECK_WORKER=true`.
    `PartsMapRefresher` модель не зовёт и работает всегда, кроме тестов.

    Отключается настройкой `RUN_STARTUP_MAINTENANCE=false` — так тесты не дают
    `TestClient` мутировать БД приложения: lifespan работает на реальном engine,
    мимо транзакционной фикстуры. В проде не выключать.
    """
    if settings.RUN_STARTUP_MAINTENANCE:
        recovered, purged = run_startup_maintenance(
            SessionLocal,
            get_storage(),
            retention_days=settings.ERROR_JOB_FILE_RETENTION_DAYS,
        )
        logger.info(
            "Обслуживание при старте: заданий восстановлено %d, файлов удалено %d",
            recovered,
            purged,
        )
        # Прогрев пула «Цен работ» в фоне (спека §3.2); в тестах отключён тем же флагом, что и
        # обслуживание: lifespan работает на реальном engine, а не на тестовой базе.
        if settings.WORK_PRICES_POOL_ENABLED:
            work_prices_pool_cache.warm_in_background(PoolSessionLocal)
    # Требования проверяются до запуска первого потока.
    wanted = [
        (flag, runner_class)
        for flag, runner_class in (
            ("RUN_SEMANTIC_WORKER", SemanticRunner),
            ("RUN_SECTION_VOLUME_WORKER", SectionVolumeRunner),
            ("RUN_SHEET_CHECK_WORKER", SheetCheckRunner),
        )
        if getattr(settings, flag)
    ]
    for flag, _runner_class in wanted:
        if not settings.OPENROUTER_API_KEY:
            raise RuntimeError(f"{flag}=true требует непустого OPENROUTER_API_KEY")
        if not settings.RUN_STARTUP_MAINTENANCE:
            raise RuntimeError(
                f"{flag}=true требует RUN_STARTUP_MAINTENANCE=true: без "
                "восстановления при старте задания, прерванные прошлым процессом, "
                "остались бы в статусе running навсегда"
            )
    refresher = None
    if settings.RUN_STARTUP_MAINTENANCE:
        refresher = PartsMapRefresher(SessionLocal, settings=settings)
        refresher.start()
    running = []
    for _flag, runner_class in wanted:
        client = _make_semantic_client(settings)
        runner = runner_class(SessionLocal, client, settings=settings)
        runner.start()
        running.append((runner, client))
    try:
        yield
    finally:
        if refresher is not None:
            refresher.stop(timeout_s=settings.SEMANTIC_SHUTDOWN_WAIT_S)
        for runner, client in running:
            try:
                runner.stop(timeout_s=settings.SEMANTIC_SHUTDOWN_WAIT_S)
            finally:
                close = getattr(client, "close", None)
                if close is not None:
                    close()


app = FastAPI(
    title="База расценок генподряда",
    version="0.1.0",
    default_response_class=DecimalJSONResponse,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,  # НЕ wildcard — нужен конкретный origin для credentials
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-CSRF-Token"],
)


# ---------------------------------------------------------------------------
#  CSRF middleware — double-submit cookie protection
# ---------------------------------------------------------------------------

# Пути, которые НЕ требуют CSRF-токена:
# - /api/auth/login — единственный POST до выдачи куки (куки ещё нет)
# - /docs, /openapi.json, /redoc — Swagger UI
_CSRF_EXEMPT = {"/api/auth/login", "/docs", "/openapi.json", "/redoc", "/docs/oauth2-redirect"}


@app.middleware("http")
async def csrf_middleware(request: Request, call_next):
    """Проверяет CSRF double-submit cookie для state-changing запросов.

    /api/auth/refresh и /api/auth/logout НЕ исключены — к моменту их вызова
    CSRF-кука уже установлена. На них дополнительно навешан Depends(require_csrf)
    как defense-in-depth (middleware + dependency).
    """
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return await call_next(request)
    if request.url.path in _CSRF_EXEMPT:
        return await call_next(request)
    cookie = request.cookies.get(CSRF_COOKIE_NAME)
    header = request.headers.get(CSRF_HEADER_NAME)
    if not cookie or not header or cookie != header:
        return JSONResponse({"detail": "CSRF token mismatch"}, status_code=403)
    return await call_next(request)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    start = time.time()
    try:
        response = await call_next(request)
        elapsed = (time.time() - start) * 1000
        if response.status_code >= 400:
            logger.warning(f"{request.method} {request.url.path} → {response.status_code} ({elapsed:.0f}ms)")
        else:
            logger.info(f"{request.method} {request.url.path} → {response.status_code} ({elapsed:.0f}ms)")
        return response
    except Exception:
        elapsed = (time.time() - start) * 1000
        logger.exception(f"{request.method} {request.url.path} → 500 ({elapsed:.0f}ms)")
        raise


@app.middleware("http")
async def invalidate_status_cache_on_write(request: Request, call_next):
    """Сбрасывает кэш сводки очереди по окончании запроса на изменение — при любом
    коде ответа и при исключении в обработчике: маршруты коммитают сами, и
    исключение после коммита (например, «принять всё» на второй семье) оставило бы
    в кэше устаревшее. Чтения кэш не трогают. Путь не проверяется (спека кэша
    сводки §2.4 п. 1). Фоновые задачи запроса (импорт) прослойка не покрывает —
    их сбрасывает `run_import_job`."""
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return await call_next(request)
    try:
        return await call_next(request)
    finally:
        status_cache.invalidate()
        typical_rates_cache.invalidate()


# Auth router — без обязательной авторизации (login, me, refresh, logout)
app.include_router(auth_router.router)

# Список зависимостей для бизнес-роутеров
_auth_dep = [Depends(get_current_user)]

# Admin — авторизация + проверка роли на каждом endpoint внутри роутера
app.include_router(admin_router.router)

# Бизнес-роутеры — требуют валидного access-токена
app.include_router(units.router, prefix="/api/units", tags=["units"], dependencies=_auth_dep)

# Импорт смет (AGENTS.md §5). Префиксы /api/v1/... объявлены §5 дословно, поэтому
# у этих двух роутеров он есть, а у более раннего /api/units — нет.
app.include_router(estimates_router.router, dependencies=_auth_dep)
app.include_router(import_jobs_router.router, dependencies=_auth_dep)
# Тендерный контур (спека 2026-08-26): чтение и upload — member, изменение — admin.
app.include_router(tenders_router.router, dependencies=_auth_dep)
# Правка ставок НДС сметы — admin (§3, спека пересчёта §2.7): меняет все
# деньги договора сразу, включая выгрузку для банка.
app.include_router(estimate_vat_router.router, dependencies=_auth_dep)

# CRUD фазы 5 (§7, §9.5). Тот же префикс /api/v1: чтение — любому
# аутентифицированному, изменение — под require_admin внутри роутера (§6.2).
app.include_router(references_router.router, dependencies=_auth_dep)
app.include_router(contracts_router.router, dependencies=_auth_dep)
# Библиотека картинок объектов (спека «Объект первым» §3.6): чтение — любому вошедшему, запись — require_admin.
app.include_router(object_images_router.router, dependencies=_auth_dep)
app.include_router(catalog_router.router, dependencies=_auth_dep)
# Нормативы — изменение под admin по букве §3, не по решению фазы 5.
app.include_router(rate_standards_router.router, dependencies=_auth_dep)
# Ряды индексов инфляции — рядом с нормативами и по тому же праву: значение
# ряда немедленно меняет числа у всех, а §3 закрепляет за admin всё, что
# меняет расчёт для всех. Чтение — и `member`: без него он не увидел бы
# названия ряда, которым приведены показанные ему числа (спека инфляции §2.10).
app.include_router(inflation_series_router.router, dependencies=_auth_dep)
# Ручной матчинг — право `member` тоже (§3), поэтому только аутентификация.
app.include_router(review_router.router, dependencies=_auth_dep)
# Ручной разнос разделов по статьям — тоже `member` (§3, спека разноса §2.7).
app.include_router(category_overrides_router.router, dependencies=_auth_dep)

# Легаси-аналитика фазы 6 (§7.4–§7.6, §9.6). Настройки: чтение всем — чтение
# настроек не admin-операция; изменение — admin внутри роутера.
app.include_router(settings_router.router, dependencies=_auth_dep)
# Паспорт и матрица — чтение, поэтому доступны и `member` (§3).
app.include_router(analytics_router.router, dependencies=_auth_dep)
# Excel-выгрузки §7.6 — тоже чтение; макет «для банка» согласован (§6.1 фазы 6).
app.include_router(reports_router.router, dependencies=_auth_dep)

# Семьи и контексты (спека 2026-09-22-catalog-families) — весь контур под
# admin (§2.7, §2.10); каждый маршрут несёт СВОЙ `Depends(require_admin)`
# (см. докстринг routers/semantic.py), здесь — только аутентификация.
app.include_router(semantic_router.router, dependencies=_auth_dep)
# Поправка «комплект или ставка» у строки сметы — только admin (спека строк-сумм §3).
app.include_router(lump_sum_router.router, dependencies=_auth_dep)
# Отметки «не аналог» и «ошибка в цене» — только admin (спека «Не аналог» §2).
app.include_router(not_analog_router.router, dependencies=_auth_dep)
# Подозрительные строки договоров (спека 2026-11-24): список и счётчики — только admin.
app.include_router(suspicious_lines_router.router, dependencies=_auth_dep)
app.include_router(suspicious_lines_router.decisions_router, dependencies=_auth_dep)
# «Цены работ» (спека 2026-12-20): чтение любому вошедшему; ответы строятся из пула в памяти.
app.include_router(work_prices_router.router, dependencies=_auth_dep)
# Виды разделов: чтение — любому вошедшему, записи и текст запроса — `require_admin` в роутере.
app.include_router(section_kinds_router.router, dependencies=_auth_dep)
# Проверка ведомости тендера до рассылки: любой вошедший, удаление — загрузивший или admin.
app.include_router(sheets_router.router, dependencies=_auth_dep)


@app.get("/api/health")
def health():
    return {"status": "ok"}
