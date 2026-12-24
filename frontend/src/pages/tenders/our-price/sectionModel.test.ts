import { describe, expect, it } from "vitest";

import {
  ourPriceLineFixture,
  ourPriceOfferFixture,
  ourPriceSectionOfferFixture,
  sectionKindFixture,
  sectionRestFixture,
  sectionTotalsFixture,
} from "@/test/fixtures";
import type { MoneyPair } from "@/types/domain";

import type { OfferFilter } from "./offerFilter";
import { articleSectionRows, isInComparedSection, sectionMatchesFilter } from "./sectionModel";

const pair = (net: string): MoneyPair => ({ net, shown: net });
const FILTERS: OfferFilter[] = ["above_lowest", "above_freshest", "below_lowest", "unit_mismatch", "not_comparable"];
const rowOf = (totals: Parameters<typeof sectionTotalsFixture>[0]) =>
  sectionKindFixture({ lines_totals: sectionTotalsFixture(totals) });

describe("isInComparedSection", () => {
  it("только строка раздела, сравнённого целиком", () => {
    expect(isInComparedSection(ourPriceLineFixture({ section: { kind_id: 1, compared: true } }))).toBe(true);
    expect(isInComparedSection(ourPriceLineFixture({ section: { kind_id: 1, compared: false } }))).toBe(false);
    expect(isInComparedSection(ourPriceLineFixture({ section: null }))).toBe(false);
    expect(isInComparedSection(ourPriceLineFixture())).toBe(false);
  });
});

describe("sectionMatchesFilter", () => {
  it("раздел без разницы виден только при «все»", () => {
    const row = rowOf({});
    expect(sectionMatchesFilter(row, "all")).toBe(true);
    for (const filter of FILTERS) expect(sectionMatchesFilter(row, filter)).toBe(false);
  });

  it("каждый отбор читает свою разницу", () => {
    const cases: Array<[OfferFilter, Parameters<typeof sectionTotalsFixture>[0]]> = [
      ["above_lowest", { over_lowest: pair("1.00") }],
      ["above_freshest", { over_freshest: pair("1.00") }],
      // раздел ниже наименьшей: строк «ниже» нет, сумма есть
      ["below_lowest", { below: pair("-100000.00"), below_lines: 0 }],
      ["below_lowest", { below: null, below_lines: 1 }],
      ["unit_mismatch", { unit_mismatch_lines: 1 }],
      ["not_comparable", { not_comparable: { total: pair("0"), by_state: { no_price: { lines: 1, amount: null } } } }],
    ];
    for (const [filter, totals] of cases) {
      const row = rowOf(totals);
      for (const other of FILTERS) expect([other, sectionMatchesFilter(row, other)]).toEqual([other, other === filter]);
    }
  });

  it("у несчитаемого участника итогов нет — отбор пуст", () => {
    const row = sectionKindFixture({ lines_totals: null });
    expect(sectionMatchesFilter(row, "all")).toBe(true);
    expect(sectionMatchesFilter(row, "above_lowest")).toBe(false);
  });
});

describe("articleSectionRows", () => {
  it("строки своего корня в порядке ответа; без section_rows и у «Нераспределённого» — пусто", () => {
    const offer = ourPriceSectionOfferFixture([sectionRestFixture(), sectionKindFixture()]);
    expect(articleSectionRows(offer, 11).map((row) => row.key)).toEqual(["rest:21", "kind:1"]);
    expect(articleSectionRows(offer, 12)).toEqual([]);
    expect(articleSectionRows(offer, null)).toEqual([]);
    expect(articleSectionRows(ourPriceOfferFixture(), 11)).toEqual([]);
  });
});
