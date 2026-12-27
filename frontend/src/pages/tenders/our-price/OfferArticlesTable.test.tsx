import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { nodeTotalsFixture, ourPriceLineFixture, ourPriceOfferFixture, ourPriceSectionOfferFixture } from "@/test/fixtures";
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

describe("таблица статей: отбор плиткой", () => {
  const two = (): OurPriceOffer => {
    const base = ourPriceOfferFixture();
    return {
      ...base,
      articles: [base.articles[0], { ...base.articles[0], work_category_id: 12, code: "02", title: "Статья 2", sort_order: 2 }],
      categories: [...base.categories, { id: 12, parent_id: null, code: "02", title: "Статья 2", sort_order: 2 }],
      node_totals: {
        categories: { "11": nodeTotalsFixture(2, 0), "12": nodeTotalsFixture(1, 1) },
        chapters: { "11": { "6000": nodeTotalsFixture(2, 0), "6100": nodeTotalsFixture(1, 0) }, "12": { "6000": nodeTotalsFixture(1, 1) } },
      },
      lines: [
        ourPriceLineFixture({
          position_item_id: 1,
          article_id: 11,
          category_id: 11,
          state: "unit_mismatch",
          chapter_path: [
            { chapter_item_id: 6000, title: "Смета КП", number: null },
            { chapter_item_id: 6100, title: "Подраздел", number: null },
          ],
        }),
        ourPriceLineFixture({ position_item_id: 2, article_id: 11, category_id: 11, state: "comparable" }),
        ourPriceLineFixture({ position_item_id: 3, article_id: 12, category_id: 12, state: "no_price" }),
      ],
    };
  };
  const closed = { initialOpen: null };
  const line = (id: number) => screen.queryByTestId(`line-${id}`);

  it("раскрывает статьи со своими строками, остальные прячет; «Все строки» возвращает как было", () => {
    const offer = two();
    const view = renderWithProviders(table(offer, closed));
    expect(line(1)).toBeNull();
    view.rerender(table(offer, { ...closed, filter: "unit_mismatch" }));
    expect(line(1)).toBeInTheDocument();
    expect(line(2)).toBeNull();
    expect(screen.queryByTestId("article-12")).toBeNull();
    view.rerender(table(offer, closed));
    expect(line(1)).toBeNull();
    expect(screen.getByTestId("article-12")).toBeInTheDocument();
  });

  it("статью можно свернуть; новый отбор раскрывает её снова", () => {
    const offer = two();
    const view = renderWithProviders(table(offer, { ...closed, filter: "unit_mismatch" }));
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    expect(line(1)).toBeNull();
    expect(screen.getByTestId("article-toggle-11")).toHaveAttribute("aria-expanded", "false");
    view.rerender(table(offer, { ...closed, filter: "not_comparable" }));
    view.rerender(table(offer, { ...closed, filter: "unit_mismatch" }));
    expect(line(1)).toBeInTheDocument();
  });

  it("стрелка раскрывает свёрнутую при отборе статью", () => {
    const offer = two();
    const view = renderWithProviders(table(offer, { ...closed, filter: "unit_mismatch" }));
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    view.rerender(table(offer, { ...closed, filter: "unit_mismatch", revealLine: 1 }));
    expect(line(1)).toBeInTheDocument();
  });

  it("под отбором только строки без цены: статья остаётся, строки открывает кнопка", () => {
    renderWithProviders(table(two(), { ...closed, filter: "not_comparable" }));
    expect(screen.getByTestId("article-12")).toBeInTheDocument();
    expect(line(3)).toBeNull();
    fireEvent.click(screen.getByTestId("show-no-price"));
    expect(line(3)).toBeInTheDocument();
  });

  it("«только они» и отбор без таких строк: одна подпись, статей нет", () => {
    renderWithProviders(table(two(), { ...closed, filter: "unit_mismatch" }));
    fireEvent.click(screen.getByRole("button", { name: "только они" }));
    expect(screen.queryByTestId("article-11")).toBeNull();
    expect(screen.getAllByTestId("lines-empty")).toHaveLength(1);
  });

  it("остаток статьи раскрыт, сравнённый раздел — нет: его строки отбору не отвечают", () => {
    renderWithProviders(table(ourPriceSectionOfferFixture(), { ...closed, filter: "above_lowest" }));
    expect(screen.getByTestId("section-row-kind:1")).toBeInTheDocument();
    expect(line(3)).toBeInTheDocument();
    expect(line(1)).toBeNull();
    fireEvent.click(screen.getByTestId("section-toggle-kind:1"));
    expect(line(1)).toBeInTheDocument();
  });

  it("в отборе больше 200 строк: статьи свёрнуты, у каждой число её строк", () => {
    const offer = two();
    offer.lines = [
      offer.lines[2],
      ...Array.from({ length: 201 }, (_, index) =>
        ourPriceLineFixture({ position_item_id: 1000 + index, article_id: 11, category_id: 11, state: "unit_mismatch" })
      ),
    ];
    const view = renderWithProviders(table(offer, { ...closed, filter: "unit_mismatch" }));
    expect(line(1000)).toBeNull();
    expect(screen.getByTestId("article-lines-11")).toHaveTextContent("201 строка");
    expect(screen.queryByTestId("article-12")).toBeNull();
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    expect(line(1000)).toBeInTheDocument();
    // Раскрытое при отборе в обычное дерево не переходит.
    view.rerender(table(offer, closed));
    expect(line(1000)).toBeNull();
    view.rerender(table(offer, { ...closed, filter: "unit_mismatch" }));
    expect(line(1000)).toBeNull();
    view.rerender(table({ ...offer, lines: offer.lines.slice(0, -1) }, { ...closed, filter: "unit_mismatch" }));
    expect(line(1000)).toBeInTheDocument();
  });

  it("уровни: свёрнутое при отборе и без него друг на друга не влияет", () => {
    const offer = two();
    const level = () => screen.getAllByTestId(/^node-toggle-/)[0];
    const view = renderWithProviders(table(offer, { filter: "unit_mismatch" }));
    fireEvent.click(level());
    expect(line(1)).toBeNull();
    view.rerender(table(offer));
    expect(line(1)).toBeInTheDocument();
    fireEvent.click(level());
    expect(line(1)).toBeNull();
    view.rerender(table(offer, { filter: "unit_mismatch" }));
    expect(line(1)).toBeInTheDocument();
    // Сворачивание статьи при отборе забывает только раскрытия отбора.
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    view.rerender(table(offer));
    expect(level()).toHaveAttribute("aria-expanded", "false");
  });

  it("строки без цены, показанные при отборе, без него снова спрятаны — и наоборот", () => {
    const offer = two();
    const view = renderWithProviders(table(offer, { initialOpen: "12", filter: "not_comparable" }));
    fireEvent.click(screen.getByTestId("show-no-price"));
    expect(line(3)).toBeInTheDocument();
    view.rerender(table(offer, { initialOpen: "12" }));
    expect(line(3)).toBeNull();
    fireEvent.click(screen.getByTestId("show-no-price"));
    view.rerender(table(offer, { initialOpen: "12", filter: "not_comparable" }));
    fireEvent.click(screen.getByTestId("article-toggle-12"));
    view.rerender(table(offer, { initialOpen: "12" }));
    expect(line(3)).toBeInTheDocument();
  });

  it("порядок для стрелок показывает раскрытые отбором строки", () => {
    const onOrder = vi.fn();
    renderWithProviders(table(two(), { ...closed, filter: "unit_mismatch", onOrder }));
    expect([...onOrder.mock.lastCall![0].rendered]).toEqual([1]);
  });
});
