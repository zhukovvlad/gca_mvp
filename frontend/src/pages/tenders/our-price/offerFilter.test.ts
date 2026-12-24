import { describe, expect, it } from "vitest";

import { lumpLineFixture, ourPriceLineFixture, workLineFixture } from "@/test/fixtures";
import type { MoneyPair } from "@/types/domain";

import { matchesFilter } from "./offerFilter";

const pair = (net: string, shown: string | null = net): MoneyPair => ({ net, shown });

describe("фильтры строк по свежим расценкам", () => {
  it("«выше самых свежих»: сопоставимая строка с over_freshest > 0; null и ноль не входят", () => {
    const above = workLineFixture({ over_freshest: pair("5.00") });
    const zero = workLineFixture({ over_freshest: pair("0.00") });
    const none = workLineFixture({ over_freshest: null, freshest: null, to_freshest: null });
    const mismatch = workLineFixture({ state: "unit_mismatch", over_freshest: pair("5.00") });
    expect(matchesFilter(above, "above_freshest")).toBe(true);
    expect(matchesFilter(zero, "above_freshest")).toBe(false);
    expect(matchesFilter(none, "above_freshest")).toBe(false);
    expect(matchesFilter(mismatch, "above_freshest")).toBe(false);
  });

  it("«выше самых низких» и «ниже самой низкой» — по over_lowest и below", () => {
    expect(matchesFilter(ourPriceLineFixture({ over_lowest: pair("1.00") }), "above_lowest")).toBe(true);
    expect(matchesFilter(ourPriceLineFixture({ over_lowest: pair("0.00") }), "above_lowest")).toBe(false);
    expect(matchesFilter(ourPriceLineFixture({ below: pair("-1.00") }), "below_lowest")).toBe(true);
    expect(matchesFilter(ourPriceLineFixture({ below: null }), "below_lowest")).toBe(false);
  });

  it("новая причина no_zone — в «не с чем сравнить»", () => {
    expect(matchesFilter(workLineFixture({ state: "no_zone" }), "not_comparable")).toBe(true);
  });

  it("строка-комплект — в «не с чем сравнить» и ни в «разных единицах», ни в «выше» и «ниже»", () => {
    const lump = lumpLineFixture({ over_lowest: pair("5.00"), below: pair("-1.00") });
    expect(matchesFilter(lump, "not_comparable")).toBe(true);
    expect(matchesFilter(lump, "unit_mismatch")).toBe(false);
    expect(matchesFilter(lump, "above_lowest")).toBe(false);
    expect(matchesFilter(lump, "below_lowest")).toBe(false);
  });
});

describe("строки сравнённых разделов", () => {
  it("ни в один отбор не входят, «все» их показывает; у несравнённого раздела отбор прежний", () => {
    const filters = ["above_lowest", "above_freshest", "below_lowest", "unit_mismatch", "not_comparable"] as const;
    const lines = [
      ourPriceLineFixture({ over_lowest: pair("1.00") }),
      ourPriceLineFixture({ over_freshest: pair("1.00") }),
      ourPriceLineFixture({ below: pair("-1.00") }),
      ourPriceLineFixture({ state: "unit_mismatch" }),
      ourPriceLineFixture({ state: "no_price" }),
    ];
    lines.forEach((line, index) => {
      const compared = { ...line, section: { kind_id: 1, compared: true } };
      const rows = { ...line, section: { kind_id: 1, compared: false } };
      expect(matchesFilter(compared, filters[index])).toBe(false);
      expect(matchesFilter(compared, "all")).toBe(true);
      expect(matchesFilter(rows, filters[index])).toBe(true);
    });
  });
});
