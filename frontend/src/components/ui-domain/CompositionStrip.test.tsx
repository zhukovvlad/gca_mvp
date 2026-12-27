import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CompositionStrip, type CompositionPart } from "./CompositionStrip";

const PARTS: CompositionPart[] = [
  { key: "compared", share: 40, tone: "our", label: "Сравнено 40 %" },
  { key: "unit_mismatch", share: 20, tone: "hatch", label: "Разные единицы 20 %" },
  { key: "catalog", share: 30, tone: "group-catalog", label: "Каталог 30 %", clickable: true },
  { key: "contractor", share: 10, tone: "group-contractor", label: "Подрядчик 10 %", clickable: true },
  { key: "outside", share: 0, tone: "group-outside", label: "Вне строк 0 %", clickable: true },
];

describe("CompositionStrip", () => {
  it("штриховка — только у «разных единиц», остальные части залиты своим тоном", () => {
    render(<CompositionStrip parts={PARTS} selected={null} onSelect={() => undefined} />);
    const hatched = PARTS.filter((p) => screen.getByTestId(`seg-${p.key}`).className.includes("repeating-linear-gradient"));
    expect(hatched.map((p) => p.key)).toEqual(["unit_mismatch"]);
    expect(screen.getByTestId("seg-compared").className).toContain("bg-our");
    expect(screen.getByTestId("seg-catalog").className).toContain("bg-group-catalog");
    expect(screen.getByTestId("seg-contractor").className).toContain("bg-group-contractor");
    expect(screen.getByTestId("seg-outside").className).toContain("bg-group-outside");
  });

  it("щелчок отдаёт ключ части; некликабельная часть — не кнопка", () => {
    const onSelect = vi.fn();
    render(<CompositionStrip parts={PARTS} selected="catalog" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "Каталог 30 %" }));
    expect(onSelect).toHaveBeenCalledWith("catalog");
    expect(screen.getByTestId("seg-compared").tagName).toBe("SPAN");
    expect(screen.getByTestId("seg-catalog")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("seg-contractor")).toHaveAttribute("aria-pressed", "false");
  });

  it("часть нулевой ширины в порядок Tab не входит", () => {
    render(<CompositionStrip parts={PARTS} selected={null} onSelect={() => undefined} />);
    expect(screen.getByTestId("seg-outside")).toHaveAttribute("tabindex", "-1");
    expect(screen.getByTestId("seg-compared").style.flexGrow).toBe("40");
  });
});
