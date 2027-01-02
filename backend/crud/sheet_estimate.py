"""Ориентир стоимости ведомости: выборка договоров генподряда и их приведённые ставки (спека
проверки ведомости §5).

Порядок денег: сумма статьи по смете → нетто по базе НДС группы (`load_rollups`) →
приведение от периода сметы к месяцу загрузки → сложение смет договора → деление на общую
площадь. Дальше считает чистый `services.sheet_estimate`.

`resolve_inflation` сравнения здесь не годится: при первой дыре он отказывает всей
выборке, а ориентир пропускает только договор с дырой и называет его.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, localcontext
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from sqlalchemy.orm import Session

import config
from crud.comparison import EstimateRollup, _estimate_period, load_rollups
from crud.sheets import SheetError
from models import (
    Contract,
    Estimate,
    InflationIndexValue,
    InflationSeries,
    ObjectModel,
    SheetCheck,
    WorkCategory,
    WorkType,
)
from money import inflation
from money.inflation import (
    YearMonth,
    adjust_amount,
    coefficient,
    required_years,
    year_exponents,
)
from parser.summary_block import ARITHMETIC_PRECISION
from services import sheet_view
from services.sheet_estimate import (
    UNALLOCATED,
    ContractRates,
    SheetEstimate,
    SkippedContract,
    estimate,
)
from services.sheet_rules import Article


@dataclass(frozen=True)
class Series:
    id: int
    name: str
    note: str | None


@dataclass(frozen=True)
class Sample:
    """Все договоры генподряда в ценах одного месяца, каждый со своим объектом."""

    rates: tuple[tuple[int, ContractRates], ...]
    skipped: tuple[tuple[int, SkippedContract], ...]

    def without(
        self, object_id: int | None
    ) -> tuple[tuple[ContractRates, ...], tuple[SkippedContract, ...]]:
        return (
            tuple(item for own, item in self.rates if own != object_id),
            tuple(item for own, item in self.skipped if own != object_id),
        )


def work_type_id(db: Session) -> int | None:
    title = config.settings.SHEET_ESTIMATE_WORK_TYPE.strip().lower()
    return db.scalar(
        sa.select(WorkType.id).where(sa.func.lower(sa.func.btrim(WorkType.title)) == title)
    )


def active_series(db: Session) -> tuple[Series, ...]:
    rows = db.execute(
        sa.select(InflationSeries.id, InflationSeries.name, InflationSeries.note)
        .where(InflationSeries.is_active)
        .order_by(InflationSeries.id)
    )
    return tuple(Series(*row) for row in rows)


def default_series_id(db: Session) -> int | None:
    found = active_series(db)
    return found[0].id if found else None


def _roots(db: Session) -> dict[int, str]:
    """Статья → код её статьи первого уровня."""
    rows = db.execute(sa.select(WorkCategory.id, WorkCategory.code, WorkCategory.parent_id)).all()
    by_id = {row.id: row for row in rows}
    result = {}
    for row in rows:
        top = row
        while top.parent_id is not None:
            top = by_id[top.parent_id]
        result[row.id] = top.code.strip(".")
    return result


def _vat_base_unknown(rollup: EstimateRollup) -> bool:
    return any(
        branch.rows_vat_base_unknown
        for branches in (*rollup.direct.values(), rollup.unallocated)
        for branch in branches.values()
    )


def _per_sqm(
    rollups: Sequence[EstimateRollup],
    factors: Mapping[int, Decimal],
    roots: Mapping[int, str],
    area: Decimal,
) -> tuple[dict[str, Decimal], bool]:
    """Статья первого уровня → приведённое нетто за м² и признак «есть неконечная сумма».
    Статья с неконечным числом или с суммой не больше нуля не участвует. Строки без цены
    статью не гасят: берётся известная часть (в отличие от сравнения договоров)."""
    totals: dict[str, Decimal] = {}
    not_finite: set[str] = set()
    with localcontext(prec=ARITHMETIC_PRECISION):
        for rollup in rollups:
            own: dict[str, Decimal] = defaultdict(Decimal)
            sources = [(roots[category], found) for category, found in rollup.direct.items()]
            for code, branches in (*sources, (UNALLOCATED, rollup.unallocated)):
                for branch in branches.values():
                    if branch.rows_not_finite:
                        not_finite.add(code)
                    if branch.net is not None:
                        own[code] += branch.net
            for code, net in own.items():
                adjusted = adjust_amount(net, factors[rollup.estimate_id])
                totals[code] = totals.get(code, Decimal(0)) + adjusted
        not_finite |= {code for code, total in totals.items() if not total.is_finite()}
        per_sqm = {
            code: total / area
            for code, total in totals.items()
            if code not in not_finite and total > 0
        }
    return per_sqm, bool(not_finite)


@dataclass(frozen=True)
class Source:
    """Всё прочитанное из базы для выборки: от месяца оно не зависит."""

    contracts: Sequence[sa.Row]
    rollups: Mapping[int, Sequence[EstimateRollup]]
    prepared: Mapping[int, date | None]  # смета → дата подготовки
    coefficients: Mapping[int, Decimal]  # год → коэффициент ряда
    roots: Mapping[int, str]


def load_source(db: Session, *, series_id: int) -> Source:
    wanted = work_type_id(db)
    contracts = db.execute(
        sa.select(
            Contract.id,
            Contract.object_id,
            Contract.contract_number,
            Contract.signed_date,
            ObjectModel.title,
            ObjectModel.area_total_sp,
        )
        .join(ObjectModel, ObjectModel.id == Contract.object_id)
        .where(Contract.work_type_id == wanted)
        .order_by(Contract.id)
    ).all()
    if wanted is None or not contracts:
        return Source((), {}, {}, {}, {})

    ids = [row.id for row in contracts]
    rollups = load_rollups(db, ids)
    prepared = dict(
        db.execute(
            sa.select(Estimate.id, Estimate.data_prepared_on_date).where(
                Estimate.contract_id.in_(ids)
            )
        )
        .tuples()
        .all()
    )
    coefficients = dict(
        db.execute(
            sa.select(InflationIndexValue.year, InflationIndexValue.coefficient).where(
                InflationIndexValue.series_id == series_id
            )
        )
        .tuples()
        .all()
    )
    return Source(contracts, rollups, prepared, coefficients, _roots(db))


def price(source: Source, target: YearMonth) -> Sample:
    """Выборка в ценах месяца, без базы. Договор с дырой называется с первой из причин:
    нет сметы, площадь, база НДС, дата ДС, индекс; без единой положительной суммы статьи —
    тоже «нет сметы»."""
    contracts, coefficients = source.contracts, source.coefficients
    per_object = Counter(row.object_id for row in contracts)

    rates: list[tuple[int, ContractRates]] = []
    skipped: list[tuple[int, SkippedContract]] = []
    for contract in contracts:
        found = source.rollups[contract.id]
        label = contract.title
        if per_object[contract.object_id] > 1:
            label = f"{label}, {contract.contract_number}"
        periods = {
            rollup.estimate_id: _estimate_period(
                rollup.amendment_no,
                source.prepared.get(rollup.estimate_id),
                contract.signed_date,
            )
            for rollup in found
        }
        area = contract.area_total_sp
        reason = None
        years: tuple[int, ...] = ()
        if not found:
            reason = "no_estimate"
        elif area is None or not area > 0:
            reason = "no_area"
        elif any(_vat_base_unknown(rollup) for rollup in found):
            reason = "no_vat_base"
        elif None in periods.values():
            reason = "no_date"
        else:
            needed = {y for period in periods.values() for y in required_years(period, target)}
            years = tuple(sorted(needed - coefficients.keys()))
            if years:
                reason = "no_index"
        if reason is not None:
            skipped.append(
                (contract.object_id, SkippedContract(contract.id, label, reason, years))
            )
            continue
        factors = {
            estimate_id: coefficient(year_exponents(period, target), coefficients)
            for estimate_id, period in periods.items()
        }
        per_sqm, incomplete = _per_sqm(found, factors, source.roots, area)
        if not any(code != UNALLOCATED for code in per_sqm):
            skipped.append(
                (contract.object_id, SkippedContract(contract.id, label, "no_estimate"))
            )
            continue
        rates.append(
            (contract.object_id, ContractRates(contract.id, label, per_sqm, incomplete))
        )
    return Sample(tuple(rates), tuple(skipped))


def load_rates(
    db: Session, *, series_id: int, target: YearMonth, exclude_object_id: int | None
) -> tuple[tuple[ContractRates, ...], tuple[SkippedContract, ...]]:
    return price(load_source(db, series_id=series_id), target).without(exclude_object_id)


def upload_month(check: SheetCheck) -> YearMonth:
    moment = check.uploaded_at.astimezone(ZoneInfo(inflation.BUSINESS_TIMEZONE))
    return YearMonth(moment.year, moment.month)


@dataclass(frozen=True)
class SheetOutcome:
    """Ориентир одной ведомости. `reason` задан — расчёта нет."""

    reason: str | None  # no_work_type | no_series | no_area
    month: YearMonth
    area: Decimal | None
    series: Series | None
    options: tuple[Series, ...]
    result: SheetEstimate | None = None
    skipped: tuple[SkippedContract, ...] = ()
    labels: Mapping[int, str] | None = None


def _chosen_series(
    db: Session, series_id: int | None, options: Sequence[Series]
) -> Series | None:
    if series_id is None:
        return options[0] if options else None
    # Архивный ряд по явному `id` читается, как в сравнении договоров; в списке его нет.
    found = db.execute(
        sa.select(InflationSeries.id, InflationSeries.name, InflationSeries.note).where(
            InflationSeries.id == series_id
        )
    ).first()
    if found is None:
        raise SheetError(404, "series_not_found")
    return Series(*found)


def _sheet_articles(codes: Sequence[str], classifier: Sequence[Article]) -> list[Article]:
    """Статьи ведомости в порядке классификатора; неизвестный код — в конце без названия."""
    known = [
        Article(item.code.strip("."), item.title)
        for item in classifier
        if item.code.strip(".") in codes
    ]
    found = {item.code for item in known}
    return known + [Article(code, "") for code in codes if code not in found]


def estimate_sheets(
    db: Session,
    checks: Sequence[SheetCheck],
    scopes: Mapping[int, sheet_view.SheetCounts],
    *,
    series_id: int | None = None,
) -> dict[int, SheetOutcome]:
    """Экран и список. `scopes` — счётчики проверок: в них статьи ведомости. База читается
    один раз на все ведомости, цены считаются один раз на месяц, объект ведомости
    убирается из посчитанного."""
    options = active_series(db)
    series = _chosen_series(db, series_id, options)
    has_work_type = work_type_id(db) is not None
    object_ids = {check.object_id for check in checks if check.object_id is not None}
    areas = dict(
        db.execute(
            sa.select(ObjectModel.id, ObjectModel.area_total_sp).where(
                ObjectModel.id.in_(object_ids)
            )
        )
        .tuples()
        .all()
    )
    classifier = sheet_view.load_articles(db)
    source: Source | None = None
    samples: dict[YearMonth, Sample] = {}
    result = {}
    for check in checks:
        area = check.area_manual if check.object_id is None else areas.get(check.object_id)
        month = upload_month(check)
        reason = None
        if not has_work_type:
            reason = "no_work_type"
        elif series is None:
            reason = "no_series"
        elif area is None or not area > 0:
            reason = "no_area"
        if reason is not None:
            result[check.id] = SheetOutcome(reason, month, area, series, options)
            continue
        if source is None:
            source = load_source(db, series_id=series.id)
        if month not in samples:
            samples[month] = price(source, month)
        rates, skipped = samples[month].without(check.object_id)
        scope = scopes[check.id]
        found = estimate(
            _sheet_articles(scope.article_codes, classifier),
            scope.sections_without_article,
            rates,
            area,
        )
        labels = {item.contract_id: item.label for item in rates}
        result[check.id] = SheetOutcome(
            None, month, area, series, options, found, skipped, labels
        )
    return result
