"""«Охват волны по смыслу правки» (спека `2026-12-10-wave-scope-design.md` §2, §8, §9).

Схема:

1. `family_candidate_snapshots` — снимок кандидатов один раз на отпечаток (`candidates_hash` PK).
   Перенос `SELECT DISTINCT candidates_hash, candidates_snapshot` из `family_suggestions`; до
   переноса проверка: на один отпечаток не больше одного снимка и пересчитанный отпечаток снимка
   равен хранимому, иначе `RuntimeError` с числом расхождений и схема не тронута (проверка идёт до
   любого DDL). `_sha256_hex` повторён здесь побайтно (канонический JSON `ensure_ascii=False`,
   `sort_keys=True`, `separators=(",", ":")`): код приложения миграция не импортирует.
2. `family_suggestions.candidates_hash` получает внешний ключ `fk_family_suggestions_snapshot`
   (`ON DELETE RESTRICT`), столбец `candidates_snapshot` удаляется.
3. `family_wave_members` — состав волны; `context_id` без внешнего ключа (спека §2.2: фаза A не берёт
   замков контекстов).
4. `family_waves` — столбцы охвата и ограничения. Начатые до `0038` волны получают `scope = 'full'`,
   `scope_reason = 'revision'` у ревизий и `'policy1'` у авто-волн; `released_count = 0`.

`downgrade` возвращает столбец `candidates_snapshot`, заполняет его соединением со снимками, удаляет
новые таблицы и столбцы. Место на томе миграция не возвращает: после неё на стенде
`VACUUM FULL family_suggestions`.

Revision ID: 0038
Revises: 0037
Create Date: 2026-12-10
"""
import hashlib
import json

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None

#: Литералы продублированы из `models.py` (миграция его не импортирует); паритет —
#: `test_wave_scope_schema.py`.
CK_FAMILY_WAVE_SCOPE = (
    "(scope IS NULL OR scope IN ('narrow', 'full', 'expanded')) "
    "AND ((scope IS NULL) = (started_at IS NULL))"
)
CK_FAMILY_WAVE_SCOPE_REASON = (
    "(scope_reason IS NULL OR scope_reason IN "
    "('revision', 'share', 'unit_change', 'forced', 'policy1')) "
    "AND ((scope_reason IS NOT NULL) = (scope IS NOT DISTINCT FROM 'full'))"
)
CK_FAMILY_WAVE_EXPANSION = (
    "(expansion_reason IS NULL OR expansion_reason IN ('control', 'inherited')) "
    "AND ((expanded_at IS NOT NULL) = (scope IS NOT DISTINCT FROM 'expanded')) "
    "AND ((expansion_reason IS NOT NULL) = (scope IS NOT DISTINCT FROM 'expanded'))"
)
CK_FAMILY_WAVE_APPROVED = "approved_hashes IS NULL OR kind = 'revision'"
CK_FAMILY_WAVE_MEMBER_ROLE = "role IN ('touched', 'search', 'control', 'full', 'expanded', 'kept')"
CK_FAMILY_WAVE_MEMBER_KEPT = "(role = 'kept') = (request_hash IS NOT NULL)"
CK_FAMILY_WAVE_MEMBER_CONTROL = "(role = 'control') = (edited_family_ids IS NOT NULL)"


def _sha256_hex(obj: object) -> str:
    """Побайтно `services.semantic_request._sha256_hex`."""
    return hashlib.sha256(
        json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ).hexdigest()


def _refuse_if_snapshots_disagree(bind) -> None:
    """Проверка до любого DDL: расхождения — на один отпечаток больше одного снимка либо
    пересчитанный отпечаток не равен хранимому."""
    pairs = bind.execute(
        sa.text(
            "SELECT DISTINCT candidates_hash, candidates_snapshot FROM family_suggestions"
        )
    ).all()
    hashes = {row[0] for row in pairs}
    ambiguous = len(pairs) - len(hashes)
    foreign = sum(1 for row in pairs if _sha256_hex(row[1]) != row[0])
    if ambiguous or foreign:
        raise RuntimeError(
            "Миграция 0038 не идёт: снимки кандидатов не сходятся с отпечатками. "
            f"Лишних снимков при одном отпечатке: {ambiguous}; снимков, чей пересчитанный отпечаток "
            f"не равен хранимому: {foreign}. Схема не тронута."
        )


def upgrade() -> None:
    bind = op.get_bind()
    _refuse_if_snapshots_disagree(bind)

    # --- 1. Снимки: один раз на отпечаток ------------------------------------------------------
    op.create_table(
        "family_candidate_snapshots",
        sa.Column("candidates_hash", sa.Text(), nullable=False),
        sa.Column("snapshot", postgresql.JSONB(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()")
        ),
        sa.PrimaryKeyConstraint("candidates_hash", name="pk_family_candidate_snapshots"),
    )
    op.execute(
        "INSERT INTO family_candidate_snapshots (candidates_hash, snapshot, created_at) "
        "SELECT DISTINCT ON (candidates_hash) candidates_hash, candidates_snapshot, created_at "
        "FROM family_suggestions ORDER BY candidates_hash, id"
    )
    op.create_foreign_key(
        "fk_family_suggestions_snapshot", "family_suggestions", "family_candidate_snapshots",
        ["candidates_hash"], ["candidates_hash"], ondelete="RESTRICT",
    )
    op.drop_column("family_suggestions", "candidates_snapshot")

    # --- 2. Состав волны -----------------------------------------------------------------------
    op.create_table(
        "family_wave_members",
        sa.Column("wave_id", sa.BigInteger(), nullable=False),
        sa.Column("context_id", sa.BigInteger(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False),
        sa.Column("request_hash", sa.Text(), nullable=True),
        sa.Column("edited_family_ids", postgresql.ARRAY(sa.BigInteger()), nullable=True),
        sa.PrimaryKeyConstraint("wave_id", "context_id", name="pk_family_wave_members"),
        sa.ForeignKeyConstraint(
            ["wave_id"], ["family_waves.id"], ondelete="CASCADE", name="fk_family_wave_members_wave"
        ),
        sa.CheckConstraint(CK_FAMILY_WAVE_MEMBER_ROLE, name="ck_family_wave_members_role"),
        sa.CheckConstraint(CK_FAMILY_WAVE_MEMBER_KEPT, name="ck_family_wave_members_kept"),
        sa.CheckConstraint(CK_FAMILY_WAVE_MEMBER_CONTROL, name="ck_family_wave_members_control"),
    )
    op.execute(
        "CREATE INDEX ix_family_wave_members_context ON family_wave_members (context_id, wave_id DESC)"
    )

    # --- 3. Волны ------------------------------------------------------------------------------
    op.add_column("family_waves", sa.Column("scope", sa.Text(), nullable=True))
    op.add_column("family_waves", sa.Column("scope_reason", sa.Text(), nullable=True))
    op.add_column(
        "family_waves",
        sa.Column("force_full", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "family_waves", sa.Column("expanded_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column("family_waves", sa.Column("expansion_reason", sa.Text(), nullable=True))
    op.add_column(
        "family_waves", sa.Column("expansion_suggestion_id", sa.BigInteger(), nullable=True)
    )
    op.add_column(
        "family_waves", sa.Column("expansion_source_wave_id", sa.BigInteger(), nullable=True)
    )
    op.add_column(
        "family_waves",
        sa.Column("released_count", sa.Integer(), nullable=False, server_default=sa.text("0")),
    )
    op.add_column("family_waves", sa.Column("approved_hashes", postgresql.JSONB(), nullable=True))
    # Начатые волны до 0038: полные (передачи до 0038 не считались — `released_count = 0`).
    op.execute(
        "UPDATE family_waves SET scope = 'full', "
        "scope_reason = CASE WHEN kind = 'revision' THEN 'revision' ELSE 'policy1' END "
        "WHERE started_at IS NOT NULL"
    )
    op.create_foreign_key(
        "fk_family_waves_expansion_suggestion", "family_waves", "family_suggestions",
        ["expansion_suggestion_id"], ["id"], ondelete="SET NULL",
    )
    op.create_foreign_key(
        "fk_family_waves_expansion_source", "family_waves", "family_waves",
        ["expansion_source_wave_id"], ["id"], ondelete="SET NULL",
    )
    op.create_check_constraint("ck_family_waves_scope", "family_waves", CK_FAMILY_WAVE_SCOPE)
    op.create_check_constraint(
        "ck_family_waves_scope_reason", "family_waves", CK_FAMILY_WAVE_SCOPE_REASON
    )
    op.create_check_constraint("ck_family_waves_expansion", "family_waves", CK_FAMILY_WAVE_EXPANSION)
    op.create_check_constraint("ck_family_waves_approved", "family_waves", CK_FAMILY_WAVE_APPROVED)


def downgrade() -> None:
    # --- 3. Волны ------------------------------------------------------------------------------
    for name in (
        "ck_family_waves_approved", "ck_family_waves_expansion", "ck_family_waves_scope_reason",
        "ck_family_waves_scope",
    ):
        op.drop_constraint(name, "family_waves", type_="check")
    op.drop_constraint("fk_family_waves_expansion_source", "family_waves", type_="foreignkey")
    op.drop_constraint("fk_family_waves_expansion_suggestion", "family_waves", type_="foreignkey")
    for column in (
        "approved_hashes", "released_count", "expansion_source_wave_id", "expansion_suggestion_id",
        "expansion_reason", "expanded_at", "force_full", "scope_reason", "scope",
    ):
        op.drop_column("family_waves", column)

    # --- 2. Состав волны -----------------------------------------------------------------------
    op.drop_table("family_wave_members")

    # --- 1. Снимки -----------------------------------------------------------------------------
    op.add_column(
        "family_suggestions", sa.Column("candidates_snapshot", postgresql.JSONB(), nullable=True)
    )
    op.execute(
        "UPDATE family_suggestions s SET candidates_snapshot = c.snapshot "
        "FROM family_candidate_snapshots c WHERE c.candidates_hash = s.candidates_hash"
    )
    op.alter_column("family_suggestions", "candidates_snapshot", nullable=False)
    op.drop_constraint("fk_family_suggestions_snapshot", "family_suggestions", type_="foreignkey")
    op.drop_table("family_candidate_snapshots")
