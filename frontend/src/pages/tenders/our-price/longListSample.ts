import type { OurPriceLine } from "@/types/domain";

import { lineCells } from "./lineCells";
import type { VatView } from "./money";

/** Сколько самых длинных написаний каждой колонки берётся в образец. */
const LONGEST = 8;

/** Написанное в строке, по куску на каждый блок ячейки: по нему таблица считает ширины. */
function texts(line: OurPriceLine, vat: VatView, rateClass: string, path: string): string[] {
  const cells = lineCells(line, vat, rateClass);
  return [
    line.title,
    path,
    [cells.quantity, line.family].filter((part) => part !== null).join(" · "),
    cells.params,
    cells.total,
    cells.price,
    cells.priceUnit,
    cells.lowest,
    cells.lowestUnit,
    cells.targetMark,
    cells.allClasses,
    cells.agreedMark,
    // Причина стоит плашкой, положение цены — меткой со значком: ширины у них свои.
    cells.comparable ? null : cells.label,
    cells.comparable && line.position !== null ? cells.label : null,
    [...cells.rung, cells.manualMark].filter((part) => part !== null).join(" · "),
    cells.fork,
    cells.lumpCaption,
    cells.toOurs,
    cells.above,
    cells.below,
    cells.none,
  ].map((text) => text ?? "");
}

/**
 * Строки, по которым браузер подбирает колонки длинного списка: самые длинные написания каждого
 * содержимого. Ширина колонки при автоматической раскладке — это максимум по строкам, поэтому остальные
 * её не меняют. Цифры одной ширины, и числа различаются только написанием. Длиннее — не всегда шире
 * («млн» и «тыс»), поэтому там, где слов в колонке немного, берётся самое длинное с каждым из них.
 */
export function widthSample(
  lines: OurPriceLine[],
  vat: VatView,
  rateClass: string,
  paths: ReadonlyMap<number, string>
): OurPriceLine[] {
  const shapes: Map<string, OurPriceLine>[] = [];
  for (const line of lines) {
    texts(line, vat, rateClass, paths.get(line.position_item_id) ?? "").forEach((text, column) => {
      (shapes[column] ??= new Map()).set(text.replace(/\d/g, "0"), line);
    });
  }
  const picked = new Set<OurPriceLine>();
  for (const column of shapes) {
    const longest = [...column].sort(([a], [b]) => b.length - a.length);
    longest.slice(0, LONGEST).forEach(([, line]) => picked.add(line));
    const words = new Map<string, OurPriceLine>();
    for (const [shape, line] of longest) {
      const key = shape.replace(/[0\s,+−-]/g, "");
      if (!words.has(key)) words.set(key, line);
    }
    if (words.size <= LONGEST) words.forEach((line) => picked.add(line));
  }
  return [...picked];
}
