"""Место по цене среди КП одного этапа. Одно правило для карточки тендера, экрана этапа и разбора КП."""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Hashable, Mapping
from decimal import Decimal


def price_ranks[K: Hashable](nets: Mapping[K, Decimal | None]) -> dict[K, int]:
    """`nets` — суммы КП этапа без НДС, уже округлённые до копеек. Место = 1 + число КП строго дешевле:
    равные суммы делят место, следующее пропускается. `None` места не имеет и чужих мест не сдвигает."""
    known = sorted(net for net in nets.values() if net is not None)
    return {key: 1 + bisect_left(known, net) for key, net in nets.items() if net is not None}
