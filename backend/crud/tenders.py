"""Тендерный контур: тендеры, раунды, участники, решётка, удаления (спека
2026-08-26-tenders-contour-design.md §2.11–§2.13).

Иерархия локов — ОДНА для импорта и всех удалений: tender → rounds по id →
package (§2.11). Удаление раунда и upload берут тендер FOR KEY SHARE; удаление
тендера и участника — FOR UPDATE. `RESTRICT` от пакета требует явного
`DELETE offers` до пакета и до тендера.
"""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import asdict

import sqlalchemy as sa
from sqlalchemy.orm import Session, joinedload

from config import settings
from crud import kp_decisions
from crud import round_unallocated as crud_round_unallocated
from crud.common import (
    DomainError,
    clamp_page,
    iso,
    paginated,
    require_text,
    rollback_on_domain_error,
    translating_integrity,
)
from crud.references import (
    assign_object_class,
    get_work_type,
    lock_object,
    translating_class_fk,
    work_type_ref,
)
from crud.tender_card_money import load_card_money
from crud.tender_participants import participant_no
from models import (
    TERMINAL_IMPORT_JOB_STATUSES,
    Contract,
    Contractor,
    Estimate,
    EstimateCategoryOverride,
    ImportJob,
    ImportJobStatus,
    Lot,
    ObjectModel,
    Offer,
    OfferPackage,
    PositionItem,
    Proposal,
    RateClass,
    Tender,
    TenderAward,
    TenderRound,
    WorkType,
)
from services.import_warnings import grouped_warnings
from services.maintenance import purge_files_best_effort
from services.semantic_cost import event_cap_from
from services.semantic_reconcile import contexts_of_estimates, reconcile_semantic_jobs
from services.tender_card import CardParticipant, CardRound, compute_tender_card
from storage import Storage

log = logging.getLogger(__name__)

#: Sentinel «поле не передано» — тот же приём, что в остальных crud-модулях
#: (`crud/references.py`, `crud/contracts.py`): отличает PATCH без поля от PATCH с null.
UNSET = object()

_TERMINAL = [s.value for s in TERMINAL_IMPORT_JOB_STATUSES]


def _dec(value) -> str | None:
    return None if value is None else str(value)


# ---------------------------------------------------------------------------
#  Чтение
# ---------------------------------------------------------------------------

def get_tender(db: Session, tender_id: int) -> Tender:
    tender = db.get(Tender, tender_id)
    if tender is None:
        raise DomainError(404, f"Тендер {tender_id} не найден.")
    return tender


def get_round(db: Session, tender_id: int, round_id: int) -> TenderRound:
    """Раунд ищется ПАРОЙ (§2.13): чужой тендер в URL — 404, не чужие данные."""
    rnd = db.execute(
        sa.select(TenderRound).where(TenderRound.id == round_id, TenderRound.tender_id == tender_id)
    ).scalar_one_or_none()
    if rnd is None:
        raise DomainError(404, f"Раунд {round_id} тендера {tender_id} не найден.")
    return rnd


def list_tenders(db: Session, *, q: str | None = None, page: int = 1, page_size: int = 20) -> dict:
    page, page_size = clamp_page(page, page_size)
    rounds_count = sa.select(sa.func.count()).where(TenderRound.tender_id == Tender.id).scalar_subquery()
    participants_count = sa.select(sa.func.count()).where(OfferPackage.tender_id == Tender.id).scalar_subquery()
    stmt = (
        sa.select(
            Tender, ObjectModel.title, ObjectModel.rate_class_id, RateClass.title, rounds_count, participants_count, WorkType.id, WorkType.title,
        )
        .join(ObjectModel, ObjectModel.id == Tender.object_id)
        .join(RateClass, RateClass.id == ObjectModel.rate_class_id)
        .outerjoin(WorkType, WorkType.id == Tender.work_type_id)
    )
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(sa.or_(Tender.tender_number.ilike(pattern), Tender.title.ilike(pattern),
                                 ObjectModel.title.ilike(pattern)))
    rows, total = paginated(db, stmt, order_by=(Tender.created_at.desc(), Tender.id.desc()),
                            page=page, page_size=page_size)
    return {
        "items": [
            {
                "id": t.id, "tender_number": t.tender_number, "title": t.title,
                "object_id": t.object_id, "object_title": object_title,
                "rate_class_id": rate_class_id, "rate_class_title": rate_class_title,
                "rounds_count": rounds, "participants_count": participants,
                "work_type": None if work_type_id is None else {"id": work_type_id, "title": work_type_title},
                "created_at": iso(t.created_at),
            }
            for t, object_title, rate_class_id, rate_class_title, rounds, participants, work_type_id, work_type_title in rows
        ],
        "total": total, "page": page, "page_size": page_size,
    }


def round_estimate_ids(db: Session, round_id: int) -> list[int]:
    """Все сметы раунда — offer-owned и baseline. Публичная: роутер загрузки
    решает по ней «есть ли что заменять» (задача 8)."""
    offer_ids = sa.select(Offer.id).where(Offer.round_id == round_id)
    return list(db.execute(
        sa.select(Estimate.id).where(sa.or_(Estimate.round_id == round_id, Estimate.offer_id.in_(offer_ids)))
    ).scalars())


def current_round_job(db: Session, round_id: int) -> ImportJob | None:
    """Текущий job раунда (§2.12): done, число смет раунда с этим job равно
    estimates_created, других смет у раунда нет. После удаления участника
    набор неполон — job перестаёт быть текущим, и тот же файл требует replace."""
    estimate_ids = round_estimate_ids(db, round_id)
    if not estimate_ids:
        return None
    rows = db.execute(
        sa.select(Estimate.import_job_id, sa.func.count()).where(Estimate.id.in_(estimate_ids))
        .group_by(Estimate.import_job_id)
    ).all()
    if len(rows) != 1:
        return None
    job_id, count = rows[0]
    if job_id is None:
        return None
    job = db.get(ImportJob, job_id)
    if job is None or job.status != ImportJobStatus.done.value or job.estimates_created != count:
        return None
    return job


def active_round_job(db: Session, round_id: int) -> ImportJob | None:
    return db.execute(
        sa.select(ImportJob).where(ImportJob.round_id == round_id, ImportJob.status.notin_(_TERMINAL))
        .order_by(ImportJob.id).limit(1)
    ).scalar_one_or_none()


def get_tender_card(db: Session, tender_id: int) -> dict:
    tender = db.execute(
        sa.select(Tender).options(joinedload(Tender.object).joinedload(ObjectModel.rate_class))
        .where(Tender.id == tender_id)
    ).scalar_one_or_none()
    if tender is None:
        raise DomainError(404, f"Тендер {tender_id} не найден.")

    rounds = db.execute(sa.select(TenderRound).where(TenderRound.tender_id == tender_id)
                        .order_by(TenderRound.stage_no)).scalars().all()
    participants = db.execute(
        sa.select(OfferPackage, Contractor, participant_no())
        .join(Contractor, Contractor.id == OfferPackage.contractor_id)
        .where(OfferPackage.tender_id == tender_id).order_by(Contractor.title)
    ).all()
    packages = [(package, contractor) for package, contractor, _ in participants]
    offers = db.execute(
        sa.select(Offer, Estimate.id).outerjoin(Estimate, Estimate.offer_id == Offer.id)
        .where(Offer.tender_id == tender_id)
    ).all()
    offer_by_cell = {(o.round_id, o.package_id): (o.id, estimate_id) for o, estimate_id in offers}

    rounds_out = []
    for rnd in rounds:
        latest = db.execute(sa.select(ImportJob).where(ImportJob.round_id == rnd.id)
                            .order_by(ImportJob.id.desc()).limit(1)).scalar_one_or_none()
        current = current_round_job(db, rnd.id)
        baseline_id = db.execute(sa.select(Estimate.id).where(Estimate.round_id == rnd.id)).scalar_one_or_none()
        rounds_out.append({
            "id": rnd.id, "stage_no": rnd.stage_no, "label": rnd.label, "held_on": iso(rnd.held_on),
            "latest_job": _job_brief(latest) if latest else None,
            "current_job_id": current.id if current else None,
            "baseline_estimate_id": baseline_id,
            # Спека этапного разноса §2.6: тем же агрегатором, что GET
            # …/unallocated; null — у раунда нет offer-смет.
            "unallocated_pending_sections": crud_round_unallocated.pending_sections_count(db, rnd.id),
        })

    # Локальный импорт: `crud.tender_awards` сам зависит от этого модуля.
    from crud.tender_awards import award_card_fragment

    baseline_ids = [r["baseline_estimate_id"] for r in rounds_out if r["baseline_estimate_id"] is not None]
    money = load_card_money(db, [eid for _, eid in offer_by_cell.values() if eid is not None] + baseline_ids)
    fragment = award_card_fragment(db, tender_id)
    award = fragment["award"]
    result = compute_tender_card(
        [CardRound(rnd["id"], rnd["stage_no"], money.get(rnd["baseline_estimate_id"])) for rnd in rounds_out],
        [CardParticipant(package.id, no) for package, _, no in participants],
        {key: money[eid] for key, (_, eid) in offer_by_cell.items() if eid is not None},
        None if award is None else (award["round_id"], award["package_id"]),
    )

    for rnd in rounds_out:
        baseline = money.get(rnd["baseline_estimate_id"])
        rnd["baseline_total_including_vat"] = None if baseline is None else _dec(baseline.file_total)
        rnd["baseline_total"] = result.baseline_totals[rnd["id"]]

    cells = []
    for rnd in rounds:
        for package, _ in packages:
            offer_id, estimate_id = offer_by_cell.get((rnd.id, package.id), (None, None))
            cells.append({
                "round_id": rnd.id, "package_id": package.id,
                "offer_id": offer_id, "estimate_id": estimate_id,
                "total_including_vat": None if estimate_id is None else _dec(money[estimate_id].file_total),
                **result.cells[(rnd.id, package.id)],
            })

    return {
        "id": tender.id, "tender_number": tender.tender_number, "title": tender.title, "notes": tender.notes,
        "object_id": tender.object_id, "object_title": tender.object.title, "object_address": tender.object.address,
        "rate_class_id": tender.object.rate_class_id, "rate_class_title": tender.object.rate_class.title,
        "work_type": work_type_ref(db.get(WorkType, tender.work_type_id) if tender.work_type_id is not None else None),
        "created_at": iso(tender.created_at),
        "rounds": rounds_out,
        "participants": [
            {"package_id": p.id, "contractor_id": c.id, "title": c.title, "inn": c.inn, **result.participants[p.id]}
            for p, c in packages
        ],
        "cells": cells,
        "verdict": result.verdict,
        **fragment,
    }


def _job_brief(job: ImportJob) -> dict:
    return {"id": job.id, "status": job.status, "filename": job.filename,
            "finished_at": iso(job.finished_at), "created_at": iso(job.created_at)}


def _warning_groups(warnings: list[str]) -> list[dict]:
    return [{"group": group, "items": [asdict(item) for item in items]}
            for group, items in grouped_warnings(warnings)]


def list_round_import_jobs(db: Session, tender_id: int, round_id: int) -> list[dict]:
    get_round(db, tender_id, round_id)
    current = current_round_job(db, round_id)
    jobs = db.execute(sa.select(ImportJob).where(ImportJob.round_id == round_id)
                      .order_by(ImportJob.id.desc())).scalars().all()
    out = []
    for job in jobs:
        estimate_ids = list(db.execute(sa.select(Estimate.id).where(Estimate.import_job_id == job.id)
                                       .order_by(Estimate.id)).scalars())
        out.append({
            "id": job.id, "owner_type": "round", "tender_id": tender_id, "round_id": round_id,
            "filename": job.filename, "file_sha256": job.file_sha256, "status": job.status,
            "error_text": job.error_text, "warnings": job.warnings,
            "warning_groups": _warning_groups(job.warnings),
            "counters": {
                "positions_total": job.positions_total, "matched_cache": job.matched_cache,
                "matched_exact": job.matched_exact, "matched_nonposition": job.matched_nonposition,
                "to_review": job.to_review,
            },
            "estimate_ids": estimate_ids, "estimates_created": job.estimates_created,
            "is_current": current is not None and current.id == job.id,
            "created_at": iso(job.created_at), "started_at": iso(job.started_at), "finished_at": iso(job.finished_at),
        })
    return out


# ---------------------------------------------------------------------------
#  Создание и правка
# ---------------------------------------------------------------------------

def create_tender(db: Session, *, object_id: int, title: str, tender_number: str,
                  notes: str | None, work_type_id: int, object_rate_class_id: int | None = None) -> dict:
    """Создать тендер. Правила `object_rate_class_id` — как у договора (`create_contract`):
    объект `FOR UPDATE`, класс бесклассовому объекту задаётся той же транзакцией (спека
    «Класс — свойство объекта» §3.3)."""
    with rollback_on_domain_error(db):
        obj = lock_object(db, object_id)
        get_work_type(db, work_type_id)
        with translating_class_fk(db, object_rate_class_id):
            assign_object_class(db, obj, object_rate_class_id)
            tender = Tender(
                object_id=object_id, title=require_text(title, "Предмет торга"),
                tender_number=require_text(tender_number, "Номер тендера"),
                notes=(notes or None), work_type_id=work_type_id,
            )
            db.add(tender)
            with translating_integrity(db, {"uq_tenders_tender_number": "Тендер с таким номером уже есть."}):
                db.commit()
    log.info("tender_created id=%s", tender.id)
    return get_tender_card(db, tender.id)


def set_tender_work_type(db: Session, tender: Tender, work_type_id: int) -> None:
    """Вид работ тендера и всех договоров по любой его отметке — одной транзакцией.

    Тендер уже взят `FOR UPDATE` вызывающим; договоры берутся `FOR UPDATE` по `id`
    (порядок «тендер → договор», спека «Объект первым» §3.3) и перечитываются:
    договор, отвязанный параллельной командой, после ожидания замка выпадает из
    выборки и вид не получает. Пишется только после всех замков."""
    linked = db.execute(
        sa.select(Contract)
        .where(Contract.tender_award_id.in_(sa.select(TenderAward.id).where(TenderAward.tender_id == tender.id)))
        .order_by(Contract.id).with_for_update().execution_options(populate_existing=True)
    ).scalars().all()
    tender.work_type_id = work_type_id
    for contract in linked:
        contract.work_type_id = work_type_id


def update_tender(db: Session, tender_id: int, *, title=UNSET, notes=UNSET, work_type_id=UNSET) -> dict:
    """Правка предмета, примечания и вида работ. Вид — только со всеми замками:
    тендер `FOR UPDATE`, затем его привязанные договоры (`set_tender_work_type`);
    правка без вида замков не берёт, и у тендера без вида (старого) она проходит,
    вид остаётся пустым."""
    tender = get_tender(db, tender_id) if work_type_id is UNSET else _lock_tender(db, tender_id, exclusive=True)
    with rollback_on_domain_error(db):
        if work_type_id is not UNSET:
            get_work_type(db, work_type_id)
            set_tender_work_type(db, tender, work_type_id)
        if title is not UNSET:
            tender.title = require_text(title, "Предмет торга")
        if notes is not UNSET:
            tender.notes = notes or None
    db.commit()
    return get_tender_card(db, tender_id)


def create_round(db: Session, tender_id: int, *, stage_no: int, label: str | None, held_on) -> dict:
    # Тендер FOR UPDATE до проверки отметки: без замка проверка и вставка
    # разошлись бы с параллельной отметкой победителя (спека Б2 §2.4).
    from crud.tender_awards import refuse_if_active_award

    _lock_tender(db, tender_id, exclusive=True)
    if stage_no <= 0:
        raise DomainError(422, "Номер этапа нумеруется с 1.")
    refuse_if_active_award(db, tender_id)
    rnd = TenderRound(tender_id=tender_id, stage_no=stage_no, label=label or None, held_on=held_on)
    db.add(rnd)
    with translating_integrity(db, {"uq_tender_rounds_tender_stage": "Этап с таким номером в этом тендере уже есть."}):
        db.commit()
    return get_tender_card(db, tender_id)


def update_round(db: Session, tender_id: int, round_id: int, *, label=UNSET, held_on=UNSET) -> dict:
    rnd = get_round(db, tender_id, round_id)
    if label is not UNSET:
        rnd.label = label or None
    if held_on is not UNSET:
        rnd.held_on = held_on
    db.commit()
    return get_tender_card(db, tender_id)


# ---------------------------------------------------------------------------
#  Удаления — команды с локами по иерархии tender → rounds → package
# ---------------------------------------------------------------------------

def _lock_tender(db: Session, tender_id: int, *, exclusive: bool) -> Tender:
    stmt = sa.select(Tender).where(Tender.id == tender_id).execution_options(populate_existing=True)
    stmt = stmt.with_for_update() if exclusive else stmt.with_for_update(key_share=True)
    tender = db.execute(stmt).scalar_one_or_none()
    if tender is None:
        raise DomainError(404, f"Тендер {tender_id} не найден.")
    return tender


def _lock_rounds(db: Session, tender_id: int) -> list[int]:
    return list(db.execute(
        sa.select(TenderRound.id).where(TenderRound.tender_id == tender_id).order_by(TenderRound.id).with_for_update()
    ).scalars())


def _refuse_if_active(db: Session, round_ids: list[int]) -> None:
    if not round_ids:
        return
    active = db.execute(
        sa.select(ImportJob.id, ImportJob.status).where(ImportJob.round_id.in_(round_ids), ImportJob.status.notin_(_TERMINAL))
        .order_by(ImportJob.id).limit(1)
    ).first()
    if active is not None:
        raise DomainError(
            409, f"Импорт раунда выполняется (задание {active.id}, статус «{active.status}»). "
            "Дождитесь завершения и повторите.",
            code="active_import", context={"job_id": active.id},
        )


def _estimate_ids_of_rounds(db: Session, round_ids: list[int]) -> list[int]:
    """Сметы раундов (round-owned и offer-owned) — их каскад уносит членства."""
    if not round_ids:
        return []
    offer_ids = sa.select(Offer.id).where(Offer.round_id.in_(round_ids))
    return list(db.execute(
        sa.select(Estimate.id).where(
            sa.or_(Estimate.round_id.in_(round_ids), Estimate.offer_id.in_(offer_ids))
        )
    ).scalars())


def _reconcile_after_delete(db: Session, affected_contexts: set[int]) -> None:
    """Сверка очереди семантических предложений в транзакции удаления, ДО
    коммита (спека §2.7): контекст, опустевший от каскада, теряет задания."""
    reconcile_semantic_jobs(db, affected_contexts, cap=event_cap_from(settings), source="operation")


def delete_round(db: Session, tender_id: int, round_id: int) -> list[str]:
    """tender FOR KEY SHARE → round FOR UPDATE; каскад уносит сметы и jobs раунда."""
    _lock_tender(db, tender_id, exclusive=False)
    rnd = db.execute(
        sa.select(TenderRound).where(TenderRound.id == round_id, TenderRound.tender_id == tender_id).with_for_update()
    ).scalar_one_or_none()
    if rnd is None:
        raise DomainError(404, f"Раунд {round_id} тендера {tender_id} не найден.")
    _refuse_if_active(db, [round_id])
    # Локальный импорт: `crud.tender_awards` сам зависит от этого модуля.
    from crud import tender_awards
    tender_awards.refuse_if_round_has_award(db, round_id, stage_no=rnd.stage_no, action="delete")
    file_keys = list(db.execute(sa.select(ImportJob.file_key).where(ImportJob.round_id == round_id).order_by(ImportJob.id)).scalars())
    file_keys += kp_decisions.sent_file_keys(db, round_id=round_id)
    affected_contexts = contexts_of_estimates(db, _estimate_ids_of_rounds(db, [round_id]))
    # Ключ — страховка: отметка, поставленная мимо проверки, роняет каскад на офертах.
    with translating_integrity(db, {"fk_tender_awards_offer": tender_awards.stage_has_award_refusal("delete")}):
        db.execute(sa.delete(TenderRound).where(TenderRound.id == round_id))
        _reconcile_after_delete(db, affected_contexts)
        db.commit()
    log.info("tender_round_deleted tender=%s round=%s files=%d", tender_id, round_id, len(file_keys))
    return file_keys


def delete_tender(db: Session, tender_id: int) -> list[str]:
    """tender FOR UPDATE → все раунды по id → проверка договора по отметкам
    (`tender_has_contract`) → явный DELETE tender_awards → явный DELETE offers →
    тендер (каскад). Отметки удаляются ДО оферт — порядок несущий."""
    _lock_tender(db, tender_id, exclusive=True)
    round_ids = _lock_rounds(db, tender_id)
    _refuse_if_active(db, round_ids)
    from crud import tender_awards
    number = tender_awards.awards_have_contract(db, tender_id)
    if number is not None:
        code, text = tender_awards.tender_has_contract_refusal(number)
        raise DomainError(409, text, code=code)
    file_keys = list(db.execute(sa.select(ImportJob.file_key).where(ImportJob.round_id.in_(round_ids)).order_by(ImportJob.id)).scalars()) if round_ids else []
    file_keys += kp_decisions.sent_file_keys(db, tender_id=tender_id)
    affected_contexts = contexts_of_estimates(db, _estimate_ids_of_rounds(db, round_ids))
    # Порядок НЕСУЩИЙ: `DELETE tender_awards` идёт ДО `DELETE offers`.
    # `fk_tender_awards_offer` — RESTRICT, и без явного удаления отметок
    # явный `DELETE offers` ниже падает на тендере с историей отметок (сам
    # плоский каскад тендера проходит: отметки уходят вместе с ним). Договоров по отметкам здесь уже нет (проверка выше), так что
    # `fk_contracts_tender_award` не мешает. Ключ договора — страховка гонки.
    #
    # `DELETE offers` — НЕ load-bearing для fk_offers_package: ветка tender_rounds
    # уносит все offers каскадом (fk_offers_round ON DELETE CASCADE) раньше, чем
    # ветка offer_packages вообще может дойти до RESTRICT — без этой строки ни
    # один тест не краснеет. Она здесь, чтобы удаление тендера не зависело от
    # того, в каком порядке Postgres пойдёт по двум веткам каскада одного DELETE.
    with translating_integrity(db, {"fk_contracts_tender_award": tender_awards.tender_has_contract_refusal()}):
        db.execute(sa.delete(TenderAward).where(TenderAward.tender_id == tender_id))
        db.execute(sa.delete(Offer).where(Offer.tender_id == tender_id))
        db.execute(sa.delete(Tender).where(Tender.id == tender_id))
        _reconcile_after_delete(db, affected_contexts)
        db.commit()
    log.info("tender_deleted id=%s files=%d", tender_id, len(file_keys))
    return file_keys


def _participant_composition(db: Session, package_id: int) -> dict:
    offer_ids = list(db.execute(sa.select(Offer.id).where(Offer.package_id == package_id).order_by(Offer.id)).scalars())
    estimate_ids = list(db.execute(sa.select(Estimate.id).where(Estimate.offer_id.in_(offer_ids)).order_by(Estimate.id)).scalars()) if offer_ids else []
    positions = db.execute(
        sa.select(sa.func.count()).select_from(PositionItem).join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id).where(Lot.estimate_id.in_(estimate_ids))
    ).scalar_one() if estimate_ids else 0
    overrides = db.execute(
        sa.select(sa.func.count()).select_from(EstimateCategoryOverride)
        .join(PositionItem, PositionItem.id == EstimateCategoryOverride.position_item_id)
        .join(Proposal, Proposal.id == PositionItem.proposal_id).join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id.in_(estimate_ids))
    ).scalar_one() if estimate_ids else 0
    decisions = kp_decisions.count_package_decisions(db, package_id).total
    sent_files = len(kp_decisions.sent_file_keys(db, package_id=package_id))
    token = hashlib.sha256(json.dumps(
        {"offers": offer_ids, "estimates": estimate_ids, "positions": positions, "overrides": overrides,
         "decisions": decisions, "sent_files": sent_files},
        sort_keys=True,
    ).encode()).hexdigest()
    return {
        "rounds_count": len(offer_ids), "estimates_count": len(estimate_ids),
        "positions_count": positions, "overrides_count": overrides,
        "decisions_count": decisions, "sent_files_count": sent_files, "confirmation_token": token,
    }


def _refuse_if_package_has_award(db: Session, package: OfferPackage) -> None:
    from crud import tender_awards
    title = db.execute(sa.select(Contractor.title).where(Contractor.id == package.contractor_id)).scalar_one()
    tender_awards.refuse_if_package_has_award(db, package.id, title=title)


def participant_deletion_preview(db: Session, tender_id: int, package_id: int) -> dict:
    get_tender(db, tender_id)
    package = db.execute(sa.select(OfferPackage).where(OfferPackage.id == package_id, OfferPackage.tender_id == tender_id)).scalar_one_or_none()
    if package is None:
        raise DomainError(404, f"Участник {package_id} тендера {tender_id} не найден.")
    _refuse_if_package_has_award(db, package)
    return _participant_composition(db, package_id)


def delete_participant(
    db: Session, tender_id: int, package_id: int, *, confirmation_token: str | None, storage: Storage | None = None
) -> None:
    """«Удалить участника и его материализованные предложения; исходные файлы
    и результаты разбора сохраняются» (§2.11). Файлы отправленных подрядчику
    удаляются с носителя после коммита (спека 4б §2.10); без `storage` носитель
    не трогается — для вызовов, которым файлы не нужны.

    tender FOR UPDATE → раунды по id → package FOR UPDATE → пересчёт состава →
    token совпал → явный DELETE offers → DELETE package. Несовпадение — 409 с
    ОБНОВЛЁННЫМ preview, ничего не удалено.
    """
    _lock_tender(db, tender_id, exclusive=True)
    round_ids = _lock_rounds(db, tender_id)
    package = db.execute(
        sa.select(OfferPackage).where(OfferPackage.id == package_id, OfferPackage.tender_id == tender_id).with_for_update()
    ).scalar_one_or_none()
    if package is None:
        raise DomainError(404, f"Участник {package_id} тендера {tender_id} не найден.")
    _refuse_if_active(db, round_ids)
    _refuse_if_package_has_award(db, package)
    composition = _participant_composition(db, package_id)
    if confirmation_token != composition["confirmation_token"]:
        # Ничего не менялось выше этой строки — только SELECT/FOR UPDATE, писать
        # нечего, откатывать нечего. `db.rollback()` здесь был бы ЛИШНИМ: он снёс
        # бы не только эти локи, но и любую несвязанную работу, уже накопленную в
        # той же транзакции вызывающего (в проде — редко, в тесте на одной
        # долгоживущей сессии — весь корпус решётки, заведённый до вызова).
        raise DomainError(
            409, "Удаление участника требует подтверждения состава: будут удалены предложения "
            f"в раундах — {composition['rounds_count']}, смет — {composition['estimates_count']}, "
            f"позиций — {composition['positions_count']}, ручных решений — {composition['overrides_count']}, "
            f"решений по строкам КП — {composition['decisions_count']}, "
            f"отправленных файлов — {composition['sent_files_count']}. "
            "Исходные файлы и результаты разбора сохраняются.",
            code="confirmation_required", context=composition,
        )
    package_estimate_ids = list(db.execute(
        sa.select(Estimate.id).where(Estimate.offer_id.in_(sa.select(Offer.id).where(Offer.package_id == package_id)))
    ).scalars())
    affected_contexts = contexts_of_estimates(db, package_estimate_ids)
    # Ключи — до удаления оферт: записи отправленных уходят с ними каскадом.
    sent_keys = kp_decisions.sent_file_keys(db, package_id=package_id)
    from crud import tender_awards
    # Ключ — страховка: отметка, поставленная мимо проверки, роняет удаление оферт.
    with translating_integrity(db, {"fk_tender_awards_offer": tender_awards.participant_has_award_refusal()}):
        db.execute(sa.delete(Offer).where(Offer.package_id == package_id))
        db.execute(sa.delete(OfferPackage).where(OfferPackage.id == package_id))
        _reconcile_after_delete(db, affected_contexts)
        db.commit()
    log.info("tender_participant_deleted tender=%s package=%s estimates=%d",
             tender_id, package_id, composition["estimates_count"])
    if storage is not None:
        purge_files_best_effort(storage, sent_keys, context=f"Удаление участника {package_id} тендера {tender_id}")
