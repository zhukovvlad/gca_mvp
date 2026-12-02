"""«Объект первым»: виды работ и библиотека картинок (спека §2.1–§2.2).

* `work_types` — справочник видов работ; уникальность названия без учёта регистра и
  крайних пробелов — сырой индекс `uq_work_types_title_ci` (в `RAW_SQL_INDEXES`,
  образец — `uq_family_categories_title`, миграция 0021). Засев — пять видов.
* `tenders.work_type_id`, `contracts.work_type_id` — `NULL`-able, FK `RESTRICT`. Разметка
  в той же миграции, после засева: тендер с «генподряд»/«генерального подряда» в названии —
  «Генеральный подряд»; привязанный договор — вид своего тендера; непривязанный договор с
  тем же условием на название — «Генеральный подряд»; остальное — `NULL`.
* `object_images` — библиотека картинок; `objects.image_id` — FK `RESTRICT`.

Миграция `models.py` не импортирует; паритет — `test_object_first_schema.py`.

`downgrade` снимает ссылки, индексы и таблицы; файлы картинок в хранилище не трогает.

Revision ID: 0032
Revises: 0031
Create Date: 2026-12-01
"""
import sqlalchemy as sa

from alembic import op

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None

SEED_WORK_TYPES = (
    "Благоустройство",
    "Генеральный подряд",
    "Инженерные системы",
    "Отделка",
    "Фасады",
)
GENERAL_CONTRACTING = "Генеральный подряд"

# «Генподряд…», «генерального подряда», «Генеральный подряд» (на стенде четыре тендера так и
# названы). Пробел перед «подряд» не даёт поймать «генеральный субподряд».
_GENERAL_TITLE = "(title ILIKE '%генподряд%' OR title ILIKE '%генеральн% подряд%')"


def _now_column(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.text("now()"))


def upgrade() -> None:
    op.create_table(
        "work_types",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        _now_column("created_at"),
        _now_column("updated_at"),
        sa.PrimaryKeyConstraint("id", name="pk_work_types"),
        sa.CheckConstraint("btrim(title) <> ''", name="ck_work_types_title_not_blank"),
    )
    # Имя без учёта регистра и крайних пробелов — raw SQL (RAW_SQL_INDEXES).
    op.execute(
        """
        CREATE UNIQUE INDEX uq_work_types_title_ci
        ON work_types (lower(btrim(title)))
        """
    )
    work_types = sa.table("work_types", sa.column("title", sa.Text()))
    op.bulk_insert(work_types, [{"title": title} for title in SEED_WORK_TYPES])

    for table in ("tenders", "contracts"):
        op.add_column(table, sa.Column("work_type_id", sa.BigInteger(), nullable=True))
        op.create_foreign_key(
            f"fk_{table}_work_type", table, "work_types", ["work_type_id"], ["id"],
            ondelete="RESTRICT",
        )
        op.create_index(f"ix_{table}_work_type_id", table, ["work_type_id"])

    # Разметка, четыре шага спеки §2.1.
    general = f"(SELECT id FROM work_types WHERE title = '{GENERAL_CONTRACTING}')"
    op.execute(f"UPDATE tenders SET work_type_id = {general} WHERE {_GENERAL_TITLE}")
    op.execute(
        """
        UPDATE contracts c SET work_type_id = t.work_type_id
        FROM tender_awards a JOIN tenders t ON t.id = a.tender_id
        WHERE c.tender_award_id = a.id
        """
    )
    op.execute(
        f"UPDATE contracts SET work_type_id = {general} "
        f"WHERE tender_award_id IS NULL AND {_GENERAL_TITLE}"
    )
    # Шаг 4 — остальное остаётся NULL: отдельного оператора не нужно.

    op.create_table(
        "object_images",
        sa.Column("id", sa.BigInteger(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("cover_key", sa.Text(), nullable=False),
        sa.Column("preview_key", sa.Text(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column("cover_bytes", sa.Integer(), nullable=False),
        sa.Column("preview_bytes", sa.Integer(), nullable=False),
        sa.Column("source_sha256", sa.Text(), nullable=False),
        sa.Column("uploaded_by", sa.Integer(), nullable=False),
        _now_column("created_at"),
        _now_column("updated_at"),
        sa.PrimaryKeyConstraint("id", name="pk_object_images"),
        sa.ForeignKeyConstraint(
            ["uploaded_by"], ["users.id"], ondelete="RESTRICT",
            name="fk_object_images_uploaded_by",
        ),
        sa.UniqueConstraint("cover_key", name="uq_object_images_cover_key"),
        sa.UniqueConstraint("preview_key", name="uq_object_images_preview_key"),
        sa.UniqueConstraint("source_sha256", name="uq_object_images_source_sha256"),
        sa.CheckConstraint("btrim(title) <> ''", name="ck_object_images_title_not_blank"),
        sa.CheckConstraint("width > 0 AND height > 0", name="ck_object_images_dims"),
    )
    op.add_column("objects", sa.Column("image_id", sa.BigInteger(), nullable=True))
    op.create_foreign_key(
        "fk_objects_image", "objects", "object_images", ["image_id"], ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_objects_image_id", "objects", ["image_id"])


def downgrade() -> None:
    op.drop_index("ix_objects_image_id", table_name="objects")
    op.drop_constraint("fk_objects_image", "objects", type_="foreignkey")
    op.drop_column("objects", "image_id")
    op.drop_table("object_images")

    for table in ("contracts", "tenders"):
        op.drop_index(f"ix_{table}_work_type_id", table_name=table)
        op.drop_constraint(f"fk_{table}_work_type", table, type_="foreignkey")
        op.drop_column(table, "work_type_id")
    op.execute("DROP INDEX uq_work_types_title_ci")
    op.drop_table("work_types")
