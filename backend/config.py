"""Централизованная конфигурация через pydantic-settings.

Основной способ читать переменные окружения в коде приложения — через объект
settings, а не через os.getenv() напрямую. Для инфраструктурных модулей
(alembic/env.py, tooling-скрипты) допустимы исключения.
"""
from decimal import Decimal
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # env_file абсолютным: относительный путь делал значения зависимыми от CWD процесса.
    model_config = SettingsConfigDict(
        env_file=Path(__file__).parent / ".env", extra="ignore"
    )

    # JWT / безопасность
    SECRET_KEY: str = Field(min_length=32)  # обязательное поле — при отсутствии в .env запуск упадёт
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    REFRESH_TOKEN_EXPIRE_DAYS: int = 14

    # Куки
    COOKIE_SECURE: bool = False  # True в проде (HTTPS)
    COOKIE_DOMAIN: str | None = None

    # Количество доверенных reverse-proxy в цепочке (0 = прямое соединение; X-Forwarded-For игнорируется)
    TRUSTED_PROXIES: int = 0

    # CORS — wildcard "*" несовместим с credentials=True в браузере
    ALLOWED_ORIGINS: list[str] = ["http://localhost:5173"]

    # База данных
    DATABASE_URL: str = "postgresql+psycopg://postgres@localhost:5459/gca_dev"

    # Роль окружения. ИНВАРИАНТ: единственный потребитель APP_ENV — db_guard.
    APP_ENV: Literal["dev", "prod"] = "dev"
    # Дополнительные цели, мутируемые при APP_ENV=dev: host:port/dbname через
    # запятую. Loopback разрешён и без этого списка.
    DB_EXTRA_TARGETS: str = ""

    # Файловое хранилище (AGENTS.md §8): локальная директория за абстракцией Storage
    STORAGE_DIR: str = str(Path(__file__).parent.parent / "storage")
    # Лимит размера загружаемого XLSX, МБ (AGENTS.md §5)
    UPLOAD_MAX_SIZE_MB: int = 25
    # Библиотека картинок объектов (спека «Объект первым» §3.6): предел файла, МБ; предел
    # пикселей заголовка; минимум обложки; длинные стороны обложки и превью, px; качество WebP.
    OBJECT_IMAGE_MAX_SIZE_MB: int = Field(15, ge=1)
    OBJECT_IMAGE_MAX_PIXELS: int = Field(50_000_000, ge=1)
    OBJECT_IMAGE_MIN_WIDTH: int = Field(600, ge=1)
    OBJECT_IMAGE_MIN_HEIGHT: int = Field(300, ge=1)
    OBJECT_IMAGE_COVER_MAX: int = Field(1600, ge=1)
    OBJECT_IMAGE_PREVIEW_MAX: int = Field(800, ge=1)
    OBJECT_IMAGE_WEBP_QUALITY: int = Field(80, ge=1, le=100)
    # Мягкий таймаут пайплайна импорта, минут (AGENTS.md §3, §5)
    IMPORT_SOFT_TIMEOUT_MINUTES: int = 10
    # Ретенция файлов error-jobs, дней (AGENTS.md §8)
    ERROR_JOB_FILE_RETENTION_DAYS: int = 30
    # Выполнять обслуживание при старте приложения: startup-recovery зависших
    # import_jobs (AGENTS.md §5) и ретенцию файлов error-jobs (§8).
    # False только в тестах: lifespan запускается на реальном engine приложения,
    # мимо транзакционной фикстуры, — иначе TestClient мутировал бы dev-БД.
    RUN_STARTUP_MAINTENANCE: bool = True

    # Логирование
    LOG_LEVEL: str = "INFO"

    # Семантические предложения (спека 2026-09-28-semantic-suggestions-design.md
    # §2.2, §2.11): ключ провайдера — секрет, не пишется в репозиторий; тарифы —
    # Decimal (§3 AGENTS.md, "деньги"), а не константы кода, потому что
    # маршрутизация провайдера может сменить цену без правки кода.
    # Числа проверяются при загрузке: ноль потоков или отрицательная цена иначе
    # молча ломают очередь уже после старта.
    OPENROUTER_API_KEY: str = ""
    RUN_SEMANTIC_WORKER: bool = False
    SEMANTIC_MODEL: str = "anthropic/claude-sonnet-5"
    SEMANTIC_MAX_TOKENS: int = Field(600, ge=1)
    SEMANTIC_CONCURRENCY: int = Field(4, ge=1)
    SEMANTIC_CALL_TIMEOUT_S: int = Field(120, ge=1)
    # Сколько ждать текущие вызовы при остановке приложения: короче таймаута вызова,
    # чтобы перезапуск (и каждый `--reload`) не висел до 120 с на зависшем запросе.
    SEMANTIC_SHUTDOWN_WAIT_S: int = Field(15, ge=0)
    # Период сверки очереди «по кругу», секунды: чинит предметы, которые сверка
    # операции пропустила под замком, и записи, у которых не дошёл хук. 0 — выключено.
    SEMANTIC_SWEEP_INTERVAL_S: int = Field(300, ge=0)
    # Пересмотр семей волной (спека пересмотра §6.2): пауза после последней правки справочника
    # до запуска волны и период тика волн, секунды. 0 у тика — волны сами не запускаются,
    # отметки копятся.
    SEMANTIC_WAVE_QUIET_S: int = Field(300, ge=0)
    SEMANTIC_WAVE_TICK_S: int = Field(30, ge=0)
    # Охват волны по смыслу правки (спека `2026-12-10-wave-scope-design.md` §2.4): доля контроля от
    # остатка и её границы по числу строк, отсечка частых основ поиска, доля, выше которой волна
    # сразу полная, и уверенность ответа контроля, с которой расширение срабатывает.
    SEMANTIC_WAVE_CONTROL_SHARE: float = Field(0.05, ge=0, le=1)
    SEMANTIC_WAVE_CONTROL_MIN: int = Field(30, ge=0)
    SEMANTIC_WAVE_CONTROL_MAX: int = Field(100, ge=0)
    SEMANTIC_WAVE_FREQUENT_STEM_SHARE: float = Field(0.02, ge=0, le=1)
    SEMANTIC_WAVE_FULL_SHARE: float = Field(0.6, ge=0, le=1)
    SEMANTIC_WAVE_EXPAND_CONFIDENCE: float = Field(0.6, ge=0, le=1)
    SEMANTIC_MAX_ATTEMPTS: int = Field(3, ge=1)
    SEMANTIC_PRICE_INPUT_PER_M: Decimal = Field(Decimal("2"), ge=0)
    SEMANTIC_PRICE_CACHE_WRITE_PER_M: Decimal = Field(Decimal("2.5"), ge=0)
    SEMANTIC_PRICE_CACHE_READ_PER_M: Decimal = Field(Decimal("0.2"), ge=0)
    SEMANTIC_PRICE_OUTPUT_PER_M: Decimal = Field(Decimal("10"), ge=0)
    SEMANTIC_DAILY_BUDGET_USD: Decimal = Field(Decimal("30"), ge=0)
    SEMANTIC_EVENT_MAX_CONTEXTS: int = Field(3000, ge=0)
    SEMANTIC_EVENT_MAX_RESERVE_USD: Decimal = Field(Decimal("15"), ge=0)
    # Срок жизни кэша дорогих частей сводки очереди, секунды (долг №57); 0 — выключен.
    # Кэш в памяти процесса: верен только при одном процессе uvicorn (AGENTS.md §3).
    SEMANTIC_STATUS_CACHE_TTL_S: int = Field(300, ge=0)
    # Срок кэша обычных ставок «комплект или ставка» (спека строк-сумм §2 п. 2); 0 — выключен.
    TYPICAL_RATES_CACHE_TTL_S: int = Field(300, ge=0)
    # Срок кэша индекса подозрительных строк договоров (спека «Подозрительные строки» §1 п. 3); 0 — выключен.
    SUSPICION_CACHE_TTL_S: int = Field(300, ge=0)
    # Кэш сцен этапа (спека 2026-11-27-stage-cache-design.md §2): срок, с; 0 — выключен.
    STAGE_SCENE_CACHE_TTL_S: int = Field(600, ge=0)
    # Сколько сцен держать (вытесняется самая давно использованная).
    STAGE_SCENE_CACHE_SIZE: int = Field(8, ge=1)

    # Пул раздела «Цены работ» (спека 2026-12-20-work-prices-design.md §3.2): False — пул
    # собирается на каждый запрос (тесты, где кэш мешает).
    WORK_PRICES_POOL_ENABLED: bool = True

    # Варианты работ (спека 2026-10-02-catalog-variants-design.md §2.3, §2.5):
    # профиль модели и тарифы по виду задания. Предложения семей остаются на
    # SEMANTIC_MODEL / SEMANTIC_MAX_TOKENS / SEMANTIC_PRICE_*. Рассуждение у
    # моделей этих видов обязательно (выключить нельзя), поэтому задаётся
    # уровень, а не флаг.
    SEMANTIC_SCHEMA_MODEL: str = "anthropic/claude-sonnet-5.5"
    SEMANTIC_VALUES_MODEL: str = "anthropic/claude-sonnet-5.5"
    SEMANTIC_VARIANTS_REASONING_EFFORT: Literal["low", "medium", "high"] = "low"
    SEMANTIC_SCHEMA_MAX_TOKENS: int = Field(20000, ge=1)
    SEMANTIC_VALUES_MAX_TOKENS: int = Field(600, ge=1)
    SEMANTIC_SCHEMA_PRICE_INPUT_PER_M: Decimal = Field(Decimal("2"), ge=0)
    SEMANTIC_SCHEMA_PRICE_CACHE_WRITE_PER_M: Decimal = Field(Decimal("2.5"), ge=0)
    SEMANTIC_SCHEMA_PRICE_CACHE_READ_PER_M: Decimal = Field(Decimal("0.2"), ge=0)
    SEMANTIC_SCHEMA_PRICE_OUTPUT_PER_M: Decimal = Field(Decimal("10"), ge=0)
    SEMANTIC_VALUES_PRICE_INPUT_PER_M: Decimal = Field(Decimal("2"), ge=0)
    SEMANTIC_VALUES_PRICE_CACHE_WRITE_PER_M: Decimal = Field(Decimal("2.5"), ge=0)
    SEMANTIC_VALUES_PRICE_CACHE_READ_PER_M: Decimal = Field(Decimal("0.2"), ge=0)
    SEMANTIC_VALUES_PRICE_OUTPUT_PER_M: Decimal = Field(Decimal("10"), ge=0)

    # Открытие семей (спека 3б §2.3): профиль модели задания «единица целиком»,
    # предел имён в одном задании и тарифы вида. Рассуждение у модели
    # обязательно (выключить нельзя), поэтому задаётся уровень, а не флаг.
    SEMANTIC_DISCOVERY_MODEL: str = "anthropic/claude-sonnet-5.5"
    SEMANTIC_DISCOVERY_REASONING_EFFORT: Literal["low", "medium", "high"] = "low"
    # Имена уходят модели порциями (спека 3б §2.3.1): размер порции, предел
    # черновиков одного открытия и предел ответа ОДНОГО вызова. Все три входят в
    # отпечаток исполнения в `request_hash`. Дочистка остатка (спека 3б §2.3.2):
    # сколько пропущенных имён получает один вызов после порций; 0 — дочистки нет.
    SEMANTIC_DISCOVERY_CHUNK_NAMES: int = Field(100, ge=1)
    SEMANTIC_DISCOVERY_CLEANUP_NAMES: int = Field(100, ge=0)
    SEMANTIC_DISCOVERY_MAX_DRAFTS: int = Field(150, ge=1)
    SEMANTIC_DISCOVERY_MAX_TOKENS: int = Field(8000, ge=1)
    SEMANTIC_DISCOVERY_MAX_NAMES: int = Field(1500, ge=1)
    SEMANTIC_DISCOVERY_NAME_MAX_CHARS: int = Field(300, ge=1)
    SEMANTIC_DISCOVERY_PRICE_INPUT_PER_M: Decimal = Field(Decimal("2"), ge=0)
    SEMANTIC_DISCOVERY_PRICE_CACHE_WRITE_PER_M: Decimal = Field(Decimal("2.5"), ge=0)
    SEMANTIC_DISCOVERY_PRICE_CACHE_READ_PER_M: Decimal = Field(Decimal("0.2"), ge=0)
    SEMANTIC_DISCOVERY_PRICE_OUTPUT_PER_M: Decimal = Field(Decimal("10"), ge=0)
    # Порог уверенности модели в предложении семьи (спека §2.5): при значении не
    # ниже порога предложенная семья принимается автоматически; None - автопринятия нет.
    # Пустая строка в окружении (`SEMANTIC_AUTO_ACCEPT_THRESHOLD=`) - тоже None.
    SEMANTIC_AUTO_ACCEPT_THRESHOLD: Decimal | None = Field(None, gt=0, le=1)
    # Тот же порог для контекстов-систем (спека 3б §2.7); None - для систем автопринятия
    # нет, в том числе строки «та же семья». Пустая строка в окружении - тоже None.
    SEMANTIC_SYSTEM_AUTO_ACCEPT_THRESHOLD: Decimal | None = Field(None, gt=0, le=1)

    # Лестница аналогов (спека §2.5): задание «зона цепочки разделов» идёт на модели
    # предложений (`SEMANTIC_MODEL`, без рассуждения) и тарифах `SEMANTIC_PRICE_*`.
    # Уверенность не ниже порога ставит зону цепочки (источник `model`); иначе ответ -
    # предложение на разбор администратору. Порога «нет автопринятия» у зоны нет.
    SEMANTIC_ZONE_AUTO_ACCEPT_THRESHOLD: Decimal = Field(Decimal("0.95"), gt=0, le=1)
    SEMANTIC_ZONE_MAX_TOKENS: int = Field(300, ge=1)

    # Признак «можно отпустить» (спека §2.7): уверенность не ниже порога пишет
    # `family_parameters.releasable`; ниже - предложение на разбор администратору.
    # Модель и тарифы задания - `SEMANTIC_SCHEMA_*`.
    SEMANTIC_RELEASABLE_AUTO_ACCEPT_THRESHOLD: Decimal = Field(Decimal("0.95"), gt=0, le=1)

    # Главный объём статьи. Поток запросов разделов (один) требует того же, что
    # опросчик очереди: ключа и `RUN_STARTUP_MAINTENANCE`. Модель, рассуждение и предел
    # ответа запроса разделов; тарифы — `SEMANTIC_VALUES_PRICE_*`, бюджет общий.
    RUN_SECTION_VOLUME_WORKER: bool = False
    SECTION_VOLUME_MODEL: str = "anthropic/claude-sonnet-5.5"
    SECTION_VOLUME_REASONING_EFFORT: Literal["low", "medium", "high"] = "low"
    SECTION_VOLUME_MAX_TOKENS: int = Field(6000, ge=1)

    # Проверка ведомости тендера моделью (спека проверки ведомости §4.1, §4.4). Тарифы —
    # $ за миллион токенов. SHEET_CHECK_CUSTOMER_NAMES — названия компании заказчика через
    # запятую; перед отправкой они заменяются на «[заказчик]».
    SHEET_CHECK_MODEL: str = "anthropic/claude-sonnet-5.6"
    SHEET_CHECK_REASONING_EFFORT: Literal["low", "medium", "high"] = "medium"
    SHEET_CHECK_MAX_TOKENS: int = Field(12000, ge=1)
    SHEET_CHECK_PRICE_INPUT_PER_M: Decimal = Field(Decimal("2"), ge=0)
    SHEET_CHECK_PRICE_OUTPUT_PER_M: Decimal = Field(Decimal("10"), ge=0)
    SHEET_CHECK_CUSTOMER_NAMES: str = ""
    # Поток очереди ведомостей (§4.4): требует того же, что опросчик очереди. Число вызовов
    # модели одновременно.
    RUN_SHEET_CHECK_WORKER: bool = False
    SHEET_CHECK_CONCURRENCY: int = Field(4, ge=1)

    # Ориентир стоимости ведомости (спека §5): название вида работ, чьи договоры идут в
    # выборку, и ставка НДС показа.
    SHEET_ESTIMATE_WORK_TYPE: str = "Генеральный подряд"
    SHEET_ESTIMATE_VAT: Decimal = Field(Decimal("22"), ge=0)

    @field_validator(
        "SEMANTIC_AUTO_ACCEPT_THRESHOLD", "SEMANTIC_SYSTEM_AUTO_ACCEPT_THRESHOLD", mode="before"
    )
    @classmethod
    def _empty_threshold_is_none(cls, value):
        if isinstance(value, str) and value.strip() == "":
            return None
        return value

    @model_validator(mode="after")
    def _wave_control_bounds_are_ordered(self):
        if self.SEMANTIC_WAVE_CONTROL_MIN > self.SEMANTIC_WAVE_CONTROL_MAX:
            raise ValueError(
                "SEMANTIC_WAVE_CONTROL_MIN не может быть больше SEMANTIC_WAVE_CONTROL_MAX"
            )
        return self


settings = Settings()
