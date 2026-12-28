"""Тендерный контур: тендеры, раунды, участники, загрузка сводной таблицы
раунда (спека 2026-08-26-tenders-contour-design.md §2.13).

Права: чтение и upload — member; создание/правка/удаление тендера и раунда,
удаление участника, replace — admin. Раунд в URL всегда ищется парой
(round_id, tender_id) — чужой тендер даёт 404.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import logging
from collections.abc import Callable
from decimal import Decimal
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from auth import get_current_user, require_admin
from config import settings
from crud import changes_export as crud_changes_export
from crud import kp_decisions as crud_kp_decisions
from crud import kp_sent_files as crud_kp_sent_files
from crud import our_class as crud_our_class
from crud import our_price as crud_our_price
from crud import position_drilldown as crud_position_drilldown
from crud import reference_search as crud_reference_search
from crud import round_unallocated as crud_ru
from crud import stage_summary as crud_stage_summary
from crud import tender_awards as crud_tender_awards
from crud import tenders as crud_tenders
from crud.common import DomainError
from crud.comparison import validate_single_rate
from database import get_db, get_session_factory
from models import ImportJob, ImportJobStatus, Tender, User, UserRole
from responses import XLSX_MEDIA_TYPE, decimal_json, safe_filename_part, xlsx_response
from routers.contracts import _MoneyMixin, _PercentMixin
from routers.domain_errors import raise_domain_error
from routers.estimates import _read_within_limit, _validate_xlsx, job_response
from routers.import_jobs import ClosingStreamingResponse
from services import changes_export as changes_export_sheet
from services import round_category_override as rco
from services.excel_changes_export import build_changes_export
from services.import_pipeline import run_import_job
from services.maintenance import purge_files_best_effort
from services.stage_cache import mark_decision_write
from services.work_types_filter import parse_work_types
from storage import Storage, StorageFileNotFound, StorageKeyError, get_storage

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/tenders", tags=["tenders"])

ACTIVE_ROUND_INDEX = "uq_import_jobs_active_round"


class TenderCreate(BaseModel):
    #: Старый `rate_class_id` присылать нельзя — 422: класс принадлежит объекту.
    model_config = ConfigDict(extra="forbid")

    object_id: int
    title: str
    tender_number: str
    #: Класс объекта: бесклассовому объекту задаёт его, у объекта с классом обязан совпасть.
    object_rate_class_id: int | None = None
    notes: str | None = None
    work_type_id: int


class TenderUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = None
    notes: str | None = None
    #: `null` в правке запрещён (422 в обработчике): вид можно сменить, но не снять.
    work_type_id: int | None = None


class RoundCreate(BaseModel):
    stage_no: int
    label: str | None = None
    held_on: dt.date | None = None


class RoundUpdate(BaseModel):
    label: str | None = None
    held_on: dt.date | None = None


class AwardCreate(BaseModel):
    offer_id: int


class AwardNotConcluded(BaseModel):
    not_concluded_on: dt.date
    note: str | None = None


class AwardLink(BaseModel):
    contract_id: int


class ContractFromAward(_MoneyMixin, _PercentMixin):
    """Поля карточки договора без объекта, подрядчика и класса: их берёт отметка."""

    contract_number: str
    signed_date: dt.date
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
    #: Нужен только у тендера без вида работ (иначе берётся вид тендера).
    work_type_id: int | None = None


@router.get("")
def list_tenders(q: str | None = Query(default=None), page: int = Query(default=1, ge=1),
                 page_size: int = Query(default=20, ge=1, le=100), db: Session = Depends(get_db)):
    return crud_tenders.list_tenders(db, q=q, page=page, page_size=page_size)


@router.get("/{tender_id}")
def get_tender(tender_id: int, db: Session = Depends(get_db)):
    try:
        return decimal_json(crud_tenders.get_tender_card(db, tender_id))
    except DomainError as e:
        raise_domain_error(e)
    except crud_ru.RoundMappingBroken:
        # Гейт-3, решение плана 4: расхождение проекций раунда должно ронять
        # карточку с логом, а не молча отдавать её без счётчика (та же
        # причина, что у GET §2.3 разноса).
        log.error("Карточка тендера %s: проекции одного из раундов расходятся", tender_id, exc_info=True)
        raise


@router.get("/{tender_id}/our-class")
def our_class(tender_id: int, db: Session = Depends(get_db)):
    """Медиана договоров класса по этапам и участникам — для карточки тендера. Только чтение."""
    try:
        return decimal_json(crud_our_class.build_our_class(db, tender_id))
    except DomainError as e:
        raise_domain_error(e)


@router.get("/{tender_id}/stage-summary")
def stage_summary(tender_id: int, offers: list[int] = Query(default=[]), db: Session = Depends(get_db)):
    """Свод по этапам одного участника (спека 2026-08-27-stage-summary-design.md §2.3, §2.16).

    `offers` — повторяющийся параметр. Пустой список НЕ отдаётся ошибкой валидации
    FastAPI: он доходит до домена и получает `too_few_offers` — тот же код, что у
    одного предложения, чтобы клиент различал причины по `code`, а не по форме 422.

    Ответ обёртывается decimal_json — это стандартный контракт маршрутизатора для
    денежных полей (всё уже квантовано и распечатано слоем ниже).
    """
    try:
        return decimal_json(crud_stage_summary.build_stage_summary(db, tender_id, offers))
    except DomainError as e:
        raise_domain_error(e)


@router.get("/{tender_id}/rounds/{round_id}/our-price")
def our_price_round(tender_id: int, round_id: int,
                    inflation_series_id: int | None = Query(default=None),
                    single_rate: Decimal | None = Query(default=None), db: Session = Depends(get_db)):
    """Экран этапа «Против нашей цены» (спека 4а §2.12): участники этапа против
    последних смет договоров других объектов. Только чтение, `member` читает —
    права несёт `get_current_user` маршрутизатора. Отказы приведения по ИПЦ
    уезжают кодированным `detail` через `raise_domain_error`. `single_rate` — единая ставка показа
    (спека экранов тендера §2.1): границы 0…100, как у сравнения, иначе 400."""
    try:
        validate_single_rate(single_rate)
        return decimal_json(crud_our_price.build_round_view(
            db, tender_id, round_id, inflation_series_id=inflation_series_id, single_rate=single_rate))
    except DomainError as e:
        raise_domain_error(e)


@router.get("/{tender_id}/rounds/{round_id}/our-price/offers/{offer_id}")
def our_price_offer(tender_id: int, round_id: int, offer_id: int,
                    inflation_series_id: int | None = Query(default=None),
                    single_rate: Decimal | None = Query(default=None), db: Session = Depends(get_db)):
    """Разбор участника «Против нашей цены» (спека 4а §2.12, §2.14): все строки его
    КП и суммы статей. Только чтение, `member` читает. Участник без сметы — 404."""
    try:
        validate_single_rate(single_rate)
        return decimal_json(crud_our_price.build_offer_view(
            db, tender_id, round_id, offer_id, inflation_series_id=inflation_series_id,
            single_rate=single_rate))
    except DomainError as e:
        raise_domain_error(e)


@router.get("/{tender_id}/rounds/{round_id}/our-price/offers/{offer_id}/lines/{position_item_id}")
def our_price_line(tender_id: int, round_id: int, offer_id: int, position_item_id: int,
                   level: str | None = Query(default=None), scope: str | None = Query(default=None),
                   inflation_series_id: int | None = Query(default=None), ignore: str | None = Query(default=None),
                   single_rate: Decimal | None = Query(default=None),
                   extra_work_types: str | None = Query(default=None), db: Session = Depends(get_db)):
    """Панель строки и предпросмотр ступени (спека 4а §2.5, §2.12). `level` и `scope`
    разбираются как строки: неполная пара, неизвестное значение и недоступная строке
    ступень дают один код `unknown_rung` (422), а не валидационную форму FastAPI. `ignore` — правило
    подбора пользователя, главные параметры через запятую (спека А12 §2): разбирается на сервере, любой
    отказ — `rule_not_applicable` (422). `extra_work_types` — подключённые виды договоров (номера через запятую
    и `none`, спека «Цены работ» §2.1); неразборчивое — 422 `work_types_invalid`."""
    try:
        validate_single_rate(single_rate)
        return decimal_json(crud_our_price.build_line_view(
            db, tender_id, round_id, offer_id, position_item_id, level=level, scope=scope,
            inflation_series_id=inflation_series_id, ignore=ignore, single_rate=single_rate,
            extra_work_types=parse_work_types(extra_work_types)))
    except DomainError as e:
        raise_domain_error(e)


class AgreedPut(BaseModel):
    value: str
    basis: Literal["net", "shown"]


class CommentPut(BaseModel):
    text: str


class RungPut(BaseModel):
    level: str
    scope: str


class LadderTargetPut(BaseModel):
    """Выбор цели: «самая свежая» и «с этим подрядчиком» без аналога или «аналог» с `analog_id`."""

    kind: Literal["freshest", "analog", "contractor"]
    analog_id: int | None = None

    @model_validator(mode="after")
    def _analog_goes_with_the_analog_kind(self):
        if (self.kind == "analog") != (self.analog_id is not None):
            raise ValueError("analog_id нужен ровно при kind = analog")
        return self


#: Тело `PUT …/target`: три прежних вида выбора или справочная цель (спека справочных аналогов §2.13).
TargetPut = Annotated[LadderTargetPut | crud_kp_decisions.ReferenceTargetInput, Field(discriminator="kind")]


def _write_decision(db: Session, write: Callable[[], None]) -> Response:
    """Транзакцию решения ведёт роутер: commit на успехе, rollback на любом отказе."""
    try:
        mark_decision_write(db)
        write()
        db.commit()
    except DomainError as e:
        db.rollback()
        raise_domain_error(e)
    except Exception:
        db.rollback()
        raise
    return Response(status_code=status.HTTP_204_NO_CONTENT)


_LINE = "/{tender_id}/rounds/{round_id}/our-price/offers/{offer_id}/lines/{position_item_id}"


@router.get(_LINE + "/reference-search")
def search_line_reference(tender_id: int, round_id: int, offer_id: int, position_item_id: int,
                          q: str = Query(default=""), units: Literal["all", "kp"] = Query(default="all"),
                          inflation_series_id: int | None = Query(default=None),
                          single_rate: Decimal | None = Query(default=None),
                          extra_work_types: str | None = Query(default=None), db: Session = Depends(get_db)):
    """Поиск справочных строк договоров по словам из панели строки (спека справочных аналогов §2.12):
    только чтение, читает любой вошедший. Система — 422 `reference_not_applicable`, плохой запрос — 422
    `search_query_invalid`. `extra_work_types` — подключённые виды договоров, как у панели строки."""
    try:
        validate_single_rate(single_rate)
        return decimal_json(crud_reference_search.search_reference(
            db, tender_id, round_id, offer_id, position_item_id, q=q, units=units,
            inflation_series_id=inflation_series_id, single_rate=single_rate,
            extra_work_types=parse_work_types(extra_work_types)))
    except DomainError as e:
        raise_domain_error(e)


@router.put(_LINE + "/agreed", status_code=status.HTTP_204_NO_CONTENT)
def put_line_agreed(tender_id: int, round_id: int, offer_id: int, position_item_id: int, body: AgreedPut,
                    db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    """«Договорились» по строке КП (спека 4б §2.3): цена строкой, `basis` — нетто или в базе НДС КП."""
    return _write_decision(db, lambda: crud_kp_decisions.put_agreed(
        db, tender_id, round_id, offer_id, position_item_id, value=crud_kp_decisions.parse_agreed(body.value),
        basis=body.basis, user_id=current_user.id))


@router.delete(_LINE + "/agreed", status_code=status.HTTP_204_NO_CONTENT)
def delete_line_agreed(tender_id: int, round_id: int, offer_id: int, position_item_id: int,
                       db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return _write_decision(db, lambda: crud_kp_decisions.delete_agreed(
        db, tender_id, round_id, offer_id, position_item_id))


@router.put(_LINE + "/comment", status_code=status.HTTP_204_NO_CONTENT)
def put_line_comment(tender_id: int, round_id: int, offer_id: int, position_item_id: int, body: CommentPut,
                     db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    """Свой комментарий к строке КП (спека 4б §2.4); пустая строка законна."""
    return _write_decision(db, lambda: crud_kp_decisions.put_comment(
        db, tender_id, round_id, offer_id, position_item_id, text=body.text, user_id=current_user.id))


@router.delete(_LINE + "/comment", status_code=status.HTTP_204_NO_CONTENT)
def delete_line_comment(tender_id: int, round_id: int, offer_id: int, position_item_id: int,
                        db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return _write_decision(db, lambda: crud_kp_decisions.delete_comment(
        db, tender_id, round_id, offer_id, position_item_id))


@router.put(_LINE + "/rung", status_code=status.HTTP_204_NO_CONTENT)
def put_line_rung(tender_id: int, round_id: int, offer_id: int, position_item_id: int, body: RungPut,
                  db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    """Ручная ступень системной строки КП (спека 4б §2.5, §2.6): `level` и `scope` строками, отказы
    кодами; у строки-работы — 422 `rung_not_applicable`."""
    return _write_decision(db, lambda: crud_kp_decisions.put_rung(
        db, tender_id, round_id, offer_id, position_item_id, level=body.level, scope=body.scope,
        user_id=current_user.id))


@router.delete(_LINE + "/rung", status_code=status.HTTP_204_NO_CONTENT)
def delete_line_rung(tender_id: int, round_id: int, offer_id: int, position_item_id: int,
                     db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return _write_decision(db, lambda: crud_kp_decisions.delete_rung(
        db, tender_id, round_id, offer_id, position_item_id))


@router.put(_LINE + "/target", status_code=status.HTTP_204_NO_CONTENT)
def put_line_target(tender_id: int, round_id: int, offer_id: int, position_item_id: int, body: TargetPut,
                    inflation_series_id: int | None = Query(default=None),
                    db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    """Выбор цели строки-работы (спека лестницы аналогов §2.14, §2.17) или справочная цель (спека справочных
    аналогов §2.13). Строка проверяется с тем же рядом ИПЦ, с которым клиент читал панель: остаток и цена
    справочной строки зависят от ряда."""
    if isinstance(body, crud_kp_decisions.ReferenceTargetInput):
        return _write_decision(db, lambda: crud_kp_decisions.put_reference_target(
            db, tender_id, round_id, offer_id, position_item_id, body=body,
            inflation_series_id=inflation_series_id, actor_id=current_user.id))
    return _write_decision(db, lambda: crud_kp_decisions.put_target(
        db, tender_id, round_id, offer_id, position_item_id, kind=body.kind, analog_id=body.analog_id,
        inflation_series_id=inflation_series_id, actor_id=current_user.id))


@router.delete(_LINE + "/target", status_code=status.HTTP_204_NO_CONTENT)
def delete_line_target(tender_id: int, round_id: int, offer_id: int, position_item_id: int,
                       db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return _write_decision(db, lambda: crud_kp_decisions.delete_target(
        db, tender_id, round_id, offer_id, position_item_id))


_OFFER = "/{tender_id}/rounds/{round_id}/our-price/offers/{offer_id}"


@router.get(_OFFER + "/export-preview")
def our_price_export_preview(tender_id: int, round_id: int, offer_id: int,
                             inflation_series_id: int | None = Query(default=None),
                             db: Session = Depends(get_db)):
    """Предпросмотр файла подрядчику (спека 4б §2.9, §2.11): шапка, столбцы и строки в том виде,
    в каком лягут в ячейки книги. Только чтение; `unknown_vat_base` и отказы ИПЦ — кодами."""
    try:
        header, rows = crud_kp_sent_files.build_file(
            db, tender_id, round_id, offer_id, inflation_series_id=inflation_series_id)
    except DomainError as e:
        raise_domain_error(e)
    return decimal_json(crud_kp_sent_files.preview_view(header, rows))


@router.post(_OFFER + "/export")
def our_price_export(tender_id: int, round_id: int, offer_id: int,
                     inflation_series_id: int | None = Query(default=None),
                     db: Session = Depends(get_db), storage: Storage = Depends(get_storage),
                     current_user: User = Depends(get_current_user)):
    """Выгрузка файла подрядчику (спека 4б §2.9): тело — книга xlsx, в `kp_sent_files` одна запись.
    Право — любой авторизованный (`member`); транзакцию и чистку файла ведёт `export_file`."""
    try:
        content, filename = crud_kp_sent_files.export_file(
            db, storage, tender_id, round_id, offer_id,
            inflation_series_id=inflation_series_id, user_id=current_user.id)
    except DomainError as e:
        raise_domain_error(e)
    return xlsx_response(content, filename)


@router.get(_OFFER + "/sent-files")
def our_price_sent_files(tender_id: int, round_id: int, offer_id: int, db: Session = Depends(get_db)):
    """Отправленные файлы оффера, новые сверху (спека 4б §2.10, §2.11)."""
    try:
        return decimal_json(crud_kp_sent_files.list_sent_files(db, tender_id, round_id, offer_id))
    except DomainError as e:
        raise_domain_error(e)


@router.get(_OFFER + "/sent-files/{file_id}/file")
def our_price_sent_file(tender_id: int, round_id: int, offer_id: int, file_id: int,
                        db: Session = Depends(get_db), storage: Storage = Depends(get_storage)):
    """Выдача отправленного файла — только через авторизованный `GET` (`AGENTS.md` §8).
    Чужой или неизвестный файл — 404; пропавший с диска — 410, запись остаётся."""
    try:
        record = crud_kp_sent_files.sent_file(db, tender_id, round_id, offer_id, file_id)
    except DomainError as e:
        raise_domain_error(e)
    try:
        handle = storage.get(record.file_key)
    except StorageFileNotFound as exc:
        raise HTTPException(status.HTTP_410_GONE, "Файл больше не хранится: он пропал из хранилища.") from exc
    except StorageKeyError as exc:
        log.error("Отправленный файл %d: некорректный file_key в БД", file_id)
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, "Некорректная ссылка на файл.") from exc
    return ClosingStreamingResponse(
        handle,
        media_type=XLSX_MEDIA_TYPE,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(record.filename)}"},
    )


@router.get("/{tender_id}/stage-summary/{work_category_id}")
def stage_position_drilldown(tender_id: int, work_category_id: int,
                             offers: list[int] = Query(default=[]), db: Session = Depends(get_db)):
    """Разложение статьи свода по работам (спека 2026-08-30-position-drilldown-design.md §2.11)."""
    try:
        return decimal_json(crud_position_drilldown.build_position_drilldown(
            db, tender_id, work_category_id, offers))
    except DomainError as e:
        raise_domain_error(e)


@router.get("/{tender_id}/changes-export")
def changes_export(tender_id: int, db: Session = Depends(get_db)):
    """Книга «Изменения КП» — лист на каждого участника с двумя и более сметами
    (спека 2026-09-16-tender-changes-export-design.md §2.1, §2.11; план фичи,
    Task 5).

    Хендлер только СВЯЗЫВАЕТ чтение (`crud.changes_export.load_book`) со
    сборкой книги (`services.excel_changes_export.build_changes_export`) —
    собственной арифметики здесь нет: второй экземпляр правила, посчитанный
    прямо в роутере, разошёлся бы с первым (тот же довод, что у `stage_summary`
    и у выгрузок `routers/reports.py`).

    Между ними — ОБЯЗАТЕЛЬНОЕ преобразование типов `services.changes_export.
    build_sheet`: `load_book` отдаёт `list[SheetInput]` (сырые счётчики,
    задача 3), `build_changes_export` принимает готовые `Sheet` (свёртка, Δ,
    тождество состава — задача 2). Это не арифметика роутера — `build_sheet`
    целиком живёт в чистом слое задачи 2, роутер лишь применяет его к каждому
    участнику, как применяет `xlsx_response`/`safe_filename_part` к готовому
    результату.

    Отказы `crud.changes_export.load_book` — `404 tender_not_found` (тендера
    нет) и `422 no_comparable_participants` (ни одного участника с двумя и
    более сметами) — уезжают объектом `detail` через `raise_domain_error`, как
    и остальные кодированные отказы этого роутера.

    Права — чтение: `admin` и `member`, без отдельной зависимости на роль —
    маршрутизатор целиком под `dependencies=[Depends(get_current_user)]`
    (`main.py`), тем же способом, что `get_tender` и `stage_summary` выше.

    Имя файла — номер тендера через `safe_filename_part` с фолбэком
    `"тендер"` (план фичи, решение 2): книга тендера не подписывается словом
    «договор», зашитым в фолбэк отчётов `routers/reports.py`.
    """
    try:
        raw_sheets = crud_changes_export.load_book(db, tender_id)
    except DomainError as e:
        raise_domain_error(e)

    sheets = [changes_export_sheet.build_sheet(raw) for raw in raw_sheets]

    # `db.get` не добавляет запроса: `load_book` уже прочитал этот тендер
    # (проверка на 404) в ТОЙ ЖЕ сессии, и объект живёт в identity map.
    tender = db.get(Tender, tender_id)
    content = build_changes_export(
        sheets,
        tender_header={"tender_number": tender.tender_number, "tender_title": tender.title},
    )
    number = safe_filename_part(tender.tender_number, fallback="тендер")
    return xlsx_response(content, f"Изменения КП {number}.xlsx")


@router.post("", status_code=status.HTTP_201_CREATED)
def create_tender(body: TenderCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    try:
        card = crud_tenders.create_tender(db, object_id=body.object_id, title=body.title,
                                          tender_number=body.tender_number, notes=body.notes,
                                          work_type_id=body.work_type_id,
                                          object_rate_class_id=body.object_rate_class_id)
    except DomainError as e:
        raise_domain_error(e)
    return decimal_json(card, status.HTTP_201_CREATED)


@router.patch("/{tender_id}")
def update_tender(tender_id: int, body: TenderUpdate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    fields = body.model_dump(exclude_unset=True)
    if "work_type_id" in fields and fields["work_type_id"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Поле work_type_id не может быть null.")
    try:
        return decimal_json(crud_tenders.update_tender(db, tender_id, **fields))
    except DomainError as e:
        raise_domain_error(e)


@router.delete("/{tender_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_tender(tender_id: int, db: Session = Depends(get_db), storage: Storage = Depends(get_storage),
                  _: User = Depends(require_admin)):
    try:
        file_keys = crud_tenders.delete_tender(db, tender_id)
    except DomainError as e:
        raise_domain_error(e)
    purge_files_best_effort(storage, file_keys, context=f"Удаление тендера {tender_id}")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{tender_id}/awards", status_code=status.HTTP_201_CREATED)
def award_winner(tender_id: int, body: AwardCreate, db: Session = Depends(get_db),
                 current_user: User = Depends(require_admin)):
    """Отметить победителем участника по КП финального этапа (спека Б2 §2.4, §2.6)."""
    try:
        card = crud_tender_awards.award_winner(db, tender_id, offer_id=body.offer_id, user_id=current_user.id)
    except DomainError as e:
        raise_domain_error(e)
    return decimal_json(card, status.HTTP_201_CREATED)


@router.delete("/{tender_id}/awards/{award_id}")
def remove_award(tender_id: int, award_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Снять действующую отметку (спека Б2 §2.6): в истории тендера она не остаётся."""
    try:
        return decimal_json(crud_tender_awards.remove_award(db, tender_id, award_id))
    except DomainError as e:
        raise_domain_error(e)


@router.post("/{tender_id}/awards/{award_id}/not-concluded")
def mark_award_not_concluded(tender_id: int, award_id: int, body: AwardNotConcluded,
                             db: Session = Depends(get_db), current_user: User = Depends(require_admin)):
    """«Договор не заключён»: отметка закрывается и остаётся в истории (спека Б2 §2.6)."""
    try:
        card = crud_tender_awards.mark_not_concluded(
            db, tender_id, award_id, not_concluded_on=body.not_concluded_on, note=body.note,
            user_id=current_user.id,
        )
    except DomainError as e:
        raise_domain_error(e)
    return decimal_json(card)


@router.get("/{tender_id}/awards/{award_id}/contract-candidates")
def award_contract_candidates(tender_id: int, award_id: int, db: Session = Depends(get_db)):
    """Договоры того же объекта и подрядчика без основания. Права — аутентификация
    роутера: чтение доступно `member`."""
    try:
        return decimal_json(crud_tender_awards.contract_candidates(db, tender_id, award_id))
    except DomainError as e:
        raise_domain_error(e)


@router.post("/{tender_id}/awards/{award_id}/link")
def link_award_contract(tender_id: int, award_id: int, body: AwardLink, db: Session = Depends(get_db),
                        _: User = Depends(require_admin)):
    """Привязать существующий договор к действующей отметке (спека Б2 §2.6)."""
    try:
        card = crud_tender_awards.link_contract(db, tender_id, award_id, contract_id=body.contract_id)
    except DomainError as e:
        raise_domain_error(e)
    return decimal_json(card)


@router.post("/{tender_id}/awards/{award_id}/contract", status_code=status.HTTP_202_ACCEPTED)
def create_award_contract(
    tender_id: int, award_id: int, body: ContractFromAward, background: BackgroundTasks,
    db: Session = Depends(get_db), storage: Storage = Depends(get_storage),
    session_factory=Depends(get_session_factory), _: User = Depends(require_admin),
):
    """Договор из КП победителя: договор и задание импорта копии создаются одной
    транзакцией, импорт идёт фоном (спека Б2 §2.5, §2.6)."""
    fields = crud_tender_awards.ContractFromAwardFields(**body.model_dump())
    try:
        contract, job = crud_tender_awards.create_contract_from_award(
            db, storage, tender_id, award_id, fields=fields,
        )
    except DomainError as e:
        raise_domain_error(e)
    background.add_task(run_import_job, job.id, session_factory=session_factory, storage=storage, replace=False)
    return decimal_json({"contract": contract, "job": job_response(db, job)}, status.HTTP_202_ACCEPTED)


@router.post("/{tender_id}/rounds", status_code=status.HTTP_201_CREATED)
def create_round(tender_id: int, body: RoundCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    try:
        card = crud_tenders.create_round(db, tender_id, stage_no=body.stage_no, label=body.label, held_on=body.held_on)
    except DomainError as e:
        raise_domain_error(e)
    return decimal_json(card, status.HTTP_201_CREATED)


@router.patch("/{tender_id}/rounds/{round_id}")
def update_round(tender_id: int, round_id: int, body: RoundUpdate, db: Session = Depends(get_db),
                 _: User = Depends(require_admin)):
    fields = body.model_dump(exclude_unset=True)
    try:
        return decimal_json(crud_tenders.update_round(db, tender_id, round_id, **fields))
    except DomainError as e:
        raise_domain_error(e)


@router.delete("/{tender_id}/rounds/{round_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_round(tender_id: int, round_id: int, db: Session = Depends(get_db),
                 storage: Storage = Depends(get_storage), _: User = Depends(require_admin)):
    try:
        file_keys = crud_tenders.delete_round(db, tender_id, round_id)
    except DomainError as e:
        raise_domain_error(e)
    purge_files_best_effort(storage, file_keys, context=f"Удаление раунда {round_id} тендера {tender_id}")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{tender_id}/rounds/{round_id}/import-jobs")
def list_round_import_jobs(tender_id: int, round_id: int, db: Session = Depends(get_db)):
    try:
        return crud_tenders.list_round_import_jobs(db, tender_id, round_id)
    except DomainError as e:
        raise_domain_error(e)


@router.get("/{tender_id}/rounds/{round_id}/unallocated")
def round_unallocated(tender_id: int, round_id: int, db: Session = Depends(get_db)):
    """Этапный разнос: разделы раунда без единого решения (спека этапного
    разноса §2.3). Права — аутентификация роутера, `member` вправе."""
    try:
        return decimal_json(crud_ru.build_round_unallocated(db, tender_id, round_id))
    except DomainError as e:
        raise_domain_error(e)
    except crud_ru.RoundMappingBroken:
        log.error("Этапный разнос: проекции раунда %s расходятся", round_id, exc_info=True)
        raise


class RoundOverridePut(BaseModel):
    lot_key: str
    position_key_in_proposal: str
    work_category_id: int
    # ОБЯЗАТЕЛЬНОЕ nullable (спека этапного разноса §2.4): семантики «omitted»
    # нет, тело всегда объявляет заметку целиком, явный null — явная очистка.
    # Пустая и пробельная строка нормализуются в null валидатором ниже —
    # решение оркестратора 02.09.2026 по находке ревью задачи 6 (НЕ решение
    # пользователя: тот утверждал спеку, а этот случай спека не разбирает).
    # Экран уже схлопывает пустое поле в null перед отправкой, нормализация на
    # сервере делает это частью контракта, а не любезностью клиента, которую
    # легко забыть у другого потребителя.
    note: str | None = Field(max_length=2000)

    @field_validator("note")
    @classmethod
    def _blank_note_is_null(cls, value: str | None) -> str | None:
        """Пустая или пробельная заметка становится `null` — только у
        РАУНДОВОГО тела (задание, ГЕЙТ 3): без этого `""` у одной offer-сметы
        и `null` у другой читались бы как РАЗНЫЕ значения полного вектора
        (§2.2) и давали бы `conflict` по одной лишь орфографии отсутствия
        заметки, хотя обе формы значат «заметки нет» — конфликт обязан
        сигналить настоящее расхождение, а не два способа написать одно и то
        же. Выразить «намеренно пустая, а не никакая» заметку пользователю
        нечем, так что нормализация ничего не теряет.

        Решение по трим на границах, а НЕ по содержимому: обрезается только
        то, что определяет пустоту (`value.strip()`), сама сохранённая строка
        реальной заметки идёт ДАЛЬШЕ нетронутой — ни в середине, ни по краям.
        Точно так же — по-сметный роутер (`routers/category_overrides.py`) НЕ
        трогается этим решением: спека требует его схему, сервис, панель и
        хуки паспорта оставить как есть, и его `""` по-прежнему может дойти
        до БД буквально — известный, принятый в стороне риск, не устраняемый
        здесь.
        """
        if value is not None and value.strip() == "":
            return None
        return value


class RoundOverrideDelete(BaseModel):
    lot_key: str
    position_key_in_proposal: str


def _round_override(db: Session, action, **kwargs):
    """Транзакцию ведёт роутер (§2.4): commit на успехе, rollback на любом
    отказе. `set_round_override`/`clear_round_override` пишут и флешат
    решения ДО пересчёта — отказ пересчёта (например `structure_disabled`)
    застаёт уже флешнутые строки в сессии, и без rollback здесь они остались
    бы видимыми. `RoundMappingBroken` — порча наших данных: лог и 500, как
    `mapping_broken` по-сметного роутера.

    `round_id` для лога берётся ИМЕННО из `kwargs["round_id"]`, а НЕ отдельным
    позиционным параметром этой функции — план предлагал сигнатуру
    `_round_override(db, round_id, action, **kwargs)`, но оба вызывающих ниже
    обязаны класть `round_id` в `kwargs` тоже (он нужен самому сервису внутри
    `action`), и тогда позиционный `round_id` ЗДЕСЬ получал бы то же имя
    ВТОРОЙ раз через `**kwargs` при вызове — `TypeError: got multiple values
    for argument 'round_id'` на КАЖДОМ вызове, что и произошло при первой
    реализации по сценарию плана. Это дефект самого плана, не опечатка одной
    реализации: НЕ возвращай `round_id` в сигнатуру этой функции отдельным
    параметром — вернёшь и этот `TypeError`.
    """
    try:
        result = action(db, **kwargs)
        db.commit()
    except DomainError as e:
        db.rollback()
        raise_domain_error(e)
    except crud_ru.RoundMappingBroken:
        db.rollback()
        log.error("Этапный разнос: проекции раунда %s расходятся", kwargs["round_id"], exc_info=True)
        raise
    except Exception:
        db.rollback()
        raise
    return {"chapters_updated": result.chapters_updated,
            "additional_works_updated": result.additional_works_updated,
            "chapters_manual": result.chapters_manual}


@router.put("/{tender_id}/rounds/{round_id}/category-overrides")
def put_round_override(tender_id: int, round_id: int, body: RoundOverridePut, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    """Единое решение по логическому разделу во ВСЕХ offer-сметах раунда
    (§2.4). Права — аутентификация роутера, `member` вправе."""
    return _round_override(db, rco.set_round_override, tender_id=tender_id, round_id=round_id,
                           lot_key=body.lot_key, position_key_in_proposal=body.position_key_in_proposal,
                           work_category_id=body.work_category_id, note=body.note, user_id=current_user.id)


@router.delete("/{tender_id}/rounds/{round_id}/category-overrides")
def delete_round_override(tender_id: int, round_id: int, body: RoundOverrideDelete, db: Session = Depends(get_db)):
    """Снять решение во всех offer-сметах раунда; частичное и конфликтное
    состояния тоже приводит к «без решения» (§2.4).

    Логический ключ едет в ТЕЛЕ, не в пути (§2.4) — решение спеки, а не
    недосмотр: `position_key_in_proposal` — строка из файла, её место в URL
    потребовало бы экранирования без выгоды. Из этого следует, что клиент
    ОБЯЗАН отправить тело у DELETE-запроса — фронтовый хук уже это делает
    (значение уходит как payload запроса)."""
    return _round_override(db, rco.clear_round_override, tender_id=tender_id, round_id=round_id,
                           lot_key=body.lot_key, position_key_in_proposal=body.position_key_in_proposal)


@router.delete("/{tender_id}/participants/{package_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_participant(tender_id: int, package_id: int, confirmation_token: str | None = Query(default=None),
                       db: Session = Depends(get_db), storage: Storage = Depends(get_storage),
                       _: User = Depends(require_admin)):
    try:
        crud_tenders.delete_participant(
            db, tender_id, package_id, confirmation_token=confirmation_token, storage=storage,
        )
    except DomainError as e:
        raise_domain_error(e)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{tender_id}/rounds/{round_id}/upload", status_code=status.HTTP_202_ACCEPTED)
def upload_round(
    tender_id: int, round_id: int, background: BackgroundTasks, response: Response,
    file: UploadFile = File(...), replace: bool = Form(default=False),
    db: Session = Depends(get_db), storage: Storage = Depends(get_storage),
    session_factory=Depends(get_session_factory), current_user: User = Depends(get_current_user),
):
    """Сводная таблица раунда → один job → N смет + baseline (спека §2.5).

    Правила повторной загрузки — те же три, что у договора (§5), с раундом
    вместо пары: 200 — текущий job (§2.12) с тем же sha256; 409 — сметы есть,
    файл другой, replace не передан; replace — admin.
    """
    if replace and current_user.role != UserRole.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Замена загруженного раунда доступна только администратору.")
    try:
        rnd = crud_tenders.get_round(db, tender_id, round_id)
    except DomainError as e:
        raise_domain_error(e)

    payload = _read_within_limit(file, settings.UPLOAD_MAX_SIZE_MB * 1024 * 1024)
    if not payload:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Файл пустой.")
    _validate_xlsx(file, payload)
    file_sha256 = hashlib.sha256(payload).hexdigest()

    running = crud_tenders.active_round_job(db, rnd.id)
    if running is not None:
        raise_domain_error(DomainError(
            status.HTTP_409_CONFLICT,
            f"Импорт этого раунда уже выполняется (задание {running.id}, статус «{running.status}»).",
            code="active_import", context={"job_id": running.id},
        ))

    current = crud_tenders.current_round_job(db, rnd.id)
    if current is not None and current.file_sha256 == file_sha256:
        response.status_code = status.HTTP_200_OK
        return job_response(db, current)
    if crud_tenders.round_estimate_ids(db, rnd.id) and not replace:
        message = "Раунд уже загружен; для замены всех его смет повторите запрос с replace=true."
        lost = crud_kp_decisions.count_round_decisions(db, rnd.id)
        context: dict[str, int] = {}
        if lost.total:
            context = {
                "agreements": lost.agreements, "comments": lost.comments, "rungs": lost.rungs,
                "targets": lost.targets,
            }
            message += (
                " Заменой будут удалены решения по строкам КП: "
                f"договорённостей — {lost.agreements}, комментариев — {lost.comments}, "
                f"ручных ступеней — {lost.rungs}, выбранных аналогов — {lost.targets}."
            )
        raise_domain_error(DomainError(
            status.HTTP_409_CONFLICT, message, code="replace_required", context=context,
        ))

    # До сохранения файла и до задания: отказ не оставляет следов. Правило
    # держит проверка `import_round` — отметку могут поставить после этой.
    try:
        crud_tender_awards.refuse_if_round_has_award(db, rnd.id, stage_no=rnd.stage_no, action="replace")
    except DomainError as e:
        raise_domain_error(e)

    file_key = storage.save(payload)
    try:
        job = ImportJob(round_id=rnd.id, filename=file.filename or "round.xlsx", file_key=file_key,
                        file_sha256=file_sha256, status=ImportJobStatus.pending.value)
        db.add(job)
        db.commit()
        db.refresh(job)
    except IntegrityError as exc:
        db.rollback()
        storage.delete(file_key)
        if ACTIVE_ROUND_INDEX in str(exc.orig):
            raise_domain_error(DomainError(
                status.HTTP_409_CONFLICT,
                "Импорт этого раунда уже запущен параллельным запросом.",
                code="active_import",
            ))
        raise
    except Exception:
        db.rollback()
        storage.delete(file_key)
        raise

    background.add_task(run_import_job, job.id, session_factory=session_factory, storage=storage, replace=replace)
    return job_response(db, job)
