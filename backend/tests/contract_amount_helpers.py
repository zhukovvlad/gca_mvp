"""Помощники сцен «Сумма договора из сметы» (спека §10): смета договора с заданными
итогами и заявленными ставками НДС предложений. Данные вымышленные."""
from __future__ import annotations

from decimal import Decimal

from models import Contract, Estimate, ProposalSummaryLine
from parser.constants import JSON_KEY_TOTAL_COST_INCLUDING_VAT


def estimate_with_totals(
    db,
    factories,
    contract: Contract,
    *,
    totals: list[Decimal | None],
    vat_rates: list[Decimal | None],
    amendment_no: int | None = None,
    base_override: Decimal | None = None,
    target: Decimal | None = None,
) -> Estimate:
    """Смета договора: по лоту и предложению на каждый элемент `totals`; у предложения
    строка `ProposalSummaryLine` с ключом `total_cost_including_vat` (элемент `None` —
    строки нет вовсе). `vat_rates` — заявленные ставки предложений по порядку
    (короче `totals` — остальные `NULL`)."""
    estimate = factories.EstimateFactory.create(
        contract=contract,
        amendment_no=amendment_no,
        vat_rate_base_override=base_override,
        vat_rate_target=target,
    )
    for index, total in enumerate(totals):
        rate = vat_rates[index] if index < len(vat_rates) else None
        lot = factories.LotFactory.create(estimate=estimate)
        proposal = factories.ProposalFactory.create(lot=lot, vat_rate=rate)
        if total is not None:
            db.add(ProposalSummaryLine(
                proposal_id=proposal.id,
                summary_key=JSON_KEY_TOTAL_COST_INCLUDING_VAT,
                job_title="Итого по смете",
                total_cost=total,
            ))
    db.flush()
    return estimate
