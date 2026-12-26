"""Сводка раздела железобетона по видам конструкций: объём, доля стоимости, цена за единицу и
цена того же вида в договорах охвата. Чистый модуль без базы.

Сводка справочная: ни в торг, ни в отклонение раздела, ни в отпечатки подтверждений не входит.
"""
from __future__ import annotations

import re
from collections.abc import Hashable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, localcontext

from money.inflation import adjust_amount
from money.price import is_price
from money.vat import gross_to_net
from services.our_price import _CONTEXT, _median
from services.our_price_money import pct_to_median
from services.section_kinds import KindSpec
from services.section_rows import SectionRow, row_volume
from services.section_rows_volume import row_class

SEVERAL = "Несколько видов одной строкой"
UNKNOWN = "Вид не указан"
OTHER_WORKS = "Другие работы"

_SLABS = "Перекрытия и покрытие"
_COLUMNS = "Колонны и пилоны"
_STAIRS = "Лестницы"
#: Значения параметра «Тип конструкции», которые в сводке идут одной строкой.
_GROUPS = {
    "перекрытия": _SLABS,
    "плиты перекрытий": _SLABS,
    "плиты покрытий": _SLABS,
    "покрытия": _SLABS,
    "колонны": _COLUMNS,
    "пилоны": _COLUMNS,
    "марши": _STAIRS,
    "площадки": _STAIRS,
}
#: Внутри этих строк работы разные: цена куба ни с чем не сравнивается.
_MIXED = frozenset({SEVERAL, UNKNOWN, OTHER_WORKS})

#: Виды с меньшей долей стоимости сворачиваются в «Остальное».
_FLOOR = Decimal("0.02")
_ZERO = Decimal(0)


@dataclass(frozen=True)
class Structure:
    title: str
    #: Кубы строк с ценой, кроме комплектов; `None` — кубов нет.
    volume: Decimal | None
    #: Доля стоимости раздела, 0…1.
    share: Decimal
    #: Нетто за куб; `None` — раздел не сравним по сумме кубов или у части строк вида их нет.
    unit_price: Decimal | None
    #: Медиана договоров; `None` — вид не сравнивается или договоров мало.
    median: Decimal | None = None
    contracts: int = 0
    median_pct: Decimal | None = None
    #: У «Остального» — свёрнутые виды.
    titles: tuple[str, ...] = ()


@dataclass(frozen=True)
class StructureSource:
    """Раздел одной сметы: строки, множитель ИПЦ и `by_sum` — раздел сравним и делится на сумму
    кубов строк, а не на число администратора, даже равное ей."""

    rows: Sequence[SectionRow]
    factor: Decimal | None
    by_sum: bool


def structure_title(text: str | None) -> str:
    """Строка сводки по значению «Тип конструкции»; составное значение — своя строка, если
    его части не сводятся в одну."""
    parts = [p for p in re.split(r"\s*\+\s*|\s+или\s+", (text or "").strip().lower()) if p]
    titles = {
        _STAIRS if part.startswith("лестни") else _GROUPS.get(part) or part[:1].upper() + part[1:]
        for part in parts
    }
    if not titles:
        return UNKNOWN
    return titles.pop() if len(titles) == 1 else SEVERAL


def row_structure(kind: KindSpec, row: SectionRow) -> str:
    return structure_title(row.structure) if row.family_id in kind.check_families else OTHER_WORKS


@dataclass
class _Sums:
    total: Decimal = _ZERO
    volume: Decimal = _ZERO
    #: Кубы есть у каждой строки с ценой.
    whole: bool = True

    def add(self, other: _Sums) -> None:
        self.total += other.total
        self.volume += other.volume
        self.whole = self.whole and other.whole


def _sums(kind: KindSpec, rows: Sequence[SectionRow]) -> dict[str, _Sums]:
    found: dict[str, _Sums] = {}
    for row in rows:
        if row_class(row) != "priced":
            continue
        own = None if row.is_lump or row.unit_code != kind.unit_code else row_volume(row)
        found.setdefault(row_structure(kind, row), _Sums()).add(
            _Sums(row.total, own or _ZERO, own is not None)
        )
    return found


def _unit_price(source: StructureSource, sums: _Sums) -> Decimal | None:
    base = source.rows[0].vat_base
    if not source.by_sum or not sums.whole or base is None or not is_price(sums.volume):
        return None
    net = gross_to_net(sums.total, base)
    if source.factor is not None:
        net = adjust_amount(net, source.factor)
    return net / sums.volume


def section_structures(
    kind: KindSpec, own: StructureSource, contracts: Mapping[Hashable, Sequence[StructureSource]]
) -> tuple[Structure, ...]:
    """Виды конструкций КП по убыванию доли. `contracts` — объект -> разделы его договоров из
    охвата раздела; медиана вида нужна хотя бы по `min_objects` объектам."""
    with localcontext(_CONTEXT):
        sums = _sums(kind, own.rows)
        cost = sum((s.total for s in sums.values()), _ZERO)
        if cost <= 0:
            return ()
        past: dict[str, list[tuple[Hashable, Decimal]]] = {}
        for object_id, sources in contracts.items():
            for source in sources:
                for title, found in _sums(kind, source.rows).items():
                    price = _unit_price(source, found)
                    if price is not None and title not in _MIXED:
                        past.setdefault(title, []).append((object_id, price))

        ordered = sorted(sums, key=lambda title: (title in _MIXED, -sums[title].total, title))
        tail = [title for title in ordered if sums[title].total < cost * _FLOOR]
        if len(tail) < 2:
            tail = []

        result = []
        for title in ordered:
            if title in tail:
                continue
            found = sums[title]
            price = _unit_price(own, found)
            pool = past.get(title, [])
            if len({object_id for object_id, _ in pool}) < kind.min_objects:
                pool = []
            prices = [value for _, value in pool]
            result.append(
                Structure(
                    title=title,
                    volume=found.volume if found.volume > 0 else None,
                    share=found.total / cost,
                    unit_price=price,
                    median=_median(prices) if prices else None,
                    contracts=len(prices),
                    median_pct=pct_to_median(price, prices),
                )
            )
        if tail:
            rest = _Sums()
            for title in tail:
                rest.add(sums[title])
            result.append(
                Structure(
                    title="Остальное",
                    volume=rest.volume if rest.volume > 0 else None,
                    share=rest.total / cost,
                    unit_price=_unit_price(own, rest),
                    titles=tuple(tail),
                )
            )
        return tuple(result)
