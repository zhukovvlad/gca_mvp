"""Предикаты предупреждений раскладки: текст и его опознание живут вместе (02.12.2026)."""
from __future__ import annotations

from types import SimpleNamespace

from parser.layout import (
    GP_EXPECTED_KEYS,
    check_estimate_layout,
    column_set_warning,
    column_set_warning_block,
    contractor_count_warning,
    is_contractor_count_warning,
)


def _contractor(title: str, *, drop: str | None = None):
    keys = tuple(sorted(GP_EXPECTED_KEYS - {drop})) if drop else tuple(sorted(GP_EXPECTED_KEYS))
    return SimpleNamespace(geometry={"value": title}, layout=SimpleNamespace(column_keys=keys))


def test_check_layout_emits_texts_the_predicates_recognise():
    found = check_estimate_layout(
        [_contractor("ООО «Вымысел»", drop="suggested_quantity"), _contractor("Расчетная стоимость", drop="suggested_quantity")],
        [{}],
    )
    assert is_contractor_count_warning(found[0])
    assert [column_set_warning_block(w) for w in found[1:]] == ["ООО «Вымысел»", "Расчетная стоимость"]


def test_count_predicate_matches_any_number():
    assert is_contractor_count_warning(contractor_count_warning(5))
    assert is_contractor_count_warning(contractor_count_warning(2))


def test_ordinary_warnings_are_not_recognised():
    for text in ("В смете ожидается один лот, найдено 2. Проверьте файл.", "Ставка НДС не указана"):
        assert not is_contractor_count_warning(text)
        assert column_set_warning_block(text) is None


def test_column_set_block_round_trip():
    assert column_set_warning_block(column_set_warning("ООО Тест", ["лишние: x"])) == "ООО Тест"
    assert column_set_warning_block("Набор колонок блока подрядчика «без конца") is None
