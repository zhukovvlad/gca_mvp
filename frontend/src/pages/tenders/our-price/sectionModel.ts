/**
 * Модель строк-разделов разбора: какие из них показывать под корневой статьёй и при отборе. Деньги,
 * состояния и суммы приходят из ответа; здесь только выбор и знак.
 */
import { compareDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import type { Decimal, MoneyPair, OurPriceOffer, SectionKindView, SectionRowView } from "@/types/domain";

import { absDecimal, formatMoney, formatQuantity } from "./money";
import type { OfferFilter } from "./offerFilter";
import { formatCompact, formatRubles, formatWholeSigned } from "./verdictModel";

export { isInComparedSection } from "./offerFilter";

const positive = (pair: MoneyPair | null | undefined) =>
  pair != null && compareDecimalStrings(pair.net, "0") === 1;
const negative = (pair: MoneyPair | null | undefined) =>
  pair != null && compareDecimalStrings(pair.net, "0") === -1;

/**
 * Виден ли раздел (или остаток статьи) при отборе: такова ли его разница — целиком у сравнённого
 * раздела или хотя бы у одной строки у остальных. Всё это уже посчитано сервером в `lines_totals`.
 */
export function sectionMatchesFilter(row: SectionRowView, filter: OfferFilter): boolean {
  if (filter === "all") return true;
  const totals = row.lines_totals;
  if (totals === null) return false;
  switch (filter) {
    case "above_lowest":
      return positive(totals.over_lowest);
    case "above_freshest":
      return positive(totals.over_freshest);
    case "below_lowest":
      return totals.below_lines > 0 || negative(totals.below);
    case "unit_mismatch":
      return totals.unit_mismatch_lines > 0;
    case "not_comparable":
      return Object.values(totals.not_comparable.by_state).some((bucket) => bucket !== undefined && bucket.lines > 0);
  }
}

/** Раздел, объём которого складывается из строк: строки он не заменяет и в торге участвуют они. */
export function isRowsSection(row: SectionKindView): boolean {
  return row.volume_method === "rows";
}

/** Строки второго уровня под корневой статьёй, в порядке ответа; у «Нераспределённого» их нет. */
export function articleSectionRows(offer: OurPriceOffer, rootId: number | null): SectionRowView[] {
  if (rootId === null) return [];
  return (offer.section_rows ?? []).filter((row) => row.root_id === rootId);
}

/** Цена за единицу: крупная — до рубля, мелкая — с копейками. */
export function sectionPrice(value: Decimal): string {
  return compareDecimalStrings(absDecimal(value), "100") === -1 ? formatMoney(value, "") : formatRubles(value);
}

/** Объём раздела на экране — целыми кубами; мелкий, меньше десяти, — как пришёл. */
export function wholeQuantity(value: Decimal): string {
  return formatQuantity(compareDecimalStrings(absDecimal(value), "10") === -1 ? value : roundDecimal(value, 0));
}

/** Деньги колонок разницы в таблице с разделами — коротко, без знака валюты: «+30,24 млн». */
export function formatShortSum(value: Decimal, side: "above" | "below" | "none"): string {
  const magnitude = absDecimal(value);
  const negated = compareDecimalStrings(magnitude, "0") === 0 ? magnitude : `-${magnitude}`;
  const text =
    side === "none" ? formatCompact(value) : formatWholeSigned(side === "below" ? negated : value);
  return text.replace(/\s₽$/, "");
}
