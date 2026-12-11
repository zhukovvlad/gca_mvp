"""Проверка подозрения без базы (спека разбиения по разделам §3.1, критерий 3): какие части
составного значения называют заголовки пути и когда два пути называют разные части.
"""
from __future__ import annotations

import pytest

from services.split_suspect import is_suspect, named_parts


class TestNamedParts:
    def test_the_nearest_heading_that_names_a_part_gives_the_set(self):
        assert named_parts("Лобби / Стены", ["стены", "потолок"]) == frozenset({"стены"})

    def test_the_first_heading_from_the_nearest_wins(self):
        result = named_parts("Стены / Стены и потолки", ["стены", "потолки"])

        assert result == frozenset({"стены", "потолки"})

    def test_a_farther_heading_is_used_when_the_nearest_names_nothing(self):
        assert named_parts("Стены / Финишная отделка", ["пол", "стены"]) == frozenset({"стены"})

    def test_no_matching_heading_gives_an_empty_set(self):
        assert named_parts("Лобби / Коридор", ["стены", "потолок"]) == frozenset()

    def test_the_comparison_is_by_the_normalized_text(self):
        assert named_parts("СТЕНЫ:", ["Стены"]) == frozenset({"Стены"})

    def test_a_part_inside_a_longer_word_is_not_named(self):
        assert named_parts("Потолок", ["пол"]) == frozenset()

    def test_an_empty_path_gives_an_empty_set(self):
        assert named_parts("", ["стены"]) == frozenset()


@pytest.mark.parametrize("heading", ["Стены/потолки", "Стены,потолки", "Стены.Потолки"])
def test_parts_joined_without_a_space_are_named(heading):
    assert named_parts(heading, ["стены", "потолки"]) == frozenset({"стены", "потолки"})


class TestIsSuspect:
    def test_two_paths_naming_different_parts_are_suspect(self):
        assert is_suspect(["Лобби / Стены", "Лобби / Потолок"], ["стены", "потолок"]) is True

    def test_paths_naming_the_parts_one_level_above_the_nearest_are_suspect(self):
        paths = ["Пол / Финишная отделка", "Стены / Финишная отделка"]

        assert is_suspect(paths, ["пол", "стены"]) is True

    def test_both_paths_under_one_section_naming_all_parts_are_not_suspect(self):
        section = "АПТ и внутренний противопожарный водопровод"
        paths = [f"{section} / Трубы", f"{section} / Арматура"]

        assert is_suspect(paths, ["АПТ", "внутренний противопожарный водопровод"]) is False

    def test_intersecting_sets_are_not_suspect(self):
        paths = ["Стены и потолки / Отделка", "Стены / Отделка"]

        assert is_suspect(paths, ["стены", "потолки"]) is False

    def test_paths_without_naming_headings_are_not_suspect(self):
        assert is_suspect(["Лобби / Коридор", "Холл / Тамбур"], ["стены", "потолок"]) is False

    def test_disjoint_sets_without_a_plan_are_not_suspect(self, monkeypatch):
        # Наборы не пересекаются, но план деления пуст: делить нечего, подозрения нет.
        monkeypatch.setattr("services.auto_split.plan_groups", lambda *a, **k: None)

        assert is_suspect(["Лобби / Стены", "Лобби / Потолок"], ["стены", "потолок"]) is False

    def test_the_plan_is_built_from_the_nearest_section_over_distinct_paths(self, monkeypatch):
        seen = {}

        def fake_plan(paths, **kwargs):
            seen["paths"] = dict(paths)
            seen["kwargs"] = kwargs
            return object()

        monkeypatch.setattr("services.auto_split.plan_groups", fake_plan)

        assert is_suspect(
            ["Лобби / Стены", "Лобби / Стены", "Лобби / Потолок"], ["стены", "потолок"]
        ) is True
        assert seen["paths"] == {0: ("Лобби", "Стены"), 1: ("Лобби", "Потолок")}
        assert seen["kwargs"].get("basis", "nearest") == "nearest"

    def test_a_single_path_is_not_suspect(self):
        assert is_suspect(["Лобби / Стены"], ["стены", "потолок"]) is False

    def test_an_empty_path_list_is_not_suspect(self):
        assert is_suspect([], ["стены", "потолок"]) is False
