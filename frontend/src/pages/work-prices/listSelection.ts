import type { WorkPricesUnitOption } from "@/types/domain";

export const SORT_LINES_KEY = "lines";
export const SORT_SPREAD_KEY = "spread";
export type ListSort = typeof SORT_LINES_KEY | typeof SORT_SPREAD_KEY;

/** Значение единицы для адреса и запроса: номер единицы или `other`, никогда символ. `null` — нельзя отобрать. */
export function unitParam(unit: WorkPricesUnitOption): string | null {
  if (unit.unit_id !== null) return String(unit.unit_id);
  return unit.key === "other" ? "other" : null;
}
