"""Ветка строки сметы договора — чтение для страницы «Строка в смете договора»
(спека `2026-12-04-contract-estimate-line-design.md` §2).

Задача 1 плана: состав ответа без цен — договор, смета и плашка, цепочка разделов
`path`, записи раздела `rows` (значения — как в файле, режим `own` без ряда: без
арифметики и без округления), происхождение `origin` без цены и отказы по строке.
Цены по режимам НДС и инфляция приходят задачей 2; параметры `vat_mode`,
`single_rate`, `inflation_series_id`, `target_month` модуль уже разбирает и
проверяет теми же правилами, что сравнение (`validate_display_params`), но
деньги по ним не пересчитывает.

Всё — чтение; число операторов SQL не зависит от размера сметы: читаются только
цепочка разделов и записи одного раздела.
"""
from __future__ import annotations

from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from crud.analytics import get_latest_estimate
from crud.common import DomainError, iso
from crud.comparison import validate_display_params
from crud.estimate_totals import estimate_declared_vat_rate, estimate_total_including_vat
from crud.our_price_load import kp_vat_bases
from models import (
    Contract,
    Contractor,
    Estimate,
    Lot,
    ObjectModel,
    Offer,
    PositionItem,
    Proposal,
    RateClass,
    Tender,
    TenderRound,
    UnitOfMeasure,
)
from money.inflation import YearMonth

#: Коды отказов по строке (спека §2.2); клиент выбирает по ним поведение страницы.
LINE_NOT_FOUND = "line_not_found"
LINE_NOT_IN_CONTRACT = "line_not_in_contract"
LINE_IS_CHAPTER = "line_is_chapter"
KP_LINE_NOT_FOUND = "kp_line_not_found"

#: Предел глубины подъёма по цепочке разделов — страховка от цикла в данных
#: (составной FK держит принадлежность предложению, но не ацикличность).
_MAX_CHAIN_DEPTH = 200


def _month_text(month: YearMonth | None) -> str | None:
    return None if month is None else f"{month.year:04d}-{month.month:02d}"


def _contract_block(db: Session, contract_id: int) -> dict:
    row = db.execute(
        sa.select(Contract, ObjectModel.title, Contractor.title, RateClass.title)
        .join(ObjectModel, ObjectModel.id == Contract.object_id)
        .join(Contractor, Contractor.id == Contract.contractor_id)
        .join(RateClass, RateClass.id == ObjectModel.rate_class_id)
        .where(Contract.id == contract_id)
    ).first()
    if row is None:
        # Тот же отказ без кода, что у карточки договора (`get_contract_dict`).
        raise DomainError(404, f"Договор {contract_id} не найден.")
    contract, object_title, contractor_title, rate_class_title = row
    return {
        "id": contract.id,
        "number": contract.contract_number,
        "object_title": object_title,
        "contractor_title": contractor_title,
        "rate_class_title": rate_class_title,
        "signed_date": iso(contract.signed_date),
    }


def _kp_origin(db: Session, kp_line_id: int) -> tuple[dict, int] | None:
    """Строка сметы КП и её цепочка `offer → round → tender`; `None` — строки КП
    нет или она не из сметы КП (`estimates.offer_id IS NULL`). Раздел КП
    «строкой панели» не бывает, поэтому тоже отвечает `None`."""
    row = db.execute(
        sa.select(
            PositionItem.id,
            PositionItem.job_title_in_proposal,
            UnitOfMeasure.symbol,
            Contractor.title,
            Estimate.id,
            Offer.id,
            TenderRound.id,
            TenderRound.stage_no,
            Tender.id,
            Tender.tender_number,
            Tender.title,
        )
        .select_from(PositionItem)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(Estimate, Estimate.id == Lot.estimate_id)
        .join(Offer, Offer.id == Estimate.offer_id)
        .join(TenderRound, TenderRound.id == Offer.round_id)
        .join(Tender, Tender.id == Offer.tender_id)
        .outerjoin(Contractor, Contractor.id == Proposal.contractor_id)
        .outerjoin(UnitOfMeasure, UnitOfMeasure.id == PositionItem.unit_id)
        .where(PositionItem.id == kp_line_id, PositionItem.is_chapter.is_(False))
    ).first()
    if row is None:
        return None
    (line_id, title, unit, contractor_title, estimate_id, offer_id, round_id, stage_no,
     tender_id, tender_number, tender_title) = row
    origin = {
        "kp_line_id": line_id,
        "title": title,
        "unit": unit,
        "contractor_title": contractor_title,
        "tender": {"id": tender_id, "tender_number": tender_number, "title": tender_title},
        "round": {"id": round_id, "stage_no": stage_no},
        "offer_id": offer_id,
    }
    return origin, estimate_id


def _return_to(origin: dict) -> dict:
    return {
        "tender_id": origin["tender"]["id"],
        "round_id": origin["round"]["id"],
        "offer_id": origin["offer_id"],
        "kp_line_id": origin["kp_line_id"],
    }


def _refuse(status: int, message: str, code: str, origin: dict | None) -> DomainError:
    """Отказ по строке договора; при разрешённой строке КП несёт контекст возврата."""
    context = {} if origin is None else {"return_to": _return_to(origin)}
    return DomainError(status, message, code=code, context=context)


def _chapter_row(item: PositionItem) -> dict:
    return {
        "position_item_id": item.id,
        "kind": "chapter",
        "number": item.chapter_number_in_proposal,
        "title": item.job_title_in_proposal,
        "total": item.total_cost_total,
    }


def _item_row(item: PositionItem, unit: str | None, target_id: int) -> dict:
    return {
        "position_item_id": item.id,
        "kind": "item",
        "number": item.item_number_in_proposal,
        "title": item.job_title_in_proposal,
        "unit": unit,
        # Дизайн §4.1: количество — предложенное подрядчиком, а без него — объём заказчика.
        "quantity": item.suggested_quantity if item.suggested_quantity is not None else item.quantity,
        "unit_materials": item.unit_cost_materials,
        "unit_works": item.unit_cost_works,
        "unit_total": item.unit_cost_total,
        "total": item.total_cost_total,
        "is_target": item.id == target_id,
    }


def _chain(db: Session, chapter_item_id: int | None) -> list[PositionItem]:
    """Разделы от корня сметы до раздела строки, сверху вниз: подъём по
    `chapter_item_id` одним рекурсивным запросом."""
    if chapter_item_id is None:
        return []
    chain = (
        sa.select(
            PositionItem.id.label("id"),
            PositionItem.chapter_item_id.label("parent_id"),
            sa.literal(0).label("depth"),
        )
        .where(PositionItem.id == chapter_item_id)
        .cte("chapter_chain", recursive=True)
    )
    parent = aliased(PositionItem)
    chain = chain.union_all(
        sa.select(parent.id, parent.chapter_item_id, chain.c.depth + 1).where(
            parent.id == chain.c.parent_id, chain.c.depth < _MAX_CHAIN_DEPTH
        )
    )
    return list(
        db.execute(
            sa.select(PositionItem)
            .join(chain, chain.c.id == PositionItem.id)
            .order_by(chain.c.depth.desc())
        ).scalars()
    )


def _branch_rows(db: Session, line: PositionItem) -> list[tuple[PositionItem, str | None]]:
    """Все записи раздела строки в порядке файла (`length(key), key`, как у паспорта);
    у строки без раздела — записи корня её предложения без раздела."""
    in_chapter = (
        PositionItem.chapter_item_id.is_(None)
        if line.chapter_item_id is None
        else PositionItem.chapter_item_id == line.chapter_item_id
    )
    return [
        (item, unit)
        for item, unit in db.execute(
            sa.select(PositionItem, UnitOfMeasure.symbol)
            .outerjoin(UnitOfMeasure, UnitOfMeasure.id == PositionItem.unit_id)
            .where(PositionItem.proposal_id == line.proposal_id, in_chapter)
            .order_by(
                sa.func.length(PositionItem.position_key_in_proposal),
                PositionItem.position_key_in_proposal,
            )
        ).all()
    ]


def _estimate_block(db: Session, estimate: Estimate) -> dict:
    """Плашка сметы: от блока управления не зависит (спека §2.3)."""
    declared = (
        estimate.vat_rate_base_override
        if estimate.vat_rate_base_override is not None
        else estimate_declared_vat_rate(db, estimate.id)
    )
    latest = get_latest_estimate(db, estimate.contract_id)
    is_latest = latest is not None and latest.id == estimate.id
    return {
        "id": estimate.id,
        "amendment_no": estimate.amendment_no,
        "loaded_on": iso(estimate.created_at.date()) if estimate.created_at is not None else None,
        "total_with_vat": estimate_total_including_vat(db, estimate.id),
        "vat_rate": declared,
        "latest": is_latest,
        "latest_estimate": (
            None
            if is_latest or latest is None
            else {
                "amendment_no": latest.amendment_no,
                "loaded_on": iso(latest.created_at.date()) if latest.created_at is not None else None,
            }
        ),
    }


def build_contract_line(
    db: Session,
    contract_id: int,
    position_item_id: int,
    *,
    vat_mode: str = "own",
    single_rate: Decimal | None = None,
    inflation_series_id: int | None = None,
    target_month: YearMonth | None = None,
    kp_line_id: int | None = None,
) -> dict:
    """Ветка строки `position_item_id` в смете договора `contract_id`.

    **Порядок разрешения** (спека §2.2): проверки входа → договор → `kp_line`
    (запоминается, отказ откладывается) → строка договора (её отказ несёт
    `return_to`, если строка КП разрешилась) → отложенный `kp_line_not_found`.
    Поэтому, когда пропали обе строки, ответ — `line_not_found` без `return_to`:
    вернуться всё равно некуда.

    Задача 1 отдаёт значения `own` без ряда; `vat_mode`, `single_rate` и ряд
    только проверяются (цены по ним считает задача 2). Верхнеуровневые `kp_rate`
    (ставка участника КП) и `target_month` (разобранный параметр) — то, что
    известно без расчёта цен.
    """
    validate_display_params(vat_mode, single_rate, inflation_series_id, target_month)
    contract = _contract_block(db, contract_id)

    kp_resolved = _kp_origin(db, kp_line_id) if kp_line_id is not None else None
    origin = None if kp_resolved is None else kp_resolved[0]

    found = db.execute(
        sa.select(PositionItem, Estimate)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(Estimate, Estimate.id == Lot.estimate_id)
        .where(PositionItem.id == position_item_id)
    ).first()
    if found is None:
        raise _refuse(404, f"Строка {position_item_id} не найдена.", LINE_NOT_FOUND, origin)
    line, estimate = found
    if estimate.contract_id != contract_id:
        raise _refuse(
            404,
            f"Строка {position_item_id} не входит в смету договора {contract_id}.",
            LINE_NOT_IN_CONTRACT,
            origin,
        )
    if line.is_chapter:
        raise _refuse(404, f"Запись {position_item_id} — раздел, а не строка.", LINE_IS_CHAPTER, origin)
    if kp_line_id is not None and kp_resolved is None:
        raise DomainError(
            404, f"Строка предложения {kp_line_id} не найдена.", code=KP_LINE_NOT_FOUND
        )

    path = [_chapter_row(chapter) for chapter in _chain(db, line.chapter_item_id)]
    rows = [
        _chapter_row(item) if item.is_chapter else _item_row(item, unit, line.id)
        for item, unit in _branch_rows(db, line)
    ]
    kp_rate = None
    if kp_resolved is not None:
        kp_rate = kp_vat_bases(db, [kp_resolved[1]]).get(kp_resolved[1])

    return {
        "contract": contract,
        "estimate": _estimate_block(db, estimate),
        "line_id": line.id,
        "path": path,
        "rows": rows,
        "origin": origin,
        "kp_rate": kp_rate,
        "target_month": _month_text(target_month),
    }
