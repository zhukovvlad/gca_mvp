import { compareDecimalStrings } from "@/lib/decimal";
import type { OurPriceLine } from "@/types/domain";

/** Фильтр строк разбора; плитки разбора — его переключатели (спека 4а §2.14). */
export type OfferFilter =
  | "all"
  | "above_lowest"
  | "above_freshest"
  | "below_lowest"
  | "unit_mismatch"
  | "not_comparable";

/** Строка лежит в разделе, который сравнён целиком: её отклонение — только для справки. */
export function isInComparedSection(line: OurPriceLine): boolean {
  return line.section?.compared === true;
}

/**
 * Состав фильтра задаёт состояние строки, а не пустота полей: у `unit_mismatch`
 * `over_lowest` и `below` по контракту пусты, но и заполненными они в «выше» и «ниже»
 * не входят — разница от единицы учёта, а не от цены (спека 4а §2.8). «Выше самых свежих» —
 * только у строки с самой свежей расценкой: без неё `over_freshest = null`, не ноль.
 */
export function matchesFilter(line: OurPriceLine, filter: OfferFilter): boolean {
  // Строка сравнённого раздела ни в один отбор не входит: в итогах стоит раздел, а не она.
  if (filter !== "all" && isInComparedSection(line)) return false;
  switch (filter) {
    case "all":
      return true;
    case "above_lowest":
      return (
        line.state === "comparable" &&
        line.over_lowest !== null &&
        compareDecimalStrings(line.over_lowest.net, "0") === 1
      );
    case "above_freshest":
      return (
        line.state === "comparable" &&
        line.over_freshest !== null &&
        compareDecimalStrings(line.over_freshest.net, "0") === 1
      );
    case "below_lowest":
      return line.state === "comparable" && line.below !== null;
    case "unit_mismatch":
      return line.state === "unit_mismatch";
    case "not_comparable":
      return line.state !== "comparable" && line.state !== "unit_mismatch";
  }
}

/** Строки без цены в КП на странице участника: показывать все, скрыть их или оставить только их. */
export type NoPriceMode = "show" | "hide" | "only";

/** Видимость строки при выбранном режиме; суммы уровней от режима не зависят. */
export function matchesNoPriceMode(line: OurPriceLine, mode: NoPriceMode): boolean {
  switch (mode) {
    case "show":
      return true;
    case "hide":
      return line.state !== "no_price";
    case "only":
      return line.state === "no_price";
  }
}
