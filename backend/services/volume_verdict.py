"""Вывод по объёмам работ: КП дороже или дешевле медианы наших цен на те же объёмы.

Чистый расчёт без базы: по оценке КП, весам строк и разделам. Единица сравнения — сравнённый
раздел или сравнимая строка вне сравнённых разделов с суммой больше нуля; отрицательные суммы
не входят ни в отклонение, ни в долю и показываются отдельно. Деньги — `Decimal` в контексте
высокой точности, проценты и доли не округлены; округляет граница ответа.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from decimal import ROUND_FLOOR, Decimal, localcontext
from typing import Final, Literal

from services.our_price import LineResult, LineState, OfferEvaluation
from services.price_basis import _CONTEXT
from services.section_compare import SectionResult

#: Доля сравнённого, с которой по набору делается вывод.
VOLUME_VERDICT_MIN_COVERAGE: Final[Decimal] = Decimal("0.5")

_ZERO = Decimal(0)
_ONE = Decimal(1)
_HUNDRED = Decimal(100)
_ONE_DIGIT = Decimal("0.1")
_SHARE_STEP = Decimal("1e-50")


@dataclass(frozen=True)
class VolumeVerdict:
    """`none` — единиц сравнения нет, `low` — сравнено меньше порога и вывода нет."""

    status: Literal["ok", "low", "none"]
    amount: Decimal | None
    ours: Decimal | None
    difference: Decimal | None
    #: В процентах.
    pct: Decimal | None
    #: Доля 0…1 от положительных сумм набора; `None` — положительных сумм нет.
    coverage: Decimal | None
    #: Доля 0…1 от тех же сумм у единиц, чья медиана взята из одного договора.
    single_contract: Decimal | None
    #: Сумма отрицательных стоимостей набора.
    negative: Decimal


@dataclass(frozen=True)
class VolumePart:
    """Сравнённый раздел или все сравнимые строки вне разделов."""

    kind_id: int | None  # None — «остальные работы»
    lines: int
    contracts: int | None
    amount: Decimal
    ours: Decimal
    difference: Decimal
    pct: Decimal | None
    coverage: Decimal


@dataclass(frozen=True)
class _Unit:
    amount: Decimal
    ours: Decimal
    single_contract: bool


@dataclass(frozen=True)
class _Set:
    """Разбиение набора: каждая сумма входит в него один раз."""

    sections: tuple[tuple[SectionResult, _Unit], ...]
    lines: tuple[_Unit, ...]
    #: Положительные суммы вне сравнённых разделов: строки в любом состоянии и дополнительные работы.
    outside: Decimal
    works: Decimal
    negative: Decimal


def _section_unit(section: SectionResult) -> _Unit:
    history = section.history
    assert history is not None
    return _Unit(
        amount=section.figures.net_total,
        ours=history.median * section.figures.volume.volume,
        single_contract=len({rate.contract_id for rate in history.rates}) == 1,
    )


def _line_unit(result: LineResult, weight: Decimal | None) -> _Unit | None:
    amount = result.kp_total_net
    if result.state is not LineState.comparable or amount is None or amount <= 0:
        return None
    if result.range is None or weight is None:
        return None
    ladder = result.ladder
    contracts = (
        set()
        if ladder is None
        else {a.contract_id for a in ladder.analogs if a.position_item_id in ladder.remainder_ids}
    )
    return _Unit(amount=amount, ours=result.range.median * weight, single_contract=len(contracts) == 1)


def _split(
    evaluation: OfferEvaluation,
    weights: Mapping[int, Decimal | None],
    sections: Sequence[SectionResult],
    additional: Sequence[Decimal],
    line_ids: Collection[int] | None,
) -> _Set:
    """Раздел входит в набор, когда в нём все его строки, и тогда они построчно не считаются."""
    ids = dict.fromkeys(evaluation.lines if line_ids is None else line_ids)
    compared = [s for s in sections if s.compared and ids.keys() >= set(s.figures.line_ids)]
    section_lines = {pid for section in compared for pid in section.figures.line_ids}
    section_units = tuple((s, _section_unit(s)) for s in compared if s.figures.net_total > 0)
    line_units: list[_Unit] = []
    amounts: list[Decimal] = []
    for pid in ids:
        result = evaluation.lines.get(pid)
        if result is None or pid in section_lines:
            continue
        if result.kp_total_net is not None:
            amounts.append(result.kp_total_net)
        unit = _line_unit(result, weights.get(pid))
        if unit is not None:
            line_units.append(unit)
    amounts.extend(additional)
    section_totals = [s.figures.net_total for s in compared]
    outside = sum((a for a in amounts if a > 0), _ZERO)
    return _Set(
        sections=section_units,
        lines=tuple(line_units),
        outside=outside,
        works=outside + sum((a for a in section_totals if a > 0), _ZERO),
        negative=sum((a for a in [*amounts, *section_totals] if a < 0), _ZERO),
    )


def _share(part: Decimal, whole: Decimal) -> Decimal:
    """Нетто при НДС 20 % — обрезанная бесконечная дробь, и суммы в разном порядке расходятся в
    последнем знаке контекста: ровно половина выходила 0,4999…9 и теряла вывод."""
    return (part / whole).quantize(_SHARE_STEP)


def _pct(amount: Decimal, ours: Decimal) -> Decimal:
    return (amount / ours - _ONE) * _HUNDRED


def volume_verdict(
    evaluation: OfferEvaluation,
    weights: Mapping[int, Decimal | None],
    sections: Sequence[SectionResult],
    *,
    additional: Sequence[Decimal] = (),
    line_ids: Collection[int] | None = None,
) -> VolumeVerdict:
    """Вывод по всему КП или по подмножеству строк `line_ids`.

    `additional` — нетто дополнительных работ этого набора, каждая отдельно.
    """
    with localcontext(_CONTEXT):
        split = _split(evaluation, weights, sections, additional, line_ids)
        units = [unit for _, unit in split.sections] + list(split.lines)
        if not units:
            coverage = _ZERO if split.works > 0 else None
            return VolumeVerdict("none", None, None, None, None, coverage, None, split.negative)
        amount = sum((u.amount for u in units), _ZERO)
        ours = sum((u.ours for u in units), _ZERO)
        coverage = _share(amount, split.works)
        enough = coverage >= VOLUME_VERDICT_MIN_COVERAGE
        single = sum((u.amount for u in units if u.single_contract), _ZERO)
        return VolumeVerdict(
            status="ok" if enough else "low",
            amount=amount,
            ours=ours,
            difference=amount - ours,
            pct=_pct(amount, ours) if enough else None,
            coverage=coverage,
            single_contract=_share(single, split.works),
            negative=split.negative,
        )


def volume_parts(
    evaluation: OfferEvaluation,
    weights: Mapping[int, Decimal | None],
    sections: Sequence[SectionResult],
    *,
    additional: Sequence[Decimal] = (),
) -> tuple[VolumePart, ...]:
    """Из чего сложилась разница: по модулю разницы; при равенстве разделы в порядке `sections`,
    «остальные работы» последними."""
    with localcontext(_CONTEXT):
        split = _split(evaluation, weights, sections, additional, None)
        parts = [
            VolumePart(
                kind_id=section.figures.kind_id,
                lines=len(section.figures.line_ids),
                contracts=len(section.history.rates),
                amount=unit.amount,
                ours=unit.ours,
                difference=unit.amount - unit.ours,
                pct=_pct(unit.amount, unit.ours),
                coverage=_ONE,
            )
            for section, unit in split.sections
        ]
        if split.lines:
            amount = sum((u.amount for u in split.lines), _ZERO)
            ours = sum((u.ours for u in split.lines), _ZERO)
            coverage = _share(amount, split.outside)
            parts.append(
                VolumePart(
                    kind_id=None,
                    lines=len(split.lines),
                    contracts=None,
                    amount=amount,
                    ours=ours,
                    difference=amount - ours,
                    pct=_pct(amount, ours) if coverage >= VOLUME_VERDICT_MIN_COVERAGE else None,
                    coverage=coverage,
                )
            )
        return tuple(sorted(parts, key=lambda part: -abs(part.difference)))


def floor_pct(share: Decimal | None) -> str | None:
    """Доля 0…1 как проценты с одним знаком, округление вниз: 49,99 % не показывается как 50,0."""
    if share is None:
        return None
    with localcontext(_CONTEXT):
        return str((share * _HUNDRED).quantize(_ONE_DIGIT, rounding=ROUND_FLOOR))
