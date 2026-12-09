"""Роллап выборки договоров для сравнения (спека 2026-08-17 §2.1, §2.1.3).

Паспорт одного договора (`crud/project_passport.py`) читает `v_category_totals`
и складывает дерево статей `services.category_rollup.build_tree` для ОДНОЙ
сметы. Сравнению нужно то же самое сразу для НЕСКОЛЬКИХ договоров, пакетно —
и с фактами, которых дерево `CategoryNode` не несёт.

**Почему `CategoryNode` сам по себе недостаточен как структура результата**
(план, раздел «Три ошибки основания»). `CategoryNode` копит только числа:
итог, собственные деньги, счётчики строк. У сравнения дополнительно должны
дожить до конца причины неполноты ячейки (`unpriced_rows`, `not_finite_rows`,
`vat_base_unknown`, спека §2.1.3) — а `CategoryNode` причин не различает и не
хранит. Если обнулять `rows_priced` при неизвестной базе НДС, чтобы «дерево
само показало неполноту», факт «цена есть, а ставка неизвестна» становится
неотличим от факта «цены нет вовсе» — это ложная вторая причина, а не итог
свёртки. Поэтому этот модуль ведёт причины ОТДЕЛЬНО, по своей же свёртке
поддерева (`_fold_subtree`), а `build_tree` используется только за тем, для
чего он написан: арифметика итога/собственных денег и порядок узлов.

**Почему `crud.project_passport._direct_totals` не переиспользуется.** Функция
приватна для своего модуля и, что важнее, приводит валовые суммы К ОДНОЙ
ставке показа сметы ДО того, как отдать их вызывающему коду (`restate_gross`
внутри цикла по строкам VIEW). Сравнению нужно нетто — оно единственная ось
сравнения (спека §2.3.1, `AGENTS.md` §10) и служит основанием, из которого
режимы показа (§2.3) выводятся уже ПОСЛЕ роллапа, а не встроены в него.

**Строки VIEW накапливаются, а не присваиваются.** `v_category_totals`
группируется дополнительно по `proposal_id` и его базе НДС (миграция 0012):
на одну смету, статью и источник может прийти НЕСКОЛЬКО строк — например, у
сметы с двумя лотами. `bucket[source] = ...` вместо накопления потерял бы все
строки, кроме последней; замер плана — на стенде дубликатов нет (один лот на
смету), поэтому дефект не ловится живыми данными и проверяется только
искусственной фикстурой.

**Пакетность.** `load_rollups` — ровно четыре запроса на ЛЮБОЙ размер выборки:
справочник статей, сметы выборки, заявленные ставки предложений тех смет,
строки VIEW тех смет. Ни один из четырёх не выполняется в цикле по сметам —
иначе пакетный агрегат имел бы стоимость N+1 запросов там, где выборка растёт.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from decimal import Context, Decimal, DivisionByZero, InvalidOperation, Overflow, localcontext

import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud.common import DomainError, iso
from crud.project_passport import CATEGORY_TOTALS
from models import (
    Contract,
    Contractor,
    Estimate,
    InflationIndexValue,
    InflationSeries,
    Lot,
    ObjectModel,
    Proposal,
    RateClass,
    WorkCategory,
)
from money.inflation import (
    YearMonth,
    adjust_amount,
    coefficient,
    current_period,
    parse_target_month,
    required_years,
    year_exponents,
)
from money.price import is_price
from money.vat import effective_display_rate, gross_to_net, net_to_gross
from parser.summary_block import ARITHMETIC_PRECISION
from services.category_rollup import (
    SOURCE_ADDITIONAL_WORKS,
    SOURCE_POSITIONS,
    CategoryNode,
    CategoryRef,
    DirectTotals,
    build_tree,
)

__all__ = [
    "InflationPlan",
    "parse_target_month_param",
    "resolve_inflation",
    "SOURCE_ADDITIONAL_WORKS",
    "SOURCE_POSITIONS",
    "ABSENT",
    "ZERO",
    "VALUE",
    "OWN_ROW_TITLE",
    "UNALLOCATED_ROW_TITLE",
    "BUCKET_BASE",
    "BUCKET_AMENDMENTS",
    "BUCKET_TOTAL",
    "VAT_MODE_OWN",
    "VAT_MODE_SINGLE",
    "VAT_MODE_NET",
    "REASON_DISPLAY_RATE_UNDEFINED",
    "net_of",
    "net_to_gross",
    "DirectBranch",
    "EstimateRollup",
    "load_rollups",
    "apply_adjustment",
    "own_net",
    "RowRef",
    "CellNet",
    "build_rows",
    "cell_net",
    "cells_for",
    "BucketCell",
    "Cell",
    "build_comparison",
    "validate_display_params",
    "validate_single_rate",
    "rate_options",
]

#: Состояния ячейки сравнения (спека §2.1.2): статьи нет ("absent") — не то же
#: самое, что статья есть и расценена в ноль ("zero"). "value" — есть число
#: (в т.ч. когда ячейка неполна и число погашено `incomplete_reasons`, спека
#: §2.1.3 — тогда `net is None`, но состояние всё равно не ABSENT).
ABSENT = "absent"
ZERO = "zero"
VALUE = "value"

#: Заголовки синтетических строк (спека §2.1, §2.1.4). Названы здесь, а не в
#: `RowRef`, потому что оба заголовка — константы одного словаря экрана.
OWN_ROW_TITLE = "Без подстатьи"
UNALLOCATED_ROW_TITLE = "Нераспределённое"

#: Три корзины сравнения (спека §2.2): базовый договор, допсоглашения, итог.
BUCKET_BASE = "base"
BUCKET_AMENDMENTS = "amendments"
BUCKET_TOTAL = "total"

#: Три режима показа НДС (спека §2.3). Ось сравнения (нетто) от режима не
#: зависит НИКОГДА (AGENTS.md §10, спека §2.5 правило 2) — режим определяет
#: только множитель, применяемый к готовому нетто на границе показа.
VAT_MODE_OWN = "own"
VAT_MODE_SINGLE = "single"
VAT_MODE_NET = "net"

#: Причина неполноты, зависящая от режима показа — единственная из четырёх
#: (спека §2.1.3 п.4, §2.3.2). Гасит `shown`/`shown_per_sqm` ЯЧЕЙКИ корзины,
#: а не `net`/`net_per_sqm`: ось сравнения остаётся вычислимой и в режиме
#: «своя ставка» (иначе медиана «своей ставки» разошлась бы с медианой
#: «нетто», а DoD 10 требует их тождества).
REASON_DISPLAY_RATE_UNDEFINED = "display_rate_undefined"

#: Контекст деления для ₽/м² и медианы — тот же приём и тот же
#: `ARITHMETIC_PRECISION`, что `money.vat._VAT_CONTEXT`: явные трапы БЕЗ
#: `Inexact` (деление почти никогда не представимо конечной десятичной дробью).
_DIV_CONTEXT = Context(prec=ARITHMETIC_PRECISION, traps=[Overflow, DivisionByZero, InvalidOperation])


def net_of(gross: Decimal, base: Decimal) -> Decimal:
    """Тонкая именованная обёртка над `money.vat.gross_to_net`.

    Названа под словарь этого модуля (нетто — основание сравнения, а не один
    из режимов показа, план §«Архитектура»); собственной арифметики не несёт.
    """
    return gross_to_net(gross, base)


@dataclass(frozen=True)
class DirectBranch:
    """Прямые суммы одной ветви источника, НАКОПЛЕННЫЕ по группам VIEW.

    `rows_priced` — исходный `rows_with_amount` VIEW, НИКОГДА не обнуляется
    неизвестной базой НДС: цена и ставка показа — разные факты (спека §2.1.3).
    `rows_vat_base_unknown` считает строки, чья ГРУППА VIEW пришла с
    `vat_rate_base IS NULL` — отдельный счётчик, не смешанный с `rows_priced`.
    """

    net: Decimal | None
    rows: int
    rows_priced: int
    rows_not_finite: int
    rows_vat_base_unknown: int


@dataclass(frozen=True)
class EstimateRollup:
    """Роллап одной сметы: дерево, прямые суммы по источникам, причины неполноты.

    `reasons` — причины ПОДДЕРЕВА (задача 2). `own_reasons` и
    `unallocated_reasons` — отдельный словарь причин: собственная строка узла
    («Без подстатьи») и остаток («Нераспределённое») не являются поддеревом, и
    подмешивать им причины детей значило бы гасить «Без подстатьи» чужой
    неполнотой (задача 3, спека §2.1.3).

    `base_rate_counts` (задача 4) — известные (не NULL) базы НДС групп VIEW этой
    сметы **со числом групп на каждую**, СОБСТВЕННЫЙ обход, не производная от
    `direct`/`unallocated`: `rate_options` (спека §2.3, второй набор) нужен
    резерв списка ставок ИМЕННО из баз групп, включая группы смет без
    определённой ставки показа. Без этого поля `rate_options` пришлось бы второй
    раз читать VIEW, ломая единый путь чтения (план, «Архитектура»).

    Именно СЧЁТЧИК, а не множество: §2.3.2 говорит «самая частая базовая ставка
    ГРУПП», и множество эту частоту стирало бы, отдавая по одному голосу на смету
    (внешнее ревью, P2 — см. `_collect_base_rates`).
    """

    estimate_id: int
    contract_id: int
    amendment_no: int | None
    display_rate: Decimal | None
    tree: tuple[CategoryNode, ...]
    direct: dict[int, dict[str, DirectBranch]]
    unallocated: dict[str, DirectBranch]
    reasons: dict[int, frozenset[str]]
    own_reasons: dict[int, frozenset[str]]
    unallocated_reasons: frozenset[str]
    base_rate_counts: dict[Decimal, int]


def own_net(rollup: EstimateRollup, category_id: int) -> Decimal | None:
    """Собственные деньги статьи: positions + additional_works, БЕЗ вычитания.

    `node.total - sum(children)` запрещён и спекой §2.1, и докстрокой
    `category_rollup` — это выдало бы результат вычитания за прямой факт.
    Обе ветви складываются известными слагаемыми (неизвестное — отсутствующее
    слагаемое, не ноль); если обе неизвестны, результат — `None`.
    """
    branches = rollup.direct.get(category_id, {})
    nets = [
        branch.net
        for branch in (branches.get(SOURCE_POSITIONS), branches.get(SOURCE_ADDITIONAL_WORKS))
        if branch is not None and branch.net is not None
    ]
    if not nets:
        return None
    total = nets[0]
    for value in nets[1:]:
        total += value
    return total


# ---------------------------------------------------------------------------
#  Загрузка входов — четыре запроса, каждый на ВСЮ выборку
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class _EstimateRow:
    id: int
    contract_id: int
    amendment_no: int | None
    vat_rate_target: Decimal | None
    vat_rate_base_override: Decimal | None


def _load_categories(db: Session) -> list[CategoryRef]:
    """Весь справочник статей — одним запросом, независимо от выборки.

    `build_tree` требует полный плоский список: корни присутствуют ВСЕГДА
    (общий скелет, спека §2.1), и построить это дерево с усечённым списком
    статей нельзя.
    """
    rows = db.execute(
        sa.select(
            WorkCategory.id,
            WorkCategory.code,
            WorkCategory.title,
            WorkCategory.parent_id,
            WorkCategory.is_bucket,
            WorkCategory.sort_order,
        )
    ).all()
    return [CategoryRef(*row) for row in rows]


def _load_estimates(db: Session, contract_ids: Sequence[int]) -> list[_EstimateRow]:
    """Сметы ВСЕХ договоров выборки — одним запросом с `contract_id IN (...)`.

    Порядок задан явно, хотя корзины (задача 4) отбирают сметы по
    `amendment_no`, а не по позиции в списке: без `ORDER BY` PostgreSQL не
    обещает порядок вовсе, и первое же утверждение о порядке роллапов внутри
    договора стало бы плавающим. Исходная смета (`amendment_no IS NULL`) идёт
    первой — тем же чтением «NULL = исходная», что в §4 `AGENTS.md`.
    """
    rows = db.execute(
        sa.select(
            Estimate.id,
            Estimate.contract_id,
            Estimate.amendment_no,
            Estimate.vat_rate_target,
            Estimate.vat_rate_base_override,
        )
        .where(Estimate.contract_id.in_(contract_ids))
        .order_by(
            Estimate.contract_id,
            Estimate.amendment_no.nulls_first(),
            Estimate.id,
        )
    ).all()
    return [_EstimateRow(*row) for row in rows]


def _load_declared_rates(db: Session, estimate_ids: Sequence[int]) -> dict[int, list[Decimal | None]]:
    """Заявленные ставки предложений тех смет — одним запросом.

    Правило единогласия живёт в `effective_display_rate`; здесь список только
    собирается, сырым, без свёртки.
    """
    if not estimate_ids:
        return {}
    rows = db.execute(
        sa.select(Lot.estimate_id, Proposal.vat_rate)
        .select_from(Proposal)
        .join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id.in_(estimate_ids))
    ).all()
    by_estimate: dict[int, list[Decimal | None]] = defaultdict(list)
    for estimate_id, vat_rate in rows:
        by_estimate[estimate_id].append(vat_rate)
    return by_estimate


def _load_view_rows(db: Session, estimate_ids: Sequence[int]) -> list[sa.Row]:
    """Строки `v_category_totals` тех смет — одним запросом.

    `CATEGORY_TOTALS` переиспользуется из `crud.project_passport`: это
    отражение VIEW уже сверено с `information_schema`
    (`test_category_totals_view.py::test_declared_view_columns_match_the_database`);
    заводить второе, независимое объявление того же VIEW значило бы держать
    две копии, которые могут разъехаться незаметно.
    """
    if not estimate_ids:
        return []
    return db.execute(
        sa.select(CATEGORY_TOTALS).where(CATEGORY_TOTALS.c.estimate_id.in_(estimate_ids))
    ).all()


# ---------------------------------------------------------------------------
#  Накопление строк VIEW — по ключу «смета × статья × источник»
# ---------------------------------------------------------------------------

@dataclass
class _Acc:
    """Изменяемый аккумулятор одной ветви ДО заморозки в `DirectBranch`."""

    net: Decimal | None = None
    rows: int = 0
    rows_priced: int = 0
    rows_not_finite: int = 0
    rows_vat_base_unknown: int = 0

    def add_row(self, row: sa.Row) -> None:
        self.rows += row.row_count
        self.rows_priced += row.rows_with_amount
        self.rows_not_finite += row.rows_not_finite
        if row.vat_rate_base is None:
            # База неизвестна у ЭТОЙ группы VIEW — все её строки в счётчик
            # "неизвестная база", независимо от того, есть у них цена или нет
            # (это ДРУГОЙ факт, спека §2.1.3).
            self.rows_vat_base_unknown += row.row_count
        elif row.amount is not None:
            net = net_of(row.amount, row.vat_rate_base)
            self.net = net if self.net is None else self.net + net

    def freeze(self) -> DirectBranch:
        return DirectBranch(
            net=self.net,
            rows=self.rows,
            rows_priced=self.rows_priced,
            rows_not_finite=self.rows_not_finite,
            rows_vat_base_unknown=self.rows_vat_base_unknown,
        )


def _collect_base_rates(view_rows: Sequence[sa.Row]) -> dict[int, dict[Decimal, int]]:
    """Известные (не NULL) базы НДС ГРУПП VIEW, по смете (задача 4, `rate_options`).

    Отдельный обход строк VIEW, а не побочный эффект `_accumulate`:
    `EstimateRollup.base_rate_counts` — вход `rate_options`, и не должен зависеть
    от того, как накапливаются деньги (сумма/причины) в той функции.

    **Считаются ГРУППЫ, а не различные ставки сметы** (внешнее ревью, P2).
    Прежде ставки сворачивались в `set`, то есть смета отдавала один голос за
    каждую свою ставку независимо от того, сколькими группами она представлена, —
    и предвыбор противоречил §2.3.2, который говорит «самая частая базовая ставка
    ГРУПП». Замер расхождения: 20 % у ста групп одной сметы против 22 % у одной
    группы каждой из двух смет давали 22 %, тогда как частота групп — 100 против 2.
    """
    result: dict[int, dict[Decimal, int]] = defaultdict(dict)
    for row in view_rows:
        if row.vat_rate_base is not None:
            by_rate = result[row.estimate_id]
            by_rate[row.vat_rate_base] = by_rate.get(row.vat_rate_base, 0) + 1
    return result


def _accumulate(view_rows: Sequence[sa.Row]) -> dict[int, dict[int | None, dict[str, _Acc]]]:
    """Накопление строк VIEW по (estimate_id, work_category_id, source).

    НАКОПЛЕНИЕ, а не присваивание (план, «Три ошибки основания», ошибка 1):
    несколько строк VIEW на одну статью и источник — штатный случай сметы из
    нескольких лотов/предложений (миграция 0012 группирует ещё по
    `proposal_id`/базе НДС).
    """
    by_estimate: dict[int, dict[int | None, dict[str, _Acc]]] = defaultdict(dict)
    for row in view_rows:
        by_category = by_estimate[row.estimate_id]
        by_source = by_category.setdefault(row.work_category_id, {})
        acc = by_source.get(row.source)
        if acc is None:
            acc = _Acc()
            by_source[row.source] = acc
        acc.add_row(row)
    return by_estimate


# ---------------------------------------------------------------------------
#  Причины неполноты — свёртка по поддереву, ОТДЕЛЬНО от build_tree
# ---------------------------------------------------------------------------

#: (rows, rows_priced, rows_not_finite, rows_vat_base_unknown)
_Counts = tuple[int, int, int, int]

_ZERO_COUNTS: _Counts = (0, 0, 0, 0)


def _counts_from_branches(branches: dict[str, DirectBranch]) -> _Counts:
    """Счётчики одного узла из ЕГО ветвей источников (обе, без свёртки поддерева).

    Общий примитив для «своих» счётчиков категории (`_own_counts`) и для
    «Нераспределённого» (задача 3) — оба читают ровно эти четыре счётчика из
    словаря `source -> DirectBranch`, разницы между ними в подсчёте нет.
    """
    rows = sum(branch.rows for branch in branches.values())
    rows_priced = sum(branch.rows_priced for branch in branches.values())
    rows_not_finite = sum(branch.rows_not_finite for branch in branches.values())
    rows_vat_base_unknown = sum(branch.rows_vat_base_unknown for branch in branches.values())
    return (rows, rows_priced, rows_not_finite, rows_vat_base_unknown)


def _own_counts(direct: dict[int, dict[str, DirectBranch]]) -> dict[int, _Counts]:
    """Счётчики СОБСТВЕННОЙ (не поддерева) статьи — из обеих её ветвей."""
    return {category_id: _counts_from_branches(branches) for category_id, branches in direct.items()}


def _fold_subtree_counts(
    categories: Sequence[CategoryRef], own: dict[int, _Counts]
) -> dict[int, _Counts]:
    """Свернуть счётчики по поддереву тем же обходом дерева, что `build_tree`.

    Свёртка своя, а не поверх готового дерева, по двум причинам, и первая
    достаточна сама по себе: `CategoryNode` причин неполноты не несёт вовсе
    (`vat_base_unknown` в нём нет ни в каком виде), поэтому второй обход
    справочника нужен независимо от того, что видно в дереве.

    Вторая — развязка контрактов. `build_tree` показывает глубже корня только
    узлы с `rows > 0`; это правило ПОКАЗА паспорта, а не факт о неполноте.
    Считая причины по `node.children`, мы привязали бы состав причин к чужому
    решению о том, что прятать, и правка паспорта молча поехала бы в сравнение.

    Оговорка, чтобы её не пришлось выводить заново: сегодня видимость ничего
    не теряет — все три счётчика растут не быстрее `rows` (`rows_with_amount`
    и `rows_not_finite` — COUNT с FILTER против COUNT(*) в VIEW,
    `rows_vat_base_unknown` — тот же `row_count` группы), поэтому у узла с
    `rows == 0` они нулевые, и отброшенный узел причин не несёт. То есть
    основание здесь — развязка, а не спасение факта: обосновывать отдельную
    свёртку потерей данных значило бы утверждать то, чего проверить нельзя.
    """
    children_by_parent: dict[int, list[CategoryRef]] = defaultdict(list)
    roots: list[CategoryRef] = []
    for category in categories:
        if category.parent_id is None:
            roots.append(category)
        else:
            children_by_parent[category.parent_id].append(category)

    result: dict[int, _Counts] = {}

    def visit(ref: CategoryRef) -> _Counts:
        total = list(own.get(ref.id, _ZERO_COUNTS))
        for child in children_by_parent.get(ref.id, ()):
            child_total = visit(child)
            for i in range(4):
                total[i] += child_total[i]
        frozen = (total[0], total[1], total[2], total[3])
        result[ref.id] = frozen
        return frozen

    for root in roots:
        visit(root)
    return result


def _reasons_from_one(counts: _Counts) -> frozenset[str]:
    """Причины неполноты §2.1.3 из ОДНОГО набора счётчиков, СПИСКОМ.

    Причины совмещаются, а не приоритезируются (DoD 8д) — множество, а не
    первая сработавшая проверка.

    **«Без цены» считается за вычетом НЕФИНИТНЫХ строк, и это осознанное
    отступление от буквы спеки §2.1.3 п.1** (найдено финальным ревью ветки).
    Спека пишет условие как `rows_priced < rows`, но `rows_with_amount` в VIEW
    (миграция 0012) исключает `NaN`/`±Infinity` наравне с `NULL` — значит на
    строке, у которой цена ЕСТЬ и она нефинитна, `rows_priced < rows`
    срабатывает тоже, и ячейка получала бы ВТОРУЮ, ложную причину: «без цены»
    там, где строк без цены ноль. Утверждение о данных, которого нет, — хуже
    отсутствующего: экран и лист называют причины словами, и читатель искал бы
    непроставленную цену.

    Правильное вычитание уже существует в проекте и различает эти факты:
    свёртка паспорта считает «без цены» как `rows - rows_priced -
    rows_not_finite` (`tests/unit/test_category_rollup.py` прямо утверждает
    `missing_price != rows_not_finite`), а паспортная подпись печатает «без
    цены: N, с ошибкой: M» раздельно. Здесь то же самое.
    """
    rows, rows_priced, rows_not_finite, rows_vat_base_unknown = counts
    codes: set[str] = set()
    if rows_priced + rows_not_finite < rows:
        codes.add("unpriced_rows")
    if rows_not_finite > 0:
        codes.add("not_finite_rows")
    if rows_vat_base_unknown > 0:
        codes.add("vat_base_unknown")
    return frozenset(codes)


def _reasons_from_counts(totals: dict[int, _Counts]) -> dict[int, frozenset[str]]:
    """Причины неполноты §2.1.3 для КАЖДОЙ статьи словаря счётчиков."""
    return {category_id: _reasons_from_one(counts) for category_id, counts in totals.items()}


def _direct_totals_view(direct: dict[int, dict[str, DirectBranch]]) -> dict[int, dict[str, DirectTotals]]:
    """Представление нетто-ветвей в виде `DirectTotals` — вход `build_tree`.

    `build_tree` не меняется (Global Constraints плана); ему нужен
    `Mapping[int, Mapping[str, DirectTotals]]`, а наши ветви несут нетто и
    отдельные причины. Оборачивание — чистое проецирование полей, без новой
    арифметики.
    """
    return {
        category_id: {
            source: DirectTotals(
                amount=branch.net,
                row_count=branch.rows,
                rows_with_amount=branch.rows_priced,
                rows_not_finite=branch.rows_not_finite,
            )
            for source, branch in branches.items()
        }
        for category_id, branches in direct.items()
    }


# ---------------------------------------------------------------------------
#  Приведение к ценовому уровню (спека 2026-08-18 §2.2, §2.5, §2.9)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class InflationPlan:
    """План приведения выборки: метаданные ряда и коэффициент НА СМЕТУ.

    Коэффициент на смету, а не на договор (§2.2): дельта ДС подписана позже базы,
    иногда на годы, и это разные рубли внутри одного договора. Следствие, видимое
    на экране, — корзина «Итого» становится суммой раздельно приведённых ДГП и
    каждого ДС, а не приведением одной суммы.
    """

    series_id: int
    series_name: str
    series_note: str | None
    series_updated_at: str | None
    target_month: str
    has_forecast: bool
    used_years: list[dict]
    factor_by_estimate: dict[int, Decimal]
    #: Ценовой период каждой приведённой сметы: тот, из которого посчитан её
    #: коэффициент. Наружу ответов сравнения не уходит.
    period_by_estimate: dict[int, YearMonth]


def _estimate_period(amendment_no: int | None, prepared_on, signed_date) -> YearMonth | None:
    """Ценовой период сметы (§2.2). `None` — период не выводится.

    Базовая смета (`amendment_no IS NULL`) — `COALESCE(data_prepared_on_date,
    signed_date)`; допсоглашение — ТОЛЬКО `data_prepared_on_date`.

    Фолбэк на дату договора для базовой сметы верен: дата исходной сметы и есть
    дата подписания договора. Для ДС он **ЗАПРЕЩЁН** — это дата базы, и
    коэффициент вышел бы молча неверным, то есть страница показала бы приведённые
    числа, посчитанные не по тому периоду. Молчаливость и делает случай опасным:
    ошибка выглядела бы как разница цен, ради показа которой приведение включают.

    `Contract.signed_date` объявлен `NOT NULL`, поэтому у базовой сметы период
    выводится всегда — `None` возвращается только для ДС.
    """
    chosen = (prepared_on or signed_date) if amendment_no is None else prepared_on
    return None if chosen is None else YearMonth(chosen.year, chosen.month)


def _amendment_label(contract_number: str, amendment_no: int) -> str:
    return f"{contract_number} ДС №{amendment_no}"


def resolve_inflation(
    db: Session,
    contract_ids: Sequence[int],
    *,
    series_id: int,
    target_month: YearMonth,
) -> InflationPlan:
    """Периоды смет, покрытие ВЫБОРКИ и коэффициент на смету.

    Функция НЕ встроена в `load_rollups` по двум причинам. Первая: покрытие
    проверяется по объединению требуемых годов ВСЕЙ выборки (§2.5), то есть
    решение принимается до того, как хоть одна сумма умножена. Вторая:
    `load_rollups` держит инвариант «ровно четыре запроса на любую выборку», и
    запрос внутри него этот инвариант уронил бы.

    **Два запроса, и первый из них ОДИН НА ДВА ВХОДА намеренно.** Ряд читается
    вместе со своими годами (`LEFT JOIN`), а не двумя `SELECT`-ами: в
    `READ COMMITTED` каждый оператор берёт свой снимок, и параллельный `PATCH`,
    закоммиченный между двумя чтениями, отдал бы СТАРЫЕ `series_name`/`series_note`/
    `series_updated_at` вместе с УЖЕ НОВЫМИ коэффициентами. Лист выгрузки печатает и
    то и другое рядом, а `series_updated_at` — единственный носитель компромисса
    §2.10 («ссылка не гарантирует исторического результата»), поэтому смешанное
    наблюдение соврало бы читателю о том, какая редакция ряда дала числа.

    Атомарная ЗАПИСЬ задачи 5 этого не закрывает: она гарантирует, что не
    существует состояния «половина ряда записана», но не гарантирует, что два
    независимых `SELECT` увидят одно и то же состояние. Найдено внешним ревью;
    тем же доводом уже был закрыт разъезд двух чтений СМЕТ — там громким
    `RuntimeError`, потому что читатели лежат в разных функциях, а здесь читатель
    один, и одного оператора достаточно.

    Второй запрос — даты смет (`Estimate ⋈ Contract`).

    Raises:
        DomainError 404: ряда нет. Архивный ряд по явному `id` ЧИТАЕТСЯ и
            приведение по нему считается — старая ссылка обязана работать (§2.10).
        DomainError 422 `amendment_date_missing`: у ДС нет собственной даты.
        DomainError 422 `missing_inflation_years`: покрытия не хватает; в контексте
            недостающие годы по возрастанию. Номинальные числа при этом НЕ
            выдаются как результат приведения (§2.9).
    """
    # `LEFT JOIN`, а не `INNER`: ряд без единого года — законное состояние
    # (годы вводят вразнобой, §2.9), и он обязан отличаться от несуществующего.
    # Ни одной строки — `404`; одна строка с `year IS NULL` — ряд есть, годов нет.
    #
    # `db.get` здесь не годится ещё и по второй причине: он отдаёт объект из
    # identity map БЕЗ запроса, если тот уже загружен, и число запросов зависело
    # бы от того, грелась сессия или нет, — то есть бюджет из теста не совпадал бы
    # с бюджетом в проде.
    series_rows = db.execute(
        sa.select(
            InflationSeries.name,
            InflationSeries.note,
            InflationSeries.updated_at,
            InflationIndexValue.year,
            InflationIndexValue.coefficient,
            InflationIndexValue.source,
            InflationIndexValue.is_forecast,
            InflationIndexValue.updated_at.label("year_updated_at"),
        )
        .join(
            InflationIndexValue,
            InflationIndexValue.series_id == InflationSeries.id,
            isouter=True,
        )
        .where(InflationSeries.id == series_id)
    ).all()
    if not series_rows:
        raise DomainError(404, f"Ряд индексов {series_id} не найден.")

    series_name = series_rows[0].name
    series_note = series_rows[0].note
    series_updated_at = series_rows[0].updated_at
    values = {row.year: row for row in series_rows if row.year is not None}

    rows = db.execute(
        sa.select(
            Estimate.id,
            Estimate.amendment_no,
            Estimate.data_prepared_on_date,
            Contract.signed_date,
            Contract.contract_number,
        )
        .join(Contract, Contract.id == Estimate.contract_id)
        .where(Estimate.contract_id.in_(list(contract_ids)))
        .order_by(Contract.contract_number, Estimate.amendment_no.nulls_first(), Estimate.id)
    ).all()

    period_by_estimate: dict[int, YearMonth] = {}
    undated: list[tuple[int, str]] = []
    for estimate_id, amendment_no, prepared_on, signed_date, contract_number in rows:
        period = _estimate_period(amendment_no, prepared_on, signed_date)
        if period is None:
            undated.append((estimate_id, _amendment_label(contract_number, amendment_no)))
            continue
        period_by_estimate[estimate_id] = period

    if undated:
        # `estimate_ids` — МАШИННЫЙ контекст, человеку он не показывается: номер
        # сметы ему ни о чём не говорит. Человеческую формулировку собирает
        # сервер, потому что «ДС №1» без номера договора не опознаёт смету — он
        # есть у каждого второго договора выборки. Баннер печатает `message`
        # дословно и ничего не собирает сам (§2.12).
        listed = ", ".join(label for _estimate_id, label in undated)
        raise DomainError(
            422,
            f"У допсоглашений нет собственной даты подготовки: {listed}. "
            "Дата договора для допсоглашения не подходит — это дата базовой сметы.",
            code="amendment_date_missing",
            context={"estimate_ids": sorted(estimate_id for estimate_id, _label in undated)},
        )

    required: set[int] = set()
    for period in period_by_estimate.values():
        required.update(required_years(period, target_month))

    missing = sorted(year for year in required if year not in values)
    if missing:
        listed = ", ".join(str(year) for year in missing)
        raise DomainError(
            422,
            f"Не заданы коэффициенты за годы: {listed}.",
            code="missing_inflation_years",
            context={"missing_years": missing},
        )

    coefficients = {year: values[year].coefficient for year in required}
    factor_by_estimate = {
        estimate_id: coefficient(year_exponents(period, target_month), coefficients)
        for estimate_id, period in period_by_estimate.items()
    }

    used_years = [
        {
            "year": year,
            "coefficient": values[year].coefficient,
            "source": values[year].source,
            "is_forecast": values[year].is_forecast,
            "updated_at": iso(values[year].year_updated_at),
        }
        for year in sorted(required)
    ]

    return InflationPlan(
        series_id=series_id,
        series_name=series_name,
        series_note=series_note,
        # Дата правки ряда обязана приходить в ЭТОМ ответе, а не вторым запросом к
        # списку выбора: по прямой ссылке ряд может оказаться архивным, а в списке
        # архивных нет — полоса уровней осталась бы без примечания и без даты
        # (§2.12, DoD 38).
        series_updated_at=iso(series_updated_at),
        target_month=f"{target_month.year:04d}-{target_month.month:02d}",
        # Прогнозным приведение называется по ИСПОЛЬЗОВАННЫМ годам: прогнозный
        # год, который не понадобился, флага не поднимает — иначе подпись
        # называла бы прогнозом расчёт по фактам.
        has_forecast=any(values[year].is_forecast for year in required),
        used_years=used_years,
        factor_by_estimate=factor_by_estimate,
        period_by_estimate=period_by_estimate,
    )


# ---------------------------------------------------------------------------
#  Публичная сборка
# ---------------------------------------------------------------------------

def _adjusted_branch(branch: DirectBranch, factor: Decimal) -> DirectBranch:
    """Ветвь с приведённой нетто-суммой. ЕДИНСТВЕННОЕ место умножения.

    Счётчики строк и причины неполноты не трогаются: инфляция не делает ячейку
    полнее или беднее. `net is None` остаётся `None` — приводить нечего, и
    подстановка нуля превратила бы «нет числа» в «ноль рублей», то есть в
    «работ нет либо учтены в другой статье» (§2.9). Ноль остаётся нулём,
    `NaN`/`Infinity` пролетают умножением насквозь (замерено: под контекстом
    `prec=34` с трапами они не сигналят).
    """
    if branch.net is None:
        return branch
    return replace(branch, net=adjust_amount(branch.net, factor))


def apply_adjustment(
    rollups: dict[int, list[EstimateRollup]],
    factor_by_estimate: Mapping[int, Decimal],
    *,
    categories: Sequence[CategoryRef],
) -> dict[int, list[EstimateRollup]]:
    """Наложить коэффициенты приведения на УЖЕ ПРОЧИТАННЫЕ роллапы (задача 6).

    Вынесена из `load_rollups`, чтобы `build_comparison` мог читать сметы
    РОВНО ОДИН РАЗ (номинал) и накладывать умножение поверх готового чтения —
    диаграмме нужны и приведённое, и номинальное значение одновременно, а
    второе чтение с `adjustment=` разошлось бы с первым составом смет в
    `READ COMMITTED` (см. докстроку `load_rollups` ниже).

    Чистая функция: без `db`. `categories` приходит параметром — это тот же
    справочник, которым уже была построена `rollup.tree`, нужен заново, чтобы
    пересобрать дерево НАД приведёнными ветвями (`tree` производно от
    `direct`, задача 2).

    Приводится КАЖДАЯ ветвь до разделения на `direct`/`unallocated` — как и
    раньше внутри `load_rollups`: иначе дерево приведётся, а остаток
    («Нераспределённое») останется номинальным и молча смешается с
    приведённым в «Итого по договору».

    `RuntimeError` на смету без коэффициента — та же громкая защита, что была
    в `load_rollups`: молчаливое отсутствие смешало бы номинал с приведённым,
    и итог соврал бы, оставаясь правдоподобным.
    """
    result: dict[int, list[EstimateRollup]] = {}
    for contract_id, contract_rollups in rollups.items():
        adjusted: list[EstimateRollup] = []
        for rollup in contract_rollups:
            factor = factor_by_estimate.get(rollup.estimate_id)
            if factor is None:
                raise RuntimeError(
                    f"Смета {rollup.estimate_id} договора {rollup.contract_id} не получила "
                    "коэффициента приведения: план приведения и выборка смет "
                    "разошлись."
                )
            direct = {
                category_id: {
                    source: _adjusted_branch(branch, factor)
                    for source, branch in branches.items()
                }
                for category_id, branches in rollup.direct.items()
            }
            unallocated = {
                source: _adjusted_branch(branch, factor)
                for source, branch in rollup.unallocated.items()
            }
            tree = build_tree(categories, _direct_totals_view(direct))
            adjusted.append(replace(rollup, tree=tree, direct=direct, unallocated=unallocated))
        result[contract_id] = adjusted
    return result


def _estimate_label(rollup: EstimateRollup) -> str:
    """«ДГП» либо «ДС №N» — ТОТ ЖЕ словарь, которым говорит `_composition_caption`.

    Функция отдельная, а не общая с ним: подпись состава НДС группирует сметы
    («ДГП 20 % · ДС 20 %»), а разбивка множителей перечисляет каждую, и общий
    хелпер поменял бы вывод подписи состава. Слова обязаны совпадать — шапка
    колонки говорит о сметах теми же словами, что подпись под ней.
    """
    return "ДГП" if rollup.amendment_no is None else f"ДС №{rollup.amendment_no}"


def load_rollups(
    db: Session,
    contract_ids: Sequence[int],
    *,
    adjustment: Mapping[int, Decimal] | None = None,
    categories: Sequence[CategoryRef] | None = None,
) -> dict[int, list[EstimateRollup]]:
    """Роллапы всех смет выборки, ОДНИМ запросом к каждому из четырёх входов.

    Ключ результата — `contract_id`; договор без смет получает пустой список
    (а не отсутствует в словаре — вызывающему коду не придётся гадать про
    KeyError на договоре, который есть в выборке, но ещё не разобран).

    `adjustment` — коэффициент приведения НА СМЕТУ (`resolve_inflation`).
    Умножение больше не живёт здесь: `apply_adjustment` (задача 6) — ЕДИНСТВЕННОЕ
    место умножения, и эта функция лишь ДЕЛЕГИРУЕТ в неё, накладывая коэффициенты
    на уже собранный номинальный результат ПОСЛЕ того, как он полностью собран, но
    ДО возврата вызывающему коду — снаружи поведение не отличить от прежнего.
    Делегирование, а не дублирование: `apply_adjustment` нужна отдельно и
    `build_comparison`, которому вдобавок нужен и номинал (диаграмме — оба числа
    разом), а два места умножения однажды разошлись бы в правке.

    Порядок «нетто → инфляция → ставка показа» выполняется по построению:
    `net_to_gross` вызывается уже над приведённой нетто-суммой.
    """
    contract_ids = list(contract_ids)
    result: dict[int, list[EstimateRollup]] = {contract_id: [] for contract_id in contract_ids}
    if not contract_ids:
        return result

    # `categories` можно передать снаружи, и это НЕ микрооптимизация: справочник
    # статей нужен и здесь (собрать дерево), и `apply_adjustment` (пересобрать его
    # над приведёнными ветвями). Без параметра путь приведения читал бы один и тот
    # же статический справочник ДВАЖДЫ, то есть фича диаграммы подняла бы бюджет
    # запросов закрытой фичи инфляции с 7 до 8 — за перечитывание того, что уже
    # лежит в памяти. Умолчание `None` оставляет прежнее поведение всем остальным
    # вызовам (их два десятка), ни один из них править не нужно.
    if categories is None:
        categories = _load_categories(db)
    estimates = _load_estimates(db, contract_ids)
    if not estimates:
        return result

    estimate_ids = [estimate.id for estimate in estimates]
    declared_rates = _load_declared_rates(db, estimate_ids)
    view_rows = _load_view_rows(db, estimate_ids)
    accumulated = _accumulate(view_rows)
    base_rates_by_estimate = _collect_base_rates(view_rows)

    for estimate in estimates:
        by_category = accumulated.get(estimate.id, {})

        direct: dict[int, dict[str, DirectBranch]] = {}
        unallocated: dict[str, DirectBranch] = {}
        for category_id, by_source in by_category.items():
            frozen_branches = {source: acc.freeze() for source, acc in by_source.items()}
            if category_id is None:
                # «Нераспределённое» — вынимается ДО build_tree, он его не пускает
                # (спека §2.1.4, план п. 6 требований).
                unallocated = frozen_branches
            else:
                direct[category_id] = frozen_branches

        own_counts = _own_counts(direct)
        subtree_counts = _fold_subtree_counts(categories, own_counts)
        reasons = _reasons_from_counts(subtree_counts)
        # Причины СОБСТВЕННОЙ строки узла («Без подстатьи») и остатка
        # («Нераспределённое») — из их же счётчиков, а не из поддерева
        # (задача 3): это разные строки экрана, и подмешивать им чужую
        # неполноту значило бы гасить «Без подстатьи» проблемой ребёнка.
        own_reasons = _reasons_from_counts(own_counts)
        unallocated_reasons = _reasons_from_one(_counts_from_branches(unallocated))

        tree = build_tree(categories, _direct_totals_view(direct))

        rollup = EstimateRollup(
            estimate_id=estimate.id,
            contract_id=estimate.contract_id,
            amendment_no=estimate.amendment_no,
            display_rate=effective_display_rate(
                estimate.vat_rate_target,
                estimate.vat_rate_base_override,
                declared_rates.get(estimate.id, []),
            ),
            tree=tree,
            direct=direct,
            unallocated=unallocated,
            reasons=reasons,
            own_reasons=own_reasons,
            unallocated_reasons=unallocated_reasons,
            base_rate_counts=dict(base_rates_by_estimate.get(estimate.id, {})),
        )
        result.setdefault(estimate.contract_id, []).append(rollup)

    if adjustment:
        # Истинностная проверка, а не `is not None`: пустой словарь исторически
        # (до вынесения умножения в `apply_adjustment`) означал «приведения нет» —
        # так же молча, как и `None`, а не «ни одна смета не получила коэффициент».
        return apply_adjustment(result, adjustment, categories=categories)
    return result


# ---------------------------------------------------------------------------
#  Союз узлов выборки, состояния ячеек, синтетические строки (спека §2.1)
# ---------------------------------------------------------------------------
#
# Это следующий слой поверх `load_rollups`, а не отдельный проход по базе:
# всё, что ему нужно, уже лежит в деревьях и словарях `EstimateRollup`.
#
# «Союз» — не одно дерево, а СЛИЯНИЕ структуры деревьев ВСЕХ роллапов выборки.
# `build_tree` строит дерево одной сметы и обрезает не-корневые узлы с нулём
# строк (`services.category_rollup._build_node`, `visible_children`); корни же
# присутствуют в дереве ВСЕГДА, даже с нулём строк (общий скелет паспорта). Из
# этого следует всё, что ниже:
#
#   * не-корневой узел, встреченный хоть в ОДНОМ дереве выборки, уже по
#     построению `build_tree` имеет там `rows > 0` — значит он «в союзе» самим
#     фактом появления; отдельно проверять нечего;
#   * корень нужно проверять явно: он встречается всегда, но может быть с
#     `rows == 0` во всех деревьях выборки — тогда он в союз не попадает
#     (спека §2.1.1, задача 3 план — «пустой у всех корень тоже выпадает»).
#
# Поэтому «в союзе» сводится к одной проверке: `node.rows > 0` хоть у одного
# встреченного экземпляра узла, независимо от того, корень это или нет.

@dataclass(frozen=True)
class RowRef:
    """Строка сравнения: статья классификатора либо синтетическая строка.

    `level` — глубина+1 (корни статей — уровень 1), теми же единицами, что
    порядок раскрытия у паспорта. `parent_code` — код родителя либо `None`
    (у корня и у «Нераспределённого»).
    """

    kind: str  # "category" | "own" | "unallocated"
    category_id: int | None
    code: str
    title: str
    level: int
    parent_code: str | None


@dataclass(frozen=True)
class CellNet:
    """Ячейка сравнения ОДНОГО договора над ОДНОЙ строкой (спека §2.1.2, §2.1.3).

    У `net is None` РОВНО ДВЕ причины, и различает их `state`, а не сам `None`:

    * `state == ABSENT` — статьи нет в сметах договора; причин при этом нет
      вовсе (там, где статьи нет, нечему быть неполным);
    * `state == VALUE` при непустых `incomplete_reasons` — статья есть, но
      число погашено: ячейка пуста ЦЕЛИКОМ, частичная сумма не просачивается
      никогда (спека §2.1.3, единица неполноты — ячейка).

    Смешивать их нельзя — это и есть требование §2.1.2 «прочерк и ноль (и
    погашенное число) суть разные факты»; UI подписывает их по-разному.
    При непустых причинах `net` всегда `None`, но обратное неверно.
    """

    net: Decimal | None
    state: str
    incomplete_reasons: frozenset[str]


class _UnionNode:
    """Рабочий узел слияния деревьев выборки — накопитель, не результат.

    `ever_has_rows` — встречен ли этот узел хоть в ОДНОМ дереве выборки с
    `rows > 0` (для не-корневых это гарантировано самим фактом появления в
    `node.children`, для корней — нет, проверяется явно). `child_ids` —
    ОБЪЕДИНЕНИЕ детей узла по всем деревьям, где он встречен: у разных смет
    выборки под одним узлом могут быть видны разные дети.
    """

    __slots__ = ("ref", "ever_has_rows", "child_ids")

    def __init__(self, ref: CategoryRef) -> None:
        self.ref = ref
        self.ever_has_rows = False
        self.child_ids: set[int] = set()


def _collect_union_nodes(rollups: dict[int, list[EstimateRollup]]) -> dict[int, _UnionNode]:
    """Слить структуру деревьев ВСЕХ роллапов выборки в один граф узлов."""
    nodes: dict[int, _UnionNode] = {}

    def visit(node: CategoryNode) -> None:
        entry = nodes.get(node.ref.id)
        if entry is None:
            entry = _UnionNode(node.ref)
            nodes[node.ref.id] = entry
        if node.rows > 0:
            entry.ever_has_rows = True
        for child in node.children:
            entry.child_ids.add(child.ref.id)
            visit(child)

    for contract_rollups in rollups.values():
        for rollup in contract_rollups:
            for root in rollup.tree:
                visit(root)

    return nodes


def _categories_with_direct_rows(rollups: dict[int, list[EstimateRollup]]) -> set[int]:
    """Статьи, у которых хоть у ОДНОГО договора выборки есть прямые строки.

    Счётчик, не сумма (план задача 3, правило 3): нулевая прямая сумма при
    непустом счётчике — тоже факт присутствия «Без подстатьи».
    """
    result: set[int] = set()
    for contract_rollups in rollups.values():
        for rollup in contract_rollups:
            for category_id, branches in rollup.direct.items():
                if sum(branch.rows for branch in branches.values()) > 0:
                    result.add(category_id)
    return result


def _has_unallocated_rows(rollups: dict[int, list[EstimateRollup]]) -> bool:
    """Остаток непуст хоть у ОДНОГО договора выборки (правило 4)."""
    for contract_rollups in rollups.values():
        for rollup in contract_rollups:
            if sum(branch.rows for branch in rollup.unallocated.values()) > 0:
                return True
    return False


def build_rows(rollups: dict[int, list[EstimateRollup]]) -> list[RowRef]:
    """Союз узлов ВЫБОРКИ в порядке `sort_order`, с синтетическими строками.

    Порядок (фиксирован планом задачи 3, совпадает с чтением
    `CategoryTable.tsx` паспорта): для каждой статьи — её строка, затем ВСЕ её
    потомки (тем же правилом рекурсивно), затем строка «Без подстатьи» этой
    статьи — ПОСЛЕДНЕЙ среди её содержимого. «Нераспределённое» — последняя
    строка всей таблицы.
    """
    nodes = _collect_union_nodes(rollups)
    union_ids = {category_id for category_id, entry in nodes.items() if entry.ever_has_rows}
    direct_rows_ids = _categories_with_direct_rows(rollups)

    rows: list[RowRef] = []

    def visit(category_id: int, level: int, parent_code: str | None) -> None:
        entry = nodes[category_id]
        ref = entry.ref
        rows.append(RowRef(
            kind="category", category_id=ref.id, code=ref.code, title=ref.title,
            level=level, parent_code=parent_code,
        ))

        children = sorted(
            (child_id for child_id in entry.child_ids if child_id in union_ids),
            key=lambda child_id: nodes[child_id].ref.sort_order,
        )
        for child_id in children:
            visit(child_id, level + 1, ref.code)

        if ref.id in direct_rows_ids and children:
            rows.append(RowRef(
                kind="own", category_id=ref.id, code=f"{ref.code}::own",
                title=OWN_ROW_TITLE, level=level + 1, parent_code=ref.code,
            ))

    roots = sorted(
        (category_id for category_id, entry in nodes.items()
         if entry.ref.parent_id is None and category_id in union_ids),
        key=lambda category_id: nodes[category_id].ref.sort_order,
    )
    for root_id in roots:
        visit(root_id, level=1, parent_code=None)

    if _has_unallocated_rows(rollups):
        rows.append(RowRef(
            kind="unallocated", category_id=None, code="::unallocated",
            title=UNALLOCATED_ROW_TITLE, level=1, parent_code=None,
        ))

    return rows


def _find_node(tree: Sequence[CategoryNode], category_id: int) -> CategoryNode | None:
    """Найти узел статьи в дереве ОДНОЙ сметы (или `None`, если его там нет)."""
    for node in tree:
        if node.ref.id == category_id:
            return node
        found = _find_node(node.children, category_id)
        if found is not None:
            return found
    return None


def _resolve_cell(total_rows: int, reasons: frozenset[str], net_parts: list[Decimal]) -> CellNet:
    """Общая развязка состояния ячейки из накопленных счётчика/причин/сумм.

    `ABSENT`, если строки не было ни у одной сметы договора. Иначе: причины
    непусты -> ячейка гасится ЦЕЛИКОМ (`net=None`, спека §2.1.3); причин нет ->
    число, `ZERO`, если оно равно нулю, иначе `VALUE`.

    Суммирование — ТЕМ ЖЕ приёмом, что `own_net` (не встроенный `sum`,
    начинающий с `0`): сложение `Decimal` округляется по АМБИЕНТНОМУ контексту
    (умолчание — 28 значащих цифр), а `money.vat.gross_to_net` считает в своём,
    более точном `_VAT_CONTEXT`. `0 + x` под чужим контекстом тихо срезал бы
    точность первого слагаемого даже там, где складывать было нечего.
    """
    if total_rows == 0:
        return CellNet(net=None, state=ABSENT, incomplete_reasons=frozenset())
    if reasons:
        return CellNet(net=None, state=VALUE, incomplete_reasons=reasons)
    if not net_parts:
        # НЕДОСТИЖИМО по инварианту VIEW, и потому не «на всякий случай», а
        # громкий отказ. Строки есть, причин нет — значит все строки расценены
        # (иначе была бы `unpriced_rows`) и база НДС известна у каждой группы
        # (иначе `vat_base_unknown`), а тогда слагаемое существует: `amount is
        # None` в VIEW равносильно `rows_with_amount == 0`.
        # Подставить здесь ноль было бы худшим из ответов: ячейка получила бы
        # состояние ZERO, то есть сказала бы «статья есть и стоит ноль» там,
        # где сумма НЕИЗВЕСТНА, — ровно та подмена, которую §2.1.2 запрещает.
        # Форма отказа — как у `worker_database_url` в conftest: громкий
        # RuntimeError вместо тихого фолбэка.
        raise RuntimeError(
            f"строки есть ({total_rows}), причин неполноты нет, а слагаемых нет — "
            "нарушен инвариант VIEW «amount is None ⟺ rows_with_amount == 0»"
        )
    net = net_parts[0]
    for value in net_parts[1:]:
        net += value
    return CellNet(net=net, state=ZERO if net == 0 else VALUE, incomplete_reasons=frozenset())


def _cell_for_category(rollups: Sequence[EstimateRollup], category_id: int) -> CellNet:
    """Ячейка статьи: суммируется по ВСЕМ сметам договора (§2.1.3, поддерево)."""
    total_rows = 0
    reasons: set[str] = set()
    net_parts: list[Decimal] = []
    for rollup in rollups:
        node = _find_node(rollup.tree, category_id)
        if node is not None:
            total_rows += node.rows
            if node.total is not None:
                net_parts.append(node.total)
        reasons |= rollup.reasons.get(category_id, frozenset())
    return _resolve_cell(total_rows, frozenset(reasons), net_parts)


def _cell_for_own(rollups: Sequence[EstimateRollup], parent_id: int) -> CellNet:
    """Ячейка «Без подстатьи»: суммируются СВОИ (не поддерева) деньги статьи."""
    total_rows = 0
    reasons: set[str] = set()
    net_parts: list[Decimal] = []
    for rollup in rollups:
        branches = rollup.direct.get(parent_id, {})
        total_rows += sum(branch.rows for branch in branches.values())
        reasons |= rollup.own_reasons.get(parent_id, frozenset())
        value = own_net(rollup, parent_id)
        if value is not None:
            net_parts.append(value)
    return _resolve_cell(total_rows, frozenset(reasons), net_parts)


def _cell_for_unallocated(rollups: Sequence[EstimateRollup]) -> CellNet:
    """Ячейка «Нераспределённое»: суммируется остаток по всем сметам договора."""
    total_rows = 0
    reasons: set[str] = set()
    net_parts: list[Decimal] = []
    for rollup in rollups:
        branches = rollup.unallocated
        total_rows += sum(branch.rows for branch in branches.values())
        reasons |= rollup.unallocated_reasons
        for branch in branches.values():
            if branch.net is not None:
                net_parts.append(branch.net)
    return _resolve_cell(total_rows, frozenset(reasons), net_parts)


def cell_net(rollups: Sequence[EstimateRollup], row: RowRef) -> CellNet:
    """Ячейка ОДНОГО договора над ОДНОЙ строкой — примитив для корзин задачи 4.

    Принимает роллапы ОДНОГО договора и не предполагает, что это ВСЕ его
    сметы: задача 4 передаст сюда сметы одной корзины (ДГП либо ДС), эта
    функция не завязана на то, что видела все сметы контракта разом.
    """
    if row.kind == "category":
        return _cell_for_category(rollups, row.category_id)
    if row.kind == "own":
        return _cell_for_own(rollups, row.category_id)
    if row.kind == "unallocated":
        return _cell_for_unallocated(rollups)
    raise ValueError(f"неизвестный вид строки: {row.kind!r}")


def cells_for(rollups: dict[int, list[EstimateRollup]], *, code: str) -> dict[int, CellNet]:
    """Ячейки ОДНОЙ строки (по коду) для ВСЕХ договоров выборки.

    `code` — код статьи либо синтетический код (`"<код>::own"`,
    `"::unallocated"`). Строка ищется через `build_rows`, чтобы не заводить
    вторую, отдельную логику резолюции кода в `RowRef` — здесь она была бы
    ровно той же самой.
    """
    rows = build_rows(rollups)
    matches = [row for row in rows if row.code == code]
    if not matches:
        raise ValueError(f"строки с кодом {code!r} нет в союзе этой выборки")
    row = matches[0]
    return {
        contract_id: cell_net(contract_rollups, row)
        for contract_id, contract_rollups in rollups.items()
    }


# ---------------------------------------------------------------------------
#  Корзины, режимы НДС, медианы (спека §2.2, §2.3, §2.5) — задача 4
# ---------------------------------------------------------------------------
#
# Слой поверх задач 2-3: КАЖДАЯ строка (статья, «Без подстатьи»,
# «Нераспределённое») и «Итого по договору» считаются СРАЗУ для трёх корзин
# (ДГП/ДС/Итого) — экран выбирает представление, Excel (задача 6) получает
# готовые три с отдельными медианами (план, «интерфейс, исправленный по
# ревью»). Медиана всегда по нетто (AGENTS.md §10, спека §2.5 правило 2),
# поэтому режим показа влияет только на `shown`/`shown_per_sqm`, никогда на
# `net`/`net_per_sqm`/`deviation_pct` — это и даёт тождество DoD 10.


@dataclass(frozen=True)
class BucketCell:
    """Ячейка ОДНОЙ корзины ОДНОГО договора над ОДНОЙ строкой (спека §2.2, §2.3).

    ДВЕ удельные величины вместо одной (ревью плана): `net_per_sqm` — вход
    медианы, не зависящий от режима; `shown_per_sqm` — то, что видит человек,
    следует режиму показа. Одно поле заставило бы клиента либо досчитывать
    часть агрегата на своей стороне, либо показывать нетто рядом с валовой
    суммой.
    """

    net: Decimal | None
    shown: Decimal | None
    net_per_sqm: Decimal | None
    shown_per_sqm: Decimal | None
    state: str
    deviation_pct: Decimal | None
    incomplete_reasons: frozenset[str]


@dataclass(frozen=True)
class Cell:
    """Ячейка договора над строкой — ВСЕ ТРИ корзины сразу (спека §2.2).

    Один агрегат считает три корзины разом, а не выбранную режимом
    представления — иначе Excel не мог бы получить их одним и тем же расчётом,
    что спека §2.7 требует явно («один агрегат — два представления»).
    """

    base: BucketCell
    amendments: BucketCell
    total: BucketCell


@dataclass(frozen=True)
class _MedianResult:
    """Медиана строки/корзины и метаданные, нужные экрану (план, задача 4).

    `comparable_count` и `contract_ids` отдаются ВСЕГДА, даже когда
    `value is None` (меньше трёх сопоставимых, спека §2.5 правило 5): экрану
    нужно число, чтобы написать «сопоставимых меньше трёх», а не просто
    скрыть подсветку молча.
    """

    value: Decimal | None
    comparable_count: int
    contract_ids: list[int]


def _split_buckets(rollups: Sequence[EstimateRollup]) -> dict[str, list[EstimateRollup]]:
    """Разложить сметы ОДНОГО договора по корзинам (спека §2.2).

    `base` — сметы без допсоглашения (`amendment_no IS NULL`); `amendments` —
    сметы допсоглашений; `total` — все сметы разом. DoD 5 (база + допы = итог)
    следует из этого разбиения по построению: `total` — это буквально
    конкатенация `base` и `amendments`, не отдельный проход по договору.
    """
    base = [rollup for rollup in rollups if rollup.amendment_no is None]
    amendments = [rollup for rollup in rollups if rollup.amendment_no is not None]
    return {BUCKET_BASE: base, BUCKET_AMENDMENTS: amendments, BUCKET_TOTAL: list(rollups)}


def _upgrade_absent_to_zero(bucket_axis: CellNet, contract_axis: CellNet) -> CellNet:
    """Прочерк корзины при непустом договоре в целом — это НОЛЬ (спека §2.2).

    Присутствие статьи решается на уровне ДОГОВОРА (`contract_axis`, уже
    вычислена по ВСЕМ сметам — корзина «Итого»), нулевость — на уровне
    КОРЗИНЫ. Статьи нет ни в одной смете договора -> прочерк во всех трёх
    корзинах (обе оси ABSENT, апгрейд не срабатывает). Статья в договоре
    есть, а в этой корзине её нет (бакет пуст) -> ноль, а не прочерк.
    """
    if bucket_axis.state == ABSENT and contract_axis.state != ABSENT:
        return CellNet(net=Decimal("0"), state=ZERO, incomplete_reasons=frozenset())
    return bucket_axis


def _grand_total_cell(rollups: Sequence[EstimateRollup]) -> CellNet:
    """Ячейка «Итого по договору»: сумма ВСЕХ статей плюс «Нераспределённое»
    (спека §2.1.4, DoD 5в — остаток обязан войти в итог, иначе деньги исчезают
    из таблицы молча).

    Корни `rollup.tree` — ВСЕГДА полный, непересекающийся раздел
    классификатора (`build_tree` возвращает их безусловно, задача 2), а
    `rollup.reasons` уже свёрнут ПО ПОДДЕРЕВУ (`_fold_subtree_counts`) —
    значит объединение причин и строк по одним лишь корням покрывает ВЕСЬ
    учтённый список статей без повторного обхода дерева. Форма — зеркало
    `_cell_for_category`/`_cell_for_unallocated`: тот же примитив
    `_resolve_cell`, те же гарантии (накопление НЕ через builtin `sum`,
    неизвестное слагаемое пропускается, а не подставляется нулём).
    """
    total_rows = 0
    reasons: set[str] = set()
    net_parts: list[Decimal] = []
    for rollup in rollups:
        for root in rollup.tree:
            total_rows += root.rows
            if root.total is not None:
                net_parts.append(root.total)
            reasons |= rollup.reasons.get(root.ref.id, frozenset())
        total_rows += sum(branch.rows for branch in rollup.unallocated.values())
        reasons |= rollup.unallocated_reasons
        for branch in rollup.unallocated.values():
            if branch.net is not None:
                net_parts.append(branch.net)
    return _resolve_cell(total_rows, frozenset(reasons), net_parts)


def _single_rollup_axis(rollup: EstimateRollup, row: RowRef | None) -> CellNet:
    """Нетто-ячейка ОДНОЙ сметы над строкой (`row is None` — «Итого»).

    Примитив режима «своя ставка» (§2.3.2): пересчёт в ставку показа
    делается НА СМЕТУ до суммирования в корзину, поэтому нужно нетто именно
    одной сметы, а не готовой суммы бакета — «ставки корзины» не существует.
    """
    if row is None:
        return _grand_total_cell([rollup])
    return cell_net([rollup], row)


def _own_mode_shown(
    bucket_rollups: Sequence[EstimateRollup], row: RowRef | None
) -> tuple[Decimal | None, bool]:
    """Валовая сумма в режиме «своя ставка»: множитель НА КАЖДУЮ смету ДО
    суммы в корзину (спека §2.3.2) — у корзины ДС может быть несколько смет
    (ДС №1, №2) с разными ставками, и «ставки корзины» не существует.

    Возвращает `(сумма | None, гасит_ли_причина)`. Причина
    `display_rate_undefined` гасит ЯЧЕЙКУ, а не столбец (третий круг ревью):
    смета БЕЗ определённой ставки показа гасит, только если она НЕПУСТА по
    этой строке (`state != ABSENT`, т.е. реально вносит в неё строки) — смета
    из другой корзины сюда вообще не попадает (другой список `bucket_rollups`),
    а смета без строк по этой статье пропускается (`continue`) до проверки
    ставки, поэтому не гасит ничего.
    """
    has_undefined = False
    parts: list[Decimal] = []
    for rollup in bucket_rollups:
        single = _single_rollup_axis(rollup, row)
        if single.state == ABSENT:
            continue
        if rollup.display_rate is None:
            has_undefined = True
            continue
        if single.net is not None:
            parts.append(net_to_gross(single.net, rollup.display_rate))
    if has_undefined:
        return None, True
    if not parts:
        return Decimal("0"), False
    total = parts[0]
    for value in parts[1:]:
        total += value
    return total, False


def _build_bucket_cell(
    axis: CellNet,
    bucket_rollups: Sequence[EstimateRollup],
    row: RowRef | None,
    *,
    vat_mode: str,
    single_rate: Decimal | None,
    area_total_sp: Decimal | None,
) -> BucketCell:
    """Собрать `BucketCell` из готовой нетто-оси и режима показа.

    `deviation_pct` здесь всегда `None`: отклонение — свойство СТРОКИ (нужны
    значения ВСЕХ договоров выборки разом), проставляется один раз позже
    (`_apply_deviation`), а не ячейкой поодиночке.
    """
    net = axis.net
    reasons = set(axis.incomplete_reasons)

    shown: Decimal | None
    if net is None:
        shown = None
    elif vat_mode == VAT_MODE_NET:
        shown = net
    elif vat_mode == VAT_MODE_SINGLE:
        shown = None if single_rate is None else net_to_gross(net, single_rate)
    elif vat_mode == VAT_MODE_OWN:
        shown_value, undefined = _own_mode_shown(bucket_rollups, row)
        if undefined:
            reasons.add(REASON_DISPLAY_RATE_UNDEFINED)
            shown = None
        else:
            shown = shown_value
    else:
        raise ValueError(f"неизвестный режим показа НДС: {vat_mode!r}")

    net_per_sqm: Decimal | None = None
    if net is not None and area_total_sp is not None:
        with localcontext(_DIV_CONTEXT):
            net_per_sqm = net / area_total_sp

    shown_per_sqm: Decimal | None = None
    if shown is not None and area_total_sp is not None:
        with localcontext(_DIV_CONTEXT):
            shown_per_sqm = shown / area_total_sp

    return BucketCell(
        net=net,
        shown=shown,
        net_per_sqm=net_per_sqm,
        shown_per_sqm=shown_per_sqm,
        state=axis.state,
        deviation_pct=None,
        incomplete_reasons=frozenset(reasons),
    )


def _compute_median(cells: dict[int, BucketCell], ordered_ids: Sequence[int]) -> _MedianResult:
    """Медиана строки/корзины по `net_per_sqm` (спека §2.5, правила 1-5).

    Отбор сравнимых ячеек идёт через общий помощник `money.price.is_price`
    (план фичи предиката цены, задача 8; спека `2026-09-09-price-predicate-
    design.md` §1.1 называет ЭТУ функцию по имени как место сегодняшней
    второй копии правила, а §2.2 перечисляет медиану сравнения среди
    потребителей помощника описательно, не по имени). Раньше здесь стояла
    ВТОРАЯ, самостоятельная копия того же
    правила (`net_per_sqm is not None and net_per_sqm != 0`) — копия была
    неполна: она пропускала как «сравнимое» отрицательное и нефинитное
    значение, хотя ни то ни другое сравнивать нельзя (`docs/pitfalls/
    backend.md`: у величины, чей знак участвует в решении, нужны оба знака).
    Второй копии в этом файле больше нет.

    `net_per_sqm` — не «цена за единицу» в смысле спеки §2.1 (там это
    `unit_cost_total` ОДНОЙ позиции); здесь это нетто корзины, делённое на
    площадь объекта, — ТРЕТИЙ факт со своим носителем, рядом с ценой и весом
    (`money/price.py`: `is_weight` заведена отдельной функцией именно потому,
    что формула та же, а факт другой). `is_price` применён сюда осознанно как
    ОБЩЕЕ правило «конечно и больше нуля», а не как утверждение, что эта
    величина — цена за единицу; план задачи 8 не заводит для неё отдельного
    имени и не просит переименовывать факт, только снять вторую копию
    правила. Следствие названо в докстроке самого `is_price`: правка правила
    ЦЕНЫ теперь молча меняет и правило СРАВНЕНИЯ договоров — эта функция
    читает `is_price`, а не отдельную копию.

    Исключённая ячейка не получает диагноза причины: предикат называет только
    сам факт «непригодна для сравнения» — пусто, ноль, отрицательное или
    нефинитное неразличимы на этом уровне, — а не почему именно, будь то «нет
    ТЭП», «работ нет либо учтены в другой статье» или ошибка ввода. Это то же
    решение, каким `is_price` не называет причину отсутствия цены
    (`money/price.py`).

    Меньше трёх сопоставимых -> `value is None` (правило 5, DoD 11): подсветки
    в строке нет вовсе, но счётчик и список id всё равно возвращаются — экрану
    нужно число для «сопоставимых меньше трёх», а не молчаливо пустая строка.
    """
    comparable = [
        (contract_id, cells[contract_id].net_per_sqm)
        for contract_id in ordered_ids
        if is_price(cells[contract_id].net_per_sqm)
    ]
    ids = [contract_id for contract_id, _ in comparable]
    if len(comparable) < 3:
        return _MedianResult(value=None, comparable_count=len(comparable), contract_ids=ids)

    values = sorted(value for _, value in comparable)
    mid = len(values) // 2
    if len(values) % 2 == 1:
        median = values[mid]
    else:
        with localcontext(_DIV_CONTEXT):
            median = (values[mid - 1] + values[mid]) / Decimal(2)
    return _MedianResult(value=median, comparable_count=len(comparable), contract_ids=ids)


def _apply_deviation(
    cells: dict[int, BucketCell], median: _MedianResult
) -> dict[int, BucketCell]:
    """Проставить `deviation_pct` сопоставимым ячейкам от готовой медианы.

    Точная `Decimal`-арифметика, БЕЗ округления (AGENTS.md §3; `money/vat.py`
    — округление живёт на границе показа, не в агрегате). Ячейки вне
    `median.contract_ids` (пустые, нулевые, отрицательные, нефинитные или
    отсутствующие — после задачи 8 `_compute_median` отфильтровывает их ВСЕ
    одним предикатом `is_price`, не только ноль) отклонения не получают:
    «Нераспределённое» и подобные им сюда просто не передаются (вызывающий
    код решает это заранее, до вызова медианы), а всё непригодное в ЭТОЙ
    строке уже отфильтровано `_compute_median`.
    """
    if median.value is None or median.value == 0:
        # Медиана-ноль: отклонение от нуля не определено, и делить на неё нельзя
        # — `_DIV_CONTEXT` трапит `DivisionByZero`, то есть эндпоинт отдал бы 500.
        #
        # Через `_compute_median` эта ветка СЕГОДНЯ недостижима (задача 8,
        # ревью): `is_price` требует от каждого сравнимого значения быть
        # конечным и строго положительным, поэтому медиана — само одно из
        # положительных значений (нечётная выборка) либо среднее ДВУХ
        # положительных под `_DIV_CONTEXT` (prec=100, Emin=-999999) — точным
        # нулём выйти не может ни на одном достижимом входе (замерено, не
        # выведено: см. `test_comparison_buckets.py::
        # test_apply_deviation_is_a_noop_only_when_the_median_is_zero`).
        # СТАРОЕ обоснование этой ветки — пара «-x/+x» из отрицательного и
        # положительного нетто — своим же предикатом и снято: отрицательная
        # ячейка в `median.contract_ids` теперь не попадает вовсе.
        #
        # Условие остаётся: `_apply_deviation` — код общего назначения, а не
        # только сегодняшнего вызывающего, и «недостижимо сегодня» не значит
        # «недостижимо никогда» (`docs/insights/verifying-guards.md`, слой
        # 10). Без него будущий вызывающий с нулевой медианой уронил бы
        # строку `DivisionByZero`-ошибкой вместо прочерка. Строка просто
        # остаётся без подсветки; заметку «меньше трёх сопоставимых» экран
        # при этом НЕ покажет — она читает `comparable_count`, а он верен.
        return cells
    result = dict(cells)
    for contract_id in median.contract_ids:
        cell = result[contract_id]
        with localcontext(_DIV_CONTEXT):
            deviation = (cell.net_per_sqm / median.value - Decimal(1)) * 100
        result[contract_id] = replace(cell, deviation_pct=deviation)
    return result


def _median_dict(median: _MedianResult) -> dict:
    return {
        "value": median.value,
        "comparable_count": median.comparable_count,
        "contract_ids": median.contract_ids,
    }


def _shown_per_sqm_axis_defined(vat_mode: str) -> bool:
    """Есть ли у режима показа ЕДИНАЯ ось `shown_per_sqm` (спека §2.5, §2.10).

    Единая ось есть при `net` и `single` (одна ставка показа на всю выборку) и
    её НЕТ при `own` (у каждого договора своя ставка — общей линии не
    существует). Предикат — ОДНО место для условия «own -> без единой оси»,
    переиспользуемое `_totals_median_dict` (медиана приведённая, было до
    задачи 6) и `_nominal_median_dict` (медиана номинальная, задача 6). План
    требует ПЕРЕИСПОЛЬЗОВАТЬ правило, а не повторить («Архитектура → Медиана в
    ставке показа»):
    без выноса они разошлись бы по двум местам с одним и тем же `if vat_mode
    == ...`, что план запрещает прямо.
    """
    if vat_mode == VAT_MODE_OWN:
        return False
    if vat_mode in (VAT_MODE_NET, VAT_MODE_SINGLE):
        return True
    # Громко, как и на ячейке (`_build_bucket_cell`): молчаливое отсутствие
    # ключа при неизвестном режиме клиент прочитал бы как «своя ставка».
    raise ValueError(f"неизвестный режим показа НДС: {vat_mode!r}")


def _shown_per_sqm_value(
    value: Decimal | None, *, vat_mode: str, single_rate: Decimal | None
) -> Decimal | None:
    """Значение линии `shown_per_sqm` медианы «Итого», когда ось определена
    (`_shown_per_sqm_axis_defined` уже вернул `True`). Общий для приведённой и
    номинальной медианы (задача 6) — избегает второй копии одного и того же
    `net_to_gross`-пересчёта.
    """
    if vat_mode == VAT_MODE_NET:
        return value
    return None if value is None or single_rate is None else net_to_gross(value, single_rate)


def _totals_median_dict(
    median: _MedianResult, *, vat_mode: str, single_rate: Decimal | None
) -> dict:
    """Медиана «Итого» С ПОЛЕМ ставки показа (спека §2.10) — сериализатор
    ОТДЕЛЬНЫЙ от `_median_dict`, а не флаг внутри неё.

    Зовётся ТОЛЬКО в точке сборки `totals_medians`: `rows[].medians` продолжает
    получать голый `_median_dict`, потому что спека называет поле показа только
    у «Итого» (§2.10) — добавить его внутрь `_median_dict` значило бы протащить
    новое поле во все 253 строки дерева, чего контракт не вводит, а флаг,
    протянутый через `_row_cells`, однажды приехал бы в строку «за компанию».

    Присутствие ключа и его значение отвечают на РАЗНЫЕ вопросы:

    * присутствие — допускает ли режим НДС единую ось показа
      (`_shown_per_sqm_axis_defined`): ключ ЕСТЬ при `net` и `single`, и его
      НЕТ при `own`;
    * значение — есть ли медиана вообще: `None`, когда сопоставимых меньше
      трёх — то же правило, что у `value` (§2.5 правило 5).

    В режиме `net` значение НАМЕРЕННО повторяет `value`: клиент читает ОДНО
    поле во всех режимах, где ось однозначна, и не держит на своей стороне
    второй копии правила о режимах НДС.

    `single_rate` здесь обязан быть ЭФФЕКТИВНОЙ ставкой показа
    (`effective_single_rate` вызывающего кода, ПОСЛЕ подстановки предвыбора),
    а не голым параметром запроса: тот может быть `None` там, где столбцы уже
    показывают числа (режим «единая» открылся на предвыборе, DoD 8ж) — и с
    параметром запроса линия медианы пропала бы там, где обязана быть.
    """
    out = _median_dict(median)
    if _shown_per_sqm_axis_defined(vat_mode):
        out["shown_per_sqm"] = _shown_per_sqm_value(
            median.value, vat_mode=vat_mode, single_rate=single_rate
        )
    return out


def _nominal_median_dict(
    median: _MedianResult, *, vat_mode: str, single_rate: Decimal | None
) -> dict:
    """Номинальная медиана «Итого» (задача 6): `{value, shown_per_sqm?}` — форма
    из §2.10 спеки.

    Форма — ПОДМНОЖЕСТВО `_totals_median_dict`: без `comparable_count` и
    `contract_ids` (те у номинала не нужны — экран берёт их у ПРИВЕДЁННОЙ
    медианы, номинал ей не более чем сопровождает). Присутствие
    `shown_per_sqm` подчиняется ТОМУ ЖЕ предикату `_shown_per_sqm_axis_defined`
    и тому же `_shown_per_sqm_value` — задача 6 переиспользует правило
    режимов НДС, а не заводит вторую его копию (план, «Архитектура → Медиана в
    ставке показа», последний абзац).
    """
    out: dict = {"value": median.value}
    if _shown_per_sqm_axis_defined(vat_mode):
        out["shown_per_sqm"] = _shown_per_sqm_value(
            median.value, vat_mode=vat_mode, single_rate=single_rate
        )
    return out


def _bucket_cell_dict(cell: BucketCell) -> dict:
    return {
        "net": cell.net,
        "shown": cell.shown,
        "net_per_sqm": cell.net_per_sqm,
        "shown_per_sqm": cell.shown_per_sqm,
        "state": cell.state,
        "deviation_pct": cell.deviation_pct,
        "incomplete_reasons": sorted(cell.incomplete_reasons),
    }


def _cell_entry(contract_id: int, by_bucket: dict[str, dict[int, BucketCell]]) -> dict:
    """Ячейка договора над строкой/«Итого» — ОДНА форма для `rows[].cells[]`
    и `totals[]` (интерфейс задачи 4: единообразно, `contract_id` на каждой
    ячейке — планировщик экрана не обязан помнить порядок колонок отдельно)."""
    return {
        "contract_id": contract_id,
        BUCKET_BASE: _bucket_cell_dict(by_bucket[BUCKET_BASE][contract_id]),
        BUCKET_AMENDMENTS: _bucket_cell_dict(by_bucket[BUCKET_AMENDMENTS][contract_id]),
        BUCKET_TOTAL: _bucket_cell_dict(by_bucket[BUCKET_TOTAL][contract_id]),
    }


def _nominal_bucket_cell_dict(cell: BucketCell) -> dict:
    """Денежное подмножество ячейки «Итого» для номинала (спека §2.10):
    РОВНО четыре денежные величины, БЕЗ `state` и `deviation_pct`.

    `deviation_pct` не входит намеренно: отклонение считается от медианы
    ТЕКУЩЕГО (приведённого либо номинального-по-умолчанию) состояния, и
    номинальное отклонение было бы вторым ответом на тот же вопрос «насколько
    дороже медианы», которого спека не просит. `state` не входит по той же
    причине, что и остальные метаданные ячейки: диаграмме нужны только деньги,
    состояние она уже знает из ОСНОВНОЙ (приведённой) ячейки того же бакета.
    """
    return {
        "net": cell.net,
        "shown": cell.shown,
        "net_per_sqm": cell.net_per_sqm,
        "shown_per_sqm": cell.shown_per_sqm,
    }


def _totals_cell_entry(
    contract_id: int,
    by_bucket: dict[str, dict[int, BucketCell]],
    nominal_by_bucket: dict[str, dict[int, BucketCell]] | None,
) -> dict:
    """Ячейка «Итого» — `_cell_entry` ПЛЮС номинал (задача 6, DoD 17).

    ОТДЕЛЬНАЯ функция, а не флаг внутри `_cell_entry`: тот сериализатор общий
    со строками дерева (`rows[].cells[]`, `_row_cells`/`_bucket_cell_dict`), и
    добавление номинала туда утекло бы во все 253 строки, что DoD 17 запрещает
    прямо. `nominal_by_bucket is None` — приведения не было (DoD 13): ключ
    `nominal` не появляется вовсе, а не `null`.
    """
    entry = _cell_entry(contract_id, by_bucket)
    if nominal_by_bucket is not None:
        for bucket_name in (BUCKET_BASE, BUCKET_AMENDMENTS, BUCKET_TOTAL):
            entry[bucket_name]["nominal"] = _nominal_bucket_cell_dict(
                nominal_by_bucket[bucket_name][contract_id]
            )
    return entry


def _row_cells(
    bucket_rollups: dict[int, dict[str, list[EstimateRollup]]],
    ordered_ids: Sequence[int],
    area_by_contract: dict[int, Decimal | None],
    row: RowRef | None,
    *,
    vat_mode: str,
    single_rate: Decimal | None,
    skip_median: bool,
) -> tuple[dict[str, dict[int, BucketCell]], dict[str, _MedianResult]]:
    """Ячейки и медианы ОДНОЙ строки (`row is None` — «Итого по договору») по
    трём корзинам сразу. Общий проход для строк дерева и для грандтотала —
    в обоих случаях один и тот же порядок действий: ось по договору в целом
    (для ABSENT/ZERO, §2.2), ось по каждой корзине с апгрейдом, показ, потом
    медиана НА ВСЮ строку разом (нужны значения всех договоров сразу).
    """
    by_bucket: dict[str, dict[int, BucketCell]] = {
        BUCKET_BASE: {}, BUCKET_AMENDMENTS: {}, BUCKET_TOTAL: {},
    }

    def axis_for(rollups_seq: Sequence[EstimateRollup]) -> CellNet:
        if row is None:
            return _grand_total_cell(rollups_seq)
        return cell_net(rollups_seq, row)

    for contract_id in ordered_ids:
        buckets = bucket_rollups[contract_id]
        contract_axis = axis_for(buckets[BUCKET_TOTAL])
        area = area_by_contract.get(contract_id)
        for bucket_name in (BUCKET_BASE, BUCKET_AMENDMENTS, BUCKET_TOTAL):
            bucket_list = buckets[bucket_name]
            if bucket_name == BUCKET_TOTAL:
                axis = contract_axis
            else:
                axis = _upgrade_absent_to_zero(axis_for(bucket_list), contract_axis)
            by_bucket[bucket_name][contract_id] = _build_bucket_cell(
                axis, bucket_list, row,
                vat_mode=vat_mode, single_rate=single_rate, area_total_sp=area,
            )

    medians: dict[str, _MedianResult] = {}
    for bucket_name in (BUCKET_BASE, BUCKET_AMENDMENTS, BUCKET_TOTAL):
        if skip_median:
            medians[bucket_name] = _MedianResult(value=None, comparable_count=0, contract_ids=[])
            continue
        median = _compute_median(by_bucket[bucket_name], ordered_ids)
        by_bucket[bucket_name] = _apply_deviation(by_bucket[bucket_name], median)
        medians[bucket_name] = median

    return by_bucket, medians


def _format_rate(rate: Decimal) -> str:
    """Ставка НДС для подписи, без хвостовых нулей (`20`, не `20.00`).

    `Decimal.normalize()` на целом значении ("20") даёт "2E+1" — экспоненциальную
    запись, которую `to_integral_value()` не убирает; `str(int(...))` и
    `format(..., "f")` — единственные пути, обходящие это без побочных эффектов.
    """
    normalized = rate.normalize()
    if normalized == normalized.to_integral_value():
        return str(int(normalized))
    return format(normalized, "f")


def _rate_label(rate: Decimal | None) -> str:
    if rate is None:
        return "ставка не определена"
    return f"{_format_rate(rate)} %"


#: Месяцы в ДАТЕЛЬНОМ падеже: подпись читается «цены приведены К августу 2026».
#: Словарь, а не `locale`: локаль процесса — внешнее состояние, и подпись,
#: зависящая от неё, менялась бы от машины к машине.
_MONTHS_DATIVE = (
    "январю", "февралю", "марту", "апрелю", "маю", "июню",
    "июлю", "августу", "сентябрю", "октябрю", "ноябрю", "декабрю",
)


def _inflation_sentence(plan: InflationPlan) -> str:
    """Предложение о приведении для подписи оси (§2.12, DoD 31).

    Название ряда берётся ИЗ ПЛАНА. Захардкоженное было бы дефектом того же рода,
    что подсветка по чужой медиане: подпись утверждала бы неправду о том, каким
    индексом построены числа. Это реальный дефект макета — там подпись при
    выбранном «Внутренняя оценка ПЭО» говорила «по ряду „Росстат, ИПЦ“» (§7 спеки).
    """
    year, month = plan.target_month.split("-")
    when = f"{_MONTHS_DATIVE[int(month) - 1]} {year}"
    sentence = f"Цены приведены к {when} по ряду «{plan.series_name}»"
    forecast_years = [
        str(item["year"]) for item in plan.used_years if item["is_forecast"]
    ]
    if forecast_years:
        listed = ", ".join(forecast_years)
        sentence += f"; {listed} — прогноз"
    return sentence + "."


def _mode_caption(
    vat_mode: str, single_rate: Decimal | None, plan: InflationPlan | None = None
) -> str:
    """Подпись состава денег НА ПОВЕРХНОСТИ (AGENTS.md §10 v6.8, спека §2.3.1).

    Netto объявляет состав явно; «единая» и «своя» ставка ДОПОЛНИТЕЛЬНО
    обязаны сказать, что отклонения посчитаны без НДС (спека §2.5 правило 2)
    — иначе подсветка читалась бы как разница цен там, где на деле разница
    ставок НДС.

    Ценовой уровень — ВТОРАЯ ось той же подписи (AGENTS.md §10 v6.10): ряд и месяц
    объявляются на самой поверхности тем же правилом, каким объявляется налоговый
    состав. Собирает подпись сервер, а не клиент: она печатается и на листе, и
    вторая её сборка на фронте была бы ровно тем расхождением, против которого
    §2.12 требует одной функции.
    """
    if vat_mode == VAT_MODE_NET:
        caption = "Суммы показаны без НДС (нетто)."
    elif vat_mode == VAT_MODE_SINGLE:
        rate_text = "не выбрана" if single_rate is None else _rate_label(single_rate)
        caption = (
            f"Суммы пересчитаны в единую ставку НДС ({rate_text}). "
            "Отклонения от медианы посчитаны без НДС."
        )
    elif vat_mode == VAT_MODE_OWN:
        caption = (
            "Каждый договор показан в своей действующей ставке НДС. "
            "Отклонения от медианы посчитаны без НДС."
        )
    else:
        raise ValueError(f"неизвестный режим показа НДС: {vat_mode!r}")
    if plan is None:
        return caption
    return f"{caption} {_inflation_sentence(plan)}"


def _composition_caption(rollups: Sequence[EstimateRollup]) -> str:
    """Подпись состава колонки в режиме «своя ставка» (спека §2.3.2, DoD 8б/8в).

    Три уровня свёртки, от самого свёрнутого к самому подробному: полное
    совпадение ВСЕХ смет договора -> одна ставка («20 %»); ставки ДС
    совпадают между собой (но не обязательно со ставкой ДГП) -> «ДГП 20 % ·
    ДС 20 %»; ставки ДС расходятся -> перечислить каждую по номеру («ДС №1
    20 %, №2 22 %»). Смета БЕЗ определённой ставки показа обязана быть видна
    словами — правило спеки названо явно, а не выведено по умолчанию.
    """
    if not rollups:
        return "смет нет"

    all_rates = [rollup.display_rate for rollup in rollups]
    if all(rate is not None for rate in all_rates) and len(set(all_rates)) == 1:
        return _rate_label(all_rates[0])

    base = [rollup for rollup in rollups if rollup.amendment_no is None]
    amendments = sorted(
        (rollup for rollup in rollups if rollup.amendment_no is not None),
        key=lambda rollup: rollup.amendment_no,
    )

    parts: list[str] = []
    if base:
        base_rates = {rollup.display_rate for rollup in base}
        if len(base_rates) == 1:
            parts.append(f"ДГП {_rate_label(next(iter(base_rates)))}")
        else:
            parts.append("ДГП " + ", ".join(_rate_label(rollup.display_rate) for rollup in base))
    if amendments:
        amd_rates = {rollup.display_rate for rollup in amendments}
        if len(amd_rates) == 1:
            parts.append(f"ДС {_rate_label(next(iter(amd_rates)))}")
        else:
            enumerated = ", ".join(
                f"№{rollup.amendment_no} {_rate_label(rollup.display_rate)}" for rollup in amendments
            )
            parts.append(f"ДС {enumerated}")
    return " · ".join(parts) if parts else "смет нет"


def _column_inflation(
    rollups: Sequence[EstimateRollup], plan: InflationPlan
) -> dict:
    """Множитель колонки: одно число либо «разные» плюс разбивка (решение плана №1).

    `inflation_coefficient` несёт значение ТОЛЬКО если все сметы договора получили
    один и тот же коэффициент; иначе `None`, а разбивка уезжает отдельным полем и
    живёт в подсказке чипа. Без разбивки чип «разные» отправлял бы читателя
    смотреть корзины, а корзины множителей не показывают — арифметика колонки
    перестала бы быть проверяемой, чего DoD 33 требует прямо. Врать одним числом
    нельзя, вторая ось чипов удвоила бы шапку.

    Поле `inflation_factors` появляется ТОЛЬКО при расхождении: в номинальном
    ответе и в согласном случае лишнего ключа нет.

    **Колонка БЕЗ СМЕТ не получает инфляционных ключей вовсе — ни одного.**
    Договор с заведённой карточкой и ещё не загруженной сметой законно попадает в
    выборку (`load_rollups`: «договор без смет получает пустой список»), и
    `inflation_coefficient: null` у него читался бы клиентом как «сметы приведены
    РАЗНЫМИ множителями»: именно так `null` и определён выше. Чип сказал бы
    «разные», подсказка осталась бы пустой — то есть колонка без единой суммы была
    бы подписана расхождением, которого нет. Найдено внешним ревью.
    """
    factors = [
        (rollup, plan.factor_by_estimate[rollup.estimate_id]) for rollup in rollups
    ]
    if not factors:
        return {}
    distinct = {factor for _rollup, factor in factors}
    if len(distinct) == 1:
        return {"inflation_coefficient": next(iter(distinct))}
    ordered = sorted(
        factors,
        key=lambda pair: (pair[0].amendment_no is not None, pair[0].amendment_no or 0),
    )
    return {
        "inflation_coefficient": None,
        "inflation_factors": [
            {"label": _estimate_label(rollup), "coefficient": factor}
            for rollup, factor in ordered
        ],
    }


def _mode_then_larger(rates: Sequence[Decimal]) -> Decimal | None:
    """Самая частая ставка из списка, при равенстве частот — бо́льшая (§2.3.2)."""
    if not rates:
        return None
    return _mode_then_larger_weighted(Counter(rates))


def _mode_then_larger_weighted(counts: Mapping[Decimal, int]) -> Decimal | None:
    """То же правило, но частоты УЖЕ посчитаны (§2.3.2).

    Нужна отдельная форма потому, что у баз групп частота приходит числом групп,
    а не длиной списка: разворачивать сто групп в список из ста элементов только
    чтобы позвать `Counter`, значило бы считать то, что уже посчитано.
    """
    if not counts:
        return None
    top = max(counts.values())
    return max(rate for rate, count in counts.items() if count == top)


def _rate_options_from_rollups(
    rollups: dict[int, list[EstimateRollup]]
) -> tuple[list[Decimal], Decimal | None]:
    """Список ставок и предвыбор — чистая функция над роллапами (спека §2.3.2).

    Список — союз определённых ставок показа и известных баз групп (второе
    множество — резерв, гарантирующий непустой список, когда ставка показа не
    определена ни у одной сметы выборки). Частота для предвыбора считается
    ТОЛЬКО по ставкам показа; базы групп в подсчёт не идут и становятся
    основанием предвыбора лишь тогда, когда определённых ставок показа нет
    вовсе (спека §2.3.2, пятый круг ревью — иначе предвыбор был бы не
    определён именно в том углу, ради которого резерв заводился).
    """
    display_rates: list[Decimal] = []
    base_rate_counts: dict[Decimal, int] = {}
    all_rates: set[Decimal] = set()
    for contract_rollups in rollups.values():
        for rollup in contract_rollups:
            if rollup.display_rate is not None:
                display_rates.append(rollup.display_rate)
                all_rates.add(rollup.display_rate)
            for rate, groups in rollup.base_rate_counts.items():
                # Складываются ГРУППЫ, а не факт присутствия ставки в смете:
                # §2.3.2 говорит «самая частая базовая ставка ГРУПП» (внешнее
                # ревью, P2). Смета из ста групп по 20 % весит сто, а не один.
                base_rate_counts[rate] = base_rate_counts.get(rate, 0) + groups
                all_rates.add(rate)

    options = sorted(all_rates)
    preselected = (
        _mode_then_larger(display_rates)
        if display_rates
        else _mode_then_larger_weighted(base_rate_counts)
    )
    return options, preselected


def rate_options(db: Session, contract_ids: Sequence[int]) -> tuple[list[Decimal], Decimal | None]:
    """Список ставок и предвыбор для режима «единая ставка» (спека §2.3).

    Тонкая обёртка над `load_rollups`: `EstimateRollup` уже несёт всё нужное
    (`display_rate`, `base_rate_counts`), второго обращения к VIEW здесь нет.
    """
    return _rate_options_from_rollups(load_rollups(db, contract_ids))


# ---------------------------------------------------------------------------
#  Разрешение выборки: `ids` либо фильтр (спека §2.6)
# ---------------------------------------------------------------------------

def parse_target_month_param(raw: str | None) -> YearMonth | None:
    """`"2026-08"` → `YearMonth(2026, 8)`; `None` → `None` (цель не задана).

    Живёт РЯДОМ с `parse_ids_param` и по той же причине: роутеров два — экран
    сравнения и выгрузка листа, — и формат параметра у них обязан быть один. Две
    копии разбора `ids` на этом проекте уже расходились, и один адрес получал два
    разных ответа в зависимости от того, куда его послали.

    День не принимается вовсе: он игнорируется по §2.4 спеки инфляции, и принять
    его значило бы обещать точность, которой нет. Отказ — `DomainError(400)` с
    самим значением в тексте, а не 422-трасса валидатора: строка приходит из
    адреса, который человек мог набрать руками.
    """
    if raw is None:
        return None
    try:
        return parse_target_month(raw)
    except ValueError:
        raise DomainError(
            400, f"`target_month` ожидается в формате YYYY-MM, а не {raw!r}."
        ) from None


def parse_ids_param(raw: str | None) -> list[int] | None:
    """`"1,2,4"` → `[1, 2, 4]`; `None` → `None` (форма выборки не задана).

    Живёт РЯДОМ с `resolve_selection`, а не в роутере, потому что роутеров два —
    экран сравнения и выгрузка листа — и формат `ids` у них обязан быть один.
    Две копии этого разбора уже расходились: в одной элемент обрезался, в другой
    нет, и сообщения об ошибке были разные, то есть один и тот же адрес получал
    два разных ответа в зависимости от того, куда его послали.

    Нечисловой элемент — `DomainError(400)` с самим значением в тексте, а не
    422-трасса валидатора: строка приходит из адреса, который человек мог набрать
    руками, и ответ обязан говорить, что именно в нём не так.
    """
    if raw is None:
        return None
    try:
        return [int(part) for part in raw.split(",") if part.strip()]
    except ValueError:
        raise DomainError(
            400, f"`ids` должен быть списком чисел через запятую, а не {raw!r}."
        ) from None


def parse_rate_class_id_param(raw: str | None) -> list[int] | None:
    """`"2,3"` → `[2, 3]`; `None` → `None` (сужения по классу нет, задача 7).

    Живёт РЯДОМ с `parse_ids_param` и `parse_target_month_param`, и по той же
    причине: маршрутов сравнения ДВА (экран и выгрузка листа), и формат
    `rate_class_id` у них обязан быть один — иначе один и тот же адрес получал
    бы два разных ответа в зависимости от того, куда его послали.

    Нечисловой элемент — `DomainError(400)` с самим значением в тексте, а не
    422-трасса валидатора: строка приходит из адреса, который человек мог
    набрать руками.

    Пустая строка (`rate_class_id=`) даёт пустой список, а не `None`: отказ на
    пустом списке классов бросает `crud.contracts.apply_contract_filters` —
    второй такой же отказ здесь заводить не нужно.
    """
    if raw is None:
        return None
    try:
        return [int(part) for part in raw.split(",") if part.strip()]
    except ValueError:
        raise DomainError(
            400,
            f"`rate_class_id` должен быть числом или списком чисел через запятую, а не {raw!r}.",
        ) from None


@dataclass(frozen=True)
class Selection:
    """Выборка сравнения: множество ДО и ПОСЛЕ сужения по классу ставки (задача 4).

    `contract_ids` — окончательная выборка, после сужения по классу; ей
    продолжают пользоваться `rollups`, `resolve_inflation`, `build_rows` — всё,
    что считает числа. `facet_ids` — то же множество, но ДО сужения (после
    остальных фильтров): по нему строится фасет `available_rate_classes` —
    чипы обязаны показывать классы выборки целиком, а не только тот, до
    которого её сузили, иначе снятый чип не вернуть.

    Когда сужения не было, оба множества совпадают по содержимому, но это два
    РАЗНЫХ объекта-списка: копии делает `resolve_selection`, чтобы мутация одного
    поля не могла случайно задеть другое. Именно `resolve_selection`, а не
    `frozen=True`: тот запрещает переприсваивание ПОЛЯ, а не правку списка внутри
    него, и на неизменяемость содержимого не годится вовсе (для неё понадобился бы
    `tuple`, а он сломал бы существующие сравнения выборки со списком в тестах).
    """

    contract_ids: list[int]
    facet_ids: list[int]


def resolve_selection(
    db: Session,
    *,
    ids: Sequence[int] | None = None,
    use_filter: bool = False,
    q: str | None = None,
    object_id: int | None = None,
    contractor_id: int | None = None,
    rate_class_id: int | Sequence[int] | None = None,
) -> Selection:
    """Договоры выборки по одной из ДВУХ форм входа, суженные по классу (спека §2.6).

    Функция делает ТРИ дела по очереди: отвергает двусмысленность форм → выбирает
    форму → сужает результат по классу. Сужение стоит ПОСЛЕ выбора формы, а не
    внутри каждой из двух веток, потому что DoD 2 требует от обеих форм
    одинакового ответа на одинаковом множестве — с двумя копиями правила
    сужения это равенство держалось бы на совпадении реализаций, а не на
    построении, и первая же правка одной ветки развела бы формы.

    Возвращает `Selection` — оба множества, до и после сужения (см. её
    докстроку); `facet_ids` берётся ИМЕННО здесь, ДО шага сужения, потому что
    после него надмножество для фасета уже потеряно.

    Живёт здесь, а не в роутере, потому что форм входа две, а эндпоинтов —
    тоже два (сравнение и выгрузка листа): вторая копия этого правила означала
    бы, что экран и файл могут сравнивать РАЗНЫЕ множества договоров, а спека
    §2.7 требует ровно обратного — один агрегат на оба представления.

    Фильтры не переписаны, а взяты у списка договоров
    (`crud.contracts.filtered_contract_ids` и `apply_contract_filters`): DoD 1
    требует, чтобы обе формы давали одинаковый ответ на одинаковом множестве, и
    со второй копией условий это держалось бы на совпадении. `page`/`page_size`
    не переносятся — сравнение берёт всю выборку.

    **Коррекция 400.** Раньше отвергалось только сочетание `ids` и `all=1`; `q`,
    `object_id`, `contractor_id` вместе с `ids` молча игнорировались — ссылка
    выглядела отфильтрованной, а ответ приходил по полному перечислению. Теперь
    `ids` вместе с любым из этих трёх — тоже отказ 400, тем же текстом, что и
    отказ на `ids`+`all=1`: с точки зрения человека это одна и та же ошибка —
    выборка задана дважды. `rate_class_id` в эту проверку НЕ входит: он больше
    не форма выборки, а её сужение, и потому законно сочетается с `ids`.

    Отсутствующий id — ОТКАЗ 404 с его номером, а не молчаливое выпадение
    колонки: `Contract.id.in_(...)` сам по себе просто не нашёл бы её, и
    страница сравнила бы меньше договоров, чем просил человек, ничего об этом не
    сказав. Пустой результат ФИЛЬТРА, напротив, — законный ответ: договоров под
    фильтр может не быть, и сказать об этом надо пустой таблицей, а не ошибкой.
    """
    from crud import contracts as crud_contracts

    # «Задан» определяется ТЕМ ЖЕ правилом, каким фильтр применяется: пустоту `q`
    # решает `normalized_search_term`, а не второе условие здесь. Замер до правки:
    # `?ids=1,2&q=%20` отвечал 400, а `?all=1&q=%20` — полной выборкой без
    # фильтра, то есть один и тот же `q` в одном модуле значил разное.
    other_filters = {
        "q": crud_contracts.normalized_search_term(q),
        "object_id": object_id,
        "contractor_id": contractor_id,
    }
    named = [name for name, value in other_filters.items() if value is not None]
    if ids and (use_filter or named):
        raise DomainError(
            400,
            "Выборка задана дважды: и списком договоров, и фильтром. "
            "Оставьте одну форму — либо `ids`, либо `all=1` с фильтрами.",
        )
    if use_filter:
        selected = crud_contracts.filtered_contract_ids(
            db, q=q, object_id=object_id, contractor_id=contractor_id,
        )
    else:
        if not ids:
            raise DomainError(
                400,
                "Выборка не задана: передайте `ids` со списком договоров либо "
                "`all=1` для выборки по фильтру.",
            )

        # Порядок здесь не важен (колонки упорядочивает `_load_columns` по
        # signed_date/id), но дубликаты убрать обязательно: повторённый id дал бы
        # вторую колонку того же договора.
        unique = list(dict.fromkeys(ids))
        existing = set(
            db.execute(sa.select(Contract.id).where(Contract.id.in_(unique))).scalars().all()
        )
        missing = [contract_id for contract_id in unique if contract_id not in existing]
        if missing:
            raise DomainError(
                404, "Договоры не найдены: " + ", ".join(str(value) for value in missing) + "."
            )
        selected = unique

    # Сужение по классу — ОДНО место на обе формы (см. докстроку).
    #
    # Условие `is not None`, а не безусловный проход: без сужения выборка уже
    # готова, и лишний запрос лёг бы на КАЖДЫЙ дофичевый ответ — приведение и
    # фильтр по классу по умолчанию выключены, то есть на самый частый путь.
    # Пустой список классов при этом внутрь ПОПАДАЕТ (`[] is not None`), и
    # уронить его обязана `apply_contract_filters`: отказ 400 не имеет права
    # исчезать от того, что сужать было нечего.
    #
    # Никакого раннего выхода по пустому `selected` внутри ветви: `in_([])` —
    # законный SQL, который тихо вернул бы пустоту, а 400 на пустом списке
    # классов обязан прозвучать даже при пустой выборке.
    #
    # Join на `objects` обязателен: класс — свойство объекта, и `apply_contract_filters`
    # фильтрует по `objects.rate_class_id`. Join на `contractors` не нужен: `q` сюда не
    # передаём, а `apply_contract_filters` требует его только для `q`.
    facet_ids = list(selected)
    if rate_class_id is not None:
        stmt = crud_contracts.apply_contract_filters(
            sa.select(Contract.id)
            .join(ObjectModel, ObjectModel.id == Contract.object_id)
            .where(Contract.id.in_(selected)),
            rate_class_id=rate_class_id,
        )
        kept = set(db.execute(stmt).scalars())
        selected = [contract_id for contract_id in selected if contract_id in kept]
    return Selection(contract_ids=list(selected), facet_ids=facet_ids)


def _load_columns(db: Session, contract_ids: Sequence[int]) -> list[dict]:
    """Шапки колонок выборки, в порядке `signed_date DESC`, затем `id DESC`
    (спека §2.1, DoD 3) — от новых договоров к старым.

    `rate_class_id` — ТЕКУЩИЙ класс объекта договора (`ObjectModel.rate_class_id`):
    у договора своего класса нет, класс — свойство объекта, и смена класса объекта
    меняет колонку сравнения у всех его договоров (спека «Класс — свойство объекта»,
    критерий 8).
    """
    if not contract_ids:
        return []
    rows = db.execute(
        sa.select(Contract, ObjectModel, Contractor.title, RateClass.id, RateClass.title)
        .join(ObjectModel, ObjectModel.id == Contract.object_id)
        .join(Contractor, Contractor.id == Contract.contractor_id)
        .join(RateClass, RateClass.id == ObjectModel.rate_class_id)
        .where(Contract.id.in_(contract_ids))
        .order_by(Contract.signed_date.desc(), Contract.id.desc())
    ).all()
    return [
        {
            "contract_id": contract.id,
            "contract_number": contract.contract_number,
            "object_title": obj.title,
            "contractor_title": contractor_title,
            "rate_class_id": rate_class_id,
            "rate_class_title": rate_class_title,
            "signed_date": iso(contract.signed_date),
            "area_total_sp": obj.area_total_sp,
            "advance_pct": contract.advance_pct,
            "bank_guarantee_pct": contract.bank_guarantee_pct,
            "retention_pct": contract.retention_pct,
        }
        for contract, obj, contractor_title, rate_class_id, rate_class_title in rows
    ]


def _rate_class_facet(columns_meta: Sequence[dict]) -> list[dict]:
    """`available_rate_classes` — чипы классов ставки по facet-множеству.

    Правило фасета — спека диаграммы стоимости §2.7 (задача 4).

    Строится из результата `_load_columns` (join уже дал `rate_class_id` и
    `rate_class_title`) — второго запроса к `rate_classes` здесь нет и не
    должно быть: `build_comparison` обязан звать `_load_columns` РОВНО один раз
    на ответ, даже когда сужения не было.

    `count` — число договоров этого класса в множестве, из которого построен
    `columns_meta` (то есть ДО сужения по классу, если оно было).

    Порядок — по `title`, а не по порядку колонок (`signed_date`): фасет есть
    срез справочника классов, а не проекция текущей выборки, и чипы не имеют
    права переставляться местами от того, что человек сузил или расширил набор
    договоров.

    Ключ сортировки — ПАРА `(title, id)`, и второй элемент **не про тёзок**:
    заголовок класса уникален на уровне схемы (`uq_rate_classes_title`, миграция
    0002; на него же висит человекочитаемый 409 в `crud/references.py`), так что
    одного `title` для однозначности достаточно. `id` добавлен затем, чтобы
    порядок не зависел от порядка строк запроса ВОВСЕ — не опираясь на констрейнт
    из другого модуля, который эта функция не контролирует. Стоит это ничего, а
    DoD 11 требует стабильности между запросами с РАЗНЫМ набором договоров.
    """
    counts: dict[int, int] = {}
    titles: dict[int, str] = {}
    for column in columns_meta:
        rate_class_id = column["rate_class_id"]
        counts[rate_class_id] = counts.get(rate_class_id, 0) + 1
        titles[rate_class_id] = column["rate_class_title"]
    return [
        {"id": rate_class_id, "title": titles[rate_class_id], "count": counts[rate_class_id]}
        for rate_class_id in sorted(counts, key=lambda rid: (titles[rid], rid))
    ]


def validate_single_rate(single_rate: Decimal | None) -> None:
    """Границы единой ставки НДС показа: 0…100 (400 с текстом сравнения). Одна функция на сравнение,
    страницу строки договора и экраны «Против нашей цены» (спека экранов тендера §2.1)."""
    if single_rate is not None and not (0 <= single_rate <= 100):
        # Границы — те же, что схема держит на `estimates.vat_rate_target` и
        # `vat_rate_base_override` (`CHECK … >= 0 AND <= 100`, миграция 0012):
        # ставка показа, приходящая из адреса, не имеет права быть шире той,
        # которую можно назначить смете.
        #
        # Проверка здесь, а не `Query(ge=0, le=100)` в роутерах, по двум причинам:
        # маршрутов ДВА (экран и выгрузка), и они обязаны отвечать одинаково, а
        # `Query`-границы дали бы 422 против нашего 400 на соседних ошибках того
        # же класса (`vat_mode`, `ids`).
        #
        # Найдено внешним ревью (P2): без границ ручной адрес с `single_rate=-100`
        # обнулял ВСЕ суммы (`net_to_gross` умножает на `(100 + ставка)/100`), а
        # ниже −100 % делал их отрицательными — и на экране, и в xlsx. URL
        # объявлен частью публичного состояния страницы (§2.3), значит он и есть
        # вход, который надо проверять.
        raise DomainError(
            400,
            f"Ставка НДС {single_rate} вне допустимого диапазона 0…100.",
        )


def validate_display_params(
    vat_mode: str,
    single_rate: Decimal | None,
    inflation_series_id: int | None,
    target_month: YearMonth | None,
) -> None:
    """Проверки входа показа НДС и приведения — ОДНА функция на сравнение и на
    страницу строки сметы договора (`crud/contract_line.py`): тексты отказов
    живут здесь, второй копии нет. Порядок проверок и тексты — прежние."""
    validate_single_rate(single_rate)
    if vat_mode not in (VAT_MODE_OWN, VAT_MODE_SINGLE, VAT_MODE_NET):
        # Проверка на входе, а не внутри сборки ячейки: неизвестный режим —
        # это ошибка запроса (400), и узнать о ней надо до того, как агрегат
        # проделает всю работу и упадёт `ValueError`-ом на подписи, то есть 500.
        raise DomainError(400, f"Неизвестный режим показа НДС: {vat_mode!r}.")

    if target_month is not None and inflation_series_id is None:
        # Умолчательного ряда не существует: справочник создаётся пустым, и рядов
        # может быть несколько (§2.12). Проверка здесь, а не в роутерах, по той же
        # причине, что у границ `single_rate`: маршрутов ДВА, и они обязаны
        # отвечать одинаково.
        raise DomainError(
            400,
            "Целевой месяц задан без ряда индексов: умолчательного ряда не "
            "существует, выберите ряд явно.",
        )


def build_comparison(
    db: Session,
    contract_ids: Sequence[int],
    *,
    facet_ids: Sequence[int] | None = None,
    vat_mode: str,
    single_rate: Decimal | None = None,
    inflation_series_id: int | None = None,
    target_month: YearMonth | None = None,
) -> dict:
    """Полный агрегат сравнения: колонки, строки, ячейки по ТРЁМ корзинам,
    медианы, подписи (спека §2.1-§2.5, план — задача 4).

    Считает ВСЕ ТРИ корзины разом, независимо от `vat_mode` (который влияет
    только на показ, не на то, что вообще посчитано) — экран берёт одно
    представление, Excel (задача 6) получает все три сразу с отдельными
    медианами (спека §2.7 «один агрегат — два представления»).

    **`facet_ids` — надмножество для фасета `available_rate_classes` (задача 4,
    решение плана 3).** Первый позиционный параметр НЕ меняет тип и остаётся списком: у
    прямых вызовов `build_comparison(` десятки мест по всему проекту (включая
    генераторы макетов в `docs/`, которых `just ci` не касается), и перевод
    сигнатуры на новый тип сломал бы их молча. `facet_ids=None` означает
    «сужения по классу не было» — тогда фасет считается по самим `contract_ids`
    (умолчание не «фасета нет»: чипы нужны на первом открытии тоже, и множество
    до сужения тогда совпадает с самой выборкой). Когда сужение было,
    `facet_ids` — то самое надмножество ДО него (`Selection.facet_ids`
    резолвера); `rollups`, `resolve_inflation`, `build_rows` продолжают
    получать СУЖЕННЫЙ `contract_ids` — расширяется только источник шапок
    колонок, иначе в ответ попали бы исключённые договоры.

    **Режим «единая ставка» без явной ставки открывается на ПРЕДВЫБОРЕ.** DoD 8ж
    требует, чтобы этот режим открывался с числами, а ссылка на страницу вправе
    не нести ставку вовсе (§2.3: режим и ставка живут в URL, но URL приходит и
    от человека). Без подстановки весь лист стал бы пустым — причём пустым БЕЗ
    причины, потому что `incomplete_reasons` тут нечего сказать: данные-то в
    порядке. Отдаваемый `single_rate` — ставка, в которой числа ДЕЙСТВИТЕЛЬНО
    показаны, а не та, что пришла в запросе: экран и лист подписывают состав по
    этому полю, и вернуть здесь `None` значило бы подписать неправду.
    """
    validate_display_params(vat_mode, single_rate, inflation_series_id, target_month)
    contract_ids = list(contract_ids)

    plan: InflationPlan | None = None
    if inflation_series_id is not None:
        # Месяц по умолчанию — ТЕКУЩИЙ, и разрешает его СЕРВЕР в названной
        # бизнес-таймзоне (§2.7): `Date.now()` на клиенте — часы читателя, два
        # человека получили бы два ответа, и ни один не воспроизводим. Разрешение
        # живёт здесь, а не в роутерах, чтобы у экрана и листа не оказалось двух
        # представлений о «сейчас».
        plan = resolve_inflation(
            db,
            contract_ids,
            series_id=inflation_series_id,
            target_month=target_month if target_month is not None else current_period(),
        )

    # Одно чтение, а не два: `load_rollups` без `adjustment=` даёт НОМИНАЛ, и
    # диаграмме (задача 6) нужен именно он — параллельно с приведённым деревом,
    # а не вместо него. Второе чтение с `adjustment=` развело бы состав смет
    # между двумя снимками READ COMMITTED (докстрока `load_rollups`).
    #
    # Справочник статей нужен ДВАЖДЫ на пути приведения — собрать номинальное
    # дерево и пересобрать его над приведёнными ветвями, — поэтому читается ОДИН
    # раз здесь и передаётся в оба места. Иначе фича диаграммы подняла бы бюджет
    # запросов закрытой фичи инфляции с 7 до 8, перечитывая статический
    # справочник. Без плана параметр не нужен вовсе: `load_rollups` берёт
    # справочник сама, и дофичевый путь остаётся при своих 5 запросах.
    shared_categories = _load_categories(db) if plan is not None else None
    nominal_rollups = load_rollups(db, contract_ids, categories=shared_categories)
    rollups = nominal_rollups
    if plan is not None:
        rollups = apply_adjustment(
            nominal_rollups, plan.factor_by_estimate, categories=shared_categories
        )

    # Фасет строится из ОДНОГО запроса `_load_columns` по надмножеству (facet_ids,
    # если сужение было, иначе сама выборка) — второго обращения к RateClass
    # не заводим (решение плана 3). `columns_meta` затем отфильтровывается до `contract_ids`
    # с сохранением порядка запроса — колонки видят только суженную выборку.
    facet_source_ids = list(facet_ids) if facet_ids is not None else contract_ids
    facet_columns_meta = _load_columns(db, facet_source_ids)
    available_rate_classes = _rate_class_facet(facet_columns_meta)
    contract_id_set = set(contract_ids)
    columns_meta = [
        column for column in facet_columns_meta if column["contract_id"] in contract_id_set
    ]
    if facet_ids is not None and len(columns_meta) != len(contract_id_set):
        # Громко, а не молча: `facet_ids` обязан быть НАДмножеством выборки.
        # Не будь он таким, договор выпал бы из `columns_meta` — а значит и из
        # `ordered_ids`, — но роллапы для него всё равно прочитались бы, и ответ
        # показал бы выборку меньше запрошенной, ничего об этом не сказав. Ровно
        # тот класс отказа, который `load_rollups` уже глушит `RuntimeError`-ом
        # на смете без коэффициента.
        #
        # Проверка стоит ТОЛЬКО под `facet_ids is not None`: на старом пути
        # (`facet_ids` не передан) источник шапок и есть сама выборка, и
        # несуществующий id там по-прежнему просто не даёт колонки — так вели
        # себя все прямые вызовы до этой фичи, и менять их поведение задача не
        # бралась.
        raise RuntimeError(
            "facet_ids не покрывает contract_ids: "
            f"колонок {len(columns_meta)} на {len(contract_id_set)} договоров выборки"
        )
    ordered_ids = [column["contract_id"] for column in columns_meta]

    rate_opts, rate_preselected = _rate_options_from_rollups(rollups)
    effective_single_rate = single_rate
    if vat_mode == VAT_MODE_SINGLE and effective_single_rate is None:
        effective_single_rate = rate_preselected

    bucket_rollups = {
        contract_id: _split_buckets(rollups.get(contract_id, [])) for contract_id in ordered_ids
    }
    area_by_contract = {
        column["contract_id"]: column["area_total_sp"] for column in columns_meta
    }

    rows_ref = build_rows(rollups)
    rows_out = []
    for row in rows_ref:
        by_bucket, medians = _row_cells(
            bucket_rollups, ordered_ids, area_by_contract, row,
            vat_mode=vat_mode, single_rate=effective_single_rate,
            skip_median=row.kind == "unallocated",
        )
        rows_out.append({
            "kind": row.kind,
            "category_id": row.category_id,
            "code": row.code,
            "title": row.title,
            "level": row.level,
            "parent_code": row.parent_code,
            "cells": [_cell_entry(contract_id, by_bucket) for contract_id in ordered_ids],
            "medians": {bucket: _median_dict(medians[bucket]) for bucket in medians},
        })

    totals_by_bucket, totals_medians = _row_cells(
        bucket_rollups, ordered_ids, area_by_contract, None,
        vat_mode=vat_mode, single_rate=effective_single_rate, skip_median=False,
    )

    # Номинальная ветвь «Итого» (спека §2.8) — ОДИН дополнительный проход
    # НАД номинальными роллапами, той же формы, что и приведённый выше: строки
    # дерева номинал не получают вовсе (§2.8, DoD 17), поэтому обхода по 253
    # узлам здесь нет и не должно быть.
    nominal_totals_by_bucket: dict[str, dict[int, BucketCell]] | None = None
    nominal_totals_medians: dict[str, _MedianResult] | None = None
    if plan is not None:
        nominal_bucket_rollups = {
            contract_id: _split_buckets(nominal_rollups.get(contract_id, []))
            for contract_id in ordered_ids
        }
        nominal_totals_by_bucket, nominal_totals_medians = _row_cells(
            nominal_bucket_rollups, ordered_ids, area_by_contract, None,
            vat_mode=vat_mode, single_rate=effective_single_rate, skip_median=False,
        )

    columns = [
        {
            **column,
            "composition_caption": _composition_caption(rollups.get(column["contract_id"], [])),
            # Инфляционные ключи появляются ТОЛЬКО при сосчитанном приведении:
            # `inflation_coefficient: null` в номинальном ответе — уже нарушение
            # DoD 1 («ответ не меняется НИ ОДНИМ ключом»).
            **(
                _column_inflation(rollups.get(column["contract_id"], []), plan)
                if plan is not None
                else {}
            ),
        }
        for column in columns_meta
    ]

    result = {
        "vat_mode": vat_mode,
        "single_rate": effective_single_rate,
        "rate_options": rate_opts,
        "rate_preselected": rate_preselected,
        "caption": _mode_caption(vat_mode, effective_single_rate, plan),
        "columns": columns,
        "available_rate_classes": available_rate_classes,
        "rows": rows_out,
        "totals": [
            _totals_cell_entry(contract_id, totals_by_bucket, nominal_totals_by_bucket)
            for contract_id in ordered_ids
        ],
        "totals_medians": {
            bucket: _totals_median_dict(
                totals_medians[bucket], vat_mode=vat_mode, single_rate=effective_single_rate
            )
            for bucket in totals_medians
        },
    }
    if nominal_totals_medians is not None:
        # Ключ `nominal` — ТОЛЬКО при сосчитанном приведении (DoD 13, как и у
        # ячеек `totals[]` выше): без плана номинал и приведённое совпадают, и
        # второй копии тех же чисел контракт не вводит.
        for bucket, median_dict in result["totals_medians"].items():
            median_dict["nominal"] = _nominal_median_dict(
                nominal_totals_medians[bucket],
                vat_mode=vat_mode, single_rate=effective_single_rate,
            )
    if plan is not None:
        result["inflation"] = {
            "series_id": plan.series_id,
            "series_name": plan.series_name,
            "series_note": plan.series_note,
            "series_updated_at": plan.series_updated_at,
            "target_month": plan.target_month,
            "has_forecast": plan.has_forecast,
            "used_years": plan.used_years,
        }
    return result
