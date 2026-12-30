"""Проверка ведомости тендера до рассылки (спека `2026-12-29-tender-sheet-check-design.md`
§1): ведомости, решения, запросы модели с попытками, отпущенные слова.

Замечаний в базе нет. `downgrade` удаляет пять таблиц вместе с данными; файлы в хранилище
остаются на диске.

Revision ID: 0044
Revises: 0043
Create Date: 2026-12-29
"""
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0044"
down_revision = "0043"
branch_labels = None
depends_on = None

#: Литералы продублированы из `models.py` (миграция его не импортирует); паритет —
#: `test_sheet_schema.py`.
CK_SHEET_CHECK_TARGET = "object_id IS NULL OR area_manual IS NULL"
CK_SHEET_CHECK_AREA = "area_manual > 0"
CK_SHEET_DECISION_ACTION = "action IN ('accept', 'keep', 'answer')"
CK_SHEET_DECISION_VALUE = "(value IS NULL) = (action = 'keep')"
CK_SHEET_REQUEST_STATUS = "status IN ('pending', 'running', 'done', 'failed', 'outdated')"
CK_SHEET_REQUEST_ANSWER = "(answer IS NOT NULL) = (status = 'done')"


def _fk(table, column, target, ondelete):
    return sa.ForeignKeyConstraint(
        [column], [f"{target}.id"], ondelete=ondelete, name=f"{table}_{column}_fkey"
    )


def _column(name, type_, nullable=False, default=None):
    server_default = None if default is None else sa.text(default)
    return sa.Column(name, type_, nullable=nullable, server_default=server_default)


def _time(name, nullable=False, now=True):
    return _column(name, sa.DateTime(timezone=True), nullable, "now()" if now else None)


def upgrade() -> None:
    op.create_table(
        "sheet_checks",
        _column("id", sa.BigInteger()),
        _column("object_id", sa.BigInteger(), True),
        _column("area_manual", sa.Numeric(), True),
        _column("filename", sa.Text()),
        _column("file_key", sa.Text()),
        _column("file_sha256", sa.Text()),
        _column("size_bytes", sa.Integer()),
        _column("sheet_name", sa.Text()),
        _column("layout", postgresql.JSONB()),
        _column("rows", postgresql.JSONB()),
        _column("revision", sa.Integer(), default="1"),
        _column("hidden_words", postgresql.JSONB(), default="'[]'::jsonb"),
        _column("skipped_rows", postgresql.JSONB(), default="'[]'::jsonb"),
        _column("parts_map", postgresql.JSONB(), True),
        _column("uploaded_by", sa.Integer()),
        _time("uploaded_at"),
        _time("created_at"),
        sa.PrimaryKeyConstraint("id"),
        _fk("sheet_checks", "object_id", "objects", "SET NULL"),
        _fk("sheet_checks", "uploaded_by", "users", "RESTRICT"),
        sa.CheckConstraint(CK_SHEET_CHECK_TARGET, name="ck_sheet_checks_target"),
        sa.CheckConstraint(CK_SHEET_CHECK_AREA, name="ck_sheet_checks_area_manual"),
    )
    op.create_index("ix_sheet_checks_object_id", "sheet_checks", ["object_id"])
    op.create_table(
        "sheet_decisions",
        _column("check_id", sa.BigInteger()),
        _column("item_key", sa.Text()),
        _column("kind", sa.Text()),
        _column("row_no", sa.Integer()),
        _column("cell", sa.Text()),
        _column("fragment", sa.Text(), True),
        _column("action", sa.Text()),
        _column("value", sa.Text(), True),
        _column("decided_by", sa.Integer()),
        _time("decided_at"),
        sa.PrimaryKeyConstraint("check_id", "item_key", name="pk_sheet_decisions"),
        _fk("sheet_decisions", "check_id", "sheet_checks", "CASCADE"),
        _fk("sheet_decisions", "decided_by", "users", "RESTRICT"),
        sa.CheckConstraint(CK_SHEET_DECISION_ACTION, name="ck_sheet_decisions_action"),
        sa.CheckConstraint(CK_SHEET_DECISION_VALUE, name="ck_sheet_decisions_value"),
    )
    op.create_table(
        "sheet_model_requests",
        _column("id", sa.BigInteger()),
        _column("check_id", sa.BigInteger()),
        _column("request_hash", sa.Text()),
        _column("body", postgresql.JSONB()),
        _column("status", sa.Text(), default="'pending'"),
        _column("answer", postgresql.JSONB(), True),
        _column("attempts", sa.Integer(), default="0"),
        _time("next_attempt_at"),
        _column("confirmed_by", sa.Integer()),
        _time("confirmed_at", now=False),
        _time("answered_at", nullable=True, now=False),
        _time("created_at"),
        sa.PrimaryKeyConstraint("id"),
        _fk("sheet_model_requests", "check_id", "sheet_checks", "CASCADE"),
        _fk("sheet_model_requests", "confirmed_by", "users", "RESTRICT"),
        sa.UniqueConstraint("check_id", "request_hash", name="uq_sheet_model_requests_hash"),
        sa.CheckConstraint(CK_SHEET_REQUEST_STATUS, name="ck_sheet_model_requests_status"),
        sa.CheckConstraint(CK_SHEET_REQUEST_ANSWER, name="ck_sheet_model_requests_answer"),
    )
    op.create_table(
        "sheet_model_attempts",
        _column("id", sa.BigInteger()),
        _column("request_id", sa.BigInteger(), True),
        _time("started_at"),
        _time("finished_at", nullable=True, now=False),
        _column("reserve_usd", sa.Numeric()),
        _column("cost_usd", sa.Numeric(), True),
        _column("outcome", sa.Text(), True),
        _column("error_text", sa.Text(), True),
        _column("raw_response", sa.Text(), True),
        _column("actual_model", sa.Text(), True),
        _column("prompt_tokens", sa.Integer(), True),
        _column("completion_tokens", sa.Integer(), True),
        sa.PrimaryKeyConstraint("id"),
        _fk("sheet_model_attempts", "request_id", "sheet_model_requests", "SET NULL"),
    )
    op.create_index(
        "ix_sheet_model_attempts_request_id", "sheet_model_attempts", ["request_id"]
    )
    op.create_index(
        "ix_sheet_model_attempts_started_at", "sheet_model_attempts", ["started_at"]
    )
    op.create_table(
        "sheet_dictionary_releases",
        _column("check_id", sa.BigInteger()),
        _column("entry_kind", sa.Text()),
        _column("entry_text", sa.Text()),
        _column("revision", sa.Integer()),
        _column("rows_hash", sa.Text()),
        _column("released_by", sa.Integer()),
        _time("released_at"),
        sa.PrimaryKeyConstraint(
            "check_id", "entry_kind", "entry_text", name="pk_sheet_dictionary_releases"
        ),
        _fk("sheet_dictionary_releases", "check_id", "sheet_checks", "CASCADE"),
        _fk("sheet_dictionary_releases", "released_by", "users", "RESTRICT"),
    )


def downgrade() -> None:
    for table in (
        "sheet_dictionary_releases",
        "sheet_model_attempts",
        "sheet_model_requests",
        "sheet_decisions",
        "sheet_checks",
    ):
        op.drop_table(table)
