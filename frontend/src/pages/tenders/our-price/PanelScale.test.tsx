import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ourPriceAnalogFixture, ourPriceLineFixture, workLineFixture } from "@/test/fixtures";
import type { MoneyPair, OurPriceRungContract } from "@/types/domain";

import { PanelScale } from "./PanelScale";

/** Шкала «Наши цены и КП» панели (дизайн §4.4): геометрия без деления на ноль, точки работы и системы. */

const pair = (net: string, shown: string | null = null): MoneyPair => ({ net, shown: shown ?? net });
const dots = () => screen.queryAllByTestId("panel-scale-dot");

function contract(id: number, rate: string, over: Partial<OurPriceRungContract> = {}): OurPriceRungContract {
  return {
    contract_id: id,
    object_title: `Объект ${id}`,
    number: `Д-${id}`,
    year: 2025,
    rate_class: { id: 2, title: "Класс 2" },
    contractor_id: 400 + id,
    contractor_title: `Подрядчик ${id}`,
    rate: pair(rate),
    is_lower_bound: false,
    with_this_contractor: false,
    ratio: null,
    ...over,
  };
}

const system = (kp: string) =>
  ourPriceLineFixture({
    kind: "system",
    to_lowest_pct: "4.0",
    range: null,
    group: { lines: 3, share: "0.4", kp_per_sqm: pair(kp) },
  });

describe("PanelScale: совпавшие цены", () => {
  it("один аналог, равный КП: без NaN, одна общая отметка «вровень с аналогом» и одна подпись «единственная цена»", () => {
    const line = workLineFixture({
      kp: { unit_price: pair("1000"), total: pair("100000") },
      to_lowest_pct: "0.0",
      range: { min: pair("1000"), max: pair("1000"), median: pair("1000") },
    });
    const { container } = render(
      <PanelScale line={line} analogs={[ourPriceAnalogFixture({ analog_id: 1, price: pair("1000"), is_lowest: true })]} contracts={[]} vat="net" />
    );
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
    expect(dots()).toHaveLength(1);
    expect(dots()[0]).toHaveAttribute("data-same", "true");
    expect(screen.getByTestId("panel-scale-kp-label")).toHaveTextContent("КП 1 000,00 · вровень с аналогом");
    expect(screen.getAllByText("единственная цена")).toHaveLength(1);
    expect(screen.queryByTestId("panel-scale-max")).not.toBeInTheDocument();
    // Положения конечны: ось получила ширину вокруг цены.
    expect(dots()[0].getAttribute("style")).toMatch(/left:\s*\d/);
  });

  it("все цены аналогов одинаковы, КП другое: одна подпись «единственная цена», КП не «вровень», без NaN", () => {
    const line = workLineFixture({
      kp: { unit_price: pair("1200"), total: pair("120000") },
      range: { min: pair("1000"), max: pair("1000"), median: pair("1000") },
    });
    const analogs = [1, 2, 3].map((id) => ourPriceAnalogFixture({ analog_id: id, price: pair("1000"), is_lowest: id === 1 }));
    const { container } = render(<PanelScale line={line} analogs={analogs} contracts={[]} vat="net" />);
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
    expect(dots()).toHaveLength(3);
    expect(dots().every((dot) => dot.getAttribute("data-same") === null)).toBe(true);
    expect(screen.getByTestId("panel-scale-kp-label")).toHaveTextContent("КП 1 200,00");
    expect(screen.getByTestId("panel-scale-kp-label")).not.toHaveTextContent("вровень");
    expect(screen.getAllByText("единственная цена")).toHaveLength(1);
  });
});

describe("PanelScale: почти равные цены", () => {
  it("аналог и КП различаются на 40 копеек: ось — окно вокруг цены, точка и черта КП у середины, а не по краям", () => {
    const line = workLineFixture({
      kp: { unit_price: pair("1000.40"), total: pair("100040") },
      to_lowest_pct: "0.0",
      range: { min: pair("1000.00"), max: pair("1000.00"), median: pair("1000.00") },
    });
    render(
      <PanelScale line={line} analogs={[ourPriceAnalogFixture({ analog_id: 1, price: pair("1000.00"), is_lowest: true })]} contracts={[]} vat="net" />
    );
    const leftOf = (el: HTMLElement) => Number(/left:\s*([\d.]+)%/.exec(el.getAttribute("style") ?? "")?.[1]);
    // Без окна размах был бы 0,4 ₽ и точки встали бы на края оси (0 % и 100 %).
    for (const el of [dots()[0], screen.getByTestId("panel-scale-kp")]) {
      expect(leftOf(el)).toBeGreaterThan(40);
      expect(leftOf(el)).toBeLessThan(60);
    }
    expect(dots()[0]).not.toHaveAttribute("data-same");
  });
});

describe("PanelScale: система", () => {
  it("точки — ставки договоров ступени из contracts, КП — group.kp_per_sqm; analogs пуст, а шкала на месте", () => {
    const contracts = [
      contract(1, "5870.15", { is_lower_bound: true }),
      contract(2, "6240.00", { with_this_contractor: true }),
      contract(3, "58910.00", { ratio: "9.8" }),
    ];
    const { container } = render(<PanelScale line={system("6412.80")} analogs={[]} contracts={contracts} vat="net" />);
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
    const scale = screen.getByTestId("panel-scale");
    expect(within(scale).getByText("цены за м² объекта")).toBeInTheDocument();
    expect(screen.getByTestId("panel-scale-kp-label")).toHaveTextContent("КП 6 412,80");
    // Выброс — вне оси, но назван под шкалой.
    expect(dots().map((dot) => dot.getAttribute("data-kind"))).toEqual(["lowest", "contractor"]);
    expect(screen.getByTestId("panel-scale-outlier")).toHaveTextContent("договор ×9,8 правее шкалы");
    expect(screen.getByTestId("panel-scale-min")).toHaveTextContent("5 870,15");
    expect(screen.getByTestId("panel-scale-min")).toHaveTextContent("нижняя граница");
    expect(screen.getByTestId("panel-scale-max")).toHaveTextContent("6 240,00");
  });

  it("смена ступени: набор договоров другой — другой набор точек и подписей", () => {
    const line = system("6412.80");
    const first = [contract(1, "5870.15", { is_lower_bound: true }), contract(2, "6240.00"), contract(4, "6655.40")];
    const { rerender } = render(<PanelScale line={line} analogs={[]} contracts={first} vat="net" />);
    expect(dots()).toHaveLength(3);
    expect(screen.getByTestId("panel-scale-max")).toHaveTextContent("6 655,40");

    const second = [contract(5, "7100.00", { is_lower_bound: true }), contract(6, "7500.00")];
    rerender(<PanelScale line={line} analogs={[]} contracts={second} vat="net" />);
    expect(dots()).toHaveLength(2);
    expect(screen.getByTestId("panel-scale-min")).toHaveTextContent("7 100,00");
    expect(screen.getByTestId("panel-scale-max")).toHaveTextContent("7 500,00");
    // Договоров нет совсем — остаётся одна черта КП.
    rerender(<PanelScale line={line} analogs={[]} contracts={[]} vat="net" />);
    expect(dots()).toHaveLength(0);
    expect(screen.getByTestId("panel-scale-kp-label")).toHaveTextContent("КП 6 412,80");
  });
});

describe("PanelScale: выброс не растягивает шкалу", () => {
  const withRange = {
    ...system("6412.80"),
    // Серверная вилка считана по всем договорам ступени, выброс включён; медиана тоже серверная.
    range: { min: pair("5870.15"), max: pair("58910.00"), median: pair("6447.70") },
  };
  const contracts = [
    contract(1, "5870.15", { is_lower_bound: true }),
    contract(2, "6240.00", { with_this_contractor: true }),
    contract(3, "6655.40"),
    contract(4, "58910.00", { ratio: "9.8" }),
  ];
  const leftOf = (el: HTMLElement) => Number(/left:\s*([\d.]+)%/.exec(el.getAttribute("style") ?? "")?.[1]);

  it("верх вилки — наибольшая обычная ставка, не выброс; выброс назван «правее шкалы», обычные точки разнесены по ширине", () => {
    render(<PanelScale line={withRange} analogs={[]} contracts={contracts} vat="net" />);
    expect(screen.getByTestId("panel-scale-max")).toHaveTextContent("6 655,40");
    expect(screen.getByTestId("panel-scale-max")).not.toHaveTextContent("58 910,00");
    expect(screen.getByTestId("panel-scale-min")).toHaveTextContent("5 870,15");
    expect(screen.getByTestId("panel-scale-outlier")).toHaveTextContent("договор ×9,8 правее шкалы");
    const xs = dots().map(leftOf);
    expect(xs).toHaveLength(3);
    // Края оси — по обычным точкам (поля 4 %): без этого три точки сжимались бы в первые 4 % ширины.
    expect(Math.min(...xs)).toBeLessThan(8);
    expect(Math.max(...xs)).toBeGreaterThan(92);
    expect(leftOf(screen.getByTestId("panel-scale-band"))).toBeLessThan(8);
  });

  it("выбросами помечены все договоры ступени — шкала пустая: черта КП и подписи выбросов, без серверной вилки", () => {
    // Ядро сравнивает каждый договор с остальными: из двух ставок 100 и 1 000 помечены обе (×0,1 и ×10).
    const both = { ...system("500.00"), range: { min: pair("100.00"), max: pair("1000.00"), median: pair("550.00") } };
    const marked = [contract(1, "100.00", { is_lower_bound: true, ratio: "0.1" }), contract(2, "1000.00", { ratio: "10" })];
    render(<PanelScale line={both} analogs={[]} contracts={marked} vat="net" />);
    expect(screen.getByTestId("panel-scale")).toHaveAttribute("data-empty", "true");
    expect(dots()).toHaveLength(0);
    expect(screen.queryByTestId("panel-scale-band")).not.toBeInTheDocument();
    expect(screen.queryByTestId("panel-scale-min")).not.toBeInTheDocument();
    expect(screen.queryByTestId("panel-scale-max")).not.toBeInTheDocument();
    expect(screen.queryByTestId("panel-scale-median")).not.toBeInTheDocument();
    expect(screen.getByTestId("panel-scale-kp-label")).toHaveTextContent("КП 500,00");
    const notes = screen.getAllByTestId("panel-scale-outlier").map((el) => el.textContent);
    expect(notes).toEqual(["договор в 10 раз меньше левее шкалы", "договор ×10 правее шкалы"]);
  });

  it("серверная медиана внутри видимых краёв остаётся чертой, выпавшая за верх — не рисуется", () => {
    const { rerender } = render(<PanelScale line={withRange} analogs={[]} contracts={contracts} vat="net" />);
    expect(screen.getByTestId("panel-scale-median")).toBeInTheDocument();
    const dragged = { ...withRange, range: { ...withRange.range, median: pair("30000.00") } };
    rerender(<PanelScale line={dragged} analogs={[]} contracts={contracts} vat="net" />);
    expect(screen.queryByTestId("panel-scale-median")).not.toBeInTheDocument();
  });
});
