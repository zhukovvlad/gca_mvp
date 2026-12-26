"""Разделы участников этапа и договоров истории для экранов «КП против нашей цены».

Только чтение. Связи «смета → ответ модели» в базе нет: отпечаток запроса считается по
нынешним строкам сметы, ответ ищется по нему. Разделы видов `rows` складываются из своих
строк, и модели о них не спрашивают. Число запросов к базе не зависит от числа смет.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from decimal import Decimal, localcontext
from functools import cached_property
from itertools import groupby

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import settings
from crud.common import DomainError, iso
from crud.our_price_load import CategoryMeta, KpLineRow
from crud.section_load import load_section_rows
from crud.stage_summary import pct_str
from models import (
    Contract,
    Estimate,
    Offer,
    SectionConfirmation,
    SectionKind,
    SectionVolumeRequest,
    Tender,
    User,
)
from money.inflation import YearMonth, adjust_amount
from money.price import is_price
from money.vat import gross_to_net
from services.our_price import _CONTEXT, HistoryIndex, _median
from services.our_price_money import money_pair
from services.section_compare import (
    PartRow,
    SectionFigures,
    SectionPart,
    SectionResult,
    compare_section,
    section_history,
    section_parts,
)
from services.section_kinds import KindSpec, kinds_view, load_kinds
from services.section_rows import SectionRow, row_volume, same_customer_row
from services.section_rows_volume import RowsFacts, rows_section
from services.section_structures import StructureSource, row_structure, section_structures
from services.section_volume import (
    Confirmation,
    Ownership,
    assign_owners,
    fingerprint,
    price_state,
    thickness_source,
    volume_state,
)
from services.section_volume_request import (
    AnswerGroup,
    AnswerShapeError,
    SectionAnswer,
    SectionRequest,
    build_request,
    parse_answer,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SectionDetail:
    """Раздел одного вида в одной смете: всё, что нужно ответам и подтверждениям."""

    kind_id: int
    rows: tuple[SectionRow, ...]
    #: Вынесенные из разделов вида.
    excluded: tuple[SectionRow, ...]
    #: Множитель ИПЦ сметы договора; `None` — без приведения.
    factor: Decimal | None
    figures: SectionFigures
    #: Строки главного объёма: строка, толщина из ответа модели и откуда она взята.
    basis: tuple[tuple[SectionRow, int | None, str | None], ...]
    #: `volume` | `price` -> (нынешний отпечаток охвата, запись охвата).
    marks: Mapping[str, tuple[str, dict]]
    #: Строки объёма сверки в той же форме; толщина — из параметров строки, без источника.
    check_basis: tuple[tuple[SectionRow, int | Decimal | None, str | None], ...] = ()
    #: Расчёт суммы строк; `None` — вид `model`.
    facts: RowsFacts | None = None


@dataclass(frozen=True)
class EstimateSections:
    """Разделы одной сметы КП или договора истории."""

    #: Сравнение с историей; у договора пусто.
    results: tuple[SectionResult, ...]
    #: Статья вида -> строки вне разделов видов; без ответа модели — все строки статьи.
    rest_ids: Mapping[int, tuple[int, ...]]
    #: Статья вида -> (состояние запроса, его `id`); `(None, None)` — запрос не создан.
    requests: Mapping[int, tuple[str | None, int | None]]
    #: Статья вида -> отпечаток запроса.
    hashes: Mapping[int, str] = field(default_factory=dict)
    #: Вид -> раздел; только виды с разобранным ответом и хотя бы одной строкой.
    details: Mapping[int, SectionDetail] = field(default_factory=dict)
    #: Статьи, строки которых получили владельцев по ответу модели.
    owned: frozenset[int] = frozenset()

    @cached_property
    def line_sections(self) -> dict[int, dict]:
        """Строка -> `{kind_id, compared}` раздела, заменяющего строки; строки разделов
        `rows` не помечаются."""
        return {
            line_id: {"kind_id": result.figures.kind_id, "compared": result.compared}
            for result in self.results
            if result.replaces_lines
            for line_id in result.figures.line_ids
        }


@dataclass(frozen=True)
class StoredConfirmation:
    confirmation: Confirmation
    volume_source: str | None
    coverage: dict
    confirmed_by: int
    confirmed_by_email: str
    confirmed_at: dt.datetime


@dataclass(frozen=True)
class SectionScene:
    kinds: tuple[KindSpec, ...]
    #: estimate_id -> разделы КП участника этапа.
    offers: Mapping[int, EstimateSections]
    #: kind_id -> contract_id -> раздел последней сметы договора истории.
    contracts: Mapping[int, Mapping[int, SectionFigures]]
    #: contract_id -> разделы последней сметы договора истории.
    history: Mapping[int, EstimateSections] = field(default_factory=dict)
    #: (estimate_id, kind_id, subject) -> подтверждение, действующее или снятое.
    confirmations: Mapping[tuple[int, int, str], StoredConfirmation] = field(default_factory=dict)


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
    tender_class_id: int | None,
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
    stored = _confirmations(db, list(rows_of), kinds)

    peers = _peers({estimate_id: rows_of[estimate_id] for estimate_id in round_estimates})
    contracts: dict[int, dict[int, SectionFigures]] = {kind.id: {} for kind in kinds}
    past: dict[int, EstimateSections] = {}
    for estimate_id, contract_id in contract_of.items():
        factor = None if factors is None else factors[estimate_id]
        details = _details(articles[estimate_id], estimate_id, stored, {}, factor)
        details |= _rows_details(kinds, estimate_id, rows_of[estimate_id], (), stored, factor)
        for kind_id, detail in details.items():
            contracts[kind_id][contract_id] = detail.figures
        past[contract_id] = _estimate_sections(articles[estimate_id], details, ())

    histories = {
        kind.id: section_history(
            kind, contracts[kind.id], history,
            tender_class_id=tender_class_id, target_month=target_month,
        )
        for kind in kinds
    }
    offers: dict[int, EstimateSections] = {}
    for estimate_id in round_estimates:
        details = _details(
            articles[estimate_id], estimate_id, stored, peers.get(estimate_id, {}), None
        )
        details |= _rows_details(
            kinds, estimate_id, rows_of[estimate_id],
            [rows_of[other] for other in round_estimates if other != estimate_id],
            stored, None,
        )
        results = tuple(
            compare_section(kind, details[kind.id].figures, histories[kind.id])
            for kind in kinds
            if kind.id in details
        )
        offers[estimate_id] = _estimate_sections(articles[estimate_id], details, results)
    return SectionScene(
        kinds=tuple(kinds), offers=offers, contracts=contracts, history=past, confirmations=stored
    )


def _estimate_sections(
    articles: Sequence[_Article],
    details: Mapping[int, SectionDetail],
    results: tuple[SectionResult, ...],
) -> EstimateSections:
    return EstimateSections(
        results=results,
        rest_ids={
            a.category_id: tuple(
                row.position_item_id
                for row in (a.rows if a.ownership is None else a.ownership.rest)
            )
            for a in articles
        },
        requests={a.category_id: (a.status, a.request_id) for a in articles},
        hashes={a.category_id: a.request.request_hash for a in articles},
        details=details,
        owned=frozenset(a.category_id for a in articles if a.ownership is not None),
    )


def section_detail(db: Session, *, kind_id: int, estimate_id: int) -> SectionDetail | None:
    """Раздел вида в одной смете тем же путём, что в сцене; `None` — строк вида в смете нет
    или у вида `model` нет ответа.

    Raises:
        DomainError 404: сметы нет или она не КП и не договор вида работ этого вида.
    """
    work_type_id = db.execute(
        sa.select(SectionKind.work_type_id).where(SectionKind.id == kind_id)
    ).scalar_one()
    owner = db.execute(
        sa.select(
            Offer.round_id,
            sa.func.coalesce(Tender.work_type_id, Contract.work_type_id).label("work_type_id"),
        )
        .select_from(Estimate)
        .outerjoin(Offer, Offer.id == Estimate.offer_id)
        .outerjoin(Tender, Tender.id == Offer.tender_id)
        .outerjoin(Contract, Contract.id == Estimate.contract_id)
        .where(Estimate.id == estimate_id)
    ).one_or_none()
    if owner is None or owner.work_type_id != work_type_id:
        raise DomainError(404, f"Смета {estimate_id} не найдена среди смет этого вида работ.")
    kinds = load_kinds(db, work_type_id)
    estimates = [estimate_id]
    if owner.round_id is not None:
        # предусмотрена ли работа, решают и цены других участников этапа
        estimates = list(
            db.execute(
                sa.select(Estimate.id)
                .join(Offer, Offer.id == Estimate.offer_id)
                .where(Offer.round_id == owner.round_id)
            ).scalars()
        )
    rows_of = load_section_rows(db, estimates, kinds)
    articles = _articles(db, {estimate_id: rows_of[estimate_id]}, kinds)[estimate_id]
    peers = _peers(rows_of) if owner.round_id is not None else {}
    stored = _confirmations(db, [estimate_id], kinds)
    details = _details(articles, estimate_id, stored, peers.get(estimate_id, {}), None)
    details |= _rows_details(
        kinds, estimate_id, rows_of[estimate_id],
        [rows for other, rows in rows_of.items() if other != estimate_id],
        stored, None,
    )
    return details.get(kind_id)


def _articles(
    db: Session, rows_of: Mapping[int, Sequence[SectionRow]], kinds: Sequence[KindSpec]
) -> dict[int, list[_Article]]:
    """Смета -> её статьи видов `model`. Запрос собирается так же, как при постановке в
    очередь, иначе ответ по отпечатку не найдётся."""
    model_kinds = [k for k in kinds if k.volume_method == "model"]
    built: list[tuple[int, int, tuple[SectionRow, ...], tuple[KindSpec, ...], SectionRequest]] = []
    for estimate_id, rows in rows_of.items():
        by_category: dict[int, list[SectionRow]] = {}
        for row in rows:
            by_category.setdefault(row.work_category_id, []).append(row)
        for category_id, category_rows in by_category.items():
            category_kinds = tuple(k for k in model_kinds if k.work_category_id == category_id)
            if not category_kinds:
                continue
            request = build_request(category_rows, category_kinds, settings=settings)
            built.append((estimate_id, category_id, tuple(category_rows), category_kinds, request))

    stored = {}
    if model_kinds:
        stored = {
            row.request_hash: row
            for row in db.execute(
                sa.select(
                    SectionVolumeRequest.request_hash,
                    SectionVolumeRequest.id,
                    SectionVolumeRequest.status,
                    SectionVolumeRequest.answer,
                ).where(
                    SectionVolumeRequest.request_hash.in_(
                        [item[4].request_hash for item in built]
                    )
                )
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
) -> dict[tuple[int, int, str], StoredConfirmation]:
    found = db.execute(
        sa.select(
            SectionConfirmation.estimate_id,
            SectionConfirmation.kind_id,
            SectionConfirmation.subject,
            SectionConfirmation.volume,
            SectionConfirmation.volume_source,
            SectionConfirmation.price_place,
            SectionConfirmation.fingerprint,
            SectionConfirmation.coverage,
            SectionConfirmation.confirmed_by,
            SectionConfirmation.confirmed_at,
            User.email,
        )
        .join(User, User.id == SectionConfirmation.confirmed_by)
        .where(
            SectionConfirmation.estimate_id.in_(estimate_ids),
            SectionConfirmation.kind_id.in_([kind.id for kind in kinds]),
        )
    )
    return {
        (row.estimate_id, row.kind_id, row.subject): StoredConfirmation(
            Confirmation(row.subject, row.volume, row.price_place, row.fingerprint),
            row.volume_source, row.coverage, row.confirmed_by, row.email, row.confirmed_at,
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


def _details(
    articles: Sequence[_Article],
    estimate_id: int,
    stored: Mapping[tuple[int, int, str], StoredConfirmation],
    peers: Mapping[int, Sequence[SectionRow]],
    factor: Decimal | None,
) -> dict[int, SectionDetail]:
    """Разделы одной сметы: по одному на вид, у которого есть строки."""
    found: dict[int, SectionDetail] = {}
    for article in articles:
        ownership = article.ownership
        if ownership is None:
            continue
        for kind in article.kinds:
            rows = ownership.by_kind.get(kind.id, ())
            if not rows:
                continue

            def confirmed(subject: str, kind_id: int = kind.id) -> Confirmation | None:
                record = stored.get((estimate_id, kind_id, subject))
                return None if record is None else record.confirmation

            volume = volume_state(
                kind, ownership, article.answer, article.request, peers,
                request_status=article.status, confirmation=confirmed("volume"),
            )
            price = price_state(kind, ownership, peers, confirmation=None)
            marks = {
                "volume": fingerprint(
                    kind, ownership, article.request, article.answer, volume, unpriced=None
                ),
                "price": fingerprint(
                    kind, ownership, article.request, article.answer, volume,
                    unpriced=price.unpriced,
                ),
            }
            decision = confirmed("price")
            if decision is not None and decision.fingerprint == marks["price"][0]:
                price = price_state(kind, ownership, peers, confirmation=decision)
            net = _net_total(rows, factor)
            unit_price = None
            if net is not None and is_price(volume.volume):
                with localcontext(_CONTEXT):
                    unit_price = net / volume.volume
            excluded = ownership.excluded.get(kind.id, ())
            by_id = {row.position_item_id: row for row in rows}
            thickness = {
                article.request.row_ids[group.row - 1]: group
                for group in article.answer.groups.get(kind.title, ())
                if 1 <= group.row <= len(article.request.row_ids)
            }
            found[kind.id] = SectionDetail(
                kind_id=kind.id,
                rows=rows,
                excluded=excluded,
                factor=factor,
                figures=SectionFigures(
                    kind_id=kind.id,
                    line_ids=tuple(by_id),
                    excluded_ids=tuple(row.position_item_id for row in excluded),
                    net_total=net,
                    unit_price=unit_price,
                    volume=volume,
                    price=price,
                ),
                basis=tuple(_basis_row(by_id[i], thickness[i]) for i in volume.basis),
                check_basis=tuple(_check_row(kind, by_id[i]) for i in volume.check_basis),
                marks=marks,
            )
    return found


def _rows_details(
    kinds: Sequence[KindSpec],
    estimate_id: int,
    rows: Sequence[SectionRow],
    others: Sequence[Sequence[SectionRow]],
    stored: Mapping[tuple[int, int, str], StoredConfirmation],
    factor: Decimal | None,
) -> dict[int, SectionDetail]:
    """Разделы видов `rows` одной сметы. `rows` — все строки видов сметы, `others` — то же у
    других участников этапа; у договора пусто."""
    found: dict[int, SectionDetail] = {}
    for kind in kinds:
        if kind.volume_method != "rows":
            continue
        own = tuple(r for r in rows if r.work_category_id == kind.work_category_id)
        if not own:
            continue
        volume = stored.get((estimate_id, kind.id, "volume"))
        price = stored.get((estimate_id, kind.id, "price"))
        computed = rows_section(
            kind,
            own,
            [[r for r in o if r.work_category_id == kind.work_category_id] for o in others],
            volume_confirmation=None if volume is None else volume.confirmation,
            volume_source=None if volume is None else volume.volume_source,
            price_confirmation=None if price is None else price.confirmation,
        )
        net = _net_total(own, factor)
        unit_price = None
        if net is not None and is_price(computed.facts.divisor):
            with localcontext(_CONTEXT):
                unit_price = net / computed.facts.divisor
        found[kind.id] = SectionDetail(
            kind_id=kind.id,
            rows=own,
            excluded=(),
            factor=factor,
            figures=SectionFigures(
                kind_id=kind.id,
                line_ids=tuple(r.position_item_id for r in own),
                excluded_ids=(),
                net_total=net,
                unit_price=unit_price,
                volume=computed.volume,
                price=computed.price,
            ),
            basis=(),
            marks=computed.marks,
            facts=computed.facts,
        )
    return found


def _basis_row(row: SectionRow, group: AnswerGroup) -> tuple[SectionRow, int | None, str | None]:
    found = None if group.thickness_mm is None else thickness_source(group.thickness_from)
    return row, group.thickness_mm, None if found is None else found[0]


def _check_row(kind: KindSpec, row: SectionRow) -> tuple[SectionRow, int | Decimal | None, None]:
    """Толщина — только там, где объём сверки на неё делится."""
    if kind.divisor != "thickness":
        return row, None, None
    mm = row.thickness_mm
    return row, int(mm) if mm == mm.to_integral_value() else mm, None


def _net_total(rows: Sequence[SectionRow], factor: Decimal | None) -> Decimal | None:
    """Нетто итогов строк одной сметы; пустой и неконечный итог в сумму не входят. `None` —
    база НДС сметы неизвестна."""
    base = rows[0].vat_base
    if base is None:
        return None
    return _net_sum((row.total for row in rows), base, factor)


def _net_sum(totals, base: Decimal, factor: Decimal | None) -> Decimal:
    with localcontext(_CONTEXT):
        net = sum(
            (
                gross_to_net(total, base)
                for total in totals
                if total is not None and total.is_finite()
            ),
            Decimal(0),
        )
    return net if factor is None else adjust_amount(net, factor)


# ---------------------------------------------------------------------------
#  Ответы
# ---------------------------------------------------------------------------


def section_requests(scene: SectionScene, *, worker_on: bool) -> dict:
    """Число разных запросов КП этапа и договоров истории в каждом состоянии; несозданный —
    среди ждущих."""
    statuses = {
        sections.hashes[category_id]: status
        for sections in (*scene.offers.values(), *scene.history.values())
        for category_id, (status, _) in sections.requests.items()
    }
    found = list(statuses.values())
    return {
        "waiting": sum(1 for s in found if s in (None, "pending", "running")),
        "held": found.count("privacy_hold"),
        "failed": found.count("failed"),
        "worker_on": worker_on,
    }


def line_section(scene: SectionScene, estimate_id: int, position_item_id: int) -> dict | None:
    return scene.offers[estimate_id].line_sections.get(position_item_id)


def _shown_status(status: str | None) -> str | None:
    """Состояние запроса на экране: выполненный — `None`, прочие ожидания — `pending`."""
    if status == "done":
        return None
    return status if status in ("privacy_hold", "failed") else "pending"


def _part_rows(rows: Sequence[SectionRow], factor: Decimal | None) -> list[PartRow]:
    return [
        PartRow(
            row.family_id,
            row.family_title,
            row_volume(row),
            row.unit_code,
            None if row.vat_base is None else _net_sum((row.total,), row.vat_base, factor),
        )
        for row in rows
    ]


def _share(value: Decimal | None) -> str | None:
    if value is None:
        return None
    with localcontext(_CONTEXT):
        return pct_str(value * 100)


def _part_view(part: SectionPart, rate: Decimal | None) -> dict:
    unit_price = None
    if part.amounts[0] is not None and is_price(part.volume):
        with localcontext(_CONTEXT):
            unit_price = part.amounts[0] / part.volume
    sides = {
        name: {"amount": money_pair(amount, rate, unit=False), "share": _share(share)}
        for name, amount, share in zip(
            ("kp", "peers", "contracts"), part.amounts, part.shares, strict=True
        )
    }
    return {
        "family_id": part.family_id,
        "title": part.title,
        "volume": part.volume,
        "unit_code": part.unit_code,
        "volume_reason": part.volume_reason,
        "unit_price": money_pair(unit_price, rate, unit=True),
        "missing": part.missing,
        "missing_titles": list(part.missing_titles),
        **sides,
    }


def _basis_view(entries: Sequence[tuple]) -> list[dict]:
    return [
        {
            "position_item_id": row.position_item_id,
            "title": row.title,
            "unit_code": row.unit_code,
            "volume": row_volume(row),
            "thickness_mm": thickness,
            "thickness_from": source,
        }
        for row, thickness, source in entries
    ]


def _structure_source(detail: SectionDetail) -> StructureSource:
    facts = detail.facts
    by_sum = facts.volume_source != "manual" and facts.divisor == facts.sum_volume
    return StructureSource(detail.rows, detail.factor, by_sum)


def _structures_view(
    kind: KindSpec,
    detail: SectionDetail,
    past: Mapping[int, SectionDetail],
    contracts: HistoryIndex,
    rate: Decimal | None,
    *,
    compared: bool,
) -> list[dict]:
    """Сводка раздела «сумма строк» по видам конструкций; `past` — договоры охвата. У
    несравнённого раздела цен по видам нет."""
    own = _structure_source(detail)
    own = replace(own, by_sum=own.by_sum and compared)
    by_object: dict[int, list[StructureSource]] = {}
    for contract_id, found in past.items():
        by_object.setdefault(contracts.contract(contract_id).object_id, []).append(
            _structure_source(found)
        )
    return [
        {
            "title": s.title,
            "titles": list(s.titles),
            "volume": s.volume,
            "share": _share(s.share),
            "unit_price": money_pair(s.unit_price, rate, unit=True),
            "contracts_median": money_pair(s.median, rate, unit=True),
            "contracts": s.contracts,
            "median_pct": pct_str(s.median_pct),
        }
        for s in section_structures(kind, own, by_object)
    ]


def _unpriced_view(detail: SectionDetail, kind: KindSpec | None = None) -> list[dict]:
    """`kind` — вид «сумма строк», у строк которого называется вид конструкции."""
    by_id = {row.position_item_id: row for row in (*detail.rows, *detail.excluded)}
    return [
        {
            "position_item_id": u.position_item_id,
            "title": by_id[u.position_item_id].title,
            "reason": u.reason,
            "excluded": u.excluded,
            "comment": u.comment,
            **(
                {}
                if detail.facts is None
                else {"missing_volume": detail.facts.missing_by_row.get(u.position_item_id)}
            ),
            **(
                {}
                if kind is None
                else {"structure": row_structure(kind, by_id[u.position_item_id])}
            ),
        }
        for u in detail.figures.price.unpriced
    ]


def _rows_fields(detail: SectionDetail | None) -> dict:
    """Поля, которые есть только у раздела «сумма строк»; `None` — строк раздела в смете нет."""
    facts = None if detail is None else detail.facts
    return {
        "volume_method": "rows",
        "volume_source": None if facts is None else facts.volume_source,
        "missing_volume": None if facts is None else facts.missing,
        "peers_median_volume": None if facts is None else facts.peers_median,
        "volume_facts": None
        if facts is None
        else {
            "lump_share": _share(facts.lump_share),
            "no_volume_share": _share(facts.no_volume_share),
            "other_volume": facts.other_volume,
        },
        "rows_count": 0 if facts is None else facts.rows_count,
    }


def _history_view(
    scene: SectionScene,
    result: SectionResult,
    contracts: HistoryIndex,
    rate: Decimal | None,
) -> dict | None:
    history = result.history
    if history is None:
        return None
    kind_id = result.figures.kind_id
    found = []
    for rated in history.rates:
        contract = contracts.contract(rated.contract_id)
        found.append(
            {
                "contract_id": contract.contract_id,
                "number": contract.number,
                "object_title": contract.object_title,
                "year": contract.year,
                "rate_class": {"id": contract.rate_class_id, "title": contract.rate_class_title},
                "contractor_id": contract.contractor_id,
                "contractor_title": contract.contractor_title,
                "rate": money_pair(rated.net, rate, unit=True),
                "volume": scene.contracts[kind_id][rated.contract_id].volume.volume,
            }
        )
    return {
        "scope": history.scope,
        "contracts": found,
        "min": money_pair(history.lowest, rate, unit=True),
        "max": money_pair(history.highest, rate, unit=True),
        "median": money_pair(history.median, rate, unit=True),
        "objects": history.objects,
    }


def _excluded_view(detail: SectionDetail, rate: Decimal | None) -> dict | None:
    """Вынесенные из раздела работы суммами по семьям; `None` — их нет."""
    if not detail.excluded:
        return None
    by_family: dict[int | None, list[SectionRow]] = {}
    for row in detail.excluded:
        by_family.setdefault(row.family_id, []).append(row)
    return {
        "net_total": money_pair(_net_total(detail.excluded, None), rate, unit=False),
        "families": [
            {
                "family_id": family_id,
                "title": rows[0].family_title,
                "net_total": money_pair(_net_total(rows, None), rate, unit=False),
            }
            for family_id, rows in by_family.items()
        ],
    }


def _kind_fields(
    scene: SectionScene,
    estimate_id: int,
    result: SectionResult,
    contracts: HistoryIndex,
    rate: Decimal | None,
) -> dict:
    figures = result.figures
    kind_id = figures.kind_id
    detail = scene.offers[estimate_id].details[kind_id]
    volume = figures.volume
    others = [
        sections.details[kind_id]
        for other, sections in scene.offers.items()
        if other != estimate_id and kind_id in sections.details
    ]
    peer_volumes = [
        d.figures.volume.volume
        for d in others
        if d.figures.volume.state in ("confirmed", "confirmed_by_admin")
    ]
    with_excluded = None
    if detail.excluded and figures.net_total is not None and is_price(volume.volume):
        with localcontext(_CONTEXT):
            with_excluded = (
                figures.net_total + _net_total(detail.excluded, None)
            ) / volume.volume
    history_ids = (
        () if result.history is None else tuple(r.contract_id for r in result.history.rates)
    )
    past = [scene.history[cid].details[kind_id] for cid in history_ids]
    rows_kind = None
    if detail.facts is not None:
        rows_kind = next(kind for kind in scene.kinds if kind.id == kind_id)
    parts = section_parts(
        _part_rows(detail.rows, None),
        [_part_rows(d.rows, None) for d in others if d.figures.price.state != "none"],
        [_part_rows(d.rows, d.factor) for d in past],
    )
    return {
        "kind_id": kind_id,
        "volume": volume.volume,
        "volume_state": volume.state,
        "volume_reasons": list(volume.reasons),
        "model_volume": volume.model_volume,
        "check_volume": volume.check_volume,
        "basis": _basis_view(detail.basis),
        "price_state": figures.price.state,
        "price_place": figures.price.place,
        "unpriced": _unpriced_view(detail, rows_kind),
        "unit_price": money_pair(figures.unit_price, rate, unit=True),
        "compared": result.compared,
        "reason": result.reason,
        "history": _history_view(scene, result, contracts, rate),
        "median_pct": pct_str(result.median_pct),
        "over_lowest": money_pair(result.over_lowest, rate, unit=False),
        "over_freshest": money_pair(result.over_freshest, rate, unit=False),
        "below": money_pair(result.below, rate, unit=False),
        "peers_median_volume": _median(peer_volumes) if peer_volumes else None,
        "with_excluded_unit_price": money_pair(with_excluded, rate, unit=True),
        "excluded": _excluded_view(detail, rate),
        "parts": None if parts is None else [_part_view(part, rate) for part in parts],
        # у суммы строк медиана участников своя: только тех, кто ограничивает недостачу
        **(
            {}
            if rows_kind is None
            else {
                **_rows_fields(detail),
                "structures": _structures_view(
                    rows_kind, detail, dict(zip(history_ids, past, strict=True)), contracts, rate,
                    compared=result.compared,
                ),
            }
        ),
    }


def section_rows_view(
    scene: SectionScene,
    estimate_id: int,
    *,
    base: Decimal | None,
    rate: Decimal | None,
    rows: Sequence[KpLineRow],
    tree: Mapping[int, CategoryMeta],
    contracts: HistoryIndex,
    lines_totals: Callable[[Sequence[int]], dict | None],
    volume_of: Callable[[Sequence[int]], dict | None] | None = None,
) -> list[dict]:
    """Строки второго уровня под корнями, где есть статьи видов: разделы видов, остальное
    статьи и прочие статьи. Каждая строка КП такого корня — ровно в одной из них. У корня,
    где все виды `rows`, всё вне разделов — одна запись «Остальное статьи» после них.

    `base` — база НДС КП, `rate` — ставка показа, `rows` — все строки КП, `lines_totals` —
    итоги по подмножеству строк (`None` — участник не считается), `volume_of` — вывод по объёмам по
    нему же; не передан — поля `volume_verdict` нет.
    """
    sections = scene.offers[estimate_id]
    article_of = {
        line_id: category_id
        for category_id, ids in sections.rest_ids.items()
        for line_id in ids
    }
    for result in sections.results:
        kind = next(k for k in scene.kinds if k.id == result.figures.kind_id)
        article_of.update(dict.fromkeys(result.figures.line_ids, kind.work_category_id))
    roots = {row.article_root_id for row in rows if row.line.position_item_id in article_of}

    groups: dict[int, list[KpLineRow]] = {}
    for row in rows:
        if row.article_root_id not in roots:
            continue
        category_id = article_of.get(row.line.position_item_id)
        if category_id is None:
            # статья без вида: прямой потомок корня, у строки самого корня — он сам
            category_id = row.category_id
            while (
                category_id != row.article_root_id
                and tree[category_id].parent_id != row.article_root_id
            ):
                category_id = tree[category_id].parent_id
        groups.setdefault(category_id, []).append(row)

    def order(category_id: int) -> tuple:
        chain = []
        node: int | None = category_id
        while node is not None:
            chain.append((tree[node].sort_order, node))
            node = tree[node].parent_id
        return tuple(reversed(chain))

    def view(kind_of_row: str, key: str, category_id: int, title: str, line_ids, net) -> dict:
        return {
            "key": key,
            "type": kind_of_row,
            "root_id": rows_root[category_id],
            "work_category_id": category_id,
            "code": tree[category_id].code,
            "title": title,
            "net_total": money_pair(net, rate, unit=False),
            "lines_totals": lines_totals(line_ids),
            "line_ids": list(line_ids),
            **({} if volume_of is None else {"volume_verdict": volume_of(line_ids)}),
        }

    rows_root = {category_id: found[0].article_root_id for category_id, found in groups.items()}
    rows_root |= {root: root for root in rows_root.values()}
    methods: dict[int, set[str]] = {}
    for kind in scene.kinds:
        root = order(kind.work_category_id)[0][1]
        methods.setdefault(root, set()).add(kind.volume_method)

    def net_of(remaining: Sequence[KpLineRow]) -> Decimal | None:
        return None if base is None else _net_sum((r.line.total for r in remaining), base, None)

    result_views: list[dict] = []
    for root, categories in groupby(sorted(groups, key=order), key=rows_root.__getitem__):
        rows_only = methods.get(root) == {"rows"}
        outside: list[KpLineRow] = []
        for category_id in categories:
            remaining = groups[category_id]
            for result in sections.results:
                kind = next(k for k in scene.kinds if k.id == result.figures.kind_id)
                if kind.work_category_id != category_id:
                    continue
                taken = set(result.figures.line_ids)
                remaining = [r for r in remaining if r.line.position_item_id not in taken]
                result_views.append(
                    {
                        **view(
                            "kind", f"kind:{kind.id}", category_id, kind.title,
                            result.figures.line_ids, result.figures.net_total,
                        ),
                        "unit_label": kind.unit_label,
                        **_kind_fields(scene, estimate_id, result, contracts, rate),
                    }
                )
            if rows_only:
                outside.extend(remaining)
                continue
            if not remaining:
                continue
            line_ids = [r.line.position_item_id for r in remaining]
            net = net_of(remaining)
            status, request_id = sections.requests.get(category_id, (None, None))
            if category_id in sections.owned:
                result_views.append(
                    view("rest", f"rest:{category_id}", category_id, "Остальное статьи", line_ids, net)
                )
            else:
                result_views.append(
                    {
                        **view(
                            "article", f"article:{category_id}", category_id,
                            tree[category_id].title, line_ids, net,
                        ),
                        "request_status": (
                            _shown_status(status) if category_id in sections.requests else None
                        ),
                        "request_id": request_id,
                    }
                )
        if outside:
            result_views.append(
                view(
                    "rest", f"rest:{root}", root, "Остальное статьи",
                    [r.line.position_item_id for r in outside], net_of(outside),
                )
            )
    return result_views


def kind_estimates_view(
    db: Session, *, kind_id: int, tender_id: int, round_id: int, single_rate: Decimal | None = None
) -> dict:
    """Окно вида: участники этапа и договоры истории с объёмами и строками, из которых они
    сложены, суммой раздела и ценой за единицу, состояниями, запросами, отпечатками и
    подтверждениями. Деньги — в ставке своей сметы, при `single_rate` — в ней.

    Raises:
        DomainError 404: тендера или этапа нет либо вид не этого вида работ.
    """
    # сцена собирается в модуле ответов, который сам импортирует этот
    from crud.our_price import _scene_for

    scene = _scene_for(db, tender_id, round_id, None, inflation_series_id=None)
    sections = scene.sections
    kind = (
        None if sections is None else next((k for k in sections.kinds if k.id == kind_id), None)
    )
    if kind is None:
        raise DomainError(404, f"Вид раздела {kind_id} не относится к виду работ тендера.")

    estimates = [
        {
            **_estimate_view(
                sections, kind, p.estimate_id, sections.offers[p.estimate_id], single_rate
            ),
            "offer_id": p.offer_id,
            "contract_id": None,
            "title": p.contractor_title,
            "number": None,
        }
        for p in scene.participants
        if p.estimate_id is not None
    ]
    for contract in scene.contracts:
        past = sections.history[contract.contract_id]
        # о статье вида `model` говорит запрос, у суммы строк запросов нет
        listed = (
            kind.id in past.details
            if kind.volume_method == "rows"
            else kind.work_category_id in past.requests
        )
        if not listed:
            continue
        estimates.append(
            {
                **_estimate_view(sections, kind, contract.estimate_id, past, single_rate),
                "offer_id": None,
                "contract_id": contract.contract_id,
                "title": contract.object_title,
                "number": contract.number,
            }
        )
    (described,) = kinds_view(db, kind_id)
    return {
        "kind": described,
        "worker_on": settings.RUN_SECTION_VOLUME_WORKER,
        "estimates": estimates,
    }


def _money_view(detail: SectionDetail | None, single_rate: Decimal | None) -> dict:
    """Строки обоих объёмов, сумма раздела и цена за единицу при каждом из объёмов."""
    if detail is None:
        return {
            "net_total": None,
            "model_basis": [],
            "check_basis": [],
            "model_unit_price": None,
            "check_unit_price": None,
        }
    net = detail.figures.net_total
    rate = single_rate if single_rate is not None else detail.rows[0].vat_base
    volume = detail.figures.volume

    def unit_price(quantity: Decimal | None) -> dict | None:
        if net is None or not is_price(quantity):
            return None
        with localcontext(_CONTEXT):
            return money_pair(net / quantity, rate, unit=True)

    return {
        "net_total": money_pair(net, rate, unit=False),
        "model_basis": _basis_view(detail.basis),
        "check_basis": _basis_view(detail.check_basis),
        "model_unit_price": unit_price(volume.model_volume),
        "check_unit_price": unit_price(volume.check_volume),
    }


def _estimate_view(
    scene: SectionScene,
    kind: KindSpec,
    estimate_id: int,
    sections: EstimateSections,
    single_rate: Decimal | None,
) -> dict:
    category_id = kind.work_category_id
    detail = sections.details.get(kind.id)
    by_rows = kind.volume_method == "rows"
    has_rows = detail is not None if by_rows else category_id in sections.requests
    status, request_id = sections.requests.get(category_id, (None, None))
    volume = None if detail is None else detail.figures.volume
    state, reasons = (None, []) if volume is None else (volume.state, list(volume.reasons))
    if detail is None and has_rows and status != "done":
        state, reasons = ("check", ["model_failed"]) if status == "failed" else ("pending", [])

    confirmations = []
    for subject in ("volume", "price"):
        record = scene.confirmations.get((estimate_id, kind.id, subject))
        if record is None:
            continue
        current = None if detail is None else detail.marks[subject]
        active = current is not None and current[0] == record.confirmation.fingerprint
        changed: list[str] = []
        if not active:
            if current is not None:
                before, after = record.coverage, current[1]
                changed = sorted(
                    key for key in {*before, *after} if before.get(key) != after.get(key)
                )
            elif by_rows:
                changed = ["rows"]
            elif record.coverage.get("request_hash") != sections.hashes.get(category_id):
                changed = ["request_hash"]
            else:
                changed = ["answer"]
        confirmations.append(
            {
                "subject": subject,
                "active": active,
                "volume": record.confirmation.volume,
                "volume_source": record.volume_source,
                "price_place": record.confirmation.price_place,
                "confirmed_at": iso(record.confirmed_at),
                "confirmed_by": {"id": record.confirmed_by, "email": record.confirmed_by_email},
                "changed": changed,
            }
        )
    return {
        "estimate_id": estimate_id,
        "has_rows": has_rows,
        "request_status": _shown_status(status) if has_rows and not by_rows else None,
        "request_id": request_id,
        "volume": None if volume is None else volume.volume,
        "volume_state": state,
        "volume_reasons": reasons,
        "model_volume": None if volume is None else volume.model_volume,
        "check_volume": None if volume is None else volume.check_volume,
        **_money_view(detail, single_rate),
        "price_state": None if detail is None else detail.figures.price.state,
        "unpriced": [] if detail is None else _unpriced_view(detail),
        "fingerprint": (
            None
            if detail is None
            else {subject: mark for subject, (mark, _) in detail.marks.items()}
        ),
        "confirmations": confirmations,
        **(_rows_fields(detail) if by_rows else {}),
    }
