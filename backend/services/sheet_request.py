"""Запрос модели по части ведомости (спека проверки ведомости §4.1). Чистый модуль.

Принимает только `OutgoingRow`: у задержанной и убранной строки в нём нет ни названия, ни
комментария, поэтому исходного текста файла сборка не видит. Строки части и её заголовок
показывает окно — из них же, без второго пути, собрано тело запроса.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from config import Settings

#: Растёт при смене инструкции или раскладки строк; входит в отпечаток запроса.
PROMPT_VERSION: int = 1

#: Крупнее — делится по подразделам.
_SPLIT_ABOVE = 260
#: Кусок без подразделов и предел соединения мелких соседей.
_PART_ROWS = 200

_HEADER = "Разделы, в которых начинается эта часть: "
_UNTITLED = "раздел без названия"

_PER_MILLION = Decimal(1_000_000)
#: Оценка цены (не резерв): байт на токен запроса и токенов ответа на строку. По замеру
#: 29.12.2026 часть в 200 строк отвечала около 4 тысяч токенов вместе с рассуждением.
_BYTES_PER_TOKEN = 4
_ANSWER_TOKENS_PER_ROW = 20

#: Инструкция замера 29.12.2026 дословно (приложение спеки).
_INSTRUCTION = """\
Ты проверяешь ведомость работ и материалов строительного тендера перед рассылкой подрядчикам. Найди места, которые надо исправить или уточнить, чтобы все участники поняли строки одинаково.

Строки ведомости идут по порядку в виде: номер|раздел с нумерацией или работа|наименование|единица|количество|комментарий организатора. Знак « / » внутри наименования — перевод строки. Работы относятся к разделу над ними, комментарий раздела действует на строки под ним.

Два вида замечаний:
1. typo — опечатка: ошибка в написании, пропущенная или лишняя буква, неверное окончание, неверное слово, латинская буква в русском слове. was — короткий ошибочный фрагмент точно как в тексте, now — он же исправленный. Числа и марки в typo не менять.
2. question — смысловая ошибка или неясность: параметр противоречит другому параметру, марке, соседним строкам или разделу; неправдоподобное значение или размерность; название обрывается или непонятно без пояснений; строка описывает не работу; единица не подходит работе. was — спорный фрагмент точно как в тексте, now — предлагаемая замена или пустая строка, если правильный ответ знает только заказчик. why — одно короткое предложение для менеджера.

Не замечание: сокращения, принятые в строительстве; стиль и пунктуация; фирменные названия и артикулы, если нет явной ошибки; значения «1» и «0» в количестве и пустое количество (их проверяет программа); отсутствие марки или характеристики, если её просто не указали; повторы одинаковых строк в разных секциях. Лучше пропустить сомнительное, чем задать пустой вопрос. Одну и ту же ошибку в нескольких строках дай одним замечанием со всеми номерами строк.

Слова в квадратных скобках — [объект], [адрес], [заказчик], [скрыто] — поставлены вместо имён. Замечаний по ним не делай."""

_ITEM = {
    "type": "object",
    "additionalProperties": False,
    "required": ["rows", "kind", "field", "was", "now", "why"],
    "properties": {
        "rows": {"type": "array", "items": {"type": "integer"}},
        "kind": {"type": "string", "enum": ["typo", "question"]},
        "field": {"type": "string", "enum": ["name", "comment", "unit"]},
        "was": {"type": "string"},
        "now": {"type": "string"},
        "why": {"type": "string"},
    },
}

_RESPONSE_FORMAT = {
    "type": "json_schema",
    "json_schema": {
        "name": "sheet_findings",
        "strict": True,
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["findings"],
            "properties": {"findings": {"type": "array", "items": _ITEM}},
        },
    },
}


@dataclass(frozen=True)
class OutgoingRow:
    row_no: int
    kind: Literal["section", "work"]
    number: str | None
    title: str | None  # None — строка задержана или убрана: текста в ней нет вовсе
    unit: str | None
    quantity: str | None
    comment: str | None
    sent: bool
    level: int  # структура для нарезки и заголовков: числа и признаки, без текста файла
    parent: int | None
    starts_part: bool


@dataclass(frozen=True)
class SheetPart:
    request_hash: str
    body: dict
    header: str  # окно показывает ровно эти заголовок и строки, из них же собрано тело
    lines: tuple[str, ...]
    row_nos: tuple[int, ...]  # строка файла по номеру строки запроса
    reserve_usd: Decimal


def _by_subsections(piece: Sequence[OutgoingRow]) -> list[list[OutgoingRow]]:
    """Крупный кусок — по верхним его подразделам, рекурсивно; без подразделов по 200."""
    result: list[list[OutgoingRow]] = []
    stack = [list(piece)]
    while stack:
        rows = stack.pop()
        if len(rows) <= _SPLIT_ABOVE:
            result.append(rows)
            continue
        # Только после первой работы: заголовок раздела не отрывается от его строк.
        first_work = next((i for i, row in enumerate(rows) if row.kind == "work"), len(rows))
        inner = [i for i in range(first_work + 1, len(rows)) if rows[i].kind == "section"]
        if not inner:
            result.extend(rows[i : i + _PART_ROWS] for i in range(0, len(rows), _PART_ROWS))
            continue
        top = min(rows[index].level for index in inner)
        borders = [0, *(index for index in inner if rows[index].level == top), len(rows)]
        pieces = [rows[a:b] for a, b in zip(borders, borders[1:], strict=False)]
        stack.extend(reversed(pieces))
    return result


def split_parts(rows: Sequence[OutgoingRow]) -> tuple[tuple[int, ...], ...]:
    """Номера строк файла по частям. Режутся все строки, и неотправляемые тоже: задержать
    или убрать строку — значит изменить её часть, а не подвинуть границы остальных."""
    segments: list[list[OutgoingRow]] = []
    for row in rows:
        if row.starts_part or not segments:
            segments.append([])
        segments[-1].append(row)

    joined: list[list[OutgoingRow]] = []
    for segment in segments:
        for piece in _by_subsections(segment):
            if joined and len(joined[-1]) + len(piece) <= _PART_ROWS:
                joined[-1].extend(piece)
            else:
                joined.append(list(piece))
    return tuple(tuple(row.row_no for row in piece) for piece in joined)


def _section_name(row: OutgoingRow) -> str:
    name = row.title if row.sent else _UNTITLED
    return f"{row.number} {name}" if row.number else name


def _header(first: OutgoingRow, by_row: dict[int, OutgoingRow]) -> str:
    """Разделы, внутри которых начинается часть: все предки её первой строки."""
    chain: list[str] = []
    parent = first.parent
    while parent is not None:
        chain.append(_section_name(by_row[parent]))
        parent = by_row[parent].parent
    return _HEADER + " > ".join(reversed(chain)) if chain else ""


def _line(ordinal: int, row: OutgoingRow) -> str:
    kind = "работа"
    if row.kind == "section":
        kind = f"раздел {row.number}" if row.number else "раздел"
    fields = (ordinal, kind, row.title, row.unit, row.quantity, row.comment)
    return "|".join("" if value is None else str(value) for value in fields)


def _body_bytes(body: dict) -> int:
    return len(json.dumps(body, ensure_ascii=False).encode("utf-8"))


def _cost(input_tokens: int, output_tokens: int, settings: Settings) -> Decimal:
    return (
        Decimal(input_tokens) * settings.SHEET_CHECK_PRICE_INPUT_PER_M
        + Decimal(output_tokens) * settings.SHEET_CHECK_PRICE_OUTPUT_PER_M
    ) / _PER_MILLION


def minimum_reserve(settings: Settings) -> Decimal:
    """Меньше не резервирует ни одна часть: предел ответа без единого байта тела."""
    return _cost(0, settings.SHEET_CHECK_MAX_TOKENS, settings)


def estimate_usd(part: SheetPart, settings: Settings) -> Decimal:
    """Ожидаемая цена части — для окна. Очередь резервирует `reserve_usd`, а не её."""
    answer = min(_ANSWER_TOKENS_PER_ROW * len(part.lines), settings.SHEET_CHECK_MAX_TOKENS)
    return _cost(_body_bytes(part.body) // _BYTES_PER_TOKEN, answer, settings)


def _part(header: str, lines: tuple[str, ...], row_nos: tuple[int, ...], settings: Settings):
    text = "\n".join(lines)
    body = {
        "model": settings.SHEET_CHECK_MODEL,
        "max_tokens": settings.SHEET_CHECK_MAX_TOKENS,
        "reasoning": {"effort": settings.SHEET_CHECK_REASONING_EFFORT},
        "usage": {"include": True},
        "response_format": _RESPONSE_FORMAT,
        "messages": [
            {"role": "system", "content": _INSTRUCTION},
            {"role": "user", "content": f"{header}\n\n{text}" if header else text},
        ],
    }
    canonical = json.dumps(
        {"prompt_version": PROMPT_VERSION, "body": body},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return SheetPart(
        request_hash=hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
        body=body,
        header=header,
        lines=lines,
        row_nos=row_nos,
        # Всё тело по тарифу входа байтами и предел ответа по тарифу выхода.
        reserve_usd=_cost(_body_bytes(body), settings.SHEET_CHECK_MAX_TOKENS, settings),
    )


def build_parts(rows: Sequence[OutgoingRow], *, settings: Settings) -> tuple[SheetPart, ...]:
    """Части ведомости. Номер строки в запросе — порядковый внутри части; часть, в которой
    нечего отправить, не создаётся."""
    by_row = {row.row_no: row for row in rows}
    parts: list[SheetPart] = []
    for piece in split_parts(rows):
        sent = [by_row[row_no] for row_no in piece if by_row[row_no].sent]
        if not sent:
            continue
        parts.append(
            _part(
                _header(sent[0], by_row),
                tuple(_line(number, row) for number, row in enumerate(sent, 1)),
                tuple(row.row_no for row in sent),
                settings,
            )
        )
    return tuple(parts)
