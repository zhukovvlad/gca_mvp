import { describe, expect, it } from "vitest";

import { parseEntry } from "./entryParams";

const parse = (query: string) => parseEntry(new URLSearchParams(query));

describe("parseEntry: вход в очередь каталога без контекста (спека А13 §5)", () => {
  it("tab=suggestions без queue — очередь list", () => {
    expect(parse("tab=suggestions")).toEqual({ tab: "suggestions", queue: "list", target: null });
  });

  it("queue=new — очередь new", () => {
    expect(parse("tab=suggestions&queue=new")).toEqual({ tab: "suggestions", queue: "new", target: null });
  });

  it("queue=zones — очередь zones", () => {
    expect(parse("tab=suggestions&queue=zones")).toEqual({ tab: "suggestions", queue: "zones", target: null });
  });

  it("queue=list — очередь list", () => {
    expect(parse("tab=suggestions&queue=list")).toEqual({ tab: "suggestions", queue: "list", target: null });
  });

  it("queue=xxx — не вход", () => {
    expect(parse("tab=suggestions&queue=xxx")).toBeNull();
  });

  it("unit без context — не вход", () => {
    expect(parse("tab=suggestions&unit=5")).toBeNull();
  });

  it("entry без tab=journal на вкладке предложений — не вход", () => {
    expect(parse("tab=suggestions&entry=105")).toBeNull();
  });

  it("context — вкладка «Контексты»", () => {
    expect(parse("context=7")).toEqual({ tab: "contexts", contextId: 7 });
  });

  it("context + tab=suggestions — предложение контекста", () => {
    expect(parse("tab=suggestions&queue=new&unit=none&context=7")).toEqual({
      tab: "suggestions",
      queue: "new",
      contextId: 7,
      unit: "none",
    });
  });

  it("chain — очередь «Зоны» с цепочкой", () => {
    expect(parse("tab=suggestions&chain=3")).toEqual({ tab: "suggestions", queue: "zones", chainId: 3 });
  });

  it("journal — журнал", () => {
    expect(parse("tab=journal&entry=4")).toEqual({ tab: "journal", entryId: 4 });
  });
});

describe("parseEntry: входы пересмотра семей (волны)", () => {
  it("tab=journal&wave=<id> — журнал, отобранный по волне", () => {
    expect(parse("tab=journal&wave=12")).toEqual({ tab: "journal", entryId: null, waveId: 12 });
  });

  it("wave некорректна — не вход", () => {
    expect(parse("tab=journal&wave=abc")).toBeNull();
    expect(parse("tab=journal&wave=0")).toBeNull();
    expect(parse("tab=journal&wave=")).toBeNull();
  });

  it("tab=journal&doubts=1 — журнал с отбором «ИИ сомневается»", () => {
    expect(parse("tab=journal&doubts=1")).toEqual({ tab: "journal", entryId: null, doubts: true });
  });

  it("tab=journal&doubts=1&unit=<id> — отбор по единице", () => {
    expect(parse("tab=journal&doubts=1&unit=5")).toEqual({ tab: "journal", entryId: null, doubts: true, unitId: 5 });
  });

  it("doubts не «1», единица без doubts, единица «none» или битая, wave вместе с doubts — не вход", () => {
    expect(parse("tab=journal&doubts=0")).toBeNull();
    expect(parse("tab=journal&doubts=yes")).toBeNull();
    expect(parse("tab=journal&unit=5")).toBeNull();
    expect(parse("tab=journal&doubts=1&unit=none")).toBeNull();
    expect(parse("tab=journal&doubts=1&unit=x")).toBeNull();
    expect(parse("tab=journal&doubts=1&wave=3")).toBeNull();
  });

  it("запись и волна вместе: и запись, и отбор", () => {
    expect(parse("tab=journal&wave=12&entry=4")).toEqual({ tab: "journal", entryId: 4, waveId: 12 });
  });

  it("tab=suggestions&queue=change — очередь «Смена семьи» (закрывает долг №81)", () => {
    expect(parse("tab=suggestions&queue=change")).toEqual({ tab: "suggestions", queue: "change", target: null });
  });

  it("очередь с единицей: queue=list|new|change&unit=<id|none>", () => {
    expect(parse("tab=suggestions&queue=list&unit=5")).toEqual({
      tab: "suggestions",
      queue: "list",
      target: null,
      unit: 5,
    });
    expect(parse("tab=suggestions&queue=change&unit=none")).toEqual({
      tab: "suggestions",
      queue: "change",
      target: null,
      unit: "none",
    });
    expect(parse("tab=suggestions&queue=new&unit=3")).toEqual({
      tab: "suggestions",
      queue: "new",
      target: null,
      unit: 3,
    });
  });

  it("единица очереди битая или у очереди «Зоны» — не вход; unit без queue остаётся не входом", () => {
    expect(parse("tab=suggestions&queue=list&unit=x")).toBeNull();
    expect(parse("tab=suggestions&queue=zones&unit=5")).toBeNull();
    expect(parse("tab=suggestions&unit=5")).toBeNull();
  });
});
