import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { InflationControls } from "./InflationControls";
import { sampleInflationSeries } from "@/test/fixtures";

function setup(props: Partial<Parameters<typeof InflationControls>[0]> = {}) {
  const onChangeMonth = vi.fn();
  render(
    <InflationControls
      series={sampleInflationSeries}
      selectedSeriesId={sampleInflationSeries[0].id}
      enabled={false}
      targetMonth="2025-03"
      onSelectSeries={vi.fn()}
      onToggle={vi.fn()}
      onChangeMonth={onChangeMonth}
      {...props}
    />
  );
  return onChangeMonth;
}

describe("InflationControls — запертый месяц", () => {
  it("lockedMonth: поле disabled, значение и title из lockedMonth, в режиме «Привести» не правится", () => {
    setup({ enabled: true, lockedMonth: { value: "2025-08", hint: "h" } });
    const field = screen.getByLabelText("В ценах");
    expect(field).toBeDisabled();
    expect(field).toHaveValue("2025-08");
    expect(field).toHaveAttribute("title", "h");
  });

  it("lockedMonth.value=null: поле пусто и заперто", () => {
    setup({ enabled: true, lockedMonth: { value: null, hint: "h" } });
    const field = screen.getByLabelText("В ценах");
    expect(field).toBeDisabled();
    expect(field).toHaveValue("");
  });

  it("без lockedMonth поле доступно, значение из targetMonth, без title", () => {
    setup({ enabled: true });
    const field = screen.getByLabelText("В ценах");
    expect(field).toBeEnabled();
    expect(field).toHaveValue("2025-03");
    expect(field).not.toHaveAttribute("title");
  });

  it("каждый сегмент несёт data-label, равный тексту кнопки", () => {
    setup();
    const pressed = document.querySelectorAll("[aria-pressed]");
    expect(pressed.length).toBe(2);
    for (const node of pressed) expect(node.getAttribute("data-label")).toBe(node.textContent);
  });
});

describe("InflationControls — пункт «Выберите ряд»", () => {
  async function openList() {
    await userEvent.click(screen.getByLabelText("Ряд индексов"));
    await screen.findByRole("option", { name: sampleInflationSeries[0].name });
  }

  it("по умолчанию пункт «Выберите ряд» есть в списке", async () => {
    setup();
    await openList();
    expect(screen.getByRole("option", { name: "Выберите ряд" })).toBeInTheDocument();
  });

  it("allowNoSeries={false}: пункта нет, ряды на месте", async () => {
    setup({ allowNoSeries: false });
    await openList();
    expect(screen.queryByRole("option", { name: "Выберите ряд" })).not.toBeInTheDocument();
  });

  it("allowNoSeries={false} и ряд не выбран: триггер всё равно говорит «Выберите ряд»", () => {
    setup({ allowNoSeries: false, selectedSeriesId: null });
    expect(screen.getByLabelText("Ряд индексов")).toHaveTextContent("Выберите ряд");
  });
});
