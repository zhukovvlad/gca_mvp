import { describe, expect, it } from "vitest";

import { sampleContractLine, sampleContractLineOrigin } from "@/test/fixtures";
import type { ContractLine, ReturnTo } from "@/types/domain";

import {
  downloadHint,
  downloadLabel,
  notLatestNote,
  panelHref,
  panelNote,
  pricesCaption,
} from "./contractLineCopy";

const NB = "\u00a0";
const SERIES_NAME = "Росстат, ИПЦ, декабрь к декабрю";

function prices(overrides: Partial<ContractLine["prices"]> = {}): ContractLine["prices"] {
  return { ...sampleContractLine.prices, ...overrides };
}

const ADJUSTED: NonNullable<ContractLine["inflation"]> = {
  series_id: 1,
  series_name: SERIES_NAME,
  target_month: "2025-08",
  factor: "1.1307",
};

describe("pricesCaption — подпись цен над таблицей", () => {
  it("«Своя ставка» без ряда: цены как в файле договора", () => {
    expect(pricesCaption(prices(), null, null, undefined, false)).toBe(
      `Цены как в файле договора: с НДС 20${NB}%, без приведения`
    );
  });

  it("«Единая» по ставке КП с приведением: ставка КП и месяц в дательном падеже", () => {
    const caption = pricesCaption(
      prices({ vat_mode: "single", single_rate: "22.00" }),
      ADJUSTED,
      null,
      SERIES_NAME,
      true
    );
    expect(caption).toBe(
      `Цены с НДС 22${NB}% (ставка КП), приведены к августу 2025 по ряду «${SERIES_NAME}»`
    );
  });

  it("«Единая» не по ставке КП — без пометки «ставка КП»", () => {
    const caption = pricesCaption(
      prices({ vat_mode: "single", single_rate: "20" }),
      null,
      null,
      undefined,
      false
    );
    expect(caption).toBe(`Цены с НДС 20${NB}%, без приведения`);
  });

  it("«Без НДС» без ряда", () => {
    expect(pricesCaption(prices({ vat_mode: "net" }), null, null, undefined, false)).toBe(
      "Цены без НДС, без приведения"
    );
  });

  it("«Без НДС» с приведением", () => {
    expect(pricesCaption(prices({ vat_mode: "net" }), ADJUSTED, null, SERIES_NAME, false)).toBe(
      `Цены без НДС, приведены к августу 2025 по ряду «${SERIES_NAME}»`
    );
  });

  it("«Своя ставка» с приведением: ставка файла", () => {
    expect(pricesCaption(prices(), ADJUSTED, null, SERIES_NAME, false)).toBe(
      `Цены с НДС 20${NB}% (ставка файла), приведены к августу 2025 по ряду «${SERIES_NAME}»`
    );
  });

  it("дробная ставка печатается без хвостовых нулей: «16,5 %»", () => {
    const caption = pricesCaption(
      prices({ vat_mode: "single", single_rate: "16.50" }),
      null,
      null,
      undefined,
      true
    );
    expect(caption).toBe(`Цены с НДС 16,5${NB}% (ставка КП), без приведения`);
  });

  it("отказ приведения: причина — в подписи, режим НДС не мешает", () => {
    const refusal = { code: "amendment_date_missing", detail: "У допсоглашения нет даты." };
    expect(pricesCaption(prices(), null, refusal, SERIES_NAME, false)).toBe(
      "Цены без приведения: У допсоглашения нет даты."
    );
  });

  it("база НДС строки неизвестна: «как в файле» без ставки", () => {
    expect(
      pricesCaption(prices({ own_only: true, base_rate: null }), null, null, undefined, false)
    ).toBe("Цены как в файле договора, без приведения");
  });
});

describe("panelHref — возврат к панели строки КП", () => {
  const returnTo: ReturnTo = { tender_id: 5, round_id: 8, offer_id: 31, kp_line_id: 7001 };
  const base = "/tenders/5/rounds/8/our-price/offers/31?line=7001";

  const none = { vat: null, rate: null, series: null, inflation: null } as const;

  it("«Единая 20 %», ряд 2, «Привести»: четыре ключа экрана тендера (A5.6)", () => {
    expect(panelHref(returnTo, { vat: "single", rate: "20", series: 2, inflation: 2 })).toBe(
      `${base}&vat_mode=single&single_rate=20&series=2&inflation=adjust`
    );
  });

  it("«Привести» не нажато: ряд едет, inflation=adjust — нет", () => {
    const href = panelHref(returnTo, { vat: "single", rate: "20", series: 2, inflation: null });
    expect(href).toBe(`${base}&vat_mode=single&single_rate=20&series=2`);
  });

  it("панель «Без НДС», ставка сохранена в адресе: single_rate едет и при net", () => {
    expect(panelHref(returnTo, { vat: "net", rate: "20", series: null, inflation: null })).toBe(
      `${base}&vat_mode=net&single_rate=20`
    );
  });

  it("«Своя ставка» и без ряда: vat_mode=own, ничего больше", () => {
    expect(panelHref(returnTo, { ...none, vat: "own" })).toBe(`${base}&vat_mode=own`);
  });

  it("положение панели не известно (null): только line и ряд, vat_mode не пишется", () => {
    expect(panelHref(returnTo, { ...none, series: 2, inflation: 2 })).toBe(`${base}&series=2&inflation=adjust`);
    expect(panelHref(returnTo, none)).toBe(base);
  });
});

describe("пояснения полосы и пометка «Смета не последняя»", () => {
  it("пометка называет ДС и дату; у основной — «основная смета»", () => {
    expect(notLatestNote({ amendment_no: 2, loaded_on: "2026-10-05" })).toBe(
      "Смета не последняя: после неё загружена смета ДС № 2 от 05.10.2026; панель теперь берёт аналоги из неё"
    );
    expect(notLatestNote({ amendment_no: null, loaded_on: "2026-09-02" })).toBe(
      "Смета не последняя: после неё загружена основная смета от 02.09.2026; панель теперь берёт аналоги из неё"
    );
  });

  it("«В панели цены…» называет ставку КП, месяц этапа и ряд", () => {
    expect(panelNote("own", sampleContractLineOrigin, SERIES_NAME)).toBe(
      `В панели цены: с НДС 22${NB}% по ставке КП, приведены к августу 2025 по ряду «${SERIES_NAME}».`
    );
    expect(panelNote("single", sampleContractLineOrigin, null, "20")).toBe(
      `В панели цены: с НДС 20${NB}% по единой ставке, без приведения.`
    );
    expect(panelNote("net", sampleContractLineOrigin, null)).toBe(
      "В панели цены: без НДС, без приведения."
    );
  });
});

describe("кнопка скачивания исходного файла", () => {
  it("подпись зависит от происхождения сметы", () => {
    expect(downloadLabel(false)).toBe("Скачать файл сметы");
    expect(downloadLabel(true)).toBe("Скачать файл тендера");
  });

  it("подсказка несёт имя файла", () => {
    expect(downloadHint(false, "a.xlsx")).toBe(
      "Исходный файл сметы, как его загрузили в договор: a.xlsx"
    );
    expect(downloadHint(true, "a.xlsx")).toBe(
      "Смета договора взята из КП победителя. Файл — весь этап тендера, с предложениями всех участников: a.xlsx"
    );
  });
});
