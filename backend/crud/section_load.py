"""Рабочие строки смет в статьях видов разделов.

Число запросов не зависит ни от числа смет, ни от числа строк. Какие сметы брать
(последние сметы договоров, КП этапа), решает вызывающий.
"""
from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal, InvalidOperation

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from crud.our_price_load import category_tree, kp_vat_bases
from models import (
    CatalogContext,
    ContextMember,
    ContextParameterValue,
    FamilyParameter,
    FamilyParameterValue,
    Lot,
    PositionItem,
    Proposal,
    UnitOfMeasure,
    WorkFamily,
    WorkVariant,
)
from services.section_kinds import KindSpec
from services.section_rows import SectionRow
from services.work_variants import normalize_value

#: Параметр толщины опознаётся по имени: номер параметра меняется с версией схемы.
_THICKNESS_NAME = normalize_value("Толщина стены, мм")


def load_section_rows(
    db: Session, estimate_ids: Sequence[int], kinds: Sequence[KindSpec]
) -> dict[int, list[SectionRow]]:
    """Смета → рабочие строки всех статей видов одним списком, в порядке сметы
    (лот, затем `id`); статья вида строки — `work_category_id`.

    Статья строки — статья её раздела, с учётом ручного разноса. При вложенных
    статьях видов строка принадлежит ближайшей.
    """
    result: dict[int, list[SectionRow]] = {estimate_id: [] for estimate_id in estimate_ids}
    if not result or not kinds:
        return result
    ids = list(result)
    kind_categories = {kind.work_category_id for kind in kinds}
    _, tree = category_tree(db)

    def owner_of(category_id: int | None) -> int | None:
        while category_id is not None:
            if category_id in kind_categories:
                return category_id
            category_id = tree[category_id].parent_id
        return None

    branches = [category_id for category_id in tree if owner_of(category_id) is not None]
    chapters = {
        chapter_id: (parent_id, title, category_id)
        for chapter_id, parent_id, title, category_id in db.execute(
            sa.select(
                PositionItem.id,
                PositionItem.chapter_item_id,
                PositionItem.job_title_in_proposal,
                PositionItem.work_category_id,
            )
            .join(Proposal, Proposal.id == PositionItem.proposal_id)
            .join(Lot, Lot.id == Proposal.lot_id)
            .where(Lot.estimate_id.in_(ids), PositionItem.is_chapter.is_(True))
        )
    }
    chapter = aliased(PositionItem)
    family_id = sa.func.coalesce(WorkVariant.family_id, CatalogContext.work_family_id)
    rows = db.execute(
        sa.select(
            Lot.estimate_id,
            Lot.lot_key,
            PositionItem.id.label("item_id"),
            PositionItem.position_key_in_proposal,
            PositionItem.job_title_in_proposal,
            PositionItem.chapter_item_id,
            chapter.work_category_id,
            UnitOfMeasure.code.label("unit_code"),
            PositionItem.quantity,
            PositionItem.suggested_quantity,
            PositionItem.unit_cost_total,
            PositionItem.total_cost_total,
            PositionItem.comment_contractor,
            CatalogContext.id.label("context_id"),
            CatalogContext.semantic_kind,
            WorkFamily.id.label("family_id"),
            WorkFamily.title.label("family_title"),
        )
        .select_from(PositionItem)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(chapter, chapter.id == PositionItem.chapter_item_id)
        .outerjoin(UnitOfMeasure, UnitOfMeasure.id == PositionItem.unit_id)
        .outerjoin(ContextMember, ContextMember.position_item_id == PositionItem.id)
        .outerjoin(CatalogContext, CatalogContext.id == ContextMember.context_id)
        .outerjoin(WorkVariant, WorkVariant.id == CatalogContext.work_variant_id)
        .outerjoin(WorkFamily, WorkFamily.id == family_id)
        .where(
            Lot.estimate_id.in_(ids),
            PositionItem.is_chapter.is_(False),
            chapter.work_category_id.in_(branches),
        )
        .order_by(Lot.estimate_id, Lot.id, PositionItem.id)
    ).all()
    thickness = _thickness(db, [row.context_id for row in rows if row.context_id is not None])
    vat_bases = kp_vat_bases(db, ids)

    for row in rows:
        category_id = owner_of(row.work_category_id)
        chain: list[int] = []
        node = row.chapter_item_id
        while node is not None:
            chain.append(node)
            node = chapters[node][0]
        chain.reverse()
        top = next(
            depth for depth, node in enumerate(chain) if owner_of(chapters[node][2]) == category_id
        )
        result[row.estimate_id].append(
            SectionRow(
                position_item_id=row.item_id,
                lot_key=row.lot_key,
                position_key=row.position_key_in_proposal,
                chapter_item_id=row.chapter_item_id,
                chapter_chain=tuple(chain),
                path=tuple(chapters[node][1] for node in chain[top:]),
                title=row.job_title_in_proposal,
                unit_code=row.unit_code,
                customer_qty=row.quantity,
                own_qty=row.suggested_quantity,
                unit_price=row.unit_cost_total,
                total=row.total_cost_total,
                is_system=row.semantic_kind == "SYSTEM",
                family_id=row.family_id,
                family_title=row.family_title,
                thickness_mm=thickness.get(row.context_id),
                vat_base=vat_bases[row.estimate_id],
                comment=row.comment_contractor,
                work_category_id=category_id,
            )
        )
    return result


def _thickness(db: Session, context_ids: Sequence[int]) -> dict[int, Decimal]:
    """Контекст → толщина стены, мм; значение не числом больше нуля пропускается."""
    found: dict[int, Decimal] = {}
    for context_id, text in db.execute(
        sa.select(
            ContextParameterValue.context_id,
            sa.func.coalesce(FamilyParameterValue.value, ContextParameterValue.off_list_text),
        )
        .join(FamilyParameter, FamilyParameter.id == ContextParameterValue.parameter_id)
        .outerjoin(FamilyParameterValue, FamilyParameterValue.id == ContextParameterValue.value_id)
        .where(
            ContextParameterValue.context_id.in_(sorted(set(context_ids))),
            FamilyParameter.name_norm == _THICKNESS_NAME,
            FamilyParameter.archived_at.is_(None),
        )
    ):
        try:
            value = Decimal("".join((text or "").split()).replace(",", "."))
        except InvalidOperation:
            continue
        if value.is_finite() and value > 0:
            found[context_id] = value
    return found
