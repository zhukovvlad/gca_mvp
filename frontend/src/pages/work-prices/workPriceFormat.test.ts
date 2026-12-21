import { describe, expect, it } from "vitest";

import { monthLabel, periodLabel, rub } from "./workPriceFormat";

describe("rub: цена из ответа строкой", () => {
  it("от 100 ₽ — целые рубли с разрядами, до 100 ₽ — с копейками, без Number", () => {
    // Разряды разделены неразрывным пробелом.
    expect(rub("9800.00")).toBe("9\u00a0800");
    expect(rub("1450.50")).toBe("1\u00a0451");
    expect(rub("99.5")).toBe("99,50");
    expect(rub("7.036")).toBe("7,04");
    expect(rub("123456789012345.67")).toBe("123\u00a0456\u00a0789\u00a0012\u00a0346");
  });

  it("нет цены — прочерк", () => {
    expect(rub(null)).toBe("—");
    expect(rub(undefined)).toBe("—");
  });
});

describe("периоды", () => {
  it("месяц — «мар 2026»; один месяц с обеих сторон — один раз; нет периода — прочерк", () => {
    expect(monthLabel("2026-03")).toBe("мар 2026");
    expect(periodLabel({ from: "2024-03", to: "2026-09" })).toBe("мар 2024 – сен 2026");
    expect(periodLabel({ from: "2026-02", to: "2026-02" })).toBe("фев 2026");
    expect(periodLabel({ from: null, to: null })).toBe("—");
  });
});
