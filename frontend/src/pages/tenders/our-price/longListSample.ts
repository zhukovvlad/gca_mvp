import type { OurPriceLine } from "@/types/domain";

import {
  absDecimal,
  comparedKpPrice,
  comparedUnit,
  formatCellPrice,
  formatShort,
  formatUnitPrice,
  pick,
  type VatView,
} from "./money";
import { agreedCaption, forkRange, lumpCaption, TARGET_MARK, workRungCaption } from "./ourPriceCopy";
import { aboveValue, belowValue, noneValue } from "./offerTableModel";

/** Сколько самых длинных написаний каждой колонки берётся в образец. */
const LONGEST = 8;

/** Показанное в колонках строки: по нему таблица считает ширины. */
function texts(line: OurPriceLine, vat: VatView, path: string): string[] {
  const short = (value: string | null) => (value === null ? "" : formatShort(value));
  const cell = (value: string | null) => (value === null ? "" : formatCellPrice(value));
  const price = comparedKpPrice(line, vat);
  const agreed = pick(line.agreed, vat);
  const min = pick(line.range?.min ?? null, vat);
  const max = pick(line.range?.max ?? null, vat);
  const below = belowValue(line, vat);
  return [
    line.title,
    path,
    `${line.quantity ?? ""} ${line.unit ?? ""} ${line.family ?? ""}`,
    JSON.stringify(line.params ?? null),
    short(pick(line.kp.total, vat)),
    cell(price),
    price === null ? "" : (comparedUnit(line) ?? ""),
    cell(pick(line.lowest?.value ?? null, vat)),
    line.target_kind === null ? "" : (TARGET_MARK[line.target_kind] ?? ""),
    agreed === null ? "" : agreedCaption(formatUnitPrice(agreed)),
    `${workRungCaption(line) ?? ""}${line.manual_rung === null ? "" : "*"}`,
    min === null || max === null ? "" : forkRange(formatCellPrice(min), formatCellPrice(max)),
    line.lump === null ? "" : lumpCaption(line.lump),
    short(pick(line.to_lowest, vat)),
    short(aboveValue(line, vat)),
    below === null ? "" : formatShort(`-${absDecimal(below)}`),
    short(noneValue(line, vat)),
  ];
}

/**
 * Строки, по которым браузер подбирает колонки длинного списка: самые длинные написания каждого
 * содержимого. Ширина колонки при автоматической раскладке — это максимум по строкам, поэтому остальные
 * её не меняют. Цифры одной ширины, и числа различаются только написанием: «млн» шире или уже «тыс».
 */
export function widthSample(lines: OurPriceLine[], vat: VatView, paths: ReadonlyMap<number, string>): OurPriceLine[] {
  const shapes: Map<string, OurPriceLine>[] = [];
  for (const line of lines) {
    texts(line, vat, paths.get(line.position_item_id) ?? "").forEach((text, column) => {
      (shapes[column] ??= new Map()).set(text.replace(/\d/g, "0"), line);
    });
  }
  const picked = new Set<OurPriceLine>();
  for (const column of shapes) {
    [...column]
      .sort(([a], [b]) => b.length - a.length)
      .slice(0, LONGEST)
      .forEach(([, line]) => picked.add(line));
  }
  return [...picked];
}
