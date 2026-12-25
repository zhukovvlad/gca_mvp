"""Владельцы строк статьи, два объёма раздела, его состояние, пригодность цены и
отпечаток подтверждения. Чистый модуль без базы.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from services.section_kinds import KindSpec
from services.section_rows import (
    SectionRow,
    canonical_number,
    has_rate,
    has_total,
    is_expected,
    is_priced,
    row_volume,
)
from services.section_volume_request import (
    SECTION_UNCLEAR,
    AnswerGroup,
    SectionAnswer,
    SectionRequest,
)

#: Наибольшее расхождение модели и сверки в долях сверки.
_TOLERANCE = Decimal("0.1")

#: Размер в «мм» или «м»; «м²», «м³» и «м» внутри слова размером не считаются.
_SIZE_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(мм|м)(?![а-яё\d²³])", re.IGNORECASE)

#: Пробел между тысячами: только «1–2 цифры, пробел, три цифры, мм». Цифры после буквы
#: или запятой («В30 600 мм») тысячами не считаются.
_THOUSANDS_RE = re.compile(
    r"(?<![\w.,])(\d{1,2})[ \u00a0\u202f](?=\d{3}\s*мм(?![а-яё\d²³]))", re.IGNORECASE
)

#: Сечение «600х800»: два размера сразу, толщину из такого текста не берём.
_CROSS_RE = re.compile(r"\d\s*(?:мм|м)?\s*[хx×]\s*\d", re.IGNORECASE)

#: Источник толщины: «S1» — раздел, «21» — строка; перед номером допустимо одно слово.
_SOURCE_RE = re.compile(
    r"\s*(?:(?P<word>строка|раздел|№)\s*)?(?P<section>s?)(?P<number>\d+)\s*", re.IGNORECASE
)


@dataclass(frozen=True)
class Ownership:
    """`by_kind` и `rest` вместе — каждая строка статьи ровно один раз. `excluded` —
    часть `rest`: строки вынесенных семей из разделов вида."""

    by_kind: Mapping[int, tuple[SectionRow, ...]]
    excluded: Mapping[int, tuple[SectionRow, ...]]
    rest: tuple[SectionRow, ...]
    #: Виды, у которых часть работы лежит в разделе «не ясно».
    unclear_kinds: frozenset[int]


@dataclass(frozen=True)
class VolumeResult:
    state: Literal["confirmed_by_admin", "pending", "none", "confirmed", "check"]
    reasons: tuple[str, ...]
    volume: Decimal | None
    model_volume: Decimal | None
    check_volume: Decimal | None
    #: `position_item_id` строк главного объёма.
    basis: tuple[int, ...]
    #: Предусмотренные строки семей сверки без объёма участника.
    no_volume: tuple[int, ...] = ()
    #: `position_item_id` строк, давших `check_volume`; в отпечаток не входит.
    check_basis: tuple[int, ...] = ()

    @property
    def model_basis(self) -> tuple[int, ...]:
        """Строки, из которых сложен `model_volume`."""
        return self.basis


@dataclass(frozen=True)
class Unpriced:
    position_item_id: int
    reason: Literal["no_rate", "no_total"]
    excluded: bool
    comment: str | None


@dataclass(frozen=True)
class PriceResult:
    state: Literal["none", "check", "ok", "inside"]
    unpriced: tuple[Unpriced, ...]
    place: Literal["inside", "elsewhere"] | None


@dataclass(frozen=True)
class Confirmation:
    subject: Literal["volume", "price"]
    volume: Decimal | None
    price_place: Literal["inside", "elsewhere"] | None
    fingerprint: str


def assign_owners(
    rows: Sequence[SectionRow],
    answer: SectionAnswer,
    request: SectionRequest,
    kinds: Sequence[KindSpec],
) -> Ownership:
    """Каждой строке — один владелец: вид ближайшего раздела по ответу модели или
    остальное статьи. Раздел с объёмом семьи сверки другого вида — «не ясно»."""
    by_title = {kind.title: kind for kind in kinds}
    verdicts = {
        chapter: answer.sections.get(f"S{number}", SECTION_UNCLEAR)
        for number, chapter in enumerate(request.chapter_ids, 1)
    }
    owners = {chapter: by_title.get(verdict) for chapter, verdict in verdicts.items()}
    unclear = {chapter for chapter, verdict in verdicts.items() if verdict == SECTION_UNCLEAR}
    for row in rows:
        own = owners.get(row.chapter_item_id)
        if own is None or row_volume(row) is None or row.family_id in own.check_families:
            continue
        if any(row.family_id in kind.check_families for kind in kinds):
            unclear.add(row.chapter_item_id)

    by_kind: dict[int, list[SectionRow]] = {kind.id: [] for kind in kinds}
    excluded: dict[int, list[SectionRow]] = {kind.id: [] for kind in kinds}
    rest: list[SectionRow] = []
    unclear_kinds: set[int] = set()
    for row in rows:
        own = owners.get(row.chapter_item_id)
        if row.chapter_item_id in unclear:
            rest.append(row)
            if row_volume(row) is not None:
                unclear_kinds.update(k.id for k in kinds if row.family_id in k.check_families)
        elif own is None:
            rest.append(row)
        elif row.family_id in own.excluded_families:
            rest.append(row)
            excluded[own.id].append(row)
        else:
            by_kind[own.id].append(row)
    return Ownership(
        by_kind={key: tuple(value) for key, value in by_kind.items()},
        excluded={key: tuple(value) for key, value in excluded.items()},
        rest=tuple(rest),
        unclear_kinds=frozenset(unclear_kinds),
    )


def _sizes_mm(text: str) -> set[Decimal]:
    """Разные размеры текста в мм; пусто — их нет или в тексте сечение."""
    if _CROSS_RE.search(text):
        return set()
    text = _THOUSANDS_RE.sub(r"\1", text)
    return {
        Decimal(number.replace(",", ".")) * (1 if unit.lower() == "мм" else 1000)
        for number, unit in _SIZE_RE.findall(text)
    }


def thickness_source(source: str | None) -> tuple[Literal["chapter", "row"], int] | None:
    """Откуда модель взяла толщину: раздел «S…» или строка и номер в запросе; `None` —
    ссылка не разбирается."""
    match = _SOURCE_RE.fullmatch(source or "")
    if match is None:
        return None
    word = (match["word"] or "").lower()
    # «раздел 1» и «строка S1» двусмысленны.
    if (word == "раздел" and not match["section"]) or (word == "строка" and match["section"]):
        return None
    return ("chapter" if match["section"] else "row"), int(match["number"])


def _source_text(
    source: str | None, request: SectionRequest, rows: Mapping[int, SectionRow]
) -> str:
    """Текст источника толщины: путь раздела или наименование строки; пусто — ссылка
    никуда."""
    found = thickness_source(source)
    if found is None:
        return ""
    kind, number = found
    if kind == "chapter":
        if not 1 <= number <= len(request.chapter_ids):
            return ""
        chapter = request.chapter_ids[number - 1]
        return next(
            (" / ".join(r.path) for r in rows.values() if r.chapter_item_id == chapter), ""
        )
    if not 1 <= number <= len(request.row_ids):
        return ""
    row = rows.get(request.row_ids[number - 1])
    return "" if row is None else row.title


def _row_unit(kind: KindSpec) -> str:
    """Единица строк, из которых складывается объём: у делителя «толщина» — кубы."""
    return "M3" if kind.divisor == "thickness" else kind.unit_code


def _group_volume(
    kind: KindSpec,
    group: AnswerGroup,
    row: SectionRow,
    request: SectionRequest,
    rows: Mapping[int, SectionRow],
) -> Decimal | None:
    volume = row_volume(row)
    by_thickness = kind.divisor == "thickness"
    if volume is None or row.unit_code != _row_unit(kind):
        return None
    if not by_thickness:
        return volume
    thickness = group.thickness_mm
    if thickness is None or thickness <= 0:
        return None
    if _sizes_mm(_source_text(group.thickness_from, request, rows)) != {thickness}:
        return None
    if row.thickness_mm is not None and row.thickness_mm != thickness:
        return None
    return volume * 1000 / thickness


def _model_volume(
    kind: KindSpec, ownership: Ownership, groups: Sequence[AnswerGroup], request: SectionRequest
) -> tuple[Decimal | None, tuple[int, ...]]:
    """Сумма объёмов строк-ссылок и сами строки; `(None, ())` — ответ не собран."""
    own = {row.position_item_id: row for row in ownership.by_kind.get(kind.id, ())}
    every = {
        row.position_item_id: row
        for part in (*ownership.by_kind.values(), ownership.rest)
        for row in part
    }
    total = Decimal(0)
    used: list[int] = []
    for group in groups:
        if not 1 <= group.row <= len(request.row_ids):
            return None, ()
        row_id = request.row_ids[group.row - 1]
        if row_id in used or row_id not in own:
            return None, ()
        volume = _group_volume(kind, group, own[row_id], request, every)
        if volume is None:
            return None, ()
        total += volume
        used.append(row_id)
    return (total, tuple(used)) if used else (None, ())


def _check_volume(
    kind: KindSpec, ownership: Ownership
) -> tuple[Decimal | None, tuple[int, ...]]:
    """Объём по строкам семей сверки и сами эти строки; у `max` — одна, с наибольшим
    объёмом, при равенстве первая по порядку сметы. Цена строки значения не имеет. Строка с
    объёмом в чужой единице или без толщины лишает раздел сверки целиком."""
    values: list[tuple[Decimal, int]] = []
    for row in ownership.by_kind.get(kind.id, ()):
        volume = row_volume(row)
        if row.family_id not in kind.check_families or volume is None:
            continue
        if row.unit_code != _row_unit(kind):
            return None, ()
        if kind.divisor == "thickness":
            thickness = row.thickness_mm
            if thickness is None or not thickness.is_finite() or thickness <= 0:
                return None, ()
            volume = volume * 1000 / thickness
        values.append((volume, row.position_item_id))
    if not values:
        return None, ()
    if kind.check_mode == "max":
        volume, row_id = max(values, key=lambda item: item[0])
        return volume, (row_id,)
    return (
        sum((volume for volume, _ in values), Decimal(0)),
        tuple(row_id for _, row_id in values),
    )


def _rows_without_volume(
    kind: KindSpec, ownership: Ownership, peers: Mapping[int, Sequence[SectionRow]]
) -> tuple[int, ...]:
    """Предусмотренные строки семей сверки без объёма участника: их итог входит в сумму
    раздела, а объём ни модель, ни сверка не видят."""
    return tuple(
        row.position_item_id
        for row in ownership.by_kind.get(kind.id, ())
        if row.family_id in kind.check_families
        and row_volume(row) is None
        and is_expected(row, peers.get(row.position_item_id, ()))
    )


def volume_state(
    kind: KindSpec,
    ownership: Ownership,
    answer: SectionAnswer | None,
    request: SectionRequest,
    peers: Mapping[int, Sequence[SectionRow]],
    *,
    request_status: str | None,
    confirmation: Confirmation | None,
) -> VolumeResult:
    """Состояние объёма раздела: первое подходящее из подтверждения администратора,
    ожидания ответа, «нельзя определить», подтверждения сверкой и «проверьте».
    `peers` — как в `price_state`."""
    if answer is None:
        if request_status == "failed":
            return VolumeResult("check", ("model_failed",), None, None, None, ())
        return VolumeResult("pending", (), None, None, None, ())

    groups = answer.groups.get(kind.title, ())
    model, basis = _model_volume(kind, ownership, groups, request)
    check, check_basis = _check_volume(kind, ownership)
    missing = _rows_without_volume(kind, ownership, peers)
    reasons: list[str] = []
    if model is not None and check is not None and abs(model - check) > check * _TOLERANCE:
        reasons.append("mismatch")
    if check is None:
        reasons.append("no_check")
    if model is None:
        reasons.append("not_assembled")
    if kind.id in ownership.unclear_kinds:
        reasons.append("unclear_section")
    if missing:
        reasons.append("no_volume")
    if not groups:
        result = VolumeResult("none", (), None, None, check, (), missing, check_basis)
    elif reasons:
        result = VolumeResult(
            "check", tuple(reasons), model, model, check, basis, missing, check_basis
        )
    else:
        result = VolumeResult("confirmed", (), model, model, check, basis, missing, check_basis)

    if confirmation is not None and confirmation.subject == "volume":
        current, _ = fingerprint(kind, ownership, request, answer, result, unpriced=None)
        if confirmation.fingerprint == current:
            return VolumeResult(
                "confirmed_by_admin", (), confirmation.volume, model, check, basis, missing,
                check_basis,
            )
    return result


def price_state(
    kind: KindSpec,
    ownership: Ownership,
    peers: Mapping[int, Sequence[SectionRow]],
    *,
    confirmation: Confirmation | None,
) -> PriceResult:
    """Пригодность цены раздела.

    `peers` — по `position_item_id` строки раздела строки других участников этапа с тем же
    ключом. Отпечаток подтверждения здесь не проверяется (для него нужны запрос и ответ):
    вызывающий передаёт `confirmation` только с нынешним отпечатком, посчитав
    `fingerprint` по `unpriced` результата без подтверждения.
    """
    own = ownership.by_kind.get(kind.id, ())
    if not any(has_rate(r) or (r.total is not None and r.total != 0) for r in own):
        return PriceResult("none", (), None)

    unpriced: list[Unpriced] = []
    incomplete = False
    for excluded, rows in ((False, own), (True, ownership.excluded.get(kind.id, ()))):
        for row in rows:
            if is_priced(row) or not is_expected(row, peers.get(row.position_item_id, ())):
                continue
            total = row.total
            broken = total is not None and (not total.is_finite() or total < 0)
            no_total = broken or (has_rate(row) and not has_total(row))
            incomplete = incomplete or (no_total and not excluded)
            reason = "no_total" if no_total else "no_rate"
            unpriced.append(Unpriced(row.position_item_id, reason, excluded, row.comment))

    if incomplete:
        return PriceResult("check", tuple(unpriced), None)
    if not unpriced:
        return PriceResult("ok", (), None)
    place = None
    if confirmation is not None and confirmation.subject == "price":
        place = confirmation.price_place
    if place == "inside" and any(item.excluded for item in unpriced):
        place = None
    return PriceResult("inside" if place == "inside" else "check", tuple(unpriced), place)


def _number(value: Decimal | None) -> str | None:
    if value is None:
        return None
    return canonical_number(value) if value.is_finite() else str(value)


def _row_records(rows: Sequence[SectionRow]) -> list[dict]:
    return [
        {
            "id": row.position_item_id,
            "family_id": row.family_id,
            "thickness_mm": _number(row.thickness_mm),
        }
        for row in rows
    ]


def fingerprint(
    kind: KindSpec,
    ownership: Ownership,
    request: SectionRequest,
    answer: SectionAnswer,
    volume: VolumeResult,
    *,
    unpriced: Sequence[Unpriced] | None,
) -> tuple[str, dict]:
    """Отпечаток охвата подтверждения и сама запись (`coverage`). `unpriced=None` —
    подтверждение объёма, набор — подтверждение цены. Состояние и подтверждённое число
    в запись не входят, поэтому подтверждение не меняет собственный отпечаток."""
    record = {
        "request_hash": request.request_hash,
        "rows": _row_records(ownership.by_kind.get(kind.id, ())),
        "excluded": _row_records(ownership.excluded.get(kind.id, ())),
        "check_families": sorted(kind.check_families),
        "excluded_families": sorted(kind.excluded_families),
        #: Часть работы вида — в разделе «не ясно».
        "unclear_section": kind.id in ownership.unclear_kinds,
        "no_volume": sorted(volume.no_volume),
        "groups": [
            {
                "row": group.row,
                "thickness_mm": group.thickness_mm,
                "thickness_from": group.thickness_from,
            }
            for group in answer.groups.get(kind.title, ())
        ],
        "model_volume": _number(volume.model_volume),
        "check_volume": _number(volume.check_volume),
    }
    if unpriced is not None:
        record["unpriced"] = [
            {"id": u.position_item_id, "reason": u.reason, "excluded": u.excluded}
            for u in unpriced
        ]
    canonical = json.dumps(record, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest(), record
