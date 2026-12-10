import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { VatModeControls } from "./VatModeControls";

function setup(unavailable?: Parameters<typeof VatModeControls>[0]["unavailable"]) {
  const onVatMode = vi.fn();
  render(
    <VatModeControls
      vatMode="own"
      singleRate={null}
      rateOptions={["20", "22"]}
      unavailable={unavailable}
      onVatMode={onVatMode}
      onSingleRate={vi.fn()}
    />
  );
  return onVatMode;
}

describe("VatModeControls — недоступные режимы", () => {
  it("unavailable={{single}}: «Единая» disabled с подсказкой, остальное нажимается", async () => {
    const onVatMode = setup({ single: "x" });
    const single = screen.getByRole("button", { name: "Единая" });
    expect(single).toBeDisabled();
    expect(single).toHaveAttribute("title", "x");
    await userEvent.click(screen.getByRole("button", { name: "Без НДС" }));
    expect(onVatMode).toHaveBeenCalledWith("net");
    await userEvent.click(screen.getByRole("button", { name: "Своя ставка" }));
    expect(onVatMode).toHaveBeenCalledWith("own");
    await userEvent.click(single);
    expect(onVatMode).toHaveBeenCalledTimes(2);
  });

  it("без unavailable все режимы доступны и без title", () => {
    setup();
    for (const button of screen.getAllByRole("button")) {
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute("title");
    }
  });

  it("каждый сегмент несёт data-label, равный тексту кнопки", () => {
    setup();
    const pressed = document.querySelectorAll("[aria-pressed]");
    expect(pressed.length).toBe(3);
    for (const node of pressed) expect(node.getAttribute("data-label")).toBe(node.textContent);
  });
});
