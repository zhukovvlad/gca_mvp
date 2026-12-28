"""Свод по этапам одного участника — чистый расчёт (спека
2026-08-27-stage-summary-design.md §2.5–§2.13, §2.16).

Модуль чистый: ни Session, ни ORM, ни импортов из `crud` — литералы на входе,
литералы на выходе; чтение БД и сборка JSON — `crud/stage_summary.py`.
Деление — только `percent_change`, и оно достижимо ТОЛЬКО при базе > 0 (§2.6):
`DivisionByZero` здесь — дефект расчёта, а не отказ пользователю.
"""
from __future__ import annotations

import datetime as dt
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Context, Decimal, DivisionByZero, InvalidOperation, Overflow, localcontext

from money.vat import gross_to_net
from parser.summary_block import ARITHMETIC_PRECISION
from services.category_rollup import (
    SOURCE_ADDITIONAL_WORKS,
    CategoryNode,
    CategoryRef,
    DirectTotals,
    build_tree,
)

STATE_AMOUNT = "amount"
STATE_REMOVED = "removed"
STATE_NOT_EVALUATED = "not_evaluated"
STATE_ABSENT = "absent"

KIND_PERCENT = "percent"
KIND_ABS_ONLY = "abs_only"
KIND_APPEARED = "appeared"
KIND_REAPPEARED = "reappeared"
KIND_REMOVED = "removed"
KIND_DISAPPEARED = "disappeared"
KIND_NONE = "none"

DIR_UP = "up"
DIR_DOWN = "down"
DIR_FLAT = "flat"

REASON_FIRST_COLUMN = "first_column"
REASON_UNKNOWN_VAT_BASE = "unknown_vat_base"
REASON_NO_AMOUNTS = "no_amounts"
REASON_UNALLOCATED = "unallocated"
REASON_ABSENT_ENDPOINT = "absent_endpoint"

_HUNDRED = Decimal(100)
#: Тот же приём, что `money.vat._VAT_CONTEXT` и `crud.comparison._DIV_CONTEXT`:
#: явные трапы БЕЗ Inexact. Приватный контекст соседа не импортируется.
_DIV_CONTEXT = Context(prec=ARITHMETIC_PRECISION, traps=[Overflow, DivisionByZero, InvalidOperation])


@dataclass(frozen=True)
class CellInput:
    gross: Decimal | None
    additional_works_gross: Decimal | None
    row_count: int
    rows_with_amount: int
    rows_not_finite: int


@dataclass(frozen=True)
class Change:
    kind: str
    value: Decimal | None
    direction: str | None
    reason: str | None
    #: Разница в деньгах прохода — только у `percent` и `abs_only`.
    delta: Decimal | None = None


@dataclass(frozen=True)
class Contribution:
    value: Decimal | None
    direction: str | None
    reason: str | None


_NONE_CHANGE = Change(KIND_NONE, None, None, REASON_NO_AMOUNTS)


def cell_states(gross_by_column: Sequence[Decimal | None]) -> list[str]:
    """§2.5: `removed` — по ВСЕМ предыдущим колонкам пути, не по предыдущему шагу."""
    states: list[str] = []
    priced_before = False
    for gross in gross_by_column:
        if gross is None:
            states.append(STATE_ABSENT)
        elif gross != 0:
            states.append(STATE_AMOUNT)
            priced_before = True
        else:
            states.append(STATE_REMOVED if priced_before else STATE_NOT_EVALUATED)
    return states


def direction_of(delta: Decimal) -> str:
    """Направление — по величине, три состояния; равенство — `flat`, не рост."""
    if delta > 0:
        return DIR_UP
    if delta < 0:
        return DIR_DOWN
    return DIR_FLAT


def percent_change(start: Decimal, end: Decimal) -> Decimal:
    """§2.6: процент считается только при строго положительной базе; при
    `start <= 0` — `AssertionError`, деление здесь недостижимо, а не «безопасно
    обработано» (см. докстроку модуля)."""
    assert start > 0, "percent_change достижим только при положительной базе (§2.6)"
    with localcontext(_DIV_CONTEXT):
        return (end / start - 1) * _HUNDRED


def _money_change(start: Decimal, end: Decimal, delta: Decimal | None) -> Change:
    """Процент при положительной базе, иначе абсолютная разница. `delta` передаётся,
    когда разница посчитана точнее, чем вычитанием показанных величин."""
    if delta is None:
        delta = end - start
    if start > 0:
        pct = percent_change(start, end) if delta else Decimal(0)
        return Change(KIND_PERCENT, pct, direction_of(delta), None, delta)
    return Change(KIND_ABS_ONLY, delta, direction_of(delta), None, delta)


def change_between(prev_state: str, cur_state: str, prev_shown: Decimal | None, cur_shown: Decimal | None,
                   *, unavailable_reason: str | None, delta: Decimal | None = None) -> Change:
    """§2.6: матрица переходов между состояниями клетки; несёт контракт
    достижимости деления — `percent_change` вызывается только из ветки
    `amount → amount` и только когда `prev_shown > 0`, иначе величина считается
    вычитанием (`abs_only`), без обращения к `percent_change`."""
    if unavailable_reason is not None:
        return Change(KIND_NONE, None, None, unavailable_reason)
    if prev_state == STATE_AMOUNT and cur_state == STATE_AMOUNT:
        assert prev_shown is not None and cur_shown is not None
        return _money_change(prev_shown, cur_shown, delta)
    if prev_state == STATE_AMOUNT and cur_state == STATE_REMOVED:
        return Change(KIND_REMOVED, None, None, None)
    if prev_state == STATE_AMOUNT and cur_state == STATE_ABSENT:
        return Change(KIND_DISAPPEARED, None, None, None)
    if cur_state == STATE_AMOUNT and prev_state == STATE_REMOVED:
        return Change(KIND_REAPPEARED, None, None, None)
    if cur_state == STATE_AMOUNT:  # prev ∈ {not_evaluated, absent}
        return Change(KIND_APPEARED, None, None, None)
    return _NONE_CHANGE


def contribution_between(first_state: str, last_state: str, first_shown: Decimal | None, last_shown: Decimal | None,
                         *, unavailable_reason: str | None, delta: Decimal | None = None) -> Contribution:
    """§2.7: `absent` не равен нулю — на любом конце даёт `null`; нулевые состояния — ноль денег."""
    if unavailable_reason is not None:
        return Contribution(None, None, unavailable_reason)
    if first_state == STATE_ABSENT or last_state == STATE_ABSENT:
        return Contribution(None, None, REASON_ABSENT_ENDPOINT)
    if delta is None:
        delta = (last_shown or Decimal(0)) - (first_shown or Decimal(0))
    return Contribution(delta, direction_of(delta), None)


TAX_GROSS = "gross"
TAX_NET = "net"
TAX_NONE = "none"
TAX_REASON_SINGLE = "single_rate"
TAX_REASON_MIXED = "mixed_rates"
TAX_REASON_NO_KNOWN = "no_known_rates"
VAT_KNOWN = "known"
VAT_UNKNOWN = "unknown_vat_base"
CONV_FILE_TOTAL_UNAVAILABLE = "file_total_unavailable"


@dataclass(frozen=True)
class ColumnInput:
    offer_id: int
    estimate_id: int
    round_id: int
    stage_no: int
    label: str | None
    held_on: dt.date | None
    vat_rate_base: Decimal | None
    direct: Mapping[int | None, Mapping[str, DirectTotals]]
    file_total_gross: Decimal | None
    overrides_count: int
    overrides_last_at: dt.datetime | None


@dataclass(frozen=True)
class TaxBasis:
    basis: str
    reason: str
    rates_by_column: list[Decimal | None] | None


def pick_tax_basis(rates: Sequence[Decimal | None]) -> TaxBasis:
    """§2.8: три случая по множеству ИЗВЕСТНЫХ ставок среди выбранных колонок."""
    known = {r for r in rates if r is not None}
    if not known:
        return TaxBasis(TAX_NONE, TAX_REASON_NO_KNOWN, None)
    if len(known) == 1:
        return TaxBasis(TAX_GROSS, TAX_REASON_SINGLE, None)
    return TaxBasis(TAX_NET, TAX_REASON_MIXED, list(rates))


def to_shown(gross: Decimal | None, rate: Decimal | None, basis: TaxBasis) -> Decimal | None:
    """§2.8: `None` при неизвестной ставке колонки или при `basis = none` —
    сумма недоступна на любой оси, не только на подписанной валовой."""
    if gross is None or rate is None or basis.basis == TAX_NONE:
        return None
    return gross if basis.basis == TAX_GROSS else gross_to_net(gross, rate)


def shown_delta(start_gross: Decimal | None, start_rate: Decimal | None,
                end_gross: Decimal | None, end_rate: Decimal | None, basis: TaxBasis) -> Decimal | None:
    """Разница двух сумм файла в виде прохода (отсутствие — ноль); `None` при
    недоступном конце. При одной ставке делится разница, а не вычитаются частные.

    Складывать можно только суммы файла, не частные: хвост суммы частных становится
    «ростом» неизменного итога или лишней строкой раскрытия."""
    if start_rate is None or end_rate is None or basis.basis == TAX_NONE:
        return None
    start, end = start_gross or Decimal(0), end_gross or Decimal(0)
    if start_rate == end_rate:
        return to_shown(end - start, end_rate, basis)
    return to_shown(end, end_rate, basis) - to_shown(start, start_rate, basis)


@dataclass(frozen=True)
class Cell:
    state: str
    shown: Decimal | None
    unavailable_reason: str | None
    additional_works_shown: Decimal | None
    rows: CellInput
    change: Change


@dataclass(frozen=True)
class TotalCell:
    """§2.16 (ревизия 28.08.2026, внешнее ревью PR #34): «Итого» — АГРЕГАТ, а не
    статья, и у него НЕТ состояния — ни поля, ни смысла: «снято» / «не
    оценивалась» / «нет в файле» неприменимы к сумме. Отсюда и дырка в наборе
    полей относительно `Cell` — нет `state`, нет `additional_works_shown` (§2.16
    прямо перечисляет, что у типа отсутствует). При известной оси `shown`
    ВСЕГДА число (включая ноль и пустую колонку без единой строки); `None`
    возможен единственно при `unavailable_reason = unknown_vat_base`."""
    shown: Decimal | None
    unavailable_reason: str | None
    rows: CellInput
    change: Change


@dataclass(frozen=True)
class SummaryRow:
    ref: CategoryRef | None
    is_unallocated: bool
    cells: list[Cell]
    bargain: Change
    contribution: Contribution
    children: list[SummaryRow]


@dataclass(frozen=True)
class Convergence:
    categories_sum_gross: Decimal
    file_total_gross: Decimal | None
    converged: bool | None
    delta: Decimal | None
    reason: str | None


def file_convergence(gross: Decimal, file_total: Decimal | None) -> Convergence:
    """Сверка суммы статей с итогом файла «с НДС»: допуска нет, `delta` — статьи минус файл."""
    if file_total is None:
        return Convergence(gross, None, None, None, CONV_FILE_TOTAL_UNAVAILABLE)
    delta = gross - file_total
    return Convergence(gross, file_total, delta == 0, delta, None)


@dataclass(frozen=True)
class ColumnOut:
    input: ColumnInput
    vat_state: str
    total_shown: Decimal | None
    total_change: Change
    convergence: Convergence


@dataclass(frozen=True)
class Kpi:
    stages_selected: int
    categories_with_amount: int
    categories_total: int
    first_to_last: Change


@dataclass(frozen=True)
class Remainder:
    """Часть изменения «Итого», не объяснённая вкладами: статьи, которых нет на
    одном из концов (отсутствие считается нулём)."""
    amount: Decimal
    unallocated: Decimal | None    # доля «Нераспределённого»; None — его вклад посчитан


@dataclass(frozen=True)
class SummaryResult:
    columns: list[ColumnOut]
    rows: list[SummaryRow]
    unallocated: SummaryRow
    total_cells: list[TotalCell]
    display: TaxBasis
    kpi: Kpi
    remainder: Remainder | None


def _extra_subtree(node: CategoryNode, direct: Mapping[int | None, Mapping[str, DirectTotals]]) -> Decimal | None:
    """Допработы статьи = свои + всех потомков (как `node.total` у `build_tree`):
    ветвь у ребёнка обязана быть видна и в родителе (§2.4). None — ветви нет нигде в поддереве."""
    own = direct.get(node.ref.id, {}).get(SOURCE_ADDITIONAL_WORKS)
    parts = [own.amount] if own is not None and own.amount is not None else []
    parts.extend(v for v in (_extra_subtree(c, direct) for c in node.children) if v is not None)
    return sum(parts) if parts else None


def _gross_or_zero(amount: Decimal | None, row_count: int) -> Decimal | None:
    """RESOLUTION B: `CellInput.gross is None` ⟺ `row_count == 0` (контракт Task 1,
    инвариант `DirectTotals` в `category_rollup.py`). Строк нет вовсе — `None`
    («не в файле»); строки есть, но ни одна не оценена — `Decimal(0)` («не
    оценивалась»), а не `None`: `build_tree.total is None` слабее (он молчит про
    `rows == 0`, только про `rows_priced == 0`), поэтому здесь решение принимается
    заново, а не переносится из `node.total`/суммы прямых сумм как есть."""
    if row_count == 0:
        return None
    return amount if amount is not None else Decimal(0)


def _node_inputs(node: CategoryNode | None, direct_key: int | None,
                 direct: Mapping[int | None, Mapping[str, DirectTotals]]) -> CellInput:
    """Валовые входы одной пары (колонка, статья). Для статьи — из свёрнутого узла
    `build_tree` (поддерево целиком); для Нераспределённого — из `direct[None]`."""
    if node is not None:
        return CellInput(gross=_gross_or_zero(node.total, node.rows),
                         additional_works_gross=_extra_subtree(node, direct),
                         row_count=node.rows, rows_with_amount=node.rows_priced, rows_not_finite=node.rows_not_finite)
    branches = direct.get(direct_key, {})
    row_count = sum(b.row_count for b in branches.values())
    amounts = [b.amount for b in branches.values() if b.amount is not None]
    extra = branches.get(SOURCE_ADDITIONAL_WORKS)
    return CellInput(gross=_gross_or_zero(sum(amounts) if amounts else None, row_count),
                     additional_works_gross=None if extra is None else extra.amount,
                     row_count=row_count,
                     rows_with_amount=sum(b.rows_with_amount for b in branches.values()),
                     rows_not_finite=sum(b.rows_not_finite for b in branches.values()))


def _change_step(idx: int, *, state: str, shown: Decimal | None, reason: str | None,
                 prev_state: str | None, prev_shown: Decimal | None, prev_reason: str | None,
                 delta: Decimal | None) -> Change:
    """Один шаг цепочки «изменение к предыдущей выбранной колонке» — общий для
    построчных ячеек (`_cells`) и для пересчитанной строки «Итого»
    (Resolution C): первая колонка всегда `none`/`first_column`, дальше —
    `change_between` со своей причиной недоступности или причиной предыдущей
    ячейки. Вынесен, чтобы не держать эту цепочку в двух местах раздельно."""
    if idx == 0:
        return Change(KIND_NONE, None, None, REASON_FIRST_COLUMN)
    return change_between(prev_state, state, prev_shown, shown, unavailable_reason=reason or prev_reason,
                          delta=delta)


def _cells(inputs: list[CellInput], columns: Sequence[ColumnInput], basis: TaxBasis) -> list[Cell]:
    states = cell_states([i.gross for i in inputs])
    cells: list[Cell] = []
    for idx, (inp, column, state) in enumerate(zip(inputs, columns, states, strict=True)):
        reason = REASON_UNKNOWN_VAT_BASE if (column.vat_rate_base is None or basis.basis == TAX_NONE) else None
        shown = None if reason else (to_shown(inp.gross, column.vat_rate_base, basis) if state == STATE_AMOUNT else None)
        extra = None if reason else to_shown(inp.additional_works_gross, column.vat_rate_base, basis)
        prev = cells[idx - 1] if idx > 0 else None
        change = _change_step(idx, state=state, shown=shown, reason=reason,
                              prev_state=prev.state if prev else None,
                              prev_shown=prev.shown if prev else None,
                              prev_reason=prev.unavailable_reason if prev else None,
                              delta=None if prev is None else shown_delta(
                                  prev.rows.gross, columns[idx - 1].vat_rate_base,
                                  inp.gross, column.vat_rate_base, basis))
        cells.append(Cell(state, shown, reason, extra, inp, change))
    return cells


def _endpoints(cells: list[Cell], columns: Sequence[ColumnInput],
               basis: TaxBasis) -> tuple[Change, Contribution]:
    first, last = cells[0], cells[-1]
    reason = first.unavailable_reason or last.unavailable_reason
    delta = shown_delta(first.rows.gross, columns[0].vat_rate_base,
                        last.rows.gross, columns[-1].vat_rate_base, basis)
    return (change_between(first.state, last.state, first.shown, last.shown,
                           unavailable_reason=reason, delta=delta),
            contribution_between(first.state, last.state, first.shown, last.shown,
                                 unavailable_reason=reason, delta=delta))


def _numeric_change(start: Decimal | None, end: Decimal | None, *, reason: str | None,
                    delta: Decimal | None) -> Change:
    """§2.16 (ревизия 28.08.2026): изменение ИТОГА — числом, не по матрице
    состояний §2.6: у `TotalCell` состояния нет вовсе, а сумма нулей — это ноль,
    не «неизвестно». Недоступный конец с любой стороны — `none` с причиной;
    положительная предыдущая величина — процент (та же `percent_change`, что и
    у построчных ячеек); ноль или отрицательная — абсолютная дельта. Общая
    функция для шага «к предыдущей выбранной» (`_total_change_step`) и для
    торга «первый → последний» (`_total_endpoint_change`, `kpi.first_to_last`) —
    одно правило, а не два его пересказа."""
    if reason is not None:
        return Change(KIND_NONE, None, None, reason)
    assert start is not None and end is not None
    return _money_change(start, end, delta)


def _total_change_step(idx: int, *, amount: Decimal | None, reason: str | None,
                       prev_amount: Decimal | None, prev_reason: str | None,
                       delta: Decimal | None) -> Change:
    """Шаг цепочки «Итого» к предыдущей выбранной колонке — числовое правило
    `_numeric_change`, не `change_between`. Первая колонка — как у построчных
    ячеек, `none`/`first_column`; текущая причина недоступности приоритетнее
    причины предыдущей колонки (тот же порядок, что у `_change_step` построчных
    ячеек)."""
    if idx == 0:
        return Change(KIND_NONE, None, None, REASON_FIRST_COLUMN)
    return _numeric_change(prev_amount, amount, reason=reason or prev_reason, delta=delta)


def _total_endpoint_change(cells: Sequence[TotalCell], delta: Decimal | None) -> Change:
    """`kpi.first_to_last` — то же числовое правило между КРАЙНИМИ выбранными
    колонками (как `bargain` у строки статьи через `_endpoints`), но без
    состояний: первая причина недоступности приоритетнее последней — тот же
    порядок, что у `_endpoints` построчных ячеек."""
    first, last = cells[0], cells[-1]
    reason = first.unavailable_reason or last.unavailable_reason
    return _numeric_change(first.shown, last.shown, reason=reason, delta=delta)


def rollup_group_counts(categories: Sequence[CategoryRef], own_keys: Mapping[int, set]) -> dict[int, int]:
    """Число ГРУПП разложения (`crud.position_drilldown.load_groups`) в
    ПОДДЕРЕВЕ каждой статьи — контрпара `has_drilldown_rows` (спека
    2026-08-30-position-drilldown-design.md §2.1, §2.2). `own_keys[id]` — ключи
    групп СВОИХ строк статьи (без потомков), уже приведённые к тому же виду,
    что строит `load_groups`: каталожная позиция БЕЗ статьи, пара «лот +
    ссылка» у допработы, один сентинел на непривязанные строки.

    Свёртка вверх по дереву — ОБЪЕДИНЕНИЕ множеств, а НЕ СУММА по детям: та же
    каталожная позиция может лежать под статьёй-родителем на одном этапе и под
    статьёй-потомком на другом (уточнение классификации между этапами, §1.9
    спеки), и `load_groups` строит по ней РОВНО ОДНУ группу, потому что её
    ключ — сама позиция, без статьи. Сумма по детям посчитала бы такую работу
    дважды — ровно ту работу, ради устойчивости которой поддерево вообще
    выбрано моделью разложения (§2.1). Дерево статей маленькое (на боевом
    стенде 1365 различных пар «статья, каталожная позиция» против 362 статей
    классификатора), поэтому держать множества в памяти и объединять их в
    Python — дёшево; здесь это явное решение, а не побочный эффект удобства.
    """
    children_by_parent: dict[int, list[int]] = defaultdict(list)
    for c in categories:
        if c.parent_id is not None:
            children_by_parent[c.parent_id].append(c.id)

    counts: dict[int, int] = {}

    def collect(category_id: int) -> set:
        keys = set(own_keys.get(category_id, ()))
        for child_id in children_by_parent.get(category_id, ()):
            keys |= collect(child_id)
        counts[category_id] = len(keys)
        return keys

    for c in categories:
        if c.parent_id is None:
            collect(c.id)
    return counts


def sort_key(ref: CategoryRef) -> int:
    """§2.13 (ревизия 28.08.2026): порядок строк — `sort_order` классификатора,
    внутри каждого уровня отдельно. Вклад в итог на порядок НЕ влияет ни как
    первичный, ни как вторичный ключ, и пустой вклад не отправляет строку в
    конец: статья стоит там, где стоит в классификаторе. Прежняя редакция
    сортировала по убыванию |вклада| — почему решение сменилось, записано в
    спеке §2.13."""
    return ref.sort_order


def _row(ref: CategoryRef, nodes_by_column: list[CategoryNode | None],
        columns: Sequence[ColumnInput], basis: TaxBasis) -> SummaryRow | None:
    inputs = [_node_inputs(node, ref.id, col.direct) for node, col in zip(nodes_by_column, columns, strict=True)]
    cells = _cells(inputs, columns, basis)
    child_refs: dict[int, CategoryRef] = {}
    child_nodes: dict[int, list[CategoryNode | None]] = {}
    for idx, node in enumerate(nodes_by_column):
        for child in (node.children if node else ()):
            child_refs[child.ref.id] = child.ref
            child_nodes.setdefault(child.ref.id, [None] * len(columns))[idx] = child
    children = [r for cid, cref in child_refs.items()
                if (r := _row(cref, child_nodes[cid], columns, basis)) is not None]
    bargain, contribution = _endpoints(cells, columns, basis)
    # Сортировка детей НАГРУЖЕНА, в отличие от корневой ниже: `child_refs`
    # склеивает детей по ВСЕМ колонкам через словарь, и его порядок — порядок
    # первой встречи. Колонка, где ребёнка нет, сдвигает союз: если в первой
    # колонке есть только «1.2», а во второй «1.1» и «1.2», словарь отдаст
    # «1.2», «1.1». Проверено тестом
    # `test_child_order_survives_columns_that_differ_in_children`, который
    # краснеет при снятии этого `sorted`.
    row = SummaryRow(ref, False, cells, bargain, contribution,
                     sorted(children, key=lambda r: sort_key(r.ref)))
    if ref.parent_id is not None and all(c.rows.gross in (None, Decimal(0)) for c in cells):
        return None          # §2.14: вложенный узел виден только при ненулевой сумме хоть в одной колонке
    return row


def _remainder(rows: Sequence[SummaryRow], unallocated: SummaryRow,
               columns: Sequence[ColumnInput], basis: TaxBasis) -> Remainder | None:
    first_rate, last_rate = columns[0].vat_rate_base, columns[-1].vat_rate_base
    if first_rate is None or last_rate is None or basis.basis == TAX_NONE:
        return None

    def moved(of: Sequence[SummaryRow]) -> Decimal:
        first = sum((r.cells[0].rows.gross or Decimal(0) for r in of), Decimal(0))
        last = sum((r.cells[-1].rows.gross or Decimal(0) for r in of), Decimal(0))
        return shown_delta(first, first_rate, last, last_rate, basis)

    amount = moved([r for r in [*rows, unallocated] if r.contribution.value is None])
    return Remainder(amount, moved([unallocated]) if unallocated.contribution.value is None else None)


def compute_summary(columns: Sequence[ColumnInput], categories: Sequence[CategoryRef], *,
                    basis: TaxBasis | None = None) -> SummaryResult:
    if basis is None:
        basis = pick_tax_basis([c.vat_rate_base for c in columns])
    trees = [build_tree(categories, c.direct) for c in columns]
    roots_by_id = {node.ref.id: [t[i] if i < len(t) else None for t in trees] for i, node in enumerate(trees[0])}
    # build_tree отдаёт корни в одном порядке для всех колонок (общий справочник) — индекс i общий.
    rows = [r for rid, nodes in roots_by_id.items() if (r := _row(nodes[0].ref, nodes, columns, basis)) is not None]
    # ЯВНОЕ ОБЪЯВЛЕНИЕ ПРАВИЛА, А НЕ МЕХАНИЗМ, и снятие этой строки сегодня не
    # меняет ничего: корни приходят из `build_tree`, который уже отсортировал их
    # по `sort_order` (`services/category_rollup.py`), словарь выше сохраняет
    # порядок вставки, а фильтрация и сортировка стабильны. Строка оставлена
    # намеренно: §2.13 публикует ЭТОТ модуль, и порядок, который он обещает, не
    # должен зависеть от внутренней сортировки соседа — если `build_tree`
    # однажды перестанет сортировать, поверхность не поедет. У детей всё иначе:
    # там сортировка нагружена, см. `_row`.
    rows.sort(key=lambda r: sort_key(r.ref))

    unalloc_inputs = [_node_inputs(None, None, c.direct) for c in columns]
    unalloc_cells = _cells(unalloc_inputs, columns, basis)
    _, unalloc_contribution = _endpoints(unalloc_cells, columns, basis)
    unallocated = SummaryRow(None, True, unalloc_cells, Change(KIND_NONE, None, None, REASON_UNALLOCATED),
                             unalloc_contribution, [])

    totals_gross: list[Decimal] = []
    total_row_counts: list[int] = []
    total_rows_with_amount: list[int] = []
    total_rows_not_finite: list[int] = []
    for idx in range(len(columns)):
        gross_parts = [r.cells[idx].rows.gross for r in rows] + [unalloc_cells[idx].rows.gross]
        totals_gross.append(sum(p for p in gross_parts if p is not None) or Decimal(0))
        # Счётчики строк итога — НАСТОЯЩИЕ, а не нули: сумма по корням плюс
        # «Нераспределённое», как у `totals_gross` выше. Дважды не считаются:
        # `rows.row_count` корня уже включает ВСЁ поддерево целиком
        # (`build_tree._build_node`, `rows = own + extra + Σ children.rows`),
        # поэтому дети сюда не заходят — иначе строка посчиталась бы дважды,
        # один раз в ребёнке и один раз в родителе.
        row_inputs = [r.cells[idx].rows for r in rows] + [unalloc_cells[idx].rows]
        total_row_counts.append(sum(ri.row_count for ri in row_inputs))
        total_rows_with_amount.append(sum(ri.rows_with_amount for ri in row_inputs))
        total_rows_not_finite.append(sum(ri.rows_not_finite for ri in row_inputs))

    # §2.16 (ревизия 28.08.2026): сумма при известной оси — ВСЕГДА число, включая
    # ноль и колонку без единой строки вовсе.
    totals_shown = [to_shown(gross, column.vat_rate_base, basis)
                    for gross, column in zip(totals_gross, columns, strict=True)]

    def total_delta(start: int, end: int) -> Decimal | None:
        return shown_delta(totals_gross[start], columns[start].vat_rate_base,
                           totals_gross[end], columns[end].vat_rate_base, basis)

    # RESOLUTION C: «Итого» — сумма файла по тем же строкам, что в таблице (корни и
    # «Нераспределённое»), поделённая один раз, а не сумма частных.
    # Из тех же сумм файла берётся и изменение (`shown_delta`), поэтому
    # `columns[].total_change`, `total.cells[].change` и `kpi.first_to_last` читают
    # ОДИН ряд чисел. У `TotalCell` состояния нет — change считается
    # ЧИСЛЕННО (`_total_change_step`/`_numeric_change`), не через матрицу
    # состояний §2.6: сумма нулей — ноль, а не «неизвестно» (§2.16, ревизия
    # 28.08.2026 по внешнему ревью PR #34 — прежняя редакция типизировала итог
    # как `Cell` и на нулевом итоге с живыми строками публиковала состояние
    # «снято» вместе с суммой «0.00»).
    total_cells: list[TotalCell] = []
    for idx in range(len(columns)):
        shown = totals_shown[idx]
        reason = REASON_UNKNOWN_VAT_BASE if shown is None else None
        rows_counter = CellInput(None, None, total_row_counts[idx], total_rows_with_amount[idx],
                                 total_rows_not_finite[idx])
        prev = total_cells[idx - 1] if idx > 0 else None
        change = _total_change_step(idx, amount=shown, reason=reason,
                                    prev_amount=prev.shown if prev else None,
                                    prev_reason=prev.unavailable_reason if prev else None,
                                    delta=total_delta(idx - 1, idx) if idx > 0 else None)
        total_cells.append(TotalCell(shown, reason, rows_counter, change))

    columns_out: list[ColumnOut] = []
    for idx, column in enumerate(columns):
        conv = file_convergence(totals_gross[idx], column.file_total_gross)
        columns_out.append(ColumnOut(column, VAT_UNKNOWN if column.vat_rate_base is None else VAT_KNOWN,
                                     totals_shown[idx], total_cells[idx].change, conv))

    last_idx = len(columns) - 1
    kpi = Kpi(stages_selected=len(columns),
              categories_with_amount=sum(1 for r in rows if r.cells[last_idx].rows.gross not in (None, Decimal(0))),
              categories_total=len(rows),
              first_to_last=_total_endpoint_change(total_cells, total_delta(0, last_idx)))
    return SummaryResult(columns_out, rows, unallocated, total_cells, basis, kpi,
                         _remainder(rows, unallocated, columns, basis))
