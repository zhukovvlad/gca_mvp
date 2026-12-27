import { compareDecimalStrings } from "@/lib/decimal";
import { formatDecimalMoney, roundDecimal } from "@/lib/format";
import type { Decimal, MoneyPair, OurPriceLine } from "@/types/domain";

import { PER_SQM_UNIT, SUB_KOPECK_LABEL } from "./ourPriceCopy";

/** Вид денег на экране: нетто либо в ставке КП (`shown`). */
export type VatView = "net" | "shown";

/** Знаков после запятой у денег на экране: сервер отдаёт ставки и ₽/м² без округления (спека 4а §2.9). */
const MONEY_DIGITS = 2;

/**
 * Деньги на экране: не больше двух знаков после запятой, округление строкой (половина вверх).
 * Единственный путь печати денежного значения на экранах «Против нашей цены»: сравнения,
 * цвета и сортировка идут по полным строкам сервера, а не по тому, что напечатано.
 */
export function formatMoney(value: Decimal | null | undefined, currency = "₽"): string {
  return formatDecimalMoney(value, currency, MONEY_DIGITS);
}

/** Знаков после запятой у объёма: как формат `#,##0.###` в книге файла подрядчику. */
const QUANTITY_DIGITS = 3;

/**
 * Объём строки на экране: до трёх знаков после запятой, без хвостовых нулей, разряды неразрывным
 * пробелом, запятая. Это печать книги (`#,##0.###`), а не денег: «0.001» не должно стать «0,00».
 * Округление строкой (половина вверх), `Number` не участвует; неразбираемое отдаётся как есть.
 */
export function formatQuantity(value: Decimal): string {
  const rounded = roundDecimal(value.trim(), QUANTITY_DIGITS);
  const parsed = /^(-?)(\d+)(?:\.(\d+))?$/.exec(rounded);
  if (!parsed) return rounded;
  const [, sign, whole, fraction = ""] = parsed;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, String.fromCharCode(160));
  const tail = fraction.replace(/0+$/, "");
  const zero = /^0*$/.test(whole) && tail === "";
  return `${zero ? "" : sign}${grouped}${tail === "" ? "" : `,${tail}`}`;
}

/**
 * Выбирает готовое поле пары — арифметики над деньгами на клиенте нет: нетто и
 * «в ставке КП» посчитал сервер (спека 4а §2.9). `null` — пары нет или база НДС
 * неизвестна (`shown = null`).
 */
export function pick(pair: MoneyPair | null, view: VatView): Decimal | null {
  if (pair === null) return null;
  return view === "net" ? pair.net : pair.shown;
}

/**
 * Подписанная разница рублями: знак печатается явно («+» / «−»), ноль без знака.
 * Знак читается по строке, арифметики нет.
 */
export function formatSigned(value: Decimal): string {
  const text = formatMoney(value);
  if (text.startsWith("-")) return `−${text.slice(1)}`;
  return /^0([.,]0+)?\s/.test(text) ? text : `+${text}`;
}

/**
 * Сумма «ниже всего, что платили» со знаком «−»: та же типографика, что у «дороже».
 * Сервер отдаёт её отрицательной; знак берётся от модуля, поэтому функция не зависит
 * от знака входа. Ноль знака не получает. Арифметики нет.
 */
export function formatBelow(value: Decimal): string {
  const magnitude = absDecimal(value);
  return compareDecimalStrings(magnitude, "0") === 0 ? formatSigned(magnitude) : formatSigned(`-${magnitude}`);
}

/** Модуль подписанной суммы: строка без ведущего «-», арифметики нет. */
export function absDecimal(value: Decimal): Decimal {
  return value.startsWith("-") ? value.slice(1) : value;
}

/**
 * Цена за единицу без знака валюты. Положительная цена меньше копейки печатается
 * «< 0,01»: «0,00» читался бы как «цены нет». Сравнение — по строке, арифметики нет.
 */
export function formatUnitPrice(value: Decimal): string {
  const positive = compareDecimalStrings(value, "0") === 1;
  const underKopeck = compareDecimalStrings(value, "0.01") === -1;
  return positive && underKopeck ? SUB_KOPECK_LABEL : formatMoney(value, "");
}

/** Цена за единицу в таблице: от тысячи — целыми рублями, меньше — с копейками и «< 0,01». */
export function formatCellPrice(value: Decimal): string {
  return compareDecimalStrings(absDecimal(value), "1000") === -1 ? formatUnitPrice(value) : formatPrice(value);
}

/** Подсказка с полной величиной — только когда `formatCellPrice` убрал копейки. */
export function cellPriceTitle(value: Decimal): string | undefined {
  const full = formatUnitPrice(value);
  return formatCellPrice(value) === full ? undefined : full;
}

/** Подпись цены за единицу измерения строки: «₽/м3»; без единицы — просто «₽». */
export function priceUnitLabel(unit: string | null): string {
  return unit === null ? "₽" : `₽/${unit}`;
}

/**
 * Единица сравниваемой цены КП строки. У системы цена за комплекс с вилкой договоров в ₽/м² глазом
 * не сравнивается, поэтому сравнивается цена группы за м² объекта (спека 4а §2.8).
 */
export function comparedUnit(line: OurPriceLine): string {
  return line.kind === "system" ? PER_SQM_UNIT : priceUnitLabel(line.unit);
}

/** Сравниваемая цена КП строки в выбранном виде: у системы — цена группы за м², без группы — `null`. */
export function comparedKpPrice(line: OurPriceLine, vat: VatView): Decimal | null {
  return line.kind === "system"
    ? pick(line.group?.kp_per_sqm ?? null, vat)
    : pick(line.kp.unit_price, vat);
}

/** Десятичная строка, сдвинутая точкой влево на `places` знаков: делит на 10^places без числа. */
export function shiftLeft(value: Decimal, places: number): Decimal {
  const parsed = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (parsed === null) return value;
  const digits = parsed[1].padStart(places + 1, "0");
  const cut = digits.length - places;
  return `${digits.slice(0, cut)}.${digits.slice(cut)}${parsed[2] ?? ""}`;
}

/** Модуль числа-строки с ровно `digits` знаками после запятой и разрядами неразрывным пробелом. */
function fixed(magnitude: Decimal, digits: number): string {
  const [whole, fraction = ""] = roundDecimal(magnitude, digits).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return digits === 0 ? grouped : `${grouped},${fraction.padEnd(digits, "0")}`;
}

function signOf(value: Decimal, plus: boolean): string {
  const sign = compareDecimalStrings(value, "0");
  return sign === 1 ? (plus ? "+" : "") : sign === -1 ? "−" : "";
}

/** Цена за м² на экране этапа: от тысячи — целыми рублями, меньше — с копейками. */
export function formatPrice(value: Decimal): string {
  const magnitude = absDecimal(value.trim());
  return `${signOf(value, false)}${fixed(magnitude, compareDecimalStrings(magnitude, "1000") === -1 ? 2 : 0)}`;
}

const TIERS = [
  { from: "1000000000", places: 9, unit: "млрд" },
  { from: "1000000", places: 6, unit: "млн" },
  { from: "1000", places: 3, unit: "тыс" },
];

/**
 * Сумма коротко, три значащие цифры: «872 млн», «46,8 млн», «3,85 млрд». `sum` — сама сумма КП:
 * миллиарды всегда с двумя знаками. Полная величина остаётся в подсказке у числа.
 */
export function formatShort(value: Decimal, options: { plus?: boolean; sum?: boolean } = {}): string {
  const magnitude = absDecimal(value.trim());
  const mark = signOf(value, options.plus === true);
  const tier = TIERS.find((t) => compareDecimalStrings(magnitude, t.from) !== -1);
  if (tier === undefined) return `${mark}${fixed(magnitude, 0)}`;
  const scaled = shiftLeft(magnitude, tier.places);
  let digits =
    compareDecimalStrings(scaled, "100") !== -1 ? 0 : compareDecimalStrings(scaled, "10") !== -1 ? 1 : 2;
  if (options.sum && tier.places === 9) digits = 2;
  return `${mark}${fixed(scaled, digits)}\u00A0${tier.unit}`;
}

/** Процент со знаком: «+28,6 %», «−5,7 %», «0,0 %»; от ста — без дробной части. */
export function formatPct(pct: string): string {
  const magnitude = absDecimal(pct.trim());
  const zero = compareDecimalStrings(magnitude, "0") === 0;
  const digits = compareDecimalStrings(magnitude, "100") === -1 ? 1 : 0;
  return `${zero ? "" : signOf(pct, true)}${fixed(magnitude, digits)}\u00A0%`;
}
