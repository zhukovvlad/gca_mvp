"""Сумма договора из итога базовой сметы (спека «Сумма договора из сметы» §2).

`estimate_amount` — чистое чтение; `lock_contract_for_amount` — замок договора
`FOR NO KEY UPDATE` (совместим с `FOR KEY SHARE` импорта сметы, сам с собой — нет);
`apply_estimate_amount` — замок, затем правило, запись при `"estimate"`, без коммита.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud.common import DomainError
from crud.estimate_totals import estimate_declared_vat_rate, estimate_total_including_vat
from models import Contract, Estimate
from money.vat import AmountStatus, quantize_money, restate_gross

#: Код отказа ручной правки суммы, когда её ведёт смета (спека §3.4, §5).
CONTRACT_AMOUNT_FROM_ESTIMATE = "contract_amount_from_estimate"

AmountState = Literal["none", "estimate", "no_total", "negative_total"]


@dataclass(frozen=True)
class EstimateAmount:
    state: AmountState
    amount: Decimal | None
    vat_base: Decimal | None
    vat_target: Decimal | None

    def as_source(self) -> dict:
        """Ключ `total_amount_source` карточки договора (спека §4)."""
        return {"state": self.state, "vat_base": self.vat_base, "vat_target": self.vat_target}


def estimate_amount(db: Session, contract_id: int) -> EstimateAmount:
    """Сумма договора по итогу базовой сметы (спека §2.1). Без записи и замков."""
    estimate = db.execute(
        sa.select(Estimate).where(
            Estimate.contract_id == contract_id, Estimate.amendment_no.is_(None)
        )
    ).scalar_one_or_none()
    if estimate is None:
        return EstimateAmount("none", None, None, None)

    gross = estimate_total_including_vat(db, estimate.id)
    if gross is None:
        return EstimateAmount("no_total", None, None, None)

    base = estimate.vat_rate_base_override
    if base is None:
        base = estimate_declared_vat_rate(db, estimate.id)
    target = estimate.vat_rate_target
    restated = restate_gross(gross, base, target)

    vat_base: Decimal | None = None
    vat_target: Decimal | None = None
    if target is None:
        amount = gross                      # пересчёта не просили: значение файла как есть
    elif restated.status is AmountStatus.UNKNOWN_BASE:
        return EstimateAmount("no_total", None, None, None)   # пересчитать не от чего
    elif restated.status is AmountStatus.RESTATED:
        amount = quantize_money(restated.amount)
        vat_base, vat_target = base, target
    else:
        amount = restated.amount            # ORIGINAL: цель равна базе, арифметики не было

    if amount is None or not amount.is_finite():
        return EstimateAmount("no_total", None, None, None)
    if amount < 0:
        return EstimateAmount("negative_total", None, None, None)
    return EstimateAmount("estimate", amount, vat_base, vat_target)


def lock_statement(contract_id: int, *, nowait: bool = False) -> sa.Select:
    """Запрос замка договора: `FOR NO KEY UPDATE [NOWAIT]` с перечитыванием."""
    return (
        sa.select(Contract).where(Contract.id == contract_id)
        .with_for_update(key_share=True, nowait=nowait)
        .execution_options(populate_existing=True)
    )


def lock_contract_for_amount(db: Session, contract_id: int, *, nowait: bool = False) -> Contract:
    """Договор под `FOR NO KEY UPDATE` (спека §2.2); нет договора — 404."""
    contract = db.execute(lock_statement(contract_id, nowait=nowait)).scalar_one_or_none()
    if contract is None:
        raise DomainError(404, f"Договор {contract_id} не найден.")
    return contract


def apply_estimate_amount(
    db: Session, contract_id: int, *, nowait: bool = False
) -> EstimateAmount:
    """Замок договора, затем правило; при `"estimate"` пишет `total_amount`, если оно
    отличается (спека §2.3). Не коммитит."""
    contract = lock_contract_for_amount(db, contract_id, nowait=nowait)
    result = estimate_amount(db, contract_id)
    if result.state == "estimate" and contract.total_amount != result.amount:
        contract.total_amount = result.amount
        db.flush()
    return result
