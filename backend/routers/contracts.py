"""Роутер договоров генподряда (AGENTS.md §7.1).

Тонкий слой над `crud/contracts.py`. Права: чтение — любому аутентифицированному,
изменение — `require_admin` (решение фазы 5 §6.2).

**Деньги приходят строками, не числами с плавающей точкой** (§3). Валидатор
`_reject_float` отклоняет `float` на входе явно: Pydantic молча превратил бы
`1234.56` в `Decimal`, и на глаз всё выглядело бы правильно — а потерянные на
округлении копейки нашлись бы уже в сумме по договору.
"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, ConfigDict, field_validator
from sqlalchemy.orm import Session

from auth import require_admin
from crud import comparison as crud_comparison
from crud import contract_line as crud_contract_line
from crud import contracts as crud_contracts
from crud import tender_awards as crud_tender_awards
from crud.common import DomainError
from database import get_db, get_session_factory
from models import User
from responses import decimal_json
from routers.domain_errors import raise_domain_error
from routers.estimates import job_response
from services.import_pipeline import run_import_job
from services.maintenance import purge_files_best_effort
from services.status_cache import suspicion_cache
from storage import Storage, get_storage

router = APIRouter(prefix="/api/v1/contracts", tags=["contracts"])


def _raise(err: DomainError):
    """Доменный отказ → HTTP: `code` отказа доезжает до клиента (`contract_parties_locked`
    и др.); отказ без кода отвечает строкой `detail`, как прежде."""
    raise_domain_error(err)


class _MoneyMixin(BaseModel):
    """Общие правила для денежного поля. `check_fields=False` — поле объявлено
    в наследниках, а не здесь."""

    @field_validator("total_amount", mode="before", check_fields=False)
    @classmethod
    def _reject_float(cls, value):
        """Деньги — строка или целое, но не float (§3, «никаких float»)."""
        if isinstance(value, float):
            raise ValueError(
                "Сумму передавайте строкой (например \"1234.56\"), а не числом с "
                "плавающей точкой: float теряет копейки."
            )
        return value

    @field_validator("total_amount", check_fields=False)
    @classmethod
    def _non_negative(cls, value: Decimal | None):
        """CHECK ck_contracts_total_amount_non_negative — понятным 422, не 500."""
        if value is not None and value < 0:
            raise ValueError("Сумма договора не может быть отрицательной.")
        return value


class _PercentMixin(BaseModel):
    """Проценты условий: не `float` и в пределах [0, 100] (спека §2.4, §2.5).

    **Отклонение от буквального текста плана, замеренное пробником.** План
    называет оба метода `_reject_float`/`_in_range`, как в `_MoneyMixin`.
    `ContractCreate`/`ContractUpdate` наследуют оба миксина, а pydantic ключует
    реестр `field_validator`-ов по **имени метода**: два метода с одинаковым
    именем в разных базовых классах схлопываются в один слот, и обработчик
    `_MoneyMixin` (первый по MRO) молча вытесняет процентный. Замер:
    у схемы с одноимёнными методами `field_validators` содержит один ключ
    `_reject_float` вместо двух, и `float` в проценте **принимается**, тогда как
    в сумме отвергается — то есть защита читалась бы как живая, будучи мёртвой
    (verifying-guards, слой 7). Имена здесь не совпадают ни с `_MoneyMixin`, ни
    между собой; следующий миксин обязан соблюсти то же.
    """

    @field_validator(
        "advance_pct", "bank_guarantee_pct", "retention_pct",
        mode="before", check_fields=False,
    )
    @classmethod
    def _reject_float_pct(cls, value):
        if isinstance(value, float):
            raise ValueError(
                "Процент передавайте строкой (например \"30\" или \"12.5\"), а не "
                "числом с плавающей точкой."
            )
        return value

    @field_validator(
        "advance_pct", "bank_guarantee_pct", "retention_pct", check_fields=False,
    )
    @classmethod
    def _in_range_pct(cls, value: Decimal | None):
        if value is not None and not (0 <= value <= 100):
            raise ValueError("Процент должен быть в пределах от 0 до 100.")
        return value


class ContractCreate(_MoneyMixin, _PercentMixin):
    #: Старый `rate_class_id` присылать нельзя — 422: класс принадлежит объекту.
    model_config = ConfigDict(extra="forbid")

    object_id: int
    contractor_id: int
    contract_number: str
    signed_date: dt.date
    work_type_id: int
    #: Класс объекта: бесклассовому объекту задаёт его, у объекта с классом обязан совпасть.
    object_rate_class_id: int | None = None
    title: str | None = None
    signer: str | None = None
    total_amount: Decimal | None = None
    notes: str | None = None
    advance_pct: Decimal | None = None
    advance_note: str | None = None
    bank_guarantee_pct: Decimal | None = None
    bank_guarantee_note: str | None = None
    retention_pct: Decimal | None = None
    retention_note: str | None = None


class ContractUpdate(_MoneyMixin, _PercentMixin):
    model_config = ConfigDict(extra="forbid")

    object_id: int | None = None
    contractor_id: int | None = None
    contract_number: str | None = None
    signed_date: dt.date | None = None
    title: str | None = None
    signer: str | None = None
    total_amount: Decimal | None = None
    notes: str | None = None
    advance_pct: Decimal | None = None
    advance_note: str | None = None
    bank_guarantee_pct: Decimal | None = None
    bank_guarantee_note: str | None = None
    retention_pct: Decimal | None = None
    retention_note: str | None = None
    work_type_id: int | None = None


#: Поля карточки, для которых `null` в PATCH бессмысленен: колонки NOT NULL.
_NON_NULLABLE = (
    "object_id",
    "contractor_id",
    "contract_number",
    "signed_date",
    "work_type_id",
)


@router.get("")
def list_contracts(
    q: str | None = Query(default=None),
    object_id: int | None = Query(default=None),
    contractor_id: int | None = Query(default=None),
    rate_class_id: int | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Список договоров с фильтрами (§7.1).

    `decimal_json` обязателен: в ответе есть `total_amount` (§3, деньги строками).
    """
    return decimal_json(
        crud_contracts.list_contracts(
            db,
            q=q,
            object_id=object_id,
            contractor_id=contractor_id,
            rate_class_id=rate_class_id,
            page=page,
            page_size=page_size,
        )
    )


@router.get("/{contract_id}")
def get_contract(contract_id: int, db: Session = Depends(get_db)):
    """Карточка договора: реквизиты, класс, текущие сметы."""
    try:
        return decimal_json(crud_contracts.get_contract_dict(db, contract_id))
    except DomainError as e:
        _raise(e)


@router.get("/{contract_id}/lines/{position_item_id}")
def get_contract_line(
    contract_id: int,
    position_item_id: int,
    vat_mode: str = Query(default=crud_comparison.VAT_MODE_OWN),
    single_rate: Decimal | None = Query(default=None),
    inflation_series_id: int | None = Query(default=None),
    target_month: str | None = Query(default=None, description="YYYY-MM"),
    kp_line: int | None = Query(default=None, description="Строка КП, из панели которой пришли"),
    db: Session = Depends(get_db),
):
    """Ветка строки в смете договора: путь разделов и записи раздела (спека
    «Строка в смете договора» §2). Проверки `vat_mode`, `single_rate`, ряда и месяца —
    те же функции и тексты, что у сравнения; права — любой вошедший."""
    try:
        return decimal_json(
            crud_contract_line.build_contract_line(
                db,
                contract_id,
                position_item_id,
                vat_mode=vat_mode,
                single_rate=single_rate,
                inflation_series_id=inflation_series_id,
                target_month=crud_comparison.parse_target_month_param(target_month),
                kp_line_id=kp_line,
            )
        )
    except DomainError as e:
        _raise(e)


@router.get("/{contract_id}/import-jobs")
def list_contract_import_jobs(contract_id: int, db: Session = Depends(get_db)):
    """История загрузок и замен договора; `is_current` отмечает актуальную смету."""
    try:
        return crud_contracts.list_contract_import_jobs(db, contract_id)
    except DomainError as e:
        _raise(e)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_contract(
    body: ContractCreate,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    try:
        body_out = crud_contracts.create_contract(
            db,
            object_id=body.object_id,
            contractor_id=body.contractor_id,
            contract_number=body.contract_number,
            signed_date=body.signed_date,
            work_type_id=body.work_type_id,
            object_rate_class_id=body.object_rate_class_id,
            title=body.title,
            signer=body.signer,
            total_amount=body.total_amount,
            notes=body.notes,
            advance_pct=body.advance_pct,
            advance_note=body.advance_note,
            bank_guarantee_pct=body.bank_guarantee_pct,
            bank_guarantee_note=body.bank_guarantee_note,
            retention_pct=body.retention_pct,
            retention_note=body.retention_note,
        )
    except DomainError as e:
        _raise(e)
    return decimal_json(body_out, status.HTTP_201_CREATED)


@router.patch("/{contract_id}")
def update_contract(
    contract_id: int,
    body: ContractUpdate,
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    fields = body.model_dump(exclude_unset=True)
    for name in _NON_NULLABLE:
        if name in fields and fields[name] is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"Поле {name} не может быть null."
            )
    try:
        updated = crud_contracts.update_contract(
            db,
            contract_id,
            **{
                name: fields[name]
                for name in (
                    "object_id",
                    "contractor_id",
                    "contract_number",
                    "title",
                    "signer",
                    "signed_date",
                    "work_type_id",
                    "total_amount",
                    "notes",
                    # В `_NON_NULLABLE` их нет намеренно: `null` здесь —
                    # осмысленный сброс одного условия (спека §2.5).
                    "advance_pct",
                    "advance_note",
                    "bank_guarantee_pct",
                    "bank_guarantee_note",
                    "retention_pct",
                    "retention_note",
                )
                if name in fields
            },
        )
    except DomainError as e:
        _raise(e)
    return decimal_json(updated)


@router.post("/{contract_id}/estimate-from-award", status_code=status.HTTP_202_ACCEPTED)
def take_award_kp(
    contract_id: int,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
    session_factory=Depends(get_session_factory),
    _: User = Depends(require_admin),
):
    """«Взять смету из КП победителя»: задание импорта копии КП привязанного договора
    (спека «Объект первым» §3.5); импорт идёт фоном, как у «Завести договор»."""
    try:
        job = crud_tender_awards.take_award_kp(db, storage, contract_id)
    except DomainError as e:
        _raise(e)
    background.add_task(run_import_job, job.id, session_factory=session_factory, storage=storage, replace=False)
    return decimal_json({"job": job_response(db, job)}, status.HTTP_202_ACCEPTED)


@router.delete("/{contract_id}/tender-award")
def unlink_tender_award(contract_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Отвязать договор от отметки победителя тендера (спека Б2 §2.6); отдаёт карточку."""
    try:
        return decimal_json(crud_contracts.unlink_tender_award(db, contract_id))
    except DomainError as e:
        _raise(e)


@router.delete("/{contract_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_contract(
    contract_id: int,
    db: Session = Depends(get_db),
    storage: Storage = Depends(get_storage),
    _: User = Depends(require_admin),
):
    """Удалить договор вместе со сметами, заданиями импорта и файлами.

    `409`, если импорт этой сметы выполняется прямо сейчас (спека §2.2).
    Файлы удаляются ПОСЛЕ коммита и best-effort: ответ `204` не зависит от того,
    удалось ли снять их с диска (спека §2.4).
    """
    try:
        file_keys = crud_contracts.delete_contract(db, contract_id)
    except DomainError as e:
        _raise(e)
    suspicion_cache.invalidate()  # договор ушёл: индекс подозрений больше не его (спека §1 п. 3)
    purge_files_best_effort(storage, file_keys, context=f"Удаление договора {contract_id}")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
