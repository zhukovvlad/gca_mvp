"""Виды разделов и подтверждения по HTTP и поля разделов в ответах «КП против нашей цены».

Данные вымышленные. Сцена — из `test_section_scene`: тендер нулевого цикла, вид «Вид Р» на
статье `R` (единица м², сверка — семья сцены), КП с НДС 20 %, договоры без НДС.
"""
from __future__ import annotations

import datetime as dt
import threading
from decimal import Decimal

import pytest
import sqlalchemy as sa

from config import settings
from crud.our_price import build_offer_view, build_round_view
from models import (
    Estimate,
    PositionItem,
    SectionConfirmation,
    SectionKind,
    SectionKindFamily,
    SectionVolumeAttempt,
    SectionVolumeRequest,
    WorkCategory,
    WorkFamily,
)
from services import section_kinds as kinds_service
from services.section_volume_runner import enqueue_missing
from tests.comparison_fixtures import series_with_years
from tests.integration.test_our_price_load import World, count_statements
from tests.integration.test_our_price_round_api import Stage, _participant
from tests.integration.test_section_kinds_schema import (
    _link,
    _seed_family,
    _unit_id,
    _work_type,
)
from tests.integration.test_section_scene import KIND, Sections

D = Decimal
API = "/api/v1/section-kinds"


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def sections(world, stage, db_session, factories):
    return Sections(world, stage, db_session, factories)


def _get(client, url, **params) -> dict:
    response = client.get(url, params=params or None)
    assert response.status_code == 200, response.text
    return response.json()


def _base(s) -> str:
    return f"/api/v1/tenders/{s.stage.tender.id}/rounds/{s.round.id}/our-price"


def _offer(client, s, part, **params) -> dict:
    s.db.flush()
    return _get(client, f"{_base(s)}/offers/{part.offer.id}", **params)


def _round(client, s, **params) -> dict:
    s.db.flush()
    return _get(client, _base(s), **params)


def _line(client, s, part, item, **params) -> dict:
    return _get(client, f"{_base(s)}/offers/{part.offer.id}/lines/{item.id}", **params)


def _window(client, s, kind=None) -> dict:
    s.db.flush()
    return _get(
        client, f"{API}/{(kind or s.kind).id}/estimates",
        tender_id=s.stage.tender.id, round_id=s.round.id,
    )


def _entry(window: dict, part_or_contract) -> dict:
    estimate_id = getattr(part_or_contract, "estimate_id_", None) or part_or_contract.estimate.id
    (found,) = (e for e in window["estimates"] if e["estimate_id"] == estimate_id)
    return found


def _rows(body: dict, kind_of_row: str) -> list[dict]:
    return [row for row in body["section_rows"] if row["type"] == kind_of_row]


def _kind_row(body: dict) -> dict:
    (row,) = _rows(body, "kind")
    return row


def _put_volume(client, s, part, *, source="manual", volume="100", mark=None):
    s.db.commit()
    estimate_id = getattr(part, "estimate_id_", None) or part.estimate.id
    if mark is None:
        mark = _entry(_window(client, s), part)["fingerprint"]["volume"]
    return client.put(
        f"{API}/{s.kind.id}/estimates/{estimate_id}/volume",
        json={"source": source, "volume": volume, "fingerprint": mark},
    )


def _put_price(client, s, part, *, place="inside", mark=None):
    s.db.commit()
    if mark is None:
        mark = _entry(_window(client, s), part)["fingerprint"]["price"]
    return client.put(
        f"{API}/{s.kind.id}/estimates/{part.estimate.id}/price",
        json={"place": place, "fingerprint": mark},
    )


def _code(response) -> tuple[int, str]:
    return response.status_code, response.json()["detail"]["code"]


def _confirmation_count(db) -> int:
    return db.execute(sa.select(sa.func.count()).select_from(SectionConfirmation)).scalar_one()


def _category(db, code: str, title: str, parent=None) -> WorkCategory:
    top = db.execute(sa.select(sa.func.max(WorkCategory.sort_order))).scalar_one()
    row = WorkCategory(
        code=code, title=title, sort_order=top + 1,
        parent_id=None if parent is None else parent.id,
    )
    db.add(row)
    db.flush()
    return row


# ---------------------------------------------------------------------------
#  Форма
# ---------------------------------------------------------------------------


def test_section_rows_cover_every_line_of_the_root_exactly_once(
    admin_client, sections, world, db_session
):
    jet = world.family("Семья вынесенная")[0]
    root = _category(db_session, "77", "Котлован вымышленный")
    walls = _category(db_session, "77.2", "Стены", root)
    plain = _category(db_session, "77.1", "Сваи без вида", root)
    deeper = _category(db_session, "77.2.1", "Стены, деталь", walls)
    sections.stage.cats.update(X=root, W=walls, P=plain, Q=deeper)
    kind = sections.add_kind("W", "Вид стены", excluded=(jet,))
    sections.contract()
    part = sections.kp("Подрядчик А", ())
    part.rows = [
        sections.row(part.proposal, "1200", "50", cat="W"),
        sections.row(part.proposal, "1200", "50", cat="Q"),
        sections.row(part.proposal, "600", "10", cat="W", family=jet, title="Струйная вынесенная"),
        sections.row(part.proposal, "240", "10", cat="P"),
        sections.row(part.proposal, "120", "10", cat="X"),
    ]
    sections.answer()

    body = _offer(admin_client, sections, part)

    rows = body["section_rows"]
    assert [(r["type"], r["work_category_id"]) for r in rows] == [
        ("article", root.id), ("kind", walls.id), ("rest", walls.id), ("article", plain.id),
    ]
    assert {r["root_id"] for r in rows} == {root.id}
    assert rows[1]["key"] == f"kind:{kind.id}" and rows[1]["code"] == "77.2"
    assert rows[2]["title"] == "Остальное статьи"
    covered = [line_id for r in rows for line_id in r["line_ids"]]
    assert sorted(covered) == sorted(item.id for item in part.rows)
    # все строки корня при НДС 20 %: (60000 + 60000 + 6000 + 2400 + 1200) / 1.2
    assert [D(r["net_total"]["net"]) for r in rows] == [D(1000), D(100000), D(5000), D(2000)]
    assert sum(D(r["net_total"]["net"]) for r in rows) == sum(
        D(line["kp"]["total"]["net"]) for line in body["lines"] if line["article_id"] == root.id
    )
    assert (rows[0]["request_status"], rows[0]["request_id"]) == (None, None)


def test_without_kinds_there_are_no_section_keys(admin_client, sections, db_session):
    sections.contract()
    part = sections.kp("Подрядчик А")
    db_session.execute(sa.delete(SectionKindFamily))
    db_session.execute(sa.delete(SectionKind))

    offer = _offer(admin_client, sections, part)
    round_ = _round(admin_client, sections)
    line = _line(admin_client, sections, part, part.rows[0])

    for body in (offer, round_):
        assert "section_rows" not in body and "section_requests" not in body
        assert "compared_sections" not in _participant(body, part)["totals"]
    for article in (*offer["articles"], offer["total"]):
        assert "ours_class_median" not in article and "ours_class_contracts" not in article
        assert "ours_class_median_pct" not in article
    assert all("section" not in row for row in (*offer["lines"], line["line"]))


def test_line_carries_its_section(admin_client, sections, world, db_session):
    jet = world.family("Семья вынесенная")[0]
    _link(db_session, sections.kind, jet, "excluded")
    sections.contract()
    part = sections.kp("Подрядчик А")
    part.rows.append(
        sections.row(part.proposal, "600", "10", family=jet, title="Струйная вынесенная")
    )
    sections.answer()

    expected = {"kind_id": sections.kind.id, "compared": True}
    by_id = {row["position_item_id"]: row for row in _offer(admin_client, sections, part)["lines"]}
    assert by_id[part.rows[0].id]["section"] == expected
    assert by_id[part.rows[2].id]["section"] is None
    assert _line(admin_client, sections, part, part.rows[0])["line"]["section"] == expected
    assert _line(admin_client, sections, part, part.rows[2])["line"]["section"] is None


# ---------------------------------------------------------------------------
#  Деньги
# ---------------------------------------------------------------------------


def _titled(sections_, proposal, price, qty, *, family, title):
    """Строка с неповторимым наименованием: каталог не принимает двух одинаковых."""
    sections_.world._n += 1
    return sections_.row(
        proposal, price, qty, family=family, title=f"{title} {sections_.world._n}"
    )


def _money_scene(sections_, world, db, *, price: int, other: int):
    """Раздел из семьи сверки и второй семьи, вынесенная строка; второй участник (НДС 10 %)
    и один договор без НДС. `price`, `other` — брутто за единицу у КП."""
    jet = world.family("Семья вынесенная")[0]
    second = world.family("Семья армирования")[0]
    _link(db, sections_.kind, jet, "excluded")
    def rows_of(proposal, price, qty, *, family, title):
        return _titled(sections_, proposal, price, qty, family=family, title=title)

    contract = sections_.contract()
    rows_of(contract.proposal_, "100", "100", family=second, title="Каркас вынесенная (состав)")
    rows_of(contract.proposal_, "400", "10", family=jet, title="Струйная вынесенная")
    db.get(Estimate, contract.estimate_id_).data_prepared_on_date = dt.date(2026, 7, 1)
    part = sections_.kp("Подрядчик А", ((str(price), "50"), (str(price), "50")))
    part.rows += [
        rows_of(part.proposal, str(other), "100", family=second, title="Каркас вынесенная (состав)"),
        rows_of(part.proposal, "600", "10", family=jet, title="Струйная вынесенная"),
    ]
    peer = sections_.kp("Подрядчик Б", (("1100", "50"), ("1100", "50")), vat=D("10"))
    rows_of(peer.proposal, "110", "100", family=second, title="Каркас вынесенная (состав)")
    sections_.answer()
    return contract, part, peer


def _check_pair(pair: dict, net, rate: str) -> None:
    net = D(str(net))
    assert D(pair["net"]) == pytest.approx(net, abs=D("0.01")), pair
    assert D(pair["shown"]) == pytest.approx(net * (1 + D(rate) / 100), abs=D("0.01")), pair


@pytest.mark.parametrize("single", [None, "22"])
def test_every_money_field_is_a_net_and_shown_pair(
    admin_client, sections, world, db_session, single
):
    # КП: 1440 * 100 / 1.2 = 120000 по сверке, 240 * 100 / 1.2 = 20000 по каркасу,
    # вынесенная 5000; договор: 100000 + 10000 за 100 единиц и вынесенная 4000
    _, part, _ = _money_scene(sections, world, db_session, price=1440, other=240)
    rate = single or "20"
    body = _offer(admin_client, sections, part, **({} if single is None else {"single_rate": single}))

    row = _kind_row(body)
    assert row["compared"] and row["history"]["objects"] == 1
    _check_pair(row["net_total"], 140000, rate)
    _check_pair(row["unit_price"], 1400, rate)
    _check_pair(row["with_excluded_unit_price"], 1450, rate)
    _check_pair(row["over_lowest"], 30000, rate)
    _check_pair(row["over_freshest"], 30000, rate)
    assert row["below"] is None
    for field in ("min", "max", "median"):
        _check_pair(row["history"][field], 1100, rate)
    (contract,) = row["history"]["contracts"]
    _check_pair(contract["rate"], 1100, rate)
    _check_pair(row["excluded"]["net_total"], 5000, rate)
    _check_pair(row["excluded"]["families"][0]["net_total"], 5000, rate)
    check, frame = row["parts"]
    _check_pair(check["kp"]["amount"], 120000, rate)
    _check_pair(check["peers"]["amount"], 100000, rate)
    _check_pair(check["contracts"]["amount"], 100000, rate)
    _check_pair(check["unit_price"], 1200, rate)
    _check_pair(frame["kp"]["amount"], 20000, rate)
    _check_pair(frame["peers"]["amount"], 10000, rate)
    _check_pair(frame["contracts"]["amount"], 10000, rate)
    assert (check["kp"]["share"], frame["kp"]["share"]) == ("85.7", "14.3")
    assert (check["contracts"]["share"], frame["contracts"]["share"]) == ("90.9", "9.1")
    assert (check["peers"]["share"], frame["peers"]["share"]) == ("90.9", "9.1")
    assert (check["volume"], check["unit_code"], check["missing"]) == ("100", "M2", False)
    totals = row["lines_totals"]
    _check_pair(totals["over_lowest"], 30000, rate)
    _check_pair(totals["over_freshest"], 30000, rate)
    _check_pair(totals["comparable_amount"], 140000, rate)
    assert totals["compared_sections"] == 1 and totals["compared_section_lines"] == 3
    (rest,) = _rows(body, "rest")
    _check_pair(rest["net_total"], 5000, rate)
    # статья R договора: (100000 + 10000 + 4000) на 1000 м²
    for article in (body["total"], *[a for a in body["articles"]]):
        _check_pair(article["ours_class_median"], 114, rate)
        assert article["ours_class_contracts"] == 1
        # КП: (120000 + 20000 + 5000) на 1000 м² против 114; от ставки показа не зависит
        assert article["ours_class_median_pct"] == "27.2"
    assert (check["volume_reason"], frame["volume_reason"]) == (None, None)
    assert (row["peers_median_volume"], row["median_pct"]) == ("100", "27.3")
    assert [(b["thickness_mm"], b["thickness_from"]) for b in row["basis"]] == [(None, None)] * 2


def test_inflation_reaches_the_contract_sums_of_the_parts(
    admin_client, sections, world, db_session
):
    # ставка договора 1100 июня 2025 против этапа августа 2026: 4 в степени 6/12 — вдвое
    contract, part, _ = _money_scene(sections, world, db_session, price=1440, other=240)
    db_session.get(Estimate, contract.estimate_id_).data_prepared_on_date = dt.date(2025, 6, 1)
    series = series_with_years(db_session, "Ряд вымышленный", {2025: "4", 2026: "1"})

    row = _kind_row(_offer(admin_client, sections, part, inflation_series_id=series))

    assert D(row["history"]["median"]["net"]) == D(2200)
    check, frame = row["parts"]
    _check_pair(check["contracts"]["amount"], 200000, "20")
    _check_pair(frame["contracts"]["amount"], 20000, "20")
    _check_pair(check["kp"]["amount"], 120000, "20")
    _check_pair(check["peers"]["amount"], 100000, "20")
    assert check["contracts"]["share"] == "90.9"


def test_section_below_the_lowest_is_negative(admin_client, sections, world, db_session):
    # 960 * 100 / 1.2 + 240 * 100 / 1.2 = 100000 за 100 единиц против 1100
    _, part, _ = _money_scene(sections, world, db_session, price=960, other=240)

    row = _kind_row(_offer(admin_client, sections, part, single_rate="22"))

    _check_pair(row["below"], -10000, "22")
    _check_pair(row["over_lowest"], 0, "22")


@pytest.mark.parametrize("single", [None, "22"])
def test_unknown_kp_base_hides_money_and_keeps_volumes(
    admin_client, sections, world, db_session, single
):
    sections.contract()
    part = sections.kp("Подрядчик А", vat=None)
    sections.answer()

    body = _offer(admin_client, sections, part, **({} if single is None else {"single_rate": single}))

    row = _kind_row(body)
    for field in (
        "net_total", "unit_price", "with_excluded_unit_price", "over_lowest", "over_freshest",
        "below", "lines_totals", "median_pct",
    ):
        assert row[field] is None, field
    assert (row["volume"], row["check_volume"], row["reason"]) == ("100", "100", "unknown_vat_base")
    median = row["history"]["median"]
    assert D(median["net"]) == D(1000)
    if single is None:
        assert median["shown"] is None
    else:
        assert D(median["shown"]) == D(1220)
    assert row["parts"] is None
    for article in (body["total"], *body["articles"]):
        assert article["ours_class_median"] is not None
        assert article["ours_class_median_pct"] is None


def test_basis_says_where_the_thickness_was_read(admin_client, sections, db_session):
    sections.kind.divisor = "thickness"
    sections.contract()
    part = sections.kp("Подрядчик А")
    cubes = _unit_id(db_session, "M3")
    for item, title in zip(part.rows, ("Бетон стены", "Бетон стены 800 мм"), strict=True):
        item.unit_id, item.job_title_in_proposal = cubes, title
    sections.stage.chapter(part.proposal, "R").job_title_in_proposal = "Стена 600 мм"
    sections.enqueue()
    request = db_session.execute(
        sa.select(SectionVolumeRequest).where(
            SectionVolumeRequest.body["messages"][0]["content"].astext.contains("Стена 600 мм")
        )
    ).scalar_one()
    groups = [
        {"row": 1, "thickness_mm": 600, "thickness_from": "раздел S1"},
        {"row": 2, "thickness_mm": 800, "thickness_from": "строка 2"},
    ]
    request.answer = {
        "sections": {"S1": KIND},
        "kinds": {KIND: {"groups": groups, "reason": "строки"}},
    }
    request.status = "done"
    db_session.commit()

    basis = _kind_row(_offer(admin_client, sections, part))["basis"]

    assert [(b["thickness_mm"], b["thickness_from"]) for b in basis] == [
        (600, "chapter"), (800, "row"),
    ]


# ---------------------------------------------------------------------------
#  Права
# ---------------------------------------------------------------------------


def _write_routes(kind_id=1):
    base = f"{API}/{kind_id}"
    return [
        ("post", f"{base}/preview", {}),
        ("put", base, {"version": 1}),
        ("put", f"{base}/estimates/1/volume", {"source": "manual", "fingerprint": "x"}),
        ("put", f"{base}/estimates/1/price", {"place": "inside", "fingerprint": "x"}),
        ("delete", f"{base}/estimates/1/volume", None),
        ("post", f"{API}/requests/1/retry", None),
        ("post", f"{API}/requests/1/release", None),
        ("get", f"{API}/requests/1", None),
    ]


def _call(client, method, url, body):
    return client.request(method.upper(), url, json=body)


def test_member_reads_but_does_not_write(member_client, sections):
    sections.contract()
    part = sections.kp("Подрядчик А")
    sections.answer()

    assert [k["title"] for k in _get(member_client, API)] == [KIND]
    assert _window(member_client, sections)["estimates"]
    assert _offer(member_client, sections, part)["section_rows"]
    for method, url, body in _write_routes(sections.kind.id):
        assert _call(member_client, method, url, body).status_code == 403, (method, url)
    assert _confirmation_count(sections.db) == 0


@pytest.mark.parametrize(("method", "url", "body"), [*_write_routes(), ("get", API, None)])
def test_without_login_every_route_is_closed(anon_client, method, url, body):
    assert _call(anon_client, method, url, body).status_code == 401


# ---------------------------------------------------------------------------
#  Правка вида
# ---------------------------------------------------------------------------


def _kind_state(db, kind_id):
    db.expire_all()
    kind = db.get(SectionKind, kind_id)
    links = db.execute(
        sa.select(SectionKindFamily.family_id, SectionKindFamily.role)
        .where(SectionKindFamily.kind_id == kind_id)
        .order_by(SectionKindFamily.family_id)
    ).all()
    return kind.version, kind.description, kind.unit_label, kind.unit_id, [tuple(x) for x in links]


def _put_kind(client, s, **body):
    s.db.commit()
    body.setdefault("version", _kind_state(s.db, s.kind.id)[0])
    return client.put(f"{API}/{s.kind.id}", json=body)


def test_stale_version_is_refused_and_writes_nothing(admin_client, sections, db_session):
    db_session.commit()
    before = _kind_state(db_session, sections.kind.id)

    response = _put_kind(admin_client, sections, description="Новое", version=before[0] + 1)

    assert _code(response) == (409, "kind_changed")
    assert _kind_state(db_session, sections.kind.id) == before


def test_update_saves_families_unit_and_version(admin_client, sections, world, db_session):
    jet = world.family("Семья вынесенная")[0]
    cubes = _seed_family(db_session, "Семья кубов", "M3")

    response = _put_kind(
        admin_client, sections,
        description="  Новое описание ", unit_id=_unit_id(db_session, "M3"), unit_label="м³",
        check_families=[cubes.id], excluded_families=[jet.id],
    )

    assert response.status_code == 200, response.text
    view = response.json()
    assert (view["version"], view["description"], view["unit_code"]) == (2, "Новое описание", "M3")
    assert [f["id"] for f in view["check_families"]] == [cubes.id]
    assert [f["id"] for f in view["excluded_families"]] == [jet.id]
    assert db_session.get(SectionKind, sections.kind.id).updated_by == admin_client.user.id


@pytest.mark.parametrize(
    ("case", "code"),
    [
        ("unit", "family_unit_mismatch"),
        ("unit_of_kind", "family_unit_mismatch"),
        ("archived", "family_inactive"),
        ("draft", "family_inactive"),
        ("missing", "family_inactive"),
        ("both", "family_role_conflict"),
        ("both_with_saved", "family_role_conflict"),
        ("description", "empty_text"),
        ("no_unit", "unit_unknown"),
    ],
)
def test_refused_edit_writes_nothing(admin_client, sections, db_session, case, code):
    own = sections.stage.family.id
    body = {
        "unit": lambda: {"check_families": [_seed_family(db_session, "Кубы", "M3").id]},
        # единицу вида меняют, а семья сверки остаётся в прежней
        "unit_of_kind": lambda: {"unit_id": _unit_id(db_session, "M3")},
        "archived": lambda: {
            "excluded_families": [_seed_family(db_session, "Арх", "M2", status="archived").id]
        },
        "draft": lambda: {
            "check_families": [_seed_family(db_session, "Черн", "M2", status="draft").id]
        },
        "missing": lambda: {"excluded_families": [999999]},
        "both": lambda: {"check_families": [own], "excluded_families": [own]},
        "both_with_saved": lambda: {"excluded_families": [own]},
        "description": lambda: {"description": "  "},
        "no_unit": lambda: {"unit_id": 999999},
    }[case]()
    db_session.commit()
    before = _kind_state(db_session, sections.kind.id)

    response = _put_kind(admin_client, sections, **body)

    assert _code(response) == (422, code)
    assert _kind_state(db_session, sections.kind.id) == before
    preview = admin_client.post(f"{API}/{sections.kind.id}/preview", json=body)
    assert _code(preview) == (422, code)


def test_wall_takes_a_cubic_check_family_and_no_other(admin_client, sections, db_session):
    sections.kind.divisor = "thickness"
    db_session.flush()
    cubes = _seed_family(db_session, "Бетон стены вымышленный", "M3")
    squares = _seed_family(db_session, "Площадь стены вымышленная", "M2")
    cubes_id, squares_id = cubes.id, squares.id

    assert _code(_put_kind(admin_client, sections, check_families=[squares_id])) == (
        422, "family_unit_mismatch",
    )
    assert _put_kind(admin_client, sections, check_families=[cubes_id]).status_code == 200


@pytest.mark.parametrize("unit", ["TON", "M3"])
def test_wall_is_measured_in_squares_only(admin_client, sections, db_session, unit):
    sections.kind.divisor = "thickness"
    cubes = _seed_family(db_session, "Бетон стены вымышленный", "M3")
    body = {"unit_id": _unit_id(db_session, unit), "check_families": [cubes.id]}
    db_session.commit()
    before = _kind_state(db_session, sections.kind.id)

    assert _code(_put_kind(admin_client, sections, **body)) == (422, "kind_unit_mismatch")
    preview = admin_client.post(f"{API}/{sections.kind.id}/preview", json=body)
    assert _code(preview) == (422, "kind_unit_mismatch")
    assert _kind_state(db_session, sections.kind.id) == before


def test_unknown_kind_is_404(admin_client, sections):
    assert admin_client.put(f"{API}/999999", json={"version": 1}).status_code == 404
    assert admin_client.post(f"{API}/999999/preview", json={}).status_code == 404


def _requests(db) -> int:
    return db.execute(sa.select(sa.func.count()).select_from(SectionVolumeRequest)).scalar_one()


def test_preview_counts_what_the_queue_will_insert(admin_client, sections, world, db_session):
    sections.contract()
    part = sections.kp("Подрядчик А")
    sections.enqueue()
    stored = _requests(db_session)
    jet = world.family("Семья вынесенная")[0]
    before = _kind_state(db_session, sections.kind.id)
    url = f"{API}/{sections.kind.id}/preview"

    assert admin_client.post(url, json={}).json()["requests"] == 0
    assert admin_client.post(url, json={"excluded_families": [jet.id]}).json() == {
        "requests": 0, "reserve_usd": "0",
    }
    preview = admin_client.post(url, json={"description": "Другое описание"}).json()

    # тела КП и договора различаются названиями разделов: два запроса
    assert preview["requests"] == 2 and D(preview["reserve_usd"]) > 0
    assert _requests(db_session) == stored
    assert _kind_state(db_session, sections.kind.id) == before
    assert _put_kind(admin_client, sections, excluded_families=[jet.id]).status_code == 200
    assert enqueue_missing(db_session, settings=settings) == 0
    assert _put_kind(admin_client, sections, description="Другое описание").status_code == 200
    assert enqueue_missing(db_session, settings=settings) == preview["requests"]
    assert _entry(_window(admin_client, sections), part)["volume_state"] == "pending"


def test_preview_includes_requests_not_yet_queued(admin_client, sections):
    sections.contract()
    sections.kp("Подрядчик А")
    sections.db.commit()

    preview = admin_client.post(f"{API}/{sections.kind.id}/preview", json={}).json()

    assert preview["requests"] == 2 == enqueue_missing(sections.db, settings=settings)


# ---------------------------------------------------------------------------
#  Подтверждения
# ---------------------------------------------------------------------------


def _checked_scene(sections_, client):
    """Модель назвала одну строку из двух: объём «проверьте»."""
    contract = sections_.contract()
    part = sections_.kp("Подрядчик А")
    kp_chapter = sections_.stage.chapter(part.proposal, "R").job_title_in_proposal
    sections_.enqueue()
    sections_.answer("partial", only=kp_chapter)
    sections_.answer()
    assert _kind_row(_offer(client, sections_, part))["volume_state"] == "check"
    return contract, part


@pytest.mark.parametrize(
    ("source", "volume"), [("manual", "200"), ("model", "50"), ("check", "100")]
)
def test_confirmed_volume_is_seen_by_the_next_response_despite_the_cache(
    admin_client, sections, monkeypatch, source, volume
):
    monkeypatch.setattr(settings, "STAGE_SCENE_CACHE_TTL_S", 600)
    _, part = _checked_scene(sections, admin_client)
    assert _participant(_round(admin_client, sections), part)["totals"]["compared_sections"] == 0

    response = _put_volume(admin_client, sections, part, source=source, volume=volume)

    assert response.status_code == 204, response.text
    row = _kind_row(_offer(admin_client, sections, part))
    assert (row["volume_state"], row["volume"], row["compared"]) == (
        "confirmed_by_admin", volume, True,
    )
    assert _participant(_round(admin_client, sections), part)["totals"]["compared_sections"] == 1


def test_repeat_replaces_and_delete_withdraws(admin_client, sections, db_session):
    _, part = _checked_scene(sections, admin_client)
    assert _put_volume(admin_client, sections, part, volume="200").status_code == 204
    assert _put_volume(admin_client, sections, part, volume=400.5).status_code == 204

    assert _confirmation_count(db_session) == 1
    assert _kind_row(_offer(admin_client, sections, part))["volume"] == "400.5"
    (found,) = _entry(_window(admin_client, sections), part)["confirmations"]
    assert (found["active"], found["volume"], found["volume_source"], found["changed"]) == (
        True, "400.5", "manual", [],
    )
    assert found["confirmed_by"]["id"] == admin_client.user.id

    url = f"{API}/{sections.kind.id}/estimates/{part.estimate.id}/volume"
    assert admin_client.delete(url).status_code == 204
    assert _confirmation_count(db_session) == 0
    assert _kind_row(_offer(admin_client, sections, part))["volume_state"] == "check"
    assert admin_client.delete(url).status_code == 404
    assert admin_client.delete(url.replace("volume", "other")).status_code == 422


@pytest.mark.parametrize(
    "volume",
    [
        "", None, "0", "-1", "NaN", "Infinity", "много", True,
        # вне пределов, лишние знаки, огромные строка и экспонента
        "1e200000", "1e300", "1e-400", "1e999999999999999999999", 1e300,
        "0.0000009", "0.0000015", "1000000000000.000001", "1.0000001",
        "9" * 5000, "0." + "0" * 5000 + "1", "1." + "0" * 5000 + "1", [1], {"a": 1},
    ],
    ids=lambda v: repr(v)[:24],
)
def test_manual_volume_must_be_a_positive_number(admin_client, sections, db_session, volume):
    _, part = _checked_scene(sections, admin_client)

    response = _put_volume(admin_client, sections, part, volume=volume)

    assert _code(response) == (422, "volume_invalid")
    assert _confirmation_count(db_session) == 0


@pytest.mark.parametrize(
    ("volume", "stored"),
    [
        ("0.000001", "0.000001"),
        ("1000000000000", "1000000000000"),
        ("1e12", "1000000000000"),
        ("12.3456780000", "12.345678"),
        ("7." + "0" * 20000, "7.000000"),
    ],
    ids=["lowest", "highest", "exponent", "zeros", "long"],
)
def test_boundary_volume_is_stored_and_both_screens_answer(
    admin_client, sections, volume, stored
):
    _, part = _checked_scene(sections, admin_client)

    assert _put_volume(admin_client, sections, part, volume=volume).status_code == 204

    assert D(_kind_row(_offer(admin_client, sections, part))["volume"]) == D(stored)
    _round(admin_client, sections)


@pytest.mark.parametrize("source", ["model", "check"])
def test_source_without_volume_is_refused(admin_client, sections, db_session, source):
    sections.contract()
    part = sections.kp("Подрядчик А")
    if source == "check":
        # у вида нет семей сверки: сверять не с чем
        db_session.execute(sa.delete(SectionKindFamily))
        sections.answer()
    else:
        sections.answer("empty")

    response = _put_volume(admin_client, sections, part, source=source)

    assert _code(response) == (422, "source_has_no_volume")
    assert _confirmation_count(db_session) == 0


def test_changed_estimate_between_read_and_write(admin_client, sections, db_session, world):
    _, part = _checked_scene(sections, admin_client)
    mark = _entry(_window(admin_client, sections), part)["fingerprint"]["volume"]
    # строка переразнесена в другую семью после чтения окна
    other = world.family("Семья другая")[0]
    part.rows.append(sections.row(part.proposal, "10", "1", family=other))
    sections.answer("partial")

    # проверяется раньше самого объёма
    response = _put_volume(admin_client, sections, part, volume="0", mark=mark)

    assert _code(response) == (409, "coverage_changed")
    assert _confirmation_count(db_session) == 0


def test_dropped_confirmation_names_what_changed(admin_client, sections, world, db_session):
    _, part = _checked_scene(sections, admin_client)
    assert _put_volume(admin_client, sections, part, volume="200").status_code == 204
    jet = world.family("Семья вынесенная")[0]

    assert _put_kind(admin_client, sections, excluded_families=[jet.id]).status_code == 200

    entry = _entry(_window(admin_client, sections), part)
    (found,) = entry["confirmations"]
    assert (found["active"], found["volume"], found["changed"]) == (
        False, "200", ["excluded_families"],
    )
    assert entry["volume_state"] == "check"

    assert _put_kind(admin_client, sections, description="Новое описание").status_code == 200
    entry = _entry(_window(admin_client, sections), part)
    assert entry["confirmations"][0]["changed"] == ["request_hash"]
    assert (entry["fingerprint"], entry["request_status"], entry["request_id"]) == (
        None, "pending", None,
    )


def test_nothing_can_be_confirmed_before_the_answer(admin_client, sections, db_session):
    sections.contract()
    part = sections.kp("Подрядчик А")
    sections.enqueue()
    assert _entry(_window(admin_client, sections), part)["fingerprint"] is None

    assert _code(_put_volume(admin_client, sections, part, mark="x")) == (409, "coverage_changed")
    assert _code(_put_price(admin_client, sections, part, mark="x")) == (409, "coverage_changed")
    assert _confirmation_count(db_session) == 0


def _price_scene(sections_, world, db, rows, *, excluded_row=None):
    jet = world.family("Семья вынесенная")[0]
    _link(db, sections_.kind, jet, "excluded")
    sections_.contract()
    part = sections_.kp("Подрядчик А", rows)
    if excluded_row is not None:
        part.rows.append(
            _titled(sections_, part.proposal, excluded_row, "10", family=jet, title="Вынесенная")
        )
    sections_.answer()
    return part


@pytest.mark.parametrize(
    ("case", "place", "code"),
    [
        ("excluded", "inside", "excluded_unpriced"),
        ("no_total", "inside", "total_missing"),
        ("no_total", "elsewhere", "total_missing"),
        ("all_priced", "inside", "nothing_unpriced"),
    ],
)
def test_price_refusals(admin_client, sections, world, db_session, case, place, code):
    rows = (("1440", "50"), ("1440", "50"))
    part = _price_scene(sections, world, db_session, rows)
    if case == "excluded":
        jet = db_session.execute(
            sa.select(WorkFamily).where(WorkFamily.title == "Семья вынесенная")
        ).scalar_one()
        part.rows.append(
            sections.row(part.proposal, None, "10", family=jet, title="Струйная вынесенная")
        )
    if case == "no_total":
        db_session.get(PositionItem, part.rows[1].id).total_cost_total = None
    sections.answer()

    response = _put_price(admin_client, sections, part, place=place)

    assert _code(response) == (422, code)
    assert _confirmation_count(db_session) == 0


@pytest.mark.parametrize(
    ("place", "state", "compared"), [("inside", "inside", True), ("elsewhere", "check", False)]
)
def test_price_place_is_confirmed(
    admin_client, sections, world, db_session, place, state, compared
):
    part = _price_scene(sections, world, db_session, (("1440", "50"), (None, "50")))
    assert _kind_row(_offer(admin_client, sections, part))["price_state"] == "check"

    assert _put_price(admin_client, sections, part, place=place).status_code == 204

    row = _kind_row(_offer(admin_client, sections, part))
    assert (row["price_state"], row["price_place"], row["compared"]) == (state, place, compared)
    (found,) = _entry(_window(admin_client, sections), part)["confirmations"]
    assert (found["subject"], found["active"], found["price_place"]) == ("price", True, place)


def test_contract_volume_is_confirmed_and_foreign_estimate_is_404(
    admin_client, sections, db_session
):
    contract = sections.contract((("800", "50"), ("1200", "50")))
    sections.kp("Подрядчик А")
    sections.answer("partial")

    assert _put_volume(admin_client, sections, contract, volume="100").status_code == 204
    entry = _entry(_window(admin_client, sections), contract)
    assert (entry["volume_state"], entry["volume"]) == ("confirmed_by_admin", "100")

    foreign = sections.contract(work_type=_work_type(db_session, "Генподряд").id)
    db_session.commit()
    contract_estimate = contract.estimate_id_
    response = _put_volume(admin_client, sections, foreign, mark="x")
    assert response.status_code == 404
    assert admin_client.put(
        f"{API}/999999/estimates/{contract_estimate}/volume",
        json={"source": "manual", "fingerprint": "x"},
    ).status_code == 404


# ---------------------------------------------------------------------------
#  Окно вида
# ---------------------------------------------------------------------------


def _keys(value) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {key for item in value.values() for key in _keys(item)}
    if isinstance(value, list):
        return {key for item in value for key in _keys(item)}
    return set()


@pytest.mark.parametrize("role", ["admin", "member"])
def test_window_shows_requests_of_every_estimate_with_money_only_for_the_section(
    admin_client, sections, world, db_session, factories, admin_user, role
):
    jet = world.family("Семья вынесенная")[0]
    _link(db_session, sections.kind, jet, "excluded")
    contract = sections.contract()
    part = sections.kp("Подрядчик А", (("1440", "50"), (None, "50")))
    contract_chapter = sections.stage.chapter(contract.proposal_, "R").job_title_in_proposal
    sections.enqueue()
    sections.answer(only=contract_chapter, status="failed")
    if role == "member":
        admin_client.set_user(factories.UserFactory.create(role="member"))

    window = _window(admin_client, sections)

    of_contract = _entry(window, contract)
    of_kp = _entry(window, part)
    assert (of_contract["contract_id"], of_contract["offer_id"]) == (contract.id, None)
    assert (of_contract["request_status"], of_contract["volume_state"]) == ("failed", "check")
    assert of_contract["volume_reasons"] == ["model_failed"]
    assert (of_kp["request_status"], of_kp["volume_state"]) == ("pending", "pending")
    assert of_contract["request_id"] and of_kp["request_id"] != of_contract["request_id"]
    assert window["kind"]["title"] == KIND and window["worker_on"] is False

    sections.answer()
    of_kp = _entry(_window(admin_client, sections), part)
    assert of_kp["request_status"] is None and of_kp["volume"] == "100"
    assert (of_kp["model_volume"], of_kp["check_volume"]) == ("100", "100")
    assert [(u["title"] != "", u["reason"]) for u in of_kp["unpriced"]] == [(True, "no_rate")]
    money = {"net", "shown", "net_total", "unit_price", "rate", "total", "amount"}
    window = _window(admin_client, sections)
    # деньги окна — только сумма раздела и цена за единицу при каждом объёме
    for entry in window["estimates"]:
        for field in ("net_total", "model_unit_price", "check_unit_price"):
            entry.pop(field)
    assert not money & _keys(window)


def test_window_of_a_kind_of_another_work_type_is_404(admin_client, sections, db_session):
    sections.kp("Подрядчик А")
    sections.stage.tender.work_type_id = _work_type(db_session, "Генподряд").id
    db_session.flush()

    response = admin_client.get(
        f"{API}/{sections.kind.id}/estimates",
        params={"tender_id": sections.stage.tender.id, "round_id": sections.round.id},
    )

    assert response.status_code == 404


# ---------------------------------------------------------------------------
#  Состояние цены в ответах
# ---------------------------------------------------------------------------


def test_jet_priced_by_another_participant_is_named_and_leaves_the_totals(
    admin_client, sections, world, db_session
):
    jet = world.family("Семья вынесенная")[0]
    _link(db_session, sections.kind, jet, "excluded")
    sections.contract()
    priced = sections.kp("Подрядчик А", (("1440", "100"),))
    silent = sections.kp("Подрядчик Б", (("1440", "100"),))
    for part, price, qty in ((priced, "600", "10"), (silent, None, "0")):
        part.rows.append(
            _titled(sections, part.proposal, price, qty, family=jet, title="Струйная вынесенная")
        )
        part.rows[1].quantity = None
    sections.answer()
    before = _participant(_round(admin_client, sections), silent)["totals"]
    assert before["compared_sections"] == 1

    for part in (priced, silent):
        sections.db.execute(
            sa.text("update lots set lot_key = 'lot_1' where estimate_id = :e"),
            {"e": part.estimate.id},
        )
        part.rows[1].position_key_in_proposal = "строка-заказчика"
        part.rows[1].job_title_in_proposal = "Струйная вынесенная"
    sections.answer()

    row = _kind_row(_offer(admin_client, sections, silent))
    assert row["price_state"] == "check"
    assert [(u["position_item_id"], u["title"], u["excluded"]) for u in row["unpriced"]] == [
        (silent.rows[1].id, "Струйная вынесенная", True)
    ]
    after = _participant(_round(admin_client, sections), silent)["totals"]
    assert after["compared_sections"] == 0
    # раздел ушёл из суммы, остались строки: сравнимой строки с расценкой та же 120000
    assert after["comparable_lines"] == 1 and before["comparable_lines"] == 0

    # запись видит цены других участников так же, как окно: отпечаток сходится
    assert _code(_put_price(admin_client, sections, silent)) == (422, "excluded_unpriced")
    assert _put_price(admin_client, sections, silent, place="elsewhere").status_code == 204
    (found,) = _entry(_window(admin_client, sections), silent)["confirmations"]
    assert (found["active"], found["price_place"]) == (True, "elsewhere")


# ---------------------------------------------------------------------------
#  Запросы и путь до экрана
# ---------------------------------------------------------------------------


def _set_status(db, request_id, status):
    db.get(SectionVolumeRequest, request_id).status = status
    db.commit()


def test_retry_only_from_failed_and_release_only_from_hold(admin_client, sections, db_session):
    sections.kp("Подрядчик А")
    sections.enqueue()
    request = db_session.execute(sa.select(SectionVolumeRequest)).scalar_one()
    url = f"{API}/requests/{request.id}"

    for status in ("pending", "running", "privacy_hold"):
        _set_status(db_session, request.id, status)
        assert _code(admin_client.post(f"{url}/retry")) == (409, "wrong_status")
    for status in ("pending", "running", "failed"):
        _set_status(db_session, request.id, status)
        assert _code(admin_client.post(f"{url}/release")) == (409, "wrong_status")

    request = db_session.get(SectionVolumeRequest, request.id)
    request.status, request.attempts = "failed", 3
    request.next_attempt_at = dt.datetime(2099, 1, 1, tzinfo=dt.UTC)
    db_session.add(SectionVolumeAttempt(request_id=request.id, reserve_usd=D("1"), error_text="сбой"))
    db_session.commit()
    view = _get(admin_client, url)
    assert (view["status"], view["error"], view["attempts"]) == ("failed", "сбой", 3)
    assert view["text"] == request.body["messages"][0]["content"]
    assert admin_client.post(f"{url}/retry").status_code == 204
    db_session.expire_all()
    request = db_session.get(SectionVolumeRequest, request.id)
    assert (request.status, request.attempts) == ("pending", 0)
    assert request.next_attempt_at <= dt.datetime.now(dt.UTC)

    matches = [{"category": "object_title", "term": "объект т", "field": "body"}]
    request.status, request.privacy_matches = "privacy_hold", matches
    request.next_attempt_at = dt.datetime(2099, 1, 1, tzinfo=dt.UTC)
    db_session.commit()
    assert _get(admin_client, url)["privacy_matches"] == matches
    assert admin_client.post(f"{url}/release").status_code == 204
    db_session.expire_all()
    request = db_session.get(SectionVolumeRequest, request.id)
    assert (request.status, request.privacy_matches) == ("pending", matches)
    assert request.privacy_released_by == admin_client.user.id
    assert request.privacy_released_at is not None
    assert request.next_attempt_at <= dt.datetime.now(dt.UTC)
    assert admin_client.get(f"{API}/requests/999999").status_code == 404
    assert admin_client.post(f"{API}/requests/999999/retry").status_code == 404


def _same_text(sections_, *parts, title="Раздел общий"):
    """Одинаковые строки и разделы: один запрос на всех."""
    for part in parts:
        sections_.stage.chapter(part.proposal, "R").job_title_in_proposal = title
        for number, item in enumerate(part.rows):
            item.job_title_in_proposal = f"Строка общая {number}"
    sections_.db.flush()


def _counts(client, s, part) -> tuple[int, int, int]:
    offer = _offer(client, s, part)["section_requests"]
    assert offer == _round(client, s)["section_requests"]
    return offer["waiting"], offer["held"], offer["failed"]


def test_path_from_no_answer_to_a_kind_row(admin_client, sections, db_session, monkeypatch):
    sections.contract()
    first = sections.kp("Подрядчик А")
    second = sections.kp("Подрядчик Б")
    _same_text(sections, first, second)

    body = _offer(admin_client, sections, first)
    (article,) = _rows(body, "article")
    assert (article["request_status"], article["request_id"]) == ("pending", None)
    assert not _rows(body, "kind") and not _rows(body, "rest")
    # два КП с одним несозданным запросом и договор
    assert _counts(admin_client, sections, first) == (2, 0, 0)
    assert body["section_requests"]["worker_on"] is False
    monkeypatch.setattr(settings, "RUN_SECTION_VOLUME_WORKER", True)
    assert _offer(admin_client, sections, first)["section_requests"]["worker_on"] is True

    sections.enqueue()
    (article,) = _rows(_offer(admin_client, sections, first), "article")
    request_id = article["request_id"]
    assert (article["request_status"], request_id is not None) == ("pending", True)
    _set_status(db_session, request_id, "running")
    assert _counts(admin_client, sections, first) == (2, 0, 0)

    for status, counts, action in (
        ("privacy_hold", (1, 1, 0), "release"), ("failed", (1, 0, 1), "retry"),
    ):
        _set_status(db_session, request_id, status)
        assert _counts(admin_client, sections, first) == counts
        (article,) = _rows(_offer(admin_client, sections, first), "article")
        assert (article["request_status"], article["request_id"]) == (status, request_id)
        assert admin_client.post(f"{API}/requests/{request_id}/{action}").status_code == 204
        assert _counts(admin_client, sections, first) == (2, 0, 0)

    kp_chapter = "Раздел общий"
    sections.answer(only=kp_chapter)
    # ждёт только запрос договора истории
    assert _counts(admin_client, sections, first) == (1, 0, 0)
    assert _rows(_offer(admin_client, sections, first), "kind")


def test_request_of_another_participant_is_waiting_on_both_screens(admin_client, sections):
    contract = sections.contract()
    first = sections.kp("Подрядчик А")
    sections.kp("Подрядчик Б")
    first_chapter = sections.stage.chapter(first.proposal, "R").job_title_in_proposal
    contract_chapter = sections.stage.chapter(contract.proposal_, "R").job_title_in_proposal
    sections.enqueue()
    sections.answer(only=first_chapter)
    sections.answer(only=contract_chapter)

    assert _counts(admin_client, sections, first) == (1, 0, 0)


# ---------------------------------------------------------------------------
#  Число запросов и замки
# ---------------------------------------------------------------------------


def test_response_queries_do_not_depend_on_estimates_and_lines(sections, db_session, stage):
    def build() -> tuple[int, int]:
        db_session.flush()
        ids = (stage.tender.id, sections.round.id, first.offer.id)
        with count_statements(db_session) as offer:
            build_offer_view(db_session, *ids, inflation_series_id=None)
        with count_statements(db_session) as round_:
            build_round_view(db_session, *ids[:2], inflation_series_id=None)
        return offer[0], round_[0]

    sections.contract()
    first = sections.kp("Подрядчик А")
    sections.answer()
    one = build()
    for number in range(3):
        sections.contract()
        sections.kp(f"Подрядчик {number}")
    first.rows.append(sections.row(first.proposal, "10", "1"))
    sections.answer()

    assert build() == one


class _Locks:
    """Сцена с настоящими коммитами: вид на статье с одной семьёй."""

    def __init__(self, factory, factories_cls):
        self.factory = factory
        with factory() as db:
            unit = _unit_id(db, "M3")
            family = _seed_family(db, "Семья замков", "M3")
            kind = SectionKind(
                work_category_id=db.execute(sa.select(sa.func.min(WorkCategory.id))).scalar_one(),
                work_type_id=_work_type(db, "Нулевой цикл").id,
                title="Вид замков", unit_id=unit, unit_label="м³", description="Описание",
                divisor="none", check_mode="sum", min_objects=1, sort_order=10,
            )
            db.add(kind)
            db.flush()
            _link(db, kind, family)
            db.commit()
            self.family_id, self.kind_id = family.id, kind.id

    def run(self, operation):
        errors: list[BaseException] = []

        def target():
            with self.factory() as db:
                try:
                    operation(db)
                    db.commit()
                except Exception as exc:  # noqa: BLE001 — разбирает тест
                    errors.append(exc)

        thread = threading.Thread(target=target, daemon=True)
        thread.start()
        return thread, errors


def _blocked(db) -> None:
    """Ждёт, пока другой сеанс встанет на замке этой транзакции."""
    for _ in range(500):
        # сведения о сеансах транзакция иначе читает один раз
        db.execute(sa.text("select pg_stat_clear_snapshot()"))
        waiting = db.execute(
            sa.text(
                "select count(*) from pg_stat_activity "
                "where pg_backend_pid() = any(pg_blocking_pids(pid))"
            )
        ).scalar_one()
        if waiting:
            return
        threading.Event().wait(0.01)
    raise AssertionError("второй сеанс не встал на замке")


def test_update_locks_families_before_the_kind(committing_session_factory, factories):
    scene = _Locks(committing_session_factory, factories)
    with committing_session_factory() as merge:
        merge.execute(
            sa.select(WorkFamily.id).where(WorkFamily.id == scene.family_id).with_for_update()
        ).all()
        thread, errors = scene.run(
            lambda db: kinds_service.update_kind(
                db, scene.kind_id, kinds_service.KindChanges(description="Новое"),
                version=1, actor_id=None,
            )
        )
        _blocked(merge)
        # слияние берёт вид после семей: он ещё свободен
        merge.execute(
            sa.select(SectionKind.id)
            .where(SectionKind.id == scene.kind_id)
            .with_for_update(nowait=True)
        ).all()
        merge.commit()
    thread.join(10)
    assert not thread.is_alive() and errors == []


def test_confirmation_waits_for_the_kind_edit(committing_session_factory, factories):
    scene = _Locks(committing_session_factory, factories)
    with committing_session_factory() as edit:
        edit.execute(
            sa.select(SectionKind.id).where(SectionKind.id == scene.kind_id).with_for_update()
        ).all()
        thread, errors = scene.run(
            lambda db: kinds_service.confirm_volume(
                db, kind_id=scene.kind_id, estimate_id=1, source="manual", volume="1",
                fingerprint="x", actor_id=1,
            )
        )
        _blocked(edit)
        edit.commit()
    thread.join(10)
    # сметы 1 в базе нет: после замка отказ по смете
    assert not thread.is_alive()
    assert [type(e).__name__ for e in errors] == ["DomainError"]


def test_second_retry_does_not_reset_a_claimed_request(committing_session_factory, factories):
    """Два администратора повторяют один запрос: второй ждёт первого и видит нынешнее состояние."""
    scene = _Locks(committing_session_factory, factories)
    with committing_session_factory() as first:
        request = SectionVolumeRequest(
            request_hash="повтор",
            work_category_id=first.get(SectionKind, scene.kind_id).work_category_id,
            body={"messages": [{"role": "user", "content": "текст"}]},
            status="failed",
        )
        first.add(request)
        first.commit()
        request_id = request.id
        kinds_service.retry_request(first, request_id)
        thread, errors = scene.run(lambda db: kinds_service.retry_request(db, request_id))
        _blocked(first)
        first.get(SectionVolumeRequest, request_id).status = "running"
        first.commit()
        thread.join(10)
        assert not thread.is_alive()
        assert [getattr(e, "code", type(e).__name__) for e in errors] == ["wrong_status"]
        first.expire_all()
        assert first.get(SectionVolumeRequest, request_id).status == "running"
