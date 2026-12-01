"""«Взять смету из КП победителя» (спека «Объект первым» §3.5, критерии 10 и 11).

Сцена — та же, что у «Завести договор»: тендер с одним этапом, три участника,
задание этапа `done` с настоящим файлом в хранилище. Договор победителя заводится
фабрикой и привязывается командой Б2: привязанный договор без смет и заданий — то
самое состояние, в котором кнопка нужна. Сессии с настоящими commit-ами; отказ
проверяется кодом, статусом и неизменённым состоянием (задания, файлы), а при
синхронном отказе — ещё и тем, что `storage.save` не вызывался.
"""
from __future__ import annotations

import datetime as dt
import threading
from types import SimpleNamespace

import pytest
import sqlalchemy as sa

from crud import contracts as crud_contracts
from crud import object_card as crud_object_card
from crud import tender_awards as crud_awards
from crud.common import DomainError
from models import (
    Contract,
    Contractor,
    Estimate,
    ImportJob,
    ImportJobStatus,
    ObjectModel,
    TenderAward,
)
from services import import_pipeline
from storage import new_key as storage_new_key
from tests.integration import test_tender_award_from_kp as from_kp
from tests.integration.test_import_pipeline import fake_parse
from tests.integration.test_tender_award_from_kp import (
    STAGE_BYTES,
    WINNER_POSITIONS,
    _award,
    _copy_positions,
    _files,
    _run,
)

pytestmark = pytest.mark.integration

NOT_LINKED_TEXT = "Договор не привязан к тендеру."
HAS_ESTIMATE_TEXT = "У договора уже есть смета — копия КП не нужна."


#: Фикстура сцены «Завести договор» — под своим именем, чтобы не затенять `scene` ниже.
from_kp_scene = from_kp.scene


@pytest.fixture
def scene(from_kp_scene):
    """Сцена «Завести договор» (`test_tender_award_from_kp.py`) без изменений."""
    return from_kp_scene


# ---------------------------------------------------------------------------
#  Помощники
# ---------------------------------------------------------------------------

def _linked_contract(s, *, number="ГП-ВЗЯТЬ-1") -> int:
    """Договор победителя Б (объект тендера), привязанный к действующей отметке;
    смет и заданий у него нет."""
    award_id = _award(s)
    contract = s.f.ContractFactory.create(
        object=s.db.get(ObjectModel, s.object_id), contractor=s.db.get(Contractor, s.contractor_b),
        contract_number=number,
    )
    s.db.commit()
    contract_id = contract.id
    with s.sf() as db:
        crud_awards.link_contract(db, s.tender_id, award_id, contract_id=contract_id)
    return contract_id


def _take(s, contract_id):
    with s.sf() as db:
        return crud_awards.take_award_kp(db, s.storage, contract_id)


def _add_job(s, contract_id, status, amendment_no=None, **kw) -> int:
    with s.sf() as db:
        job = ImportJob(
            contract_id=contract_id, amendment_no=amendment_no, filename="другой.xlsx", file_key=storage_new_key(),
            file_sha256="0" * 64, status=status, **kw,
        )
        db.add(job)
        db.commit()
        return job.id


def _add_estimate(s, contract_id, amendment_no=None) -> None:
    with s.sf() as db:
        db.add(Estimate(contract_id=contract_id, amendment_no=amendment_no, title="Смета"))
        db.commit()


def _close_award(s, contract_id) -> None:
    """Закрыть отметку договора мимо команды (команда закрытия привязанную не пускает)."""
    with s.sf() as db:
        award_id = db.get(Contract, contract_id).tender_award_id
        user_id = db.execute(sa.select(TenderAward.awarded_by).where(TenderAward.id == award_id)).scalar_one()
        db.execute(sa.update(TenderAward).where(TenderAward.id == award_id).values(
            not_concluded_on=dt.date(2026, 11, 1), not_concluded_by=user_id, not_concluded_at=sa.func.now(),
        ))
        db.commit()


def _state(s) -> tuple:
    with s.sf() as db:
        jobs = tuple(db.execute(sa.select(ImportJob.id, ImportJob.status).order_by(ImportJob.id)).all())
    return jobs, tuple(_files(s))


class _SaveSpy:
    """Счётчик вызовов `storage.save`; `hook` — что сделать сразу после настоящего сохранения."""

    def __init__(self, storage, hook=None):
        self.storage, self.calls, self.hook = storage, [], hook
        self._real = storage.save

    def __enter__(self):
        def save(data):
            key = self._real(data)
            self.calls.append((threading.current_thread().name, key))
            if self.hook is not None:
                self.hook()
            return key
        self.storage.save = save
        return self

    def __exit__(self, *exc):
        del self.storage.save


def _refused(s, contract_id, code, status=409):
    """Синхронный отказ: код, статус, ничего не создано и `storage.save` не вызывался."""
    before = _state(s)
    with _SaveSpy(s.storage) as spy, pytest.raises(DomainError) as info:
        _take(s, contract_id)
    assert (info.value.status_code, info.value.code) == (status, code)
    assert spy.calls == []
    assert _state(s) == before
    return info.value


# ---------------------------------------------------------------------------
#  Успех
# ---------------------------------------------------------------------------

class TestTakeSucceeds:
    def test_creates_a_copy_job_of_the_award(self, scene):
        contract_id = _linked_contract(scene)
        award_id = _award(scene)
        files_before = set(_files(scene))

        job = _take(scene, contract_id)

        with scene.sf() as db:
            stored = db.get(ImportJob, job.id)
            assert (stored.contract_id, stored.amendment_no, stored.round_id) == (contract_id, None, None)
            assert stored.source_award_id == award_id
            assert stored.status == ImportJobStatus.pending.value
            key = stored.file_key
        assert set(_files(scene)) - files_before == {key}
        with scene.storage.get(key) as handle:
            assert handle.read() == STAGE_BYTES
        assert scene.stage_key in _files(scene)

    def test_after_the_import_the_contract_has_the_winner_copy(self, scene, monkeypatch):
        contract_id = _linked_contract(scene)
        award_id = _award(scene)
        job = _take(scene, contract_id)

        _run(scene, job.id)

        assert _copy_positions(scene, contract_id) == WINNER_POSITIONS
        with scene.sf() as db:
            estimate = db.execute(sa.select(Estimate).where(Estimate.contract_id == contract_id)).scalar_one()
            assert (estimate.amendment_no, estimate.source_award_id) == (None, award_id)
            assert crud_contracts.get_contract_dict(db, contract_id)["estimate_origin"] == "from_offer"
        # Смета появилась — снова брать нечего.
        _refused(scene, contract_id, "contract_has_estimate")

    def test_available_again_after_a_failed_job(self, scene):
        contract_id = _linked_contract(scene)
        _add_job(scene, contract_id, ImportJobStatus.error.value, error_text="Файл не разобрался")
        with scene.sf() as db:
            assert crud_contracts.get_contract_dict(db, contract_id)["can_take_award_kp"] is True
        job = _take(scene, contract_id)
        with scene.sf() as db:
            assert db.get(ImportJob, job.id).status == ImportJobStatus.pending.value

    def test_route_answers_202_and_the_background_import_gives_the_estimate(
        self, scene, committing_client, monkeypatch,
    ):
        monkeypatch.setattr(import_pipeline, "parse_estimate", fake_parse(scene.payload))
        contract_id = _linked_contract(scene)

        response = committing_client.post(f"/api/v1/contracts/{contract_id}/estimate-from-award")

        assert response.status_code == 202, response.text
        body = response.json()
        assert set(body) == {"job"}
        assert body["job"]["owner_type"] == "contract" and body["job"]["contract_id"] == contract_id
        assert body["job"]["amendment_no"] is None
        with scene.sf() as db:
            job = db.get(ImportJob, body["job"]["id"])
            assert job.source_award_id == _award(scene)
            assert job.status == ImportJobStatus.done.value
        assert _copy_positions(scene, contract_id) == WINNER_POSITIONS


# ---------------------------------------------------------------------------
#  Отказы, каждый своим кодом
# ---------------------------------------------------------------------------

class TestTakeRefusals:
    def test_unknown_contract_is_404(self, scene):
        err = _refused(scene, 987654, None, status=404)
        assert err.detail == "Договор 987654 не найден."

    def test_not_linked(self, scene):
        contract = scene.f.ContractFactory.create(
            object=scene.db.get(ObjectModel, scene.object_id), contractor=scene.db.get(Contractor, scene.contractor_b),
        )
        scene.db.commit()
        err = _refused(scene, contract.id, "contract_not_linked")
        assert err.detail == NOT_LINKED_TEXT

    def test_award_closed(self, scene):
        contract_id = _linked_contract(scene)
        _close_award(scene, contract_id)
        _refused(scene, contract_id, "award_not_active")

    @pytest.mark.parametrize("amendment_no", [None, 1])
    def test_contract_has_an_estimate_including_an_amendment(self, scene, amendment_no):
        contract_id = _linked_contract(scene)
        _add_estimate(scene, contract_id, amendment_no)
        err = _refused(scene, contract_id, "contract_has_estimate")
        assert err.detail == HAS_ESTIMATE_TEXT

    @pytest.mark.parametrize("status", [ImportJobStatus.pending.value, ImportJobStatus.importing.value])
    def test_active_base_job(self, scene, status):
        contract_id = _linked_contract(scene)
        job_id = _add_job(scene, contract_id, status)
        err = _refused(scene, contract_id, "contract_import_active")
        assert str(job_id) in err.detail

    def test_active_amendment_one_job_is_refused_by_the_subject_check(self, scene):
        # Индекс `uq_import_jobs_active_pair` пару (договор, ДС № 1) с парой основной
        # сметы не сводит: отказ даёт только предметная проверка по всем заданиям.
        contract_id = _linked_contract(scene)
        job_id = _add_job(scene, contract_id, ImportJobStatus.parsing.value, amendment_no=1)
        err = _refused(scene, contract_id, "contract_import_active")
        assert str(job_id) in err.detail

    def test_stage_file_is_gone_from_storage(self, scene):
        contract_id = _linked_contract(scene)
        scene.storage.delete(scene.stage_key)
        before = _state(scene)
        with pytest.raises(DomainError) as info:
            _take(scene, contract_id)
        assert (info.value.status_code, info.value.code) == (409, "stage_file_missing")
        assert _state(scene) == before

    def test_member_is_403(self, scene, committing_client):
        from models import UserRole

        contract_id = _linked_contract(scene)
        committing_client.auth_state["role"] = UserRole.member
        before = _state(scene)
        response = committing_client.post(f"/api/v1/contracts/{contract_id}/estimate-from-award")
        assert response.status_code == 403
        assert _state(scene) == before

    def test_route_gives_the_code_of_the_refusal(self, scene, committing_client):
        contract_id = _linked_contract(scene)
        _add_estimate(scene, contract_id)
        response = committing_client.post(f"/api/v1/contracts/{contract_id}/estimate-from-award")
        assert response.status_code == 409
        assert response.json()["detail"] == {"code": "contract_has_estimate", "message": HAS_ESTIMATE_TEXT}

    def test_route_unknown_contract_is_404(self, scene, committing_client):
        assert committing_client.post("/api/v1/contracts/987654/estimate-from-award").status_code == 404


# ---------------------------------------------------------------------------
#  Гонки и хранилище: ключ удаляется при отказе после `storage.save`
# ---------------------------------------------------------------------------

class TestAtomicityAndRaces:
    def test_index_backs_the_subject_check_and_the_new_key_is_removed(self, scene, monkeypatch):
        # Синхронная проверка выключена: активное задание основной сметы тогда видит
        # только индекс `uq_import_jobs_active_pair`. Отказ приходит после `storage.save`
        # — новый ключ обязан быть удалён, задание не создано.
        contract_id = _linked_contract(scene)
        job_id = _add_job(scene, contract_id, ImportJobStatus.pending.value)
        monkeypatch.setattr(crud_contracts, "refuse_if_import_active", lambda db, contract_id: None)
        before = _state(scene)

        with _SaveSpy(scene.storage) as spy, pytest.raises(DomainError) as info:
            _take(scene, contract_id)

        assert (info.value.status_code, info.value.code) == (409, "contract_import_active")
        assert len(spy.calls) == 1, "копия должна быть сохранена до отказа ключа"
        assert _state(scene) == before
        assert job_id in {j[0] for j in _state(scene)[0]}
        assert spy.calls[0][1] not in _files(scene)

    def test_without_the_subject_check_an_amendment_one_job_does_not_stop_the_command(
        self, scene, monkeypatch,
    ):
        # Доказательство, что отказ по ДС № 1 держит именно предметная проверка, а не индекс.
        contract_id = _linked_contract(scene)
        _add_job(scene, contract_id, ImportJobStatus.parsing.value, amendment_no=1)
        monkeypatch.setattr(crud_contracts, "refuse_if_import_active", lambda db, contract_id: None)
        job = _take(scene, contract_id)
        with scene.sf() as db:
            assert db.get(ImportJob, job.id).amendment_no is None

    def test_failure_after_save_removes_the_key_and_rolls_back(self, scene, monkeypatch):
        contract_id = _linked_contract(scene)
        before = _state(scene)

        def broken(_data):
            raise RuntimeError("хеш не посчитался")

        monkeypatch.setattr(crud_awards, "hashlib", SimpleNamespace(sha256=broken))
        with _SaveSpy(scene.storage) as spy, pytest.raises(RuntimeError):
            _take(scene, contract_id)
        assert len(spy.calls) == 1
        assert _state(scene) == before
        monkeypatch.undo()
        with scene.sf() as db:   # сессия откатилась, договор свободен: команда снова проходит
            assert crud_contracts.get_contract_dict(db, contract_id)["can_take_award_kp"] is True

    def test_two_parallel_commands_make_one_job(self, scene):
        contract_id = _linked_contract(scene)
        award_id = _award(scene)
        first_saved, proceed = threading.Event(), threading.Event()
        outcome: dict[str, object] = {}

        def hook():
            # Только первая команда останавливается после сохранения файла — ДО коммита
            # задания, держа замок договора; вторая к этому месту не должна дойти вовсе.
            if threading.current_thread().name == "first":
                first_saved.set()
                proceed.wait(timeout=15)

        def run(name):
            with scene.sf() as db:
                try:
                    outcome[name] = crud_awards.take_award_kp(db, scene.storage, contract_id).id
                except DomainError as exc:
                    outcome[name] = (exc.status_code, exc.code)
                except BaseException as exc:  # noqa: BLE001 — любой иной исход тоже интересен
                    outcome[name] = f"{type(exc).__name__}: {exc}"

        with _SaveSpy(scene.storage, hook) as spy:
            first = threading.Thread(target=run, args=("first",), name="first")
            second = threading.Thread(target=run, args=("second",), name="second")
            first.start()
            assert first_saved.wait(timeout=15), "первая команда не дошла до сохранения копии"
            second.start()
            second.join(timeout=1.5)
            alive_while_first_holds = second.is_alive()
            proceed.set()
            first.join(timeout=20)
            second.join(timeout=20)
            assert not first.is_alive() and not second.is_alive(), "команды не завершились"

        assert alive_while_first_holds, "вторая команда вернулась, не дождавшись первой: замка договора нет"
        assert isinstance(outcome["first"], int), outcome
        assert outcome["second"] == (409, "contract_import_active"), outcome
        # Вторая отказала предметной проверкой, не дойдя до файла: сохранение было одно.
        assert [c[0] for c in spy.calls] == ["first"]
        with scene.sf() as db:
            jobs = db.execute(sa.select(ImportJob).where(ImportJob.source_award_id == award_id)).scalars().all()
            assert [j.id for j in jobs] == [outcome["first"]]
        assert len(_files(scene)) == 2   # файл этапа и копия первой команды


# ---------------------------------------------------------------------------
#  Критерий 11: can_take_award_kp
# ---------------------------------------------------------------------------

def _stage_job_not_done(s, contract_id):
    with s.sf() as db:
        db.execute(sa.update(ImportJob).where(ImportJob.id == s.stage_job_id).values(
            status=ImportJobStatus.error.value,
        ))
        db.commit()


def _unlink(s, contract_id):
    with s.sf() as db:
        db.execute(sa.update(Contract).where(Contract.id == contract_id).values(tender_award_id=None))
        db.commit()


NEGATIVE_CASES = {
    "не привязан": _unlink,
    "отметка закрыта": _close_award,
    "есть смета": lambda s, cid: _add_estimate(s, cid),
    "есть допсоглашение": lambda s, cid: _add_estimate(s, cid, 1),
    "задание основной сметы идёт": lambda s, cid: _add_job(s, cid, ImportJobStatus.matching.value),
    "задание ДС № 1 идёт": lambda s, cid: _add_job(s, cid, ImportJobStatus.parsing.value, amendment_no=1),
    "задание сметы отметки не done": _stage_job_not_done,
}


def _flags(s, contract_id) -> tuple[bool, bool]:
    """`can_take_award_kp` карточки договора и строки карточки объекта."""
    with s.sf() as db:
        in_contract = crud_contracts.get_contract_dict(db, contract_id)["can_take_award_kp"]
        card = crud_object_card.get_object_card(db, s.object_id)
    row = next(c for c in card["contracts"] if c["id"] == contract_id)
    return in_contract, row["can_take_award_kp"]


class TestCanTakeAwardKp:
    def test_true_on_the_full_scene(self, scene):
        contract_id = _linked_contract(scene)
        assert _flags(scene, contract_id) == (True, True)

    @pytest.mark.parametrize("case", sorted(NEGATIVE_CASES))
    def test_false_for_each_condition(self, scene, case):
        contract_id = _linked_contract(scene)
        assert _flags(scene, contract_id) == (True, True)   # предусловие: сцена полная
        NEGATIVE_CASES[case](scene, contract_id)
        assert _flags(scene, contract_id) == (False, False), case

    def test_finished_job_alone_does_not_hide_the_button(self, scene):
        contract_id = _linked_contract(scene)
        _add_job(scene, contract_id, ImportJobStatus.error.value, error_text="e")
        assert _flags(scene, contract_id) == (True, True)

    def test_batch_decides_per_contract(self, scene):
        taken = _linked_contract(scene)
        free = scene.f.ContractFactory.create(object=scene.db.get(ObjectModel, scene.object_id))
        scene.db.commit()
        with scene.sf() as db:
            assert crud_awards.award_kp_available(db, [taken, free.id]) == {taken}
            assert crud_awards.award_kp_available(db, []) == set()
