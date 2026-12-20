import { describe, expect, it } from "vitest";

import { aroundMedianPosition, isFarFromMedian } from "./scaleGeometry";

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

describe("isFarFromMedian", () => {
  it("далеко — строго больше чем в два раза в любую сторону", () => {
    expect(isFarFromMedian(2)).toBe(false);
    expect(isFarFromMedian(2.01)).toBe(true);
    expect(isFarFromMedian(0.5)).toBe(false);
    expect(isFarFromMedian(0.49)).toBe(true);
    expect(isFarFromMedian(1)).toBe(false);
  });
});
