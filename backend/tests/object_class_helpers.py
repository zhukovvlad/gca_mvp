"""Помощники тестов «Класс — свойство объекта» (спека §3.1, критерий 4)."""
from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.orm import Session

from models import Contract, ObjectModel, Tender


def orphan_class_rows(db: Session) -> list[tuple[str, int]]:
    """Договоры и тендеры на объектах без класса — пары `("contract"|"tender", id)`.

    Инвариант фичи: такого состояния не бывает ни после одной команды. Читается свежим
    запросом, поэтому вызывающий не должен держать открытую транзакцию с устаревшим снимком."""
    db.rollback()
    contracts = db.execute(
        sa.select(Contract.id).join(ObjectModel, ObjectModel.id == Contract.object_id)
        .where(ObjectModel.rate_class_id.is_(None))
    ).scalars().all()
    tenders = db.execute(
        sa.select(Tender.id).join(ObjectModel, ObjectModel.id == Tender.object_id)
        .where(ObjectModel.rate_class_id.is_(None))
    ).scalars().all()
    return sorted([("contract", i) for i in contracts] + [("tender", i) for i in tenders])
