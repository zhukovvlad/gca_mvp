import os
import sys
from logging.config import fileConfig
from pathlib import Path

from sqlalchemy import engine_from_config, pool

from alembic import context

# Чтобы импорты "from database import ..." работали из alembic/
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

import models  # noqa: F401,E402  -- регистрируем модели в Base.metadata
from database import Base  # noqa: E402
from db_guard import ensure_mutation_allowed  # noqa: E402

config = context.config
_db_url = config.get_main_option("sqlalchemy.url") or os.environ.get("DATABASE_URL")
if not _db_url:
    raise RuntimeError(
        "DATABASE_URL is not set. "
        "Copy backend/.env.example to backend/.env and fill in a working connection string "
        "(the example's default already points at a local Postgres)."
    )
config.set_main_option("sqlalchemy.url", _db_url)

# Fail-fast до любого DDL. Стоит выше engine_from_config/fileConfig — коннекта
# к этому моменту ещё не было. Покрывает и online-, и offline-режим: модуль
# исполняется до ветвления.
ensure_mutation_allowed(_db_url, "alembic")

if config.config_file_name is not None:
    # disable_existing_loggers=False обязателен. По умолчанию fileConfig гасит
    # все логгеры, созданные до его вызова и не перечисленные в alembic.ini, —
    # то есть все логгеры приложения. Когда Alembic запускается в том же
    # процессе (conftest накатывает миграции на сессию тестов, §9 фазы 1),
    # после этого вызова backend замолкает до конца процесса.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata

# Индексы, которые создаются raw SQL в миграциях (AGENTS.md §11), потому что
# декларативный слой SQLAlchemy их не выражает: индекс по выражению
# COALESCE(...), частичный уникальный индекс и UNIQUE NULLS NOT DISTINCT (PG16).
# В Base.metadata их нет, поэтому autogenerate и `alembic check` без этого
# фильтра предлагали бы их удалить как «лишние» на каждом прогоне.
#
# Плата за фильтр — их отсутствие в БД тоже не будет замечено `alembic check`,
# поэтому и наличие, и поведение каждого из них закреплены интеграционными
# тестами: индексы 0002/0003/0015 —
# tests/integration/test_schema_constraints.py, 0017 —
# tests/integration/test_semantic_schema.py, 0018 —
# tests/integration/test_semantic_queue_schema.py, 0019 —
# tests/integration/test_work_variants_schema.py, 0021 —
# tests/integration/test_catalog_discovery_schema.py, 0037 —
# tests/integration/test_waves_schema.py.
RAW_SQL_INDEXES = {
    # UNIQUE (sha256(replace(normalized_job_title,'\','\\')::bytea), COALESCE(unit_id,-1)),
    # миграция 0003: btree не индексирует названия длиннее 2704 байт.
    "uq_catalog_positions_norm_hash_unit",
    "uq_estimates_contract_amendment",  # UNIQUE NULLS NOT DISTINCT (contract_id, amendment_no)
    "uq_import_jobs_active_pair",       # UNIQUE (contract_id, COALESCE(amendment_no,-1)) WHERE ...
    "uq_estimates_offer",               # UNIQUE (offer_id) WHERE offer_id IS NOT NULL — 0015
    "uq_estimates_round",               # UNIQUE (round_id) WHERE round_id IS NOT NULL — 0015
    "uq_import_jobs_active_round",      # UNIQUE (round_id) WHERE ... NOT IN terminal — 0015
    # UNIQUE (lower(btrim(title)), COALESCE(unit_id,-1)) WHERE status='active' — 0017
    "uq_work_families_active_name_unit",
    "uq_context_buckets_position_category",  # UNIQUE (catalog_position_id, COALESCE(work_category_id,-1)) — 0017
    "uq_catalog_contexts_default_per_bucket",  # UNIQUE (bucket_id) WHERE is_default AND archived_at IS NULL — 0017
    "uq_family_suggestions_context_id_published",  # UNIQUE (context_id) WHERE is_published — 0018
    # UNIQUE (fingerprints_hash) WHERE status='held' — 0018; арбитр ON CONFLICT задачи 6.
    "uq_semantic_reconcile_batches_fingerprints_held",
    # UNIQUE (family_id) WHERE status = 'frozen' / WHERE status = 'building' — 0019.
    "uq_family_parameter_schemas_frozen",
    "uq_family_parameter_schemas_building",
    # UNIQUE (kind, COALESCE(context_id,-1), COALESCE(family_id,-1), COALESCE(schema_id,-1),
    # request_hash) — 0019; заменил uq_semantic_jobs_context_request_hash (0018);
    # 0024 добавил COALESCE(section_chain_id,-1) перед request_hash.
    "uq_semantic_jobs_subject_request_hash",
    # UNIQUE (md5(chain_key)) — 0024: ключ цепочки до 8185 байт, btree держит ~2704.
    "uq_section_chains_chain_key_md5",
    # UNIQUE (lower(btrim(title))) — 0021, справочник категорий семей.
    "uq_family_categories_title",
    # UNIQUE (COALESCE(unit_id,-1)) WHERE kind = 'family_discovery' AND status IN
    # ('pending','running','privacy_hold') — 0021, одно живое открытие на единицу.
    "uq_semantic_jobs_discovery_live",
    # UNIQUE (job_id) WHERE grp = 'not_work' — 0021, одна группа «не работа» на открытие.
    "uq_family_drafts_not_work_per_job",
    # UNIQUE (parameter_id, composite_key) WHERE composite_key IS NOT NULL AND
    # merged_into_id IS NULL AND retired_at IS NULL — 0025, одно действующее
    # составное значение на (параметр, вид, состав).
    "uq_family_parameter_values_composite_key",
    # UNIQUE (lower(btrim(title))) — 0032, справочник видов работ.
    "uq_work_types_title_ci",
    # UNIQUE (COALESCE(unit_id,-1)) WHERE status = 'waiting' — 0037, одна ждущая волна единицы.
    "uq_family_waves_unit_waiting",
}


def include_object(obj, name, type_, reflected, compare_to) -> bool:
    return not (type_ == "index" and name in RAW_SQL_INDEXES)


def run_migrations_offline() -> None:
    url = config.get_main_option("sqlalchemy.url")
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        include_object=include_object,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_object=include_object,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
