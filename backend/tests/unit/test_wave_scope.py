"""Охват волны по смыслу правки, чистая часть (спека `2026-12-10-wave-scope-design.md` §3.2-§3.5):
основы, части определения, разница списков E/W/P, задетость, поиск, контрольная выборка и роли
строк по входам без базы (`plan_roles`). Данные вымышлены."""
from __future__ import annotations

import random
from dataclasses import replace

from config import Settings
from services.family_waves import LastAnswer, PlanInputs, full_plan, plan_roles
from services.semantic_request import (
    CandidateFamily,
    ContextRequestMaterial,
    RequestHasher,
    _sha256_hex,
)
from services.wave_scope import (
    STOP_STEMS,
    ListDiff,
    control_sample,
    definition_parts,
    frequent_stems,
    is_search,
    list_diff,
    stems,
    touched,
)

_KEY = "k" * 32


def _settings(**overrides) -> Settings:
    """Настройки сцены: контроль отключён, частыми считаются основы строк больше трети единицы
    (на малой единице порог по умолчанию 0,02 сделал бы частой любую основу)."""
    values = {
        "SEMANTIC_WAVE_CONTROL_SHARE": 0.0,
        "SEMANTIC_WAVE_CONTROL_MIN": 0,
        "SEMANTIC_WAVE_FREQUENT_STEM_SHARE": 0.3,
    }
    values.update(overrides)
    return Settings(_env_file=None, SECRET_KEY=_KEY, **values)


# ---------------------------------------------------------------------------
#  Основы и части определения (§3.4, §3.2)
# ---------------------------------------------------------------------------

class TestStems:
    def test_the_spec_example(self):
        assert stems("Алюминиевая дверь входной группы") == {"алюми", "дверь", "входн", "групп"}

    def test_yo_and_ye_give_one_stem(self):
        assert stems("Объём") == stems("Объем") == {"объем"}

    def test_short_words_numbers_and_stop_words_give_nothing(self):
        assert stems("в на 100 2024 для или монтаж шт") == frozenset()
        assert stems(None) == frozenset()

    def test_stop_list_is_the_spec_list(self):
        assert set(
            "для или все том числе при без под над это как что так его них шт поставк монта устро "
            "устан издел работ входи семья также".split()
        ) == STOP_STEMS

    def test_a_stop_stem_drops_every_form_of_the_word(self):
        assert stems("Монтаж, монтажные работы, устройство и установка изделий") == frozenset()

    def test_digits_inside_a_word_are_kept(self):
        assert stems("Труба 100мм") == {"труба", "100мм"}


class TestDefinitionParts:
    def test_the_two_parts_without_labels(self):
        assert definition_parts("Входит: А. Не входит: Б") == ("А.", "Б")

    def test_without_the_exclusion_everything_is_the_included_part(self):
        assert definition_parts("Входит: только стальные двери") == ("только стальные двери", "")

    def test_the_mark_is_case_insensitive_and_the_first_one_splits(self):
        included, excluded = definition_parts("Двери. НЕ ВХОДИТ: люки, не входит: окна")
        assert included == "Двери."
        assert excluded == "люки, не входит: окна"

    def test_empty_and_none(self):
        assert definition_parts(None) == ("", "")
        assert definition_parts("") == ("", "")


# ---------------------------------------------------------------------------
#  Разница списков (§3.2)
# ---------------------------------------------------------------------------

def _cand(family_id, title, definition="", unit="M2"):
    return CandidateFamily(id=family_id, title=title, unit_code=unit, definition=definition)


def _entry(candidate):
    return {
        "id": candidate.id, "title": candidate.title, "unit_code": candidate.unit_code,
        "definition": candidate.definition,
    }


def _snap(*candidates):
    return [_entry(candidate) for candidate in candidates]


class TestListDiff:
    def test_a_definition_edit_puts_the_family_into_e_and_added_included_stems_into_w(self):
        was = [_cand(1, "Двери", "Входит: двери металлические")]
        now = [_cand(1, "Двери", "Входит: двери металлические и противопожарные люки")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1}
        assert diff.words == {"проти", "люки"}
        assert diff.phrases == ()

    def test_stems_removed_from_the_exclusion_go_into_w(self):
        was = [_cand(1, "Двери", "Входит: двери. Не входит: люки противопожарные")]
        now = [_cand(1, "Двери", "Входит: двери.")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1}
        assert diff.words == {"люки", "проти"}

    def test_a_stem_added_to_the_exclusion_gives_no_word(self):
        was = [_cand(1, "Двери", "Входит: двери.")]
        now = [_cand(1, "Двери", "Входит: двери. Не входит: люки")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1} and diff.words == frozenset()

    def test_a_rename_gives_the_stems_added_to_the_title(self):
        was = [_cand(1, "Двери", "Входит: двери")]
        now = [_cand(1, "Двери и ворота", "Входит: двери")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1} and diff.words == {"ворот"}

    def test_a_unit_change_is_an_edit_without_words(self):
        was = [_cand(1, "Двери", "Входит: двери", unit="M2")]
        now = [_cand(1, "Двери", "Входит: двери", unit="PCS")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1} and diff.words == frozenset()

    def test_a_new_family_gives_its_number_and_the_stems_of_title_and_included(self):
        was = [_cand(1, "Окна", "Входит: окна")]
        now = [
            _cand(1, "Окна", "Входит: окна"),
            _cand(4, "Перегородки", "Входит: гипсокартонные листы. Не входит: плитка"),
        ]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {4}
        assert diff.words == {"перег", "гипсо", "листы"}  # «плитка» из «Не входит» слов не даёт

    def test_a_removed_family_is_an_edit_without_words(self):
        was = [_cand(1, "Окна", "Входит: окна"), _cand(2, "Двери", "Входит: двери")]
        diff = list_diff(_snap(*was), [_cand(1, "Окна", "Входит: окна")])
        assert diff.edited == {2} and diff.words == frozenset()

    def test_an_unchanged_list_gives_an_empty_diff(self):
        was = [_cand(1, "Окна", "Входит: окна")]
        assert list_diff(_snap(*was), was) == ListDiff(frozenset(), frozenset(), ())

    def test_a_dropped_restriction_gives_the_phrase_and_no_words(self):
        was = [_cand(1, "Двери", "Входит: только стальные двери входных групп")]
        now = [_cand(1, "Двери", "Входит: двери входных групп")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1}
        assert diff.words == frozenset()
        assert diff.phrases == (frozenset({"двери", "входн", "групп"}),)

    def test_the_reverse_edit_gives_added_words_and_no_phrase(self):
        was = [_cand(1, "Двери", "Входит: двери входных групп")]
        now = [_cand(1, "Двери", "Входит: только стальные двери входных групп")]
        diff = list_diff(_snap(*was), now)
        assert diff.words == {"тольк", "сталь"}
        assert diff.phrases == ()

    def test_an_emptied_included_part_gives_no_empty_phrase(self):
        """Пустой набор в `P` не идёт (спека §3.2): снятые основы есть, нынешнее «Входит» пусто."""
        was = [_cand(1, "Двери", "Входит: только стальные. Не входит: окна")]
        now = [_cand(1, "Двери", "Входит: Не входит: окна")]
        diff = list_diff(_snap(*was), now)
        assert diff.edited == {1} and diff.words == frozenset()
        assert diff.phrases == ()

    def test_a_snapshot_entry_without_optional_fields_is_an_edit_not_an_error(self):
        diff = list_diff([{"id": 1}], [_cand(1, "Двери", "Входит: двери")])
        assert diff.edited == {1}


class TestFrequentStems:
    def test_a_stem_in_more_than_the_share_of_titles_is_frequent(self):
        titles = ["Окна пластиковые"] * 3 + ["Двери входные", "Люки"]
        assert frequent_stems(titles, 0.5) == {"окна", "пласт"}
        assert frequent_stems(titles, 0.6) == frozenset()  # ровно 60 % — не больше

    def test_an_empty_unit_has_no_frequent_stems(self):
        assert frequent_stems([], 0.02) == frozenset()


# ---------------------------------------------------------------------------
#  Задетость (§3.3.1)
# ---------------------------------------------------------------------------

def _last(*, context_family_id=1, answered_family_id=1, request_hash="r", candidates_hash="h"):
    return LastAnswer(
        suggestion_id=1, request_hash=request_hash, candidates_hash=candidates_hash,
        context_family_id=context_family_id, answered_family_id=answered_family_id,
        job_status="done", covering=True,
    )


_NO_DIFF = ListDiff(frozenset(), frozenset(), ())


class TestTouched:
    def test_an_unchanged_row_is_not_touched(self):
        assert not touched(_last(), 1, _NO_DIFF, frozenset({1}), frozenset({1}))

    def test_the_family_of_the_row_changed_since_the_answer(self):
        assert touched(_last(context_family_id=1), 2, _NO_DIFF, frozenset({1, 2}), frozenset({1, 2}))
        assert touched(_last(context_family_id=None), 1, _NO_DIFF, frozenset({1}), frozenset({1}))
        assert touched(_last(), None, _NO_DIFF, frozenset({1}), frozenset({1}))

    def test_an_edited_current_family_touches_the_row(self):
        diff = ListDiff(frozenset({1}), frozenset(), ())
        assert touched(_last(), 1, diff, frozenset({1}), frozenset({1}))

    def test_an_edited_answered_family_touches_the_row(self):
        diff = ListDiff(frozenset({2}), frozenset(), ())
        ids = frozenset({1, 2})
        assert touched(_last(answered_family_id=2), 1, diff, ids, ids)

    def test_an_answered_family_gone_from_the_list_touches_the_row(self):
        assert touched(
            _last(context_family_id=2, answered_family_id=1), 2, ListDiff(frozenset({1}), frozenset(), ()),
            frozenset({2}), frozenset({1, 2}),
        )

    def test_an_untouched_third_family_does_not_touch_the_row(self):
        diff = ListDiff(frozenset({3}), frozenset(), ())
        ids = frozenset({1, 2, 3})
        assert not touched(_last(answered_family_id=2), 1, diff, ids, ids)

    def test_a_new_family_answer_is_touched_only_by_a_new_family_in_the_list(self):
        new_answer = _last(answered_family_id=None)
        assert touched(new_answer, 1, _NO_DIFF, frozenset({1, 2}), frozenset({1}))
        assert not touched(new_answer, 1, _NO_DIFF, frozenset({1}), frozenset({1, 2}))


# ---------------------------------------------------------------------------
#  Поиск (§3.3 шаг 6)
# ---------------------------------------------------------------------------

class TestIsSearch:
    def test_a_title_sharing_a_word_of_the_edit_is_a_candidate(self):
        diff = ListDiff(frozenset({1}), frozenset({"люки"}), ())
        assert is_search("Люки ревизионные", diff, frozenset())
        assert not is_search("Окна пластиковые", diff, frozenset())

    def test_a_frequent_word_does_not_make_a_candidate(self):
        diff = ListDiff(frozenset({1}), frozenset({"люки"}), ())
        assert not is_search("Люки ревизионные", diff, frozenset({"люки"}))

    def test_a_phrase_needs_two_common_stems(self):
        diff = ListDiff(frozenset({1}), frozenset(), (frozenset({"двери", "входн", "групп"}),))
        assert is_search("Алюминиевая дверь входной группы", diff, frozenset())  # входн + групп
        assert not is_search("Дверь входная", diff, frozenset())  # «входн» один
        assert not is_search("Двери межкомнатные", diff, frozenset())

    def test_a_one_stem_phrase_needs_that_stem(self):
        diff = ListDiff(frozenset({1}), frozenset(), (frozenset({"двери"}),))
        assert is_search("Двери стальные", diff, frozenset())

    def test_a_phrase_of_only_frequent_stems_gives_no_candidates(self):
        """Сцена 30: без вычета пустой набор `0 >= min(2, 0)` сделал бы кандидатом любую строку."""
        diff = ListDiff(frozenset({1}), frozenset(), (frozenset({"двери", "входн"}),))
        frequent = frozenset({"двери", "входн"})
        assert not is_search("Совсем другая строка", diff, frequent)
        assert not is_search("Двери входные", diff, frequent)
        assert is_search("Двери входные", diff, frozenset())


# ---------------------------------------------------------------------------
#  Контрольная выборка (§3.5)
# ---------------------------------------------------------------------------

class TestControlSample:
    def test_the_size_is_a_clamped_share_of_the_rest_bounded_by_the_rest(self):
        kwargs = {"share": 0.05, "low": 30, "high": 100}
        assert control_sample([], 1, **kwargs) == []
        assert len(control_sample(list(range(10)), 1, **kwargs)) == 10
        assert len(control_sample(list(range(200)), 1, **kwargs)) == 30
        assert len(control_sample(list(range(1000)), 1, **kwargs)) == 50
        assert len(control_sample(list(range(5000)), 1, **kwargs)) == 100

    def test_the_sample_is_reproducible_by_the_wave_and_comes_from_the_rest(self):
        rest = list(range(1000, 1400))
        first = control_sample(rest, 42, share=0.05, low=30, high=100)
        assert first == control_sample(list(reversed(rest)), 42, share=0.05, low=30, high=100)
        assert first == random.Random(42).sample(rest, 30)  # round(400 * 0.05) = 20 -> не меньше 30
        assert set(first) <= set(rest)
        assert first != control_sample(rest, 43, share=0.05, low=30, high=100)

    def test_a_zero_share_and_zero_minimum_give_an_empty_sample(self):
        assert control_sample(list(range(100)), 1, share=0, low=0, high=100) == []


# ---------------------------------------------------------------------------
#  Роли строк по входам без базы (§3.3, §3.5)
# ---------------------------------------------------------------------------

def _material(context_id, title, family_id, candidates, *, kind="WORK"):
    return ContextRequestMaterial(
        context_id=context_id, unit_id=1, unit_code="M2", title=title, article=None,
        path_counts=(("Раздел", 1),), member_count=1, archived=False, semantic_state="SUGGESTED",
        semantic_kind=kind, work_family_id=family_id, candidates=tuple(candidates),
    )


class _World:
    """Единица из строк: список семей ответа (`before`), нынешний (`now`), строки `(номер, наименование,
    семья, семья ответа)`. Прошлый ответ построен по `before` теми же настройками, что и план."""

    def __init__(self, before, now, rows, *, settings=None, other_model=(), **flags):
        self.settings = settings or _settings()
        self.before, self.now = list(before), list(now)
        self.snapshot = tuple(_snap(*self.before))
        self.candidates_hash = _sha256_hex(list(self.snapshot))
        self.materials, self.last, self.hashes = {}, {}, {}
        self.pinned = set(flags.pop("pinned", ()))
        self.answered_titles = flags.pop("answered_titles", {})
        self.flags = flags
        now_hasher = RequestHasher(_material(0, "x", None, self.now), settings=self.settings)
        old_hasher = RequestHasher(_material(0, "x", None, self.before), settings=self.settings)
        other_hasher = RequestHasher(
            _material(0, "x", None, self.before), settings=_settings(SEMANTIC_MODEL="other/model")
        )
        for context_id, title, family_id, answered in rows:
            material = _material(context_id, title, family_id, self.now)
            self.materials[context_id] = material
            self.hashes[context_id] = now_hasher.request_hash(material)
            if answered != "none":
                answered_material = replace(
                    material, title=self.answered_titles.get(context_id, title)
                )
                self.last[context_id] = LastAnswer(
                    suggestion_id=context_id,
                    request_hash=(
                        other_hasher if context_id in other_model else old_hasher
                    ).request_hash(answered_material),
                    candidates_hash=self.candidates_hash,
                    context_family_id=family_id,
                    answered_family_id=answered,
                    job_status="done",
                    covering=True,
                )

    def inputs(self, **overrides) -> PlanInputs:
        values = {
            "kind": "auto", "force_full": False, "unit_change": False, "merge_targets": frozenset(),
            "materials": self.materials, "pinned": frozenset(self.pinned), "last": self.last,
            "snapshots": {self.candidates_hash: self.snapshot}, "current_hashes": self.hashes,
            "current_jobs": {},
        }
        values.update(self.flags)
        values.update(overrides)
        return PlanInputs(**values)

    def plan(self, *, wave_id=7, **overrides):
        return plan_roles(self.inputs(**overrides), wave_id=wave_id, settings=self.settings)


def _filler(first_id, count, family=1, answered=1, title="Окна пластиковые"):
    return [(first_id + i, f"{title} {i}", family, answered) for i in range(count)]


_A = _cand(1, "Окна", "Входит: окна пластиковые")
_B_BEFORE = _cand(2, "Двери", "Входит: двери металлические")


class TestRolesByTheMeaningOfTheEdit:
    def _scene1(self, **kwargs):
        b_now = _cand(2, "Двери", "Входит: двери металлические и противопожарные люки")
        rows = [
            (1, "Двери стальные", 2, 2),       # семья правлена
            (2, "Створка", 1, 2),               # прошлый ответ предлагал правленую B
            (3, "Что-то без семьи", None, "none"),
            (4, "Люки ревизионные", 1, 1),      # слово, добавленное во «Входит» B
            *_filler(10, 6),
        ]
        return _World([_A, _B_BEFORE], [_A, b_now], rows, **kwargs)

    def test_scene_1_touched_search_and_kept(self):
        plan = self._scene1().plan()
        assert plan.scope == "narrow" and plan.scope_reason is None
        assert dict(plan.roles) == {1: "touched", 2: "touched", 3: "touched", 4: "search"}
        assert plan.context_ids == (1, 2, 3, 4)
        assert set(plan.kept) == set(range(10, 16))
        assert plan.control_edits == {}

    def test_kept_rows_carry_the_current_request_hash(self):
        world = self._scene1()
        plan = world.plan()
        assert plan.kept == {cid: world.hashes[cid] for cid in range(10, 16)}

    def test_control_is_taken_from_the_rest_with_the_edited_families(self):
        world = self._scene1(settings=_settings(
            SEMANTIC_WAVE_CONTROL_SHARE=0.5, SEMANTIC_WAVE_CONTROL_MIN=1, SEMANTIC_WAVE_CONTROL_MAX=2,
        ))
        plan = world.plan(merge_targets=frozenset({9}))
        controls = {cid for cid, role in plan.roles.items() if role == "control"}
        assert len(controls) == 2 and controls <= set(range(10, 16))
        assert controls == set(random.Random(7).sample(range(10, 16), 2))
        assert all(plan.control_edits[cid] == {2, 9} for cid in controls)
        assert set(plan.kept) == set(range(10, 16)) - controls
        assert plan.scope == "narrow"  # 4 + 2 = 6 из 10: ровно 60 %

    def test_scene_5_more_than_sixty_percent_is_a_full_wave_by_share(self):
        world = self._scene1(settings=_settings(
            SEMANTIC_WAVE_CONTROL_SHARE=0.5, SEMANTIC_WAVE_CONTROL_MIN=3, SEMANTIC_WAVE_CONTROL_MAX=3,
        ))
        plan = world.plan()  # 4 + 3 = 7 из 10
        assert plan.scope == "full" and plan.scope_reason == "share"
        assert plan.context_ids == tuple(sorted(world.materials))
        assert set(plan.roles.values()) == {"full"}
        assert plan.kept == {} and plan.control_edits == {}

    def test_scene_2_a_new_family_searches_by_its_title_and_included_text(self):
        d = _cand(4, "Перегородки", "Входит: гипсокартонные листы")
        rows = [
            (1, "Перегородка из гипсокартона", 1, 1),
            (2, "Лист гипсокартонный", 1, 1),
            (3, "Нужна семья", 1, None),        # ответ просил новую семью
            *_filler(10, 6),
        ]
        plan = _World([_A], [_A, d], rows).plan()
        assert plan.roles[1] == "search" and plan.roles[2] == "search"
        assert plan.roles[3] == "touched"
        assert set(plan.kept) == set(range(10, 16))

    def test_scene_8_a_pinned_untouched_row_is_in_no_role_and_never_in_control(self):
        world = self._scene1(
            pinned={10, 11, 2},
            settings=_settings(
                SEMANTIC_WAVE_CONTROL_SHARE=1, SEMANTIC_WAVE_CONTROL_MIN=100,
                SEMANTIC_WAVE_FULL_SHARE=1.0,
            ),
        )
        plan = world.plan()
        assert 10 not in plan.roles and 11 not in plan.roles and 10 not in plan.kept
        assert plan.roles[2] == "touched"  # закреплённая, но её прошлый ответ предлагал B
        assert plan.pinned_ids == {2}

    def test_scene_13_a_lifted_exclusion_searches_by_its_words(self):
        b_was = _cand(2, "Двери", "Входит: двери. Не входит: люки противопожарные")
        b_now = _cand(2, "Двери", "Входит: двери.")
        rows = [(1, "Люки смотровые", 1, 1), (3, "Двери", 2, 2), *_filler(10, 6)]
        plan = _World([_A, b_was], [_A, b_now], rows).plan()
        assert plan.roles[1] == "search" and plan.roles[3] == "touched"

    def test_scene_24_a_dropped_restriction_makes_the_phrase_row_a_candidate(self):
        b_was = _cand(2, "Двери", "Входит: только стальные двери входных групп")
        b_now = _cand(2, "Двери", "Входит: двери входных групп")
        rows = [(1, "Алюминиевая дверь входной группы", 1, 1), *_filler(10, 7)]
        plan = _World([_A, b_was], [_A, b_now], rows).plan()
        assert plan.roles == {1: "search"}
        assert 1 not in plan.kept

    def test_scene_25_the_reverse_edit_searches_only_by_the_added_words(self):
        b_was = _cand(2, "Двери", "Входит: двери входных групп")
        b_now = _cand(2, "Двери", "Входит: только стальные двери входных групп")
        rows = [
            (1, "Стальная дверь", 1, 1),
            (2, "Алюминиевая дверь входной группы", 1, 1),
            (3, "Двери", 2, 2),
            *_filler(10, 7),
        ]
        plan = _World([_A, b_was], [_A, b_now], rows).plan()
        assert plan.roles == {1: "search", 3: "touched"}
        assert 2 in plan.kept

    def test_scene_30_a_phrase_of_frequent_stems_gives_no_candidates(self):
        b_was = _cand(2, "Двери", "Входит: двери входные только")
        b_now = _cand(2, "Двери", "Входит: двери входные")
        rows = [(1, "Двери входные", 1, 1), (2, "Двери входные 2", 1, 1), *_filler(10, 2, title="Двери входные")]
        plan = _World([_A, b_was], [_A, b_now], rows).plan()
        assert plan.roles == {}  # «двери» и «входн» — частые основы единицы


class TestRolesByEveryStep:
    def test_a_row_answered_on_the_current_request_is_in_no_role(self):
        rows = [(1, "Окна", 1, 1), (2, "Окна 2", 1, 1)]
        world = _World([_A], [_A], rows)
        plan = world.plan(current_jobs={1: "covered"})
        assert 1 not in plan.roles and 1 not in plan.kept
        assert set(plan.kept) == {2}

    def test_a_live_job_of_the_current_request_makes_the_row_touched(self):
        rows = [(1, "Окна", 1, 1), (2, "Окна 2", 1, 1)]
        plan = _World([_A], [_A], rows).plan(current_jobs={1: "open"})
        assert plan.roles == {1: "touched"} and set(plan.kept) == {2}

    def test_step_four_a_changed_title_is_touched_not_kept(self):
        rows = [(1, "Окна новые", 1, 1), (2, "Окна 2", 1, 1)]
        plan = _World([_A], [_A], rows, answered_titles={1: "Окна старые"}).plan()
        assert plan.roles == {1: "touched"} and set(plan.kept) == {2}

    def test_step_four_the_list_and_the_model_changed_together_is_touched(self):
        """Сцена 20 на уровне плана: у семьи B правлено определение, поиска по нему нет, и у строки 1
        ответ получен другой моделью — она `touched`, не `kept`; строка 2 той же модели — `kept`."""
        rows = [(1, "Окна", 1, 1), *_filler(10, 5)]
        b_now = _cand(2, "Двери", "Входит: двери металлические, остальное")
        world = _World([_A, _B_BEFORE], [_A, b_now], rows, other_model={1})
        plan = world.plan()
        assert plan.roles == {1: "touched"} and set(plan.kept) == set(range(10, 15))

    def test_a_row_whose_snapshot_is_missing_is_touched(self):
        world = _World([_A], [_A], [(1, "Окна", 1, 1), *_filler(10, 5)])
        world.last[1] = replace(world.last[1], candidates_hash="unknown")
        plan = world.plan()
        assert plan.roles == {1: "touched"} and set(plan.kept) == set(range(10, 15))

    def test_pinned_row_with_open_job_is_touched(self):
        world = _World([_A], [_A], [(1, "Окна", 1, 1), (2, "Окна 2", 1, 1)], pinned={1})
        assert world.plan(current_jobs={1: "open"}).roles == {1: "touched"}

    def test_a_unit_change_makes_a_full_wave(self):
        world = _World([_A], [_A], [(1, "Окна", 1, 1), (2, "Окна 2", 1, 1)], pinned={2})
        plan = world.plan(unit_change=True)
        assert (plan.scope, plan.scope_reason) == ("full", "unit_change")
        assert plan.roles == {1: "full"}  # закреплённая незадетая и в полной волне не спрашивается
        assert plan.kept == {}

    def test_force_full_makes_a_full_wave(self):
        world = _World([_A], [_A], [(1, "Окна", 1, 1), (2, "Окна 2", 1, 1)])
        plan = world.plan(force_full=True)
        assert (plan.scope, plan.scope_reason) == ("full", "forced")
        assert plan.context_ids == (1, 2)

    def test_a_revision_takes_every_applicable_row_as_full(self):
        world = _World([_A], [_A], [(1, "Окна", 1, 1), (2, "Окна 2", 1, 1)], pinned={2})
        plan = world.plan(kind="revision", last={}, snapshots={}, current_hashes={})
        assert (plan.scope, plan.scope_reason) == ("full", "revision")
        assert plan.context_ids == (1, 2) and plan.pinned_ids == frozenset()
        assert plan.roles == {1: "full", 2: "full"} and plan.kept == {}

    def test_an_empty_unit_gives_an_empty_narrow_plan(self):
        plan = plan_roles(
            PlanInputs("auto", False, False, frozenset(), {}, frozenset(), {}, {}, {}, {}),
            wave_id=1, settings=_settings(),
        )
        assert plan.scope == "narrow" and plan.context_ids == () and plan.roles == {}


class TestFullPlan:
    def test_the_rule_of_the_first_waves_without_a_family_and_unpinned_always_pinned_when_touched(self):
        b_now = _cand(2, "Двери", "Входит: двери металлические, больше")
        rows = [
            (1, "Без семьи", None, "none"),
            (2, "Не закреплена", 1, 1),
            (3, "Закреплена, не задета", 1, 1),
            (4, "Закреплена, ответ про B", 1, 2),
            (5, "Закреплена, ответа нет", 1, "none"),
        ]
        world = _World([_A, _B_BEFORE], [_A, b_now], rows, pinned={3, 4, 5})
        context_ids, pinned_ids = full_plan(world.inputs(), world.settings)
        assert context_ids == (1, 2, 4, 5) and pinned_ids == {4, 5}
