"""Разделы участников этапа и договоров истории для экранов «КП против нашей цены».

Только чтение. Связи «смета → ответ модели» в базе нет: отпечаток запроса считается по
нынешним строкам сметы, ответ ищется по нему. Число запросов к базе не зависит от числа
смет.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, localcontext

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import settings
from crud.section_load import load_section_rows
from models import SectionConfirmation, SectionVolumeRequest
from money.inflation import YearMonth, adjust_amount
from money.price import is_price
from money.vat import gross_to_net
from services.our_price import _CONTEXT, HistoryIndex
from services.section_compare import (
    SectionFigures,
    SectionResult,
    compare_section,
    section_history,
)
from services.section_kinds import KindSpec, load_kinds
from services.section_rows import SectionRow, same_customer_row
from services.section_volume import (
    Confirmation,
    Ownership,
    assign_owners,
    fingerprint,
    price_state,
    volume_state,
)
from services.section_volume_request import (
    AnswerShapeError,
    SectionAnswer,
    SectionRequest,
    build_request,
    parse_answer,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class EstimateSections:
    """Разделы одной сметы КП."""

    results: tuple[SectionResult, ...]
    #: Статья вида -> строки вне разделов видов; без ответа модели — все строки статьи.
    rest_ids: Mapping[int, tuple[int, ...]]
    #: Статья вида -> (состояние запроса, его `id`); `(None, None)` — запрос не создан.
    requests: Mapping[int, tuple[str | None, int | None]]


@dataclass(frozen=True)
class SectionScene:
    kinds: tuple[KindSpec, ...]
    #: estimate_id -> разделы КП участника этапа.
    offers: Mapping[int, EstimateSections]
    #: kind_id -> contract_id -> раздел последней сметы договора истории.
    contracts: Mapping[int, Mapping[int, SectionFigures]]


@dataclass(frozen=True)
class _Article:
    """Строки одной статьи вида одной сметы с запросом по ним и тем, что на него есть."""

    category_id: int
    rows: tuple[SectionRow, ...]
    kinds: tuple[KindSpec, ...]
    request: SectionRequest
    status: str | None
    request_id: int | None
    answer: SectionAnswer | None
    #: `None` — ответа нет или владельцы строк не сошлись: статья сравнивается построчно.
    ownership: Ownership | None


def build_section_scene(
    db: Session,
    *,
    work_type_id: int | None,
    round_estimates: Sequence[int],
    history: HistoryIndex,
    factors: Mapping[int, Decimal] | None,
    tender_class_id: int,
    target_month: YearMonth | None,
) -> SectionScene | None:
    """Разделы КП этапа (сравнённые с договорами) и разделы договоров `history`; `None` — у
    вида работ тендера нет видов разделов.

    `round_estimates` — сметы КП всех участников этапа: по их строкам решается, предусмотрена
    ли работа. `factors` — множители ИПЦ по смете договора; суммы КП не приводятся.
    """
    kinds = load_kinds(db, work_type_id)
    if not kinds:
        return None
    contract_of = {contract.estimate_id: cid for cid, contract in history.contracts.items()}
    rows_of = load_section_rows(db, [*round_estimates, *contract_of], kinds)
    articles = _articles(db, rows_of, kinds)
    confirmations = _confirmations(db, list(rows_of), kinds)

    peers = _peers({estimate_id: rows_of[estimate_id] for estimate_id in round_estimates})
    contracts: dict[int, dict[int, SectionFigures]] = {kind.id: {} for kind in kinds}
    for estimate_id, contract_id in contract_of.items():
        factor = None if factors is None else factors[estimate_id]
        for article in articles[estimate_id]:
            for kind, figures in _figures(article, estimate_id, confirmations, {}, factor):
                contracts[kind.id][contract_id] = figures

    histories = {
        kind.id: section_history(
            kind, contracts[kind.id], history,
            tender_class_id=tender_class_id, target_month=target_month,
        )
        for kind in kinds
    }
    offers: dict[int, EstimateSections] = {}
    for estimate_id in round_estimates:
        results = [
            compare_section(kind, figures, histories[kind.id])
            for article in articles[estimate_id]
            for kind, figures in _figures(
                article, estimate_id, confirmations, peers.get(estimate_id, {}), None
            )
        ]
        order = {kind.id: number for number, kind in enumerate(kinds)}
        offers[estimate_id] = EstimateSections(
            results=tuple(sorted(results, key=lambda r: order[r.figures.kind_id])),
            rest_ids={
                a.category_id: tuple(
                    row.position_item_id
                    for row in (a.rows if a.ownership is None else a.ownership.rest)
                )
                for a in articles[estimate_id]
            },
            requests={a.category_id: (a.status, a.request_id) for a in articles[estimate_id]},
        )
    return SectionScene(kinds=tuple(kinds), offers=offers, contracts=contracts)


def _articles(
    db: Session, rows_of: Mapping[int, Sequence[SectionRow]], kinds: Sequence[KindSpec]
) -> dict[int, list[_Article]]:
    """Смета -> её статьи видов. Запрос собирается так же, как при постановке в очередь,
    иначе ответ по отпечатку не найдётся."""
    built: list[tuple[int, int, tuple[SectionRow, ...], tuple[KindSpec, ...], SectionRequest]] = []
    for estimate_id, rows in rows_of.items():
        by_category: dict[int, list[SectionRow]] = {}
        for row in rows:
            by_category.setdefault(row.work_category_id, []).append(row)
        for category_id, category_rows in by_category.items():
            category_kinds = tuple(k for k in kinds if k.work_category_id == category_id)
            request = build_request(category_rows, category_kinds, settings=settings)
            built.append((estimate_id, category_id, tuple(category_rows), category_kinds, request))

    stored = {
        row.request_hash: row
        for row in db.execute(
            sa.select(
                SectionVolumeRequest.request_hash,
                SectionVolumeRequest.id,
                SectionVolumeRequest.status,
                SectionVolumeRequest.answer,
            ).where(SectionVolumeRequest.request_hash.in_([item[4].request_hash for item in built]))
        )
    }
    result: dict[int, list[_Article]] = {estimate_id: [] for estimate_id in rows_of}
    for estimate_id, category_id, rows, category_kinds, request in built:
        found = stored.get(request.request_hash)
        answer = None
        if found is not None and found.answer is not None:
            answer = _read_answer(found.id, found.answer, request, category_kinds)
        ownership = None
        if answer is not None:
            ownership = assign_owners(rows, answer, request, category_kinds)
            if not _placed_once(rows, ownership):
                logger.error(
                    "Разделы сметы %s, статья %s: владельцы строк не сходятся со строками статьи; "
                    "статья сравнивается построчно",
                    estimate_id, category_id,
                )
                ownership = None
        result[estimate_id].append(
            _Article(
                category_id, rows, category_kinds, request,
                None if found is None else found.status,
                None if found is None else found.id,
                answer, ownership,
            )
        )
    return result


def _read_answer(
    request_id: int, stored: dict, request: SectionRequest, kinds: Sequence[KindSpec]
) -> SectionAnswer | None:
    try:
        return parse_answer(json.dumps(stored, ensure_ascii=False), request, kinds)
    except AnswerShapeError:
        logger.error("Ответ запроса разделов %s не разбирается", request_id, exc_info=True)
        return None


def _total(rows: Sequence[SectionRow]) -> Decimal:
    with localcontext(_CONTEXT):
        return sum(
            (row.total for row in rows if row.total is not None and row.total.is_finite()),
            Decimal(0),
        )


def _placed_once(rows: Sequence[SectionRow], ownership: Ownership) -> bool:
    """Каждая строка статьи ровно один раз среди видов и остального, и сумма та же."""
    placed = [row for part in ownership.by_kind.values() for row in part] + list(ownership.rest)
    return sorted(row.position_item_id for row in placed) == sorted(
        row.position_item_id for row in rows
    ) and _total(placed) == _total(rows)


def _confirmations(
    db: Session, estimate_ids: Sequence[int], kinds: Sequence[KindSpec]
) -> dict[tuple[int, int, str], Confirmation]:
    found = db.execute(
        sa.select(
            SectionConfirmation.estimate_id,
            SectionConfirmation.kind_id,
            SectionConfirmation.subject,
            SectionConfirmation.volume,
            SectionConfirmation.price_place,
            SectionConfirmation.fingerprint,
        ).where(
            SectionConfirmation.estimate_id.in_(estimate_ids),
            SectionConfirmation.kind_id.in_([kind.id for kind in kinds]),
        )
    )
    return {
        (row.estimate_id, row.kind_id, row.subject): Confirmation(
            row.subject, row.volume, row.price_place, row.fingerprint
        )
        for row in found
    }


def _peers(
    rows_of: Mapping[int, Sequence[SectionRow]],
) -> dict[int, dict[int, list[SectionRow]]]:
    """Смета -> `position_item_id` её строки -> та же строка заказчика у других участников."""
    by_key: dict[tuple, list[tuple[int, SectionRow]]] = {}
    for estimate_id, rows in rows_of.items():
        for row in rows:
            by_key.setdefault((row.lot_key, row.position_key, row.unit_code), []).append(
                (estimate_id, row)
            )
    result: dict[int, dict[int, list[SectionRow]]] = {}
    for found in by_key.values():
        for estimate_id, row in found:
            same = [
                other
                for other_estimate, other in found
                if other_estimate != estimate_id and same_customer_row(row, other)
            ]
            if same:
                result.setdefault(estimate_id, {})[row.position_item_id] = same
    return result


def _figures(
    article: _Article,
    estimate_id: int,
    confirmations: Mapping[tuple[int, int, str], Confirmation],
    peers: Mapping[int, Sequence[SectionRow]],
    factor: Decimal | None,
) -> list[tuple[KindSpec, SectionFigures]]:
    """Разделы статьи одной сметы: по одному на вид, у которого есть строки."""
    ownership = article.ownership
    if ownership is None:
        return []
    found: list[tuple[KindSpec, SectionFigures]] = []
    for kind in article.kinds:
        rows = ownership.by_kind.get(kind.id, ())
        if not rows:
            continue
        volume = volume_state(
            kind, ownership, article.answer, article.request,
            request_status=article.status,
            confirmation=confirmations.get((estimate_id, kind.id, "volume")),
        )
        price = price_state(kind, ownership, peers, confirmation=None)
        confirmed = confirmations.get((estimate_id, kind.id, "price"))
        if confirmed is not None:
            current, _ = fingerprint(
                kind, ownership, article.request, article.answer, volume, unpriced=price.unpriced
            )
            if confirmed.fingerprint == current:
                price = price_state(kind, ownership, peers, confirmation=confirmed)
        net = _net_total(rows, factor)
        unit_price = None
        if net is not None and is_price(volume.volume):
            with localcontext(_CONTEXT):
                unit_price = net / volume.volume
        found.append(
            (
                kind,
                SectionFigures(
                    kind_id=kind.id,
                    line_ids=tuple(row.position_item_id for row in rows),
                    excluded_ids=tuple(
                        row.position_item_id for row in ownership.excluded.get(kind.id, ())
                    ),
                    net_total=net,
                    unit_price=unit_price,
                    volume=volume,
                    price=price,
                ),
            )
        )
    return found


def _net_total(rows: Sequence[SectionRow], factor: Decimal | None) -> Decimal | None:
    """Нетто итогов строк одной сметы; пустой и неконечный итог в сумму не входят. `None` —
    база НДС сметы неизвестна."""
    base = rows[0].vat_base
    if base is None:
        return None
    with localcontext(_CONTEXT):
        net = sum(
            (
                gross_to_net(row.total, base)
                for row in rows
                if row.total is not None and row.total.is_finite()
            ),
            Decimal(0),
        )
    return net if factor is None else adjust_amount(net, factor)
