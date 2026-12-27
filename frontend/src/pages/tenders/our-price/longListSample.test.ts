import { describe, expect, it } from "vitest";

import { ourPriceLineFixture, ourPriceParamFixture } from "@/test/fixtures";
import type { OurPriceLine } from "@/types/domain";

import { widthSample } from "./longListSample";

/** 201 строка: двести обычных (вариант `common`) и одна особая, в середине списка. */
function picked(common: (i: number) => Partial<OurPriceLine>, special: Partial<OurPriceLine>): boolean {
  const lines = Array.from({ length: 200 }, (_, i) =>
    ourPriceLineFixture({ position_item_id: 1000 + i, ...common(i) })
  );
  lines.splice(100, 0, ourPriceLineFixture({ position_item_id: 1, ...common(0), ...special }));
  return widthSample(lines, "net", "Класс 2", new Map()).some((line) => line.position_item_id === 1);
}

describe("образец ширины длинного списка: берётся написанное в ячейке", () => {
  it("разница — процент, а не сумма", () => {
    expect(picked((i) => ({ to_lowest_pct: `${1000 + i * 40}` }), { to_lowest_pct: "99800" })).toBe(true);
  });

  it("параметры — видимые три, а не все", () => {
    const hidden = (i: number) =>
      Array.from({ length: 12 }, (_, n) =>
        ourPriceParamFixture({ parameter_id: 100 + n, name: `Свойство ${"я".repeat(i % 20)}`, value: "х" })
      );
    const short = (i: number) => [ourPriceParamFixture({ name: "А", value: "б" }), ...hidden(0).slice(0, 2), ...hidden(i)];
    expect(
      picked((i) => ({ params: short(i) }), {
        params: [ourPriceParamFixture({ name: "Очень длинное название параметра строки", value: "значение" })],
      })
    ).toBe(true);
  });

  it("объём — округлённый, а не как пришёл", () => {
    expect(
      picked((i) => ({ quantity: `1.${"0".repeat(20 + (i % 10))}` }), { quantity: "123456789" })
    ).toBe(true);
  });

  it("подпись состояния", () => {
    expect(
      picked(() => ({ state: "no_history", no_history_reason: "excluded", position: null }), {
        state: "no_history",
        no_history_reason: "composite",
        composite_parameter: { id: 1, name: "Очень длинное название составного параметра" },
        position: null,
      } as Partial<OurPriceLine>)
    ).toBe(true);
  });

  it("ступень системы с числом договоров", () => {
    expect(
      picked(() => ({ kind: "system", rung: null }), {
        rung: { level: "v", scope: "all", auto: true, threshold_met: true },
      })
    ).toBe(true);
  });
});
