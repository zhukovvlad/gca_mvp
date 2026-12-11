"""Проверка подозрения «строка в разных разделах» (спека разбиения по разделам §3.1).

Чистые функции без базы: какие части составного значения называют заголовки пути и когда два
пути называют разные части, так что деление по разделу осмысленно.
"""
from __future__ import annotations

from collections.abc import Sequence
from functools import lru_cache

from parser.sanitize_text import normalize_job_title_with_lemmatization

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
