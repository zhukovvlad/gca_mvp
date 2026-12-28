"""«Наш договор класса» на карточке тендера: медиана договоров класса по этапам и участникам.

Числа совпадают с экраном этапа «Против нашей цены»: отбор договоров, суммы на м², медиана и
ставка общей колонки — те же функции. Читаются только суммы статей: ни строк, ни разделов, ни
решений. Поправки на инфляцию нет, как на экране этапа по умолчанию.
"""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud.common import DomainError
from crud.our_price import _history_sums, ours_class_view
from crud.our_price_load import category_rows, category_tree, load_history_contracts
from crud.stage_summary import pct_str
from crud.tender_card_money import load_card_money
from models import Estimate, ObjectModel, Offer, Tender, TenderRound, WorkType
from money.price import is_price
from services.our_price_money import history_shown_rate, net_by_root, pct_to_median, per_sqm
from services.work_types_filter import contracts_of_types


def _empty(reason: str, contracts: int, area: Decimal | None) -> dict:
    return {"reason": reason, "contracts": contracts, "area": area, "rounds": [], "cells": []}


def build_our_class(db: Session, tender_id: int) -> dict:
    """Ответ `GET /tenders/{id}/our-class`.

    Причина отсутствия чисел проверяется по порядку: `by_volume`, `no_contracts`, `no_area`;
    при любой из них `rounds` и `cells` пусты.

    Raises:
        DomainError 404: тендера нет.
    """
    tender = db.execute(
        sa.select(
            Tender.object_id,
            ObjectModel.area_total_sp,
            ObjectModel.rate_class_id,
            Tender.work_type_id,
            WorkType.price_basis,
        )
        .select_from(Tender)
        .join(ObjectModel, ObjectModel.id == Tender.object_id)
        .outerjoin(WorkType, WorkType.id == Tender.work_type_id)
        .where(Tender.id == tender_id)
    ).one_or_none()
    if tender is None:
        raise DomainError(404, f"Тендер {tender_id} не найден.")
    object_id, area, rate_class_id, work_type_id, price_basis = tender
    if price_basis == "volume":
        return _empty("by_volume", 0, area)

    contracts = [
        contract
        for contract in contracts_of_types(
            load_history_contracts(db, exclude_object_id=object_id), {work_type_id}
        )
        if contract.rate_class_id == rate_class_id
    ]
    class_contracts = {contract.contract_id for contract in contracts}
    root_of, _ = category_tree(db)
    totals = _history_sums(
        contracts,
        net_by_root(category_rows(db, [contract.estimate_id for contract in contracts]), root_of),
        None,
    ).total
    if not totals:
        return _empty("no_contracts", 0, area)
    if not is_price(area):
        return _empty("no_area", len(totals), area)

    offers = db.execute(
        sa.select(TenderRound.id, Offer.id, Estimate.id)
        .select_from(TenderRound)
        .outerjoin(Offer, Offer.round_id == TenderRound.id)
        .outerjoin(Estimate, Estimate.offer_id == Offer.id)
        .where(TenderRound.tender_id == tender_id)
        .order_by(TenderRound.stage_no, Offer.id)
    ).all()
    money = load_card_money(db, [estimate_id for _, _, estimate_id in offers if estimate_id is not None])
    pool = list(totals.values())
    bases: dict[int, list[Decimal | None]] = defaultdict(list)
    cells = []
    for round_id, offer_id, estimate_id in offers:
        rates = bases[round_id]  # этап без участников тоже входит в ответ
        if offer_id is None:
            continue
        found = money.get(estimate_id)
        net = None
        if found is not None:
            rates.append(found.base)
            net = found.net
        cells.append({"offer_id": offer_id, "pct": pct_str(pct_to_median(per_sqm(net, area), pool))})
    rounds = [
        {
            "round_id": round_id,
            "whole": ours_class_view(totals, class_contracts, area, history_shown_rate(rates))["whole"],
        }
        for round_id, rates in bases.items()
    ]
    return {"reason": None, "contracts": len(totals), "area": area, "rounds": rounds, "cells": cells}
