"""Перепроверка ответа модели по ведомости (спека проверки ведомости §3.2). Чистый модуль."""
from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Sequence

from crud.units import ALIASES_SEED, normalize_unit_key
from services.section_volume_request import AnswerShapeError
from services.sheet_parse import NOT_XML_RE, Column, SheetRow
from services.sheet_rules import Finding, unit_code

MASKS: tuple[str, ...] = ("[объект]", "[адрес]", "[заказчик]", "[скрыто]")

_COLUMNS: dict[str, Column] = {"name": "title", "comment": "comment", "unit": "unit"}
_FIELDS = frozenset({"rows", "kind", "field", "was", "now", "why"})
_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL)
#: Обозначения единиц, которых нет среди алиасов каталога.
_UNITS = frozenset(ALIASES_SEED) | frozenset(
    "мм см дм км г мг мкм мл в кв вт квт а ма гц па кпа мпа бар атм н кн мин с ч сут".split()
)
#: Обозначение единицы: «м», «кв.м», «м3»; в составной — части через «/».
_TOKEN = r"(?:[^\W\d_]+\.?)+(?:[23](?!\d))?"
_AFTER_NUMBER_RE = re.compile(rf"\d\s*({_TOKEN}(?:\s*/\s*{_TOKEN})*)")
#: Показатель степени при метрах — часть обозначения, но только у единицы после числа.
_METRE = r"(?:мм|см|дм|км|м)\.?"
_EXPONENT_RE = re.compile(
    rf"(\d\s*(?:(?:[^\W\d_]+\.?)+\s*/\s*)*{_METRE})[23](?!\d)", re.IGNORECASE
)
#: В графе «Ед. изм» единицей является вся ячейка, числа перед ней нет.
_UNIT_EXPONENT_RE = re.compile(rf"^(\s*{_METRE})[23](?=\s*$)", re.IGNORECASE)
_SLASH = " / "


def parse_answer(content: str, *, row_count: int) -> tuple[dict, ...]:
    """Замечания из ответа модели. `row_count` — число строк части запроса.

    Raises:
        AnswerShapeError: не JSON или не по схеме.
    """
    fenced = _FENCE_RE.findall(content)
    text = fenced[-1] if fenced else content[content.find("{") : content.rfind("}") + 1]
    try:
        data = json.loads(text)
        json.dumps(data, ensure_ascii=False).encode("utf-8")
    except (ValueError, RecursionError) as exc:
        raise AnswerShapeError("ответ — не JSON") from exc
    if not isinstance(data, dict) or set(data) != {"findings"}:
        raise AnswerShapeError("ждали объект с одним полем findings")
    findings = data["findings"]
    if not isinstance(findings, list):
        raise AnswerShapeError("findings — не список")
    for item in findings:
        _check_item(item, row_count)
    return tuple(findings)


def _check_item(item: object, row_count: int) -> None:
    if not isinstance(item, dict) or set(item) != _FIELDS:
        raise AnswerShapeError("замечание: не тот набор полей")
    rows = item["rows"]
    if not isinstance(rows, list) or not all(
        type(number) is int and 1 <= number <= row_count for number in rows
    ):
        raise AnswerShapeError("замечание: номер строки вне части")
    if not all(isinstance(item[key], str) for key in ("was", "now", "why")):
        raise AnswerShapeError("замечание: was, now и why — строки")
    if NOT_XML_RE.search(item["was"] + item["now"] + item["why"]):
        raise AnswerShapeError("замечание: символ, которого не может быть в файле")
    if item["kind"] not in ("typo", "question") or not (
        isinstance(item["field"], str) and item["field"] in _COLUMNS
    ):
        raise AnswerShapeError("замечание: неизвестный kind или field")


def find_span(text: str, fragment: str) -> tuple[int, int] | None:
    """Место фрагмента: первое вхождение отдельным словом, а если такого нет — первое."""
    first = None
    start = text.find(fragment)
    while start >= 0 and fragment:
        end = start + len(fragment)
        first = first or (start, end)
        inside_left = start > 0 and text[start - 1].isalnum() and fragment[0].isalnum()
        inside_right = end < len(text) and text[end].isalnum() and fragment[-1].isalnum()
        if not inside_left and not inside_right:
            return start, end
        start = text.find(fragment, start + 1)
    return first


def _in_file_form(text: str, was: str, now: str) -> tuple[str, str]:
    """Фрагмент и замена такими, как в ячейке: перевод строки уходит модели как « / »."""
    if _SLASH not in was or was in text:
        return was, now
    pieces = map(re.escape, was.split(_SLASH))
    match = re.search(r"(\s*\n\s*)".join(pieces), text)
    if match is None:
        return was, now
    breaks = match.groups()
    parts = now.split(_SLASH)
    if len(parts) != len(breaks) + 1:
        breaks = ("\n",) * (len(parts) - 1)
    return match[0], "".join(a + b for a, b in zip(parts, (*breaks, ""), strict=True))


def _digits(text: str, column: Column) -> tuple[list[str], list[str]]:
    """Все цифры текста и они же без показателей степени у единиц."""
    plain = unicodedata.normalize("NFKC", text)
    bare = _EXPONENT_RE.sub(r"\1", plain)
    if column == "unit":
        bare = _UNIT_EXPONENT_RE.sub(r"\1", bare)
    return re.findall(r"\d", plain), re.findall(r"\d", bare)


def _units_after_numbers(text: str) -> list[str]:
    units = []
    for match in _AFTER_NUMBER_RE.findall(unicodedata.normalize("NFKC", text)):
        keys = [normalize_unit_key(token) for token in match.split("/")]
        if keys[0] in _UNITS or keys[0].rstrip("23") in _UNITS:
            units.append("/".join(unit_code(key) or "" for key in keys))
    return units


def _changes_unit(column: Column, before: str, after: str) -> bool:
    if column == "unit" and unit_code(before) != unit_code(after):
        return True
    return _units_after_numbers(before) != _units_after_numbers(after)


def accepted_findings(
    answer: Sequence[dict], part_rows: Sequence[SheetRow], program: Sequence[Finding]
) -> tuple[Finding, ...]:
    """Замечания модели, прошедшие перепроверку, по строкам файла.

    `part_rows` — строки части в порядке номеров запроса.
    """
    taken = {(f.kind, f.row_no, f.column) for f in program}
    seen: set[tuple] = set()
    result: list[Finding] = []
    for item in answer:
        was, now, why = item["was"], item["now"], item["why"]
        column = _COLUMNS[item["field"]]
        if not was.strip() or any(mask in (was + " " + now).casefold() for mask in MASKS):
            continue
        for number in item["rows"]:
            row = part_rows[number - 1]
            cell = row.cells.get(column)
            text = (cell.value if cell else None) or ""
            fragment, wanted = _in_file_form(text, was, now)
            span = find_span(text, fragment)
            if span is None:
                continue
            kind = item["kind"]
            replacement = wanted if wanted.strip() and wanted != fragment else None
            if kind == "typo":
                if replacement is None:
                    continue
                changed = text[: span[0]] + replacement + text[span[1] :]
                digits, bare = _digits(text, column)
                new_digits, new_bare = _digits(changed, column)
                if digits != new_digits:
                    if bare != new_bare:
                        continue
                    kind = "question"  # изменился показатель единицы
                elif _changes_unit(column, text, changed):
                    kind = "question"
            key = (kind, row.row_no, column, fragment, replacement if kind == "typo" else None)
            if (kind, row.row_no, column) in taken or key in seen:
                continue
            seen.add(key)
            inputs = (row.cells["quantity"].value or "",) if kind == "question" else ()
            result.append(
                Finding(
                    kind,
                    kind,
                    False,
                    row.row_no,
                    column,
                    fragment,
                    replacement,
                    why.strip() or None,
                    inputs,
                )
            )
    return tuple(sorted(result, key=lambda finding: finding.row_no))
