"""Справочник видов работ (`/api/v1/work-types`, спека §3.1)."""
from __future__ import annotations

import pytest

from models import UserRole

pytestmark = pytest.mark.integration

DUPLICATE = "Вид работ с таким названием уже есть."


@pytest.fixture
def member(client):
    client.auth_state["role"] = UserRole.member
    yield client
    client.auth_state["role"] = UserRole.admin


class TestCreate:
    def test_create_returns_record_with_zero_counters(self, client):
        response = client.post("/api/v1/work-types", json={"title": "  Фасады  "})
        assert response.status_code == 201
        body = response.json()
        assert body["title"] == "Фасады"
        assert body["tenders_count"] == 0 and body["contracts_count"] == 0
        assert set(body) == {
            "id", "title", "tenders_count", "contracts_count", "created_at", "updated_at",
        }

    def test_duplicate_ignoring_case_and_spaces_is_409(self, client, factories):
        factories.WorkTypeFactory.create(title="Фасады")
        response = client.post("/api/v1/work-types", json={"title": "  фасады "})
        assert response.status_code == 409
        assert response.json()["detail"] == DUPLICATE

    def test_blank_title_is_422(self, client):
        assert client.post("/api/v1/work-types", json={"title": "   "}).status_code == 422


class TestUpdate:
    def test_rename(self, client, factories):
        wt = factories.WorkTypeFactory.create(title="Фасады")
        response = client.patch(f"/api/v1/work-types/{wt.id}", json={"title": " Кровля "})
        assert response.status_code == 200
        assert response.json()["title"] == "Кровля"

    def test_rename_to_a_duplicate_is_409(self, client, factories):
        factories.WorkTypeFactory.create(title="Фасады")
        other = factories.WorkTypeFactory.create(title="Отделка")
        response = client.patch(f"/api/v1/work-types/{other.id}", json={"title": "ФАСАДЫ"})
        assert response.status_code == 409
        assert response.json()["detail"] == DUPLICATE

    def test_rename_to_own_title_in_other_case_is_allowed(self, client, factories):
        wt = factories.WorkTypeFactory.create(title="Фасады")
        response = client.patch(f"/api/v1/work-types/{wt.id}", json={"title": "ФАСАДЫ"})
        assert response.status_code == 200
        assert response.json()["title"] == "ФАСАДЫ"

    def test_missing_is_404(self, client):
        response = client.patch("/api/v1/work-types/999999", json={"title": "Х"})
        assert response.status_code == 404
        assert response.json()["detail"] == "Вид работ 999999 не найден."


class TestDelete:
    def test_used_is_409_with_counts(self, client, factories):
        wt = factories.WorkTypeFactory.create(title="Фасады")
        factories.TenderFactory.create(work_type_id=wt.id)
        factories.ContractFactory.create(work_type_id=wt.id)
        factories.ContractFactory.create(work_type_id=wt.id)
        response = client.delete(f"/api/v1/work-types/{wt.id}")
        assert response.status_code == 409
        assert response.json()["detail"] == (
            "Вид работ «Фасады» удалить нельзя: на него ссылаются тендеры (1) и договоры (2)."
        )

    def test_free_is_204_and_gone(self, client, factories):
        wt = factories.WorkTypeFactory.create()
        assert client.delete(f"/api/v1/work-types/{wt.id}").status_code == 204
        assert client.delete(f"/api/v1/work-types/{wt.id}").status_code == 404

    def test_missing_is_404(self, client):
        assert client.delete("/api/v1/work-types/999999").status_code == 404


class TestList:
    def test_sorted_by_title_ignoring_case_with_counters(self, client, factories):
        b = factories.WorkTypeFactory.create(title="бетон")
        factories.WorkTypeFactory.create(title="Аренда")
        factories.WorkTypeFactory.create(title="Фасады")
        factories.TenderFactory.create(work_type_id=b.id)
        factories.ContractFactory.create(work_type_id=b.id)
        factories.ContractFactory.create(work_type_id=b.id)
        rows = client.get("/api/v1/work-types").json()
        assert [r["title"] for r in rows] == ["Аренда", "бетон", "Фасады"]
        assert (rows[1]["tenders_count"], rows[1]["contracts_count"]) == (1, 2)
        assert (rows[0]["tenders_count"], rows[0]["contracts_count"]) == (0, 0)


class TestPermissions:
    def test_member_reads_but_cannot_write(self, member, factories):
        wt = factories.WorkTypeFactory.create(title="Фасады")
        assert member.get("/api/v1/work-types").status_code == 200
        assert member.post("/api/v1/work-types", json={"title": "Х"}).status_code == 403
        assert member.patch(
            f"/api/v1/work-types/{wt.id}", json={"title": "Х"}
        ).status_code == 403
        assert member.delete(f"/api/v1/work-types/{wt.id}").status_code == 403
