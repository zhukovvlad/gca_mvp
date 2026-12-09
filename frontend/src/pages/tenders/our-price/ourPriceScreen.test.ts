import { describe, expect, it } from "vitest";

import { articleKey, contractLineHref, pricesCaption, vatViewOf, type ShownPrices } from "./ourPriceScreen";

const base = { contractId: 14, analogId: 8001, kpLineId: 5001 };

describe("contractLineHref — вход «Открыть в смете» из панели", () => {
  it("«с НДС» + ставка 22 + ряд 3: single, панель показывала shown, ряд и в запрос, и в «откуда пришли»", () => {
    expect(contractLineHref({ ...base, vat: "shown", vatRate: "22", seriesId: 3 })).toBe(
      "/contracts/14/lines/8001?vat_mode=single&single_rate=22&panel_vat=shown&inflation_series_id=3&panel_inflation=3&kp_line=5001"
    );
  });

  it("«без НДС»: net, ставка не едет", () => {
    expect(contractLineHref({ ...base, vat: "net", vatRate: "22", seriesId: null })).toBe(
      "/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=5001"
    );
  });

  it("без ряда — ни inflation_series_id, ни panel_inflation", () => {
    const href = contractLineHref({ ...base, vat: "shown", vatRate: "22", seriesId: null });
    expect(href).not.toContain("inflation_series_id");
    expect(href).not.toContain("panel_inflation");
  });

  it("«с НДС» при неизвестной ставке участника — как net", () => {
    expect(contractLineHref({ ...base, vat: "shown", vatRate: null, seriesId: null })).toBe(
      "/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=5001"
    );
  });

  it("target_month не передаётся ни в одном виде", () => {
    for (const vat of ["shown", "net"] as const) {
      for (const seriesId of [null, 3]) {
        expect(contractLineHref({ ...base, vat, vatRate: "22", seriesId })).not.toContain("target_month");
      }
    }
  });

  it("дробная ставка КП уходит строкой как есть: 16.50", () => {
    const href = contractLineHref({ ...base, vat: "shown", vatRate: "16.50", seriesId: null });
    expect(href).toContain("single_rate=16.50&");
    expect(new URL(href, "http://x").searchParams.get("single_rate")).toBe("16.50");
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
