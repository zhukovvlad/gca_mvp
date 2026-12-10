"""Миграция 0036 («Пересмотр семей», часть 1): пустой проход, откат, закрепление исторических
назначений по спеке §9, перечень скриптовых назначений. Данные вымышлены.

Сцены сеются сырым SQL в схеме 0035 на отдельной scratch-базе (`@pytest.mark.migration_roundtrip`),
затем `upgrade` до `head`. Ожидания собраны здесь вручную, не кодом миграции.
"""
from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import Session

from tests.integration.test_work_variants_schema import _scratch_alembic, _uid

pytestmark = pytest.mark.integration

#: Отпечаток пустого снимка `[]`: миграция 0038 сверяет отпечатки подсказок со снимками.
EMPTY_SNAPSHOT_HASH = hashlib.sha256(b"[]").hexdigest()

REPO = Path(__file__).resolve().parents[3]
BACKEND = REPO / "backend"
DATA_FILE = BACKEND / "alembic" / "data" / "0036_script_assignments.csv"
DESIGN_FILE = (
    REPO / "docs" / "superpowers" / "design" / "2026-12-04-reask-only-touched"
    / "script-assignments.csv"
)

# Строки настоящего перечня (в файле они есть — проверяет `test_the_scene_rows_are_in_the_list`).
LIST_ROWS = {
    "a": (32433, 1027, "2026-11-29", 380),
    "b": (32436, 1028, "2026-11-29", 380),
    "c": (32439, 1029, "2026-11-29", 380),
    "d": (32442, 1053, "2026-11-29", 380),
    "e": (32445, 1054, "2026-11-29", 380),
}


def test_the_list_is_byte_equal_to_the_design_file():
    assert DATA_FILE.read_bytes() == DESIGN_FILE.read_bytes()
    rows = list(csv.DictReader(DATA_FILE.read_text(encoding="utf-8").splitlines()))
    assert len(rows) == 314
    assert list(rows[0]) == ["event_id", "context_id", "date", "family_id", "current_now"]


def test_the_scene_rows_are_in_the_list():
    listed = {
        (int(r["event_id"]), int(r["context_id"]), r["date"], int(r["family_id"]))
        for r in csv.DictReader(DATA_FILE.read_text(encoding="utf-8").splitlines())
    }
    for row in LIST_ROWS.values():
        assert row in listed


def test_the_migration_does_not_import_application_code():
    path = next((BACKEND / "alembic" / "versions").glob("*0036-family_pins.py"))
    source = path.read_text(encoding="utf-8")
    for module in ("import models", "from models", "from services", "from crud", "import services"):
        assert module not in source


# ---------------------------------------------------------------------------
#  Сцены
# ---------------------------------------------------------------------------

def _insert_user(conn) -> int:
    return conn.execute(
        sa.text(
            "INSERT INTO users (email, password_hash, role, is_active) "
            "VALUES (:e, 'x', 'member', true) RETURNING id"
        ),
        {"e": f"scene-{_uid()}@example.com"},
    ).scalar_one()


def _insert_family(conn, family_id: int | None = None) -> int:
    columns, values = "title, status, seed_key", "'Семья (сцена)', 'draft', :k"
    params = {"k": f"scene-{_uid()}"}
    if family_id is not None:
        columns, values, params["i"] = "id, " + columns, ":i, " + values, family_id
    return conn.execute(
        sa.text(f"INSERT INTO work_families ({columns}) VALUES ({values}) RETURNING id"), params
    ).scalar_one()


def _insert_bucket(conn) -> int:
    position_id = conn.execute(
        sa.text(
            "INSERT INTO catalog_positions (standard_job_title, normalized_job_title, kind, status) "
            "VALUES ('Работа (сцена)', 'работа (сцена)', 'POSITION', 'na') RETURNING id"
        )
    ).scalar_one()
    return conn.execute(
        sa.text("INSERT INTO context_buckets (catalog_position_id) VALUES (:cp) RETURNING id"),
        {"cp": position_id},
    ).scalar_one()


def _insert_context(conn, bucket_id, *, family_id=None, source=None, by=None, context_id=None,
                    pending=None) -> int:
    columns = [
        "bucket_id", "semantic_kind", "semantic_kind_source", "semantic_kind_at", "name_role",
        "name_role_source", "name_role_at", "place_dictionary_version", "semantic_state",
    ]
    values = [":b", "'WORK'", "'rule'", "now()", "'WORK'", "'rule'", "now()", "1", "'SUGGESTED'"]
    params = {"b": bucket_id}
    if context_id is not None:
        columns.insert(0, "id")
        values.insert(0, ":id")
        params["id"] = context_id
    if family_id is not None:
        columns += ["work_family_id", "family_source", "family_at", "family_by"]
        values += [":f", ":s", "now()", ":by"]
        params.update(f=family_id, s=source, by=by if source == "manual" else None)
    if pending:
        columns += ["pending_family_id", "pending_family_source", "pending_by", "pending_at"]
        values += [":pf", "'manual'", ":pby", "now()"]
        params.update(pf=pending[0], pby=pending[1])
    return conn.execute(
        sa.text(
            f"INSERT INTO catalog_contexts ({', '.join(columns)}) "
            f"VALUES ({', '.join(values)}) RETURNING id"
        ),
        params,
    ).scalar_one()


def _insert_event(conn, context_id, *, to_family, source, day="2026-11-30", event_id=None,
                  suggestion_id=None, actor_id=None) -> int:
    payload = {"from_family_id": None, "to_family_id": to_family, "source": source}
    if suggestion_id is not None:
        payload["suggestion_id"] = suggestion_id
    columns, values = "context_id, event_type, payload, actor_id, created_at", (
        ":c, 'context_family_assigned', CAST(:p AS jsonb), :a, CAST(:t AS timestamptz)"
    )
    params = {"c": context_id, "p": json.dumps(payload), "a": actor_id,
              "t": f"{day} 12:00:00+00"}
    if event_id is not None:
        columns, values, params["i"] = "id, " + columns, ":i, " + values, event_id
    return conn.execute(
        sa.text(f"INSERT INTO semantic_events ({columns}) VALUES ({values}) RETURNING id"), params
    ).scalar_one()


def _insert_suggestion(conn, context_id, family_id, decision, user_id) -> int:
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
            "(context_id, job_id, attempt_id, request_hash, candidates_hash, candidates_snapshot, "
            " family_id, confidence, reason, is_published, decision, decided_by, decided_at) "
            "VALUES (:c, :j, :a, 'h', :ch, CAST('[]' AS jsonb), :f, 0.9, 'r', true, :d, :u, now()) "
            "RETURNING id"
        ),
        {"c": context_id, "j": job_id, "a": attempt_id, "f": family_id, "d": decision,
         "ch": EMPTY_SNAPSHOT_HASH,
         "u": user_id if decision else None},
    ).scalar_one()


def _seed_scene(conn) -> dict[str, int]:
    """Один контекст на строку брифа. Возвращает {имя сцены: id контекста}."""
    user = _insert_user(conn)
    bucket = _insert_bucket(conn)
    family = _insert_family(conn)
    other_family = _insert_family(conn)
    listed_family = _insert_family(conn, 380)
    scene: dict[str, int] = {"user": user}

    # manual, текущее событие вне перечня
    ctx = _insert_context(conn, bucket, family_id=family, source="manual", by=user)
    _insert_event(conn, ctx, to_family=family, source="manual", actor_id=user)
    scene["manual"] = ctx

    # suggestion: family_created / accepted / accepted_pending
    for name, decision in (("sug_created", "family_created"), ("sug_accepted", "accepted"),
                           ("sug_accepted_pending", "accepted_pending")):
        ctx = _insert_context(conn, bucket, family_id=family, source="suggestion")
        sid = _insert_suggestion(conn, ctx, family, decision, user)
        _insert_event(conn, ctx, to_family=family, source="suggestion", suggestion_id=sid,
                      actor_id=user)
        scene[name] = ctx

    # auto_suggestion
    ctx = _insert_context(conn, bucket, family_id=family, source="auto_suggestion")
    _insert_event(conn, ctx, to_family=family, source="auto_suggestion", suggestion_id=1)
    scene["auto"] = ctx

    # suggestion без связи с решением: событие не текущее (to_family_id <> work_family_id)
    ctx = _insert_context(conn, bucket, family_id=family, source="suggestion")
    sid = _insert_suggestion(conn, ctx, family, "accepted", user)
    _insert_event(conn, ctx, to_family=other_family, source="suggestion", suggestion_id=sid,
                  actor_id=user)
    scene["sug_unlinked"] = ctx

    # manual, совпавший со строкой перечня по всем четырём полям
    e, c, d, f = LIST_ROWS["a"]
    ctx = _insert_context(conn, bucket, family_id=listed_family, source="manual", by=user,
                          context_id=c)
    _insert_event(conn, ctx, to_family=f, source="manual", day=d, event_id=e, actor_id=user)
    scene["scripted"] = ctx

    # manual: совпал только event_id (другая дата)
    e, c, d, f = LIST_ROWS["b"]
    ctx = _insert_context(conn, bucket, family_id=listed_family, source="manual", by=user,
                          context_id=c)
    _insert_event(conn, ctx, to_family=f, source="manual", day="2026-12-01", event_id=e,
                  actor_id=user)
    scene["scripted_other_date"] = ctx

    # manual: совпали event_id, контекст и дата, но семья события другая (перечень говорит 380)
    e, c, d, f = LIST_ROWS["c"]
    ctx = _insert_context(conn, bucket, family_id=family, source="manual", by=user, context_id=c)
    _insert_event(conn, ctx, to_family=family, source="manual", day=d, event_id=e, actor_id=user)
    scene["scripted_other_family"] = ctx

    # скриптовое назначение, поверх которого человек назначил вручную позже
    e, c, d, f = LIST_ROWS["d"]
    ctx = _insert_context(conn, bucket, family_id=other_family, source="manual", by=user,
                          context_id=c)
    _insert_event(conn, ctx, to_family=f, source="manual", day=d, event_id=e, actor_id=user)
    _insert_event(conn, ctx, to_family=other_family, source="manual", day="2026-12-02",
                  actor_id=user)
    scene["scripted_then_human"] = ctx

    # manual: совпали event_id, дата и семья, но событие у другого контекста (перечень говорит 1054)
    e, _c, d, f = LIST_ROWS["e"]
    ctx = _insert_context(conn, bucket, family_id=listed_family, source="manual", by=user)
    _insert_event(conn, ctx, to_family=f, source="manual", day=d, event_id=e, actor_id=user)
    scene["scripted_other_context"] = ctx

    # suggestion с принятым решением, но источник последнего события другой
    # (`payload.source` <> `family_source`): событие не текущее, связи с решением нет
    ctx = _insert_context(conn, bucket, family_id=family, source="suggestion")
    sid = _insert_suggestion(conn, ctx, family, "accepted", user)
    _insert_event(conn, ctx, to_family=family, source="auto_suggestion", suggestion_id=sid)
    scene["sug_source_mismatch"] = ctx

    # принятая подсказка поверх более раннего ручного назначения другой семьи: текущее —
    # ПОСЛЕДНЕЕ событие (принятие), а не первое
    ctx = _insert_context(conn, bucket, family_id=family, source="suggestion")
    _insert_event(conn, ctx, to_family=other_family, source="manual", day="2026-11-20",
                  actor_id=user)
    sid = _insert_suggestion(conn, ctx, family, "accepted", user)
    _insert_event(conn, ctx, to_family=family, source="suggestion", suggestion_id=sid,
                  actor_id=user)
    scene["sug_accepted_after_manual"] = ctx

    # контекст без семьи и контекст с ожиданием человека
    scene["no_family"] = _insert_context(conn, bucket)
    scene["pending"] = _insert_context(conn, bucket, pending=(family, user))
    # закрепляемый контекст с ожиданием смены: закрепление ставится, ожидание остаётся
    ctx = _insert_context(conn, bucket, family_id=family, source="manual", by=user,
                          pending=(other_family, user))
    _insert_event(conn, ctx, to_family=family, source="manual", actor_id=user)
    scene["pinned_with_pending"] = ctx
    return scene


EXPECTED_PINNED = {
    "manual": True,
    "sug_created": True,
    "sug_accepted": False,
    "sug_accepted_pending": False,
    "auto": False,
    "sug_unlinked": True,
    "scripted": False,
    "scripted_other_date": True,
    "scripted_other_family": True,
    "scripted_then_human": True,
    "scripted_other_context": True,
    "sug_source_mismatch": True,
    "sug_accepted_after_manual": False,
    "no_family": False,
    "pending": False,
    "pinned_with_pending": True,
}


@pytest.mark.migration_roundtrip
class TestMigrationData:
    def test_historical_assignments_are_pinned_by_the_rules(self):
        with _scratch_alembic("pins data") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0035")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    scene = _seed_scene(conn)
                    old_suggestions = conn.execute(
                        sa.text("SELECT id, family_id FROM family_suggestions ORDER BY id")
                    ).all()
                    before_pending = {
                        name: tuple(
                            conn.execute(
                                sa.text(
                                    "SELECT pending_family_id, pending_family_source, pending_by "
                                    "FROM catalog_contexts WHERE id = :i"
                                ),
                                {"i": scene[name]},
                            ).one()
                        )
                        for name in ("pending", "pinned_with_pending")
                    }
                    before_source = dict(
                        conn.execute(
                            sa.text("SELECT id, family_source FROM catalog_contexts")
                        ).all()
                    )

                command.upgrade(cfg, "head")

                with engine.connect() as conn:
                    rows = {
                        r.id: r
                        for r in conn.execute(
                            sa.text(
                                "SELECT id, family_pinned_at, family_pinned_by, family_pin_reason, "
                                "family_pin_action_id, pending_pin_action_id, pending_family_id, "
                                "pending_family_source, pending_by, family_source "
                                "FROM catalog_contexts"
                            )
                        )
                    }
                    bans = conn.execute(sa.text("SELECT count(*) FROM context_family_bans")).scalar_one()
                    suggestions = conn.execute(
                        sa.text(
                            "SELECT id, family_id, answered_family_id, context_family_id "
                            "FROM family_suggestions ORDER BY id"
                        )
                    ).all()
                for name, expected in EXPECTED_PINNED.items():
                    row = rows[scene[name]]
                    pinned = row.family_pinned_at is not None
                    assert pinned is expected, name
                    if expected:
                        assert row.family_pin_reason == "migration", name
                        assert row.family_pinned_by is None, name
                        assert row.family_pin_action_id is None, name
                    else:
                        assert row.family_pin_reason is None, name
                    assert row.pending_pin_action_id is None, name
                assert bans == 0
                # источник назначения не переписан
                assert {i: rows[i].family_source for i in before_source} == before_source
                # ожидание человека на месте — и у контекста без семьи, и у закреплённого
                for name, before in before_pending.items():
                    pend = rows[scene[name]]
                    assert before[0] is not None, name
                    assert (
                        pend.pending_family_id, pend.pending_family_source, pend.pending_by
                    ) == before, name
                # подсказки: answered_family_id = family_id, context_family_id = NULL
                assert [(s.id, s.family_id) for s in suggestions] == [
                    (i, f) for i, f in old_suggestions
                ]
                assert all(s.answered_family_id == s.family_id for s in suggestions)
                assert all(s.context_family_id is None for s in suggestions)
                assert len(suggestions) == 6
            finally:
                engine.dispose()

    def test_a_context_pinned_by_the_migration_can_lose_its_family(self):
        from models import FamilySource
        from services.work_families import assign_family
        from services.work_variants import take_context_off_work

        with _scratch_alembic("pins then removal") as (command, cfg, scratch_url):
            command.upgrade(cfg, "0035")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    scene = _seed_scene(conn)
                command.upgrade(cfg, "head")

                with Session(engine) as db:
                    assign_family(
                        db, context_id=scene["manual"], family_id=None,
                        actor_id=scene["user"], source=FamilySource.manual,
                    )
                    db.commit()
                with Session(engine) as db:
                    from models import CatalogContext

                    context = db.get(CatalogContext, scene["sug_created"])
                    assert context.family_pin_reason == "migration"
                    take_context_off_work(
                        db, context, actor_id=scene["user"], reason="manual"
                    )
                    db.commit()
                with engine.connect() as conn:
                    left = conn.execute(
                        sa.text(
                            "SELECT id, work_family_id, family_pinned_at, family_pin_reason "
                            "FROM catalog_contexts WHERE id IN (:a, :b) ORDER BY id"
                        ),
                        {"a": scene["manual"], "b": scene["sug_created"]},
                    ).all()
                assert len(left) == 2
                assert all(r.work_family_id is None for r in left)
                assert all(r.family_pinned_at is None and r.family_pin_reason is None for r in left)
            finally:
                engine.dispose()


@pytest.mark.migration_roundtrip
class TestRoundTrip:
    def test_empty_database_passes_through_and_back(self):
        with _scratch_alembic("pins empty round trip") as (command, cfg, scratch_url):
            command.upgrade(cfg, "head")
            command.downgrade(cfg, "0035")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.connect() as conn:
                    tables = conn.execute(
                        sa.text(
                            "SELECT count(*) FROM information_schema.tables "
                            "WHERE table_name = 'context_family_bans'"
                        )
                    ).scalar_one()
                    columns = conn.execute(
                        sa.text(
                            "SELECT count(*) FROM information_schema.columns "
                            "WHERE (table_name = 'catalog_contexts' AND column_name IN "
                            " ('family_pinned_at', 'family_pinned_by', 'family_pin_reason', "
                            "  'family_pin_action_id', 'pending_pin_action_id')) "
                            "OR (table_name = 'family_suggestions' AND column_name IN "
                            " ('answered_family_id', 'context_family_id'))"
                        )
                    ).scalar_one()
                assert (tables, columns) == (0, 0)
            finally:
                engine.dispose()
            command.upgrade(cfg, "head")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.connect() as conn:
                    assert conn.execute(
                        sa.text("SELECT count(*) FROM context_family_bans")
                    ).scalar_one() == 0
            finally:
                engine.dispose()

    @pytest.mark.parametrize("kind", ["family_assigned", "family_changed"])
    def test_downgrade_is_refused_by_a_new_journal_kind(self, kind):
        with _scratch_alembic("pins downgrade refusal") as (command, cfg, scratch_url):
            # Ровно 0036: отказ её отката проверяется на её голове, не на позднейших.
            command.upgrade(cfg, "0036")
            engine = sa.create_engine(scratch_url)
            try:
                with engine.begin() as conn:
                    family_id = _insert_family(conn)
                    conn.execute(
                        sa.text(
                            "INSERT INTO catalog_auto_actions (kind, family_id, payload) "
                            "VALUES (:k, :f, CAST('{\"a\": 1}' AS jsonb))"
                        ),
                        {"k": kind, "f": family_id},
                    )
                with pytest.raises(Exception, match="Откат 0036 невозможен") as exc:
                    command.downgrade(cfg, "0035")
                assert "записей журнала новых видов — 1" in str(exc.value)
                # схема не тронута
                with engine.connect() as conn:
                    still = conn.execute(
                        sa.text(
                            "SELECT count(*) FROM information_schema.tables "
                            "WHERE table_name = 'context_family_bans'"
                        )
                    ).scalar_one()
                    version = conn.execute(sa.text("SELECT version_num FROM alembic_version")).scalar_one()
                assert (still, version) == (1, "0036")
            finally:
                engine.dispose()
