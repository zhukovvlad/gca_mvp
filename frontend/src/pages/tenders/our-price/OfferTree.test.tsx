import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ourPriceLineFixture, ourPriceTreeOfferFixture } from "@/test/fixtures";
import type { OurPriceOffer } from "@/types/domain";

import { OfferTree } from "./OfferTree";
import type { NoPriceMode, OfferFilter } from "./offerFilter";
import { buildOfferTree } from "./offerTreeModel";

interface Options {
  offer?: OurPriceOffer;
  vat?: "net" | "shown";
  mode?: NoPriceMode;
  filter?: OfferFilter;
  entryLine?: number;
  onOpenLine?: (id: number) => void;
}

/** Дети корня 11 «Конструктивные решения»: промежуточная статья «Подземная часть» и всё под ней. */
function renderTree(options: Options = {}) {
  const offer = options.offer ?? ourPriceTreeOfferFixture();
  const root = buildOfferTree(offer).find((node) => node.kind === "category" && node.id === 11);
  if (root === undefined || root.kind === "line") throw new Error("нет корня 11");
  return render(
    <OfferTree
      nodes={root.children}
      trail={[root.title]}
      vat={options.vat ?? "net"}
      rateClass="Класс 2"
      mode={options.mode ?? "show"}
      filter={options.filter ?? "all"}
      entryLine={options.entryLine}
      onOpenLine={options.onOpenLine ?? (() => undefined)}
    />
  );
}

const lineIds = () =>
  screen
    .queryAllByTestId(/^line-\d+$/)
    .map((row) => Number(row.getAttribute("data-testid")?.slice("line-".length)))
    .sort((a, b) => a - b);

const groupKeys = () =>
  screen.queryAllByTestId(/^node-(cat|chap)-/).map((row) => row.getAttribute("data-testid")?.slice("node-".length));

describe("свёрнутое и раскрытое", () => {
  it("уровни раскрыты сразу; щелчок сворачивает один из них, повторный — раскрывает", () => {
    renderTree();
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(screen.getByTestId("node-toggle-cat-21")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByTestId("node-toggle-cat-21"));
    expect(groupKeys()).toEqual(["cat-21"]);
    expect(lineIds()).toEqual([]);
    fireEvent.click(screen.getByTestId("node-toggle-cat-21"));
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
  });

  it("раскрыто целиком: все строки ветки на месте, вложенный раздел — внутри предка", () => {
    renderTree();
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(groupKeys()).toEqual([
      "cat-21",
      "cat-31",
      "chap-6001",
      "chap-6002",
      "chap-6011",
      "chap-6012",
      "chap-6022",
      "cat-32",
      "chap-6001",
      "chap-6030",
    ]);
  });

  it("щелчок сворачивает именно этот уровень", () => {
    renderTree();
    fireEvent.click(screen.getByTestId("node-toggle-cat-32"));
    expect(lineIds()).toEqual([1, 2, 3, 4, 8, 9]);
    expect(screen.getByTestId("node-toggle-cat-21")).toHaveAttribute("aria-expanded", "true");
  });

  it("раздел сметы помечен «в смете», статья — нет", () => {
    renderTree();
    expect(within(screen.getAllByTestId("node-chap-6001")[0]).getByText("в смете")).toBeInTheDocument();
    expect(within(screen.getByTestId("node-cat-31")).queryByText("в смете")).toBeNull();
  });

  it("код статьи печатается, номеров сметы в таблице нет", () => {
    renderTree();
    expect(within(screen.getByTestId("node-cat-31")).getByText("4.1.1")).toBeInTheDocument();
    expect(screen.queryByText("Смета КП")).toBeNull();
  });
});

describe("итоги уровней — текстом из ответа", () => {
  it("число строк, «N без цены» и сумма КП; деньги — тем же форматом, что соседние суммы", () => {
    renderTree();
    expect(screen.getByTestId("node-lines-cat-21")).toHaveTextContent("7 строк");
    expect(screen.getByTestId("node-no-price-cat-21")).toHaveTextContent("3 без цены");
    expect(screen.getByTestId("node-kp-cat-21")).toHaveTextContent("КП 4,67 млрд ₽");
    expect(screen.getByTestId("node-kp-cat-21").getAttribute("title")?.replace(/\s/g, " ")).toBe("4 667 321 049,37 ₽");
  });

  it("в виде «с НДС» — поле shown, не пересчёт нетто", () => {
    renderTree({ vat: "shown" });
    expect(screen.getByTestId("node-kp-cat-21")).toHaveTextContent("КП 5,69 млрд ₽");
  });

  it("нулевая сумма — «0 ₽», а не прочерк; у раздела без плохих строк счётчика «без цены» нет", () => {
    renderTree();
    expect(screen.getByTestId("node-kp-cat-32")).toHaveTextContent("КП 0 ₽");
    expect(screen.queryByTestId("node-no-price-chap-6011")).toBeNull();
  });

  it("форма числа строк: 1 строка, 2 строки, 7 строк", () => {
    renderTree();
    expect(screen.getByTestId("node-lines-cat-32")).toHaveTextContent("1 строка");
    expect(screen.getByTestId("node-lines-chap-6002")).toHaveTextContent("2 строки");
    expect(screen.getByTestId("node-lines-cat-21")).toHaveTextContent("7 строк");
  });

  it("база НДС неизвестна — kp_total = null: сумма «—», строки и «без цены» остаются", () => {
    const offer = ourPriceTreeOfferFixture();
    offer.node_totals.categories["21"] = { lines: 7, no_price: 3, kp_total: null };
    renderTree({ offer });
    expect(screen.getByTestId("node-kp-cat-21")).toHaveTextContent("КП —");
    expect(screen.getByTestId("node-lines-cat-21")).toHaveTextContent("7 строк");
  });

  it("kp_total = null у раздела и у статьи — «КП —», не 0,00 ₽", () => {
    const offer = ourPriceTreeOfferFixture();
    offer.node_totals.chapters["31"]["6011"] = { lines: 1, no_price: 0, kp_total: null };
    offer.node_totals.categories["32"] = { lines: 1, no_price: 1, kp_total: null };
    renderTree({ offer });
    expect(screen.getByTestId("node-kp-chap-6011")).toHaveTextContent("КП —");
    expect(screen.getByTestId("node-kp-chap-6011")).not.toHaveTextContent("0,00");
    expect(screen.getByTestId("node-kp-cat-32")).toHaveTextContent("КП —");
  });

  it("раздел в двух статьях показывает у каждой свою сумму", () => {
    renderTree();
    const [inPlate, inHorizontal] = screen.getAllByTestId("node-kp-chap-6001");
    expect(inPlate).toHaveTextContent("КП 627 млн ₽");
    expect(inHorizontal).toHaveTextContent("КП 0 ₽");
  });

  it("вид «с НДС» без ставки (shown = null) — тоже «—»", () => {
    const offer = ourPriceTreeOfferFixture();
    offer.node_totals.categories["21"] = {
      lines: 7,
      no_price: 3,
      kp_total: { net: "4667321049.37", shown: null },
    };
    renderTree({ offer, vat: "shown" });
    expect(screen.getByTestId("node-kp-cat-21")).toHaveTextContent("КП —");
  });

  it("на нижних уровнях нет ₽/м², вилки и «статьи целиком»", () => {
    renderTree();
    expect(screen.queryByTestId(/^art-/)).toBeNull();
  });
});

describe("строки без цены", () => {
  it("строка без цены — без заливки и красного нуля: «нет», пустое «Не сравнено», состояние серым", () => {
    renderTree();
    expect(screen.getByTestId("line-2")).toHaveAttribute("data-no-price", "true");
    expect(screen.getByTestId("line-1")).not.toHaveAttribute("data-no-price");
    expect(screen.getByTestId("line-2")).not.toHaveClass("bg-danger-soft");
    expect(screen.getByTestId("line-2")).not.toHaveClass("text-danger-text");
    expect(screen.getByTestId("sum-2")).toHaveTextContent(/^нет$/);
    expect(screen.getByTestId("kp-2")).toHaveTextContent(/^нет$/);
    expect(screen.getByTestId("none-2")).toBeEmptyDOMElement();
    expect(within(screen.getByTestId("track-2")).getByText("в КП нет цены")).toHaveClass("text-fg-secondary");
  });

  it("«скрыть»: под деревом кнопка с числом спрятанных строк раскрывает их только здесь", () => {
    renderTree({ mode: "hide" });
    const button = screen.getByTestId("show-no-price");
    expect(button).toHaveTextContent("Показать 3 строки без цены");
    fireEvent.click(button);
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(screen.queryByTestId("show-no-price")).toBeNull();
  });

  it("«скрыть» и вход по строке без цены: она показана сразу", () => {
    renderTree({ mode: "hide", entryLine: 5 });
    expect(screen.getByTestId("line-5")).toBeInTheDocument();
  });

  it("«скрыть» и отбор «Не с чем сравнить»: кнопка есть; у отбора без таких строк её нет", () => {
    const { unmount } = renderTree({ mode: "hide", filter: "not_comparable" });
    expect(screen.getByTestId("show-no-price")).toBeInTheDocument();
    unmount();
    renderTree({ mode: "hide", filter: "unit_mismatch" });
    expect(screen.queryByTestId("show-no-price")).toBeNull();
  });

  it("«скрыть»: строк без цены нет, опустевший уровень ушёл, итоги уровней прежние", () => {
    renderTree({ mode: "hide" });
    expect(lineIds()).toEqual([1, 3, 4, 8]);
    expect(screen.queryByTestId("node-cat-32")).toBeNull();
    expect(screen.queryByTestId("node-chap-6030")).toBeNull();
    // Раздел «1 Этап ЖК» в статье 31 итог не меняет: 2 строки, 1 без цены.
    expect(screen.getAllByTestId("node-lines-chap-6001")[0]).toHaveTextContent("2 строки");
    expect(screen.getAllByTestId("node-no-price-chap-6001")[0]).toHaveTextContent("1 без цены");
    expect(screen.getByTestId("node-kp-cat-21")).toHaveTextContent("КП 4,67 млрд ₽");
  });

  it("«только они»: видны лишь строки без цены и их пути; итоги те же", () => {
    renderTree({ mode: "only" });
    expect(lineIds()).toEqual([2, 5, 9]);
    expect(groupKeys()).toEqual(["cat-21", "cat-31", "chap-6001", "chap-6002", "chap-6022", "cat-32", "chap-6001", "chap-6030"]);
    expect(screen.getByTestId("node-lines-cat-31")).toHaveTextContent("6 строк");
    expect(screen.getByTestId("node-no-price-cat-31")).toHaveTextContent("2 без цены");
  });

  it("«показывать»: все строки", () => {
    renderTree({ mode: "show" });
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
  });

  it("плитка-фильтр и режим складываются: нет строк под фильтр — подпись вместо таблицы", () => {
    renderTree({ filter: "unit_mismatch" });
    expect(screen.getByTestId("lines-empty")).toBeInTheDocument();
    expect(groupKeys()).toEqual([]);
  });
});

describe("сортировка по столбцу выпрямляет дерево", () => {
  it("щелчок по заголовку — список без уровней, под названием строки путь из статей и разделов", () => {
    renderTree();
    fireEvent.click(screen.getByRole("button", { name: "Статья и работа" }));
    expect(groupKeys()).toEqual([]);
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(screen.getByTestId("path-1")).toHaveTextContent(
      "Конструктивные решения › Подземная часть › Фундаментная плита › 1 Этап ЖК › Ж/Б конструкции подземной части"
    );
    expect(screen.getByTestId("path-4")).toHaveTextContent("Конструктивные решения › Подземная часть › Фундаментная плита");
    expect(screen.getByTestId("path-4")).not.toHaveTextContent("Фундаментная плита:");
  });

  it("порядок плоского списка — по выбранному столбцу", () => {
    renderTree();
    fireEvent.click(screen.getByRole("button", { name: "Статья и работа" }));
    const order = screen
      .getAllByTestId(/^line-\d+$/)
      .map((row) => row.getAttribute("data-testid")?.slice("line-".length));
    // По возрастанию названия: «Армирование», «Опалубка плиты», «Плита корпуса 8», …
    expect(order.slice(0, 3)).toEqual(["9", "8", "2"]);
  });

  it("«Вернуть дерево» возвращает уровни", () => {
    renderTree();
    fireEvent.click(screen.getByRole("button", { name: "Статья и работа" }));
    fireEvent.click(screen.getByTestId("tree-restore"));
    expect(groupKeys()).toContain("cat-31");
    expect(screen.queryByTestId("tree-restore")).toBeNull();
  });

  it("пока столбец не выбран, пути под названием нет и кнопки возврата нет", () => {
    renderTree();
    expect(screen.queryByTestId("path-1")).toBeNull();
    expect(screen.queryByTestId("tree-restore")).toBeNull();
  });
});

describe("открытие строки", () => {
  it("щелчок по строке отдаёт её position_item_id", () => {
    const onOpenLine = vi.fn();
    renderTree({ onOpenLine });
    fireEvent.click(screen.getByTestId("line-3"));
    expect(onOpenLine).toHaveBeenCalledWith(3);
  });

  it("щелчок по уровню строку не открывает", () => {
    const onOpenLine = vi.fn();
    renderTree({ onOpenLine });
    fireEvent.click(screen.getByTestId("node-toggle-cat-21"));
    expect(onOpenLine).not.toHaveBeenCalled();
  });
});

describe("статьи без строк, где есть только дополнительные работы", () => {
  /** Корень 11 → промежуточная 21 → лист 31 и лист 32; строк нет вовсе, деньги — в итогах статей. */
  function moneyOnlyOffer(): OurPriceOffer {
    const offer = ourPriceTreeOfferFixture();
    offer.lines = [];
    offer.categories = [
      { id: 11, parent_id: null, code: "04", title: "Конструктивные решения", sort_order: 1 },
      { id: 21, parent_id: 11, code: "4.1", title: "Подземная часть", sort_order: 1 },
      { id: 31, parent_id: 21, code: "4.1.1", title: "Фундаментная плита", sort_order: 1 },
    ];
    const net = { net: "777000.50", shown: "947940.61" };
    offer.node_totals = {
      categories: {
        "11": { lines: 0, no_price: 0, kp_total: net },
        "21": { lines: 0, no_price: 0, kp_total: net },
        "31": { lines: 0, no_price: 0, kp_total: net },
      },
      chapters: {},
    };
    return offer;
  }

  it("«показывать»: вложенные статьи и их суммы видны, пустого состояния нет", () => {
    renderTree({ offer: moneyOnlyOffer() });
    expect(screen.queryByTestId("lines-empty")).toBeNull();
    expect(groupKeys()).toEqual(["cat-21", "cat-31"]);
    expect(screen.getByTestId("node-kp-cat-21")).toHaveTextContent("КП 777 тыс ₽");
    expect(screen.getByTestId("node-kp-cat-31")).toHaveTextContent("КП 777 тыс ₽");
  });

  it("«скрыть»: у корня только строки без цены, у соседней статьи только допработы — соседка видна", () => {
    const offer = moneyOnlyOffer();
    offer.categories = [
      { id: 11, parent_id: null, code: "04", title: "Конструктивные решения", sort_order: 1 },
      { id: 21, parent_id: 11, code: "4.1", title: "Подземная часть", sort_order: 1 },
      { id: 22, parent_id: 11, code: "4.2", title: "Надземная часть", sort_order: 2 },
    ];
    offer.lines = [
      ourPriceLineFixture({
        position_item_id: 1,
        state: "no_price",
        category_id: 21,
        article_id: 11,
      }),
    ];
    offer.node_totals = {
      categories: {
        "11": { lines: 1, no_price: 1, kp_total: { net: "555000.25", shown: "677100.31" } },
        "21": { lines: 1, no_price: 1, kp_total: { net: "0.00", shown: "0.00" } },
        "22": { lines: 0, no_price: 0, kp_total: { net: "555000.25", shown: "677100.31" } },
      },
      chapters: { "21": { "6000": { lines: 1, no_price: 1, kp_total: { net: "0.00", shown: "0.00" } } } },
    };
    renderTree({ offer, mode: "hide" });
    expect(lineIds()).toEqual([]);
    expect(screen.queryByTestId("lines-empty")).toBeNull();
    expect(groupKeys()).toEqual(["cat-22"]);
    expect(screen.getByTestId("node-kp-cat-22")).toHaveTextContent("КП 555 тыс ₽");
  });

  it("ветка без строк и без денег остаётся пустой: показано пустое состояние", () => {
    const { container } = render(
      <OfferTree
        nodes={[]}
        trail={["Конструктивные решения"]}
        vat="net"
        rateClass="Класс 2"
        mode="show"
        filter="all"
        onOpenLine={() => undefined}
      />
    );
    expect(within(container).getByTestId("lines-empty")).toBeInTheDocument();
    expect(groupKeys()).toEqual([]);
  });
});
