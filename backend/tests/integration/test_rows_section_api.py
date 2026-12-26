"""Ответы «КП против нашей цены» и окна вида с разделами «сумма строк»: охват итогов, что
появляется в ответах и что остаётся прежним, поля раздела, «Остальное статьи», окно вида.

Данные вымышленные. Сцена — из `test_rows_section_scene`: тендер генподряда с видами на
статьях 4.1 и 4.2; договоры — НДС 0, 100 м³ по 10 000; КП — НДС 20 %, по 12 000.
"""
from __future__ import annotations

import io
from decimal import Decimal

import pytest
import sqlalchemy as sa
from openpyxl import load_workbook

from models import CatalogContext, ContextParameterValue
from tests.comparison_fixtures import series_with_years
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import FULL_YEARS, SERIES_NAME
from tests.integration.test_our_price_round_api import Stage
from tests.integration.test_rows_section_scene import (
    API,
    Concrete,
    _Category,
    _estimate_of,
    _ok_put,
    _put,
)
from tests.integration.test_section_kinds_schema import _category_id

pytestmark = pytest.mark.integration

D = Decimal

_LOST = {"price": "12000", "total": None}
_UNPRICED = {"price": None, "qty": "30"}
_LUMP = {"price": "9000000", "qty": "1"}
_NEW_FIELDS = {
    "volume_method", "volume_source", "missing_volume", "peers_median_volume", "volume_facts",
    "rows_count",
}


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def gp(world, stage, db_session, factories):
    return Concrete(world, stage, db_session, factories)


@pytest.fixture
def bare(world, stage, db_session, factories):
    """Тот же генподряд без видов разделов."""
    return Concrete(world, stage, db_session, factories, with_kinds=False)


def _base(gp_, part) -> str:
    return (
        f"/api/v1/tenders/{gp_.stage.tender.id}/rounds/{gp_.round.id}/our-price"
        f"/offers/{part.offer.id}"
    )


def _get(client, gp_, url, **params) -> dict:
    gp_.db.commit()
    response = client.get(url, params=params or None)
    assert response.status_code == 200, response.text
    return response.json()


def _offer(client, gp_, part, **params) -> dict:
    return _get(client, gp_, _base(gp_, part), **params)


def _sections(body) -> list[dict]:
    return body["section_rows"]


def _kind_row(body, kind) -> dict:
    (found,) = (r for r in _sections(body) if r["key"] == f"kind:{kind.id}")
    return found


def _window(client, gp_, kind=None, **params) -> dict:
    kind = kind or gp_.under
    return _get(
        client, gp_, f"{API}/{kind.id}/estimates",
        tender_id=gp_.stage.tender.id, round_id=gp_.round.id, **params,
    )


def _entry(window, source) -> dict:
    (found,) = (e for e in window["estimates"] if e["estimate_id"] == _estimate_of(source))
    return found


def _covered(body) -> tuple[int, Decimal]:
    found = body["participants"][0]["totals"]["covered_by_sections"]
    return found["lines"], D(found["amount"]["net"])


def _num(value):
    return None if value is None else D(value)


def _money(value) -> Decimal | None:
    return None if value is None else D(value["net"])


# ---------------------------------------------------------------------------
#  Охват
# ---------------------------------------------------------------------------


def test_covered_takes_the_not_comparable_lines_of_the_compared_section(member_client, gp):
    gp.past()
    gp.past()
    part = gp.bid(
        "Подрядчик А",
        {"qty": "1000"},
        # без семьи аналогов нет; кубов меньше десятой доли — раздел сравнён
        {"family": None, "variant": False, "qty": "10"},
        # в семь раз дороже договоров — «разные единицы»
        {"price": "84000", "qty": "10"},
        {"cat": "4.3", "family": None, "variant": False, "qty": "5"},
    )

    body = _offer(member_client, gp, part)

    assert _kind_row(body, gp.under)["compared"] is True
    totals = body["participants"][0]["totals"]
    assert totals["unit_mismatch_lines"] == 1
    assert _covered(body) == (1, D(100000))
    # строка 4.3 тоже без аналогов, но раздела у неё нет
    assert D(totals["not_comparable"]["total"]["net"]) == D(150000)
    assert "covered_by_sections" not in _kind_row(body, gp.under)["lines_totals"]
    assert all("covered_by_sections" not in a["lines_totals"] for a in body["articles"])


def test_nothing_is_covered_by_a_section_that_is_not_compared(member_client, gp):
    part = gp.bid("Подрядчик А", {}, {"family": None, "variant": False, "qty": "5"})

    body = _offer(member_client, gp, part)

    assert _kind_row(body, gp.under)["compared"] is False
    assert _covered(body) == (0, D(0))


def test_covered_money_is_shown_in_the_single_rate(member_client, gp):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А", {"qty": "1000"}, {"family": None, "variant": False, "qty": "10"})

    body = _offer(member_client, gp, part, single_rate="10")

    amount = body["participants"][0]["totals"]["covered_by_sections"]["amount"]
    assert (D(amount["net"]), D(amount["shown"])) == (D(100000), D(110000))


# ---------------------------------------------------------------------------
#  Граница ответов
# ---------------------------------------------------------------------------


def _boundary_scene(s):
    for _ in range(2):
        s.past({"price": "10000"}, {"cat": "4.2", "price": "10000"})
    part = s.bid(
        "Подрядчик А",
        {"price": "18000"},
        {"price": "84000"},
        _UNPRICED,
        {"family": None, "variant": False, "qty": "3"},
        {"cat": "4.2", "price": "12000"},
        {"cat": "4.3", "qty": "7"},
    )
    s.bid("Подрядчик Б", {"price": "11000"})
    return part


def _gather(client, s, part) -> dict:
    line = f"{_base(s, part)}/lines/{part.rows[0].id}"
    return {
        "round": s.round_view(client),
        "offer": _offer(client, s, part),
        "line": _get(client, s, line),
        "preview": _get(client, s, f"{_base(s, part)}/export-preview"),
    }


def _cells(client, s, part) -> list:
    s.db.commit()
    response = client.post(f"{_base(s, part)}/export")
    assert response.status_code == 200, response.text
    return [
        (sheet.title, [[cell.value for cell in row] for row in sheet.iter_rows()])
        for sheet in load_workbook(io.BytesIO(response.content)).worksheets
    ]


def _without_new_keys(offer: dict) -> dict:
    """Удаляет ровно названные ключи: лишний на любом уровне останется и уронит сравнение."""
    del offer["section_rows"]
    for participant in offer["participants"]:
        del participant["totals"]["covered_by_sections"]
    for entry in (*offer["articles"], offer["total"]):
        for key in ("ours_class_median", "ours_class_contracts", "ours_class_median_pct"):
            del entry[key]
    return offer


def test_rows_kinds_change_the_answers_only_by_the_named_keys(member_client, bare):
    part = _boundary_scene(bare)
    cells_before = _cells(member_client, bare, part)
    before = _gather(member_client, bare, part)

    bare.add_kinds()
    assert bare.got(part, bare.above).compared
    after = _gather(member_client, bare, part)

    assert after["round"] == before["round"]
    assert after["line"] == before["line"]
    assert after["preview"] == before["preview"]
    assert _without_new_keys(after["offer"]) == before["offer"]
    assert _cells(member_client, bare, part) == cells_before


@pytest.mark.parametrize(
    ("model", "rows"), [(True, False), (False, True), (True, True)], ids=["model", "rows", "both"]
)
def test_keys_of_the_answers_depend_on_the_methods(member_client, bare, db_session, model, rows):
    bare.stage.cats["2.6"] = _Category(_category_id(db_session, "2.6"))
    if model:
        bare.add_kind("2.6", "Вид модели")
    if rows:
        bare.add_kinds()
    part = bare.bid("Подрядчик А", {}, {"cat": "2.6", "unit": "M2", "family": None, "variant": False})

    answers = _gather(member_client, bare, part)
    offer, line = answers["offer"], answers["line"]["line"]

    for body in (answers["round"], offer):
        assert ("section_requests" in body) is model
    totals = [
        offer["participants"][0]["totals"],
        answers["round"]["participants"][0]["totals"],
        *(a["lines_totals"] for a in offer["articles"]),
        *(r["lines_totals"] for r in offer["section_rows"]),
    ]
    for found in totals:
        assert ("compared_sections" in found, "compared_section_lines" in found) == (model, model)
    assert ["section" in row for row in offer["lines"]] == [model] * 2
    assert ("section" in line) is model
    assert ("covered_by_sections" in offer["participants"][0]["totals"]) is rows
    assert "covered_by_sections" not in answers["round"]["participants"][0]["totals"]
    assert "ours_class_median" in offer["total"]


# ---------------------------------------------------------------------------
#  Поля раздела
# ---------------------------------------------------------------------------


def _fields(entry: dict) -> dict:
    facts = entry["volume_facts"]
    return {
        "volume": _num(entry["volume"]),
        "volume_state": entry["volume_state"],
        "volume_reasons": entry["volume_reasons"],
        "volume_source": entry["volume_source"],
        "check_volume": _num(entry["check_volume"]),
        "missing_volume": _num(entry["missing_volume"]),
        "facts": (facts["lump_share"], facts["no_volume_share"], D(facts["other_volume"])),
        "rows_count": entry["rows_count"],
        "price_state": entry["price_state"],
        "unit_price": _money(entry["unit_price"]),
        "median_pct": entry["median_pct"],
    }


def _expected(**changes) -> dict:
    return {
        "volume": D(100), "volume_state": "confirmed", "volume_reasons": [],
        "volume_source": None, "check_volume": D(100), "missing_volume": D(0),
        "facts": ("0.0", "0.0", D(0)), "rows_count": 1, "price_state": "ok",
        "unit_price": D(10000), "median_pct": "0.0",
    } | changes


_CHECK = {"volume": None, "volume_state": "check", "unit_price": None, "median_pct": None}


@pytest.mark.parametrize(
    ("specs", "expected"),
    [
        (({},), _expected()),
        (
            ({}, _LUMP),
            _expected(
                **_CHECK, volume_reasons=["lump"], missing_volume=None, rows_count=2,
                facts=("88.2", "0.0", D(0)),
            ),
        ),
        (
            ({}, {"family": "foreign", "qty": "30"}),
            _expected(**_CHECK, volume_reasons=["other_rows"], facts=("0.0", "0.0", D(30))),
        ),
        (
            ({}, _UNPRICED),
            _expected(
                price_state="check", unit_price=None, median_pct=None, missing_volume=D(30),
                rows_count=2,
            ),
        ),
        (
            ({}, _LOST),
            _expected(price_state="check", unit_price=None, median_pct=None, rows_count=2),
        ),
        (
            ({}, {"qty": None, "total": "500000"}),
            _expected(
                **_CHECK, volume_reasons=["no_volume"], rows_count=2,
                facts=("0.0", "29.4", D(0)),
            ),
        ),
        (
            (_UNPRICED, {"family": "foreign"}),
            _expected(
                **_CHECK, volume_reasons=["empty"], check_volume=None, missing_volume=None,
                price_state="ok", facts=("0.0", "0.0", D(100)),
            ),
        ),
        (
            ({"price": None},),
            _expected(
                volume=None, volume_state="none", check_volume=None, missing_volume=None,
                price_state="none", unit_price=None, median_pct=None,
            ),
        ),
    ],
    ids=["compared", "lump", "foreign-family", "missing", "lost", "no-volume", "empty-sum", "unpriced"],
)
def test_section_entry_of_each_case(member_client, gp, specs, expected):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А", *specs)

    entry = _kind_row(_offer(member_client, gp, part), gp.under)

    assert _fields(entry) == expected
    assert entry["volume_method"] == "rows"
    assert entry["peers_median_volume"] is None
    assert (entry["model_volume"], entry["basis"], entry["excluded"]) == (None, [], None)


def test_confirmed_sum_is_named_by_its_source(admin_client, gp):
    part = gp.bid("Подрядчик А", {}, {"family": "foreign", "qty": "30"})
    _ok_put(admin_client, gp, part, "volume", source="check")

    entry = _kind_row(_offer(admin_client, gp, part), gp.under)

    assert (entry["volume_state"], entry["volume_source"], D(entry["volume"])) == (
        "confirmed_by_admin", "check", D(100),
    )
    found = _entry(_window(admin_client, gp), part)
    assert (found["volume_source"], found["volume_facts"]["other_volume"]) == (
        "check", entry["volume_facts"]["other_volume"],
    )


def test_missing_volume_of_each_unpriced_row(member_client, gp):
    part = gp.bid("Подрядчик А", {}, _UNPRICED, _LOST)

    entry = _kind_row(_offer(member_client, gp, part), gp.under)

    assert [
        (u["position_item_id"], u["reason"], _num(u["missing_volume"])) for u in entry["unpriced"]
    ] == [(part.rows[1].id, "no_rate", D(30)), (part.rows[2].id, "no_total", None)]


def _name_structures(gp_, items, off_list=()) -> None:
    """Параметр «Тип конструкции» строкам: `items` — строка и значение списка."""
    schema_id = gp_.db.execute(
        sa.text("SELECT id FROM family_parameter_schemas WHERE family_id = :f"),
        {"f": gp_.concrete.id},
    ).scalar_one()

    class _Schema:
        id = schema_id

    param = gp_.world.param(_Schema, 2, "Тип конструкции", role="secondary")
    for item, text in items:
        gp_.db.add(
            ContextParameterValue(
                context_id=item.context_id, schema_id=schema_id, parameter_id=param.id,
                source="off_list" if item in off_list else "manual",
                **(
                    {"off_list_text": text}
                    if item in off_list
                    else {"value_id": gp_.world.value(param, text)}
                ),
            )
        )
    gp_.db.flush()


def test_structures_of_the_section_against_the_same_kinds_of_contracts(member_client, gp):
    past = [gp.past({"price": "8000"}, {"price": "20000"}) for _ in range(2)]
    part = gp.bid(
        "Подрядчик А", {"price": "12000"}, {"price": "24000"}, {"price": "24000"}, _UNPRICED
    )
    plain, columns, pylons, bare = part.rows
    _name_structures(
        gp,
        [
            *((c.rows[0], "перекрытия") for c in past), *((c.rows[1], "колонны") for c in past),
            (plain, "плиты покрытий"), (columns, "колонны"), (pylons, "пилоны"), (bare, "стены"),
        ],
        off_list=(pylons,),
    )

    offer = _offer(member_client, gp, part)
    entry = _kind_row(offer, gp.under)

    assert [
        (
            s["title"], _num(s["volume"]), s["share"], _money(s["unit_price"]),
            _money(s["contracts_median"]), s["contracts"], s["median_pct"], s["titles"],
        )
        for s in entry["structures"]
    ] == [
        ("Колонны и пилоны", D(200), "80.0", D(20000), D(20000), 2, "0.0", []),
        ("Перекрытия и покрытие", D(100), "20.0", D(10000), D(8000), 2, "25.0", []),
    ]
    assert [(u["position_item_id"], u["structure"]) for u in entry["unpriced"]] == [
        (bare.id, "Стены")
    ]


def test_structures_have_no_prices_while_the_section_is_not_divided_by_the_sum(admin_client, gp):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А", {}, _UNPRICED)

    def prices():
        (found,) = _kind_row(_offer(admin_client, gp, part), gp.under)["structures"]
        return found["title"], _num(found["volume"]), found["unit_price"]

    assert prices() == ("Вид не указан", D(100), None)
    # недостающие кубы добавлены к делителю: по видам их не разложить
    _ok_put(admin_client, gp, part, "price", place="inside")
    assert prices() == ("Вид не указан", D(100), None)


def _walls(client, gp_, part):
    (found,) = _kind_row(_offer(client, gp_, part), gp_.under)["structures"]
    price, median = _money(found["unit_price"]), _money(found["contracts_median"])
    return price, median, found["contracts"], found["median_pct"]


def test_own_volume_equal_to_the_sum_gives_no_price_of_a_structure(admin_client, gp):
    past = [gp.past({"price": "8000"}) for _ in range(2)]
    part = gp.bid("Подрядчик А", {"price": "12000"})
    _name_structures(gp, [(c.rows[0], "стены") for c in (*past, part)])

    _ok_put(admin_client, gp, part, "volume", source="check")
    assert _walls(admin_client, gp, part) == (D(10000), D(8000), 2, "25.0")
    _ok_put(admin_client, gp, part, "volume", source="manual", volume="100")

    assert _kind_row(_offer(admin_client, gp, part), gp.under)["compared"] is True
    assert _walls(admin_client, gp, part) == (None, D(8000), 2, None)


def test_contract_with_own_volume_equal_to_the_sum_is_not_in_the_median(admin_client, gp):
    past = [gp.past({"price": "8000"}) for _ in range(2)]
    part = gp.bid("Подрядчик А", {"price": "12000"})
    _name_structures(gp, [(c.rows[0], "стены") for c in (*past, part)])

    _ok_put(admin_client, gp, past[0], "volume", source="manual", volume="100")

    # раздел сравнён с обоими договорами, вид — ни с одним: объект остался один
    assert _kind_row(_offer(admin_client, gp, part), gp.under)["compared"] is True
    assert _walls(admin_client, gp, part) == (D(10000), None, 0, None)


def test_section_without_history_gives_no_price_of_a_structure(member_client, gp):
    part = gp.bid("Подрядчик А", {"price": "12000"})
    _name_structures(gp, [(part.rows[0], "стены")])

    assert _kind_row(_offer(member_client, gp, part), gp.under)["reason"] == "no_history"
    assert _walls(member_client, gp, part) == (None, None, 0, None)


def test_own_volume_with_the_price_elsewhere_is_shown_without_a_rate(admin_client, gp):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А", {}, _UNPRICED)
    _ok_put(admin_client, gp, part, "volume", source="manual", volume="17000")
    _ok_put(admin_client, gp, part, "price", place="elsewhere")

    entry = _kind_row(_offer(admin_client, gp, part), gp.under)

    assert _fields(entry) == _expected(
        volume=D(17000), volume_state="confirmed_by_admin", volume_source="manual",
        price_state="check", unit_price=None, median_pct=None, missing_volume=D(30), rows_count=2,
    )
    assert entry["price_place"] == "elsewhere"


def test_section_of_a_bid_without_vat_base_has_volume_and_no_rate(member_client, gp):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А", vat=None)

    entry = _kind_row(_offer(member_client, gp, part), gp.under)

    assert _fields(entry) == _expected(unit_price=None, median_pct=None)
    assert (entry["reason"], entry["net_total"], entry["lines_totals"]) == (
        "unknown_vat_base", None, None,
    )


def test_peers_median_is_of_the_bids_that_can_cap_the_missing(member_client, gp):
    part = gp.bid(
        "Подрядчик А", {"qty": "1000", "key": "стены"},
        {"price": None, "qty": None, "customer": "500", "key": "балки"},
    )
    gp.bid("Подрядчик Б", {"qty": "1000", "key": "стены"}, {"qty": "600", "key": "балки"})
    # пустую строку не оценил: в медиану не входит
    gp.bid("Подрядчик В", {"qty": "3000", "key": "стены"})

    entry = _kind_row(_offer(member_client, gp, part), gp.under)

    assert (D(entry["peers_median_volume"]), D(entry["missing_volume"])) == (D(1600), D(600))
    assert D(_entry(_window(member_client, gp), part)["peers_median_volume"]) == D(1600)


# ---------------------------------------------------------------------------
#  «Остальное статьи»
# ---------------------------------------------------------------------------


def test_lines_outside_the_sections_make_one_rest_entry(member_client, gp, stage):
    part = gp.bid(
        "Подрядчик А",
        {"cat": "4"}, {"cat": "4.3"}, {}, {"cat": "4.99"}, {"cat": "4.2"}, {"cat": "4.1.2"},
    )

    body = _offer(member_client, gp, part)
    entries = _sections(body)

    root = stage.cats["4"].id
    assert [(e["type"], e["key"]) for e in entries] == [
        ("kind", f"kind:{gp.under.id}"),
        ("kind", f"kind:{gp.above.id}"),
        ("rest", f"rest:{root}"),
    ]
    rest = entries[-1]
    assert (rest["work_category_id"], rest["root_id"], rest["title"], rest["code"]) == (
        root, root, "Остальное статьи", "4",
    )
    assert rest["line_ids"] == [part.rows[i].id for i in (0, 1, 3)]
    assert sorted(i for e in entries for i in e["line_ids"]) == sorted(r.id for r in part.rows)
    assert sum(_money(e["net_total"]) for e in entries) == D(6_000_000)
    assert D(rest["lines_totals"]["not_comparable"]["total"]["net"]) == D(3_000_000)


def test_no_rest_entry_without_lines_outside_the_sections(member_client, gp):
    part = gp.bid("Подрядчик А", {}, {"cat": "4.2"})

    assert [e["type"] for e in _sections(_offer(member_client, gp, part))] == ["kind", "kind"]


@pytest.mark.parametrize("with_rows", [False, True], ids=["model-only", "both-methods"])
def test_root_with_a_model_kind_keeps_its_article_entries(
    member_client, bare, db_session, with_rows
):
    bare.stage.cats["4.3"] = _Category(_category_id(db_session, "4.3"))
    model = bare.add_kind("4.3", "Вид модели")
    if with_rows:
        bare.under = bare.rows_kind("4.1", "Подземная часть")
    part = bare.bid("Подрядчик А", {"cat": "4"}, {"cat": "4.99"}, {}, {"cat": "4.3"})

    entries = _sections(_offer(member_client, bare, part))

    outside = [e for e in entries if e["type"] != "kind"]
    assert f"kind:{model.id}" not in {e["key"] for e in entries}
    # по статье — своя запись: статья вида модели без ответа идёт обычной строкой
    assert len(outside) == (3 if with_rows else 4)
    assert {e["type"] for e in outside} == {"article"}


def test_rest_entry_belongs_to_its_own_root(member_client, bare, db_session):
    """Два корня с видами `rows` и третий с видом модели; строки корней идут в смете вперемешку."""
    for code in ("2.1", "2.6", "5", "5.1", "5.2"):
        bare.stage.cats[code] = _Category(_category_id(db_session, code))
    bare.add_kinds()
    third = bare.rows_kind("5.1", "Третья часть")
    bare.add_kind("2.6", "Вид модели")
    part = bare.bid(
        "Подрядчик А",
        {"cat": "5.2"}, {"cat": "4.3"}, {"cat": "5.1"}, {"cat": "4.2"}, {"cat": "2.1"}, {},
        {"cat": "5"}, {"cat": "2.6", "unit": "M2", "family": None, "variant": False},
        {"cat": None}, {"cat": "4"},
    )

    entries = _sections(_offer(member_client, bare, part))

    cats, number = bare.stage.cats, {row.id: i for i, row in enumerate(part.rows)}
    assert [(e["key"], e["root_id"], [number[i] for i in e["line_ids"]]) for e in entries] == [
        (f"article:{cats['2.1'].id}", entries[0]["root_id"], [4]),
        (f"article:{cats['2.6'].id}", entries[0]["root_id"], [7]),
        (f"kind:{bare.under.id}", cats["4"].id, [5]),
        (f"kind:{bare.above.id}", cats["4"].id, [3]),
        (f"rest:{cats['4'].id}", cats["4"].id, [9, 1]),
        (f"kind:{third.id}", cats["5"].id, [2]),
        (f"rest:{cats['5'].id}", cats["5"].id, [6, 0]),
    ]


# ---------------------------------------------------------------------------
#  Окно вида
# ---------------------------------------------------------------------------


def test_window_lists_bids_and_contracts_that_have_lines_of_the_section(member_client, gp):
    full = gp.past()
    unfit = gp.past({"price": "10000"}, {"price": None, "qty": "1", "customer": "0"})
    other_article = gp.past({"cat": "4.2", "price": "10000"})
    part = gp.bid("Подрядчик А", {}, _UNPRICED)
    outside = gp.bid("Подрядчик Б", {"cat": "4.3"})

    window = _window(member_client, gp)

    assert window["kind"]["volume_method"] == "rows"
    assert [e["contract_id"] for e in window["estimates"] if e["contract_id"]] == [
        full.id, unfit.id,
    ]
    assert other_article.id not in {e["contract_id"] for e in window["estimates"]}
    entry = _entry(window, part)
    assert set(entry) >= _NEW_FIELDS
    assert (entry["has_rows"], entry["request_status"], entry["request_id"]) == (True, None, None)
    assert (entry["model_basis"], entry["check_basis"], entry["model_unit_price"]) == ([], [], None)
    # стоимость на сумму кубов, а не на делитель
    assert _money(entry["check_unit_price"]) == D(10000)
    assert (entry["volume_method"], D(entry["missing_volume"]), entry["rows_count"]) == (
        "rows", D(30), 2,
    )
    assert [D(u["missing_volume"]) for u in entry["unpriced"]] == [D(30)]
    past = _entry(window, unfit)
    assert past["has_rows"] is True
    assert [u["position_item_id"] for u in past["unpriced"]] == [unfit.rows[1].id]
    empty = _entry(window, outside)
    assert (empty["has_rows"], empty["volume_state"], empty["fingerprint"]) == (False, None, None)
    assert (empty["volume_method"], empty["rows_count"], empty["volume_facts"]) == ("rows", 0, None)


def test_window_gives_no_cubes_to_a_row_that_lost_its_total(member_client, gp):
    part = gp.bid("Подрядчик А", {}, _LOST)

    entry = _entry(_window(member_client, gp), part)

    assert [(u["reason"], u["missing_volume"]) for u in entry["unpriced"]] == [("no_total", None)]
    assert entry["price_state"] == "check"


def test_window_price_of_the_sum_does_not_follow_the_divisor(admin_client, gp):
    part = gp.bid("Подрядчик А", {}, _UNPRICED)
    _ok_put(admin_client, gp, part, "price", place="inside")

    entry = _entry(_window(admin_client, gp), part)

    assert (D(entry["volume"]), _money(entry["check_unit_price"])) == (D(130), D(10000))


def _changed(client, gp_, part, subject) -> tuple[bool, list[str]]:
    (found,) = (
        c for c in _entry(_window(client, gp_), part)["confirmations"] if c["subject"] == subject
    )
    return found["active"], found["changed"]


def test_dropped_confirmation_names_what_changed(admin_client, gp, db_session):
    part = gp.bid("Подрядчик А", {}, {"family": "foreign", "qty": "30"})
    _ok_put(admin_client, gp, part, "volume", source="check")
    assert _changed(admin_client, gp, part, "volume") == (True, [])

    db_session.execute(
        sa.update(CatalogContext)
        .where(CatalogContext.id == part.rows[1].context_id)
        .values(work_family_id=gp.concrete.id, work_variant_id=gp.cube.id)
    )

    assert _changed(admin_client, gp, part, "volume") == (False, ["rows", "sum"])


def test_dropped_confirmation_of_a_section_without_lines_names_the_rows(
    admin_client, gp, stage
):
    part = gp.bid("Подрядчик А", {}, {"family": "foreign", "qty": "30"})
    _ok_put(admin_client, gp, part, "volume", source="check")

    stage.chapter(part.proposal, "4.1").work_category_id = stage.cats["4.3"].id

    assert _entry(_window(admin_client, gp), part)["has_rows"] is False
    assert _changed(admin_client, gp, part, "volume") == (False, ["rows"])


def test_single_rate_changes_shown_money_and_not_the_deviation(member_client, gp):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А", {"price": "14400"})

    own = _kind_row(_offer(member_client, gp, part), gp.under)
    single = _kind_row(_offer(member_client, gp, part, single_rate="10"), gp.under)

    assert [D(x["unit_price"]["shown"]) for x in (own, single)] == [D(14400), D(13200)]
    assert (own["median_pct"], single["median_pct"]) == ("20.0", "20.0")
    entry = _entry(_window(member_client, gp, single_rate="10"), part)
    assert D(entry["check_unit_price"]["shown"]) == D(13200)


def test_inflation_series_changes_the_median_of_the_contracts(member_client, gp, db_session):
    gp.past()
    gp.past()
    part = gp.bid("Подрядчик А")
    series_id = series_with_years(db_session, SERIES_NAME, FULL_YEARS)

    plain = _kind_row(_offer(member_client, gp, part), gp.under)
    moved = _kind_row(
        _offer(member_client, gp, part, inflation_series_id=series_id), gp.under
    )

    assert _money(plain["history"]["median"]) == D(10000)
    assert _money(moved["history"]["median"]) > D(10000)
    assert _money(moved["unit_price"]) == _money(plain["unit_price"])


def test_member_reads_the_rows_window_and_cannot_confirm(member_client, gp):
    part = gp.bid("Подрядчик А", {}, {"family": "foreign", "qty": "30"})

    assert _offer(member_client, gp, part)["section_rows"]
    assert _entry(_window(member_client, gp), part)["has_rows"] is True
    response = _put(member_client, gp, part, "volume", source="check")

    assert response.status_code == 403
