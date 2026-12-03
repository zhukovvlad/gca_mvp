"""CRUD договоров генподряда (AGENTS.md §4, §7.1).

Карточка договора — **источник истины при импорте** (§3): объект, подрядчик и
реквизиты не апсертятся из XLSX, а берутся отсюда. Поэтому здесь же живут два
смысловых правила, которых нет в схеме:

* **Класс договора — класс его объекта** (спека «Класс — свойство объекта»): у договора
  своего класса нет. Создание договора может задать класс бесклассовому объекту
  (`object_rate_class_id`); замки — «договор → объект → класс» (`crud/references.py`).
* **Удаление договора каскадное и необратимое** (спека 2026-08-16): вместе с
  договором уходят его сметы, задания импорта и файлы. Прежнее правило «задания
  импорта не удаляются никогда» сужено: аудит защищает от подмены сметы в живом
  договоре, а не от удаления самого договора владельцем данных (`AGENTS.md` §5).

Права: чтение — любому аутентифицированному, изменение — `admin` (решение фазы 5
§6.2, согласовано с пользователем).
"""
from __future__ import annotations

import datetime as dt
import logging
from collections.abc import Sequence
from decimal import Decimal
from typing import Literal

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import settings
from crud.common import (
    DomainError,
    clamp_page,
    iso,
    paginated,
    require_text,
    rollback_on_domain_error,
    translating_integrity,
)
from crud.contract_amount import (
    CONTRACT_AMOUNT_FROM_ESTIMATE,
    estimate_amount,
    lock_contract_for_amount,
)
from crud.references import (
    OBJECT_CLASS_REQUIRED,
    assign_object_class,
    get_work_type,
    lock_object,
    translating_class_fk,
)
from models import (
    TERMINAL_IMPORT_JOB_STATUSES,
    Contract,
    Contractor,
    Estimate,
    EstimateCategoryOverride,
    ImportJob,
    Lot,
    ObjectModel,
    Offer,
    PositionItem,
    Proposal,
    RateClass,
    Tender,
    TenderAward,
    TenderRound,
    WorkType,
)
from services.import_owners import kp_copy_of
from services.semantic_cost import event_cap_from
from services.semantic_reconcile import contexts_of_estimates, reconcile_semantic_jobs

log = logging.getLogger(__name__)

_UNIQUE_MESSAGES = {
    "uq_contracts_contract_number": "Договор с таким номером уже есть.",
}

#: Происхождение основной сметы связанного договора (спека Б2 §2.6): отсутствие
#: основания и «сметы пока нет» — разные состояния, одним значением не сливаются.
EstimateOrigin = Literal["from_offer", "uploaded_separately", "no_estimate"]

#: Тексты ключей-страховок связанного договора — без подстановок (спека Б2 §2.7).
_PARTIES_LOCKED_CODE = "contract_parties_locked"
_PARTIES_LOCKED_KEY_TEXT = (
    "Нельзя: договор заключён по тендеру, объект и подрядчик берутся из тендера. Чтобы их изменить, "
    "сначала отвяжите договор от тендера (договор, созданный из КП, не отвязывается — если победитель "
    "не тот, его удаляют)."
)
_ESTIMATE_IS_COPY_CODE = "contract_estimate_is_copy"
_ESTIMATE_IS_COPY_TEXT = (
    "Нельзя: смета договора — копия КП победителя этого тендера. Если победитель не тот, удалите "
    "договор вместе со сметой; если загрузили подписанную смету вместо копии, отвязка станет доступна."
)

UNSET = object()


def _contract_row_dict(
    contract: Contract,
    object_title: str,
    contractor_title: str,
    rate_class_id: int,
    rate_class_title: str,
    estimates_count: int,
    work_type_id: int | None,
    work_type_title: str | None,
) -> dict:
    """Договор для списка: без вложенных сущностей, но с их названиями."""
    return {
        "id": contract.id,
        "contract_number": contract.contract_number,
        "title": contract.title,
        "object_id": contract.object_id,
        "object_title": object_title,
        "contractor_id": contract.contractor_id,
        "contractor_title": contractor_title,
        "rate_class_id": rate_class_id,
        "rate_class_title": rate_class_title,
        "signer": contract.signer,
        "signed_date": iso(contract.signed_date),
        "total_amount": contract.total_amount,
        "estimates_count": estimates_count,
        "work_type": None if work_type_id is None else {"id": work_type_id, "title": work_type_title},
        "created_at": iso(contract.created_at),
        "updated_at": iso(contract.updated_at),
    }


def _contracts_select():
    """Договор + названия связанных сущностей + число смет.

    Класс — класс ОБЪЕКТА договора (`objects.rate_class_id`), у договора своего
    класса нет. Join-ы внутренние: договор без объекта или подрядчика не существует,
    а договор объекта без класса не создаётся (инвариант «Класс — свойство объекта»). Вид работ необязателен у
    договоров до фичи «Объект первым» — join внешний.
    """
    estimates_count = (
        sa.select(sa.func.count())
        .where(Estimate.contract_id == Contract.id)
        .scalar_subquery()
    )
    return (
        sa.select(
            Contract, ObjectModel.title, Contractor.title, ObjectModel.rate_class_id, RateClass.title,
            estimates_count,
            WorkType.id, WorkType.title,
        )
        .join(ObjectModel, ObjectModel.id == Contract.object_id)
        .join(Contractor, Contractor.id == Contract.contractor_id)
        .join(RateClass, RateClass.id == ObjectModel.rate_class_id)
        .outerjoin(WorkType, WorkType.id == Contract.work_type_id)
    )


#: Порядок списка договоров: свежие сверху, `id` — тай-брейк. Объявлен здесь
#: ОДИН раз, потому что его же обязано давать сравнение (спека сравнения §2.1,
#: DoD 3): две копии «signed_date DESC, id DESC» разъехались бы при первой правке.
CONTRACT_LIST_ORDER = (Contract.signed_date.desc(), Contract.id.desc())


def normalized_search_term(q: str | None) -> str | None:
    """`q` в том виде, в каком фильтр его ПРИМЕНЯЕТ: `None`, если искать нечего.

    Вынесено ОДНОЙ функцией, потому что «задан ли фильтр» спрашивают в двух
    местах: здесь его применяют, а `crud.comparison.resolve_selection` по нему
    отвергает двусмысленную выборку. Правила разошлись, и это было замерено:
    резолвер считал заданным всё, что `not in (None, "")`, поэтому
    `?ids=1,2&q=%20` отвечал 400 «выборка задана дважды», а `?all=1&q=%20` —
    полной выборкой без всякого фильтра. Один и тот же `q` в одном модуле
    означал разное — ровно то расхождение, ради отсутствия которого выборка и
    живёт в единственном резолвере (спека сравнения §2.6).

    Пробельная строка — «фильтр не задан», а не «искать пробел»: она приходит из
    адреса, и человек, стерший запрос, оставляет за собой именно её.
    """
    if q is None:
        return None
    return q.strip() or None


def apply_contract_filters(
    stmt,
    *,
    q: str | None = None,
    object_id: int | None = None,
    contractor_id: int | None = None,
    rate_class_id: int | Sequence[int] | None = None,
):
    """Наложить фильтры списка договоров (§7.1) на готовый `select`.

    Вынесено из `list_contracts` ОДНОЙ функцией потому, что тех же фильтров
    требует выборка сравнения договоров (`?all=1`, спека сравнения §2.6: «ровно
    контракт `routers.contracts.list_contracts`», перечень из четырёх). DoD 1
    той фичи требует, чтобы выборка по `ids` и выборка по фильтру давали
    одинаковый ответ на одинаковом множестве — со второй копией этих условий
    равенство держалось бы на совпадении, а не на построении, и первая же правка
    фильтра здесь молча развела бы список и сравнение.

    Требует, чтобы `stmt` уже нёс join на `objects` (фильтр класса берёт
    `objects.rate_class_id`: у договора своего класса нет) и, для `q`, на
    `contractors` (`_contracts_select` их даёт).

    **`rate_class_id` принимает и одиночное значение, и последовательность.**
    Многозначность нужна сравнению договоров: там класс перестал быть ФОРМОЙ
    выборки и стал её сужением (спека диаграммы §2.6), а чипы классов снимаются
    по нескольку. Одиночное значение продолжает работать не для совместимости, а
    потому, что список договоров (§7.1) той фичей не тронут и передаёт одно
    число.

    Пустая последовательность — отказ 400, а не «фильтра нет»: пустое значение
    приходит от кода, а не от человека (никакой чип не снимается «в ничто» —
    снять последний класс экран не даёт), и молча прочитать его как «все классы»
    значило бы прятать чужую ошибку под видом ответа по полной выборке.
    """
    q = normalized_search_term(q)
    if q:
        pattern = f"%{q}%"
        stmt = stmt.where(
            sa.or_(
                Contract.contract_number.ilike(pattern),
                Contract.title.ilike(pattern),
                ObjectModel.title.ilike(pattern),
                Contractor.title.ilike(pattern),
            )
        )
    if object_id is not None:
        stmt = stmt.where(Contract.object_id == object_id)
    if contractor_id is not None:
        stmt = stmt.where(Contract.contractor_id == contractor_id)
    if rate_class_id is not None:
        if isinstance(rate_class_id, str | bytes):
            # Строка — тоже последовательность, и `list("12")` даёт два СИМВОЛА:
            # фильтр ушёл бы в `IN ('1','2')` и ответил 200 по чужой выборке
            # вместо отказа. Сегодня сюда приходит уже разобранный список (формат
            # адреса разбирает роутер), но задача 7 вводит этот разбор, и один
            # недоделанный `parse` попал бы сюда МОЛЧА.
            raise DomainError(
                400,
                "Фильтр по классу объекта ожидается числом или списком чисел, "
                f"а не строкой {rate_class_id!r}.",
            )
        classes = [rate_class_id] if isinstance(rate_class_id, int) else list(rate_class_id)
        if not classes:
            raise DomainError(400, "Фильтр по классу объекта задан пустым списком.")
        stmt = stmt.where(ObjectModel.rate_class_id.in_(classes))
    return stmt


def filtered_contract_ids(
    db: Session,
    *,
    q: str | None = None,
    object_id: int | None = None,
    contractor_id: int | None = None,
    rate_class_id: int | Sequence[int] | None = None,
) -> list[int]:
    """Идентификаторы ВСЕХ договоров под фильтры списка, без пагинации.

    Без пагинации намеренно: сравнение берёт всю выборку, а не страницу списка
    (спека сравнения §2.6 — `page`/`page_size` не переносятся). Порядок — тот же
    `CONTRACT_LIST_ORDER`, что у списка.
    """
    stmt = apply_contract_filters(
        _contracts_select(),
        q=q,
        object_id=object_id,
        contractor_id=contractor_id,
        rate_class_id=rate_class_id,
    ).order_by(*CONTRACT_LIST_ORDER)
    return [row[0].id for row in db.execute(stmt).all()]


def list_contracts(
    db: Session,
    *,
    q: str | None = None,
    object_id: int | None = None,
    contractor_id: int | None = None,
    rate_class_id: int | None = None,
    page: int = 1,
    page_size: int = 20,
) -> dict:
    """Договоры с фильтрами и пагинацией (§7.1, список).

    `q` — подстрока номера договора, названия договора, объекта или подрядчика:
    человек ищет договор по тому, что помнит, а помнит он обычно объект.
    """
    page, page_size = clamp_page(page, page_size)
    stmt = apply_contract_filters(
        _contracts_select(),
        q=q,
        object_id=object_id,
        contractor_id=contractor_id,
        rate_class_id=rate_class_id,
    )

    rows, total = paginated(
        db,
        stmt,
        # Свежие договоры сверху; id — тай-брейк, без него порядок страниц
        # не определён при равных датах, и запись могла бы попасть на две страницы.
        order_by=CONTRACT_LIST_ORDER,
        page=page,
        page_size=page_size,
    )
    return {
        "items": [_contract_row_dict(*row) for row in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


def get_contract(db: Session, contract_id: int) -> Contract:
    contract = db.get(Contract, contract_id)
    if contract is None:
        raise DomainError(404, f"Договор {contract_id} не найден.")
    return contract


def _estimates_of(db: Session, contract_id: int) -> list[dict]:
    """Сметы договора со числом позиций и числом решений о статьях, одним запросом.

    Оба счётчика — коррелированные подзапросы через лоты и предложение: в
    карточке смет единицы, а дозапрос на каждую дал бы N+1.

    `category_overrides_count` — ПОСМЕТНЫЙ, не по договору (задача 6):
    форма замены на экране предупреждает об утрате решений ИМЕННО заменяемой
    пары (contract_id, amendment_no), а паспорт для этого не годится — он
    всегда про смету с `amendment_no IS NULL`, а заменить можно любое
    допсоглашение. Число из паспорта относилось бы к другой паре и врало бы
    тем убедительнее, чем больше у договора допсоглашений.
    """
    positions_count = (
        sa.select(sa.func.count())
        .select_from(PositionItem)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id == Estimate.id)
        .scalar_subquery()
    )
    category_overrides_count = (
        sa.select(sa.func.count())
        .select_from(EstimateCategoryOverride)
        .join(PositionItem, PositionItem.id == EstimateCategoryOverride.position_item_id)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id == Estimate.id)
        .scalar_subquery()
    )
    rows = db.execute(
        sa.select(Estimate, positions_count, category_overrides_count)
        .where(Estimate.contract_id == contract_id)
        # NULL (исходная смета) — первой: nulls first при возрастании.
        .order_by(Estimate.amendment_no.asc().nulls_first())
    ).all()
    return [
        {
            "id": estimate.id,
            "amendment_no": estimate.amendment_no,
            "title": estimate.title,
            "data_prepared_on_date": iso(estimate.data_prepared_on_date),
            "import_job_id": estimate.import_job_id,
            "positions_count": count,
            "category_overrides_count": overrides_count,
            "created_at": iso(estimate.created_at),
        }
        for estimate, count, overrides_count in rows
    ]


def tender_basis_of(db: Session, contract: Contract) -> dict | None:
    """Основание договора — отметка победителя тендера (спека Б2 §2.6); `None`
    у договора без основания."""
    if contract.tender_award_id is None:
        return None
    row = db.execute(
        sa.select(
            TenderAward.id, Tender.id, Tender.tender_number, Tender.title, TenderRound.id,
            TenderRound.stage_no, TenderAward.offer_id,
        )
        .join(Tender, Tender.id == TenderAward.tender_id)
        .join(Offer, Offer.id == TenderAward.offer_id)
        .join(TenderRound, TenderRound.id == Offer.round_id)
        .where(TenderAward.id == contract.tender_award_id)
    ).one()
    keys = ("award_id", "tender_id", "tender_number", "tender_title", "round_id", "stage_no", "offer_id")
    return dict(zip(keys, row, strict=True))


def estimate_origin_of(db: Session, contract: Contract) -> EstimateOrigin | None:
    """Происхождение ОСНОВНОЙ сметы (`amendment_no IS NULL`) связанного договора;
    допсоглашения на пометку не влияют. `None` — у договора без основания."""
    if contract.tender_award_id is None:
        return None
    row = db.execute(
        sa.select(Estimate.source_award_id)
        .where(Estimate.contract_id == contract.id, Estimate.amendment_no.is_(None))
    ).first()
    if row is None:
        return "no_estimate"
    return "uploaded_separately" if row[0] is None else "from_offer"


def get_contract_dict(db: Session, contract_id: int) -> dict:
    """Карточка договора: реквизиты, класс, текущие сметы (§7.1)."""
    row = db.execute(_contracts_select().where(Contract.id == contract_id)).first()
    if row is None:
        raise DomainError(404, f"Договор {contract_id} не найден.")
    body = _contract_row_dict(*row)
    body["notes"] = row[0].notes
    #: Коммерческие условия — в карточке, не в списке (спека §2.5): список это
    #: выбор, а не карточка, поэтому эти шесть ключей нет смысла нести в
    #: `_contract_row_dict`.
    body["advance_pct"] = row[0].advance_pct
    body["advance_note"] = row[0].advance_note
    body["bank_guarantee_pct"] = row[0].bank_guarantee_pct
    body["bank_guarantee_note"] = row[0].bank_guarantee_note
    body["retention_pct"] = row[0].retention_pct
    body["retention_note"] = row[0].retention_note
    body["estimates"] = _estimates_of(db, contract_id)
    body["tender_basis"] = tender_basis_of(db, row[0])
    body["estimate_origin"] = estimate_origin_of(db, row[0])
    # Локальный импорт: `crud.tender_awards` сам зависит от этого модуля.
    from crud.tender_awards import award_kp_available

    body["can_take_award_kp"] = contract_id in award_kp_available(db, [contract_id])
    # Откуда сумма: смета или нет (спека «Сумма договора из сметы» §4). Только в карточке.
    body["total_amount_source"] = estimate_amount(db, contract_id).as_source()
    return body


def list_contract_import_jobs(db: Session, contract_id: int) -> list[dict]:
    """История загрузок и замен договора (§7.1).

    `is_current` — ведёт ли задание на смету, которая лежит в БД сейчас. Это и
    есть отличие «загружено» от «вытеснено заменой»: после `replace` (§5,
    правило 3) старое задание и его файл остаются как аудит, но смета уже другая.
    Считается по `estimates.import_job_id`, то есть по тому же признаку, по
    которому правило 1 определяет идемпотентность.
    """
    get_contract(db, contract_id)   # 404 на несуществующий договор, а не пустой список

    rows = db.execute(
        sa.select(ImportJob, Estimate.id)
        .outerjoin(Estimate, Estimate.import_job_id == ImportJob.id)
        .where(ImportJob.contract_id == contract_id)
        .order_by(ImportJob.id.desc())
    ).all()
    return [
        {
            "id": job.id,
            "contract_id": job.contract_id,
            "amendment_no": job.amendment_no,
            "filename": job.filename,
            "file_sha256": job.file_sha256,
            "status": job.status,
            "error_text": job.error_text,
            "warnings": job.warnings,
            "counters": {
                "positions_total": job.positions_total,
                "matched_cache": job.matched_cache,
                "matched_exact": job.matched_exact,
                "matched_nonposition": job.matched_nonposition,
                "to_review": job.to_review,
            },
            "estimate_id": estimate_id,
            "is_current": estimate_id is not None,
            "kp_copy": kp_copy_of(db, job),
            "created_at": iso(job.created_at),
            "started_at": iso(job.started_at),
            "finished_at": iso(job.finished_at),
        }
        for job, estimate_id in rows
    ]


def create_contract(
    db: Session,
    *,
    object_id: int,
    contractor_id: int,
    contract_number: str,
    signed_date: dt.date,
    work_type_id: int,
    object_rate_class_id: int | None = None,
    title: str | None = None,
    signer: str | None = None,
    total_amount: Decimal | None = None,
    notes: str | None = None,
    advance_pct: Decimal | None = None,
    advance_note: str | None = None,
    bank_guarantee_pct: Decimal | None = None,
    bank_guarantee_note: str | None = None,
    retention_pct: Decimal | None = None,
    retention_note: str | None = None,
) -> dict:
    """Создать договор. Объект берётся `FOR UPDATE` (`lock_object`); `object_rate_class_id`
    задаёт класс бесклассовому объекту, у объекта с классом он обязан совпасть
    (`assign_object_class`, спека «Класс — свойство объекта» §3.2). Всё — одной
    транзакцией: отказ вставки договора откатывает и класс объекта. Вид работ обязателен
    (спека «Объект первым» §3.3)."""
    contract_number = require_text(contract_number, "Номер договора")

    with rollback_on_domain_error(db):
        obj = lock_object(db, object_id)
        if db.get(Contractor, contractor_id) is None:
            raise DomainError(404, f"Подрядчик {contractor_id} не найден.")
        get_work_type(db, work_type_id)
        # Перевод ключа охватывает и сброс до коммита: класс могли удалить параллельно.
        with translating_class_fk(db, object_rate_class_id):
            assign_object_class(db, obj, object_rate_class_id)

            if db.query(Contract).filter(Contract.contract_number == contract_number).first():
                raise DomainError(409, _UNIQUE_MESSAGES["uq_contracts_contract_number"])

            contract = Contract(
                object_id=object_id,
                contractor_id=contractor_id,
                work_type_id=work_type_id,
                contract_number=contract_number,
                title=(title or "").strip() or None,
                signer=(signer or "").strip() or None,
                signed_date=signed_date,
                total_amount=total_amount,
                notes=(notes or "").strip() or None,
                advance_pct=advance_pct,
                advance_note=(advance_note or "").strip() or None,
                bank_guarantee_pct=bank_guarantee_pct,
                bank_guarantee_note=(bank_guarantee_note or "").strip() or None,
                retention_pct=retention_pct,
                retention_note=(retention_note or "").strip() or None,
            )
            db.add(contract)
            with translating_integrity(db, _UNIQUE_MESSAGES):
                db.commit()
    db.refresh(contract)
    log.info(
        "contract_created id=%s number=%s object=%s rate_class=%s",
        contract.id,
        contract.contract_number,
        object_id,
        obj.rate_class_id,
    )
    return get_contract_dict(db, contract.id)


def _contract_update_messages() -> dict:
    """Ответы переводчика правки: прежние строки `_UNIQUE_MESSAGES` без изменений
    и ключ связанного договора парой (код, текст)."""
    return {**_UNIQUE_MESSAGES, "fk_contracts_tender_award": (_PARTIES_LOCKED_CODE, _PARTIES_LOCKED_KEY_TEXT)}


def _refuse_if_parties_locked(db: Session, contract: Contract, *, object_id, contractor_id) -> None:
    """У связанного договора объект и подрядчик берутся из тендера: отказ только
    на СМЕНУ значения, те же значения в теле проходят (спека Б2 §1.5, §2.4)."""
    if contract.tender_award_id is None:
        return
    changes_object = object_id is not UNSET and object_id != contract.object_id
    changes_contractor = contractor_id is not UNSET and contractor_id != contract.contractor_id
    if not (changes_object or changes_contractor):
        return
    tender_number = db.execute(
        sa.select(Tender.tender_number).select_from(TenderAward)
        .join(Tender, Tender.id == TenderAward.tender_id)
        .where(TenderAward.id == contract.tender_award_id)
    ).scalar_one()
    raise DomainError(
        409,
        f"Нельзя: договор заключён по тендеру № {tender_number}, объект и подрядчик берутся из тендера. "
        "Чтобы их изменить, сначала отвяжите договор от тендера (договор, созданный из КП, не "
        "отвязывается — если победитель не тот, его удаляют).",
        code=_PARTIES_LOCKED_CODE,
    )


def _lock_contract(db: Session, contract_id: int) -> Contract:
    """Договор `FOR UPDATE` с перечитыванием: identity map отдал бы объект,
    загруженный ДО замка, и «привязан ли договор» решалось бы по устаревшему."""
    contract = db.execute(
        sa.select(Contract).where(Contract.id == contract_id)
        .with_for_update().execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if contract is None:
        raise DomainError(404, f"Договор {contract_id} не найден.")
    return contract


def _lock_for_amount_and_number(db: Session, contract_id: int, contract_number) -> Contract:
    """Замок правки с суммой и номером: слабый (`FOR NO KEY UPDATE`), если номер не меняется, иначе
    `FOR UPDATE`.

    Смена номера — запись колонки уникального индекса `uq_contracts_contract_number`: `UPDATE`
    поднимает `FOR NO KEY UPDATE` до `FOR UPDATE` (PG §13.3.2) и упирается в `FOR KEY SHARE`
    неоконченного импорта (внешний ключ сметы), а импорт ждёт наш замок в `apply_estimate_amount`:
    взаимный deadlock. Тот же номер (форма шлёт его всегда) ничего не поднимает — остаётся слабый
    замок, ручная правка суммы не ждёт конца импорта (спека §2.2).

    Сравнение — ПОД замком, а не по чтению до него: между чтением без замка и замком другая правка
    успевает переименовать договор, и «тот же номер» оказывался бы сменой. Под `FOR NO KEY UPDATE`
    номер измениться не может (любой `UPDATE` чужой транзакции с ним конфликтует). Если номер
    меняется, переход к сильному замку — откатом ТОЧКИ СОХРАНЕНИЯ, а не усилением: PostgreSQL снимает
    строчные замки, взятые после неё, и мы не ждём чужой `FOR UPDATE`, продолжая держать слабый, на
    который ждёт импорт. Пустой номер отклонит основной путь (замок прежний)."""
    savepoint = db.begin_nested()
    try:
        contract = lock_contract_for_amount(db, contract_id)   # `FOR NO KEY UPDATE`, с перечитыванием
        try:
            new_number = require_text(contract_number, "Номер договора")
        except DomainError:
            new_number = None
        changes_number = new_number is not None and new_number != contract.contract_number
    except BaseException:
        savepoint.rollback()
        raise
    if not changes_number:
        savepoint.commit()
        return contract
    savepoint.rollback()                                    # слабый замок снят, ничего не держим
    return _lock_contract(db, contract_id)                  # `FOR UPDATE`, с перечитыванием


def _refuse_if_work_type_locked(db: Session, contract: Contract, work_type_id: int) -> None:
    """У привязанного договора вид работ меняется в тендере: отказ только на
    СМЕНУ значения, то же значение проходит (`contract_work_type_locked`)."""
    if contract.tender_award_id is None or work_type_id == contract.work_type_id:
        return
    tender_number = db.execute(
        sa.select(Tender.tender_number).select_from(TenderAward)
        .join(Tender, Tender.id == TenderAward.tender_id)
        .where(TenderAward.id == contract.tender_award_id)
    ).scalar_one()
    raise DomainError(
        409, f"Вид работ договора по тендеру № {tender_number} меняется в тендере.",
        code="contract_work_type_locked",
    )


def update_contract(
    db: Session,
    contract_id: int,
    *,
    object_id=UNSET,
    contractor_id=UNSET,
    contract_number=UNSET,
    title=UNSET,
    signer=UNSET,
    signed_date=UNSET,
    total_amount=UNSET,
    notes=UNSET,
    advance_pct=UNSET,
    advance_note=UNSET,
    bank_guarantee_pct=UNSET,
    bank_guarantee_note=UNSET,
    retention_pct=UNSET,
    retention_note=UNSET,
    work_type_id=UNSET,
) -> dict:
    """Правка карточки. Все поля опциональны; непереданные не меняются. Класса у договора
    нет — он класс объекта (спека «Класс — свойство объекта»), поэтому поля класса здесь нет.

    Договор берётся `FOR UPDATE` с перечитыванием, если в правке есть `work_type_id` ИЛИ
    `object_id`: решение «привязан ли договор» принимается по свежей строке (спека «Объект
    первым» §3.3), а перенос берёт целевой объект `lock_object` СТРОГО после договора —
    порядок «договор → объект → класс». Правка с `total_amount` берёт договор `FOR NO KEY UPDATE`
    (`lock_contract_for_amount`, спека «Сумма договора из сметы» §3.4) — но `FOR UPDATE`, если
    она ещё и меняет номер договора; сравнение номера — под замком, а переход к сильному замку —
    через откат точки сохранения (`_lock_for_amount_and_number`). Правка без этих полей замка не берёт.
    """
    needs_lock = work_type_id is not UNSET or object_id is not UNSET
    if needs_lock:
        contract = _lock_contract(db, contract_id)        # `FOR UPDATE` строже замка суммы
    elif total_amount is not UNSET and contract_number is not UNSET:
        contract = _lock_for_amount_and_number(db, contract_id, contract_number)
    elif total_amount is not UNSET:
        contract = lock_contract_for_amount(db, contract_id)   # `FOR NO KEY UPDATE` (спека §3.4)
    else:
        contract = get_contract(db, contract_id)

    # Поля применяются по одному, а отказать может любое из последующих —
    # например пустой номер договора после уже присвоенного объекта. Без откага
    # отвергнутая правка оставалась бы видимой в этой сессии.
    with rollback_on_domain_error(db):
        # Проверка суммы — ПОСЛЕ замка договора и ДО применения прочих полей: пока смета даёт
        # итог, сумму ведёт она, и отказ касается любой передачи поля, даже той же суммы или `null`.
        if total_amount is not UNSET and estimate_amount(db, contract_id).state == "estimate":
            raise DomainError(
                409, "Сумма договора берётся из сметы и вручную не правится.",
                code=CONTRACT_AMOUNT_FROM_ESTIMATE,
            )
        _refuse_if_parties_locked(db, contract, object_id=object_id, contractor_id=contractor_id)
        if work_type_id is not UNSET:
            # Договор уже взят замком выше; существование вида (404) проверяется
            # раньше решения «заперт» (409) — но после замка, по перечитанной строке.
            get_work_type(db, work_type_id)
            _refuse_if_work_type_locked(db, contract, work_type_id)
            contract.work_type_id = work_type_id
        if object_id is not UNSET:
            target = lock_object(db, object_id)
            if target.rate_class_id is None:
                raise DomainError(
                    409,
                    f"Договор нельзя перенести на объект «{target.title}»: у него не задан класс.",
                    code=OBJECT_CLASS_REQUIRED,
                )
            contract.object_id = object_id
        if contractor_id is not UNSET:
            if db.get(Contractor, contractor_id) is None:
                raise DomainError(404, f"Подрядчик {contractor_id} не найден.")
            contract.contractor_id = contractor_id
        if contract_number is not UNSET:
            contract.contract_number = require_text(contract_number, "Номер договора")
        if title is not UNSET:
            contract.title = (title or "").strip() or None
        if signer is not UNSET:
            contract.signer = (signer or "").strip() or None
        if signed_date is not UNSET:
            contract.signed_date = signed_date
        if total_amount is not UNSET:
            contract.total_amount = total_amount
        if notes is not UNSET:
            contract.notes = (notes or "").strip() or None
        # Коммерческие условия: каждое из шести полей правится независимо, без
        # парности между процентом и комментарием (спека §2.5) — `null` сбрасывает
        # ровно то одно условие, которое передано.
        if advance_pct is not UNSET:
            contract.advance_pct = advance_pct
        if advance_note is not UNSET:
            contract.advance_note = (advance_note or "").strip() or None
        if bank_guarantee_pct is not UNSET:
            contract.bank_guarantee_pct = bank_guarantee_pct
        if bank_guarantee_note is not UNSET:
            contract.bank_guarantee_note = (bank_guarantee_note or "").strip() or None
        if retention_pct is not UNSET:
            contract.retention_pct = retention_pct
        if retention_note is not UNSET:
            contract.retention_note = (retention_note or "").strip() or None

    # Гонку «правка против привязки» держит ключ, а не замок: правка, прочитавшая
    # договор без основания, после коммита привязки упирается в
    # `fk_contracts_tender_award` (спека Б2 §2.4).
    with translating_integrity(db, _contract_update_messages()):
        db.commit()
    log.info("contract_updated id=%s", contract_id)
    return get_contract_dict(db, contract_id)


def _refuse_if_estimate_is_copy(db: Session, contract: Contract) -> None:
    """Основная смета — копия КП победителя: отвязать нельзя (`contract_estimate_is_copy`)."""
    copy_id = db.execute(
        sa.select(Estimate.id).where(
            Estimate.contract_id == contract.id,
            Estimate.source_award_id.is_not(None),
        )
    ).scalar_one_or_none()
    if copy_id is not None:
        raise DomainError(409, _ESTIMATE_IS_COPY_TEXT, code=_ESTIMATE_IS_COPY_CODE)


def refuse_if_import_active(db: Session, contract_id: int) -> None:
    """Незавершённое задание импорта договора ЛЮБОГО номера допсоглашения —
    `contract_import_active`. Индекс `uq_import_jobs_active_pair` различает пары
    `(договор, номер ДС)`, поэтому по одному ему задание ДС № 1 рядом с новым
    заданием основной сметы не остановит: нужна эта предметная проверка по всем
    заданиям договора (отвязка и «взять смету из КП»)."""
    active_job_id = db.execute(
        sa.select(ImportJob.id)
        .where(
            ImportJob.contract_id == contract_id,
            ImportJob.status.notin_([s.value for s in TERMINAL_IMPORT_JOB_STATUSES]),
        )
        .order_by(ImportJob.id)
        .limit(1)
    ).scalar_one_or_none()
    if active_job_id is not None:
        raise DomainError(
            409,
            f"Импорт сметы этого договора выполняется (задание {active_job_id}). Дождитесь "
            "завершения и повторите.",
            code="contract_import_active",
        )


def unlink_tender_award(db: Session, contract_id: int) -> dict:
    """Отвязать договор от отметки победителя (спека Б2 §2.4); отдаёт карточку.

    Договор берётся `FOR UPDATE`, тендер не блокируется. Порядок проверок несущий:
    основание → активное задание импорта (любого допсоглашения: активное задание
    может оказаться копией КП и родить её у договора без основания) → смета-копия.
    Договор без сметы отвязывается: копии нет, чужих цен в нём нет. Ключ
    `fk_estimates_source_award` держит последнюю проверку и на путях мимо команды.
    """
    contract = db.execute(
        sa.select(Contract)
        .where(Contract.id == contract_id)
        .with_for_update()
        # identity map отдал бы объект, загруженный ДО блокировки.
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if contract is None:
        raise DomainError(404, f"Договор {contract_id} не найден.")
    with rollback_on_domain_error(db):
        if contract.tender_award_id is None:
            raise DomainError(409, "Договор не привязан к тендеру.", code="contract_not_linked")
        refuse_if_import_active(db, contract_id)
        _refuse_if_estimate_is_copy(db, contract)
    contract.tender_award_id = None
    with translating_integrity(
        db, {"fk_estimates_source_award": (_ESTIMATE_IS_COPY_CODE, _ESTIMATE_IS_COPY_TEXT)}
    ):
        db.commit()
    log.info("contract_unlinked_from_tender_award id=%s", contract_id)
    return get_contract_dict(db, contract_id)


def delete_contract(db: Session, contract_id: int) -> list[str]:
    """Удаляет договор вместе со сметами, заданиями импорта и их файлами.

    Возвращает ключи файлов удалённых заданий — удаляет их вызывающая сторона
    ПОСЛЕ коммита (спека §2.4): ошибка носителя не вправе откатывать доменное
    решение.

    Порядок шагов несущий:

    1. `FOR UPDATE` на договоре. Вставка задания импорта берёт на этой же строке
       `FOR KEY SHARE` по внешнему ключу, а он конфликтует с `FOR UPDATE`, —
       значит загрузку и удаление сериализует база, и обогнать проверку шага 2
       новым upload нельзя.
    2. Отказ, если задание этого договора активно: удалять данные из-под
       работающего импорта нельзя.
    3. Задания удаляются ПЕРЕД сметами: `estimates.import_job_id` объявлен
       `ON DELETE SET NULL`, обратный порядок ничего не ломает, но и не нужен.

    Всё, что ниже сметы (raw_data, лоты, предложения, позиции, ручные решения по
    статьям, расшивка допработ), уносит `ON DELETE CASCADE` самой БД.
    """
    contract = db.execute(
        sa.select(Contract)
        .where(Contract.id == contract_id)
        .with_for_update()
        # identity map отдал бы объект, загруженный ДО блокировки, и проверка
        # шла бы по устаревшему состоянию (урок фазы 5).
        .execution_options(populate_existing=True)
    ).scalar_one_or_none()
    if contract is None:
        raise DomainError(404, f"Договор {contract_id} не найден.")

    active = db.execute(
        sa.select(ImportJob.id, ImportJob.status)
        .where(
            ImportJob.contract_id == contract_id,
            ImportJob.status.notin_([s.value for s in TERMINAL_IMPORT_JOB_STATUSES]),
        )
        .order_by(ImportJob.id)
        .limit(1)
    ).first()
    if active is not None:
        raise DomainError(
            409,
            f"Импорт сметы этого договора выполняется (задание {active.id}, статус "
            f"«{active.status}»). Дождитесь завершения и повторите удаление.",
        )

    file_keys = list(
        db.execute(
            sa.select(ImportJob.file_key)
            .where(ImportJob.contract_id == contract_id)
            .order_by(ImportJob.id)
        ).scalars()
    )
    # Контексты позиций договора собираются ДО каскада: после него членств нет.
    estimate_ids = list(
        db.execute(sa.select(Estimate.id).where(Estimate.contract_id == contract_id)).scalars()
    )
    affected_contexts = contexts_of_estimates(db, estimate_ids)
    db.execute(sa.delete(ImportJob).where(ImportJob.contract_id == contract_id))
    db.execute(sa.delete(Estimate).where(Estimate.contract_id == contract_id))
    db.execute(sa.delete(Contract).where(Contract.id == contract_id))
    reconcile_semantic_jobs(
        db, affected_contexts, cap=event_cap_from(settings), source="operation"
    )
    db.commit()
    log.info(
        "contract_deleted id=%s jobs=%d", contract_id, len(file_keys)
    )
    return file_keys
