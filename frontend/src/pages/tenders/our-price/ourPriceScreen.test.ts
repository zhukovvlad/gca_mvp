import { act, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { articleKey, contractLineHref, pricesCaption, vatViewOf, type Position, type ShownPrices, useTenderPriceUrl } from "./ourPriceScreen";

const base = { contractId: 14, analogId: 8001, kpLineId: 5001 };
const at = (over: Partial<Position>): Position => ({
  vatMode: "net",
  singleRate: null,
  seriesId: null,
  adjust: false,
  ...over,
});
const call = (over: Partial<Position>, kpRate: string | null = "22", savedSingleRate: string | null = null) =>
  contractLineHref({ ...base, shown: at(over), position: at(over), kpRate, savedSingleRate });
const paramsOf = (href: string) => new URL(href, "http://x").searchParams;

describe("contractLineHref — вход «Открыть в смете» из панели (A5.6)", () => {
  it("«Своя ставка» + ставка КП 22 + «Привести» ряд 3: страница в single по ставке КП, ряд и в запрос, и в «откуда пришли»", () => {
    expect(call({ vatMode: "own", seriesId: 3, adjust: true })).toBe(
      "/contracts/14/lines/8001?vat_mode=single&single_rate=22&panel_vat=own&inflation_series_id=3&panel_series=3&panel_inflation=3&kp_line=5001"
    );
  });

  it("«Единая 20 %» и ряд 2: страница в single 20, положение панели — single / 20 / ряд 2", () => {
    const params = paramsOf(call({ vatMode: "single", singleRate: "20", seriesId: 2, adjust: true }, "22", "20"));
    expect(params.get("vat_mode")).toBe("single");
    expect(params.get("single_rate")).toBe("20");
    expect(params.get("panel_vat")).toBe("single");
    expect(params.get("panel_rate")).toBe("20");
    expect(params.get("panel_series")).toBe("2");
    expect(params.get("inflation_series_id")).toBe("2");
  });

  it("«Единая» без ключа ставки в адресе: panel_rate — ставка показа", () => {
    expect(paramsOf(call({ vatMode: "single", singleRate: "20" })).get("panel_rate")).toBe("20");
  });

  it("«Без НДС» при сохранённой в адресе единой ставке 20: net, а panel_rate=20 едет (она не зависит от режима)", () => {
    const params = paramsOf(call({ vatMode: "net", singleRate: "20", seriesId: null }, "22", "20"));
    expect(params.get("vat_mode")).toBe("net");
    expect(params.get("single_rate")).toBeNull();
    expect(params.get("panel_vat")).toBe("net");
    expect(params.get("panel_rate")).toBe("20");
  });

  it("отказ ИПЦ: страница в номинале (показано без ряда), а возврат несёт выбранный ряд и inflation=adjust", () => {
    const params = paramsOf(
      contractLineHref({
        ...base,
        shown: at({ vatMode: "single", singleRate: "20", seriesId: null, adjust: false }),
        position: at({ vatMode: "single", singleRate: "20", seriesId: 2, adjust: true }),
        kpRate: "22",
        savedSingleRate: "20",
      })
    );
    expect(params.has("inflation_series_id")).toBe(false);
    expect(params.get("panel_series")).toBe("2");
    expect(params.get("panel_inflation")).toBe("2");
  });

  it("ответ ещё не пришёл: страница — ряд показанного, panel_series — только что выбранный", () => {
    const params = paramsOf(
      contractLineHref({
        ...base,
        shown: at({ vatMode: "single", singleRate: "20", seriesId: 1, adjust: true }),
        position: at({ vatMode: "own", singleRate: "20", seriesId: 2, adjust: true }),
        kpRate: "22",
        savedSingleRate: "20",
      })
    );
    expect(params.get("inflation_series_id")).toBe("1");
    expect(params.get("single_rate")).toBe("20");
    expect(params.get("panel_vat")).toBe("own");
    expect(params.get("panel_series")).toBe("2");
    expect(params.get("panel_inflation")).toBe("2");
  });

  it("«Своя ставка»: panel_rate тоже несёт сохранённую единую ставку", () => {
    expect(paramsOf(call({ vatMode: "own" }, "22", "20")).get("panel_rate")).toBe("20");
  });

  it("без сохранённой ставки и не в «Единой» — panel_rate нет", () => {
    expect(paramsOf(call({ vatMode: "own" })).has("panel_rate")).toBe(false);
  });

  it("ряд выбран, а «Привести» не нажато (номинал): panel_series есть, inflation_series_id и panel_inflation — нет", () => {
    const params = paramsOf(call({ vatMode: "own", seriesId: 2, adjust: false }));
    expect(params.get("panel_series")).toBe("2");
    expect(params.has("inflation_series_id")).toBe(false);
    expect(params.has("panel_inflation")).toBe(false);
  });

  it("«Без НДС»: net, ставка КП не едет", () => {
    expect(call({ vatMode: "net" })).toBe("/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=5001");
  });

  it("«Своя ставка» при неизвестной ставке КП — как net", () => {
    expect(call({ vatMode: "own" }, null)).toBe("/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=5001");
  });

  it("target_month не передаётся ни в одном виде", () => {
    for (const vatMode of ["own", "single", "net"] as const) {
      for (const seriesId of [null, 3]) {
        expect(call({ vatMode, singleRate: "20", seriesId, adjust: seriesId !== null })).not.toContain("target_month");
      }
    }
  });

  it("дробная ставка КП уходит строкой как есть: 16.50", () => {
    expect(paramsOf(call({ vatMode: "own" }, "16.50")).get("single_rate")).toBe("16.50");
    expect(call({ vatMode: "own" }, "16.50")).toContain("single_rate=16.50&");
  });
});

describe("articleKey — ключ статьи в адресе и в раскрытии", () => {
  it("id — строкой; у «Нераспределённого» нет id — unallocated", () => {
    expect(articleKey(11)).toBe("11");
    expect(articleKey(null)).toBe("unallocated");
  });
});

describe("pricesCaption и vatViewOf — подпись по показанному кадру (A4.8)", () => {
  const shown = (over: Partial<ShownPrices>): ShownPrices => ({
    view: "own",
    rate: null,
    seriesId: null,
    inflation: null,
    refused: false,
    ...over,
  });
  const own = { historyRate: null, participantRate: null, scope: "round" as const };

  it("net: «Цены без НДС», поле пары net", () => {
    expect(pricesCaption(shown({ view: "net" }), own)).toBe("Цены без НДС");
    expect(vatViewOf(shown({ view: "net" }))).toBe("net");
  });

  it("single: ставка показанного ответа, дробная печатается с запятой", () => {
    expect(pricesCaption(shown({ view: "single", rate: "20" }), own)).toBe("Цены с НДС 20 % — единая ставка");
    expect(pricesCaption(shown({ view: "single", rate: "16.50" }), own)).toBe("Цены с НДС 16,5 % — единая ставка");
    expect(vatViewOf(shown({ view: "single", rate: "20" }))).toBe("shown");
  });

  it("own: ставка этапа или участника, а без единой ставки этапа — «по ставке каждого КП»", () => {
    expect(pricesCaption(shown({}), { ...own, historyRate: "22" })).toBe("Цены с НДС 22 % — ставка КП");
    expect(pricesCaption(shown({}), { ...own, scope: "offer", participantRate: "10" })).toBe(
      "Цены с НДС 10 % — ставка КП"
    );
    expect(pricesCaption(shown({}), own)).toBe("Цены с НДС по ставке каждого КП");
  });
});

describe("вид таблицы статей в адресе (`unit`)", () => {
  function probe(initial: string) {
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      createElement(MemoryRouter, { initialEntries: [initial] }, children);
    return renderHook(() => ({ url: useTenderPriceUrl(), location: useLocation() }), { wrapper });
  }

  it("без ключа и с чужим значением — ₽ на м²; `unit=sum` — сумма", () => {
    expect(probe("/x").result.current.url.unit).toBe("sqm");
    expect(probe("/x?unit=abc").result.current.url.unit).toBe("sqm");
    expect(probe("/x?unit=sum").result.current.url.unit).toBe("sum");
  });

  it("выбор пишет и снимает ключ, прочие ключи не трогает", () => {
    const { result } = probe("/x?vat_mode=own&article=11");
    act(() => result.current.url.setUnit("sum"));
    expect(result.current.location.search).toBe("?vat_mode=own&article=11&unit=sum");
    act(() => result.current.url.setUnit("sqm"));
    expect(result.current.location.search).toBe("?vat_mode=own&article=11");
  });

  it("`unit=sum` едет в адрес перехода вместе с положением цен", () => {
    const { result } = probe("/x?vat_mode=own&unit=sum");
    expect(result.current.url.carry(new URLSearchParams()).toString()).toBe("vat_mode=own&unit=sum");
    expect(probe("/x").result.current.url.carry(new URLSearchParams()).toString()).toBe("");
  });
});
