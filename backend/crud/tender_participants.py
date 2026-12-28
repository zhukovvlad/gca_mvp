"""Порядок участника в тендере: ключ цвета, один на карточке, этапе, разборе КП и своде."""

from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.orm import aliased

from models import OfferPackage


def participant_no() -> sa.ScalarSelect[int]:
    """Столбец номера для выборки из `OfferPackage`: место пакета среди пакетов тендера по возрастанию
    `id`, с единицы. Номер нигде не хранится: после удаления участника следующие получают меньший.

    Читается одним запросом с самими участниками: между двумя запросами участника могут удалить, и
    номера для него не нашлось бы."""
    earlier = aliased(OfferPackage)
    return (
        sa.select(sa.func.count(earlier.id))
        .where(earlier.tender_id == OfferPackage.tender_id, earlier.id <= OfferPackage.id)
        .correlate(OfferPackage)
        .scalar_subquery()
    )
