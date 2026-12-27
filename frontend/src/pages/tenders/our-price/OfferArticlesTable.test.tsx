import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

describe("таблица статей: другие сортировки", () => {
  const range = (min: string) => ({
    min: { net: min, shown: min },
    median: { net: "9000", shown: "9000" },
    max: { net: "9000", shown: "9000" },
  });
  const line = (id: number, unit: string | null, quantity: string | null, min: string | null) =>
    ourPriceLineFixture({
      position_item_id: id,
      article_id: 11,
      category_id: 11,
      title: `Работа ${id}`,
      unit,
      quantity,
      range: min === null ? null : range(min),
    });
  // Объёмы и вилка различаются только порядком десятичных строк: «1000» меньше «200» посимвольно.
  const offer = (): OurPriceOffer => ({
    ...ourPriceOfferFixture(),
    lines: [line(1, "шт", "200", "30"), line(2, null, null, null), line(3, "м2", "1000", "4"), line(4, "м3", "5", "100")],
  });
  const order = () => [...document.querySelectorAll("[data-line-open]")].map((b) => Number(b.getAttribute("data-line-open")));
  const pick = async (name: string) => {
    await userEvent.click(screen.getByRole("button", { name: "Другие сортировки" }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name }));
  };
  const caption = () => screen.queryByTestId("sort-caption");

  it.each([
    ["По единице", "по единице", [3, 4, 1, 2], [1, 4, 3, 2]],
    ["По объёму", "по объёму", [4, 1, 3, 2], [3, 1, 4, 2]],
    ["По нижней границе вилки", "по нижней границе вилки", [3, 1, 4, 2], [4, 1, 3, 2]],
  ])("%s: сначала по возрастанию, повторно — по убыванию, пустые в конце", async (name, label, asc, desc) => {
    renderWithProviders(table(offer()));
    expect(caption()).toBeNull();
    await pick(name);
    expect(order()).toEqual(asc);
    expect(caption()).toHaveTextContent(`${label} ↑`);
    await userEvent.click(screen.getByRole("button", { name: "Другие сортировки" }));
    expect(await screen.findByRole("menuitemradio", { name })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("menuitemradio", { name }));
    expect(order()).toEqual(desc);
    expect(caption()).toHaveTextContent(`${label} ↓`);
    fireEvent.click(screen.getByTestId("tree-restore"));
    expect(caption()).toBeNull();
  });

  it("нижняя граница вилки берётся в показанном режиме НДС", async () => {
    const data = offer();
    data.lines = data.lines.map((l) =>
      l.position_item_id === 4 ? { ...l, range: { ...l.range!, min: { net: "100", shown: "1" } } } : l
    );
    renderWithProviders(table(data, { vat: "shown" }));
    await pick("По нижней границе вилки");
    expect(order()).toEqual([4, 3, 1, 2]);
  });
});
