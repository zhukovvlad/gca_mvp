"""Сборка ответов экрана «КП против нашей цены» (спека 4а §2.12).

Модуль только читает: ни одного `INSERT`/`UPDATE`/`DELETE`. Расчёт — в чистых
слоях `services/our_price.py` и `services/our_price_money.py`, SQL — в
`crud/our_price_load.py` и `crud/our_price_inflation.py`; здесь они собираются в
форму ответа. Каждый загрузчик вызывается один раз на этап со списком смет,
поэтому число запросов не зависит ни от числа строк, ни от числа участников
(спека §2.17).
"""

from __future__ import annotations

import logging
import time
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import date
from decimal import Decimal, localcontext
from typing import Literal, TypedDict

import sqlalchemy as sa
from sqlalchemy.orm import Session

from config import settings
from crud.common import DomainError, iso
from crud.comparison import InflationPlan, _inflation_sentence, _mode_then_larger
from crud.kp_decisions import (
    CODE_UNKNOWN_RUNG,
    CODE_UNKNOWN_VAT_BASE,
    EstimateDecisions,
    kp_source_line,
    load_decisions,
    load_file_skeleton,
    load_unit_texts,
)
from crud.line_views import article_ref, category_chain, path_view
from crud.lump_sum import typical_rates
from crud.not_analog import FormKey, Mark, load_not_analog_marks, load_price_error_marks, mark_view
from crud.our_price_inflation import plan_history_inflation, round_target_month
from crud.our_price_load import (
    ArticleMeta,
    CategoryMeta,
    KpLineRow,
    _zone_required_families,
    category_roots,
    category_rows,
    category_tree,
    kp_vat_bases,
    load_additional_works,
    load_analog_details,
    load_composites,
    load_history,
    load_kp_lines,
    load_value_texts,
    load_work_history,
)
from crud.reference_lines import ReferenceLine, load_link_values, load_reference_lines
from crud.section_chains import zone_chain_info
from crud.section_scene import (
    SectionScene,
    build_section_scene,
    line_section,
    section_requests,
    section_rows_view,
)
from crud.stage_summary import pct_str
from crud.suspicious_lines import analog_suspicions
from crud.tender_participants import participant_no
from crud.volume_verdict_view import volume_parts_view, volume_verdict_view
from models import (
    Contractor,
    Estimate,
    KpSentFile,
    ObjectModel,
    Offer,
    OfferPackage,
    RateClass,
    Tender,
    TenderRound,
    WorkType,
)
from money.inflation import YearMonth, adjust_amount
from money.price import is_price, is_weight
from money.vat import gross_to_net, quantize_money
from services.analog_ladder import (
    ExcludedTrace,
    FamilyLadderInfo,
    Figure,
    KpWork,
    NearestParam,
    WorkHistory,
    WorkHistoryLine,
    WorkLadder,
    _releasable_ids,
    excluded_trace,
    params_rule,
    parts_reference,
)
from services.context_routing import ChapterStep, chapter_steps
from services.excel import iso_date_to_ru
from services.family_links import LinkState, links_of_families
from services.kp_comment import CommentInputs, InflationLabel, ReferenceSource, target_net, template_text
from services.kp_file import FileContext, KpSourceLine, line_comment_inputs
from services.lump_sum import LumpCheck
from services.our_price import (
    _CONTEXT,
    RUNG_ORDER,
    HistoryContract,
    HistoryIndex,
    HistoryLine,
    KpLine,
    LineResult,
    LineState,
    OfferEvaluation,
    OfferTotals,
    RateRange,
    ReferenceSnapshot,
    Rung,
    RungChoice,
    SavedRungs,
    SavedTarget,
    _median,
    available_rungs,
    covered_by_sections,
    evaluate_offer,
    kp_work_of,
    lines_totals,
    offer_totals,
    outside_amount,
    reference_value,
    resolve_target,
)
from services.our_price_money import (
    UNALLOCATED,
    NodeAmount,
    NodeLine,
    article_net,
    estimate_net_total,
    history_shown_rate,
    money_pair,
    net_by_root,
    node_totals,
    pct_to_median,
    per_sqm,
)
from services.price_rank import price_ranks
from services.reference_blocks import (
    LinkGroup,
    RefRow,
    ZoneGroup,
    conversion_for,
    fold_group_rows,
    link_groups,
    link_param_id,
    link_units,
    link_value_pairs,
    opens_zone_block,
    other_zones,
    reference_marks,
    zone_groups,
)
from services.reference_math import Conversion, factor_shown, price_in_kp_unit, units_equal
from services.section_compare import SectionResult
from services.stage_cache import SceneKey, is_dirty, stage_scene_cache
from services.value_scale import Scale
from services.volume_verdict import volume_parts, volume_verdict
from services.work_types_filter import WorkTypeKey, contracts_of_types

logger = logging.getLogger(__name__)

#: Подпись строки «Итого на м² объекта» в форме статьи.
TOTAL_ROW_TITLE = "Итого на м² объекта"
#: Подпись «Нераспределённого» — та же, что у свода по этапам.
UNALLOCATED_TITLE = "Нераспределённое"
#: `area` — цена на м² здания и класс объекта, `volume` — оценка по объёмам без класса.
PriceBasis = Literal["area", "volume"]


@dataclass(frozen=True)
class _Head:
    tender_id: int
    tender_title: str
    object_id: int
    object_title: str
    area: Decimal | None
    rate_class_id: int
    rate_class_title: str
    round_id: int
    stage_no: int
    label: str | None
    held_on: object
    #: Вид работ тендера и его название; `None` — вид не указан (своя группа договоров истории).
    work_type_id: int | None
    work_type_title: str | None
    #: Признак вида работ тендера; вид не указан — `area`.
    price_basis: PriceBasis

    @property
    def calc_class_id(self) -> int | None:
        """Класс для подбора аналогов: `None` при `volume` — класс не учитывается. `rate_class_id`
        остаётся только для показа."""
        return None if self.price_basis == "volume" else self.rate_class_id


@dataclass(frozen=True)
class _Participant:
    offer_id: int
    contractor_id: int
    contractor_title: str
    estimate_id: int | None
    #: Порядок участника в тендере: ключ цвета.
    no: int
    base: Decimal | None

    @property
    def state(self) -> str:
        if self.estimate_id is None:
            return "no_estimate"
        if self.base is None:
            return "unknown_vat_base"
        return "ok"


def show_rate(participant: _Participant, single_rate: Decimal | None) -> Decimal | None:
    """Ставка показа денег ответа: единая ставка запроса, а без неё — база НДС КП участника (спека экранов
    тендера §2.2). База КП как таковая (`participant.base`: пересчёт брутто в нетто, `vat_rate` участника,
    проверки «база неизвестна») от единой ставки не зависит и сюда не идёт."""
    return single_rate if single_rate is not None else participant.base


@dataclass(frozen=True)
class _RoundOffer:
    """Участник этапа рядом с разобранным: только то, что нужно переключателю участников."""

    participant: _Participant
    #: Нетто-итог сметы; `None` — сметы нет или он неизвестен.
    kp_net: Decimal | None


@dataclass(frozen=True)
class _HistorySums:
    """₽/м² договоров истории (после приведения, если оно есть): итог сметы и
    каждый корень статьи. Договор попадает, только если его площадь проходит
    `is_price` и у сметы есть суммы; корень с неизвестной базой не входит."""

    total: dict[int, Decimal]
    by_root: dict[int | None, dict[int, Decimal]]


@dataclass(frozen=True)
class _Scene:
    """Выборка, общая у ответа этапа и разбора участника: участники, история с
    приведением (если задан ряд), строки КП и суммы статей."""

    head: _Head
    participants: list[_Participant]
    kp_ids: list[int]
    contracts: list[HistoryContract]
    plan: InflationPlan | None
    index: HistoryIndex
    #: Строки истории по работам, разложенные по семьям, и сведения семей — вход лестницы аналогов.
    #: Кандидаты семьи считаются один раз на сцену, а не на каждую строку КП.
    work_history: WorkHistory
    families: dict[int, FamilyLadderInfo]
    #: Дата КП: месяц этапа. Нужна и без ряда ИПЦ — самая свежая считается всегда.
    target_month: YearMonth | None
    kp_lines: dict[int, list[KpLineRow]]
    root_meta: dict[int, ArticleMeta]
    roots_by_estimate: dict[int, dict[int | None, Decimal | None]]
    class_contracts: set[int]
    history: _HistorySums
    #: Вилка ₽/м² договоров класса по итогу сметы.
    total_fork: tuple[Decimal, Decimal] | None
    #: Решения по строкам каждой сметы КП этапа (спека 4б §2.13). В сцене из кэша поле устарело:
    #: `_scene_for` читает его заново при каждом попадании и подставляет через `replace`.
    decisions: dict[int, EstimateDecisions]
    #: Число отправленных файлов по офферам этапа: у оффера без сметы они остаются. Как и `decisions`,
    #: в сцене из кэша устарело и перечитывается `_scene_for` при каждом попадании.
    sent_files: dict[int, int]
    #: Тендерные отметки «не аналог» сцены: ключ формы -> строка договора -> отметка (один запрос на сцену).
    not_analog: Mapping[FormKey, Mapping[int, Mark]] = field(default_factory=dict)
    #: Подписи каталожных единиц (`unit_id -> подпись`) — для признака «комплект» строки (спека строк-сумм §7).
    unit_labels: Mapping[int, str] = field(default_factory=dict)
    #: Договоры других видов работ и их строки (спека «Цены работ» §2.1): сцена их не использует, они нужны
    #: панели строки и подключённым видам. Приведение и индексы для них строятся по запросу панели.
    other_contracts: list[HistoryContract] = field(default_factory=list)
    other_history_lines: list[HistoryLine] = field(default_factory=list)
    other_work_lines: list[WorkHistoryLine] = field(default_factory=list)
    #: Разделы участников всего этапа и договоров истории; `None` — у вида работ тендера нет
    #: видов разделов. Подтверждения и ответы модели кэш сцены сбрасывают.
    sections: SectionScene | None = None
    #: Дополнительные работы смет КП: смета -> пары (статья или `None`, валовая сумма). Читаются только
    #: при `volume`, при `area` пусто.
    additional_works: Mapping[int, Sequence[tuple[int | None, Decimal]]] = field(default_factory=dict)
    #: Корень каждой статьи классификатора.
    root_of: Mapping[int, int] = field(default_factory=dict)
    #: Все участники этапа в сцене одного участника; в сцене этапа пусто. В `participants` и `kp_ids`
    #: соседи не входят: иначе они попали бы в статьи, строки и счётчики.
    round_offers: Sequence[_RoundOffer] = ()


def _load_head(db: Session, tender_id: int, round_id: int) -> _Head:
    tender = db.execute(
        sa.select(
            Tender.id,
            Tender.title,
            Tender.object_id,
            ObjectModel.title,
            ObjectModel.area_total_sp,
            ObjectModel.rate_class_id,
            RateClass.title,
            Tender.work_type_id,
            WorkType.title,
            WorkType.price_basis,
        )
        .select_from(Tender)
        .join(ObjectModel, ObjectModel.id == Tender.object_id)
        .join(RateClass, RateClass.id == ObjectModel.rate_class_id)
        .outerjoin(WorkType, WorkType.id == Tender.work_type_id)
        .where(Tender.id == tender_id)
    ).one_or_none()
    if tender is None:
        raise DomainError(404, f"Тендер {tender_id} не найден.")
    rnd = db.execute(
        sa.select(TenderRound.id, TenderRound.stage_no, TenderRound.label, TenderRound.held_on).where(
            TenderRound.id == round_id, TenderRound.tender_id == tender_id
        )
    ).one_or_none()
    if rnd is None:
        raise DomainError(404, f"Раунд {round_id} тендера {tender_id} не найден.")
    return _Head(
        tender_id=tender[0],
        tender_title=tender[1],
        object_id=tender[2],
        object_title=tender[3],
        area=tender[4],
        rate_class_id=tender[5],
        rate_class_title=tender[6],
        round_id=rnd[0],
        stage_no=rnd[1],
        label=rnd[2],
        held_on=rnd[3],
        work_type_id=tender[7],
        work_type_title=tender[8],
        price_basis=tender[9] or "area",
    )


def _load_participants(db: Session, round_id: int) -> list[tuple[int, int, str, int | None, int]]:
    """Все офферы этапа: `(offer_id, contractor_id, название, estimate_id | None, номер в тендере)`
    в порядке названия подрядчика."""
    rows = db.execute(
        sa.select(Offer.id, Contractor.id, Contractor.title, Estimate.id, participant_no())
        .select_from(Offer)
        .join(OfferPackage, OfferPackage.id == Offer.package_id)
        .join(Contractor, Contractor.id == OfferPackage.contractor_id)
        .outerjoin(Estimate, Estimate.offer_id == Offer.id)
        .where(Offer.round_id == round_id)
        .order_by(Contractor.title, Offer.id)
    ).all()
    return [(offer_id, contractor_id, title, estimate_id, no) for offer_id, contractor_id, title, estimate_id, no in rows]


def _history_sums(
    contracts: Sequence[HistoryContract],
    by_root: Mapping[int, Mapping[int | None, Decimal | None]],
    factors: Mapping[int, Decimal] | None,
) -> _HistorySums:
    total: dict[int, Decimal] = {}
    roots: dict[int | None, dict[int, Decimal]] = {}

    def adjusted(net: Decimal, estimate_id: int) -> Decimal:
        return net if factors is None else adjust_amount(net, factors[estimate_id])

    for contract in contracts:
        sums = by_root.get(contract.estimate_id)
        if not sums or not is_price(contract.area):
            continue
        net_total = estimate_net_total(sums)
        if net_total is not None:
            total[contract.contract_id] = per_sqm(adjusted(net_total, contract.estimate_id), contract.area)
        for root, net in sums.items():
            value = article_net(net)
            if value is not None:
                roots.setdefault(root, {})[contract.contract_id] = per_sqm(
                    adjusted(value, contract.estimate_id), contract.area
                )
    return _HistorySums(total=total, by_root=roots)


def _fork(values: Mapping[int, Decimal], class_contract_ids: set[int]) -> tuple[Decimal, Decimal] | None:
    """Минимум и максимум ₽/м² договоров класса; ни одного — `None`. Нулевые и
    отрицательные значения законны (правило сумм, спека §2.8); нулевые суммы
    статей в `values` по статье не попадают (`article_net`)."""
    found = [value for contract_id, value in values.items() if contract_id in class_contract_ids]
    return (min(found), max(found)) if found else None


def _fork_view(fork: tuple[Decimal, Decimal] | None, rate: Decimal | None) -> dict | None:
    if fork is None:
        return None
    return {
        "min": money_pair(fork[0], rate, unit=True),
        "max": money_pair(fork[1], rate, unit=True),
    }


def _totals_view(
    totals: OfferTotals, rate: Decimal | None, kp_total: Decimal | None = None, *, sections: bool = False
) -> dict:
    """Итоги в ответе; `kp_total` — сумма КП (нетто корней сметы), без неё `kp_total` и `outside_lines` — `null`.
    `sections` — у вида работ тендера есть виды разделов: появляются счётчики сравнённых разделов."""
    def pair(value: Decimal | None) -> dict | None:
        return money_pair(value, rate, unit=False)

    no_history_reasons = {
        ("none" if reason is None else reason): {"lines": bucket.lines, "amount": pair(bucket.amount)}
        for reason, bucket in totals.no_history_by_reason.items()
    }
    by_state = {
        state.value: {
            "lines": totals.not_comparable[state].lines,
            "amount": pair(totals.not_comparable[state].amount),
        }
        for state in LineState
        if state in totals.not_comparable
    }
    if LineState.no_history.value in by_state:
        by_state[LineState.no_history.value]["by_reason"] = no_history_reasons
    return {
        "over_lowest": pair(totals.bargain),
        "over_freshest": pair(totals.over_freshest),
        "comparable_lines": totals.comparable_lines,
        "freshest_lines": totals.freshest_lines,
        "below": pair(totals.below),
        "below_lines": totals.below_lines,
        "unit_mismatch_lines": totals.unit_mismatch_lines,
        "unit_mismatch_amount": pair(totals.unit_mismatch_amount),
        "not_comparable": {
            "total": pair(totals.not_comparable_total),
            "by_state": by_state,
        },
        "comparable_amount": pair(totals.comparable_amount),
        "kp_total": pair(kp_total),
        "outside_lines": pair(outside_amount(totals, kp_total)),
        **(
            {
                "compared_sections": totals.compared_sections,
                "compared_section_lines": totals.compared_section_lines,
            }
            if sections
            else {}
        ),
    }


def _progress(kp_lines: Mapping[int, Sequence[KpLineRow]], results: Mapping[int, LineResult]) -> dict:
    """Тройка плашки по всем строкам (без глав) всех КП этапа. «Ждёт решения
    администратора» — то же правило, что у флага строки (`_waiting_admin`); `results` — расчёт
    строк (у участника без расчёта строк в нём нет: считается только правило без варианта)."""
    lines_total = in_progress = waiting_admin = 0
    for rows in kp_lines.values():
        for row in rows:
            lines_total += 1
            if row.line.in_progress:
                in_progress += 1
            elif _waiting_admin(row.line, results.get(row.line.position_item_id)):
                waiting_admin += 1
    return {"lines_total": lines_total, "in_progress": in_progress, "waiting_admin": waiting_admin}


def _inflation_view(plan: InflationPlan) -> dict:
    return {
        "series_id": plan.series_id,
        "series_name": plan.series_name,
        "series_note": plan.series_note,
        "series_updated_at": plan.series_updated_at,
        "target_month": plan.target_month,
        "has_forecast": plan.has_forecast,
        "used_years": plan.used_years,
        "sentence": _inflation_sentence(plan),
    }


def _whole(per_sqm_value: Decimal | None, fork: tuple[Decimal, Decimal] | None, area: Decimal | None):
    """Статья целиком: (₽/м² КП − минимум ₽/м² договоров класса) × площадь."""
    if per_sqm_value is None or fork is None:
        return None
    with localcontext(_CONTEXT):
        return (per_sqm_value - fork[0]) * area


def _sent_files_counts(db: Session, offer_ids: Sequence[int]) -> dict[int, int]:
    """Число отправленных файлов по офферам одним сгруппированным запросом."""
    if not offer_ids:
        return {}
    rows = db.execute(
        sa.select(KpSentFile.offer_id, sa.func.count())
        .where(KpSentFile.offer_id.in_(offer_ids))
        .group_by(KpSentFile.offer_id)
    ).all()
    return {offer_id: count for offer_id, count in rows}


def _line_not_in_kp(line_id: int, offer_id: int | None) -> DomainError:
    """Один текст 404 для холодного пути и попадания в кэш: они не должны разойтись."""
    return DomainError(404, f"Строка {line_id} не найдена в КП оффера {offer_id}.")


def _build_scene(
    db: Session,
    head: _Head,
    participants_raw: Sequence[tuple[int, int, str, int | None, int]],
    *,
    inflation_series_id: int | None,
    require_line: int | None = None,
    split_work_types: bool = True,
    with_round_offers: bool = False,
) -> _Scene:
    """Общая выборка трёх ответов: база НДС КП, история (с приведением, если задан
    ряд), строки КП и суммы статей. Ответ этапа и разбор участника строятся из
    неё одним путём, поэтому цифры участника в них совпадают. `require_line` —
    строка, которая обязана быть среди строк КП: её отсутствие (404) проверяется
    раньше любой работы по ИПЦ.

    История читается один раз и сразу делится по виду работ тендера (спека «Цены работ» §2.1): всё, что
    считает сцена, берёт договоры своего вида; другие виды лежат в `other_*` для панели строки.
    `split_work_types=False` — внутренний выключатель для тестов равенства: история целиком, как до разбиения
    по видам.

    `with_round_offers` — сцена одного участника: к ней добавляются итоги смет всех участников этапа; их строки,
    история и решения не читаются."""
    kp_ids = [raw[3] for raw in participants_raw if raw[3] is not None]
    round_raw: list[tuple[int, int, str, int | None, int]] = []
    if with_round_offers or head.work_type_id is not None:
        round_raw = _load_participants(db, head.round_id)
    round_ids = [raw[3] for raw in round_raw if raw[3] is not None]
    totalled_ids = round_ids if with_round_offers else kp_ids
    bases = kp_vat_bases(db, totalled_ids)
    participants = [_Participant(*raw, base=bases.get(raw[3])) for raw in participants_raw]

    zone_required = _zone_required_families(db)
    kp_lines = load_kp_lines(db, kp_ids, zone_required=zone_required)
    if require_line is not None and not any(
        row.line.position_item_id == require_line for rows in kp_lines.values() for row in rows
    ):
        raise _line_not_in_kp(require_line, participants_raw[0][0])

    all_contracts, all_history_lines = load_history(db, exclude_object_id=head.object_id)
    all_work_lines, families = load_work_history(
        db, estimate_of={contract.contract_id: contract.estimate_id for contract in all_contracts}
    )
    contracts = contracts_of_types(all_contracts, {head.work_type_id} if split_work_types else None)
    own_ids = {contract.contract_id for contract in contracts}
    other_contracts = [contract for contract in all_contracts if contract.contract_id not in own_ids]
    history_lines = [line for line in all_history_lines if line.contract_id in own_ids]
    work_history = [line for line in all_work_lines if line.contract_id in own_ids]
    target_month = round_target_month(db, head.round_id)
    plan: InflationPlan | None = None
    if inflation_series_id is not None:
        plan = plan_history_inflation(
            db,
            [contract.estimate_id for contract in contracts],
            series_id=inflation_series_id,
            target_month=target_month,
        )
    factors = plan.factor_by_estimate if plan is not None else None
    index = HistoryIndex(contracts, history_lines, factor_by_estimate=factors)
    ladder_history = WorkHistory(
        work_history, families, index.contracts, factors=factors, zone_required=zone_required
    )

    root_of, root_meta = category_roots(db)
    roots_by_estimate = net_by_root(
        category_rows(db, totalled_ids + [contract.estimate_id for contract in contracts]), root_of
    )
    # без класса медиан и вилок класса нет
    calc_class_id = head.calc_class_id
    class_contracts = (
        set() if calc_class_id is None else {c.contract_id for c in contracts if c.rate_class_id == calc_class_id}
    )
    history = _history_sums(contracts, roots_by_estimate, factors)
    # разделы считаются по КП всех участников этапа и в разборе одного: предусмотрена ли работа,
    # решает и чужая цена
    sections = None
    if head.work_type_id is not None:
        sections = build_section_scene(
            db,
            work_type_id=head.work_type_id,
            round_estimates=round_ids,
            history=index,
            factors=factors,
            tender_class_id=head.calc_class_id,
            target_month=target_month,
        )
    round_offers: list[_RoundOffer] = []
    if with_round_offers:
        for raw in round_raw:
            neighbour = _Participant(*raw, base=bases.get(raw[3]))
            kp_net = (
                estimate_net_total(roots_by_estimate.get(neighbour.estimate_id, {}))
                if neighbour.state == "ok"
                else None
            )
            round_offers.append(_RoundOffer(neighbour, kp_net))
    return _Scene(
        head=head,
        participants=participants,
        kp_ids=kp_ids,
        contracts=contracts,
        plan=plan,
        index=index,
        work_history=ladder_history,
        families=families,
        target_month=target_month,
        kp_lines=kp_lines,
        root_meta=root_meta,
        roots_by_estimate=roots_by_estimate,
        class_contracts=class_contracts,
        history=history,
        total_fork=_fork(history.total, class_contracts),
        decisions=load_decisions(db, kp_ids),
        sent_files=_sent_files_counts(db, [raw[0] for raw in participants_raw]),
        not_analog=load_not_analog_marks(db, head.tender_id),
        unit_labels=typical_rates(db).unit_labels,
        other_contracts=other_contracts,
        other_history_lines=[line for line in all_history_lines if line.contract_id not in own_ids],
        other_work_lines=[line for line in all_work_lines if line.contract_id not in own_ids],
        sections=sections,
        additional_works=load_additional_works(db, kp_ids) if head.price_basis == "volume" else {},
        root_of=root_of,
        round_offers=tuple(round_offers),
    )


def _scene_for(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int | None,
    *,
    inflation_series_id: int | None,
    require_line: int | None = None,
) -> _Scene:
    """Единственная точка входа за сценой (спека стадийного кэша §3): этап целиком
    (`offer_id is None`) или один участник. Кэш выключен или транзакция «грязная» —
    холодный путь без обращения к кэшу; попадание отдаёт сцену с заново прочитанными
    решениями и отправленными файлами; промах собирает сцену как раньше и сохраняет её
    по правилу поколений. Исключения уходят вызвавшему, в кэш ничего не попадает."""
    def cold() -> _Scene:
        if offer_id is None:
            head = _load_head(db, tender_id, round_id)
            participants_raw = _load_participants(db, head.round_id)
        else:
            head, raw = _offer_raw(db, tender_id, round_id, offer_id)
            participants_raw = [raw]
        return _build_scene(
            db,
            head,
            participants_raw,
            inflation_series_id=inflation_series_id,
            require_line=require_line,
            with_round_offers=offer_id is not None,
        )

    if not stage_scene_cache.enabled() or is_dirty(db):
        return cold()
    key: SceneKey = (tender_id, round_id, offer_id, inflation_series_id)
    generation = stage_scene_cache.generation()
    cached = stage_scene_cache.get(key)
    if cached is not None:
        if require_line is not None and not any(
            row.line.position_item_id == require_line for rows in cached.kp_lines.values() for row in rows
        ):
            raise _line_not_in_kp(require_line, offer_id)
        return replace(
            cached,
            decisions=load_decisions(db, cached.kp_ids),
            sent_files=_sent_files_counts(db, [p.offer_id for p in cached.participants]),
        )
    started = time.perf_counter()
    scene = cold()
    logger.info("Сборка сцены %s: %.2f с", key, time.perf_counter() - started)
    stage_scene_cache.put(key, scene, generation)
    return scene


def _excluded_of(scene: _Scene, line: KpLine) -> frozenset[int]:
    """Строки договоров с тендерной отметкой у формы строки КП (спека «Не аналог» §3 п. 2)."""
    return frozenset(scene.not_analog.get(line.form_key, {}))


def _kp_work(scene: _Scene, row: KpLineRow, net: Decimal) -> KpWork:
    return kp_work_of(row.line, net, excluded=_excluded_of(scene, row.line))


def _evaluate(
    scene: _Scene, participant: _Participant, choice: RungChoice | None = None, *, only: KpLine | None = None
) -> OfferEvaluation:
    """Расчёт строк участника; `only` — одна строка (просмотр правила подбора, спека А12 §3)."""
    return evaluate_offer(
        [row.line for row in scene.kp_lines[participant.estimate_id]] if only is None else [only],
        scene.index,
        work_history=scene.work_history,
        families=scene.families,
        kp_vat_base=participant.base,
        tender_area=scene.head.area,
        tender_class_id=scene.head.calc_class_id,
        tender_contractor_id=participant.contractor_id,
        target_month=scene.target_month,
        factors=scene.plan.factor_by_estimate if scene.plan is not None else None,
        choice=choice,
        saved=scene.decisions[participant.estimate_id].saved,
        not_analog={key: frozenset(marks) for key, marks in scene.not_analog.items()},
        compare_systems=scene.head.price_basis == "area",
    )


def _section_results(scene: _Scene, estimate_id: int) -> tuple[SectionResult, ...]:
    """Разделы сметы КП, заменяющие свои строки в суммах; без видов разделов их нет. Здесь
    единственное место отсечения разделов `rows` от денег."""
    if scene.sections is None:
        return ()
    return tuple(r for r in scene.sections.offers[estimate_id].results if r.replaces_lines)


def _has_method(scene: _Scene, method: str) -> bool:
    """Есть ли у вида работ тендера виды разделов этого способа: от него зависят ключи ответов."""
    return scene.sections is not None and any(k.volume_method == method for k in scene.sections.kinds)


def _section_field(scene: _Scene, estimate_id: int, position_item_id: int) -> dict:
    """Поле `section` строки — только там, где разделы могут заменять строки."""
    if not _has_method(scene, "model"):
        return {}
    return {"section": line_section(scene.sections, estimate_id, position_item_id)}


def _section_requests_field(scene: _Scene) -> dict:
    """Настройка потока читается при ответе, а не берётся из сцены."""
    if not _has_method(scene, "model"):
        return {}
    return {
        "section_requests": section_requests(scene.sections, worker_on=settings.RUN_SECTION_VOLUME_WORKER)
    }


def _additional_net(scene: _Scene, participant: _Participant) -> list[tuple[int | None, Decimal]]:
    """Дополнительные работы считаемого участника: пары (корень статьи или `None`, нетто). Без суммы
    и с неконечной суммой в расчёт не идут."""
    return [
        (
            UNALLOCATED if category_id is None else scene.root_of[category_id],
            gross_to_net(amount, participant.base),
        )
        for category_id, amount in scene.additional_works.get(participant.estimate_id, ())
        if amount is not None and amount.is_finite()
    ]


def _line_weights(scene: _Scene, participant: _Participant) -> dict[int, Decimal | None]:
    return {row.line.position_item_id: row.line.weight for row in scene.kp_lines[participant.estimate_id]}


def _volume_verdict_of(
    scene: _Scene,
    participant: _Participant,
    evaluation: OfferEvaluation | None,
    single_rate: Decimal | None,
    *,
    line_ids: Collection[int] | None = None,
    additional: Sequence[Decimal] = (),
) -> dict | None:
    """Вывод по объёмам по всему КП или по строкам `line_ids`; `None` — участник не считается.
    Вызывать только при `volume`."""
    if participant.state != "ok":
        return None
    verdict = volume_verdict(
        evaluation,
        _line_weights(scene, participant),
        _section_results(scene, participant.estimate_id),
        additional=additional,
        line_ids=line_ids,
    )
    return volume_verdict_view(verdict, show_rate(participant, single_rate))


def _volume_parts_of(
    scene: _Scene,
    participant: _Participant,
    evaluation: OfferEvaluation,
    single_rate: Decimal | None,
    tree: Mapping[int, CategoryMeta],
) -> list[dict]:
    """Из чего сложилась разница; у несчитаемого участника частей нет."""
    if participant.state != "ok":
        return []
    kinds = () if scene.sections is None else scene.sections.kinds
    category_of = {kind.id: kind.work_category_id for kind in kinds}

    def article_order(section: SectionResult) -> tuple:
        chain = category_chain(tree, category_of[section.figures.kind_id])
        return tuple((node.sort_order, node.id) for node in chain)

    parts = volume_parts(
        evaluation,
        _line_weights(scene, participant),
        sorted(_section_results(scene, participant.estimate_id), key=article_order),
        additional=[net for _, net in _additional_net(scene, participant)],
    )
    return volume_parts_view(parts, kinds, show_rate(participant, single_rate))


def _on_area(value: Decimal | None, area: Decimal | None) -> Decimal | None:
    """₽/м², умноженные на площадь объекта; `None` — значения или площади нет."""
    if value is None or not is_price(area):
        return None
    with localcontext(_CONTEXT):
        return value * area


def ours_class_view(
    totals: Mapping[int, Decimal], class_contracts: set[int], area: Decimal | None, rate: Decimal | None
) -> dict | None:
    """Медиана ₽/м² договоров класса по итогу сметы (`totals` — ₽/м² по договорам), она же на площадь
    объекта и число договоров."""
    found = [value for contract_id, value in totals.items() if contract_id in class_contracts]
    if not found:
        return None
    median = _median(found)
    return {
        "per_sqm": money_pair(median, rate, unit=True),
        "whole": money_pair(_on_area(median, area), rate, unit=False),
        "contracts": len(found),
    }


def _fork_whole_view(
    fork: tuple[Decimal, Decimal] | None, area: Decimal | None, rate: Decimal | None
) -> dict | None:
    """Вилка класса на площадь объекта, той же формы, что `_fork_view`."""
    if fork is None or not is_price(area):
        return None
    return {
        "min": money_pair(_on_area(fork[0], area), rate, unit=False),
        "max": money_pair(_on_area(fork[1], area), rate, unit=False),
    }


def _stage_ranks(
    participants: Sequence[_Participant], roots_by_estimate: Mapping[int, Mapping[int | None, Decimal | None]]
) -> dict[int, int]:
    """Места по цене по `offer_id`; `participants` — все участники этапа. Сумма — нетто сметы, округлённое
    до копеек, как у карточки тендера."""
    nets: dict[int, Decimal | None] = {}
    for p in participants:
        net = estimate_net_total(roots_by_estimate.get(p.estimate_id, {})) if p.state == "ok" else None
        nets[p.offer_id] = quantize_money(net)
    return price_ranks(nets)


def _round_offer_view(entry: _RoundOffer, single_rate: Decimal | None, rank: int | None) -> dict:
    participant = entry.participant
    return {
        "offer_id": participant.offer_id,
        "no": participant.no,
        "rank": rank,
        "contractor": {"id": participant.contractor_id, "title": participant.contractor_title},
        "state": participant.state,
        "vat_rate": participant.base,
        "kp_total": money_pair(entry.kp_net, show_rate(participant, single_rate), unit=False),
    }


def _ours_class_median(
    values: Mapping[int, Decimal],
    class_contract_ids: set[int],
    rate: Decimal | None,
    kp_value: Decimal | None,
    *,
    by_volume: bool,
) -> dict:
    """Медиана ₽/м² договоров класса по статье или смете, число этих договоров и отклонение КП от неё
    (`kp_value` — нетто ₽/м² КП). Без класса (`by_volume`) все три пусты."""
    if by_volume:
        return {"ours_class_median": None, "ours_class_contracts": None, "ours_class_median_pct": None}
    found = [value for contract_id, value in values.items() if contract_id in class_contract_ids]
    return {
        "ours_class_median": money_pair(_median(found), rate, unit=True) if found else None,
        "ours_class_contracts": len(found),
        "ours_class_median_pct": pct_str(pct_to_median(kp_value, found)),
    }


def _participant_view(
    scene: _Scene,
    participant: _Participant,
    evaluation: OfferEvaluation | None,
    single_rate: Decimal | None = None,
    *,
    rank: int | None,
) -> tuple[dict, Decimal | None]:
    """Карточка участника и его ₽/м² (без округления); `evaluation` нужен только
    участнику с состоянием `ok`."""
    area = scene.head.area
    view: dict = {
        "offer_id": participant.offer_id,
        "no": participant.no,
        "rank": rank,
        "estimate_id": participant.estimate_id,
        "contractor": {"id": participant.contractor_id, "title": participant.contractor_title},
        "vat_rate": None,
        "state": participant.state,
        "per_sqm": None,
        "per_sqm_reason": None,
        "class_median_pct": None,
        "class_median_per_sqm": None,
        "class_median_whole": None,
        "to_class_median": None,
        "ours_with_contractor": sum(1 for c in scene.contracts if c.contractor_id == participant.contractor_id),
        "totals": None,
        "sent_files_count": scene.sent_files.get(participant.offer_id, 0),
    }
    kp_value = None
    # медиана класса — свойство истории договоров, а не КП: считается при любом состоянии участника
    class_pool = [v for contract_id, v in scene.history.total.items() if contract_id in scene.class_contracts]
    median = _median(class_pool) if class_pool else None
    if median is not None:
        view["class_median_per_sqm"] = money_pair(median, show_rate(participant, single_rate), unit=True)
        view["class_median_whole"] = money_pair(
            _on_area(median, area), show_rate(participant, single_rate), unit=False
        )
    if participant.state == "ok":
        sums = scene.roots_by_estimate.get(participant.estimate_id, {})
        kp_value = per_sqm(estimate_net_total(sums), area)
        view["vat_rate"] = participant.base
        rate = show_rate(participant, single_rate)
        view["per_sqm"] = money_pair(kp_value, rate, unit=True)
        if not is_price(area):
            view["per_sqm_reason"] = "no_area"
        view["class_median_pct"] = pct_str(pct_to_median(kp_value, class_pool))
        if median is not None and kp_value is not None:
            with localcontext(_CONTEXT):
                over = kp_value - median
            view["to_class_median"] = money_pair(_on_area(over, area), rate, unit=False)
        totals = offer_totals(evaluation, _section_results(scene, participant.estimate_id))
        view["totals"] = _totals_view(
            totals, rate, estimate_net_total(sums), sections=_has_method(scene, "model")
        )
    elif participant.state == "unknown_vat_base":
        view["per_sqm_reason"] = "unknown_vat_base"
    if scene.head.price_basis == "volume":
        view["volume_verdict"] = _volume_verdict_of(
            scene,
            participant,
            evaluation,
            single_rate,
            additional=()
            if participant.state != "ok"
            else [net for _, net in _additional_net(scene, participant)],
        )
    return view, kp_value


def _cell_of(
    scene: _Scene,
    participant: _Participant,
    evaluation: OfferEvaluation | None,
    kp_value: Decimal | None,
    root: int | None,
    *,
    is_total: bool,
    fork: tuple[Decimal, Decimal] | None,
    single_rate: Decimal | None = None,
) -> dict:
    """Ячейка «статья × участник» в ставке показа (ставка участника либо единая); пустая, если смета не
    посчитана (нет сметы или база НДС неизвестна). У участника с неизвестной базой при единой ставке
    вилка нашего класса всё же показана в ней (её нетто от базы КП не зависит), поля КП — `null`."""
    cell: dict = {
        "per_sqm": None,
        "whole": None,
        "amount": None,
        "whole_pct": None,
        "unit_mismatch_lines": 0,
        "ours_class_per_sqm": None,
    }
    if scene.head.price_basis == "volume":
        cell["volume_verdict"] = None
        if participant.state == "ok":
            additional = _additional_net(scene, participant)
            cell["volume_verdict"] = _volume_verdict_of(
                scene,
                participant,
                evaluation,
                single_rate,
                line_ids=None
                if is_total
                else [
                    row.line.position_item_id
                    for row in scene.kp_lines[participant.estimate_id]
                    if row.article_root_id == root
                ],
                additional=[net for found, net in additional if is_total or found == root],
            )
    if participant.state == "unknown_vat_base" and single_rate is not None:
        cell["ours_class_per_sqm"] = _fork_view(fork, single_rate)
        return cell
    if participant.state != "ok":
        return cell
    rate = show_rate(participant, single_rate)
    area = scene.head.area
    sections = _section_results(scene, participant.estimate_id)
    sums = scene.roots_by_estimate.get(participant.estimate_id, {})
    amount = estimate_net_total(sums) if is_total else article_net(sums.get(root))
    if is_total:
        value = kp_value
        mismatch_lines = offer_totals(evaluation, sections).unit_mismatch_lines
    else:
        value = per_sqm(amount, area)
        # строки сравнённых разделов не считаются, как и в «Итого»
        taken = {pid for section in sections if section.compared for pid in section.figures.line_ids}
        mismatch_lines = sum(
            1
            for row in scene.kp_lines[participant.estimate_id]
            if row.article_root_id == root
            and row.line.position_item_id not in taken
            and evaluation.lines[row.line.position_item_id].state is LineState.unit_mismatch
        )
    cell["unit_mismatch_lines"] = mismatch_lines
    cell["per_sqm"] = money_pair(value, rate, unit=True)
    cell["whole"] = money_pair(_whole(value, fork, area), rate, unit=False)
    cell["amount"] = money_pair(amount, rate, unit=False)
    # процент к нижней границе вилки; к неположительной границе он меняет направление на обратное
    if fork is not None and value is not None and fork[0] > 0 and value > 0:
        with localcontext(_CONTEXT):
            cell["whole_pct"] = pct_str((value / fork[0] - 1) * 100)
    cell["ours_class_per_sqm"] = _fork_view(fork, rate)
    return cell


def _article_roots(scene: _Scene, estimate_ids: Sequence[int]) -> set[int | None]:
    """Статьи смет КП: корни с суммами и корни строк КП. Статья, у которой все суммы
    пусты, в суммах отсутствует, но её строки есть, и открываются они только через
    статью (спека 4а §2.12, пункт `article_id`)."""
    roots: set[int | None] = set()
    for estimate_id in estimate_ids:
        roots.update(scene.roots_by_estimate.get(estimate_id, {}))
        roots.update(row.article_root_id for row in scene.kp_lines.get(estimate_id, []))
    return roots


def _ordered_roots(present_roots: set[int | None], root_meta: Mapping[int, ArticleMeta]) -> list[int | None]:
    """Корни статей по номеру классификатора, «Нераспределённое» — последним."""
    ordered: list[int | None] = sorted(
        (r for r in present_roots if r is not UNALLOCATED), key=lambda r: (root_meta[r].sort_order, r)
    )
    if UNALLOCATED in present_roots:
        ordered.append(UNALLOCATED)
    return ordered


def _article_head(root: int | None, root_meta: Mapping[int, ArticleMeta]) -> dict:
    meta = root_meta.get(root)
    return {
        "work_category_id": root,
        "code": None if meta is None else meta.code,
        "title": UNALLOCATED_TITLE if meta is None else meta.title,
        "sort_order": None if meta is None else meta.sort_order,
    }


_TOTAL_HEAD = {
    "work_category_id": None,
    "code": None,
    "title": TOTAL_ROW_TITLE,
    "sort_order": None,
}


def _tender_view(head: _Head) -> dict:
    return {
        "id": head.tender_id,
        "title": head.tender_title,
        "object": {"id": head.object_id, "title": head.object_title, "area_total_sp": head.area},
        "rate_class": {"id": head.rate_class_id, "title": head.rate_class_title},
        "price_basis": head.price_basis,
    }


def _work_type_view(work_type_id: int | None, title: str | None) -> dict | None:
    """Вид работ в ответе: `{id, title}`; `None` — вид не указан."""
    return None if work_type_id is None else {"id": work_type_id, "title": title}


def _type_order(key: WorkTypeKey) -> tuple[int, int]:
    """Порядок видов в ответе: по номеру, «вид не указан» последним."""
    return (1, 0) if key is None else (0, key)


def _work_types_fields(scene: _Scene) -> dict:
    """Поля `tender_work_type` и `available_work_types` ответов сцены и панели (спека «Цены работ» §2.1):
    вид тендера и виды истории, кроме своего, с числом договоров — для переключателя панели."""
    head = scene.head
    counts: dict[WorkTypeKey, int] = {}
    titles: dict[WorkTypeKey, str | None] = {}
    for contract in scene.other_contracts:
        counts[contract.work_type_id] = counts.get(contract.work_type_id, 0) + 1
        titles[contract.work_type_id] = contract.work_type_title
    return {
        "tender_work_type": _work_type_view(head.work_type_id, head.work_type_title),
        "available_work_types": [
            {"work_type": _work_type_view(key, titles[key]), "contracts": counts[key]}
            for key in sorted(counts, key=_type_order)
        ],
    }


def _round_view(head: _Head, target_month: YearMonth | None) -> dict:
    """Этап; `target_month` — та же цель, что у приведения по ИПЦ (спека экранов тендера §2.6), `ГГГГ-ММ`."""
    return {
        "id": head.round_id,
        "stage_no": head.stage_no,
        "label": head.label,
        "held_on": iso(head.held_on),
        "target_month": None if target_month is None else f"{target_month.year:04d}-{target_month.month:02d}",
    }


def _history_view(scene: _Scene, rate: Decimal | None) -> dict:
    return {
        "contracts": [
            {
                "id": c.contract_id,
                "number": c.number,
                "object_title": c.object_title,
                "year": c.year,
                "rate_class": {"id": c.rate_class_id, "title": c.rate_class_title},
                "contractor_id": c.contractor_id,
                "area": c.area,
            }
            for c in scene.contracts
        ],
        "shown_rate": rate,
        # без класса ₽/м² договоров не сравниваются и не показываются
        "per_sqm": []
        if scene.head.price_basis == "volume"
        else [
            {"contract_id": contract_id, **money_pair(value, rate, unit=True)}
            for contract_id, value in scene.history.total.items()
        ],
    }


def _offer_history_view(scene: _Scene, rate: Decimal | None, kp_value: Decimal | None) -> dict:
    """История одного КП: у каждой точки ещё цена договора на площадь объекта и процент КП (нетто ₽/м²)
    к цене этого договора. Нет площади или цена не положительна — `None`."""
    view = _history_view(scene, rate)
    for point in view["per_sqm"]:
        value = scene.history.total[point["contract_id"]]
        priced = is_price(value)
        point["whole"] = money_pair(_on_area(value, scene.head.area), rate, unit=False) if priced else None
        point["kp_pct"] = pct_str(pct_to_median(kp_value, [value])) if priced and is_price(kp_value) else None
    return view


def _vat_options_view(db: Session, round_id: int, single_rate: Decimal | None) -> dict:
    """Поле `vat_options` ответов этапа и разбора (спека экранов тендера §2.3): известные базы КП всех
    участников этапа по возрастанию, предвыбор (самая частая, при равенстве бо́льшая) и ставка, по которой
    посчитан ответ. Базы читаются здесь, вне кеша сцены, той же `kp_vat_bases`, что даёт `participant.base`;
    число запросов не зависит от числа участников."""
    estimate_ids = [raw[3] for raw in _load_participants(db, round_id) if raw[3] is not None]
    bases = [base for base in kp_vat_bases(db, estimate_ids).values() if base is not None] if estimate_ids else []
    return {
        "rates": sorted(set(bases)),
        "preselected": _mode_then_larger(bases),
        "single_rate": None if single_rate is None else str(single_rate),
    }


def build_round_view(
    db: Session, tender_id: int, round_id: int, *, inflation_series_id: int | None, single_rate: Decimal | None = None
) -> dict:
    """Ответ экрана этапа (спека 4а §2.12). `single_rate` — единая ставка показа (спека экранов тендера §2.2):
    все деньги ответа, кроме ячеек участников без базы, считаются в ней; кеш сцены от неё не зависит.

    Raises:
        DomainError 404: тендера нет, этап не принадлежит тендеру или нет ряда.
        DomainError 422: отказы приведения по ИПЦ — `inflation_target_missing`,
            `amendment_date_missing`, `missing_inflation_years`, в этом порядке.
    """
    scene = _scene_for(db, tender_id, round_id, None, inflation_series_id=inflation_series_id)
    head = scene.head
    participants = scene.participants
    history_rate = single_rate if single_rate is not None else history_shown_rate(p.base for p in participants)

    evaluations: dict[int, OfferEvaluation] = {p.offer_id: _evaluate(scene, p) for p in participants if p.state == "ok"}
    participant_views = []
    kp_per_sqm: dict[int, Decimal | None] = {}
    ranks = _stage_ranks(participants, scene.roots_by_estimate)
    for participant in participants:
        view, kp_value = _participant_view(
            scene,
            participant,
            evaluations.get(participant.offer_id),
            single_rate,
            rank=ranks.get(participant.offer_id),
        )
        kp_per_sqm[participant.offer_id] = kp_value
        participant_views.append(view)

    def cells_for(root: int | None, *, is_total: bool) -> list[dict]:
        fork = scene.total_fork if is_total else _fork(scene.history.by_root.get(root, {}), scene.class_contracts)
        return [
            {
                "offer_id": participant.offer_id,
                **_cell_of(
                    scene,
                    participant,
                    evaluations.get(participant.offer_id),
                    kp_per_sqm[participant.offer_id],
                    root,
                    is_total=is_total,
                    fork=fork,
                    single_rate=single_rate,
                ),
            }
            for participant in participants
        ]

    articles = []
    for root in _ordered_roots(_article_roots(scene, scene.kp_ids), scene.root_meta):
        fork = _fork(scene.history.by_root.get(root, {}), scene.class_contracts)
        articles.append(
            {
                **_article_head(root, scene.root_meta),
                "ours_class_per_sqm": _fork_view(fork, history_rate),
                "ours_class_whole": _fork_whole_view(fork, head.area, history_rate),
                "cells": cells_for(root, is_total=False),
            }
        )
    total_row = {
        **_TOTAL_HEAD,
        "ours_class_per_sqm": _fork_view(scene.total_fork, history_rate),
        "ours_class_whole": _fork_whole_view(scene.total_fork, head.area, history_rate),
        "cells": cells_for(None, is_total=True),
    }

    result = {
        "tender": _tender_view(head),
        "round": _round_view(head, scene.target_month),
        "progress": _progress(
            scene.kp_lines, {pid: res for ev in evaluations.values() for pid, res in ev.lines.items()}
        ),
        "history": _history_view(scene, history_rate),
        "ours_class": ours_class_view(scene.history.total, scene.class_contracts, head.area, history_rate),
        "participants": participant_views,
        "articles": articles,
        "total": total_row,
        "vat_options": _vat_options_view(db, head.round_id, single_rate),
        **_work_types_fields(scene),
        **_section_requests_field(scene),
    }
    if scene.plan is not None:
        result["inflation"] = _inflation_view(scene.plan)
    return result


# --- разбор участника и панель строки ----------------------------------------------


def _offer_context(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int,
    *,
    inflation_series_id: int | None,
    require_line: int | None = None,
) -> tuple[_Scene, _Participant, OfferEvaluation]:
    """Выборка одного участника этапа и расчёт его строк на автоматических ступенях.

    Raises:
        DomainError 404: тендера, этапа или оффера этого этапа нет, у оффера нет
            сметы КП (разбирать нечего) или нет ряда ИПЦ.
        DomainError 422: отказы приведения по ИПЦ, как у экрана этапа.
    """
    scene = _scene_for(
        db, tender_id, round_id, offer_id, inflation_series_id=inflation_series_id, require_line=require_line
    )
    participant = scene.participants[0]
    return scene, participant, _evaluate(scene, participant)


def _offer_raw(
    db: Session, tender_id: int, round_id: int, offer_id: int
) -> tuple[_Head, tuple[int, int, str, int | None, int]]:
    """Шапка тендера и запись участника этапа с сметой КП.

    Raises:
        DomainError 404: тендера, этапа или оффера этого этапа нет, у оффера нет сметы КП.
    """
    head = _load_head(db, tender_id, round_id)
    raw = next((r for r in _load_participants(db, head.round_id) if r[0] == offer_id), None)
    if raw is None:
        raise DomainError(404, f"Оффер {offer_id} не найден в этапе {round_id} тендера {tender_id}.")
    if raw[3] is None:
        raise DomainError(404, f"У оффера {offer_id} нет сметы КП — разбирать нечего.")
    return head, raw


@dataclass(frozen=True)
class SearchContext:
    """Участник этапа без сцены: всё, что нужно поиску справочных строк (спека справочных аналогов §2.20)."""

    head: _Head
    participant: _Participant
    estimate_id: int


def search_context(db: Session, tender_id: int, round_id: int, offer_id: int) -> SearchContext:
    """Шапка и участник с базой НДС его КП, без выборки истории и строк.

    Raises:
        DomainError 404: как у разбора участника.
    """
    head, raw = _offer_raw(db, tender_id, round_id, offer_id)
    estimate_id = raw[3]
    assert estimate_id is not None
    participant = _Participant(*raw, base=kp_vat_bases(db, [estimate_id]).get(estimate_id))
    return SearchContext(head=head, participant=participant, estimate_id=estimate_id)


def _is_waiting_admin(line: KpLine) -> bool:
    """«Ждёт решения администратора»: нет варианта, не `in_progress`, сигнал поднят."""
    return line.key is None and not line.in_progress and line.waiting_admin


def _range_view(rng: RateRange | None, rate: Decimal | None) -> dict | None:
    if rng is None:
        return None
    return {
        "min": money_pair(rng.min, rate, unit=True),
        "max": money_pair(rng.max, rate, unit=True),
        "median": money_pair(rng.median, rate, unit=True),
    }


def _period_text(period: YearMonth | None) -> str | None:
    return None if period is None else f"{period.year:04d}-{period.month:02d}"


def _lowest_view(result: LineResult, rate: Decimal | None) -> dict | None:
    """Самая низкая расценка строки: у работы — аналог, у системы — ставка класса (без договора в ядре)."""
    if result.ours is None:
        return None
    figure = result.ladder.lowest if result.ladder is not None else None
    return {
        "value": money_pair(result.ours, rate, unit=True),
        "analog_id": None if figure is None else figure.analog_id,
        "contract_id": None if figure is None else figure.contract_id,
        "from_all_classes": result.ours_from_all_classes,
    }


def _freshest_view(figure: Figure | None, history: HistoryIndex, rate: Decimal | None) -> dict | None:
    if figure is None:
        return None
    return {
        "value": money_pair(figure.value, rate, unit=True),
        "analog_id": figure.analog_id,
        "contract_id": figure.contract_id,
        "period": _period_text(history.contract(figure.contract_id).period),
    }


def _mismatch_view(result: LineResult) -> dict | None:
    if result.mismatch is None:
        return None
    ladder = result.ladder
    return {
        "kp_ratio": result.mismatch.kp_ratio,
        "all_outliers": ladder.all_outliers if ladder is not None else False,
        "analogs": (
            []
            if ladder is None
            else [
                {"analog_id": a.position_item_id, "ratio": a.outlier_ratio}
                for a in ladder.analogs
                if a.outlier_ratio is not None
            ]
        ),
        "contracts": [{"contract_id": contract_id, "ratio": ratio} for contract_id, ratio in result.mismatch.contracts],
    }


def _waiting_admin(line: KpLine, result: LineResult | None) -> bool:
    """«Ждёт решения администратора»: нет варианта (спека 4а §2.11) либо нет зоны у цепочки (§2.10).
    Единственное правило и для флага строки, и для счётчика плашки."""
    return _is_waiting_admin(line) or (
        result is not None and result.state is LineState.no_zone and line.zone_waiting
    )


def _composite_parameter(line: KpLine, families: Mapping[int, FamilyLadderInfo]) -> dict | None:
    """Первый по порядку главный параметр строки с составным значением: `{id, name}`; иначе `None`.
    Берётся из форм, загруженных вместе с вариантом, запросов не делает."""
    info = families.get(line.key.family_id) if line.key is not None else None
    if info is None:
        return None
    for parameter_id in info.main_parameter_ids:
        if line.forms.get(parameter_id, "simple") != "simple" and parameter_id not in line.conflicted:
            return {"id": parameter_id, "name": info.names[parameter_id]}
    return None


class NearestView(TypedDict):
    """Сужение одной шкалы в ответе (спека ближайшего значения §3 п. 1)."""

    name: str
    kp_value: str
    values: list[str]
    kp_contracts: int
    direction: Literal["up", "down", "both"] | None
    without_value: bool
    after: list[str]


def nearest_view(params: Sequence[NearestParam]) -> list[NearestView]:
    """`NearestView` по порядку параметров лестницы (общий для строки и групп справочного блока)."""
    return [
        {
            "name": p.name,
            "kp_value": p.kp_value,
            "values": list(p.values),
            "kp_contracts": p.kp_contracts,
            "direction": p.direction,
            "without_value": p.without_value,
            "after": list(p.after),
        }
        for p in params
    ]


def _params_view(
    row: KpLineRow,
    result: LineResult,
    families: Mapping[int, FamilyLadderInfo],
    catalog_families: Mapping[int, FamilyLadderInfo] | None = None,
) -> tuple[str | None, list[dict]]:
    """Параметры строки с правилом «при подборе» (спека параметров варианта §2.3, §2.4): основание
    правила и параметры в порядке `row.params`. Без основания (нет варианта, система без ступени)
    у всех параметров `match` — `None`. `releasable` (ред. 4): главный параметр работы с вариантом, отпускаемый
    на действующей схеме семьи; у второстепенных, систем и строк без варианта — `False`. `catalog_families` —
    сведения семей по каталогу, когда `families` подменены правилом пользователя (спека А12 §4.2): флаг
    `releasable` остаётся по каталогу, правило применения `match` — по `families`."""
    line = row.line
    ladder = result.ladder
    nearest = {p.parameter_id: p for p in ladder.nearest} if ladder is not None else {}
    matched = ladder.matched if ladder is not None else frozenset()
    info = None if line.key is None else families.get(line.key.family_id)
    catalog = families if catalog_families is None else catalog_families
    catalog_info = None if line.key is None else catalog.get(line.key.family_id)
    released = frozenset() if line.is_system else frozenset(_releasable_ids(catalog_info))
    rule = params_rule(
        main_ids=[p.parameter_id for p in row.params if p.role == "main"],
        has_variant=line.key is not None,
        is_system=line.is_system,
        schema_id=line.schema_id,
        forms=line.forms,
        conflicted=line.conflicted,
        info=info,
        work_rung=None if ladder is None else ladder.rung_no,
        system_level=None if result.rung is None else result.rung.level,
        nearest=nearest,
        matched=matched,
    )
    params = [
        {
            "parameter_id": p.parameter_id,
            "name": p.name,
            "role": p.role,
            "value": p.value,
            "off_list": p.off_list,
            "composite": p.composite,
            "source": p.source,
            "refreshing": p.refreshing,
            "catalog_value": p.catalog_value,
            "match": rule.main.get(p.parameter_id) if p.role == "main" else rule.secondary,
            "nearest": _param_nearest(nearest.get(p.parameter_id)) if rule.main.get(p.parameter_id) == "nearest" else None,
            "releasable": p.role == "main" and p.parameter_id in released,
        }
        for p in row.params
    ]
    return rule.basis, params


def _param_nearest(param: NearestParam | None) -> dict | None:
    """Поле `nearest` параметра строки: значения окончательного набора и признак строк без значения."""
    if param is None:
        return None
    return {"values": list(param.values), "without_value": param.without_value}


def lump_view(check: LumpCheck, *, rate: Decimal | None, family: str, unit_label: str) -> dict:
    """Признак «похоже на комплект» (спека строк-сумм §7 п. 1): цены — `money_pair(..., unit=True)` в ставке
    показа; `ratio` — нетто строки к обычной ставке строкой, без округления; без ставки — `typical: null`,
    `typical_lines: 0`, `ratio: null`."""
    typical = check.typical
    ratio = None
    if typical is not None:
        with localcontext(_CONTEXT):
            ratio = format(check.net / typical.net, "f")
    override = check.override
    return {
        "rule": check.rule,
        "is_lump": check.is_lump,
        "measure": check.measure,
        "unit_price": money_pair(check.net, rate, unit=True),
        "typical": None if typical is None else money_pair(typical.net, rate, unit=True),
        "typical_lines": 0 if typical is None else typical.lines,
        "ratio": ratio,
        "threshold": format(check.threshold, "f"),
        "family": family,
        "unit": unit_label,
        "override": (
            None
            if override is None
            else {
                "verdict": override.verdict,
                "set_by": _author(override.set_by_id, override.set_by_email),
                "set_at": iso(override.set_at),
            }
        ),
    }


def _contracts_count(ladder: WorkLadder | None) -> int:
    """Число различных договоров среди аналогов ступени; `0` без ступени (спека ближайшего значения §3 п. 2)."""
    return 0 if ladder is None else len({analog.contract_id for analog in ladder.analogs})


def _work_rung_view(ladder: WorkLadder | None) -> dict | None:
    """Ступень работы в ответе (`work_rung`): номер, снятые параметры, ближайшие значения, класс и область."""
    if ladder is None or ladder.rung_no is None:
        return None
    return {
        "no": ladder.rung_no,
        "released": list(ladder.released),
        "nearest": nearest_view(ladder.nearest),
        "other_class": ladder.other_class,
        "zone_scope": ladder.zone_scope,
    }


def _figure_pct(result: LineResult, over: Decimal | None, figure: Figure | None) -> str | None:
    """Процент цены КП к цифре цели — отношение нетто к нетто, от ставки показа не зависит; знак «+» ставит
    интерфейс. `None` — сравнивать нельзя или цена цели не положительна."""
    if result.state is not LineState.comparable or over is None or figure is None or figure.value <= 0:
        return None
    with localcontext(_CONTEXT):
        return pct_str(over / figure.value * 100)


def _line_view(
    row: KpLineRow,
    result: LineResult,
    rate: Decimal | None,
    history: HistoryIndex,
    families: Mapping[int, FamilyLadderInfo],
    steps: Mapping[int, tuple[ChapterStep, ...]],
    unit_labels: Mapping[int, str],
    catalog_families: Mapping[int, FamilyLadderInfo] | None = None,
) -> dict:
    """Строка КП: у работы — на лестнице аналогов, у системы — на ступени, которую выбрало ядро.

    Имена ядра 4а (`ours`, `to_ours`, `bargain`) на границе ответа названы по смыслу:
    `lowest`, `to_lowest`, `over_lowest`.
    """
    line = row.line
    ladder = result.ladder
    group = None
    if result.group_index is not None:
        group = {
            "lines": result.group_lines,
            "share": result.share,
            "kp_per_sqm": money_pair(result.group_per_sqm, rate, unit=True),
        }
    over_freshest = (
        max(Decimal(0), result.to_freshest)
        if result.state is LineState.comparable and result.to_freshest is not None
        else None
    )
    waiting_admin = _waiting_admin(line, result)
    params_basis, params = _params_view(row, result, families, catalog_families)
    # процент к самой низкой — отношение нетто к нетто, от ставки показа не зависит; знак «+» ставит интерфейс
    to_lowest_pct = None
    if (
        result.state is LineState.comparable
        and result.to_ours_unit is not None
        and result.ours is not None
        and result.ours > 0
    ):
        with localcontext(_CONTEXT):
            to_lowest_pct = pct_str(result.to_ours_unit / result.ours * 100)
    return {
        "position_item_id": line.position_item_id,
        "context_id": row.context_id,
        "family_id": None if line.key is None else line.key.family_id,
        "unit_id": row.unit_id,
        "article_id": row.article_root_id,
        "category_id": row.category_id,
        "chapter_path": path_view(steps.get(row.chapter_item_id, ())),
        "title": row.title,
        "unit": row.unit,
        "quantity": row.quantity,
        "section_ref": row.section_ref,
        "family": row.family_title,
        "breakdown_family": (
            None
            if row.breakdown_family_id is None
            else {"id": row.breakdown_family_id, "title": row.breakdown_family_title}
        ),
        "variant_id": None if line.key is None else line.key.variant_id,
        "variant_label": row.variant_label,
        "params_basis": params_basis,
        "params": params,
        "state": result.state.value,
        "waiting_admin": waiting_admin,
        "suggestion_queue": row.suggestion_queue if _is_waiting_admin(line) else None,
        "kind": "system" if line.is_system else "work",
        "kp": {
            "unit_price": money_pair(result.kp_unit_net, rate, unit=True),
            "total": money_pair(result.kp_total_net, rate, unit=False),
        },
        "work_rung": _work_rung_view(ladder),
        "rung": (
            None
            if result.rung is None
            else {
                "level": result.rung.level,
                "scope": result.rung.scope,
                "auto": result.auto,
                "threshold_met": result.threshold_met,
            }
        ),
        "rungs": [
            {
                "level": count.rung.level,
                "scope": count.rung.scope,
                "contracts": count.contracts,
                "selectable": count.rung in result.selectable,
            }
            for count in result.rungs
        ],
        "zone": line.zone if not line.is_system else None,
        "section_chain_id": None if line.is_system else line.section_chain_id,
        "lowest": _lowest_view(result, rate),
        "freshest": _freshest_view(result.freshest, history, rate),
        "contractor": _freshest_view(None if ladder is None else ladder.contractor, history, rate),
        "range": _range_view(result.range, rate),
        "position": result.position,
        "to_lowest": money_pair(result.to_ours, rate, unit=False),
        "to_freshest": money_pair(result.to_freshest, rate, unit=False),
        "to_lowest_unit": money_pair(result.to_ours_unit, rate, unit=True),
        "to_lowest_pct": to_lowest_pct,
        "to_freshest_unit": money_pair(result.to_freshest_unit, rate, unit=True),
        "to_contractor": money_pair(result.to_contractor, rate, unit=False),
        "to_contractor_unit": money_pair(result.to_contractor_unit, rate, unit=True),
        "over_lowest": money_pair(result.bargain, rate, unit=False),
        "over_freshest": money_pair(over_freshest, rate, unit=False),
        "below": money_pair(result.below, rate, unit=False),
        "analogs_count": len(ladder.analogs) if ladder is not None else 0,
        "contracts_count": _contracts_count(ladder),
        "no_history_reason": ladder.no_history_reason if ladder is not None else None,
        "composite_parameter": _composite_parameter(line, families),
        "group": group,
        "unit_mismatch": _mismatch_view(result),
        "lump": (
            None
            if line.lump is None
            else lump_view(line.lump, rate=rate, family=row.family_title, unit_label=unit_labels[line.lump.unit_id])
        ),
    }


def _author(user_id: int, email: str) -> dict:
    return {"id": user_id, "email": email}


def _inflation_label(plan: InflationPlan | None) -> InflationLabel | None:
    """Ряд и целевой месяц `ММ.ГГГГ` для комментария; без ряда — `None`."""
    if plan is None:
        return None
    year, month = plan.target_month.split("-")
    return InflationLabel(plan.series_name, f"{month}.{year}")


def _comment_inputs(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    unit_text: str,
    *,
    agreed_net: Decimal | None,
    references: _ReferenceTargets | None = None,
) -> CommentInputs:
    """Вход комментария строки; собирает та же функция, что у файла. `references` — справочные цели
    сметы: без них справочная цель строки считается недоступной."""
    saved = _saved_target(scene.decisions[participant.estimate_id], row.line.position_item_id)
    return line_comment_inputs(
        kp_source_line(row, unit_text),
        result,
        history=scene.index,
        tender_class_id=scene.head.calc_class_id,
        tender_contractor_id=participant.contractor_id,
        tender_area=scene.head.area,
        kp_vat_base=participant.base,
        inflation=_inflation_label(scene.plan),
        agreed_net=agreed_net,
        saved_target=saved,
        reference=None if references is None else references.sources.get(row.line.position_item_id),
        target_lump=_target_lump(scene, references, saved),
        target_excluded=_target_excluded(scene, references, saved, row.line),
    )


def _saved_target(decisions: EstimateDecisions, pid: int) -> SavedTarget | None:
    record = decisions.targets.get(pid)
    return None if record is None else (record[0], record[1])


def _target_lump(scene: _Scene, references: _ReferenceTargets | None, saved: SavedTarget | None) -> bool:
    """Сохранённая цель `analog`/`reference` указывает на строку договора-комплект (спека строк-сумм §5 п. 2,
    решение плана 7): единственное место, где этот признак считается. Для `analog` — по истории сцены
    (`WorkHistory.is_lump`), для `reference` — по `ReferenceLine.lump` справочных строк сцены чтения. Экран,
    комментарий и файл подрядчику берут его отсюда; ядро (`services/`) признака не вычисляет."""
    if saved is None:
        return False
    kind, analog_id = saved
    if analog_id is None:
        return False
    if kind == "analog":
        return scene.work_history.is_lump(analog_id)
    if kind == "reference" and references is not None:
        line = references.lines.get(analog_id)
        return line is not None and line.lump is not None and line.lump.is_lump
    return False


def _target_excluded(
    scene: _Scene, references: _ReferenceTargets | None, saved: SavedTarget | None, line: KpLine
) -> bool:
    """Сохранённая цель `analog`/`reference` указывает на исключённую строку договора (спека «Не аналог» §6 п. 2):
    на строку с «ошибкой в цене» или на строку из `excluded` строки КП (тендерная отметка её ключа формы).
    Единственное место, где этот признак считается; экран, комментарий и файл подрядчику берут его отсюда, ядро
    (`services/`) его не вычисляет. «Ошибка в цене»: для `analog` — по истории сцены, для `reference` — по отметкам
    справочных строк сцены чтения (`ReferenceLine.marks`)."""
    if saved is None:
        return False
    kind, analog_id = saved
    if analog_id is None or kind not in ("analog", "reference"):
        return False
    if analog_id in scene.not_analog.get(line.form_key, {}):
        return True
    if kind == "analog":
        return scene.work_history.is_price_error(analog_id)
    ref = None if references is None else references.lines.get(analog_id)
    return ref is not None and bool(ref.marks)


def _template_text(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    unit_text: str,
    references: _ReferenceTargets | None = None,
) -> str | None:
    """Шаблонный комментарий строки; вход собирает та же функция, что у файла. У КП с
    неизвестной базой НДС шаблона нет: нетто цены КП посчитать не из чего."""
    if participant.base is None:
        return None
    pid = row.line.position_item_id
    agreed = scene.decisions[participant.estimate_id].agreements.get(pid)
    return template_text(
        _comment_inputs(
            scene,
            participant,
            row,
            result,
            unit_text,
            agreed_net=agreed[0] if agreed is not None else None,
            references=references,
        )
    )


def _file_ours(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    unit_text: str,
    references: _ReferenceTargets | None = None,
) -> dict | None:
    """Автоматическая цель строки за единицу строки КП: то, что файл поставил бы в «Нашу расценку
    за ед.» без договорённости. У системы `line.ours` — ставка за м² объекта, а не цена за единицу
    подрядчика, поэтому панель получает это поле отдельно (спека 4б §2.2). У КП с неизвестной базой
    НДС вход комментария не собрать, как и шаблон: целей нет."""
    if participant.base is None:
        return None
    inputs = _comment_inputs(scene, participant, row, result, unit_text, agreed_net=None, references=references)
    return money_pair(target_net(inputs), participant.base, unit=True)


def _to_target_view(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    line: Mapping,
    unit_text: str,
    references: _ReferenceTargets,
    rate: Decimal | None,
    *,
    in_preview: bool,
) -> dict | None:
    """Вывод панели к действующей цели: процент, разница за единицу и на весь объём. `result` и `line` — расчёт
    и строка показанного ответа (у просмотра ступени — по ней).

    У работы и системы разные величины: у системы — ₽/м² здания к самой низкой ставке, и ни цена за единицу, ни
    количество для этого не нужны; у работы — цена КП за единицу против той цели, что идёт в файл без
    договорённости."""
    if in_preview or participant.base is None:
        return None
    if row.line.is_system:
        if result.state is not LineState.comparable or line["to_lowest_pct"] is None:
            return None
        return {
            "kind": "lowest",
            "pct": line["to_lowest_pct"],
            "unit": line["to_lowest_unit"],
            "total": line["to_lowest"],
        }
    inputs = _comment_inputs(scene, participant, row, result, unit_text, agreed_net=None, references=references)
    target = target_net(inputs)
    if not is_price(target) or not is_price(inputs.kp_unit_net):
        return None
    weight = row.line.weight
    with localcontext(_CONTEXT):
        over = inputs.kp_unit_net - target
        pct = over / target * 100
        total = over * weight if is_weight(weight) else None
    choice = line["choice"]
    return {
        "kind": choice["kind"] if choice is not None and choice["active"] else "lowest",
        "pct": pct_str(pct),
        "unit": money_pair(over, rate, unit=True),
        "total": money_pair(total, rate, unit=False),
    }


@dataclass(frozen=True)
class _ReferenceTargets:
    """Справочные цели сметы участника, собранные для чтения (спека справочных аналогов §2.14, §2.16).

    `lines` — строки договоров целей, которые справочные на сцене чтения (по ним цель действует); `rows` и
    `hints` — по строке КП: строка договора в форме `rows` и подсказки карточки цели. Пусто, когда у сметы
    справочных целей нет, — и тогда ни одного запроса сверх разбора.
    """

    lines: Mapping[int, ReferenceLine] = field(default_factory=dict)
    rows: Mapping[int, dict] = field(default_factory=dict)
    hints: Mapping[int, dict] = field(default_factory=dict)
    #: По строке КП — источник цели для текстов и файла (договор, путь разделов, цена, снимок).
    sources: Mapping[int, ReferenceSource] = field(default_factory=dict)


def reference_mark_of(
    db: Session, scene: _Scene, participant: _Participant, row: KpLineRow, result: LineResult, analog_id: int
) -> Decimal | None:
    """Пометка выброса пары «строка КП — строка договора» по текущему расчёту (спека §2.10): отношение
    к медиане набора, если строка выброс; иначе `None`. Наборы те же, что у панели и поиска."""
    blocks = _reference_blocks(db, scene, participant, row, result)
    return reference_marks(result.ladder, blocks.zones, blocks.links).get(analog_id)


def _reference_hints(
    snapshot: ReferenceSnapshot,
    row: KpLineRow,
    result: LineResult,
    line: ReferenceLine,
    states: Sequence[LinkState],
    values: Mapping,
) -> dict:
    """Подсказки карточки цели (спека §2.14); на цифры не влияют. `link_now` — связь действует и сегодня
    даёт другое `N′`; `link_gone` — связь удалена или не действует."""
    link_now = None
    link_gone = False
    if snapshot.method == "link":
        state = None if snapshot.link_id is None else next((s for s in states if s.link.id == snapshot.link_id), None)
        if snapshot.link_id is None or state is None or not state.active:
            link_gone = True
        else:
            kp_family = None if row.line.key is None else row.line.key.family_id
            conversion, _reason, _needed = conversion_for(
                contract_unit_id=line.unit_id,
                kp_unit_id=row.unit_id,
                contract_family_id=line.family_id,
                kp_family_id=kp_family,
                links=states,
                units=link_units(states),
                values=values,
                position_item_id=line.position_item_id,
            )
            if conversion is not None and conversion.link_id == snapshot.link_id and conversion.factor != snapshot.factor:
                link_now = {
                    "factor": format(conversion.factor, "f"),
                    "factor_shown": factor_shown(conversion.factor),
                    "basis": conversion.basis,
                }
    ladder = result.ladder
    own_analogs = snapshot.without_analogs and ladder is not None and ladder.rung_no is not None
    return {"link_now": link_now, "link_gone": link_gone, "own_analogs": own_analogs}


def _reference_targets(
    db: Session,
    scene: _Scene,
    participant: _Participant,
    evaluation: OfferEvaluation,
    *,
    only: Collection[int] | None = None,
    own: tuple[int, _ReferenceBlocks] | None = None,
    single_rate: Decimal | None = None,
) -> _ReferenceTargets:
    """Справочные цели сметы участника: строки договоров на сцене чтения, их форма `rows` и подсказки.
    Связи и значения параметров грузятся по одному запросу на весь ответ, а не на цель (спека §2.20):
    пометки считаются чистыми функциями. `only` — только цели этих строк КП (панель); `own` — строка КП и
    её уже посчитанные блоки, которые второй раз не строятся."""
    decisions = scene.decisions[participant.estimate_id]
    if not decisions.references:
        return _ReferenceTargets()
    kp_rows = {r.line.position_item_id: r for r in scene.kp_lines[participant.estimate_id]}
    analog_of = {
        pid: decisions.targets[pid][1] for pid in decisions.references if only is None or pid in only
    }
    if not analog_of:
        return _ReferenceTargets()
    factors = scene.plan.factor_by_estimate if scene.plan is not None else None
    lines = load_reference_lines(db, scene.contracts, set(analog_of.values()), factors=factors)
    live = {
        pid: analog
        for pid, analog in analog_of.items()
        if analog in lines and pid in kp_rows and not kp_rows[pid].line.is_system
    }
    if not live:
        return _ReferenceTargets(lines=lines)

    def kp_family_of(pid: int) -> int | None:
        key = kp_rows[pid].line.key
        return None if key is None else key.family_id

    by_link = {pid: analog for pid, analog in live.items() if decisions.references[pid].method == "link"}
    family_ids = {
        family
        for pid, analog in by_link.items()
        for family in (kp_family_of(pid), lines[analog].family_id)
        if family is not None
    }
    needs_blocks = [pid for pid in live if _blocks_open(evaluation.lines[pid]) and (own is None or pid != own[0])]
    family_ids |= {kp_family_of(pid) for pid in needs_blocks} - {None}
    states = tuple(links_of_families(db, family_ids))
    pairs = set()
    for pid, analog in by_link.items():
        param_id = link_param_id(states, lines[analog].family_id, kp_family_of(pid))
        if param_id is not None:
            pairs.add((analog, param_id))
    for pid in needs_blocks:
        result = evaluation.lines[pid]
        kp = _kp_work(scene, kp_rows[pid], result.kp_unit_net)
        mine = [s for s in states if kp.family_id in (s.link.family_lo_id, s.link.family_hi_id)]
        if any(s.active for s in mine):
            pairs |= link_value_pairs(kp, scene.work_history, mine)
    values = load_link_values(db, pairs)
    details = load_analog_details(db, list(live.values()))
    steps = chapter_steps(db, {details[analog][4] for analog in live.values()} - {None})

    rows: dict[int, dict] = {}
    hints: dict[int, dict] = {}
    sources: dict[int, ReferenceSource] = {}
    for pid, analog in live.items():
        snapshot = decisions.references[pid]
        line = lines[analog]
        sources[pid] = ReferenceSource(
            contract=scene.index.contract(line.contract_id),
            chapter_path=tuple(step.title for step in steps.get(details[analog][4], ())),
            unit_text=details[analog][1] or line.unit_symbol or "",
            nominal=line.nominal,
            net=line.net,
            snapshot=snapshot,
        )
        row = kp_rows[pid]
        result = evaluation.lines[pid]
        conversion = (
            None
            if snapshot.method is None
            else Conversion(snapshot.method, snapshot.factor, snapshot.basis, snapshot.link_id)
        )
        if own is not None and pid == own[0]:
            blocks = own[1]
        else:
            blocks = _reference_blocks_from(scene, participant, row, result, states, values)
        mark = reference_marks(result.ladder, blocks.zones, blocks.links).get(analog)
        param_id = link_param_id(states, line.family_id, kp_family_of(pid)) if snapshot.method == "link" else None
        text = None if param_id is None else values.get((analog, param_id))
        ref = RefRow(
            position_item_id=analog,
            contract_id=line.contract_id,
            zone=line.zone,
            unit_id=line.unit_id,
            nominal=line.nominal,
            net=line.net,
            conversion=conversion,
            no_conversion_reason=None,
            kp_unit_net=reference_value(line, snapshot),
            outlier_ratio=mark,
            param_value=None if text is None else text.text,
            family_id=line.family_id,
        )
        rows[pid] = reference_row_view(
            ref,
            [analog],
            contract=scene.index.contract(line.contract_id),
            participant=participant,
            kp_unit_net=result.kp_unit_net,
            kp_unit_id=row.unit_id,
            details=details,
            steps=steps,
            lump=reference_lump_view(line, show_rate(participant, single_rate), scene.unit_labels),
            single_rate=single_rate,
        )
        hints[pid] = _reference_hints(snapshot, row, result, line, states, values)
    return _ReferenceTargets(lines=lines, rows=rows, hints=hints, sources=sources)


_NO_HINTS = {"link_now": None, "link_gone": False, "own_analogs": False}


def _snapshot_conversion_view(snapshot: ReferenceSnapshot) -> dict | None:
    """Пересчёт справочной цели из снимка в форме `conversion` строки (спека §2.16)."""
    if snapshot.method is None:
        return None
    assert snapshot.factor is not None
    view = {
        "method": snapshot.method,
        "factor": format(snapshot.factor, "f"),
        "factor_shown": factor_shown(snapshot.factor),
        "basis": snapshot.basis,
    }
    if snapshot.method == "link":
        view["link_id"] = snapshot.link_id
    return view


def _decision_fields(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    template: str | None,
    references: _ReferenceTargets | None = None,
    single_rate: Decimal | None = None,
) -> dict:
    """Поля решений строки: `agreed` (в ставке показа), `export_agreed` (пара в ставке КП, для блока
    выгрузки), `comment_kind`, `manual_rung`, `target_kind`, `choice`
    (спека 4б §2.11, спека лестницы аналогов §2.14, §2.17; справочная цель — спека справочных аналогов
    §2.14–§2.16). Текст комментария сюда не входит — его отдаёт только панель. `references` — справочные
    цели сметы; без них справочная цель считается недоступной."""
    references = references if references is not None else _ReferenceTargets()
    decisions = scene.decisions[participant.estimate_id]
    pid = row.line.position_item_id

    agreed = None
    export_agreed = None
    record = decisions.agreements.get(pid)
    if record is not None:
        net, at, user_id, email = record
        agreed = {
            **money_pair(net, show_rate(participant, single_rate), unit=True),
            "set_by": _author(user_id, email),
            "set_at": iso(at),
        }
        export_agreed = money_pair(net, participant.base, unit=True)

    comment_kind = None
    if pid in decisions.comments:
        comment_kind = "custom"
    elif template is not None:
        comment_kind = "template"

    manual_rung = None
    manual = result.manual
    if manual is not None:
        at, user_id, email = decisions.rung_meta[(manual.target, row.line.key.family_id)]
        manual_rung = {
            "level": manual.rung.level,
            "scope": manual.rung.scope,
            "active": manual.active,
            "reset_reason": manual.reset_reason,
            "target": manual.target,
            "set_by": _author(user_id, email),
            "set_at": iso(at),
        }
    saved = _saved_target(decisions, pid)
    choice = resolve_target(
        saved,
        result,
        is_system=row.line.is_system,
        reference_available=saved is not None and saved[1] in references.lines,
        target_lump=_target_lump(scene, references, saved),
        target_excluded=_target_excluded(scene, references, saved, row.line),
    )
    choice_view = None
    if choice is not None:
        _, _, at, user_id, email = decisions.targets[pid]
        choice_view = {
            "kind": choice.kind,
            "analog_id": choice.analog_id,
            "active": choice.active,
            "reset_reason": choice.reset_reason,
            "set_by": _author(user_id, email),
            "set_at": iso(at),
        }
        if choice.kind == "reference":
            snapshot = decisions.references[pid]
            choice_view.update(
                origin=snapshot.origin,
                conversion=_snapshot_conversion_view(snapshot),
                hints=references.hints.get(pid, _NO_HINTS),
                reference=references.rows.get(pid),
            )
    if agreed is not None:
        target_kind = "agreed"
    elif choice is not None and choice.active and choice.kind == "reference":
        target_kind = "reference"
    elif result.state is not LineState.comparable:
        target_kind = None
    else:
        target_kind = choice.kind if choice is not None and choice.active else "lowest"
    return {
        "agreed": agreed,
        "export_agreed": export_agreed,
        "comment_kind": comment_kind,
        "manual_rung": manual_rung,
        "target_kind": target_kind,
        "choice": choice_view,
    }


def _line_with_decisions(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    steps: Mapping[int, tuple[ChapterStep, ...]],
    references: _ReferenceTargets | None = None,
    single_rate: Decimal | None = None,
) -> dict:
    # Строке разбора нужен только вид комментария, а не его текст, поэтому
    # единицу КП не читаем: вид от неё не зависит.
    template = _template_text(scene, participant, row, result, "", references)
    return {
        **_line_view(
            row, result, show_rate(participant, single_rate), scene.index, scene.families, steps, scene.unit_labels
        ),
        **_decision_fields(scene, participant, row, result, template, references, single_rate),
        **_section_field(scene, participant.estimate_id, row.line.position_item_id),
        **_other_zones_field(other_zones(_zone_groups_of(scene, participant, row, result))),
    }


def build_offer_view(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int,
    *,
    inflation_series_id: int | None,
    single_rate: Decimal | None = None,
) -> dict:
    """Разбор участника: шапка этапа для одного участника, статьи его КП с суммами и
    все строки КП (спека 4а §2.12, §2.14). История показана в ставке участника, а при `single_rate` —
    в ней (спека экранов тендера §2.2), включая участника без базы НДС.

    Raises:
        DomainError 404: тендера, этапа или оффера этого этапа нет, у оффера нет
            сметы КП или нет ряда ИПЦ.
        DomainError 422: отказы приведения по ИПЦ, как у экрана этапа.
    """
    scene, participant, evaluation = _offer_context(
        db, tender_id, round_id, offer_id, inflation_series_id=inflation_series_id
    )
    head = scene.head
    rate = show_rate(participant, single_rate)
    rows = scene.kp_lines[participant.estimate_id]
    ranks = _stage_ranks([entry.participant for entry in scene.round_offers], scene.roots_by_estimate)
    view, kp_value = _participant_view(
        scene, participant, evaluation, single_rate, rank=ranks.get(participant.offer_id)
    )
    # охват — только в разборе, по всем разделам сцены: от денег разделы `rows` отсечены
    if view["totals"] is not None and _has_method(scene, "rows"):
        covered = covered_by_sections(evaluation, scene.sections.offers[participant.estimate_id].results)
        view["totals"]["covered_by_sections"] = {
            "lines": covered.lines,
            "amount": money_pair(covered.amount, rate, unit=False),
        }
    references = _reference_targets(db, scene, participant, evaluation, single_rate=single_rate)
    steps = chapter_steps(db, {row.chapter_item_id for row in rows if row.chapter_item_id is not None})
    _, tree = category_tree(db)
    by_volume = head.price_basis == "volume"
    extra = (
        scene.additional_works
        if by_volume
        else load_additional_works(db, [participant.estimate_id])
    )[participant.estimate_id]
    if by_volume:
        view["volume_parts"] = _volume_parts_of(scene, participant, evaluation, single_rate, tree)

    def flat_cell(root: int | None, *, is_total: bool) -> dict:
        fork = scene.total_fork if is_total else _fork(scene.history.by_root.get(root, {}), scene.class_contracts)
        return _cell_of(
            scene, participant, evaluation, kp_value, root, is_total=is_total, fork=fork, single_rate=single_rate
        )

    articles = []
    for root in _ordered_roots(_article_roots(scene, [participant.estimate_id]), scene.root_meta):
        article_lines = None
        if participant.state == "ok":
            article_lines = _totals_view(
                lines_totals(
                    evaluation,
                    [row.line.position_item_id for row in rows if row.article_root_id == root],
                    _section_results(scene, participant.estimate_id),
                ),
                rate,
                sections=_has_method(scene, "model"),
            )
        median = (
            {}
            if scene.sections is None
            else _ours_class_median(
                scene.history.by_root.get(root, {}),
                scene.class_contracts,
                rate,
                # у несчитаемого участника ₽/м² статьи нет
                per_sqm(article_net(scene.roots_by_estimate.get(participant.estimate_id, {}).get(root)), head.area)
                if participant.state == "ok"
                else None,
                by_volume=by_volume,
            )
        )
        articles.append(
            {
                **_article_head(root, scene.root_meta),
                **flat_cell(root, is_total=False),
                "lines_totals": article_lines,
                **median,
            }
        )

    result = {
        "tender": _tender_view(head),
        "round": _round_view(head, scene.target_month),
        "progress": _progress({participant.estimate_id: rows}, evaluation.lines),
        "history": _offer_history_view(scene, rate, kp_value),
        "participants": [view],
        "round_offers": [
            _round_offer_view(entry, single_rate, ranks.get(entry.participant.offer_id)) for entry in scene.round_offers
        ],
        "articles": articles,
        "total": {
            **_TOTAL_HEAD,
            **flat_cell(None, is_total=True),
            **(
                {}
                if scene.sections is None
                else _ours_class_median(
                    scene.history.total, scene.class_contracts, rate, kp_value, by_volume=by_volume
                )
            ),
        },
        "categories": _categories_view(tree, rows, extra),
        "node_totals": _node_totals_view(tree, rows, evaluation, steps, participant.base, rate, extra),
        "lines": [
            _line_with_decisions(
                scene, participant, row, evaluation.lines[row.line.position_item_id], steps, references, single_rate
            )
            for row in rows
        ],
        "vat_options": _vat_options_view(db, head.round_id, single_rate),
        **_work_types_fields(scene),
        **_section_requests_field(scene),
    }
    if scene.sections is not None:

        def section_totals(line_ids: Sequence[int]) -> dict | None:
            if participant.state != "ok":
                return None
            return _totals_view(
                lines_totals(evaluation, line_ids, _section_results(scene, participant.estimate_id)),
                rate,
                sections=_has_method(scene, "model"),
            )

        def section_verdict(line_ids: Sequence[int]) -> dict | None:
            # дополнительные работы в строки второго уровня не входят
            return _volume_verdict_of(scene, participant, evaluation, single_rate, line_ids=line_ids)

        result["section_rows"] = section_rows_view(
            scene.sections,
            participant.estimate_id,
            base=participant.base,
            rate=rate,
            rows=rows,
            tree=tree,
            contracts=scene.index,
            lines_totals=section_totals,
            volume_of=section_verdict if by_volume else None,
        )
    if scene.plan is not None:
        result["inflation"] = _inflation_view(scene.plan)
    return result


def _categories_view(
    tree: Mapping[int, CategoryMeta], rows: Sequence[KpLineRow], extra: Sequence[tuple[int | None, Decimal]]
) -> list[dict]:
    """Статьи на путях строк и дополнительных работ, от корня до своей статьи, без лишних; по номеру."""
    own = [row.category_id for row in rows] + [category_id for category_id, _ in extra]
    on_paths = {node.id for category_id in own if category_id is not None for node in category_chain(tree, category_id)}
    return [
        {
            "id": node.id,
            "parent_id": node.parent_id,
            "code": node.code,
            "title": node.title,
            "sort_order": node.sort_order,
        }
        for node in sorted((tree[category_id] for category_id in on_paths), key=lambda n: n.id)
    ]


def _node_totals_view(
    tree: Mapping[int, CategoryMeta],
    rows: Sequence[KpLineRow],
    evaluation: OfferEvaluation,
    steps: Mapping[int, tuple[ChapterStep, ...]],
    base: Decimal | None,
    shown_rate: Decimal | None,
    extra: Sequence[tuple[int | None, Decimal]],
) -> dict:
    """Итоги узлов дерева по всем строкам КП и дополнительным работам: статьи (ключ `None` —
    «Нераспределённое», как у корневых `articles`) и разделы сметы (допработы в них не входят). `base` — база
    НДС КП (пересчёт брутто в нетто), `shown_rate` — ставка показа (`show_rate`)."""
    lines = [
        NodeLine(
            total=row.line.total,
            no_price=evaluation.lines[row.line.position_item_id].state is LineState.no_price,
            categories=(
                (None,)
                if row.category_id is None
                else tuple(node.id for node in category_chain(tree, row.category_id))
            ),
            chapters=tuple(step.chapter_item_id for step in steps.get(row.chapter_item_id, ())),
        )
        for row in rows
    ]
    amounts = [
        NodeAmount(
            total=amount,
            categories=(
                (None,)
                if category_id is None
                else tuple(node.id for node in category_chain(tree, category_id))
            ),
        )
        for category_id, amount in extra
    ]
    return node_totals(lines, base=base, shown_rate=shown_rate, amounts=amounts)


def _rung_choice(level: str | None, scope: str | None, position_item_id: int, auto: LineResult) -> RungChoice | None:
    """Выбор ступени из запроса; без `level` и `scope` — `None` (авто). Ядро молча
    игнорирует выбор у строк, не дошедших до ступеней, поэтому запрос проверяется
    здесь: неполная пара, неизвестное значение и ступень вне доступных строке (её
    `rungs` в авто-расчёте) — один отказ `unknown_rung`."""
    if level is None and scope is None:
        return None
    rung = next((r for r in RUNG_ORDER if r.level == level and r.scope == scope), None)
    if rung not in {count.rung for count in auto.rungs}:
        raise DomainError(
            422,
            "Такой ступени у строки нет: нужны обе величины — уровень (v, p, f) и охват (cls, all) — "
            "и ступень из доступных этой строке.",
            code=CODE_UNKNOWN_RUNG,
        )
    return RungChoice(position_item_id, rung)


def _zone_groups_of(
    scene: _Scene, participant: _Participant, row: KpLineRow, result: LineResult
) -> tuple[ZoneGroup, ...]:
    """Блок А строки на `WorkHistory` сцены, без запросов (спека справочных аналогов §2.20); у строки не
    в состоянии `no_history` с причиной `no_zone_match` (или `excluded` над ней) — пусто."""
    ladder = result.ladder
    if ladder is None or not opens_zone_block(ladder) or result.kp_unit_net is None:
        return ()
    return zone_groups(
        _kp_work(scene, row, result.kp_unit_net),
        scene.work_history,
        tender_class_id=scene.head.calc_class_id,
        tender_contractor_id=participant.contractor_id,
        target_month=scene.target_month,
    )


def _other_zones_field(found: list[dict]) -> dict:
    """Поле `other_zones` — только у строки с группами блока А (спека §2.5)."""
    return {"other_zones": found} if found else {}


def line_with_scene(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int,
    position_item_id: int,
    *,
    inflation_series_id: int | None,
) -> tuple[_Scene, _Participant, KpLineRow, LineResult]:
    """Сцена участника, строка КП и её расчёт на автоматических ступенях: то, из чего проверяется
    решение по строке (спека справочных аналогов §2.13).

    Raises:
        DomainError 404: тендера, этапа, оффера или строки этого КП нет, у оффера нет сметы.
    """
    scene, participant, evaluation = _offer_context(
        db, tender_id, round_id, offer_id, inflation_series_id=inflation_series_id, require_line=position_item_id
    )
    (row,) = (r for r in scene.kp_lines[participant.estimate_id] if r.line.position_item_id == position_item_id)
    return scene, participant, row, evaluation.lines[position_item_id]


def line_for_rung_check(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int,
    position_item_id: int,
    *,
    inflation_series_id: int | None = None,
) -> tuple[int, KpLineRow, LineResult]:
    """Смета, строка и её расчёт для проверки решения: та же сцена, что у разбора. Ручная ступень
    системы ряд не передаёт — число договоров ступени от приведения не зависит; выбор цели работы
    передаёт ряд чтения: остаток аналогов от приведения зависит (спека лестницы аналогов §2.17).

    Raises:
        DomainError 404: тендера, этапа, оффера или строки этого КП нет, у оффера нет сметы.
    """
    _, participant, row, result = line_with_scene(
        db, tender_id, round_id, offer_id, position_item_id, inflation_series_id=inflation_series_id
    )
    return participant.estimate_id, row, result


def _vat_dropped_view(scene: _Scene, row: KpLineRow, result: LineResult) -> list[dict]:
    """Договоры, выпавшие из-за неизвестной базы НДС, на ступени строки. У работы их называет
    лестница аналогов. У системы без выбранной ступени (`no_history`) — первая ступень строки,
    где такие договоры есть: охват «класс» — только класс тендера."""
    line = row.line
    if result.ladder is not None:
        return [
            {"contract_id": c.contract_id, "object_title": c.object_title, "number": c.number, "year": c.year}
            for c in (scene.index.contract(contract_id) for contract_id in result.ladder.vat_dropped)
        ]
    if result.rung is not None:
        rungs: Sequence[Rung] = [result.rung]
    elif result.state is LineState.no_history:
        rungs = available_rungs(line.key)
    else:
        return []
    for rung in rungs:
        dropped = [
            scene.index.contract(contract_id)
            for contract_id in scene.index.vat_dropped(rung.level, line.key.at(rung.level), is_system=line.is_system)
        ]
        class_id = scene.head.calc_class_id if rung.scope == "cls" else None
        dropped = [c for c in dropped if class_id is None or c.rate_class_id == class_id]
        if dropped:
            return [
                {"contract_id": c.contract_id, "object_title": c.object_title, "number": c.number, "year": c.year}
                for c in dropped
            ]
    return []


def _analog_ids(result: LineResult) -> list[int]:
    """Строки договоров, которые панель покажет аналогами: у системы и у работы без ступени их нет."""
    ladder = result.ladder
    if ladder is None or ladder.rung_no is None:
        return []
    return [analog.position_item_id for analog in ladder.analogs]


def _cell_side(scale: Scale | None, *, analog: int | None, kp: int | None) -> Literal["up", "down"] | None:
    """Сторона числа аналога относительно числа КП в колонке шкалы (спека ближайшего значения §3 п. 4):
    `up`/`down`, когда у обоих есть числа и они различаются; иначе `None` (не шкала, нет числа, числа равны —
    в том числе «B30» и «В30»)."""
    if scale is None or analog is None or kp is None:
        return None
    analog_number, kp_number = scale.numbers.get(analog), scale.numbers.get(kp)
    if analog_number is None or kp_number is None or analog_number == kp_number:
        return None
    return "up" if analog_number > kp_number else "down"


def _released_view(
    db: Session, scene: _Scene, row: KpLineRow, result: LineResult
) -> tuple[list[dict], dict[int, list[dict]]]:
    """Колонки отпущенных параметров и значения аналогов по ним (спека параметров варианта §2.5): только
    при ступени работы 2 или 4. Значения берутся из строк истории сцены; тексты — одним запросом на ответ.
    Без колонок: `([], {})`."""
    ladder = result.ladder
    key = row.line.key
    if ladder is None or ladder.rung_no not in (2, 4) or key is None:
        return [], {}
    info = scene.families.get(key.family_id)
    released = _releasable_ids(info)
    if info is None or not released:
        return [], {}
    history = {line.position_item_id: line for line in scene.work_history.lines_of(key.family_id)}
    kp_values, kp_conflicted = row.line.main_values, row.line.conflicted
    texts = load_value_texts(
        db,
        {
            value_id
            for analog in ladder.analogs
            for parameter_id in released
            if (value_id := history[analog.position_item_id].main_values.get(parameter_id)) is not None
        },
    )
    values: dict[int, list[dict]] = {}
    for analog in ladder.analogs:
        line = history[analog.position_item_id]
        cells = []
        for parameter_id in released:
            value_id = line.main_values.get(parameter_id)
            conflict = parameter_id in line.conflicted
            cells.append(
                {
                    "value": None if value_id is None else texts[value_id],
                    "conflict": conflict,
                    "differs": conflict or parameter_id in kp_conflicted or value_id != kp_values.get(parameter_id),
                    "side": _cell_side(
                        info.scales.get(parameter_id),
                        analog=None if conflict else value_id,
                        kp=None if parameter_id in kp_conflicted else kp_values.get(parameter_id),
                    ),
                }
            )
        values[analog.position_item_id] = cells
    return [{"name": info.names[parameter_id]} for parameter_id in released], values


def _analogs_view(
    scene: _Scene,
    participant: _Participant,
    result: LineResult,
    details: Mapping[int, tuple[str, str | None, list[str], int | None, int | None]],
    released_values: Mapping[int, list[dict]],
    tree: Mapping[int, CategoryMeta],
    steps: Mapping[int, tuple[ChapterStep, ...]],
    suspicions: Mapping[int, dict],
    single_rate: Decimal | None = None,
) -> list[dict]:
    """Справка работы: все аналоги выбранной ступени (включая выбросы) в порядке спеки §2.11.
    У системы и у работы без ступени — пусто. «Где аналог» — статья раздела строки договора и
    полный путь по смете договора, не статья строки КП. `suspicions` — поля `suspicion` и
    `not_error` каждого аналога (спека подозрительных строк §4 п. 3)."""
    ladder = result.ladder
    if ladder is None or ladder.rung_no is None:
        return []
    rate = show_rate(participant, single_rate)
    lowest = ladder.lowest.analog_id if ladder.lowest is not None else None
    freshest = ladder.freshest.analog_id if ladder.freshest is not None else None
    view = []
    for analog in ladder.analogs:
        contract = scene.index.contract(analog.contract_id)
        title, unit, section_titles, category_id, chapter_item_id = details[analog.position_item_id]
        view.append(
            {
                "analog_id": analog.position_item_id,
                "contract_id": contract.contract_id,
                "object_title": contract.object_title,
                "number": contract.number,
                "year": contract.year,
                "period": _period_text(analog.period),
                "rate_class": {"id": contract.rate_class_id, "title": contract.rate_class_title},
                "contractor_id": contract.contractor_id,
                "contractor_title": contract.contractor_title,
                "section_titles": section_titles,
                "article": article_ref(tree, category_id),
                "chapter_path": path_view(steps.get(chapter_item_id, ())),
                "title": title,
                "unit": unit,
                "price": money_pair(analog.net, rate, unit=True),
                "nominal": money_pair(analog.nominal, rate, unit=True),
                "is_lowest": analog.position_item_id == lowest,
                "is_freshest": analog.position_item_id == freshest,
                "outlier_ratio": analog.outlier_ratio,
                "with_this_contractor": contract.contractor_id == participant.contractor_id,
                "place_match": analog.place_match,
                "zone": analog.zone,
                "selectable": analog.outlier_ratio is None,
                "released_values": released_values.get(analog.position_item_id, []),
                **suspicions[analog.position_item_id],
            }
        )
    return view


def _excluded_trace_of(
    scene: _Scene, participant: _Participant, row: KpLineRow, result: LineResult
) -> ExcludedTrace:
    """След исключённого строки (спека «Не аналог» §3 п. 5); у системы и у работы, не дошедшей до лестницы,
    следа нет."""
    if result.ladder is None or result.kp_unit_net is None:
        return ()
    return excluded_trace(
        _kp_work(scene, row, result.kp_unit_net), scene.work_history, tender_class_id=scene.head.calc_class_id
    )


def _excluded_view(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    trace: ExcludedTrace,
    details: Mapping[int, tuple[str, str | None, list[str], int | None, int | None]],
    tree: Mapping[int, CategoryMeta],
    steps: Mapping[int, tuple[ChapterStep, ...]],
    price_errors: Mapping[int, Mark],
    single_rate: Decimal | None = None,
) -> list[dict]:
    """Исключённые из аналогов строки договоров панели (спека «Не аналог» §7 п. 2): поля аналога, пара
    «ступень, область», где строка стояла бы, и отметки («ошибка в цене» первой). Цены в ставке показа
    участника, как у аналогов; порядок — порядок следа."""
    rate = show_rate(participant, single_rate)
    tender_marks = scene.not_analog.get(row.line.form_key, {})
    view = []
    for cand, (zone_scope, rung_no) in trace:
        pid = cand.line.position_item_id
        contract = cand.contract
        title, unit, section_titles, category_id, chapter_item_id = details[pid]
        marks = [mark for mark in (price_errors.get(pid), tender_marks.get(pid)) if mark is not None]
        view.append(
            {
                "analog_id": pid,
                "contract_id": contract.contract_id,
                "object_title": contract.object_title,
                "number": contract.number,
                "year": contract.year,
                "period": _period_text(contract.period),
                "rate_class": {"id": contract.rate_class_id, "title": contract.rate_class_title},
                "contractor_id": contract.contractor_id,
                "contractor_title": contract.contractor_title,
                "section_titles": section_titles,
                "article": article_ref(tree, category_id),
                "chapter_path": path_view(steps.get(chapter_item_id, ())),
                "title": title,
                "unit": unit,
                "price": money_pair(cand.net, rate, unit=True),
                "nominal": money_pair(cand.nominal, rate, unit=True),
                "with_this_contractor": contract.contractor_id == participant.contractor_id,
                "place_match": len(row.line.chain_titles & cand.line.chain_titles),
                "zone": cand.line.zone,
                "released_values": [],
                "step": {"rung": rung_no, "zone_scope": zone_scope},
                "marks": [mark_view(mark) for mark in marks],
            }
        )
    return view


def _parts_reference_view(
    db: Session,
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    single_rate: Decimal | None = None,
) -> list[dict]:
    """Справка «по частям» сборной строки (спека упрощения каталога §2.8): только панель. У системы
    и у работы, не дошедшей до лестницы, справки нет; на суммы и цель она не влияет."""
    if result.ladder is None:
        return []
    groups = parts_reference(
        _kp_work(scene, row, result.kp_unit_net),
        scene.work_history,
        tender_class_id=scene.head.calc_class_id,
        composites=load_composites(db, row.line),
        tender_contractor_id=participant.contractor_id,
        target_month=scene.target_month,
    )
    rate = show_rate(participant, single_rate)
    view = []
    for group in groups:
        parts = []
        for part in group["parts"]:
            lowest = None
            if part.lowest_analog_id is not None:
                contract = scene.index.contract(part.lowest_contract_id)
                lowest = {
                    "value": money_pair(part.min, rate, unit=True),
                    "analog_id": part.lowest_analog_id,
                    "object_title": contract.object_title,
                    "contract_number": contract.number,
                    "period": _period_text(contract.period),
                }
            parts.append(
                {
                    "value_id": part.value_id,
                    "value": part.value,
                    "analogs": part.analogs,
                    "contracts": part.contracts,
                    "min": money_pair(part.min, rate, unit=True),
                    "max": money_pair(part.max, rate, unit=True),
                    "lowest": lowest,
                    "other_class": part.other_class,
                    "zone_scope": part.zone_scope,
                }
            )
        view.append({**group, "parts": parts})
    return view


_Details = Mapping[int, tuple[str, str | None, list[str], int | None, int | None]]


@dataclass(frozen=True)
class _ReferenceBlocks:
    """Блоки А и Г панели и состояния связей строки (спека справочных аналогов §2.4, §2.9)."""

    zones: tuple[ZoneGroup, ...] = ()
    links: tuple[LinkGroup, ...] = ()
    states: tuple[LinkState, ...] = ()

    def ids(self) -> list[int]:
        return [row.position_item_id for group in (*self.zones, *self.links) for row in group.rows]


def _reference_blocks(
    db: Session, scene: _Scene, participant: _Participant, row: KpLineRow, result: LineResult
) -> _ReferenceBlocks:
    """Блоки А и Г строки: оба — только у работы в состоянии `no_history`. Новые запросы — связи семьи
    и значения параметров связей, по одному набору на ответ (спека §2.20); сами блоки считаются на
    `WorkHistory` сцены."""
    if not _blocks_open(result):
        return _ReferenceBlocks()
    kp = _kp_work(scene, row, result.kp_unit_net)
    states = tuple(links_of_families(db, [kp.family_id]))
    values = {}
    if any(state.active for state in states):
        values = load_link_values(db, link_value_pairs(kp, scene.work_history, states))
    return _reference_blocks_from(scene, participant, row, result, states, values)


def _blocks_open(result: LineResult) -> bool:
    """Блоки А и Г у строки есть, только когда она `no_history`, без своей ступени, с ценой за единицу."""
    ladder = result.ladder
    return not (
        ladder is None
        or ladder.rung_no is not None
        or result.state is not LineState.no_history
        or result.kp_unit_net is None
    )


def _reference_blocks_from(
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    result: LineResult,
    all_states: Sequence[LinkState],
    values: Mapping,
) -> _ReferenceBlocks:
    """Блоки А и Г без запросов: связи и значения параметров загружены вызывающим (среди `all_states` могут
    быть связи других семей — берутся только связи семьи строки КП)."""
    if not _blocks_open(result):
        return _ReferenceBlocks()
    kp = _kp_work(scene, row, result.kp_unit_net)
    states = tuple(s for s in all_states if kp.family_id in (s.link.family_lo_id, s.link.family_hi_id))
    zones = _zone_groups_of(scene, participant, row, result)
    if not any(state.active for state in states):
        return _ReferenceBlocks(zones=zones, states=states)
    links = link_groups(
        kp,
        row.unit_id,
        scene.work_history,
        states,
        link_units(states),
        values,
        tender_class_id=scene.head.calc_class_id,
        target_month=scene.target_month,
    )
    return _ReferenceBlocks(zones=zones, links=links, states=states)


def _conversion_view(row: RefRow) -> dict | None:
    """Пересчёт строки: `factor` — точная десятичная запись `N` (клиент вернёт её в `expected_factor`),
    `link_id` — связь, давшая `N` (спека §2.16)."""
    conversion = row.conversion
    if conversion is None:
        return None
    view = {
        "method": conversion.method,
        "factor": format(conversion.factor, "f"),
        "factor_shown": factor_shown(conversion.factor),
        "basis": conversion.basis,
    }
    if conversion.method == "link":
        view["link_id"] = conversion.link_id
    return view


def _reference_rows_view(
    scene: _Scene,
    participant: _Participant,
    result: LineResult,
    kp_unit_id: int | None,
    rows: Sequence[RefRow],
    details: _Details,
    steps: Mapping[int, tuple[ChapterStep, ...]],
    single_rate: Decimal | None = None,
) -> list[dict]:
    """Строки группы после свёртки (спека §2.11): `ids` — свёрнутые строки, `chapter_paths` — различающиеся
    пути их разделов; деньги — пары `{net, shown}` в ставке участника."""
    titles = {row.position_item_id: details[row.position_item_id][0] for row in rows}
    return [
        reference_row_view(
            row,
            ids,
            contract=scene.index.contract(row.contract_id),
            participant=participant,
            kp_unit_net=result.kp_unit_net,
            kp_unit_id=kp_unit_id,
            details=details,
            steps=steps,
            single_rate=single_rate,
        )
        for row, ids in fold_group_rows(rows, titles)
    ]


def reference_row_view(
    row: RefRow,
    ids: Sequence[int],
    *,
    contract: HistoryContract,
    participant: _Participant,
    kp_unit_net: Decimal | None,
    kp_unit_id: int | None,
    details: _Details,
    steps: Mapping[int, tuple[ChapterStep, ...]],
    lump: dict | None = None,
    marks: Sequence[Mark] = (),
    single_rate: Decimal | None = None,
) -> dict:
    """Строка справочного блока или выдачи поиска (спека справочных аналогов §2.16): `ids` — свёрнутые
    строки, `kp_unit_net` — нетто цены строки КП за единицу для отклонения, `kp_unit_id` — единица
    строки КП: по ней решается `needs_conversion` тем же предикатом, что у сервера. `lump` — готовый
    `LumpView` строки договора (`reference_lump_view`); у строк блоков панели его нет (комплектов там нет).
    `marks` — отметки строки договора, действующие для строки КП («ошибка в цене» первой; спека «Не аналог» §7
    п. 4); у строк блоков панели их нет — отмеченная строка кандидатом блока не бывает.

    Деньги строки — в ставке показа (`single_rate` либо база КП); `export_nominal` и `export_kp_unit_nominal`
    — те же номиналы в ставке КП для блока выгрузки (спека экранов тендера §2.4), без `single_rate` равны
    `nominal` и `kp_unit_nominal`."""
    rate = show_rate(participant, single_rate)
    kp_rate = participant.base
    title, unit, _titles, _category, _chapter = details[row.position_item_id]
    paths: list[list[dict]] = []
    seen: set[int | None] = set()
    for analog_id in ids:
        chapter_item_id = details[analog_id][4]
        if chapter_item_id not in seen:
            seen.add(chapter_item_id)
            paths.append(path_view(steps.get(chapter_item_id, ())))
    deviation = None
    if kp_unit_net is not None and row.kp_unit_net is not None:
        with localcontext(_CONTEXT):
            deviation = (kp_unit_net / row.kp_unit_net - 1) * 100
    return {
        "analog_id": row.position_item_id,
        "ids": list(ids),
        "title": title,
        "unit": unit,
        "zone": row.zone,
        "contract": {
            "id": contract.contract_id,
            "object_title": contract.object_title,
            "number": contract.number,
            "year": contract.year,
            "rate_class": {"id": contract.rate_class_id, "title": contract.rate_class_title},
            "contractor_id": contract.contractor_id,
            "contractor_title": contract.contractor_title,
        },
        "period": _period_text(contract.period),
        "chapter_paths": paths,
        "price": money_pair(row.net, rate, unit=True),
        "nominal": money_pair(row.nominal, rate, unit=True),
        "needs_conversion": not units_equal(row.unit_id, kp_unit_id),
        "conversion": _conversion_view(row),
        "export_nominal": money_pair(row.nominal, kp_rate, unit=True),
        "kp_unit_nominal": (
            None
            if row.conversion is None
            else money_pair(price_in_kp_unit(row.nominal, row.conversion.factor), rate, unit=True)
        ),
        "export_kp_unit_nominal": (
            None
            if row.conversion is None
            else money_pair(price_in_kp_unit(row.nominal, row.conversion.factor), kp_rate, unit=True)
        ),
        "no_conversion_reason": row.no_conversion_reason,
        "kp_unit_price": money_pair(row.kp_unit_net, rate, unit=True),
        "deviation_pct": deviation,
        "outlier_ratio": row.outlier_ratio,
        "with_this_contractor": contract.contractor_id == participant.contractor_id,
        "param_value": row.param_value,
        "family_id": row.family_id,
        "lump": lump,
        "marks": [mark_view(mark) for mark in marks],
    }


def reference_lump_view(line: ReferenceLine, rate: Decimal | None, unit_labels: Mapping[int, str]) -> dict | None:
    """`LumpView` справочной строки договора в ставке показа строки КП (спека строк-сумм §7 п. 3);
    `None` — правило к строке неприменимо или у семьи нет названия."""
    if line.lump is None or line.family_title is None:
        return None
    return lump_view(line.lump, rate=rate, family=line.family_title, unit_label=unit_labels[line.lump.unit_id])


def _reference_zones_view(
    scene: _Scene,
    participant: _Participant,
    result: LineResult,
    kp_unit_id: int | None,
    reference: _ReferenceBlocks,
    details: _Details,
    steps: Mapping[int, tuple[ChapterStep, ...]],
    single_rate: Decimal | None = None,
) -> list[dict]:
    return [
        {
            "zone": group.zone,
            "rung_no": group.rung_no,
            "released": list(group.released),
            "nearest": nearest_view(group.nearest),
            "other_class": group.other_class,
            "rows": _reference_rows_view(
                scene, participant, result, kp_unit_id, group.rows, details, steps, single_rate
            ),
        }
        for group in reference.zones
    ]


def _reference_links_view(
    scene: _Scene,
    participant: _Participant,
    result: LineResult,
    kp_unit_id: int | None,
    reference: _ReferenceBlocks,
    details: _Details,
    steps: Mapping[int, tuple[ChapterStep, ...]],
    single_rate: Decimal | None = None,
) -> list[dict]:
    states = {state.link.id: state for state in reference.states}
    view = []
    for group in reference.links:
        state = states[group.link_id]
        side = state.lo if state.link.family_lo_id == group.family_id else state.hi
        assert side is not None
        view.append(
            {
                "link_id": group.link_id,
                "family": {"id": group.family_id, "title": side.title, "unit": side.unit},
                "kind": group.kind,
                "other_class": group.other_class,
                "rows": _reference_rows_view(
                    scene, participant, result, kp_unit_id, group.rows, details, steps, single_rate
                ),
            }
        )
    return view


#: Код отказа правила подбора пользователя (спека А12 §2): панель не может ответить по присланному `ignore`.
CODE_RULE_NOT_APPLICABLE = "rule_not_applicable"
_RULE_UNAVAILABLE = "Для этой строки подбор по своему правилу недоступен."
_RULE_OLD_SCHEMA = "Строка на прежней версии схемы семьи: переключение доступно после пересчёта варианта."
_RULE_WITH_RUNG = "Правило подбора и ступень системы не задаются вместе."
#: Длиннее id параметра быть не может; границей не даём `int()` разбирать сколь угодно длинную строку.
_MAX_ID_DIGITS = 18


def _rule_refusal(text: str) -> DomainError:
    return DomainError(422, text, code=CODE_RULE_NOT_APPLICABLE)


def _rule_info(scene: _Scene, row: KpLineRow, result: LineResult) -> tuple[FamilyLadderInfo | None, str | None]:
    """Сведения семьи строки, если у неё есть правило подбора, иначе текст отказа (спека А12 §2 отказы 1-2).
    Нет правила у системы, комплекта, строки без варианта и строки, у которой лестница не строится (в работе,
    без базы НДС, без цены или веса, без зоны у семьи с флажком — это `result.ladder is None`), и у строки на
    прежней версии схемы: id параметров её варианта и действующей схемы расходятся."""
    line = row.line
    info = None if line.key is None else scene.families.get(line.key.family_id)
    if line.is_system or line.is_lump or result.ladder is None or info is None:
        return None, _RULE_UNAVAILABLE
    if line.schema_id != info.schema_id:
        return None, _RULE_OLD_SCHEMA
    return info, None


def _parse_ignore(raw: str, info: FamilyLadderInfo) -> frozenset[int]:
    """Набор id главных параметров из строки `ignore` (спека А12 §2): через запятую, без пробелов; пустая строка —
    пустой набор. Повторы схлопываются.

    Raises:
        DomainError 422: `rule_not_applicable`, если в строке не число или id не среди главных параметров семьи.
    """
    if raw == "":
        return frozenset()
    main = set(info.main_parameter_ids)
    found: set[int] = set()
    for token in raw.split(","):
        if not (token.isascii() and token.isdecimal() and len(token) <= _MAX_ID_DIGITS) or int(token) not in main:
            raise _rule_refusal(f"Параметр {token} не главный параметр семьи строки.")
        found.add(int(token))
    return frozenset(found)


def _rule_scene(
    scene: _Scene, participant: _Participant, family_id: int, info: FamilyLadderInfo, ignored: frozenset[int]
) -> _Scene:
    """Сцена просмотра одной строки (спека А12 §3 п. 1, п. 6): своя `WorkHistory` семьи с подменёнными сведениями
    (`releasable_ids` — правило пользователя, `values_only`) и решения сметы без цели, «согласовано», справочной
    цели и ступеней систем; комментарии остаются. Общая сцена — возможно из кэша этапа и тогда неизменяемая —
    не трогается: всё собирается заново."""
    history = scene.work_history
    families = {family_id: replace(info, releasable_ids=ignored, values_only=True)}
    work_history = WorkHistory(
        history.lines_of(family_id),
        families,
        history.contracts,
        factors=history.factors,
        zone_required=history.zone_required,
    )
    decisions = replace(
        scene.decisions[participant.estimate_id],
        agreements={},
        targets={},
        references={},
        rung_meta={},
        saved=SavedRungs(family={}),
    )
    return replace(
        scene,
        work_history=work_history,
        families=families,
        decisions={**scene.decisions, participant.estimate_id: decisions},
    )


def _rule_view(info: FamilyLadderInfo, ignored: frozenset[int] | None) -> dict:
    """Поле `rule` ответа панели (спека А12 §4.1, §4.2): правило каталога и, в просмотре, правило пользователя."""
    preview = None
    if ignored is not None:
        preview = {
            "ignored": [
                {
                    "parameter_id": parameter_id,
                    "name": info.names[parameter_id],
                    "by": "catalog" if parameter_id in info.releasable_ids else "user",
                }
                for parameter_id in info.main_parameter_ids
                if parameter_id in ignored
            ],
            "required_by_user": [
                {"parameter_id": parameter_id, "name": info.names[parameter_id]}
                for parameter_id in info.main_parameter_ids
                if parameter_id in info.releasable_ids and parameter_id not in ignored
            ],
        }
    return {"catalog_ignored": list(_releasable_ids(info)), "preview": preview}


@dataclass(frozen=True)
class WorkTypeRef:
    """Вид работ договоров: номер и название."""

    id: int
    title: str | None


@dataclass(frozen=True)
class Refusal:
    """Отказ приведения одного подключённого вида: код и текст, как у отказа всего ответа."""

    code: str
    message: str


@dataclass(frozen=True)
class OtherTypeLadder:
    """Строка КП на истории подключённого вида (спека «Цены работ» §2.1): та же лестница, тот же порядок
    ступеней, но по договорам одного вида и по его плану приведения. Общей медианы видов нет.

    `rung` — ступень работы в форме `work_rung` строки (у системы и у строки без ступени — `None`);
    `refused` — отказ плана вида: тогда цен нет."""

    work_type: WorkTypeRef | None
    rung: dict | None
    contracts: int
    analogs: int
    range: RateRange | None
    refused: Refusal | None


#: Отказы плана приведения, которые отказывают одному подключённому виду, а не всему ответу.
_TYPE_REFUSAL_CODES = frozenset({"amendment_date_missing", "missing_inflation_years"})


def _other_type_ladders(
    db: Session,
    scene: _Scene,
    participant: _Participant,
    row: KpLineRow,
    extra: Collection[WorkTypeKey],
    *,
    inflation_series_id: int | None,
) -> list[OtherTypeLadder]:
    """Лестница строки по каждому подключённому виду, у которого в истории есть договоры (свой вид и виды без
    договоров пропускаются). План приведения — свой на вид, тот же ряд и месяц этапа; отказ плана отказывает
    только этот вид. Строится на запрос панели, в кэш сцены не попадает."""
    by_type: dict[WorkTypeKey, list[HistoryContract]] = {}
    for contract in scene.other_contracts:
        by_type.setdefault(contract.work_type_id, []).append(contract)
    found: list[OtherTypeLadder] = []
    for key in sorted((key for key in extra if key in by_type), key=_type_order):
        contracts = by_type[key]
        ids = {contract.contract_id for contract in contracts}
        ref = None if key is None else WorkTypeRef(key, contracts[0].work_type_title)
        plan: InflationPlan | None = None
        if inflation_series_id is not None:
            try:
                plan = plan_history_inflation(
                    db,
                    [contract.estimate_id for contract in contracts],
                    series_id=inflation_series_id,
                    target_month=scene.target_month,
                )
            except DomainError as error:
                if error.code not in _TYPE_REFUSAL_CODES:
                    raise
                found.append(OtherTypeLadder(ref, None, 0, 0, None, Refusal(error.code, error.detail)))
                continue
        factors = plan.factor_by_estimate if plan is not None else None
        index = HistoryIndex(
            contracts,
            [line for line in scene.other_history_lines if line.contract_id in ids],
            factor_by_estimate=factors,
        )
        work_history = WorkHistory(
            [line for line in scene.other_work_lines if line.contract_id in ids],
            scene.families,
            index.contracts,
            factors=factors,
            zone_required=scene.work_history.zone_required,
        )
        typed = replace(scene, contracts=contracts, plan=plan, index=index, work_history=work_history)
        result = _evaluate(typed, participant, only=row.line).lines[row.line.position_item_id]
        ladder = result.ladder
        found.append(
            OtherTypeLadder(
                work_type=ref,
                rung=_work_rung_view(ladder),
                contracts=_contracts_count(ladder) if ladder is not None else len(result.contracts),
                analogs=len(ladder.analogs) if ladder is not None else 0,
                range=result.range,
                refused=None,
            )
        )
    return found


def _other_type_view(item: OtherTypeLadder, rate: Decimal | None) -> dict:
    return {
        "work_type": None if item.work_type is None else {"id": item.work_type.id, "title": item.work_type.title},
        "rung": item.rung,
        "contracts": item.contracts,
        "analogs": item.analogs,
        "range": _range_view(item.range, rate),
        "refused": None if item.refused is None else {"code": item.refused.code, "message": item.refused.message},
    }


def build_line_view(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int,
    position_item_id: int,
    *,
    level: str | None,
    scope: str | None,
    inflation_series_id: int | None,
    ignore: str | None = None,
    single_rate: Decimal | None = None,
    extra_work_types: Collection[WorkTypeKey] | None = None,
) -> dict:
    """Панель строки: строка на выбранной ступени (без `level`/`scope` — авто, и она
    равна строке разбора), строки её группы системы, договоры ступени и договоры
    ключа, выпавшие из-за базы НДС (спека 4а §2.5, §2.12).

    `ignore` — правило подбора пользователя (спека А12 §2): строка отвечает по нему, если оно отличается от
    правила каталога; решения строки, справочные блоки и группа в просмотре пусты, комментарий и файл
    подрядчику остаются как в обычном ответе. Ничего не пишется.

    `single_rate` — единая ставка показа (спека экранов тендера §2.2): деньги панели считаются в ней, кроме
    `file_ours`, `export_agreed` и справочных `export_*`, которые остаются в ставке КП. Ответ называет её в
    верхнем поле `single_rate`.

    `extra_work_types` — подключённые виды договоров (спека «Цены работ» §2.1): для каждого вида с договорами в
    истории в ответе `other_types` лежит та же лестница строки по договорам этого вида. Основной ответ от них
    не зависит; в просмотре правила подбора `other_types` пуст.

    Raises:
        DomainError 404: тендера, этапа, оффера или строки этого КП нет (глава — не
            строка), у оффера нет сметы КП или нет ряда ИПЦ.
        DomainError 422: `unknown_rung`, `rule_not_applicable` либо отказы приведения по ИПЦ, как у экрана этапа.
    """
    scene, participant, evaluation = _offer_context(
        db,
        tender_id,
        round_id,
        offer_id,
        inflation_series_id=inflation_series_id,
        require_line=position_item_id,
    )
    rows = scene.kp_lines[participant.estimate_id]
    (row,) = (r for r in rows if r.line.position_item_id == position_item_id)
    auto = evaluation.lines[position_item_id]
    info, refusal = _rule_info(scene, row, auto)
    ignored: frozenset[int] | None = None
    if ignore is not None:
        if info is None:
            assert refusal is not None
            raise _rule_refusal(refusal)
        parsed = _parse_ignore(ignore, info)
        if level is not None or scope is not None:
            raise _rule_refusal(_RULE_WITH_RUNG)
        # набор, равный правилу каталога, — не просмотр: ответ идёт обычным путём (спека А12 §2)
        ignored = None if parsed == frozenset(_releasable_ids(info)) else parsed

    # сцена и расчёт строки, по которым строится ответ: обычные либо просмотра
    view_scene = scene
    if ignored is not None:
        assert info is not None and row.line.key is not None
        view_scene = _rule_scene(scene, participant, row.line.key.family_id, info, ignored)
        result = _evaluate(view_scene, participant, only=row.line).lines[position_item_id]
    else:
        choice = _rung_choice(level, scope, position_item_id, auto)
        if choice is not None:
            evaluation = _evaluate(scene, participant, choice)
        result = evaluation.lines[position_item_id]
    # обычный расчёт строки: от него идут цель, комментарий и файл подрядчику, которых правило не меняет
    normal = evaluation.lines[position_item_id]
    in_preview = ignored is not None
    rate = show_rate(participant, single_rate)
    unit_texts = load_unit_texts(db, participant.estimate_id)

    group_rows: list[KpLineRow] = []
    if normal.group_index is not None:
        family_id = evaluation.groups[normal.group_index].family_id
        members = {pid for g in evaluation.groups if g.family_id == family_id for pid in g.lines}
        group_rows = [r for r in rows if r.line.position_item_id in members]
    reference = _reference_blocks(db, scene, participant, row, normal)
    shown_reference = _ReferenceBlocks() if in_preview else reference
    # след исключённого считается до загрузки деталей: его строки идут в тот же запрос (спека «Не аналог» §3 п. 5)
    trace = _excluded_trace_of(view_scene, participant, row, result)
    trace_ids = [cand.line.position_item_id for cand, _step in trace]
    # пути разделов строки КП, её группы, аналогов и исключённых — одним запросом на ответ
    analog_details = load_analog_details(db, [*_analog_ids(result), *shown_reference.ids(), *trace_ids])
    chapter_ids = {r.chapter_item_id for r in [row, *group_rows]} | {d[4] for d in analog_details.values()}
    steps = chapter_steps(db, chapter_ids - {None})
    _, tree = category_tree(db)
    references = _reference_targets(
        db,
        scene,
        participant,
        evaluation,
        only={position_item_id, *(r.line.position_item_id for r in group_rows)},
        own=(position_item_id, reference),
        single_rate=single_rate,
    )
    group_lines = [
        _line_with_decisions(
            scene, participant, r, evaluation.lines[r.line.position_item_id], steps, references, single_rate
        )
        for r in group_rows
    ]

    ratios = dict(result.mismatch.contracts) if result.mismatch is not None else {}
    contracts = []
    for rated in result.contracts:
        contract = scene.index.contract(rated.contract_id)
        contracts.append(
            {
                "contract_id": contract.contract_id,
                "object_title": contract.object_title,
                "number": contract.number,
                "year": contract.year,
                "rate_class": {"id": contract.rate_class_id, "title": contract.rate_class_title},
                "contractor_id": contract.contractor_id,
                "contractor_title": contract.contractor_title,
                "rate": money_pair(rated.net, rate, unit=True),
                "is_lower_bound": rated.net == result.range.min,
                "with_this_contractor": contract.contractor_id == participant.contractor_id,
                "ratio": ratios.get(rated.contract_id),
            }
        )

    vat_dropped = _vat_dropped_view(view_scene, row, result)
    analog_columns, released_values = _released_view(db, view_scene, row, result)
    ladder = result.ladder
    shown_analogs = [] if ladder is None or ladder.rung_no is None else ladder.analogs
    suspicions = analog_suspicions(db, {a.position_item_id: a.contract_id for a in shown_analogs})
    analogs = _analogs_view(
        view_scene, participant, result, analog_details, released_values, tree, steps, suspicions, single_rate
    )
    excluded = _excluded_view(
        view_scene,
        participant,
        row,
        trace,
        analog_details,
        tree,
        steps,
        load_price_error_marks(db, trace_ids),
        single_rate,
    )
    reference_zones = _reference_zones_view(
        scene, participant, result, row.unit_id, shown_reference, analog_details, steps, single_rate
    )
    reference_links = _reference_links_view(
        scene, participant, result, row.unit_id, shown_reference, analog_details, steps, single_rate
    )

    template = _template_text(scene, participant, row, normal, unit_texts[position_item_id], references)
    own_comment = scene.decisions[participant.estimate_id].comments.get(position_item_id)
    line = {
        **_line_view(row, result, rate, scene.index, view_scene.families, steps, scene.unit_labels, scene.families),
        **_decision_fields(
            view_scene, participant, row, result, template, None if in_preview else references, single_rate
        ),
        "file_ours": _file_ours(scene, participant, row, normal, unit_texts[position_item_id], references),
        "to_freshest_pct": _figure_pct(result, result.to_freshest_unit, result.freshest),
        "to_contractor_pct": _figure_pct(
            result, result.to_contractor_unit, None if result.ladder is None else result.ladder.contractor
        ),
        "article": article_ref(tree, row.category_id),
        **_section_field(scene, participant.estimate_id, position_item_id),
        **_other_zones_field(other_zones(shown_reference.zones)),
    }
    panel = {
        "line": line,
        "to_target": _to_target_view(
            scene,
            participant,
            row,
            result,
            line,
            unit_texts[position_item_id],
            references,
            rate,
            in_preview=in_preview,
        ),
        "group_lines": group_lines,
        "contracts": contracts,
        "analogs": analogs,
        "excluded": excluded,
        "analog_columns": analog_columns,
        "reference_zones": reference_zones,
        "reference_links": reference_links,
        "parts_reference": (
            [] if in_preview else _parts_reference_view(db, scene, participant, row, result, single_rate)
        ),
        "vat_dropped": vat_dropped,
        "zone_chain": (
            None
            if row.line.is_system or row.line.section_chain_id is None
            else zone_chain_info(db, row.line.section_chain_id)
        ),
        "comment": {
            "kind": line["comment_kind"],
            "text": own_comment[0] if own_comment is not None else template,
            "template_text": template,
        },
        "rule": None if info is None else _rule_view(info, ignored),
        "single_rate": None if single_rate is None else str(single_rate),
        **_work_types_fields(scene),
        "other_types": (
            []
            if in_preview or not extra_work_types
            else [
                _other_type_view(item, rate)
                for item in _other_type_ladders(
                    db, scene, participant, row, extra_work_types, inflation_series_id=inflation_series_id
                )
            ]
        ),
    }
    # приведение по ИПЦ — тот же блок, что у страницы; без ряда ключа нет (номинал)
    if scene.plan is not None:
        panel["inflation"] = _inflation_view(scene.plan)
    return panel


@dataclass(frozen=True)
class FileInputs:
    """Всё, из чего собираются строки и шапка файла подрядчику."""

    context: FileContext
    #: Главы и позиции сметы КП в порядке файла `(лот, id)`.
    source_lines: list[KpSourceLine]
    evaluation: OfferEvaluation
    #: position_item_id -> свой комментарий (пустой текст — тоже решение).
    comments: dict[int, str]
    #: position_item_id -> (нетто за единицу, дата `ДД.ММ.ГГГГ`).
    agreements: dict[int, tuple[Decimal, str]]
    #: position_item_id -> выбор цели работы `(вид, аналог | None)`.
    targets: dict[int, SavedTarget]
    #: position_item_id -> источник справочной цели строки (только там, где строка договора справочная).
    references: dict[int, ReferenceSource]


def _file_kp_total(scene: _Scene, participant: _Participant) -> Decimal | None:
    """Сумма КП в его базе НДС — то же число, что в списке участников этапа; из уже прочитанных корней сметы."""
    net = estimate_net_total(scene.roots_by_estimate.get(participant.estimate_id, {}))
    return None if net is None else money_pair(net, participant.base, unit=False)["shown"]


def build_file_inputs(
    db: Session,
    tender_id: int,
    round_id: int,
    offer_id: int,
    *,
    inflation_series_id: int | None,
    exported_on: date,
) -> FileInputs:
    """Сцена участника, превращённая во вход строк файла: та же сцена с сохранёнными решениями,
    что у разбора и панели (спека 4б §2.8). Файл всегда в базе НДС КП, переключателя НДС нет.

    Raises:
        DomainError 404: тендера, этапа или оффера этого этапа нет, у оффера нет сметы КП.
        DomainError 422: отказы приведения по ИПЦ, как у разбора; `unknown_vat_base` — у КП нет базы.
    """
    scene, participant, evaluation = _offer_context(
        db, tender_id, round_id, offer_id, inflation_series_id=inflation_series_id
    )
    if participant.base is None:
        raise DomainError(
            422,
            "У КП неизвестна база НДС: наши цены не в чем перевести в его базу, файла подрядчику нет.",
            code=CODE_UNKNOWN_VAT_BASE,
        )
    estimate_id = participant.estimate_id
    head = scene.head
    decisions = scene.decisions[estimate_id]
    unit_texts = load_unit_texts(db, estimate_id)
    lot_of, chapters = load_file_skeleton(db, estimate_id)
    lines = [kp_source_line(row, unit_texts[row.line.position_item_id]) for row in scene.kp_lines[estimate_id]]
    ordered = sorted(chapters + lines, key=lambda source: (lot_of[source.position_item_id], source.position_item_id))

    plan = scene.plan
    periods = (
        {}
        if plan is None
        else {contract.contract_id: plan.period_by_estimate[contract.estimate_id] for contract in scene.contracts}
    )
    references = _reference_targets(db, scene, participant, evaluation)
    lump_targets = frozenset(
        pid for pid in decisions.targets if _target_lump(scene, references, _saved_target(decisions, pid))
    )
    kp_line_of = {row.line.position_item_id: row.line for row in scene.kp_lines[estimate_id]}
    excluded_targets = frozenset(
        pid
        for pid in decisions.targets
        if pid in kp_line_of and _target_excluded(scene, references, _saved_target(decisions, pid), kp_line_of[pid])
    )
    context = FileContext(
        kp_vat_base=participant.base,
        history=scene.index,
        tender_class_id=head.calc_class_id,
        tender_area=head.area,
        tender_contractor_id=participant.contractor_id,
        inflation=_inflation_label(plan),
        inflation_plan=plan,
        contract_periods=periods,
        tender_title=head.tender_title,
        object_title=head.object_title,
        stage_number=head.stage_no,
        stage_date=head.held_on,
        target_month=scene.target_month,
        contractor_title=participant.contractor_title,
        exported_on=exported_on,
        kp_total=_file_kp_total(scene, participant),
        lump_targets=lump_targets,
        excluded_targets=excluded_targets,
    )
    return FileInputs(
        context=context,
        source_lines=ordered,
        evaluation=evaluation,
        comments={pid: record[0] for pid, record in decisions.comments.items()},
        agreements={pid: (record[0], iso_date_to_ru(iso(record[1]))) for pid, record in decisions.agreements.items()},
        targets={pid: (record[0], record[1]) for pid, record in decisions.targets.items()},
        references=dict(references.sources),
    )
