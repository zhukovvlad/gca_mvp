import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ContractLine, type ContractLineProps } from "./ContractLine";

const station = (id: number, net: string, same = false) => ({ id, net, label: `Договор ${id}`, same });
const base: ContractLineProps = {
  stations: [station(1, "100"), station(2, "200", true), station(3, "300")],
  rings: [],
  domain: { min: "100", max: "300" },
  median: "200",
  text: "Линия",
};
const left = (el: Element) => (el as HTMLElement).style.left;
const parts = (name: string) => screen.getByRole("img").querySelectorAll(`[data-part="${name}"]`);

describe("ContractLine", () => {
  it("без колец — сплошная ось и станции, крупная только у договора класса", () => {
    render(<ContractLine {...base} />);
    expect(screen.getByRole("img", { name: "Линия" })).toBeInTheDocument();
    expect(parts("axis")).toHaveLength(1);
    expect(parts("guide")).toHaveLength(0);
    expect(parts("station")).toHaveLength(3);
    expect(screen.getByRole("img").querySelectorAll('[data-same="true"]')).toHaveLength(1);
  });

  it("станции стоят по величине: дороже — правее", () => {
    render(<ContractLine {...base} />);
    const xs = [...parts("station")].map((el) => parseFloat(left(el)));
    expect(xs[0]).toBeLessThan(xs[1]);
    expect(xs[1]).toBeLessThan(xs[2]);
    expect(xs[1]).toBeCloseTo(50, 5);
  });

  it("кольца без знака, с подсказкой; восьмой участник берёт цвет первого", () => {
    render(
      <ContractLine
        {...base}
        stations={[]}
        rings={[
          { no: 1, net: "250", label: "а" },
          { no: 8, net: "150", label: "б" },
        ]}
      />
    );
    const rings = within(screen.getByRole("img")).getAllByTestId("participant-badge");
    expect(rings.map((r) => r.textContent)).toEqual(["", ""]);
    expect(rings.map((r) => r.title)).toEqual(["а", "б"]);
    expect(rings[0]).toHaveClass("border-kp-1");
    expect(rings[1]).toHaveClass("border-kp-1");
    expect(parts("axis")).toHaveLength(0);
    expect(parts("segment")).toHaveLength(2);
  });

  it.each([
    ["одна станция", { stations: [station(1, "150")], domain: { min: "150", max: "150" }, median: "150" }],
    ["совпавшие точки", { stations: [station(1, "150"), station(2, "150")], domain: { min: "150", max: "150" }, median: "150" }],
    ["нулевой размах в нуле", { stations: [station(1, "0")], domain: { min: "0", max: "0" }, median: "0" }],
  ])("%s — без NaN", (_name, over) => {
    render(<ContractLine {...base} {...over} rings={[{ no: 1, net: over.domain.min, label: "к" }]} />);
    const html = screen.getByRole("img").innerHTML;
    expect(html).not.toContain("NaN");
    for (const el of parts("station")) expect(parseFloat(left(el))).toBeGreaterThanOrEqual(0);
  });
});
