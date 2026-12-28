import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AnalogRail, type AnalogRailProps } from "./AnalogRail";

/** Линия наших договоров: по возрастанию цены, КП на своём месте, равные цены — разными станциями. */

const station = (id: number, net: string, target?: boolean) => ({ id, net, target, node: <span>дог. {id}</span> });
const kp = (net: string, no?: number) => ({ net, no, node: <span>КП</span> });

const rows = () => screen.queryAllByRole("listitem");
const texts = () => rows().map((li) => li.textContent);
const rail = (props: Partial<AnalogRailProps> = {}) => (
  <AnalogRail text="Наши договоры" stations={props.stations ?? []} kp={props.kp ?? null} more={props.more} />
);

describe("AnalogRail: порядок", () => {
  it("станции — по возрастанию цены, КП на своём месте", () => {
    render(rail({ stations: [station(2, "1200"), station(1, "900"), station(3, "1500")], kp: kp("1300") }));
    expect(texts()).toEqual(["дог. 1", "дог. 2", "КП", "дог. 3"]);
    expect(screen.getByRole("list", { name: "Наши договоры" })).toBeInTheDocument();
  });

  it("цены сравниваются как числа: 900 ниже 1000, хотя «9» больше «1»", () => {
    render(rail({ stations: [station(1, "1000.50"), station(2, "900.25")] }));
    expect(texts()).toEqual(["дог. 2", "дог. 1"]);
  });

  it("КП дешевле всех договоров — первым, дороже всех — последним", () => {
    const { rerender } = render(rail({ stations: [station(1, "900"), station(2, "1000")], kp: kp("100") }));
    expect(texts()[0]).toBe("КП");
    rerender(rail({ stations: [station(1, "900"), station(2, "1000")], kp: kp("2000") }));
    expect(texts()[2]).toBe("КП");
  });

  it("равные цены — отдельные станции в пришедшем порядке, каждая со своим содержимым", () => {
    render(rail({ stations: [station(7, "1000"), station(5, "1000"), station(6, "1000")] }));
    expect(texts()).toEqual(["дог. 7", "дог. 5", "дог. 6"]);
  });

  it("у каждой равной станции своё меню: нажатие в одной не задевает другую", () => {
    const pressed = vi.fn();
    render(
      rail({
        stations: [1, 2].map((id) => ({ id, net: "1000", node: <button onClick={() => pressed(id)}>меню {id}</button> })),
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "меню 2" }));
    expect(pressed.mock.calls).toEqual([[2]]);
  });

  it("один договор с ценой КП: договор, затем КП, без пустых мест", () => {
    render(rail({ stations: [station(1, "1000")], kp: kp("1000") }));
    expect(texts()).toEqual(["дог. 1", "КП"]);
  });

  it("почти равные цены различаются: 1000.40 выше 1000.00", () => {
    render(rail({ stations: [station(1, "1000.40"), station(2, "1000.00")] }));
    expect(texts()).toEqual(["дог. 2", "дог. 1"]);
  });
});

describe("AnalogRail: набор", () => {
  it("договоров нет — остаётся одна КП", () => {
    render(rail({ kp: kp("500") }));
    expect(texts()).toEqual(["КП"]);
  });

  it("другой набор договоров — другие станции", () => {
    const { rerender } = render(rail({ stations: [station(1, "1"), station(2, "2"), station(3, "3")] }));
    expect(rows()).toHaveLength(3);
    rerender(rail({ stations: [station(5, "7100"), station(6, "7500")] }));
    expect(texts()).toEqual(["дог. 5", "дог. 6"]);
  });

  it("выброс остаётся станцией на своём месте по цене", () => {
    render(rail({ stations: [station(1, "58910"), station(2, "5870"), station(3, "6240")], kp: kp("6412") }));
    expect(texts()).toEqual(["дог. 2", "дог. 3", "КП", "дог. 1"]);
  });

  it("спрятанные станции — пунктирным участком на месте первой из них", () => {
    render(
      rail({
        stations: [station(1, "100"), station(3, "300")],
        more: { net: "200", node: <button>Ещё 1 аналог</button> },
      })
    );
    expect(rows().map((li) => li.getAttribute("data-testid"))).toEqual(["rail-station", "rail-more", "rail-station"]);
  });
});

describe("AnalogRail: цель и КП", () => {
  it("станция цели помечена; КП — кольцом цвета участника без знака", () => {
    render(rail({ stations: [station(1, "100", true), station(2, "200")], kp: kp("150", 3) }));
    const [target, own, other] = rows();
    expect(target).toHaveAttribute("data-target", "true");
    expect(other).not.toHaveAttribute("data-target");
    expect(own).toHaveAttribute("data-testid", "rail-kp");
    const ring = within(own).getByTestId("participant-badge");
    expect(ring).toHaveClass("border-kp-3");
    expect(ring).toBeEmptyDOMElement();
  });
});
