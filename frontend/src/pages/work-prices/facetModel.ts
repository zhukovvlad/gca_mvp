import type { WorkPriceFacetValue } from "@/types/domain";

/** Токен выбора значения для адреса: `номер_параметра:номер_значения` или `номер_параметра:none`. */
export function facetToken(parameterId: number, value: WorkPriceFacetValue): string | null {
  if (value.key === "none") return `${parameterId}:none`;
  return value.value_id === null || value.key === "conflict" ? null : `${parameterId}:${value.value_id}`;
}

/** Выбор из адреса: параметр → его токены. */
export function parseFacetSelection(values: string | null): Map<number, Set<string>> {
  const result = new Map<number, Set<string>>();
  for (const token of values === null ? [] : values.split(",")) {
    const parameter = Number(token.split(":")[0]);
    const set = result.get(parameter) ?? new Set<string>();
    set.add(token);
    result.set(parameter, set);
  }
  return result;
}

/** Единица после запятой названия параметра («Толщина, мм» → «мм»). */
export function unitOf(name: string): string {
  const comma = name.indexOf(",");
  return comma > 0 ? name.slice(comma + 1).trim() : "";
}

export function nameOf(name: string): string {
  return name.split(",")[0];
}

/** Подпись значения с единицей: «150 мм». */
export function valueText(name: string, text: string): string {
  const unit = unitOf(name);
  return unit === "" ? text : `${text}\u00a0${unit}`;
}

