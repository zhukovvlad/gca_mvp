// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Location } from "react-router-dom";

import { dirtyFields, leavesLine, type LineDraft } from "./lineDrafts";

const decided = { net: "100.000000", shown: "122.000000" };

function draft(patch: Partial<LineDraft> = {}): LineDraft {
  return { positionItemId: 1, agreed: null, comment: null, saved: { agreed: null, comment: "" }, ...patch };
}

describe("dirtyFields", () => {
  it("нет черновика — нет правок", () => {
    expect(dirtyFields(null)).toEqual([]);
    expect(dirtyFields(draft())).toEqual([]);
  });

  it("набранное — правка; поля идут в порядке записи", () => {
    expect(dirtyFields(draft({ comment: "x", agreed: { text: "7", basis: "net" } }))).toEqual(["agreed", "comment"]);
  });

  it("возврат к сохранённому — не правка, в базе черновика", () => {
    const saved = { agreed: decided, comment: "был" };
    expect(dirtyFields(draft({ saved, comment: "был", agreed: { text: "100.00", basis: "net" } }))).toEqual([]);
    expect(dirtyFields(draft({ saved, agreed: { text: "122.00", basis: "shown" } }))).toEqual([]);
    expect(dirtyFields(draft({ saved, agreed: { text: "100.00", basis: "shown" } }))).toEqual(["agreed"]);
  });

  it("пустое «Договорились»: у строки без решения — не правка, у строки с решением — правка", () => {
    expect(dirtyFields(draft({ agreed: { text: " ", basis: "net" } }))).toEqual([]);
    expect(dirtyFields(draft({ saved: { agreed: decided, comment: "" }, agreed: { text: "", basis: "net" } }))).toEqual([
      "agreed",
    ]);
  });

  it("очищенный комментарий — правка", () => {
    expect(dirtyFields(draft({ saved: { agreed: null, comment: "был" }, comment: "" }))).toEqual(["comment"]);
  });
});

const at = (pathname: string, search = ""): Location => ({ pathname, search, hash: "", state: null, key: "k" });

describe("leavesLine", () => {
  const from = at("/a", "?line=1&article=11");

  it.each([
    ["другой путь", at("/b", "?line=1")],
    ["другая строка", at("/a", "?line=2&article=11")],
    ["строка закрыта", at("/a", "?article=11")],
  ])("%s — уход", (_, to) => {
    expect(leavesLine(from, to)).toBe(true);
  });

  it.each(["vat_mode=own", "single_rate=20", "series=2", "inflation=adjust", "unit=sum", "article=12"])(
    "смена %s — не уход",
    (param) => {
      expect(leavesLine(from, at("/a", `?line=1&${param}`))).toBe(false);
    }
  );

  it("на /login — не уход", () => {
    expect(leavesLine(from, at("/login"))).toBe(false);
  });
});
