import { formatDecimalMoney } from "@/lib/format";
import type { WorkPriceMonth } from "@/types/domain";

const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/**
 * Цена из ответа сервера как строка, без арифметики над ней: до 100 — с копейками, от 100 — целые рубли
 * (как `rub()` макета); округляется строкой, а не числом.
 */
export function rub(value: string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const small = /^-?\d{1,2}(\.|$)/.test(value.trim());
  const text = formatDecimalMoney(value, "", small ? 2 : 0);
  return small ? text : text.replace(/,00$/, "");
}

/** `2026-03` → «мар 2026»; не месяц — как есть. */
export function monthLabel(month: WorkPriceMonth | null): string {
  if (month === null) return "—";
  const parsed = /^(\d{4})-(\d{2})$/.exec(month);
  if (!parsed) return month;
  const name = MONTHS[Number(parsed[2]) - 1];
  return name === undefined ? month : `${name} ${parsed[1]}`;
}

/** Период цен: «мар 2024 – сен 2026»; один месяц — один раз; нет договоров с периодом — прочерк. */
export function periodLabel(period: { from: WorkPriceMonth | null; to: WorkPriceMonth | null }): string {
  if (period.from === null && period.to === null) return "—";
  const from = monthLabel(period.from);
  const to = monthLabel(period.to);
  return from === to ? from : `${from} – ${to}`;
}

/** Число с разрядами для счётчиков. */
export function count(n: number): string {
  return n.toLocaleString("ru-RU");
}

const NBSP = "\u00a0";

/** Объём из ответа как есть, без лишних нулей: «120,5», «1 250»; не число — как пришло. */
export function quantityLabel(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const parsed = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!parsed) return value;
  const [, sign, whole, fraction = ""] = parsed;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const trimmed = fraction.replace(/0+$/, "");
  return `${sign}${grouped}${trimmed === "" ? "" : `,${trimmed}`}`;
}

/** «в 2,4 раза»: отношение к медиане одним знаком после запятой; целое — без дроби. */
export function timesLabel(ratio: number): string {
  const rounded = Math.round(ratio * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(".", ",");
}

/** Отклонение договора процентом со знаком: «+4 %», «−12 %», «0 %»; `null` — прочерк. Не деньги. */
export function deviationLabel(deviation: string | null): string {
  if (deviation === null) return "—";
  const n = Number(deviation);
  if (!Number.isFinite(n)) return "—";
  const percent = Math.round(Math.abs(n) * 100);
  const sign = percent === 0 ? "" : n > 0 ? "+" : "\u2212";
  return `${sign}${percent}${NBSP}%`;
}
