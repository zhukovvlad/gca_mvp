"""Строка снимка кандидатов для тестов, вставляющих `FamilySuggestion` напрямую.

С миграции 0038 подсказка ссылается на `family_candidate_snapshots` внешним ключом, поэтому строка
снимка должна существовать до вставки подсказки. Помощник вставляет её без сверки отпечатка (в
отличие от `services.semantic_worker.store_snapshot`): тесты берут отпечатки отрисованного запроса
или произвольные метки, а сверка отпечатка — предмет отдельных тестов.
"""
from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from models import FamilyCandidateSnapshot


def put_snapshot(db, candidates_hash: str, snapshot=None) -> str:
    """Строка снимка под `candidates_hash`. Без `snapshot` — пустой список, и уже существующая строка
    не меняется; с `snapshot` — строка получает именно его (тест задаёт то, что видела модель).
    Возвращает отпечаток."""
    conflict = "DO NOTHING" if snapshot is None else "DO UPDATE SET snapshot = EXCLUDED.snapshot"
    db.execute(
        sa.text(
            "INSERT INTO family_candidate_snapshots (candidates_hash, snapshot) "
            f"VALUES (:h, :s) ON CONFLICT (candidates_hash) {conflict}"
        ).bindparams(sa.bindparam("s", type_=JSONB(none_as_null=True))),
        {"h": candidates_hash, "s": [] if snapshot is None else snapshot},
    )
    db.flush()
    return candidates_hash


def snapshot_rows(db) -> int:
    return db.execute(sa.select(sa.func.count()).select_from(FamilyCandidateSnapshot)).scalar_one()
