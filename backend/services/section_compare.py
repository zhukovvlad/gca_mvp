"""Раздел против истории договоров: охват, ставки и отклонения раздела целиком.

Чистый модуль без базы. Раздел договора входит в историю на тех же условиях, на
которых раздел КП сравнивается: объём подтверждён и цена пригодна.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, localcontext
from typing import Literal

from money.inflation import YearMonth
from money.price import is_price
from services.our_price import (
    _CONTEXT,
    ContractRate,
    HistoryIndex,
    _freshest_rate,
    _median,
    rate_range,
)
from services.our_price_money import pct_to_median
from services.section_kinds import KindSpec
from services.section_volume import PriceResult, VolumeResult

_ZERO = Decimal(0)

_VOLUME_FIT = ("confirmed", "confirmed_by_admin")
_PRICE_FIT = ("ok", "inside")

#: Доля части, с которой она заметна в составе раздела.
_PART_FLOOR = Decimal("0.05")
#: Частей в составе до сворачивания хвоста в «остальное».
_PARTS_SHOWN = 5


@dataclass(frozen=True)
class SectionFigures:
    """Раздел одной сметы."""

    kind_id: int
    line_ids: tuple[int, ...]
    excluded_ids: tuple[int, ...]
    #: Нетто суммы строк вида (у договора — с ИПЦ); `None` — база НДС сметы неизвестна.
    net_total: Decimal | None
    #: Нетто за единицу главного объёма; `None` — нет суммы или объёма.
    unit_price: Decimal | None
    volume: VolumeResult
    price: PriceResult


@dataclass(frozen=True)
class SectionHistory:
    scope: Literal["class", "other_class", "any"]
    rates: tuple[ContractRate, ...]
    #: Разных объектов среди договоров охвата.
    objects: int
    lowest: Decimal
    highest: Decimal
    median: Decimal
    #: Ставка договора, ближайшего по дате; `None` — ни у одного нет даты.
    freshest: Decimal | None


@dataclass(frozen=True)
class SectionResult:
    figures: SectionFigures
    compared: bool
    #: Первая причина несравнения; `None` — раздел сравнён.
    reason: str | None
    history: SectionHistory | None
    median_pct: Decimal | None
    over_lowest: Decimal | None
    over_freshest: Decimal | None
    #: Со знаком минус; `None` — ставка не ниже наименьшей.
    below: Decimal | None
    #: Сравнённый раздел заменяет свои строки в суммах; нет — торг по строкам, и сумм
    #: выше и ниже истории у раздела нет.
    replaces_lines: bool = True


def section_history(
    kind: KindSpec,
    contracts: Mapping[int, SectionFigures],
    history: HistoryIndex,
    *,
    tender_class_id: int | None,
    target_month: YearMonth | None,
) -> SectionHistory | None:
    """Охват раздела: договоры класса тендера, если у них набирается `min_objects` разных
    объектов, иначе договоры всех классов; не набирают и они — истории нет. `tender_class_id=None`
    — класс не учитывается: охват — все пригодные договоры.

    `contracts` — раздел вида по каждому договору.
    """
    fit = {
        contract_id: figures
        for contract_id, figures in sorted(contracts.items())
        if figures.volume.state in _VOLUME_FIT
        and figures.price.state in _PRICE_FIT
        and is_price(figures.unit_price)
    }

    def objects_of(ids: list[int]) -> int:
        return len({history.contract(contract_id).object_id for contract_id in ids})

    scope: Literal["class", "other_class", "any"]
    if tender_class_id is None:
        ids, scope = list(fit), "any"
    else:
        ids = [c for c in fit if history.contract(c).rate_class_id == tender_class_id]
        scope = "class"
        if objects_of(ids) < kind.min_objects:
            ids, scope = list(fit), "other_class"
    if objects_of(ids) < kind.min_objects:
        return None
    # Номинал без ИПЦ раздел не хранит: `nominal` равен ставке.
    rates = tuple(
        ContractRate(c, fit[c].unit_price, fit[c].unit_price, len(fit[c].line_ids)) for c in ids
    )
    with localcontext(_CONTEXT):
        price_range = rate_range(rates)
    freshest = _freshest_rate(history, rates, target_month)
    return SectionHistory(
        scope=scope,
        rates=rates,
        objects=objects_of(ids),
        lowest=price_range.min,
        highest=price_range.max,
        median=price_range.median,
        freshest=None if freshest is None else freshest.value,
    )


def _reason(
    kind: KindSpec, figures: SectionFigures, history: SectionHistory | None
) -> str | None:
    """Первая причина несравнения в порядке перечисления."""
    volume, price = figures.volume, figures.price
    if figures.net_total is None:
        return "unknown_vat_base"
    if volume.state == "pending":
        return "volume_pending"
    if "model_failed" in volume.reasons:
        return "volume_failed"
    if volume.state == "none":
        # у суммы строк объёма нет только там, где не оценена ни одна строка
        return "volume_none" if kind.volume_method == "model" else "price_none"
    if volume.state == "check" or not is_price(volume.volume):
        return "volume_check"
    if price.state == "none":
        return "price_none"
    if price.state == "check":
        return "price_check"
    if not is_price(figures.net_total):
        # пригодная цена без единого итога: нулевая ставка выглядела бы выгодой
        return "price_none"
    return "no_history" if history is None else None


def compare_section(
    kind: KindSpec, figures: SectionFigures, history: SectionHistory | None
) -> SectionResult:
    """Раздел КП сравнивается целиком, когда пригодны объём и цена и есть охват; иначе
    отклонения не считаются и строки раздела сравниваются построчно."""
    reason = _reason(kind, figures, history)
    if reason is not None:
        return SectionResult(
            figures, False, reason, history, None, None, None, None, kind.replaces_lines
        )
    price = figures.unit_price
    quantity = figures.volume.volume
    over_lowest = over_freshest = below = None
    if kind.replaces_lines:
        with localcontext(_CONTEXT):
            over_lowest = max(_ZERO, (price - history.lowest) * quantity)
            if history.freshest is not None:
                over_freshest = max(_ZERO, (price - history.freshest) * quantity)
            if price < history.lowest:
                below = (price - history.lowest) * quantity
    return SectionResult(
        figures=figures,
        compared=True,
        reason=None,
        history=history,
        median_pct=pct_to_median(price, [rate.net for rate in history.rates]),
        over_lowest=over_lowest,
        over_freshest=over_freshest,
        below=below,
        replaces_lines=kind.replaces_lines,
    )


# --- состав раздела ----------------------------------------------------------------


@dataclass(frozen=True)
class PartRow:
    """Строка раздела для состава."""

    family_id: int | None
    family_title: str | None
    #: Объём участника (`row_volume`).
    volume: Decimal | None
    unit_code: str | None
    #: Нетто суммы строки; `None` — база НДС сметы неизвестна.
    amount: Decimal | None


@dataclass(frozen=True)
class SectionPart:
    family_id: int | None  # None — «без семьи» или «остальное»
    title: str
    #: Объём по строкам КП; пусто — объёмов нет либо единица не одна (`volume_reason`).
    volume: Decimal | None
    unit_code: str | None
    amounts: tuple[Decimal | None, Decimal | None, Decimal | None]  # КП, участники, договоры
    shares: tuple[Decimal | None, Decimal | None, Decimal | None]
    missing: bool
    #: У «остального» — названия свёрнутых в него частей, которых у КП нет.
    missing_titles: tuple[str, ...] = ()
    #: `mixed_units` — две и более разные единицы, `no_unit` — у строк нет единицы.
    volume_reason: str | None = None


_Side = dict[int, tuple[Decimal | None, Decimal | None]]


def _part_side(estimates: Sequence[Sequence[PartRow]], groups: Mapping[int | None, int]) -> _Side:
    """Группа -> (сумма, доля): медианы по сметам, где раздел оценён; у одной сметы медиана —
    она сама. Сметы без базы НДС и без положительной суммы не в счёт."""
    found: list[tuple[dict[int, Decimal], Decimal]] = []
    for rows in estimates:
        if any(row.amount is None for row in rows):
            continue
        sums: dict[int, Decimal] = {}
        for row in rows:
            group = groups[row.family_id]
            sums[group] = sums.get(group, _ZERO) + row.amount
        total = sum(sums.values(), _ZERO)
        if total > _ZERO:
            found.append((sums, total))
    if not found:
        return {group: (None, None) for group in groups.values()}
    return {
        group: (
            _median([sums.get(group, _ZERO) for sums, _ in found]),
            _median([sums.get(group, _ZERO) / total for sums, total in found]),
        )
        for group in set(groups.values())
    }


def section_parts(
    own: Sequence[PartRow],
    peers: Sequence[Sequence[PartRow]],
    contracts: Sequence[Sequence[PartRow]],
) -> tuple[SectionPart, ...] | None:
    """Состав раздела по семьям у КП, других участников этапа и договоров охвата; `None` — ни
    у одной стороны нет двух семей с долей от 5 %."""
    every = [own, *peers, *contracts]
    titles: dict[int | None, str] = {}
    for rows in every:
        for row in rows:
            titles.setdefault(row.family_id, row.family_title or "без семьи")
    families = sorted(titles, key=lambda f: (f is None, f or 0))
    with localcontext(_CONTEXT):
        each = {family: number for number, family in enumerate(families)}
        sides = [_part_side([own], each), _part_side(peers, each), _part_side(contracts, each)]
        if not any(
            sum(1 for _, share in side.values() if share is not None and share >= _PART_FLOOR) >= 2
            for side in sides
        ):
            return None
        shares = {f: [side[each[f]][1] for side in sides] for f in families}
        missing = {
            f: shares[f][0] == _ZERO
            and max((s for s in shares[f][1:] if s is not None), default=_ZERO) >= _PART_FLOOR
            for f in families
        }
        ordered = sorted(
            families,
            key=lambda f: (-max((s for s in shares[f] if s is not None), default=_ZERO), each[f]),
        )
        shown, tail = ordered, []
        if len(ordered) > _PARTS_SHOWN:
            shown, tail = ordered[:_PARTS_SHOWN], ordered[_PARTS_SHOWN:]
        groups = {family: number for number, family in enumerate(shown)}
        groups.update({family: len(shown) for family in tail})
        # суммы хвоста складываются внутри сметы до медианы: медиана суммы, а не сумма медиан
        sides = [_part_side([own], groups), _part_side(peers, groups), _part_side(contracts, groups)]

        def part(group: int, members: list[int | None], family_id, title, **extra) -> SectionPart:
            rows = [row for row in own if row.family_id in members]
            # единицы части берутся у КП, а без его строк — у остальных смет
            units = {r.unit_code for r in rows} or {
                r.unit_code for est in every for r in est if r.family_id in members
            }
            unit = next(iter(units)) if len(units) == 1 else None
            reason = None
            if len(units - {None}) > 1:
                reason = "mixed_units"
            elif None in units:
                reason = "no_unit"
            volumes = [r.volume for r in rows if r.volume is not None]
            own_side = sides[0][group]
            if own_side[0] is None and rows and all(r.amount is not None for r in own):
                own_side = (sum((r.amount for r in rows), _ZERO), own_side[1])
            return SectionPart(
                family_id=family_id,
                title=title,
                volume=sum(volumes, _ZERO) if volumes and unit is not None else None,
                unit_code=unit,
                volume_reason=reason,
                amounts=(own_side[0], sides[1][group][0], sides[2][group][0]),
                shares=(own_side[1], sides[1][group][1], sides[2][group][1]),
                **extra,
            )

        parts = [
            part(number, [family], family, titles[family], missing=missing[family])
            for number, family in enumerate(shown)
        ]
        if tail:
            absent = tuple(titles[f] for f in tail if missing[f])
            parts.append(
                part(
                    len(shown), tail, None, f"остальное ({len(tail)})",
                    missing=bool(absent), missing_titles=absent,
                )
            )
    return tuple(parts)
