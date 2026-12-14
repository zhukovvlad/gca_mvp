import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ourPriceLineFixture, workLineFixture } from "@/test/fixtures";

import { PanelVerdict } from "./PanelVerdict";

/** Вывод панели (дизайн §4.4, спека §2.5): процент — строка ответа `to_lowest_pct`, знак и тон — по сравнению с нулём. */

const line = (pct: string | null) => workLineFixture({ to_lowest_pct: pct });
const pctText = () => screen.getByTestId("panel-verdict-pct");
const verdict = () => screen.getByTestId("panel-verdict");

describe("PanelVerdict: процент к нашей самой низкой цене", () => {
  it("плюс: «+8,2 %», «КП выше нашей самой низкой цены», сумма и разница за единицу, тон «выше»", () => {
    render(<PanelVerdict line={line("8.2")} vat="net" compact={false} />);
    expect(pctText()).toHaveTextContent("+8,2 %");
    expect(pctText().className).toContain("text-delta-up");
    expect(verdict()).toHaveAttribute("data-tone", "up");
    expect(verdict()).toHaveTextContent("КП выше нашей самой низкой цены");
    expect(screen.getByTestId("sheet-to-ours")).toHaveTextContent("+20 000,00");
    expect(verdict()).toHaveTextContent("на объём 100,00 м2");
    expect(verdict()).toHaveTextContent("+200,00");
  });

  it("минус: «−3,1 %» (знак U+2212), «КП ниже нашей самой низкой цены», тон «ниже»", () => {
    render(<PanelVerdict line={line("-3.1")} vat="net" compact={false} />);
    expect(pctText()).toHaveTextContent("−3,1 %");
    expect(pctText().className).toContain("text-delta-down");
    expect(verdict()).toHaveAttribute("data-tone", "down");
    expect(verdict()).toHaveTextContent("КП ниже нашей самой низкой цены");
    expect(verdict().textContent).not.toContain("NaN");
  });

  it('"0.0" — «0,0 %» без знака и тона, «КП на уровне нашей самой низкой цены»', () => {
    render(<PanelVerdict line={line("0.0")} vat="net" compact={false} />);
    expect(pctText().textContent?.trim()).toBe("0,0\u00A0%");
    expect(pctText().className).not.toMatch(/delta-/);
    expect(verdict()).toHaveAttribute("data-tone", "eq");
    expect(verdict().className).not.toMatch(/delta-/);
    expect(verdict()).toHaveTextContent("КП на уровне нашей самой низкой цены");
  });

  it('"-0.0" — тот же нейтральный ноль: без знака «−» и без тона (сервер не нормализует)', () => {
    render(<PanelVerdict line={line("-0.0")} vat="net" compact={false} />);
    expect(pctText().textContent?.trim()).toBe("0,0\u00A0%");
    expect(pctText().textContent).not.toContain("−");
    expect(verdict()).toHaveAttribute("data-tone", "eq");
    expect(verdict().className).not.toMatch(/delta-/);
    expect(verdict()).toHaveTextContent("КП на уровне нашей самой низкой цены");
  });

  it("сжатая шапка: тот же процент и фраза в одну строку; у нуля — без знака, тона и суммы; процента нет — ничего", () => {
    const { container, rerender } = render(<PanelVerdict line={line("8.2")} vat="net" compact />);
    const compact = () => screen.getByTestId("panel-verdict-compact");
    expect(compact()).toHaveTextContent("+8,2 % КП выше нашей самой низкой · +20 000,00");
    expect(compact().querySelector("b")?.className).toContain("text-delta-up");
    for (const zero of ["0.0", "-0.0"]) {
      rerender(<PanelVerdict line={line(zero)} vat="net" compact />);
      expect(compact().textContent?.replace(/\s+/g, " ").trim()).toBe("0,0 % КП на уровне нашей самой низкой цены");
      expect(compact().innerHTML).not.toMatch(/delta-|−/);
    }
    rerender(<PanelVerdict line={ourPriceLineFixture({ to_lowest_pct: null })} vat="net" compact />);
    expect(container).toBeEmptyDOMElement();
  });
});
