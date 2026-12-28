"""Чтение денег смет тендера для карточки: списком смет, число запросов не растёт с их числом."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy.orm import Session

from crud.estimate_totals import estimate_totals_including_vat
from crud.our_price_load import category_rows, category_tree, kp_vat_bases
from services.our_price_money import estimate_net_total, net_by_root
from services.tender_card import EstimateMoney, gross_total


def load_card_money(db: Session, estimate_ids: Sequence[int]) -> dict[int, EstimateMoney]:
    """Деньги каждой сметы списка. Нетто и ставка — тем же путём, что у этапа (`category_rows`,
    `net_by_root`, `kp_vat_bases`); при неизвестной ставке нетто нет, сумма в деньгах файла есть."""
    ids = list(dict.fromkeys(estimate_ids))
    if not ids:
        return {}
    rows = category_rows(db, ids)
    root_of, _ = category_tree(db)
    by_root = net_by_root(rows, root_of)
    bases = kp_vat_bases(db, ids)
    file_totals = estimate_totals_including_vat(db, ids)
    amounts: dict[int, list] = {estimate_id: [] for estimate_id in ids}
    for row in rows:
        amounts[row.estimate_id].append(row.amount)
    return {
        estimate_id: EstimateMoney(
            net=None if bases[estimate_id] is None else estimate_net_total(by_root.get(estimate_id, {})),
            base=bases[estimate_id],
            gross=gross_total(amounts[estimate_id]),
            file_total=file_totals[estimate_id],
        )
        for estimate_id in ids
    }
