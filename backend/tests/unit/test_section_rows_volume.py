"""Расчёт раздела, объём которого складывается из строк. Данные вымышленные."""
from dataclasses import replace
from decimal import Decimal as D

import pytest

from services.section_kinds import KindSpec
from services.section_rows import SectionRow
from services.section_rows_volume import derived_rate, row_class, rows_section
from services.section_volume import Confirmation, Unpriced

CONCRETE, FORMWORK = 100, 101

KIND = KindSpec(
    id=7, work_category_id=5, work_type_id=1, title="Подземная часть", unit_code="M3",
    unit_label="м³ бетона", description="сумма объёмов.", divisor="none", check_mode="sum",
    min_objects=2, sort_order=10, version=1, check_families=frozenset({CONCRETE}),
    excluded_families=frozenset(), volume_method="rows",
)


def row(rid, qty="1000", *, price="10000", total=..., key=None, title=None, unit="M3",
        family=CONCRETE, customer=None, lump=False, system=False, comment=None, vat="20"):
    """Строка сметы; итог без указания — объём на расценку."""
    if total is ...:
        total = None if price is None or qty is None else str(D(qty) * D(price))

    def number(value):
        return None if value is None else D(value)

    return SectionRow(
        position_item_id=rid, lot_key="lot_1", position_key=key or str(rid), chapter_item_id=1,
        chapter_chain=(1,), path=("Конструкции",), title=title or f"Работа {key or rid}",
        unit_code=unit, customer_qty=number(customer), own_qty=number(qty),
        unit_price=number(price), total=number(total), is_system=system, family_id=family,
        family_title=None, thickness_mm=None, vat_base=number(vat), comment=comment,
        work_category_id=5, is_lump=lump,
    )


def blank(rid, qty=None, **kw):
    """Строка без цены."""
    return row(rid, qty, price=None, total=None, **kw)


def run(rows, others=(), *, volume=None, source=None, price=None, kind=KIND):
    return rows_section(kind, rows, list(others), volume_confirmation=volume,
                        volume_source=source, price_confirmation=price)


def volume_decision(rows, number, others=(), source="manual"):
    mark, _ = run(rows, others).marks["volume"]
    return dict(volume=Confirmation("volume", D(number), None, mark), source=source)


def price_decision(rows, place, others=(), **volume):
    mark, _ = run(rows, others, **volume).marks["price"]
    return dict(price=Confirmation("price", None, place, mark))


def peer(*specs):
    """Смета другого участника: `(ключ строки заказчика, объём | None)`."""
    return [
        blank(1000 + n, key=key) if qty is None else row(1000 + n, qty, key=key)
        for n, (key, qty) in enumerate(specs)
    ]


# --- класс строки ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        (dict(qty="100", price="10"), "priced"),
        (dict(qty="100", price="10", total=None), "lost"),
        (dict(qty="100", price="10", total="0"), "lost"),
        (dict(qty="100", price="10", total="-5"), "lost"),
        (dict(qty="100", price="10", total="NaN"), "lost"),
        (dict(qty="100", price="10", total="Infinity"), "lost"),
        (dict(qty="100", price=None, total="-1"), "lost"),
        (dict(qty=None, price="10", total=None), "lost"),
        (dict(qty="3000", price=None, total="30000000"), "priced"),
        (dict(qty="100", price=None, total="0.01"), "empty"),
        (dict(qty="100", price=None, total="50"), "priced"),
        (dict(qty="100", price=None, total="49.99"), "empty"),
        (dict(qty=None, price=None, total="500"), "priced"),
        (dict(qty=None, price=None, total="0.01"), "empty"),
        (dict(qty="100", price=None, total=None), "empty"),
        (dict(qty="100", price=None, total="0"), "empty"),
        (dict(qty="1", price="0.01", total="0.01"), "empty"),
        (dict(qty="1", price=None, total="700", system=True), "priced"),
    ],
)
def test_row_class(kwargs, expected):
    assert row_class(row(1, kwargs.pop("qty"), **kwargs)) == expected


def test_derived_rate():
    assert derived_rate(row(1, "3000", price=None, total="30000000")) == D(10000)
    assert derived_rate(row(1, None, price=None, total="500")) == D(500)
    assert derived_rate(row(1, "100", price=None, total=None)) is None
    assert derived_rate(row(1, "100", price=None, total="NaN")) is None


def test_total_without_rate_counts_in_cubes_and_cost():
    rows = [row(1, "37000"), row(2, "3000", price=None, total="30000000")]
    result = run(rows)
    assert result.price.state == "ok"
    assert result.facts.sum_volume == D(40000)
    assert result.volume.check_volume == result.facts.divisor == D(40000)
    assert sum(r.total for r in rows) / result.facts.divisor == D(10000)


def test_lost_rebar_stops_section_without_volumes_and_peers():
    rebar = row(2, None, price="90000", total=None, unit="TON", family=FORMWORK, comment="см.")
    result = run([row(1), rebar])
    assert result.price.state == "check"
    assert result.price.unpriced == (Unpriced(2, "no_total", False, "см."),)
    assert result.facts.divisor is None


def test_section_without_priced_and_lost_has_no_price():
    result = run([blank(1, "500")])
    assert (result.price.state, result.price.unpriced, result.price.place) == ("none", (), None)
    assert (result.volume.state, result.volume.volume) == ("none", None)
    assert result.facts.divisor is None


# --- состояние объёма ---------------------------------------------------------------


def test_plain_section_is_confirmed():
    result = run([row(1, "600"), row(2, "400")])
    volume = result.volume
    assert (volume.state, volume.reasons, volume.volume) == ("confirmed", (), D(1000))
    assert (volume.model_volume, volume.basis, volume.check_basis) == (None, (), ())
    facts = result.facts
    assert (facts.rows_count, facts.lump_share, facts.no_volume_share) == (2, 0, 0)
    assert (facts.other_volume, facts.missing, facts.volume_source) == (0, 0, None)
    assert (facts.peers_median, dict(facts.missing_by_row), facts.divisor) == (None, {}, D(1000))


@pytest.mark.parametrize(
    ("total", "state", "reasons"),
    [("1000000", "confirmed", ()), ("1000000.01", "check", ("lump",))],
)
def test_lump_threshold(total, state, reasons):
    rows = [row(1, "900"), row(2, "1", price=None, total=total, lump=True)]
    result = run(rows)
    assert (result.volume.state, result.volume.reasons) == (state, reasons)
    assert result.facts.sum_volume == D(900)


def test_lump_share_is_not_rounded_and_cost_includes_lump():
    result = run([row(1, "200"), row(2, "1", price=None, total="1000000", lump=True)])
    assert result.facts.lump_share == pytest.approx(D(1) / D(3), rel=D("1e-20"))


@pytest.mark.parametrize("qty, unit", [(None, "M3"), ("1", "M3")])
def test_lump_without_volume_is_lump_not_no_volume(qty, unit):
    rows = [row(1, "900"), row(2, qty, price=None, total="5000000", lump=True, unit=unit)]
    result = run(rows)
    assert result.volume.reasons == ("lump",)
    assert result.facts.no_volume_share == 0


@pytest.mark.parametrize(
    ("total", "reasons"), [("1000000", ()), ("1000000.01", ("no_volume",))]
)
@pytest.mark.parametrize("qty, unit", [(None, "M3"), ("50", "TON")])
def test_no_volume_threshold(total, reasons, qty, unit):
    rows = [row(1, "900"), row(2, qty, price=None, total=total, unit=unit)]
    result = run(rows)
    assert result.volume.reasons == reasons
    assert result.volume.no_volume == (2,)
    assert result.facts.sum_volume == D(900)


@pytest.mark.parametrize(
    ("qty", "reasons"), [("100", ()), ("100.001", ("other_rows",))]
)
@pytest.mark.parametrize("family", [None, FORMWORK])
def test_other_rows_threshold(qty, reasons, family):
    result = run([row(1, "1000"), row(2, qty, family=family)])
    assert result.volume.reasons == reasons
    assert result.facts.other_volume == D(qty)


def test_unpriced_foreign_row_with_volume_counts_in_other_rows():
    result = run([row(1, "1000"), blank(2, "101", family=None)])
    assert result.volume.reasons == ("other_rows",)


def test_zero_sum_is_empty_without_other_rows():
    result = run([row(1, "500", family=FORMWORK)])
    assert (result.volume.state, result.volume.reasons) == ("check", ("empty",))
    assert (result.volume.check_volume, result.volume.volume) == (None, None)
    assert result.facts.missing is None
    assert result.facts.divisor is None


def test_reasons_order():
    rows = [
        row(1, "1", price=None, total="4000000", lump=True),
        row(2, None, price=None, total="4000000"),
        row(3, "500", family=None),
    ]
    assert run(rows).volume.reasons == ("lump", "no_volume", "empty")
    rows.append(row(4, "100", price="10"))
    assert run(rows).volume.reasons == ("lump", "no_volume", "other_rows")


# --- подтверждение объёма -----------------------------------------------------------


@pytest.mark.parametrize(("source", "number"), [("check", "1000"), ("manual", "1700")])
def test_volume_confirmation(source, number):
    rows = [row(1, "1000"), row(2, "200", family=None)]
    result = run(rows, **volume_decision(rows, number, source=source))
    assert result.volume.state == "confirmed_by_admin"
    assert result.volume.reasons == ()
    assert result.volume.volume == result.facts.divisor == D(number)
    assert result.facts.volume_source == source


def test_stale_volume_confirmation_is_ignored():
    rows = [row(1, "1000"), row(2, "200", family=None)]
    decision = volume_decision(rows, "1700")
    result = run([row(1, "1001"), rows[1]], **decision)
    assert (result.volume.state, result.facts.volume_source) == ("check", None)


def test_sum_confirmation_is_void_when_sum_is_zero():
    rows = [row(1, "500", family=FORMWORK)]
    result = run(rows, **volume_decision(rows, "500", source="check"))
    assert (result.volume.state, result.volume.volume) == ("check", None)
    assert result.facts.volume_source is None


# --- недостача ----------------------------------------------------------------------


def test_explicit_cubes_within_tolerance():
    result = run([row(1, "37000"), blank(2, "3000")])
    assert (result.facts.missing, result.price.state) == (D(3000), "ok")
    assert result.facts.divisor == D(37000)


@pytest.mark.parametrize(("qty", "state"), [("1000", "ok"), ("1000.001", "check")])
def test_missing_threshold(qty, state):
    result = run([row(1, "10000"), blank(2, qty)])
    assert result.price.state == state


@pytest.mark.parametrize(
    ("rest", "median", "missing"),
    [("9000", "12000", "3000"), ("7000", "10000", "2000"), ("5000", "8000", "2000")],
)
def test_limit_trims_only_empty_rows(rest, median, missing):
    rows = [row(1, "9000"), blank(2, "2000"), blank(3, customer="3000")]
    result = run(rows, [peer(("1", rest), ("3", "3000"))])
    assert result.facts.peers_median == D(median)
    assert result.facts.missing == D(missing)
    assert dict(result.facts.missing_by_row) == {2: D(2000), 3: D(3000)}
    assert result.price.state == "check"


@pytest.mark.parametrize(
    ("customer", "peers", "expected"),
    [("400", "500", "500"), ("600", "500", "600"), ("1", None, "0"), ("400", None, "400")],
)
def test_expected_cubes_of_empty_row(customer, peers, expected):
    others = [] if peers is None else [peer(("2", peers))]
    result = run([row(1), blank(2, customer=customer)], others)
    assert result.facts.missing_by_row[2] == D(expected)


def test_peer_row_of_one_cube_gives_no_expected_cubes():
    result = run([row(1), blank(2)], [peer(("2", "1"))])
    assert result.facts.missing_by_row[2] == 0


def test_row_in_tonnes_gives_no_missing():
    result = run([row(1), blank(2, "500", unit="TON", family=FORMWORK)])
    assert (result.facts.missing, result.price.unpriced, result.price.state) == (0, (), "ok")


def _participant(number, skipped):
    """Участник этапа: общая строка и вторая, пустая у пропустивших её."""
    second = (
        blank(number * 10 + 2, key="b", customer="500")
        if skipped
        else row(number * 10 + 2, "500", key="b", customer="500")
    )
    return [row(number * 10 + 1, "1000", key="a"), second]


@pytest.mark.parametrize("skipping", [2, 3, 4])
def test_common_omission_stops_every_skipper(skipping):
    stage = [_participant(n, n < skipping) for n in range(4)]
    for n, rows in enumerate(stage):
        result = run(rows, stage[:n] + stage[n + 1 :])
        if n < skipping:
            assert (result.price.state, result.facts.missing) == ("check", D(500))
        else:
            assert (result.price.state, result.facts.missing) == ("ok", 0)


@pytest.mark.parametrize(
    ("first", "second", "suitable"),
    [
        ("1000", None, False),
        ("460", "540", True),
        ("400", "500", True),
        ("399.999", "500", False),
    ],
)
def test_coverage_is_counted_by_rows(first, second, suitable):
    rows = [row(1), blank(2, customer="500"), blank(3, customer="500")]
    others = [peer(("2", first), ("3", second), ("1", "1000"))]
    assert (run(rows, others).facts.peers_median is not None) is suitable


def test_extra_cubes_of_one_row_do_not_cover_the_next():
    """Ожидаемые кубы обеих пустых строк — 500: лишние 500 первого участника в медиану строки
    не попали и вторую, пустую у него, не закрывают."""
    rows = [row(1), blank(2, customer="500"), blank(3, customer="500")]
    others = [
        peer(("1", "10000"), ("2", "1000"), ("3", None)),
        peer(("1", "1000"), ("2", "500"), ("3", "500")),
        peer(("1", "1200"), ("2", "500"), ("3", "500")),
    ]
    facts = run(rows, others).facts
    assert dict(facts.missing_by_row) == {2: D(500), 3: D(500)}
    assert facts.peers_median == D(2100)


@pytest.mark.parametrize(("vat", "median", "missing"), [("20", D(1500), D(500)), (None, None, D(500))])
def test_peer_without_vat_base_does_not_cap_the_missing(vat, median, missing):
    """Комплект участника без базы НДС не распознан, но кубы его обычной строки известны."""
    rows = [row(1), blank(2)]
    others = [[row(1001, "1000", key="1", vat=vat), row(1002, "500", key="2", vat=vat)]]
    facts = run(rows, others).facts
    assert (facts.peers_median, facts.missing) == (median, missing)


def test_hidden_lump_of_a_peer_without_vat_base_leaves_the_section_stopped():
    rows = [row(1), blank(2, customer="500")]
    others = [[
        row(1001, "1", price="50000000", key="1", vat=None), row(1002, "500", key="2", vat=None)
    ]]
    result = run(rows, others)
    assert (result.facts.missing, result.price.state) == (D(500), "check")


@pytest.mark.parametrize(
    ("extra", "suitable"),
    [
        (row(1100, "10", price="10", total=None), False),
        (row(1100, "1", price=None, total="1666666.66", lump=True), True),
        (row(1100, "1", price=None, total="1700000", lump=True), False),
    ],
)
def test_unsuitable_peers(extra, suitable):
    others = [[*peer(("2", "500"), ("1", "1000")), extra]]
    result = run([row(1), blank(2, customer="500")], others)
    assert (result.facts.peers_median is not None) is suitable


@pytest.mark.parametrize(("total", "suitable"), [("1000000", True), ("1000000.01", False)])
def test_peer_lump_threshold(total, suitable):
    others = [[row(1001, "900"), row(1002, "1", price=None, total=total, lump=True)]]
    assert (run([row(1)], others).facts.peers_median is not None) is suitable


def test_peer_without_sum_is_unsuitable():
    others = [[row(1001, "1000", family=FORMWORK)]]
    assert run([row(1)], others).facts.peers_median is None


def test_median_of_suitable_peers_only():
    others = [
        peer(("1", "1000")),
        peer(("1", "1200")),
        [*peer(("1", "9000")), row(1100, "10", price="10", total=None)],
    ]
    assert run([row(1)], others).facts.peers_median == D(1100)


@pytest.mark.parametrize(
    ("second", "suitable"),
    [(("k", None), False), (("k", "500"), True), (None, False)],
)
def test_identical_rows_are_paired_by_order(second, suitable):
    rows = [row(1), blank(2, key="k", customer="500"), blank(3, key="k", customer="500")]
    specs = [("1", "1000"), ("k", "500")] + ([] if second is None else [second])
    assert (run(rows, [peer(*specs)]).facts.peers_median is not None) is suitable


def test_identical_rows_take_their_own_pair():
    rows = [row(1), blank(2, key="k"), blank(3, key="k")]
    result = run(rows, [peer(("k", "700"), ("k", "200"))])
    assert dict(result.facts.missing_by_row) == {2: D(700), 3: D(200)}


@pytest.mark.parametrize(("lump", "expected"), [(True, "0"), (False, "500")])
def test_peer_lump_row_gives_no_expected_cubes_and_no_coverage(lump, expected):
    others = [[row(1001, "100000", key="1"), row(1002, "500", key="2", lump=lump, price="10")]]
    result = run([row(1), blank(2)], others)
    assert result.facts.missing_by_row[2] == D(expected)
    covered = run([row(1), blank(2, customer="500")], others)
    assert (covered.facts.peers_median is None) is lump


@pytest.mark.parametrize(
    ("family", "median", "missing", "state"),
    [(CONCRETE, D(12000), D(3000), "check"), (FORMWORK, None, D(3000), "check"),
     (None, None, D(3000), "check")],
)
def test_peer_row_of_another_family_gives_no_coverage(family, median, missing, state):
    """Кубов такой строки нет в сумме участника: его сумма 9 000 обнулила бы недостачу."""
    other = [row(1001, "9000", key="1"), row(1002, "3000", key="2", family=family)]
    result = run([row(1, "9000"), blank(2, customer="3000")], [other])
    assert result.facts.peers_median == median
    assert (result.facts.missing, result.price.state) == (missing, state)


def test_contract_has_no_limit():
    result = run([row(1), blank(2, "200"), blank(3, customer="3000")])
    assert (result.facts.missing, result.facts.peers_median) == (D(3200), None)


# --- делитель -----------------------------------------------------------------------

SHORT = [row(1, "1000"), blank(2, "300")]


def test_sum_without_place_divides_by_sum():
    rows = [row(1, "10000"), blank(2, "500")]
    result = run(rows)
    assert (result.price.state, result.price.place) == ("ok", None)
    assert result.facts.divisor == result.volume.volume == D(10000)


def test_place_can_be_given_in_ok_state():
    rows = [row(1, "10000"), blank(2, "500")]
    result = run(rows, **price_decision(rows, "inside"))
    assert result.price.state == "inside"
    assert result.facts.divisor == result.volume.volume == D(10500)


@pytest.mark.parametrize("confirm_sum", [False, True])
def test_inside_adds_missing_in_both_orders(confirm_sum):
    decision = price_decision(SHORT, "inside")
    if confirm_sum:
        decision |= volume_decision(SHORT, "1000", source="check")
    result = run(SHORT, **decision)
    assert result.price.state == "inside"
    assert result.facts.divisor == result.volume.volume == D(1300)


def test_blocked_price_keeps_sum_without_missing():
    result = run(SHORT)
    assert (result.price.state, result.volume.volume, result.facts.divisor) == (
        "check", D(1000), None,
    )


@pytest.mark.parametrize("place", [None, "inside"])
def test_manual_number_takes_no_missing(place):
    manual = volume_decision(SHORT, "17000")
    decision = {} if place is None else price_decision(SHORT, place, **manual)
    rows = SHORT if place else [row(1, "1000"), blank(2, "50")]
    result = run(rows, **(manual if place else volume_decision(rows, "17000")), **decision)
    assert result.facts.divisor == result.volume.volume == D(17000)


@pytest.mark.parametrize("reason", ["elsewhere", "lost"])
def test_manual_number_is_visible_without_rate(reason):
    rows = list(SHORT)
    if reason == "lost":
        rows.append(row(3, "10", total=None))
    manual = volume_decision(rows, "17000")
    decision = price_decision(rows, "elsewhere", **manual) if reason == "elsewhere" else {}
    result = run(rows, **manual, **decision)
    assert result.price.state == "check"
    assert result.volume.volume == D(17000)
    assert result.facts.divisor is None


def test_elsewhere_blocks_price_even_within_tolerance():
    rows = [row(1, "10000"), blank(2, "500")]
    result = run(rows, **price_decision(rows, "elsewhere"))
    assert (result.price.state, result.price.place) == ("check", "elsewhere")


def test_place_is_ignored_with_lost():
    rows = [*SHORT, row(3, "10", total=None)]
    result = run(rows, **price_decision(rows, "inside"))
    assert (result.price.state, result.price.place) == ("check", None)


def test_unconfirmed_volume_has_no_number():
    result = run([row(1, "1000"), row(2, "500", family=None)])
    assert (result.volume.volume, result.facts.divisor, result.price.state) == (None, None, "ok")


# --- комплекты ----------------------------------------------------------------------

LUMPS = [row(1, "1", price=None, total="90000000", lump=True), blank(2, "6000")]


def test_lumps_ask_volume_before_missing():
    result = run(LUMPS)
    assert (result.facts.missing, result.price.state) == (None, "ok")
    assert dict(result.facts.missing_by_row) == {2: D(6000)}


def test_missing_is_counted_from_own_number():
    result = run(LUMPS, **volume_decision(LUMPS, "10000"))
    assert (result.facts.missing, result.price.state) == (D(6000), "check")
    assert result.volume.volume == D(10000)


def test_place_is_ignored_without_base():
    result = run(LUMPS, **price_decision(LUMPS, "inside"))
    assert (result.price.state, result.price.place) == ("ok", None)


def test_new_number_drops_price_decision():
    first = volume_decision(LUMPS, "10000")
    decision = price_decision(LUMPS, "inside", **first)
    assert run(LUMPS, **first, **decision).price.state == "inside"
    result = run(LUMPS, **volume_decision(LUMPS, "12000"), **decision)
    assert (result.price.state, result.price.place) == ("check", None)


# --- без цены -----------------------------------------------------------------------


def test_unpriced_order_and_reasons():
    rows = [
        row(1, "1000"),
        row(2, "10", total=None, family=FORMWORK),
        blank(3, "20", comment="учтено"),
        blank(4, "400"),
        blank(5, "20"),
        blank(6, "900", family=FORMWORK),
    ]
    assert run(rows).price.unpriced == (
        Unpriced(4, "no_rate", False, None),
        Unpriced(3, "no_rate", False, "учтено"),
        Unpriced(5, "no_rate", False, None),
        Unpriced(2, "no_total", False, None),
    )


# --- отпечатки ----------------------------------------------------------------------

BASE = [row(1, "1000"), row(2, "50", family=FORMWORK)]


def _marks(rows, others=(), kind=KIND, **kw):
    return {key: mark for key, (mark, _) in run(rows, others, kind=kind, **kw).marks.items()}


@pytest.mark.parametrize(
    "changed",
    [
        [BASE[0], replace(BASE[1], family_id=None)],
        [BASE[0], replace(BASE[1], unit_code="M2")],
        [BASE[0], replace(BASE[1], own_qty=D("51"))],
        [BASE[0], replace(BASE[1], total=None)],
        [BASE[0], replace(BASE[1], is_lump=True)],
        [*BASE, row(3, "1", family=FORMWORK)],
        BASE[:1],
    ],
)
def test_fingerprints_change_with_rows(changed):
    before, after = _marks(BASE), _marks(changed)
    assert before["volume"] != after["volume"]
    assert before["price"] != after["price"]


def test_fingerprints_change_with_kind_families():
    wider = replace(KIND, check_families=frozenset({CONCRETE, 999}))
    before, after = _marks(BASE), _marks(BASE, kind=wider)
    assert before["volume"] != after["volume"]
    assert before["price"] != after["price"]


def test_fingerprints_ignore_text_and_order():
    renamed = [replace(r, title="Иначе", comment="x") for r in reversed(BASE)]
    other_kind = replace(KIND, description="другое.", version=9)
    assert _marks(BASE) == _marks(renamed, kind=other_kind)


def test_foreign_rows_touch_price_only_through_missing():
    rows = [row(1, "1000"), blank(2, customer="100")]
    bare = _marks(rows)
    same = _marks(rows, [peer(("1", "1000"), ("7", "5"))])
    assert same == bare
    changed = _marks(rows, [peer(("1", "1000"), ("2", "500"))])
    assert changed["volume"] == bare["volume"]
    assert changed["price"] != bare["price"]


def test_price_decision_survives_a_new_display_order():
    """Кубы перешли между строками другого участника: порядок показа сменился, недостача нет."""
    rows = [row(1, "9000"), blank(2), blank(3)]
    before = [peer(("1", "9000"), ("2", "600"), ("3", "400"))]
    after = [peer(("1", "9000"), ("2", "400"), ("3", "600"))]
    decision = price_decision(rows, "inside", before)
    first, second = run(rows, before, **decision), run(rows, after, **decision)
    assert [u.position_item_id for u in first.price.unpriced] == [2, 3]
    assert [u.position_item_id for u in second.price.unpriced] == [3, 2]
    assert first.marks["price"] == second.marks["price"]
    assert second.price.state == "inside"
    assert second.facts.divisor == D(10000)


def test_confirmations_keep_own_fingerprint():
    manual = volume_decision(LUMPS, "10000")
    decision = price_decision(LUMPS, "inside", **manual)
    assert _marks(LUMPS)["volume"] == _marks(LUMPS, **manual)["volume"]
    assert _marks(LUMPS, **manual) == _marks(LUMPS, **manual, **decision)


def test_coverage_record_has_no_state_and_confirmed_number():
    manual = volume_decision(SHORT, "17000")
    marks = run(SHORT, **manual).marks
    assert set(marks["volume"][1]) == {"method", "families", "rows", "sum"}
    assert set(marks["price"][1]) == {
        "method", "families", "rows", "sum", "unpriced", "base", "missing",
    }
    assert "17000" not in str(marks["volume"][1])
