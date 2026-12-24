"""Запрос главного объёма и разбор ответа. Данные вымышленные."""
import hashlib
import json
from dataclasses import replace
from decimal import Decimal as D

import pytest

from config import Settings
from services import section_volume_request as sv
from services.section_kinds import KindSpec
from services.section_rows import SectionRow
from services.section_volume_request import (
    AnswerGroup,
    AnswerShapeError,
    build_request,
    parse_answer,
    place_labels,
)

SETTINGS = Settings(_env_file=None, SECRET_KEY="k" * 32)


def kind(**kw) -> KindSpec:
    values = dict(
        id=1, work_category_id=5, work_type_id=1, title="Стена в грунте", unit_code="M2",
        unit_label="м² стены", description="площадь стены по бетону.", divisor="thickness",
        check_mode="sum", min_objects=1, sort_order=10, version=1,
        check_families=frozenset({100}), excluded_families=frozenset(),
    )
    values.update(kw)
    return KindSpec(**values)


PILES = kind(id=2, title="Буросекущиеся сваи", unit_code="M3", unit_label="м³ бетона",
             description="объём бетона свай.", divisor="none", sort_order=20,
             check_families=frozenset({200}))
KINDS = [kind(), PILES]


def row(rid=1, chapter=10, chain=(1, 10), path=("Стена",), **kw) -> SectionRow:
    values = dict(
        position_item_id=rid, lot_key="lot_1", position_key=str(rid), chapter_item_id=chapter,
        chapter_chain=chain, path=path, title=f"Работа номер {rid}", unit_code="M3",
        customer_qty=D("987654"), own_qty=D("12.5"), unit_price=D("7777.77"),
        total=D("5555.55"), is_system=False, family_id=100,
        family_title="Семья-метка", thickness_mm=D("600"), vat_base=D("20"), comment="заметка-метка",
        work_category_id=5,
    )
    values.update(kw)
    return SectionRow(**values)


def build(rows, kinds=KINDS, settings=SETTINGS):
    return build_request(rows, kinds, settings=settings)


def text_of(request) -> str:
    return request.body["messages"][0]["content"]


def test_body_is_provider_body_with_settings():
    body = build([row()]).body
    assert body["model"] == "anthropic/claude-sonnet-5.5"
    assert body["max_tokens"] == 6000
    assert body["reasoning"] == {"effort": "low"}
    assert body["temperature"] == 0
    assert body["usage"] == {"include": True}
    assert [m["role"] for m in body["messages"]] == ["user"]
    json.dumps(body)


def test_settings_reach_body():
    settings = SETTINGS.model_copy(update={
        "SECTION_VOLUME_MODEL": "m/x", "SECTION_VOLUME_MAX_TOKENS": 7,
        "SECTION_VOLUME_REASONING_EFFORT": "high",
    })
    body = build([row()], settings=settings).body
    assert (body["model"], body["max_tokens"], body["reasoning"]) == ("m/x", 7, {"effort": "high"})


def test_text_lists_kinds_and_rows():
    deep = ("Стена", "Ось А")
    rows = [
        row(1, path=deep, title="Бетонирование  стены\nучастка", own_qty=D("100.000")),
        row(2, path=deep, title="Траншея участка", unit_code="MON", own_qty=None),
        row(3, chapter=11, chain=(11,), path=("Сваи",), unit_code=None),
        row(4, path=deep, unit_code="ZZZ"),
    ]
    text = text_of(build(rows))
    assert '- "Стена в грунте", единица м² стены: площадь стены по бетону.' in text
    assert '- "Буросекущиеся сваи", единица м³ бетона: объём бетона свай.' in text
    assert "\nРаздел S1: Стена / Ось А\n" in text
    assert "\n1. Бетонирование стены участка | м³ | 100\n" in text
    assert "\n2. Траншея участка | мес | —\n" in text
    assert "\nРаздел S2: Сваи\n3. Работа номер 3 | — | 12.5\n" in text
    assert "\nРаздел S1 (продолжение)\n4. Работа номер 4 | ZZZ | 12.5" in text
    assert "Ответ только JSON" in text


def test_kinds_go_in_show_order():
    text = text_of(build([row()], kinds=[PILES, kind()]))
    assert text.index('- "Стена в грунте"') < text.index('- "Буросекущиеся сваи"')


def test_placeholder_one_has_no_volume_in_request():
    text = text_of(build([row(own_qty=D("1"), customer_qty=None, unit_price=None)]))
    assert "1. Работа номер 1 | м³ | —" in text


def test_title_is_cut_like_in_measurement():
    request = build([row(title="а" * 300)])
    assert "а" * 220 + " |" in text_of(request)
    assert "а" * 221 not in text_of(request)
    assert "а" * 220 in request.texts


def test_no_money_customer_volume_or_outer_names_in_body():
    rows = [row(lot_key="Корпус-метка", family_title="Семья-метка", thickness_mm=D("654"))]
    whole = json.dumps(build(rows).body, ensure_ascii=False)
    for mark in ("7777", "5555", "987654", "Корпус-метка", "Семья-метка", "заметка-метка", "654"):
        assert mark not in whole


def test_ids_and_texts():
    rows = [row(7, path=("Стена", "Ось А")), row(3, chapter=11, chain=(1, 11), path=("Сваи",)),
            row(9, path=("Стена", "Ось А"))]
    request = build(rows)
    assert request.work_category_id == 5
    assert request.row_ids == (7, 3, 9)
    assert request.chapter_ids == (10, 11)
    for part in ("Работа номер 7", "Работа номер 3", "Стена", "Ось А", "Сваи", "Стена в грунте",
                 "площадь стены по бетону.", "объём бетона свай.", "м³ бетона"):
        assert part in request.texts


def base_rows():
    return [row(1), row(2)]


def test_same_input_same_hash_and_it_is_sha256_of_canonical_json():
    first, second = build(base_rows()), build(base_rows())
    assert first.request_hash == second.request_hash
    canonical = json.dumps(
        {"prompt_version": sv.PROMPT_VERSION, "body": first.body},
        sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    )
    assert first.request_hash == hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@pytest.mark.parametrize("qty", ["50", "50.0", "50.000"])
def test_equal_quantities_same_hash(qty):
    assert build([row(own_qty=D(qty))]).request_hash == build([row(own_qty=D("50"))]).request_hash


@pytest.mark.parametrize(
    "rows",
    [
        [row(2), row(1)],
        [row(1), row(2), row(2)],
        [row(1, own_qty=D("13")), row(2)],
        [row(1, unit_code="M2"), row(2)],
        [row(1, path=("Стена 2",)), row(2, path=("Стена 2",))],
    ],
    ids=["order", "repeat", "volume", "unit", "path"],
)
def test_hash_changes_with_rows(rows):
    assert build(rows).request_hash != build(base_rows()).request_hash


def test_hash_changes_with_description_model_and_prompt_version(monkeypatch):
    base = build(base_rows()).request_hash
    changed = [kind(description="иначе."), PILES]
    assert build(base_rows(), kinds=changed).request_hash != base
    other = SETTINGS.model_copy(update={"SECTION_VOLUME_MODEL": "m/x"})
    assert build(base_rows(), settings=other).request_hash != base
    monkeypatch.setattr(sv, "PROMPT_VERSION", 2)
    assert build(base_rows()).request_hash != base


def test_hash_ignores_families_and_prices():
    base = build(base_rows()).request_hash
    kinds = [kind(check_families=frozenset({1, 2}), excluded_families=frozenset({3}), version=9), PILES]
    assert build(base_rows(), kinds=kinds).request_hash == base
    rows = [replace(r, unit_price=D("1"), total=D("2"), family_id=5) for r in base_rows()]
    assert build(rows).request_hash == base


def two_sections(second_building):
    return [
        row(1, chapter=10, chain=(1, 10), path=("Стена",)),
        row(2, chapter=11, chain=(second_building, 11), path=("Стена",)),
    ]


def test_same_building_same_paths_get_places():
    rows = two_sections(1)
    assert place_labels(rows) == {10: "1.1.1", 11: "1.1.2"}
    text = text_of(build(rows))
    assert "Раздел S1 [место 1.1.1]: Стена" in text
    assert "Раздел S2 [место 1.1.2]: Стена" in text
    assert (
        "\n\nВ скобках у раздела — его место в смете: общее начало номера значит общий "
        "вышестоящий раздел.\n\nВиды разделов"
    ) in text


def test_different_buildings_get_places_and_another_hash():
    rows = two_sections(2)
    assert place_labels(rows) == {10: "1.1.1", 11: "1.2.1"}
    assert build(rows).request_hash != build(two_sections(1)).request_hash


def test_different_lots_need_places():
    rows = [row(1), row(2, chapter=11, chain=(1, 11), path=("Сваи",), lot_key="lot_2")]
    assert place_labels(rows) == {10: "1.1.1", 11: "2.1.1"}


def test_different_outer_sections_need_places_even_with_different_paths():
    rows = [row(1, chain=(1, 10), path=("Стена",)),
            row(2, chapter=11, chain=(2, 11), path=("Сваи",))]
    assert place_labels(rows) == {10: "1.1.1", 11: "1.2.1"}


def test_one_place_and_distinct_paths_need_no_places():
    rows = [row(1), row(2, chapter=11, chain=(1, 11), path=("Сваи",)),
            row(3, chapter=12, chain=(1, 11, 12), path=("Сваи", "Ось Б"))]
    assert place_labels(rows) == {}
    text = text_of(build(rows))
    assert "[место" not in text
    assert "В скобках" not in text


def test_two_parents_with_one_name_need_places():
    rows = [row(1, chapter=21, chain=(1, 11, 21), path=("Стена", "Бетон")),
            row(2, chapter=22, chain=(1, 12, 22), path=("Стена", "Бетон"))]
    assert place_labels(rows) == {21: "1.1.1.1", 22: "1.1.2.1"}


def test_continuation_header_carries_place():
    rows = two_sections(1) + [row(3)]
    assert "Раздел S1 [место 1.1.1] (продолжение)" in text_of(build(rows))


def request_of_two():
    return build([row(1), row(2, chapter=11, chain=(1, 11), path=("Сваи",))])


def answer(**kw):
    data = {
        "sections": {"S1": "Стена в грунте", "S2": "не ясно"},
        "kinds": {"Стена в грунте": {
            "groups": [{"row": 1, "thickness_mm": 600, "thickness_from": "S1"}], "reason": "один"}},
    }
    data.update(kw)
    return json.dumps(data, ensure_ascii=False)


def test_answer_parsed():
    parsed = parse_answer(answer(), request_of_two(), KINDS)
    assert parsed.sections == {"S1": "Стена в грунте", "S2": "не ясно"}
    assert parsed.groups == {"Стена в грунте": (AnswerGroup(1, 600, "S1"),)}
    assert parsed.reasons == {"Стена в грунте": "один"}


@pytest.mark.parametrize("fence", ["```json\n{}\n```", "```\n{}\n```", "  ```JSON\n{}\n```  "])
def test_fenced_answer_accepted(fence):
    content = fence.replace("{}", answer())
    assert parse_answer(content, request_of_two(), KINDS).sections["S1"] == "Стена в грунте"


def test_other_section_value_and_null_thickness():
    content = answer(
        sections={"S1": "прочее", "S2": "Буросекущиеся сваи"},
        kinds={"Буросекущиеся сваи": {
            "groups": [{"row": 2, "thickness_mm": None, "thickness_from": None}], "reason": ""}},
    )
    parsed = parse_answer(content, request_of_two(), KINDS)
    assert parsed.groups["Буросекущиеся сваи"] == (AnswerGroup(2, None, None),)


def groups_of(group):
    return {"Стена в грунте": {"groups": [group], "reason": ""}}


@pytest.mark.parametrize(
    "content",
    [
        "это не ответ",
        "[1]",
        "```json\nне то\n```",
        json.dumps({"sections": {"S1": "прочее", "S2": "прочее"}}),
        json.dumps({"kinds": {}}),
        answer(sections={"S1": "Форшахта", "S2": "прочее"}),
        answer(sections={"S1": "прочее"}),
        answer(sections={"S1": "прочее", "S2": ["прочее"]}),
        answer(kinds={"Форшахта": {"groups": [], "reason": ""}}),
        answer(kinds={"Стена в грунте": {"reason": ""}}),
        answer(kinds={"Стена в грунте": {"groups": [], "reason": 5}}),
        answer(kinds=groups_of({"row": 1.5})),
        answer(kinds=groups_of({"row": "1"})),
        answer(kinds=groups_of({"row": True})),
        answer(kinds=groups_of({"thickness_mm": 600})),
        answer(kinds=groups_of({"row": 1, "thickness_mm": "600"})),
        answer(kinds=groups_of({"row": 1, "thickness_from": {}})),
        answer(kinds=groups_of(1)),
    ],
)
def test_bad_answers_rejected(content):
    with pytest.raises(AnswerShapeError):
        parse_answer(content, request_of_two(), KINDS)


def test_out_of_request_row_number_is_left_to_assembly():
    parsed = parse_answer(answer(kinds=groups_of({"row": 99})), request_of_two(), KINDS)
    assert parsed.groups["Стена в грунте"] == (AnswerGroup(99, None, None),)


def test_kind_with_sections_must_be_in_kinds():
    content = answer(sections={"S1": "Стена в грунте", "S2": "Буросекущиеся сваи"})
    with pytest.raises(AnswerShapeError):
        parse_answer(content, request_of_two(), KINDS)


def test_kind_without_sections_may_be_absent():
    content = answer(sections={"S1": "прочее", "S2": "не ясно"}, kinds={})
    assert parse_answer(content, request_of_two(), KINDS).groups == {}


@pytest.mark.parametrize(("sent", "kept"), [(21, "21"), (21.0, "21.0"), (1.5, "1.5")])
def test_numeric_thickness_source_is_kept_as_text(sent, kept):
    content = answer(kinds=groups_of({"row": 1, "thickness_from": sent}))
    parsed = parse_answer(content, request_of_two(), KINDS)
    assert parsed.groups["Стена в грунте"][0].thickness_from == kept


@pytest.mark.parametrize(
    "template",
    [
        "Раздел S1 {спорный} — земляные работы, строка 4.\n\n```json\n%s\n```",
        "Пояснение без ограждения.\n\n%s",
        "Черновик:\n```json\n{}\n```\nИтог:\n```json\n%s\n```\nГотово.",
    ],
    ids=["before_fence", "no_fence", "last_fence_wins"],
)
def test_answer_after_an_explanation_is_accepted(template):
    # живая модель в половине ответов сначала рассуждает
    request = request_of_two()
    assert parse_answer(template % answer(), request, KINDS) == parse_answer(answer(), request, KINDS)
