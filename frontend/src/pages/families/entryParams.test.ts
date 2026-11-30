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
