import { describe, expect, it } from "vitest";

import { contractAmountCaption, formatVatPercent } from "./contractAmountCopy";

describe("formatVatPercent: проценты без лишних нулей", () => {
  it.each([
    ["20", "20"],
    ["20.00", "20"],
    ["22.00", "22"],
    ["16.50", "16.5"],
    ["16.5", "16.5"],
    ["12.25", "12.25"],
    ["0", "0"],
  ])("%s → %s", (input, expected) => {
    expect(formatVatPercent(input)).toBe(expected);
  });
});

describe("contractAmountCaption: подпись под суммой договора (спека §5)", () => {
  it("none — подписи нет", () => {
    expect(contractAmountCaption({ state: "none", vat_base: null, vat_target: null })).toBeNull();
  });

  it("estimate без пересчёта", () => {
    expect(contractAmountCaption({ state: "estimate", vat_base: null, vat_target: null })).toBe(
      "Из сметы договора"
    );
  });

  it("estimate с пересчётом: ставки без хвостовых нулей", () => {
    expect(
      contractAmountCaption({ state: "estimate", vat_base: "20.00", vat_target: "22.00" })
    ).toBe("Из сметы договора, с пересчётом НДС 20 % → 22 %");
  });

  it("estimate с пересчётом: дробная ставка сохраняется (16.5 → 20)", () => {
    expect(
      contractAmountCaption({ state: "estimate", vat_base: "16.50", vat_target: "20" })
    ).toBe("Из сметы договора, с пересчётом НДС 16.5 % → 20 %");
  });

  it("estimate с одной ставкой — без пересчёта", () => {
    expect(
      contractAmountCaption({ state: "estimate", vat_base: "20", vat_target: null })
    ).toBe("Из сметы договора");
  });

  it("no_total", () => {
    expect(contractAmountCaption({ state: "no_total", vat_base: null, vat_target: null })).toBe(
      "Смета не даёт итога «Итого с НДС» — сумма правится вручную"
    );
  });

  it("negative_total", () => {
    expect(
      contractAmountCaption({ state: "negative_total", vat_base: null, vat_target: null })
    ).toBe("Итог сметы отрицательный — сумма правится вручную");
  });
});
