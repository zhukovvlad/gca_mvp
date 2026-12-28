/** Чтение ответа свода для показа: отбор и порядок статей, крупнейшие вклады. Деньги не складываются. */
import { compareDecimalStrings } from "@/lib/decimal";
import { deltaUnit, formatInUnit, rowUnit, type MoneyUnit } from "@/lib/moneyUnit";
import type { CellState, Decimal, MoneyPair, StageSummary, StageSummaryChange, StageSummaryRow } from "@/types/domain";

import { KIND_LABEL, STATE_LABEL } from "./cellCopy";
import { shownOrNet } from "./moneyView";

export type ArticleOrder = "catalog" | "contribution";

const magnitude = (amount: Decimal) => amount.replace(/^-/, "");

/** «-0.00» — тоже ноль. */
export const isZeroAmount = (amount: Decimal) => !/[1-9]/.test(amount);

export const signOf = (amount: Decimal): 1 | -1 | 0 =>
  isZeroAmount(amount) ? 0 : amount.startsWith("-") ? -1 : 1;

const byMagnitude = (a: Decimal, b: Decimal) => compareDecimalStrings(magnitude(b), magnitude(a)) ?? 0;

export function topContributions(summary: StageSummary): { down: StageSummaryRow[]; up: StageSummaryRow[] } {
  const pick = (sign: 1 | -1) =>
    summary.rows
      .filter((row) => row.contribution.value !== null && signOf(row.contribution.value.net) === sign)
      .sort((a, b) => byMagnitude(a.contribution.value!.net, b.contribution.value!.net))
      .slice(0, 3);
  return { down: pick(-1), up: pick(1) };
}

// «Подорожало и вернулось» даёт нулевой вклад, поэтому смотрим на каждый шаг, а не только на крайние этапы.
const isChange = ({ kind, direction }: StageSummaryChange) =>
  kind === "percent" || kind === "abs_only" ? direction !== null && direction !== "flat" : kind !== "none";

export function isChangedRow(row: StageSummaryRow): boolean {
  return isChange(row.bargain) || row.cells.some((cell) => isChange(cell.change));
}

export function orderedArticles(summary: StageSummary, order: ArticleOrder): StageSummaryRow[] {
  if (order === "catalog") return summary.rows;
  return [...summary.rows].sort((a, b) => {
    const x = a.contribution.value?.net;
    const y = b.contribution.value?.net;
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return byMagnitude(x, y);
  });
}

/** Статьи нет ни на одном выбранном этапе — в таблице ей нечего показать. */
export function hasAnyAmount(row: StageSummaryRow): boolean {
  return row.cells.some((cell) => cell.state !== "absent");
}

/** Единица строки — общая на её этапы и не зависит от вида НДС. */
export function unitOfCells(cells: readonly { amount: MoneyPair | null }[]): MoneyUnit {
  return rowUnit(cells.map((cell) => shownOrNet(cell.amount)));
}

/** Разница или вклад со знаком; округлившееся до нуля не несёт ни знака, ни цвета. */
export function signedAmount(amount: Decimal): { text: string; sign: 1 | -1 | 0 } {
  const text = formatInUnit(amount, deltaUnit(amount, null), { sign: true });
  return { text, sign: isZeroAmount(text) ? 0 : signOf(amount) };
}

export const signClass = (sign: 1 | -1 | 0): string | undefined =>
  sign === 1 ? "text-delta-up" : sign === -1 ? "text-delta-down" : undefined;

/** Печатает ли значок то же слово, что уже сказало состояние клетки: «снято» дважды не пишется. */
export function changeRepeatsState(state: CellState, change: StageSummaryChange): boolean {
  if (state === "amount") return false;
  if (change.kind === "percent" || change.kind === "abs_only" || change.kind === "none") return false;
  return KIND_LABEL[change.kind] === STATE_LABEL[state];
}
