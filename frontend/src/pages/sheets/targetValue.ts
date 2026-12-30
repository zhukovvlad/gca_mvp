export const XLSX_ACCEPT = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export interface TargetValue {
  object: { id: number; label: string } | null;
  area: string;
}

export const EMPTY_TARGET: TargetValue = { object: null, area: "" };
