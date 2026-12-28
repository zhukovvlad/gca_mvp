import { compareDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import type { Decimal } from "@/types/domain";

/**
 * Единица денег карточки тендера и свода. Порог сравнивается с точной суммой, до округления, а показанное
 * число получается сдвигом запятой в строке — в `Number` деньги не переводятся.
 */
export type MoneyUnit = { suffix: "млрд ₽" | "млн ₽" | "тыс. ₽" | "₽"; digits: 0 | 1 | 2 };

const NBSP = "\u00a0";
const DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/;
const SHIFT: Record<MoneyUnit["suffix"], number> = { "млрд ₽": 9, "млн ₽": 6, "тыс. ₽": 3, "₽": 0 };

const BILLION = "1000000000";
const HUNDRED_MILLIONS = "100000000";
const MILLION = "1000000";
const THOUSAND = "1000";
/** С этой разницы число в миллионах округлилось бы до «1 000 млн». */
const DELTA_BILLION = "999500000";

const magnitude = (amount: Decimal) => amount.replace(/^-/, "");
const atLeast = (amount: Decimal | null, bound: string) =>
  amount !== null && compareDecimalStrings(amount, bound) !== -1;

function largest(amounts: readonly (Decimal | null)[]): Decimal | null {
  return amounts.reduce<Decimal | null>((max, amount) => {
    if (amount === null) return max;
    const value = magnitude(amount);
    return max === null || compareDecimalStrings(value, max) === 1 ? value : max;
  }, null);
}

/** Одна на весь тендер: по самой большой сумме КП. */
export function cardUnit(amounts: readonly (Decimal | null)[]): MoneyUnit {
  const top = largest(amounts);
  if (atLeast(top, BILLION)) return { suffix: "млрд ₽", digits: 2 };
  return { suffix: "млн ₽", digits: atLeast(top, HUNDRED_MILLIONS) ? 1 : 2 };
}

/** Своя у строки свода: статьи отличаются в сотни раз. */
export function rowUnit(amounts: readonly (Decimal | null)[]): MoneyUnit {
  const top = largest(amounts);
  if (atLeast(top, BILLION)) return { suffix: "млрд ₽", digits: 2 };
  if (atLeast(top, HUNDRED_MILLIONS)) return { suffix: "млн ₽", digits: 1 };
  if (atLeast(top, MILLION)) return { suffix: "млн ₽", digits: 2 };
  if (atLeast(top, THOUSAND)) return { suffix: "тыс. ₽", digits: 1 };
  return { suffix: "₽", digits: 2 };
}

/** Одной разницы: своя, а знаки у миллионов — как у карточки; `card === null` — разница в своде. */
export function deltaUnit(amount: Decimal, card: MoneyUnit | null): MoneyUnit {
  const value = magnitude(amount);
  if (atLeast(value, DELTA_BILLION)) return { suffix: "млрд ₽", digits: 2 };
  if (atLeast(value, MILLION)) {
    if (card === null) return { suffix: "млн ₽", digits: atLeast(value, HUNDRED_MILLIONS) ? 0 : 1 };
    return { suffix: "млн ₽", digits: card.suffix === "млрд ₽" ? 0 : card.digits };
  }
  if (atLeast(value, THOUSAND)) return { suffix: "тыс. ₽", digits: 0 };
  return { suffix: "₽", digits: 0 };
}

/** Число без единицы: «−1 234,50». У нуля знака нет. */
export function formatNumberInUnit(amount: Decimal, unit: MoneyUnit, opts: { sign?: boolean } = {}): string {
  const parsed = DECIMAL_RE.exec(amount.trim());
  if (!parsed) return amount;
  const [, minus, whole, fraction = ""] = parsed;
  const shift = SHIFT[unit.suffix];
  const padded = whole.padStart(shift + 1, "0");
  const cut = padded.length - shift;
  const tail = padded.slice(cut) + fraction;
  const rounded = roundDecimal(tail === "" ? padded.slice(0, cut) : `${padded.slice(0, cut)}.${tail}`, unit.digits);
  const [intPart, fracPart = ""] = rounded.split(".");
  const grouped = intPart.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const text = unit.digits > 0 ? `${grouped},${fracPart.padEnd(unit.digits, "0")}` : grouped;
  if (!/[1-9]/.test(text)) return text;
  if (minus === "-") return `−${text}`;
  return opts.sign ? `+${text}` : text;
}

export function formatInUnit(amount: Decimal, unit: MoneyUnit, opts: { sign?: boolean } = {}): string {
  return `${formatNumberInUnit(amount, unit, opts)}${NBSP}${unit.suffix.replace(" ", NBSP)}`;
}
