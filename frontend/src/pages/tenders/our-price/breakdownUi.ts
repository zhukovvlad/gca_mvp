import { useState } from "react";

import type { OfferFilter } from "./offerFilter";
import type { GroupKey, ReasonKey } from "./breakdownModel";

/** Цвета групп и частей полосы — токены проекта, как в макете. */
export const GROUP_BG: Record<GroupKey, string> = {
  waiting: "bg-catalog-wait",
  catalog: "bg-warning",
  contractor: "bg-mark-contractor",
  object: "bg-object-data",
  no_analog: "bg-neutral-dot",
};
export const HATCH_UNITS =
  "bg-[repeating-linear-gradient(45deg,var(--neutral-border),var(--neutral-border)_4px,var(--neutral-soft)_4px,var(--neutral-soft)_8px)]";
export const HATCH_OUTSIDE =
  "bg-[repeating-linear-gradient(-45deg,var(--neutral-dot),var(--neutral-dot)_1px,var(--neutral-soft)_1px,var(--neutral-soft)_5px)]";

export const ASK_REASONS: ReadonlySet<ReasonKey> = new Set<ReasonKey>(["lump_sum", "no_price", "unknown_vat_base"]);

/** Ширина сегмента в процентах: только конечное число из `[0, 100]`, `NaN` и минус в стиль не попадают. */
export function widthPct(percent: number): string {
  const value = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return `${value}%`;
}

export interface WhyState {
  reason: ReasonKey | null;
  highlight: boolean;
}

const NO_WHY: WhyState = { reason: null, highlight: false };

/**
 * Состояние разбора на странице: выбранная причина и подсветка групп живут рядом с фильтром, потому что
 * управляют ими и блок «Из чего состоит КП» (сегмент «пока не умеет», «спросить подрядчика»), и сам разбор.
 * Любая смена фильтра сбрасывает оба.
 */
export function useWhyState(filter: OfferFilter, onFilter: (f: OfferFilter) => void) {
  const [why, setWhy] = useState<WhyState>(NO_WHY);
  return {
    why,
    /** Смена фильтра строк: причина и подсветка сбрасываются. */
    setFilter: (next: OfferFilter) => {
      setWhy(NO_WHY);
      onFilter(next);
    },
    /** «Пока не умеет сравнить»: подсветка четырёх групп; разбор при этом открывается. */
    toggleHighlight: () => {
      if (filter !== "not_comparable") {
        onFilter("not_comparable");
        setWhy({ reason: null, highlight: true });
      } else {
        setWhy((current) => ({ ...current, highlight: !current.highlight }));
      }
    },
    /** «Спросить подрядчика»: выбирает первую причину группы, подсветку снимает. */
    pickAsk: (reason: ReasonKey) => {
      if (filter !== "not_comparable") onFilter("not_comparable");
      setWhy({ reason, highlight: false });
    },
    /** Выбор причины в разборе: подсветка снимается. */
    pickReason: (reason: ReasonKey | null) => setWhy({ reason, highlight: false }),
  };
}

