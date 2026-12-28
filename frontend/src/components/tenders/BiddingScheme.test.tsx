import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cardUnit } from "@/lib/moneyUnit";
import { sampleTenderAward, sampleTenderOurClass } from "@/test/fixtures";
import { mockSchemeLayout } from "@/test/schemeLayout";
import { renderWithProviders } from "@/test/utils";
import type { TenderCard } from "@/types/domain";

import { BiddingScheme } from "./BiddingScheme";
import { BiddingTable } from "./BiddingTable";
import { defaultVatView, type VatView } from "./biddingModel";
import { richCard } from "./cardTestData";

let restoreLayout: () => void;
beforeEach(() => {
  restoreLayout = mockSchemeLayout();
});
afterEach(() => restoreLayout());

const our = {
  ...sampleTenderOurClass,
  reason: null,
  rounds: [
    { round_id: 3001, whole: { net: "16000000000", shown: "19200000000" } },
    { round_id: 3002, whole: { net: "16500000000", shown: "19800000000" } },
  ],
};

function Harness({ card, initialView }: { card: TenderCard; initialView: VatView }) {
  const [view, setView] = useState<VatView>(initialView);
  const unit = cardUnit(card.cells.flatMap((c) => [c.kp_total?.shown ?? null, c.total_including_vat]));
  return (
    <BiddingTable
      card={card}
      view={view}
      onViewChange={setView}
      unit={unit}
      our={our}
      ourFailed={false}
      onRetryOur={() => {}}
      selectedRoundId={3002}
      onSelectRound={() => {}}
      onOpenFile={() => {}}
      onOpenUnallocated={() => {}}
      selectedOfferIds={new Set()}
      onToggleOffer={() => {}}
      onSelectParticipant={() => {}}
      onClearSelection={() => {}}
      onToggleScheme={() => {}}
      schemeRow={(columns, hover) => (
        <BiddingScheme card={card} our={our} view={view} unit={unit} columns={columns} hover={hover} />
      )}
    />
  );
}

const show = (card = richCard(), view = defaultVatView(card)) =>
  renderWithProviders(<Harness card={card} initialView={view} />);

const scheme = () => screen.getByRole("img");
const lineOf = (packageId: number) =>
  within(scheme())
    .getAllByTestId("scheme-line")
    .find((g) => g.getAttribute("data-package") === String(packageId))!;
const hotLines = () =>
  within(scheme())
    .getAllByTestId("scheme-line")
    .filter((g) => g.getAttribute("data-hot") === "true")
    .map((g) => Number(g.getAttribute("data-package")));
const shapes = () =>
  Object.fromEntries(
    within(scheme())
      .getAllByTestId("scheme-line")
      .map((g) => [g.getAttribute("data-package"), g.querySelector("polyline")!.getAttribute("points")]),
  );
const row = (packageId: number) => document.querySelector(`tr[data-participant="${packageId}"]`) as HTMLElement;

describe("схема торга", () => {
  it("станции стоят над серединами заголовков этапов, у схемы одно описание и ничего в обходе Tab", () => {
    show();
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(scheme()).toHaveAccessibleName("Схема: цены участников по этапам. Те же числа в таблице ниже");
    expect(lineOf(501).querySelector("polyline")!.getAttribute("points")).toMatch(/^100\.0,\S+ 300\.0,/);
    expect(scheme().querySelectorAll("a, button, [tabindex]")).toHaveLength(0);
  });

  it("переключатель НДС не меняет форму линий, а сумм на линии при разных ставках нет", async () => {
    const user = userEvent.setup();
    show(richCard(), "gross");
    const before = shapes();
    const sums = () => within(scheme()).queryAllByTestId("scheme-sum").map((n) => n.textContent);
    expect(sums()).toEqual(["20,40", "19,62"]);
    await user.click(screen.getByRole("button", { name: "Без НДС" }));
    expect(shapes()).toEqual(before);
    expect(sums()).toEqual(["17,00", "16,35"]);
  });

  it("разные ставки в виде «С НДС»: сумм на линии нет, схема подписана «без НДС»", () => {
    const card = richCard();
    card.cells = card.cells.map((c) => (c.package_id === 501 && c.kp_total ? { ...c, vat_rate: "22" } : c));
    show(card, "gross");
    expect(within(scheme()).queryAllByTestId("scheme-sum")).toHaveLength(0);
    expect(screen.getByTestId("scheme-row")).toHaveTextContent("Схема без НДС: ставки у КП разные.");
  });

  it("КП без ставки линии не имеет; выбывший подписан номером у конца линии, остальные — именем", () => {
    show();
    const names = within(scheme()).getAllByTestId("scheme-name").map((n) => n.textContent);
    expect(names).toContain("Наш договор класса");
    expect(names.join()).toContain("ООО Альфа");
    expect(names.join()).not.toContain("ООО Дельта");
    expect(within(scheme()).queryByText("ООО Гамма")).toBeNull();
    const tags = within(scheme()).getAllByTestId("scheme-tag");
    expect(tags).toHaveLength(1);
    expect(tags[0]).toHaveTextContent("4");
    expect(within(scheme()).getByTestId("scheme-class-line")).toBeInTheDocument();
  });

  it("без наведения выделен самый дешёвый, а при отметке — победитель", () => {
    const { unmount } = show();
    expect(hotLines()).toEqual([502]);
    unmount();
    show({ ...richCard(), award: { ...sampleTenderAward, package_id: 501, round_id: 3002 } });
    expect(hotLines()).toEqual([501]);
  });

  it("наведение на строку, линию и имя выделяет одного участника", async () => {
    const user = userEvent.setup();
    show();

    await user.hover(row(501));
    expect(hotLines()).toEqual([501]);
    await user.unhover(row(501));
    expect(hotLines()).toEqual([502]);

    await user.hover(lineOf(504));
    expect(hotLines()).toEqual([504]);
    expect(row(504)).toHaveAttribute("data-lit", "true");
    expect(row(501)).not.toHaveAttribute("data-lit");

    const name = within(scheme())
      .getAllByTestId("scheme-name")
      .find((n) => n.textContent?.includes("ООО Эпсилон"))!;
    await user.hover(name);
    expect(hotLines()).toEqual([505]);
    expect(row(505)).toHaveAttribute("data-lit", "true");
  });

  it("пока ширины нет — место под схему занято, рисунка и NaN нет", () => {
    restoreLayout();
    show();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByTestId("scheme-box")).toHaveStyle({ height: "210px" });
  });
});
