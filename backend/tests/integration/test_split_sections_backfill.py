"""Разовый разбор «делить по разделам»: `services/split_backfill.split_sections` и команда
`catalog-split-sections` (спека разбиения по разделам §9; критерий 16).

Сцены строятся настоящим путём: поделённая родословная (`test_split_lineage._corpus_scene`) для
шага 1, составное значение «из путей» через `apply_values` без подсказки (шаг 2). Единица и
названия позиции и семьи заданы литералами, эталоны печати записаны руками. Ответы модели не
нужны: разбор модель не зовёт, а задания только ставит.
"""
from __future__ import annotations

import pytest
import sqlalchemy as sa
from click.testing import CliRunner

import cli
from models import (
    CatalogContext,
    CatalogPosition,
    FamilyParameterValue,
    FamilyValuePart,
    SemanticJob,
    UnitOfMeasure,
)
from services.auto_split import prepare_auto_split
from services.split_backfill import (
    JOB_EXISTS,
    NOT_APPLICABLE,
    SplitSectionsHint,
    SplitSectionsReport,
    SplitSectionsRoot,
    SplitSectionsSkipped,
    UnknownUnit,
    split_sections,
)
from services.split_suspect import suspect_due
from services.variant_answer import ValuesAnswer
from tests.integration.test_simplify_auto_split import (
    _all_contexts,
    _apply,
    _context,
    _prepared,
    _scene,
    _split,
    _state,
)
from tests.integration.test_split_lineage import _BY_CORPUS, _CORPUS, _hint
from tests.integration.test_split_lineage_outcomes import (
    _ANY,
    _LOBBY,
    _NONE,
    _several,
    _write_answers,
)
from tests.integration.test_work_variants_core import _table_rows
from tests.integration.test_work_variants_schema_life import _jobs
from tests.integration.test_work_variants_worker import S

pytestmark = pytest.mark.integration

_RULE = "nearest_chapter_equals"
#: Первая группа остаётся в корне и правила не получает: печать называет её остатком.
_ROOT = "root"


# ---------------------------------------------------------------------------
#  Сцены
# ---------------------------------------------------------------------------

def _label(db, scene, *, unit="M3", title="Кладка стен", family="Кирпичная кладка"):
    """Единица, наименование позиции и название семьи — литералы, по которым печать сверяется."""
    unit_id = db.execute(
        sa.select(UnitOfMeasure.id).where(UnitOfMeasure.code == unit)
    ).scalar_one()
    position = db.get(CatalogPosition, scene.world.catalog_id)
    position.unit_id = unit_id
    position.standard_job_title = title
    scene.world.family.title = family
    db.flush()
    return scene


def _divided(db, factories):
    """Корень R поделён записью A по корпусам на R и часть C. В отличие от `_corpus_scene`
    допускает несколько сцен в одной базе (журнал не обязан быть пустым)."""
    scene = _scene(db, factories, _CORPUS)
    assert _split(db, scene, _BY_CORPUS, level=1).status == "split"
    scene.part = next(c for c in _all_contexts(db, scene) if c != scene.ctx)
    return scene


def _parts_scene(db, factories, **label):
    """Корень R поделён записью A на R и часть C; часть снова «к делению», задания нет."""
    scene = _label(db, _divided(db, factories), **label)
    _hint(db, scene.part)
    return scene


def _block(db, scene):
    """Пометка «автоделение не трогает» на корне: предмет неприменим."""
    context = _context(db, scene.ctx)
    context.auto_split_blocked_at = sa.func.now()
    context.auto_split_blocked_by = scene.actor
    db.flush()
    db.expire_all()


def _blocked_parts_scene(db, factories):
    scene = _parts_scene(db, factories)
    _block(db, scene)
    return scene


def _skipped(scene, reason, title="Кладка стен", family="Кирпичная кладка"):
    return SplitSectionsSkipped(scene.ctx, title, family, reason)


def _cancel_auto_split(db):
    db.execute(
        sa.update(SemanticJob)
        .where(SemanticJob.kind == "auto_split", SemanticJob.status == "pending")
        .values(status="cancelled", cancel_reason="not_applicable")
    )
    db.flush()


def _glue_scene(db, factories, specs=_LOBBY, **label):
    """Контекст с составным значением «стены + потолок» из путей двух разделов, подсказки и
    задания нет (значения записаны без подсказки: так склейка лежала до выкатки)."""
    scene = _scene(db, factories, specs, values=("стены", "потолок", "колонны"))
    answer = ValuesAnswer(items=(_several("стены", "потолок"),))
    assert _apply(db, scene, answer, split_suspect=False, queue_auto_split=False).applied
    _cancel_auto_split(db)
    assert _context(db, scene.ctx).variant_split_hint is None
    return _label(db, scene, **label)


def _run(db, unit="M3", *, apply=False) -> SplitSectionsReport:
    return split_sections(db, unit_code=unit, apply=apply, settings=S)


def _pending(db, **where):
    return [job for job in _jobs(db, "auto_split", **where) if job.status == "pending"]


def _writes(db):
    """Всё, что разбор мог бы записать: задания всех видов, подсказки контекстов и списки
    значений семей (с частями составных)."""
    db.expire_all()
    jobs = db.execute(
        sa.select(SemanticJob.id, SemanticJob.kind, SemanticJob.status, SemanticJob.request_hash)
        .order_by(SemanticJob.id)
    ).all()
    hints = db.execute(
        sa.select(
            CatalogContext.id, CatalogContext.variant_split_hint,
            CatalogContext.split_suspect_dismissed,
        ).order_by(CatalogContext.id)
    ).all()
    value_lists = (_table_rows(db, FamilyParameterValue), _table_rows(db, FamilyValuePart))
    return jobs, hints, value_lists


# ---------------------------------------------------------------------------
#  Шаг 1: части прежних делений
# ---------------------------------------------------------------------------

class TestPartsStep:
    def test_a_part_left_for_splitting_queues_the_root_of_its_previous_split(
        self, db_session, factories
    ):
        scene = _parts_scene(db_session, factories)

        report = _run(db_session, apply=True)

        assert report == SplitSectionsReport(
            roots=(
                SplitSectionsRoot(
                    root_id=scene.ctx, title="Кладка стен", family_title="Кирпичная кладка",
                    step="parts", groups=(("Стены", _ROOT), ("Колонны", _RULE)),
                ),
            ),
            queued=1,
        )
        [job] = _pending(db_session)
        assert (job.context_id, job.split_level) == (scene.ctx, None)
        assert job.request_hash == prepare_auto_split(
            db_session, scene.ctx, level=None, settings=S
        ).rendered.request_hash
        assert _jobs(db_session, "auto_split", context_id=scene.part) == []

    def test_two_roots_of_one_unit_get_two_jobs_and_a_context_of_another_unit_is_untouched(
        self, db_session, factories
    ):
        first = _parts_scene(db_session, factories, title="Кладка стен")
        second = _parts_scene(db_session, factories, title="Кладка колонн", family="Колонны")
        foreign = _parts_scene(
            db_session, factories, unit="M2", title="Кладка перегородок", family="Перегородки"
        )
        foreign_before = _jobs(db_session, "auto_split", context_id=foreign.ctx)

        report = _run(db_session, apply=True)

        assert sorted(root.root_id for root in report.roots) == sorted((first.ctx, second.ctx))
        assert report.queued == 2
        assert sorted(job.context_id for job in _pending(db_session)) == sorted(
            (first.ctx, second.ctx)
        )
        assert _jobs(db_session, "auto_split", context_id=foreign.ctx) == foreign_before
        assert _context(db_session, foreign.part).variant_split_hint == "path_conflict"

    def test_a_lineage_with_the_hint_on_the_root_and_on_a_part_is_one_root(
        self, db_session, factories
    ):
        scene = _parts_scene(db_session, factories)
        _hint(db_session, scene.ctx)

        report = _run(db_session, apply=True)

        assert [root.root_id for root in report.roots] == [scene.ctx] and report.queued == 1

    def test_a_context_that_is_not_a_part_is_not_taken_by_this_step(self, db_session, factories):
        # Корень без деления с подсказкой — дело `apply_values`, а не разового разбора.
        scene = _label(db_session, _scene(db_session, factories), unit="M3")
        _cancel_auto_split(db_session)
        assert _context(db_session, scene.ctx).variant_split_hint == "path_conflict"

        report = _run(db_session, apply=True)

        assert report == SplitSectionsReport(roots=(), queued=0)
        assert _pending(db_session) == []

    def test_the_second_apply_queues_nothing_because_the_job_of_that_key_exists(
        self, db_session, factories
    ):
        scene = _parts_scene(db_session, factories)
        assert _run(db_session, apply=True).queued == 1
        before = _writes(db_session)

        again = _run(db_session, apply=True)

        assert again == SplitSectionsReport(
            roots=(), queued=0, skipped=(_skipped(scene, JOB_EXISTS),)
        )
        assert _writes(db_session) == before

    def test_a_part_without_a_root_to_split_is_left_out_of_the_roots_and_listed_as_skipped(
        self, db_session, factories
    ):
        # Родословная неприменима (у корня пометка «автоделение не трогает»): задания не будет,
        # корня нет среди корней и подсказок, но разбор называет его пропущенным.
        scene = _blocked_parts_scene(db_session, factories)

        report = _run(db_session)

        assert report.roots == () and report.hint_only == ()
        assert report.skipped == (_skipped(scene, NOT_APPLICABLE),)

    def test_a_root_rejected_through_several_parts_is_skipped_once(self, db_session, factories):
        specs = [
            (("Смета", "Корпус 1", "Стены"), 1),
            (("Смета", "Корпус 2", "Стены"), 1),
            (("Смета", "Корпус 3", "Стены"), 1),
        ]
        scene = _label(db_session, _scene(db_session, factories, specs))
        table = {"Корпус 1": "стены", "Корпус 2": "колонны", "Корпус 3": "балки"}
        assert _split(db_session, scene, table, level=1).status == "split"
        parts = [c for c in _all_contexts(db_session, scene) if c != scene.ctx]
        assert len(parts) == 2
        for part in parts:
            _hint(db_session, part)
        _block(db_session, scene)

        report = _run(db_session)

        assert report.roots == ()
        assert report.skipped == (_skipped(scene, NOT_APPLICABLE),)

    def test_a_root_whose_job_of_the_current_key_is_done_is_skipped_as_job_exists(
        self, db_session, factories
    ):
        scene = _parts_scene(db_session, factories)
        assert _run(db_session, apply=True).queued == 1
        db_session.execute(
            sa.update(SemanticJob)
            .where(SemanticJob.kind == "auto_split", SemanticJob.status == "pending")
            .values(status="done")
        )
        db_session.flush()

        report = _run(db_session)

        assert report.roots == () and report.hint_only == ()
        assert report.skipped == (_skipped(scene, JOB_EXISTS),)

    def test_a_part_pinned_by_the_migration_makes_the_lineage_inapplicable_until_it_is_unpinned(
        self, db_session, factories
    ):
        # Связка с миграцией 0040 (спека §4.2): закрепление `migration` на части при том, что у
        # корня закрепления нет, неприменимо; тот же `UPDATE`, что у миграции, снимает преграду.
        scene = _parts_scene(db_session, factories)
        db_session.execute(
            sa.update(CatalogContext)
            .where(CatalogContext.id == scene.part)
            .values(family_pinned_at=sa.func.now(), family_pin_reason="migration")
        )
        db_session.flush()
        db_session.expire_all()
        root, part = _context(db_session, scene.ctx), _context(db_session, scene.part)
        assert root.family_pinned_at is None and part.work_family_id == root.work_family_id

        before = _run(db_session)

        assert before.roots == () and before.hint_only == ()
        assert before.skipped == (_skipped(scene, NOT_APPLICABLE),)

        db_session.execute(
            sa.text(
                "UPDATE catalog_contexts SET family_pinned_at = NULL, family_pinned_by = NULL, "
                "family_pin_reason = NULL, family_pin_action_id = NULL WHERE id = ANY(:ids)"
            ),
            {"ids": [scene.part]},
        )
        db_session.flush()
        db_session.expire_all()

        after = _run(db_session)

        assert after == SplitSectionsReport(
            roots=(
                SplitSectionsRoot(
                    root_id=scene.ctx, title="Кладка стен", family_title="Кирпичная кладка",
                    step="parts", groups=(("Стены", _ROOT), ("Колонны", _RULE)),
                ),
            ),
            queued=0,
        )
        assert after.skipped == ()

    def test_apply_writes_nothing_for_a_skipped_root(self, db_session, factories):
        scene = _blocked_parts_scene(db_session, factories)
        before = _writes(db_session)
        dry = _run(db_session)

        applied = _run(db_session, apply=True)

        assert applied == SplitSectionsReport(
            roots=(), queued=0, skipped=(_skipped(scene, NOT_APPLICABLE),)
        )
        assert applied == dry
        assert _writes(db_session) == before

    def test_a_root_skipped_by_the_parts_step_and_glued_in_the_second_still_gets_the_hint(
        self, db_session, factories
    ):
        # Шаг 1 отклонил корень (skipped); сам корень — склейка шага 2 (hint_only): подсказка
        # `path_suspect` ставится по шагу 2, задания корню нет.
        scene = _label(db_session, _divided(db_session, factories))
        _cancel_auto_split(db_session)
        answer = ValuesAnswer(items=(_several("стены", "колонны"),))
        assert _apply(
            db_session, scene, answer, context_id=scene.ctx, split_suspect=False,
            queue_auto_split=False,
        ).applied
        _cancel_auto_split(db_session)
        _hint(db_session, scene.part)
        _block(db_session, scene)
        assert _context(db_session, scene.ctx).variant_split_hint is None
        assert suspect_due(db_session, scene.ctx)

        dry = _run(db_session)

        assert dry.roots == ()
        assert dry.skipped == (_skipped(scene, NOT_APPLICABLE),)
        assert [(h.context_id, h.root_id, h.reason) for h in dry.hint_only] == [
            (scene.ctx, scene.ctx, NOT_APPLICABLE)
        ]

        applied = _run(db_session, apply=True)

        assert applied.queued == 0 and applied.skipped == dry.skipped
        assert applied.hint_only == dry.hint_only
        assert _context(db_session, scene.ctx).variant_split_hint == "path_suspect"
        assert _pending(db_session) == []


# ---------------------------------------------------------------------------
#  Шаг 2: лежащие склейки
# ---------------------------------------------------------------------------

class TestGluedStep:
    def test_a_lying_glue_gets_the_hint_and_a_job_to_the_root_without_a_values_request(
        self, db_session, factories
    ):
        scene = _glue_scene(db_session, factories)
        values_jobs = len(_jobs(db_session, "context_values"))
        assert suspect_due(db_session, scene.ctx) == frozenset({1})

        report = _run(db_session, apply=True)

        assert report == SplitSectionsReport(
            roots=(
                SplitSectionsRoot(
                    root_id=scene.ctx, title="Кладка стен", family_title="Кирпичная кладка",
                    step="glued", groups=(("Стены", _ROOT), ("Потолок", _RULE)),
                ),
            ),
            queued=1,
        )
        assert _context(db_session, scene.ctx).variant_split_hint == "path_suspect"
        [job] = _pending(db_session)
        assert job.context_id == scene.ctx
        assert job.request_hash == prepare_auto_split(
            db_session, scene.ctx, level=None, settings=S
        ).rendered.request_hash
        assert len(_jobs(db_session, "context_values")) == values_jobs

    def test_a_correct_glue_is_not_listed(self, db_session, factories):
        # Критерий 15: оба пути под «АПТ и ВПВ», части названы не буквально.
        specs = [
            (("Раздел", "АПТ и ВПВ. Защищаемые помещения"), 1),
            (("Раздел", "АПТ и ВПВ. Насосная станция"), 1),
        ]
        scene = _scene(db_session, factories, specs, values=("пожаротушение", "водопровод"))
        answer = ValuesAnswer(items=(_several("пожаротушение", "водопровод"),))
        assert _apply(db_session, scene, answer, split_suspect=False, queue_auto_split=False).applied
        _cancel_auto_split(db_session)
        _label(db_session, scene)

        report = _run(db_session, apply=True)

        assert report == SplitSectionsReport(roots=(), queued=0)
        assert _context(db_session, scene.ctx).variant_split_hint is None

    def test_an_unconfirmed_check_is_not_asked_again_by_the_second_apply(
        self, db_session, factories
    ):
        # Критерий 16: после неподтверждённой сверки отметка записана, повтор ничего не ставит.
        scene = _glue_scene(db_session, factories)
        assert _run(db_session, apply=True).queued == 1
        run = _prepared(db_session, scene, _ANY)
        outcome = _write_answers(db_session, scene, run, {"Стены": _NONE, "Потолок": _NONE})
        assert (outcome.status, outcome.reason) == ("not_split", "suspect_not_confirmed")
        assert _context(db_session, scene.ctx).split_suspect_dismissed is not None
        before = _writes(db_session)

        again = _run(db_session, apply=True)

        assert again == SplitSectionsReport(roots=(), queued=0)
        assert _context(db_session, scene.ctx).variant_split_hint is None
        assert _writes(db_session) == before

    def test_the_mark_alone_keeps_the_glue_out_after_the_key_changed(
        self, db_session, factories
    ):
        # Критерий 16 без опоры на выполненное задание: после неподтверждённой сверки ключ
        # сменился (новая версия промпта или схемы), и прежнее задание этот вход уже не прикрывает.
        # Подсказку и задание не даёт только отметка «сверка не подтвердила» (спека §3.3, §9).
        scene = _glue_scene(db_session, factories)
        assert _run(db_session, apply=True).queued == 1
        run = _prepared(db_session, scene, _ANY)
        outcome = _write_answers(db_session, scene, run, {"Стены": _NONE, "Потолок": _NONE})
        assert (outcome.status, outcome.reason) == ("not_split", "suspect_not_confirmed")
        key = prepare_auto_split(
            db_session, scene.ctx, level=None, settings=S, assume_hint=True
        ).rendered.request_hash
        db_session.execute(
            sa.update(SemanticJob)
            .where(
                SemanticJob.kind == "auto_split", SemanticJob.context_id == scene.ctx,
                SemanticJob.request_hash == key,
            )
            .values(request_hash="f" * 64)
        )
        db_session.flush()
        db_session.expire_all()
        prepared = prepare_auto_split(
            db_session, scene.ctx, level=None, settings=S, assume_hint=True
        )
        assert prepared is not None
        assert prepared.rendered.request_hash not in {
            job.request_hash for job in _jobs(db_session, "auto_split")
        }
        before = _writes(db_session)

        again = _run(db_session, apply=True)

        assert again == SplitSectionsReport(roots=(), queued=0)
        assert _context(db_session, scene.ctx).variant_split_hint is None
        assert _writes(db_session) == before

    def test_a_glue_whose_key_is_already_processed_gets_the_hint_but_no_new_job(
        self, db_session, factories
    ):
        # Спека §9: подсказка ставится, как это делает `apply_values`, и когда корню задания не
        # будет: выполненное задание нынешнего ключа вход прикрывает.
        scene = _glue_scene(db_session, factories)
        assert _run(db_session, apply=True).queued == 1
        db_session.execute(
            sa.update(SemanticJob)
            .where(SemanticJob.kind == "auto_split", SemanticJob.status == "pending")
            .values(status="done")
        )
        _hint(db_session, scene.ctx, None)
        jobs_before = [job.id for job in _jobs(db_session, "auto_split")]
        before = _writes(db_session)

        dry = _run(db_session)

        assert dry.roots == () and dry.queued == 0
        assert dry.hint_only == (
            SplitSectionsHint(
                context_id=scene.ctx, root_id=scene.ctx, title="Кладка стен",
                family_title="Кирпичная кладка", reason="job_exists",
            ),
        )
        assert _writes(db_session) == before

        applied = _run(db_session, apply=True)

        assert applied == SplitSectionsReport(roots=(), queued=0, hint_only=dry.hint_only)
        assert _context(db_session, scene.ctx).variant_split_hint == "path_suspect"
        assert [job.id for job in _jobs(db_session, "auto_split")] == jobs_before
        assert _pending(db_session) == []
        # Повтор: подсказка уже стоит, склейка больше не лежит.
        assert _run(db_session, apply=True) == SplitSectionsReport(roots=(), queued=0)

    def test_a_glue_under_an_inapplicable_root_gets_the_hint_but_no_job(
        self, db_session, factories
    ):
        scene = _glue_scene(db_session, factories)
        context = _context(db_session, scene.ctx)
        context.auto_split_blocked_at = sa.func.now()
        context.auto_split_blocked_by = scene.actor
        db_session.flush()
        before = _writes(db_session)

        dry = _run(db_session)

        assert dry.roots == ()
        assert [(h.context_id, h.reason) for h in dry.hint_only] == [(scene.ctx, "not_applicable")]
        assert _writes(db_session) == before

        applied = _run(db_session, apply=True)

        assert applied.queued == 0 and applied.hint_only == dry.hint_only
        assert _context(db_session, scene.ctx).variant_split_hint == "path_suspect"
        assert _pending(db_session) == []

    def test_the_cli_prints_the_glue_without_a_job(self, db_session, factories, monkeypatch):
        scene = _glue_scene(db_session, factories)
        context = _context(db_session, scene.ctx)
        context.auto_split_blocked_at = sa.func.now()
        context.auto_split_blocked_by = scene.actor
        db_session.flush()

        dry = _invoke_cli(db_session, monkeypatch, "--unit", "M3")
        applied = _invoke_cli(db_session, monkeypatch, "--unit", "M3", "--apply")

        line = (
            f"  context={scene.ctx} root={scene.ctx} title='Кладка стен' "
            "family='Кирпичная кладка' job=no reason=not_applicable"
        )
        for result in (dry, applied):
            assert result.exit_code == 0, f"{result.output}\n{result.exception!r}"
            assert "step glued hint_only=1" in result.output and line in result.output
        assert _context(db_session, scene.ctx).variant_split_hint == "path_suspect"

    def test_two_glues_in_one_lineage_queue_the_root_once(self, db_session, factories):
        # Лежащие склейки в корне и в его части: одно задание корню, подсказка — обоим.
        scene = _label(db_session, _divided(db_session, factories))
        _cancel_auto_split(db_session)
        for context_id in (scene.ctx, scene.part):
            answer = ValuesAnswer(items=(_several("стены", "колонны"),))
            assert _apply(
                db_session, scene, answer, context_id=context_id, split_suspect=False,
                queue_auto_split=False,
            ).applied
        _cancel_auto_split(db_session)
        assert all(suspect_due(db_session, c) for c in (scene.ctx, scene.part))

        report = _run(db_session, apply=True)

        assert [root.root_id for root in report.roots] == [scene.ctx]
        assert report.queued == 1 and len(_pending(db_session)) == 1
        for context_id in (scene.ctx, scene.part):
            assert _context(db_session, context_id).variant_split_hint == "path_suspect"


# ---------------------------------------------------------------------------
#  Печать и запись (критерий 16)
# ---------------------------------------------------------------------------

class TestPrintMatchesApply:
    def _both_steps(self, db, factories):
        parts = _parts_scene(db, factories, title="Кладка стен")
        glued = _glue_scene(
            db, factories, title="Облицовка лобби", family="Отделка лобби"
        )
        return parts, glued

    def test_the_dry_run_names_the_same_roots_groups_and_rules_as_apply(
        self, db_session, factories
    ):
        parts, glued = self._both_steps(db_session, factories)

        dry = _run(db_session)
        applied = _run(db_session, apply=True)

        assert dry.queued == 0 and applied.queued == 2
        assert dry.roots == applied.roots
        assert [(root.root_id, root.step) for root in dry.roots] == [
            (parts.ctx, "parts"), (glued.ctx, "glued"),
        ]
        assert [root.groups for root in dry.roots] == [
            (("Стены", _ROOT), ("Колонны", _RULE)), (("Стены", _ROOT), ("Потолок", _RULE)),
        ]

    def test_the_first_group_stays_in_the_root_and_prints_no_rule(self, db_session, factories):
        # Запись (`_choose_rules`, `merged[1:]`) первой группе правила не ставит: печать не должна
        # называть правило, которого не будет, даже если `choose_rule` его нашёл бы.
        _parts_scene(db_session, factories)

        [root] = _run(db_session).roots

        assert [kind for _, kind in root.groups] == [_ROOT, _RULE]

    def test_nothing_is_written_by_the_dry_run(self, db_session, factories):
        self._both_steps(db_session, factories)
        before, state = _writes(db_session), _state(db_session)

        _run(db_session)

        assert _writes(db_session) == before
        assert _state(db_session) == state

    def test_an_unknown_unit_is_refused(self, db_session, factories):
        with pytest.raises(UnknownUnit):
            _run(db_session, unit="NOPE")

    def test_the_unit_code_is_matched_without_case(self, db_session, factories):
        scene = _parts_scene(db_session, factories)

        assert [root.root_id for root in _run(db_session, unit="m3").roots] == [scene.ctx]


# ---------------------------------------------------------------------------
#  Команда
# ---------------------------------------------------------------------------

class _Keep:
    """Сессия теста, которую команда не закрывает (иначе сцена пропала бы)."""

    def __init__(self, db):
        self._db = db

    def __getattr__(self, name):
        return getattr(self._db, name)

    def close(self):
        pass


def _invoke_cli(db, monkeypatch, *args):
    db.commit()
    monkeypatch.setenv("APP_ENV", "prod")
    monkeypatch.setattr(cli, "SessionLocal", lambda: _Keep(db))
    return CliRunner().invoke(cli.cli, ["catalog-split-sections", *args])


class TestCommand:
    def _invoke(self, db, monkeypatch, *args):
        return _invoke_cli(db, monkeypatch, *args)

    def test_the_dry_run_prints_names_groups_and_rules_and_writes_nothing(
        self, db_session, factories, monkeypatch
    ):
        scene = _parts_scene(db_session, factories)
        db_session.commit()
        before = _writes(db_session)

        result = self._invoke(db_session, monkeypatch, "--unit", "M3")

        assert result.exit_code == 0, f"{result.output}\n{result.exception!r}"
        assert "apply=0" in result.output and "queued=0" in result.output
        assert f"root={scene.ctx} title='Кладка стен' family='Кирпичная кладка' groups=2" in (
            result.output
        )
        assert "group='Стены' rule=root" in result.output
        assert f"group='Колонны' rule={_RULE}" in result.output
        assert _writes(db_session) == before

    def test_apply_prints_the_same_roots_and_commits_the_jobs(
        self, db_session, factories, monkeypatch
    ):
        scene = _parts_scene(db_session, factories)
        dry = self._invoke(db_session, monkeypatch, "--unit", "M3")

        result = self._invoke(db_session, monkeypatch, "--unit", "M3", "--apply")

        assert result.exit_code == 0, f"{result.output}\n{result.exception!r}"
        assert "apply=1" in result.output and "queued=1" in result.output

        def body(text):
            return [line for line in text.splitlines() if line.startswith(("step", "  ", "    "))]

        assert body(result.output) == body(dry.output) != []
        # Откат после команды стёр бы незакоммиченное: задание обязано пережить его.
        db_session.rollback()
        assert [job.context_id for job in _pending(db_session)] == [scene.ctx]

    def test_the_command_prints_the_roots_of_the_parts_step_that_get_no_job(
        self, db_session, factories, monkeypatch
    ):
        scene = _blocked_parts_scene(db_session, factories)

        dry = self._invoke(db_session, monkeypatch, "--unit", "M3")
        applied = self._invoke(db_session, monkeypatch, "--unit", "M3", "--apply")

        line = (
            f"  root={scene.ctx} title='Кладка стен' family='Кирпичная кладка' "
            "job=no reason=not_applicable"
        )
        for result in (dry, applied):
            assert result.exit_code == 0, f"{result.output}\n{result.exception!r}"
            lines = result.output.splitlines()
            at = lines.index("step parts skipped=1")
            assert lines[at - 1] == "step parts roots=0"
            assert lines[at + 1] == line
            assert lines[at + 2] == "step glued roots=0"
        assert "queued=0" in dry.output and "queued=0" in applied.output

    def test_the_command_prints_zero_skipped_when_every_root_gets_a_job(
        self, db_session, factories, monkeypatch
    ):
        _parts_scene(db_session, factories)

        result = self._invoke(db_session, monkeypatch, "--unit", "M3")

        lines = result.output.splitlines()
        assert lines.index("step parts skipped=0") < lines.index("step glued roots=0")
        assert not [line for line in lines if "job=no" in line]

    def test_an_unknown_unit_is_a_usage_error(self, db_session, factories, monkeypatch):
        result = self._invoke(db_session, monkeypatch, "--unit", "NOPE")

        assert result.exit_code != 0
        assert "NOPE" in result.output

    def test_the_unit_is_required(self, db_session, factories, monkeypatch):
        result = self._invoke(db_session, monkeypatch)

        assert result.exit_code == 2

    def test_the_command_refuses_an_unlisted_target_before_the_session(self, monkeypatch):
        monkeypatch.setenv("APP_ENV", "dev")
        monkeypatch.setenv("DB_EXTRA_TARGETS", "")
        monkeypatch.setattr(
            cli.settings, "DATABASE_URL",
            "postgresql+psycopg://test_owner:secret-pw@ep-example-0000.c-3.eu-central-1."
            "aws.neon.tech/neondb",
            raising=False,
        )

        def _explode():
            raise AssertionError("SessionLocal() called after the guard")

        monkeypatch.setattr(cli, "SessionLocal", _explode)
        result = CliRunner().invoke(cli.cli, ["catalog-split-sections", "--unit", "M3", "--apply"])

        assert isinstance(result.exception, RuntimeError)
        assert "APP_ENV=dev" in str(result.exception)
