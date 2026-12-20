import type { WorkPriceCardFilters } from "@/types/domain";

import type { CardSelection } from "./useWorkPricesCard";
import { monthLabel } from "./workPriceFormat";

const NBSP = "\u00a0";

/**
 * Словами, что сужает выбор состава (фасеты, зона, класс, период): «толщина: 100 мм, зона: подземная».
 * Вид договора не называется: он виден в плите и в самих блоках. Пусто — выбор не сужен.
 */
export function activeFilterNote(selection: CardSelection, filters: WorkPriceCardFilters): string {
  const parts: string[] = [];
  const chosen = new Map<number, string[]>();
  for (const token of selection.values === null ? [] : selection.values.split(",")) {
    const [parameter, value] = token.split(":");
    const list = chosen.get(Number(parameter)) ?? [];
    list.push(value);
    chosen.set(Number(parameter), list);
  }
  for (const facet of filters.facets) {
    const picked = chosen.get(facet.parameter_id);
    if (picked === undefined) continue;
    const texts = picked.map((value) => {
      if (value === "none") return "не уточнено";
      const found = facet.values.find((v) => v.key === value);
      const comma = facet.name.indexOf(",");
      const unit = comma > 0 ? facet.name.slice(comma + 1).trim() : "";
      return found?.text == null ? value : unit === "" ? found.text : `${found.text}${NBSP}${unit}`;
    });
    parts.push(`${facet.name.split(",")[0].toLowerCase()}: ${texts.join(" или ")}`);
  }
  const zone = filters.zones.find((z) => z.key === selection.zone);
  if (zone !== undefined) parts.push(`зона: ${zone.title.toLowerCase()}`);
  const rateClass = filters.rate_classes.find((c) => c.key === selection.rateClass);
  if (rateClass !== undefined) parts.push(rateClass.title);
  if (selection.periodFrom !== null || selection.periodTo !== null) {
    parts.push(`период: ${monthLabel(selection.periodFrom)} – ${monthLabel(selection.periodTo)}`);
  }
  return parts.join(", ");
}
