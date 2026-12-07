"""Волны пересмотра семей: отметка единицы (спека `2026-12-04-reask-only-touched-design.md`
§6.1; план 2, задача 1). Запуск, тик, сводка и откат волны строят на ней следующие задачи."""
from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import INTERVAL
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from config import Settings
from models import FamilyWave

#: Версия правил §4 спеки на момент запуска волны.
WAVE_POLICY_VERSION = 1


def mark_unit_edited(db: Session, unit_id: int | None, event_id: int, *, settings: Settings) -> int:
    """Отмечает правку справочника единицы: находит ждущую волну единицы или создаёт её, ставит
    `last_edit_at = now()`, `due_at = now() + SEMANTIC_WAVE_QUIET_S` и дописывает `event_id`
    (событие правки, записанное той же транзакцией). Возвращает id ждущей волны.

    Одним `INSERT ... ON CONFLICT (COALESCE(unit_id, -1)) WHERE status = 'waiting' DO UPDATE`.
    Арбитр — `literal_column("-1")` и текстовый предикат, не параметры: иначе psycopg после
    пятого вызова готовит план, у которого выражение арбитра перестаёт совпадать с выражением
    индекса (`docs/insights/batch-larger-than-five.md`). `now()` — время транзакции; обе отметки
    времени берутся через `GREATEST`, поэтому старшая транзакция, отметившая позже, их назад не
    сдвигает. Если параллельная транзакция держит ждущую волну и переводит её в `running`,
    вставка ждёт её коммита и, не найдя конфликта, заводит новую ждущую волну.
    """
    quiet = sa.cast(sa.literal(f"{int(settings.SEMANTIC_WAVE_QUIET_S)} seconds"), INTERVAL)
    now = sa.func.now()
    insert = pg_insert(FamilyWave).values(
        unit_id=unit_id,
        status="waiting",
        kind="auto",
        last_edit_at=now,
        due_at=now + quiet,
        policy_version=WAVE_POLICY_VERSION,
        edit_event_ids=[event_id],
    )
    statement = insert.on_conflict_do_update(
        index_elements=[sa.func.coalesce(FamilyWave.unit_id, sa.literal_column("-1"))],
        index_where=sa.text("status = 'waiting'"),
        set_={
            "last_edit_at": sa.func.greatest(FamilyWave.last_edit_at, insert.excluded.last_edit_at),
            "due_at": sa.func.greatest(FamilyWave.due_at, insert.excluded.due_at),
            "edit_event_ids": sa.func.array_append(
                FamilyWave.edit_event_ids, sa.cast(event_id, sa.BigInteger)
            ),
        },
    ).returning(FamilyWave.id)
    return db.execute(statement).scalar_one()
