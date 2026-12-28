import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { cardUnit } from "@/lib/moneyUnit";

import { AwardDialog, type AwardDialogProps } from "./AwardDialog";
import { plain, richCard } from "./cardTestData";

function renderDialog(packageId: number, props: Partial<AwardDialogProps> = {}) {
  const card = richCard();
  const all: AwardDialogProps = {
    card,
    participant: card.participants.find((p) => p.package_id === packageId) ?? null,
    roundId: 3002,
    view: "gross",
    unit: cardUnit(["21330000000.00"]),
    pending: false,
    onConfirm: vi.fn(),
    onOpenChange: vi.fn(),
    ...props,
  };
  render(<AwardDialog {...all} />);
  return all;
}

const dialog = () => screen.getByRole("alertdialog", { name: "Отметить победителем?" });

describe("Окно подтверждения отметки", () => {
  it("самая низкая цена названа; последствия перечислены", () => {
    renderDialog(502);
    expect(dialog()).toHaveTextContent("Это самая низкая цена этапа.");
    expect(within(dialog()).getAllByRole("listitem").map(plain)).toEqual([
      "новый этап добавить будет нельзя;",
      "файл этапа 2 закрепится;",
      "отметку можно снять, пока нет договора.",
    ]);
  });

  it("не первая цена — номер места и разрыв с самой низкой; сумма в виде «без НДС»", () => {
    renderDialog(501, { view: "net" });
    expect(plain(dialog())).toContain("Это 3-я цена из 3, +5,0 % к самой низкой.");
    expect(plain(dialog())).toContain("17 200 000 000");
  });

  it("ставка неизвестна: в «без НДС» суммы нет, причина вместо места", () => {
    renderDialog(503, { view: "net" });
    expect(dialog()).toHaveTextContent("сумма без НДС неизвестна");
    expect(dialog()).toHaveTextContent("Место по цене не определить: ставка НДС этого КП неизвестна.");
  });

  it("подтверждение отдаёт offer_id КП этапа; «Отмена» только закрывает", async () => {
    const user = userEvent.setup();
    const props = renderDialog(501);
    await user.click(within(dialog()).getByRole("button", { name: "Отметить победителем" }));
    expect(props.onConfirm).toHaveBeenCalledWith(7011);
    await user.click(within(dialog()).getByRole("button", { name: "Отмена" }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("без участника окна нет", () => {
    renderDialog(501, { participant: null });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
