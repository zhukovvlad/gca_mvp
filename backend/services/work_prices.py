"""Пул раздела «Цены работ» и расчёт над ним (спека `2026-12-20-work-prices-design.md` §3.1, §4).

Пул — неизменяемые датаклассы. Его читает `crud/work_prices_load.py` одним снимком базы, держит
`services/work_prices_cache.py`. Ниже пула — чистый расчёт раздела (список, карточка, раскрытия,
«Договоры»): он берёт числа только из `pool.lines`, строки из `pool.rejected` в них не входят.
Ни базы, ни SQLAlchemy тут нет: пул — значение, которое можно собрать в тесте руками.
"""

from __future__ import annotations

import statistics
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from decimal import Context, Decimal, DivisionByZero, InvalidOperation, Overflow, localcontext
from fractions import Fraction
from typing import Any, Literal

from crud.common import DomainError
from crud.comparison import (
    VAT_MODE_NET,
    VAT_MODE_OWN,
    VAT_MODE_SINGLE,
    InflationPlan,
    _mode_then_larger,
    validate_display_params,
)
from crud.our_price_inflation import EstimateDating, SeriesData, build_inflation_plan
from money.inflation import YearMonth, current_period
from money.vat import quantize_money
from parser.sanitize_text import NormalizationUnavailableError, normalize_job_title_with_lemmatization
from parser.summary_block import ARITHMETIC_PRECISION
from services.our_price import HistoryContract
from services.price_votes import ContractPrice, VoteStats, contract_votes
from services.work_types_filter import WorkTypeKey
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
    #: Нормализованное название (лемматизатор, как у строк каталога); `None` — лемматизатора нет.
    normalized_title: str | None = None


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


# ---------------------------------------------------------------------------
#  Расчёт раздела (спека §4.2–§4.6, §5)
# ---------------------------------------------------------------------------

#: Договоров общих вариантов меньше этого — договор в «сравнивать рано» (спека §4.4).
MIN_SHARED_VARIANTS = 3

#: Пропуски `_line_ok`, оставляющие только фасеты (`values`): для признака точки облака `in_filter`.
_SKIP_NON_FACETS = frozenset({"work_types", "zone", "rate_class", "period"})
#: Основных единиц в фильтре списка; остальные — «другие» (`unit_id=other`).
MAIN_UNIT_SYMBOLS = ("м²", "м³", "шт", "м", "т")
_UNIT_ALIASES = {"м2": "м²", "м3": "м³"}
#: Контекст расчёта: точный, ловушки включены, глобальный не наследуется.
_CONTEXT = Context(prec=ARITHMETIC_PRECISION, traps=[Overflow, DivisionByZero, InvalidOperation])
_RATIO_PLACES = Decimal("0.0001")

CODE_FAMILY_NOT_FOUND = "family_not_found"
CODE_NOT_IN_POOL = "not_in_pool"
UNIT_OTHER = "other"


@dataclass(frozen=True)
class Display:
    vat_mode: str = VAT_MODE_NET
    single_rate: Decimal | None = None
    series_id: int | None = None
    target_month: YearMonth | None = None


@dataclass(frozen=True)
class Selection:
    work_types: frozenset[WorkTypeKey] | None = None
    zone: Zone | None = None
    rate_class_id: int | None = None
    period_from: YearMonth | None = None
    period_to: YearMonth | None = None
    #: parameter_id -> выбранные значения; `None` в наборе — «не уточнено».
    values: Mapping[int, frozenset[int | None]] = field(default_factory=dict)
    #: Слова запроса (`parse_query`); `None` — поиска нет.
    q: tuple[str, ...] | None = None


@dataclass(frozen=True)
class ResolvedDisplay:
    """Показ с применёнными умолчаниями: то, что ответ возвращает и подписывает."""

    vat_mode: str
    single_rate: Decimal | None
    series_id: int | None
    target_month: YearMonth | None
    #: Ставки договоров выборки, по возрастанию.
    rate_options: tuple[Decimal, ...]
    plan: InflationPlan | None


@dataclass(frozen=True)
class Dominant:
    contractor_id: int
    contractor_title: str
    contracts: int


@dataclass(frozen=True)
class TypeStats:
    """Блок одного вида договора (спека §4.4). Деньги — в копейках; `usual`, `q1`, `q3` — `None`
    при договорах меньше трёх, тогда `low`/`high` — крайние строки вида."""

    work_type_id: WorkTypeKey
    title: str
    contracts: int
    lines: int
    objects: int
    contractors: int
    usual: Decimal | None
    q1: Decimal | None
    q3: Decimal | None
    homogeneous: bool
    low: Decimal
    high: Decimal
    dominant: Dominant | None
    #: Цены договоров (медиана его строк, минимум и максимум) — для мини-шкалы.
    contract_prices: tuple[ContractPrice, ...]
    #: Вилка цен договоров (медианы договоров в показанных ценах); `None`, пока обычной цены нет.
    contract_low: Decimal | None = None
    contract_high: Decimal | None = None
    #: Ступень выброса по договору: 1 — цена в 2–3 раза от обычной в любую сторону, 2 — в 3 раза и больше;
    #: считается по нетто после приведения, договоры без выброса не входят; без обычной цены — пусто.
    outliers: Mapping[int, tuple[int, bool | None]] = field(default_factory=dict)


@dataclass(frozen=True)
class Excluded:
    total: int
    by_reason: Mapping[str, int]


@dataclass(frozen=True)
class CloudPoint:
    context_id: int
    contract_id: int
    variant_id: int
    work_type_id: WorkTypeKey
    price: Decimal
    lines: int
    #: Нетто пары после приведения к обычной цене нетто её вида; `None` — обычной цены нет.
    ratio: Decimal | None
    #: Строка точки проходит фасеты (`Selection.values`); `False` — точка вне фильтра состава, фронт её гасит.
    in_filter: bool = True
    #: Ступень выброса точки (0, 1, 2) и направление (`True` — выше обычной цены вида, `None` при 0):
    #: по точному нетто, той же функцией, что у варианта и списка.
    outlier: int = 0
    outlier_above: bool | None = None


@dataclass(frozen=True)
class VariantRow:
    variant_id: int
    label: str
    values: tuple[VariantMainInfo, ...]
    contracts: int
    lines: int
    types: tuple[TypeStats, ...]
    single_contract: bool
    unspecified: bool


@dataclass(frozen=True)
class FacetValue:
    #: `"none"`, `"conflict"` или номер значения строкой.
    key: str
    value_id: int | None
    text: str | None
    lines: int


@dataclass(frozen=True)
class Facet:
    parameter_id: int
    name: str
    values: tuple[FacetValue, ...]


@dataclass(frozen=True)
class FilterOption:
    key: int | str | None
    title: str
    count: int


@dataclass(frozen=True)
class CardFilters:
    work_types: tuple[FilterOption, ...]
    zones: tuple[FilterOption, ...]
    rate_classes: tuple[FilterOption, ...]
    period: tuple[YearMonth | None, YearMonth | None]
    facets: tuple[Facet, ...]


@dataclass(frozen=True)
class FamilyCardResult:
    family: FamilyInfo
    display: ResolvedDisplay
    types: tuple[TypeStats, ...]
    cloud: tuple[CloudPoint, ...]
    variants: tuple[VariantRow, ...]
    filters: CardFilters
    excluded: Excluded


@dataclass(frozen=True)
class ContextContract:
    contract_id: int
    price: Decimal
    lines: int
    ratio: Decimal | None


@dataclass(frozen=True)
class ContextRow:
    context_id: int
    title: str
    section: str | None
    zone: Zone | None
    contracts: tuple[ContextContract, ...]


@dataclass(frozen=True)
class LineRow:
    position_item_id: int
    contract_id: int
    title: str
    section: str | None
    quantity: Decimal
    unit_symbol: str | None
    price: Decimal
    ratio: Decimal | None


@dataclass(frozen=True)
class ContractDeviation:
    contract_id: int
    work_type_id: WorkTypeKey
    #: Медиана отношений минус 1; `None` — общих вариантов с договорами того же вида нет.
    deviation: Decimal | None
    shared: int


@dataclass(frozen=True)
class ContractsResult:
    display: ResolvedDisplay
    #: Договоры с `shared >= 3`, от большего отклонения к меньшему.
    contracts: tuple[ContractDeviation, ...]
    #: «Сравнивать рано»: `shared < 3`.
    early: tuple[ContractDeviation, ...]


@dataclass(frozen=True)
class FamilyMatch:
    #: `line` — совпала хотя бы одна строка, `family` — только название семьи.
    kind: Literal["family", "line"]
    title: str


@dataclass(frozen=True)
class FamilyRow:
    family_id: int
    title: str
    category_id: int | None
    unit_id: int | None
    types: tuple[TypeStats, ...]
    contracts: int
    lines: int
    period: tuple[YearMonth | None, YearMonth | None]
    #: Для каждого вида с обычной ценой: отношения цен договоров к ней (нетто после приведения).
    dots: Mapping[WorkTypeKey, tuple[Decimal, ...]]
    #: Выброс каждой точки `dots` (ступень, выше ли обычной цены) по точному нетто; тот же порядок.
    dot_outliers: Mapping[WorkTypeKey, tuple[tuple[int, bool | None], ...]]
    #: Наибольший `q3 / q1` среди видов с обычной ценой; `None` — обычной цены нет.
    spread: Decimal | None
    match: FamilyMatch | None


@dataclass(frozen=True)
class ListSummary:
    families_total: int
    families_with_usual: int
    lines_total: int
    lines_under_usual: int
    #: (вид, название, договоров) по всем отобранным семьям.
    contracts_by_type: tuple[tuple[WorkTypeKey, str, int], ...]
    dominant: Dominant | None


@dataclass(frozen=True)
class UnitCount:
    #: Номер единицы строкой либо `other`.
    key: str
    unit_id: int | None
    title: str
    families: int


@dataclass(frozen=True)
class CategoryCount:
    category_id: int | None
    title: str
    families: int


@dataclass(frozen=True)
class FamilyListResult:
    display: ResolvedDisplay
    summary: ListSummary
    units: tuple[UnitCount, ...]
    categories: tuple[CategoryCount, ...]
    families: tuple[FamilyRow, ...]


# ---- числа ----


def _dec(value: Fraction) -> Decimal:
    with localcontext(_CONTEXT):
        return Decimal(value.numerator) / Decimal(value.denominator)


def _money(value: Fraction) -> Decimal:
    result = quantize_money(_dec(value))
    assert result is not None
    return result


def _ratio(value: Fraction) -> Decimal:
    return _dec(value).quantize(_RATIO_PLACES)


def _money_price(price: ContractPrice) -> ContractPrice:
    return ContractPrice(
        contract_id=price.contract_id,
        lines=price.lines,
        price=quantize_money(price.price) or price.price,
        low=quantize_money(price.low) or price.low,
        high=quantize_money(price.high) or price.high,
    )


# ---- показ ----


def resolve_display(pool: WorkPricesPool, contract_ids: Collection[int], display: Display) -> ResolvedDisplay:
    """Умолчания показа и план приведения по договорам выборки (спека §4.2).

    Ряд без месяца — текущий месяц; `single` без ставки — самая частая ставка договоров выборки
    (при равенстве большая). План строится только из смет переданных договоров: дефект даты ДС или
    года ряда у договора вне набора отказа не даёт.

    Raises:
        DomainError 400: показ задан неверно (`validate_display_params`).
        DomainError 404: ряда нет в пуле.
        DomainError 422: отказы плана (`amendment_date_missing`, `missing_inflation_years`).
    """
    validate_display_params(display.vat_mode, display.single_rate, display.series_id, display.target_month)
    wanted = set(contract_ids)
    bases: dict[int, list[Decimal]] = defaultdict(list)
    for line in pool.lines:
        if line.contract_id in wanted:
            bases[line.contract_id].append(line.vat_base)
    contract_rates = [rate for rate in (_mode_then_larger(b) for b in bases.values()) if rate is not None]
    single_rate = display.single_rate
    if display.vat_mode == VAT_MODE_SINGLE and single_rate is None:
        single_rate = _mode_then_larger(contract_rates)

    plan: InflationPlan | None = None
    target_month = None
    if display.series_id is not None:
        series = pool.series.get(display.series_id)
        if series is None:
            raise DomainError(404, f"Ряд индексов {display.series_id} не найден.")
        target_month = display.target_month or current_period()
        estimates = {pool.contracts[cid].estimate_id for cid in wanted if cid in pool.contracts}
        dating = [item for estimate_id, item in pool.dating.items() if estimate_id in estimates]
        plan = build_inflation_plan(series, dating, series_id=display.series_id, target_month=target_month)
    return ResolvedDisplay(
        vat_mode=display.vat_mode,
        single_rate=single_rate,
        series_id=display.series_id,
        target_month=target_month,
        rate_options=tuple(sorted(set(contract_rates))),
        plan=plan,
    )


@dataclass(frozen=True)
class _Priced:
    line: PoolLine
    #: Нетто после приведения: от него отклонения и `ratio`, при любом `vat_mode`.
    net: Fraction
    #: Цена для показа: нетто с НДС по режиму.
    shown: Fraction


def _price(pool: WorkPricesPool, lines: Iterable[PoolLine], shown: ResolvedDisplay) -> list[_Priced]:
    priced = []
    for line in lines:
        net = line.nominal_net
        if shown.plan is not None:
            net = net * Fraction(shown.plan.factor_by_estimate[pool.contracts[line.contract_id].estimate_id])
        if shown.vat_mode == VAT_MODE_OWN:
            gross = net * (1 + Fraction(line.vat_base) / 100)
        elif shown.vat_mode == VAT_MODE_SINGLE and shown.single_rate is not None:
            gross = net * (1 + Fraction(shown.single_rate) / 100)
        else:
            gross = net
        priced.append(_Priced(line, net, gross))
    return priced


# ---- выборка ----


class _Matcher:
    """Поиск по словам: слово входит в наименование или его лемма — в нормализованное (спека §4.6)."""

    def __init__(self, words: Sequence[str]) -> None:
        self._words: list[tuple[str, str | None]] = []
        for word in words:
            try:
                lemma = normalize_job_title_with_lemmatization(word)
            except NormalizationUnavailableError:
                lemma = None
            self._words.append((word.lower(), lemma.lower() if lemma else None))

    def line(self, line: PoolLine) -> bool:
        return self.text(line.title, line.normalized_title)

    def text(self, title: str, normalized: str | None) -> bool:
        low = title.lower()
        norm = normalized.lower() if normalized else None
        return all(
            word in low or (lemma is not None and norm is not None and lemma in norm) for word, lemma in self._words
        )

    def family(self, info: FamilyInfo) -> bool:
        return self.text(info.title, info.normalized_title)


def _line_ok(pool: WorkPricesPool, line: PoolLine, sel: Selection, skip: frozenset[str]) -> bool:
    contract = pool.contracts[line.contract_id]
    if "work_types" not in skip and sel.work_types is not None and contract.work_type_id not in sel.work_types:
        return False
    if "zone" not in skip and sel.zone is not None and line.zone != sel.zone:
        return False
    if "rate_class" not in skip and sel.rate_class_id is not None and contract.rate_class_id != sel.rate_class_id:
        return False
    if "period" not in skip and (sel.period_from is not None or sel.period_to is not None):
        if contract.period is None:
            return False
        if sel.period_from is not None and contract.period < sel.period_from:
            return False
        if sel.period_to is not None and contract.period > sel.period_to:
            return False
    for parameter_id, allowed in sel.values.items():
        if f"values:{parameter_id}" in skip:
            continue
        # конфликт не совпадает ни с каким значением; пустое значение — «не уточнено»
        if parameter_id in line.conflicted or line.main_values.get(parameter_id) not in allowed:
            return False
    return True


def _family_lines(pool: WorkPricesPool, family_id: int) -> list[PoolLine]:
    return [line for line in pool.lines if line.family_id == family_id]


def _select(
    pool: WorkPricesPool,
    lines: Iterable[PoolLine],
    sel: Selection,
    skip: frozenset[str] = frozenset(),
) -> list[PoolLine]:
    """Строки, прошедшие фильтры (спека §4.3). `q` оставляет контексты с совпавшей строкой."""
    chosen = [line for line in lines if _line_ok(pool, line, sel, skip)]
    if sel.q and "q" not in skip:
        matcher = _Matcher(sel.q)
        contexts = {line.context_id for line in chosen if matcher.line(line)}
        chosen = [line for line in chosen if line.context_id in contexts]
    return chosen


# ---- блоки вида ----


def _type_title(pool: WorkPricesPool, work_type_id: WorkTypeKey) -> str:
    if work_type_id is None:
        return "Вид не указан"
    for ref in pool.work_types:
        if ref.id == work_type_id:
            return ref.title
    for contract in pool.contracts.values():
        if contract.work_type_id == work_type_id and contract.work_type_title:
            return contract.work_type_title
    return f"Вид {work_type_id}"


def _type_order(pool: WorkPricesPool, ids: Iterable[WorkTypeKey]) -> list[WorkTypeKey]:
    position = {ref.id: index for index, ref in enumerate(pool.work_types)}

    def key(work_type_id: WorkTypeKey) -> tuple[int, int]:
        if work_type_id is None:
            return (2, 0)
        return (0, position[work_type_id]) if work_type_id in position else (1, work_type_id)

    return sorted(set(ids), key=key)


def _contract_medians(items: Iterable[tuple[int, Fraction]]) -> dict[int, Fraction]:
    by_contract: dict[int, list[Fraction]] = defaultdict(list)
    for contract_id, value in items:
        by_contract[contract_id].append(value)
    return {cid: statistics.median(values) for cid, values in by_contract.items()}


@dataclass(frozen=True)
class _TypeCalc:
    stats: TypeStats
    shown: VoteStats
    #: Голос на нетто после приведения: однородность и разброс не зависят от режима НДС.
    net: VoteStats
    #: Обычная цена нетто (после приведения) вида; от неё `ratio` и точки.
    usual_net: Fraction | None
    contract_nets: Mapping[int, Fraction]


#: Выброс: цена договора в 2 раза и больше (ступень 1) или в 3 раза и больше (ступень 2) от обычной цены вида.
OUTLIER_STEP_ONE = Fraction(2)
OUTLIER_STEP_TWO = Fraction(3)


def _outlier(net: Fraction, usual: Fraction | None) -> tuple[int, bool | None]:
    """Ступень выброса и направление (`True` — выше обычной цены) по точному нетто после приведения.
    Единственное место правила: облако, полоса списка и вариант берут ступень отсюда, а не из округлённого
    `ratio`. Нет обычной цены или цена не положительная — `(0, None)`."""
    if not usual or net <= 0:
        return 0, None
    ratio = net / usual
    times = max(ratio, 1 / ratio)
    if times >= OUTLIER_STEP_TWO:
        return 2, ratio > 1
    if times >= OUTLIER_STEP_ONE:
        return 1, ratio > 1
    return 0, None


def _outlier_steps(contract_nets: Mapping[int, Fraction], usual: Fraction | None) -> dict[int, tuple[int, bool | None]]:
    """Выбросы по договорам вида; договоры без выброса не входят."""
    found = {cid: _outlier(net, usual) for cid, net in contract_nets.items()}
    return {cid: out for cid, out in found.items() if out[0] > 0}


def _type_calcs(pool: WorkPricesPool, priced: Sequence[_Priced], vat_mode: str) -> dict[WorkTypeKey, _TypeCalc]:
    """`TypeStats` по видам на показанных ценах; вид без строк блока не получает."""
    groups: dict[WorkTypeKey, list[_Priced]] = defaultdict(list)
    for item in priced:
        groups[pool.contracts[item.line.contract_id].work_type_id].append(item)
    result: dict[WorkTypeKey, _TypeCalc] = {}
    for work_type_id in _type_order(pool, groups):
        group = groups[work_type_id]
        shown = contract_votes((p.line.contract_id, p.shown) for p in group)
        net = shown if vat_mode == VAT_MODE_NET else contract_votes((p.line.contract_id, p.net) for p in group)
        contract_ids = {p.line.contract_id for p in group}
        contracts = [pool.contracts[cid] for cid in contract_ids]
        per_contractor: Counter[int] = Counter(c.contractor_id for c in contracts)
        dominant = None
        top_id, top_count = per_contractor.most_common(1)[0]
        if 2 * top_count > len(contract_ids):
            title = next(c.contractor_title for c in contracts if c.contractor_id == top_id)
            dominant = Dominant(top_id, title, top_count)
        contract_nets = _contract_medians((p.line.contract_id, p.net) for p in group)
        contract_prices = tuple(_money_price(price) for price in shown.contracts)
        prices = [price.price for price in contract_prices]
        stats = TypeStats(
            work_type_id=work_type_id,
            title=_type_title(pool, work_type_id),
            contracts=len(contract_ids),
            lines=len(group),
            objects=len({c.object_id for c in contracts if c.object_id is not None}),
            contractors=len(per_contractor),
            usual=None if shown.usual is None else _money(shown.usual),
            q1=None if shown.q1 is None else _money(shown.q1),
            q3=None if shown.q3 is None else _money(shown.q3),
            homogeneous=net.homogeneous,
            low=_money(shown.low),
            high=_money(shown.high),
            dominant=dominant,
            contract_prices=contract_prices,
            contract_low=min(prices) if prices and shown.usual is not None else None,
            contract_high=max(prices) if prices and shown.usual is not None else None,
            outliers=_outlier_steps(contract_nets, net.usual),
        )
        result[work_type_id] = _TypeCalc(
            stats=stats,
            shown=shown,
            net=net,
            usual_net=net.usual,
            contract_nets=contract_nets,
        )
    return result


def _ratio_to_usual(
    pool: WorkPricesPool, calcs: Mapping[WorkTypeKey, _TypeCalc], contract_id: int, net: Fraction
) -> Decimal | None:
    calc = calcs.get(pool.contracts[contract_id].work_type_id)
    usual = None if calc is None else calc.usual_net
    return None if usual is None else _ratio(net / usual)


def _excluded(pool: WorkPricesPool, family_id: int) -> Excluded:
    """Причины отбора при сборке пула и отсечённые SQL загрузчика; без фильтров карточки (спека §5)."""
    by_reason: Counter[str] = Counter()
    for rejected in pool.rejected:
        if rejected.family_id == family_id:
            by_reason[rejected.reason] += 1
    for reason, count in pool.sql_excluded.get(family_id, {}).items():
        by_reason[reason] += count
    counted = {reason: count for reason, count in by_reason.items() if count}
    return Excluded(total=sum(counted.values()), by_reason=counted)


# ---- карточка ----


def _family(pool: WorkPricesPool, family_id: int) -> FamilyInfo:
    info = pool.families.get(family_id)
    if info is None:
        raise DomainError(404, f"Семья {family_id} не найдена.", code=CODE_FAMILY_NOT_FOUND)
    return info


def _not_in_pool(pool: WorkPricesPool, what: str) -> DomainError:
    return DomainError(
        404,
        f"{what} нет в текущей версии данных.",
        code=CODE_NOT_IN_POOL,
        context={"pool_version": pool.version},
    )


@dataclass(frozen=True)
class _View:
    """Выборка семьи с ценами: общая основа карточки и её частей."""

    lines: list[PoolLine]
    display: ResolvedDisplay
    priced: list[_Priced]
    calcs: dict[WorkTypeKey, _TypeCalc]


def _view(pool: WorkPricesPool, family_id: int, sel: Selection, display: Display) -> _View:
    lines = _select(pool, _family_lines(pool, family_id), sel)
    shown = resolve_display(pool, {line.contract_id for line in lines}, display)
    priced = _price(pool, lines, shown)
    return _View(lines, shown, priced, _type_calcs(pool, priced, shown.vat_mode))


def _price_wide(pool: WorkPricesPool, lines: list[PoolLine], shown: ResolvedDisplay) -> list[_Priced]:
    """Цены строк облака без фасетов. Договоры основной выборки — по её плану приведения. Договоры, которых
    в нём нет (все их строки вне фасета), — по плану выборки без фасетов; если он не строится (нет даты ДС,
    нет года ряда), каждый договор приводится сам по себе, а отказавший пропускается: это только фон,
    карточка не отказывает."""
    plan = shown.plan
    if plan is None:
        return _price(pool, lines, shown)
    known = plan.factor_by_estimate
    own = [ln for ln in lines if pool.contracts[ln.contract_id].estimate_id in known]
    rest = [ln for ln in lines if pool.contracts[ln.contract_id].estimate_id not in known]
    priced = _price(pool, own, shown)
    if not rest:
        return priced
    display = Display(shown.vat_mode, shown.single_rate, shown.series_id, shown.target_month)
    try:
        # быстрый путь: один план на всю выборку без фасетов
        widened = resolve_display(pool, {ln.contract_id for ln in lines}, display)
    except DomainError:
        # план отказал из-за одного договора — остальные приводятся каждый сам по себе, отказавший пропускается
        by_contract: dict[int, list[PoolLine]] = defaultdict(list)
        for ln in rest:
            by_contract[ln.contract_id].append(ln)
        for contract_id, items in sorted(by_contract.items()):
            try:
                alone = resolve_display(pool, {contract_id}, display)
            except DomainError:
                continue
            priced += _price(pool, items, replace(shown, plan=alone.plan))
        return priced
    return priced + _price(pool, rest, replace(shown, plan=widened.plan))


def _cloud(pool: WorkPricesPool, view: _View, family_id: int, sel: Selection) -> list[CloudPoint]:
    """Облако по выборке БЕЗ фасетов: точки вне фильтра состава гаснут, а не пропадают (дизайн §6.6).
    Цены и `ratio` — как у обычных точек (`ratio` к обычной цене выборки с фасетами)."""
    priced = view.priced
    if sel.values:
        wide = _select(pool, _family_lines(pool, family_id), replace(sel, values={}))
        priced = _price_wide(pool, wide, view.display)
    pairs: dict[tuple[int, int], list[_Priced]] = defaultdict(list)
    for item in priced:
        pairs[(item.line.context_id, item.line.contract_id)].append(item)
    points = []
    for (context_id, contract_id), items in sorted(pairs.items()):
        net = statistics.median(p.net for p in items)
        calc = view.calcs.get(pool.contracts[contract_id].work_type_id)
        outlier = _outlier(net, None if calc is None else calc.usual_net)
        points.append(
            CloudPoint(
                context_id=context_id,
                contract_id=contract_id,
                variant_id=items[0].line.variant_id,
                work_type_id=pool.contracts[contract_id].work_type_id,
                price=_money(statistics.median(p.shown for p in items)),
                lines=len(items),
                ratio=_ratio_to_usual(pool, view.calcs, contract_id, net),
                outlier=outlier[0],
                outlier_above=outlier[1],
                in_filter=all(_line_ok(pool, p.line, sel, _SKIP_NON_FACETS) for p in items),
            )
        )
    return points


def _variant_rows(pool: WorkPricesPool, view: _View) -> list[VariantRow]:
    by_variant: dict[int, list[_Priced]] = defaultdict(list)
    for item in view.priced:
        by_variant[item.line.variant_id].append(item)
    rows = []
    for variant_id, items in by_variant.items():
        info = pool.variants.get(variant_id)
        calcs = _type_calcs(pool, items, view.display.vat_mode)
        mains = info.mains if info else ()
        rows.append(
            VariantRow(
                variant_id=variant_id,
                label=info.label if info else f"Вариант {variant_id}",
                values=mains,
                contracts=len({p.line.contract_id for p in items}),
                lines=len(items),
                types=tuple(calc.stats for calc in calcs.values()),
                single_contract=all(calc.stats.contracts == 1 for calc in calcs.values()),
                unspecified=any(main.value_id is None for main in mains),
            )
        )
    return sorted(rows, key=lambda row: (-row.contracts, -row.lines, row.variant_id))


def _facets(pool: WorkPricesPool, family_id: int, sel: Selection) -> list[Facet]:
    texts: dict[int, tuple[str, dict[int, str | None]]] = {}
    for variant in sorted((v for v in pool.variants.values() if v.family_id == family_id), key=lambda v: v.id):
        for main in variant.mains:
            _name, values = texts.setdefault(main.parameter_id, (main.name, {}))
            if main.value_id is not None:
                values.setdefault(main.value_id, main.text)
    family_lines = _family_lines(pool, family_id)
    facets = []
    for parameter_id, (name, values) in texts.items():
        scope = _select(pool, family_lines, sel, frozenset({f"values:{parameter_id}"}))
        counts: Counter[str] = Counter()
        for line in scope:
            if parameter_id in line.conflicted:
                counts["conflict"] += 1
            else:
                value = line.main_values.get(parameter_id)
                counts["none" if value is None else str(value)] += 1
        entries = [
            FacetValue(key=str(value_id), value_id=value_id, text=text, lines=counts[str(value_id)])
            for value_id, text in sorted(values.items(), key=lambda item: (item[1] or "", item[0]))
            if counts[str(value_id)]
        ]
        if counts["none"]:
            entries.append(FacetValue("none", None, None, counts["none"]))
        if counts["conflict"]:
            entries.append(FacetValue("conflict", None, None, counts["conflict"]))
        facets.append(Facet(parameter_id, name, tuple(entries)))
    return facets


def _filters(pool: WorkPricesPool, family_id: int, sel: Selection) -> CardFilters:
    """Варианты фильтров с числами; у каждого фильтра счёт — без него самого."""
    family_lines = _family_lines(pool, family_id)

    def contracts_of(skip: str) -> set[int]:
        return {line.contract_id for line in _select(pool, family_lines, sel, frozenset({skip}))}

    by_type: Counter[WorkTypeKey] = Counter(pool.contracts[cid].work_type_id for cid in contracts_of("work_types"))
    work_types = [FilterOption(ref.id, ref.title, by_type.get(ref.id, 0)) for ref in pool.work_types]
    known = {ref.id for ref in pool.work_types}
    for work_type_id in _type_order(pool, by_type):
        if work_type_id is not None and work_type_id not in known:
            work_types.append(FilterOption(work_type_id, _type_title(pool, work_type_id), by_type[work_type_id]))
    if by_type.get(None):
        work_types.append(FilterOption(None, _type_title(pool, None), by_type[None]))

    zones: Counter[str] = Counter(
        line.zone for line in _select(pool, family_lines, sel, frozenset({"zone"})) if line.zone is not None
    )
    classes: Counter[int] = Counter(pool.contracts[cid].rate_class_id for cid in contracts_of("rate_class"))
    periods = [pool.contracts[cid].period for cid in contracts_of("period") if pool.contracts[cid].period is not None]
    return CardFilters(
        work_types=tuple(work_types),
        zones=tuple(FilterOption(zone, zone, count) for zone, count in sorted(zones.items())),
        rate_classes=tuple(
            FilterOption(class_id, pool.rate_classes.get(class_id, str(class_id)), count)
            for class_id, count in sorted(classes.items())
        ),
        period=(min(periods, default=None), max(periods, default=None)),
        facets=tuple(_facets(pool, family_id, sel)),
    )


def family_card(pool: WorkPricesPool, family_id: int, selection: Selection, display: Display) -> FamilyCardResult:
    """Карточка семьи: блоки видов, облако, варианты, фильтры и потери (спека §4.4, §4.5, §5)."""
    family = _family(pool, family_id)
    view = _view(pool, family_id, selection, display)
    return FamilyCardResult(
        family=family,
        display=view.display,
        types=tuple(calc.stats for calc in view.calcs.values()),
        cloud=tuple(_cloud(pool, view, family_id, selection)),
        variants=tuple(_variant_rows(pool, view)),
        filters=_filters(pool, family_id, selection),
        excluded=_excluded(pool, family_id),
    )


def variant_contexts(
    pool: WorkPricesPool, family_id: int, variant_id: int, selection: Selection, display: Display
) -> list[ContextRow]:
    """Контексты варианта: по договорам цена в контексте, число строк и `ratio` (спека §4.4)."""
    return variant_contexts_with_display(pool, family_id, variant_id, selection, display)[0]


def variant_contexts_with_display(
    pool: WorkPricesPool, family_id: int, variant_id: int, selection: Selection, display: Display
) -> tuple[list[ContextRow], ResolvedDisplay]:
    """То же и показ, применённый к выборке: ответу маршрута нужны подпись, ставка и план приведения."""
    _family(pool, family_id)
    info = pool.variants.get(variant_id)
    if info is None or info.family_id != family_id:
        raise _not_in_pool(pool, f"Варианта {variant_id}")
    view = _view(pool, family_id, selection, display)
    by_context: dict[int, list[_Priced]] = defaultdict(list)
    for item in view.priced:
        if item.line.variant_id == variant_id:
            by_context[item.line.context_id].append(item)
    rows = []
    for context_id, items in by_context.items():
        by_contract: dict[int, list[_Priced]] = defaultdict(list)
        for item in items:
            by_contract[item.line.contract_id].append(item)
        contracts = [
            ContextContract(
                contract_id=contract_id,
                price=_money(statistics.median(p.shown for p in group)),
                lines=len(group),
                ratio=_ratio_to_usual(pool, view.calcs, contract_id, statistics.median(p.net for p in group)),
            )
            for contract_id, group in by_contract.items()
        ]
        first = min(items, key=lambda p: p.line.position_item_id).line
        context = pool.contexts.get(context_id)
        rows.append(
            ContextRow(
                context_id=context_id,
                title=context.title if context else first.title,
                section=first.section,
                zone=first.zone,
                contracts=tuple(sorted(contracts, key=lambda c: (c.price, c.contract_id))),
            )
        )
    return sorted(rows, key=lambda row: (row.title, row.context_id)), view.display


def context_lines(
    pool: WorkPricesPool, family_id: int, context_id: int, selection: Selection, display: Display
) -> list[LineRow]:
    """Строки сметы контекста от дешёвой к дорогой (спека §6)."""
    return context_lines_with_display(pool, family_id, context_id, selection, display)[0]


def context_lines_with_display(
    pool: WorkPricesPool, family_id: int, context_id: int, selection: Selection, display: Display
) -> tuple[list[LineRow], ResolvedDisplay]:
    """То же и показ, применённый к выборке (см. `variant_contexts_with_display`)."""
    _family(pool, family_id)
    context = pool.contexts.get(context_id)
    if context is None or context.family_id != family_id:
        raise _not_in_pool(pool, f"Контекста {context_id}")
    view = _view(pool, family_id, selection, display)
    rows = [
        LineRow(
            position_item_id=item.line.position_item_id,
            contract_id=item.line.contract_id,
            title=item.line.title,
            section=item.line.section,
            quantity=item.line.quantity,
            unit_symbol=item.line.unit_symbol,
            price=_money(item.shown),
            ratio=_ratio_to_usual(pool, view.calcs, item.line.contract_id, item.net),
        )
        for item in view.priced
        if item.line.context_id == context_id
    ]
    return sorted(rows, key=lambda row: (row.price, row.position_item_id)), view.display


def family_contracts(pool: WorkPricesPool, family_id: int, selection: Selection, display: Display) -> ContractsResult:
    """«Договоры»: отклонение договора от остальных договоров ТОГО ЖЕ вида по общим вариантам.

    `r` = нетто договора в варианте / медиана нетто остальных договоров вида в нём (после приведения);
    `deviation` = медиана `r` минус 1; `shared` — число вариантов, где `r` определено.
    """
    _family(pool, family_id)
    view = _view(pool, family_id, selection, display)
    nets: dict[tuple[int, WorkTypeKey], dict[int, list[Fraction]]] = defaultdict(lambda: defaultdict(list))
    for item in view.priced:
        work_type_id = pool.contracts[item.line.contract_id].work_type_id
        key = (item.line.variant_id, work_type_id)
        nets[key][item.line.contract_id].append(item.net)
    ratios: dict[int, list[Fraction]] = defaultdict(list)
    for per_contract in nets.values():
        medians = {cid: statistics.median(values) for cid, values in per_contract.items()}
        for contract_id, net in medians.items():
            others = [value for cid, value in medians.items() if cid != contract_id]
            if others:
                ratios[contract_id].append(net / statistics.median(others))
    rows = []
    for contract_id in sorted({item.line.contract_id for item in view.priced}):
        found = ratios.get(contract_id, [])
        rows.append(
            ContractDeviation(
                contract_id=contract_id,
                work_type_id=pool.contracts[contract_id].work_type_id,
                deviation=_ratio(statistics.median(found) - 1) if found else None,
                shared=len(found),
            )
        )
    full = [row for row in rows if row.shared >= MIN_SHARED_VARIANTS]
    early = [row for row in rows if row.shared < MIN_SHARED_VARIANTS]
    return ContractsResult(
        display=view.display,
        contracts=tuple(sorted(full, key=lambda r: (-(r.deviation or 0), r.contract_id))),
        early=tuple(sorted(early, key=lambda r: (-r.shared, r.contract_id))),
    )


# ---- список ----


def _period_of(pool: WorkPricesPool, contract_ids: Iterable[int]) -> tuple[YearMonth | None, YearMonth | None]:
    periods = [pool.contracts[cid].period for cid in contract_ids if pool.contracts[cid].period is not None]
    return (min(periods, default=None), max(periods, default=None))


def _list_dominant(pool: WorkPricesPool, contract_ids: set[int]) -> Dominant | None:
    per_contractor: Counter[int] = Counter(pool.contracts[cid].contractor_id for cid in contract_ids)
    if not per_contractor:
        return None
    top_id, top_count = per_contractor.most_common(1)[0]
    if 2 * top_count <= len(contract_ids):
        return None
    title = next(
        pool.contracts[cid].contractor_title for cid in contract_ids if pool.contracts[cid].contractor_id == top_id
    )
    return Dominant(top_id, title, top_count)


SORT_KEYS = ("title", "contracts", "lines", "usual", "spread", "period")
SORT_DIRS = ("asc", "desc")


def _first_usual(row: FamilyRow) -> Decimal | None:
    """Обычная цена первого вида, у которого она есть, — в порядке, в котором строка списка рисует виды."""
    return next((stats.usual for stats in row.types if stats.usual is not None), None)


def _sort_value(row: FamilyRow, sort: str) -> Any:
    """Значение столбца для порядка; `None` — пусто (такие строки идут в конце при любом направлении)."""
    if sort == "title":
        return row.title.casefold()
    if sort == "contracts":
        return row.contracts
    if sort == "lines":
        return row.lines
    if sort == "usual":
        return _first_usual(row)
    if sort == "spread":
        return row.spread
    if sort == "period":
        first, last = row.period
        if last is None:
            return None
        return (last.year, last.month, (first.year, first.month) if first is not None else (0, 0))
    raise ValueError(f"unknown sort {sort!r}")


def _sorted_rows(rows: list[FamilyRow], sort: str, sort_dir: str) -> list[FamilyRow]:
    """Порядок списка по столбцу; при равенстве — больше строк, затем название, затем номер семьи."""
    ordered = sorted(rows, key=lambda r: (-r.lines, r.title, r.family_id))
    values = [(row, _sort_value(row, sort)) for row in ordered]
    present = [(row, value) for row, value in values if value is not None]
    absent = [row for row, value in values if value is None]
    # устойчивая сортировка: при `reverse=True` равные значения сохраняют порядок вторичного ключа
    present.sort(key=lambda item: item[1], reverse=sort_dir == "desc")
    return [row for row, _value in present] + absent


def family_list(
    pool: WorkPricesPool,
    *,
    category_id: int | None,
    unit_id: int | Literal["other"] | None,
    work_types: frozenset[WorkTypeKey] | None,
    q: tuple[str, ...] | None,
    sort: str,
    display: Display,
    sort_dir: str = "desc",
) -> FamilyListResult:
    """Список семей и сводка (спека §4.4, §6). Блоки видов — без фильтров карточки, с `work_types`."""
    by_family: dict[int, list[PoolLine]] = defaultdict(list)
    for line in _select(pool, pool.lines, Selection(work_types=work_types)):
        by_family[line.family_id].append(line)

    matcher = _Matcher(q) if q else None
    matches: dict[int, FamilyMatch | None] = {}
    candidates: list[int] = []
    for family_id, lines in sorted(by_family.items()):
        info = pool.families.get(family_id)
        if info is None or info.archived:
            continue
        match = None
        if matcher is not None:
            hit = next((line for line in sorted(lines, key=lambda x: x.position_item_id) if matcher.line(line)), None)
            if hit is not None:
                match = FamilyMatch("line", hit.title)
            elif matcher.family(info):
                match = FamilyMatch("family", info.title)
            else:
                continue
        matches[family_id] = match
        candidates.append(family_id)

    # единицы считаются без своего фильтра, категории — без своего; основные единицы — по числу семей
    unit_counts: Counter[int | None] = Counter(
        pool.families[f].unit_id
        for f in candidates
        if category_id is None or pool.families[f].category_id == category_id
    )
    ids_of: dict[str, list[int]] = defaultdict(list)
    for uid, symbol in pool.units.items():
        ids_of[_UNIT_ALIASES.get(symbol, symbol)].append(uid)
    main_units = {uid for symbol in MAIN_UNIT_SYMBOLS for uid in ids_of[symbol]}
    units = []
    for symbol in MAIN_UNIT_SYMBOLS:
        found = sorted(ids_of[symbol])
        units.append(
            UnitCount(
                str(found[0]) if found else symbol,
                found[0] if found else None,
                symbol,
                sum(unit_counts.get(uid, 0) for uid in found),
            )
        )
    others = sum(count for uid, count in unit_counts.items() if uid is None or uid not in main_units)
    if others:
        units.append(UnitCount(UNIT_OTHER, None, "Другие", others))

    def unit_ok(family_id: int) -> bool:
        uid = pool.families[family_id].unit_id
        if unit_id is None:
            return True
        if unit_id == UNIT_OTHER:
            return uid is None or uid not in main_units
        if uid == unit_id:
            return True
        # единицы с одним символом (м2 и м²) — одна единица фильтра
        symbol = _UNIT_ALIASES.get(pool.units.get(uid, ""), pool.units.get(uid, "")) if uid is not None else None
        wanted = pool.units.get(unit_id)
        return symbol is not None and wanted is not None and symbol == _UNIT_ALIASES.get(wanted, wanted)

    categories_counter: Counter[int | None] = Counter(pool.families[f].category_id for f in candidates if unit_ok(f))
    categories = [
        CategoryCount(cid, pool.categories.get(cid, "Без категории") if cid is not None else "Без категории", count)
        for cid, count in sorted(categories_counter.items(), key=lambda item: (-item[1], item[0] or 0))
    ]
    chosen = [
        f for f in candidates if unit_ok(f) and (category_id is None or pool.families[f].category_id == category_id)
    ]

    contract_ids = {line.contract_id for f in chosen for line in by_family[f]}
    shown = resolve_display(pool, contract_ids, display)
    rows: list[FamilyRow] = []
    lines_under_usual = 0
    for family_id in chosen:
        info = pool.families[family_id]
        lines = by_family[family_id]
        calcs = _type_calcs(pool, _price(pool, lines, shown), shown.vat_mode)
        dots: dict[WorkTypeKey, tuple[Decimal, ...]] = {}
        dot_outliers: dict[WorkTypeKey, tuple[tuple[int, bool | None], ...]] = {}
        spreads: list[Fraction] = []
        for work_type_id, calc in calcs.items():
            if calc.shown.usual is None:
                continue
            if calc.usual_net:
                dots[work_type_id] = tuple(
                    _ratio(net / calc.usual_net) for _cid, net in sorted(calc.contract_nets.items())
                )
                dot_outliers[work_type_id] = tuple(
                    _outlier(net, calc.usual_net) for _cid, net in sorted(calc.contract_nets.items())
                )
            if calc.net.q1 and calc.net.q3 is not None:
                spreads.append(calc.net.q3 / calc.net.q1)
            lines_under_usual += calc.stats.lines
        rows.append(
            FamilyRow(
                family_id=family_id,
                title=info.title,
                category_id=info.category_id,
                unit_id=info.unit_id,
                types=tuple(calc.stats for calc in calcs.values()),
                contracts=len({line.contract_id for line in lines}),
                lines=len(lines),
                period=_period_of(pool, (line.contract_id for line in lines)),
                dots=dots,
                dot_outliers=dot_outliers,
                spread=_ratio(max(spreads)) if spreads else None,
                match=matches[family_id],
            )
        )
    rows = _sorted_rows(rows, sort, sort_dir)

    contracts_of_type: dict[WorkTypeKey, set[int]] = defaultdict(set)
    for f in chosen:
        for line in by_family[f]:
            contracts_of_type[pool.contracts[line.contract_id].work_type_id].add(line.contract_id)
    summary = ListSummary(
        families_total=len(rows),
        families_with_usual=sum(1 for row in rows if any(t.usual is not None for t in row.types)),
        lines_total=sum(row.lines for row in rows),
        lines_under_usual=lines_under_usual,
        contracts_by_type=tuple(
            (work_type_id, _type_title(pool, work_type_id), len(contracts_of_type[work_type_id]))
            for work_type_id in _type_order(pool, contracts_of_type)
        ),
        dominant=_list_dominant(pool, contract_ids),
    )
    return FamilyListResult(
        display=shown, summary=summary, units=tuple(units), categories=tuple(categories), families=tuple(rows)
    )
