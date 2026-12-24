"""Главный объём статьи, нулевой цикл (спека `2026-12-23-article-main-volume-design.md`
§1): виды разделов и их семьи, запросы модели с попытками, подтверждения.

Начальные виды миграция не заводит (семьи — данные стенда): их заводит команда
`python -m cli seed-section-kinds`. `downgrade` удаляет пять таблиц вместе с данными.

Revision ID: 0041
Revises: 0040
Create Date: 2026-12-23
"""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None

#: Литералы продублированы из `models.py` (миграция его не импортирует); паритет —
#: `test_section_kinds_schema.py`.
CK_SECTION_KIND_MIN_OBJECTS = "min_objects >= 1"
CK_SECTION_KIND_DIVISOR = "divisor IN ('none', 'thickness')"
CK_SECTION_KIND_CHECK_MODE = "check_mode IN ('sum', 'max')"
CK_SECTION_FAMILY_ROLE = "role IN ('check', 'excluded')"
CK_SECTION_REQUEST_STATUS = "status IN ('pending', 'running', 'done', 'failed', 'privacy_hold')"
CK_SECTION_REQUEST_ANSWER = "(answer IS NOT NULL) = (status = 'done')"
CK_SECTION_CONFIRM_SUBJECT = "subject IN ('volume', 'price')"
CK_SECTION_CONFIRM_SOURCE = "volume_source IS NULL OR volume_source IN ('model', 'check', 'manual')"
CK_SECTION_CONFIRM_PLACE = "price_place IS NULL OR price_place IN ('inside', 'elsewhere')"
CK_SECTION_CONFIRM_VOLUME = (
    "subject <> 'volume' OR (volume IS NOT NULL AND volume_source IS NOT NULL)"
)
CK_SECTION_CONFIRM_PRICE = "subject <> 'price' OR price_place IS NOT NULL"


def _fk(table, column, target, ondelete):
    return sa.ForeignKeyConstraint(
        [column], [f"{target}.id"], ondelete=ondelete, name=f"{table}_{column}_fkey"
    )


def _now_column(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()"))


def _time(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=True)


def upgrade() -> None:
    op.create_table(
        "section_kinds",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("work_category_id", sa.BigInteger(), nullable=False),
        sa.Column("work_type_id", sa.BigInteger(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("unit_id", sa.Integer(), nullable=False),
        sa.Column("unit_label", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("divisor", sa.Text(), nullable=False),
        sa.Column("check_mode", sa.Text(), nullable=False),
        sa.Column("min_objects", sa.Integer(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("updated_by", sa.Integer(), nullable=True),
        _now_column("updated_at"),
        sa.PrimaryKeyConstraint("id"),
        _fk("section_kinds", "work_category_id", "work_categories", "RESTRICT"),
        _fk("section_kinds", "work_type_id", "work_types", "RESTRICT"),
        _fk("section_kinds", "unit_id", "units_of_measure", "RESTRICT"),
        _fk("section_kinds", "updated_by", "users", "RESTRICT"),
        sa.CheckConstraint(CK_SECTION_KIND_MIN_OBJECTS, name="ck_section_kinds_min_objects"),
        sa.CheckConstraint(CK_SECTION_KIND_DIVISOR, name="ck_section_kinds_divisor"),
        sa.CheckConstraint(CK_SECTION_KIND_CHECK_MODE, name="ck_section_kinds_check_mode"),
        sa.UniqueConstraint(
            "work_category_id", "work_type_id", "title",
            name="uq_section_kinds_category_type_title",
        ),
    )
    op.create_table(
        "section_kind_families",
        sa.Column("kind_id", sa.BigInteger(), nullable=False),
        sa.Column("family_id", sa.BigInteger(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("kind_id", "family_id", name="pk_section_kind_families"),
        sa.ForeignKeyConstraint(
            ["kind_id"], ["section_kinds.id"], ondelete="CASCADE",
            name="fk_section_kind_families_kind",
        ),
        sa.ForeignKeyConstraint(
            ["family_id"], ["work_families.id"], ondelete="RESTRICT",
            name="fk_section_kind_families_family",
        ),
        sa.CheckConstraint(CK_SECTION_FAMILY_ROLE, name="ck_section_kind_families_role"),
    )
    op.create_index("ix_section_kind_families_family_id", "section_kind_families", ["family_id"])
    op.create_table(
        "section_volume_requests",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("request_hash", sa.Text(), nullable=False),
        sa.Column("work_category_id", sa.BigInteger(), nullable=False),
        sa.Column("body", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default=sa.text("'pending'")),
        sa.Column("answer", postgresql.JSONB(), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default=sa.text("0")),
        _now_column("next_attempt_at"),
        sa.Column("privacy_matches", postgresql.JSONB(), nullable=True),
        sa.Column("privacy_released_by", sa.Integer(), nullable=True),
        _time("privacy_released_at"),
        _now_column("created_at"),
        _time("answered_at"),
        sa.PrimaryKeyConstraint("id"),
        _fk("section_volume_requests", "work_category_id", "work_categories", "RESTRICT"),
        _fk("section_volume_requests", "privacy_released_by", "users", "RESTRICT"),
        sa.UniqueConstraint("request_hash", name="uq_section_volume_requests_hash"),
        sa.CheckConstraint(CK_SECTION_REQUEST_STATUS, name="ck_section_volume_requests_status"),
        sa.CheckConstraint(CK_SECTION_REQUEST_ANSWER, name="ck_section_volume_requests_answer"),
    )
    op.create_table(
        "section_volume_attempts",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("request_id", sa.BigInteger(), nullable=False),
        _now_column("started_at"),
        _time("finished_at"),
        sa.Column("reserve_usd", sa.Numeric(), nullable=False),
        sa.Column("cost_usd", sa.Numeric(), nullable=True),
        sa.Column("outcome", sa.Text(), nullable=True),
        sa.Column("error_text", sa.Text(), nullable=True),
        sa.Column("raw_response", sa.Text(), nullable=True),
        sa.Column("actual_model", sa.Text(), nullable=True),
        sa.Column("prompt_tokens", sa.Integer(), nullable=True),
        sa.Column("completion_tokens", sa.Integer(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        _fk("section_volume_attempts", "request_id", "section_volume_requests", "CASCADE"),
    )
    op.create_index(
        "ix_section_volume_attempts_request_id", "section_volume_attempts", ["request_id"]
    )
    op.create_index(
        "ix_section_volume_attempts_started_at", "section_volume_attempts", ["started_at"]
    )
    op.create_table(
        "section_confirmations",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("estimate_id", sa.BigInteger(), nullable=False),
        sa.Column("kind_id", sa.BigInteger(), nullable=False),
        sa.Column("subject", sa.Text(), nullable=False),
        sa.Column("volume", sa.Numeric(), nullable=True),
        sa.Column("volume_source", sa.Text(), nullable=True),
        sa.Column("price_place", sa.Text(), nullable=True),
        sa.Column("fingerprint", sa.Text(), nullable=False),
        sa.Column("coverage", postgresql.JSONB(), nullable=False),
        sa.Column("confirmed_by", sa.Integer(), nullable=False),
        _now_column("confirmed_at"),
        sa.PrimaryKeyConstraint("id"),
        _fk("section_confirmations", "estimate_id", "estimates", "CASCADE"),
        _fk("section_confirmations", "kind_id", "section_kinds", "RESTRICT"),
        _fk("section_confirmations", "confirmed_by", "users", "RESTRICT"),
        sa.UniqueConstraint(
            "estimate_id", "kind_id", "subject", name="uq_section_confirmations_subject"
        ),
        sa.CheckConstraint(CK_SECTION_CONFIRM_SUBJECT, name="ck_section_confirmations_subject"),
        sa.CheckConstraint(CK_SECTION_CONFIRM_SOURCE, name="ck_section_confirmations_source"),
        sa.CheckConstraint(CK_SECTION_CONFIRM_PLACE, name="ck_section_confirmations_place"),
        sa.CheckConstraint(CK_SECTION_CONFIRM_VOLUME, name="ck_section_confirmations_volume"),
        sa.CheckConstraint(CK_SECTION_CONFIRM_PRICE, name="ck_section_confirmations_price"),
    )


def downgrade() -> None:
    op.drop_table("section_confirmations")
    op.drop_table("section_volume_attempts")
    op.drop_table("section_volume_requests")
    op.drop_table("section_kind_families")
    op.drop_table("section_kinds")
