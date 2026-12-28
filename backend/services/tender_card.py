"""Арифметика карточки тендера: суммы КП, их сверка с файлом, изменения, места и вывод.

Без базы: на входе этапы, участники и деньги смет. Все сравнения идут от сумм, уже округлённых
до копеек, поэтому разница на экране равна разнице двух чисел на экране.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, localcontext

from crud.stage_summary import pct_str
from money.vat import quantize_money
from services.our_price import _CONTEXT
from services.our_price_money import money_pair
from services.price_rank import price_ranks
from services.stage_summary import file_convergence, percent_change

_ZERO = Decimal(0)


@dataclass(frozen=True)
class EstimateMoney:
    """Деньги одной сметы. `net` и `base` пусты при неизвестной ставке; `gross` — сумма статей
    в деньгах файла, `file_total` — итог файла «с НДС»."""

    net: Decimal | None
    base: Decimal | None
    gross: Decimal
    file_total: Decimal | None


@dataclass(frozen=True)
class CardRound:
    round_id: int
    stage_no: int
    baseline: EstimateMoney | None


@dataclass(frozen=True)
class CardParticipant:
    package_id: int
    no: int


@dataclass(frozen=True)
class CardResult:
    """Поля ответа карточки: суммы и проценты уже округлены."""

    baseline_totals: Mapping[int, dict | None]  # round_id
    cells: Mapping[tuple[int, int], dict]  # (round_id, package_id)
    participants: Mapping[int, dict]  # package_id
    verdict: dict | None


@dataclass(frozen=True)
class _Kp:
    """Сумма КП с известной ставкой: пара `{net, shown}` в копейках и ставка."""

    pair: dict
    rate: Decimal


def gross_total(amounts: Iterable[Decimal | None]) -> Decimal:
    """Сумма в деньгах файла; пустые и неконечные суммы пропускаются."""
    with localcontext(_CONTEXT):
        return sum((a for a in amounts if a is not None and a.is_finite()), _ZERO)


def _kp(money: EstimateMoney | None) -> _Kp | None:
    if money is None or money.base is None or money.net is None:
        return None
    return _Kp(money_pair(money.net, money.base, unit=False), money.base)


def _change(start: _Kp, end: _Kp) -> dict:
    """Изменение от `start` к `end`. Процент — по нетто и только к положительной сумме;
    при разных ставках разницы «с НДС» нет."""
    before, after = start.pair["net"], end.pair["net"]
    with localcontext(_CONTEXT):
        return {
            "pct": pct_str(percent_change(before, after)) if before > 0 else None,
            "amount": {
                "net": after - before,
                "shown": end.pair["shown"] - start.pair["shown"] if start.rate == end.rate else None,
            },
        }


def _file_check(money: EstimateMoney) -> dict:
    found = file_convergence(money.gross, money.file_total)
    state = "unavailable" if found.converged is None else "converged" if found.converged else "diverged"
    return {"state": state, "delta": quantize_money(found.delta), "reason": found.reason}


def _cell(money: EstimateMoney | None, previous: tuple[int, _Kp] | None, rank: int | None) -> dict:
    kp = _kp(money)
    change = None
    if kp is not None and previous is not None:
        change = {"from_round_id": previous[0], **_change(previous[1], kp)}
    return {
        "kp_total": None if kp is None else kp.pair,
        "vat_rate": None if kp is None else kp.rate,
        "file_check": None if money is None else _file_check(money),
        "rank": rank,
        "change": change,
    }


def _bargain(offers: Sequence[tuple[int, _Kp | None]]) -> dict | None:
    """`offers` — КП участника по возрастанию этапа: `(round_id, сумма | None)`."""
    if not offers:
        return None
    empty = {"from_round_id": None, "to_round_id": None, "pct": None, "amount": None}
    last_round, last = offers[-1]
    if last is None:
        return {**empty, "reason": "unknown_vat_base"}
    first_round, first = next((round_id, kp) for round_id, kp in offers if kp is not None)
    if first_round == last_round:
        return {**empty, "reason": "single_offer"}
    return {"from_round_id": first_round, "to_round_id": last_round, **_change(first, last), "reason": None}


def compute_tender_card(
    rounds: Sequence[CardRound],
    participants: Sequence[CardParticipant],
    money: Mapping[tuple[int, int], EstimateMoney],
    awarded: tuple[int, int] | None,
) -> CardResult:
    """`money` — по ключу `(round_id, package_id)`, только ячейки со сметой; `awarded` — ячейка
    действующей отметки победителя."""
    ordered = sorted(rounds, key=lambda r: r.stage_no)
    cells: dict[tuple[int, int], dict] = {}
    offers: dict[int, list[tuple[int, _Kp | None]]] = {}
    ranks: dict[int, dict[int, int]] = {}  # round_id -> package_id -> место на этапе
    for rnd in ordered:
        found_kp = {p.package_id: _kp(money.get((rnd.round_id, p.package_id))) for p in participants}
        ranks[rnd.round_id] = price_ranks({k: None if kp is None else kp.pair["net"] for k, kp in found_kp.items()})
    for participant in participants:
        previous: tuple[int, _Kp] | None = None
        offers[participant.package_id] = []
        for rnd in ordered:
            key = (rnd.round_id, participant.package_id)
            found = money.get(key)
            cells[key] = _cell(found, previous, ranks[rnd.round_id].get(participant.package_id))
            if found is None:
                continue
            kp = _kp(found)
            offers[participant.package_id].append((rnd.round_id, kp))
            if kp is not None:
                previous = (rnd.round_id, kp)

    # последний этап, где есть хотя бы одна смета: новый этап без файла вывод не сдвигает
    last = next((r for r in reversed(ordered) if any((r.round_id, p.package_id) in money for p in participants)), None)
    standings: dict[int, tuple[int, _Kp]] = {}  # package_id -> (место, сумма) на этом этапе
    order: list[int] = []  # участники этапа по (место, номер)
    if last is not None:
        ranked = {
            p: kp
            for p in participants
            if (kp := _kp(money.get((last.round_id, p.package_id)))) is not None
        }
        standings = {p.package_id: (ranks[last.round_id][p.package_id], kp) for p, kp in ranked.items()}
        order = [p.package_id for p in sorted(ranked, key=lambda p: (standings[p.package_id][0], p.no))]

    out: dict[int, dict] = {}
    for participant in participants:
        final = None
        if participant.package_id in standings:
            rank, kp = standings[participant.package_id]
            final = {"rank": rank, "to_lowest": _change(standings[order[0]][1], kp)}
        out[participant.package_id] = {
            "no": participant.no, "bargain": _bargain(offers[participant.package_id]), "final": final,
        }

    verdict = None
    if last is not None:
        if awarded is not None:
            kind, shown = "winner", awarded[1]
        elif order:
            kind, shown = "lowest", order[0]
        else:
            kind, shown = "undetermined", None
        second = None
        if shown in standings and standings[shown][0] == 1 and len(order) > 1:
            follower = next(package_id for package_id in order if package_id != shown)
            rank, kp = standings[follower]
            second = {"package_id": follower, "rank": rank, **_change(standings[shown][1], kp)}
        verdict = {
            "kind": kind,
            "round_id": last.round_id,
            "package_id": shown,
            "ranked": len(order),
            "unranked": sum((last.round_id, p.package_id) in money for p in participants) - len(order),
            "second": second,
        }

    return CardResult(
        baseline_totals={r.round_id: None if (kp := _kp(r.baseline)) is None else kp.pair for r in ordered},
        cells=cells,
        participants=out,
        verdict=verdict,
    )
