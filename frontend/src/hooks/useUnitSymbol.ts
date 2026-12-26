import { useCallback } from "react";

import { useUnits } from "@/services/queries";

/** Обозначение единицы из справочника по её коду («M2» → «м²»); неизвестный код печатается как есть. */
export function useUnitSymbol(): (code: string) => string {
  const units = useUnits().data;
  return useCallback((code: string) => units?.find((u) => u.code === code)?.symbol ?? code, [units]);
}
