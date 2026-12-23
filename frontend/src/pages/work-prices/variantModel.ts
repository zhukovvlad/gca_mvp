import { compareDecimalStrings } from "@/lib/decimal";
import type { WorkPriceVariant } from "@/types/domain";

import { valueText } from "./facetModel";
import { VARIANT_BARE, VARIANT_UNSPECIFIED } from "./workPricesCopy";

/** Колонки строки варианта и шапки шкалы — одна сетка по макету `.grid`. */
export const VARIANT_GRID =
  "grid items-center gap-x-5 md:grid-cols-[minmax(280px,1.05fr)_minmax(300px,1.6fr)_118px_132px] max-md:grid-cols-[1fr_96px]";

/** Заголовок варианта: известные значения главных параметров через « · » и «не уточнено» отдельной строкой. */
export function variantTitle(variant: WorkPriceVariant): { title: string; unknown: string } {
  if (variant.values.length === 0) return { title: VARIANT_BARE, unknown: "" };
  const known = variant.values
    .filter((v) => v.text !== null)
    .map((v) => valueText(v.name, v.text as string));
  if (known.length === 0) return { title: VARIANT_UNSPECIFIED, unknown: "" };
  const missing = variant.values.filter((v) => v.text === null).map((v) => v.name.split(",")[0].toLowerCase());
  return { title: known.join(" · "), unknown: missing.length === 0 ? "" : `${missing.join(", ")} — не уточнено` };
}


export type VariantSort = "contracts" | "cheaper";

/** Ключ порядка «дешевле»: обычная цена вида, а без неё — самая дешёвая строка; у нескольких видов — меньшая. */
function cheapness(variant: WorkPriceVariant): string | null {
  let best: string | null = null;
  for (const stats of variant.types) {
    const price = stats.usual ?? stats.low;
    if (best === null || compareDecimalStrings(price, best) === -1) best = price;
  }
  return best;
}

export function sortVariants(variants: WorkPriceVariant[], sort: VariantSort): WorkPriceVariant[] {
  return [...variants].sort((a, b) => {
    if (sort === "cheaper") {
      const left = cheapness(a);
      const right = cheapness(b);
      if (left !== right) {
        if (left === null) return 1;
        if (right === null) return -1;
        const order = compareDecimalStrings(left, right);
        if (order !== null && order !== 0) return order;
      }
    }
    return b.contracts - a.contracts || b.lines - a.lines || a.variant_id - b.variant_id;
  });
}

