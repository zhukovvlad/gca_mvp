"""Свод по этапам одного участника — проверка выбора, чтение входов, JSON
(спека 2026-08-27-stage-summary-design.md §2.3, §2.12, §2.16).

Арифметика — в `services/stage_summary.py`; здесь только запросы (фиксированное
число, не зависящее от числа колонок) и квантование на выходе.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from crud.common import DomainError, iso
from crud.estimate_totals import estimate_totals_including_vat
from crud.project_passport import CATEGORY_TOTALS
from crud.tender_participants import participant_no
from models import (
    Contractor,
    Estimate,
    EstimateAdditionalWork,
    EstimateCategoryOverride,
    Lot,
    Offer,
    OfferPackage,
    PositionItem,
    Proposal,
    Tender,
    TenderRound,
    WorkCategory,
)
from money.vat import quantize_money
from services import position_drilldown as posd
from services import stage_summary as ss
from services.category_rollup import CategoryRef, DirectTotals

CODE_OFFER_NOT_FOUND = "offer_not_found"
CODE_TOO_FEW = "too_few_offers"
CODE_ONE_PER_ROUND = "one_offer_per_round"
CODE_SINGLE_PARTICIPANT = "single_participant"
CODE_NO_ESTIMATE = "offer_has_no_estimate"
CODE_TENDER_NOT_FOUND = "tender_not_found"

_PCT = Decimal("0.1")


def _refuse(status: int, code: str, message: str, offers: Sequence[int]) -> DomainError:
    return DomainError(status, message, code=code, context={"offers": sorted(offers)})


def validate_selection(db: Session, tender_id: int, offer_ids: Sequence[int]):
    """Пять проверок §2.3 в порядке таблицы спеки; результат — строки
    (Offer, Estimate.id | None, TenderRound) по возрастанию stage_no."""
    wanted = list(dict.fromkeys(offer_ids))
    rows = db.execute(
        sa.select(Offer, Estimate.id, TenderRound)
        .join(TenderRound, TenderRound.id == Offer.round_id)
        .outerjoin(Estimate, Estimate.offer_id == Offer.id)
        .where(Offer.id.in_(wanted or [-1]), Offer.tender_id == tender_id)
        .order_by(TenderRound.stage_no)
    ).all()
    found = {r[0].id for r in rows}
    missing = [o for o in wanted if o not in found]
    if missing:
        raise _refuse(404, CODE_OFFER_NOT_FOUND, "Предложение не найдено в этом тендере.", missing)
    if len(rows) < 2:
        raise _refuse(422, CODE_TOO_FEW, "Для свода нужны хотя бы два предложения.", wanted)
    by_round: dict[int, list[int]] = {}
    for offer, _, rnd in rows:
        by_round.setdefault(rnd.id, []).append(offer.id)
    dup = [o for offers in by_round.values() if len(offers) > 1 for o in offers]
    if dup:
        raise _refuse(422, CODE_ONE_PER_ROUND, "В одном раунде можно выбрать только одно предложение.", dup)
    packages = {offer.package_id for offer, _, _ in rows}
    if len(packages) > 1:
        raise _refuse(422, CODE_SINGLE_PARTICIPANT, "Свод строится по одному участнику.", [r[0].id for r in rows])
    no_estimate = [offer.id for offer, estimate_id, _ in rows if estimate_id is None]
    if no_estimate:
        raise _refuse(422, CODE_NO_ESTIMATE, "У предложения нет сметы — раунд был заменён другим файлом.", no_estimate)
    return rows


def _sum_known(*values: Decimal | None) -> Decimal | None:
    """Сумма известных слагаемых; `None`, только если известных нет вовсе
    (тот же приём, что `project_passport._sum_known`).

    НЕ `(a or 0) + (b or 0)`: `Decimal('0')` — валидная сумма ветки, а не
    признак отсутствующей строки, и `or` не отличает настоящий ноль от
    `None` (документированная в этом проекте ловушка truthiness на `Decimal`).
    Неизвестное слагаемое остаётся ОТСУТСТВУЮЩИМ, а не нулём: у сметы с двумя
    лотами вторая строка VIEW может законно не нести суммы вовсе (амount is
    None), и это не должно погасить уже накопленную сумму первой строки.
    """
    known = [v for v in values if v is not None]
    return sum(known) if known else None


def _direct_by_estimate(db: Session, estimate_ids: list[int]) -> dict[int, dict]:
    """`{estimate_id -> {work_category_id | None -> {source -> DirectTotals}}}` — ВАЛОВЫЕ,
    накоплением по строкам VIEW (как `_direct_totals` паспорта, но без пересчёта ставки).

    Накопление, а не присваивание, нужно СМЕТЕ С НЕСКОЛЬКИМИ ЛОТАМИ одного
    участника: `v_category_totals` группируется ещё и по `proposal_id`
    (миграция 0012), и на статью со сметой из нескольких предложений придёт
    НЕСКОЛЬКО строк VIEW — присваивание молча оставило бы только последнюю."""
    out: dict[int, dict] = {e: {} for e in estimate_ids}
    for row in db.execute(sa.select(CATEGORY_TOTALS).where(CATEGORY_TOTALS.c.estimate_id.in_(estimate_ids))).all():
        bucket = out[row.estimate_id].setdefault(row.work_category_id, {})
        prev = bucket.get(row.source)
        amount = row.amount if prev is None else _sum_known(prev.amount, row.amount)
        bucket[row.source] = DirectTotals(
            amount=amount,
            row_count=row.row_count + (prev.row_count if prev else 0),
            rows_with_amount=row.rows_with_amount + (prev.rows_with_amount if prev else 0),
            rows_not_finite=row.rows_not_finite + (prev.rows_not_finite if prev else 0),
        )
    return out


def _rates_by_estimate(db: Session, estimate_ids: list[int]) -> dict[int, Decimal | None]:
    """Эффективная база НДС сметы: `COALESCE(estimates.vat_rate_base_override, единогласие
    Proposal.vat_rate)` (спека §1.3, §2.8) — то же правило, что у `v_category_totals` и
    `_vat_rate` паспорта, двумя запросами на список."""
    overrides = dict(db.execute(
        sa.select(Estimate.id, Estimate.vat_rate_base_override).where(Estimate.id.in_(estimate_ids))
    ).all())
    declared: dict[int, set] = {e: set() for e in estimate_ids}
    for estimate_id, rate in db.execute(
        sa.select(Lot.estimate_id, Proposal.vat_rate).join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id.in_(estimate_ids))
    ).all():
        declared[estimate_id].add(rate)
    out: dict[int, Decimal | None] = {}
    for e in estimate_ids:
        if overrides.get(e) is not None:
            out[e] = overrides[e]
        else:
            s = declared[e]
            out[e] = next(iter(s)) if len(s) == 1 and None not in s else None
    return out


def _overrides_by_estimate(db: Session, estimate_ids: list[int]) -> dict[int, tuple[int, object]]:
    rows = db.execute(
        sa.select(Lot.estimate_id, sa.func.count(), sa.func.max(EstimateCategoryOverride.assigned_at))
        .select_from(EstimateCategoryOverride)
        .join(PositionItem, PositionItem.id == EstimateCategoryOverride.position_item_id)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id.in_(estimate_ids)).group_by(Lot.estimate_id)
    ).all()
    found = {e: (n, last) for e, n, last in rows}
    return {e: found.get(e, (0, None)) for e in estimate_ids}


def _own_group_keys_by_category(db: Session, estimate_ids: Sequence[int]) -> dict[int, set[tuple]]:
    """Ключи групп разложения (§2.2 спеки фичи 4), СВОИ у каждой статьи — БЕЗ
    свёртки по дереву поддерева (свёртка — `ss.rollup_group_counts`). Одним
    запросом (`UNION ALL`) на весь свод, не на строку — бюджет фичи: один
    лишний запрос, и он не растёт ни с числом колонок (только `estimate_ids`
    в `IN`), ни с числом статей (читаем справочник целиком и раскладываем в
    Python, тот же приём, что `crud.position_drilldown.subtree_ids`).

    Ключ — ЗНАЧЕНИЕ БЕЗ СТАТЬИ, как у `load_groups`: каталожная позиция может
    стоять под статьёй-родителем на одном этапе и под статьёй-потомком на
    другом (уточнение классификации, §1.9), и объединение множеств у общего
    предка обязано узнать в них ОДНУ работу — для этого категория не входит
    в сам ключ, она только группирует ключи по узлу-владельцу (`category_id`
    словаря результата).

    `work_category_id IS NULL` с обеих сторон (глава без статьи / допработа
    без статьи) исключён явно: такие строки не входят ни в один узел
    классификатора и в разложение не попадают (§2.7, §1.7) — им сюда
    заходить нечего."""
    chapter = aliased(PositionItem)
    position_q = (
        sa.select(
            chapter.work_category_id.label("category_id"),
            sa.cast(PositionItem.catalog_position_id, sa.Text).label("key_a"),
        )
        .select_from(PositionItem)
        .join(chapter, sa.and_(chapter.id == PositionItem.chapter_item_id,
                               chapter.proposal_id == PositionItem.proposal_id))
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id.in_(estimate_ids), PositionItem.is_chapter.is_(False),
               chapter.work_category_id.isnot(None))
        .distinct()
    )
    extra_q = (
        sa.select(
            EstimateAdditionalWork.work_category_id.label("category_id"),
            sa.cast(Lot.lot_key, sa.Text).label("key_a"),
        )
        .add_columns(sa.cast(EstimateAdditionalWork.chapter_ref_raw, sa.Text).label("key_b"))
        .select_from(EstimateAdditionalWork)
        .join(Proposal, Proposal.id == EstimateAdditionalWork.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id.in_(estimate_ids), EstimateAdditionalWork.work_category_id.isnot(None))
        .distinct()
    )
    position_union = position_q.add_columns(sa.cast(sa.null(), sa.Text).label("key_b"),
                                            sa.literal(posd.KIND_POSITION).label("kind"))
    extra_union = extra_q.add_columns(sa.literal(posd.KIND_ADDITIONAL_WORKS).label("kind"))

    out: dict[int, set[tuple]] = defaultdict(set)
    for category_id, key_a, key_b, kind in db.execute(sa.union_all(position_union, extra_union)).all():
        if kind == posd.KIND_POSITION:
            # Непривязанная строка (`catalog_position_id IS NULL`) сворачивается
            # в ОДИН сентинел на узел — та же логика, что даёт `load_groups`
            # ОДНУ группу «Строки без каталожной привязки» на всё поддерево.
            key = (posd.KIND_UNMATCHED,) if key_a is None else (posd.KIND_POSITION, key_a)
        else:
            key = (posd.KIND_ADDITIONAL_WORKS, key_a, key_b)
        out[category_id].add(key)
    return out


def load_inputs(db: Session, selection) -> list[ss.ColumnInput]:
    estimate_ids = [estimate_id for _, estimate_id, _ in selection]
    direct = _direct_by_estimate(db, estimate_ids)
    rates = _rates_by_estimate(db, estimate_ids)
    totals = estimate_totals_including_vat(db, estimate_ids)
    overrides = _overrides_by_estimate(db, estimate_ids)
    return [
        ss.ColumnInput(offer_id=offer.id, estimate_id=estimate_id, round_id=rnd.id, stage_no=rnd.stage_no,
                       label=rnd.label, held_on=rnd.held_on, vat_rate_base=rates[estimate_id],
                       direct=direct[estimate_id], file_total_gross=totals[estimate_id],
                       overrides_count=overrides[estimate_id][0], overrides_last_at=overrides[estimate_id][1])
        for offer, estimate_id, rnd in selection
    ]


def money_str(v: Decimal | None) -> str | None:
    """Деньги в строку через `quantize_money` — ПУБЛИЧНОЕ правило сериализации,
    одно на свод и на разложение статьи (`crud/position_drilldown.py`, спека
    2026-08-30-position-drilldown-design.md §2.11): второй копии этого правила
    быть не должно, иначе они разойдутся незаметно."""
    q = quantize_money(v)
    return None if q is None else str(q)


def pct_str(v: Decimal | None) -> str | None:
    """Процент в строку с одним знаком после запятой — то же правило одно на
    свод и на разложение статьи, см. докстроку `money_str`."""
    return None if v is None else str(v.quantize(_PCT, rounding=ROUND_HALF_UP))


def money_pair(net: Decimal | None, shown: Decimal | None) -> dict | None:
    """Сумма в двух видах: нетто и в ставке КП. Нет нетто — нет суммы вовсе."""
    return None if net is None else {"net": money_str(net), "shown": money_str(shown)}


def bases_for(rates: Sequence[Decimal | None]) -> tuple[ss.TaxBasis, ss.TaxBasis, ss.TaxBasis | None]:
    """Выбор по ставкам и оси проходов ядра: нетто всегда, брутто — только при
    одной известной ставке."""
    picked = ss.pick_tax_basis(rates)
    if picked.basis == ss.TAX_NONE:
        return picked, picked, None
    net = ss.TaxBasis(ss.TAX_NET, picked.reason, None)
    return picked, net, picked if picked.basis == ss.TAX_GROSS else None


def display_json(picked: ss.TaxBasis, rates: Sequence[Decimal | None]) -> dict:
    return {"shown_available": picked.basis == ss.TAX_GROSS, "reason": picked.reason,
            "rates_by_column": [None if r is None else str(r) for r in rates], "price_level": "nominal"}


def beside(net: Sequence, gross: Sequence | None):
    """Пары «нетто, брутто» по позициям; без прохода брутто второй элемент — `None`."""
    return zip(net, [None] * len(net) if gross is None else gross, strict=True)


def change_json(net: ss.Change, gross: ss.Change | None) -> dict:
    """Сериализация пары `ss.Change` — то же правило одно на свод и на разложение
    статьи, см. докстроку `money_str`. Вид, процент и направление — из нетто."""
    return {"kind": net.kind, "pct": pct_str(net.value) if net.kind == ss.KIND_PERCENT else None,
            "amount": money_pair(net.delta, None if gross is None else gross.delta),
            "direction": net.direction, "reason": net.reason}


def _cell(c: ss.Cell, gross: ss.Cell | None) -> dict:
    return {"state": c.state, "amount": money_pair(c.shown, gross and gross.shown),
            "amount_unavailable_reason": c.unavailable_reason,
            "additional_works_amount": money_pair(c.additional_works_shown, gross and gross.additional_works_shown),
            "rows": {"row_count": c.rows.row_count, "rows_with_amount": c.rows.rows_with_amount,
                     "rows_not_finite": c.rows.rows_not_finite},
            "change": change_json(c.change, gross and gross.change)}


def _total_cell(c: ss.TotalCell, gross: ss.TotalCell | None) -> dict:
    """§2.16 (ревизия 28.08.2026): `TotalCell` — АГРЕГАТ, без `state` и без
    `additional_works_amount` (спека перечисляет их отсутствие явно). Отдельный
    сериализатор, а не `_cell`, потому что у типов теперь разные поля, а не
    только разные значения одних и тех же."""
    return {"amount": money_pair(c.shown, gross and gross.shown),
            "amount_unavailable_reason": c.unavailable_reason,
            "rows": {"row_count": c.rows.row_count, "rows_with_amount": c.rows.rows_with_amount,
                     "rows_not_finite": c.rows.rows_not_finite},
            "change": change_json(c.change, gross and gross.change)}


def _row(r: ss.SummaryRow, gross: ss.SummaryRow | None, group_counts: Mapping[int, int]) -> dict:
    return {"work_category_id": None if r.ref is None else r.ref.id,
            "code": None if r.ref is None else r.ref.code,
            "title": "Нераспределённое" if r.ref is None else r.ref.title,
            "is_unallocated": r.is_unallocated,
            # §2.12 спеки фичи 4: есть ли в ПОДДЕРЕВЕ строки разложения хотя бы
            # в одной выбранной колонке. row_count узла уже включает всё
            # поддерево по ОБЕИМ ветвям (позиции + допработы) — см. комментарий
            # у total_row_counts в services/stage_summary.compute_summary.
            # У «Нераспределённого» — всегда false: разложение адресуется
            # work_category_id, которого у этой строки нет, и обещать раскрытие,
            # которого нельзя запросить, контракт не должен.
            "has_drilldown_rows": (not r.is_unallocated
                                   and any(c.rows.row_count > 0 for c in r.cells)),
            # Число ГРУПП разложения поддерева (спека фичи 4 §2.1, «Работы · N»
            # до первой загрузки самого разложения) — контрпара `has_drilldown_rows`
            # выше: обе величины считаются НЕЗАВИСИМО (одна — по счётчику строк
            # `v_category_totals`, другая — сверёткой ключей `load_groups`), но
            # обязаны соглашаться (тест `test_has_drilldown_rows_agrees_with_
            # drilldown_group_count`). У «Нераспределённого» — всегда 0: у него
            # нет `work_category_id`, поэтому и точки в дереве группировки нет.
            "drilldown_group_count": (0 if r.ref is None else group_counts.get(r.ref.id, 0)),
            "cells": [_cell(c, g) for c, g in beside(r.cells, gross and gross.cells)],
            "bargain": change_json(r.bargain, gross and gross.bargain),
            "contribution": {"value": money_pair(r.contribution.value, gross and gross.contribution.value),
                             "direction": r.contribution.direction, "reason": r.contribution.reason},
            "children": [_row(ch, g, group_counts) for ch, g in beside(r.children, gross and gross.children)]}


def _remainder(net: ss.Remainder | None, gross: ss.Remainder | None) -> dict | None:
    if net is None:
        return None
    return {"amount": money_pair(net.amount, gross and gross.amount),
            "unallocated": money_pair(net.unallocated, gross and gross.unallocated)}


def build_stage_summary(db: Session, tender_id: int, offer_ids: Sequence[int]) -> dict:
    tender = db.get(Tender, tender_id)
    if tender is None:
        # Свой код, а не `get_tender`: у свода detail — ОДИН объект у 404 и 422 (§2.16),
        # строковый detail карточки тендера сюда не годится.
        raise _refuse(404, CODE_TENDER_NOT_FOUND, f"Тендер {tender_id} не найден.", list(offer_ids))
    selection = validate_selection(db, tender_id, offer_ids)
    columns = load_inputs(db, selection)
    package_id = selection[0][0].package_id
    package, contractor, participant_number = db.execute(
        sa.select(OfferPackage, Contractor, participant_no()).join(Contractor, Contractor.id == OfferPackage.contractor_id)
        .where(OfferPackage.id == package_id)
    ).one()
    selected_offer_ids = {offer.id for offer, _, _ in selection}
    stage_rows = db.execute(
        sa.select(TenderRound.stage_no, TenderRound.label, Offer.id)
        .select_from(Offer).join(Estimate, Estimate.offer_id == Offer.id)
        .join(TenderRound, TenderRound.id == Offer.round_id)
        .where(Offer.package_id == package_id).order_by(TenderRound.stage_no)
    ).all()
    stages = [{"stage_no": s, "label": lbl, "offer_id": oid, "selected": oid in selected_offer_ids}
              for s, lbl, oid in stage_rows]
    rounds_with_estimate = len(stages)
    last_estimate_id = columns[-1].estimate_id
    last_positions = db.execute(
        sa.select(sa.func.count()).select_from(PositionItem)
        .join(Proposal, Proposal.id == PositionItem.proposal_id).join(Lot, Lot.id == Proposal.lot_id)
        .where(Lot.estimate_id == last_estimate_id, PositionItem.is_chapter.is_(False))
    ).scalar_one()
    refs = [CategoryRef(id=c.id, code=c.code, title=c.title, parent_id=c.parent_id, is_bucket=c.is_bucket,
                        sort_order=c.sort_order) for c in db.execute(sa.select(WorkCategory)).scalars().all()]
    estimate_ids = [c.estimate_id for c in columns]
    own_group_keys = _own_group_keys_by_category(db, estimate_ids)
    group_counts = ss.rollup_group_counts(refs, own_group_keys)

    rates = [c.vat_rate_base for c in columns]
    picked, net_basis, gross_basis = bases_for(rates)
    result = ss.compute_summary(columns, refs, basis=net_basis)
    gross = None if gross_basis is None else ss.compute_summary(columns, refs, basis=gross_basis)

    return {
        "tender": {"id": tender.id, "tender_number": tender.tender_number, "title": tender.title,
                   "object_title": tender.object.title},
        "participant": {"package_id": package.id, "no": participant_number,
                        "contractor_id": contractor.id, "title": contractor.title,
                        "inn": contractor.inn, "rounds_with_estimate": rounds_with_estimate, "stages": stages},
        "columns": [{
            "kind": "round", "offer_id": c.input.offer_id, "estimate_id": c.input.estimate_id,
            "round_id": c.input.round_id, "stage_no": c.input.stage_no, "label": c.input.label,
            "held_on": iso(c.input.held_on), "vat_rate_base": None if c.input.vat_rate_base is None else str(c.input.vat_rate_base),
            "vat_state": c.vat_state, "total": money_pair(c.total_shown, g and g.total_shown),
            "total_change": change_json(c.total_change, g and g.total_change),
            "manual_overrides": {"count": c.input.overrides_count, "last_at": iso(c.input.overrides_last_at)},
            "convergence": {"categories_sum": money_str(c.convergence.categories_sum_gross),
                            "file_total": money_str(c.convergence.file_total_gross),
                            "converged": c.convergence.converged, "delta": money_str(c.convergence.delta),
                            "reason": c.convergence.reason},
        } for c, g in beside(result.columns, gross and gross.columns)],
        "rows": [_row(r, g, group_counts) for r, g in beside(result.rows, gross and gross.rows)],
        "unallocated": _row(result.unallocated, gross and gross.unallocated, group_counts),
        "total": {"cells": [_total_cell(c, g)
                            for c, g in beside(result.total_cells, gross and gross.total_cells)]},
        "display": display_json(picked, rates),
        "kpi": {"stages_selected": result.kpi.stages_selected, "stages_loaded": rounds_with_estimate,
                "last_stage_positions": last_positions, "categories_with_amount": result.kpi.categories_with_amount,
                "categories_total": result.kpi.categories_total,
                "first_to_last": change_json(result.kpi.first_to_last, gross and gross.kpi.first_to_last)},
        "remainder": _remainder(result.remainder, gross and gross.remainder),
    }
