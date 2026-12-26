"""Строка раздела: объём участника, пригодность цены и предусмотренность работы.

Чистый модуль без базы. Значения из numeric-колонок бывают пустыми и неконечными
(`NaN`, бесконечности), поэтому перед сравнением на больше-меньше проверяется конечность.
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal

from services.zone_rules import normalize_title

#: Цена за единицу ниже этой — заглушка, цены нет.
PRICE_FLOOR: Decimal = Decimal("0.5")


@dataclass(frozen=True)
class SectionRow:
    """Рабочая строка сметы в статье вида раздела."""

    position_item_id: int
    lot_key: str
    #: `position_key_in_proposal`.
    position_key: str
    chapter_item_id: int
    #: Номера всех разделов от верхнего раздела сметы до ближайшего. Наружу не уходит.
    chapter_chain: tuple[int, ...]
    #: Названия разделов от верхнего раздела со статьёй вида до ближайшего.
    path: tuple[str, ...]
    title: str
    unit_code: str | None
    customer_qty: Decimal | None
    own_qty: Decimal | None
    unit_price: Decimal | None
    total: Decimal | None
    is_system: bool
    family_id: int | None
    family_title: str | None
    #: Значение параметра «Толщина стены, мм» контекста строки.
    thickness_mm: Decimal | None
    vat_base: Decimal | None
    comment: str | None
    #: Статья вида, в ветке которой лежит строка (не собственная статья строки).
    work_category_id: int
    #: Строка записана комплектом. Считается только для видов способа `rows`.
    is_lump: bool = False
    #: Значение параметра «Тип конструкции». Читается только для видов способа `rows`.
    structure: str | None = None


def canonical_number(value: Decimal) -> str:
    """Конечное число в одной записи: `50`, `50.0` и `50.000` — одна строка."""
    return format(value.normalize(), "f")


def _positive(value: Decimal | None) -> bool:
    return value is not None and value.is_finite() and value > 0


def row_volume(row: SectionRow) -> Decimal | None:
    """Объём участника. Объём заказчика вместо пустого не подставляется. Единица без
    объёма заказчика и без цены — заполнитель шаблона, а не объём."""
    if not _positive(row.own_qty):
        return None
    if row.own_qty == 1 and not _positive(row.customer_qty) and not has_rate(row):
        return None
    return row.own_qty


def has_rate(row: SectionRow) -> bool:
    """Участник дал цену: за единицу, а у системы — суммой строки."""
    price = row.total if row.is_system else row.unit_price
    return price is not None and price.is_finite() and price >= PRICE_FLOOR


def has_total(row: SectionRow) -> bool:
    return _positive(row.total)


def is_priced(row: SectionRow) -> bool:
    """Цена и итог вместе: ставка раздела складывается из итогов."""
    return has_rate(row) and has_total(row)


def same_customer_row(a: SectionRow, b: SectionRow) -> bool:
    """Та же строка заказчика у двух участников этапа: ключ, наименование и единица."""
    return (
        (a.lot_key, a.position_key, a.unit_code) == (b.lot_key, b.position_key, b.unit_code)
        and normalize_title(a.title) == normalize_title(b.title)
    )


def is_expected(row: SectionRow, peers: Sequence[SectionRow]) -> bool:
    """Предусмотрена ли работа: объём заказчика, объём участника, цена другого участника
    по той же строке либо заполненный ненулевой итог. `peers` — строки других участников
    этапа; сама строка среди них не считается."""
    if _positive(row.customer_qty) or row_volume(row) is not None:
        return True
    if row.total is not None and row.total != 0:
        return True
    return any(
        peer.position_item_id != row.position_item_id
        and has_rate(peer)
        and same_customer_row(row, peer)
        for peer in peers
    )
