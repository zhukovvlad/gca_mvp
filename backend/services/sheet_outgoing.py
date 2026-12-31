"""Что из ведомости уходит модели (спека проверки ведомости §4.2).

Один строитель даёт и окно, и тело запроса. Каждая строка файла проходит замены имён,
признаки реквизитов, словарь приватности и список убранных человеком; из обработанных строк
`sheet_request` собирает части, а готовые тела проверяются ещё раз целиком.
"""
from __future__ import annotations

import hashlib
import itertools
import json
import re
import unicodedata
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal, NamedTuple

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import Settings
from models import ObjectModel, SheetCheck, SheetDictionaryRelease, WorkType
from services.semantic_privacy import (
    PrivacyDictionary,
    PrivacyEntry,
    build_privacy_dictionary,
    normalize_org_name,
    scan_texts,
)
from services.sheet_answer import MASKS
from services.sheet_decisions import row_composition
from services.sheet_parse import SheetRow, number_text, rows_from_json
from services.sheet_request import OutgoingRow, SheetPart, build_parts

_OBJECT, _ADDRESS, _CUSTOMER, _HUMAN = MASKS

Entry = tuple[str, str]  # вид и текст записи словаря
#: Прочтения текста для поиска: сам вид и, где длина другая, место каждого знака в исходном.
Views = tuple[tuple[str, tuple[int, ...] | None], ...]


@dataclass(frozen=True)
class Held:
    row_no: int
    reason: Literal["mark", "dictionary", "skipped"]
    detail: str
    entry: tuple[str, str] | None  # вид и текст записи словаря


@dataclass(frozen=True)
class ShownRow:
    """Текст строки после замен — для окна, и у задержанной тоже. В части не попадает."""

    title: str
    unit: str | None
    comment: str | None


@dataclass(frozen=True)
class Releasable:
    """Строки, в которых нашлась запись словаря: то, что отпускает «это обычное слово»."""

    row_nos: tuple[int, ...]
    rows_hash: str
    released: bool


@dataclass(frozen=True)
class HeaderBlock:
    """Почему последняя проверка не пропустила часть из-за заголовка."""

    marks: tuple[str, ...]
    entries: tuple[Entry, ...]


@dataclass(frozen=True)
class Outgoing:
    rows: tuple[OutgoingRow, ...]
    parts: tuple[SheetPart, ...]
    held: tuple[Held, ...]
    hidden: Mapping[str, tuple[int, ...]]
    blocked_parts: frozenset[str]  # не прошли последнюю проверку тела
    shown: Mapping[int, ShownRow] = field(default_factory=dict)
    masks: Mapping[str, str] = field(default_factory=dict)  # слово из `hidden` → чем заменено
    releasable: Mapping[Entry, Releasable] = field(default_factory=dict)
    blocked_rows: frozenset[int] = frozenset()  # строки, из-за которых часть не прошла
    header_blocks: Mapping[str, HeaderBlock] = field(default_factory=dict)  # по отпечатку
    #: Название, единица и комментарий после замен, до склейки переносов. Только для групп
    #: незнакомых слов: ни в запрос, ни в ответ не попадает.
    broken: Mapping[int, tuple[str, str, str]] = field(default_factory=dict)


# --- Текст ------------------------------------------------------------------

#: Слово: от трёх букв подряд. Цифры разделяют слова — и здесь, и при замене.
_WORD_RE = re.compile(r"[^\W\d_]{3,}")
_LINE_BREAKS_RE = re.compile("[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]+")
_LATIN_RE = re.compile(r"[A-Za-z]")
#: Номер раздела, который можно отправить: цифры через точку. Иначе в графе свободный текст.
_NUMBER_RE = re.compile(r"\d{1,3}(?:\.\d{1,3}){0,7}[а-яa-z]?")


def _clean(text: str | None) -> str:
    """Без невидимых, управляющих символов и знаков ударения: ими имя разорвалось бы мимо
    поиска. Этот текст и уходит, с заменами."""
    text = unicodedata.normalize("NFC", text or "")
    return "".join(
        char
        for char in text
        if char in "\t\n\r\v\f\x1c\x1d\x1e\x85"
        or unicodedata.category(char) not in ("Cc", "Cf", "Mn")
    )


# --- Приведение текста для поиска --------------------------------------------

#: Тире и неразрывные дефисы — «-», неразрывные и узкие пробелы — пробел, ё — е.
_SIGNS = str.maketrans(
    dict.fromkeys("\u2010\u2011\u2012\u2013\u2014\u2015\u2212\ufe58\ufe63\uff0d", "-")
    | dict.fromkeys("\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008"
                    "\u2009\u200a\u202f\u205f\u3000", " ")
    | {"ё": "е", "Ё": "Е"}
)
#: Латинские буквы, неотличимые на вид от кириллических.
_LOOK_ALIKE = str.maketrans("aAcCeEoOpPxXyYkKMHTB", "аАсСеЕоОрРхХуУкКМНТВ")
_LOOK_ALIKE_LETTERS = frozenset("aAcCeEoOpPxXyYkKMHTB")
#: В слове вместе с русскими буквами «R» читается как «Р» («БЕRЕГ»).
_IN_RUSSIAN_WORD = _LOOK_ALIKE | str.maketrans("rR", "рР")
#: Обратно: русские двойники в латинском слове («Nоrden» с русской «о»).
_TO_LATIN = str.maketrans("аАсСеЕоОрРхХуУкКМНТВ", "aAcCeEoOpPxXyYkKMHTB")
#: Латинские буквы с диакритикой; сами значки умножения и деления сюда не входят.
_ACCENTED = "\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f"
_ACCENTED_RE = re.compile(f"[{_ACCENTED}]")
#: Слова, где есть хоть одна латинская буква: прочие приведение не трогает.
_WITH_LATIN_RE = re.compile(r"(?<![^\W\d_])(?=[^\W\d_a-zA-Z]*[a-zA-Z])[^\W\d_]+")
_SIGNS_RE = re.compile("[" + "".join(map(chr, _SIGNS)) + "]")


def _sign(match: re.Match[str]) -> str:
    return _SIGNS[ord(match[0])]


_LETTERS_RE = re.compile(r"[^\W\d_]+")
_CYRILLIC_RE = re.compile(r"[а-яА-ЯёЁ]")
#: Перенос слова по слогам: дефис в конце строки внутри ячейки.
_HYPHENATION_RE = re.compile(r"(?<=[^\W\d_])-[ \t]*[\r\n]+\s*(?=[^\W\d_])")


def _unaccented(match: re.Match[str]) -> str:
    """«é» в русском слове — та же «е»: значок снимается, длина не меняется."""
    found = match[0]
    if not _CYRILLIC_RE.search(found):
        return found
    return _ACCENTED_RE.sub(lambda letter: unicodedata.normalize("NFD", letter[0])[0], found)


def _latin_reading(text: str) -> str:
    """Слова из русских и латинских букв вместе — целиком латиницей."""

    def word(match: re.Match[str]) -> str:
        found = match[0]
        return found.translate(_TO_LATIN) if _CYRILLIC_RE.search(found) else found

    return _WITH_LATIN_RE.sub(word, _SIGNS_RE.sub(_sign, text))


def _fold(text: str, *, whole: bool = False) -> str:
    """Текст только для поиска, той же длины. Регистр не трогается — его не различают сами
    шаблоны, а заглавная буква остаётся признаком названия. `whole` переводит в кириллицу и
    слова, целиком набранные двойниками."""
    text = _SIGNS_RE.sub(_sign, text)  # на порядок быстрее str.translate по всей строке
    if _ACCENTED_RE.search(text):
        text = _LETTERS_RE.sub(_unaccented, text)
    if not _LATIN_RE.search(text):
        return text

    def word(match: re.Match[str]) -> str:
        found = match[0]
        if _CYRILLIC_RE.search(found):
            return found.translate(_IN_RUSSIAN_WORD)
        if whole and _LOOK_ALIKE_LETTERS.issuperset(found):
            return found.translate(_LOOK_ALIKE)
        return found

    return _WITH_LATIN_RE.sub(word, text)


def _variants(text: str) -> tuple[str, ...]:
    """Все прочтения: слово из одних двойников может быть и латинским, и русским, а слово из
    букв обоих алфавитов читается и так, и так."""
    if not _LATIN_RE.search(text) and not _ACCENTED_RE.search(text):
        return (_fold(text),)  # без латиницы прочтение одно
    found = [_fold(text), _fold(text, whole=True)]
    if _CYRILLIC_RE.search(text):
        found.append(_latin_reading(text))
    return tuple(dict.fromkeys(found))


def _views(text: str) -> Views:
    """Все виды текста для поиска и, где длина другая, место каждого знака в исходном."""
    views: list[tuple[str, tuple[int, ...] | None]] = []
    for variant in _variants(text):
        views.append((variant, None))
        if not _HYPHENATION_RE.search(variant):
            continue
        cuts = [match.span() for match in _HYPHENATION_RE.finditer(variant)]
        places = [i for i in range(len(variant)) if not any(a <= i < b for a, b in cuts)]
        views.append(("".join(variant[i] for i in places), tuple(places)))
    return tuple(views)


#: Учётный вес памяти представлений на одну сборку, байт.
_VIEWS_LIMIT = 64 * 2**20


class _ViewsMemory:
    """`_views` с памятью на одну сборку. Не поместившееся в предел считается каждый раз,
    сохранённое не вытесняется."""

    def __init__(self, limit: int = _VIEWS_LIMIT) -> None:
        self.weight = 0
        self._limit = limit
        self._stored: dict[str, Views] = {}

    def __call__(self, text: str) -> Views:
        found = self._stored.get(text)
        if found is None:
            found = _views(text)
            # 2 байта на знак; позиция карты переносов — 36 байт, она тяжелее самого текста.
            weight = 2 * len(text) + sum(
                2 * len(view) + 36 * len(places or ()) for view, places in found
            )
            if self.weight + weight <= self._limit:
                self._stored[text] = found
                self.weight += weight
        return found


def _word_key(word: str) -> str:
    return _fold(word).casefold()


def words_of(text: str | None) -> set[str]:
    text = unicodedata.normalize("NFC", text or "")
    return {
        word.casefold() for variant in _variants(text) for word in _WORD_RE.findall(variant)
    }


def _flat(text: str) -> str:
    """Поле одной строки запроса: перевод строки — « / », «|» занят под разделитель полей."""
    pieces = (piece.strip() for piece in _LINE_BREAKS_RE.split(text.replace("|", "/")))
    return " / ".join(piece for piece in pieces if piece)


# --- Замены -----------------------------------------------------------------


@dataclass(frozen=True)
class _Term:
    source: str  # что человек увидит в списке скрытого
    pattern: re.Pattern[str]
    mask: str
    priority: int
    needle: str  # без этой подстроки в `_lowered(text)` шаблон не сработает


_TOKEN_RE = re.compile(r"[^\W\d_]+|\d+")


def _pattern(phrase: str) -> re.Pattern[str] | None:
    """Целым словом, без учёта регистра; ищется по приведённому тексту. Граница по краю —
    того же рода, что край: буква не примыкает к букве, цифра — к цифре."""
    tokens = _TOKEN_RE.findall(phrase)
    if not tokens:
        return None
    body = ""
    for index, token in enumerate(tokens):
        if index:
            digit_edge = token[0].isdigit() != tokens[index - 1][-1].isdigit()
            body += r"[\W_]*" if digit_edge else r"[\W_]+"
        body += re.escape(token)
    before = r"(?<!\d)" if tokens[0][0].isdigit() else r"(?<![^\W\d_])"
    after = r"(?!\d)" if tokens[-1][-1].isdigit() else r"(?![^\W\d_])"
    return re.compile(before + body + after, re.IGNORECASE)


def _phrase_variants(phrase: str) -> tuple[str, ...]:
    """Приведённые написания искомого. Прописными тоже: часть букв — двойники только в
    верхнем регистре."""
    return tuple(dict.fromkeys((*_variants(phrase), _fold(phrase.upper(), whole=True))))


#: Поиск без учёта регистра считает эти буквы одной с «i», а `casefold` — нет.
_DOTLESS = str.maketrans("ıİ", "ii")


def _lowered(text: str) -> str:
    """Буквы, равные для поиска без учёта регистра, равны и здесь: проверено тестом по всему
    Юникоду."""
    return text.translate(_DOTLESS).casefold() if "ı" in text or "İ" in text else text.casefold()


def _needle(phrase: str) -> str:
    """Самый длинный прогон: в найденном он стоит дословно."""
    return _lowered(max(_TOKEN_RE.findall(phrase), key=len))


def _patterns(phrase: str) -> list[re.Pattern[str]]:
    found = (_pattern(variant) for variant in _phrase_variants(phrase))
    return [pattern for pattern in found if pattern]


def _terms(source: str, phrases: Iterable[str], mask: str, priority: int) -> list[_Term]:
    return [
        _Term(source, pattern, mask, priority, _needle(variant))
        for phrase in phrases
        for variant in _phrase_variants(phrase)
        if (pattern := _pattern(variant))
    ]


_QUOTED_RE = re.compile(r"[«\"„“]([^«»\"„“”]+)[»\"”“]")
_PREFIX_RE = re.compile(r"^(?:жк|мфк|мжк|бц)\s+")
_NAME_TOKEN_RE = re.compile(r"[^\W_]+")
#: Очереди, этапы, корпуса и башни в составном названии объекта.
_STAGE_WORDS = frozenset("оч очередь этап этапы корп корпус корпуса стр tr bl жк мфк мжк бц".split())
_ROMAN_RE = re.compile(r"[IVX]+")
#: Обычные слова ведомости: одно такое слово объектом не считается.
_COMMON_NAMES = frozenset(
    "паркинг фасад фасады квартал дом корпус секция башня блок литер стилобат комплекс школа "
    "сад офис офисы отделка благоустройство генподряд подряд работы центр парк объект участок "
    "этап очередь".split()
)


def _core_name(name: str) -> str:
    """Название без чисел, очередей, этапов и кодов корпусов («26 ЗАРЕЧЬЕ», «Tr. 1 KB8b»).
    Слишком короткий или обычный остаток сам по себе не ищется — пустая строка."""
    kept = [
        token
        for token in _NAME_TOKEN_RE.findall(name)
        if not any(char.isdigit() for char in token)
        and _word_key(token) not in _STAGE_WORDS
        and not _ROMAN_RE.fullmatch(token)
    ]
    core = normalize_org_name(" ".join(kept))
    if sum(char.isalpha() for char in core) < 4 or _word_key(core) in _COMMON_NAMES:
        return ""
    return core


def _name_phrases(name: str) -> list[str]:
    """Полное имя, то же без «ЖК» и подобного, то, что взято в кавычки, и без чисел и кодов."""
    full = normalize_org_name(name)
    found = [full, _PREFIX_RE.sub("", full), _core_name(name)]
    found += [normalize_org_name(quoted) for quoted in _QUOTED_RE.findall(name)]
    return [
        phrase for phrase in dict.fromkeys(found) if sum(char.isalpha() for char in phrase) >= 2
    ]


_CAPITAL_WORD_RE = re.compile(r"[^\W\d_]+(?:-[^\W\d_]+)*")


def _address_words(address: str) -> list[str]:
    return [
        word
        for word in _CAPITAL_WORD_RE.findall(address)
        if word[0].isupper() and len(word) >= 5 and _word_key(word) != "москва"
    ]


_LOT_SPLIT_RE = re.compile(r"_|,|\s[-–—]\s")
#: Номер лота — только начинающийся с цифры: в «Лот № Берег» за знаком номера стоит имя.
_LOT_NUMBER_RE = re.compile(r"^\s*лот\s*№\s*(?:\d[\w/-]*)?[.:)]?", re.IGNORECASE)
#: Слова вида работ и этапа, которые отрезаются от имени с обеих сторон.
_LOT_EDGE_RE = re.compile(
    r"гп|смр|жк|мфк|мжк|бц|генподряд\w*|генеральн\w+|подряд\w*|выполнени\w+|работ\w*"
    r"|устройств\w+|по|на|этап\w*|очеред\w+|оч|\d+"
)


def _cut_work_words(name: str, work_types: Sequence[list[str]]) -> str:
    tokens = list(_NAME_TOKEN_RE.finditer(name))
    keys = [_word_key(token[0]) for token in tokens]
    low, high = 0, len(keys)
    before = None
    while before != (low, high):
        before = (low, high)
        for words in work_types:
            if words and low + len(words) <= high and keys[low : low + len(words)] == words:
                low += len(words)
            if words and high - len(words) >= low and keys[high - len(words) : high] == words:
                high -= len(words)
        if low < high and _LOT_EDGE_RE.fullmatch(keys[low]):
            low += 1
        if low < high and _LOT_EDGE_RE.fullmatch(keys[high - 1]):
            high -= 1
    return name[tokens[low].start() : tokens[high - 1].end()] if low < high else ""


_WORKS_RE = re.compile(r"(?<![^\W\d_])работ", re.IGNORECASE)
_ADJECTIVE_WORD_RE = re.compile(r"[а-я]{2,}(?:ые|ие|ых|их|ый|ий|ой|ая|яя|ое|ее|ую|юю)")
#: Так пишут имя, а не описание работ: «ЖК берег», «"берег"».
_NAMED_RE = re.compile(r"(?<!\w)(?:жк|мфк|мжк|бц)(?!\w)|[«\"„“]", re.IGNORECASE)


def _lot_names(lot: str | None, work_types: Iterable[str]) -> list[str]:
    """Имена из строки «Лот №…»: без номера лота, «ЖК» и видов работ. Прилагательное,
    оставшееся от «… работы», — не имя. Остаток со строчной буквы — имя, только если перед
    ним «ЖК» или кавычки, иначе это описание работ."""
    known = [normalize_org_name(_fold(title)).split() for title in work_types]
    names = []
    for piece in _LOT_SPLIT_RE.split(lot or ""):
        body = _LOT_NUMBER_RE.sub("", piece)
        name = _cut_work_words(body, known)
        key = _word_key(normalize_org_name(name))
        if not _WORD_RE.search(key) or key in _COMMON_NAMES:
            continue
        if name[0].islower() and not _NAMED_RE.search(body):
            continue
        cut_works = _WORKS_RE.search(body) and not _WORKS_RE.search(name)
        if cut_works and all(map(_ADJECTIVE_WORD_RE.fullmatch, key.split())):
            continue
        names.append(name)
    return names


#: Слова названий, по которым объект в строке лота не узнаётся.
_COMMON_TITLE_WORDS = frozenset(
    "жилой жилая комплекс квартал дом корпус этап очередь объект лот".split()
)


def _title_words(title: str) -> list[str]:
    """Значимые слова названия: «Nordcity» из «Заречный 1 оч. Nordcity». Коды очередей и
    корпусов, короткие и обычные слова — нет."""
    return [
        token
        for token in _NAME_TOKEN_RE.findall(title)
        if token.isalpha()
        and len(token) >= 3
        and _word_key(token) not in _STAGE_WORDS | _COMMON_NAMES | _COMMON_TITLE_WORDS
        and not _ROMAN_RE.fullmatch(token)
    ]


def _object_terms(title: str, priority: int) -> list[_Term]:
    """Имя известного базе объекта: целиком и по значимым словам. Обычные слова — закрытый
    список, а не частота в сметах: новая смета не должна менять отпечатки проверенных частей."""
    return _terms(title, [*_name_phrases(title), *_title_words(title)], _OBJECT, priority)


#: Точечное имя («ТЫ.К»).
_DOTTED_RE = re.compile(r"[^\W\d_]+(?:\.[^\W\d_]+)+")


@dataclass(frozen=True)
class TitleNames:
    """Что называют объекты: слова названий и написания, которые по длине в незнакомые слова
    не попали бы (короткие и точечные)."""

    words: frozenset[str]
    spellings: frozenset[str]


def title_names(db: Session) -> TitleNames:
    """Читается заново на каждый ответ: новое название действует сразу."""
    words: set[str] = set()
    found: set[str] = set()
    for title in map(_clean, db.scalars(sa.select(ObjectModel.title))):
        words.update(words_of(title))
        found.update(_DOTTED_RE.findall(title))
        found.update(
            token
            for token in _NAME_TOKEN_RE.findall(_DOTTED_RE.sub(" ", title))
            if len(token) == 2
            and token.isalpha()
            and token.isupper()
            and _word_key(token) not in _STAGE_WORDS
            and not _ROMAN_RE.fullmatch(token)
        )
    return TitleNames(frozenset(words), frozenset(found))


def customer_names(settings: Settings) -> list[str]:
    return [name.strip() for name in settings.SHEET_CHECK_CUSTOMER_NAMES.split(",") if name.strip()]


def customer_masked(settings: Settings) -> bool:
    """Есть ли чем заменять имя заказчика. Без этого текст не подтверждают, не захватывают и
    не выгружают: имя есть во всех сметах, и среди незнакомых слов его не видно."""
    return any(
        _patterns(phrase) for name in customer_names(settings) for phrase in _name_phrases(name)
    )


def hidden_key(word: str) -> str:
    """Одно и то же скрытое слово в любом регистре и с любыми знаками между частями."""
    return " ".join(_word_key(token) for token in _TOKEN_RE.findall(word))


def word_occurs(word: str, rows: Sequence[SheetRow]) -> bool:
    patterns = _patterns(word)
    return any(
        pattern.search(view)
        for row in rows
        for text in (row.title, row.unit, row.comment)
        if text
        for view, _ in _views(_clean(text))
        for pattern in patterns
    )


def _replacements(db: Session, check: SheetCheck, settings: Settings) -> list[_Term]:
    terms: list[_Term] = []
    if check.object_id is not None:
        obj = db.get(ObjectModel, check.object_id)
        if obj is not None:
            terms += _object_terms(obj.title, 0)
            for word in _address_words(obj.address):
                terms += _terms(word, [word], _ADDRESS, 1)
    for name in customer_names(settings):
        terms += _terms(name, _name_phrases(name), _CUSTOMER, 2)
    work_types = db.scalars(sa.select(WorkType.title)).all()
    for name in _lot_names(check.layout.get("lot"), work_types):
        terms += _terms(name, _name_phrases(name), _OBJECT, 3)
    if check.object_id is None:  # объект не выбран, но узнан по строке лота
        for object_id in sorted(own_objects(db, check)):
            terms += _object_terms(db.get(ObjectModel, object_id).title, 3)
    for word in check.hidden_words:
        terms += _terms(word, [word], _HUMAN, 4)
    return terms


def _replace(
    text: str,
    terms: Sequence[_Term],
    found: set[str],
    views_of: Callable[[str], Views] = _views,
) -> str:
    """Все замены по местам исходного текста за один проход; пересекающиеся места сливаются
    в одно, и метку даёт старший источник. `found` пополняется сработавшими."""
    spans = []
    views = [(view, places, _lowered(view)) for view, places in views_of(text)]
    for term, (view, places, low) in itertools.product(terms, views):
        if term.needle not in low:
            continue
        for match in term.pattern.finditer(view):
            start, end = match.start(), match.end()
            if places is not None:
                start, end = places[start], places[end - 1] + 1
            # Кавычка, открытая внутри найденного, уходит вместе с ним: «ЖК «Берег».
            for left, right in (("«", "»"), ('"', '"')):
                inside = text[start:end].count(left)
                unclosed = inside % 2 if left == right else inside > text[start:end].count(right)
                if unclosed and text[end : end + 1] == right:
                    end += 1
            spans.append((start, end, term.priority, term.mask))
            found.add(term.source)
    merged: list[tuple[int, int, int, str]] = []
    for start, end, priority, mask in sorted(spans):
        if merged and start < merged[-1][1]:
            last = merged[-1]
            best = min((last[2], last[3]), (priority, mask))
            merged[-1] = (last[0], max(last[1], end), *best)
        else:
            merged.append((start, end, priority, mask))
    result, position = [], 0
    for start, end, _, mask in merged:
        result += [text[position:start], mask]
        position = end
    return "".join([*result, text[position:]])


# --- Признаки ---------------------------------------------------------------

_STREET = r"(?:проспект|шоссе|переул|набережн|бульвар|улиц)"
_SHORT_STREET = r"(?:пр-т|пр-кт|б-р)"
_ADJECTIVE = r"\b[А-ЯЁ][А-Яа-яЁё-]{1,40}(?i:ий|ый|ой|ая|ое|яя|ее|ей|ую|ом)\s+"
_ORG_FORM = r"(?<![\w-])(?i:ООО|ПАО|ЗАО|ОАО|АО|ТОО|ИП|СЗ|ГК)"
_MASK_WORDS = "|".join(re.escape(mask) for mask in MASKS)

# Основы и обозначения — без учёта регистра; заглавная буква названия значима. Повторы перед
# обязательным знаком ограничены: иначе длинная строка без него перебиралась бы квадратично.
#: Без какой подстроки шаблон не сработает (в тексте без учёта регистра): проверить её на
#: порядок дешевле, чем искать шаблоном.
_DIGITS = tuple("0123456789")
_STREETS = ("проспект", "шоссе", "переул", "набережн", "бульвар", "улиц")
_SHORT_STREETS = ("пр-т", "пр-кт", "б-р")
_FORMS = ("ооо", "пао", "зао", "оао", "ао", "тоо", "ип", "сз", "гк")

_MARKS: tuple[tuple[str, tuple[str, ...], str], ...] = (
    ("email", ("@",), r"[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}"),
    ("link", ("http", "www."), r"(?i:https?://|\bwww\.)\S"),
    ("link", (".",), r"(?<![\w@.-])(?i:[a-z0-9-]{2,63}\.(?:ru|com|org|net|su|online|site|pro|info|biz|shop|store|moscow))"
     r"(?![\w-])"),
    ("link", (".рф",), r"(?<![\w@.-])(?i:[а-яё0-9-]{2,63}\.рф)(?![\w-])"),
    ("phone", ("+7",), r"\+7[\s(-]*\d{3}[\s)-]*\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)"),
    ("phone", ("8",), r"(?<!\w)(?<!\d[.,/-])8[\s(-]*\d{3}[\s)-]*\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)"),
    ("phone", ("(",), r"\(\d{3,5}\)\s*\d{1,3}[\s-]\d{2}[\s-]\d{2}(?!\d)"),
    ("inn", ("инн", "кпп"), r"(?i:\b(?:ИНН|КПП)\b)(?:\W{0,5}\d|[^\d|]{0,20}\d{10})"),
    ("ogrn", ("огрн",), r"(?i:\bОГРН(?:ИП)?\b)(?:\W{0,5}\d|[^\d|]{0,20}\d{13})"),
    (
        "account",
        ("/с", "сч", "бик"),
        r"(?i:\b[рк]/сч?\b|\b(?:расч[её]тный|корреспондентский|лицевой)\s+сч[её]т\w{0,3}|\bБИК\b)"
        r"\W{0,5}(?:№\s*)?\d",
    ),
    ("account", ("сч",), r"(?i:\bсч[её]т\w{0,3})\W{0,3}(?:№\s*)?\d{10}"),
    ("account", _DIGITS, r"(?<!\d)\d{20}(?!\d)"),
    (
        "address",
        ("ул.", "наб.", "вл.", "пр-д.", "просп.", "бул."),
        r"(?<![\w-])(?i:ул|наб|вл|пр-д|просп|бул)\.\s*[А-ЯЁ0-9]",
    ),
    ("address", ("ул",), r"(?<![\w-])(?i:ул)\s+[А-ЯЁ][А-Яа-яЁё]"),
    ("address", ("ул",), _ADJECTIVE + r"(?i:ул)(?![\w-])"),
    ("address", ("пер.", "ш."), r"(?<![\w-])(?i:пер|ш)\.\s*[А-ЯЁ]"),
    ("address", _SHORT_STREETS, rf"(?<![\w-])(?i:{_SHORT_STREET})\.?\s*[А-ЯЁ0-9]"),
    (
        # Название — не короче двух букв или инициал с точкой: «УЛИЦ И ПРОЕЗДОВ» не адрес.
        "address",
        _STREETS,
        rf"\b(?i:{_STREET}[а-яё]{{0,8}})\s+(?:[«\"]|\d+(?i:-?[а-яё]{{1,2}})?\s+)?"
        r"[А-ЯЁ](?:\.|[А-Яа-яЁё])",
    ),
    (
        "address",
        (*_STREETS, *_SHORT_STREETS),
        _ADJECTIVE + rf"(?i:{_STREET}[а-яё]{{0,8}}|{_SHORT_STREET})",
    ),
    # Пропускается только одна замена в кавычках целиком: «[объект]».
    (
        "organization",
        _FORMS,
        _ORG_FORM + rf"\s*[«\"'„“](?!\s*(?:{_MASK_WORDS})\s*[»\"'“”])",
    ),
    (
        "organization",
        _FORMS,
        r"(?<![\w-])(?i:ООО|ПАО|ЗАО|ОАО|ИП)\s+"
        rf"(?:[А-ЯЁA-Z]|(?:{_MASK_WORDS})[\s-]*[А-ЯЁA-Z])",
    ),
    (
        "money",
        ("руб", "rub", "₽"),
        r"\d\s*(?i:(?:(?:тыс|млн|млрд)\.?\s*)?(?:₽|руб(?:\.|л(?:ей|я|ь))?(?![а-яё])|RUB\b))",
    ),
    ("money", ("₽",), r"₽\s*\d"),
    ("link", ("t.me/",), r"(?<![\w.-])(?i:t\.me)/\w"),
    # Счёт, записанный группами по четыре цифры.
    ("account", ("сч",), r"(?i:\bсч[её]т\w{0,3})\W{0,3}(?:№\s*)?\d{4}(?:[ -]\d{4}){3,}"),
    # «АО Ромашка»: слово с большой буквы и строчными, чтобы не задеть «АО-2».
    ("organization", ("ао",), r"(?<![\w-])(?i:АО)\s+[А-ЯЁA-Z][а-яёa-z]"),
    (
        # Замена в кавычках, а за ними название продолжается: «ООО «[объект]» Девелопмент».
        "organization",
        _FORMS,
        _ORG_FORM + rf"\s*[«\"'„“]\s*(?:{_MASK_WORDS})\s*[»\"'“”][\s-]*[А-ЯЁA-Z][а-яёa-z]",
    ),
    (
        "address",
        ("проезд",),
        r"(?<![\w-])(?<!(?i:пожарный) )(?<!(?i:пожарном) )(?<!(?i:пожарному) )"
        r"(?<!(?i:пожарного) )(?<!(?i:пожарным) )(?i:проезд)(?:а|у|е|ом)?\s+"
        r"(?:[А-ЯЁ][а-яё]|[А-ЯЁ]{1,40}(?:ОЙ|ЫЙ|ИЙ)(?![А-Яа-яЁё]))",
    ),
    ("money", ("руб",), r"(?i:\bруб)\.?\s*\d"),
    ("money", ("р.",), r"(?:\d{3}|\d \d{3})\s*(?i:р)\.(?!\s*п\.)(?![а-яё])"),
    ("tender_number", ("-ту",), r"(?<![\d./-])\d{2,4}-(?i:ТУ)(?!\w)"),
)
_MARK_PATTERNS = tuple(
    (code, needles, re.compile(pattern)) for code, needles, pattern in _MARKS
)


def find_marks(text: str, views_of: Callable[[str], Views] = _views) -> tuple[str, ...]:
    """Признаки реквизитов и адресов в тексте (дизайн §7, шаг 2)."""
    views = [(view, view.casefold()) for view, _ in views_of(text)]
    found: dict[str, None] = {}
    # Обычными циклами: генераторы на каждой паре «шаблон — вид» стоили секунду на ведомость.
    for code, needles, pattern in _MARK_PATTERNS:
        if code in found:
            continue
        for view, low in views:
            for needle in needles:
                if needle in low:
                    if pattern.search(view):
                        found[code] = None
                    break
    return tuple(found)


# --- Словарь ----------------------------------------------------------------


@dataclass(frozen=True)
class _Lookup:
    """Словарь приватности, приведённый тем же способом, что и текст. Находит исходные записи."""

    dictionary: PrivacyDictionary
    originals: Mapping[PrivacyEntry, frozenset[Entry]]
    runs: Mapping[PrivacyEntry, tuple[str, ...]]  # прогоны букв и цифр каждой записи

    def narrowed(
        self, texts: Sequence[str], views_of: Callable[[str], Views] = _views
    ) -> _Lookup:
        """Только записи, все прогоны которых есть где-то в тексте: точный поиск по всему
        словарю шёл бы секунды. Отбор не может потерять совпадение: шаблон поиска содержит
        каждый прогон дословно, а `scan_texts` меняет лишь регистр, кавычки и пробелы."""
        joined = "\n".join(view for text in texts for view, _ in views_of(text)).casefold()
        entries = tuple(
            entry
            for entry in self.dictionary.entries
            if all(run in joined for run in self.runs[entry])
        )
        return _Lookup(
            PrivacyDictionary(entries, self.dictionary.digest), self.originals, self.runs
        )

    def find(
        self, texts: Sequence[str], views_of: Callable[[str], Views] = _views
    ) -> list[Entry]:
        dictionary = self.narrowed(texts, views_of).dictionary
        if not dictionary.entries:
            return []
        views = [view for text in texts for view, _ in views_of(text)]
        found: set[Entry] = set()
        for match in scan_texts(dictionary, views, "sheet"):
            found |= self.originals[PrivacyEntry(match.kind, match.text)]
        return sorted(found)


def _lookup(dictionary: PrivacyDictionary) -> _Lookup:
    originals: dict[PrivacyEntry, set[Entry]] = {}
    for entry in dictionary.entries:
        for variant in _phrase_variants(entry.text):
            folded = PrivacyEntry(entry.kind, variant.casefold())
            originals.setdefault(folded, set()).add((entry.kind, entry.text))
    entries = tuple(sorted(originals, key=lambda entry: (entry.kind, entry.text)))
    return _Lookup(
        PrivacyDictionary(entries, dictionary.digest),
        {entry: frozenset(found) for entry, found in originals.items()},
        {entry: tuple(_TOKEN_RE.findall(entry.text)) for entry in entries},
    )


#: Учётный вес запаса ответов на одну ведомость, байт.
_CHECKS_LIMIT = 16 * 2**20


class Checks:
    """Ответы проверки по точному тексту: свои для этой сборки и запас от прошлой.

    Признаки зависят только от текста, записи словаря — от текстов и самого словаря, поэтому
    готовый ответ не может отличаться от нового. Хранится лишь то, что понадобилось последней
    сборке; не поместившееся в предел проверяется каждый раз. Одна сборка за раз."""

    def __init__(self, limit: int = _CHECKS_LIMIT) -> None:
        self.weight = 0
        self._limit = limit
        self._digest: str | None = None
        self._marks: dict[str, tuple[str, ...]] = {}
        self._entries: dict[tuple[str, ...], tuple[Entry, ...]] = {}
        self.finish()

    def start(self, lookup: _Lookup, views_of: Callable[[str], Views]) -> None:
        same = self._digest == lookup.dictionary.digest
        self._old_marks = self._marks
        self._old_entries = self._entries if same else {}
        self._marks, self._entries, self.weight = {}, {}, 0
        self._digest = lookup.dictionary.digest
        self._lookup, self._views_of = lookup, views_of

    def finish(self) -> None:
        """Прошлый запас и словарь больше не нужны."""
        self._old_marks: Mapping[str, tuple[str, ...]] = {}
        self._old_entries: Mapping[tuple[str, ...], tuple[Entry, ...]] = {}
        self._lookup: _Lookup | None = None
        self._narrowed: _Lookup | None = None
        self._views_of: Callable[[str], Views] = _views
        self._expected: frozenset[tuple[str, ...]] = frozenset()

    def expect(self, units: Iterable[tuple[str, ...]]) -> None:
        """Общий отбор записей для единиц, ответа на которые нет."""
        self._expected = frozenset(
            unit for unit in units if unit not in self._entries and unit not in self._old_entries
        )
        self._narrowed = self._lookup.narrowed(
            [text for unit in self._expected for text in unit], self._views_of
        )

    def _fits(self, texts: Iterable[str]) -> bool:
        weight = 200 + sum(2 * len(text) for text in texts)
        if self.weight + weight > self._limit:
            return False
        self.weight += weight
        return True

    def marks(self, text: str) -> tuple[str, ...]:
        found = self._marks.get(text)
        if found is None:
            found = self._old_marks.get(text)
            if found is None:
                found = find_marks(text, self._views_of)
            if self._fits((text,)):
                self._marks[text] = found
        return found

    def entries(self, texts: tuple[str, ...]) -> tuple[Entry, ...]:
        found = self._entries.get(texts)
        if found is None:
            found = self._old_entries.get(texts)
            if found is None:
                # Отобранное для других текстов здесь потеряло бы совпадение.
                lookup = self._narrowed if texts in self._expected else self._lookup
                found = tuple(lookup.find(texts, self._views_of))
            if self._fits(texts):
                self._entries[texts] = found
        return found


def _rows_hash(rows: Sequence[OutgoingRow], shown: Mapping[int, ShownRow]) -> str:
    """Отпечаток точного текста строк: что в них увидел администратор."""
    texts = [
        [row.kind, row.number, shown[row.row_no].title, shown[row.row_no].unit,
         shown[row.row_no].comment]
        for row in rows
    ]
    return hashlib.sha256(json.dumps(texts, ensure_ascii=False).encode("utf-8")).hexdigest()


# --- Последняя проверка -----------------------------------------------------


def _scanned(line: str) -> tuple[str, str, str]:
    """Что проверяется в строке тела: поля без номера и количества — словарём и признаками
    (числа программы не должны совпадать с номером договора); поля с количеством одной
    строкой — признаками; название с комментарием подряд — и тем и другим."""
    _, kind, title, unit, quantity, comment = line.split("|")
    return (
        "|".join((kind, title, unit, comment)),
        " ".join(value for value in (title, unit, quantity, comment) if value),
        f"{title} {comment}".strip(),
    )


def _blocked(
    parts: Sequence[SheetPart],
    checks: Checks,
    released: Mapping[Entry, frozenset[int]],
    section_names: Mapping[int, str],
) -> tuple[frozenset[str], frozenset[int], dict[str, HeaderBlock]]:
    """Признаки и словарь по всему телу, кроме инструкции: отпечатки частей, которые не
    прошли, строки, на которых нашлось, и причины по заголовку. Отпущенная запись
    допускается только в тех строках, которые видел администратор."""
    scanned = [[_scanned(line) for line in part.lines] for part in parts]
    bodies = [
        "\n".join([part.header, *(words for words, _, _ in lines)])
        for part, lines in zip(parts, scanned, strict=True)
    ]
    checks.expect(
        [
            *((part.header,) for part in parts),
            *((body,) for body in bodies),
            *((words, glued) for lines in scanned for words, _, glued in lines),
        ]
    )
    blocked: set[str] = set()
    bad_rows: set[int] = set()
    headers: dict[str, HeaderBlock] = {}
    for part, lines, body in zip(parts, scanned, bodies, strict=True):
        rows = set()
        for row_no, (words, full, glued) in zip(part.row_nos, lines, strict=True):
            unreleased = any(
                row_no not in released.get(entry, ())
                for entry in checks.entries((words, glued))
            )
            if unreleased or any(map(checks.marks, (words, full, glued))):
                rows.add(row_no)
        marks = checks.marks(part.header)
        entries = []
        for entry in checks.entries((part.header,)):
            header = part.header
            for row_no in released.get(entry, ()):
                if name := section_names.get(row_no):
                    header = header.replace(name, "§")
            if entry in checks.entries((header,)):
                entries.append(entry)
        if not (rows or marks or entries):
            # Найдено только в теле целиком, на стыке: причина та же, что у заголовка.
            marks = checks.marks(body)
            entries = [e for e in checks.entries((body,)) if e not in released]
        if marks or entries:
            headers[part.request_hash] = HeaderBlock(marks, tuple(entries))
        if rows or marks or entries:
            blocked.add(part.request_hash)
            bad_rows |= rows
    return frozenset(blocked), frozenset(bad_rows), headers


# --- Сборка -----------------------------------------------------------------


def _article_depth(article: str | None) -> int:
    match = re.match(r"\s*(\d+(?:\.\d+)*)", article or "")
    return len(match[1].split(".")) if match else 0


def _number(row: SheetRow) -> str | None:
    number = (row.number or "").strip()
    return number if _NUMBER_RE.fullmatch(number) else None


def own_objects(db: Session, check: SheetCheck) -> frozenset[int]:
    """Объект ведомости, а без него — те, чьё имя есть в строке «Лот №…»."""
    if check.object_id is not None:
        return frozenset({check.object_id})
    lot = words_of(check.layout.get("lot"))
    if not lot:
        return frozenset()
    return frozenset(
        object_id
        for object_id, title in db.execute(sa.select(ObjectModel.id, ObjectModel.title))
        if words_of(title) - _COMMON_TITLE_WORDS & lot
    )


def build_outgoing(
    db: Session, check: SheetCheck, *, settings: Settings, checks: Checks | None = None
) -> Outgoing:
    """Всё, что уходит по ведомости сейчас: строки, части и то, что не уходит и почему.
    `checks` — запас ответов от прошлой сборки, на результат не влияет."""
    views_of = _ViewsMemory()  # только на эту сборку
    source = rows_from_json(check.rows)
    by_row = {row.row_no: row for row in source}
    terms = _replacements(db, check, settings)

    hidden: dict[str, list[int]] = {}
    masks: dict[str, str] = {}
    for term in terms:  # по старшинству источников: сначала найденное программой
        hidden.setdefault(term.source, [])
        masks.setdefault(term.source, term.mask)
    for word in check.hidden_words:  # и без единой строки: его можно вернуть
        hidden.setdefault(word, [])
        masks.setdefault(word, _HUMAN)

    replaced: dict[int, tuple[str, str, str]] = {}
    shown: dict[int, ShownRow] = {}
    for row in source:
        found: set[str] = set()
        texts = tuple(
            _replace(_clean(text), terms, found, views_of)
            for text in (row.title, row.unit, row.comment)
        )
        for word in found:
            hidden[word].append(row.row_no)
        replaced[row.row_no] = texts
        title, unit, comment = (_flat(text) for text in texts)
        shown[row.row_no] = ShownRow(title, unit or None, comment or None)

    # И с переводами строк, и склеенное: признак ловится при любом из двух написаний.
    fields = {
        row_no: tuple(
            text
            for pair in zip(texts, (_flat(t) for t in texts), strict=True)
            for text in dict.fromkeys(pair)
            if text
        )
        for row_no, texts in replaced.items()
    }
    checks = checks or Checks()
    checks.start(_lookup(build_privacy_dictionary(db)), views_of)
    checks.expect(fields.values())

    def outgoing_row(row: SheetRow, *, sent: bool) -> OutgoingRow:
        text = shown[row.row_no]
        return OutgoingRow(
            row_no=row.row_no,
            kind=row.kind,
            number=_number(row),
            title=text.title if sent else None,
            unit=text.unit if sent else None,
            quantity=number_text(row.quantity) if sent and row.quantity is not None else None,
            comment=text.comment if sent else None,
            sent=sent,
            level=row.level,
            parent=row.parent,
            starts_part=row.kind == "section" and _article_depth(row.article) == 1,
        )

    entries_of = {row_no: checks.entries(texts) for row_no, texts in fields.items()}
    with_entry: dict[Entry, list[OutgoingRow]] = {}
    for row in source:
        for entry in entries_of[row.row_no]:
            with_entry.setdefault(entry, []).append(outgoing_row(row, sent=False))

    stored = {
        (record.entry_kind, record.entry_text): record
        for record in db.scalars(
            sa.select(SheetDictionaryRelease)
            .where(SheetDictionaryRelease.check_id == check.id)
            .execution_options(populate_existing=True)
        )
    }
    releasable: dict[Entry, Releasable] = {}
    for entry, matched in with_entry.items():
        rows_hash = _rows_hash(matched, shown)
        record = stored.get(entry)
        releasable[entry] = Releasable(
            row_nos=tuple(row.row_no for row in matched),
            rows_hash=rows_hash,
            released=record is not None
            and record.revision == check.revision
            and record.rows_hash == rows_hash,
        )
    released = {
        entry: frozenset(found.row_nos)
        for entry, found in releasable.items()
        if found.released
    }

    skipped = {json.dumps(item, ensure_ascii=False) for item in check.skipped_rows}
    held: list[Held] = []
    rows: list[OutgoingRow] = []
    for row in source:
        marks = tuple(
            dict.fromkeys(code for text in fields[row.row_no] for code in checks.marks(text))
        )
        entry = next((e for e in entries_of[row.row_no] if e not in released), None)
        if marks:
            held.append(Held(row.row_no, "mark", ", ".join(marks), None))
        elif entry:
            held.append(Held(row.row_no, "dictionary", entry[1], entry))
        elif json.dumps(row_composition(row, by_row), ensure_ascii=False) in skipped:
            held.append(Held(row.row_no, "skipped", "", None))
        rows.append(outgoing_row(row, sent=not (held and held[-1].row_no == row.row_no)))

    parts = build_parts(rows, settings=settings)
    names = {
        row.row_no: f"{row.number} {row.title}" if row.number else row.title
        for row in rows
        if row.kind == "section" and row.sent
    }
    blocked_parts, blocked_rows, header_blocks = _blocked(parts, checks, released, names)
    return Outgoing(
        rows=tuple(rows),
        parts=parts,
        held=tuple(held),
        hidden={
            word: tuple(found)
            for word, found in hidden.items()
            if found or word in check.hidden_words
        },
        blocked_parts=blocked_parts,
        shown=shown,
        masks=masks,
        releasable=releasable,
        blocked_rows=blocked_rows,
        header_blocks=header_blocks,
        broken=replaced,
    )


def sendable_part(outgoing: Outgoing, request_hash: str) -> SheetPart | None:
    """Часть, которую можно отправить: она есть в нынешней сборке под этим отпечатком и
    прошла последнюю проверку тела. Иначе None."""
    if request_hash in outgoing.blocked_parts:
        return None
    return next((part for part in outgoing.parts if part.request_hash == request_hash), None)


# --- Незнакомые слова -------------------------------------------------------


class UnfamiliarWord(NamedTuple):
    rows: tuple[int, ...]
    spellings: tuple[str, ...]  # все написания слова в этих строках, как в тексте


def unfamiliar_words(
    rows: Sequence[OutgoingRow], known: frozenset[str], spellings: frozenset[str] = frozenset()
) -> Mapping[str, UnfamiliarWord]:
    """Слова с большой буквы и латиницей из отправляемых строк, которых нет в `known`, и
    написания из `spellings` (названия объектов) любой длины."""
    found: dict[str, list[int]] = {}
    written: dict[str, str] = {}
    forms: dict[str, dict[str, None]] = {}
    for row in rows:
        if not row.sent:
            continue
        for text in (row.title, row.unit, row.comment):
            text = text or ""
            for mask in MASKS:
                text = text.replace(mask, " ")
            for word in _WORD_RE.findall(text):
                key = _word_key(word)
                if key in known:
                    continue
                if word[0].isupper() or _LATIN_RE.search(word):
                    written.setdefault(key, word)
                forms.setdefault(key, {})[word] = None
                numbers = found.setdefault(key, [])
                if not numbers or numbers[-1] != row.row_no:
                    numbers.append(row.row_no)
    result = {
        word: UnfamiliarWord(tuple(found[key]), tuple(forms[key])) for key, word in written.items()
    }
    for spelling in sorted(spellings):
        # Точечное имя — в любом регистре, двухбуквенное — только как в названии.
        pattern = re.compile(
            rf"(?<![^\W\d_]){re.escape(_fold(spelling))}(?![^\W\d_])",
            re.IGNORECASE if "." in spelling else 0,
        )
        places = [
            (row.row_no, text[match.start() : match.end()])  # `_fold` длины не меняет
            for row in rows
            if row.sent
            for text in (row.title, row.unit, row.comment)
            if text
            for match in pattern.finditer(_fold(text))
        ]
        if places:
            numbers, texts = zip(*places, strict=True)
            result[spelling] = UnfamiliarWord(
                tuple(dict.fromkeys(numbers)), tuple(dict.fromkeys(texts))
            )
    return result
