import { describe, expect, it } from "vitest";

import { labelLevels, rowPosition, scaleOf } from "./estimateScale";

describe("Шкала ориентира", () => {
  it("крайние значения внутри шкалы, порядок сохраняется", () => {
    const x = scaleOf([100, 150, 250]);
    expect(x(100)).toBeGreaterThan(0);
    expect(x(250)).toBeLessThan(100);
    expect(x(150)).toBeGreaterThan(x(100));
    expect(x(250)).toBeGreaterThan(x(150));
  });

  it("все значения одинаковы — конечное положение внутри шкалы", () => {
    const at = scaleOf([150, 150, 150])(150);
    expect(Number.isFinite(at)).toBe(true);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(100);
  });

  it("пустой набор и нули не дают NaN", () => {
    expect(scaleOf([])(1)).toBe(50);
    expect(scaleOf([0, 0])(0)).toBe(50);
    expect(rowPosition(0, 0)).toBe(50);
  });

  it("точка строки — доля от самой дорогой ставки", () => {
    expect(rowPosition(50, 100)).toBe(50);
    expect(rowPosition(100, 100)).toBe(98);
  });

  it("близкие подписи расходятся по уровням, далёкие остаются на первом", () => {
    expect(labelLevels([10, 12, 14, 60], [10, 10, 10, 10])).toEqual([0, 1, 2, 0]);
  });

  it("широкой подписи нужно больше места", () => {
    expect(labelLevels([10, 22], [10, 10])).toEqual([0, 0]);
    expect(labelLevels([10, 22], [10, 20])).toEqual([0, 1]);
  });
});
