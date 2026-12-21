import type { WorkPricesUnitOption } from "@/types/domain";

export const SORT_KEYS = ["title", "contracts", "lines", "usual", "spread", "period"] as const;
export type ListSort = (typeof SORT_KEYS)[number];
export type SortDir = "asc" | "desc";
/** Порядок без ключей в адресе: больше строк сверху. */
export const DEFAULT_SORT: ListSort = "lines";
export const DEFAULT_DIR: SortDir = "desc";

/** Столбец из адреса; неизвестное значение — порядок по умолчанию. */
export function parseSort(raw: string | null): ListSort {
  return SORT_KEYS.find((key) => key === raw) ?? DEFAULT_SORT;
}

/** Направление из адреса; прежние ссылки `sort=spread` без `dir` идут по убыванию, как раньше. */
export function parseDir(raw: string | null): SortDir {
  return raw === "asc" || raw === "desc" ? raw : DEFAULT_DIR;
}

/** Значение единицы для адреса и запроса: номер единицы или `other`, никогда символ. `null` — нельзя отобрать. */
export function unitParam(unit: WorkPricesUnitOption): string | null {
  if (unit.unit_id !== null) return String(unit.unit_id);
  return unit.key === "other" ? "other" : null;
}
