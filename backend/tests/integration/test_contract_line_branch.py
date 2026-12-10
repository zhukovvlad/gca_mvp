"""Ветка строки сметы договора: `GET /api/v1/contracts/{id}/lines/{position_item_id}`
(спека «Строка в смете договора» §2.1-§2.3, задача 1: состав ветки, отказы, маршрут).

Проверяется смысл, а не форма JSON: какие записи попадают в ответ, в каком порядке,
что число из файла доезжает посимвольно, и какой код отказа получает каждый
неправильный вход. Деньги по режимам НДС и инфляции — задача 2. Данные вымышленные.
"""
from __future__ import annotations

from decimal import Decimal

import pytest
import sqlalchemy as sa

from crud.contract_line import (
    KP_LINE_NOT_FOUND,
    LINE_IS_CHAPTER,
    LINE_NOT_FOUND,
    LINE_NOT_IN_CONTRACT,
    build_contract_line,
)
from tests.contract_line_helpers import (
    D,
    add_chapter,
    add_item,
    branch_scene,
    bulk_scene,
    contract_proposal,
    kp_scene,
)
from tests.integration.test_our_price_round_api import count_statements

pytestmark = pytest.mark.integration

COMPARISON_URL = "/api/v1/analytics/comparison"


def url(contract_id: int, line_id: int) -> str:
    return f"/api/v1/contracts/{contract_id}/lines/{line_id}"


def get_line(client, scene_contract_id: int, line_id: int, **params):
    return client.get(url(scene_contract_id, line_id), params=params)


def item_rows(body: dict) -> list[dict]:
    return [row for row in body["rows"] if row["kind"] == "item"]


# ---------------------------------------------------------------------------
#  Состав ветки
# ---------------------------------------------------------------------------

def test_branch_of_chapter_52_has_path_and_only_its_rows(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    response = get_line(client, scene.contract.id, scene.item10.id)

    assert response.status_code == 200
    body = response.json()
    assert body["line_id"] == scene.item10.id
    assert [(p["number"], p["position_item_id"]) for p in body["path"]] == [
        ("5", scene.ch5.id),
        ("5.2", scene.ch52.id),
    ]
    assert all(p["kind"] == "chapter" for p in body["path"])
    # Только записи «5.2» и подраздел «5.2.1» свёрнутым разделом с суммой.
    assert [row["position_item_id"] for row in body["rows"]] == scene.expected_rows_52
    sub_row = body["rows"][-1]
    assert sub_row["kind"] == "chapter"
    assert sub_row["number"] == "5.2.1"
    assert Decimal(sub_row["total"]) == Decimal("700.00")
    ids = {row["position_item_id"] for row in body["rows"]}
    assert not ids & {scene.item53.id, scene.ch5_own_item.id, scene.sub_item.id, scene.ch53.id}
    assert [row["position_item_id"] for row in body["rows"] if row.get("is_target")] == [scene.item10.id]
    assert sum(1 for row in body["rows"] if row["kind"] == "item" and row["is_target"]) == 1


def test_row_order_is_file_order_not_insert_order(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    assert scene.item10.id < scene.item9.id

    body = get_line(client, scene.contract.id, scene.item9.id).json()

    numbers = [row["number"] for row in item_rows(body)]
    assert numbers[:2] == ["9", "10"]


def test_quantity_is_suggested_else_quantity(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    body = get_line(client, scene.contract.id, scene.item10.id).json()

    by_id = {row["position_item_id"]: row for row in body["rows"]}
    assert Decimal(by_id[scene.item10.id]["quantity"]) == Decimal("10")  # suggested
    assert Decimal(by_id[scene.item9.id]["quantity"]) == Decimal("7")    # нет suggested


def test_null_price_is_null_and_file_zero_stays_zero(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    response = get_line(client, scene.contract.id, scene.item10.id)

    assert response.status_code == 200
    by_id = {row["position_item_id"]: row for row in response.json()["rows"]}
    null_row = by_id[scene.item_null.id]
    assert null_row["unit_total"] is None
    assert null_row["unit_materials"] is None
    assert null_row["unit_works"] is None
    assert null_row["total"] is None
    assert by_id[scene.item_zero.id]["unit_total"] == "0.00"

    # Модуль отдаёт Decimal без арифметики: файловый ноль не превращается в None.
    direct = build_contract_line(db_session, scene.contract.id, scene.item10.id)
    rows = {row["position_item_id"]: row for row in direct["rows"]}
    assert rows[scene.item_null.id]["unit_total"] is None
    assert rows[scene.item_zero.id]["unit_total"] == Decimal("0.00")
    assert str(rows[scene.item_zero.id]["unit_total"]) == "0.00"


def test_own_values_are_file_columns_character_by_character(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    body = get_line(client, scene.contract.id, scene.item9.id).json()

    row = {r["position_item_id"]: r for r in body["rows"]}[scene.item9.id]
    assert row["unit_materials"] == "1.5000"
    assert row["unit_works"] == "2.2500"
    assert row["unit_total"] == "123.4500"
    assert row["total"] == "864.1500"
    chapter_total = {p["position_item_id"]: p for p in body["path"]}[scene.ch52.id]["total"]
    assert chapter_total == "3000.00"


def test_lone_item_in_root_chapter(client, db_session, factories):
    contract = factories.ContractFactory.create()
    _, proposal = contract_proposal(db_session, factories, contract)
    chapter = add_chapter(factories, proposal, "ch_7", "7")
    lone = add_item(factories, proposal, "only", chapter=chapter, number="1")
    db_session.flush()

    body = get_line(client, contract.id, lone.id).json()

    assert [p["position_item_id"] for p in body["path"]] == [chapter.id]
    assert [row["position_item_id"] for row in body["rows"]] == [lone.id]
    assert body["rows"][0]["is_target"] is True


def test_line_without_chapter_shows_root_of_its_proposal_only(client, db_session, factories):
    contract = factories.ContractFactory.create()
    estimate, first = contract_proposal(db_session, factories, contract)
    second_lot = factories.LotFactory.create(estimate=estimate)
    second = factories.ProposalFactory.create(lot=second_lot, vat_rate=D("20"))
    root_a = add_item(factories, first, "ra", chapter=None, number="1")
    root_b = add_item(factories, first, "rb", chapter=None, number="2")
    chapter = add_chapter(factories, first, "ch", "1")
    inner = add_item(factories, first, "inner", chapter=chapter, number="3")
    foreign_root = add_item(factories, second, "fr", chapter=None, number="1")
    db_session.flush()

    body = get_line(client, contract.id, root_a.id).json()

    assert body["path"] == []
    ids = [row["position_item_id"] for row in body["rows"]]
    assert ids == [chapter.id, root_a.id, root_b.id]  # порядок файла: ch < ra < rb
    assert inner.id not in ids and foreign_root.id not in ids


# ---------------------------------------------------------------------------
#  Смета, плашка
# ---------------------------------------------------------------------------

def test_base_estimate_is_not_latest_amendment_is(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    base = get_line(client, scene.contract.id, scene.item10.id).json()["estimate"]
    amendment = get_line(client, scene.contract.id, scene.no_base_item.id).json()["estimate"]

    assert base["id"] == scene.base.id
    assert base["amendment_no"] is None
    assert base["latest"] is False
    assert base["latest_estimate"]["amendment_no"] == 1
    assert base["latest_estimate"]["loaded_on"]
    assert amendment["id"] == scene.amendment.id
    assert amendment["amendment_no"] == 1
    assert amendment["latest"] is True
    assert amendment["latest_estimate"] is None


def test_plate_total_and_declared_rate_then_override(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    estimate = get_line(client, scene.contract.id, scene.item10.id).json()["estimate"]
    assert Decimal(estimate["total_with_vat"]) == Decimal("1200.00")
    assert Decimal(estimate["vat_rate"]) == Decimal("20")

    scene.base.vat_rate_base_override = D("10")
    db_session.flush()
    estimate = get_line(client, scene.contract.id, scene.item10.id).json()["estimate"]
    assert Decimal(estimate["vat_rate"]) == Decimal("10")

    # У сметы ДС ставка не заявлена, итога нет: оба пусты, а не нули.
    amendment = get_line(client, scene.contract.id, scene.no_base_item.id).json()["estimate"]
    assert amendment["total_with_vat"] is None
    assert amendment["vat_rate"] is None


def _attach_job(db_session, factories, scene, estimate, filename, *, amendment_no=None):
    job = factories.ImportJobFactory.create(
        contract=scene.contract, amendment_no=amendment_no, filename=filename,
        status="done",
    )
    estimate.import_job_id = job.id
    db_session.flush()
    return job


def test_file_is_the_import_job_of_the_estimate_where_the_line_stands(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    base_job = _attach_job(db_session, factories, scene, scene.base, "Смета_Д-2026-0001_базовая.xlsx")
    amendment_job = _attach_job(
        db_session, factories, scene, scene.amendment, "Смета_Д-2026-0001_ДС1.xlsx", amendment_no=1,
    )

    base = get_line(client, scene.contract.id, scene.item10.id).json()["estimate"]
    amendment = get_line(client, scene.contract.id, scene.no_base_item.id).json()["estimate"]

    # Строка базовой сметы при наличии ДС — файл базовой сметы, не ДС.
    assert base["file"] == {
        "import_job_id": base_job.id,
        "filename": "Смета_Д-2026-0001_базовая.xlsx",
        "from_kp": False,
    }
    assert amendment["file"] == {
        "import_job_id": amendment_job.id,
        "filename": "Смета_Д-2026-0001_ДС1.xlsx",
        "from_kp": False,
    }


def test_file_from_kp_when_job_has_source_award(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    job = _attach_job(db_session, factories, scene, scene.base, "КП_победителя_к2.xlsx")
    # Настоящая отметка победителя тянет тендер, оферту, пакет и составные ключи; здесь важен
    # только признак задания, поэтому на время записи внешние ключи отключены (роль репликации).
    db_session.execute(sa.text("SET session_replication_role = replica"))
    try:
        db_session.execute(
            sa.text("UPDATE import_jobs SET source_award_id = 987654 WHERE id = :id"), {"id": job.id}
        )
    finally:
        db_session.execute(sa.text("SET session_replication_role = DEFAULT"))

    file = get_line(client, scene.contract.id, scene.item10.id).json()["estimate"]["file"]

    assert file["import_job_id"] == job.id
    assert file["filename"] == "КП_победителя_к2.xlsx"
    assert file["from_kp"] is True


def test_file_is_null_when_estimate_has_no_job(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    assert scene.base.import_job_id is None

    estimate = get_line(client, scene.contract.id, scene.item10.id).json()["estimate"]

    assert estimate["file"] is None


def test_contract_block(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    contract = get_line(client, scene.contract.id, scene.item10.id).json()["contract"]

    assert contract["id"] == scene.contract.id
    assert contract["number"] == scene.contract.contract_number
    assert contract["object_id"] == scene.contract.object_id
    assert contract["object_title"] == scene.contract.object.title
    assert contract["contractor_title"] == scene.contract.contractor.title
    assert contract["rate_class_title"] == scene.contract.object.rate_class.title
    assert contract["signed_date"] == scene.contract.signed_date.isoformat()


# ---------------------------------------------------------------------------
#  Отказы
# ---------------------------------------------------------------------------

def test_missing_contract_is_plain_404(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    response = get_line(client, scene.contract.id + 100_000, scene.item10.id)

    assert response.status_code == 404
    assert isinstance(response.json()["detail"], str)


def test_missing_line_is_line_not_found(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    response = get_line(client, scene.contract.id, 999_999_999)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == LINE_NOT_FOUND == "line_not_found"


def test_line_of_another_contract_is_not_in_contract(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    other = branch_scene(db_session, factories)

    response = get_line(client, scene.contract.id, other.item10.id)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == LINE_NOT_IN_CONTRACT == "line_not_in_contract"


def test_kp_estimate_line_is_not_in_contract(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    kp_item, *_ = kp_scene(db_session, factories)

    response = get_line(client, scene.contract.id, kp_item.id)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == LINE_NOT_IN_CONTRACT


def test_chapter_line_is_refused(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    response = get_line(client, scene.contract.id, scene.ch52.id)

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == LINE_IS_CHAPTER == "line_is_chapter"


def test_kp_line_on_missing_and_on_contract_line_is_kp_line_not_found(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    for kp_line in (999_999_999, scene.item9.id):
        response = get_line(client, scene.contract.id, scene.item10.id, kp_line=kp_line)

        assert response.status_code == 404
        assert response.json()["detail"]["code"] == KP_LINE_NOT_FOUND == "kp_line_not_found"


def test_return_to_when_line_is_gone_but_kp_line_lives(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    other = branch_scene(db_session, factories)
    kp_item, offer, rnd, tender = kp_scene(db_session, factories)
    expected = {
        "tender_id": tender.id, "round_id": rnd.id, "offer_id": offer.id, "kp_line_id": kp_item.id,
    }

    gone = get_line(client, scene.contract.id, 999_999_999, kp_line=kp_item.id)
    foreign = get_line(client, scene.contract.id, other.item10.id, kp_line=kp_item.id)
    chapter = get_line(client, scene.contract.id, scene.ch52.id, kp_line=kp_item.id)

    for response, code in (
        (gone, LINE_NOT_FOUND), (foreign, LINE_NOT_IN_CONTRACT), (chapter, LINE_IS_CHAPTER),
    ):
        assert response.status_code == 404
        detail = response.json()["detail"]
        assert detail["code"] == code
        assert detail["return_to"] == expected


def test_no_return_to_without_kp_line_or_when_both_gone(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    plain = get_line(client, scene.contract.id, 999_999_999).json()["detail"]
    both_gone = get_line(client, scene.contract.id, 999_999_999, kp_line=888_888_888).json()["detail"]

    assert "return_to" not in plain
    assert both_gone["code"] == LINE_NOT_FOUND
    assert "return_to" not in both_gone


# ---------------------------------------------------------------------------
#  Вход: те же проверки и тексты, что у сравнения
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "params",
    [
        {"vat_mode": "x"},
        {"single_rate": "101", "vat_mode": "single"},
        {"target_month": "2026-08"},
    ],
)
def test_bad_display_params_answer_like_comparison(client, db_session, factories, params):
    scene = branch_scene(db_session, factories)

    line = get_line(client, scene.contract.id, scene.item10.id, **params)
    comparison = client.get(COMPARISON_URL, params={"ids": str(scene.contract.id), **params})

    assert line.status_code == comparison.status_code == 400
    assert line.json()["detail"] == comparison.json()["detail"]


def test_bad_month_format_is_400(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    response = get_line(
        client, scene.contract.id, scene.item10.id, target_month="августа", inflation_series_id=1
    )

    assert response.status_code == 400


# ---------------------------------------------------------------------------
#  Происхождение (строка КП)
# ---------------------------------------------------------------------------

def test_origin_without_prices(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    kp_item, offer, rnd, tender = kp_scene(db_session, factories)

    body = get_line(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id).json()

    origin = body["origin"]
    assert origin["kp_line_id"] == kp_item.id
    assert origin["title"] == "Строка предложения"
    assert origin["offer_id"] == offer.id
    assert origin["tender"] == {
        "id": tender.id,
        "tender_number": tender.tender_number,
        "title": tender.title,
        "object": {"id": tender.object_id, "title": tender.object.title},
    }
    assert origin["round"] == {"id": rnd.id, "stage_no": 2}
    assert origin["contractor_title"]
    assert Decimal(origin["kp_rate"]) == Decimal("16.50")
    assert "kp_rate" not in body and "target_month" not in body


def test_origin_tender_object_is_the_object_of_the_tender_not_of_the_contract(client, db_session, factories):
    scene = branch_scene(db_session, factories)
    kp_item, _, _, tender = kp_scene(db_session, factories)
    assert scene.contract.object_id != tender.object_id

    origin = get_line(client, scene.contract.id, scene.item10.id, kp_line=kp_item.id).json()["origin"]

    assert origin["tender"]["object"] == {"id": tender.object_id, "title": tender.object.title}
    assert origin["tender"]["object"]["id"] != scene.contract.object_id
    assert origin["tender"]["object"]["title"] != scene.contract.object.title


def test_without_kp_line_origin_is_null(client, db_session, factories):
    scene = branch_scene(db_session, factories)

    body = get_line(client, scene.contract.id, scene.item10.id).json()

    assert body["origin"] is None
    assert "kp_rate" not in body and "target_month" not in body


def test_contract_of_an_object_without_rate_class_is_not_a_missing_contract(
    client, db_session, factories
):
    """`objects.rate_class_id` допускает NULL: внутреннее соединение дало бы ложный 404."""
    scene = branch_scene(db_session, factories)
    scene.contract.object.rate_class = None
    db_session.flush()

    response = get_line(client, scene.contract.id, scene.item10.id)

    assert response.status_code == 200
    assert response.json()["contract"]["rate_class_title"] is None


# ---------------------------------------------------------------------------
#  Число запросов не зависит от размера сметы
# ---------------------------------------------------------------------------

def test_statement_count_does_not_depend_on_estimate_size(db_session, factories):
    small_contract, small = bulk_scene(db_session, factories, 3)
    large_contract, large = bulk_scene(db_session, factories, 40)

    with count_statements(db_session) as few:
        build_contract_line(db_session, small_contract.id, small.id)
    with count_statements(db_session) as many:
        build_contract_line(db_session, large_contract.id, large.id)

    assert len(few) == len(many)
