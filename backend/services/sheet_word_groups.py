"""Группы незнакомых слов окна отправки: что в списке похоже на имя, а что — обычное слово,
начинающее фразу.

`plain` окно сворачивает, поэтому всякое сомнение оставляет слово на виду."""
from __future__ import annotations

import functools
import logging
import re
import threading
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Literal

from services.sheet_answer import MASKS
from services.sheet_outgoing import (
    _ACCENTED_RE,
    _LATIN_RE,
    _LINE_BREAKS_RE,
    _WORD_RE,
    TitleNames,
    _word_key,
)

logger = logging.getLogger(__name__)

WordGroup = Literal["name", "latin", "plain", "other"]

#: Пометы словаря: имя, фамилия, отчество, место, организация, марка, сокращение, инициал.
_TAGS = frozenset({"Name", "Surn", "Patr", "Geox", "Orgn", "Trad", "Abbr", "Init"})
#: «-ский» во всех родах, числах и падежах, кроме «-ческий».
_SKY_RE = re.compile(r"(?<!че)ск(?:ий|ого|ому|им|ими|ом|ая|ой|ую|ою|ое|ие|их)$")
_DASH = r"[-\u2010-\u2015]"
#: Что может стоять между началом графы или строки и первым словом фразы: тире, номер
#: пункта, тире — каждое необязательно.
_PHRASE_START_RE = re.compile(
    rf"\s*(?:{_DASH}\s*)?"
    r"(?:(?:[0-9]{1,3}(?:(?:\.[0-9]{1,3}){1,7}[.)]?|[.)]))\s*)?"
    rf"(?:{_DASH}\s*)?"
)
#: Длиннее — не слово, а слипшийся текст: такое не запоминается.
_REMEMBERED_LENGTH = 64
#: Перенос внутри слова, с любым дефисом и любым переводом строки.
_SPLIT_RE = re.compile(rf"(?<=[^\W\d_]){_DASH}\s*{_LINE_BREAKS_RE.pattern}\s*(?=[^\W\d_])")
#: Стоит на его месте: в ведомости такого знака не бывает.
_SPLIT = "\ue000"

_loading = threading.Lock()


@functools.cache
def _loaded():
    import pymorphy3

    return pymorphy3.MorphAnalyzer()


def _analyzer():
    with _loading:  # одновременные первые запросы не загружают словарь дважды
        return _loaded()


def _parse(word: str) -> tuple[bool, bool]:
    """Знает ли слово словарь и есть ли у какого-нибудь разбора помета. Догадка о
    незнакомом слове пометой не считается."""
    analyzer = _analyzer()
    if not analyzer.word_is_known(word):
        return False, False
    return True, any(_TAGS & parse.tag.grammemes for parse in analyzer.parse(word))


_remembered = functools.lru_cache(maxsize=20_000)(_parse)


def _dictionary(words: Iterable[str]) -> Mapping[str, tuple[bool, bool]] | None:
    """Пометы слов; None — словарь не ответил."""
    try:
        return {
            word: (_remembered if len(word) <= _REMEMBERED_LENGTH else _parse)(word)
            for word in words
        }
    except Exception as error:  # окно открывается и без словаря
        # Только вид ошибки: в её тексте может быть слово ведомости.
        logger.warning("Словарь не разобрал слова (%s): группы без него", type(error).__name__)
        return None


@dataclass
class _Uses:
    """Как слово написано в отправляемых строках."""

    rows: set[int] = field(default_factory=set)  # где употребление найдено
    latin: bool = False
    shouted: bool = False
    inside: bool = False  # с большой буквы не в начале фразы или кусок перенесённого слова


def _uses(
    keys: Iterable[str], row_nos: Iterable[int], broken: Mapping[int, tuple[str, str, str]]
) -> Mapping[str, _Uses]:
    """Один проход по строкам на все слова сразу."""
    found = {key: _Uses() for key in keys}
    key_of = functools.cache(_word_key)
    for row_no in row_nos:
        for text in broken.get(row_no, ()):
            for mask in MASKS:
                text = text.replace(mask, "[]")  # не буквы, но и не пустое начало фразы
            for line in _LINE_BREAKS_RE.split(_SPLIT_RE.sub(_SPLIT, text)):
                for match in _WORD_RE.finditer(line):
                    word = match[0]
                    uses = found.get(key_of(word))
                    if uses is None:
                        continue
                    uses.rows.add(row_no)
                    if _LATIN_RE.search(word) or _ACCENTED_RE.search(word):
                        uses.latin = True
                    if _SPLIT in line[max(match.start() - 1, 0) : match.end() + 1]:
                        uses.inside = True  # «Сокол-» и «ов»: по куску слово не узнать
                    if word.isupper():
                        uses.shouted = True
                    elif word[0].isupper() and not _PHRASE_START_RE.fullmatch(
                        line, 0, match.start()
                    ):
                        uses.inside = True
    return found


def word_groups(
    unfamiliar: Mapping[str, tuple[int, ...]],
    broken: Mapping[int, tuple[str, str, str]],
    *,
    titles: TitleNames,
) -> Mapping[str, WordGroup]:
    """Группа каждого слова из `unfamiliar`; первая подходящая из name, latin, plain, other."""
    keys = {word: _word_key(word) for word in unfamiliar}
    uses = _uses(keys.values(), set().union(*unfamiliar.values()), broken)
    marks = _dictionary(keys.values())

    def group(word: str, key: str) -> WordGroup:
        known, tagged = marks[key] if marks is not None else (False, False)
        if word in titles.spellings or key in titles.words or tagged or _SKY_RE.search(key):
            return "name"
        found = uses[key]
        if found.latin or _LATIN_RE.search(word):
            return "latin"
        # Не найденное хотя бы в одной своей строке остаётся на виду.
        everywhere = found.rows.issuperset(unfamiliar[word])
        if known and everywhere and not found.shouted and not found.inside:
            return "plain"
        return "other"

    return {word: group(word, key) for word, key in keys.items()}
