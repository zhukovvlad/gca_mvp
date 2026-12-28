"""Номер участника тендера: один и тот же на карточке, этапе, разборе КП и своде."""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import OfferPackage


def participant_numbers(db: Session, tender_id: int) -> dict[int, int]:
    """`{package_id: no}` — место пакета участника по возрастанию `OfferPackage.id`, с единицы.
    Номер нигде не хранится: после удаления участника следующие получают меньший."""
    package_ids = db.execute(
        sa.select(OfferPackage.id).where(OfferPackage.tender_id == tender_id).order_by(OfferPackage.id)
    ).scalars()
    return {package_id: no for no, package_id in enumerate(package_ids, start=1)}
