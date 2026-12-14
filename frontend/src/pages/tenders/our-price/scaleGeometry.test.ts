import { describe, expect, it } from "vitest";

import { axisTicks, placePoints, scaleRange, stackLevels } from "./scaleGeometry";

describe("scaleRange", () => {
  it("одна цена и две равные цены дают окно вокруг цены, а не нулевую ширину", () => {
    for (const values of [[110000], [110000, 110000]]) {
      const range = scaleRange(values);
      expect(range.max).toBeGreaterThan(range.min);
      expect(range.min).toBeLessThan(110000);
      expect(range.max).toBeGreaterThan(110000);
    }
    expect(scaleRange([0]).max).toBeGreaterThan(scaleRange([0]).min);
    expect(scaleRange([])).toEqual({ min: 0, max: 1 });
  });
});

describe("axisTicks", () => {
  it("круглый шаг, не больше шести рисок, все внутри оси; пустая ось — без рисок", () => {
    const range = scaleRange([104210.4, 143000, 170300.55]);
    const ticks = axisTicks(range);
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.length).toBeLessThanOrEqual(6);
    expect(ticks.every((t) => t >= range.min && t <= range.max)).toBe(true);
    expect(ticks.every((t) => t % 10000 === 0 || t % 25000 === 0 || t % 50000 === 0)).toBe(true);
    expect(axisTicks({ min: 5, max: 5 })).toEqual([]);
  });
});

describe("placePoints", () => {
  it("точка, совпавшая с КП до копейки, помечена; ни одна координата не NaN, в том числе на вырожденной оси", () => {
    const range = scaleRange([100000, 110000]);
    const points = placePoints(
      [
        { id: "a", value: 100000 },
        { id: "b", value: 110000.004, equalToKp: true },
      ],
      range
    );
    expect(points.map((p) => p.coincidesWithKp)).toEqual([false, true]);
    expect(points[0].x).toBeGreaterThan(0);
    expect(points[1].x).toBeGreaterThan(points[0].x);
    expect(points[1].x).toBeLessThan(1);
    const flat = placePoints([{ id: "c", value: 5, equalToKp: true }], { min: 5, max: 5 });
    expect(flat[0].x).toBe(0.5);
    expect(Number.isNaN(flat[0].x)).toBe(false);
    expect(flat[0].coincidesWithKp).toBe(true);
    expect(placePoints([{ id: "d", value: 1 }], range)[0].coincidesWithKp).toBe(false);
  });
});

describe("stackLevels", () => {
  it("точки ближе зазора встают на разные уровни, дальние — на один", () => {
    expect(stackLevels([100, 104, 108, 300], 12)).toEqual([0, 1, 2, 0]);
  });
});
