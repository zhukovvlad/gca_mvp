"""Сборка пула раздела «Цены работ» (спека `2026-12-20-work-prices-design.md` §3.1, §5).

Модуль только читает. `load_work_prices_pool` читает всё, что нужно ответам раздела, из
переданной сессии; `build_work_prices_pool` открывает для этого собственную сессию в
транзакции `REPEATABLE READ, READ ONLY`, чтобы все чтения видели одну базу. После сборки
ответы раздела в базу не ходят.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable, Sequence
from fractions import Fraction

import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud.lump_sum import NO_SHARED_RATES_CACHE
from crud.our_price_inflation import EstimateDating, SeriesData
from crud.our_price_load import (
    _WEIGHT,
    _price_ok,
    _weight_ok,
    load_history,
    load_work_history,
)
from models import (
    CatalogContext,
    CatalogPosition,
    ContextBucket,
    ContextMember,
    Contract,
    Estimate,
    FamilyCategory,
    InflationIndexValue,
    InflationSeries,
    Lot,
    PositionItem,
    Proposal,
    RateClass,
    SectionChain,
    UnitOfMeasure,
    WorkFamily,
    WorkType,
)
from parser.sanitize_text import NormalizationUnavailableError, normalize_job_title_with_lemmatization
from services.price_votes import candidate_net, candidate_reason
from services.stage_cache import READ_OPTION
from services.work_prices import (
    ContextInfo,
    FamilyInfo,
    PoolLine,
    RejectedLine,
    VariantInfo,
    VariantMainInfo,
    WorkPricesPool,
    WorkTypeRef,
)

#: Причины, которые отсекает SQL загрузчика, в порядке проверки (спека §5).
SQL_EXCLUSION_REASONS = ("chapter", "no_variant", "archived", "system", "no_price", "no_weight", "no_chain")
#: Размер порции списка `position_item_id` в одном операторе.
_CHUNK = 5000


def _normalized(title: str) -> str | None:
    """Нормализованное название семьи для поиска; лемматизатора нет — `None` (ищем по тексту)."""
    try:
        return normalize_job_title_with_lemmatization(title)
    except NormalizationUnavailableError:
        return None


def _sql_excluded(db: Session, estimate_ids: Sequence[int]) -> dict[int, dict[str, int]]:
    """Строки последних смет истории, чей контекст в семье, а загрузчик строки не взял:
    семья -> причина -> число; причина — первая сработавшая в порядке `SQL_EXCLUSION_REASONS`.
    Выражения цены и веса — те же объекты, что у `load_work_history`. Строка, прошедшая все
    предикаты SQL, не считается."""
    if not estimate_ids:
        return {}
    reason = sa.case(
        (PositionItem.is_chapter.is_(True), "chapter"),
        (CatalogContext.work_variant_id.is_(None), "no_variant"),
        (CatalogContext.archived_at.is_not(None), "archived"),
        (CatalogContext.semantic_kind == "SYSTEM", "system"),
        (sa.not_(_price_ok(PositionItem.unit_cost_total)), "no_price"),
        (sa.not_(_weight_ok(_WEIGHT)), "no_weight"),
        (PositionItem.section_chain_id.is_(None), "no_chain"),
        else_=None,
    ).label("reason")
    rows = (
        sa.select(CatalogContext.work_family_id.label("family_id"), reason)
        .select_from(PositionItem)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(ContextMember, ContextMember.position_item_id == PositionItem.id)
        .join(CatalogContext, CatalogContext.id == ContextMember.context_id)
        .where(Lot.estimate_id.in_(list(estimate_ids)), CatalogContext.work_family_id.is_not(None))
        .subquery("excluded_rows")
    )
    result: dict[int, dict[str, int]] = defaultdict(dict)
    for family_id, why, count in db.execute(
        sa.select(rows.c.family_id, rows.c.reason, sa.func.count())
        .where(rows.c.reason.is_not(None))
        .group_by(rows.c.family_id, rows.c.reason)
    ).all():
        result[family_id][why] = count
    return dict(result)


def _series(db: Session) -> dict[int, SeriesData]:
    """Все ряды индексов с годами одним оператором (как `plan_history_inflation`, но по всем)."""
    heads: dict[int, tuple] = {}
    years: dict[int, dict[int, object]] = defaultdict(dict)
    for row in db.execute(
        sa.select(
            InflationSeries.id,
            InflationSeries.name,
            InflationSeries.note,
            InflationSeries.updated_at,
            InflationIndexValue.year,
            InflationIndexValue.coefficient,
            InflationIndexValue.source,
            InflationIndexValue.is_forecast,
            InflationIndexValue.updated_at.label("year_updated_at"),
        )
        .join(InflationIndexValue, InflationIndexValue.series_id == InflationSeries.id, isouter=True)
        .order_by(InflationSeries.id, InflationIndexValue.year)
    ).all():
        heads[row.id] = (row.name, row.note, row.updated_at)
        if row.year is not None:
            years[row.id][row.year] = row
    return {
        series_id: SeriesData(name=name, note=note, updated_at=updated_at, years=years[series_id])
        for series_id, (name, note, updated_at) in heads.items()
    }


def _dating(db: Session, estimate_ids: Sequence[int]) -> dict[int, EstimateDating]:
    """Датировка смет истории в том же порядке, что у `plan_history_inflation`."""
    if not estimate_ids:
        return {}
    rows = db.execute(
        sa.select(
            Estimate.id,
            Estimate.amendment_no,
            Estimate.data_prepared_on_date,
            Contract.signed_date,
            Contract.contract_number,
        )
        .join(Contract, Contract.id == Estimate.contract_id)
        .where(Estimate.id.in_(list(estimate_ids)))
        .order_by(Contract.contract_number, Estimate.amendment_no.nulls_first(), Estimate.id)
    ).all()
    return {row[0]: EstimateDating(*row) for row in rows}


def _line_extras(db: Session, item_ids: Sequence[int]) -> dict[int, tuple]:
    """По `position_item_id`: контекст, название в КП, нормализованное название каталожной
    строки позиции, названия разделов цепочки, объём, символ единицы строки сметы."""
    extras: dict[int, tuple] = {}
    ids = list(item_ids)
    for start in range(0, len(ids), _CHUNK):
        for row in db.execute(
            sa.select(
                PositionItem.id,
                ContextMember.context_id,
                PositionItem.job_title_in_proposal,
                CatalogPosition.normalized_job_title,
                SectionChain.titles,
                _WEIGHT,
                UnitOfMeasure.symbol,
            )
            .select_from(PositionItem)
            .join(ContextMember, ContextMember.position_item_id == PositionItem.id)
            .outerjoin(CatalogPosition, CatalogPosition.id == PositionItem.catalog_position_id)
            .outerjoin(SectionChain, SectionChain.id == PositionItem.section_chain_id)
            .outerjoin(UnitOfMeasure, UnitOfMeasure.id == PositionItem.unit_id)
            .where(PositionItem.id.in_(ids[start : start + _CHUNK]))
        ).all():
            extras[row[0]] = tuple(row[1:])
    return extras


def load_work_prices_pool(db: Session, *, version: str) -> WorkPricesPool:
    """Пул раздела из сессии `db`. Изоляцию снимка задаёт вызывающий (`build_work_prices_pool`);
    здесь только чтения."""
    contracts, _ = load_history(db, exclude_object_id=None)
    estimate_of = {contract.contract_id: contract.estimate_id for contract in contracts}
    infos: dict = {}
    history, _ = load_work_history(db, estimate_of=estimate_of, variant_infos_out=infos)

    accepted: list[tuple] = []
    rejected: list[RejectedLine] = []
    for line in history:
        # отметка ошибки цены — первой: `candidate_net` её не проверяет
        why = "price_error" if line.price_error else candidate_reason(line)
        if why is not None:
            rejected.append(RejectedLine(line.position_item_id, line.contract_id, line.family_id, why))
        else:
            accepted.append((line, candidate_net(line)))

    extras = _line_extras(db, [line.position_item_id for line, _ in accepted])
    pool_lines = []
    for line, net in accepted:
        context_id, title, normalized, titles, quantity, unit_symbol = extras[line.position_item_id]
        if not isinstance(net, Fraction):  # `candidate_reason` и `candidate_net` разошлись
            raise RuntimeError(f"строка {line.position_item_id} принята без нетто")
        pool_lines.append(
            PoolLine(
                position_item_id=line.position_item_id,
                contract_id=line.contract_id,
                family_id=line.family_id,
                variant_id=line.variant_id,
                context_id=context_id,
                unit_id=line.unit_id,
                chain_id=line.chain_id,
                zone=line.zone,
                main_values=line.main_values,
                conflicted=line.conflicted,
                title=title,
                normalized_title=normalized,
                section=titles[-1] if titles else None,
                quantity=quantity,
                unit_symbol=unit_symbol,
                nominal_net=net,
                vat_base=line.vat_base,
            )
        )

    estimate_ids = [contract.estimate_id for contract in contracts]
    variant_ids = {line.variant_id for line in pool_lines}
    variants = {
        variant_id: VariantInfo(
            id=variant_id,
            family_id=info.family_id,
            label=info.label,
            mains=tuple(VariantMainInfo(m.parameter_id, m.name, m.value_id, m.text) for m in info.mains),
        )
        for variant_id, info in infos.items()
        if variant_id in variant_ids
    }

    context_ids = sorted({line.context_id for line in pool_lines})
    contexts: dict[int, ContextInfo] = {}
    variant_of_context = {line.context_id: line.variant_id for line in pool_lines}
    for start in range(0, len(context_ids), _CHUNK):
        for context_id, family_id, title in db.execute(
            sa.select(CatalogContext.id, CatalogContext.work_family_id, CatalogPosition.standard_job_title)
            .select_from(CatalogContext)
            .join(ContextBucket, ContextBucket.id == CatalogContext.bucket_id)
            .join(CatalogPosition, CatalogPosition.id == ContextBucket.catalog_position_id)
            .where(CatalogContext.id.in_(context_ids[start : start + _CHUNK]))
        ).all():
            contexts[context_id] = ContextInfo(context_id, title, family_id, variant_of_context[context_id])

    chain_ids = sorted({line.chain_id for line in pool_lines})
    chains: dict[int, tuple[str, ...]] = {}
    for start in range(0, len(chain_ids), _CHUNK):
        for chain_id, titles in db.execute(
            sa.select(SectionChain.id, SectionChain.titles).where(
                SectionChain.id.in_(chain_ids[start : start + _CHUNK])
            )
        ).all():
            chains[chain_id] = tuple(titles or ())

    return WorkPricesPool(
        version=version,
        contracts={contract.contract_id: contract for contract in contracts},
        lines=tuple(pool_lines),
        rejected=tuple(rejected),
        sql_excluded=_sql_excluded(db, estimate_ids),
        series=_series(db),
        dating=_dating(db, estimate_ids),
        work_types=tuple(
            WorkTypeRef(row[0], row[1])
            for row in db.execute(
                sa.select(WorkType.id, WorkType.title).order_by(sa.func.lower(WorkType.title), WorkType.id)
            )
        ),
        categories=dict(
            db.execute(sa.select(FamilyCategory.id, FamilyCategory.title).order_by(FamilyCategory.id)).all()
        ),
        rate_classes=dict(db.execute(sa.select(RateClass.id, RateClass.title).order_by(RateClass.id)).all()),
        units=dict(db.execute(sa.select(UnitOfMeasure.id, UnitOfMeasure.symbol).order_by(UnitOfMeasure.id)).all()),
        families={
            row[0]: FamilyInfo(row[0], row[1], row[2], row[3], row[4] is not None, _normalized(row[1]))
            for row in db.execute(
                sa.select(
                    WorkFamily.id,
                    WorkFamily.title,
                    WorkFamily.unit_id,
                    WorkFamily.family_category_id,
                    WorkFamily.archived_at,
                ).order_by(WorkFamily.id)
            )
        },
        variants=variants,
        contexts=contexts,
        chains=chains,
    )


def build_work_prices_pool(session_factory: Callable[[], Session], *, version: str) -> WorkPricesPool:
    """Пул одним снимком: собственная сессия, транзакция `REPEATABLE READ, READ ONLY` (первый
    оператор фиксирует снимок, остальные видят ту же базу), после сборки — откат и закрытие.
    Изоляцию задаёт `db.connection(execution_options=...)` до первого оператора; пометка
    `READ_OPTION` говорит слушателю записей, что `SET TRANSACTION` — не запись."""
    db = session_factory()
    try:
        # снимок не читает и не заполняет общий кэш обычных ставок (`typical_rates`): ставки по
        # снимку, начатому до записи, оставили бы в кэше устаревшие вердикты «комплект»
        db.info[NO_SHARED_RATES_CACHE] = True
        db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        db.execute(sa.text("SET TRANSACTION READ ONLY").execution_options(**{READ_OPTION: True}))
        return load_work_prices_pool(db, version=version)
    finally:
        db.rollback()
        db.close()
