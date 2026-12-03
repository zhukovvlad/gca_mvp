"""Правило суммы договора из итога базовой сметы (спека «Сумма договора из сметы» §2, §4).

Сцены — вымышленные; итоги кладутся строкой `total_cost_including_vat` предложения.
"""
from __future__ import annotations

from contextlib import contextmanager
from decimal import Decimal

import pytest
import sqlalchemy as sa
from sqlalchemy import event
from sqlalchemy.dialects import postgresql

from crud import contract_amount
from crud.common import DomainError
from crud.contract_amount import (
    EstimateAmount,
    apply_estimate_amount,
    estimate_amount,
    lock_contract_for_amount,
)
from money.vat import quantize_money
from tests.contract_amount_helpers import estimate_with_totals

pytestmark = pytest.mark.integration

D = Decimal


def _scene(db, factories, *, totals, vat_rates, **kw):
    contract = factories.ContractFactory.create()
    estimate_with_totals(db, factories, contract, totals=totals, vat_rates=vat_rates, **kw)
    return contract


def _tuple(result: EstimateAmount):
    return (result.state, result.amount, result.vat_base, result.vat_target)


def test_single_total_without_rates_is_taken_verbatim(db_session, factories):
    # Четыре знака после запятой: округление до копеек дало бы "1234.57".
    contract = _scene(db_session, factories, totals=[D("1234.5678")], vat_rates=[None])
    result = estimate_amount(db_session, contract.id)
    assert _tuple(result) == ("estimate", D("1234.5678"), None, None)
    assert str(result.amount) == "1234.5678"


def test_target_equal_to_base_keeps_file_total_and_no_rates(db_session, factories):
    # Цель равна базе — пересчёта не было: ни округления ("1000.01"), ни ставок.
    contract = _scene(
        db_session, factories, totals=[D("1000.005")], vat_rates=[None],
        base_override=D("20"), target=D("20"),
    )
    result = estimate_amount(db_session, contract.id)
    assert _tuple(result) == ("estimate", D("1000.005"), None, None)
    assert str(result.amount) == "1000.005"


def test_restate_with_override_base_and_target(db_session, factories):
    contract = _scene(
        db_session, factories, totals=[D("40800000000")], vat_rates=[D("22")],
        base_override=D("20"), target=D("22"),
    )
    result = estimate_amount(db_session, contract.id)
    assert result.state == "estimate"
    assert result.amount == D("41480000000.00")
    assert result.vat_base == 20
    assert result.vat_target == 22


def test_restate_from_fractional_base_is_rounded_to_kopecks(db_session, factories):
    contract = _scene(
        db_session, factories, totals=[D("100.00")], vat_rates=[None],
        base_override=D("16.5"), target=D("20"),
    )
    result = estimate_amount(db_session, contract.id)
    assert result.state == "estimate"
    assert result.amount == quantize_money(D("100") * D("120") / D("116.5"))
    assert result.amount == D("103.00")


def test_restate_rounds_half_up(db_session, factories):
    # 0.0225 × 200 / 100 = 0.045: половина вверх — 0.05, банковское — 0.04.
    contract = _scene(
        db_session, factories, totals=[D("0.0225")], vat_rates=[None],
        base_override=D("0"), target=D("100"),
    )
    result = estimate_amount(db_session, contract.id)
    assert result.state == "estimate"
    assert str(result.amount) == "0.05"
    assert (result.vat_base, result.vat_target) == (0, 100)


def test_override_base_without_target_keeps_file_total(db_session, factories):
    # Целое без дробной части: округление до копеек дало бы "1000.00".
    contract = _scene(
        db_session, factories, totals=[D("1000")], vat_rates=[D("22")], base_override=D("20"),
    )
    result = estimate_amount(db_session, contract.id)
    assert _tuple(result) == ("estimate", D("1000"), None, None)
    assert str(result.amount) == "1000"


def test_target_with_disagreeing_declared_rates_is_no_total(db_session, factories):
    contract = _scene(
        db_session, factories, totals=[D("100"), D("100")], vat_rates=[D("20"), D("22")],
        target=D("22"),
    )
    result = estimate_amount(db_session, contract.id)
    assert _tuple(result) == ("no_total", None, None, None)


def test_target_with_unanimous_declared_rate_restates(db_session, factories):
    contract = _scene(
        db_session, factories, totals=[D("120.00"), D("120.00")], vat_rates=[D("20"), D("20")],
        target=D("22"),
    )
    result = estimate_amount(db_session, contract.id)
    assert result.state == "estimate"
    assert result.amount == D("122.00")
    assert (result.vat_base, result.vat_target) == (20, 22)


def test_two_lots_with_different_totals_is_no_total(db_session, factories):
    contract = _scene(db_session, factories, totals=[D("100"), D("200")], vat_rates=[None, None])
    assert estimate_amount(db_session, contract.id).state == "no_total"


def test_proposal_without_total_line_is_no_total(db_session, factories):
    contract = _scene(db_session, factories, totals=[None], vat_rates=[None])
    result = estimate_amount(db_session, contract.id)
    assert _tuple(result) == ("no_total", None, None, None)


def test_negative_total_is_refused(db_session, factories):
    contract = _scene(db_session, factories, totals=[D("-5.00")], vat_rates=[None])
    result = estimate_amount(db_session, contract.id)
    assert result.state == "negative_total"
    assert result.amount is None


def test_zero_total_is_a_real_amount(db_session, factories):
    contract = _scene(db_session, factories, totals=[D("0")], vat_rates=[None])
    result = estimate_amount(db_session, contract.id)
    assert result.state == "estimate"
    assert result.amount is not None
    assert result.amount == 0


def test_no_estimate_is_none(db_session, factories):
    contract = factories.ContractFactory.create()
    assert _tuple(estimate_amount(db_session, contract.id)) == ("none", None, None, None)


def test_amendment_only_is_none(db_session, factories):
    contract = _scene(
        db_session, factories, totals=[D("999.00")], vat_rates=[None], amendment_no=1,
    )
    assert estimate_amount(db_session, contract.id).state == "none"


def test_apply_writes_amount_when_estimate(db_session, factories):
    contract = _scene(db_session, factories, totals=[D("1000.00")], vat_rates=[None])
    result = apply_estimate_amount(db_session, contract.id)
    db_session.refresh(contract)
    assert result == estimate_amount(db_session, contract.id)
    assert contract.total_amount == D("1000.00")


@pytest.mark.parametrize("totals", [[None], [D("-5.00")], []])
def test_apply_keeps_amount_without_usable_total(db_session, factories, totals):
    contract = factories.ContractFactory.create(total_amount=D("777.00"))
    if totals:
        estimate_with_totals(db_session, factories, contract, totals=totals, vat_rates=[None])
    result = apply_estimate_amount(db_session, contract.id)
    db_session.refresh(contract)
    assert result.state in {"no_total", "negative_total", "none"}
    assert contract.total_amount == D("777.00")
    assert result == estimate_amount(db_session, contract.id)


def test_lock_compiles_to_for_no_key_update():
    dialect = postgresql.dialect()
    plain = str(contract_amount.lock_statement(1, nowait=False).compile(dialect=dialect))
    assert "FOR NO KEY UPDATE" in plain
    assert "NOWAIT" not in plain
    assert "FOR UPDATE" not in plain.replace("FOR NO KEY UPDATE", "")
    nowait = str(contract_amount.lock_statement(1, nowait=True).compile(dialect=dialect))
    assert "FOR NO KEY UPDATE" in nowait
    assert "NOWAIT" in nowait


@contextmanager
def _executed_sql(db):
    """SQL, который реально уходит в базу, — не копия построенного запроса."""
    engine = db.get_bind().engine
    statements: list[str] = []

    def _capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", _capture)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", _capture)


@pytest.mark.parametrize("nowait", [False, True])
def test_lock_executes_for_no_key_update(db_session, factories, nowait):
    contract = factories.ContractFactory.create()
    with _executed_sql(db_session) as statements:
        lock_contract_for_amount(db_session, contract.id, nowait=nowait)
    locks = [s for s in statements if "contracts" in s and " FOR " in s]
    assert len(locks) == 1, statements
    assert "FOR NO KEY UPDATE" in locks[0]
    assert "FOR UPDATE" not in locks[0].replace("FOR NO KEY UPDATE", "")
    assert ("NOWAIT" in locks[0]) is nowait


def test_lock_rereads_contract_changed_behind_identity_map(db_session, factories):
    contract = factories.ContractFactory.create(total_amount=D("1.00"))
    db_session.execute(
        sa.text("UPDATE contracts SET total_amount = 555.55 WHERE id = :id"), {"id": contract.id},
    )
    assert contract.total_amount == D("1.00")          # identity map ещё держит старое
    locked = lock_contract_for_amount(db_session, contract.id)
    assert locked is contract
    assert locked.total_amount == D("555.55")


def test_lock_returns_contract_and_404_for_missing(db_session, factories):
    contract = factories.ContractFactory.create()
    assert lock_contract_for_amount(db_session, contract.id).id == contract.id
    with pytest.raises(DomainError) as exc:
        lock_contract_for_amount(db_session, 999_999_999)
    assert exc.value.status_code == 404
    assert exc.value.detail == "Договор 999999999 не найден."


def test_card_carries_source_for_restated_scene(admin_client, db_session, factories):
    contract = _scene(
        db_session, factories, totals=[D("120.00")], vat_rates=[D("20")], target=D("22"),
    )
    body = admin_client.get(f"/api/v1/contracts/{contract.id}").json()
    assert body["total_amount_source"] == {"state": "estimate", "vat_base": "20", "vat_target": "22"}


def test_card_carries_source_none_without_estimate(admin_client, factories):
    contract = factories.ContractFactory.create()
    body = admin_client.get(f"/api/v1/contracts/{contract.id}").json()
    assert body["total_amount_source"] == {"state": "none", "vat_base": None, "vat_target": None}
