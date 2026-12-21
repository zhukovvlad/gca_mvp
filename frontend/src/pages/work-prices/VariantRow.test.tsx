import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { sampleWorkPriceVariants } from "@/test/fixtures";
import type { WorkPriceContractPrice, WorkPriceTypeStats, WorkPriceVariant } from "@/types/domain";

import { VariantRow } from "./VariantRow";

const RING = "var(--outlier-ring)";

function price(contract_id: number, value: string, outlier: 0 | 1 | 2, above = true): WorkPriceContractPrice {
  return { contract_id, lines: 3, price: value, low: value, high: value, outlier, outlier_above: outlier === 0 ? null : above };
}

function typed(overrides: Partial<WorkPriceTypeStats>): WorkPriceVariant {
  const base = sampleWorkPriceVariants[0];
  return { ...base, types: [{ ...base.types[0], ...overrides }] };
}

function renderRow(variant: WorkPriceVariant) {
  render(
    <VariantRow
      variant={variant}
      axis={{ lo: 200, hi: 5000 }}
      typeOrder={[1]}
      open={false}
      onToggle={() => {}}
      controlsId="x"
    />
  );
  return screen.getByTestId("variant-row");
}

describe("строка варианта: вилка договоров и кольца выбросов", () => {
  const withUsual = typed({
    usual: "1042.00",
    contract_low: "366.00",
    contract_high: "1300.00",
    homogeneous: true,
    contract_prices: [
      price(1, "366.00", 2, false),
      price(2, "1042.00", 0),
      price(3, "2400.00", 1),
      price(4, "1300.00", 0),
    ],
  });

  it("под обычной ценой — вилка цен договоров с подсказкой, что это договоры, а не строки", () => {
    const row = renderRow(withUsual);
    expect(within(row).getByTestId("variant-usual")).toHaveTextContent("1 042");
    const range = within(row).getByTestId("variant-contracts-range");
    expect(range).toHaveTextContent("366–1 300");
    expect(range.getAttribute("title")).toMatch(/договор/);
  });

  it("точка 2–3× — кольцо ступени 1, от 3× — ступени 2, остальные без кольца; заливка у всех — цвет вида", () => {
    renderRow(withUsual);
    const dots = screen.getAllByTestId("mini-dot");
    expect(dots).toHaveLength(4);
    expect(dots[0]).toHaveAttribute("data-ring", "2");
    expect(dots[0].style.boxShadow).toContain(`${RING}`);
    expect(dots[0].style.boxShadow).toContain("5px");
    expect(dots[0].getAttribute("title")).toBe("в 3 раза и больше ниже обычной цены");
    expect(dots[2]).toHaveAttribute("data-ring", "1");
    expect(dots[2].style.boxShadow).toContain("3.5px");
    expect(dots[2].getAttribute("title")).toBe("в 2–3 раза выше обычной цены");
    for (const index of [1, 3]) {
      expect(dots[index]).not.toHaveAttribute("data-ring");
      expect(dots[index].style.boxShadow).toBe("");
    }
    for (const dot of dots) expect(dot.style.background).toBe("var(--work-type-1)");
  });

  it("без обычной цены — прежняя вилка строк и без колец и вилки договоров", () => {
    const row = renderRow(
      typed({
        usual: null,
        contract_low: null,
        contract_high: null,
        low: "7200.00",
        high: "8100.00",
        contract_prices: [price(1, "7400.00", 0), price(2, "7900.00", 0)],
      })
    );
    expect(within(row).getByTestId("variant-range")).toHaveTextContent("7 200–8 100");
    expect(within(row).queryByTestId("variant-contracts-range")).not.toBeInTheDocument();
    for (const dot of screen.getAllByTestId("mini-dot")) expect(dot).not.toHaveAttribute("data-ring");
  });
});
