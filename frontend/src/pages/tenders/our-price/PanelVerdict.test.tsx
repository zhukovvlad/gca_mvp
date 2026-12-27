import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ourPriceLineFixture, workLineFixture } from "@/test/fixtures";
import type { OurPriceLine, ToTarget } from "@/types/domain";

import { PanelVerdict } from "./PanelVerdict";

/** Вывод панели: процент к выбранной цели из ответа, её название, рубли на объём и за единицу. */

const pair = (net: string) => ({ net, shown: null });
const to = (pct: string, overrides: Partial<ToTarget> = {}): ToTarget => ({
  kind: "lowest",
  pct,
  unit: pair("200.00"),
  total: pair("20000.00"),
  ...overrides,
});
const line = (overrides: Partial<OurPriceLine> = {}) => workLineFixture({ to_lowest_pct: "8.2", ...overrides });
const pctText = () => screen.getByTestId("panel-verdict-pct");
const verdict = () => screen.getByTestId("panel-verdict");

const full = (target: ToTarget | null, own: OurPriceLine = line(), state?: string) => (
  <PanelVerdict line={own} target={target} vat="net" compact={false} state={state} />
);

describe("PanelVerdict: процент к выбранной цели", () => {
  it("плюс: «+8,2 %», название цели, рубли на объём и за единицу, тон «выше»", () => {
    render(full(to("8.2")));
    expect(pctText()).toHaveTextContent("+8,2 %");
    expect(pctText().className).toContain("text-delta-up");
    expect(verdict()).toHaveAttribute("data-tone", "up");
    expect(verdict()).toHaveTextContent("КП выше цели: самая низкая");
    expect(screen.getByTestId("sheet-to-ours").textContent).toMatch(/^\+.+\s₽ на весь объём$/);
    expect(screen.getByTestId("sheet-to-ours").getAttribute("title")).toMatch(/^\+.+\s₽ за м2$/);
    expect(screen.queryByTestId("panel-verdict-lowest")).not.toBeInTheDocument();
  });

  it("минус: «−3,1 %» (знак U+2212), «КП ниже цели», тон «ниже»", () => {
    render(full(to("-3.1", { unit: pair("-10.00"), total: pair("-1000.00") })));
    expect(pctText()).toHaveTextContent("−3,1 %");
    expect(pctText().className).toContain("text-delta-down");
    expect(verdict()).toHaveAttribute("data-tone", "down");
    expect(verdict()).toHaveTextContent("КП ниже цели");
    expect(verdict().textContent).not.toContain("NaN");
  });

  it.each(["0.0", "-0.0"])("«%s» — нейтральный ноль: без знака и тона (сервер не нормализует)", (zero) => {
    render(full(to(zero, { unit: pair("0.00"), total: pair("0.00") })));
    expect(pctText().textContent?.trim()).toBe("0,0\u00A0%");
    expect(pctText().className).not.toMatch(/delta-/);
    expect(verdict()).toHaveAttribute("data-tone", "eq");
    expect(verdict()).toHaveTextContent("КП на уровне цели");
  });

  it("цель не самая низкая: второй строкой процент к самой низкой", () => {
    render(full(to("2.0", { kind: "freshest" })));
    expect(verdict()).toHaveTextContent("самая свежая");
    expect(screen.getByTestId("panel-verdict-lowest")).toHaveTextContent("к самой низкой +8,2 %");
    expect(pctText()).toHaveTextContent("+2,0 %");
  });

  it("цель не самая низкая, но процента к самой низкой нет — второй строки нет", () => {
    render(full(to("2.0", { kind: "freshest" }), line({ to_lowest_pct: null })));
    expect(screen.queryByTestId("panel-verdict-lowest")).not.toBeInTheDocument();
  });

  it("цели нет: только состояние строки, без процентов и рублей", () => {
    render(full(null, line(), "нет истории"));
    expect(verdict()).toHaveAttribute("data-tone", "neutral");
    expect(verdict().textContent).toBe("нет истории");
    expect(verdict().textContent).not.toMatch(/%|₽/);
  });

  it("система без единицы и количества: вывод есть, цена за «м² здания», цены файла нет", () => {
    const system = line({ kind: "system", unit: null, quantity: null, file_ours: null });
    render(full(to("5.0"), system));
    expect(pctText()).toHaveTextContent("+5,0 %");
    expect(screen.getByTestId("sheet-to-ours").getAttribute("title")).toContain("за м² здания");
  });

  it("суммы на объём нет — подписью остаётся разница за единицу", () => {
    render(full(to("8.2", { total: null })));
    expect(screen.getByTestId("sheet-to-ours").textContent).toMatch(/за м2$/);
    expect(screen.getByTestId("sheet-to-ours")).not.toHaveAttribute("title");
  });

  it("сжатая строка: процент и цена КП против цены цели; цели нет — пусто", () => {
    const { container, rerender } = render(
      <PanelVerdict line={line()} target={to("8.2")} vat="net" compact targetPrice="1000.00" />
    );
    const compact = screen.getByTestId("panel-verdict-compact");
    expect(compact.textContent?.replace(/\s+/g, " ")).toMatch(/\+8,2 % к цели, .+ против 1 000 ₽\/м2/);
    expect(compact.querySelector("b")?.className).toContain("text-delta-up");
    rerender(<PanelVerdict line={ourPriceLineFixture({ to_lowest_pct: null })} target={null} vat="net" compact />);
    expect(container).toBeEmptyDOMElement();
  });
});
