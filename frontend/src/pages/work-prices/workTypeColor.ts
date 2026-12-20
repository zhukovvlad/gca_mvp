import type { WorkPriceTypeKey } from "@/types/domain";

/**
 * Цвет метки вида договора. Видов с цветом два (`--work-type-1`, `--work-type-2`, дизайн §6.6):
 * порядок берётся из сводки списка (виды справочника по порядку, без «Вид не указан»), поэтому у одного
 * вида один цвет во всех строках и на карточке. «Вид не указан» — `--text-tertiary`; третий вид и дальше
 * палитра не покрывает (её надо расширить и прогнать валидатор) — до тех пор нейтральный `--dot-other`.
 */
export function workTypeColor(key: WorkPriceTypeKey, order: readonly WorkPriceTypeKey[]): string {
  if (key === "none") return "var(--text-tertiary)";
  const index = order.filter((k) => k !== "none").indexOf(key);
  if (index === 0) return "var(--work-type-1)";
  if (index === 1) return "var(--work-type-2)";
  return "var(--dot-other)";
}
