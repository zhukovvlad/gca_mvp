"""Пути записи суммы договора из сметы (спека «Сумма договора из сметы» §3, критерии 1-8, 12).

Три пути: финал импорта базовой сметы (через `job_env`), правка ставок НДС
(`PATCH /estimates/{id}/vat`) и ручная правка договора (`PATCH /contracts/{id}`).
Гонки замков — в `test_contract_amount_race.py`. Данные вымышленные.
"""
from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from sqlalchemy.exc import OperationalError

from crud import contract_amount
from crud.contract_amount import estimate_amount
from models import Contract, Estimate
from parser.constants import JSON_KEY_TOTAL_COST_INCLUDING_VAT
from tests.contract_amount_helpers import estimate_with_totals
from tests.integration.test_import_pipeline import job_env  # noqa: F401
from tests.integration.test_kp_copy_warnings import _run_with
from tests.integration.test_kp_copy_warnings import scene as copy_scene  # noqa: F401
from tests.integration.test_tender_award_from_kp import _create
from tests.payloads import payload_for, position, summary_line

pytestmark = pytest.mark.integration

_REFUSAL_CODE = "contract_amount_from_estimate"
_REFUSAL_TEXT = "Сумма договора берётся из сметы и вручную не правится."
_BUSY_TEXT = "Договор сейчас меняется другой операцией — повторите через несколько секунд."


# ---------------------------------------------------------------------------
#  Импорт: финал базовой сметы
# ---------------------------------------------------------------------------

def _payload(contract, total: str | None):
    """Смета с одной строкой и итогом «Итого с НДС» `total` (`None` — итога в файле нет)."""
    summary = (
        {} if total is None
        else {JSON_KEY_TOTAL_COST_INCLUDING_VAT: summary_line("ИТОГО, руб. с учетом НДС", total)}
    )
    return payload_for(
        contract,
        [position(job_title="Устройство стяжки", unit="м2", unit_cost_total="100", number="1")],
        summary=summary,
    )


def _amount(env) -> Decimal | None:
    with env.session_factory() as db:
        return db.execute(
            sa.select(Contract.total_amount).where(Contract.id == env.contract.id)
        ).scalar_one()


def _set_amount(env, value: str | None) -> None:
    with env.session_factory() as db:
        db.execute(
            sa.update(Contract).where(Contract.id == env.contract.id)
            .values(total_amount=None if value is None else Decimal(value))
        )
        db.commit()


def _state(env) -> str:
    with env.session_factory() as db:
        return estimate_amount(db, env.contract.id).state


def test_base_import_with_total_writes_the_amount(job_env):  # noqa: F811
    job = job_env.run(_payload(job_env.contract, "100.00"))

    assert job.status == "done", job.error_text
    assert _amount(job_env) == Decimal("100.00")
    assert _state(job_env) == "estimate"


def test_replacing_import_writes_the_new_total(job_env):  # noqa: F811
    job_env.run(_payload(job_env.contract, "100.00"))
    second = job_env.new_job()
    job_env.db.commit()

    done = job_env.run(_payload(job_env.contract, "250.50"), job=second, replace=True)

    assert done.status == "done", done.error_text
    assert _amount(job_env) == Decimal("250.50")


def test_amendment_import_does_not_touch_the_amount(job_env):  # noqa: F811
    """Базовая смета с итогом 100, сумма в БД записана напрямую 50, ДС с итогом 300: сумма
    остаётся 50. Вызов `apply_estimate_amount` на ДС дал бы 100 — то есть именно этот вход
    отличает «вызвали для ДС» от «не вызывали»."""
    job_env.run(_payload(job_env.contract, "100.00"))
    _set_amount(job_env, "50.00")
    amendment_job = job_env.new_job(amendment_no=1)
    job_env.db.commit()

    done = job_env.run(_payload(job_env.contract, "300.00"), job=amendment_job)

    assert done.status == "done", done.error_text
    assert _amount(job_env) == Decimal("50.00")


def test_copy_of_the_award_kp_writes_the_amount_from_the_copy(copy_scene):  # noqa: F811
    """Задание копии КП (`source_award_id`) — тот же конвейер: сумма берётся из итога копии
    (КП победителя Б — 2000.00), а не из введённой при заведении договора 1234.50."""
    contract, job = _create(copy_scene)
    assert contract["total_amount"] == Decimal("1234.50")

    done = _run_with(copy_scene, job.id, [])

    assert done.status == "done", done.error_text
    with copy_scene.sf() as db:
        stored = db.execute(
            sa.select(Contract.total_amount).where(Contract.id == contract["id"])
        ).scalar_one()
    assert stored == Decimal("2000.00")


def test_amount_is_written_before_finalize_and_rolled_back_with_a_failed_import(
    job_env, monkeypatch  # noqa: F811
):
    """Сбой на финале: в момент `finalize_done` сумма уже записана (вызов строго ПЕРЕД ним), а
    после отката задания она прежняя."""
    _set_amount(job_env, "50.00")
    seen: dict[str, Decimal] = {}

    def failing_finalize(db, job_id, **_kwargs):
        seen["at_finalize"] = db.execute(
            sa.select(Contract.total_amount).where(Contract.id == job_env.contract.id)
        ).scalar_one()
        raise RuntimeError("сбой на финале")

    monkeypatch.setattr("services.import_pipeline.finalize_done", failing_finalize)

    job = job_env.run(_payload(job_env.contract, "100.00"))

    assert job.status == "error"
    assert seen["at_finalize"] == Decimal("100.00")
    assert _amount(job_env) == Decimal("50.00")


def test_replacing_with_a_file_without_total_keeps_the_amount(job_env):  # noqa: F811
    job_env.run(_payload(job_env.contract, "100.00"))
    second = job_env.new_job()
    job_env.db.commit()

    done = job_env.run(_payload(job_env.contract, None), job=second, replace=True)

    assert done.status == "done", done.error_text
    assert _amount(job_env) == Decimal("100.00")
    assert _state(job_env) == "no_total"


def test_import_with_negative_total_keeps_the_amount_and_allows_manual_edit(
    job_env, committing_client  # noqa: F811
):
    _set_amount(job_env, "70.00")

    done = job_env.run(_payload(job_env.contract, "-5.00"))

    assert done.status == "done", done.error_text
    assert len(job_env.estimates()) == 1
    assert _amount(job_env) == Decimal("70.00")
    assert _state(job_env) == "negative_total"
    response = committing_client.patch(
        f"/api/v1/contracts/{job_env.contract.id}", json={"total_amount": "90.00"}
    )
    assert response.status_code == 200, response.text
    assert _amount(job_env) == Decimal("90.00")


# ---------------------------------------------------------------------------
#  Правка ставок НДС
# ---------------------------------------------------------------------------

def _scene(db_session, factories, *, total="1200.00", amount="1200.00", vat="20", **extra):
    contract = factories.ContractFactory.create(total_amount=None if amount is None else Decimal(amount))
    estimate = estimate_with_totals(
        db_session, factories, contract,
        totals=[None if total is None else Decimal(total)], vat_rates=[Decimal(vat)], **extra,
    )
    db_session.commit()
    return SimpleNamespace(contract_id=contract.id, estimate_id=estimate.id)


def _stored_amount(db_session, contract_id) -> Decimal | None:
    db_session.expire_all()
    return db_session.execute(
        sa.select(Contract.total_amount).where(Contract.id == contract_id)
    ).scalar_one()


def test_vat_target_recomputes_the_contract_amount(admin_client, factories, db_session):
    scene = _scene(db_session, factories)

    response = admin_client.patch(f"/api/v1/estimates/{scene.estimate_id}/vat", json={"target": "22"})

    assert response.status_code == 200, response.text
    assert _stored_amount(db_session, scene.contract_id) == Decimal("1220.00")


def test_clearing_the_target_returns_the_file_total(admin_client, factories, db_session):
    scene = _scene(db_session, factories, amount="1220.00", target=Decimal("22"))

    response = admin_client.patch(f"/api/v1/estimates/{scene.estimate_id}/vat", json={"target": None})

    assert response.status_code == 200, response.text
    assert _stored_amount(db_session, scene.contract_id) == Decimal("1200.00")


def test_offer_estimate_leaves_contract_amounts_alone(admin_client, factories, db_session):
    scene = _scene(db_session, factories, amount="700.00")
    offer_estimate = factories.EstimateFactory.create(
        contract=None, offer_id=factories.OfferFactory.create().id
    )
    factories.ProposalFactory.create(
        lot=factories.LotFactory.create(estimate=offer_estimate), vat_rate=Decimal("20")
    )
    db_session.commit()

    response = admin_client.patch(f"/api/v1/estimates/{offer_estimate.id}/vat", json={"target": "22"})

    assert response.status_code == 200, response.text
    assert _stored_amount(db_session, scene.contract_id) == Decimal("700.00")


def test_amendment_estimate_leaves_the_contract_amount_alone(admin_client, factories, db_session):
    contract = factories.ContractFactory.create(total_amount=Decimal("500.00"))
    amendment = estimate_with_totals(
        db_session, factories, contract, totals=[Decimal("1200.00")], vat_rates=[Decimal("20")],
        amendment_no=1,
    )
    db_session.commit()

    response = admin_client.patch(f"/api/v1/estimates/{amendment.id}/vat", json={"target": "22"})

    assert response.status_code == 200, response.text
    assert _stored_amount(db_session, contract.id) == Decimal("500.00")


def test_vat_edit_on_a_negative_total_changes_rates_but_not_the_amount(admin_client, factories, db_session):
    scene = _scene(db_session, factories, total="-100.00", amount="500.00")

    response = admin_client.patch(f"/api/v1/estimates/{scene.estimate_id}/vat", json={"target": "22"})

    assert response.status_code == 200, response.text
    assert response.json()["vat_rate_target"] == "22"
    assert _stored_amount(db_session, scene.contract_id) == Decimal("500.00")
    card = admin_client.get(f"/api/v1/contracts/{scene.contract_id}").json()
    assert card["total_amount_source"]["state"] == "negative_total"
    manual = admin_client.patch(f"/api/v1/contracts/{scene.contract_id}", json={"total_amount": "70.00"})
    assert manual.status_code == 200, manual.text
    assert _stored_amount(db_session, scene.contract_id) == Decimal("70.00")


def _lock_failure(sqlstate: str) -> OperationalError:
    class _Orig(Exception):
        pass

    orig = _Orig("lock")
    orig.sqlstate = sqlstate
    return OperationalError("SELECT 1", {}, orig)


def test_busy_contract_answers_409_and_changes_nothing(admin_client, factories, db_session, monkeypatch):
    scene = _scene(db_session, factories)

    def busy(db, contract_id, *, nowait=False):
        assert nowait is True
        raise _lock_failure("55P03")

    monkeypatch.setattr("services.estimate_vat.apply_estimate_amount", busy)

    response = admin_client.patch(f"/api/v1/estimates/{scene.estimate_id}/vat", json={"target": "22"})

    assert response.status_code == 409
    assert response.json()["detail"] == _BUSY_TEXT
    db_session.expire_all()
    assert db_session.get(Estimate, scene.estimate_id).vat_rate_target is None
    assert _stored_amount(db_session, scene.contract_id) == Decimal("1200.00")


def test_other_operational_errors_are_not_swallowed(admin_client, factories, db_session, monkeypatch):
    scene = _scene(db_session, factories)

    def broken(db, contract_id, *, nowait=False):
        raise _lock_failure("40001")

    monkeypatch.setattr("services.estimate_vat.apply_estimate_amount", broken)

    with pytest.raises(OperationalError):
        admin_client.patch(f"/api/v1/estimates/{scene.estimate_id}/vat", json={"target": "22"})


# ---------------------------------------------------------------------------
#  Ручная правка договора
# ---------------------------------------------------------------------------

def _row(db_session, contract_id) -> dict:
    db_session.expire_all()
    return db_session.execute(
        sa.text("SELECT to_jsonb(c) FROM contracts c WHERE c.id = :id"), {"id": contract_id}
    ).scalar_one()


def _refusal(response) -> None:
    assert response.status_code == 409, response.text
    detail = response.json()["detail"]
    assert detail["code"] == _REFUSAL_CODE
    assert detail["message"] == _REFUSAL_TEXT


@pytest.mark.parametrize(
    "payload",
    [{"total_amount": "999.00"}, {"total_amount": "1200.00"}, {"total_amount": None}],
    ids=["other", "same", "null"],
)
def test_manual_amount_is_refused_while_the_estimate_drives_it(client, factories, db_session, payload):
    scene = _scene(db_session, factories)
    before = _row(db_session, scene.contract_id)

    response = client.patch(f"/api/v1/contracts/{scene.contract_id}", json=payload)

    _refusal(response)
    assert _row(db_session, scene.contract_id) == before


def test_amount_with_other_fields_is_refused_whole(client, factories, db_session):
    """Отказ — на всю правку: соседние поля не применяются; в том числе вид работ, при котором
    договор берётся строгим замком."""
    scene = _scene(db_session, factories)
    before = _row(db_session, scene.contract_id)
    other_work_type = factories.WorkTypeFactory.create()
    db_session.commit()

    response = client.patch(
        f"/api/v1/contracts/{scene.contract_id}",
        json={"total_amount": "999.00", "signer": "Сидоров С.С.", "work_type_id": other_work_type.id},
    )

    _refusal(response)
    assert _row(db_session, scene.contract_id) == before


def test_amount_check_comes_before_the_other_fields(client, factories, db_session):
    """Проверка суммы — ДО прочих полей (спека §3.4): при несуществующем виде работ отказ —
    409 суммы, а не 404 вида. Откат правки сравнение строк этого не различает."""
    scene = _scene(db_session, factories)
    before = _row(db_session, scene.contract_id)
    missing_work_type_id = db_session.execute(
        sa.text("SELECT COALESCE(MAX(id), 0) + 1000 FROM work_types")
    ).scalar_one()

    response = client.patch(
        f"/api/v1/contracts/{scene.contract_id}",
        json={"total_amount": "999.00", "work_type_id": missing_work_type_id},
    )

    _refusal(response)
    assert _row(db_session, scene.contract_id) == before


def test_manual_amount_is_allowed_without_an_estimate(client, factories, db_session):
    contract = factories.ContractFactory.create(total_amount=Decimal("10.00"))
    db_session.commit()

    response = client.patch(f"/api/v1/contracts/{contract.id}", json={"total_amount": "20.00"})

    assert response.status_code == 200, response.text
    assert _stored_amount(db_session, contract.id) == Decimal("20.00")


def test_manual_amount_is_allowed_when_the_estimate_has_no_total(client, factories, db_session):
    scene = _scene(db_session, factories, total=None, amount="10.00")

    response = client.patch(f"/api/v1/contracts/{scene.contract_id}", json={"total_amount": "20.00"})

    assert response.status_code == 200, response.text
    assert _stored_amount(db_session, scene.contract_id) == Decimal("20.00")


def test_editing_another_field_is_not_blocked_by_the_estimate(client, factories, db_session):
    scene = _scene(db_session, factories)

    response = client.patch(f"/api/v1/contracts/{scene.contract_id}", json={"signer": "Сидоров С.С."})

    assert response.status_code == 200, response.text
    assert response.json()["signer"] == "Сидоров С.С."
    assert _stored_amount(db_session, scene.contract_id) == Decimal("1200.00")


def test_edit_without_total_amount_takes_no_amount_lock(db_session, factories, monkeypatch):
    """Без `total_amount` ни замка суммы, ни проверки: `lock_contract_for_amount` не зовётся."""
    from crud import contracts as crud_contracts

    contract = factories.ContractFactory.create()
    db_session.commit()
    calls: list[int] = []
    real = contract_amount.lock_contract_for_amount

    def spy(db, contract_id, **kwargs):
        calls.append(contract_id)
        return real(db, contract_id, **kwargs)

    monkeypatch.setattr(crud_contracts, "lock_contract_for_amount", spy)

    crud_contracts.update_contract(db_session, contract.id, signer="Сидоров С.С.")
    assert calls == []
    crud_contracts.update_contract(db_session, contract.id, total_amount=Decimal("5.00"))
    assert calls == [contract.id]
