import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ourPriceLineFixture, ourPriceOfferFixture, ourPriceSectionOfferFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { OurPriceOffer } from "@/types/domain";

import { OfferArticlesTable } from "./OfferArticlesTable";

const table = (offer: OurPriceOffer, props: Partial<Parameters<typeof OfferArticlesTable>[0]> = {}) => (
  <OfferArticlesTable
    offer={offer}
    vat="net"
    filter="all"
    initialOpen="11"
    rateClass="К"
    onOpenLine={() => {}}
    {...props}
  />
);

describe("таблица статей: строки без цены", () => {
  it("строки раздела свёрнуты, затем «только они»: строки без цены показаны", () => {
    const offer = ourPriceSectionOfferFixture();
    offer.lines = offer.lines.map((l) => (l.position_item_id === 1 ? { ...l, state: "no_price" as const } : l));
    renderWithProviders(table(offer, { entryLine: 1 }));
    expect(screen.getByTestId("line-1")).toBeInTheDocument();
    fireEvent.click(screen.getAllByTestId("section-lines-toggle")[0]);
    expect(screen.queryByTestId("line-1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "только они" }));
    expect(screen.getByTestId("line-1")).toBeInTheDocument();
  });
});

describe("таблица статей: длинный плоский список", () => {
  const long = (): OurPriceOffer => ({
    ...ourPriceOfferFixture(),
    lines: Array.from({ length: 230 }, (_, index) =>
      ourPriceLineFixture({ position_item_id: 1000 + index, article_id: 11, category_id: 11, title: `Работа ${index}` })
    ),
  });
  const sorted = () => fireEvent.click(screen.getByRole("button", { name: /Сумма КП/ }));

  it("все строки лежат в странице по одному разу, и строка-образец не адресуется", () => {
    renderWithProviders(table(long()));
    sorted();
    expect(document.querySelectorAll("[data-line-open]")).toHaveLength(230);
    expect(screen.getAllByTestId(/^line-\d+$/)).toHaveLength(230);
    expect(screen.getByRole("table")).toContainElement(screen.getByTestId("line-1229"));
  });

  it("щелчок по строке открывает её, подсвечена только открытая", () => {
    const onOpenLine = vi.fn();
    const offer = long();
    const view = renderWithProviders(table(offer, { onOpenLine }));
    sorted();
    fireEvent.click(within(screen.getByTestId("line-1200")).getByRole("button"));
    expect(onOpenLine).toHaveBeenCalledWith(1200);
    view.rerender(table(offer, { onOpenLine, openLine: 1200 }));
    expect(document.querySelectorAll('[data-open="true"]')).toHaveLength(1);
    expect(screen.getByTestId("line-1200")).toHaveAttribute("data-open", "true");
    view.rerender(table(offer, { onOpenLine, openLine: 1201 }));
    expect(screen.getByTestId("line-1200")).not.toHaveAttribute("data-open");
    expect(screen.getByTestId("line-1201")).toHaveAttribute("data-open", "true");
  });
});
