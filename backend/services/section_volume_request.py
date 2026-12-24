"""Запрос главного объёма к модели и разбор ответа. Чистый модуль без базы.

Один запрос — пара «смета × статья». В теле нет цен, сумм, подрядчиков, объектов,
договоров и объёма заказчика; названия лотов и вышестоящих разделов заменены номерами
места.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from config import Settings
from services.section_kinds import KindSpec
from services.section_rows import SectionRow, canonical_number, row_volume

#: Растёт при смене текста инструкции или раскладки строк; входит в отпечаток запроса.
PROMPT_VERSION: int = 1

#: Значения раздела в ответе кроме названий видов.
SECTION_OTHER = "прочее"
SECTION_UNCLEAR = "не ясно"

#: Наименование строки длиннее обрезается.
_TITLE_LIMIT = 220

_UNIT_DISPLAY = {
    "M3": "м³", "M2": "м²", "M": "м", "TON": "т", "PCS": "шт", "SET": "компл", "MON": "мес",
}

_INTRO = (
    "Ты — инженер-сметчик. Ниже строки одной статьи сметы на нулевой цикл: номер, "
    "наименование, единица, объём участника («—» — объёма нет, работа не предлагается). "
    "Строки сгруппированы по разделам."
)

_PLACE_NOTE = (
    "В скобках у раздела — его место в смете: общее начало номера значит общий "
    "вышестоящий раздел."
)

_TASK = """Сделай две вещи.
1. Каждому разделу S назначь вид: один из названных, "прочее" (раздел точно о другой работе) или "не ясно".
2. Для каждого вида назови строки, из которых складывается его главный объём: группа — один участок, в ней номер строки, дающей объём. Ничего не считай, только ссылайся на номера. Если единица требует деления на толщину, укажи толщину в мм и откуда она взята (номер раздела S… или номер строки). Если объёма нет или определить нельзя, groups пустой, а в reason причина.

Ответ только JSON: {"sections": {"S1": "вид"}, "kinds": {"вид": {"groups": [{"row": 1, "thickness_mm": null, "thickness_from": null}], "reason": "до 30 слов"}}}"""

_KINDS_HEADER = "Виды разделов и их главный объём:\n"
#: Название вида в строке списка видов и номер раздела в заголовке — для разбора тела.
_KIND_LINE_RE = re.compile(r'^- "(.*?)", единица ', re.MULTILINE)
_SECTION_LINE_RE = re.compile(r"^Раздел S(\d+)", re.MULTILINE)

#: Строка работы в теле: порядковый номер впереди и объём (или «—») в конце.
_ROW_LINE_RE = re.compile(r"^\d+\. (.*) \| (?:—|\d+(?:\.\d+)?)$", re.MULTILINE)

#: Блоки ```` ``` ```` ответа, с меткой `json` или без.
_FENCE_RE = re.compile(r"^[ \t]*```(?:json)?[ \t]*\n(.*?)\n[ \t]*```", re.DOTALL | re.IGNORECASE | re.MULTILINE)


@dataclass(frozen=True)
class SectionRequest:
    work_category_id: int
    body: dict
    request_hash: str
    #: `position_item_id` по номеру строки запроса (строка 1 — нулевой элемент).
    row_ids: tuple[int, ...]
    #: Глава по номеру раздела S… (S1 — нулевой элемент).
    chapter_ids: tuple[int, ...]
    #: Всё из сметы и видов, что попало в тело, — сверяется со словарём приватности.
    texts: tuple[str, ...]


@dataclass(frozen=True)
class AnswerGroup:
    row: int
    thickness_mm: int | None
    thickness_from: str | None


@dataclass(frozen=True)
class SectionAnswer:
    #: "S1" → название вида, «прочее» или «не ясно».
    sections: Mapping[str, str]
    #: Название вида → группы главного объёма.
    groups: Mapping[str, tuple[AnswerGroup, ...]]
    reasons: Mapping[str, str]


class AnswerShapeError(ValueError):
    """Ответ модели не той формы: попытка неудачна."""


def _collapse(text: str) -> str:
    return " ".join(text.split())


def place_labels(rows: Sequence[SectionRow]) -> Mapping[int, str]:
    """Номер места каждой главы запроса; пусто — структуру видно по путям.

    Места нужны, когда главы лежат в разных лотах или под разными вышестоящими
    разделами либо две главы неразличимы по месту и пути.
    """
    chapters: dict[int, SectionRow] = {}
    for row in rows:
        chapters.setdefault(row.chapter_item_id, row)
    children: dict[tuple, dict] = {}
    labels: dict[int, str] = {}
    places: set[tuple] = set()
    by_path: dict[tuple, set[int]] = {}
    for chapter_id, row in chapters.items():
        chain = (row.lot_key, *row.chapter_chain)
        numbers = []
        for depth, node in enumerate(chain):
            siblings = children.setdefault(chain[:depth], {})
            numbers.append(siblings.setdefault(node, len(siblings) + 1))
        labels[chapter_id] = ".".join(map(str, numbers))
        top = len(chain) - len(row.path)
        place = chain[:top]
        places.add(place)
        titles = tuple(_collapse(title) for title in row.path)
        for depth in range(len(titles)):
            by_path.setdefault((place, titles[: depth + 1]), set()).add(chain[top + depth])
    if len(places) > 1 or any(len(found) > 1 for found in by_path.values()):
        return labels
    return {}


def build_request(
    rows: Sequence[SectionRow], kinds: Sequence[KindSpec], *, settings: Settings
) -> SectionRequest:
    """Тело запроса по строкам одной статьи в порядке сметы и всем её видам."""
    kinds = sorted(kinds, key=lambda k: (k.sort_order, k.id))
    labels = place_labels(rows)
    texts: list[str] = []

    def sent(text: str) -> str:
        texts.append(text)
        return text

    kind_lines = [
        f'- "{sent(_collapse(k.title))}", единица {sent(_collapse(k.unit_label))}: '
        f"{sent(_collapse(k.description))}"
        for k in kinds
    ]
    chapter_ids: list[int] = []
    lines: list[str] = []
    previous: int | None = None
    for number, row in enumerate(rows, 1):
        chapter = row.chapter_item_id
        place = f" [место {labels[chapter]}]" if labels else ""
        if chapter not in chapter_ids:
            chapter_ids.append(chapter)
            path = " / ".join(sent(_collapse(title)) for title in row.path)
            lines.append(f"\nРаздел S{len(chapter_ids)}{place}: {path}")
        elif chapter != previous:
            lines.append(f"\nРаздел S{chapter_ids.index(chapter) + 1}{place} (продолжение)")
        previous = chapter
        volume = row_volume(row)
        unit = _UNIT_DISPLAY.get(row.unit_code, row.unit_code or "—")
        title = sent(_collapse(row.title)[:_TITLE_LIMIT])
        shown = "—" if volume is None else canonical_number(volume)
        lines.append(f"{number}. {title} | {unit} | {shown}")

    parts = [_INTRO]
    if labels:
        parts.append(_PLACE_NOTE)
    parts.append(_KINDS_HEADER + "\n".join(kind_lines))
    parts.append(_TASK)
    parts.append("\n".join(lines))
    body = {
        "model": settings.SECTION_VOLUME_MODEL,
        "temperature": 0,
        "max_tokens": settings.SECTION_VOLUME_MAX_TOKENS,
        "reasoning": {"effort": settings.SECTION_VOLUME_REASONING_EFFORT},
        "usage": {"include": True},
        "messages": [{"role": "user", "content": "\n\n".join(parts)}],
    }
    canonical = json.dumps(
        {"prompt_version": PROMPT_VERSION, "body": body},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    )
    return SectionRequest(
        work_category_id=kinds[0].work_category_id,
        body=body,
        request_hash=hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
        row_ids=tuple(row.position_item_id for row in rows),
        chapter_ids=tuple(chapter_ids),
        texts=tuple(dict.fromkeys(texts)),
    )


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _group(raw: object) -> AnswerGroup:
    if not isinstance(raw, dict) or not _is_int(raw.get("row")):
        raise AnswerShapeError("группа без целого номера строки")
    thickness = raw.get("thickness_mm")
    if thickness is not None and not _is_int(thickness):
        raise AnswerShapeError("толщина — не целое число")
    source = raw.get("thickness_from")
    if _is_int(source) or isinstance(source, float):
        # Нецелое число не опознается как номер, и ответ окажется несобранным.
        source = str(source)
    if source is not None and not isinstance(source, str):
        raise AnswerShapeError("источник толщины — не строка")
    return AnswerGroup(row=raw["row"], thickness_mm=thickness, thickness_from=source)


def parse_answer(
    content: str, request: SectionRequest, kinds: Sequence[KindSpec]
) -> SectionAnswer:
    """Разбор ответа: JSON-объект, в том числе в блоке ```` ``` ```` и после пояснения.

    Номер строки вне запроса здесь не ошибка: такой ответ «не собран» при расчёте объёма.

    Raises:
        AnswerShapeError: не та форма, неизвестный вид, пропущен раздел запроса или вид,
            получивший разделы.
    """
    titles = {_collapse(k.title): k.title for k in kinds}
    return _checked(_load(content), len(request.chapter_ids), titles)


def scanned_text(body: Mapping) -> str:
    """Текст тела для сверки со словарём приватности: всё, кроме порядковых номеров
    строк и их объёмов, — числа программы не должны совпадать с номером договора."""
    return _ROW_LINE_RE.sub(r"\1", body["messages"][0]["content"])


def check_stored_answer(content: str, body: Mapping) -> dict:
    """Ответ на сохранённое тело: та же проверка формы, что в `parse_answer`, по
    разделам и видам самого тела. Возвращает JSON-объект ответа для записи.

    Raises:
        AnswerShapeError: как `parse_answer`, а также значения, которых не примет `jsonb`.
    """
    text = body["messages"][0]["content"]
    kinds_block = text.split(_KINDS_HEADER, 1)[1].split("\n\n", 1)[0]
    titles = {title: title for title in _KIND_LINE_RE.findall(kinds_block)}
    sections = max(int(number) for number in _SECTION_LINE_RE.findall(text))
    data = _load(content)
    _checked(data, sections, titles)
    dumped = json.dumps(data, ensure_ascii=False)
    if "\\u0000" in dumped:
        raise AnswerShapeError("в ответе нулевой символ")
    try:
        dumped.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise AnswerShapeError("в ответе одиночный суррогат") from exc
    return data


def _reject_constant(name: str) -> None:
    raise ValueError(f"не число: {name}")


def _load(content: str) -> object:
    """JSON ответа: последний блок ```` ``` ````, а без блоков — от первой «{» до последней
    «}». Перед ответом модель часто рассуждает."""
    fenced = _FENCE_RE.findall(content)
    text = fenced[-1] if fenced else content[content.find("{") : content.rfind("}") + 1]
    try:
        return json.loads(text, parse_constant=_reject_constant)
    except (ValueError, RecursionError) as exc:
        raise AnswerShapeError("ответ — не JSON") from exc


def _checked(data: object, section_count: int, titles: Mapping[str, str]) -> SectionAnswer:
    if not isinstance(data, dict):
        raise AnswerShapeError("ответ — не объект")
    raw_sections, raw_kinds = data.get("sections"), data.get("kinds")
    if not isinstance(raw_sections, dict) or not isinstance(raw_kinds, dict):
        raise AnswerShapeError("нет объектов sections и kinds")

    verdicts = dict(titles) | {SECTION_OTHER: SECTION_OTHER, SECTION_UNCLEAR: SECTION_UNCLEAR}
    sections: dict[str, str] = {}
    for number in range(1, section_count + 1):
        key = f"S{number}"
        value = raw_sections.get(key)
        if not isinstance(value, str) or value not in verdicts:
            raise AnswerShapeError(f"раздел {key}: нет вида или вид неизвестен")
        sections[key] = verdicts[value]

    groups: dict[str, tuple[AnswerGroup, ...]] = {}
    reasons: dict[str, str] = {}
    for name, item in raw_kinds.items():
        if name not in titles:
            raise AnswerShapeError("неизвестный вид в kinds")
        if not isinstance(item, dict) or not isinstance(item.get("groups"), list):
            raise AnswerShapeError("у вида нет списка groups")
        reason = item.get("reason")
        if reason is not None and not isinstance(reason, str):
            raise AnswerShapeError("reason — не строка")
        groups[titles[name]] = tuple(_group(raw) for raw in item["groups"])
        reasons[titles[name]] = reason or ""
    others = {SECTION_OTHER, SECTION_UNCLEAR}
    if set(sections.values()) - others - set(groups):
        raise AnswerShapeError("вид с разделами не назван в kinds")
    return SectionAnswer(sections=sections, groups=groups, reasons=reasons)
