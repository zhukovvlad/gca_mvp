"""Ветка строки сметы договора — чтение для страницы «Строка в смете договора»
(спека `2026-12-04-contract-estimate-line-design.md` §2).

Состав ответа — спека §2.3: договор, смета и плашка, цепочка разделов `path`,
записи раздела `rows`, блоки `prices`, `inflation`, `inflation_refusal`, `origin`.
Деньги считаются только функциями `money/vat.py`, `money/inflation.py` и
`services/our_price_money.py` теми же вызовами, что панель строки КП (спека §2.4):
`gross_to_net` → `adjust_amount` → `money_pair`; своих формул нет. Параметры
`vat_mode`, `single_rate`, `inflation_series_id`, `target_month` проверяются теми же
правилами, что у сравнения (`validate_display_params`).

Всё — чтение; число операторов SQL не зависит от размера сметы: читаются только
цепочка разделов и записи одного раздела.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from crud.analytics import get_latest_estimate
from crud.common import DomainError, iso
from crud.comparison import validate_display_params
from crud.estimate_totals import estimate_declared_vat_rate, estimate_total_including_vat
from crud.our_price_inflation import plan_history_inflation, round_target_month
from crud.our_price_load import kp_vat_bases
from models import (
    Contract,
    Contractor,
    Estimate,
    ImportJob,
    Lot,
    ObjectModel,
    Offer,
    PositionItem,
    Proposal,
    RateClass,
    Tender,
    TenderRound,
    UnitOfMeasure,
)
from money.inflation import YearMonth, adjust_amount, current_period
from money.vat import gross_to_net, quantize_money
from services.our_price_money import money_pair

#: Коды отказов по строке (спека §2.2); клиент выбирает по ним поведение страницы.
LINE_NOT_FOUND = "line_not_found"
LINE_NOT_IN_CONTRACT = "line_not_in_contract"
LINE_IS_CHAPTER = "line_is_chapter"
KP_LINE_NOT_FOUND = "kp_line_not_found"

#: Код отказа ряда индексов без собственного кода (`DomainError(404, …)` планировщика).
INFLATION_SERIES_NOT_FOUND = "inflation_series_not_found"

_VAT_OWN = "own"
_VAT_SINGLE = "single"
_VAT_NET = "net"

#: Предел глубины подъёма по цепочке разделов — страховка от цикла в данных
#: (составной FK держит принадлежность предложению, но не ацикличность).
_MAX_CHAIN_DEPTH = 200


def _month_text(month: YearMonth | None) -> str | None:
    return None if month is None else f"{month.year:04d}-{month.month:02d}"


def _contract_block(db: Session, contract_id: int) -> dict:
    row = db.execute(
        sa.select(Contract, ObjectModel.title, Contractor.title, RateClass.title)
        .join(ObjectModel, ObjectModel.id == Contract.object_id)
        .join(Contractor, Contractor.id == Contract.contractor_id)
        .outerjoin(RateClass, RateClass.id == ObjectModel.rate_class_id)
        .where(Contract.id == contract_id)
    ).first()
    if row is None:
        # Тот же отказ без кода, что у карточки договора (`get_contract_dict`).
        raise DomainError(404, f"Договор {contract_id} не найден.")
    contract, object_title, contractor_title, rate_class_title = row
    return {
        "id": contract.id,
        "number": contract.contract_number,
        "object_id": contract.object_id,
        "object_title": object_title,
        "contractor_title": contractor_title,
        "rate_class_title": rate_class_title,
        "signed_date": iso(contract.signed_date),
    }


@dataclass(frozen=True)
class _KpLine:
    """Строка КП, разрешённая по `kp_line`: полоса «откуда пришли» без цены, смета КП,
    этап и цена за единицу из файла КП (валовая, как лежит в записи)."""

    origin: dict
    estimate_id: int
    round_id: int
    unit_gross: Decimal | None


def _kp_origin(db: Session, kp_line_id: int) -> _KpLine | None:
    """Строка сметы КП и её цепочка `offer → round → tender`; `None` — строки КП
    нет или она не из сметы КП (`estimates.offer_id IS NULL`). Раздел КП
    «строкой панели» не бывает, поэтому тоже отвечает `None`."""
    row = db.execute(
        sa.select(
            PositionItem.id,
            PositionItem.job_title_in_proposal,
            UnitOfMeasure.symbol,
            Contractor.title,
            Estimate.id,
            Offer.id,
            TenderRound.id,
            TenderRound.stage_no,
            Tender.id,
            Tender.tender_number,
            Tender.title,
            PositionItem.unit_cost_total,
            Tender.object_id,
            ObjectModel.title,
        )
        .select_from(PositionItem)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(Estimate, Estimate.id == Lot.estimate_id)
        .join(Offer, Offer.id == Estimate.offer_id)
        .join(TenderRound, TenderRound.id == Offer.round_id)
        .join(Tender, Tender.id == Offer.tender_id)
        .join(ObjectModel, ObjectModel.id == Tender.object_id)
        .outerjoin(Contractor, Contractor.id == Proposal.contractor_id)
        .outerjoin(UnitOfMeasure, UnitOfMeasure.id == PositionItem.unit_id)
        .where(PositionItem.id == kp_line_id, PositionItem.is_chapter.is_(False))
    ).first()
    if row is None:
        return None
    (line_id, title, unit, contractor_title, estimate_id, offer_id, round_id, stage_no,
     tender_id, tender_number, tender_title, unit_gross, object_id, object_title) = row
    origin = {
        "kp_line_id": line_id,
        "title": title,
        "unit": unit,
        "contractor_title": contractor_title,
        "tender": {
            "id": tender_id,
            "tender_number": tender_number,
            "title": tender_title,
            "object": {"id": object_id, "title": object_title},
        },
        "round": {"id": round_id, "stage_no": stage_no},
        "offer_id": offer_id,
    }
    return _KpLine(origin, estimate_id, round_id, unit_gross)


def _return_to(origin: dict) -> dict:
    return {
        "tender_id": origin["tender"]["id"],
        "round_id": origin["round"]["id"],
        "offer_id": origin["offer_id"],
        "kp_line_id": origin["kp_line_id"],
    }


def _refuse(status: int, message: str, code: str, origin: dict | None) -> DomainError:
    """Отказ по строке договора; при разрешённой строке КП несёт контекст возврата."""
    context = {} if origin is None else {"return_to": _return_to(origin)}
    return DomainError(status, message, code=code, context=context)


@dataclass(frozen=True)
class _Pricing:
    """Как считать цены ветки: действующий режим НДС, база записей `base`, ставка
    показа `rate` (только `single`) и коэффициент сметы `factor` (или `None`)."""

    mode: str
    base: Decimal | None
    rate: Decimal | None
    factor: Decimal | None

    def money(self, value: Decimal | None, *, unit: bool) -> Decimal | None:
        """Значение записи `x` в режиме страницы (спека §2.4). `NULL` и не конечное —
        `None`; ноль файла — число. Цена за единицу не округляется, сумма — до копеек,
        кроме `own` без коэффициента: там значение файла как есть."""
        if value is None or not value.is_finite():
            return None
        if self.mode == _VAT_OWN:
            if self.factor is None:
                return value
            adjusted = adjust_amount(value, self.factor)
            return adjusted if unit else quantize_money(adjusted)
        assert self.base is not None  # режим без базы сводится к `own` выше по стеку
        net = gross_to_net(value, self.base)
        if self.factor is not None:
            net = adjust_amount(net, self.factor)
        pair = money_pair(net, self.rate if self.mode == _VAT_SINGLE else None, unit=unit)
        assert pair is not None
        return pair["shown"] if self.mode == _VAT_SINGLE else pair["net"]


def _chapter_row(item: PositionItem, pricing: _Pricing) -> dict:
    return {
        "position_item_id": item.id,
        "kind": "chapter",
        "number": item.chapter_number_in_proposal,
        "title": item.job_title_in_proposal,
        "total": pricing.money(item.total_cost_total, unit=False),
    }


def _item_row(item: PositionItem, unit: str | None, target_id: int, pricing: _Pricing) -> dict:
    return {
        "position_item_id": item.id,
        "kind": "item",
        "number": item.item_number_in_proposal,
        "title": item.job_title_in_proposal,
        "unit": unit,
        # Дизайн §4.1: количество — предложенное подрядчиком, а без него — объём заказчика.
        "quantity": item.suggested_quantity if item.suggested_quantity is not None else item.quantity,
        "unit_materials": pricing.money(item.unit_cost_materials, unit=True),
        "unit_works": pricing.money(item.unit_cost_works, unit=True),
        "unit_total": pricing.money(item.unit_cost_total, unit=True),
        "total": pricing.money(item.total_cost_total, unit=False),
        "is_target": item.id == target_id,
    }


def _chain(db: Session, chapter_item_id: int | None) -> list[PositionItem]:
    """Разделы от корня сметы до раздела строки, сверху вниз: подъём по
    `chapter_item_id` одним рекурсивным запросом."""
    if chapter_item_id is None:
        return []
    chain = (
        sa.select(
            PositionItem.id.label("id"),
            PositionItem.chapter_item_id.label("parent_id"),
            sa.literal(0).label("depth"),
        )
        .where(PositionItem.id == chapter_item_id)
        .cte("chapter_chain", recursive=True)
    )
    parent = aliased(PositionItem)
    chain = chain.union_all(
        sa.select(parent.id, parent.chapter_item_id, chain.c.depth + 1).where(
            parent.id == chain.c.parent_id, chain.c.depth < _MAX_CHAIN_DEPTH
        )
    )
    return list(
        db.execute(
            sa.select(PositionItem)
            .join(chain, chain.c.id == PositionItem.id)
            .order_by(chain.c.depth.desc())
        ).scalars()
    )


def _branch_rows(db: Session, line: PositionItem) -> list[tuple[PositionItem, str | None]]:
    """Все записи раздела строки в порядке файла (`length(key), key`, как у паспорта);
    у строки без раздела — записи корня её предложения без раздела."""
    in_chapter = (
        PositionItem.chapter_item_id.is_(None)
        if line.chapter_item_id is None
        else PositionItem.chapter_item_id == line.chapter_item_id
    )
    return [
        (item, unit)
        for item, unit in db.execute(
            sa.select(PositionItem, UnitOfMeasure.symbol)
            .outerjoin(UnitOfMeasure, UnitOfMeasure.id == PositionItem.unit_id)
            .where(PositionItem.proposal_id == line.proposal_id, in_chapter)
            .order_by(
                sa.func.length(PositionItem.position_key_in_proposal),
                PositionItem.position_key_in_proposal,
            )
        ).all()
    ]


def _estimate_block(db: Session, estimate: Estimate) -> dict:
    """Плашка сметы: от блока управления не зависит (спека §2.3)."""
    declared = (
        estimate.vat_rate_base_override
        if estimate.vat_rate_base_override is not None
        else estimate_declared_vat_rate(db, estimate.id)
    )
    latest = get_latest_estimate(db, estimate.contract_id)
    is_latest = latest is not None and latest.id == estimate.id
    return {
        "id": estimate.id,
        "amendment_no": estimate.amendment_no,
        "loaded_on": iso(estimate.created_at.date()) if estimate.created_at is not None else None,
        "total_with_vat": estimate_total_including_vat(db, estimate.id),
        "vat_rate": declared,
        "latest": is_latest,
        "latest_estimate": (
            None
            if is_latest or latest is None
            else {
                "amendment_no": latest.amendment_no,
                "loaded_on": iso(latest.created_at.date()) if latest.created_at is not None else None,
            }
        ),
        "file": _estimate_file(db, estimate),
    }


def _estimate_file(db: Session, estimate: Estimate) -> dict | None:
    """Исходный файл сметы для кнопки скачивания: задание сметы, а не ДС и не последней.
    `None` — у сметы нет задания (FK `ON DELETE SET NULL`). Статус задания не смотрим:
    у сметы он всегда `done`, а пропавший с диска файл выгрузка сама отдаёт как 410."""
    if estimate.import_job_id is None:
        return None
    row = db.execute(
        sa.select(ImportJob.id, ImportJob.filename, ImportJob.source_award_id).where(
            ImportJob.id == estimate.import_job_id
        )
    ).one_or_none()
    if row is None:
        return None
    return {
        "import_job_id": row.id,
        "filename": row.filename,
        "from_kp": row.source_award_id is not None,
    }


def _plan_inflation(
    db: Session,
    estimate_id: int,
    series_id: int,
    target_month: YearMonth | None,
    stage_month: YearMonth | None,
) -> tuple[Decimal | None, dict | None, dict | None]:
    """Коэффициент сметы, блок `inflation` и блок `inflation_refusal` (спека §2.5).

    Месяц без `target_month`: при строке КП — месяц этапа, иначе (и если у этапа его нет)
    текущий период. Отказы планировщика страницу не роняют: коэффициента нет, блок
    `inflation` пуст, причина — в `inflation_refusal`."""
    month = target_month or stage_month or current_period()
    try:
        plan = plan_history_inflation(db, [estimate_id], series_id=series_id, target_month=month)
    except DomainError as err:
        code = err.code if err.code is not None else INFLATION_SERIES_NOT_FOUND
        return None, None, {"code": code, "detail": err.detail}
    factor = plan.factor_by_estimate[estimate_id]
    block = {
        "series_id": plan.series_id,
        "series_name": plan.series_name,
        "target_month": plan.target_month,
        "factor": factor,
    }
    return factor, block, None


def _origin_price(kp: _KpLine, kp_rate: Decimal | None, mode: str, rate: Decimal | None) -> Decimal | None:
    """Цена за единицу строки КП в режиме страницы (спека §2.4): нетто — как `_net`
    экрана участника (`None`, если цены, базы КП нет или значение не конечное); `own` —
    в ставке КП, `single` — в ставке показа, `net` — нетто. По инфляции не приводится."""
    gross = kp.unit_gross
    if gross is None or kp_rate is None or not gross.is_finite():
        return None
    pair = money_pair(gross_to_net(gross, kp_rate), rate if mode == _VAT_SINGLE else kp_rate, unit=True)
    assert pair is not None
    return pair["net"] if mode == _VAT_NET else pair["shown"]


def build_contract_line(
    db: Session,
    contract_id: int,
    position_item_id: int,
    *,
    vat_mode: str = "own",
    single_rate: Decimal | None = None,
    inflation_series_id: int | None = None,
    target_month: YearMonth | None = None,
    kp_line_id: int | None = None,
) -> dict:
    """Ветка строки `position_item_id` в смете договора `contract_id`.

    **Порядок разрешения** (спека §2.2): проверки входа → договор → `kp_line`
    (запоминается, отказ откладывается) → строка договора (её отказ несёт
    `return_to`, если строка КП разрешилась) → отложенный `kp_line_not_found`.
    Поэтому, когда пропали обе строки, ответ — `line_not_found` без `return_to`:
    вернуться всё равно некуда.

    **Режим.** База записей `b` — `coalesce(vat_rate_base_override, vat_rate предложения)`
    (то же выражение, что у `load_work_history`). Без базы действует только `own`
    (`prices.own_only`). `single` без `single_rate` берёт ставку КП, а без КП — базу
    строки; в остальных режимах `prices.single_rate` — то, что запросили.
    """
    validate_display_params(vat_mode, single_rate, inflation_series_id, target_month)
    contract = _contract_block(db, contract_id)

    kp = _kp_origin(db, kp_line_id) if kp_line_id is not None else None
    origin = None if kp is None else dict(kp.origin)

    found = db.execute(
        sa.select(PositionItem, Estimate, Proposal.vat_rate)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(Estimate, Estimate.id == Lot.estimate_id)
        .where(PositionItem.id == position_item_id)
    ).first()
    if found is None:
        raise _refuse(404, f"Строка {position_item_id} не найдена.", LINE_NOT_FOUND, origin)
    line, estimate, proposal_rate = found
    if estimate.contract_id != contract_id:
        raise _refuse(
            404,
            f"Строка {position_item_id} не входит в смету договора {contract_id}.",
            LINE_NOT_IN_CONTRACT,
            origin,
        )
    if line.is_chapter:
        raise _refuse(404, f"Запись {position_item_id} — раздел, а не строка.", LINE_IS_CHAPTER, origin)
    if kp_line_id is not None and kp is None:
        raise DomainError(
            404, f"Строка предложения {kp_line_id} не найдена.", code=KP_LINE_NOT_FOUND
        )

    base = estimate.vat_rate_base_override if estimate.vat_rate_base_override is not None else proposal_rate
    kp_rate = None if kp is None else kp_vat_bases(db, [kp.estimate_id]).get(kp.estimate_id)

    mode = vat_mode if base is not None else _VAT_OWN
    rate = single_rate
    if mode == _VAT_SINGLE and rate is None:
        rate = kp_rate if kp_rate is not None else base

    stage_month = None if kp is None else round_target_month(db, kp.round_id)
    factor, inflation, refusal = None, None, None
    if inflation_series_id is not None:
        factor, inflation, refusal = _plan_inflation(
            db, estimate.id, inflation_series_id, target_month, stage_month
        )
    pricing = _Pricing(mode=mode, base=base, rate=rate, factor=factor)

    path = [_chapter_row(chapter, pricing) for chapter in _chain(db, line.chapter_item_id)]
    rows = [
        _chapter_row(item, pricing) if item.is_chapter else _item_row(item, unit, line.id, pricing)
        for item, unit in _branch_rows(db, line)
    ]

    if kp is not None:
        assert origin is not None
        origin["price"] = _origin_price(kp, kp_rate, mode, rate)
        origin["kp_rate"] = kp_rate
        origin["target_month"] = _month_text(stage_month)

    options = {value for value in (base, kp_rate, rate) if value is not None}
    return {
        "contract": contract,
        "estimate": _estimate_block(db, estimate),
        "line_id": line.id,
        "path": path,
        "rows": rows,
        "prices": {
            "vat_mode": mode,
            "single_rate": rate,
            "base_rate": base,
            "rate_options": sorted(options),
            "own_only": base is None,
        },
        "inflation": inflation,
        "inflation_refusal": refusal,
        "origin": origin,
    }
