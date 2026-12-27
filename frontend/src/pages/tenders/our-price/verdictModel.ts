import { compareDecimalStrings } from "@/lib/decimal";
import { formatDecimalMoney, roundDecimal } from "@/lib/format";
import type { Decimal, OurPriceOffer, OurPriceParticipant } from "@/types/domain";

import { absDecimal, formatMoney, pick, shiftLeft, type VatView } from "./money";
import { contractsOfKind, emptyReasonOf, RANK_NONE, RANK_NO_KP } from "./ourPriceCopy";

const NBSP = " ";

/** Знак процента: `1` — плюс, `-1` — минус, `0` — ноль. */
export type PctSign = 1 | -1 | 0;

/**
 * Знак числа-строки сравнением с нулём, а не первым символом: `"0.0"` и `"-0.0"` — оба ноль
 * (сервер печатает `-0.0` для разницы меньше 0,05 %, спека §2.5). Неразбираемое — ноль: тона нет.
 */
export function pctSign(text: string): PctSign {
  return compareDecimalStrings(text, "0") ?? 0;
}

export interface Verdict {
  /** «дороже» / «ниже» / «на уровне» / «разница»; `null` — слова нет. */
  word: string | null;
  sign: PctSign;
  tone: "up" | "down" | null;
}

const NO_VERDICT: Verdict = { word: null, sign: 0, tone: null };

/**
 * Слово, знак и цвет вывода по паре «процент и сумма»: одно правило для вывода КП, строки участника,
 * ячейки и панели. `kpPositive: false` — сумма статьи в КП не больше нуля: ни процента, ни цвета.
 */
export function verdictOf(pct: string | null, amount: Decimal | null, opts: { kpPositive?: boolean } = {}): Verdict {
  const amountSign = amount === null ? 0 : pctSign(amount);
  if (opts.kpPositive === false) return { ...NO_VERDICT, sign: amountSign };
  if (pct === null) return amount === null ? NO_VERDICT : { word: "разница", sign: amountSign, tone: null };
  const sign = pctSign(pct);
  if (sign === 0) return { word: "на уровне", sign, tone: null };
  return sign > 0 ? { word: "дороже", sign, tone: "up" } : { word: "ниже", sign, tone: "down" };
}

/**
 * Ступень заливки ячейки: только вне вилки, по модулю процента к нижней границе. Выше — от 5, 25 и 75 %,
 * ниже — от 5 и 25 %.
 */
export function heatStep(wholePct: string | null, side: "above" | "below" | "inside"): 0 | 1 | 2 | 3 {
  if (wholePct === null || side === "inside") return 0;
  const magnitude = absDecimal(wholePct.trim());
  const from = (limit: string) => compareDecimalStrings(magnitude, limit) !== -1;
  if (side === "above" && from("75")) return 3;
  if (from("25")) return 2;
  return from("5") ? 1 : 0;
}

/**
 * Какая из четырёх «карточек» ответа показывается (спека §2.4): по полям, без расчёта.
 * `historyCount` — число точек истории с ценой за м² (договоров, которые видны на шкале).
 */
export type VerdictKind =
  | { kind: "pct"; pct: string; sign: PctSign }
  | { kind: "no_pct"; reason: "median_not_positive" }
  | { kind: "no_per_sqm"; reason: "no_area" | "unknown_vat_base" | "no_estimate" | null }
  | { kind: "no_median"; why: "no_history" | "no_class" };

export function verdictKind(participant: OurPriceParticipant, historyCount: number): VerdictKind {
  if (participant.per_sqm === null) return { kind: "no_per_sqm", reason: emptyReasonOf(participant) };
  if (participant.class_median_per_sqm === null) {
    return { kind: "no_median", why: historyCount === 0 ? "no_history" : "no_class" };
  }
  const pct = participant.class_median_pct;
  if (pct === null) return { kind: "no_pct", reason: "median_not_positive" };
  return { kind: "pct", pct, sign: pctSign(pct) };
}

/** Модуль процента для крупного числа: «10.0» → «10,0», разряды неразрывным пробелом, знак не печатается. */
export function pctDigits(text: string): string {
  const [whole, fraction] = text.trim().replace(/^[-+]/, "").split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return fraction === undefined ? grouped : `${grouped},${fraction}`;
}

/** Тон текста по знаку собственной суммы: плюс — рост, минус — снижение, ноль — без тона. Единое место для карточки и таблицы. */
export const SIGN_TEXT_CLASS: Record<PctSign, string> = { 1: "text-delta-up", [-1]: "text-delta-down", 0: "" };

/** Знак числа так, как его печатает карточка: плюс и минус (U+2212), ноль — без знака. */
export function signMark(sign: PctSign): string {
  return sign > 0 ? "+" : sign < 0 ? "−" : "";
}

/**
 * Разница «на весь объект» со знаком в «млн / млрд ₽» (образец — `formatMillionsVat`): сдвиг запятой и
 * округление строкой. Ноль — «0 ₽»; меньше миллиона — рублями, чтобы не печатать «0,00 млн» у ненулевой суммы.
 */
export function formatWholeSigned(value: Decimal): string {
  return compactMoney(value, true);
}

/** Та же печать без знака «+» (суммы частей и групп): отрицательное по-прежнему с «−», ноль — «0 ₽». */
export function formatCompact(value: Decimal): string {
  return compactMoney(value, false);
}

function compactMoney(value: Decimal, plus: boolean): string {
  const sign = pctSign(value);
  if (sign === 0) return `0${NBSP}₽`;
  const mark = sign > 0 ? (plus ? "+" : "") : "−";
  const magnitude = absDecimal(value.trim());
  if (compareDecimalStrings(magnitude, "1000000000") !== -1) {
    return `${mark}${formatDecimalMoney(shiftLeft(magnitude, 9), "", 2)}${NBSP}млрд${NBSP}₽`;
  }
  if (compareDecimalStrings(magnitude, "1000000") !== -1) {
    return `${mark}${formatDecimalMoney(shiftLeft(magnitude, 6), "", 2)}${NBSP}млн${NBSP}₽`;
  }
  return `${mark}${formatMoney(magnitude)}`;
}

/** Цена, округлённая до рубля, с неразрывными разрядами: подпись на шкале («144 049»). */
export function formatRubles(value: Decimal): string {
  const rounded = roundDecimal(value.trim(), 0);
  const parsed = /^(-?)(\d+)(?:\.\d+)?$/.exec(rounded);
  if (parsed === null) return rounded;
  return `${parsed[1]}${parsed[2].replace(/\B(?=(\d{3})+(?!\d))/g, NBSP)}`;
}

/** «Вровень»: равны до копейки — по округлённым строкам, одно правило для ранга и для отметки на шкале. */
export function equalToKopeck(a: Decimal, b: Decimal): boolean {
  return compareDecimalStrings(roundDecimal(a.trim(), 2), roundDecimal(b.trim(), 2)) === 0;
}

/**
 * Ранг КП среди цен договоров: строго дешевле КП, вровень (до копейки) и дороже. «Вровень» решается на
 * округлённых до копейки строках, остальное — полным сравнением: «ниже всех» бывает только при
 * `less === 0 && equal === 0`. Арифметики над деньгами нет.
 */
export function rankCounts(kp: Decimal, history: Decimal[]): { less: number; equal: number; more: number } {
  let less = 0;
  let equal = 0;
  let more = 0;
  for (const value of history) {
    if (equalToKopeck(value, kp)) equal += 1;
    else if (compareDecimalStrings(value, kp) === -1) less += 1;
    else more += 1;
  }
  return { less, equal, more };
}

export interface Segment {
  text: string;
  bold?: boolean;
}

/** Строка ранга карточки, кусками: жирные числа печатает компонент. `counts` — `null`, когда у КП нет цены за м². */
export function rankSegments(counts: { less: number; equal: number; more: number } | null, total: number): Segment[] {
  if (total === 0) return [{ text: RANK_NONE }];
  if (counts === null) return [{ text: `${RANK_NO_KP} ` }, { text: String(total), bold: true }];
  const { less, equal, more } = counts;
  const tail = { text: ` ${contractsOfKind(total)}` };
  if (equal > 0) {
    const items: Array<{ label: string; n: number }> = [];
    if (less > 0) items.push({ label: "дороже", n: less });
    items.push({ label: "вровень с", n: equal });
    if (more > 0) items.push({ label: "дешевле", n: more });
    const out: Segment[] = [{ text: "КП " }];
    items.forEach((item, i) => {
      const joint = i === 0 ? "" : i === items.length - 1 ? " и " : ", ";
      out.push({ text: `${joint}${item.label} ` }, { text: String(item.n), bold: true });
    });
    out.push({ text: ` из ${total}` }, tail);
    return out;
  }
  if (less === 0) return [{ text: "КП ниже " }, { text: `всех ${total}`, bold: true }, tail];
  return [{ text: "КП дороже " }, { text: less === total ? `всех ${total}` : `${less} из ${total}`, bold: true }, tail];
}

export interface HistoryPoint {
  id: number;
  object: string;
  year: number;
  rateClass: string;
  sameClass: boolean;
  value: Decimal;
}

/** Договоры истории с ценой за м² в данном виде, по возрастанию цены; договор без цены точки не даёт. */
export function historyPoints(offer: OurPriceOffer, view: VatView): HistoryPoint[] {
  const classId = offer.tender.rate_class.id;
  return offer.history.contracts
    .flatMap((contract): HistoryPoint[] => {
      const value = pick(offer.history.per_sqm.find((row) => row.contract_id === contract.id) ?? null, view);
      if (value === null) return [];
      return [
        {
          id: contract.id,
          object: contract.object_title,
          year: contract.year,
          rateClass: contract.rate_class.title,
          sameClass: contract.rate_class.id === classId,
          value,
        },
      ];
    })
    .sort((a, b) => compareDecimalStrings(a.value, b.value) ?? 0);
}
