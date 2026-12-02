"""Карточка объекта и запись объекта (спека «Объект первым» §3.4, критерии 8, 9, 11).

Состояние тендера читается по отметкам и последнему этапу (шесть сценариев
критерия 8); число запросов карточки не растёт с числом тендеров и договоров;
запись объекта несёт `tenders_count`, `image`, `can_delete`. Данные вымышленные.
"""
from __future__ import annotations

import contextlib
import datetime as dt
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

from crud import object_card as crud_object_card
from models import ImportJobStatus, TenderAward, TenderRound, UserRole

pytestmark = pytest.mark.integration

T0 = dt.datetime(2026, 3, 1, 9, 0, tzinfo=dt.UTC)


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _tender(factories, obj=None, *, stages=(1, 2), **fields):
    tender = factories.TenderFactory.create(**({"object": obj} if obj is not None else {}), **fields)
    rounds = {n: factories.TenderRoundFactory.create(tender=tender, stage_no=n) for n in stages}
    return SimpleNamespace(tender=tender, rounds=rounds, packages={})


def _participant(factories, t, name, *, stages=None):
    """Участник тендера: пакет, оферта и КП на каждом из этапов (по умолчанию на всех)."""
    package = factories.OfferPackageFactory.create(tender=t.tender)
    t.packages[name] = package
    offers = {}
    for n, rnd in t.rounds.items():
        if stages is not None and n not in stages:
            continue
        offer = factories.OfferFactory.create(round=rnd, package=package)
        offers[n] = (offer, factories.EstimateFactory.create(contract=None, offer=offer))
    return SimpleNamespace(package=package, offers=offers)


def _mark(session, factories, t, participant, stage, *, closed_on=None, awarded_at=None):
    """Отметка победителя `participant` на этапе `stage`; `closed_on` — «договор не заключён»."""
    offer, kp = participant.offers[stage]
    user = factories.UserFactory.create(role=UserRole.admin)
    values = dict(
        tender_id=t.tender.id, object_id=t.tender.object_id, offer_id=offer.id,
        package_id=participant.package.id, contractor_id=participant.package.contractor_id,
        estimate_id=kp.id, kp_inn="7701234567", awarded_by=user.id,
    )
    if awarded_at is not None:
        values["awarded_at"] = awarded_at
    if closed_on is not None:
        values.update(not_concluded_on=closed_on, not_concluded_by=user.id, not_concluded_at=T0)
    award = TenderAward(**values)
    session.add(award)
    session.flush()
    return award


def _card(client, object_id):
    response = client.get(f"/api/v1/objects/{object_id}/card")
    assert response.status_code == 200, response.text
    return response.json()


def _tender_card(card, tender_id):
    return next(t for t in card["tenders"] if t["id"] == tender_id)


class _Counter:
    total = 0


def _count_queries(session):
    """Считает запросы соединения сессии; listener снимается в finally."""

    @contextlib.contextmanager
    def _cm():
        counter = _Counter()
        connection = session.connection()

        def on_execute(conn, cursor, statement, parameters, context, executemany):
            counter.total += 1

        sa.event.listen(connection, "after_cursor_execute", on_execute)
        try:
            yield counter
        finally:
            sa.event.remove(connection, "after_cursor_execute", on_execute)

    return _cm()


# ---------------------------------------------------------------------------
#  Критерий 8: состояние тендера, шесть сценариев
# ---------------------------------------------------------------------------

class TestTenderState:
    def test_no_awards_is_running(self, client, db_session, factories):
        t = _tender(factories)
        card = _card(client, t.tender.object_id)
        tender = _tender_card(card, t.tender.id)
        assert (tender["state"], tender["award"], tender["history"]) == ("running", None, [])
        assert (tender["rounds_count"], tender["last_stage_no"]) == (2, 2)

    def test_tender_without_rounds_has_null_last_stage(self, client, db_session, factories):
        t = _tender(factories, stages=())
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert (tender["state"], tender["rounds_count"], tender["last_stage_no"]) == ("running", 0, None)

    def test_active_award_is_awarded(self, client, db_session, factories):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        award = _mark(db_session, factories, t, a, 2)
        db_session.flush()
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert tender["state"] == "awarded"
        assert tender["history"] == []
        assert set(tender["award"]) == {
            "id", "stage_no", "contractor_title", "awarded_at", "not_concluded_on", "contract_id",
        }
        assert tender["award"]["id"] == award.id
        assert tender["award"]["stage_no"] == 2
        assert tender["award"]["not_concluded_on"] is None
        assert tender["award"]["contract_id"] is None
        assert tender["award"]["contractor_title"] == a.package.contractor.title

    def test_stage_two_closed_is_not_concluded(self, client, db_session, factories):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        award = _mark(db_session, factories, t, a, 2, closed_on=dt.date(2026, 4, 2))
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert tender["state"] == "not_concluded"
        assert tender["history"] == []
        assert tender["award"]["id"] == award.id
        assert tender["award"]["not_concluded_on"] == "2026-04-02"

    def test_stage_three_created_after_closed_stage_two_is_running_with_history(
        self, client, db_session, factories,
    ):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        _mark(db_session, factories, t, a, 2, closed_on=dt.date(2026, 4, 2))
        factories.TenderRoundFactory.create(tender=t.tender, stage_no=3)
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert (tender["state"], tender["award"], tender["last_stage_no"]) == ("running", None, 3)
        assert tender["history"] == [{
            "stage_no": 2, "contractor_title": a.package.contractor.title, "not_concluded_on": "2026-04-02",
        }]

    def test_stage_three_deleted_is_not_concluded_again(self, client, db_session, factories):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        award = _mark(db_session, factories, t, a, 2, closed_on=dt.date(2026, 4, 2))
        r3 = factories.TenderRoundFactory.create(tender=t.tender, stage_no=3)
        object_id = t.tender.object_id
        assert _tender_card(_card(client, object_id), t.tender.id)["state"] == "running"
        db_session.delete(db_session.get(TenderRound, r3.id))
        db_session.flush()
        tender = _tender_card(_card(client, object_id), t.tender.id)
        assert (tender["state"], tender["history"], tender["last_stage_no"]) == ("not_concluded", [], 2)
        assert tender["award"]["id"] == award.id

    def test_winner_on_stage_three_is_awarded_with_history(self, client, db_session, factories):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        _mark(db_session, factories, t, a, 2, closed_on=dt.date(2026, 4, 2))
        r3 = factories.TenderRoundFactory.create(tender=t.tender, stage_no=3)
        t.rounds[3] = r3
        offer = factories.OfferFactory.create(round=r3, package=a.package)
        kp = factories.EstimateFactory.create(contract=None, offer=offer)
        a.offers[3] = (offer, kp)
        award3 = _mark(db_session, factories, t, a, 3)
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert tender["state"] == "awarded"
        assert tender["award"]["id"] == award3.id and tender["award"]["stage_no"] == 3
        assert [h["stage_no"] for h in tender["history"]] == [2]

    def test_last_closed_award_of_the_final_stage_decides_the_rest_go_to_history(
        self, client, db_session, factories,
    ):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        b = _participant(factories, t, "b")
        first = _mark(db_session, factories, t, a, 2, closed_on=dt.date(2026, 4, 2), awarded_at=T0)
        second = _mark(
            db_session, factories, t, b, 2, closed_on=dt.date(2026, 4, 9), awarded_at=T0 + dt.timedelta(days=3),
        )
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert tender["state"] == "not_concluded"
        assert tender["award"]["id"] == second.id
        assert [h["contractor_title"] for h in tender["history"]] == [a.package.contractor.title]
        assert first.id != second.id

    def test_pure_state_function_without_stages(self):
        assert crud_object_card.tender_state([], None) == ("running", None, [])

    def test_award_carries_the_linked_contract_id(self, client, db_session, factories):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        award = _mark(db_session, factories, t, a, 2)
        contract = factories.ContractFactory.create(
            object=t.tender.object, contractor=a.package.contractor, tender_award_id=award.id,
        )
        tender = _tender_card(_card(client, t.tender.object_id), t.tender.id)
        assert tender["award"]["contract_id"] == contract.id


# ---------------------------------------------------------------------------
#  Порядок, поля и счётчики карточки
# ---------------------------------------------------------------------------

class TestCardContent:
    def test_unknown_object_is_404(self, client):
        assert client.get("/api/v1/objects/999999/card").status_code == 404

    def test_member_reads_the_card(self, member_client, factories):
        obj = factories.ObjectFactory.create()
        response = member_client.get(f"/api/v1/objects/{obj.id}/card")
        assert response.status_code == 200
        assert set(response.json()) == {"object", "tenders", "contracts"}

    def test_tenders_by_created_at_and_fields(self, client, db_session, factories):
        obj = factories.ObjectFactory.create()
        work_type = factories.WorkTypeFactory.create()
        late = _tender(factories, obj, stages=(1,), work_type_id=work_type.id)
        early = _tender(factories, obj, stages=())
        late.tender.created_at = T0 + dt.timedelta(days=5)
        early.tender.created_at = T0
        db_session.flush()
        card = _card(client, obj.id)
        assert [t["id"] for t in card["tenders"]] == [early.tender.id, late.tender.id]
        row = card["tenders"][1]
        assert set(row) == {
            "id", "tender_number", "title", "work_type", "rounds_count", "last_stage_no", "state",
            "award", "history", "created_at",
        }
        assert row["work_type"] == {"id": work_type.id, "title": work_type.title}
        assert card["tenders"][0]["work_type"] is None
        assert (row["tender_number"], row["title"]) == (late.tender.tender_number, late.tender.title)

    def test_contracts_by_signed_date_tender_id_and_estimates_count(self, client, db_session, factories):
        t = _tender(factories)
        a = _participant(factories, t, "a")
        award = _mark(db_session, factories, t, a, 2)
        obj = t.tender.object
        work_type = factories.WorkTypeFactory.create()
        linked = factories.ContractFactory.create(
            object=obj, contractor=a.package.contractor, tender_award_id=award.id,
            signed_date=dt.date(2026, 5, 1), work_type_id=work_type.id, total_amount="1234.50",
        )
        free = factories.ContractFactory.create(object=obj, signed_date=dt.date(2026, 2, 1))
        factories.EstimateFactory.create(contract=linked, amendment_no=None)
        factories.EstimateFactory.create(contract=linked, amendment_no=1)
        factories.ContractFactory.create()   # чужой объект в карточку не попадает
        card = _card(client, obj.id)
        assert [c["id"] for c in card["contracts"]] == [free.id, linked.id]
        by_id = {c["id"]: c for c in card["contracts"]}
        row = by_id[linked.id]
        assert set(row) == {
            "id", "contract_number", "title", "contractor_title", "total_amount", "rate_class_title",
            "signed_date", "work_type", "tender_id", "award_id", "estimates_count", "can_take_award_kp",
            "import_job",
        }
        assert (row["tender_id"], row["award_id"], row["estimates_count"]) == (t.tender.id, award.id, 2)
        assert row["total_amount"] == "1234.50" and row["signed_date"] == "2026-05-01"
        assert row["work_type"] == {"id": work_type.id, "title": work_type.title}
        assert row["contractor_title"] == a.package.contractor.title
        assert (by_id[free.id]["tender_id"], by_id[free.id]["award_id"]) == (None, None)
        assert by_id[free.id]["estimates_count"] == 0

    def test_object_record_in_the_card_counts_tenders_and_contracts(self, client, db_session, factories):
        t = _tender(factories)
        factories.ContractFactory.create(object=t.tender.object)
        record = _card(client, t.tender.object_id)["object"]
        assert (record["tenders_count"], record["contracts_count"], record["can_delete"]) == (1, 1, False)


# ---------------------------------------------------------------------------
#  Критерий 11: import_job договора без смет
# ---------------------------------------------------------------------------

class TestImportJob:
    def _job(self, factories, contract, status, created, **kw):
        return factories.ImportJobFactory.create(contract=contract, status=status, created_at=created, **kw)

    def test_last_job_of_a_contract_without_estimates(self, client, db_session, factories):
        obj = factories.ObjectFactory.create()
        pending = factories.ContractFactory.create(object=obj, signed_date=dt.date(2026, 1, 1))
        failed = factories.ContractFactory.create(object=obj, signed_date=dt.date(2026, 1, 2))
        done_with_estimate = factories.ContractFactory.create(object=obj, signed_date=dt.date(2026, 1, 3))
        bare = factories.ContractFactory.create(object=obj, signed_date=dt.date(2026, 1, 4))
        self._job(factories, pending, ImportJobStatus.error.value, T0, error_text="старая ошибка")
        last = self._job(factories, pending, ImportJobStatus.pending.value, T0 + dt.timedelta(hours=1))
        error = self._job(
            factories, failed, ImportJobStatus.error.value, T0, error_text="Файл не разобрался",
        )
        # Позже заведённое (больший id), но более раннее по `created_at` задание: «последнее»
        # решает `created_at`, а не id — без этой строки порядок по id тест не отличал бы.
        self._job(
            factories, failed, ImportJobStatus.error.value, T0 - dt.timedelta(hours=1), error_text="раньше",
        )
        self._job(factories, done_with_estimate, ImportJobStatus.done.value, T0)
        factories.EstimateFactory.create(contract=done_with_estimate, amendment_no=None)
        by_id = {c["id"]: c for c in _card(client, obj.id)["contracts"]}
        assert by_id[pending.id]["import_job"] == {"id": last.id, "status": "pending", "error_text": None}
        assert by_id[failed.id]["import_job"] == {
            "id": error.id, "status": "error", "error_text": "Файл не разобрался",
        }
        assert by_id[done_with_estimate.id]["import_job"] is None
        assert by_id[bare.id]["import_job"] is None


# ---------------------------------------------------------------------------
#  Критерий 8: число запросов не растёт
# ---------------------------------------------------------------------------

class TestQueryCount:
    def _fill(self, session, factories, obj, *, tenders, contracts):
        for _ in range(tenders):
            t = _tender(factories, obj)
            a = _participant(factories, t, "a")
            _mark(session, factories, t, a, 2, closed_on=dt.date(2026, 4, 2))
        for i in range(contracts):
            c = factories.ContractFactory.create(object=obj, signed_date=dt.date(2026, 1, 1 + i))
            factories.ImportJobFactory.create(
                contract=c, status=ImportJobStatus.error.value, error_text="e", created_at=T0 + dt.timedelta(hours=i),
            )
        session.flush()

    def test_query_count_is_the_same_for_one_and_for_many(self, db_session, factories):
        small = factories.ObjectFactory.create()
        large = factories.ObjectFactory.create()
        self._fill(db_session, factories, small, tenders=1, contracts=1)
        self._fill(db_session, factories, large, tenders=4, contracts=5)
        crud_object_card.get_object_card(db_session, small.id)   # прогрев метаданных
        with _count_queries(db_session) as one:
            card_small = crud_object_card.get_object_card(db_session, small.id)
        with _count_queries(db_session) as many:
            card_large = crud_object_card.get_object_card(db_session, large.id)
        assert (len(card_small["tenders"]), len(card_small["contracts"])) == (1, 1)
        assert (len(card_large["tenders"]), len(card_large["contracts"])) == (4, 5)
        assert one.total == many.total, f"запросов {one.total} на малый объект и {many.total} на большой"
        assert many.total <= 8


# ---------------------------------------------------------------------------
#  Запись объекта: tenders_count, image, can_delete; удаление (критерий 9)
# ---------------------------------------------------------------------------

class TestObjectRecord:
    def test_record_keys_on_every_object_endpoint(self, client, factories):
        image = factories.ObjectImageFactory.create()
        created = client.post("/api/v1/objects", json={"title": "Объект записи", "image_id": image.id})
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["image"] == {"id": image.id, "title": image.title, "width": 1600, "height": 900}
        assert (body["tenders_count"], body["can_delete"]) == (0, True)
        got = client.get(f"/api/v1/objects/{body['id']}").json()
        listed = next(
            o for o in client.get("/api/v1/objects", params={"q": "Объект записи"}).json()["items"]
            if o["id"] == body["id"]
        )
        assert got["image"] == listed["image"] == body["image"]
        assert got["tenders_count"] == listed["tenders_count"] == 0

    def test_object_without_image_has_null_image(self, client):
        body = client.post("/api/v1/objects", json={"title": "Без картинки"}).json()
        assert body["image"] is None

    def test_tender_makes_it_undeletable_and_counted(self, client, factories):
        t = _tender(factories)
        record = client.get(f"/api/v1/objects/{t.tender.object_id}").json()
        assert (record["tenders_count"], record["contracts_count"], record["can_delete"]) == (1, 0, False)

    def test_patch_sets_and_clears_the_image(self, client, factories):
        obj = factories.ObjectFactory.create()
        image = factories.ObjectImageFactory.create()
        set_ = client.patch(f"/api/v1/objects/{obj.id}", json={"image_id": image.id})
        assert set_.status_code == 200 and set_.json()["image"]["id"] == image.id
        kept = client.patch(f"/api/v1/objects/{obj.id}", json={"address": "Новая ул."})
        assert kept.json()["image"]["id"] == image.id
        cleared = client.patch(f"/api/v1/objects/{obj.id}", json={"image_id": None})
        assert cleared.status_code == 200 and cleared.json()["image"] is None

    def test_unknown_image_is_404_on_create_and_patch(self, client, factories):
        created = client.post("/api/v1/objects", json={"title": "Кривая картинка", "image_id": 987654})
        assert (created.status_code, created.json()["detail"]) == (404, "Картинка 987654 не найдена.")
        # Объект — через API: откат отвергнутой правки в транзакционной фикстуре снял бы
        # и объект, созданный фабрикой.
        object_id = client.post("/api/v1/objects", json={"title": "Объект для 404"}).json()["id"]
        patched = client.patch(f"/api/v1/objects/{object_id}", json={"image_id": 987654})
        assert (patched.status_code, patched.json()["detail"]) == (404, "Картинка 987654 не найдена.")
        assert client.get(f"/api/v1/objects/{object_id}").json()["image"] is None

    def test_delete_object_with_tender_is_refused_with_counts(self, client, factories):
        t = _tender(factories)
        response = client.delete(f"/api/v1/objects/{t.tender.object_id}")
        assert response.status_code == 409
        assert response.json()["detail"] == (
            f"Объект «{t.tender.object.title}» удалить нельзя: на него ссылаются договоры (0) и тендеры (1)."
        )

    def test_delete_object_with_both_counts_both(self, client, factories):
        t = _tender(factories)
        factories.ContractFactory.create(object=t.tender.object)
        detail = client.delete(f"/api/v1/objects/{t.tender.object_id}").json()["detail"]
        assert detail.endswith("договоры (1) и тендеры (1).")

    def test_delete_empty_object_keeps_its_image(self, client, db_session, factories):
        image = factories.ObjectImageFactory.create()
        obj = factories.ObjectFactory.create(image_id=image.id)
        assert client.delete(f"/api/v1/objects/{obj.id}").status_code == 204
        assert client.get(f"/api/v1/objects/{obj.id}").status_code == 404
        assert db_session.execute(
            sa.text("SELECT count(*) FROM object_images WHERE id = :i"), {"i": image.id},
        ).scalar_one() == 1

    def test_member_cannot_write_image(self, member_client, factories):
        obj = factories.ObjectFactory.create()
        image = factories.ObjectImageFactory.create()
        assert member_client.patch(f"/api/v1/objects/{obj.id}", json={"image_id": image.id}).status_code == 403
