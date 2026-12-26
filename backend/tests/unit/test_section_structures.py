"""Сводка раздела по видам конструкций. Данные вымышленные."""
from decimal import Decimal as D

import pytest

from services.section_structures import (
    OTHER_WORKS,
    SEVERAL,
    UNKNOWN,
    StructureSource,
    section_structures,
    structure_title,
)
from tests.unit.test_section_rows_volume import FORMWORK, KIND, blank, row


def kind_row(rid, structure, qty="1000", price="10000", **kw):
    from dataclasses import replace

    return replace(row(rid, qty, price=price, **kw), structure=structure)


def source(*rows, factor=None, by_sum=True):
    return StructureSource(rows, factor, by_sum)


def by_title(own, contracts=None):
    return {s.title: s for s in section_structures(KIND, own, contracts or {})}


@pytest.mark.parametrize(
    ("text", "title"),
    [
        (None, UNKNOWN),
        ("  ", UNKNOWN),
        ("фундаментная плита", "Фундаментная плита"),
        ("Стены", "Стены"),
        ("перекрытия или плиты покрытий", "Перекрытия и покрытие"),
        ("колонны + пилоны", "Колонны и пилоны"),
        ("лестничные марши и площадки", "Лестницы"),
        ("лестницы + лестничные площадки", "Лестницы"),
        ("марши", "Лестницы"),
        ("площадки", "Лестницы"),
        ("лестницы + марши", "Лестницы"),
        ("марши + площадки", "Лестницы"),
        ("марши + стены", SEVERAL),
        ("колонны + пилоны + стены", SEVERAL),
    ],
)
def test_structure_title(text, title):
    assert structure_title(text) == title


def test_volume_share_and_net_price():
    own = source(
        kind_row(1, "стены", "100", "24000"),
        kind_row(2, "перекрытия", "200", "12000"),
        kind_row(3, "плиты покрытий", "100", "30000"),
    )
    found = section_structures(KIND, own, {})
    assert [(s.title, s.volume, s.unit_price) for s in found] == [
        ("Перекрытия и покрытие", D(300), D(15000)),
        ("Стены", D(100), D(20000)),
    ]
    assert sum(s.share for s in found) == pytest.approx(D(1))


def test_works_of_other_families_stay_apart_and_mixed_rows_go_last():
    own = source(
        kind_row(1, "стены + колонны", "900"), kind_row(2, None, "800"),
        kind_row(3, "стены", "700", family=FORMWORK), kind_row(4, "балки", "100"),
    )
    assert [s.title for s in section_structures(KIND, own, {})] == [
        "Балки", SEVERAL, UNKNOWN, OTHER_WORKS
    ]


@pytest.mark.parametrize(
    "extra",
    [dict(lump=True, qty="1", price="5000000"), dict(unit="TON"), dict(qty=None, total="5000000")],
)
def test_no_price_when_a_priced_row_has_no_cubes(extra):
    kwargs = {"qty": "50", **extra}
    found = by_title(source(kind_row(1, "стены"), kind_row(2, "стены", **kwargs)))["Стены"]
    assert (found.volume, found.unit_price) == (D(1000), None)


def test_no_price_when_the_section_is_not_divided_by_the_sum():
    found = by_title(source(kind_row(1, "стены"), by_sum=False))["Стены"]
    assert (found.volume, found.unit_price, found.median_pct) == (D(1000), None, None)


def test_unpriced_rows_are_not_counted():
    from dataclasses import replace

    assert list(by_title(source(kind_row(1, "стены"), replace(blank(2, "50"), structure="балки")))) == [
        "Стены"
    ]
    assert section_structures(KIND, source(blank(1)), {}) == ()


def past(price, structure="стены", **kw):
    return source(kind_row(1, structure, price=price, vat="0"), **kw)


def test_contracts_median_needs_two_objects_not_two_contracts():
    own = source(kind_row(1, "стены", price="12000"))
    one = by_title(own, {1: [past("8000"), past("9000")]})["Стены"]
    assert (one.median, one.contracts, one.median_pct) == (None, 0, None)
    two = by_title(own, {1: [past("8000"), past("9000")], 2: [past("8000")]})["Стены"]
    assert (two.median, two.contracts, two.median_pct) == (D(8000), 3, D(25))


def test_contract_price_takes_the_factor_and_skips_uncertain_sections():
    own = source(kind_row(1, "стены", price="12000"))
    contracts = {
        1: [past("4000", factor=D(2))], 2: [past("8000")], 3: [past("90000", by_sum=False)],
        4: [past("90000", "балки")],
    }
    assert by_title(own, contracts)["Стены"].median == D(8000)
    assert by_title(own, contracts)["Стены"].contracts == 2


@pytest.mark.parametrize("structure", ["стены + колонны", None])
def test_mixed_rows_are_never_compared(structure):
    own = source(kind_row(1, structure))
    contracts = {1: [past("8000", structure)], 2: [past("8000", structure)]}
    (found,) = section_structures(KIND, own, contracts)
    assert (found.unit_price is not None, found.median, found.median_pct) == (True, None, None)


@pytest.mark.parametrize(
    ("small", "titles"),
    [(("рампы", "балки"), ["Стены", "Остальное"]), (("рампы",), ["Стены", "Рампы"])],
)
def test_small_kinds_are_folded_only_together(small, titles):
    own = source(
        kind_row(1, "стены", "10000"), *(kind_row(n, s, "10") for n, s in enumerate(small, 2))
    )
    found = section_structures(KIND, own, {})
    assert [s.title for s in found] == titles
    assert found[-1].titles == (("Балки", "Рампы") if len(small) == 2 else ())
    assert found[-1].volume == D(10 * len(small))


def test_share_of_two_percent_is_shown():
    own = source(kind_row(1, "стены", "960"), kind_row(2, "балки", "20"), kind_row(3, "рампы", "20"))
    assert len(section_structures(KIND, own, {})) == 3
