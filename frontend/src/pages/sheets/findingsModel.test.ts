// @vitest-environment node
import { describe, expect, it } from "vitest";

import { sampleSheet, sampleSheetGroups, sheetGroup, sheetRow } from "@/test/fixtures";

import { listBlocks, nextOpen, sectionCounts, visibleFindings } from "./findingsModel";

const ids = (groups: { id: string }[]) => groups.map((g) => g.id);
const NONE = { kind: null, section: null };

describe("visibleFindings", () => {
  it("порядок: важные вопросы, прочие вопросы, затем по разделам статьи раньше опечаток", () => {
    expect(ids(visibleFindings(sampleSheetGroups(), NONE))).toEqual([
      "q-month", "q-zero", "art-2", "typo-1", "art-1", "typo-2",
    ]);
  });

  it("внутри вида — по порядку строк файла, а не по порядку ответа", () => {
    const make = (id: string, row_no: number) =>
      sheetGroup({ id, rows: [sheetRow({ key: id, row_no })] });
    expect(ids(visibleFindings([make("b", 30), make("a", 20)], NONE))).toEqual(["a", "b"]);
  });

  it("отбор по виду оставляет только его", () => {
    expect(ids(visibleFindings(sampleSheetGroups(), { kind: "typo", section: null }))).toEqual(["typo-1", "typo-2"]);
  });

  it("отбор по разделу (row_no строкой)", () => {
    expect(ids(visibleFindings(sampleSheetGroups(), { kind: null, section: "40" }))).toEqual(["art-1", "typo-2"]);
  });

  it("замечания вне разделов — в конце", () => {
    const outside = sheetGroup({ id: "out", kind: "typo", rows: [sheetRow({ key: "o", row_no: 2, section: null })] });
    expect(ids(visibleFindings([outside, ...sampleSheetGroups()], NONE)).at(-1)).toBe("out");
  });
});

describe("listBlocks", () => {
  const sheet = sampleSheet();

  it("сверху «Сначала вопросы», дальше разделы по номеру и названию без скобок", () => {
    const blocks = listBlocks(visibleFindings(sheet.groups, NONE), NONE, sheet.sections);
    expect(blocks.map((b) => b.title)).toEqual(["Сначала вопросы", "1.1 Подготовительные работы", "2.2 Фасады"]);
  });

  it("без разделов: вопросы и «Остальные замечания»", () => {
    const flat = sheet.groups.map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, section: null })) }));
    const blocks = listBlocks(visibleFindings(flat, NONE), NONE, []);
    expect(blocks.map((b) => b.title)).toEqual(["Сначала вопросы", "Остальные замечания"]);
  });
});

describe("sectionCounts", () => {
  it("всего и нерешённых по каждому разделу, пустой раздел — нули", () => {
    const sheet = sampleSheet();
    const counts = sectionCounts(sheet.groups, sheet.sections);
    expect(counts.map((c) => [c.number, c.total, c.open])).toEqual([
      ["1.1", 4, 4],
      ["1.2", 0, 0],
      ["2.2", 2, 2],
    ]);
  });

  it("решённое замечание остаётся в «всего», но не в «открыто»", () => {
    const sheet = sampleSheet();
    const decided = sheet.groups.map((g) =>
      g.id === "typo-2"
        ? { ...g, rows: g.rows.map((r) => ({ ...r, decision: { action: "keep" as const, value: null, by: "a", at: "x" } })) }
        : g
    );
    expect(sectionCounts(decided, sheet.sections)[2]).toMatchObject({ total: 2, open: 1 });
  });
});

describe("nextOpen", () => {
  const groups = visibleFindings(sampleSheetGroups(), NONE);
  const decide = (id: string) =>
    groups.map((g) =>
      g.id === id
        ? { ...g, rows: g.rows.map((r) => ({ ...r, decision: { action: "keep" as const, value: null, by: "a", at: "x" } })) }
        : g
    );

  it("следующее нерешённое после текущего", () => {
    expect(nextOpen(decide("q-zero"), "q-month")).toBe("art-2");
  });

  it("после последнего — с начала", () => {
    expect(nextOpen(groups, "typo-2")).toBe("q-month");
  });

  it("нерешённых больше нет — null", () => {
    expect(nextOpen([decide("q-month")[0]], "q-month")).toBeNull();
  });
});
