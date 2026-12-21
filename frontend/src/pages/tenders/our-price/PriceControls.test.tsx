import type { ComponentProps } from "react";
import { fireEvent, screen, within } from "@testing-library/react";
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

  describe("поле месяца «В ценах»", () => {
    const adjusted: PriceControlsProps = {
      ...props,
      position: { vatMode: "net", singleRate: null, seriesId: 1, adjust: true },
      series: [
        {
          id: 1,
          name: "Ряд индексов",
          note: null,
          is_active: true,
          year_from: 2024,
          year_to: 2026,
          value_count: 3,
          created_at: "2026-01-12T10:00:00+03:00",
          updated_at: "2026-01-12T10:00:00+03:00",
        },
      ],
    };

    async function monthField(overrides: Partial<PriceControlsProps>) {
      renderWithProviders(<PriceControls {...adjusted} variant="menus" {...overrides} />);
      await userEvent.click(screen.getByTestId("pill-inflation"));
      const menu = await screen.findByTestId("menu-inflation");
      return within(menu).getByLabelText("В ценах");
    }

    it("без monthMode месяц этапа заперт и не правится — как прежде", async () => {
      const onMonth = vi.fn();
      const field = await monthField({ onMonth });
      expect(field).toBeDisabled();
      expect(field).toHaveValue("2026-03");
      expect(field).toHaveAttribute("title", "Цены приводятся к месяцу этапа");
      expect(onMonth).not.toHaveBeenCalled();
    });

    it("monthMode=free: поле правится и отдаёт выбранный месяц; значение — переданный месяц", async () => {
      const onMonth = vi.fn();
      const field = await monthField({ monthMode: "free", targetMonth: "2026-05", onMonth });
      expect(field).toBeEnabled();
      expect(field).toHaveValue("2026-05");
      expect(field).not.toHaveAttribute("title");
      fireEvent.change(field, { target: { value: "2026-08" } });
      expect(onMonth).toHaveBeenCalledWith("2026-08");
    });

    it("monthMode=free без месяца — поле пусто, но правится", async () => {
      const field = await monthField({ monthMode: "free", targetMonth: null });
      expect(field).toHaveValue("");
      expect(field).toBeEnabled();
    });
  });
});
