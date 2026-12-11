"""Автоделение «к делению» без базы (спека упрощения каталога §2.5): группы по уровню
расхождения цепочек разделов и выбор правила группы.

Эталоны записаны руками: заголовки, уровни, виды правил — литералами. Правило проверяется
настоящим `evaluate_predicate`, а не копией его условия.
"""
from __future__ import annotations

import pytest

from services.auto_split import SplitGroup, SplitPlan, choose_rule, plan_groups
from services.context_routing import (
    PREDICATE_CHAPTER_CHAIN_CONTAINS,
    PREDICATE_CHAPTER_LEVEL_EQUALS,
    PREDICATE_NEAREST_CHAPTER_EQUALS,
    ChapterContext,
    evaluate_predicate,
)

ROOT = "Смета"


def _chain(*top_down: str) -> ChapterContext:
    """Цепочка члена, как её строит `chapter_context`: от ближайшего раздела к корню."""
    bottom_up = tuple(reversed(top_down))
    return ChapterContext(
        chain=bottom_up, nearest=bottom_up[0] if bottom_up else None,
        category_id=None, category_source=None,
    )


# ---------------------------------------------------------------------------
#  plan_groups
# ---------------------------------------------------------------------------

class TestPlanGroups:
    def test_two_headings_on_the_third_level_give_level_two_and_two_groups(self):
        paths = {
            1: (ROOT, "Корпус 2", "Стены"),
            2: (ROOT, "Корпус 2", "Колонны"),
            3: (ROOT, "Корпус 2", "Стены"),
        }

        plan = plan_groups(paths, basis="root")

        assert plan == SplitPlan(
            level=2, basis="root",
            groups=(
                SplitGroup(title="Стены", member_ids=(1, 3)),
                SplitGroup(title="Колонны", member_ids=(2,)),
            ),
        )

    def test_a_trailing_colon_and_the_case_do_not_make_a_second_group(self):
        paths = {
            1: (ROOT, "Корпус 2", "Стены:"),
            2: (ROOT, "Корпус 2", "стены"),
            3: (ROOT, "Корпус 2", "Колонны"),
        }

        plan = plan_groups(paths, basis="root")

        assert plan is not None
        assert [group.member_ids for group in plan.groups] == [(1, 2), (3,)]
        assert plan.groups[0].title == "Стены:"

    def test_identical_paths_give_no_plan(self):
        paths = {1: (ROOT, "Корпус 2", "Стены"), 2: (ROOT, "Корпус 2", "Стены")}

        assert plan_groups(paths, basis="root") is None

    def test_paths_that_differ_only_in_the_case_give_no_plan(self):
        paths = {1: (ROOT, "Корпус 2"), 2: (ROOT, "корпус 2")}

        assert plan_groups(paths, basis="root") is None

    def test_the_level_is_the_first_index_where_the_headings_differ_counted_from_the_root(self):
        paths = {1: ("А", "Б", "В1"), 2: ("А", "Б", "В2")}
        paths_shallow = {1: ("А1", "Б", "В"), 2: ("А2", "Б", "В")}

        assert plan_groups(paths, basis="root").level == 2
        assert plan_groups(paths_shallow, basis="root").level == 0

    def test_groups_are_ordered_by_the_smallest_member_id_whatever_the_input_order(self):
        paths = {9: (ROOT, "Б"), 2: (ROOT, "А"), 5: (ROOT, "Б"), 7: (ROOT, "А")}

        plan = plan_groups(paths, basis="root")

        assert plan is not None
        assert [(g.title, g.member_ids) for g in plan.groups] == [("А", (2, 7)), ("Б", (5, 9))]

    def test_a_member_with_a_shorter_chain_goes_to_the_rest_group_which_stays_first(self):
        paths = {
            1: (ROOT, "Корпус 2", "Стены"),
            2: (ROOT, "Корпус 2", "Колонны"),
            3: (ROOT, "Корпус 2"),
        }

        plan = plan_groups(paths, basis="root")

        assert plan is not None
        assert plan.level == 2
        assert [(g.title, g.member_ids) for g in plan.groups] == [
            ("", (3,)), ("Стены", (1,)), ("Колонны", (2,)),
        ]

    def test_the_rest_group_next_to_a_single_heading_is_not_a_split(self):
        paths = {1: (ROOT, "Корпус 2", "Стены"), 2: (ROOT, "Корпус 2")}

        assert plan_groups(paths, basis="root") is None

    def test_a_member_without_a_chapter_is_in_the_rest_group(self):
        paths = {1: (ROOT, "А"), 2: (ROOT, "Б"), 3: ()}

        plan = plan_groups(paths, basis="root")

        assert plan is not None
        assert plan.level == 1
        assert plan.groups[0] == SplitGroup(title="", member_ids=(3,))

    def test_members_without_any_chapter_give_no_plan(self):
        assert plan_groups({1: (), 2: ()}, basis="root") is None

    def test_an_explicit_level_groups_on_that_level(self):
        paths = {
            1: ("А", "Б1", "В1"),
            2: ("А", "Б1", "В2"),
            3: ("А", "Б2", "В1"),
        }

        by_default = plan_groups(paths, basis="root")
        by_third = plan_groups(paths, level=2, basis="root")

        assert by_default is not None and by_default.level == 1
        assert [g.member_ids for g in by_default.groups] == [(1, 2), (3,)]
        assert by_third is not None and by_third.level == 2
        assert [g.member_ids for g in by_third.groups] == [(1, 3), (2,)]

    def test_an_explicit_level_where_everyone_has_the_same_heading_gives_no_plan(self):
        paths = {1: ("А", "Б1", "В1"), 2: ("А", "Б2", "В2")}

        assert plan_groups(paths, level=0, basis="root") is None

    def test_an_explicit_level_deeper_than_every_chain_gives_no_plan(self):
        paths = {1: ("А", "Б1"), 2: ("А", "Б2")}

        assert plan_groups(paths, level=5, basis="root") is None

    def test_a_single_member_gives_no_plan(self):
        assert plan_groups({1: (ROOT, "Стены")}, basis="root") is None


# ---------------------------------------------------------------------------
#  choose_rule
# ---------------------------------------------------------------------------

def _groups(*specs: tuple[str, dict[int, tuple[str, ...]]]):
    groups = [SplitGroup(title=title, member_ids=tuple(members)) for title, members in specs]
    chains = {
        member_id: _chain(*path)
        for _title, members in specs
        for member_id, path in members.items()
    }
    return groups, chains


def _covers(rule, chains, member_ids) -> bool:
    return all(evaluate_predicate(rule, chains[member_id]) for member_id in member_ids)


class TestChooseRule:
    def test_the_heading_that_is_the_nearest_chapter_of_every_member_gives_nearest_equals(self):
        groups, chains = _groups(
            ("Стены", {1: (ROOT, "Корпус 2", "Стены"), 2: (ROOT, "Корпус 2", "Стены")}),
            ("Колонны", {3: (ROOT, "Корпус 2", "Колонны")}),
        )

        rule = choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0)

        assert rule == {"kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": "Стены"}
        assert _covers(rule, chains, (1, 2))
        assert not evaluate_predicate(rule, chains[3])

    def test_a_heading_that_is_not_the_nearest_chapter_gives_chain_contains(self):
        groups, chains = _groups(
            ("Надземная часть", {
                1: (ROOT, "Корпус", "Надземная часть", "Колонны"),
                2: (ROOT, "Корпус", "Надземная часть", "Стены"),
            }),
            ("Подземная часть", {3: (ROOT, "Корпус", "Подземная часть", "Колонны")}),
        )

        rule = choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0)

        assert rule == {"kind": PREDICATE_CHAPTER_CHAIN_CONTAINS, "value": "Надземная часть"}
        assert _covers(rule, chains, (1, 2))
        assert not evaluate_predicate(rule, chains[3])

    def test_chains_of_different_depth_get_a_rule_that_covers_the_whole_group(self):
        groups, chains = _groups(
            ("Колонны", {1: (ROOT, "Корпус", "Колонны")}),
            ("Надземная часть", {2: (ROOT, "Корпус", "Надземная часть", "Колонны")}),
        )

        rule = choose_rule(groups[1], [groups[0]], chains, [], basis="root", level=0)

        assert rule == {"kind": PREDICATE_CHAPTER_CHAIN_CONTAINS, "value": "Надземная часть"}
        assert _covers(rule, chains, (2,))
        assert not evaluate_predicate(rule, chains[1])

    def test_a_heading_found_in_the_chain_of_another_group_gives_no_rule(self):
        groups, chains = _groups(
            ("Колонны", {1: (ROOT, "Корпус", "Колонны")}),
            ("Надземная часть", {2: (ROOT, "Корпус", "Надземная часть", "Колонны")}),
        )

        assert choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0) is None

    def test_a_rule_that_fires_on_a_member_of_another_group_is_refused(self):
        groups, chains = _groups(
            ("Корпус", {1: (ROOT, "Корпус")}),
            ("Корпус", {2: (ROOT, "Корпус", "Стены")}),
        )

        # Раздел «Корпус» — ближайший у первой группы и лишь предок у второй: «ближайший
        # раздел» чужих не задевает, «есть в цепочке» задевает.
        assert choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0) == {
            "kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": "Корпус",
        }
        assert choose_rule(groups[1], [groups[0]], chains, [], basis="root", level=0) is None

    def test_an_earlier_rule_of_the_bucket_that_takes_a_member_first_gives_no_rule(self):
        groups, chains = _groups(
            ("Стены", {1: (ROOT, "Корпус 2", "Стены"), 2: (ROOT, "Корпус 2", "Стены")}),
            ("Колонны", {3: (ROOT, "Корпус 2", "Колонны")}),
        )
        earlier = [{"kind": PREDICATE_CHAPTER_CHAIN_CONTAINS, "value": "Корпус 2"}]

        assert choose_rule(groups[0], [groups[1]], chains, earlier, basis="root", level=0) is None

    def test_an_earlier_rule_that_takes_no_member_of_the_group_does_not_prevent_the_rule(self):
        groups, chains = _groups(
            ("Стены", {1: (ROOT, "Корпус 2", "Стены")}),
            ("Колонны", {3: (ROOT, "Корпус 2", "Колонны")}),
        )
        earlier = [{"kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": "Фасады"}]

        assert choose_rule(groups[0], [groups[1]], chains, earlier, basis="root", level=0) == {
            "kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": "Стены",
        }

    def test_the_heading_is_compared_normalized_with_the_chapter_of_the_member(self):
        groups, chains = _groups(
            ("Стены:", {1: (ROOT, "Корпус 2", "стены")}),
            ("Колонны", {3: (ROOT, "Корпус 2", "Колонны")}),
        )

        rule = choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0)

        assert rule == {"kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": "Стены:"}
        assert _covers(rule, chains, (1,))

    def test_the_rest_group_has_no_heading_and_gets_no_rule(self):
        groups, chains = _groups(
            ("", {1: (ROOT, "Корпус 2")}),
            ("Стены", {2: (ROOT, "Корпус 2", "Стены")}),
        )

        assert choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0) is None

    @pytest.mark.parametrize("level_from_the_root", [0, 1, 2])
    def test_the_level_rule_is_never_chosen(self, level_from_the_root):
        path_a = (ROOT, "Корпус", "Стены")
        path_b = (ROOT, "Корпус", "Колонны")
        titles = {0: (ROOT, ROOT), 1: ("Корпус", "Корпус"), 2: ("Стены", "Колонны")}
        groups, chains = _groups(
            (titles[level_from_the_root][0], {1: path_a}),
            (titles[level_from_the_root][1], {2: path_b}),
        )

        rule = choose_rule(groups[0], [groups[1]], chains, [], basis="root", level=0)

        assert rule is None or rule["kind"] in (
            PREDICATE_NEAREST_CHAPTER_EQUALS, PREDICATE_CHAPTER_CHAIN_CONTAINS,
        )


# ---------------------------------------------------------------------------
#  План от ближайшего раздела (спека §4, критерии 5 и 6)
# ---------------------------------------------------------------------------

STAGE_A = "1 Этап ЖК"
STAGE_B = "2 Этап БЦ"


class TestNearestBasis:
    def test_stages_above_the_same_sections_group_by_the_sections(self):
        paths = {
            1: (ROOT, STAGE_A, "Стены"),
            2: (ROOT, STAGE_A, "Колонны"),
            3: (ROOT, STAGE_B, "Стены"),
            4: (ROOT, STAGE_B, "Колонны"),
        }

        plan = plan_groups(paths, basis="nearest")

        assert plan == SplitPlan(
            level=0, basis="nearest",
            groups=(
                SplitGroup(title="Стены", member_ids=(1, 3)),
                SplitGroup(title="Колонны", member_ids=(2, 4)),
            ),
        )

    def test_the_same_paths_from_the_root_group_by_the_stages(self):
        paths = {
            1: (ROOT, STAGE_A, "Стены"),
            2: (ROOT, STAGE_A, "Колонны"),
            3: (ROOT, STAGE_B, "Стены"),
            4: (ROOT, STAGE_B, "Колонны"),
        }

        plan = plan_groups(paths, basis="root")

        assert plan is not None
        assert plan.level == 1 and plan.basis == "root"
        assert [g.member_ids for g in plan.groups] == [(1, 2), (3, 4)]

    def test_the_basis_defaults_to_nearest(self):
        plan = plan_groups({1: (ROOT, "Стены"), 2: (ROOT, "Колонны")})

        assert plan is not None and plan.basis == "nearest"

    def test_chains_of_different_depth_diverge_on_the_level_one_from_the_nearest(self):
        paths = {
            1: ("Пол", "Финишная отделка"),
            2: ("Пол", "Стены", "Финишная отделка"),
        }

        plan = plan_groups(paths, basis="nearest")

        assert plan == SplitPlan(
            level=1, basis="nearest",
            groups=(
                SplitGroup(title="Пол", member_ids=(1,)),
                SplitGroup(title="Стены", member_ids=(2,)),
            ),
        )

    def test_a_shorter_chain_goes_to_the_rest_group_from_the_nearest(self):
        paths = {
            1: (ROOT, "А", "Стены"),
            2: (ROOT, "Б", "Стены"),
            3: ("Стены",),
        }

        plan = plan_groups(paths, basis="nearest")

        assert plan is not None and plan.level == 1
        assert [(g.title, g.member_ids) for g in plan.groups] == [
            ("", (3,)), ("А", (1,)), ("Б", (2,)),
        ]

    def test_an_explicit_level_from_the_nearest_groups_on_that_level(self):
        paths = {
            1: (ROOT, "А1", "Стены"),
            2: (ROOT, "А2", "Стены"),
        }

        assert plan_groups(paths, level=0, basis="nearest") is None
        plan = plan_groups(paths, level=1, basis="nearest")

        assert plan is not None and plan.level == 1
        assert [g.title for g in plan.groups] == ["А1", "А2"]


def _nearest_groups():
    """Два этапа над одними разделами «Стены» и «Колонны», под каждым — «Отделка»: у обеих групп
    заголовок группы на уровне 1 от ближайшего, а члены группы — из разных этапов."""
    return _groups(
        ("Стены", {1: (ROOT, STAGE_A, "Стены", "Отделка"), 3: (ROOT, STAGE_B, "Стены", "Отделка")}),
        ("Колонны", {2: (ROOT, STAGE_A, "Колонны", "Отделка"), 4: (ROOT, STAGE_B, "Колонны", "Отделка")}),
    )


class TestChooseRuleNearest:
    @pytest.mark.parametrize("reverse_members", [False, True])
    def test_both_groups_get_the_level_rule_whatever_the_member_order(self, reverse_members):
        groups, chains = _nearest_groups()
        if reverse_members:
            groups = [
                SplitGroup(title=g.title, member_ids=tuple(reversed(g.member_ids)))
                for g in reversed(groups)
            ]

        for index, group in enumerate(groups):
            others = [g for j, g in enumerate(groups) if j != index]
            rule = choose_rule(group, others, chains, [], basis="nearest", level=1)

            assert rule == {
                "kind": PREDICATE_CHAPTER_LEVEL_EQUALS, "value": group.title, "level": 1,
            }
            assert _covers(rule, chains, group.member_ids)
            assert not any(
                evaluate_predicate(rule, chains[m])
                for other in others for m in other.member_ids
            )

    @pytest.mark.parametrize("short_id, long_id", [(1, 2), (2, 1)])
    def test_criterion_six_both_groups_get_the_level_rule_whatever_the_member_order(
        self, short_id, long_id
    ):
        # Критерий 6 спеки: «Пол / Финишная отделка» и «Пол / Стены / Финишная отделка».
        # От корня группа «Пол» правила не находит («Пол» есть в цепочке другого члена) —
        # от ближайшего обе группы получают правило уровня 1 при любом порядке членов в плане.
        paths = {
            short_id: ("Пол", "Финишная отделка"),
            long_id: ("Пол", "Стены", "Финишная отделка"),
        }
        chains = {member_id: _chain(*path) for member_id, path in paths.items()}

        plan = plan_groups(paths, basis="nearest")

        assert plan is not None and (plan.level, plan.basis) == (1, "nearest")
        assert {g.title: g.member_ids for g in plan.groups} == {
            "Пол": (short_id,), "Стены": (long_id,),
        }
        for group in plan.groups:
            others = [g for g in plan.groups if g is not group]
            rule = choose_rule(group, others, chains, [], basis=plan.basis, level=plan.level)

            assert rule == {
                "kind": PREDICATE_CHAPTER_LEVEL_EQUALS, "value": group.title, "level": 1,
            }
            assert _covers(rule, chains, group.member_ids)
            assert not any(
                evaluate_predicate(rule, chains[m]) for other in others for m in other.member_ids
            )

    def test_level_zero_from_the_nearest_gives_nearest_equals(self):
        groups, chains = _groups(
            ("Стены", {1: (ROOT, STAGE_A, "Стены"), 3: (ROOT, STAGE_B, "Стены")}),
            ("Колонны", {2: (ROOT, STAGE_A, "Колонны")}),
        )

        rule = choose_rule(groups[0], [groups[1]], chains, [], basis="nearest", level=0)

        assert rule == {"kind": PREDICATE_NEAREST_CHAPTER_EQUALS, "value": "Стены"}

    def test_a_heading_repeated_on_two_levels_gets_the_plan_level_not_the_first_occurrence(self):
        paths = {1: ("Стены", "Отделка", "Стены"), 2: ("Колонны", "Отделка", "Стены")}
        groups, chains = _groups(
            ("Стены", {1: paths[1]}),
            ("Колонны", {2: paths[2]}),
        )
        plan = plan_groups(paths, basis="nearest")

        assert plan is not None and plan.level == 2
        rule = choose_rule(
            groups[0], [groups[1]], chains, [], basis=plan.basis, level=plan.level,
        )

        assert rule == {"kind": PREDICATE_CHAPTER_LEVEL_EQUALS, "value": "Стены", "level": 2}
        assert evaluate_predicate(rule, chains[1])
        assert not evaluate_predicate(rule, chains[2])

    def test_a_group_whose_member_has_another_heading_on_the_level_gets_no_rule(self):
        groups, chains = _groups(
            ("Стены", {1: (ROOT, "Стены", "Отделка"), 2: (ROOT, "Потолок", "Отделка")}),
            ("Колонны", {3: (ROOT, "Колонны", "Отделка")}),
        )

        assert choose_rule(groups[0], [groups[1]], chains, [], basis="nearest", level=1) is None

    def test_an_earlier_rule_of_the_bucket_still_blocks_the_level_rule(self):
        groups, chains = _nearest_groups()
        earlier = [{"kind": PREDICATE_CHAPTER_CHAIN_CONTAINS, "value": STAGE_A}]

        assert choose_rule(
            groups[0], [groups[1]], chains, earlier, basis="nearest", level=1,
        ) is None
