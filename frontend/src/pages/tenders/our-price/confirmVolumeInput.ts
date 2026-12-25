import { compareDecimalStrings } from "@/lib/decimal";
import type { Decimal } from "@/types/domain";

/**
 * Свой объём: запятая или точка, больше нуля, не больше 10¹² и шести знаков после запятой — пределы
 * сервера. `null` — не отправлять. Число остаётся строкой.
 */
export function manualVolume(text: string): Decimal | null {
  const value = text.replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,6})?$/.test(value)) return null;
  if (compareDecimalStrings(value, "0") !== 1 || compareDecimalStrings(value, "1000000000000") === 1) return null;
  return value;
}
