"""Проверка подозрения «строка в разных разделах» (спека разбиения по разделам §3.1).

Чистые функции без базы: какие части составного значения называют заголовки пути и когда два
пути называют разные части, так что деление по разделу осмысленно. Над ними — чтение базы:
`suspect_due` (какие главные параметры контекста требуют подсказки подозрения, спека §3.2) и
отметка «сверка не подтвердила» `dismissal_hash` (§3.3).
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from functools import lru_cache

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from models import (
    CatalogContext,
    ContextParameterValue,
    FamilyParameter,
    FamilyParameterValue,
    FamilyValuePart,
    ParameterRole,
    ValueSource,
)
from parser.sanitize_text import normalize_job_title_with_lemmatization
from services.variant_request import load_values_material, paths_hash_of

#: Разделитель звеньев пути (как у запроса значений).
_PATH_SEPARATOR = " / "


@lru_cache(maxsize=4096)
def _word(word: str) -> str:
    return normalize_job_title_with_lemmatization(word) or ""


def _tokens(text: str) -> tuple[str, ...]:
    """Нормализованные слова текста. Слова нормализуются по одному: лемматизатор, отдавая
    фразу целиком, оставляет часть слов как есть («стена и потолки»), а часть значения из
    одного слова он приводит к начальной форме."""
    return tuple(
        token
        for word in text.split()
        for piece in _word(word).split()
        if (token := _word(piece))
    )


def _mentions(heading: tuple[str, ...], part: tuple[str, ...]) -> bool:
    """Слова части идут в заголовке подряд."""
    size = len(part)
    return size > 0 and any(
        heading[start:start + size] == part for start in range(len(heading) - size + 1)
    )


def named_parts(path: str, parts: Sequence[str]) -> frozenset[str]:
    """Части, которые называет путь: идёт по заголовкам от ближайшего раздела к корню; первый
    заголовок, называющий хоть одну часть, даёт весь набор частей, названных им. Ни один — пустой
    набор. Сравнение — по нормализованному тексту (`normalize_job_title_with_lemmatization`)."""
    normalized = [(part, _tokens(part)) for part in parts]
    for title in reversed(path.split(_PATH_SEPARATOR)):
        heading = _tokens(title)
        named = frozenset(part for part, text in normalized if _mentions(heading, text))
        if named:
            return named
    return frozenset()


def is_suspect(paths: Sequence[str], parts: Sequence[str]) -> bool:
    """Истина, если у каких-то двух различных путей наборы названных частей непусты и не
    пересекаются, а план деления от ближайшего раздела по этим путям существует (каждый
    различный путь — отдельный член)."""
    # Ленивый импорт: `services.auto_split` сам импортирует `services.work_variants`, который
    # будет звать эту функцию, — на уровне модуля вышел бы цикл.
    from services.auto_split import plan_groups

    distinct = list(dict.fromkeys(paths))
    named = [named_parts(path, parts) for path in distinct]
    disjoint = any(
        first and second and first.isdisjoint(second)
        for index, first in enumerate(named)
        for second in named[index + 1:]
    )
    if not disjoint:
        return False
    members = {index: tuple(path.split(_PATH_SEPARATOR)) for index, path in enumerate(distinct)}
    return plan_groups(members, basis="nearest") is not None


def dismissal_hash(paths_hash: str, value_ids: Sequence[int]) -> str:
    """Отметка «сверка не подтвердила» (спека §3.3): sha256 от хэша нынешних путей контекста и
    id значений подозрительных главных параметров (порядок id не важен). Новые пути или другое
    значение — другой хэш, и подозрение снова в силе."""
    payload = json.dumps(
        {"paths_hash": paths_hash, "value_ids": sorted(set(value_ids))},
        sort_keys=True, separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _suspect_state(
    db: Session, context_id: int
) -> tuple[dict[int, int], tuple[str, ...]]:
    """`({ordinal: value_id}, пути)` — главные параметры контекста, чья строка — составное
    значение с `source = path` и `is_suspect` по путям контекста и частям этого значения
    истинно; пути — те, что видит модель. Отметка §3.3 здесь не учитывается."""
    composite = db.execute(
        sa.select(
            FamilyParameter.ordinal, FamilyParameter.schema_id, ContextParameterValue.value_id,
        )
        .join(FamilyParameter, FamilyParameter.id == ContextParameterValue.parameter_id)
        .join(FamilyParameterValue, FamilyParameterValue.id == ContextParameterValue.value_id)
        .where(
            ContextParameterValue.context_id == context_id,
            ContextParameterValue.source == ValueSource.path.value,
            FamilyParameter.role == ParameterRole.main.value,
            FamilyParameter.archived_at.is_(None),
            FamilyParameterValue.composite_kind.is_not(None),
        )
    ).all()
    if not composite:
        return {}, ()
    material = load_values_material(db, [context_id]).get(context_id)
    if material is None or len(set(material.paths)) < 2:
        return {}, ()

    part = aliased(FamilyParameterValue)
    suspect: dict[int, int] = {}
    for row in composite:
        if row.schema_id != material.schema_id:
            continue
        parts = db.execute(
            sa.select(part.value)
            .join(FamilyValuePart, FamilyValuePart.part_value_id == part.id)
            .where(FamilyValuePart.value_id == row.value_id)
            .order_by(part.id)
        ).scalars().all()
        if is_suspect(material.paths, parts):
            suspect[row.ordinal] = row.value_id
    return suspect, material.paths


def suspect_values(db: Session, context_id: int) -> dict[int, int]:
    """`{ordinal: value_id}` составных значений «из путей» главных параметров контекста, по
    которым `is_suspect` по путям контекста истинно, — без учёта отметки §3.3. Это
    «защищённые значения» автоделения (спека §7): принятый ответ модели, подозреваемый в склейке
    разделов."""
    return _suspect_state(db, context_id)[0]


def suspect_due(db: Session, context_id: int) -> frozenset[int]:
    """Номера главных параметров контекста, по которым подсказка подозрения положена сейчас
    (спека §3.2, правило 2): строка — составное значение с `source = path`, `is_suspect` по
    путям контекста и частям этого значения истинно, а отметка §3.3 не совпадает с нынешним
    хэшем. Пусто — подсказки нет."""
    due, paths = _suspect_state(db, context_id)
    if not due:
        return frozenset()
    dismissed = db.execute(
        sa.select(CatalogContext.split_suspect_dismissed).where(CatalogContext.id == context_id)
    ).scalar_one()
    if dismissed == dismissal_hash(paths_hash_of(paths), list(due.values())):
        return frozenset()
    return frozenset(due)


def dismiss_suspect(db: Session, context_id: int) -> None:
    """Пишет отметку «сверка не подтвердила» (спека §3.3) по нынешним путям и значениям
    контекста: правило (2) §3.2 молчит, пока они те же. Подозрительных значений нет — ничего не
    пишет. Подсказку не снимает: это делает вызывающий."""
    due, paths = _suspect_state(db, context_id)
    if not due:
        return
    db.execute(
        sa.update(CatalogContext)
        .where(CatalogContext.id == context_id)
        .values(split_suspect_dismissed=dismissal_hash(paths_hash_of(paths), list(due.values())))
    )
    db.flush()
