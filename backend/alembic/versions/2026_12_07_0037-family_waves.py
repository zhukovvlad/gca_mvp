"""«Пересмотр семей», часть 2: волны (спека `2026-12-04-reask-only-touched-design.md` §2.3, §2.4).

Схема:

1. таблица `family_waves` (волна пересмотра семей единицы) с ограничениями `ck_family_waves_status`,
   `ck_family_waves_kind`, `ck_family_waves_times`, `ck_family_waves_plan` и частичным уникальным
   индексом `uq_family_waves_unit_waiting` (одна ждущая волна единицы, сырой SQL);
2. `semantic_jobs.wave_id` (FK `ON DELETE RESTRICT`, индекс) и `wave_generation`, пара задана
   вместе (`ck_semantic_jobs_wave_generation`);
3. `semantic_job_attempts.wave_id` (FK `ON DELETE RESTRICT`, индекс);
4. `ck_semantic_reconcile_batches_source` пересоздан со значением `wave`.

`RESTRICT`, а не `SET NULL` спеки: обнуление оставило бы `wave_generation` при пустом `wave_id`
вопреки CHECK пары и потеряло бы историю расхода волны. Данные не создаются и не переписываются:
волну заводит только правка справочника. Код приложения миграция не импортирует.

`downgrade` отказывает, если есть пачки с источником `wave` (схема при этом не тронута); иначе
удаляет таблицу, столбцы и индексы. Волны с данными откатом не восстанавливаются.

Revision ID: 0037
Revises: 0036
Create Date: 2026-12-07
"""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0037"
down_revision = "0036"
branch_labels = None
depends_on = None

#: Литералы продублированы из `models.py` (миграция его не импортирует); паритет —
#: `test_waves_schema.py`.
CK_FAMILY_WAVE_STATUS = "status IN ('waiting', 'running', 'done', 'cancelled')"
CK_FAMILY_WAVE_KIND = "kind IN ('auto', 'revision')"
CK_FAMILY_WAVE_TIMES = (
    "((started_at IS NOT NULL) = (status IN ('running', 'done'))) "
    "AND ((finished_at IS NOT NULL) = (status IN ('done', 'cancelled')))"
)
CK_FAMILY_WAVE_PLAN = (
    "(planned_count IS NULL AND asked_count IS NULL AND attached_count IS NULL "
    "AND pinned_count IS NULL AND skipped_answered IS NULL AND skipped_error IS NULL "
    "AND skipped_declined IS NULL AND started_at IS NULL) "
    "OR (planned_count IS NOT NULL AND asked_count IS NOT NULL AND attached_count IS NOT NULL "
    "AND pinned_count IS NOT NULL AND skipped_answered IS NOT NULL AND skipped_error IS NOT NULL "
    "AND skipped_declined IS NOT NULL AND started_at IS NOT NULL "
    "AND planned_count = asked_count + attached_count)"
)
CK_SEMANTIC_JOBS_WAVE_GENERATION = "(wave_generation IS NULL) = (wave_id IS NULL)"

PREVIOUS_RECONCILE_BATCH_SOURCES = "'import', 'operation', 'mass', 'unit_reask', 'config_reask'"
RECONCILE_BATCH_SOURCES = PREVIOUS_RECONCILE_BATCH_SOURCES + ", 'wave'"


def upgrade() -> None:
    # --- 1. family_waves -----------------------------------------------------------------------
    op.create_table(
        "family_waves",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("unit_id", sa.BigInteger(), nullable=True),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.Column(
            "last_edit_at", sa.DateTime(timezone=True), nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "edit_event_ids", postgresql.ARRAY(sa.BigInteger()), nullable=False,
            server_default=sa.text("'{}'::bigint[]"),
        ),
        sa.Column("policy_version", sa.SmallInteger(), nullable=False),
        sa.Column("planned_count", sa.Integer(), nullable=True),
        sa.Column("asked_count", sa.Integer(), nullable=True),
        sa.Column("attached_count", sa.Integer(), nullable=True),
        sa.Column("pinned_count", sa.Integer(), nullable=True),
        sa.Column("skipped_answered", sa.Integer(), nullable=True),
        sa.Column("skipped_error", sa.Integer(), nullable=True),
        sa.Column("skipped_declined", sa.Integer(), nullable=True),
        sa.Column(
            "deferred_context_ids", postgresql.ARRAY(sa.BigInteger()), nullable=False,
            server_default=sa.text("'{}'::bigint[]"),
        ),
        sa.PrimaryKeyConstraint("id", name="pk_family_waves"),
        sa.ForeignKeyConstraint(
            ["unit_id"], ["units_of_measure.id"], ondelete="RESTRICT", name="fk_family_waves_unit"
        ),
        sa.CheckConstraint(CK_FAMILY_WAVE_STATUS, name="ck_family_waves_status"),
        sa.CheckConstraint(CK_FAMILY_WAVE_KIND, name="ck_family_waves_kind"),
        sa.CheckConstraint(CK_FAMILY_WAVE_TIMES, name="ck_family_waves_times"),
        sa.CheckConstraint(CK_FAMILY_WAVE_PLAN, name="ck_family_waves_plan"),
    )
    op.execute(
        "CREATE UNIQUE INDEX uq_family_waves_unit_waiting ON family_waves "
        "((COALESCE(unit_id, -1))) WHERE status = 'waiting'"
    )

    # --- 2. semantic_jobs ----------------------------------------------------------------------
    op.add_column("semantic_jobs", sa.Column("wave_id", sa.BigInteger(), nullable=True))
    op.add_column("semantic_jobs", sa.Column("wave_generation", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "fk_semantic_jobs_wave", "semantic_jobs", "family_waves", ["wave_id"], ["id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_semantic_jobs_wave_generation", "semantic_jobs", CK_SEMANTIC_JOBS_WAVE_GENERATION
    )
    op.create_index("idx_semantic_jobs_wave", "semantic_jobs", ["wave_id"])

    # --- 3. semantic_job_attempts --------------------------------------------------------------
    op.add_column("semantic_job_attempts", sa.Column("wave_id", sa.BigInteger(), nullable=True))
    op.create_foreign_key(
        "fk_semantic_job_attempts_wave", "semantic_job_attempts", "family_waves", ["wave_id"],
        ["id"], ondelete="RESTRICT",
    )
    op.create_index("idx_semantic_job_attempts_wave", "semantic_job_attempts", ["wave_id"])

    # --- 4. Источник удержанной пачки: значение `wave` ------------------------------------------
    op.drop_constraint(
        "ck_semantic_reconcile_batches_source", "semantic_reconcile_batches", type_="check"
    )
    op.create_check_constraint(
        "ck_semantic_reconcile_batches_source", "semantic_reconcile_batches",
        f"source IN ({RECONCILE_BATCH_SOURCES})",
    )


def downgrade() -> None:
    bind = op.get_bind()
    blocked = bind.execute(
        sa.text("SELECT count(*) FROM semantic_reconcile_batches WHERE source = 'wave'")
    ).scalar_one()
    if blocked:
        raise RuntimeError(
            "Откат 0037 невозможен: есть удержанные пачки с источником wave: "
            f"{blocked}. Откат оставил бы значение, которого старая схема не допускает; схема не "
            "тронута. Пачки удаляет только человек."
        )

    op.drop_constraint(
        "ck_semantic_reconcile_batches_source", "semantic_reconcile_batches", type_="check"
    )
    op.create_check_constraint(
        "ck_semantic_reconcile_batches_source", "semantic_reconcile_batches",
        f"source IN ({PREVIOUS_RECONCILE_BATCH_SOURCES})",
    )

    op.drop_index("idx_semantic_job_attempts_wave", table_name="semantic_job_attempts")
    op.drop_constraint("fk_semantic_job_attempts_wave", "semantic_job_attempts", type_="foreignkey")
    op.drop_column("semantic_job_attempts", "wave_id")

    op.drop_index("idx_semantic_jobs_wave", table_name="semantic_jobs")
    op.drop_constraint("ck_semantic_jobs_wave_generation", "semantic_jobs", type_="check")
    op.drop_constraint("fk_semantic_jobs_wave", "semantic_jobs", type_="foreignkey")
    op.drop_column("semantic_jobs", "wave_generation")
    op.drop_column("semantic_jobs", "wave_id")

    op.execute("DROP INDEX uq_family_waves_unit_waiting")
    op.drop_table("family_waves")
