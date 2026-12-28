import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { sampleStageSummary } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { StageSummary, TenderCard } from "@/types/domain";

import { summaryCard, summaryCell } from "./summaryCard.testdata";
import { ParticipantSelect, StageLine } from "./SummaryPicker";

const UNIT = { suffix: "₽", digits: 2 } as const;

function renderLine({
  card = summaryCard(),
  packageId = 501,
  selected = [7001, 7002, 7004],
  summary = sampleStageSummary as StageSummary | undefined,
} = {}) {
  const onChange = vi.fn();
  renderWithProviders(
    <StageLine
      card={card}
      packageId={packageId}
      selected={selected}
      summary={summary}
      view="gross"
      unit={UNIT}
      onChange={onChange}
    />,
  );
  return { onChange };
}

const stage = (no: number) => screen.getByTestId(`stage-${no}`);
const box = (no: number) => screen.getByRole("checkbox", { name: `Этап ${no}` });

describe("Линия этапов свода", () => {
  it("отмеченные — из свода, неотмеченный остаётся на линии с суммой карточки и «не в своде»", () => {
    renderLine();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(box(3)).not.toBeChecked();
    expect(stage(3)).toHaveTextContent("150,00 ₽");
    expect(stage(3)).toHaveTextContent("не в своде");
    expect(stage(1)).toHaveTextContent("180,00 ₽");
    expect(stage(1)).toHaveTextContent("отсюда считаем");
    expect(stage(2)).toHaveTextContent("−33,3 % к этапу 1");
    expect(stage(4)).toHaveTextContent("−25,0 % к этапу 2");
  });

  it("снятие и постановка флажка отдают КП в порядке этапов", async () => {
    const user = userEvent.setup();
    const { onChange } = renderLine();
    await user.click(box(2));
    expect(onChange).toHaveBeenLastCalledWith([7001, 7004]);
    await user.click(box(3));
    expect(onChange).toHaveBeenLastCalledWith([7001, 7002, 7003, 7004]);
  });

  it("из двух отмеченных этапов последний второй не снимается, и причина названа", async () => {
    const user = userEvent.setup();
    const { onChange } = renderLine({ selected: [7001, 7002], summary: undefined });
    await user.click(box(2));
    expect(onChange).not.toHaveBeenCalled();
    expect(await screen.findByText("Для свода нужны хотя бы два этапа")).toBeInTheDocument();
  });

  it("пока отмечен один этап, его можно снять", async () => {
    const user = userEvent.setup();
    const { onChange } = renderLine({ selected: [7001], summary: undefined });
    await user.click(box(1));
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("этап без КП, без сметы и без базы НДС называются словами; первые два не отметить", () => {
    const card: TenderCard = summaryCard();
    card.cells = [
      summaryCell(3001, 501, null),
      summaryCell(3002, 501, 7002, { estimate_id: null }),
      summaryCell(3003, 501, 7003, { kp_total: null, vat_rate: null }),
      summaryCell(3004, 501, 7004),
    ];
    renderLine({ card, selected: [], summary: undefined });
    expect(stage(1)).toHaveTextContent("КП нет");
    expect(stage(2)).toHaveTextContent("нет сметы");
    expect(stage(3)).toHaveTextContent("нет базы НДС");
    for (const no of [1, 2]) expect(box(no)).toHaveAttribute("aria-disabled", "true");
    expect(box(3)).not.toHaveAttribute("aria-disabled", "true");
  });

  it("без процента — рубли с «без %», при неизвестной ставке — «сравнить не с чем»", () => {
    const summary: StageSummary = structuredClone(sampleStageSummary);
    summary.total.cells[1].change = {
      kind: "abs_only",
      pct: null,
      amount: { net: "-60.00", shown: "-60.00" },
      direction: "down",
      reason: null,
    };
    summary.total.cells[2] = {
      ...summary.total.cells[2],
      amount: null,
      amount_unavailable_reason: "unknown_vat_base",
      change: { kind: "none", pct: null, amount: null, direction: null, reason: "unknown_vat_base" },
    };
    renderLine({ summary });
    expect(stage(2)).toHaveTextContent("−60 ₽, без %");
    expect(stage(4)).toHaveTextContent("нет базы НДС");
    expect(stage(4)).toHaveTextContent("сравнить не с чем");
  });
});

describe("Выбор участника свода", () => {
  it("победитель назван, участник с одним КП выключен с причиной", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const card: TenderCard = { ...summaryCard(), award: { package_id: 501 } as TenderCard["award"] };
    renderWithProviders(<ParticipantSelect card={card} packageId={501} onSelect={onSelect} />);
    const trigger = screen.getByRole("combobox", { name: "Участник" });
    expect(trigger).toHaveTextContent("ООО Альфа (победитель)");
    await user.click(trigger);
    const list = await screen.findByRole("listbox");
    const single = within(list).getByRole("option", { name: "ООО Бета: свод не из чего собрать, КП меньше двух" });
    expect(single).toHaveAttribute("aria-disabled", "true");
    await user.click(within(list).getByRole("option", { name: "ООО Гамма" }));
    expect(onSelect).toHaveBeenCalledWith(503);
  });
});

describe("Кружок участника свода", () => {
  it("место по цене на последнем этапе с КП, порядок участника в него не идёт", () => {
    const card = summaryCard();
    card.verdict = null;
    renderWithProviders(<ParticipantSelect card={card} packageId={503} onSelect={vi.fn()} />);
    expect(screen.getByTestId("participant-badge")).toHaveTextContent("Нет КП на этапе 4");
  });
});
