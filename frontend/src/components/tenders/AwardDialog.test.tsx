import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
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
    returnFocus: () => null,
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

  it("в кружке — место на отмечаемом этапе", () => {
    renderDialog(501, { roundId: 3001 });
    expect(within(dialog()).getByTestId("participant-badge")).toHaveTextContent("2-е место по цене из 3 на этапе 1");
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

  it("после закрытия фокус уходит на кнопку меню, хотя открывший пункт уже убран", async () => {
    const card = richCard();
    function Harness() {
      const [participant, setParticipant] = useState<AwardDialogProps["participant"]>(null);
      const menuButton = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={menuButton}>Действия</button>
          {participant === null && <button onClick={() => setParticipant(card.participants[0])}>Пункт меню</button>}
          <AwardDialog
            card={card}
            participant={participant}
            roundId={3002}
            view="gross"
            unit={cardUnit(["21330000000.00"])}
            pending={false}
            onConfirm={vi.fn()}
            onOpenChange={() => setParticipant(null)}
            returnFocus={() => menuButton.current}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Пункт меню" }));
    await waitFor(() => expect(dialog().contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Действия" })).toHaveFocus());
  });

  it("без участника окна нет", () => {
    renderDialog(501, { participant: null });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
