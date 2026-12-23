import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WorkPriceCloudPoint } from "@/types/domain";

import { groupCloud, layoutCloud } from "./cloudLayout";
import { PriceCloud } from "./PriceCloud";

function point(i: number, price = "9800.00", lines = 4): WorkPriceCloudPoint {
  return { context_id: i, contract_id: i, variant_id: 1, work_type_id: 1, price, lines, ratio: null, outlier: 0, outlier_above: null, in_filter: true };
}

/** Без слияния: у каждой точки свой ключ. */
function unique(points: WorkPriceCloudPoint[]) {
  let n = 0;
  return groupCloud(points, () => String((n += 1)));
}

describe("layoutCloud: рой точек", () => {
  it("точки на одной цене расходятся по высоте и не налезают друг на друга", () => {
    const points = Array.from({ length: 12 }, (_, i) => point(i));
    const { placed, overflow } = layoutCloud(unique(points), () => 500);
    expect(overflow).toHaveLength(0);
    expect(placed).toHaveLength(12);
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const distance = Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y);
        expect(distance).toBeGreaterThanOrEqual(placed[i].r + placed[j].r);
      }
    }
  });

  it("точки, не поместившиеся в высоту, уходят в «+N»", () => {
    const points = Array.from({ length: 700 }, (_, i) => point(i));
    const { placed, overflow } = layoutCloud(unique(points), () => 500);
    expect(overflow.length).toBeGreaterThan(0);
    expect(placed.length + overflow.length).toBe(700);
  });
});

describe("PriceCloud", () => {
  it("«+N» рисуется и подписан; точка без договора в refs не ломает подсказку", () => {
    const points = Array.from({ length: 700 }, (_, i) => point(i));
    render(<PriceCloud points={points} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />);
    const overflow = screen.getAllByTestId("cloud-overflow");
    expect(overflow.length).toBeGreaterThan(0);
    expect(overflow[0].textContent).toMatch(/^Ещё \d+ — не поместились: смотрите в составе ниже\+\d+$/);
    expect(screen.getAllByTestId("cloud-point").length).toBeLessThan(700);
  });
});

describe("PriceCloud: точки вне фильтра состава", () => {
  const bright = { ...point(1, "9000.00"), contract_id: 1 };
  const dim = { ...point(2, "12000.00"), contract_id: 2, in_filter: false };

  it("погасшая точка остаётся на шкале приглушённым цветом, под яркой; легенда «вне фильтра» — только при фасете", () => {
    const { rerender } = render(
      <PriceCloud points={[dim, bright]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} facetOn />
    );
    const dots = screen.getAllByTestId("cloud-point");
    expect(dots).toHaveLength(2);
    // порядок отрисовки: погасшая раньше яркой (ниже по z)
    expect(dots[0].getAttribute("data-contract")).toBe("2");
    expect(dots[0].style.fill).toBe("var(--work-deemph)");
    expect(dots[1].style.fill).not.toBe("var(--work-deemph)");
    expect(screen.getByTestId("cloud-legend-dim")).toHaveTextContent("вне фильтра");
    rerender(<PriceCloud points={[bright]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />);
    expect(screen.queryByTestId("cloud-legend-dim")).not.toBeInTheDocument();
  });

  it("погасшая точка — только подсказка: не кнопка, клик выбор не вызывает; яркая — кнопка", () => {
    const onPick = vi.fn();
    render(<PriceCloud points={[dim, bright]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={onPick} facetOn />);
    const dots = screen.getAllByTestId("cloud-point");
    const dimDot = dots.find((d) => d.getAttribute("data-contract") === "2")!;
    const brightDot = dots.find((d) => d.getAttribute("data-contract") !== "2")!;
    expect(dimDot).not.toHaveAttribute("role", "button");
    expect(dimDot.style.cursor).toBe("default");
    fireEvent.click(dimDot);
    expect(onPick).not.toHaveBeenCalled();
    expect(brightDot).toHaveAttribute("role", "button");
    fireEvent.click(brightDot);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("яркая точка с отношением 2–3× — тонкое кольцо, от 3× — толстое, 1,4× — без; погасшая — без; легенда по наличию колец", () => {
    const at = (i: number, ratio: string, in_filter = true) => {
      const times = Math.max(Number(ratio), 1 / Number(ratio));
      const outlier = (times >= 3 ? 2 : times >= 2 ? 1 : 0) as 0 | 1 | 2;
      return {
        ...point(300 + i),
        contract_id: 40 + i,
        ratio,
        outlier,
        outlier_above: outlier === 0 ? null : Number(ratio) > 1,
        in_filter,
        price: `${9000 + i * 700}.00`,
      };
    };
    const { rerender } = render(
      <PriceCloud
        points={[at(1, "2.5"), at(2, "8"), at(3, "1.4"), at(4, "8", false)]}
        types={[]}
        refs={{}}
        unit="м³"
        typeOrder={[1]}
        onPick={vi.fn()}
        facetOn
      />
    );
    const rings = screen.getAllByTestId("cloud-ring");
    expect(rings.map((r) => r.getAttribute("data-ring")).sort()).toEqual(["1", "2"]);
    const thin = rings.find((r) => r.getAttribute("data-ring") === "1")!;
    const thick = rings.find((r) => r.getAttribute("data-ring") === "2")!;
    expect(thin.style.strokeWidth).toBe("1.5");
    expect(thick.style.strokeWidth).toBe("3");
    expect(thin.style.stroke).toBe("var(--outlier-ring-on-plate)");
    expect(screen.getByTestId("cloud-legend-ring")).toHaveTextContent("в 2–3 раза от обычной");
    const dimDot = screen.getAllByTestId("cloud-point").find((d) => d.style.fill === "var(--work-deemph)")!;
    expect(dimDot.querySelector("title")!.textContent).not.toContain("обычной цены");
    const titles = screen.getAllByTestId("cloud-point").map((d) => d.querySelector("title")!.textContent ?? "");
    expect(titles.some((t) => t.includes("в 2–3 раза выше обычной цены"))).toBe(true);
    expect(titles.some((t) => t.includes("в 3 раза и больше выше обычной цены"))).toBe(true);
    rerender(<PriceCloud points={[at(3, "1.4")]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />);
    expect(screen.queryByTestId("cloud-ring")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cloud-legend-ring")).not.toBeInTheDocument();
  });

  it("кольцо берётся из полей сервера, а не из округлённого ratio: ratio 2,0000 при outlier 0 — без кольца", () => {
    const edge = { ...point(1), contract_id: 1, ratio: "2.0000", outlier: 0 as const, outlier_above: null };
    render(<PriceCloud points={[edge]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />);
    expect(screen.queryByTestId("cloud-ring")).not.toBeInTheDocument();
  });

  it("точки одного договора с одинаковой подписью цены, но разной ступенью выброса не сливаются — при любом порядке входа", () => {
    const below = { ...point(1, "199.99"), contract_id: 5, ratio: "1.9999", outlier: 0 as const, outlier_above: null };
    const above = { ...point(2, "200.01"), contract_id: 5, ratio: "2.0001", outlier: 1 as const, outlier_above: true };
    for (const order of [[below, above], [above, below]]) {
      const { unmount } = render(
        <PriceCloud points={order} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />
      );
      expect(screen.getAllByTestId("cloud-point")).toHaveLength(2);
      const rings = screen.getAllByTestId("cloud-ring");
      expect(rings).toHaveLength(1);
      expect(rings[0].getAttribute("data-ring")).toBe("1");
      unmount();
    }
  });

  it("подсказка сгруппированной погасшей точки не зовёт нажимать; у яркой — зовёт", () => {
    const group = (in_filter: boolean) =>
      Array.from({ length: 2 }, (_, i) => ({ ...point(200 + i), contract_id: 9, in_filter }));
    const { rerender } = render(
      <PriceCloud points={group(false)} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} facetOn />
    );
    const titleOf = () => screen.getAllByTestId("cloud-point")[0].querySelector("title")!.textContent ?? "";
    expect(titleOf()).toContain("одна цена на 2");
    expect(titleOf()).not.toContain("Нажмите");
    rerender(<PriceCloud points={group(true)} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />);
    expect(titleOf()).toContain("Нажмите");
  });

  it("подпись и легенда — двумя строками друг под другом, не в одну на широком окне", () => {
    render(<PriceCloud points={[bright]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} />);
    const head = screen.getByTestId("price-cloud").firstElementChild as HTMLElement;
    expect(head.className).toContain("flex-col");
    expect(head.className).not.toContain("justify-between");
  });

  it("погасшие и яркие точки одного договора с одной ценой не сливаются; счётчик у погасшей с ≥5 работ рисуется", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ...point(100 + i), contract_id: 7, in_filter: false }));
    const lit = { ...point(200), contract_id: 7 };
    render(<PriceCloud points={[...many, lit]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} facetOn />);
    expect(screen.getAllByTestId("cloud-point")).toHaveLength(2);
    expect(screen.getByTestId("cloud-count")).toHaveTextContent("6");
  });

  it("выноска «в N раз выше» строится и от погасшей дальней точки", () => {
    const usual = { ...point(1, "1000.00"), contract_id: 1, ratio: "1" };
    const far = { ...point(2, "9000.00"), contract_id: 2, ratio: "9", in_filter: false };
    render(<PriceCloud points={[usual, far]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={vi.fn()} facetOn />);
    expect(screen.getAllByTestId("cloud-callout")).toHaveLength(1);
  });
});

describe("PriceCloud: одна цена на много работ", () => {
  it("точки одного договора с одной ценой сливаются в метку с числом; нажатие открывает первую из них", () => {
    const same = Array.from({ length: 6 }, (_, i) => ({ ...point(100 + i), contract_id: 7 }));
    const other = { ...point(1, "15000.00"), contract_id: 8 };
    const onPick = vi.fn();
    render(<PriceCloud points={[...same, other]} types={[]} refs={{}} unit="м³" typeOrder={[1]} onPick={onPick} />);
    const dots = screen.getAllByTestId("cloud-point");
    expect(dots).toHaveLength(2);
    const merged = dots.find((d) => d.getAttribute("data-count") === "6")!;
    expect(screen.getByTestId("cloud-count")).toHaveTextContent("6");
    fireEvent.click(merged);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ context_id: 100, contract_id: 7 }));
  });
});
