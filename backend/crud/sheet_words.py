"""Слова из смет и КП — набор «знакомых» для окна отправки ведомости (спека проверки
ведомости §4.2). Только чтение."""
from __future__ import annotations

import datetime as dt
import threading

import sqlalchemy as sa
from sqlalchemy.orm import Session, aliased

from models import (
    Contract,
    Estimate,
    Lot,
    ObjectModel,
    Offer,
    PositionItem,
    Proposal,
    Tender,
    TenderRound,
)
from services.sheet_outgoing import words_of

_TTL = dt.timedelta(hours=1)
#: За сколько до конца часа фоновое чтение обновляет набор: окно его ждать не должно.
_WARM_AHEAD = dt.timedelta(minutes=5)

#: Слово → объекты, в чьих сметах и КП оно есть; объект → слова его названия.
_Index = tuple[dict[str, frozenset[int]], dict[int, frozenset[str]]]

_lock = threading.Lock()
_cache: tuple[dt.datetime, _Index] | None = None


def clear_cache() -> None:
    global _cache
    with _lock:
        _cache = None


def _read(db: Session) -> _Index:
    offer_tender, round_tender = aliased(Tender), aliased(Tender)
    object_id = sa.func.coalesce(
        Contract.object_id, offer_tender.object_id, round_tender.object_id
    )
    query = (
        sa.select(object_id, PositionItem.job_title_in_proposal, PositionItem.comment_organizer)
        .join(Proposal, Proposal.id == PositionItem.proposal_id)
        .join(Lot, Lot.id == Proposal.lot_id)
        .join(Estimate, Estimate.id == Lot.estimate_id)
        .outerjoin(Contract, Contract.id == Estimate.contract_id)
        .outerjoin(Offer, Offer.id == Estimate.offer_id)
        .outerjoin(offer_tender, offer_tender.id == Offer.tender_id)
        .outerjoin(TenderRound, TenderRound.id == Estimate.round_id)
        .outerjoin(round_tender, round_tender.id == TenderRound.tender_id)
        .distinct()
    )
    words: dict[str, set[int]] = {}
    for owner, title, comment in db.execute(query):
        for word in words_of(title) | words_of(comment):
            words.setdefault(word, set()).add(owner)
    titles = {
        object_id: frozenset(words_of(title))
        for object_id, title in db.execute(sa.select(ObjectModel.id, ObjectModel.title))
    }
    return {word: frozenset(owners) for word, owners in words.items()}, titles


def _index(db: Session, now: dt.datetime, *, ttl: dt.timedelta = _TTL) -> _Index:
    """Прочитанное держится в памяти час."""
    global _cache
    with _lock:
        found = _cache
    if found is None or now - found[0] >= ttl:
        found = (now, _read(db))
        with _lock:
            _cache = found
    return found[1]


def warm(db: Session, *, now: dt.datetime) -> None:
    """Читает набор заранее, пока прежний ещё годен."""
    _index(db, now, ttl=_TTL - _WARM_AHEAD)


def known_words(db: Session, *, own_objects: frozenset[int], now: dt.datetime) -> frozenset[str]:
    """«Знакомые» слова наименований и комментариев организатора смет и КП. Объект ведомости
    определён (`own_objects`) — слово есть у другого объекта; не определён — у двух и более.
    Слова названий объектов не знакомы никогда."""
    words, titles = _index(db, now)
    named = frozenset().union(*titles.values())
    return frozenset(
        word
        for word, owners in words.items()
        if word not in named and (owners - own_objects if own_objects else len(owners) > 1)
    )
