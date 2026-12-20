from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool
from sqlalchemy.orm import declarative_base, sessionmaker

from config import settings

DATABASE_URL = settings.DATABASE_URL

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_size=5,
    max_overflow=10,
    pool_recycle=300,
    connect_args={
        "application_name": "gca_backend",
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 5,
    },
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

# Сборщик пула «Цен работ» (спека work-prices §3.2) живёт на своём соединении ВНЕ общего пула запросов:
# запросы раздела держат сессию авторизации (`get_db`) до конца ответа, и если все 5+10 соединений заняты
# ждущими запросами, сборщик из того же пула не получил бы соединения до таймаута. NullPool открывает
# соединение на сборку и закрывает после неё.
pool_engine = create_engine(
    DATABASE_URL,
    poolclass=NullPool,
    connect_args={
        "application_name": "gca_backend_work_prices",
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 5,
    },
)
PoolSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=pool_engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_session_factory():
    """FastAPI-зависимость: фабрика сессий для фоновой работы.

    Пайплайн импорта работает на ДВУХ независимых сессиях (AGENTS.md §5) и живёт
    дольше запроса, поэтому одной `get_db`-сессии ему недостаточно. Отдельная
    зависимость нужна ещё и для тестов: подменив её, интеграционный тест уводит
    фоновую задачу на тестовый engine вместо БД приложения.
    """
    return SessionLocal


def get_pool_session_factory():
    """FastAPI-зависимость: фабрика сессий сборщика пула «Цен работ» (свой engine вне общего пула).

    Отдельная от `get_session_factory`, чтобы тесты подменяли её на тестовый engine, а запросы раздела
    не делили соединения со сборщиком.
    """
    return PoolSessionLocal
