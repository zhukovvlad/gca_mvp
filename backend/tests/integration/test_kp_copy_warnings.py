"""Задание копии КП победителя: предупреждения разбора и пометка `kp_copy` (02.12.2026).

Файл задания — копия файла всего этапа; в смету взят только блок победителя.
Предупреждения о чужих блоках файла к смете договора не относятся.
"""
from __future__ import annotations

import pytest
import sqlalchemy as sa

from crud import contracts as crud_contracts
from models import ImportJob
from parser.layout import column_set_warning, contractor_count_warning
from routers.estimates import job_response
from services import import_pipeline
from tests.integration.test_import_pipeline import fake_parse
from tests.integration.test_take_award_kp import _linked_contract, _take
from tests.integration.test_take_award_kp import from_kp_scene as _from_kp_scene  # noqa: F401
from tests.integration.test_tender_award_from_kp import _award, _create

pytestmark = pytest.mark.integration

scene = _from_kp_scene

COUNT = contractor_count_warning(4)
OTHER_BLOCKS = [column_set_warning(t, ["лишние: x"]) for t in ("Расчетная стоимость", "ООО А", "ООО В")]
WINNER_BLOCK = column_set_warning("ООО Б", ["отсутствуют: y"])
PLAIN = "Ставка НДС в файле не указана"


def _run_with(s, job_id, warnings):
    import_pipeline.run_import_job(
        job_id, session_factory=s.sf, storage=s.storage, parse=fake_parse(s.payload, warnings=warnings),
    )
    with s.sf() as db:
        return db.get(ImportJob, job_id)


def test_copy_job_keeps_only_own_parse_warnings_after_the_copy_warning(scene):
    _award(scene)
    _, job = _create(scene)

    done = _run_with(scene, job.id, [COUNT, OTHER_BLOCKS[0], PLAIN, OTHER_BLOCKS[1], WINNER_BLOCK, OTHER_BLOCKS[2]])

    assert done.status == "done", done.error_text
    assert done.warnings[0].startswith("Смета — копия КП участника «ООО Б»")
    assert done.warnings[1:3] == [PLAIN, WINNER_BLOCK]
    for dropped in [COUNT, *OTHER_BLOCKS]:
        assert dropped not in done.warnings


def test_round_job_keeps_all_parse_warnings(scene):
    # Задание этапа (не копия) пишет разбор целиком: фильтр только для source_award_id.
    with scene.sf() as db:
        job = db.get(ImportJob, scene.stage_job_id)
        job.status = "pending"
        job.warnings = []
        db.commit()
    import_pipeline.run_import_job(
        scene.stage_job_id, session_factory=scene.sf, storage=scene.storage,
        parse=fake_parse(scene.payload, warnings=[COUNT, OTHER_BLOCKS[0]]), replace=True,
    )
    with scene.sf() as db:
        warnings = db.get(ImportJob, scene.stage_job_id).warnings
    assert COUNT in warnings and OTHER_BLOCKS[0] in warnings


class TestKpCopyMark:
    def test_filled_for_copy_job_and_null_for_plain_job(self, scene):
        _award(scene)
        _, job = _create(scene)
        with scene.sf() as db:
            marked = job_response(db, db.get(ImportJob, job.id))
            plain = ImportJob(contract_id=db.get(ImportJob, job.id).contract_id, filename="x.xlsx",
                              file_key="k", file_sha256="0" * 64, status="done", amendment_no=1)
            db.add(plain)
            db.flush()
            plain_response = job_response(db, plain)
            history = {j["id"]: j for j in crud_contracts.list_contract_import_jobs(db, plain.contract_id)}
            db.rollback()
        assert marked["kp_copy"] == {"participant": "ООО Б", "stage_no": 1, "tender_number": scene.tender_number}
        assert plain_response["kp_copy"] is None
        assert history[job.id]["kp_copy"] == marked["kp_copy"]

    def test_null_after_the_award_link_is_reset(self, scene):
        contract_id = _linked_contract(scene)
        _award(scene)
        job = _take(scene, contract_id)
        with scene.sf() as db:
            # Что делает ON DELETE SET NULL при удалении отметки.
            db.execute(sa.update(ImportJob).where(ImportJob.id == job.id).values(source_award_id=None))
            db.commit()
            assert job_response(db, db.get(ImportJob, job.id))["kp_copy"] is None
