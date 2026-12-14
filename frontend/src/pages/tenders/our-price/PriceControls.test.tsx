import type { ComponentProps } from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/utils";

import { PriceControls, type PriceControlsProps } from "./PriceControls";

// jsdom не раскладывает элементы, поэтому отступ от края экрана виден только как свойство: обёртка
// выносит `collisionPadding`, переданный в `PopoverContent`, в атрибут попапа.
vi.mock("@/components/ui/popover", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/popover")>();
  return {
    ...actual,
    PopoverContent: (props: ComponentProps<typeof actual.PopoverContent>) => (
      <actual.PopoverContent {...props} data-collision-padding={String(props.collisionPadding)} />
    ),
  };
});

const props: PriceControlsProps = {
  position: { vatMode: "net", singleRate: null, seriesId: null, adjust: false },
  rateOptions: ["20"],
  unavailable: {},
  targetMonth: "2026-03",
  series: [],
  seriesListFailed: false,
  caption: { vat: "Цены без НДС", inflation: "номинал" },
  onVatMode: () => {},
  onSingleRate: () => {},
  onSeries: () => {},
  onAdjust: () => {},
};

describe("PriceControls", () => {
  it("variant=menus: меню НДС и приведения не подходят к краю экрана ближе 12 px; без варианта — прежняя строка без меню", async () => {
    const view = renderWithProviders(<PriceControls {...props} variant="menus" />);
    for (const which of ["vat", "inflation"] as const) {
      await userEvent.click(screen.getByTestId(`pill-${which}`));
      expect(await screen.findByTestId(`menu-${which}`)).toHaveAttribute("data-collision-padding", "12");
      await userEvent.keyboard("{Escape}");
    }
    view.unmount();
    renderWithProviders(<PriceControls {...props} />);
    expect(screen.queryByTestId("pill-vat")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Режим НДС" })).toBeInTheDocument();
  });
});
