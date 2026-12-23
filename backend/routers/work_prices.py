"""Маршруты раздела «Цены работ» (спека `2026-12-20-work-prices-design.md` §3.2, §6).

Чтение — любому вошедшему (подключение в `main.py` с `_auth_dep`). Каждый маршрут берёт пул из
`work_prices_pool_cache` один раз и после этого в базу не ходит: числа, названия, поиск, не вошедшие
строки и план приведения читаются из объекта пула, поэтому `pool_version` ответа описывает весь его
набор данных. Единственное обращение к базе до пула — пользователь запроса (`get_current_user`,
для `family.can_edit`), он не данные раздела.

Договорённости ответа (для фронта):
- деньги и отношения — `Decimal`, уезжают строками (`decimal_json`);
- вид договора в ответах — номер вида или строка `"none"` («вид не указан»), как в параметре
  `work_types`; период — `YYYY-MM` или `null`;
- у каждого маршрута один конверт: `pool_version`, `caption` (`vat`, `inflation`), `inflation`
  (план приведения или `null`), `target_month`, `single_rate`, `rate_options`.
"""

from __future__ import annotations

import dataclasses
from collections.abc import Iterable
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query

from auth import get_current_user
from crud.common import DomainError
from crud.comparison import _inflation_sentence, _mode_caption, parse_target_month_param
from crud.our_price import _inflation_view
from crud.reference_search import parse_query
from database import get_pool_session_factory
from models import User, UserRole
from money.inflation import YearMonth
from responses import decimal_json
from routers.domain_errors import raise_domain_error
from services import work_prices as wp
from services.price_votes import ContractPrice
from services.work_prices_cache import work_prices_pool_cache
from services.work_types_filter import WorkTypeKey, parse_work_types
from services.zone_rules import Zone

router = APIRouter(prefix="/api/v1/work-prices", tags=["work-prices"])

CODE_VALUES_INVALID = "values_invalid"
CODE_UNIT_INVALID = "unit_id_invalid"
_NONE = "none"


# ---------------------------------------------------------------------------
#  Разбор запроса
# ---------------------------------------------------------------------------


def _month(raw: str | None, name: str) -> YearMonth | None:
    try:
        return parse_target_month_param(raw)
    except DomainError as exc:
        raise_domain_error(DomainError(exc.status_code, exc.detail.replace("`target_month`", f"`{name}`")))


def _display(
    vat_mode: str = Query(default="net"),
    single_rate: Decimal | None = Query(default=None),
    inflation_series_id: int | None = Query(default=None),
    target_month: str | None = Query(default=None),
) -> wp.Display:
    """Показ цен (спека §4.2). Допустимость сочетаний проверяет `resolve_display` — по выборке."""
    return wp.Display(
        vat_mode=vat_mode,
        single_rate=single_rate,
        series_id=inflation_series_id,
        target_month=_month(target_month, "target_month"),
    )


def _parse_values(raw: str | None) -> dict[int, frozenset[int | None]]:
    """`values=12:5,12:none,13:7` → {12: {5, None}, 13: {7}}; внутри параметра — ИЛИ."""
    if raw is None or not raw.strip():
        return {}
    found: dict[int, set[int | None]] = {}
    for token in raw.split(","):
        param, sep, value = token.strip().partition(":")
        ok = sep == ":" and param.isascii() and param.isdigit() and int(param) > 0
        if ok and value.lower() == _NONE:
            found.setdefault(int(param), set()).add(None)
        elif ok and value.isascii() and value.isdigit() and int(value) > 0:
            found.setdefault(int(param), set()).add(int(value))
        else:
            raise_domain_error(
                DomainError(
                    422,
                    f"Выбор значений задан неверно: «{token.strip()}». Ожидается «номер_параметра:номер_значения» "
                    "или «номер_параметра:none» через запятую.",
                    code=CODE_VALUES_INVALID,
                    context={"value": raw},
                )
            )
    return {param: frozenset(values) for param, values in found.items()}


def _work_types(raw: str | None) -> frozenset[WorkTypeKey] | None:
    try:
        return parse_work_types(raw)
    except DomainError as exc:
        raise_domain_error(exc)


def _words(q: str | None) -> tuple[str, ...] | None:
    if q is None:
        return None
    try:
        return parse_query(q)
    except DomainError as exc:
        raise_domain_error(exc)


@dataclasses.dataclass(frozen=True)
class _Filters:
    """Разобранный выбор карточки и её частей; `q` — слова запроса, до проверки семьи."""

    selection: wp.Selection

    def for_family(self, pool: wp.WorkPricesPool, family_id: int) -> wp.Selection:
        """Явный `q` карточки применяется всегда (спека §4.6): список передаёт его только при совпадении строки."""
        return self.selection


def _filters(
    work_types: str | None = Query(default=None),
    zone: Zone | None = Query(default=None),
    rate_class_id: int | None = Query(default=None),
    period_from: str | None = Query(default=None),
    period_to: str | None = Query(default=None),
    values: str | None = Query(default=None),
    q: str | None = Query(default=None),
) -> _Filters:
    return _Filters(
        wp.Selection(
            work_types=_work_types(work_types),
            zone=zone,
            rate_class_id=rate_class_id,
            period_from=_month(period_from, "period_from"),
            period_to=_month(period_to, "period_to"),
            values=_parse_values(values),
            q=_words(q),
        )
    )


def _unit(raw: str | None) -> int | Literal["other"] | None:
    if raw is None:
        return None
    if raw == wp.UNIT_OTHER:
        return wp.UNIT_OTHER
    if raw.isascii() and raw.isdigit():
        return int(raw)
    raise_domain_error(
        DomainError(
            422,
            f"Единица задана неверно: «{raw}». Ожидается номер единицы или «{wp.UNIT_OTHER}».",
            code=CODE_UNIT_INVALID,
        )
    )


# ---------------------------------------------------------------------------
#  Сборка ответа
# ---------------------------------------------------------------------------


def _wt(key: WorkTypeKey) -> int | str:
    return _NONE if key is None else key


def _ym(value: YearMonth | None) -> str | None:
    return None if value is None else f"{value.year:04d}-{value.month:02d}"


def _envelope(pool: wp.WorkPricesPool, shown: wp.ResolvedDisplay) -> dict[str, Any]:
    plan = shown.plan
    return {
        "pool_version": pool.version,
        "caption": {
            "vat": _mode_caption(shown.vat_mode, shown.single_rate),
            "inflation": None if plan is None else _inflation_sentence(plan),
        },
        "inflation": None if plan is None else _inflation_view(plan),
        "target_month": _ym(shown.target_month),
        "single_rate": shown.single_rate,
        "rate_options": list(shown.rate_options),
    }


def _contract_ref(pool: wp.WorkPricesPool, contract_id: int) -> dict[str, Any]:
    contract = pool.contracts[contract_id]
    return {
        "id": contract.contract_id,
        "number": contract.number,
        "object_id": contract.object_id,
        "object_title": contract.object_title,
        "contractor_id": contract.contractor_id,
        "contractor_title": contract.contractor_title,
        "month": _ym(contract.period),
        "work_type_id": _wt(contract.work_type_id),
        "work_type_title": contract.work_type_title,
    }


def _refs(pool: wp.WorkPricesPool, contract_ids: Iterable[int]) -> dict[str, dict[str, Any]]:
    return {str(cid): _contract_ref(pool, cid) for cid in sorted(set(contract_ids))}


def _dominant(dominant: wp.Dominant | None) -> dict[str, Any] | None:
    if dominant is None:
        return None
    return {
        "contractor_id": dominant.contractor_id,
        "contractor_title": dominant.contractor_title,
        "contracts": dominant.contracts,
    }


def _contract_price(price: ContractPrice, outlier: tuple[int, bool | None] = (0, None)) -> dict[str, Any]:
    return {
        "outlier": outlier[0],
        "outlier_above": outlier[1],
        "contract_id": price.contract_id,
        "lines": price.lines,
        "price": price.price,
        "low": price.low,
        "high": price.high,
    }


def _type_stats(stats: wp.TypeStats) -> dict[str, Any]:
    return {
        "work_type_id": _wt(stats.work_type_id),
        "title": stats.title,
        "contracts": stats.contracts,
        "lines": stats.lines,
        "objects": stats.objects,
        "contractors": stats.contractors,
        "usual": stats.usual,
        "q1": stats.q1,
        "q3": stats.q3,
        "homogeneous": stats.homogeneous,
        "low": stats.low,
        "high": stats.high,
        "dominant": _dominant(stats.dominant),
        "contract_prices": [
            _contract_price(p, stats.outliers.get(p.contract_id, (0, None))) for p in stats.contract_prices
        ],
        "contract_low": stats.contract_low,
        "contract_high": stats.contract_high,
    }


def _option(option: wp.FilterOption, *, work_type: bool = False) -> dict[str, Any]:
    key = _wt(option.key) if work_type else option.key
    return {"key": key, "title": option.title, "count": option.count}


def _family_head(pool: wp.WorkPricesPool, family: wp.FamilyInfo, can_edit: bool) -> dict[str, Any]:
    return {
        "id": family.id,
        "title": family.title,
        "unit_id": family.unit_id,
        "unit": pool.units.get(family.unit_id) if family.unit_id is not None else None,
        "category_id": family.category_id,
        "category": pool.categories.get(family.category_id) if family.category_id is not None else None,
        "can_edit": can_edit,
    }


def _card(pool: wp.WorkPricesPool, result: wp.FamilyCardResult, can_edit: bool, query_applied: bool) -> dict[str, Any]:
    filters = result.filters
    contract_ids = {point.contract_id for point in result.cloud}
    for stats in result.types:
        contract_ids.update(price.contract_id for price in stats.contract_prices)
    return {
        **_envelope(pool, result.display),
        "family": _family_head(pool, result.family, can_edit),
        "filters": {
            "work_types": [_option(o, work_type=True) for o in filters.work_types],
            "zones": [_option(o) for o in filters.zones],
            "rate_classes": [_option(o) for o in filters.rate_classes],
            "period": {"from": _ym(filters.period[0]), "to": _ym(filters.period[1])},
            "facets": [
                {
                    "parameter_id": facet.parameter_id,
                    "name": facet.name,
                    "values": [
                        {"key": v.key, "value_id": v.value_id, "text": v.text, "lines": v.lines} for v in facet.values
                    ],
                }
                for facet in filters.facets
            ],
        },
        "types": [_type_stats(s) for s in result.types],
        "cloud": [
            {
                "context_id": p.context_id,
                "contract_id": p.contract_id,
                "variant_id": p.variant_id,
                "work_type_id": _wt(p.work_type_id),
                "price": p.price,
                "lines": p.lines,
                "ratio": p.ratio,
                "outlier": p.outlier,
                "outlier_above": p.outlier_above,
                "in_filter": p.in_filter,
            }
            for p in result.cloud
        ],
        "variants": [
            {
                "variant_id": v.variant_id,
                "label": v.label,
                "values": [
                    {"parameter_id": m.parameter_id, "name": m.name, "value_id": m.value_id, "text": m.text}
                    for m in v.values
                ],
                "contracts": v.contracts,
                "lines": v.lines,
                "types": [_type_stats(s) for s in v.types],
                "single_contract": v.single_contract,
                "unspecified": v.unspecified,
            }
            for v in result.variants
        ],
        "excluded": {"total": result.excluded.total, "by_reason": dict(result.excluded.by_reason)},
        # Оставил ли сервер `q` (§4.6): семья, найденная лишь названием, открывается без поиска.
        "query_applied": query_applied,
        "contract_refs": _refs(pool, contract_ids),
    }


def _family_row(row: wp.FamilyRow) -> dict[str, Any]:
    return {
        "family_id": row.family_id,
        "title": row.title,
        "category_id": row.category_id,
        "unit_id": row.unit_id,
        "types": [_type_stats(s) for s in row.types],
        "contracts": row.contracts,
        "lines": row.lines,
        "period": {"from": _ym(row.period[0]), "to": _ym(row.period[1])},
        "dots": [
            {
                "work_type_id": _wt(work_type_id),
                "ratios": list(ratios),
                "outliers": [o[0] for o in row.dot_outliers[work_type_id]],
                "outliers_above": [o[1] for o in row.dot_outliers[work_type_id]],
            }
            for work_type_id, ratios in row.dots.items()
        ],
        "spread": row.spread,
        "match": None if row.match is None else {"kind": row.match.kind, "title": row.match.title},
    }


def _list(pool: wp.WorkPricesPool, result: wp.FamilyListResult) -> dict[str, Any]:
    summary = result.summary
    return {
        **_envelope(pool, result.display),
        "summary": {
            "families_total": summary.families_total,
            "families_with_usual": summary.families_with_usual,
            "lines_total": summary.lines_total,
            "lines_under_usual": summary.lines_under_usual,
            "contracts_by_type": [
                {"work_type_id": _wt(work_type_id), "title": title, "contracts": contracts}
                for work_type_id, title, contracts in summary.contracts_by_type
            ],
            "dominant": _dominant(summary.dominant),
        },
        "units": [{"key": u.key, "unit_id": u.unit_id, "title": u.title, "families": u.families} for u in result.units],
        "categories": [
            {"category_id": c.category_id, "title": c.title, "families": c.families} for c in result.categories
        ],
        "families": [_family_row(row) for row in result.families],
    }


def _deviation(pool: wp.WorkPricesPool, row: wp.ContractDeviation) -> dict[str, Any]:
    return {
        "contract_id": row.contract_id,
        "contract": _contract_ref(pool, row.contract_id),
        "work_type_id": _wt(row.work_type_id),
        "deviation": row.deviation,
        "shared": row.shared,
    }


def _can_edit(user: User) -> bool:
    return user.role == UserRole.admin


def _pool(session_factory) -> wp.WorkPricesPool:
    return work_prices_pool_cache.get_pool(session_factory)


def _respond(build) -> Any:
    try:
        return decimal_json(build())
    except DomainError as exc:
        raise_domain_error(exc)


# ---------------------------------------------------------------------------
#  Маршруты
# ---------------------------------------------------------------------------


@router.get("/families")
def list_families(
    q: str | None = Query(default=None),
    category_id: int | None = Query(default=None),
    unit_id: str | None = Query(default=None),
    work_types: str | None = Query(default=None),
    sort: Literal["title", "contracts", "lines", "usual", "spread", "period"] = Query(default="lines"),
    dir: Literal["asc", "desc"] = Query(default="desc"),
    display: wp.Display = Depends(_display),
    session_factory=Depends(get_pool_session_factory),
):
    """Список семей и сводка (спека §6). `q` — поиск по строкам и названиям семей."""
    words = _words(q)
    types = _work_types(work_types)
    unit = _unit(unit_id)
    pool = _pool(session_factory)

    def build():
        result = wp.family_list(
            pool,
            category_id=category_id,
            unit_id=unit,
            work_types=types,
            q=words,
            sort=sort,
            sort_dir=dir,
            display=display,
        )
        return _list(pool, result)

    return _respond(build)


@router.get("/families/{family_id}")
def get_family(
    family_id: int,
    filters: _Filters = Depends(_filters),
    display: wp.Display = Depends(_display),
    user: User = Depends(get_current_user),
    session_factory=Depends(get_pool_session_factory),
):
    """Карточка семьи (спека §6); `can_edit` — роль `admin`."""
    can_edit = _can_edit(user)
    pool = _pool(session_factory)

    def build():
        selection = filters.for_family(pool, family_id)
        result = wp.family_card(pool, family_id, selection, display)
        return _card(pool, result, can_edit, selection.q is not None)

    return _respond(build)


@router.get("/families/{family_id}/variants/{variant_id}/contexts")
def get_variant_contexts(
    family_id: int,
    variant_id: int,
    filters: _Filters = Depends(_filters),
    display: wp.Display = Depends(_display),
    session_factory=Depends(get_pool_session_factory),
):
    """Раскрытие варианта: контексты с ценами по договорам."""
    pool = _pool(session_factory)

    def build():
        rows, shown = wp.variant_contexts_with_display(
            pool, family_id, variant_id, filters.for_family(pool, family_id), display
        )
        return {
            **_envelope(pool, shown),
            "contexts": [
                {
                    "context_id": row.context_id,
                    "title": row.title,
                    "section": row.section,
                    "zone": row.zone,
                    "contracts": [
                        {
                            "contract_id": c.contract_id,
                            "contract": _contract_ref(pool, c.contract_id),
                            "price": c.price,
                            "lines": c.lines,
                            "ratio": c.ratio,
                        }
                        for c in row.contracts
                    ],
                }
                for row in rows
            ],
        }

    return _respond(build)


@router.get("/families/{family_id}/contexts/{context_id}/lines")
def get_context_lines(
    family_id: int,
    context_id: int,
    filters: _Filters = Depends(_filters),
    display: wp.Display = Depends(_display),
    session_factory=Depends(get_pool_session_factory),
):
    """Раскрытие контекста: строки смет от дешёвой к дорогой."""
    pool = _pool(session_factory)

    def build():
        rows, shown = wp.context_lines_with_display(
            pool, family_id, context_id, filters.for_family(pool, family_id), display
        )
        return {
            **_envelope(pool, shown),
            "lines": [
                {
                    "position_item_id": row.position_item_id,
                    "title": row.title,
                    "contract": _contract_ref(pool, row.contract_id),
                    "section": row.section,
                    "quantity": row.quantity,
                    "unit": row.unit_symbol,
                    "price": row.price,
                    "ratio": row.ratio,
                }
                for row in rows
            ],
        }

    return _respond(build)


@router.get("/families/{family_id}/contracts")
def get_family_contracts(
    family_id: int,
    filters: _Filters = Depends(_filters),
    display: wp.Display = Depends(_display),
    session_factory=Depends(get_pool_session_factory),
):
    """Вкладка «Договоры»: отклонение договора от остальных того же вида; `early` — «сравнивать рано»."""
    pool = _pool(session_factory)

    def build():
        result = wp.family_contracts(pool, family_id, filters.for_family(pool, family_id), display)
        return {
            **_envelope(pool, result.display),
            "contracts": [_deviation(pool, row) for row in result.contracts],
            "early": [_deviation(pool, row) for row in result.early],
        }

    return _respond(build)
