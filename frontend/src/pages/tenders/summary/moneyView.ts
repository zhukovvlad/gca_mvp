import type { Decimal, MoneyPair } from "@/types/domain";

export type VatView = "net" | "gross";

/** Какую из двух сумм печатает экран: «в ставке КП», а когда её нет (разные ставки) — нетто. */
export function shownOrNet(pair: MoneyPair | null): Decimal | null {
  return pair === null ? null : (pair.shown ?? pair.net);
}

export function pickAmount(pair: MoneyPair | null, view: VatView): Decimal | null {
  return view === "net" ? (pair?.net ?? null) : shownOrNet(pair);
}

/** Вид числа, которое действительно напечатано: в подсказке точной суммы налог называется всегда. */
export function printedView(pair: MoneyPair | null, view: VatView): VatView {
  return view === "gross" && pair !== null && pair.shown !== null ? "gross" : "net";
}
