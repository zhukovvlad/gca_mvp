"""Команды под инвариантом класса (спека «Класс — свойство объекта» §3.1–§3.5, §3.7;
критерии 4–8, 12, 13).

Тесты идут на сессиях с настоящими commit-ами: отказ откатывает транзакцию, и корпус на
общей транзакции пропал бы вместе с ней. Состояние «после отказа» читается свежей сессией,
а после КАЖДОЙ команды проверяется инвариант критерия 4: договоров и тендеров на объектах без
класса нет. Данные вымышленные.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest
import sqlalchemy as sa

from models import Contract, ObjectModel, RateClass, Tender
from tests.integration.test_tender_award_from_kp import (  # noqa: F401
    _award as _award_of_scene,
)
from tests.integration.test_tender_award_from_kp import (  # noqa: F401
    _create as _create_from_award,
)
from tests.integration.test_tender_award_from_kp import (  # noqa: F401
    scene as award_scene,
)
from tests.object_class_helpers import orphan_class_rows

pytestmark = pytest.mark.integration

# Независимые литералы: эталон не вычисляется кодом, который проверяется.
REQUIRED_TEXT = "У объекта «{}» не задан класс — задайте его."
TRANSFER_TEXT = "Договор нельзя перенести на объект «{}»: у него не задан класс."
CONFLICT_TEXT = "Класс объекта «{}» уже задан: «{}». Обновите форму."
IN_USE_TEXT = "У объекта есть тендеры ({}) и договоры ({}) — класс можно сменить, но не убрать."
CLASS_IN_USE_TEXT = "Класс задан у объектов ({}) и нормативов ({}) — удалить нельзя."
CLASS_MISSING_TEXT = "Класс объектов {} не найден."


@pytest.fixture
def w(committing_client, committing_db, committing_factories, committing_session_factory):
    """Клиент-администратор, фабрики и свежее чтение состояния."""
    f = committing_factories
    work_type = f.WorkTypeFactory.create()
    contractor = f.ContractorFactory.create()
    committing_db.commit()
    return SimpleNamespace(
        client=committing_client, f=f, db=committing_db, sf=committing_session_factory,
        work_type_id=work_type.id, contractor_id=contractor.id,
    )


def _commit(w):
    w.db.commit()


def _contract_body(w, obj_id: int, **extra) -> dict:
    return {
        "object_id": obj_id, "contractor_id": w.contractor_id, "contract_number": "ГП-КЛ-1",
        "signed_date": "2026-03-01", "work_type_id": w.work_type_id, **extra,
    }


def _tender_body(w, obj_id: int, **extra) -> dict:
    return {
        "object_id": obj_id, "title": "Генподряд", "tender_number": "Т-КЛ-1",
        "work_type_id": w.work_type_id, **extra,
    }


def _object_class(w, obj_id: int) -> int | None:
    with w.sf() as db:
        return db.execute(sa.select(ObjectModel.rate_class_id).where(ObjectModel.id == obj_id)).scalar_one()


def _counts(w) -> tuple[int, int]:
    with w.sf() as db:
        return (
            db.execute(sa.select(sa.func.count()).select_from(Contract)).scalar_one(),
            db.execute(sa.select(sa.func.count()).select_from(Tender)).scalar_one(),
        )


def _no_orphans(w) -> None:
    with w.sf() as db:
        assert orphan_class_rows(db) == []


def _classless_object(w):
    obj = w.f.ObjectFactory.create(rate_class=None)
    _commit(w)
    return obj


def _classed_object(w, title: str = "Класс П"):
    rc = w.f.RateClassFactory.create(title=title)
    obj = w.f.ObjectFactory.create(rate_class=rc)
    _commit(w)
    return obj, rc


def _detail(response) -> dict:
    return response.json()["detail"]


# ---------------------------------------------------------------------------
#  Создание договора (критерий 5)
# ---------------------------------------------------------------------------

def test_contract_for_a_classless_object_with_the_field_gives_the_object_its_class(w):
    obj = _classless_object(w)
    rc = w.f.RateClassFactory.create(title="Класс Н")
    _commit(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id, object_rate_class_id=rc.id))

    assert response.status_code == 201
    body = response.json()
    assert (body["rate_class_id"], body["rate_class_title"]) == (rc.id, "Класс Н")
    assert _object_class(w, obj.id) == rc.id
    _no_orphans(w)


def test_taken_contract_number_rolls_back_the_class_of_the_object_too(w):
    obj = _classless_object(w)
    rc = w.f.RateClassFactory.create()
    w.f.ContractFactory.create(contract_number="ГП-КЛ-1")
    _commit(w)
    before = _counts(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id, object_rate_class_id=rc.id))

    assert response.status_code == 409
    assert _object_class(w, obj.id) is None
    assert _counts(w) == before
    _no_orphans(w)


def test_contract_for_a_classless_object_without_the_field_is_refused(w):
    obj = _classless_object(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id))

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_required"
    assert _detail(response)["message"] == REQUIRED_TEXT.format(obj.title)
    assert _counts(w) == (0, 0)
    assert _object_class(w, obj.id) is None
    _no_orphans(w)


def test_contract_with_the_same_class_as_the_object_passes(w):
    obj, rc = _classed_object(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id, object_rate_class_id=rc.id))

    assert response.status_code == 201
    assert response.json()["rate_class_id"] == rc.id
    _no_orphans(w)


def test_contract_without_the_field_takes_the_class_of_the_object(w):
    obj, rc = _classed_object(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id))

    assert response.status_code == 201
    assert response.json()["rate_class_id"] == rc.id
    _no_orphans(w)


def test_contract_with_a_different_class_is_a_conflict_and_changes_nothing(w):
    obj, rc = _classed_object(w, title="Класс П")
    other = w.f.RateClassFactory.create(title="Класс Д")
    _commit(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id, object_rate_class_id=other.id))

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_conflict"
    assert _detail(response)["message"] == CONFLICT_TEXT.format(obj.title, "Класс П")
    assert _counts(w) == (0, 0)
    assert _object_class(w, obj.id) == rc.id
    _no_orphans(w)


def test_contract_with_an_unknown_class_is_404_and_the_object_stays_classless(w):
    obj = _classless_object(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id, object_rate_class_id=999_999))

    assert response.status_code == 404
    assert response.json()["detail"] == CLASS_MISSING_TEXT.format(999_999)
    assert _counts(w) == (0, 0)
    assert _object_class(w, obj.id) is None
    _no_orphans(w)


def test_post_contract_with_the_old_rate_class_id_field_is_422(w):
    obj, rc = _classed_object(w)

    response = w.client.post("/api/v1/contracts", json=_contract_body(w, obj.id, rate_class_id=rc.id))

    assert response.status_code == 422
    assert _counts(w) == (0, 0)


def test_patch_contract_with_rate_class_id_is_422_and_the_contract_is_unchanged(w):
    contract = w.f.ContractFactory.create()
    other = w.f.RateClassFactory.create()
    _commit(w)
    cls_before = _object_class(w, contract.object_id)

    response = w.client.patch(f"/api/v1/contracts/{contract.id}", json={"rate_class_id": other.id})

    assert response.status_code == 422
    assert _object_class(w, contract.object_id) == cls_before
    with w.sf() as db:
        assert db.get(Contract, contract.id).rate_class_id == cls_before   # колонку до 0034 тоже не трогаем
    _no_orphans(w)


# ---------------------------------------------------------------------------
#  Создание тендера (критерий 5)
# ---------------------------------------------------------------------------

def test_tender_for_a_classless_object_with_the_field_gives_the_object_its_class(w):
    obj = _classless_object(w)
    rc = w.f.RateClassFactory.create(title="Класс Н")
    _commit(w)

    response = w.client.post("/api/v1/tenders", json=_tender_body(w, obj.id, object_rate_class_id=rc.id))

    assert response.status_code == 201
    body = response.json()
    assert (body["rate_class_id"], body["rate_class_title"]) == (rc.id, "Класс Н")
    assert _object_class(w, obj.id) == rc.id
    _no_orphans(w)


def test_taken_tender_number_rolls_back_the_class_of_the_object_too(w):
    obj = _classless_object(w)
    rc = w.f.RateClassFactory.create()
    w.f.TenderFactory.create(tender_number="Т-КЛ-1")
    _commit(w)
    before = _counts(w)

    response = w.client.post("/api/v1/tenders", json=_tender_body(w, obj.id, object_rate_class_id=rc.id))

    assert response.status_code == 409
    assert _object_class(w, obj.id) is None
    assert _counts(w) == before
    _no_orphans(w)


def test_tender_for_a_classless_object_without_the_field_is_refused(w):
    obj = _classless_object(w)

    response = w.client.post("/api/v1/tenders", json=_tender_body(w, obj.id))

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_required"
    assert _detail(response)["message"] == REQUIRED_TEXT.format(obj.title)
    assert _counts(w) == (0, 0)
    _no_orphans(w)


def test_tender_with_the_same_class_as_the_object_passes(w):
    obj, rc = _classed_object(w)

    response = w.client.post("/api/v1/tenders", json=_tender_body(w, obj.id, object_rate_class_id=rc.id))

    assert response.status_code == 201
    assert response.json()["rate_class_id"] == rc.id
    _no_orphans(w)


def test_tender_with_a_different_class_is_a_conflict_and_changes_nothing(w):
    obj, rc = _classed_object(w, title="Класс П")
    other = w.f.RateClassFactory.create(title="Класс Д")
    _commit(w)

    response = w.client.post("/api/v1/tenders", json=_tender_body(w, obj.id, object_rate_class_id=other.id))

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_conflict"
    assert _detail(response)["message"] == CONFLICT_TEXT.format(obj.title, "Класс П")
    assert _counts(w) == (0, 0)
    assert _object_class(w, obj.id) == rc.id
    _no_orphans(w)


def test_post_tender_with_the_old_rate_class_id_field_is_422(w):
    obj, rc = _classed_object(w)

    response = w.client.post("/api/v1/tenders", json=_tender_body(w, obj.id, rate_class_id=rc.id))

    assert response.status_code == 422
    assert _counts(w) == (0, 0)


def test_patch_tender_with_rate_class_id_is_422_and_the_tender_is_unchanged(w):
    tender = w.f.TenderFactory.create()
    other = w.f.RateClassFactory.create()
    _commit(w)
    cls_before = _object_class(w, tender.object_id)

    response = w.client.patch(f"/api/v1/tenders/{tender.id}", json={"rate_class_id": other.id})

    assert response.status_code == 422
    assert _object_class(w, tender.object_id) == cls_before
    with w.sf() as db:
        assert db.get(Tender, tender.id).rate_class_id == cls_before
    _no_orphans(w)


# ---------------------------------------------------------------------------
#  Перенос договора (критерий 7)
# ---------------------------------------------------------------------------

def test_moving_a_contract_to_a_classless_object_is_refused_and_keeps_the_old_object(w):
    contract = w.f.ContractFactory.create()
    target = _classless_object(w)
    old_object = contract.object_id

    response = w.client.patch(f"/api/v1/contracts/{contract.id}", json={"object_id": target.id})

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_required"
    assert _detail(response)["message"] == TRANSFER_TEXT.format(target.title)
    with w.sf() as db:
        assert db.get(Contract, contract.id).object_id == old_object
    assert _object_class(w, target.id) is None
    _no_orphans(w)


def test_moving_a_contract_to_an_object_with_a_class_passes(w):
    contract = w.f.ContractFactory.create()
    target, rc = _classed_object(w)

    response = w.client.patch(f"/api/v1/contracts/{contract.id}", json={"object_id": target.id})

    assert response.status_code == 200
    assert (response.json()["object_id"], response.json()["rate_class_id"]) == (target.id, rc.id)
    _no_orphans(w)


# ---------------------------------------------------------------------------
#  Правка и создание объекта (критерий 8, §3.5)
# ---------------------------------------------------------------------------

def test_clearing_the_class_of_an_object_with_a_tender_only_is_refused(w):
    tender = w.f.TenderFactory.create()
    _commit(w)
    cls = _object_class(w, tender.object_id)

    response = w.client.patch(f"/api/v1/objects/{tender.object_id}", json={"rate_class_id": None})

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_in_use"
    assert _detail(response)["message"] == IN_USE_TEXT.format(1, 0)
    assert _object_class(w, tender.object_id) == cls
    _no_orphans(w)


def test_clearing_the_class_of_an_object_with_a_contract_is_refused(w):
    contract = w.f.ContractFactory.create()
    _commit(w)
    cls = _object_class(w, contract.object_id)

    response = w.client.patch(f"/api/v1/objects/{contract.object_id}", json={"rate_class_id": None})

    assert response.status_code == 409
    assert _detail(response)["code"] == "object_class_in_use"
    assert _detail(response)["message"] == IN_USE_TEXT.format(0, 1)
    assert _object_class(w, contract.object_id) == cls
    _no_orphans(w)


def test_clearing_the_class_of_an_object_without_tenders_and_contracts_passes(w):
    obj, _ = _classed_object(w)

    response = w.client.patch(f"/api/v1/objects/{obj.id}", json={"rate_class_id": None})

    assert response.status_code == 200
    assert response.json()["rate_class_id"] is None
    assert _object_class(w, obj.id) is None


def test_changing_the_class_of_an_object_with_a_contract_to_another_passes(w):
    contract = w.f.ContractFactory.create()
    other = w.f.RateClassFactory.create(title="Класс Д")
    _commit(w)

    response = w.client.patch(f"/api/v1/objects/{contract.object_id}", json={"rate_class_id": other.id})

    assert response.status_code == 200
    assert _object_class(w, contract.object_id) == other.id
    _no_orphans(w)


def test_object_with_an_unknown_class_is_404_on_create_and_on_update(w):
    obj, rc = _classed_object(w)

    created = w.client.post("/api/v1/objects", json={"title": "ЖК Новый", "rate_class_id": 999_999})
    updated = w.client.patch(f"/api/v1/objects/{obj.id}", json={"rate_class_id": 999_999})

    assert created.status_code == 404 and created.json()["detail"] == CLASS_MISSING_TEXT.format(999_999)
    assert updated.status_code == 404 and updated.json()["detail"] == CLASS_MISSING_TEXT.format(999_999)
    assert _object_class(w, obj.id) == rc.id
    with w.sf() as db:
        assert db.execute(sa.select(sa.func.count()).select_from(ObjectModel).where(ObjectModel.title == "ЖК Новый")).scalar_one() == 0


# ---------------------------------------------------------------------------
#  Удаление класса (критерий 12)
# ---------------------------------------------------------------------------

def _class_exists(w, class_id: int) -> bool:
    with w.sf() as db:
        return db.get(RateClass, class_id) is not None


def test_deleting_a_class_set_on_an_object_with_a_tender_only_is_refused(w):
    tender = w.f.TenderFactory.create()
    _commit(w)
    class_id = _object_class(w, tender.object_id)

    response = w.client.delete(f"/api/v1/rate-classes/{class_id}")

    assert response.status_code == 409
    assert _detail(response)["code"] == "rate_class_in_use"
    assert _detail(response)["message"] == CLASS_IN_USE_TEXT.format(1, 0)
    assert _class_exists(w, class_id)


def test_deleting_a_class_set_on_an_object_without_contracts_and_tenders_is_refused(w):
    obj, rc = _classed_object(w)

    response = w.client.delete(f"/api/v1/rate-classes/{rc.id}")

    assert response.status_code == 409
    assert _detail(response)["code"] == "rate_class_in_use"
    assert _object_class(w, obj.id) == rc.id
    assert _class_exists(w, rc.id)


def test_deleting_a_class_with_a_standard_is_refused(w):
    standard = w.f.RateStandardFactory.create()
    _commit(w)

    response = w.client.delete(f"/api/v1/rate-classes/{standard.rate_class_id}")

    assert response.status_code == 409
    assert _detail(response)["message"] == CLASS_IN_USE_TEXT.format(0, 1)
    assert _class_exists(w, standard.rate_class_id)


def test_deleting_a_free_class_passes(w):
    rc = w.f.RateClassFactory.create()
    _commit(w)

    assert w.client.delete(f"/api/v1/rate-classes/{rc.id}").status_code == 204
    assert not _class_exists(w, rc.id)


# ---------------------------------------------------------------------------
#  «Завести договор» из КП (критерий 13, §3.4)
# ---------------------------------------------------------------------------

def test_contract_from_award_without_a_class_in_the_input_shows_the_class_of_the_object(award_scene):  # noqa: F811
    card, _ = _create_from_award(award_scene)

    assert card["rate_class_id"] == award_scene.object_class_id
    with award_scene.sf() as db:
        assert orphan_class_rows(db) == []


def test_contract_from_award_is_refused_when_the_object_has_no_class(award_scene):  # noqa: F811
    from crud import tender_awards as crud_awards
    from crud.common import DomainError
    from tests.integration.test_tender_award_from_kp import _fields

    award_id = _award_of_scene(award_scene)
    with award_scene.sf() as db:
        db.execute(sa.update(ObjectModel).where(ObjectModel.id == award_scene.object_id).values(rate_class_id=None))
        db.commit()
    with award_scene.sf() as db, pytest.raises(DomainError) as refusal:
        crud_awards.create_contract_from_award(
            db, award_scene.storage, award_scene.tender_id, award_id,
            fields=_fields(work_type_id=award_scene.work_type_id),
        )
    assert (refusal.value.status_code, refusal.value.code) == (409, "object_class_required")
    with award_scene.sf() as db:
        assert db.execute(sa.select(sa.func.count()).select_from(Contract)).scalar_one() == 0
