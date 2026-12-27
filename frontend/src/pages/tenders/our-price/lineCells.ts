import { compareDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import type { LineParam, OurPriceLine, ParamsBasis } from "@/types/domain";

import {
  absDecimal,
  comparedKpPrice,
  comparedUnit,
  formatCellPrice,
  formatPct,
  formatQuantity,
  formatShort,
  formatUnitPrice,
  pick,
  type VatView,
} from "./money";
import { aboveValue, belowValue, noneValue } from "./offerTableModel";
import {
  agreedCaption,
  ALL_CLASSES_LABEL,
  contractsShort,
  forkRange,
  lineStateLabel,
  lumpCaption,
  RUNG_LEVEL_LABEL,
  RUNG_MANUAL_INACTIVE_TAG,
  RUNG_MANUAL_TAG,
  TARGET_MARK,
  workRungCaption,
} from "./ourPriceCopy";
import { PARAMS_COPY, paramText, tableNote } from "./paramsCopy";

/** Сколько параметров видно до «подробнее» (спека параметров варианта §2.7). */
export const VISIBLE_PARAMS = 3;

/** Подпись ступени «вариант · Класс 2 · 3 дог.» кусками; у строки без ступени пусто. */
function rungParts(line: OurPriceLine, rateClass: string): string[] {
  // Работа на лестнице аналогов: ступень и число аналогов, класс объекта в подписи не нужен.
  if (line.work_rung !== null) {
    const caption = workRungCaption(line);
    return caption === null ? [] : caption.split(" · ");
  }
  const rung = line.rung;
  if (rung === null) return [];
  const contracts = line.rungs.find((r) => r.level === rung.level && r.scope === rung.scope)?.contracts;
  return [
    RUNG_LEVEL_LABEL[rung.level],
    rung.scope === "cls" ? rateClass : ALL_CLASSES_LABEL,
    contracts === undefined ? null : contractsShort(contracts),
  ].filter((part): part is string => part !== null);
}

/** Видимые без раскрытия параметры строки одной строкой. */
function paramsText(params: LineParam[], basis: ParamsBasis | null): string {
  const shown = params
    .slice(0, VISIBLE_PARAMS)
    .map((p) => `${p.name}: ${paramText(p)} ${tableNote(p, basis) ?? ""}`)
    .join("; ");
  const hidden = params.length - VISIBLE_PARAMS;
  return hidden > 0 ? `${shown} ${PARAMS_COPY.more(hidden)}` : shown;
}

/**
 * Что пишут ячейки строки КП. Один источник и для самой строки, и для подбора ширин длинного списка:
 * `null` — ячейка пуста или стоит прочерк.
 */
export function lineCells(line: OurPriceLine, vat: VatView, rateClass: string) {
  const noPrice = line.state === "no_price";
  // Строка без цены: «0» из ответа — не цена, суммы у неё нет.
  const total = noPrice ? null : pick(line.kp.total, vat);
  const price = noPrice ? null : comparedKpPrice(line, vat);
  const lowest = pick(line.lowest?.value ?? null, vat);
  // Нет показанной цены (база НДС неизвестна) — метки нет, а не прочерк: решение от вида не зависит.
  const agreed = line.agreed === null ? null : pick(line.agreed, vat);
  const diff = pick(line.to_lowest, vat);
  const comparable = line.state === "comparable";
  const pct = comparable ? line.to_lowest_pct : null;
  const min = pick(line.range?.min ?? null, vat);
  const max = pick(line.range?.max ?? null, vat);
  const above = aboveValue(line, vat);
  const below = belowValue(line, vat);
  const none = noPrice ? null : noneValue(line, vat);
  const unit = comparedUnit(line);
  const manual = line.manual_rung;
  const fork =
    min !== null && max !== null && compareDecimalStrings(min, max) !== 0
      ? forkRange(formatCellPrice(min), formatCellPrice(max))
      : null;

  return {
    noPrice,
    comparable,
    pct,
    agreed,
    diff,
    values: { total, price, lowest, above, below, none },
    total: total === null ? null : formatShort(total),
    price: price === null ? null : formatCellPrice(price),
    priceUnit: price === null ? null : unit,
    lowest: lowest === null ? null : formatCellPrice(lowest),
    lowestUnit: lowest !== null && line.kind === "system" ? unit : null,
    targetMark: line.target_kind === null ? null : (TARGET_MARK[line.target_kind] ?? null),
    allClasses: line.lowest?.from_all_classes === true ? ALL_CLASSES_LABEL : null,
    agreedMark: agreed === null ? null : agreedCaption(formatUnitPrice(agreed)),
    label: lineStateLabel(line),
    rung: rungParts(line, rateClass),
    manualMark: manual === null ? null : manual.active ? RUNG_MANUAL_TAG : RUNG_MANUAL_INACTIVE_TAG,
    fork: fork === null ? null : line.kind === "system" ? `${fork} ${unit ?? ""}` : fork,
    lumpCaption: line.state === "lump_sum" && line.lump !== null ? lumpCaption(line.lump) : null,
    toOurs: pct !== null ? formatPct(pct) : diff === null ? null : formatShort(diff, { plus: true }),
    above: above === null ? null : formatShort(above, { plus: true }),
    below: below === null ? null : formatShort(`-${absDecimal(below)}`),
    none: none === null ? null : formatShort(none),
    quantity:
      line.quantity === null
        ? null
        : `${formatQuantity(roundDecimal(line.quantity, 2))}${line.unit === null ? "" : ` ${line.unit}`}`,
    params: paramsText(line.params, line.params_basis),
  };
}
