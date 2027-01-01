"""Правило зоны цепочки разделов (спека лестницы аналогов §2.4).

Чистые функции без базы: ключ цепочки и зона по названиям разделов. Зона —
свойство цепочки, а не строки: наименование строки правило не смотрит.

Названия просматриваются от ближней главы к корню. Первое название, в котором
совпал ровно один из трёх шаблонов, даёт зону; название, где совпали два или три,
останавливает просмотр (выше может стоять однозначное название, но оно уже не
отвечает за ближний раздел).

Если шаблоны не ответили — совпадений нет или просмотр остановлен, — зону даёт группа
раздела верхнего уровня: квартиры, инженерные системы, лифты, благоустройство и
прочие (решение администратора 01.01.2027 по 962 цепочкам очереди). Зону `whole`
даёт только группа. Ответ шаблонов группа не меняет.
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Final, Literal

Zone = Literal["underground", "aboveground", "territory", "whole"]

#: Разделитель названий в ключе цепочки.
CHAIN_SEPARATOR: Final = " / "

_WHITESPACE = re.compile(r"\s+")

# Шаблоны §2.4, по ключу цепочки (нижний регистр, `ё` -> `е`, пробелы схлопнуты).
# Вторая строка подземного — разделы котлована и нулевого цикла (стенд 09.11.2026: все
# 108 цепочек с этими словами подземные по решению или предложению модели; «фундамент»,
# «земляные работы», «стилобат», «дренаж» встречаются и в других зонах — не взяты).
_UNDERGROUND = re.compile(
    r"подзем|подвал|паркинг|автостоян|ниже\s*отм|минус\s*\d|-\s*\d\s*эт"
    r"|котлован|\bсва[ийяюе]|ростверк|водопониж|форшахт|распорн"
)
_ABOVEGROUND = re.compile(r"надзем|выше\s*отм|этаж|кровл|чердак|фасад|мансард")
_TERRITORY = re.compile(
    r"благоустр|территор|двор|площадк|озелен|дорог|проезд|тротуар|\bмаф\b|газон"
    r"|наружн\w* освещ|водоотвод|покрыти\w* по грунту|парк"
)

_TEMPLATES: Final[tuple[tuple[Zone, re.Pattern[str]], ...]] = (
    ("underground", _UNDERGROUND),
    ("aboveground", _ABOVEGROUND),
    ("territory", _TERRITORY),
)


def normalize_title(title: str) -> str:
    """Название раздела в виде ключа: нижний регистр, `ё` -> `е`, любой пробельный
    символ (в том числе неразрывный) — пробел, пробелы схлопнуты, края срезаны."""
    return _WHITESPACE.sub(" ", title.lower().replace("ё", "е")).strip()


def chain_key(titles: Sequence[str]) -> str:
    """Ключ цепочки: нормализованные названия сверху вниз через `" / "`."""
    return CHAIN_SEPARATOR.join(normalize_title(title) for title in titles)


#: Обёртки, под которыми стоит настоящий раздел верхнего уровня.
_WRAPPERS: Final = frozenset({"опциональная часть", "фиксированная часть"})

_APARTMENT_ROOT = re.compile(r"mr\b|shell\b|отделка квартир")
_ENGINEERING_ROOT = re.compile(r"инженерные (?:системы|сети)")
_WHOLE_ROOT = re.compile(
    r"лифты|зип\b|рабочая документация|разработка рабочей документации"
    r"|исполнительная документация|подготовительные работы"
)
_ROOF_ROOT = re.compile(r"кровл|гидроизоляц")
_TERRITORY_ROOT = re.compile(r"благоустр")

_ROOF_OVER_PARKING = re.compile(r"кровл\w* (?:над )?подземн|на кровле автостоян")
_HEATING_UNIT = re.compile(r"теплов\w+ пункт|\bитп\b")
_YARD_LIGHTING = re.compile(r"освещени\w* благоустр")
_APARTMENT = re.compile(r"квартир")
_FACADE_LIGHTING = re.compile(r"фасадн|архитектурн\w* (?:освещ|подсвет)")


def _engineering_zone(below_root: str) -> Zone:
    """Зона раздела инженерных систем: место, если оно названо, иначе весь объект."""
    if _YARD_LIGHTING.search(below_root):
        return "territory"
    if _UNDERGROUND.search(below_root) or _HEATING_UNIT.search(below_root):
        return "underground"
    if _APARTMENT.search(below_root) or _FACADE_LIGHTING.search(below_root):
        return "aboveground"
    return "whole"


def _group_zone(titles: Sequence[str]) -> Zone | None:
    """Зона по группе раздела верхнего уровня; `None` — раздел не из известных групп."""
    texts = [normalize_title(title) for title in titles]
    if len(texts) > 1 and texts[0] in _WRAPPERS:
        texts = texts[1:]
    if not texts:
        return None
    root, below_root = texts[0], CHAIN_SEPARATOR.join(texts[1:])
    if _APARTMENT_ROOT.match(root):
        return None if _UNDERGROUND.search(below_root) else "aboveground"
    if _WHOLE_ROOT.match(root):
        return "whole"
    if _ENGINEERING_ROOT.search(root):
        return _engineering_zone(below_root)
    if _ROOF_ROOT.search(root) and _ROOF_OVER_PARKING.search(below_root):
        return "underground"
    if _TERRITORY_ROOT.match(root):
        return "territory"
    return None


def _template_zone(titles: Sequence[str]) -> Zone | None:
    """Зона по шаблонам, от ближней главы к корню; `None` — совпадений нет либо
    ближайшее совпавшее название несёт два или три шаблона."""
    for title in reversed(titles):
        text = normalize_title(title)
        matched = [zone for zone, pattern in _TEMPLATES if pattern.search(text)]
        if len(matched) == 1:
            return matched[0]
        if matched:
            return None
    return None


def rule_zone(titles: Sequence[str]) -> Zone | None:
    """Зона по правилу §2.4: шаблоны, а если они не ответили — группа раздела верхнего
    уровня; `None` — не ответили оба."""
    return _template_zone(titles) or _group_zone(titles)
