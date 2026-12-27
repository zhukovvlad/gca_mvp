import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { compositionToneClass } from "@/components/ui-domain/compositionTones";
import { ourPriceOfferFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, OurPriceOffer, OurPriceTotals } from "@/types/domain";

import { NotComparableBreakdown } from "./NotComparableBreakdown";
import { useWhyState } from "./breakdownUi";
import { OfferComposition } from "./OfferComposition";
import type { OfferFilter } from "./offerFilter";
import { COMPOSITION_COMPARED_NOTE, TILE_LABEL, VOLUME_COMPOSITION_NOTE } from "./ourPriceCopy";
import type { VatView } from "./money";
import { ourPriceVolumeOfferFixture } from "@/test/fixtures";

const pair = (net: string, shown: string | null = net): MoneyPair => ({ net, shown });

function offerWith(totals: Partial<OurPriceTotals>, lines = ourPriceOfferFixture().lines): OurPriceOffer {
  const offer = ourPriceOfferFixture();
  const participant = { ...offer.participants[0], totals: { ...offer.participants[0].totals!, ...totals } };
  return { ...offer, participants: [participant], lines };
}

function renderComposition(offer: OurPriceOffer, filter: OfferFilter = "all", onFilter: (f: OfferFilter) => void = () => undefined) {
  return renderWithProviders(
    <OfferComposition offer={offer} vat="net" filter={filter} onFilter={onFilter} onOpenWhy={() => undefined} whyOpen={false} />
  );
}

/** Страница в малом: фильтр, состояние разбора и сам разбор — как на `OurPriceOfferPage`. */
function Harness({ offer, vat = "net" }: { offer: OurPriceOffer; vat?: VatView }) {
  const [filter, setFilter] = useState<OfferFilter>("all");
  const why = useWhyState(filter, setFilter);
  return (
    <>
      <OfferComposition
        offer={offer}
        vat={vat}
        filter={filter}
        onFilter={why.setFilter}
        onOpenWhy={() => why.setFilter(filter === "not_comparable" ? "all" : "not_comparable")}
        whyOpen={filter === "not_comparable"}
        highlight={why.why.highlight}
        onHighlight={why.toggleHighlight}
        onAsk={why.pickAsk}
      />
      {filter === "not_comparable" && (
        <NotComparableBreakdown
          offer={offer}
          vat={vat}
          canOpenCatalog={false}
          onOpenLine={() => undefined}
          selected={why.why.reason}
          highlight={why.why.highlight}
          onSelect={why.pickReason}
          onClose={() => why.setFilter("all")}
        />
      )}
    </>
  );
}

describe("OfferComposition: фильтры «Из чего состоит КП»", () => {
  it("щелчок по строке свежих — фильтр, повторный — снятие", () => {
    const picked: string[] = [];
    renderComposition(ourPriceOfferFixture(), "above_freshest", (f) => picked.push(f));
    expect(screen.getByTestId("tile-above_freshest")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("tile-above_freshest"));
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(picked).toEqual(["all", "below_lowest"]);
  });
});

/**
 * Подпись покрытия самых свежих по таблице спеки §2.12: «null — не 0». Четыре случая в блоке состава:
 * пусто, нет датированных, часть, все.
 */
describe("покрытие самых свежих расценок (§2.12): состав КП", () => {
  const CASES = [
    {
      name: "нет сравнимых строк: «—» без подписи",
      totals: { comparable_lines: 0, freshest_lines: 0, over_freshest: null },
      money: "—",
      note: null,
    },
    {
      name: "сравнимые есть, датированных нет: «—» и «нет датированных расценок»",
      totals: { comparable_lines: 4, freshest_lines: 0, over_freshest: null },
      money: "—",
      note: "у сравнимых строк нет датированных расценок",
    },
    {
      name: "часть: сумма и «по 3 из 4 строк»",
      totals: { comparable_lines: 4, freshest_lines: 3, over_freshest: pair("7000.00", "8540.00") },
      money: "+7,00 тыс ₽",
      note: "по 3 из 4 строк",
    },
    {
      name: "все: сумма без подписи",
      totals: { comparable_lines: 4, freshest_lines: 4, over_freshest: pair("9000.00", "10980.00") },
      money: "+9,00 тыс ₽",
      note: null,
    },
  ] as const;

  it.each(CASES)("плитка: $name", ({ totals, money, note }) => {
    renderComposition(offerWith(totals));
    expect(screen.getByTestId("tile-above_freshest")).toHaveTextContent(money);
    if (note === null) expect(screen.queryByTestId("freshest-coverage")).not.toBeInTheDocument();
    else expect(screen.getByTestId("freshest-coverage")).toHaveTextContent(note);
  });

  it("ноль у непустого покрытия печатается нулём, а пустое покрытие — прочерком (null — не 0)", () => {
    renderComposition(offerWith({ comparable_lines: 2, freshest_lines: 2, over_freshest: pair("0.00") }));
    expect(screen.getByTestId("tile-above_freshest")).toHaveTextContent("0 ₽");
    expect(screen.getByTestId("tile-above_freshest")).not.toHaveTextContent("—");
  });
});

describe("подсказка строки «не разобраны»", () => {
  it("называет строки, похожие на комплект", () => {
    renderComposition(ourPriceOfferFixture());
    expect(screen.getByTestId("tile-not_comparable")).toHaveAttribute("title", expect.stringContaining("похожие на комплект"));
  });
});

describe("нейтральные подписи строк состава", () => {
  it("у строк «выше» нет слов про торг, только счёт строк", () => {
    renderComposition(ourPriceOfferFixture());
    for (const key of ["above_lowest", "above_freshest"] as const) {
      expect(screen.getByTestId(`tile-${key}`)).toHaveTextContent(TILE_LABEL[key]);
      expect(screen.getByTestId(`tile-${key}`).textContent).not.toMatch(/торг/i);
      expect(screen.getByTestId(`tile-${key}`)).toHaveTextContent(/\d+\s+(строка|строки|строк)|по разделам/);
    }
  });
});

/** Итоги участника: корзины состояний и причин «нет истории» собраны по списку причин. */
function totalsOf(reasons: Record<string, [number, string]>): OurPriceTotals {
  const byState: Record<string, { lines: number; amount: MoneyPair | null; by_reason?: Record<string, unknown> }> = {};
  for (const [key, [lines, net]] of Object.entries(reasons)) {
    const amount = pair(net, (Number(net) * 1.2).toFixed(2));
    if (key.startsWith("no_history:")) {
      const bucket = (byState.no_history ??= { lines: 0, amount, by_reason: {} });
      bucket.lines += lines;
      (bucket.by_reason as Record<string, unknown>)[key.slice("no_history:".length)] = { lines, amount };
    } else {
      byState[key] = { lines, amount };
    }
  }
  const sum = Object.values(reasons).reduce((acc, [, net]) => acc + Number(net), 0);
  return {
    over_lowest: null,
    over_freshest: null,
    comparable_lines: 4,
    freshest_lines: 0,
    below: null,
    below_lines: 0,
    unit_mismatch_lines: 2,
    unit_mismatch_amount: pair("500.00"),
    not_comparable: { total: pair(sum.toFixed(2)), by_state: byState as OurPriceTotals["not_comparable"]["by_state"] },
    comparable_amount: pair("5000.00"),
    kp_total: pair("10000.00"),
    outside_lines: pair("500.00"),
  };
}

describe("кнопка «Почему не с чем сравнить»", () => {
  it("суммы групп — точным сложением строк ответа: ждёт + каталог, подрядчик, данные объекта; в виде «с НДС» — свои строки", () => {
    // 0.10 + 0.20 в числах с плавающей точкой — не 0.30; здесь — строки.
    const offer = offerWith(
      totalsOf({
        in_progress: [1, "0.10"],
        "no_history:no_params": [1, "0.20"],
        lump_sum: [1, "800.00"],
        no_price: [1, "200.00"],
        no_area: [1, "500.00"],
      })
    );
    const { unmount } = renderWithProviders(<Harness offer={offer} />);
    const summary = () => screen.getByTestId("why-cta").getAttribute("title")?.replace(/\s+/g, " ");
    expect(summary()).toContain("0,30 ₽ может сдвинуть каталог, 1 000,00 ₽ — вопрос подрядчику, 500,00 ₽ — данные объекта");
    unmount();
    renderWithProviders(<Harness offer={offer} vat="shown" />);
    expect(summary()).toContain("0,36 ₽ может сдвинуть каталог, 1 200,00 ₽ — вопрос подрядчику");
  });

  it("раскрытие и «Свернуть»: фокус остаётся на кнопке после обоих", () => {
    const offer = offerWith(totalsOf({ in_progress: [1, "100.00"], lump_sum: [1, "50.00"] }));
    renderWithProviders(<Harness offer={offer} />);
    const cta = screen.getByTestId("why-cta");
    cta.focus();
    fireEvent.click(cta);
    expect(screen.getByTestId("breakdown")).toBeInTheDocument();
    expect(cta).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(cta);

    const close = screen.getByTestId("why-close");
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByTestId("breakdown")).toBeNull();
    expect(cta).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(screen.getByTestId("why-cta"));
  });
});

describe("разделы, сравнённые целиком, в «Из чего состоит КП»", () => {
  const text = () => screen.getByTestId("part-compared").getAttribute("title")?.replace(/\s+/g, " ") ?? "";

  it("к числу строк — «и N разделов целиком»", () => {
    renderComposition(offerWith({ comparable_lines: 4, compared_sections: 2 }));
    expect(text()).toContain("4 стр. · и 2 раздела целиком. ");
  });

  it("разделов нет — подпись прежняя", () => {
    renderComposition(offerWith({ comparable_lines: 4, compared_sections: 0 }));
    expect(text()).toContain("4 стр.");
    expect(text()).not.toContain("целиком");
  });
});

describe("оценка по объёмам", () => {
  const volumeOffer = (negative: MoneyPair): OurPriceOffer => {
    const offer = ourPriceVolumeOfferFixture({ negative });
    const [participant] = offer.participants;
    return {
      ...offer,
      participants: [
        {
          ...participant,
          totals: {
            ...(participant.totals as OurPriceTotals),
            kp_total: pair("150000000", "183000000"),
            comparable_amount: pair("80000000", "97600000"),
            unit_mismatch_amount: pair("0", "0"),
            not_comparable: {
              total: pair("100000000", "122000000"),
              by_state: {
                no_history: {
                  lines: 2,
                  amount: pair("100000000", "122000000"),
                  by_reason: { no_family: { lines: 2, amount: pair("100000000", "122000000") } },
                },
              },
            },
            outside_lines: pair("0", "0"),
          },
        },
      ],
    };
  };
  const block = () => screen.getByTestId("composition");
  const text = () => (block().textContent ?? "").replace(/\s/g, " ");

  it("с корректировками: ни полосы, ни процентов, суммы прежние и строка корректировок", () => {
    renderComposition(volumeOffer(pair("-30000000", "-36600000")));
    expect(screen.queryByTestId("breakdown-strip")).not.toBeInTheDocument();
    expect(text()).not.toContain("%");
    expect(screen.getByTestId("tile-all").textContent?.replace(/\s/g, " ")).toContain("150 млн ₽");
    expect(text()).toContain("80,00 млн ₽");
    expect(screen.getByTestId("part-corrections").textContent?.replace(/\s/g, " ")).toContain(
      "В том числе корректировки со знаком минус — −30,00 млн ₽"
    );
  });

  const comparedTitle = () => screen.getByTestId("part-compared").getAttribute("title") ?? "";

  it("без отрицательных сумм блок прежний; подпись — против самых низких и свежих расценок", () => {
    renderComposition(volumeOffer(pair("0", "0")));
    expect(screen.getByTestId("strip-bar")).toBeInTheDocument();
    expect(screen.getByTestId("part-compared").textContent).toMatch(/\d\s*%/);
    expect(screen.queryByTestId("part-corrections")).not.toBeInTheDocument();
    expect(comparedTitle()).toContain(VOLUME_COMPOSITION_NOTE);
  });

  it("при area отрицательного вывода нет и подпись прежняя", () => {
    const offer = volumeOffer(pair("-30000000", "-36600000"));
    renderComposition({ ...offer, tender: { ...offer.tender, price_basis: "area" } });
    expect(screen.getByTestId("strip-bar")).toBeInTheDocument();
    expect(screen.queryByTestId("part-corrections")).not.toBeInTheDocument();
    expect(comparedTitle()).toContain(COMPOSITION_COMPARED_NOTE);
  });
});

describe("штриховка в полосе состава", () => {
  it("есть только у части «разные единицы»", () => {
    renderComposition(ourPriceOfferFixture());
    const segments = Array.from(screen.getByTestId("strip-bar").querySelectorAll<HTMLElement>('[data-testid^="seg-"]'));
    expect(segments.length).toBeGreaterThan(1);
    const hatch = compositionToneClass("hatch").split(" ")[0];
    expect(segments.filter((seg) => seg.classList.contains(hatch)).map((seg) => seg.dataset.testid)).toEqual(["seg-unit_mismatch"]);
  });
});
