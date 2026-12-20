"""Пул раздела «Цены работ»: неизменяемые датаклассы (спека `2026-12-20-work-prices-design.md` §3.1).

Здесь только форма данных. Пул читает `crud/work_prices_load.py` одним снимком базы, держит
`services/work_prices_cache.py`; расчёт поверх пула — отдельные чистые модули. Ни базы, ни
SQLAlchemy тут нет: пул — значение, которое можно собрать в тесте руками.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from fractions import Fraction

from crud.our_price_inflation import EstimateDating, SeriesData
from services.our_price import HistoryContract
from services.zone_rules import Zone


@dataclass(frozen=True)
class PoolLine:
    """Строка истории, принятая в цены: кандидат с точным нетто (спека §3.1 п. 2)."""

    position_item_id: int
    contract_id: int
    family_id: int
    variant_id: int
    context_id: int
    #: Единица каталожной строки: по ней приводятся цены и сравниваются строки.
    unit_id: int
    #: Цепочка разделов строки; названия — в `WorkPricesPool.chains`.
    chain_id: int
    zone: Zone | None
    #: parameter_id -> value_id | `None` («не уточнено»); пусто у варианта на замещённой схеме.
    main_values: Mapping[int, int | None]
    #: Главные параметры контекста со значением `path_conflict`.
    conflicted: frozenset[int]
    title: str
    #: `normalized_job_title` каталожной строки позиции; `None` — у позиции нет каталожной строки.
    normalized_title: str | None
    #: Заголовок последнего звена цепочки разделов; `None` — у цепочки нет названий.
    section: str | None
    quantity: Decimal
    #: Единица строки сметы (символ), как в файле; `None` — не указана.
    unit_symbol: str | None
    #: Нетто без приведения, точное: `unit_price * 100 / (100 + vat_base)`.
    nominal_net: Fraction
    vat_base: Decimal


@dataclass(frozen=True)
class RejectedLine:
    """Строка истории, не вошедшая в цены, и первая сработавшая причина (спека §5)."""

    position_item_id: int
    contract_id: int
    family_id: int
    #: `price_error`, `lump`, `no_vat_base`, `no_unit`, `below_min`.
    reason: str


@dataclass(frozen=True)
class WorkTypeRef:
    id: int
    title: str


@dataclass(frozen=True)
class FamilyInfo:
    id: int
    title: str
    unit_id: int | None
    category_id: int | None
    archived: bool


@dataclass(frozen=True)
class VariantMainInfo:
    parameter_id: int
    name: str
    value_id: int | None
    text: str | None


@dataclass(frozen=True)
class VariantInfo:
    id: int
    family_id: int
    #: Подпись «Семья · значение · значение».
    label: str
    mains: tuple[VariantMainInfo, ...]


@dataclass(frozen=True)
class ContextInfo:
    """Контекст строк пула; своего названия у контекста нет: это `standard_job_title` его
    каталожной строки (как в `crud/semantic.list_contexts`)."""

    id: int
    title: str
    family_id: int
    variant_id: int


@dataclass(frozen=True)
class WorkPricesPool:
    """Всё, что читают ответы раздела, из одного снимка базы; метка `version` — этого объекта."""

    version: str
    contracts: Mapping[int, HistoryContract]
    lines: tuple[PoolLine, ...]
    rejected: tuple[RejectedLine, ...]
    #: семья -> причина -> число строк, отсечённых SQL загрузчика (спека §5).
    sql_excluded: Mapping[int, Mapping[str, int]]
    #: Все ряды индексов (id ряда -> ряд с годами) и датировка смет истории (estimate_id ->
    #: датировка, порядок как у `plan_history_inflation`): вход `build_inflation_plan`.
    series: Mapping[int, SeriesData]
    dating: Mapping[int, EstimateDating]
    #: Виды работ в порядке справочника.
    work_types: tuple[WorkTypeRef, ...] = ()
    categories: Mapping[int, str] = field(default_factory=dict)
    rate_classes: Mapping[int, str] = field(default_factory=dict)
    units: Mapping[int, str] = field(default_factory=dict)
    families: Mapping[int, FamilyInfo] = field(default_factory=dict)
    variants: Mapping[int, VariantInfo] = field(default_factory=dict)
    contexts: Mapping[int, ContextInfo] = field(default_factory=dict)
    #: chain_id -> названия разделов цепочки от корня к позиции.
    chains: Mapping[int, tuple[str, ...]] = field(default_factory=dict)
