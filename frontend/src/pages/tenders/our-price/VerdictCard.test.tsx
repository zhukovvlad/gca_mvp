import { useState } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ourPriceOfferFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, OurPriceOffer } from "@/types/domain";

import { AllContractsTable } from "./AllContractsTable";
import { VerdictCard } from "./VerdictCard";
import { VERDICT_NO_CLASS, VERDICT_NO_HISTORY, VERDICT_NO_PCT } from "./ourPriceCopy";
import type { VatView } from "./money";

const pair = (net: string, shown: string | null = null): MoneyPair => ({ net, shown });

interface Spec {
  /** Цены договоров класса объекта; прочие классы — в `others`. */
  cls?: string[];
  others?: string[];
  kp?: MoneyPair | null;
  median?: MoneyPair | null;
  pct?: string | null;
  whole?: MoneyPair | null;
  lowest?: MoneyPair | null;
  patch?: Partial<OurPriceOffer["participants"][0]>;
  /** Наш договор класса на эту площадь и разница КП с ним. */
  medianWhole?: MoneyPair | null;
  difference?: MoneyPair | null;
}

/** Ответ страницы участника: договоры истории по заданным ценам, медиана, процент и «на весь объект» — из `Spec`. */
function offerOf(spec: Spec = {}): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const template = base.history.contracts[0];
  const cls = spec.cls ?? ["100000", "120000"];
  const others = spec.others ?? [];
  const contracts = [
    ...cls.map((_, i) => ({ ...template, id: 100 + i, object_title: `Объект ${100 + i}`, rate_class: base.tender.rate_class })),
    ...others.map((_, i) => ({ ...template, id: 200 + i, object_title: `Объект ${200 + i}`, rate_class: { id: 9, title: "Класс 9" } })),
  ];
  const prices = [...cls, ...others];
  const lowest = spec.lowest === undefined ? pair(cls[0] ?? "0") : spec.lowest;
  return {
    ...base,
    history: { ...base.history, contracts, per_sqm: contracts.map((c, i) => ({ contract_id: c.id, net: prices[i], shown: null })) },
    participants: [
      {
        ...base.participants[0],
        per_sqm: spec.kp === undefined ? pair("110000") : spec.kp,
        class_median_per_sqm: spec.median === undefined ? pair("110000") : spec.median,
        class_median_pct: spec.pct === undefined ? "10.0" : spec.pct,
        class_median_whole: spec.medianWhole === undefined ? pair("13470000000") : spec.medianWhole,
        to_class_median: spec.difference === undefined ? pair("2050000000") : spec.difference,
        totals: { ...base.participants[0].totals!, kp_total: pair("15510000000") },
        ...spec.patch,
      },
    ],
    total: {
      ...base.total,
      whole: spec.whole === undefined ? pair("500000.00") : spec.whole,
      ours_class_per_sqm: lowest === null ? null : { min: lowest, max: lowest },
    },
  };
}

function Harness({ offer, vat = "net" }: { offer: OurPriceOffer; vat?: VatView }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <VerdictCard offer={offer} vat={vat} allOpen={open} onToggleAll={() => setOpen((v) => !v)} />
      {open && <AllContractsTable offer={offer} vat={vat} />}
    </>
  );
}

const card = () => screen.getByTestId("verdict-card");

/** Текст с обычными пробелами вместо неразрывных. */
const plain = (testId: string) => (screen.getByTestId(testId).textContent ?? "").replace(/\s+/g, " ").trim();

describe("VerdictCard", () => {
  it("сумма КП, разница и процент — из kp_total, to_class_median и class_median_pct, без пересчёта", () => {
    renderWithProviders(<Harness offer={offerOf({ pct: "15.2", difference: pair("2050000000") })} />);
    expect(plain("verdict-kp")).toBe("15,51 млрд ₽");
    expect(plain("verdict-median")).toBe("медиана наших договоров класса на эту площадь 13,47 млрд ₽");
    expect(card()).toHaveTextContent("КП дороже на");
    expect(plain("verdict-difference")).toBe("2,05 млрд ₽");
    expect(screen.getByTestId("verdict-difference")).toHaveClass("text-delta-up");
    expect(plain("verdict-pct")).toBe("+15,2 %");
    expect(screen.getByTestId("verdict-base")).toHaveTextContent("к медиане наших договоров класса");
  });

  it("процент к медиане и сумма «на весь объект» — каждое со своей базой и своим знаком", () => {
    renderWithProviders(<Harness offer={offerOf({ median: pair("115000"), pct: "-4.3", difference: pair("-700000000"), whole: pair("1530000.00"), kp: pair("110000"), lowest: pair("100000") })} />);
    const pct = screen.getByTestId("verdict-pct");
    expect(pct).toHaveTextContent("−4,3 %");
    expect(pct).toHaveClass("text-delta-down");
    expect(card()).toHaveTextContent("КП ниже на");
    expect(plain("verdict-difference")).toBe("700 млн ₽");
    expect(screen.getByTestId("verdict-difference")).toHaveClass("text-delta-down");
    const whole = screen.getByTestId("verdict-whole");
    expect(whole).toHaveTextContent("+1,53 млн ₽");
    expect(whole).toHaveClass("text-delta-up");
    expect(screen.getByTestId("verdict-note")).toHaveTextContent(
      "к нижней границе наших договоров класса — самому дешёвому из них, 100 000,00 ₽/м²"
    );
    expect(plain("strip-median-flag")).toBe("медиана класса 115 000");
    expect(plain("strip-me-flag")).toBe("КП 110 000 ₽/м²");
  });

  it("сумма в «млрд» со знаком минус — своей базой и тоном «delta-down», независимо от знака процента", () => {
    renderWithProviders(<Harness offer={offerOf({ pct: "8.2", whole: pair("-1234500000.00") })} />);
    expect(screen.getByTestId("verdict-pct")).toHaveClass("text-delta-up");
    const whole = screen.getByTestId("verdict-whole");
    expect(whole).toHaveTextContent("−1,23 млрд ₽");
    expect(whole).toHaveClass("text-delta-down");
    expect(whole.className).not.toContain("text-delta-up");
  });

  it("один договор класса: «наш договор класса», без строки про нижнюю границу — это та же цена", () => {
    renderWithProviders(<Harness offer={offerOf({ cls: ["100000"], others: ["130000"], median: pair("100000"), lowest: pair("100000") })} />);
    expect(plain("verdict-median")).toBe("наш договор класса на эту площадь 13,47 млрд ₽");
    expect(screen.getByTestId("verdict-base")).toHaveTextContent("к нашему договору класса");
    expect(screen.queryByTestId("verdict-whole")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-rank")).toHaveTextContent("В классе он один: Объект 100, 2025.");
    expect(plain("strip-median-flag")).toBe("наш договор класса 100 000");
  });

  it("медиана ≤ 0: суммы есть, процента нет; разница без цвета с причиной словами; ни Infinity, ни NaN, ни %", () => {
    renderWithProviders(<Harness offer={offerOf({ cls: ["0", "0"], median: pair("0.00"), pct: null, medianWhole: pair("0"), difference: pair("550000000"), whole: pair("550000000.00"), lowest: pair("0.00") })} />);
    const main = screen.getByTestId("verdict-main");
    expect(main).toHaveTextContent("Разница");
    expect(plain("verdict-difference")).toBe("+550 млн ₽");
    expect(screen.getByTestId("verdict-difference").className).not.toContain("text-delta-");
    expect(main).not.toHaveTextContent("%");
    expect(screen.getByTestId("verdict-no-pct")).toHaveTextContent(VERDICT_NO_PCT);
    expect(screen.queryByTestId("verdict-pct")).not.toBeInTheDocument();
    expect(plain("verdict-kp")).toBe("15,51 млрд ₽");
    expect(card().textContent).not.toMatch(/Infinity|NaN/);
  });

  it("процент «0.0» и «-0.0» — «0,0 %» без знака и тона, «КП на уровне медианы», разница рядом", () => {
    for (const pct of ["0.0", "-0.0"]) {
      const view = renderWithProviders(<Harness offer={offerOf({ pct, difference: pair("0"), whole: pair("0.00"), kp: pair("110000"), median: pair("110000") })} />);
      const big = screen.getByTestId("verdict-pct");
      expect(plain("verdict-pct")).toBe("0,0 %, разница 0 ₽");
      expect(big).toHaveAttribute("data-sign", "0");
      expect(big.className).not.toContain("text-delta-");
      expect(card()).toHaveTextContent("КП на уровне медианы");
      expect(screen.queryByTestId("verdict-whole")).not.toBeInTheDocument();
      expect(screen.queryByTestId("verdict-difference")).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it("нет ₽/м² (нет площади, база НДС неизвестна): сумма КП видна, вместо сравнения — причина; кольца КП на линии нет", () => {
    const titles = {
      no_area: "У объекта нет площади — ₽/м² не посчитать",
      unknown_vat_base: "База НДС КП неизвестна — сравнение недоступно",
    } as const;
    for (const reason of ["no_area", "unknown_vat_base"] as const) {
      const view = renderWithProviders(
        <Harness offer={offerOf({ kp: null, pct: null, medianWhole: null, difference: null, patch: { per_sqm_reason: reason } })} />
      );
      expect(screen.getByTestId("verdict-reason")).toHaveTextContent(titles[reason]);
      expect(plain("verdict-kp")).toBe("15,51 млрд ₽");
      expect(screen.queryByTestId("verdict-difference")).not.toBeInTheDocument();
      expect(screen.queryByTestId("strip-me-flag")).not.toBeInTheDocument();
      expect(screen.getByTestId("strip-median-flag")).toBeInTheDocument();
      expect(screen.queryByTestId("verdict-whole")).not.toBeInTheDocument();
      expect(screen.getByTestId("verdict-rank")).toHaveTextContent("Наших договоров этого вида работ: 2");
      view.unmount();
    }
  });

  it("медианы нет: процента и разницы нет, подпись — «нет истории» либо «нет класса»", () => {
    const cases: Array<[string[], string[], string]> = [
      [[], [], VERDICT_NO_HISTORY],
      [[], ["100000"], VERDICT_NO_CLASS],
    ];
    for (const [cls, others, text] of cases) {
      const view = renderWithProviders(
        <Harness offer={offerOf({ cls, others, median: null, pct: null, whole: null, lowest: null, medianWhole: null, difference: null })} />
      );
      expect(screen.getByTestId("verdict-no-median")).toHaveTextContent(text);
      expect(screen.queryByTestId("verdict-pct")).not.toBeInTheDocument();
      expect(screen.queryByTestId("verdict-median")).not.toBeInTheDocument();
      expect(screen.queryByTestId("verdict-difference")).not.toBeInTheDocument();
      expect(screen.getByTestId("verdict-note")).toHaveTextContent("не с чем сравнить");
      expect(screen.queryByTestId("strip-median-flag")).not.toBeInTheDocument();
      // Цена КП за м² остаётся на виду и без договоров.
      expect(screen.getByTestId("strip-me-flag")).toBeInTheDocument();
      view.unmount();
    }
  });

  it("ранг строгий и таблица «Все договоры»: «вровень» отдельно от «ниже всех»; КП на своём месте с тоном по знаку процента", () => {
    renderWithProviders(
      <Harness offer={offerOf({ cls: ["100000", "110000.004", "130000"], kp: pair("110000"), median: pair("115000"), pct: "-4.3" })} />
    );
    const rank = screen.getByTestId("verdict-rank");
    expect(rank).toHaveTextContent("КП дороже 1, вровень с 1 и дешевле 1 из 3 наших договоров этого вида работ");
    const toggle = screen.getByTestId("verdict-all-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("all-contracts")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const table = screen.getByTestId("all-contracts");
    const rows = within(table).getAllByRole("row").map((r) => r.textContent);
    // Заголовок, затем по возрастанию цены; КП (110 000,00) — после 100 000,00, перед договором 110 000,004.
    expect(rows.map((t) => /Это КП/.test(t ?? ""))).toEqual([false, false, true, false, false]);
    expect(screen.getByTestId("all-row-me-price")).toHaveClass("text-delta-down");
    expect(screen.getByTestId("all-row-me-price")).toHaveTextContent("110 000");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("all-contracts")).not.toBeInTheDocument();
  });
});

describe("VerdictCard: разделы, сравнённые целиком", () => {
  const offerWithSections = (compared_sections: number | undefined) => {
    const offer = offerOf();
    const totals = { ...offer.participants[0].totals!, comparable_lines: 12, compared_sections };
    return { ...offer, participants: [{ ...offer.participants[0], totals }] };
  };

  it.each([
    [1, "1 раздел"],
    [2, "2 раздела"],
    [5, "5 разделов"],
    [11, "11 разделов"],
    [21, "21 раздел"],
  ])("%i: «и %s целиком» при числе строк", (n, word) => {
    renderWithProviders(<Harness offer={offerWithSections(n)} />);
    expect(screen.getByTestId("verdict-compared").textContent?.replace(/\s+/g, " ")).toBe(
      `Сравнено: 12 стр. и ${word} целиком`
    );
  });

  it.each([0, undefined])("разделов %s — текст прежний", (n) => {
    renderWithProviders(<Harness offer={offerWithSections(n)} />);
    expect(screen.queryByTestId("verdict-compared")).not.toBeInTheDocument();
    expect(card()).not.toHaveTextContent("целиком");
  });
});
