import { describe, expect, it } from "vitest";

import { ourPriceOfferFixture } from "@/test/fixtures";
import type { OurPriceParticipant } from "@/types/domain";

import { equalToKopeck, rankCounts, rankSegments, verdictKind, pctSign, heatStep, verdictOf } from "./verdictModel";

const base = ourPriceOfferFixture().participants[0];
const participant = (patch: Partial<OurPriceParticipant>): OurPriceParticipant => ({ ...base, ...patch });

describe("pctSign", () => {
  it("«-0.0» и «0.0» — ноль без знака (спека §2.5)", () => {
    expect(pctSign("-0.0")).toBe(0);
    expect(pctSign("0.0")).toBe(0);
  });

  it("«0.1» — плюс", () => {
    expect(pctSign("0.1")).toBe(1);
  });

  it("«-0.1» — минус", () => {
    expect(pctSign("-0.1")).toBe(-1);
  });

  it("не число — ноль: тона нет", () => {
    expect(pctSign("")).toBe(0);
  });
});

describe("verdictKind (таблица спеки §2.4)", () => {
  it("есть ₽/м², медиана и процент — процент со знаком; «-0.0» — ноль", () => {
    expect(verdictKind(participant({ class_median_pct: "10.0" }), 1)).toEqual({ kind: "pct", pct: "10.0", sign: 1 });
    expect(verdictKind(participant({ class_median_pct: "-0.0" }), 1)).toEqual({ kind: "pct", pct: "-0.0", sign: 0 });
  });

  it("есть ₽/м² и медиана, процента нет — «без процента», не «нет медианы»", () => {
    expect(verdictKind(participant({ class_median_pct: null }), 1)).toEqual({
      kind: "no_pct",
      reason: "median_not_positive",
    });
  });

  it("нет ₽/м², медиана есть — причина из per_sqm_reason; КП не загружено — своя причина", () => {
    const median = base.class_median_per_sqm;
    expect(
      verdictKind(participant({ per_sqm: null, per_sqm_reason: "no_area", class_median_pct: null, class_median_per_sqm: median }), 1)
    ).toEqual({ kind: "no_per_sqm", reason: "no_area" });
    expect(
      verdictKind(participant({ per_sqm: null, per_sqm_reason: null, state: "no_estimate", class_median_pct: null }), 1)
    ).toEqual({ kind: "no_per_sqm", reason: "no_estimate" });
  });

  it("есть ₽/м², медианы нет — «нет медианы»: нет истории либо нет класса", () => {
    const noMedian = { class_median_pct: null, class_median_per_sqm: null };
    expect(verdictKind(participant(noMedian), 0)).toEqual({ kind: "no_median", why: "no_history" });
    expect(verdictKind(participant(noMedian), 3)).toEqual({ kind: "no_median", why: "no_class" });
  });

  it("нет ₽/м² и нет причины — прочерк, а не пустое место: reason null", () => {
    expect(
      verdictKind(participant({ per_sqm: null, per_sqm_reason: null, class_median_pct: null, class_median_per_sqm: null }), 1)
    ).toEqual({ kind: "no_per_sqm", reason: null });
  });
});

describe("rankCounts", () => {
  it("строго: дешевле, вровень (до копейки) и дороже — отдельно", () => {
    expect(rankCounts("110000.00", ["100000", "110000.004", "110000.00", "120000"])).toEqual({
      less: 1,
      equal: 2,
      more: 1,
    });
    // «Вровень» — до копейки, а не до рубля: 110000.01 уже не равно.
    expect(rankCounts("110000.00", ["110000.01", "109999.99"])).toEqual({ less: 1, equal: 0, more: 1 });
    // Одно правило со шкалой: 1.005 округляется до 1.01 (половина вверх) и равно договору 1.01.
    expect(rankCounts("1.005", ["1.01"])).toEqual({ less: 0, equal: 1, more: 0 });
    expect(equalToKopeck("1.005", "1.01")).toBe(true);
    expect(equalToKopeck("1.004", "1.01")).toBe(false);
  });

  it("«ниже всех» — только когда никого дешевле и никого вровень; текст строки ранга", () => {
    const below = rankCounts("90000", ["100000", "120000"]);
    expect(below).toEqual({ less: 0, equal: 0, more: 2 });
    expect(rankSegments(below, 2).map((s) => s.text).join("")).toBe("КП ниже всех 2 наших договоров этого вида работ");
    const level = rankCounts("100000", ["100000", "120000"]);
    expect(rankSegments(level, 2).map((s) => s.text).join("")).toBe(
      "КП вровень с 1 и дешевле 1 из 2 наших договоров этого вида работ"
    );
    expect(rankSegments(rankCounts("130000", ["100000", "120000"]), 2).map((s) => s.text).join("")).toBe(
      "КП дороже всех 2 наших договоров этого вида работ"
    );
  });
});

describe("verdictOf: слово, знак и цвет вывода", () => {
  it.each([
    ["обычный, дороже", "28.6", "385", {}, { word: "дороже", sign: 1, tone: "up" }],
    ["обычный, ниже", "-5.7", "-166", {}, { word: "ниже", sign: -1, tone: "down" }],
    ["процент округлился до нуля", "0.0", "40", {}, { word: "на уровне", sign: 0, tone: null }],
    ["«-0.0» — тот же ноль", "-0.0", "-40", {}, { word: "на уровне", sign: 0, tone: null }],
    ["база не положительна: процента нет", null, "3000", {}, { word: "разница", sign: 1, tone: null }],
    ["сумма статьи в КП не больше нуля", "-105.0", "-7", { kpPositive: false }, { word: null, sign: -1, tone: null }],
    ["сравнивать нечего", null, null, {}, { word: null, sign: 0, tone: null }],
  ] as const)("%s", (_name, pct, amount, opts, expected) => {
    expect(verdictOf(pct, amount, opts)).toEqual(expected);
  });
});

describe("heatStep: ступень заливки по модулю процента к нижней границе", () => {
  it.each([
    ["4.9", "above", 0],
    ["5.0", "above", 1],
    ["24.9", "above", 1],
    ["25.0", "above", 2],
    ["74.9", "above", 2],
    ["75.0", "above", 3],
    ["-4.9", "below", 0],
    ["-5.0", "below", 1],
    ["-25.0", "below", 2],
    ["-90.0", "below", 2],
    ["90.0", "inside", 0],
    [null, "above", 0],
    [null, "below", 0],
  ] as const)("%s, %s → %i", (pct, side, step) => {
    expect(heatStep(pct, side)).toBe(step);
  });
});
