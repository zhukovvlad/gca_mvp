"""Вывод по объёмам работ в ответах этапа и разбора КП.

Данные вымышленные: история с НДС 0, КП — 0 %, 20 % или 22 %. Числа ожиданий посчитаны руками.
"""
from __future__ import annotations

from decimal import Decimal

import pytest

from config import settings
from crud.volume_verdict_view import volume_parts_view, volume_verdict_view
from models import EstimateAdditionalWork
from services.volume_verdict import VolumePart, VolumeVerdict
from tests import comparison_fixtures as fx
from tests.integration.test_our_price_load import World
from tests.integration.test_our_price_offer_api import _line_of, _ok, _other_family, _put
from tests.integration.test_our_price_round_api import (
    FULL_YEARS,
    SERIES_NAME,
    Stage,
    _participant,
    count_statements,
)
from tests.integration.test_our_price_round_api import _ok as _round_ok
from tests.integration.test_price_basis_scene import Kit, _contract, _work_type
from tests.integration.test_section_kinds_api import _checked_scene, _put_volume
from tests.integration.test_section_scene import Sections

pytestmark = pytest.mark.integration

D = Decimal


@pytest.fixture
def world(db_session, factories, admin_user):
    return World(db_session, factories, admin_user)


@pytest.fixture
def stage(world, db_session, factories):
    return Stage(world, db_session, factories)


@pytest.fixture
def sections(world, stage, db_session, factories):
    found = Sections(world, stage, db_session, factories)
    found.zc.price_basis = "volume"
    db_session.flush()
    return found


def _additional(db, part, amount, category=None, *, ordinal):
    """Дополнительная работа со статьёй или без неё."""
    found = EstimateAdditionalWork(
        proposal_id=part.proposal.id,
        ordinal=ordinal,
        title="Дополнительные работы",
        total_amount=D(amount),
        work_category_id=None if category is None else category.id,
        chapter_ref_raw=None if category is None else category.code,
        raw_line=None if category is None else f"{category.code} Дополнительные работы",
    )
    db.add(found)
    db.flush()
    return found


class Lines:
    """Нулевой цикл без видов разделов, КП с НДС 20 %.

    Статья `R`: строка 1200 нетто (10 × 120) против медианы 100 — «по нашим ценам» 1000.
    Статья `R2`: строка 500 без аналогов и строка-корректировка −50. Допработы нетто: `R` +100,
    без статьи +50.
    """

    def __init__(self, stage_, db, *, basis="volume", contracts=2, additional=True, vat=D("20")):
        self.stage, self.db = stage_, db
        self.work_type = _work_type(db, stage_, basis)
        _contract(stage_, "100", self.work_type)
        if contracts == 2:
            _contract(stage_, "100", self.work_type, other=True)
        self.round = stage_.round()
        self.part = stage_.participant(self.round, "Подрядчик А", vat=vat)
        self.line = _put(stage_, self.part.proposal, "R", D("144"))
        self.bare = _put(stage_, self.part.proposal, "R2", D("60"), variant=None)
        self.correction = _put(stage_, self.part.proposal, "R2", D("-60"), qty=D("1"), variant=None)
        if additional:
            _additional(db, self.part, "120", stage_.cats["R"], ordinal=1)
            _additional(db, self.part, "60", ordinal=2)

    def round_view(self, client, **params):
        self.db.flush()
        return _round_ok(client, self.stage.tender, self.round, **params)

    def offer_view(self, client, part=None, **params):
        self.db.flush()
        return _ok(client, self.stage.tender, self.round, part or self.part, **params)


def _money(net, rate="1.2"):
    return (D(net), D(net) * D(rate))


def _read(verdict):
    """Вывод в виде чисел: деньги — пары, проценты — строки как есть."""
    if verdict is None:
        return None
    pair = {
        key: None if verdict[key] is None else (D(verdict[key]["net"]), D(verdict[key]["shown"]))
        for key in ("amount", "ours", "difference", "negative")
    }
    return {**verdict, **pair}


def _expected(status, amount, ours, difference, negative, pct, coverage, single, rate="1.2"):
    pair = lambda v: None if v is None else _money(v, rate)  # noqa: E731
    return {
        "status": status,
        "amount": pair(amount),
        "ours": pair(ours),
        "difference": pair(difference),
        "negative": pair(negative),
        "pct": pct,
        "coverage_pct": coverage,
        "single_contract_pct": single,
    }


#: 1200 из 1200 + 500 + 100 + 50 = 1850 — 64,86 %, вниз до 64,8.
WHOLE = _expected("ok", "1200", "1000", "200", "-50", "20.0", "64.8", "0.0")
#: Корни: `R` — 1200 из 1300; `R2` — сравнимого нет, работ 500; без статьи — 50.
ROOTS = {
    "R": _expected("ok", "1200", "1000", "200", "0", "20.0", "92.3", "0.0"),
    "R2": _expected("none", None, None, None, "-50", None, "0.0", None),
    None: _expected("none", None, None, None, "0", None, "0.0", None),
}


def _of_root(rows, stage_, name):
    root = None if name is None else stage_.cats[name].id
    (found,) = (row for row in rows if row["work_category_id"] == root)
    return found


def _cell(row, part):
    (found,) = (c for c in row["cells"] if c["offer_id"] == part.offer.id)
    return found


def _keys(body):
    if isinstance(body, dict):
        for key, value in body.items():
            yield key
            yield from _keys(value)
    elif isinstance(body, list):
        for value in body:
            yield from _keys(value)


# -- два экрана ----------------------------------------------------------------


def test_the_participant_has_one_verdict_on_both_screens(member_client, db_session, stage):
    scene = Lines(stage, db_session)

    round_ = scene.round_view(member_client)
    offer = scene.offer_view(member_client)

    on_stage = _participant(round_, scene.part)["volume_verdict"]
    assert _read(on_stage) == WHOLE
    assert offer["participants"][0]["volume_verdict"] == on_stage
    assert _cell(round_["total"], scene.part)["volume_verdict"] == on_stage
    assert offer["total"]["volume_verdict"] == on_stage
    assert "section_rows" not in offer


@pytest.mark.parametrize("root", ["R", "R2", None], ids=["compared", "bare", "unallocated"])
def test_an_article_takes_its_own_additional_works(member_client, db_session, stage, root):
    scene = Lines(stage, db_session)

    round_ = scene.round_view(member_client)
    offer = scene.offer_view(member_client)

    cell = _cell(_of_root(round_["articles"], stage, root), scene.part)["volume_verdict"]
    assert _read(cell) == ROOTS[root]
    assert _of_root(offer["articles"], stage, root)["volume_verdict"] == cell


def test_an_additional_work_of_a_nested_article_goes_to_its_root(member_client, db_session, stage):
    scene = Lines(stage, db_session, additional=False)
    _additional(db_session, scene.part, "120", stage.cats["G"], ordinal=1)

    round_ = scene.round_view(member_client)
    offer = scene.offer_view(member_client)

    # 1200 из 1200 + 100
    cell = _cell(_of_root(round_["articles"], stage, "R"), scene.part)["volume_verdict"]
    assert cell["coverage_pct"] == "92.3"
    assert _of_root(offer["articles"], stage, "R")["volume_verdict"] == cell


def test_a_negative_additional_work_goes_to_the_negative_of_its_root(
    member_client, db_session, stage, monkeypatch
):
    """Схема отрицательную допработу не пускает, поэтому загрузчик подменён."""
    scene = Lines(stage, db_session, additional=False)
    estimate_id = scene.part.estimate.id
    monkeypatch.setattr(
        "crud.our_price.load_additional_works",
        lambda db, ids: {i: [(stage.cats["R"].id, D("-24"))] if i == estimate_id else [] for i in ids},
    )

    body = scene.round_view(member_client)

    cell = _cell(_of_root(body["articles"], stage, "R"), scene.part)["volume_verdict"]
    assert _read(cell) == _expected("ok", "1200", "1000", "200", "-20", "20.0", "100.0", "0.0")
    assert D(_participant(body, scene.part)["volume_verdict"]["negative"]["net"]) == D(-70)


@pytest.mark.parametrize(("contracts", "single"), [(2, "0.0"), (1, "64.8")])
def test_the_share_of_a_single_contract(member_client, db_session, stage, contracts, single):
    scene = Lines(stage, db_session, contracts=contracts)

    verdict = _participant(scene.round_view(member_client), scene.part)["volume_verdict"]

    assert verdict["single_contract_pct"] == single


@pytest.mark.parametrize("amount", ["NaN", "Infinity"])
def test_additional_works_without_a_finite_sum_are_left_out(member_client, db_session, stage, amount):
    scene = Lines(stage, db_session)
    _additional(db_session, scene.part, amount, stage.cats["R"], ordinal=4)

    verdict = _participant(scene.round_view(member_client), scene.part)["volume_verdict"]
    offer = scene.offer_view(member_client)

    assert _read(verdict) == WHOLE
    assert offer["participants"][0]["volume_verdict"] == verdict


# -- классовые числа -------------------------------------------------------------


@pytest.mark.parametrize("basis", ["volume", "area"])
def test_class_numbers_on_the_stage(member_client, db_session, stage, basis):
    scene = Lines(stage, db_session, basis=basis)

    body = scene.round_view(member_client)

    by_area = basis == "area"
    participant = _participant(body, scene.part)
    assert (participant["class_median_pct"] is not None) is by_area
    assert (participant["class_median_per_sqm"] is not None) is by_area
    article = _of_root(body["articles"], stage, "R")
    for row in (article, body["total"]):
        cell = _cell(row, scene.part)
        assert (row["ours_class_per_sqm"] is not None) is by_area
        assert (cell["ours_class_per_sqm"] is not None) is by_area
        assert (cell["whole"] is not None) is by_area
        assert cell["per_sqm"] is not None
    assert participant["per_sqm"] is not None
    assert (body["history"]["per_sqm"] != []) is by_area


def test_class_medians_of_the_breakdown_are_empty_by_volume(member_client, sections):
    contract = sections.contract()
    contract.object.rate_class = sections.stage.rate_class
    part = sections.kp("Подрядчик А")
    sections.answer()

    body = sections.offer_view(member_client, part)

    for row in (*body["articles"], body["total"]):
        assert (row["ours_class_median"], row["ours_class_contracts"], row["ours_class_median_pct"]) == (
            None, None, None,
        )
        assert (row["whole"], row["ours_class_per_sqm"]) == (None, None)
    assert body["history"]["per_sqm"] == []


def test_without_area_there_is_a_verdict_but_no_price_per_sqm(member_client, db_session, factories, world):
    stage_ = Stage(world, db_session, factories, area=None)
    scene = Lines(stage_, db_session)

    body = scene.round_view(member_client)

    participant = _participant(body, scene.part)
    assert participant["per_sqm"] is None
    assert participant["per_sqm_reason"] == "no_area"
    assert _read(participant["volume_verdict"]) == WHOLE
    assert _read(_cell(_of_root(body["articles"], stage_, "R"), scene.part)["volume_verdict"]) == ROOTS["R"]


# -- несчитаемый участник --------------------------------------------------------


@pytest.mark.parametrize("params", [{}, {"single_rate": "20"}], ids=["own-rate", "single-rate"])
def test_a_participant_that_is_not_counted_has_a_null_verdict(member_client, db_session, stage, params):
    scene = Lines(stage, db_session)
    unknown = stage.participant(scene.round, "Подрядчик Б", vat=None)
    _put(stage, unknown.proposal, "R", D("144"))
    absent = stage.participant(scene.round, "Подрядчик В", estimate=False)

    body = scene.round_view(member_client, **params)

    for part in (unknown, absent):
        assert _participant(body, part)["volume_verdict"] is None
        for row in (*body["articles"], body["total"]):
            assert _cell(row, part)["volume_verdict"] is None
    assert _participant(body, scene.part)["volume_verdict"] is not None


def test_the_breakdown_of_an_unknown_vat_base_has_no_verdict(member_client, sections, db_session):
    sections.contract()
    part = sections.kp("Подрядчик А", vat=None)
    sections.answer()

    body = sections.offer_view(member_client, part)

    (participant,) = body["participants"]
    assert (participant["volume_verdict"], participant["volume_parts"]) == (None, [])
    assert body["total"]["volume_verdict"] is None
    assert body["section_rows"]
    assert [row["volume_verdict"] for row in (*body["articles"], *body["section_rows"])] == [None] * (
        len(body["articles"]) + len(body["section_rows"])
    )


# -- ставка показа и ИПЦ ----------------------------------------------------------


def test_the_shown_rate_changes_only_the_shown_money(member_client, db_session, stage):
    scene = Lines(stage, db_session)

    round_ = scene.round_view(member_client, single_rate="22")
    offer = scene.offer_view(member_client, single_rate="22")

    expected = _expected("ok", "1200", "1000", "200", "-50", "20.0", "64.8", "0.0", rate="1.22")
    assert _read(_participant(round_, scene.part)["volume_verdict"]) == expected
    assert _read(offer["participants"][0]["volume_verdict"]) == expected
    (rest,) = offer["participants"][0]["volume_parts"]
    assert (D(rest["amount"]["shown"]), D(rest["ours"]["shown"]), rest["pct"]) == (D(1464), D(1220), "20.0")


def test_the_series_changes_ours_and_not_the_kp(member_client, db_session, stage):
    scene = Lines(stage, db_session)
    series_id = fx.series_with_years(db_session, SERIES_NAME, FULL_YEARS)

    plain = _participant(scene.round_view(member_client), scene.part)["volume_verdict"]
    body = scene.offer_view(member_client, inflation_series_id=series_id)
    adjusted = body["participants"][0]["volume_verdict"]

    assert adjusted["amount"] == plain["amount"]
    median = D(_line_of(body, scene.line)["range"]["median"]["net"])
    assert median > D(100)
    assert D(adjusted["ours"]["net"]) == (median * 10).quantize(D("0.01"))
    assert D(adjusted["pct"]) < D(plain["pct"])


# -- порог ------------------------------------------------------------------------


def _threshold_scene(stage_, db, *, price, rest):
    """Сравнимая строка `10 × price` против медианы 100 и дополнительная работа `rest`, НДС КП 0."""
    scene = Lines(stage_, db, additional=False, vat=D("0"))
    db.delete(scene.bare)
    db.delete(scene.correction)
    scene.line.unit_cost_total = D(price)
    scene.line.total_cost_total = D(price) * 10
    _additional(db, scene.part, rest, ordinal=1)
    return scene


@pytest.mark.parametrize(
    ("price", "rest", "status", "pct", "coverage"),
    [
        ("499.9", "5001", "low", None, "49.9"),
        ("499.99999", "5000.0001", "low", None, "49.9"),
        ("500", "5000", "ok", "400.0", "50.0"),
    ],
)
def test_the_threshold_is_compared_before_rounding(
    member_client, db_session, stage, price, rest, status, pct, coverage
):
    scene = _threshold_scene(stage, db_session, price=price, rest=rest)

    verdict = _participant(scene.round_view(member_client), scene.part)["volume_verdict"]

    assert (verdict["status"], verdict["pct"], verdict["coverage_pct"]) == (status, pct, coverage)
    assert verdict["amount"] is not None and verdict["difference"] is not None


def test_an_article_may_be_low_inside_an_ok_kp(member_client, db_session, stage):
    scene = Lines(stage, db_session, additional=False)
    _put(stage, scene.part.proposal, "R2", D("144"), qty=D("1"))

    body = scene.round_view(member_client)

    assert _participant(body, scene.part)["volume_verdict"]["status"] == "ok"
    cell = _cell(_of_root(body["articles"], stage, "R2"), scene.part)["volume_verdict"]
    # 120 из 620 — 19,35 %; корректировка −50 в долю не входит
    assert (cell["status"], cell["pct"], cell["coverage_pct"]) == ("low", None, "19.3")


@pytest.mark.parametrize("price", ["100", "99.96"], ids=["at-median", "just-below"])
def test_a_zero_percent_has_no_minus(member_client, db_session, stage, price):
    scene = Lines(stage, db_session, additional=False, vat=D("0"))
    scene.line.unit_cost_total = D(price)
    scene.line.total_cost_total = D(price) * 10

    offer = scene.offer_view(member_client)

    assert offer["participants"][0]["volume_verdict"]["pct"] == "0.0"
    assert offer["participants"][0]["volume_parts"][0]["pct"] == "0.0"


def test_the_views_never_answer_a_negative_zero():
    tiny = D("-1E-98")
    verdict = VolumeVerdict("ok", D(100), D(100), tiny, tiny, D(1), D(0), tiny)
    part = VolumePart(None, 1, None, D(100), D(100), tiny, tiny, D(1))

    view = volume_verdict_view(verdict, D("20"))
    (rest,) = volume_parts_view((part,), (), D("20"))

    for found in (view["difference"], view["negative"], rest["difference"]):
        assert (str(found["net"]), str(found["shown"])) == ("0.00", "0.00")
    assert (view["pct"], rest["pct"]) == ("0.0", "0.0")


# -- разделы ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("min_objects", "amount", "ours", "coverage", "pct"),
    # раздел сравнён: 120 против 1 × 50; не сравнён: строка работ 100 против 50 × 1, комплект 20 вне
    [(1, "120", "50", "100.0", "140.0"), (2, "100", "50", "83.3", "100.0")],
    ids=["compared", "not-compared"],
)
def test_a_kit_of_a_section(
    member_client, db_session, factories, world, stage, min_objects, amount, ours, coverage, pct
):
    kit = Kit(world, stage, db_session, factories, basis="volume", min_objects=min_objects)

    offer = kit.s.offer_view(member_client, kit.part)
    round_ = kit.s.round_view(member_client)

    verdict = _participant(round_, kit.part)["volume_verdict"]
    assert offer["participants"][0]["volume_verdict"] == verdict
    assert (D(verdict["amount"]["net"]), D(verdict["ours"]["net"])) == (D(amount), D(ours))
    assert (verdict["coverage_pct"], verdict["pct"]) == (coverage, pct)
    article = _of_root(offer["articles"], stage, "R")
    assert article["volume_verdict"] == verdict
    assert _cell(_of_root(round_["articles"], stage, "R"), kit.part)["volume_verdict"] == verdict
    assert D(offer["participants"][0]["totals"]["kp_total"]["net"]) == D(120)
    (part,) = offer["participants"][0]["volume_parts"]
    assert D(part["amount"]["net"]) == D(amount)


def test_second_level_rows_leave_additional_works_out(member_client, db_session, factories, world, stage):
    kit = Kit(world, stage, db_session, factories, basis="volume")
    _additional(db_session, kit.part, "30", stage.cats["R"], ordinal=1)

    offer = kit.s.offer_view(member_client, kit.part)

    # 120 из 150
    assert _of_root(offer["articles"], stage, "R")["volume_verdict"]["coverage_pct"] == "80.0"
    (row,) = offer["section_rows"]
    assert row["type"] == "kind"
    assert row["history"]["scope"] == "any"
    assert row["volume_verdict"]["coverage_pct"] == "100.0"
    assert D(row["volume_verdict"]["amount"]["net"]) == D(120)


def test_parts_name_the_kind_and_the_rest(member_client, db_session, factories, world, stage):
    kit = Kit(world, stage, db_session, factories, basis="volume")
    other, variant = _other_family(stage)
    _contract(stage, "100", kit.s.zc, cat="R2", family=other, variant=variant)
    _put(stage, kit.part.proposal, "R2", D("110"), family=other, variant=variant)

    offer = kit.s.offer_view(member_client, kit.part)

    rest, section = offer["participants"][0]["volume_parts"]
    assert (section["kind_id"], section["title"], section["lines"], section["contracts"]) == (kit.kind.id, "Вид Р", 2, 1)
    assert (D(section["difference"]["net"]), section["pct"], section["coverage_pct"]) == (D(70), "140.0", "100.0")
    assert (rest["kind_id"], rest["title"], rest["lines"], rest["contracts"]) == (
        None, "Остальные работы", 1, None,
    )
    assert (D(rest["amount"]["net"]), D(rest["ours"]["net"]), rest["pct"]) == (D(1100), D(1000), "10.0")


def test_equal_parts_follow_the_order_of_articles(member_client, sections, db_session):
    """Виды заведены в обратном порядке статей; разница у разделов одна и та же."""
    late = sections.kind
    late.work_category_id = sections.stage.cats["R2"].id
    late.sort_order = 0
    early = sections.add_kind("R", "Вид А")
    early.sort_order = 1
    db_session.flush()
    contract = sections.contract((("800", "50"), ("1200", "50")))
    for price in ("800", "1200"):
        sections.row(contract.proposal_, price, "50", cat="R2")
    part = sections.kp("Подрядчик А", vat=D("0"))
    for _ in range(2):
        sections.row(part.proposal, "1440", "50", cat="R2")
    sections.answer()

    offer = sections.offer_view(member_client, part)

    first, second = offer["participants"][0]["volume_parts"]
    assert first["difference"] == second["difference"]
    assert [first["kind_id"], second["kind_id"]] == [early.id, late.id]


def test_a_confirmed_volume_changes_the_next_verdict(admin_client, sections, monkeypatch):
    monkeypatch.setattr(settings, "STAGE_SCENE_CACHE_TTL_S", 600)
    _, part = _checked_scene(sections, admin_client)
    before = sections.offer_view(admin_client, part)["participants"][0]["volume_verdict"]

    assert _put_volume(admin_client, sections, part, volume="200").status_code == 204

    after = sections.offer_view(admin_client, part)["participants"][0]["volume_verdict"]
    # 144 000 КП против 1000 × 200
    assert (D(after["amount"]["net"]), D(after["ours"]["net"]), after["pct"]) == (D(120000), D(200000), "-40.0")
    assert after != before
    assert _participant(sections.round_view(admin_client), part)["volume_verdict"] == after


# -- запросы к базе ----------------------------------------------------------------


def _statements(db, client, url):
    with count_statements(db) as seen:
        response = client.get(url)
    assert response.status_code == 200, response.text
    return seen


def _url(scene):
    return f"/api/v1/tenders/{scene.stage.tender.id}/rounds/{scene.round.id}/our-price"


def _additional_reads(seen):
    return sum("estimate_additional_works" in statement for statement in seen)


def test_the_stage_queries_do_not_grow_with_participants(member_client, db_session, stage):
    scene = Lines(stage, db_session)
    stage.participant(scene.round, "Подрядчик Б")
    stage.participant(scene.round, "Подрядчик Я", estimate=False)
    url = _url(scene)
    small = _statements(db_session, member_client, url)
    for name in ("Подрядчик В", "Подрядчик Г"):
        part = stage.participant(scene.round, name)
        _put(stage, part.proposal, "R", D("144"))
        _additional(db_session, part, "10", ordinal=1)
    url = _url(scene)

    large = _statements(db_session, member_client, url)

    assert len(small) == len(large)
    assert (_additional_reads(small), _additional_reads(large)) == (1, 1)


@pytest.mark.parametrize(("basis", "stage_reads"), [("volume", 1), ("area", 0)])
def test_additional_works_are_read_once(member_client, db_session, stage, basis, stage_reads):
    scene = Lines(stage, db_session, basis=basis)
    url = _url(scene)

    on_stage = _statements(db_session, member_client, url)
    breakdown = _statements(db_session, member_client, f"{url}/offers/{scene.part.offer.id}")

    assert _additional_reads(on_stage) == stage_reads
    assert _additional_reads(breakdown) == 1


# -- площадь -----------------------------------------------------------------------


@pytest.mark.parametrize("with_kind", [False, True], ids=["without-kinds", "with-kinds"])
def test_by_area_there_is_no_verdict_anywhere(member_client, db_session, factories, world, stage, with_kind):
    if with_kind:
        kit = Kit(world, stage, db_session, factories, basis="area")
        bodies = (kit.s.round_view(member_client), kit.s.offer_view(member_client, kit.part))
        assert bodies[1]["section_rows"]
    else:
        scene = Lines(stage, db_session, basis="area")
        bodies = (scene.round_view(member_client), scene.offer_view(member_client))

    for body in bodies:
        assert not {"volume_verdict", "volume_parts"} & set(_keys(body))


def test_by_volume_there_are_amounts_but_no_sums_to_the_class(member_client, db_session, stage):
    scene = Lines(stage, db_session)

    round_ = scene.round_view(member_client)
    offer = scene.offer_view(member_client)

    assert round_["ours_class"] is None
    assert round_["total"]["ours_class_whole"] is None
    for view in (_participant(round_, scene.part), offer["participants"][0]):
        assert view["class_median_whole"] is None
        assert view["to_class_median"] is None
    cell = _cell(round_["total"], scene.part)
    # сумма сметы вместе с дополнительными работами: 1200 + 500 - 50 + 100 + 50
    assert D(cell["amount"]["net"]) == D("1800")
    assert cell["amount"] == _participant(round_, scene.part)["totals"]["kp_total"]
    assert cell["whole_pct"] is None
    assert offer["total"]["amount"] == cell["amount"]
