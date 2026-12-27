import { fireEvent, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ourPriceLineFixture, ourPriceOfferFixture, ourPriceParamFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, NoHistoryReason, OurPriceLine, OurPriceLineState, OurPriceOffer, OurPriceTotals } from "@/types/domain";

import { NotComparableBreakdown } from "./NotComparableBreakdown";
import { useWhyState } from "./breakdownUi";
import { OfferComposition } from "./OfferComposition";
import type { OfferFilter } from "./offerFilter";
import { BREAKDOWN_COPY, COMPOSITION_TITLE, LEGEND_OUTSIDE } from "./ourPriceCopy";
import type { VatView } from "./money";

/** Пара денег: «в ставке КП» — нетто × 1,2, чтобы переключение вида меняло суммы. */
function pair(net: string): MoneyPair {
  return { net, shown: (Number(net) * 1.2).toFixed(2) };
}

interface TotalsSpec {
  kp: string | null;
  compared?: string;
  unit?: string;
  outside?: string;
  /** Причины: ключ — состояние либо `no_history:<причина>`; значение — число строк и нетто. */
  reasons: Record<string, [number, string]>;
}

/** Итоги участника: корзины состояний и причин «нет истории» собраны по списку причин. */
function totalsOf(spec: TotalsSpec): OurPriceTotals {
  const byState: Record<string, { lines: number; amount: MoneyPair | null; by_reason?: Record<string, unknown> }> = {};
  let sum = 0;
  for (const [key, [lines, net]] of Object.entries(spec.reasons)) {
    sum += Number(net);
    if (key.startsWith("no_history:")) {
      const reason = key.slice("no_history:".length);
      const bucket = (byState.no_history ??= { lines: 0, amount: pair("0"), by_reason: {} });
      bucket.lines += lines;
      bucket.amount = pair((Number(bucket.amount?.net) + Number(net)).toFixed(2));
      (bucket.by_reason as Record<string, unknown>)[reason] = { lines, amount: pair(net) };
    } else {
      byState[key] = { lines, amount: pair(net) };
    }
  }
  const compared = spec.compared ?? "0";
  const unit = spec.unit ?? "0";
  return {
    over_lowest: null,
    over_freshest: null,
    comparable_lines: 4,
    freshest_lines: 0,
    below: null,
    below_lines: 0,
    unit_mismatch_lines: 2,
    unit_mismatch_amount: pair(unit),
    not_comparable: { total: pair(sum.toFixed(2)), by_state: byState as OurPriceTotals["not_comparable"]["by_state"] },
    comparable_amount: pair(compared),
    kp_total: spec.kp === null ? null : pair(spec.kp),
    outside_lines: spec.kp === null ? null : pair(spec.outside ?? "0"),
  };
}

function offerOf(totals: OurPriceTotals | null, lines: OurPriceLine[] = []): OurPriceOffer {
  const base = ourPriceOfferFixture();
  return { ...base, participants: [{ ...base.participants[0], totals }], lines };
}

/** Строка причины: `state` и `no_history_reason` выводятся из ключа причины. */
function lineOf(id: number, reason: string, net: string | null, overrides: Partial<OurPriceLine> = {}): OurPriceLine {
  const noHistory = reason.startsWith("no_history:");
  const noneReason = reason === "no_history:none";
  return ourPriceLineFixture({
    position_item_id: id,
    title: `Работа ${id}`,
    state: (noHistory ? "no_history" : reason) as OurPriceLineState,
    no_history_reason: noHistory && !noneReason ? (reason.slice("no_history:".length) as NoHistoryReason) : null,
    kp: { unit_price: null, total: net === null ? null : pair(net) },
    breakdown_family: null,
    variant_id: null,
    variant_label: null,
    params: [],
    ...overrides,
  });
}

/**
 * Блок целиком, как на странице: «Из чего состоит КП» (полоса и части) и разбор «Почему не с чем сравнить» с
 * общим состоянием причины и подсветки. Полоса живёт в составе КП, а разбор — отдельный блок.
 */
function Block({
  offer,
  vat,
  canOpenCatalog,
  onOpenLine,
}: {
  offer: OurPriceOffer;
  vat: VatView;
  canOpenCatalog: boolean;
  onOpenLine: (id: number) => void;
}) {
  const [filter, setFilter] = useState<OfferFilter>("not_comparable");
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
          canOpenCatalog={canOpenCatalog}
          onOpenLine={onOpenLine}
          selected={why.why.reason}
          highlight={why.why.highlight}
          onSelect={why.pickReason}
          onClose={() => why.setFilter("all")}
        />
      )}
    </>
  );
}

function renderBlock(
  offer: OurPriceOffer,
  opts: { vat?: VatView; admin?: boolean; onOpenLine?: (id: number) => void } = {}
) {
  const props = (o: OurPriceOffer, vat: VatView | undefined) => ({
    offer: o,
    vat: vat ?? ("net" as VatView),
    canOpenCatalog: opts.admin ?? false,
    onOpenLine: opts.onOpenLine ?? (() => undefined),
  });
  const view = renderWithProviders(<Block {...props(offer, opts.vat)} />);
  return {
    ...view,
    update: (next: OurPriceOffer, vat?: VatView) => view.rerender(<Block {...props(next, vat ?? opts.vat)} />),
  };
}

const widthOf = (testId: string): number => parseFloat((screen.getByTestId(testId) as HTMLElement).style.width);
/** Отрезок полосы состава: его ширина — вес во flex, в процентах суммы КП. */
const shareWidth = (testId: string): number => parseFloat((screen.getByTestId(testId) as HTMLElement).style.flexGrow);

/** Ни у одного элемента нет отрицательной ширины и `NaN` в стиле. */
function expectSaneWidths(root: HTMLElement) {
  for (const el of root.querySelectorAll<HTMLElement>("[style]")) {
    expect(el.style.width).not.toContain("NaN");
    if (el.style.width !== "") expect(parseFloat(el.style.width)).toBeGreaterThanOrEqual(0);
  }
}

/** Типовые итоги: сравнила 5000, ждёт 2000, каталог 1000, подрядчик 1000, ед. 500, доп. 500 при КП 10000. */
function typicalTotals(): OurPriceTotals {
  return totalsOf({
    kp: "10000.00",
    compared: "5000.00",
    unit: "500.00",
    outside: "500.00",
    reasons: {
      in_progress: [3, "2000.00"],
      "no_history:no_params": [2, "1000.00"],
      lump_sum: [1, "800.00"],
      no_price: [1, "200.00"],
    },
  });
}

describe("NotComparableBreakdown", () => {
  it("без итогов участника ничего не рисует", () => {
    renderBlock(offerOf(null));
    expect(screen.queryByTestId("breakdown")).toBeNull();
  });

  it("полоса: ширины частей — доли суммы КП, каждая группа причин своей частью, подписи долей", () => {
    renderBlock(offerOf(typicalTotals()));
    expect(screen.getByRole("region", { name: COMPOSITION_TITLE })).toBeInTheDocument();
    expect(screen.getByTestId("tile-all")).toHaveTextContent(/10,0\s?тыс/);
    expect(shareWidth("seg-compared")).toBeCloseTo(50);
    expect(shareWidth("seg-waiting")).toBeCloseTo(20);
    expect(shareWidth("seg-catalog")).toBeCloseTo(10);
    expect(shareWidth("seg-contractor")).toBeCloseTo(10);
    expect(shareWidth("seg-unit_mismatch")).toBeCloseTo(5);
    expect(shareWidth("seg-outside")).toBeCloseTo(5);
    expect(screen.getByTestId("part-compared")).toHaveTextContent("50,0 %");
    expect(screen.getByTestId("part-outside")).toHaveTextContent(LEGEND_OUTSIDE);
    expect(screen.queryByTestId("strip-plaque")).toBeNull();
    expectSaneWidths(screen.getByTestId("breakdown"));
  });

  it("подписи долей: части названы своими группами; доли с запятой и «<0,1»", () => {
    renderBlock(
      offerOf(
        totalsOf({
          kp: "30000.00",
          compared: "1000.00",
          reasons: {
            in_progress: [1, "1000.00"],
            "no_history:no_params": [1, "1000.00"],
            "no_history:no_family": [1, "1000.00"],
            no_area: [1, "0.01"],
          },
        })
      )
    );
    for (const key of ["waiting", "catalog", "object", "no_analog"] as const) {
      expect(screen.getByTestId(`part-${key}`)).toHaveTextContent(BREAKDOWN_COPY.groups[key]);
    }
    expect(screen.getByTestId("part-object")).toHaveTextContent("<0,1 %");
    expect(screen.getByTestId("group-waiting")).toHaveTextContent("33,3 % плитки");
    expect(screen.getByTestId("reason-no_area")).toHaveTextContent("<0,1 %");
    expect(screen.getByTestId("part-compared")).toHaveTextContent("3,3 %");
  });

  it("тона групп: «Данные объекта» — object-data, «Ждёт разбора» — catalog-wait, каталог и подрядчик — тона групп", () => {
    renderBlock(
      offerOf(
        totalsOf({
          kp: "30000.00",
          compared: "1000.00",
          reasons: {
            in_progress: [1, "1000.00"],
            "no_history:no_params": [1, "1000.00"],
            lump_sum: [1, "1000.00"],
            no_area: [1, "1000.00"],
          },
        })
      )
    );
    expect(screen.getByTestId("group-bar-object")).toHaveClass("bg-object-data");
    expect(screen.getByTestId("group-bar-waiting")).toHaveClass("bg-catalog-wait");
    expect(screen.getByTestId("group-bar-catalog")).toHaveClass("bg-group-catalog");
    expect(screen.getByTestId("group-bar-contractor")).toHaveClass("bg-group-contractor");
    expect(screen.getByTestId("seg-object")).toHaveClass("bg-object-data");
    expect(screen.getByTestId("seg-waiting")).toHaveClass("bg-catalog-wait");
    expect(screen.getByTestId("seg-catalog")).toHaveClass("bg-group-catalog");
    expect(screen.getByTestId("seg-contractor")).toHaveClass("bg-group-contractor");
  });

  it("часть «вне строк» есть, только если доп. работы не ноль", () => {
    const totals = typicalTotals();
    renderBlock(offerOf({ ...totals, outside_lines: pair("0.00") }));
    expect(screen.queryByTestId("part-outside")).toBeNull();
    expect(screen.getByTestId("part-compared")).toBeInTheDocument();
  });

  it("kp_total = null: ни полосы, ни долей, группы и их суммы есть", () => {
    renderBlock(offerOf(totalsOf({ kp: null, compared: "100.00", reasons: { in_progress: [1, "50.00"] } })));
    expect(screen.queryByTestId("breakdown-strip")).toBeNull();
    expect(screen.queryByTestId("strip-bar")).toBeNull();
    expect(screen.getByTestId("part-waiting")).not.toHaveTextContent("%");
    expect(screen.getByTestId("group-waiting")).toBeInTheDocument();
  });

  it("kp_total = 0: суммы списком без долей и плашка про нулевую сумму КП", () => {
    renderBlock(offerOf(totalsOf({ kp: "0.00", compared: "0.00", reasons: { in_progress: [1, "0.00"] } })));
    expect(screen.queryByTestId("strip-bar")).toBeNull();
    expect(screen.getByTestId("strip-plaque")).toHaveTextContent(BREAKDOWN_COPY.plaque.zero_total);
    expectSaneWidths(screen.getByTestId("breakdown"));
  });

  it("отрицательная часть при положительной сумме КП: список со знаком и плашка про отрицательные суммы", () => {
    renderBlock(offerOf(totalsOf({ kp: "1000.00", compared: "1500.00", outside: "-500.00", reasons: {} })));
    expect(screen.queryByTestId("strip-bar")).toBeNull();
    expect(screen.getByTestId("strip-plaque")).toHaveTextContent(BREAKDOWN_COPY.plaque.negative);
    expect(screen.getByTestId("part-outside")).toHaveTextContent("−500,00");
    expect(screen.getByTestId("part-compared")).toHaveTextContent("+1");
    expectSaneWidths(screen.getByTestId("breakdown"));
  });

  it("отрицательная группа при положительных частях — список без долей", () => {
    // Сравнила 1000, ждёт +2000, каталог −1000: доли были бы 200 % и −100 %.
    renderBlock(
      offerOf(
        totalsOf({
          kp: "2000.00",
          compared: "1000.00",
          reasons: { in_progress: [1, "2000.00"], "no_history:no_params": [1, "-1000.00"] },
        })
      )
    );
    expect(screen.queryByTestId("strip-bar")).toBeNull();
    expect(screen.getByTestId("strip-plaque")).toHaveTextContent(BREAKDOWN_COPY.plaque.negative);
    expect(screen.getByTestId("part-waiting")).toHaveTextContent("+2");
    expect(screen.getByTestId("part-catalog")).toHaveTextContent("−1");
    expectSaneWidths(screen.getByTestId("breakdown"));
  });

  it("отрицательная причина при положительных группах: у групп и причин суммы без долей", () => {
    // lump_sum 200, no_price −150, in_progress 50: плитка 100, группы по 50, доли причин были бы 200 % и −150 %.
    renderBlock(
      offerOf(
        totalsOf({
          kp: "1000.00",
          compared: "900.00",
          reasons: { lump_sum: [1, "200.00"], no_price: [1, "-150.00"], in_progress: [1, "50.00"] },
        })
      )
    );
    expect(screen.queryByTestId("group-bar-contractor")).toBeNull();
    expect(screen.queryByTestId("group-bar-waiting")).toBeNull();
    expect(screen.getByTestId("groups-plaque")).toHaveTextContent(BREAKDOWN_COPY.plaque.negative);
    expect(screen.getByTestId("reason-no_price")).toHaveTextContent("−150 ₽");
    expect(screen.getByTestId("reason-lump_sum")).not.toHaveTextContent("%");
    expectSaneWidths(screen.getByTestId("breakdown"));
  });

  it("заголовок списка: сумма отрицательной причины со знаком, как у карточки причины", () => {
    renderBlock(
      offerOf(
        totalsOf({
          kp: "1000.00",
          compared: "900.00",
          reasons: { lump_sum: [1, "200.00"], no_price: [1, "-150.00"], in_progress: [1, "50.00"] },
        }),
        [lineOf(1, "no_price", "-150.00")]
      )
    );
    fireEvent.click(screen.getByTestId("reason-no_price"));
    const sub = screen.getByTestId("reason-list").querySelector("p") as HTMLElement;
    expect(sub).toHaveTextContent("−150 ₽");
    expect(sub).not.toHaveTextContent("-150 ₽");
  });

  it("сегмент нулевой ширины не берёт Tab; ненулевой — берёт", () => {
    renderBlock(
      offerOf(totalsOf({ kp: "1000.00", compared: "500.00", reasons: { in_progress: [1, "500.00"], lump_sum: [1, "0.00"] } }))
    );
    expect(screen.getByTestId("seg-contractor")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("seg-waiting")).not.toHaveAttribute("tabindex");
  });

  it("плитка не положительна: у групп плашка про плитку без долей", () => {
    renderBlock(offerOf(totalsOf({ kp: "1000.00", compared: "1000.00", reasons: { no_area: [2, "0.00"] } })));
    expect(screen.getByTestId("groups-plaque")).toHaveTextContent(BREAKDOWN_COPY.plaque.tile);
    expect(screen.queryByTestId("group-bar-object")).toBeNull();
    expectSaneWidths(screen.getByTestId("breakdown"));
  });

  it("группы: суммы, доли плитки, «кто сдвигает»; «без доли» у нулевой причины; пустые группы не рисуются", () => {
    renderBlock(
      offerOf(
        totalsOf({
          kp: "10000.00",
          compared: "5000.00",
          reasons: { lump_sum: [1, "800.00"], no_price: [2, "0.00"], in_progress: [1, "200.00"] },
        })
      )
    );
    expect(screen.getByTestId("group-contractor")).toHaveTextContent(BREAKDOWN_COPY.mover.contractor);
    expect(screen.getByTestId("group-contractor")).toHaveTextContent("80,0 % плитки");
    expect(widthOf("group-bar-contractor")).toBeCloseTo(80);
    expect(screen.getByTestId("reason-lump_sum")).toHaveTextContent("80,0 %");
    expect(screen.getByTestId("reason-no_price")).toHaveTextContent(BREAKDOWN_COPY.noShare);
    expect(screen.queryByTestId("group-object")).toBeNull();
    expect(screen.queryByTestId("group-catalog")).toBeNull();
    expect(screen.queryByTestId("reason-in_progress")).toBeInTheDocument();
  });

  it("«спросить подрядчика» выбирает lump_sum, без него — no_price; части не подрядчика подсвечивают остальные группы и не трогают выбор", () => {
    const { unmount } = renderBlock(offerOf(typicalTotals()));
    fireEvent.click(screen.getByTestId("seg-contractor"));
    expect(screen.getByTestId("reason-lump_sum")).toHaveAttribute("aria-pressed", "true");
    // Подсветка у «ask» сама группы не включает.
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "false");

    fireEvent.click(screen.getByTestId("seg-waiting"));
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("group-catalog")).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("group-contractor")).toHaveAttribute("data-highlighted", "false");
    expect(screen.getByTestId("reason-lump_sum")).toHaveAttribute("aria-pressed", "true");

    // Повторное нажатие подсветку снимает.
    fireEvent.click(screen.getByTestId("seg-waiting"));
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "false");
    unmount();

    renderBlock(offerOf(totalsOf({ kp: "1000.00", compared: "500.00", reasons: { no_price: [1, "300.00"] } })));
    fireEvent.click(screen.getByTestId("seg-contractor"));
    expect(screen.getByTestId("reason-no_price")).toHaveAttribute("aria-pressed", "true");
  });

  it("нажатие причины снимает подсветку, повторное нажатие снимает выбор", () => {
    renderBlock(offerOf(typicalTotals()));
    fireEvent.click(screen.getByTestId("seg-waiting"));
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "true");
    fireEvent.click(screen.getByTestId("reason-in_progress"));
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "false");
    expect(screen.getByTestId("reason-in_progress")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("reason-list")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("reason-in_progress"));
    expect(screen.getByTestId("reason-in_progress")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("reason-list")).toBeNull();
  });

  it("режим списка частей: те же действия у подписей частей", () => {
    renderBlock(
      offerOf(
        totalsOf({
          kp: "0.00",
          compared: "0.00",
          reasons: { lump_sum: [1, "0.00"], in_progress: [1, "0.00"] },
        })
      )
    );
    expect(screen.queryByTestId("seg-contractor")).toBeNull();
    fireEvent.click(screen.getByTestId("part-ask"));
    expect(screen.getByTestId("reason-lump_sum")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("part-waiting"));
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByTestId("reason-lump_sum")).toHaveAttribute("aria-pressed", "true");
    // «Спросить подрядчика» снимает подсветку (§4.3), выбор остаётся на lump_sum.
    fireEvent.click(screen.getByTestId("part-ask"));
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "false");
    expect(screen.getByTestId("reason-lump_sum")).toHaveAttribute("aria-pressed", "true");
  });

  it("причина группы «вопрос подрядчику» — плоский список по убыванию суммы, строка открывает панель", () => {
    const onOpenLine = vi.fn();
    const lines = [
      lineOf(1, "lump_sum", "100.00"),
      lineOf(2, "lump_sum", "300.00"),
      lineOf(3, "lump_sum", "200.00"),
      lineOf(4, "no_price", "999.00"),
    ];
    renderBlock(
      offerOf(totalsOf({ kp: "5000.00", compared: "1000.00", reasons: { lump_sum: [3, "600.00"], no_price: [1, "999.00"] } }), lines),
      { onOpenLine }
    );
    fireEvent.click(screen.getByTestId("reason-lump_sum"));
    expect(screen.getByText(BREAKDOWN_COPY.listHint)).toBeInTheDocument();
    const rows = screen.getAllByTestId(/^bline-/).map((el) => el.getAttribute("data-testid"));
    expect(rows).toEqual(["bline-2", "bline-3", "bline-1"]);
    expect(screen.queryByTestId(/^family-/)).toBeNull();
    fireEvent.click(screen.getByTestId("open-line-3"));
    expect(onOpenLine).toHaveBeenCalledWith(3);
  });

  it("остальные причины — семьи → варианты → строки, свёрнуто по умолчанию, по убыванию суммы", () => {
    const onOpenLine = vi.fn();
    const family11 = { id: 11, title: "Изоляция" };
    const insulation = (value: string) => [ourPriceParamFixture({ parameter_id: 1, name: "Тип изоляции", value })];
    const lines = [
      lineOf(1, "no_history:no_params", "300.00", { breakdown_family: family11, variant_id: 101, params: insulation("минвата") }),
      lineOf(2, "no_history:no_params", "700.00", { breakdown_family: family11, variant_id: 101, params: insulation("минвата") }),
      // Конфликтное значение главного параметра: у строки свой LineParamsCell.
      lineOf(3, "no_history:no_params", "100.00", { breakdown_family: family11, variant_id: 101, params: insulation("пенопласт") }),
      lineOf(4, "no_history:no_params", "50.00", { breakdown_family: { id: 12, title: "Изоляция" }, variant_id: 201, variant_label: "Запасная подпись" }),
      lineOf(5, "no_history:no_params", "20.00"),
    ];
    renderBlock(
      offerOf(totalsOf({ kp: "9000.00", compared: "1000.00", reasons: { "no_history:no_params": [5, "1170.00"] } }), lines),
      { onOpenLine }
    );
    fireEvent.click(screen.getByTestId("reason-no_history:no_params"));
    // Две семьи с одним названием и разными id — два узла, затем «не назначена»; всё свёрнуто.
    expect(screen.getAllByTestId(/^family-/).map((el) => el.getAttribute("data-testid"))).toEqual([
      "family-11",
      "family-12",
      "family-none",
    ]);
    expect(screen.queryByTestId(/^bline-/)).toBeNull();
    expect(screen.queryByTestId(/^variant-/)).toBeNull();
    expect(screen.getByTestId("family-none")).toHaveTextContent(BREAKDOWN_COPY.nodes.noFamily);
    expect(screen.getByTestId("family-11")).toHaveTextContent("1,10 тыс ₽");
    expect(screen.getByTestId("family-12")).toHaveTextContent("50 ₽");

    fireEvent.click(screen.getByTestId("family-11"));
    const variant = screen.getByTestId("variant-11-101");
    expect(variant).toHaveTextContent("Тип изоляции: минвата");
    expect(screen.queryByTestId("bline-1")).toBeNull();
    fireEvent.click(variant);
    expect(screen.getAllByTestId(/^bline-/).map((el) => el.getAttribute("data-testid"))).toEqual([
      "bline-2",
      "bline-1",
      "bline-3",
    ]);
    // Совпадающая строка ячейки параметров не показывает, конфликтная — показывает свою.
    expect(within(screen.getByTestId("bline-2")).queryAllByTestId("params-row")).toHaveLength(0);
    expect(within(screen.getByTestId("bline-3")).getAllByTestId("params-value")[0]).toHaveTextContent("пенопласт");
    fireEvent.click(screen.getByTestId("open-line-3"));
    expect(onOpenLine).toHaveBeenCalledWith(3);

    fireEvent.click(screen.getByTestId("family-none"));
    expect(screen.getByTestId("variant-none-none")).toHaveTextContent(BREAKDOWN_COPY.nodes.noVariant);
    fireEvent.click(screen.getByTestId("family-12"));
    expect(screen.getByTestId("variant-12-201")).toHaveTextContent("Запасная подпись");
  });

  it("семья узла — breakdown_family, а не поле family строки; семья контекста без варианта — в «вариант не определён»", () => {
    const lines = [
      lineOf(1, "no_history:no_zone_match", "300.00", {
        family: "Семья контекста 12",
        family_id: 11,
        breakdown_family: { id: 11, title: "Семья варианта 11" },
        variant_id: 101,
        variant_label: "Вариант 101",
      }),
      lineOf(2, "no_history:no_zone_match", "200.00", {
        family: "Другое имя",
        breakdown_family: { id: 11, title: "Семья варианта 11" },
        variant_id: 101,
        variant_label: "Вариант 101",
      }),
      lineOf(3, "no_history:no_zone_match", "100.00", { family: "Семья 12", breakdown_family: { id: 12, title: "Семья 12" } }),
    ];
    renderBlock(
      offerOf(totalsOf({ kp: "9000.00", compared: "1.00", reasons: { "no_history:no_zone_match": [3, "600.00"] } }), lines)
    );
    fireEvent.click(screen.getByTestId("reason-no_history:no_zone_match"));
    expect(screen.getByTestId("family-11")).toHaveTextContent("Семья варианта 11");
    expect(screen.getByTestId("family-11")).not.toHaveTextContent("Семья контекста 12");
    expect(screen.getByTestId("family-11")).toHaveTextContent("500 ₽");
    fireEvent.click(screen.getByTestId("family-12"));
    expect(screen.getByTestId("variant-12-none")).toHaveTextContent(BREAKDOWN_COPY.nodes.noVariant);
  });

  it("ссылки в каталог: member их не видит", () => {
    const lines = [
      lineOf(1, "no_zone", "100.00", { breakdown_family: { id: 11, title: "С" }, variant_id: 101, context_id: 5001 }),
      lineOf(2, "no_history:no_params", "100.00", { breakdown_family: { id: 11, title: "С" }, variant_id: 101, context_id: 5001 }),
    ];
    renderBlock(
      offerOf(
        totalsOf({ kp: "9000.00", compared: "1.00", reasons: { no_zone: [1, "100.00"], "no_history:no_params": [1, "100.00"] } }),
        lines
      ),
      { admin: false }
    );
    fireEvent.click(screen.getByTestId("reason-no_history:no_params"));
    fireEvent.click(screen.getByTestId("family-11"));
    expect(screen.queryByText(BREAKDOWN_COPY.actions.openQueue)).toBeNull();
    expect(screen.queryByText(BREAKDOWN_COPY.actions.inCatalog)).toBeNull();
    expect(document.querySelector('a[href^="/families"]')).toBeNull();
  });

  it("ссылки в каталог: admin видит очередь, очередь зон у no_zone и «В каталоге» по самой дорогой строке варианта", () => {
    const fam = { id: 11, title: "Семья" };
    const lines = [
      lineOf(1, "no_history:no_params", "300.00", { breakdown_family: fam, variant_id: 101, context_id: 5001 }),
      lineOf(2, "no_history:no_params", "700.00", { breakdown_family: fam, variant_id: 101, context_id: 5002 }),
      // Вариант без context_id — ссылки нет.
      lineOf(3, "no_history:no_params", "50.00", { breakdown_family: fam, variant_id: 102, context_id: null }),
    ];
    renderBlock(
      offerOf(
        totalsOf({ kp: "9000.00", compared: "1.00", reasons: { in_progress: [1, "5.00"], no_zone: [1, "5.00"], "no_history:no_params": [3, "1050.00"] } }),
        lines
      ),
      { admin: true }
    );
    expect(screen.getByTestId("link-queue-waiting")).toHaveAttribute("href", "/families?tab=suggestions");
    expect(screen.getByTestId("link-queue-waiting")).toHaveTextContent(BREAKDOWN_COPY.actions.openQueue);
    expect(screen.getByTestId("link-queue-no_zone")).toHaveAttribute("href", "/families?tab=suggestions&queue=zones");
    fireEvent.click(screen.getByTestId("reason-no_history:no_params"));
    fireEvent.click(screen.getByTestId("family-11"));
    expect(screen.getByTestId("link-catalog-11-101")).toHaveAttribute("href", "/families?context=5002");
    expect(screen.getByTestId("link-catalog-11-101")).toHaveTextContent(BREAKDOWN_COPY.actions.inCatalog);
    expect(screen.queryByTestId("link-catalog-11-102")).toBeNull();
  });

  it("вид НДС меняет суммы блока, но не ширины сегментов", () => {
    // «Разные единицы» без НДС в `shown` (500 при КП 12 000): доля по `shown` дала бы 4,17 %, по `net` — 5 %.
    // Без этого все пары × 1,2 и доли по `shown` совпали бы с долями по `net` — тест не отличил бы одно от другого.
    const offer = offerOf({ ...typicalTotals(), unit_mismatch_amount: { net: "500.00", shown: "500.00" } });
    const { update } = renderBlock(offer, { vat: "net" });
    const ids = ["seg-compared", "seg-waiting", "seg-contractor", "seg-unit_mismatch"];
    const widthsBefore = ids.map(shareWidth);
    const amountBefore = screen.getByTestId("part-compared").title;
    const groupBefore = screen.getByTestId("group-waiting").textContent;
    update(offer, "shown");
    expect(ids.map(shareWidth)).toEqual(widthsBefore);
    expect(shareWidth("seg-unit_mismatch")).toBeCloseTo(5);
    expect(screen.getByTestId("part-unit_mismatch")).toHaveTextContent("5,0 %");
    expect(screen.getByTestId("part-compared").title).not.toBe(amountBefore);
    expect(screen.getByTestId("part-compared").title.replace(/\s/g, " ")).toContain("6 000,00 ₽");
    expect(screen.getByTestId("group-waiting").textContent).not.toBe(groupBefore);
  });

  it("«Показать ещё» добавляет по 30 семей и по 50 строк, а не всё сразу", () => {
    const families = Array.from({ length: 61 }, (_, i) =>
      lineOf(i + 1, "no_history:no_family", String(1000 - i), {
        breakdown_family: { id: i + 1, title: `Семья ${i + 1}` },
        variant_id: 100 + i,
      })
    );
    const first = renderBlock(
      offerOf(totalsOf({ kp: "90000.00", compared: "1.00", reasons: { "no_history:no_family": [61, "60000.00"] } }), families)
    );
    fireEvent.click(screen.getByTestId("reason-no_history:no_family"));
    expect(screen.getAllByTestId(/^family-/)).toHaveLength(30);
    fireEvent.click(screen.getByTestId("more-families"));
    expect(screen.getAllByTestId(/^family-/)).toHaveLength(60);
    fireEvent.click(screen.getByTestId("more-families"));
    expect(screen.getAllByTestId(/^family-/)).toHaveLength(61);
    first.unmount();

    const flat = Array.from({ length: 101 }, (_, i) => lineOf(i + 1, "no_price", String(1000 - i)));
    renderBlock(offerOf(totalsOf({ kp: "90000.00", compared: "1.00", reasons: { no_price: [101, "50000.00"] } }), flat));
    fireEvent.click(screen.getByTestId("reason-no_price"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(50);
    fireEvent.click(screen.getByTestId("more-lines"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(100);
    fireEvent.click(screen.getByTestId("more-lines"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(101);
  });

  it("31 семья — 30 и «Показать ещё», по нажатию — все", () => {
    const lines = Array.from({ length: 31 }, (_, i) =>
      lineOf(i + 1, "no_history:no_family", String(1000 - i), {
        breakdown_family: { id: i + 1, title: `Семья ${i + 1}` },
        variant_id: 100 + i,
      })
    );
    renderBlock(offerOf(totalsOf({ kp: "90000.00", compared: "1.00", reasons: { "no_history:no_family": [31, "30000.00"] } }), lines));
    fireEvent.click(screen.getByTestId("reason-no_history:no_family"));
    expect(screen.getAllByTestId(/^family-/)).toHaveLength(30);
    fireEvent.click(screen.getByTestId("more-families"));
    expect(screen.getAllByTestId(/^family-/)).toHaveLength(31);
    expect(screen.queryByTestId("more-families")).toBeNull();
  });

  it("30 семей — без «Показать ещё»", () => {
    const lines = Array.from({ length: 30 }, (_, i) =>
      lineOf(i + 1, "no_history:no_family", "10.00", { breakdown_family: { id: i + 1, title: `Семья ${i + 1}` }, variant_id: 1 })
    );
    renderBlock(offerOf(totalsOf({ kp: "90000.00", compared: "1.00", reasons: { "no_history:no_family": [30, "300.00"] } }), lines));
    fireEvent.click(screen.getByTestId("reason-no_history:no_family"));
    expect(screen.getAllByTestId(/^family-/)).toHaveLength(30);
    expect(screen.queryByTestId("more-families")).toBeNull();
  });

  it("51 строка варианта — 50 и «Показать ещё»; 51 строка плоского списка — так же", () => {
    const fam = { id: 11, title: "Семья" };
    const variantLines = Array.from({ length: 51 }, (_, i) =>
      lineOf(i + 1, "no_variant", String(100 - i), { breakdown_family: fam, variant_id: 7, variant_label: "Вариант" })
    );
    const first = renderBlock(offerOf(totalsOf({ kp: "90000.00", compared: "1.00", reasons: { no_variant: [51, "3000.00"] } }), variantLines));
    fireEvent.click(screen.getByTestId("reason-no_variant"));
    fireEvent.click(screen.getByTestId("family-11"));
    fireEvent.click(screen.getByTestId("variant-11-7"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(50);
    fireEvent.click(screen.getByTestId("more-lines"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(51);
    first.unmount();

    const flat = Array.from({ length: 51 }, (_, i) => lineOf(i + 1, "no_price", String(100 - i)));
    renderBlock(offerOf(totalsOf({ kp: "90000.00", compared: "1.00", reasons: { no_price: [51, "3000.00"] } }), flat));
    fireEvent.click(screen.getByTestId("reason-no_price"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(50);
    fireEvent.click(screen.getByTestId("more-lines"));
    expect(screen.getAllByTestId(/^bline-/)).toHaveLength(51);
  });

  it("выбранная причина пропала после пересчёта: выбора нет, списка нет", () => {
    const lines = [lineOf(1, "lump_sum", "100.00")];
    const withReason = offerOf(
      totalsOf({ kp: "5000.00", compared: "1000.00", reasons: { lump_sum: [1, "100.00"], no_price: [1, "50.00"] } }),
      lines
    );
    const { update } = renderBlock(withReason);
    fireEvent.click(screen.getByTestId("reason-lump_sum"));
    expect(screen.getByTestId("reason-list")).toBeInTheDocument();
    update(offerOf(totalsOf({ kp: "5000.00", compared: "1000.00", reasons: { no_price: [1, "50.00"] } }), []));
    expect(screen.queryByTestId("reason-list")).toBeNull();
    expect(screen.queryByTestId("reason-lump_sum")).toBeNull();
    expect(screen.getByTestId("reason-no_price")).toHaveAttribute("aria-pressed", "false");
    // Выбор снят, а не спрятан: причина вернулась следующим пересчётом — она не выбрана и списка нет.
    update(withReason);
    expect(screen.getByTestId("reason-lump_sum")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("reason-list")).toBeNull();
  });

  it("unknown_vat_base не теряется: причина в «вопросе подрядчику» с числом строк без суммы", () => {
    const totals = totalsOf({ kp: "5000.00", compared: "1000.00", reasons: { lump_sum: [1, "100.00"] } });
    totals.not_comparable.by_state.unknown_vat_base = { lines: 4, amount: null };
    renderBlock(offerOf(totals));
    const reason = screen.getByTestId("reason-unknown_vat_base");
    expect(within(screen.getByTestId("group-contractor")).getByTestId("reason-unknown_vat_base")).toBe(reason);
    expect(reason).toHaveTextContent("4 строки");
    expect(reason).toHaveTextContent("—");
  });
});
