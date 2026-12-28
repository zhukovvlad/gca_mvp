/**
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import type { StageSummary, StageSummaryChange, StageSummaryRow } from "@/types/domain";

import { hasAnyAmount, isChangedRow, orderedArticles, topContributions } from "./summaryModel";

const money = (value: string) => ({ net: value, shown: value });

const change = (kind: StageSummaryChange["kind"], direction: StageSummaryChange["direction"] = null): StageSummaryChange => ({
  kind,
  pct: null,
  amount: null,
  direction,
  reason: null,
});

function row(code: string, contribution: string | null, over: Partial<StageSummaryRow> = {}): StageSummaryRow {
  return {
    work_category_id: Number(code),
    code,
    title: `Статья ${code}`,
    is_unallocated: false,
    has_drilldown_rows: false,
    drilldown_group_count: 0,
    cells: [],
    bargain: change("none"),
    contribution: { value: contribution === null ? null : money(contribution), direction: null, reason: null },
    children: [],
    ...over,
  };
}

const summaryOf = (rows: StageSummaryRow[]) => ({ rows }) as StageSummary;

const cellsOf = (...kinds: [StageSummaryChange["kind"], StageSummaryChange["direction"]?][]) =>
  kinds.map(([kind, direction]) => ({
    state: "amount" as const,
    amount: money("10.00"),
    amount_unavailable_reason: null,
    additional_works_amount: null,
    rows: { row_count: 1, rows_with_amount: 1, rows_not_finite: 0 },
    change: change(kind, direction ?? null),
  }));

describe("topContributions", () => {
  it("не больше трёх в каждую сторону, по модулю; нулевые и непосчитанные не входят", () => {
    const rows = [
      row("1", "-5.00"),
      row("2", "-100.00"),
      row("3", "-20.00"),
      row("4", "-9.00"),
      row("5", "0.00"),
      row("6", "-0.00"),
      row("7", null),
      row("8", "7.00"),
      row("9", "1000000000.00"),
      row("10", "999999999.99"),
      row("11", "0.01"),
    ];
    const top = topContributions(summaryOf(rows));
    expect(top.down.map((r) => r.code)).toEqual(["2", "3", "4"]);
    expect(top.up.map((r) => r.code)).toEqual(["9", "10", "8"]);
  });

  it("подстатьи и пустые стороны", () => {
    const child = row("21", "-500.00");
    const top = topContributions(summaryOf([row("2", "4.00", { children: [child] })]));
    expect(top.down).toEqual([]);
    expect(top.up.map((r) => r.code)).toEqual(["2"]);
  });
});

describe("isChangedRow", () => {
  it("подъём и возврат к прежней сумме — изменение, хотя вклад нулевой", () => {
    const r = row("1", "0.00", { cells: cellsOf(["none"], ["percent", "up"], ["percent", "down"]) });
    expect(isChangedRow(r)).toBe(true);
  });

  it("одна и та же сумма на всех этапах — не изменение", () => {
    const r = row("1", "0.00", {
      cells: cellsOf(["none"], ["percent", "flat"], ["percent", "flat"]),
      bargain: change("percent", "flat"),
    });
    expect(isChangedRow(r)).toBe(false);
  });

  it.each(["appeared", "reappeared", "removed", "disappeared"] as const)("%s — изменение", (kind) => {
    expect(isChangedRow(row("1", null, { cells: cellsOf(["none"], [kind]) }))).toBe(true);
  });

  it("разница в рублях без процента — изменение", () => {
    expect(isChangedRow(row("1", null, { cells: cellsOf(["none"], ["abs_only", "down"]) }))).toBe(true);
  });

  it("видно только по крайним этапам — тоже изменение (средний этап без базы НДС)", () => {
    const r = row("1", "2.00", { cells: cellsOf(["none"], ["none"], ["none"]), bargain: change("percent", "up") });
    expect(isChangedRow(r)).toBe(true);
  });
});

describe("orderedArticles", () => {
  const rows = [row("1", "-5.00"), row("2", null), row("3", "100.00"), row("4", "-30.00"), row("5", null)];

  it("по порядку статей — как прислал сервер", () => {
    expect(orderedArticles(summaryOf(rows), "catalog").map((r) => r.code)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("по вкладу — по модулю, статьи без вклада внизу в прежнем порядке", () => {
    expect(orderedArticles(summaryOf(rows), "contribution").map((r) => r.code)).toEqual(["3", "4", "1", "2", "5"]);
  });

  it("исходный массив не переставляется", () => {
    orderedArticles(summaryOf(rows), "contribution");
    expect(rows.map((r) => r.code)).toEqual(["1", "2", "3", "4", "5"]);
  });
});

describe("hasAnyAmount", () => {
  it("статья, которой нет ни на одном этапе, не показывается", () => {
    const [cell] = cellsOf(["none"]);
    expect(hasAnyAmount(row("1", null, { cells: [{ ...cell, state: "absent" }] }))).toBe(false);
    expect(hasAnyAmount(row("1", null, { cells: [{ ...cell, state: "not_evaluated" }] }))).toBe(true);
  });
});
