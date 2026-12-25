"""Владельцы строк, объём, пригодность цены и отпечаток подтверждения. Данные вымышленные."""
import json
from dataclasses import replace
from decimal import Decimal as D

import pytest

from config import Settings
from services.section_kinds import KindSpec
from services.section_rows import SectionRow
from services.section_volume import (
    Confirmation,
    Unpriced,
    assign_owners,
    fingerprint,
    price_state,
    thickness_source,
    volume_state,
)
from services.section_volume_request import AnswerGroup, SectionAnswer, build_request

SETTINGS = Settings(_env_file=None, SECRET_KEY="k" * 32)

CONCRETE, JET, ANCHOR, PILE, TRENCH, PUMP, OTHER = 100, 101, 102, 200, 103, 300, 900


def kind(**kw) -> KindSpec:
    values = dict(
        id=1, work_category_id=5, work_type_id=1, title="Стена в грунте", unit_code="M2",
        unit_label="м² стены", description="площадь.", divisor="thickness", check_mode="sum",
        min_objects=1, sort_order=10, version=1, check_families=frozenset({CONCRETE}),
        excluded_families=frozenset({JET, ANCHOR}),
    )
    values.update(kw)
    return KindSpec(**values)


WALL = kind()
PILES = kind(id=2, title="Буросекущиеся сваи", unit_code="M3", unit_label="м³ бетона",
             divisor="none", sort_order=20, check_families=frozenset({PILE}),
             excluded_families=frozenset())
PUMPING = kind(id=3, title="Водопонижение", unit_code="MON", unit_label="месяц", divisor="none",
               check_mode="max", sort_order=30, check_families=frozenset({PUMP}),
               excluded_families=frozenset())
KINDS = [WALL, PILES]

CHAPTERS = {10: ("Стена в грунте 600 мм",), 11: ("Сваи",), 12: ("Разное",)}


def row(rid, chapter=10, *, qty="300", unit="M3", family=CONCRETE, thickness="600",
        title=None, **kw) -> SectionRow:
    values = dict(
        position_item_id=rid, lot_key="lot_1", position_key=str(rid), chapter_item_id=chapter,
        chapter_chain=(chapter,), path=CHAPTERS[chapter], title=title or f"Работа {rid}",
        unit_code=unit, customer_qty=None, own_qty=None if qty is None else D(qty),
        unit_price=D("10"), total=D("100"), is_system=False, family_id=family,
        family_title=None, thickness_mm=None if thickness is None else D(thickness),
        vat_base=None, comment=None, work_category_id=5,
    )
    values.update(kw)
    return SectionRow(**values)


class Case:
    """Смета одной статьи: запрос, ответ по названиям разделов и владельцы."""

    def __init__(self, rows, sections, groups=None, kinds=KINDS):
        self.rows, self.kinds = rows, kinds
        self.request = build_request(rows, kinds, settings=SETTINGS)
        verdicts = {
            f"S{n}": sections[chapter] for n, chapter in enumerate(self.request.chapter_ids, 1)
        }
        self.answer = SectionAnswer(
            sections=verdicts,
            groups={
                title: tuple(AnswerGroup(*g) for g in items)
                for title, items in (groups or {}).items()
            },
            reasons={},
        )
        self.ownership = assign_owners(rows, self.answer, self.request, kinds)

    def volume(self, spec=WALL, *, peers=None, confirmation=None, status="done"):
        return volume_state(spec, self.ownership, self.answer, self.request, peers or {},
                            request_status=status, confirmation=confirmation)

    def price(self, spec=WALL, *, peers=None, confirmation=None):
        return price_state(spec, self.ownership, peers or {}, confirmation=confirmation)

    def mark(self, spec=WALL, *, unpriced=None):
        return fingerprint(spec, self.ownership, self.request, self.answer, self.volume(spec),
                           unpriced=unpriced)


def ids(rows):
    return [r.position_item_id for r in rows]


def wall_case(rows=None, groups=((1, 600, "S1"),), sections=None, kinds=KINDS):
    rows = rows if rows is not None else [row(1, qty="300")]
    return Case(rows, sections or {10: WALL.title, 11: PILES.title, 12: "прочее"},
                {WALL.title: list(groups)}, kinds)


# --- владельцы ---

def test_every_row_has_exactly_one_owner():
    rows = [row(i, 10) for i in range(1, 71)]
    rows += [row(i, 11, family=PILE, unit="M3") for i in range(71, 111)]
    rows += [row(i, 12, family=OTHER) for i in range(111, 146)]
    case = Case(rows, {10: WALL.title, 11: PILES.title, 12: "прочее"})
    own = case.ownership
    assert (len(own.by_kind[WALL.id]), len(own.by_kind[PILES.id]), len(own.rest)) == (70, 40, 35)
    everything = ids(own.by_kind[WALL.id]) + ids(own.by_kind[PILES.id]) + ids(own.rest)
    assert sorted(everything) == list(range(1, 146))


def test_excluded_families_go_to_rest():
    rows = [row(1), row(2, family=JET, unit="M"), row(3, family=ANCHOR, unit="PCS")]
    own = wall_case(rows).ownership
    assert ids(own.by_kind[WALL.id]) == [1]
    assert ids(own.excluded[WALL.id]) == [2, 3]
    assert ids(own.rest) == [2, 3]
    assert own.excluded[PILES.id] == ()


@pytest.mark.parametrize("verdict", ["прочее", "не ясно"])
def test_other_and_unclear_sections_go_to_rest(verdict):
    case = Case([row(1, family=OTHER), row(2, 11, family=PILE)], {10: verdict, 11: PILES.title})
    assert ids(case.ownership.rest) == [1]
    assert ids(case.ownership.by_kind[PILES.id]) == [2]
    assert case.ownership.unclear_kinds == frozenset()


def test_unclear_section_with_check_rows_marks_kind():
    case = Case([row(1), row(2, 12)], {10: WALL.title, 12: "не ясно"},
                {WALL.title: [(1, 600, "S1")]})
    assert case.ownership.unclear_kinds == frozenset({WALL.id})
    result = case.volume()
    assert (result.state, result.reasons) == ("check", ("unclear_section",))


def test_unclear_section_with_check_row_without_volume_does_not_mark():
    case = Case([row(1), row(2, 12, qty=None)], {10: WALL.title, 12: "не ясно"})
    assert case.ownership.unclear_kinds == frozenset()


def test_section_with_check_families_of_two_kinds_is_unclear():
    rows = [row(1), row(2, family=PILE), row(3, 11, family=PILE)]
    case = Case(rows, {10: WALL.title, 11: PILES.title})
    assert ids(case.ownership.rest) == [1, 2]
    assert case.ownership.by_kind[WALL.id] == ()
    assert case.ownership.unclear_kinds == frozenset({WALL.id, PILES.id})


def test_foreign_check_row_without_volume_keeps_section():
    case = Case([row(1), row(2, family=PILE, qty=None)], {10: WALL.title})
    assert ids(case.ownership.by_kind[WALL.id]) == [1, 2]
    assert case.ownership.unclear_kinds == frozenset()


def test_family_checked_by_both_kinds_is_not_foreign():
    piles = replace(PILES, check_families=frozenset({PILE, CONCRETE}))
    case = Case([row(1)], {10: WALL.title}, kinds=[WALL, piles])
    assert ids(case.ownership.by_kind[WALL.id]) == [1]


def test_kind_section_without_check_family_stays_with_kind():
    case = Case([row(1, family=OTHER), row(2, family=None)], {10: WALL.title})
    assert ids(case.ownership.by_kind[WALL.id]) == [1, 2]


def test_parent_without_own_rows_changes_nothing():
    rows = [row(1, chapter_chain=(99, 10), path=("Общий раздел", "Стена"))]
    case = Case(rows, {10: WALL.title})
    assert case.request.chapter_ids == (10,)
    assert ids(case.ownership.by_kind[WALL.id]) == [1]


# --- стена ---

def test_wall_two_thicknesses():
    rows = [row(1, qty="300", title="Бетон шириной 0,6м", thickness="600"),
            row(2, qty="300", title="Бетон 400 мм", thickness="400")]
    result = wall_case(rows, [(1, 600, "1"), (2, 400, "2")]).volume()
    assert result.model_volume == D("1250")
    assert result.check_volume == D("1250")
    assert (result.state, result.volume, result.basis) == ("confirmed", D("1250"), (1, 2))


@pytest.mark.parametrize("title", ["шириной 0,6м", "толщиной 600 мм", "600ММ, участок 1",
                                   "стена 0.6 м, бетон 0,6 м³", "600 мм и ещё раз 0,6 м",
                                   "600мм, 5 машин, 300 м2"])
def test_size_read_from_source(title):
    result = wall_case([row(1, title=title)], [(1, 600, "1")]).volume()
    assert (result.state, result.model_volume) == ("confirmed", D("500"))


@pytest.mark.parametrize(
    ("title", "thickness_mm", "catalog", "source"),
    [
        ("объём 0,6 м³", 600, None, "1"),
        ("объём 0,6 м3", 600, None, "1"),
        ("стена 600 мм или 800 мм", 600, "600", "1"),
        ("стена 600 мм", 800, "600", "1"),
        ("стена 600 мм", 600, "800", "1"),
        ("стена 600 мм", 600, "600", "7"),
        ("стена 600 мм", 600, "600", "S7"),
        ("стена 600 мм", 600, "600", "S0"),
        ("стена 600 мм", 600, "600", "0"),
        ("стена 600 мм", 600, "600", "номер"),
        ("стена 600 мм", 600, "600", None),
        ("стена 600 мм", None, "600", "1"),
        ("стена 0 мм", 0, None, "1"),
    ],
)
def test_thickness_disagreement_is_not_assembled(title, thickness_mm, catalog, source):
    case = wall_case([row(1, title=title, thickness=catalog)], [(1, thickness_mm, source)])
    result = case.volume()
    assert result.state == "check"
    assert "not_assembled" in result.reasons
    assert (result.model_volume, result.volume, result.basis) == (None, None, ())


def test_thickness_from_section_path():
    assert wall_case([row(1)], [(1, 600, "S1")]).volume().model_volume == D("500")


def test_thickness_from_row_of_another_section():
    rows = [row(1), row(2, 12, family=OTHER, title="Траншея шириной 0,6м", unit="M")]
    assert wall_case(rows, [(1, 600, "2")]).volume().model_volume == D("500")


# --- сборка ---

@pytest.mark.parametrize(
    ("rows", "groups"),
    [
        ([row(1)], [(5, 600, "S1")]),
        ([row(1)], [(0, 600, "S1")]),
        ([row(1)], [(1, 600, "S1"), (1, 600, "S1")]),
        ([row(1), row(2, 11, family=PILE)], [(2, 600, "S1")]),
        ([row(1), row(2, family=JET)], [(2, 600, "S1")]),
        ([row(1), row(2, qty=None, family=OTHER)], [(2, 600, "S1")]),
        ([row(1), row(2, unit="M2", family=OTHER)], [(2, 600, "S1")]),
    ],
    ids=["outside", "zero", "repeat", "other-kind", "excluded", "no-volume", "unit"],
)
def test_bad_reference_is_not_assembled(rows, groups):
    result = wall_case(rows, groups).volume()
    assert (result.state, result.reasons) == ("check", ("not_assembled",))
    assert result.model_volume is None


def test_unit_of_plain_kind_is_kind_unit():
    rows = [row(1, 11, family=OTHER, unit="M"), row(2, 11, family=PILE)]
    case = Case(rows, {11: PILES.title}, {PILES.title: [(1, None, None)]})
    assert case.volume(PILES).reasons == ("not_assembled",)


# --- сверка ---

@pytest.mark.parametrize(("mode", "expected"), [("max", "8"), ("sum", "14")])
def test_check_mode(mode, expected):
    spec = replace(PUMPING, check_mode=mode)
    rows = [row(1, qty="6", unit="MON", family=PUMP), row(2, qty="8", unit="MON", family=PUMP)]
    case = Case(rows, {10: spec.title}, {spec.title: [(2, None, None)]}, kinds=[spec])
    assert case.volume(spec).check_volume == D(expected)


def pile_case(named=(1,)):
    rows = [row(1, 11, qty="1622.04", family=PILE, unit_price=None, total=None),
            row(2, 11, qty="1622.04", family=PILE)]
    return Case(rows, {11: PILES.title}, {PILES.title: [(n, None, None) for n in named]})


def test_piles_sum_includes_unpriced_row():
    result = pile_case((1, 2)).volume(PILES)
    assert result.check_volume == D("3244.08")
    assert (result.state, result.volume) == ("confirmed", D("3244.08"))


def test_piles_one_grade_named_then_confirmed_by_check():
    case = pile_case()
    result = case.volume(PILES)
    assert (result.state, result.reasons) == ("check", ("mismatch",))
    assert (result.volume, result.check_volume) == (D("1622.04"), D("3244.08"))
    confirmation = Confirmation("volume", result.check_volume, None, case.mark(PILES)[0])
    confirmed = case.volume(PILES, confirmation=confirmation)
    assert (confirmed.state, confirmed.volume, confirmed.reasons) == (
        "confirmed_by_admin", D("3244.08"), ())
    assert confirmed.model_volume == D("1622.04")


def test_wall_without_catalog_thickness_on_one_row_has_no_check():
    rows = [row(1), row(2, thickness=None)]
    result = wall_case(rows).volume()
    assert (result.state, result.reasons, result.check_volume) == ("check", ("no_check",), None)


def test_row_without_volume_and_thickness_does_not_break_check():
    rows = [row(1), row(2, qty=None, thickness=None)]
    assert wall_case(rows).volume().check_volume == D("500")


def test_no_check_rows_is_no_check():
    result = wall_case([row(1, family=OTHER)]).volume()
    assert (result.state, result.reasons) == ("check", ("no_check",))
    assert result.volume == D("500")


# --- состояние ---

@pytest.mark.parametrize(
    ("check_qty", "state", "reasons"),
    [("110", "confirmed", ()), ("90", "check", ("mismatch",)),
     ("111.11", "confirmed", ()), ("111.12", "check", ("mismatch",)),
     ("90.91", "confirmed", ()), ("90.90", "check", ("mismatch",))],
)
def test_ten_percent_of_check(check_qty, state, reasons):
    # модель всегда 100; сверка — вторая строка семьи, первая в семье не состоит
    rows = [row(1, 11, qty="100", family=OTHER), row(2, 11, qty=check_qty, family=PILE)]
    case = Case(rows, {11: PILES.title}, {PILES.title: [(1, None, None)]})
    result = case.volume(PILES)
    assert (result.state, result.reasons) == (state, reasons)


@pytest.mark.parametrize(("model", "state"), [("110", "confirmed"), ("90", "confirmed"),
                                              ("110.01", "check"), ("89.99", "check")])
def test_ten_percent_boundary(model, state):
    rows = [row(1, 11, qty=model, family=OTHER), row(2, 11, qty="100", family=PILE)]
    case = Case(rows, {11: PILES.title}, {PILES.title: [(1, None, None)]})
    assert case.volume(PILES).state == state


@pytest.mark.parametrize("status", [None, "pending", "running", "privacy_hold"])
def test_pending_without_answer(status):
    case = wall_case()
    result = volume_state(WALL, case.ownership, None, case.request, {}, request_status=status,
                          confirmation=Confirmation("volume", D("1"), None, "x"))
    assert (result.state, result.reasons, result.volume) == ("pending", (), None)


def test_failed_request_is_check():
    case = wall_case()
    result = volume_state(WALL, case.ownership, None, case.request, {}, request_status="failed",
                          confirmation=None)
    assert (result.state, result.reasons, result.volume) == ("check", ("model_failed",), None)


@pytest.mark.parametrize("groups", [[], None])
def test_no_groups_is_none(groups):
    case = Case([row(1)], {10: WALL.title}, {} if groups is None else {WALL.title: groups})
    result = case.volume()
    assert (result.state, result.volume, result.model_volume) == ("none", None, None)
    assert result.check_volume == D("500")


def test_reasons_are_listed_together():
    case = Case([row(1, qty=None), row(2, family=OTHER), row(3, 12)],
                {10: WALL.title, 12: "не ясно"}, {WALL.title: [(1, 600, "S1")]})
    assert case.volume().reasons == (
        "no_check", "not_assembled", "unclear_section", "no_volume")


def grade_case(*extra, qty="600"):
    """Модель называет первую строку; остальные — рядом в том же разделе."""
    return Case([row(1, 11, qty=qty, family=PILE), *extra], {11: PILES.title},
                {PILES.title: [(1, None, None)]})


@pytest.mark.parametrize("own_check", [False, True])
def test_check_row_in_foreign_unit_is_no_check(own_check):
    # 600 м³ у модели и 600 т у сверки числом совпадают
    first = row(1, 11, qty="600", family=PILE if own_check else OTHER)
    rows = [first, row(2, 11, qty="600", unit="TON", family=PILE)]
    result = Case(rows, {11: PILES.title}, {PILES.title: [(1, None, None)]}).volume(PILES)
    assert (result.state, result.reasons, result.check_volume) == ("check", ("no_check",), None)


def test_wall_check_row_must_be_cubic():
    # м² — единица самого вида, но делится на толщину только м³
    rows = [row(1, family=OTHER), row(2, unit="M2")]
    result = wall_case(rows).volume()
    assert (result.state, result.reasons, result.check_volume) == ("check", ("no_check",), None)


BLANK = dict(qty=None, unit_price=None, total=None)


@pytest.mark.parametrize("values", [
    dict(qty=None, total=D("400000")),
    dict(BLANK, total=D("400000")),
    dict(BLANK, customer_qty=D("400")),
])
def test_expected_check_row_without_volume_asks_to_check(values):
    result = grade_case(row(2, 11, family=PILE, **values)).volume(PILES)
    assert (result.state, result.reasons, result.no_volume) == ("check", ("no_volume",), (2,))
    assert (result.volume, result.check_volume) == (D("600"), D("600"))


def test_row_without_volume_priced_by_another_participant_asks_to_check():
    blank = row(2, 11, family=PILE, **BLANK)
    case = grade_case(blank)
    assert case.volume(PILES).state == "confirmed"
    peers = {2: [replace(blank, position_item_id=99, unit_price=D("5"))]}
    result = case.volume(PILES, peers=peers)
    assert (result.state, result.reasons) == ("check", ("no_volume",))


def test_other_family_without_volume_does_not_matter():
    assert grade_case(row(2, 11, qty=None, family=OTHER)).volume(PILES).state == "confirmed"


def test_volume_confirmation_covers_the_rows_without_volume():
    blank = row(2, 11, family=PILE, **BLANK)
    case = grade_case(blank)
    peers = {2: [replace(blank, position_item_id=99, unit_price=D("5"))]}

    def mark(volume):
        return fingerprint(PILES, case.ownership, case.request, case.answer, volume, unpriced=None)[0]

    before, now = mark(case.volume(PILES)), mark(case.volume(PILES, peers=peers))
    stale = Confirmation("volume", D("600"), None, before)
    assert case.volume(PILES, confirmation=stale).state == "confirmed_by_admin"
    assert case.volume(PILES, peers=peers, confirmation=stale).state == "check"
    fresh = Confirmation("volume", D("1000"), None, now)
    result = case.volume(PILES, peers=peers, confirmation=fresh)
    assert (result.state, result.volume) == ("confirmed_by_admin", D("1000"))


def test_confirmation_with_other_fingerprint_or_subject_is_ignored():
    case = wall_case()
    mark = case.mark()[0]
    for confirmation in (Confirmation("volume", D("9"), None, "чужой"),
                         Confirmation("price", None, "inside", mark)):
        result = case.volume(confirmation=confirmation)
        assert (result.state, result.volume) == ("confirmed", D("500"))


# --- цена ---

def unpriced_row(rid, **kw):
    values = dict(unit_price=None, total=None, customer_qty=D("5"))
    values.update(kw)
    return row(rid, **values)


def test_price_ok():
    result = wall_case([row(1), row(2, family=JET)]).price()
    assert (result.state, result.unpriced, result.place) == ("ok", (), None)


def test_no_price_and_no_total_is_none():
    result = wall_case([unpriced_row(1), row(2, family=JET)]).price()
    assert (result.state, result.unpriced) == ("none", ())


def test_fourth_participant_without_jet_price_is_check():
    first = row(12, family=JET, unit="M", title="Jet", position_key="j", own_qty=None)
    fourth = row(2, family=JET, unit="M", title="Jet", position_key="j", qty="0",
                 unit_price=None, total=None, comment="учтено в бетоне")
    case = wall_case([row(1), fourth])
    result = case.price(peers={2: [first]})
    assert result.state == "check"
    assert result.unpriced == (Unpriced(2, "no_rate", True, "учтено в бетоне"),)


def test_template_nobody_priced_is_ok():
    empty = row(2, family=JET, unit="M", qty="1", unit_price=None, total=None)
    case = wall_case([row(1), empty])
    assert case.price(peers={2: [replace(empty, position_item_id=12)]}).state == "ok"


@pytest.mark.parametrize("total", [None, "0", "-5", "NaN", "Infinity"])
@pytest.mark.parametrize("place", [None, "inside", "elsewhere"])
def test_missing_total_is_check_whatever_confirmed(total, place):
    broken = row(2, total=None if total is None else D(total))
    confirmation = None if place is None else Confirmation("price", None, place, "x")
    result = wall_case([row(1), broken]).price(confirmation=confirmation)
    assert (result.state, result.place) == ("check", None)
    assert result.unpriced == (Unpriced(2, "no_total", False, None),)


@pytest.mark.parametrize("total", ["-5", "NaN"])
def test_bad_total_without_price_is_no_total(total):
    broken = row(2, unit_price=None, total=D(total))
    result = wall_case([row(1), broken]).price()
    assert result.unpriced == (Unpriced(2, "no_total", False, None),)


def test_total_without_price_is_no_rate():
    result = wall_case([row(1), row(2, unit_price=D("0.49"))]).price()
    assert result.unpriced == (Unpriced(2, "no_rate", False, None),)


def test_inside_confirmation_for_own_row():
    case = wall_case([row(1), unpriced_row(2)])
    assert case.price().state == "check"
    result = case.price(confirmation=Confirmation("price", None, "inside", "x"))
    assert (result.state, result.place) == ("inside", "inside")
    assert result.unpriced == (Unpriced(2, "no_rate", False, None),)


def test_elsewhere_confirmation_stays_check():
    result = wall_case([row(1), unpriced_row(2)]).price(
        confirmation=Confirmation("price", None, "elsewhere", "x"))
    assert (result.state, result.place) == ("check", "elsewhere")


def test_inside_is_not_accepted_with_excluded_unpriced():
    case = wall_case([row(1), unpriced_row(2, family=JET)])
    result = case.price(confirmation=Confirmation("price", None, "inside", "x"))
    assert (result.state, result.place) == ("check", None)


def test_volume_confirmation_is_not_price_confirmation():
    case = wall_case([row(1), unpriced_row(2)])
    assert case.price(confirmation=Confirmation("volume", D("1"), None, "x")).state == "check"


def test_excluded_row_with_price_without_total():
    case = wall_case([row(1), row(2, family=JET, total=None)])
    result = case.price()
    assert result.state == "check"
    assert result.unpriced == (Unpriced(2, "no_total", True, None),)


def test_nothing_priced_but_nonzero_total_is_not_none():
    result = wall_case([row(1, unit_price=None, total=D("NaN"))]).price()
    assert result.state == "check"


# --- отпечаток ---

def base_case(**kw):
    return wall_case([row(1), row(2, family=OTHER)], **kw)


def test_fingerprint_is_stable_and_coverage_names_rows_families_volume():
    case = base_case()
    mark, coverage = case.mark()
    assert base_case().mark() == (mark, coverage)
    assert len(mark) == 64
    assert coverage["request_hash"] == case.request.request_hash
    assert [r["id"] for r in coverage["rows"]] == [1, 2]
    assert [r["family_id"] for r in coverage["rows"]] == [CONCRETE, OTHER]
    assert coverage["check_families"] == [CONCRETE]
    assert coverage["excluded_families"] == [JET, ANCHOR]
    assert (coverage["model_volume"], coverage["check_volume"]) == ("500", "500")
    assert "unpriced" not in coverage
    json.dumps(coverage)


@pytest.mark.parametrize(
    "case",
    [
        wall_case([row(1), row(2, family=OTHER)], groups=[(2, 600, "S1")]),
        wall_case([row(1), row(2, family=None)]),
        wall_case([row(1), row(2, family=OTHER, thickness="400")]),
        wall_case([row(1, qty="330"), row(2, family=OTHER)]),
    ],
    ids=["answer", "family", "thickness", "volume"],
)
def test_fingerprint_changes(case):
    assert case.mark()[0] != base_case().mark()[0]


@pytest.mark.parametrize(
    "spec",
    [
        replace(WALL, check_families=frozenset({CONCRETE, TRENCH})),
        replace(WALL, excluded_families=frozenset({JET})),
    ],
    ids=["check-list", "excluded-list"],
)
def test_fingerprint_changes_with_family_lists(spec):
    case = base_case(kinds=[spec, PILES])
    assert case.mark(spec)[0] != base_case().mark()[0]


def test_fingerprint_changes_with_family_of_excluded_row():
    jet, anchor = (wall_case([row(1), row(2, family=f)]) for f in (JET, ANCHOR))
    assert ids(jet.ownership.excluded[WALL.id]) == ids(anchor.ownership.excluded[WALL.id]) == [2]
    assert jet.mark()[0] != anchor.mark()[0]


def test_family_lists_are_recorded_in_order():
    # у множества {8, 1} порядок обхода — 8, 1: запись не должна от него зависеть
    spec = replace(WALL, check_families=frozenset({8, 1}), excluded_families=frozenset({16, 2}))
    coverage = base_case(kinds=[spec, PILES]).mark(spec)[1]
    assert coverage["check_families"] == [1, 8]
    assert coverage["excluded_families"] == [2, 16]


def test_price_edit_keeps_volume_fingerprint():
    edited = wall_case([row(1, unit_price=D("99"), total=D("1")), row(2, family=OTHER)])
    assert edited.mark() == base_case().mark()


def test_price_fingerprint_includes_unpriced():
    case = base_case()
    none = case.mark(unpriced=())[0]
    one = case.mark(unpriced=(Unpriced(2, "no_rate", False, None),))
    assert len({case.mark()[0], none, one[0]}) == 3
    assert one[1]["unpriced"] == [{"id": 2, "reason": "no_rate", "excluded": False}]
    noted = case.mark(unpriced=(Unpriced(2, "no_rate", False, "примечание"),))
    assert noted[0] == one[0]


def test_admin_confirmation_dies_after_recatalog():
    old = base_case()
    confirmation = Confirmation("volume", D("7"), None, old.mark()[0])
    assert old.volume(confirmation=confirmation).state == "confirmed_by_admin"
    new = wall_case([row(1), row(2, family=None)])
    assert new.volume(confirmation=confirmation).state == "confirmed"


# --- запись источника толщины и размеров ---

@pytest.mark.parametrize("source", ["строка 1", "Строка1", "  СТРОКА  1 ", "№ 1", "№1",
                                    "раздел S1", "РАЗДЕЛ s1", "№ S1"])
def test_source_with_leading_word(source):
    result = wall_case([row(1, title="стена 600 мм")], [(1, 600, source)]).volume()
    assert (result.state, result.model_volume) == ("confirmed", D("500"))


@pytest.mark.parametrize("source", ["строка 7", "раздел S7", "раздел 1", "строка S1",
                                    "пункт 1", "строка 1 и 2", "строка", "1.0"])
def test_source_other_wording_is_not_assembled(source):
    result = wall_case([row(1, title="стена 600 мм")], [(1, 600, source)]).volume()
    assert "not_assembled" in result.reasons


@pytest.mark.parametrize(("title", "thickness"), [
    ("стена 1 200 мм", 1200), ("стена 1\u00a0200 мм", 1200), ("стена 12 000 мм", 12000),
    ("бетон В30 600 мм", 600), ("секция 105 600 мм", 600), ("марка 1,5 600 мм", 600),
])
def test_thousands_group(title, thickness):
    result = wall_case([row(1, title=title, thickness=None)], [(1, thickness, "1")]).volume()
    assert result.model_volume == D("300") * 1000 / thickness


@pytest.mark.parametrize("title", ["стена 600х800 мм", "стена 600x800", "стена 600×800",
                                   "стена 600 Х 800 мм", "стена 600 мм х 800 мм"])
@pytest.mark.parametrize("thickness", [600, 800])
def test_cross_dimensions_are_two_sizes(title, thickness):
    result = wall_case([row(1, title=title, thickness=None)], [(1, thickness, "1")]).volume()
    assert "not_assembled" in result.reasons


# --- «не ясно» в отпечатке ---

def test_unclear_part_of_work_drops_confirmation():
    sections = {10: WALL.title, 12: "не ясно"}
    old = wall_case([row(1), row(2, 12, family=OTHER)], sections=sections)
    new = wall_case([row(1), row(2, 12)], sections=sections)
    assert old.request.request_hash == new.request.request_hash
    for unpriced in (None, ()):
        assert old.mark(unpriced=unpriced)[0] != new.mark(unpriced=unpriced)[0]
        assert old.mark(unpriced=unpriced)[1]["unclear_section"] is False
        assert new.mark(unpriced=unpriced)[1]["unclear_section"] is True
    confirmation = Confirmation("volume", D("7"), None, old.mark()[0])
    assert old.volume(confirmation=confirmation).state == "confirmed_by_admin"
    result = new.volume(confirmation=confirmation)
    assert (result.state, result.reasons) == ("check", ("unclear_section",))


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("S1", ("chapter", 1)),
        ("раздел S3", ("chapter", 3)),
        ("№ S2", ("chapter", 2)),
        ("21", ("row", 21)),
        ("строка 21", ("row", 21)),
        ("№ 21", ("row", 21)),
        ("раздел 1", None),
        ("строка S1", None),
        ("из названия", None),
        (None, None),
    ],
)
def test_thickness_source_is_a_chapter_or_a_row(source, expected):
    assert thickness_source(source) == expected


# --- строки объёмов ---

@pytest.mark.parametrize(("mode", "expected_ids", "volume"), [("sum", (1, 2, 3), "22"),
                                                             ("max", (2,), "8")])
def test_check_basis_is_the_rows_of_the_check_volume(mode, expected_ids, volume):
    # при равенстве в `max` — первая из равных по порядку сметы (строка 2, а не 3)
    spec = replace(PUMPING, check_mode=mode)
    rows = [row(1, qty="6", unit="MON", family=PUMP), row(2, qty="8", unit="MON", family=PUMP),
            row(3, qty="8", unit="MON", family=PUMP), row(4, qty="9", unit="MON", family=OTHER),
            row(5, qty=None, unit="MON", family=PUMP)]
    case = Case(rows, {10: spec.title}, {spec.title: [(1, None, None)]}, kinds=[spec])
    result = case.volume(spec)
    assert (result.check_basis, result.check_volume) == (expected_ids, D(volume))
    assert result.model_basis == (1,)


def test_wall_check_basis_picks_the_largest_volume_after_the_thickness():
    spec = replace(WALL, check_mode="max")
    # кубы 300 и 250, квадраты 500 и 625
    rows = [row(1, qty="300", thickness="600"), row(2, qty="250", thickness="400")]
    result = Case(rows, {10: spec.title}, {spec.title: []}, kinds=[spec]).volume(spec)
    assert (result.state, result.check_basis, result.check_volume) == ("none", (2,), D("625"))


@pytest.mark.parametrize(
    "rows",
    [[row(1, family=OTHER)], [row(1), row(2, thickness=None)], [row(1), row(2, unit="M2")]],
    ids=["no-check-rows", "no-thickness", "foreign-unit"],
)
def test_without_check_volume_the_check_basis_is_empty(rows):
    result = wall_case(rows).volume()
    assert (result.check_volume, result.check_basis) == (None, ())


@pytest.mark.parametrize("volume", ["1622.04", "3244.08", "1000"], ids=["model", "check", "manual"])
def test_admin_confirmation_keeps_both_bases(volume):
    case = pile_case()
    confirmation = Confirmation("volume", D(volume), None, case.mark(PILES)[0])
    result = case.volume(PILES, confirmation=confirmation)
    assert result.state == "confirmed_by_admin"
    assert (result.model_basis, result.check_basis) == ((1,), (1, 2))


def test_fingerprints_stay_byte_for_byte():
    """Сохранённые подтверждения держатся на этих значениях: менять их нельзя."""
    wall = wall_case(
        [row(1, title="Бетон 600 мм"), row(2, title="Бетон 400 мм", thickness="400")],
        [(1, 600, "1"), (2, 400, "2")],
    )
    piles = pile_case()
    unpriced = piles.price(PILES).unpriced

    def mark(case, spec, unpriced=None):
        request = replace(case.request, request_hash="0" * 64)
        volume = volume_state(spec, case.ownership, case.answer, request, {},
                              request_status="done", confirmation=None)
        return fingerprint(spec, case.ownership, request, case.answer, volume,
                           unpriced=unpriced)[0]

    assert mark(wall, WALL) == "7f065b224d502fb276635da07688a9827aa3941202504cc8172f4f55be70ca1d"
    assert mark(piles, PILES) == "4229c026bbb391695f6d96d4abe71847458a1a4a6c2022ad5251f6ee7cb0c1c2"
    assert mark(piles, PILES, unpriced) == (
        "4a94eeaa59d3d0ecc189e8022e698010c0cd88506c8f484cbf10266996be841e"
    )
