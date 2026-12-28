import type { Decimal, MoneyPair } from "@/types/domain";

/** Какую из двух сумм печатает экран: «в ставке КП», а когда её нет (разные ставки) — нетто. */
export function shownOrNet(pair: MoneyPair | null): Decimal | null {
  return pair === null ? null : (pair.shown ?? pair.net);
}
