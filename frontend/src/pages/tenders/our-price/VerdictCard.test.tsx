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

describe("VerdictCard", () => {
  it("процент к медиане и сумма «на весь объект» — каждое со своей базой рядом и своим знаком", () => {
    renderWithProviders(<Harness offer={offerOf({ median: pair("115000"), pct: "-4.3", whole: pair("1530000.00"), kp: pair("110000"), lowest: pair("100000") })} />);
    const pct = screen.getByTestId("verdict-pct");
    expect(pct).toHaveTextContent("−4,3%");
    expect(pct).toHaveClass("text-delta-down");
    expect(card()).toHaveTextContent("КП ниже");
    expect(screen.getByTestId("verdict-base")).toHaveTextContent("к медиане наших договоров класса · 115 000,00 ₽/м²");
    const whole = screen.getByTestId("verdict-whole");
    expect(whole).toHaveTextContent("+1,53 млн ₽");
    expect(whole).toHaveClass("text-delta-up");
    expect(screen.getByTestId("verdict-note")).toHaveTextContent(
      "к нижней границе наших договоров класса — самому дешёвому из них, 100 000,00 ₽/м²"
    );
    expect(screen.getByTestId("verdict-median")).toHaveTextContent("115 000,00");
    expect(screen.getByText("Наши договоры класса, медиана")).toBeInTheDocument();
  });

  it("сумма в «млрд» со знаком минус — своей базой и тоном «delta-down», независимо от знака процента", () => {
    renderWithProviders(<Harness offer={offerOf({ pct: "8.2", whole: pair("-1234500000.00") })} />);
    expect(screen.getByTestId("verdict-pct")).toHaveClass("text-delta-up");
    const whole = screen.getByTestId("verdict-whole");
    expect(whole).toHaveTextContent("−1,23 млрд ₽");
    expect(whole).toHaveClass("text-delta-down");
    expect(whole.className).not.toContain("text-delta-up");
  });

  it("один договор класса: «Наш договор класса», без «— самому дешёвому» и с пояснением про одну точку", () => {
    renderWithProviders(<Harness offer={offerOf({ cls: ["100000"], others: ["130000"], median: pair("100000"), lowest: pair("100000") })} />);
    expect(screen.getByText("Наш договор класса")).toBeInTheDocument();
    expect(screen.queryByText("Наши договоры класса, медиана")).not.toBeInTheDocument();
    const note = screen.getByTestId("verdict-note");
    expect(note).toHaveTextContent("к нижней границе наших договоров класса.");
    expect(note).not.toHaveTextContent("самому дешёвому");
    expect(note).toHaveTextContent("В классе один договор — Объект 100, 2025: и медиана, и нижняя граница — одна точка.");
    expect(screen.getByTestId("strip-median-flag")).toHaveTextContent("наш договор класса 100 000");
  });

  it("медиана ≤ 0: крупно цена КП и объяснение вместо процента; медиана числом и на шкале; сумма к нижней границе; ни Infinity, ни NaN, ни %", () => {
    renderWithProviders(<Harness offer={offerOf({ cls: ["0", "0"], median: pair("0.00"), pct: null, whole: pair("550000000.00"), lowest: pair("0.00") })} />);
    const main = screen.getByTestId("verdict-main");
    expect(main).toHaveTextContent("110 000,00");
    expect(main).not.toHaveTextContent("%");
    expect(screen.getByTestId("verdict-no-pct")).toHaveTextContent(VERDICT_NO_PCT);
    expect(screen.queryByTestId("verdict-pct")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-median")).toHaveTextContent("0,00");
    expect(screen.getByTestId("strip-median")).toHaveAttribute("data-value", "0.00");
    expect(screen.getByTestId("verdict-whole")).toHaveTextContent("+550,00 млн ₽");
    expect(card().textContent).not.toMatch(/Infinity|NaN/);
    // Как в макете: без процента черта того же цвета, что при плюсе.
    expect(screen.getByTestId("strip-me")).toHaveAttribute("data-tone", "up");
  });

  it("процент «0.0» и «-0.0» — «0,0 %» без знака и тона, «КП на уровне медианы»; нулевая сумма — «разница 0 ₽»", () => {
    for (const pct of ["0.0", "-0.0"]) {
      const view = renderWithProviders(<Harness offer={offerOf({ pct, whole: pair("0.00"), kp: pair("110000"), median: pair("110000") })} />);
      const big = screen.getByTestId("verdict-pct");
      expect(big).toHaveTextContent(/^0,0%$/);
      expect(big).toHaveAttribute("data-sign", "0");
      expect(big.className).not.toContain("text-delta-");
      expect(card()).toHaveTextContent("КП на уровне медианы");
      expect(screen.queryByTestId("verdict-whole")).not.toBeInTheDocument();
      expect(screen.getByTestId("verdict-note")).toHaveTextContent("разница 0 ₽");
      expect(screen.getByTestId("strip-me")).toHaveAttribute("data-tone", "eq");
      view.unmount();
    }
  });

  it("нет ₽/м² (нет площади, база НДС неизвестна): заголовок карточки — причина; КП — прочерк; медиана и шкала видны; на весь объект — не посчитать", () => {
    const titles = {
      no_area: "У объекта нет площади — ₽/м² не посчитать",
      unknown_vat_base: "База НДС КП неизвестна — сравнение недоступно",
    } as const;
    for (const reason of ["no_area", "unknown_vat_base"] as const) {
      const view = renderWithProviders(<Harness offer={offerOf({ kp: null, pct: null, patch: { per_sqm_reason: reason } })} />);
      expect(screen.getByTestId("verdict-reason")).toHaveTextContent(titles[reason]);
      expect(screen.getByTestId("verdict-kp")).toHaveTextContent("—");
      expect(screen.getByTestId("verdict-median")).toHaveTextContent("110 000,00");
      expect(screen.queryByTestId("strip-me")).not.toBeInTheDocument();
      expect(screen.getByTestId("strip-median")).toBeInTheDocument();
      expect(screen.getByTestId("verdict-note")).toHaveTextContent("На весь объект — не посчитать");
      expect(screen.getByTestId("verdict-rank")).toHaveTextContent("Наших договоров этого вида работ: 2");
      view.unmount();
    }
  });

  it("медианы нет: процента и суммы нет, подпись — «нет истории» либо «нет класса»; шкала с КП и точками других классов", () => {
    const cases: Array<[string[], string[], string]> = [
      [[], [], VERDICT_NO_HISTORY],
      [[], ["100000"], VERDICT_NO_CLASS],
    ];
    for (const [cls, others, text] of cases) {
      const view = renderWithProviders(<Harness offer={offerOf({ cls, others, median: null, pct: null, whole: null, lowest: null })} />);
      expect(screen.getByTestId("verdict-no-median")).toHaveTextContent(text);
      expect(screen.queryByTestId("verdict-pct")).not.toBeInTheDocument();
      expect(screen.getByTestId("verdict-median")).toHaveTextContent("—");
      expect(screen.getByTestId("verdict-note")).toHaveTextContent("не с чем сравнить");
      expect(screen.queryByTestId("strip-median")).not.toBeInTheDocument();
      expect(screen.getByTestId("strip-me")).toBeInTheDocument();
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
    expect(screen.getByTestId("all-row-me-price")).toHaveTextContent("110 000,00");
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
