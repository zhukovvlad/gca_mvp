import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { sampleStageSummary, stageSummaryNet } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { StageSummary, StageSummaryChange } from "@/types/domain";

import type { VatView } from "./moneyView";
import { SummaryOutcome } from "./SummaryOutcome";

function renderOutcome(summary: StageSummary = sampleStageSummary, view: VatView = "gross") {
  const onJump = vi.fn();
  renderWithProviders(<SummaryOutcome summary={summary} view={view} onJump={onJump} />);
  return { onJump, bargain: screen.getByTestId("bargain") };
}

function withChange(change: StageSummaryChange): StageSummary {
  return { ...sampleStageSummary, kpi: { ...sampleStageSummary.kpi, first_to_last: change } };
}

describe("Вывод свода", () => {
  it("процент крупно, разница под ним, крайние этапы и ставка названы", () => {
    const summary = withChange({
      kind: "percent",
      pct: "-50.0",
      amount: { net: "-75.00", shown: "-90.00" },
      direction: "down",
      reason: null,
    });
    const { bargain } = renderOutcome(summary);
    expect(within(bargain).getByRole("heading")).toHaveTextContent("За торг, с этапа 1 по 4");
    expect(within(bargain).getByText("−50,0 %")).toHaveClass("text-delta-down", "text-[34px]");
    expect(bargain).toHaveTextContent("−90 ₽");
    expect(bargain).toHaveTextContent("с НДС 20 %");
  });

  it("без положительной базы крупно стоит разница, с причиной", () => {
    const { bargain } = renderOutcome(
      withChange({
        kind: "abs_only",
        pct: null,
        amount: { net: "90.00", shown: "90.00" },
        direction: "up",
        reason: null,
      }),
    );
    expect(bargain).toHaveTextContent("+90 ₽");
    expect(bargain).toHaveTextContent("процента нет: сумма этапа 1 нулевая или отрицательная");
  });

  it("неизвестная ставка конца — «не посчитать» и почему", () => {
    const { bargain } = renderOutcome(
      withChange({ kind: "none", pct: null, amount: null, direction: null, reason: "unknown_vat_base" }),
    );
    expect(bargain).toHaveTextContent("не посчитать");
    expect(bargain).toHaveTextContent("база НДС этапа неизвестна");
  });

  it("при менявшейся ставке подпись перечисляет ставки по возрастанию без повторов", () => {
    const { bargain } = renderOutcome(stageSummaryNet(), "net");
    expect(bargain).toHaveTextContent("без НДС: ставка менялась, 0 и 20 %");
  });

  it("вид «без НДС» при одной ставке подписан без неё", () => {
    const { bargain } = renderOutcome(sampleStageSummary, "net");
    expect(within(bargain).getByText("без НДС")).toBeInTheDocument();
  });

  it("статьи, сдвинувшие сумму, ведут к своей строке; пустой стороны нет", async () => {
    const user = userEvent.setup();
    const { onJump } = renderOutcome();
    const down = screen.getByTestId("movers-down");
    expect(within(down).getAllByRole("listitem").map((li) => li.textContent?.replace(/\s/g, " "))).toEqual([
      "Котлован−60 ₽",
      "Фасадные работы−30 ₽",
    ]);
    expect(screen.queryByTestId("movers-up")).toBeNull();
    await user.click(within(down).getByRole("button", { name: "Фасадные работы" }));
    expect(onJump).toHaveBeenCalledWith(6);
  });
});
