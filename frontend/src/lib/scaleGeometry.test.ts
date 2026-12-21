import { describe, expect, it } from "vitest";

import {
  aroundMedianPosition,
  isFarFromMedian,
  outlierStep,
  isOutOfLogRange,
  logPosition,
  logRange,
  logTicks,
  tickLabel,
} from "./scaleGeometry";

describe("aroundMedianPosition: ось «договоры вокруг медианы» ⅓× … 3×", () => {
  it("медиана — середина, 3× и ⅓× — края, симметрично по логарифму", () => {
    expect(aroundMedianPosition(1)).toBe(50);
    expect(aroundMedianPosition(3)).toBeCloseTo(100, 9);
    expect(aroundMedianPosition(1 / 3)).toBeCloseTo(0, 9);
    expect(aroundMedianPosition(2) + aroundMedianPosition(0.5)).toBeCloseTo(100, 9);
  });

  it("за краем оси точка прижата к краю, а не уезжает", () => {
    expect(aroundMedianPosition(10)).toBe(100);
    expect(aroundMedianPosition(0.01)).toBe(0);
  });

  it("не число, ноль и отрицательное — середина, а не NaN", () => {
    for (const bad of [Number.NaN, 0, -2, Number.POSITIVE_INFINITY]) expect(aroundMedianPosition(bad)).toBe(50);
  });
});

describe("outlierStep", () => {
  it("2–3 раза в любую сторону — ступень 1, от 3 раз — ступень 2, остальное — без кольца", () => {
    expect([1, 1.99, 0.51].map(outlierStep)).toEqual([0, 0, 0]);
    expect([2, 2.4, 2.99, 0.5, 0.4].map(outlierStep)).toEqual([1, 1, 1, 1, 1]);
    expect([3, 3.5, 0.3333, 0.2].map(outlierStep)).toEqual([2, 2, 2, 2]);
    expect([0, -1, Number.NaN].map(outlierStep)).toEqual([0, 0, 0]);
  });
});

describe("isFarFromMedian", () => {
  it("далеко — строго больше чем в два раза в любую сторону", () => {
    expect(isFarFromMedian(2)).toBe(false);
    expect(isFarFromMedian(2.01)).toBe(true);
    expect(isFarFromMedian(0.5)).toBe(false);
    expect(isFarFromMedian(0.49)).toBe(true);
    expect(isFarFromMedian(1)).toBe(false);
  });
});

describe("логарифмическая ось карточки", () => {
  it("границы охватывают все значения с запасом; узкий набор расширяется вокруг середины", () => {
    const wide = logRange([1000, 2000, 8000]);
    expect(wide.lo).toBeLessThan(1000);
    expect(wide.hi).toBeGreaterThan(8000);
    const narrow = logRange([1000, 1010]);
    expect(narrow.hi / narrow.lo).toBeGreaterThanOrEqual(2.2);
    expect(Math.sqrt(narrow.lo * narrow.hi)).toBeCloseTo(Math.sqrt(1000 * 1010), 6);
  });

  it("мини-шкала с обрезкой: далёкий выброс остаётся за краем", () => {
    const values = [...Array.from({ length: 40 }, (_, i) => 1000 + i), 90000];
    const range = logRange(values, { trim: true });
    expect(isOutOfLogRange(90000, range)).toBe(true);
    expect(isOutOfLogRange(1010, range)).toBe(false);
    expect(logPosition(90000, range)).toBe(1);
  });

  it("положение — доля 0…1 по логарифму; не число и не больше нуля — левый край; пустой набор — ось 1…10", () => {
    const range = { lo: 100, hi: 10000 };
    expect(logPosition(1000, range)).toBeCloseTo(0.5, 9);
    expect(logPosition(0, range)).toBe(0);
    expect(logPosition(Number.NaN, range)).toBe(0);
    expect(logRange([])).toEqual({ lo: 1, hi: 10 });
    expect(logRange([0, -5, Number.NaN])).toEqual({ lo: 1, hi: 10 });
  });

  it("риски — круглые значения внутри оси, не больше восьми; подписи — тыс и млн", () => {
    const ticks = logTicks({ lo: 900, hi: 120000 });
    expect(ticks.length).toBeGreaterThan(2);
    expect(ticks.length).toBeLessThanOrEqual(8);
    expect(ticks.every((t) => t >= 900 && t <= 120000)).toBe(true);
    expect(tickLabel(20000)).toBe("20\u00a0тыс");
    expect(tickLabel(2_000_000)).toBe("2\u00a0млн");
    expect(tickLabel(500)).toBe("500");
  });

  it("узкая ось без трёх круглых рисок — пять рисок по логарифму, округлённых до старшего разряда", () => {
    const ticks = logTicks({ lo: 28000, hi: 95000 });
    expect(ticks).toEqual([30000, 40000, 50000, 70000, 80000]);
  });

  it("ось 850 тыс – 3,1 млн: круглые риски 1 / 1,5 / 2 / 3 млн, без слипшихся 900 тыс и 1 млн", () => {
    const range = logRange([850_000, 3_100_000]);
    const ticks = logTicks(range);
    expect(ticks).toEqual([1_000_000, 1_500_000, 2_000_000, 3_000_000]);
    const width = Math.log(range.hi) - Math.log(range.lo);
    for (let i = 1; i < ticks.length; i += 1) {
      expect((Math.log(ticks[i]) - Math.log(ticks[i - 1])) / width).toBeGreaterThanOrEqual(0.08);
    }
  });

  it.each([
    ["одна цена 1,8 млн", [1_800_000]],
    ["цены 112 и 122 ₽", [112, 122]],
    ["850 тыс – 3,1 млн", [850_000, 3_100_000]],
    ["прежняя узкая ось", [28_000, 95_000]],
    ["широкая ось", [900, 120_000]],
  ])("%s: каждая риска лежит внутри оси, подписей не меньше двух", (_name, prices) => {
    const range = logRange(prices);
    const ticks = logTicks(range);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    for (const t of ticks) {
      expect(t).toBeGreaterThanOrEqual(range.lo);
      expect(t).toBeLessThanOrEqual(range.hi);
    }
  });

  it("подпись 1,5 млн — с запятой, целые миллионы — без дроби", () => {
    expect(tickLabel(1_500_000)).toBe("1,5\u00a0млн");
    expect(tickLabel(1_000_000)).toBe("1\u00a0млн");
    expect(tickLabel(3_000_000)).toBe("3\u00a0млн");
  });
});
