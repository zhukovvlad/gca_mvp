"""Карточка объекта: запись, тендеры и договоры одним ответом (спека «Объект
первым» §3.4).

Запросов — фиксированное число, не зависящее от числа тендеров и договоров (тест
считает): объект, тендеры, отметки тендеров, договоры, `can_take_award_kp` пачкой,
последнее задание импорта договоров без смет. Состояние тендера — чистая функция
`tender_state` по отметкам и последнему этапу.
"""
from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.orm import Session

from crud.common import iso
from crud.references import get_object_dict, work_type_ref
from crud.tender_awards import award_kp_available
from models import (
    Contract,
    Contractor,
    Estimate,
    ImportJob,
    Offer,
    RateClass,
    Tender,
    TenderAward,
    TenderRound,
    WorkType,
)


def tender_state(
    awards: list[TenderAward], last_stage_no: int | None,
) -> tuple[str, TenderAward | None, list[TenderAward]]:
    """Состояние тендера по отметкам (спека §3.4): `(state, award, history)`.

    У каждой отметки читается `stage_no` — номер этапа её оферты (загрузчик
    карточки выставляет его на экземпляре; в таблице отметки колонки нет).

    * `"awarded"` — есть действующая отметка (`not_concluded_on IS NULL`; по правилам
      Б2 она на последнем этапе); она и есть `award`;
    * иначе `"not_concluded"` — на последнем этапе есть закрытые отметки; `award` —
      последняя по `awarded_at` из них;
    * иначе `"running"`, `award` — `None`.

    `history` — все прочие отметки по `awarded_at` (все они закрыты). Чистая:
    ничего не читает из базы."""
    active = next((a for a in awards if a.not_concluded_on is None), None)
    closed = sorted((a for a in awards if a.not_concluded_on is not None), key=lambda a: (a.awarded_at, a.id))
    if active is not None:
        return "awarded", active, closed
    final_closed = [a for a in closed if last_stage_no is not None and a.stage_no == last_stage_no]
    if final_closed:
        decisive = final_closed[-1]
        return "not_concluded", decisive, [a for a in closed if a is not decisive]
    return "running", None, closed


def _tender_rows(db: Session, object_id: int) -> list:
    rounds_count = (
        sa.select(sa.func.count()).where(TenderRound.tender_id == Tender.id).scalar_subquery()
    )
    last_stage_no = (
        sa.select(sa.func.max(TenderRound.stage_no)).where(TenderRound.tender_id == Tender.id).scalar_subquery()
    )
    return db.execute(
        sa.select(Tender, WorkType, rounds_count, last_stage_no)
        .outerjoin(WorkType, WorkType.id == Tender.work_type_id)
        .where(Tender.object_id == object_id)
        .order_by(Tender.created_at, Tender.id)
    ).all()


def _awards_of(db: Session, tender_ids: list[int]) -> dict[int, list[TenderAward]]:
    """Отметки тендеров одним запросом; на каждой — `stage_no`, `contractor_title`
    и `contract_id` (привязанный договор)."""
    rows = db.execute(
        sa.select(TenderAward, TenderRound.stage_no, Contractor.title, Contract.id)
        .join(Offer, Offer.id == TenderAward.offer_id)
        .join(TenderRound, TenderRound.id == Offer.round_id)
        .join(Contractor, Contractor.id == TenderAward.contractor_id)
        .outerjoin(Contract, Contract.tender_award_id == TenderAward.id)
        .where(TenderAward.tender_id.in_(tender_ids or [-1]))
        .order_by(TenderAward.awarded_at, TenderAward.id)
    ).all()
    by_tender: dict[int, list[TenderAward]] = {}
    for award, stage_no, contractor_title, contract_id in rows:
        award.stage_no = stage_no
        award.contractor_title = contractor_title
        award.contract_id = contract_id
        by_tender.setdefault(award.tender_id, []).append(award)
    return by_tender


def _award_json(a: TenderAward) -> dict:
    return {
        "id": a.id, "stage_no": a.stage_no, "contractor_title": a.contractor_title,
        "awarded_at": iso(a.awarded_at), "not_concluded_on": iso(a.not_concluded_on),
        "contract_id": a.contract_id,
    }


def _history_json(a: TenderAward) -> dict:
    return {
        "stage_no": a.stage_no, "contractor_title": a.contractor_title,
        "not_concluded_on": iso(a.not_concluded_on),
    }


def _tenders(db: Session, object_id: int) -> list[dict]:
    rows = _tender_rows(db, object_id)
    awards = _awards_of(db, [t.id for t, *_ in rows])
    out = []
    for tender, work_type, rounds_count, last_stage_no in rows:
        state, award, history = tender_state(awards.get(tender.id, []), last_stage_no)
        out.append({
            "id": tender.id, "tender_number": tender.tender_number, "title": tender.title,
            "work_type": work_type_ref(work_type), "rounds_count": rounds_count,
            "last_stage_no": last_stage_no, "state": state,
            "award": None if award is None else _award_json(award),
            "history": [_history_json(a) for a in history],
            "created_at": iso(tender.created_at),
        })
    return out


def _last_jobs(db: Session, contract_ids: list[int]) -> dict[int, dict]:
    """Последнее по `created_at` задание импорта каждого из договоров, одним запросом."""
    rows = db.execute(
        sa.select(ImportJob.contract_id, ImportJob.id, ImportJob.status, ImportJob.error_text)
        .where(ImportJob.contract_id.in_(contract_ids or [-1]))
        .distinct(ImportJob.contract_id)
        .order_by(ImportJob.contract_id, ImportJob.created_at.desc(), ImportJob.id.desc())
    ).all()
    return {cid: {"id": jid, "status": status, "error_text": error_text} for cid, jid, status, error_text in rows}


def _contracts(db: Session, object_id: int) -> list[dict]:
    estimates_count = (
        sa.select(sa.func.count()).where(Estimate.contract_id == Contract.id).scalar_subquery()
    )
    rows = db.execute(
        sa.select(
            Contract, Contractor.title, RateClass.title, WorkType, TenderAward.tender_id, estimates_count,
        )
        .join(Contractor, Contractor.id == Contract.contractor_id)
        .join(RateClass, RateClass.id == Contract.rate_class_id)
        .outerjoin(WorkType, WorkType.id == Contract.work_type_id)
        .outerjoin(TenderAward, TenderAward.id == Contract.tender_award_id)
        .where(Contract.object_id == object_id)
        .order_by(Contract.signed_date, Contract.id)
    ).all()
    ids = [c.id for c, *_ in rows]
    can_take = award_kp_available(db, ids)
    jobs = _last_jobs(db, [c.id for c, *_, count in rows if count == 0])
    return [
        {
            "id": c.id, "contract_number": c.contract_number, "title": c.title,
            "contractor_title": contractor_title, "total_amount": c.total_amount,
            "rate_class_title": rate_class_title, "signed_date": iso(c.signed_date),
            "work_type": work_type_ref(work_type), "tender_id": tender_id,
            "award_id": c.tender_award_id, "estimates_count": count,
            "can_take_award_kp": c.id in can_take,
            "import_job": jobs.get(c.id) if count == 0 else None,
        }
        for c, contractor_title, rate_class_title, work_type, tender_id, count in rows
    ]


def get_object_card(db: Session, object_id: int) -> dict:
    """`{object, tenders, contracts}`; несуществующий объект — 404 (из `get_object_dict`)."""
    obj = get_object_dict(db, object_id)
    return {"object": obj, "tenders": _tenders(db, object_id), "contracts": _contracts(db, object_id)}
