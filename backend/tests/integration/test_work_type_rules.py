"""Вид работ у тендеров и договоров (спека «Объект первым» §3.2–§3.3, критерии 3–7).

Правила, которых нет в схеме: вид обязателен при создании, смена вида тендера
ставит его договорам, привязка и «Завести договор» выравнивают виды, привязанный
договор вид не меняет. Гонки правки и привязки — в `test_work_type_race.py`.

Правила на сессиях с настоящими commit-ами (сцена тендера из КП — та же, что у
`test_tender_award_from_kp.py`); контракт API — на транзакционном `client`.
Отказ проверяется кодом, статусом и неизменённой базой, а не подстрокой текста;
тексты — независимые литералы спеки.
"""
from __future__ import annotations

import datetime as dt

import pytest
import sqlalchemy as sa

from crud import contracts as crud_contracts
from crud import tender_awards as crud_awards
from crud import tenders as crud_tenders
from crud.common import DomainError
from models import Contract, Contractor, ObjectModel, Offer, Tender, TenderAward
from services.category_resolution import CategoryResolver
from services.round_import import import_round
from services.unit_resolution import UnitResolver

# Сцена и помощники — те же, что у соседнего файла: тендер с этапом, тремя участниками и файлом этапа.
from tests.integration.test_tender_award_from_kp import _award, _create, scene  # noqa: F401
from tests.payloads import position, proposal, round_payload

pytestmark = pytest.mark.integration

INN_A = "7700000001"

NULL_TEXT = "Поле work_type_id не может быть null."


def _mismatch_text(contract_title: str, tender_title: str) -> str:
    return (
        f"Вид работ договора («{contract_title}») не совпадает с видом работ тендера («{tender_title}»)."
    )


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _work_type(s, title: str) -> int:
    wt = s.f.WorkTypeFactory.create(title=title)
    s.db.commit()
    return wt.id


def _set_tender_work_type(s, work_type_id: int | None) -> None:
    with s.sf() as db:
        db.execute(sa.update(Tender).where(Tender.id == s.tender_id).values(work_type_id=work_type_id))
        db.commit()


def _contract(s, *, work_type_id: int | None = None, contractor_id: int | None = None,
              object_id: int | None = None) -> int:
    contract = s.f.ContractFactory.create(
        object=s.db.get(ObjectModel, object_id if object_id is not None else s.object_id),
        contractor=s.db.get(Contractor, contractor_id if contractor_id is not None else s.contractor_b),
        work_type_id=work_type_id,
    )
    s.db.commit()
    return contract.id


def _active_award(s, offer_id: int) -> int:
    """Действующая отметка тендера: есть — её id, нет — ставится на КП `offer_id`."""
    with s.sf() as db:
        existing = db.execute(
            sa.select(TenderAward.id).where(TenderAward.tender_id == s.tender_id, TenderAward.not_concluded_on.is_(None))
        ).scalar()
        if existing is not None:
            return existing
        crud_awards.award_winner(db, s.tender_id, offer_id=offer_id, user_id=s.user_id)
    with s.sf() as db:
        return db.execute(
            sa.select(TenderAward.id).where(TenderAward.tender_id == s.tender_id, TenderAward.not_concluded_on.is_(None))
        ).scalar_one()


def _tender_wt(s, tender_id: int | None = None) -> int | None:
    with s.sf() as db:
        return db.execute(
            sa.select(Tender.work_type_id).where(Tender.id == (tender_id or s.tender_id))
        ).scalar_one()


def _contract_wt(s, contract_id: int) -> int | None:
    with s.sf() as db:
        return db.execute(sa.select(Contract.work_type_id).where(Contract.id == contract_id)).scalar_one()


def _link(s, contract_id: int, award_id: int | None = None):
    award = award_id if award_id is not None else _award(s)
    with s.sf() as db:
        return crud_awards.link_contract(db, s.tender_id, award, contract_id=contract_id)


def _other_tender_contract(s, work_type_id: int) -> tuple[int, int]:
    """Второй тендер того же объекта с видом работ, участником А и действующей
    отметкой, к которой привязан договор того же вида: (id тендера, id договора)."""
    tender = s.f.TenderFactory.create(object=s.db.get(ObjectModel, s.object_id), work_type_id=work_type_id)
    rnd = s.f.TenderRoundFactory.create(tender=tender, stage_no=1)
    s.db.flush()
    import_round(
        s.db, tender_round=rnd,
        data=round_payload([proposal(
            [position(job_title="Работа", unit="м2", unit_cost_total="10", total_cost_total="10")],
            title="ООО А", inn=INN_A,
        )]),
        parser_version="4.0.0", import_job_id=None, replace=False, unit_resolver=UnitResolver(s.db),
        category_resolver=CategoryResolver.from_db(s.db),
    )
    s.db.commit()
    offer_id = s.db.execute(sa.select(Offer.id).where(Offer.round_id == rnd.id)).scalar_one()
    with s.sf() as db:
        crud_awards.award_winner(db, tender.id, offer_id=offer_id, user_id=s.user_id)
        award_id = db.execute(sa.select(TenderAward.id).where(TenderAward.tender_id == tender.id)).scalar_one()
    contract_id = _contract(s, work_type_id=work_type_id, contractor_id=s.contractor_a)
    with s.sf() as db:
        crud_awards.link_contract(db, tender.id, award_id, contract_id=contract_id)
    return tender.id, contract_id


def _refusal_of(fn) -> DomainError:
    with pytest.raises(DomainError) as info:
        fn()
    return info.value


def _snapshot(s) -> list[tuple]:
    """Вид и привязка всех договоров и тендеров — для проверки «ни одна строка не изменена»."""
    with s.sf() as db:
        contracts = db.execute(
            sa.select(Contract.id, Contract.work_type_id, Contract.tender_award_id).order_by(Contract.id)
        ).all()
        tenders = db.execute(sa.select(Tender.id, Tender.work_type_id).order_by(Tender.id)).all()
    return [tuple(r) for r in contracts] + [tuple(r) for r in tenders]


def _update_tender(s, **fields):
    with s.sf() as db:
        return crud_tenders.update_tender(db, s.tender_id, **fields)


def _update_contract(s, contract_id: int, **fields):
    with s.sf() as db:
        return crud_contracts.update_contract(db, contract_id, **fields)


# ---------------------------------------------------------------------------
#  Критерий 3: вид обязателен при создании, null в правке запрещён
# ---------------------------------------------------------------------------

def _tender_body(factories, **extra) -> dict:
    obj = factories.ObjectFactory.create()
    rate_class = factories.RateClassFactory.create()
    return {"object_id": obj.id, "title": "Генподряд", "tender_number": "Т-ВР-1", "rate_class_id": rate_class.id,
            **extra}


def _contract_body(factories, **extra) -> dict:
    obj = factories.ObjectFactory.create(rate_class=factories.RateClassFactory.create())
    contractor = factories.ContractorFactory.create()
    return {"object_id": obj.id, "contractor_id": contractor.id, "contract_number": "ГП-ВР-1",
            "signed_date": "2026-03-01", **extra}


def test_post_tender_without_work_type_is_422(client, factories):
    response = client.post("/api/v1/tenders", json=_tender_body(factories))
    assert response.status_code == 422


def test_post_contract_without_work_type_is_422(client, factories):
    response = client.post("/api/v1/contracts", json=_contract_body(factories))
    assert response.status_code == 422


def test_post_with_work_type_creates_and_returns_the_reference(client, factories):
    wt = factories.WorkTypeFactory.create(title="Монолит")
    tender = client.post("/api/v1/tenders", json=_tender_body(factories, work_type_id=wt.id))
    contract = client.post("/api/v1/contracts", json=_contract_body(factories, work_type_id=wt.id))
    assert tender.status_code == 201, tender.text
    assert contract.status_code == 201, contract.text
    assert tender.json()["work_type"] == {"id": wt.id, "title": "Монолит"}
    assert contract.json()["work_type"] == {"id": wt.id, "title": "Монолит"}


def test_patch_with_null_work_type_is_422_with_the_text(client, factories, db_session):
    wt = factories.WorkTypeFactory.create()
    tender = factories.TenderFactory.create(work_type_id=wt.id)
    contract = factories.ContractFactory.create(work_type_id=wt.id)
    db_session.flush()
    for path in (f"/api/v1/tenders/{tender.id}", f"/api/v1/contracts/{contract.id}"):
        response = client.patch(path, json={"work_type_id": None})
        assert response.status_code == 422, path
        assert response.json()["detail"] == NULL_TEXT


@pytest.mark.parametrize("kind", ["post_tender", "post_contract", "patch_tender", "patch_contract"])
def test_unknown_work_type_is_404_on_create_and_patch(client, factories, db_session, kind):
    # Каждый вариант — отдельный тест: отказ правки откатывает сессию теста вместе с заведёнными фабрикой строками.
    wt = factories.WorkTypeFactory.create()
    tender = factories.TenderFactory.create(work_type_id=wt.id)
    contract = factories.ContractFactory.create(work_type_id=wt.id)
    body_tender = _tender_body(factories, work_type_id=999999)
    body_contract = _contract_body(factories, work_type_id=999999)
    db_session.flush()
    response = {
        "post_tender": lambda: client.post("/api/v1/tenders", json=body_tender),
        "post_contract": lambda: client.post("/api/v1/contracts", json=body_contract),
        "patch_tender": lambda: client.patch(f"/api/v1/tenders/{tender.id}", json={"work_type_id": 999999}),
        "patch_contract": lambda: client.patch(f"/api/v1/contracts/{contract.id}", json={"work_type_id": 999999}),
    }[kind]()
    assert response.status_code == 404
    assert response.json()["detail"] == "Вид работ 999999 не найден."


def test_patch_subject_of_a_tender_without_work_type_keeps_it_null(client, factories):
    """Review Focus 1: у старого тендера вида нет, правка предмета проходит и вид не трогает."""
    tender = factories.TenderFactory.create()
    response = client.patch(f"/api/v1/tenders/{tender.id}", json={"title": "Новый предмет"})
    assert response.status_code == 200, response.text
    assert response.json()["title"] == "Новый предмет"
    assert response.json()["work_type"] is None
    assert client.get(f"/api/v1/tenders/{tender.id}").json()["work_type"] is None


def test_lists_and_cards_carry_the_work_type(client, factories):
    wt = factories.WorkTypeFactory.create(title="Кровля")
    tender = factories.TenderFactory.create(work_type_id=wt.id)
    bare_tender = factories.TenderFactory.create()
    contract = factories.ContractFactory.create(work_type_id=wt.id)
    bare_contract = factories.ContractFactory.create()
    ref = {"id": wt.id, "title": "Кровля"}

    tenders = {t["id"]: t for t in client.get("/api/v1/tenders").json()["items"]}
    assert tenders[tender.id]["work_type"] == ref
    assert tenders[bare_tender.id]["work_type"] is None
    assert client.get(f"/api/v1/tenders/{tender.id}").json()["work_type"] == ref

    contracts = {c["id"]: c for c in client.get("/api/v1/contracts").json()["items"]}
    assert contracts[contract.id]["work_type"] == ref
    assert contracts[bare_contract.id]["work_type"] is None
    assert client.get(f"/api/v1/contracts/{contract.id}").json()["work_type"] == ref
    assert client.get(f"/api/v1/contracts/{bare_contract.id}").json()["work_type"] is None


# ---------------------------------------------------------------------------
#  Критерий 4: смена вида тендера доезжает до его договоров
# ---------------------------------------------------------------------------

def test_tender_work_type_change_reaches_contracts_of_its_awards_only(scene):  # noqa: F811
    old, new = _work_type(scene, "Старый вид"), _work_type(scene, "Новый вид")
    _set_tender_work_type(scene, old)

    # Закрытая отметка на КП участника А и действующая на КП участника Б — по договору на каждой.
    with scene.sf() as db:
        crud_awards.award_winner(db, scene.tender_id, offer_id=scene.offer_a, user_id=scene.user_id)
        closed_id = db.execute(sa.select(TenderAward.id)).scalar_one()
        crud_awards.mark_not_concluded(
            db, scene.tender_id, closed_id, not_concluded_on=dt.date(2026, 10, 2), note=None, user_id=scene.user_id,
        )
    active_id = _active_award(scene, scene.offer_b)
    active_contract = _contract(scene, work_type_id=old)
    closed_contract = _contract(scene, work_type_id=old, contractor_id=scene.contractor_a)
    _link(scene, active_contract, active_id)
    with scene.sf() as db:
        db.execute(sa.update(Contract).where(Contract.id == closed_contract).values(tender_award_id=closed_id))
        db.commit()
    # Договор другого тендера того же объекта (привязан к его отметке) и непривязанный договор.
    other_tender_id, other_contract = _other_tender_contract(scene, old)
    loose = _contract(scene, work_type_id=old, contractor_id=scene.contractor_c)

    card = _update_tender(scene, work_type_id=new)

    assert card["work_type"]["id"] == new
    assert _tender_wt(scene) == new
    assert _contract_wt(scene, active_contract) == new
    assert _contract_wt(scene, closed_contract) == new
    assert _contract_wt(scene, other_contract) == old
    assert _contract_wt(scene, loose) == old
    assert _tender_wt(scene, other_tender_id) == old


# ---------------------------------------------------------------------------
#  Критерий 5: «Завести договор»
# ---------------------------------------------------------------------------

def test_from_award_without_field_takes_the_work_type_of_the_tender(scene):  # noqa: F811
    wt = _work_type(scene, "Фасады")
    _set_tender_work_type(scene, wt)
    card, _job = _create(scene, work_type_id=None)
    assert card["work_type"] == {"id": wt, "title": "Фасады"}
    assert _contract_wt(scene, card["id"]) == wt
    assert _tender_wt(scene) == wt


def test_from_award_with_equal_field_gives_the_same_work_type(scene):  # noqa: F811
    wt = _work_type(scene, "Фасады")
    _set_tender_work_type(scene, wt)
    card, _job = _create(scene, work_type_id=wt)
    assert _contract_wt(scene, card["id"]) == wt
    assert _tender_wt(scene) == wt


def test_from_award_with_another_work_type_is_refused_and_creates_nothing(scene):  # noqa: F811
    wt, other = _work_type(scene, "Фасады"), _work_type(scene, "Кровля")
    _set_tender_work_type(scene, wt)
    award = _award(scene)
    before = _snapshot(scene)
    err = _refusal_of(lambda: _create(scene, award, work_type_id=other))
    assert (err.status_code, err.code) == (409, "work_type_mismatch")
    assert err.detail == _mismatch_text("Кровля", "Фасады")
    assert _snapshot(scene) == before


def test_from_award_on_a_tender_without_work_type_requires_the_field(scene):  # noqa: F811
    award = _award(scene)
    before = _snapshot(scene)
    err = _refusal_of(lambda: _create(scene, award, work_type_id=None))
    assert (err.status_code, err.code) == (422, "work_type_required")
    assert err.detail == f"У тендера № {scene.tender_number} не указан вид работ — выберите его."
    assert _snapshot(scene) == before


def test_from_award_with_the_field_sets_it_on_the_contract_and_the_tender(scene):  # noqa: F811
    wt = _work_type(scene, "Отделка")
    card, _job = _create(scene, work_type_id=wt)
    assert card["work_type"] == {"id": wt, "title": "Отделка"}
    assert _contract_wt(scene, card["id"]) == wt
    assert _tender_wt(scene) == wt


def test_from_award_with_the_field_carries_it_to_contracts_of_closed_awards(scene):  # noqa: F811
    """Вид, выбранный в «Завести договор» у тендера без вида, — смена вида тендера (§3.2): его
    получает и договор закрытой отметки того же тендера, а не только тендер и новый договор."""
    wt = _work_type(scene, "Отделка")
    with scene.sf() as db:
        crud_awards.award_winner(db, scene.tender_id, offer_id=scene.offer_a, user_id=scene.user_id)
        closed_id = db.execute(sa.select(TenderAward.id)).scalar_one()
        crud_awards.mark_not_concluded(
            db, scene.tender_id, closed_id, not_concluded_on=dt.date(2026, 10, 2), note=None, user_id=scene.user_id,
        )
    closed_contract = _contract(scene, contractor_id=scene.contractor_a)
    with scene.sf() as db:
        db.execute(sa.update(Contract).where(Contract.id == closed_contract).values(tender_award_id=closed_id))
        db.commit()
    card, _job = _create(scene, _active_award(scene, scene.offer_b), work_type_id=wt)
    assert _contract_wt(scene, card["id"]) == wt
    assert _tender_wt(scene) == wt
    assert _contract_wt(scene, closed_contract) == wt


# ---------------------------------------------------------------------------
#  Критерий 6: привязка
# ---------------------------------------------------------------------------

def test_link_with_different_work_types_is_refused_and_changes_nothing(scene):  # noqa: F811
    wt, other = _work_type(scene, "Фасады"), _work_type(scene, "Кровля")
    _set_tender_work_type(scene, wt)
    contract_id = _contract(scene, work_type_id=other)
    award = _award(scene)
    before = _snapshot(scene)
    err = _refusal_of(lambda: _link(scene, contract_id, award))
    assert (err.status_code, err.code) == (409, "work_type_mismatch")
    assert err.detail == _mismatch_text("Кровля", "Фасады")
    assert _snapshot(scene) == before


def test_link_gives_the_tender_work_type_to_a_contract_without_one(scene):  # noqa: F811
    wt = _work_type(scene, "Фасады")
    _set_tender_work_type(scene, wt)
    contract_id = _contract(scene)
    _link(scene, contract_id)
    assert _contract_wt(scene, contract_id) == wt
    assert _tender_wt(scene) == wt


def test_link_gives_the_contract_work_type_to_a_tender_without_one_and_its_linked_contracts(scene):  # noqa: F811
    wt = _work_type(scene, "Кровля")
    # Договор по закрытой отметке того же тендера: у тендера вида нет, у него тоже.
    with scene.sf() as db:
        crud_awards.award_winner(db, scene.tender_id, offer_id=scene.offer_a, user_id=scene.user_id)
        closed_id = db.execute(sa.select(TenderAward.id)).scalar_one()
        crud_awards.mark_not_concluded(
            db, scene.tender_id, closed_id, not_concluded_on=dt.date(2026, 10, 2), note=None, user_id=scene.user_id,
        )
    closed_contract = _contract(scene, contractor_id=scene.contractor_a)
    with scene.sf() as db:
        db.execute(sa.update(Contract).where(Contract.id == closed_contract).values(tender_award_id=closed_id))
        db.commit()
    contract_id = _contract(scene, work_type_id=wt)
    _link(scene, contract_id, _active_award(scene, scene.offer_b))
    assert _tender_wt(scene) == wt
    assert _contract_wt(scene, contract_id) == wt
    assert _contract_wt(scene, closed_contract) == wt


def test_link_passes_when_both_work_types_are_empty(scene):  # noqa: F811
    contract_id = _contract(scene)
    card = _link(scene, contract_id)
    assert card["award"]["contract"]["id"] == contract_id
    assert _tender_wt(scene) is None
    assert _contract_wt(scene, contract_id) is None


# ---------------------------------------------------------------------------
#  Критерий 7: привязанный договор вид не меняет
# ---------------------------------------------------------------------------

def test_linked_contract_work_type_change_is_refused_with_the_tender_number(scene):  # noqa: F811
    wt, other = _work_type(scene, "Фасады"), _work_type(scene, "Кровля")
    _set_tender_work_type(scene, wt)
    contract_id = _contract(scene)
    _link(scene, contract_id)
    before = _snapshot(scene)
    err = _refusal_of(lambda: _update_contract(scene, contract_id, work_type_id=other))
    assert (err.status_code, err.code) == (409, "contract_work_type_locked")
    assert err.detail == f"Вид работ договора по тендеру № {scene.tender_number} меняется в тендере."
    assert _snapshot(scene) == before


def test_linked_contract_unknown_work_type_is_404_not_locked(scene):  # noqa: F811
    wt = _work_type(scene, "Фасады")
    _set_tender_work_type(scene, wt)
    contract_id = _contract(scene)
    _link(scene, contract_id)
    before = _snapshot(scene)
    missing = 999_999
    err = _refusal_of(lambda: _update_contract(scene, contract_id, work_type_id=missing))
    assert err.status_code == 404
    assert err.detail == f"Вид работ {missing} не найден."
    assert _contract_wt(scene, contract_id) == wt
    assert _snapshot(scene) == before


def test_linked_contract_with_the_same_work_type_passes(scene):  # noqa: F811
    wt = _work_type(scene, "Фасады")
    _set_tender_work_type(scene, wt)
    contract_id = _contract(scene)
    _link(scene, contract_id)
    card = _update_contract(scene, contract_id, work_type_id=wt, title="Новое название")
    assert card["work_type"]["id"] == wt
    assert card["title"] == "Новое название"


def test_unlinked_contract_changes_work_type_freely(scene):  # noqa: F811
    wt, other = _work_type(scene, "Фасады"), _work_type(scene, "Кровля")
    contract_id = _contract(scene, work_type_id=wt)
    card = _update_contract(scene, contract_id, work_type_id=other)
    assert card["work_type"] == {"id": other, "title": "Кровля"}


def test_unlink_does_not_touch_the_work_type(scene):  # noqa: F811
    wt = _work_type(scene, "Фасады")
    _set_tender_work_type(scene, wt)
    contract_id = _contract(scene)
    _link(scene, contract_id)
    with scene.sf() as db:
        crud_contracts.unlink_tender_award(db, contract_id)
    assert _contract_wt(scene, contract_id) == wt
    assert _tender_wt(scene) == wt
