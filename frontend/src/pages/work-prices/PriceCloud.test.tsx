import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WorkPriceCloudPoint } from "@/types/domain";

import { groupCloud, layoutCloud } from "./cloudLayout";
import { PriceCloud } from "./PriceCloud";

function point(i: number, price = "9800.00", lines = 4): WorkPriceCloudPoint {
  return { context_id: i, contract_id: i, variant_id: 1, work_type_id: 1, price, lines, ratio: null };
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
