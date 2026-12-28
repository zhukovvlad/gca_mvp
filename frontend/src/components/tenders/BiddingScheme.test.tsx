import { act, screen, within } from "@testing-library/react";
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
import { plain, richCard } from "./cardTestData";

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
const names = () => within(scheme()).getAllByTestId("scheme-name");
const nameOf = (title: string) => names().find((n) => n.textContent?.includes(title))!;
const places = (title: string) =>
  within(nameOf(title))
    .queryAllByTestId("scheme-place")
    .map((n) => n.textContent);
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

  it("разные ставки в виде «С НДС»: сумм на линии нет, шапка говорит «без НДС»", () => {
    const card = richCard();
    card.cells = card.cells.map((c) => (c.package_id === 501 && c.kp_total ? { ...c, vat_rate: "22" } : c));
    show(card, "gross");
    expect(within(scheme()).queryAllByTestId("scheme-sum")).toHaveLength(0);
    expect(screen.getAllByRole("rowgroup")[0]).toHaveTextContent("Схема без НДС: ставки у КП разные.");
  });

  it("КП без ставки линии не имеет; выбывший подписан именем у конца линии, остальные — справа", () => {
    show();
    const labels = names().map((n) => n.textContent);
    expect(labels).toContain("Наш договор класса");
    expect(labels.join()).toContain("ООО Альфа");
    expect(labels.join()).not.toContain("Дельта");
    expect(within(scheme()).queryByText(/Гамма/)).toBeNull();
    const gone = within(scheme()).getAllByTestId("scheme-gone");
    expect(gone).toHaveLength(1);
    expect(gone[0].querySelector("text")!.textContent).toMatch(/^Дельта$/);
    expect(gone[0].querySelector("title")!.textContent).toBe("ООО Дельта: последнее КП на этапе 1");
    expect(within(scheme()).getByTestId("scheme-class-line")).toBeInTheDocument();
  });

  it("у имени — место на последнем этапе в кружке и места по этапам справа", () => {
    show();
    expect(nameOf("ООО Альфа").querySelector("circle + text")!.textContent).toBe("3");
    expect(places("ООО Альфа")).toEqual(["2 из 3", "3 из 3"]);
    expect(places("ООО Бета")).toEqual(["1 из 3", "1 из 3"]);
    expect(places("ООО Эпсилон")).toEqual(["–", "1 из 3"]);
    const head = screen.getByTestId("places-head");
    expect(head).toHaveTextContent("Место по цене");
    expect(plain(head)).toContain("Этап 1Этап 2");
    expect(head).not.toHaveTextContent("из");
  });

  it("на узкой таблице мест нет, имена остаются", () => {
    restoreLayout();
    restoreLayout = mockSchemeLayout(800);
    show();
    expect(within(scheme()).queryAllByTestId("scheme-place")).toHaveLength(0);
    expect(screen.getByTestId("places-head")).toBeEmptyDOMElement();
    expect(names().map((n) => n.textContent).join()).toContain("Альфа");
  });

  it("этап без файла столбика мест не даёт и место в кружке не меняет", () => {
    const card = richCard();
    card.rounds = [...card.rounds, { ...card.rounds[1], id: 3003, stage_no: 3, current_job_id: null }];
    show(card);
    expect(places("ООО Альфа")).toEqual(["2 из 3", "3 из 3"]);
    expect(nameOf("ООО Альфа").querySelector("circle + text")!.textContent).toBe("3");
    expect(screen.getByTestId("places-head")).not.toHaveTextContent("Этап 3");
  });

  it("щелчок по линии, имени и имени выбывшего закрепляет выделение, второй снимает", async () => {
    const user = userEvent.setup();
    show();
    const gone = () => within(scheme()).getByTestId("scheme-gone");

    for (const [target, id] of [
      [() => lineOf(501), 501],
      [() => nameOf("ООО Эпсилон"), 505],
      [gone, 504],
    ] as const) {
      await user.click(target());
      await user.unhover(target());
      expect(hotLines()).toEqual([id]);
      expect(row(id)).toHaveAttribute("data-pinned", "true");
      await user.click(target());
      await user.unhover(target());
      expect(hotLines()).toEqual([502]);
      expect(row(id)).not.toHaveAttribute("data-pinned");
    }
  });

  it("наведение важнее закрепления, а смена карточки закрепление сбрасывает", async () => {
    const user = userEvent.setup();
    const view = show();
    await user.click(lineOf(501));
    await user.hover(lineOf(505));
    expect(hotLines()).toEqual([505]);
    await user.unhover(lineOf(505));
    expect(hotLines()).toEqual([501]);
    view.rerender(<Harness card={{ ...richCard(), id: 999 }} initialView="gross" />);
    expect(hotLines()).toEqual([502]);
  });

  it("фокус в строке участника выделяет линию, уход фокуса снимает", () => {
    show();
    const link = within(row(501)).getAllByRole("link")[0];
    act(() => link.focus());
    expect(hotLines()).toEqual([501]);
    act(() => within(row(501)).getByRole("button", { name: "Действия: ООО Альфа" }).focus());
    expect(hotLines()).toEqual([501]);
    act(() => (document.activeElement as HTMLElement).blur());
    expect(hotLines()).toEqual([502]);
  });

  it("линия ловит указатель полосой 16 px", () => {
    show();
    const hit = within(lineOf(501)).getByTestId("scheme-hit");
    expect(hit).toHaveAttribute("stroke-width", "16");
    expect(hit).toHaveAttribute("pointer-events", "stroke");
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

    const name = nameOf("ООО Эпсилон");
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
