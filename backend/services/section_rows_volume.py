"""Раздел, объём которого складывается из строк семьи вида: класс строки, состояние
объёма, недостающие кубы, пригодность цены, делитель и отпечатки. Чистый модуль без базы.

`rows` — строки раздела одной сметы в порядке сметы, `others` — тот же раздел у других
участников этапа.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Context, Decimal, localcontext
from statistics import median
from typing import Literal

from services.section_kinds import KindSpec
from services.section_rows import (
    PRICE_FLOOR,
    SectionRow,
    has_rate,
    has_total,
    row_volume,
    same_customer_row,
)
from services.section_volume import (
    _TOLERANCE,
    Confirmation,
    PriceResult,
    Unpriced,
    VolumeResult,
    _number,
)

RowClass = Literal["lost", "priced", "empty"]

#: Доля кубов пустых строк, которую должен был оценить участник, чтобы войти в медиану.
_COVERAGE = Decimal("0.9")

_CONTEXT = Context(prec=50)
_ZERO = Decimal(0)
_ONE = Decimal(1)


@dataclass(frozen=True)
class RowsFacts:
    #: Строк бетона: семья и единица вида.
    rows_count: int
    sum_volume: Decimal
    #: Доли стоимости раздела, 0…1, не округлены.
    lump_share: Decimal
    no_volume_share: Decimal
    #: Объём строк той же единицы без семьи или из другой семьи.
    other_volume: Decimal
    #: `None` — база неизвестна.
    missing: Decimal | None
    #: Кубы строки бетона без цены до ограничения по другим участникам.
    missing_by_row: Mapping[int, Decimal]
    peers_median: Decimal | None
    volume_source: Literal["check", "manual"] | None
    #: `None` — объём или цена не пригодны.
    divisor: Decimal | None


@dataclass(frozen=True)
class RowsSection:
    volume: VolumeResult
    price: PriceResult
    facts: RowsFacts
    #: `"volume"` и `"price"`: отпечаток и запись охвата.
    marks: Mapping[str, tuple[str, dict]]


def derived_rate(row: SectionRow) -> Decimal | None:
    """Итог на единицу объёма участника; без объёма — сам итог."""
    if not has_total(row):
        return None
    volume = row_volume(row)
    return row.total if volume is None else row.total / volume


def row_class(row: SectionRow) -> RowClass:
    """`lost` — деньги потеряны: итог негоден или расценка есть, а итога нет. От объёмов и
    других участников это не зависит."""
    total = row.total
    if total is not None and (not total.is_finite() or total < 0):
        return "lost"
    if has_rate(row):
        return "priced" if has_total(row) else "lost"
    rate = derived_rate(row)
    return "priced" if rate is not None and rate >= PRICE_FLOOR else "empty"


def _above_one(value: Decimal | None) -> bool:
    """«1» — запись комплекта, а не объём работы."""
    return value is not None and value.is_finite() and value > _ONE


def _is_concrete(kind: KindSpec, row: SectionRow) -> bool:
    return row.family_id in kind.check_families and row.unit_code == kind.unit_code


@dataclass(frozen=True)
class _Sums:
    """Стоимость, сумма кубов и то, что в сумму не попало, одной сметы."""

    #: Итоги в ценах сметы: база НДС у сметы одна, и на доли она не влияет.
    cost: Decimal
    volume: Decimal
    lump_cost: Decimal
    no_volume_cost: Decimal
    no_volume: tuple[int, ...]

    def share(self, part: Decimal) -> Decimal:
        return part / self.cost if self.cost > 0 else _ZERO

    def too_much(self, part: Decimal) -> bool:
        return self.cost > 0 and part > self.cost * _TOLERANCE


def _sums(kind: KindSpec, rows: Sequence[SectionRow]) -> _Sums:
    cost = volume = lump_cost = no_volume_cost = _ZERO
    no_volume: list[int] = []
    for row in rows:
        total = row.total if row.total is not None and row.total.is_finite() else _ZERO
        cost += total
        concrete = _is_concrete(kind, row)
        if concrete and row.is_lump:
            lump_cost += total
            continue
        if row.family_id not in kind.check_families or row_class(row) != "priced":
            continue
        own = row_volume(row)
        if concrete and own is not None:
            volume += own
        else:
            no_volume_cost += total
            no_volume.append(row.position_item_id)
    return _Sums(cost, volume, lump_cost, no_volume_cost, tuple(no_volume))


def _row_key(row: SectionRow) -> tuple:
    return row.lot_key, row.position_key, row.unit_code


def _paired(
    rows: Sequence[SectionRow], other: Sequence[SectionRow]
) -> dict[int, SectionRow]:
    """Строки другого участника по номерам своих. Одинаковые строки одной сметы
    сопоставляются по порядку: первая с первой, вторая со второй."""
    # раскладка по ключу: без неё сметы с разными строками сравнивались бы каждая с каждой
    free: dict[tuple, list[SectionRow]] = {}
    for candidate in other:
        free.setdefault(_row_key(candidate), []).append(candidate)
    found: dict[int, SectionRow] = {}
    for row in rows:
        same_key = free.get(_row_key(row), [])
        for index, candidate in enumerate(same_key):
            if same_customer_row(row, candidate):
                found[row.position_item_id] = same_key.pop(index)
                break
    return found


def _priced_volume(row: SectionRow | None) -> Decimal | None:
    """Объём оценённой строки другого участника; комплект кубов не показывает."""
    if row is None or row.is_lump or row_class(row) != "priced":
        return None
    return row_volume(row)


def _expected(row: SectionRow, pairs: Sequence[Mapping[int, SectionRow]]) -> Decimal:
    """Ожидаемые кубы пустой строки: объём заказчика или медиана других участников."""
    found = [_priced_volume(pair.get(row.position_item_id)) for pair in pairs]
    peers = [volume for volume in found if _above_one(volume)]
    values = [median(peers)] if peers else []
    if _above_one(row.customer_qty):
        values.append(row.customer_qty)
    return max(values, default=_ZERO)


def _suitable_sum(
    kind: KindSpec,
    rows: Sequence[SectionRow],
    pair: Mapping[int, SectionRow],
    expected: Mapping[int, Decimal],
) -> Decimal | None:
    """Сумма кубов участника, если ему можно верить при ограничении недостачи."""
    # без базы НДС комплект не распознать: «1 м³» за весь раздел сошёл бы за куб
    if any(row.vat_base is None for row in rows):
        return None
    sums = _sums(kind, rows)
    if sums.cost <= 0 or sums.volume <= 0 or sums.too_much(sums.lump_cost):
        return None
    if any(row_class(row) == "lost" for row in rows):
        return None
    # Построчно: лишние кубы одной строки пустую соседнюю не закрывают. Строка чужой семьи
    # не считается: её кубов нет и в сумме участника.
    covered = sum(
        (
            min(_priced_volume(found) or _ZERO, expected[row_id])
            for row_id, found in pair.items()
            if row_id in expected and _is_concrete(kind, found)
        ),
        _ZERO,
    )
    needed = sum(expected.values(), _ZERO)
    return sums.volume if covered >= needed * _COVERAGE else None


def _mark(record: dict) -> tuple[str, dict]:
    canonical = json.dumps(record, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest(), record


def _volume_record(kind: KindSpec, rows: Sequence[SectionRow], total: Decimal) -> dict:
    return {
        "method": kind.volume_method,
        "families": sorted(kind.check_families),
        "rows": [
            {
                "id": row.position_item_id,
                "family_id": row.family_id,
                "unit": row.unit_code,
                "volume": _number(row_volume(row)),
                "class": row_class(row),
                "lump": row.is_lump,
            }
            for row in sorted(rows, key=lambda r: r.position_item_id)
        ],
        "sum": _number(total),
    }


def rows_section(
    kind: KindSpec,
    rows: Sequence[SectionRow],
    others: Sequence[Sequence[SectionRow]],
    *,
    volume_confirmation: Confirmation | None,
    volume_source: Literal["check", "manual"] | None,
    price_confirmation: Confirmation | None,
) -> RowsSection:
    """Объём, цена и факты раздела одной сметы. Подтверждение действует, только если его
    отпечаток совпал с нынешним."""
    with localcontext(_CONTEXT):
        return _rows_section(
            kind, rows, others, volume_confirmation, volume_source, price_confirmation
        )


def _rows_section(
    kind: KindSpec,
    rows: Sequence[SectionRow],
    others: Sequence[Sequence[SectionRow]],
    volume_confirmation: Confirmation | None,
    volume_source: Literal["check", "manual"] | None,
    price_confirmation: Confirmation | None,
) -> RowsSection:
    sums = _sums(kind, rows)
    classes = {row.position_item_id: row_class(row) for row in rows}
    concrete = [row for row in rows if _is_concrete(kind, row)]
    other_volume = sum(
        (
            row_volume(row) or _ZERO
            for row in rows
            if row.unit_code == kind.unit_code and row.family_id not in kind.check_families
        ),
        _ZERO,
    )
    asked = any(value != "empty" for value in classes.values())
    lost = any(value == "lost" for value in classes.values())

    # --- объём
    reasons: list[str] = []
    if sums.too_much(sums.lump_cost):
        reasons.append("lump")
    if sums.too_much(sums.no_volume_cost):
        reasons.append("no_volume")
    if sums.volume == 0:
        reasons.append("empty")
    elif other_volume > sums.volume * _TOLERANCE:
        reasons.append("other_rows")

    volume_mark = _mark(_volume_record(kind, rows, sums.volume))
    number: Decimal | None = None
    source: Literal["check", "manual"] | None = None
    decision = volume_confirmation
    if (
        decision is not None
        and decision.subject == "volume"
        and decision.fingerprint == volume_mark[0]
    ):
        if volume_source == "check" and sums.volume > 0:
            number, source = sums.volume, "check"
        elif volume_source == "manual" and decision.volume is not None:
            number, source = decision.volume, "manual"

    if source is not None:
        state, shown = "confirmed_by_admin", ()
    elif not asked:
        state, shown = "none", ()
    elif reasons:
        state, shown = "check", tuple(reasons)
    else:
        state, shown = "confirmed", ()
        number = sums.volume

    # --- недостающие кубы
    pairs = [_paired(rows, other) for other in others]
    explicit: dict[int, Decimal] = {}
    expected: dict[int, Decimal] = {}
    for row in concrete:
        if classes[row.position_item_id] != "empty":
            continue
        own = row_volume(row)
        if _above_one(own):
            explicit[row.position_item_id] = own
        else:
            expected[row.position_item_id] = _expected(row, pairs)
    suitable = [
        found
        for other, pair in zip(others, pairs, strict=True)
        if (found := _suitable_sum(kind, other, pair, expected)) is not None
    ]
    peers_median = median(suitable) if suitable else None
    missing_by_row = explicit | expected

    base = number if "lump" in reasons or "empty" in reasons else sums.volume
    missing: Decimal | None = None
    if base is not None:
        explicit_total = sum(explicit.values(), _ZERO)
        empty_total = sum(expected.values(), _ZERO)
        if peers_median is not None:
            empty_total = min(empty_total, max(peers_median - base - explicit_total, _ZERO))
        missing = explicit_total + empty_total

    # --- цена
    unpriced: tuple[Unpriced, ...] = ()
    if asked:
        found = [
            (
                missing_by_row.get(row.position_item_id, _ZERO),
                Unpriced(
                    row.position_item_id,
                    "no_total" if classes[row.position_item_id] == "lost" else "no_rate",
                    False,
                    row.comment,
                ),
            )
            for row in rows
            if classes[row.position_item_id] == "lost" or row.position_item_id in missing_by_row
        ]
        # сортировка устойчивая: при равенстве остаётся порядок сметы
        unpriced = tuple(item for _, item in sorted(found, key=lambda f: f[0], reverse=True))

    price_mark = _mark(
        volume_mark[1]
        | {
            # порядок показа зависит от кубов других участников, в отпечаток он не входит
            "unpriced": [
                {"id": u.position_item_id, "reason": u.reason}
                for u in sorted(unpriced, key=lambda u: u.position_item_id)
            ],
            "base": _number(base),
            "missing": _number(missing),
        }
    )
    place = None
    decision = price_confirmation
    if (
        decision is not None
        and decision.subject == "price"
        and decision.fingerprint == price_mark[0]
        and unpriced
        and not lost
        and base is not None
    ):
        place = decision.price_place

    if not asked:
        price_state = "none"
    elif lost or place == "elsewhere":
        price_state = "check"
    elif place == "inside":
        price_state = "inside"
    elif missing is not None and missing > base * _TOLERANCE:
        price_state = "check"
    else:
        price_state = "ok"

    divisor: Decimal | None = None
    if number is not None and price_state in ("ok", "inside"):
        divisor = number
        if price_state == "inside" and source != "manual":
            divisor = number + missing

    return RowsSection(
        volume=VolumeResult(
            state=state,
            reasons=shown,
            volume=number if divisor is None else divisor,
            model_volume=None,
            check_volume=sums.volume if sums.volume > 0 else None,
            basis=(),
            no_volume=sums.no_volume,
        ),
        price=PriceResult(price_state, unpriced, place),
        facts=RowsFacts(
            rows_count=len(concrete),
            sum_volume=sums.volume,
            lump_share=sums.share(sums.lump_cost),
            no_volume_share=sums.share(sums.no_volume_cost),
            other_volume=other_volume,
            missing=missing,
            missing_by_row=missing_by_row,
            peers_median=peers_median,
            volume_source=source,
            divisor=divisor,
        ),
        marks={"volume": volume_mark, "price": price_mark},
    )
