"""Ориентир стоимости ведомости: `GET /api/v1/sheets/{id}/estimate` и вилка списка (спека
`2026-12-29-tender-sheet-check-design.md` §5, §6, §9 пп. 12, 14).

Все объекты, договоры и суммы вымышленные. Эталоны посчитаны вручную: ряд {2025: 1.10,
2026: 1.08}, поэтому цена декабря 2024 приводится к декабрю 2026 множителем 1.188,
декабря 2025 — 1.08, декабря 2026 — 1.
"""
from __future__ import annotations

import datetime as dt
from contextlib import contextmanager
from decimal import Decimal

import pytest
import sqlalchemy as sa

from auth import get_current_user
from config import settings
from crud import sheet_estimate as crud_estimate
from database import get_db
from main import app
from models import (
    Contract,
    Estimate,
    EstimateAdditionalWork,
    InflationIndexValue,
    InflationSeries,
    Lot,
    Proposal,
    SheetCheck,
    UserRole,
    WorkType,
)
from money.inflation import YearMonth
from storage import get_storage
from tests import comparison_fixtures as fx
from tests.sheet_files import S, W, book

pytestmark = pytest.mark.integration

API = "/api/v1/sheets"
D = Decimal
DEC_2024 = dt.date(2024, 12, 10)
DEC_2025 = dt.date(2025, 12, 10)
DEC_2026 = dt.date(2026, 12, 1)
UPLOADED = dt.datetime(2026, 12, 15, 9, 0, tzinfo=dt.UTC)
YEARS = {2025: "1.10", 2026: "1.08"}


@contextmanager
def _client(db_session, user, storage):
    from fastapi.testclient import TestClient

    app.dependency_overrides[get_db] = lambda: db_session
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_storage] = lambda: storage
    token = "test-csrf-token"
    with TestClient(app, headers={"X-CSRF-Token": token}) as client:
        client.cookies.set("csrf_token", token)
        yield client
    app.dependency_overrides.clear()


@pytest.fixture
def client(db_session, factories, tmp_storage):
    user = factories.UserFactory.create(role=UserRole.member)
    db_session.commit()
    with _client(db_session, user, tmp_storage) as c:
        yield c


@pytest.fixture(autouse=True)
def clean_contracts(db_session):
    """Выборка — все договоры вида работ: чужие строки базы в неё попасть не должны."""
    assert db_session.scalar(sa.select(sa.func.count()).select_from(Contract)) == 0


@pytest.fixture
def series(db_session):
    db_session.execute(sa.update(InflationSeries).values(is_active=False))
    return fx.series_with_years(db_session, "Вымышленный ряд", YEARS)


def work_type_id(db, title=None) -> int:
    title = title or settings.SHEET_ESTIMATE_WORK_TYPE
    found = db.scalar(sa.select(WorkType.id).where(WorkType.title == title))
    if found is None:
        record = WorkType(title=title)
        db.add(record)
        db.flush()
        found = record.id
    return found


def make_object(factories, area=1000, **kwargs):
    return factories.ObjectFactory.create(
        area_aboveground_sp=None if area is None else D(area),
        area_underground_sp=None if area is None else D(0),
        **kwargs,
    )


class Maker:
    """Договоры генподряда. `money` — нетто-сумма статьи по коду; в смету она пишется с
    НДС 20 %."""

    def __init__(self, db, factories):
        self.db, self.factories = db, factories
        self.number = 0

    def contract(
        self,
        money: dict | None = None,
        *,
        obj=None,
        area=1000,
        signed=DEC_2026,
        prepared=None,
        vat=fx.VAT_20,
        work_type=None,
        unallocated=None,
    ):
        self.number += 1
        obj = obj or make_object(self.factories, area, title=f"Объект пример {self.number}")
        contract = self.factories.ContractFactory.create(
            object=obj, signed_date=signed, contract_number=f"ПР-{self.number}"
        )
        contract.work_type_id = work_type_id(self.db, work_type)
        estimate, proposal = self.estimate(contract, money or {}, prepared=prepared, vat=vat)
        if unallocated is not None:
            fx.seed_unallocated_positions(
                self.db, self.factories, proposal=proposal, amounts=[gross(unallocated, vat)]
            )
        self.db.flush()
        return contract

    def estimate(self, contract, money, *, prepared=None, vat=fx.VAT_20, amendment_no=None):
        estimate = self.factories.EstimateFactory.create(
            contract=contract, amendment_no=amendment_no, data_prepared_on_date=prepared
        )
        proposal = fx.make_proposal(
            self.factories, estimate=estimate, vat_rate=vat, lot_key=f"lot-{estimate.id}"
        )
        for code, net in money.items():
            fx.seed_chapter_with_positions(
                self.db,
                self.factories,
                proposal=proposal,
                code=code,
                amounts=[gross(net, vat)],
            )
        self.db.flush()
        return estimate, proposal


def gross(net, vat) -> str:
    rate = D(0) if vat is None else vat
    return str(D(str(net)) * (100 + rate) / 100)


def proposal_of(db, contract) -> Proposal:
    return db.scalars(
        sa.select(Proposal).join(Lot).join(Estimate).where(Estimate.contract_id == contract.id)
    ).one()


@pytest.fixture
def make(db_session, factories):
    return Maker(db_session, factories)


def section(number: str, article: str | None, title: str | None = None):
    return S(number, title or f"Раздел {number}", None if article is None else f"{article}. Статья")


def sheet_items(*codes: str):
    items = []
    for index, code in enumerate(codes, 1):
        items += [section(str(index), code), W(f"Работа по разделу {index}")]
    return items


def upload(client, db, items, *, uploaded_at=UPLOADED, **form) -> int:
    db.commit()
    response = client.post(
        API, files={"file": ("Ведомость пример.xlsx", book(*items))}, data=form
    )
    assert response.status_code == 201, response.text
    sheet_id = response.json()["id"]
    set_uploaded(db, sheet_id, uploaded_at)
    return sheet_id


def set_uploaded(db, sheet_id: int, moment: dt.datetime) -> None:
    db.execute(sa.update(SheetCheck).where(SheetCheck.id == sheet_id).values(uploaded_at=moment))
    db.commit()


def read(client, sheet_id: int, **params) -> dict:
    response = client.get(f"{API}/{sheet_id}/estimate", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def listed(client) -> dict[int, dict]:
    response = client.get(API)
    assert response.status_code == 200, response.text
    return {item["id"]: item["estimate"] for item in response.json()}


def article(body: dict, code: str) -> dict:
    (found,) = (item for item in body["articles"] if item["code"] == code)
    return found


def three(make, **kwargs):
    """Три договора по статье «1»: 1000, 1500 и 2000 за м² в ценах месяца загрузки."""
    return [make.contract({"1": net}, **kwargs) for net in (1_000_000, 1_500_000, 2_000_000)]


def money(net: str, shown: str) -> dict:
    return {"net": net, "shown": shown}


# --- Порядок денег -------------------------------------------------------------


def test_each_estimate_is_netted_and_adjusted_by_its_own_date_before_the_sum(
    client, db_session, make, series
):
    """ДГП: 1 200 000 с НДС 20 % → 1 000 000 × 1.08. ДС: 610 000 с НДС 22 % → 500 000 × 1.
    Вместе 1 580 000 на 1000 м². «Сложить, потом привести» дало бы 1620."""
    first = make.contract({"1": 1_000_000}, signed=DEC_2025)
    make.estimate(first, {"1": 500_000}, prepared=DEC_2026, vat=fx.VAT_22, amendment_no=1)
    make.contract({"1": 1_000_000})
    make.contract({"1": 2_000_000})
    sheet = upload(client, db_session, sheet_items("1"), area="100")

    body = read(client, sheet)

    rates = {r["contract_id"]: r["per_sqm"] for r in article(body, "1")["rates"]}
    assert rates[first.id] == money("1580.00", "1927.60")
    assert article(body, "1")["median"] == money("1580.00", "1927.60")
    assert body["middle"] == money("158000.00", "192760.00")
    assert body["low"] == money("126400.00", "154208.00")
    assert body["high"] == money("189600.00", "231312.00")
    assert article(body, "1")["total"] == money("158000.00", "192760.00")


def test_amendment_uses_its_own_date_not_the_contract_date(client, db_session, make, series):
    """Договор декабря 2024 (×1.188), ДС декабря 2026 (×1): 1188 + 1000, а не 2376."""
    first = make.contract({"1": 1_000_000}, signed=DEC_2024)
    make.estimate(first, {"1": 1_000_000}, prepared=DEC_2026, amendment_no=1)
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    (rate,) = article(read(client, sheet), "1")["rates"]
    assert rate["per_sqm"]["net"] == "2188.00"


def test_additional_works_and_subarticles_belong_to_the_first_level(
    client, db_session, make, series
):
    contract = make.contract({"1": 600_000, "1.1": 300_000})
    db_session.add(
        EstimateAdditionalWork(
            proposal_id=proposal_of(db_session, contract).id,
            ordinal=1,
            title="Дополнительные работы",
            total_amount=D("120000"),
            work_category_id=fx.category_id(db_session, "1"),
            chapter_ref_raw="1",
            raw_line="1. Вымышленная строка сведений",
        )
    )
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    (rate,) = article(read(client, sheet), "1")["rates"]
    assert rate["per_sqm"]["net"] == "1000.00"


# --- Дыры ----------------------------------------------------------------------


def test_every_hole_is_named_and_the_rest_are_counted(client, db_session, make, series):
    three(make)
    no_area = make.contract({"1": 9_000_000}, area=None)
    no_base = make.contract({"1": 9_000_000}, vat=None)
    no_date = make.contract({"1": 9_000_000})
    make.estimate(no_date, {"1": 1_000_000}, amendment_no=1)
    no_index = make.contract({"1": 9_000_000}, signed=dt.date(2023, 5, 1))
    sheet = upload(client, db_session, sheet_items("1"), area="1000")

    body = read(client, sheet)

    assert {(s["contract_id"], s["reason"]) for s in body["skipped"]} == {
        (no_area.id, "no_area"),
        (no_base.id, "no_vat_base"),
        (no_date.id, "no_date"),
        (no_index.id, "no_index"),
    }
    assert all(s["label"].startswith("Объект пример") for s in body["skipped"])
    assert {tuple(s["years"]) for s in body["skipped"] if s["reason"] != "no_index"} == {()}
    assert article(body, "1")["contracts"] == 3
    assert article(body, "1")["median"]["net"] == "1500.00"


def test_years_without_an_index_are_named_on_the_screen_and_in_the_list(
    client, db_session, make, series
):
    """Наступил год, которого в ряду нет: из расчёта выпали все, и год назван. Год, который
    нужен только другому договору, этому не приписан."""
    recent = make.contract({"1": 1_000_000})
    old = make.contract({"1": 1_000_000}, signed=dt.date(2023, 5, 1))
    sheet = upload(
        client,
        db_session,
        sheet_items("1"),
        area="1000",
        uploaded_at=dt.datetime(2027, 1, 1, 9, 0, tzinfo=dt.UTC),
    )

    body = read(client, sheet)

    assert {s["contract_id"]: s["years"] for s in body["skipped"]} == {
        recent.id: [2027],
        old.id: [2023, 2024, 2027],
    }
    assert body["low"] is None
    assert body["missing_index_years"] == [2023, 2024, 2027]
    assert listed(client)[sheet]["missing_index_years"] == [2023, 2024, 2027]


def test_a_zero_vat_base_is_a_known_rate(client, db_session, make, series):
    three(make)
    make.contract({"1": 3_000_000}, vat=D(0))
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    body = read(client, sheet)
    assert body["skipped"] == []
    assert article(body, "1")["contracts"] == 4


@pytest.mark.parametrize("bad", ["0", "-500", "NaN", "Infinity"])
def test_a_bad_article_sum_leaves_only_that_article_out(client, db_session, make, series, bad):
    three(make)
    contract = make.contract({"3": 1_000_000})
    fx.seed_chapter_with_positions(
        db_session,
        make.factories,
        proposal=proposal_of(db_session, contract),
        code="1",
        amounts=[bad],
    )
    sheet = upload(client, db_session, sheet_items("1", "3"), area="1000")

    body = read(client, sheet)

    assert contract.id not in {r["contract_id"] for r in article(body, "1")["rates"]}
    assert [r["contract_id"] for r in article(body, "3")["rates"]] == [contract.id]
    assert body["skipped"] == []


@pytest.mark.parametrize("bad", ["NaN", "Infinity"])
def test_a_not_finite_line_drops_the_article_with_its_known_part(
    client, db_session, make, series, bad
):
    """Рядом с нечисловой строкой есть обычные деньги: их сумма — часть статьи, а не цена."""
    three(make)
    contract = make.contract({"1": 7_000_000, "3": 1_000_000})
    fx.seed_chapter_with_positions(
        db_session,
        make.factories,
        proposal=proposal_of(db_session, contract),
        code="1.1",
        amounts=[bad],
    )
    sheet = upload(client, db_session, sheet_items("1", "3"), area="1000")

    body = read(client, sheet)

    assert contract.id not in {r["contract_id"] for r in article(body, "1")["rates"]}
    assert article(body, "1")["median"]["net"] == "1500.00"
    assert [r["contract_id"] for r in article(body, "3")["rates"]] == [contract.id]

@pytest.mark.parametrize("bad", ["NaN", "Infinity"])
def test_a_contract_with_a_not_finite_sum_cannot_be_compared(
    client, db_session, make, series, bad
):
    """Знаменатель покрытия у него неполный: «100 %» было бы неправдой."""
    for _ in range(4):
        make.contract({"3": 1_000_000})
    broken = make.contract({"3": 1_000_000})
    fx.seed_unallocated_positions(
        db_session, make.factories, proposal=proposal_of(db_session, broken), amounts=[bad]
    )
    sheet = upload(client, db_session, sheet_items("3"), area="1000")

    body = read(client, sheet)

    assert broken.id in {r["contract_id"] for r in article(body, "3")["rates"]}
    errors = {r["contract_id"]: r["error"] for r in body["accuracy"]["contracts"]}
    assert errors.pop(broken.id) is None
    assert set(errors.values()) == {"0.0000"}
    assert body["accuracy"]["compared"] == 4


def test_a_contract_without_any_priced_sum_is_named(client, db_session, make, series):
    three(make)
    bare = make.contract({})
    zeros = make.contract({"1": 0})
    db_session.execute(sa.delete(Estimate).where(Estimate.contract_id == bare.id))
    sheet = upload(client, db_session, sheet_items("1"), area="1000")

    skipped = read(client, sheet)["skipped"]

    assert {(s["contract_id"], s["reason"]) for s in skipped} == {
        (bare.id, "no_estimate"),
        (zeros.id, "no_estimate"),
    }


def test_lines_without_a_price_leave_the_known_part_of_the_article(
    client, db_session, make, series
):
    contract = make.contract({})
    fx.seed_chapter_with_positions(
        db_session,
        make.factories,
        proposal=proposal_of(db_session, contract),
        code="1",
        amounts=["1200000", None],
    )
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    (rate,) = article(read(client, sheet), "1")["rates"]
    assert rate["per_sqm"]["net"] == "1000.00"


# --- Выборка -------------------------------------------------------------------


def test_contracts_of_the_sheet_object_are_left_out(client, db_session, factories, make, series):
    own = make_object(factories, 500, title="Объект ведомости")
    mine = make.contract({"1": 9_000_000}, obj=own)
    others = three(make)
    by_object = upload(client, db_session, sheet_items("1"), object_id=own.id)
    by_area = upload(client, db_session, sheet_items("1"), area="500")

    body = read(client, by_object)
    assert {r["contract_id"] for r in article(body, "1")["rates"]} == {c.id for c in others}
    assert body["area"] == "500"
    assert body["middle"]["net"] == "750000.00"
    assert {r["contract_id"] for r in article(read(client, by_area), "1")["rates"]} == {
        mine.id,
        *(c.id for c in others),
    }


def test_only_general_contracting_takes_part(client, db_session, make, series):
    three(make)
    make.contract({"1": 9_000_000}, work_type="Вымышленные фасады")
    make.contract({"1": 9_000_000}).work_type_id = None
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    assert article(read(client, sheet), "1")["contracts"] == 3


def test_labels_tell_two_contracts_of_one_object_apart(
    client, db_session, factories, make, series
):
    twice = make_object(factories, 1000, title="Объект дважды")
    make.contract({"1": 1_000_000}, obj=twice)
    make.contract({"1": 1_000_000}, obj=twice)
    make.contract({"1": 1_000_000})
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    labels = [p["label"] for p in read(client, sheet)["points"]]
    assert labels == ["Объект дважды, ПР-1", "Объект дважды, ПР-2", "Объект пример 3"]


# --- Нет расчёта ---------------------------------------------------------------


def _no_numbers(body: dict) -> None:
    assert (body["middle"], body["low"], body["high"], body["middle_per_sqm"]) == (None,) * 4
    assert (body["articles"], body["points"], body["skipped"]) == ([], [], [])
    assert body["accuracy"] is None and body["is_full"] is False


def test_no_area_answers_200_with_the_reason(client, db_session, factories, make, series):
    three(make)
    bare = make_object(factories, None, title="Объект без площади")
    for form in ({}, {"object_id": bare.id}):
        sheet = upload(client, db_session, sheet_items("1"), **form)
        body = read(client, sheet)
        assert body["reason"] == "no_area"
        assert body["series"]["id"] == series
        _no_numbers(body)
        assert listed(client)[sheet]["reason"] == "no_area"
        assert listed(client)[sheet]["low"] is None


def test_no_work_type_answers_200_with_the_reason(client, db_session, make, series, monkeypatch):
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    monkeypatch.setattr(settings, "SHEET_ESTIMATE_WORK_TYPE", "Нет такого вида")
    body = read(client, sheet)
    assert body["reason"] == "no_work_type"
    _no_numbers(body)


def test_no_active_series_answers_200_with_the_reason(client, db_session, make, series):
    three(make)
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    db_session.execute(sa.update(InflationSeries).values(is_active=False))
    db_session.commit()
    body = read(client, sheet)
    assert (body["reason"], body["series"], body["series_options"]) == ("no_series", None, [])
    _no_numbers(body)


def test_default_series_is_the_first_active_and_archived_is_not_offered(
    client, db_session, make, series
):
    three(make, signed=DEC_2025)
    second = fx.series_with_years(db_session, "Второй ряд", {2026: "1.30"})
    archived = fx.series_with_years(db_session, "Архивный ряд", {2026: "1.50"})
    db_session.get(InflationSeries, archived).is_active = False
    sheet = upload(client, db_session, sheet_items("1"), area="1000")

    body = read(client, sheet)
    assert crud_estimate.default_series_id(db_session) == series
    assert body["series"]["id"] == series
    assert [s["id"] for s in body["series_options"]] == [series, second]
    assert body["middle"]["net"] == "1620000.00"

    other = read(client, sheet, series_id=second)
    assert other["series"] == {"id": second, "name": "Второй ряд", "note": None}
    assert other["middle"]["net"] == "1950000.00"


def test_unknown_series_is_404(client, db_session, series):
    sheet = upload(client, db_session, sheet_items("1"), area="1000")
    response = client.get(f"{API}/{sheet}/estimate", params={"series_id": 10**9})
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "series_not_found"


def test_unknown_sheet_is_404(client):
    response = client.get(f"{API}/123456/estimate")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "not_found"


# --- Месяц ---------------------------------------------------------------------


def test_the_month_is_the_upload_month_in_the_business_zone(client, db_session, make, series):
    """30 ноября 22:00 UTC — в Москве уже декабрь."""
    three(make, signed=DEC_2025)
    sheet = upload(
        client,
        db_session,
        sheet_items("1"),
        area="1000",
        uploaded_at=dt.datetime(2026, 11, 30, 22, 0, tzinfo=dt.UTC),
    )
    body = read(client, sheet)
    assert body["month"] == "2026-12"
    assert body["middle"]["net"] == "1620000.00"


def test_replacing_the_file_moves_the_month(client, db_session, make, series):
    three(make, signed=DEC_2025)
    sheet = upload(
        client,
        db_session,
        sheet_items("1"),
        area="1000",
        uploaded_at=dt.datetime(2025, 12, 5, tzinfo=dt.UTC),
    )
    assert read(client, sheet)["month"] == "2025-12"
    response = client.put(
        f"{API}/{sheet}/file",
        files={"file": ("Ведомость пример.xlsx", book(*sheet_items("1")))},
        data={"revision": 1},
    )
    assert response.status_code == 200, response.text
    uploaded = db_session.scalar(sa.select(SheetCheck.uploaded_at).where(SheetCheck.id == sheet))
    now = uploaded.astimezone(dt.timezone(dt.timedelta(hours=3)))
    assert read(client, sheet)["month"] == f"{now.year:04d}-{now.month:02d}"
    assert read(client, sheet)["month"] != "2025-12"


# --- Ведомость -----------------------------------------------------------------


def test_sheet_articles_are_first_levels_in_classifier_order(client, db_session, make, series):
    sample = {"1": 1_000_000, "4": 2_000_000, "2": 3_000_000}
    for _ in range(3):
        make.contract(sample)
    items = [
        section("1", "4.1"),
        W("Работа А"),
        section("2", "2"),
        W("Работа Б"),
        section("3", "1.1"),
        W("Работа В"),
        section("4", "7"),
        W("Работа Г"),
    ]
    sheet = upload(client, db_session, items, area="1000")

    body = read(client, sheet)

    assert [a["code"] for a in body["articles"]] == ["1", "2", "4", "7"]
    assert article(body, "4")["title"] == "Конструктивные решения"
    assert article(body, "2")["reason"] == "excluded"
    assert article(body, "2")["median"] is None and article(body, "2")["total"] is None
    assert (article(body, "7")["reason"], article(body, "7")["contracts"]) == ("few_contracts", 0)
    assert (body["counted"], body["total"], body["is_full"]) == (2, 4, False)
    assert body["middle"]["net"] == "3000000.00"
    assert body["middle_per_sqm"]["net"] == "3000.00"


def test_sections_without_article_make_the_estimate_partial(
    client, db_session, make, series
):
    """Считаются разделы с собственными работами, над которыми нет ни одной статьи. Деньги
    раздела под статьёй уже в её медиане; обёртка без своих работ не считается."""
    three(make)
    full = [
        section("1", None, "Фиксированная часть"),
        section("1.1", "1"),
        W("Работа А"),
        section("1.1.1", None, "Уборка площадки"),
        W("Работа Б"),
    ]
    sheet = upload(client, db_session, full, area="1000")
    body = read(client, sheet)
    assert (body["sections_without_article"], body["is_full"]) == (0, True)

    bare = [
        section("1", "1"),
        W("Работа А"),
        section("2", None, "Прочий раздел"),
        W("Работа В"),
        W("Работа Г"),
        section("2.1", None, "Вложенный раздел"),
        W("Работа Д"),
    ]
    sheet = upload(client, db_session, bare, area="1000")
    body = read(client, sheet)
    assert (body["sections_without_article"], body["is_full"]) == (2, False)
    assert listed(client)[sheet]["sections_without_article"] == 2


def test_a_sheet_without_articles_has_no_sum(client, db_session, make, series):
    three(make)
    sheet = upload(client, db_session, [W("Работа без раздела")], area="1000")
    body = read(client, sheet)
    assert (body["reason"], body["middle"], body["total"]) == (None, None, 0)
    assert body["is_full"] is False and body["sections_without_article"] == 1


# --- Состав ответа и список ----------------------------------------------------


def _amounts(node, path=()):
    """Все денежные пары ответа."""
    if isinstance(node, dict):
        if set(node) == {"net", "shown"}:
            yield path, node
        else:
            for key, value in node.items():
                yield from _amounts(value, (*path, key))
    elif isinstance(node, list):
        for value in node:
            yield from _amounts(value, path)


def test_every_amount_is_a_net_and_shown_pair_at_one_rate(client, db_session, make, series):
    for net in (1_234_567, 2_345_678, 3_456_789):
        make.contract({"1": net, "3": net // 7}, area=777)
    make.contract({"1": 500_000}, unallocated=9_000_000)
    sheet = upload(client, db_session, sheet_items("1", "3"), area="333.3")

    body = read(client, sheet)

    amounts = list(_amounts(body))
    assert {path for path, _ in amounts} == {
        ("middle",),
        ("low",),
        ("high",),
        ("middle_per_sqm",),
        ("articles", "median"),
        ("articles", "total"),
        ("articles", "rates", "per_sqm"),
        ("points", "per_sqm"),
    }
    for _, pair in amounts:
        assert isinstance(pair["net"], str) and isinstance(pair["shown"], str)
        assert abs(D(pair["shown"]) - D(pair["net"]) * D("1.22")) <= D("0.02")
    assert body["vat_rate"] == "22"
    assert body["month"] == "2026-12"
    # Договор, которого проверка точности не берёт, остаётся на шкале.
    (far,) = (r for r in body["accuracy"]["contracts"] if r["error"] is None)
    assert far["coverage"] == "0.0526"
    assert far["contract_id"] in {p["contract_id"] for p in body["points"]}
    (point,) = (p for p in body["points"] if p["contract_id"] == far["contract_id"])
    assert point["missing"] == ["3"]


def test_accuracy_counts_only_comparable_contracts(client, db_session, make, series):
    for net in (1_000_000, 1_000_000, 1_000_000, 2_000_000):
        make.contract({"1": net})
    make.contract({"1": 100}, unallocated=1_000_000)
    sheet = upload(client, db_session, sheet_items("1"), area="1000")

    accuracy = read(client, sheet)["accuracy"]

    # Три по 1000 прогнозируются ровно, договор по 2000 — 1000, ошибка −50 %.
    assert (accuracy["compared"], accuracy["within"], accuracy["limit"]) == (4, 3, "0.2")
    errors = [r["error"] for r in accuracy["contracts"]]
    assert errors == ["0.0000", "0.0000", "0.0000", "-0.5000", None]


@pytest.mark.parametrize(
    ("own", "others", "printed"),
    [
        (1_000_000, 1_200_004, "0.2001"),  # больше 20 % — печатается больше 20 %
        (1_000_000, 799_996, "-0.2001"),
        (1_000_000, 1_200_000, "0.2000"),
        (1_000_001, 1_000_000, "0.0000"),  # без «-0»
    ],
)
def test_the_printed_error_does_not_round_across_the_limit(
    client, db_session, make, series, own, others, printed
):
    first = make.contract({"1": own})
    for _ in range(3):
        make.contract({"1": others})
    sheet = upload(client, db_session, sheet_items("1"), area="1000")

    accuracy = read(client, sheet)["accuracy"]

    errors = {r["contract_id"]: r["error"] for r in accuracy["contracts"]}
    assert errors[first.id] == printed


def test_coverage_below_the_limit_is_printed_below_it(client, db_session, make, series):
    first = make.contract({"1": 79_996}, unallocated=20_004)
    for _ in range(3):
        make.contract({"1": 79_996})
    sheet = upload(client, db_session, sheet_items("1"), area="1000")

    accuracy = read(client, sheet)["accuracy"]

    (item,) = (r for r in accuracy["contracts"] if r["contract_id"] == first.id)
    assert (item["coverage"], item["error"]) == ("0.7999", None)


def test_the_list_shows_the_same_range_as_the_screen(client, db_session, factories, make, series):
    own = make_object(factories, 500, title="Объект ведомости")
    make.contract({"1": 9_000_000}, obj=own)
    for net in (1_000_000, 1_500_000, 2_000_000):
        make.contract({"1": net}, signed=DEC_2025)
    by_object = upload(client, db_session, sheet_items("1", "7"), object_id=own.id)
    by_area = upload(
        client,
        db_session,
        sheet_items("1"),
        area="200",
        uploaded_at=dt.datetime(2025, 12, 1, tzinfo=dt.UTC),
    )

    rows = listed(client)

    for sheet in (by_object, by_area):
        body = read(client, sheet)
        for key in (
            "reason",
            "month",
            "vat_rate",
            "low",
            "high",
            "counted",
            "total",
            "sections_without_article",
            "is_full",
            "missing_index_years",
        ):
            assert rows[sheet][key] == body[key], key
        assert rows[sheet]["series"] == {"id": series, "name": "Вымышленный ряд"}
    assert rows[by_object]["low"] != rows[by_area]["low"]
    assert rows[by_area]["month"] == "2025-12"


def test_every_input_change_reaches_the_screen_and_the_list_alike(
    client, db_session, factories, make, series
):
    """Индекс ряда, база НДС сметы, новое ДС, площади договора и ведомости: после каждой
    правки оба адреса отдают новую середину. Договоры декабря 2025, множитель 1.08."""
    own = make_object(factories, 100, title="Объект ведомости")
    contracts = three(make, signed=DEC_2025)
    sheet = upload(client, db_session, sheet_items("1"), object_id=own.id)

    def low() -> str:
        db_session.commit()
        screen, row = read(client, sheet), listed(client)[sheet]
        assert (row["low"], row["high"]) == (screen["low"], screen["high"])
        return screen["low"]["net"]

    assert low() == "129600.00"  # 1500 × 1.08 × 100 × 0.8

    db_session.execute(
        sa.update(InflationIndexValue)
        .where(InflationIndexValue.series_id == series, InflationIndexValue.year == 2026)
        .values(coefficient=D("1.20"))
    )
    assert low() == "144000.00"

    middle = contracts[1]
    db_session.execute(
        sa.update(Estimate)
        .where(Estimate.contract_id == middle.id)
        .values(vat_rate_base_override=D(0))
    )
    assert low() == "172800.00"  # 1 800 000 без вычета НДС

    make.estimate(middle, {"1": 40_000}, prepared=DEC_2026, amendment_no=1)
    assert low() == "176000.00"  # 1800 × 1.20 + 40

    middle.object.area_aboveground_sp = D(1100)
    assert low() == "160000.00"  # 2 200 000 / 1100

    own.area_aboveground_sp = D(50)
    assert low() == "80000.00"


def test_fifty_sheets_read_once_and_price_once_per_month(
    client, db_session, factories, make, series, monkeypatch
):
    own = make_object(factories, 500, title="Объект ведомости")
    make.contract({"1": 9_000_000}, obj=own)
    three(make)
    db_session.commit()
    first = upload(client, db_session, sheet_items("1"), area="100")
    template = db_session.get(SheetCheck, first)
    columns = [c.name for c in SheetCheck.__table__.columns if c.name not in ("id", "created_at")]
    values = {name: getattr(template, name) for name in columns}
    for index in range(49):
        target = {"object_id": own.id, "area_manual": None} if index % 2 else {}
        month = UPLOADED if index % 3 else dt.datetime(2025, 12, 1, tzinfo=dt.UTC)
        db_session.add(
            SheetCheck(**(values | target | {"uploaded_at": month, "file_key": f"k{index}"}))
        )
    db_session.commit()
    reads, months = [], []
    real_load, real_price = crud_estimate.load_source, crud_estimate.price

    def load(db, *, series_id):
        reads.append(series_id)
        return real_load(db, series_id=series_id)

    def priced(source, target):
        months.append(target)
        return real_price(source, target)

    monkeypatch.setattr(crud_estimate, "load_source", load)
    monkeypatch.setattr(crud_estimate, "price", priced)

    rows = listed(client)

    assert len(rows) == 50
    assert reads == [series]
    assert sorted(months) == [YearMonth(2025, 12), YearMonth(2026, 12)]


def test_load_rates_divides_by_the_total_area_and_skips_the_excluded_object(
    db_session, factories, make, series
):
    own = make_object(factories, 1000)
    make.contract({"1": 9_000_000}, obj=own)
    other = make.contract({"1": 3_000_000}, area=1500, signed=DEC_2025, unallocated=1_500)

    rates, skipped = crud_estimate.load_rates(
        db_session, series_id=series, target=YearMonth(2026, 12), exclude_object_id=own.id
    )

    assert skipped == ()
    (found,) = rates
    assert found.contract_id == other.id
    assert found.per_sqm == {"1": D(2160), "": D("1.08")}
