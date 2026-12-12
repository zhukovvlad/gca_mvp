"""Миграция 0040 («закрепление миграцией на частях делений», спека
`2026-12-12-migration-pins-on-parts-design.md` §2, §4.1): отбор частей чистой функцией, сцены на
scratch-базе, параллельный писатель, пустая база, откат. Данные вымышлены.

Сцены сеются сырым SQL в схеме 0039 на отдельной scratch-базе (`@pytest.mark.migration_roundtrip`),
затем `upgrade` до 0040. Ожидания собраны здесь вручную, не кодом миграции.
"""
from __future__ import annotations

import hashlib
import json
import logging
from datetime import UTC, datetime
from pathlib import Path

import pytest
import sqlalchemy as sa

from tests.integration.test_reask_migration import (
    LIST_ROWS,
    _insert_bucket,
    _insert_context,
    _insert_event,
    _insert_family,
    _insert_user,
)
from tests.integration.test_simplify_schema import _load
from tests.integration.test_work_variants_schema import _scratch_alembic, _uid

pytestmark = pytest.mark.integration

BACKEND = Path(__file__).resolve().parents[2]
MIGRATION_GLOB = "*0040-migration_pins_on_parts.py"


def _migration():
    return _load(MIGRATION_GLOB, "_migration_0040_pins_on_parts_test")


# ---------------------------------------------------------------------------
#  Чистая функция отбора: без базы
# ---------------------------------------------------------------------------

T0 = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
T1 = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
DAY = "2026-12-01"


def _ctx(context_id, *, family=10, source="suggestion", at=T0, reason=None, archived=False):
    m = _migration()
    return m.Context(
        id=context_id, work_family_id=family, family_source=source, family_at=at,
        family_pin_reason=reason, archived=archived,
    )


def _asg(event_id, *, to=10, source="suggestion", sid=500, day=DAY):
    return _migration().Assignment(
        event_id=event_id, day=day, to_family_id=to, source=source, suggestion_id=sid
    )


def _rows(*, part=None, root=None, root_events=None, part_events=(), decisions=None):
    """Корень 1 и его часть 2 (одна запись деления). По умолчанию — сцена «Принять»."""
    m = _migration()
    root_events = (_asg(100),) if root_events is None else root_events
    assignments = {}
    if root_events:
        assignments[1] = tuple(root_events)
    if part_events:
        assignments[2] = tuple(part_events)
    return m.Rows(
        splits=((1, (2,)),),
        contexts={
            1: _ctx(1, **(root or {})),
            2: _ctx(2, **{"reason": "migration", **(part or {})}),
        },
        assignments=assignments,
        decisions={500: "accepted"} if decisions is None else decisions,
    )


def _manual(**extra):
    """Корень, назначенный вручную, и его часть."""
    return dict(
        root={"source": "manual"}, part={"source": "manual"},
        root_events=(_asg(100, source="manual", sid=None),), **extra,
    )


LISTED = {(100, 1, DAY, 10)}

UNPIN_CASES = [
    pytest.param({}, set(), id="accepted"),
    pytest.param({"decisions": {500: "accepted_pending"}}, set(), id="accepted_pending"),
    pytest.param(
        dict(
            root={"source": "auto_suggestion"}, part={"source": "auto_suggestion"},
            root_events=(_asg(100, source="auto_suggestion", sid=None),),
        ),
        set(), id="auto_suggestion",
    ),
    pytest.param(_manual(), LISTED, id="manual_in_list"),
]

# (случай, код отказа): в каждом ложно ровно одно условие.
REFUSE_CASES = [
    # шесть кодов отказа
    pytest.param({"part": {"reason": "button"}}, set(), "not_migration", id="code-not_migration"),
    pytest.param({"part_events": (_asg(200),)}, set(), "own_event", id="code-own_event"),
    pytest.param({"part": {"family": 11}}, set(), "family", id="code-family"),
    pytest.param({"part": {"at": T1}}, set(), "family_at", id="code-family_at"),
    pytest.param({"decisions": {500: "family_created"}}, set(), "source_pinned", id="code-source_pinned"),
    pytest.param({"part": {"archived": True}}, set(), "archived", id="code-archived"),
    # пустой family_at у части (схемой не посеять)
    pytest.param({"part": {"at": None}}, set(), "family_at", id="part-family_at-empty"),
    # условие 5, suggestion
    pytest.param({"decisions": {500: "family_created"}}, set(), "source_pinned", id="c5-suggestion-family_created"),
    pytest.param({"decisions": {500: "rejected"}}, set(), "source_pinned", id="c5-suggestion-rejected"),
    pytest.param({"decisions": {500: "other_family"}}, set(), "source_pinned", id="c5-suggestion-other_family"),
    pytest.param({"decisions": {500: None}}, set(), "source_pinned", id="c5-suggestion-no-decision"),
    pytest.param({"root_events": (_asg(100, sid=None),)}, set(), "source_pinned", id="c5-suggestion-no-id"),
    pytest.param({"decisions": {}}, set(), "source_pinned", id="c5-suggestion-unknown-id"),
    # условие 5, manual
    pytest.param(_manual(), set(), "source_pinned", id="c5-manual-outside-list"),
    pytest.param(_manual(), {(101, 1, DAY, 10)}, "source_pinned", id="c5-manual-other-event_id"),
    pytest.param(_manual(), {(100, 9, DAY, 10)}, "source_pinned", id="c5-manual-other-context_id"),
    pytest.param(_manual(), {(100, 1, "2026-12-02", 10)}, "source_pinned", id="c5-manual-other-date"),
    pytest.param(_manual(), {(100, 1, DAY, 11)}, "source_pinned", id="c5-manual-other-family"),
    # условие 5, текущее назначение
    pytest.param({"root_events": ()}, set(), "source_pinned", id="c5-source-has-no-events"),
    pytest.param({"root_events": (_asg(100, to=11),)}, set(), "source_pinned", id="c5-last-event-other-family"),
    pytest.param(
        {"root_events": (_asg(100, source="auto_suggestion"),)}, set(), "source_pinned",
        id="c5-last-event-other-source",
    ),
]


@pytest.mark.parametrize(("kwargs", "scripts"), UNPIN_CASES)
def test_select_parts_unpins_each_branch_of_condition_five(kwargs, scripts):
    selection = _migration().select_parts(_rows(**kwargs), scripts)
    assert selection.unpin == (2,)
    assert dict(selection.refused) == {}


@pytest.mark.parametrize(("kwargs", "scripts", "code"), REFUSE_CASES)
def test_select_parts_refuses_with_the_first_false_condition(kwargs, scripts, code):
    selection = _migration().select_parts(_rows(**kwargs), scripts)
    assert selection.unpin == ()
    assert dict(selection.refused) == {2: code}


def test_the_last_event_decides_not_the_first():
    old, new = _asg(90, to=11, source="manual", sid=None), _asg(100)
    selection = _migration().select_parts(_rows(root_events=(old, new)), set())
    assert selection.unpin == (2,)


@pytest.mark.parametrize(
    "root_is_manual",
    [pytest.param(False, id="nested-accepted"), pytest.param(True, id="nested-manual")],
)
def test_select_parts_walks_above_the_parent_for_nested_splits(root_is_manual):
    """R -> P -> Q: у P и Q своих событий нет, источник Q — R, а не P."""
    m = _migration()
    source = "manual" if root_is_manual else "suggestion"
    event = _asg(100, source="manual", sid=None) if root_is_manual else _asg(100)
    rows = m.Rows(
        splits=((1, (2,)), (2, (3,))),
        contexts={
            1: _ctx(1, source=source),
            2: _ctx(2, source=source, reason="migration"),
            3: _ctx(3, source=source, reason="migration"),
        },
        assignments={1: (event,)},
        decisions={500: "accepted"},
    )
    selection = m.select_parts(rows, set())
    if root_is_manual:
        assert selection.unpin == ()
        assert dict(selection.refused) == {2: "source_pinned", 3: "source_pinned"}
    else:
        assert selection.unpin == (2, 3)
        assert dict(selection.refused) == {}


@pytest.mark.parametrize(
    "records",
    [
        pytest.param(((1, (2,)), (2, (1,))), id="cycle-of-two"),
        pytest.param(((1, (2,)), (2, (3,)), (3, (1,))), id="cycle-of-three"),
    ],
)
def test_a_cycle_in_parents_does_not_loop_and_gives_an_answer(records):
    m = _migration()
    ids = sorted({r[0] for r in records} | {p for r in records for p in r[1]})
    rows = m.Rows(
        splits=records,
        contexts={i: _ctx(i, reason="migration") for i in ids},
        assignments={},
        decisions={},
    )
    selection = m.select_parts(rows, set())
    # события назначения нигде нет: источник по кругу не находится, условие 5 ложно
    assert selection.unpin == ()
    assert dict(selection.refused) == {i: "source_pinned" for i in ids}


def test_the_script_list_is_read_like_in_0036():
    listed = _migration()._script_assignments()
    assert len(listed) == 314
    for row in LIST_ROWS.values():
        assert row in listed


def test_the_migration_does_not_import_application_code():
    path = next((BACKEND / "alembic" / "versions").glob(MIGRATION_GLOB))
    source = path.read_text(encoding="utf-8")
    for module in ("import models", "from models", "from services", "from crud", "import services"):
        assert module not in source
    assert _migration().LOCK_TABLES == (
        "catalog_contexts", "catalog_auto_actions", "semantic_events", "family_suggestions",
    )


# ---------------------------------------------------------------------------
#  Сцены на базе
# ---------------------------------------------------------------------------

#: Отпечаток пустого снимка `[]` (схема 0038: снимки кандидатов лежат в отдельной таблице).
EMPTY_SNAPSHOT_HASH = hashlib.sha256(b"[]").hexdigest()


def _insert_suggestion(conn, context_id, family_id, decision, user_id, *, published=True) -> int:
    """Подсказка в схеме 0039 (`_insert_suggestion` из `test_reask_migration` — для схемы 0035).

    `published=False` — прежняя подсказка, с которой штатная публикация новой сняла флаг
    (`stale_fingerprint`): уникальный индекс держит одну опубликованную на контекст.
    """
    conn.execute(
        sa.text(
            "INSERT INTO family_candidate_snapshots (candidates_hash, snapshot) "
            "VALUES (:h, CAST('[]' AS jsonb)) ON CONFLICT DO NOTHING"
        ),
        {"h": EMPTY_SNAPSHOT_HASH},
    )
    job_id = conn.execute(
        sa.text(
            "INSERT INTO semantic_jobs (kind, context_id, request_hash, status, prompt_version, "
            " model_requested, place_dictionary_version, candidates_hash, prefix_hash, "
            " input_hash, response_schema_version, serialization_version) "
            "VALUES ('family_suggestion', :c, :h, 'done', '1', 'm', 1, 'c', 'p', 'i', '1', '1') RETURNING id"
        ),
        {"c": context_id, "h": f"job-{context_id}-{_uid()}"},
    ).scalar_one()
    attempt_id = conn.execute(
        sa.text(
            "INSERT INTO semantic_job_attempts "
            "(job_id, claim_token, retry_generation, started_at, reserve_usd, prefix_hash, "
            " privacy_dictionary_hash) "
            "VALUES (:j, gen_random_uuid(), 0, now(), 0.1, 'p', 'd') RETURNING id"
        ),
        {"j": job_id},
    ).scalar_one()
    return conn.execute(
        sa.text(
            "INSERT INTO family_suggestions "
            "(context_id, job_id, attempt_id, request_hash, candidates_hash, "
            " family_id, confidence, reason, is_published, unpublished_reason, decision, "
            " decided_by, decided_at) "
            "VALUES (:c, :j, :a, 'h', :ch, :f, 0.9, 'r', :p, :ur, :d, :u, now()) RETURNING id"
        ),
        {"c": context_id, "j": job_id, "a": attempt_id, "f": family_id, "d": decision,
         "ch": EMPTY_SNAPSHOT_HASH, "u": user_id if decision else None, "p": published,
         "ur": None if published else "stale_fingerprint"},
    ).scalar_one()

SEED_DAY = "2026-12-01"
SEED_AT = "2026-12-01 10:00:00+00"
LATER_AT = "2026-12-05 10:00:00+00"
PIN_COLUMNS = ("family_pinned_at", "family_pinned_by", "family_pin_reason", "family_pin_action_id")


def _env(conn) -> dict:
    return {
        "user": _insert_user(conn),
        "bucket": _insert_bucket(conn),
        "family": _insert_family(conn),
        "other": _insert_family(conn),
        "listed": _insert_family(conn, 380),
    }


def _context(conn, env, *, family, source, at=SEED_AT, pin=None, archived=False, context_id=None) -> int:
    context = _insert_context(
        conn, env["bucket"], family_id=family, source=source, by=env["user"], context_id=context_id
    )
    conn.execute(
        sa.text(
            "UPDATE catalog_contexts SET family_at = CAST(:at AS timestamptz), "
            "archived_at = CASE WHEN :archived THEN now() END WHERE id = :id"
        ),
        {"at": at, "archived": archived, "id": context},
    )
    if pin == "migration":
        conn.execute(
            sa.text(
                "UPDATE catalog_contexts SET family_pinned_at = now(), family_pin_reason = 'migration' "
                "WHERE id = :id"
            ),
            {"id": context},
        )
    elif pin == "button":
        conn.execute(
            sa.text(
                "UPDATE catalog_contexts SET family_pinned_at = now(), family_pinned_by = :u, "
                "family_pin_reason = 'button' WHERE id = :id"
            ),
            {"id": context, "u": env["user"]},
        )
    return context


def _split(conn, env, root, parts, *, undone=False, family=None) -> int:
    payload = {"groups": [{"context_id": root}] + [{"context_id": p} for p in parts]}
    return conn.execute(
        sa.text(
            "INSERT INTO catalog_auto_actions (kind, family_id, context_id, payload, undone_at, undone_by) "
            "VALUES ('split', :f, :c, CAST(:p AS jsonb), CASE WHEN :u THEN now() END, "
            "CASE WHEN :u THEN CAST(:by AS integer) END) RETURNING id"
        ),
        {"f": family or env["family"], "c": root, "p": json.dumps(payload), "u": undone,
         "by": env["user"]},
    ).scalar_one()


def _pair(conn, env, *, root_source="suggestion", decision="accepted", family=None, part_family=None,
          part_source=None, part_pin="migration", part_archived=False, part_own_event=False,
          undone=False, root_id=None, root_event_id=None, root_day=SEED_DAY, root_events="current",
          part_at=SEED_AT) -> dict:
    """Корень и часть действующей записи `split`: по умолчанию — сцена «Принять»."""
    family = family or env["family"]
    root = _context(conn, env, family=family, source=root_source, context_id=root_id)
    to_family = env["other"] if root_events == "other_family" else family
    if root_source == "suggestion":
        sid = _insert_suggestion(conn, root, family, decision, env["user"])
        _insert_event(conn, root, to_family=to_family, source="suggestion", suggestion_id=sid,
                      actor_id=env["user"], day=root_day, event_id=root_event_id)
    elif root_source == "auto_suggestion":
        _insert_event(conn, root, to_family=to_family, source="auto_suggestion", day=root_day,
                      event_id=root_event_id)
    else:
        _insert_event(conn, root, to_family=to_family, source="manual", actor_id=env["user"],
                      day=root_day, event_id=root_event_id)
    part_source = part_source or root_source
    part = _context(
        conn, env, family=part_family or family, source=part_source, at=part_at, pin=part_pin,
        archived=part_archived,
    )
    if part_own_event:
        _insert_event(conn, part, to_family=family, source=part_source, actor_id=env["user"])
    record = _split(conn, env, root, [part], undone=undone, family=family)
    return {"root": root, "part": part, "record": record, "family": family}


def _seed_scenes(conn) -> tuple[dict, dict]:
    """Возвращает (env, scenes). `scenes[name] = (id-части, ..., ) -> ожидание`: словарь
    `parts` — имя -> (id части, снимается ли)."""
    env = _env(conn)
    scenes: dict[str, dict] = {}
    parts: dict[str, tuple[int, bool]] = {}

    def add(name, scene, unpinned):
        scenes[name] = scene
        parts[name] = (scene["part"], unpinned)

    # 1-2. снимается
    add("accept", _pair(conn, env), True)
    add("accepted_pending", _pair(conn, env, decision="accepted_pending"), True)
    add("auto", _pair(conn, env, root_source="auto_suggestion"), True)
    event_id, context_id, day, family_id = LIST_ROWS["a"]
    add(
        "scripted",
        _pair(conn, env, root_source="manual", family=env["listed"], root_id=context_id,
              root_event_id=event_id, root_day=day),
        True,
    )
    assert family_id == env["listed"]
    # 3. своё событие
    add("own_event", _pair(conn, env, part_own_event=True), False)
    # 4. другая семья; другое происхождение
    add("other_family", _pair(conn, env, part_family=env["other"]), False)
    add("other_source", _pair(conn, env, part_source="auto_suggestion"), False)
    # 5. ручной корень не из перечня
    add("manual_root", _pair(conn, env, root_source="manual"), False)
    # 6. переназначенный корень: семья A создана из подсказки (`family_created`), деление
    # (часть унаследовала `suggestion` и `family_at` того назначения), смена на B, возврат A
    # через «Принять» — новое событие и новый `family_at` у корня. Прежняя подсказка
    # снята с публикации штатно, когда опубликовали новую.
    root = _context(conn, env, family=env["family"], source="suggestion", at=LATER_AT)
    old_sid = _insert_suggestion(conn, root, env["family"], "family_created", env["user"],
                                 published=False)
    _insert_event(conn, root, to_family=env["family"], source="suggestion",
                  suggestion_id=old_sid, actor_id=env["user"], day=SEED_DAY)
    _insert_event(conn, root, to_family=env["other"], source="manual", actor_id=env["user"],
                  day="2026-12-03")
    sid = _insert_suggestion(conn, root, env["family"], "accepted", env["user"])
    _insert_event(conn, root, to_family=env["family"], source="suggestion", suggestion_id=sid,
                  actor_id=env["user"], day="2026-12-05")
    part = _context(conn, env, family=env["family"], source="suggestion", pin="migration")
    add("reassigned", {"root": root, "part": part, "record": _split(conn, env, root, [part])}, False)
    # 7-9. архив, закрепление button, отменённая запись
    add("archived", _pair(conn, env, part_archived=True), False)
    add("button", _pair(conn, env, part_pin="button"), False)
    add("undone", _pair(conn, env, undone=True), False)
    # 11. последнее событие корня ведёт на другую семью
    add("no_current", _pair(conn, env, root_events="other_family"), False)
    # 10. вложенное деление: R -> P -> Q
    for name, source, unpinned in (("nested_accept", "suggestion", True), ("nested_manual", "manual", False)):
        pair = _pair(conn, env, root_source=source)
        q = _context(conn, env, family=env["family"], source=source, pin="migration")
        _split(conn, env, pair["part"], [q])
        scenes[name] = {**pair, "grandchild": q}
        parts[name + "/P"] = (pair["part"], unpinned)
        parts[name + "/Q"] = (q, unpinned)
    return env, {"scenes": scenes, "parts": parts}


def _query(conn, sql, **params):
    return [dict(r._mapping) for r in conn.execute(sa.text(sql), params)]


def _snapshot(conn) -> dict:
    return {
        "contexts": {r["id"]: r for r in _query(conn, "SELECT * FROM catalog_contexts ORDER BY id")},
        "events": _query(conn, "SELECT * FROM semantic_events ORDER BY id"),
        "actions": _query(conn, "SELECT * FROM catalog_auto_actions ORDER BY id"),
        "suggestions": _query(conn, "SELECT * FROM family_suggestions ORDER BY id"),
    }


class _Records(logging.Filter):
    """Фильтр логгера, а не handler: `fileConfig` из `alembic/env.py` на каждом прогоне миграций
    сбрасывает handlers дочерних логгеров, а фильтры оставляет."""

    def __init__(self):
        super().__init__()
        self.messages: list[str] = []

    def filter(self, record):
        self.messages.append(record.getMessage())
        return True


def _version(conn) -> str:
    return conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()


@pytest.mark.migration_roundtrip
def test_scenes_unpin_exactly_the_inherited_pins_and_write_events():
    with _scratch_alembic("pins on parts scenes") as (command, cfg, scratch_url):
        command.upgrade(cfg, "0039")
        engine = sa.create_engine(scratch_url)
        try:
            with engine.begin() as conn:
                env, seeded = _seed_scenes(conn)
            parts = seeded["parts"]
            scenes = seeded["scenes"]
            with engine.connect() as conn:
                before = _snapshot(conn)

            handler = _Records()
            logger = logging.getLogger("alembic.runtime.migration")
            logger.addFilter(handler)
            try:
                command.upgrade(cfg, "0040")
            finally:
                logger.removeFilter(handler)

            with engine.connect() as conn:
                after = _snapshot(conn)
                assert _version(conn) == "0040"

            unpinned = {pid for pid, flag in parts.values() if flag}
            kept = {pid for pid, flag in parts.values() if not flag}
            assert (len(unpinned), len(kept)) == (6, 11)

            pinned_events = [e for e in after["events"] if e["event_type"] == "context_family_pinned"]
            assert sorted(e["context_id"] for e in pinned_events) == sorted(unpinned)

            for context_id, row in before["contexts"].items():
                new = after["contexts"][context_id]
                if context_id in unpinned:
                    assert all(new[c] is None for c in PIN_COLUMNS), context_id
                    assert {k: v for k, v in new.items() if k not in PIN_COLUMNS} == {
                        k: v for k, v in row.items() if k not in PIN_COLUMNS
                    }, context_id
                else:
                    assert new == row, context_id
            assert set(after["contexts"]) == set(before["contexts"])

            for event in pinned_events:
                family_id = before["contexts"][event["context_id"]]["work_family_id"]
                assert event["actor_id"] is None
                assert event["family_id"] is None
                assert event["payload"] == {
                    "pinned": False, "reason": "migration", "family_id": family_id, "action_id": None,
                }
            # остальное в журнале, журнале ИИ и подсказках не тронуто
            assert [e for e in after["events"] if e["event_type"] != "context_family_pinned"] == before["events"]
            assert after["actions"] == before["actions"]
            assert after["suggestions"] == before["suggestions"]
            # корни и закрепления на остальных частях на месте
            for name, scene in scenes.items():
                assert after["contexts"][scene["root"]] == before["contexts"][scene["root"]], name
            for name in ("own_event", "other_family", "other_source", "manual_root", "reassigned",
                         "archived", "undone", "no_current"):
                assert after["contexts"][parts[name][0]]["family_pin_reason"] == "migration", name
            assert after["contexts"][parts["button"][0]]["family_pin_reason"] == "button"
            assert after["contexts"][parts["button"][0]]["family_pinned_by"] == env["user"]

            # сцена «Принять» подробно: ровно одно событие, без автора
            accept_part = parts["accept"][0]
            mine = [e for e in pinned_events if e["context_id"] == accept_part]
            assert len(mine) == 1
            assert mine[0]["payload"] == {
                "pinned": False, "reason": "migration", "family_id": env["family"], "action_id": None,
            }
            assert set(mine[0]["payload"]) == {"pinned", "reason", "family_id", "action_id"}

            # строка WARNING: частей с закреплением (без button, без отменённой записи),
            # снято, отказы по кодам 2-6
            warning = [m for m in handler.messages if "закрепление migration на частях делений" in m]
            assert warning == [
                "закрепление migration на частях делений: частей с закреплением 15; снято 6; "
                "отказы: own_event 1, family 2, family_at 1, source_pinned 4, archived 1"
            ]

            # downgrade схемы не трогает и закрепления не возвращает
            command.downgrade(cfg, "0039")
            with engine.connect() as conn:
                assert _version(conn) == "0039"
                row = _query(
                    conn, "SELECT family_pin_reason, family_pinned_at FROM catalog_contexts WHERE id = :i",
                    i=accept_part,
                )[0]
                assert row == {"family_pin_reason": None, "family_pinned_at": None}
                assert _snapshot(conn)["events"] == after["events"]
            # повторный upgrade ничего нового не находит: события не множатся
            command.upgrade(cfg, "0040")
            with engine.connect() as conn:
                assert _snapshot(conn)["events"] == after["events"]
        finally:
            engine.dispose()


@pytest.mark.migration_roundtrip
def test_a_concurrent_writer_makes_the_migration_fail_without_a_trace():
    import psycopg

    with _scratch_alembic("pins on parts writer") as (command, cfg, scratch_url):
        command.upgrade(cfg, "0039")
        engine = sa.create_engine(scratch_url)
        holder = None
        try:
            with engine.begin() as conn:
                env = _env(conn)
                scene = _pair(conn, env)
            holder = engine.connect()
            # писатель держит строку КОРНЯ: миграция её читает, но не меняет
            holder.execute(
                sa.text("SELECT id FROM catalog_contexts WHERE id = :i FOR UPDATE"), {"i": scene["root"]}
            )

            with pytest.raises(sa.exc.OperationalError) as failure:
                command.upgrade(cfg, "0040")
            assert isinstance(failure.value.orig, psycopg.errors.LockNotAvailable)

            with engine.connect() as conn:
                assert _version(conn) == "0039"
                part = _query(
                    conn, "SELECT family_pin_reason, family_pinned_at FROM catalog_contexts WHERE id = :i",
                    i=scene["part"],
                )[0]
                assert part["family_pin_reason"] == "migration"
                assert part["family_pinned_at"] is not None
                assert conn.execute(
                    sa.text("SELECT count(*) FROM semantic_events WHERE event_type = 'context_family_pinned'")
                ).scalar_one() == 0

            holder.rollback()
            holder.close()
            holder = None
            command.upgrade(cfg, "0040")
            with engine.connect() as conn:
                assert _version(conn) == "0040"
                part = _query(
                    conn, "SELECT family_pin_reason, family_pinned_at FROM catalog_contexts WHERE id = :i",
                    i=scene["part"],
                )[0]
                assert part == {"family_pin_reason": None, "family_pinned_at": None}
                assert conn.execute(
                    sa.text(
                        "SELECT count(*) FROM semantic_events WHERE event_type = 'context_family_pinned' "
                        "AND context_id = :i"
                    ),
                    {"i": scene["part"]},
                ).scalar_one() == 1
        finally:
            if holder is not None:
                holder.rollback()
                holder.close()
            engine.dispose()


@pytest.mark.migration_roundtrip
def test_empty_database_passes_up_and_down():
    with _scratch_alembic("pins on parts empty") as (command, cfg, scratch_url):
        command.upgrade(cfg, "0040")
        engine = sa.create_engine(scratch_url)
        try:
            with engine.connect() as conn:
                assert _version(conn) == "0040"
                assert conn.execute(
                    sa.text("SELECT count(*) FROM semantic_events WHERE event_type = 'context_family_pinned'")
                ).scalar_one() == 0
            command.downgrade(cfg, "0039")
            with engine.connect() as conn:
                assert _version(conn) == "0039"
            command.upgrade(cfg, "0040")
            with engine.connect() as conn:
                assert _version(conn) == "0040"
        finally:
            engine.dispose()
