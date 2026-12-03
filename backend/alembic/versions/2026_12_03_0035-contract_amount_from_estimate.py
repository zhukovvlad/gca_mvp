"""«Сумма договора из сметы»: существующие договоры приводятся к правилу
(спека `2026-12-03-contract-amount-from-estimate-design.md` §2.1, §7).

Данные-миграция, схема не меняется. Правило §2.1 повторено здесь чистым SQL для чтения и `Decimal`
для арифметики (код приложения миграция не импортирует — как `0033`, `0034`):

1. базовая смета договора — `amendment_no IS NULL`; нет — договор не трогается;
2. итог — «Итого с НДС» (`total_cost_including_vat`) предложений: значение есть, только если строк
   итога столько же, сколько предложений, все они конечны и равны; иначе итога нет;
3. база пересчёта — поправка сметы, иначе единогласная заявленная ставка предложений;
4. цель не задана или равна базе — сумма = итог как есть; цель задана, база известна и отличается —
   `итог × 100 / (100 + база) × (100 + цель) / 100`, округление до копеек `ROUND_HALF_UP` только
   здесь; цель задана, а базы нет — итога нет;
5. итог отрицательный — сумма не тронута, строка `WARNING`.

Для каждого договора с итогом `UPDATE ... WHERE total_amount IS DISTINCT FROM :v`; каждое изменение —
строка `WARNING` в журнал: `договор {id} «{номер}»: сумма {было} → {стало}`. `updated_at` договора
не меняется: как и `0033` с `0034`, данные-миграция не трогает служебных отметок.

`downgrade` пуст: прежние ручные суммы не восстанавливаются — именно их эта миграция и заменяет.

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-03
"""
import logging
from decimal import (
    ROUND_HALF_UP, Context, Decimal, DivisionByZero, InvalidOperation, Overflow, localcontext,
)

import sqlalchemy as sa

from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

_TOTAL_KEY = "total_cost_including_vat"
_HUNDRED = Decimal(100)
_CENT = Decimal("0.01")
# Как в money/vat.py: явный контекст высокой точности, без наследования глобального.
_CTX = Context(prec=100, traps=[Overflow, DivisionByZero, InvalidOperation])

_CONTRACTS = """
SELECT c.id, c.contract_number, c.total_amount, e.id AS estimate_id,
       e.vat_rate_base_override, e.vat_rate_target
FROM contracts c
JOIN estimates e ON e.contract_id = c.id AND e.amendment_no IS NULL
ORDER BY c.id
"""
_PROPOSALS = """
SELECT l.estimate_id, p.id AS proposal_id, p.vat_rate
FROM proposals p JOIN lots l ON l.id = p.lot_id
ORDER BY p.id
"""
_TOTALS = """
SELECT proposal_id, total_cost FROM proposal_summary_lines
WHERE summary_key = :key
"""
_UPDATE = """
UPDATE contracts SET total_amount = :v
WHERE id = :id AND total_amount IS DISTINCT FROM :v
"""


def _unanimous_total(proposal_ids: list[int], totals: list[Decimal | None]) -> Decimal | None:
    """Итог по правилу единогласия (`estimate_total_including_vat`)."""
    if not proposal_ids or len(totals) != len(proposal_ids):
        return None
    if any(t is None or not t.is_finite() for t in totals):
        return None
    if len(set(totals)) != 1:
        return None
    return totals[0]


def _declared_rate(rates: list[Decimal | None]) -> Decimal | None:
    """Единогласная заявленная ставка (`estimate_declared_vat_rate`); ноль — это ставка."""
    if not rates or any(r is None for r in rates):
        return None
    return rates[0] if all(r == rates[0] for r in rates) else None


def _amount(gross: Decimal, base: Decimal | None, target: Decimal | None) -> Decimal | None:
    """Сумма после пересчёта; `None` — пересчитать не от чего."""
    if target is None:
        return gross
    if base is None or base == -_HUNDRED:
        return None
    if target == base:
        return gross
    restated = gross * _HUNDRED / (_HUNDRED + base) * (_HUNDRED + target) / _HUNDRED
    return restated.quantize(_CENT, rounding=ROUND_HALF_UP)


def upgrade() -> None:
    bind = op.get_bind()
    contracts = bind.execute(sa.text(_CONTRACTS)).all()

    proposals_by_estimate: dict[int, list] = {}
    estimate_of: dict[int, int] = {}
    for r in bind.execute(sa.text(_PROPOSALS)):
        proposals_by_estimate.setdefault(r.estimate_id, []).append(r)
        estimate_of[r.proposal_id] = r.estimate_id
    totals_by_estimate: dict[int, list] = {}
    for r in bind.execute(sa.text(_TOTALS), {"key": _TOTAL_KEY}):
        if r.proposal_id in estimate_of:
            totals_by_estimate.setdefault(estimate_of[r.proposal_id], []).append(r.total_cost)

    for c in contracts:
        proposals = proposals_by_estimate.get(c.estimate_id, [])
        gross = _unanimous_total([p.proposal_id for p in proposals],
                                 totals_by_estimate.get(c.estimate_id, []))
        if gross is None:
            continue
        base = c.vat_rate_base_override
        if base is None:
            base = _declared_rate([p.vat_rate for p in proposals])
        with localcontext(_CTX):
            amount = _amount(gross, base, c.vat_rate_target)
        if amount is None or not amount.is_finite():
            continue
        if amount < 0:
            log.warning(
                "договор %s «%s»: итог сметы отрицательный (%s), сумма %s не тронута",
                c.id, c.contract_number, amount, c.total_amount,
            )
            continue
        result = bind.execute(sa.text(_UPDATE), {"v": amount, "id": c.id})
        if result.rowcount:
            log.warning(
                "договор %s «%s»: сумма %s → %s", c.id, c.contract_number, c.total_amount, amount
            )


def downgrade() -> None:
    """Пусто: прежние ручные суммы не восстанавливаются — их эта миграция и заменила."""
