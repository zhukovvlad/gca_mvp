/** Чтение карточки тендера для показа: ставки, порядок строк, подписи изменений. Деньги не складываются. */
import type { StagePlace } from "@/components/ui-domain/stagePlace";
import { compareDecimalStrings } from "@/lib/decimal";
import { formatDecimalMoney, roundDecimal } from "@/lib/format";
import { deltaUnit, formatInUnit, type MoneyUnit } from "@/lib/moneyUnit";
import type { Decimal, MoneyChange, MoneyPair, TenderCard, TenderCell, TenderParticipant } from "@/types/domain";

import { NO_PCT_BASE, NO_PCT_NO_AMOUNT, SAME_NET_PRICE, SAME_PRICE } from "./tenderCopy";

export type VatView = "net" | "gross";

export const pickView = (pair: MoneyPair, view: VatView): Decimal | null =>
  view === "net" ? pair.net : pair.shown;

function distinct(rates: (Decimal | null)[]): Decimal[] {
  return rates
    .reduce<Decimal[]>(
      (seen, rate) =>
        rate === null || seen.some((r) => compareDecimalStrings(r, rate) === 0) ? seen : [...seen, rate],
      [],
    )
    .sort((a, b) => compareDecimalStrings(a, b) ?? 0);
}

/** Известные ставки КП тендера без повторов; больше одной — ставки разные. */
export function knownRates(card: TenderCard): Decimal[] {
  return distinct(card.cells.filter((c) => c.kp_total !== null).map((c) => c.vat_rate));
}

export function stageRates(card: TenderCard, roundId: number): Decimal[] {
  return distinct(card.cells.filter((c) => c.round_id === roundId && c.kp_total !== null).map((c) => c.vat_rate));
}

export function defaultVatView(card: TenderCard): VatView {
  return knownRates(card).length > 1 ? "net" : "gross";
}

export function cellOf(card: TenderCard, roundId: number, packageId: number): TenderCell | undefined {
  return card.cells.find((c) => c.round_id === roundId && c.package_id === packageId);
}

/** Этапы участника, где есть КП со сметой: только их можно открыть и взять в свод. */
export function estimateCells(card: TenderCard, packageId: number): TenderCell[] {
  return card.cells.filter((c) => c.package_id === packageId && c.offer_id !== null && c.estimate_id !== null);
}

export function hasEstimates(card: TenderCard, roundId: number): boolean {
  return card.cells.some((c) => c.round_id === roundId && c.estimate_id !== null);
}

/** Этап, по которому стоят места: последний с КП, а без единой сметы — последний по номеру. */
export function rankedRound(card: TenderCard) {
  const byVerdict = card.rounds.find((r) => r.id === card.verdict?.round_id);
  if (byVerdict) return byVerdict;
  return [...card.rounds].sort((a, b) => a.stage_no - b.stage_no).at(-1);
}

/** Сколько КП этапа получили место. */
export const rankedCount = (card: TenderCard, roundId: number | undefined) =>
  card.cells.filter((c) => c.round_id === roundId && c.rank !== null).length;

/** Место участника на этапе (без номера этапа — на последнем с КП): число берётся из ячейки как есть. */
export function placeOf(card: TenderCard, packageId: number, roundId = rankedRound(card)?.id): StagePlace {
  const cell = roundId === undefined ? undefined : cellOf(card, roundId, packageId);
  return {
    stageNo: card.rounds.find((r) => r.id === roundId)?.stage_no ?? 0,
    ranked: rankedCount(card, roundId),
    rank: cell?.rank ?? null,
    hasOffer: cell !== undefined && cell.offer_id !== null && cell.estimate_id !== null,
  };
}

/** Этапы, по которым у имени в схеме стоят места: с файлом, до последнего с КП. */
export function placeRounds(card: TenderCard) {
  const lastStage = rankedRound(card)?.stage_no ?? 0;
  return card.rounds
    .filter((r) => r.stage_no <= lastStage && hasEstimates(card, r.id))
    .sort((a, b) => a.stage_no - b.stage_no);
}

export function orderedRows(card: TenderCard): {
  ranked: TenderParticipant[];
  unknownVat: TenderParticipant[];
  absent: TenderParticipant[];
} {
  const roundId = rankedRound(card)?.id;
  const ranked: TenderParticipant[] = [];
  const unknownVat: TenderParticipant[] = [];
  const absent: TenderParticipant[] = [];
  for (const participant of [...card.participants].sort((a, b) => a.no - b.no)) {
    const cell = roundId === undefined ? undefined : cellOf(card, roundId, participant.package_id);
    if (!cell || cell.offer_id === null || cell.estimate_id === null) absent.push(participant);
    else if (cell.kp_total === null) unknownVat.push(participant);
    else ranked.push(participant);
  }
  ranked.sort((a, b) => (a.final?.rank ?? Infinity) - (b.final?.rank ?? Infinity) || a.no - b.no);
  return { ranked, unknownVat, absent };
}

/** Подпись вместо нулевой разницы у равного места; `null` — место не первое. */
export function tieLabel(second: MoneyChange & { rank: number }, view: VatView): string | null {
  if (second.rank > 1) return null;
  if (view === "net") return SAME_PRICE;
  const shown = second.amount?.shown ?? null;
  return shown !== null && compareDecimalStrings(shown, "0") === 0 ? SAME_PRICE : SAME_NET_PRICE;
}

export type Tone = "up" | "down" | null;

export interface ShownChange {
  text: string;
  tone: Tone;
  /** Почему вместо процента рубли или прочерк. */
  reason: string | null;
  /** Точная разница, если показаны рубли. */
  exact: Decimal | null;
}

const toneOf = (value: Decimal): Tone => {
  const sign = compareDecimalStrings(value, "0");
  return sign === 1 ? "up" : sign === -1 ? "down" : null;
};

/** Процент строкой сервера: запятая, «−», у того, что округлилось до нуля, нет ни знака, ни цвета. */
export function formatPctValue(pct: string): { text: string; tone: Tone } {
  const rounded = roundDecimal(pct, 1);
  const [whole, fraction = ""] = rounded.replace(/^-/, "").split(".");
  const value = `${whole},${fraction.padEnd(1, "0")} %`;
  if (!/[1-9]/.test(value)) return { text: value, tone: null };
  return rounded.startsWith("-") ? { text: `−${value}`, tone: "down" } : { text: `+${value}`, tone: "up" };
}

/** Процент, а без положительной базы — разница в рублях своего вида; нет ни того ни другого — «—». */
export function describeChange(
  pct: string | null,
  amount: MoneyPair | null,
  view: VatView,
  unit: MoneyUnit,
): ShownChange {
  if (pct !== null) return { ...formatPctValue(pct), reason: null, exact: null };
  const value = amount === null ? null : pickView(amount, view);
  if (value === null) return { text: "—", tone: null, reason: NO_PCT_NO_AMOUNT, exact: null };
  return {
    text: formatInUnit(value, deltaUnit(value, unit), { sign: true }),
    tone: toneOf(value),
    reason: NO_PCT_BASE,
    exact: value,
  };
}

export const TONE_CLASS = { up: "text-delta-up", down: "text-delta-down" } as const;

/** Точная сумма до копеек; `view` называет, с налогом она или без. */
export function exactMoney(amount: Decimal, view?: VatView): string {
  const money = formatDecimalMoney(amount).replace(/^-/, "−");
  if (view === undefined) return money;
  return `${money} ${view === "net" ? "без НДС" : "с НДС"}`;
}
