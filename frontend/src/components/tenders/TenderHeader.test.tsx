import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { sampleAwardHistoryWithNotConcluded, sampleTenderAward, sampleTenderAwardWithContract } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { renderWithProviders } from "@/test/utils";

import { richCard } from "./cardTestData";
import { TenderHeader, type TenderHeaderProps } from "./TenderHeader";
import { LOCK } from "./tenderCopy";

function renderHeader(props: Partial<TenderHeaderProps> = {}) {
  const all: TenderHeaderProps = {
    card: richCard(),
    isAdmin: true,
    onNewRound: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    ...props,
  };
  renderWithProviders(<TenderHeader {...all} />);
  return all;
}

async function tenderMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Ещё действия с тендером" }));
  await screen.findAllByRole("menuitem");
  return user;
}

const item = (name: string) => screen.getByRole("menuitem", { name });

describe("Шапка тендера", () => {
  it("admin: новый этап, этап против нашей цены, изменить и удалить тендер", async () => {
    const props = renderHeader();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Новый этап" }));
    expect(props.onNewRound).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Этап 2 против нашей цены" })).toHaveAttribute(
      "href",
      "/tenders/300/rounds/3002/our-price"
    );
    await tenderMenu();
    await user.click(item("Изменить предмет, вид работ, примечания…"));
    expect(props.onEdit).toHaveBeenCalledTimes(1);
    await tenderMenu();
    await user.click(item("Удалить тендер…"));
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it("«Изменения КП» скачивает книгу этого тендера", async () => {
    renderHeader();
    await userEvent.setup().click(screen.getByRole("button", { name: "Изменения КП, Excel" }));
    await waitFor(() => expect(handlerState.lastChangesExportTenderId).toBe(300));
  });

  it("один этап — выгрузка недоступна, но стоит в порядке Tab и читает причину", () => {
    const card = richCard();
    card.rounds = card.rounds.slice(0, 1);
    renderHeader({ card });
    const button = screen.getByRole("button", { name: "Изменения КП, Excel" });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription("Нужно хотя бы два этапа с КП");
  });

  it("действующая отметка без договора: нового этапа нет, удаление тендера разрешено", async () => {
    const props = renderHeader({ card: { ...richCard(), award: sampleTenderAward } });
    const button = screen.getByRole("button", { name: "Новый этап" });
    expect(button).toHaveAccessibleDescription(LOCK.newRound);
    await userEvent.setup().click(button);
    expect(props.onNewRound).not.toHaveBeenCalled();
    await tenderMenu();
    expect(item("Новый этап")).toHaveAccessibleDescription(LOCK.newRound);
    expect(item("Удалить тендер…")).not.toHaveAttribute("aria-disabled", "true");
  });

  it("отметка с договором: тендер не удалить, причина видна", async () => {
    renderHeader({ card: { ...richCard(), award: sampleTenderAwardWithContract } });
    await tenderMenu();
    expect(item("Удалить тендер…")).toHaveAttribute("aria-disabled", "true");
    expect(item("Удалить тендер…")).toHaveAccessibleDescription(LOCK.tenderSigned);
  });

  it("только закрытая отметка: новый этап и удаление тендера разрешены", async () => {
    renderHeader({ card: { ...richCard(), award_history: sampleAwardHistoryWithNotConcluded.slice(0, 2) } });
    expect(screen.getByRole("button", { name: "Новый этап" })).not.toHaveAttribute("aria-disabled");
    await tenderMenu();
    expect(item("Удалить тендер…")).not.toHaveAttribute("aria-disabled", "true");
  });

  it("member: ни нового этапа, ни меню тендера; выгрузка и переход на месте", () => {
    renderHeader({ isAdmin: false });
    expect(screen.queryByRole("button", { name: "Новый этап" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ещё действия с тендером" })).toBeNull();
    expect(screen.getByRole("button", { name: "Изменения КП, Excel" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Этап 2 против нашей цены" })).toBeInTheDocument();
  });
});
