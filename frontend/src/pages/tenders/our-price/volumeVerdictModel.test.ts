import { describe, expect, it } from "vitest";

import { volumeVerdictFixture } from "@/test/fixtures";

import { coverageText, hasCorrections, volumeVerdictKind } from "./volumeVerdictModel";

const NB = "\u00A0";

describe("volumeVerdictKind", () => {
  it.each([
    ["above", { pct: "20.0" }],
    ["below", { pct: "-11.1" }],
    ["level", { pct: "0.0" }],
    ["level", { pct: "-0.0" }],
    ["low", { status: "low", pct: null }],
    ["nothing", { status: "none", pct: null, coverage_pct: "0.0" }],
    ["no_works", { status: "none", pct: null, coverage_pct: null }],
  ] as const)("%s: %o", (kind, over) => {
    expect(volumeVerdictKind(volumeVerdictFixture(over))).toBe(kind);
  });
});

describe("hasCorrections", () => {
  it("только отрицательная сумма — корректировки", () => {
    expect(hasCorrections(volumeVerdictFixture({ negative: { net: "-50", shown: "-61" } }))).toBe(true);
    expect(hasCorrections(volumeVerdictFixture({ negative: { net: "0", shown: "0" } }))).toBe(false);
    expect(hasCorrections(volumeVerdictFixture({ negative: { net: "0.00", shown: null } }))).toBe(false);
  });
});

describe("coverageText", () => {
  it.each([
    ["49.9", "100", `49,9${NB}%`],
    ["50.0", "100", `50${NB}%`],
    ["100.0", "100", `100${NB}%`],
    ["0.0", null, `0${NB}%`],
    ["0.0", "0", `0${NB}%`],
    ["0.0", "12.50", `меньше 0,1${NB}%`],
  ])("%s при сумме %s — %s", (share, amount, text) => {
    expect(coverageText(share, amount === null ? null : { net: amount, shown: amount })).toBe(text);
  });
});
