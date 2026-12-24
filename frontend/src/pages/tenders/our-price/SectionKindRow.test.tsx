import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { Table, TableBody } from "@/components/ui/table";
import {
  sectionArticleFixture,
  sectionHistoryFixture,
  sectionKindFixture,
  sectionRestFixture,
  sectionTotalsFixture,
} from "@/test/fixtures";
import type { MoneyPair, SectionReason, SectionRowView } from "@/types/domain";

import { SectionKindRow } from "./SectionKindRow";

const pair = (net: string, shown: string = net): MoneyPair => ({ net, shown });
/** Пробелы разрядов — неразрывные: тест читает их обычными. */
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

function renderRow(row: SectionRowView, props: { workerOn?: boolean; open?: boolean; vat?: "net" | "shown" } = {}) {
  const onToggle = vi.fn();
  const table = (children: ReactNode) => (
    <Table>
      <TableBody>{children}</TableBody>
    </Table>
  );
  render(
    table(
      <SectionKindRow
        row={row}
        vat={props.vat ?? "net"}
        scale="20000000"
        workerOn={props.workerOn ?? true}
        open={props.open ?? false}
        onToggle={onToggle}
      >
        <div>раскрытие</div>
      </SectionKindRow>
    )
  );
  return { onToggle, row: screen.getByTestId(`section-row-${row.key}`) };
}

describe("строка раздела: объём и цена", () => {
  it("сверенная площадь: объём, источник, цена за единицу и вилка с медианой", () => {
    const { row } = renderRow(sectionKindFixture());
    expect(text(row)).toContain("4 850 м² — 2 910 м³ ÷ 600 мм, сверено");
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toBe("31 200₽/м² стены");
    expect(text(screen.getByTestId("art-fork-kind:1"))).toBe("28 000 – 30 000медиана 29 000по 2 договорам");
    expect(text(screen.getByTestId("art-pct-kind:1"))).toBe("+7,6 %");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "1");
    expect(text(screen.getByTestId("art-above-kind:1"))).toBe("+15 520 000,00 ₽");
    expect(text(screen.getByTestId("art-below-kind:1"))).toBe("—");
    expect(row).not.toHaveTextContent("в итогах — строки");
  });

  it("режим «с НДС» читает shown у всех денег строки", () => {
    renderRow(sectionKindFixture(), { vat: "shown" });
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toContain("38 064");
    expect(text(screen.getByTestId("art-fork-kind:1"))).toContain("34 160 – 36 600");
    expect(text(screen.getByTestId("art-above-kind:1"))).toBe("+18 934 400,00 ₽");
  });

  it.each([
    ["confirmed_by_admin", "4 850 м² — подтверждён администратором"],
    ["confirmed", "4 850 м² — по описанию, сверено"],
  ] as const)("состояние объёма %s без толщины", (state, expected) => {
    const { row } = renderRow(sectionKindFixture({ volume_state: state, basis: [] }));
    expect(text(row)).toContain(expected);
  });

  it("объём определить нельзя / считается", () => {
    const none = renderRow(sectionKindFixture({ key: "kind:2", volume_state: "none", volume: null }));
    expect(none.row).toHaveTextContent("объём определить нельзя");
    const pending = renderRow(sectionKindFixture({ key: "kind:3", volume_state: "pending", volume: null }));
    expect(pending.row).toHaveTextContent("объём считается");
  });

  it("«проверьте объём»: модель и сверка", () => {
    const { row } = renderRow(
      sectionKindFixture({
        volume_state: "check",
        volume: "620",
        unit_label: "м³ бетона",
        model_volume: "620",
        check_volume: "1240",
        volume_reasons: ["mismatch"],
        compared: false,
        reason: "volume_check",
        median_pct: null,
      })
    );
    expect(text(row)).toContain("⚠ проверьте объём: модель 620 м³, сверка 1 240 м³");
    expect(text(row)).toContain("объём пока не подтверждён, в итогах — строки");
    expect(text(screen.getByTestId("art-pct-kind:1"))).toBe("—");
  });

  it.each([
    ["no_check", "сверить не с чем"],
    ["not_assembled", "объём не собран"],
    ["unclear_section", "часть работы — в разделе, вид которого не ясен"],
    ["model_failed", "модель не ответила"],
  ] as const)("причина «проверьте объём» %s названа", (reason, label) => {
    const { row } = renderRow(
      sectionKindFixture({ volume_state: "check", volume: null, model_volume: null, check_volume: null, volume_reasons: [reason] })
    );
    expect(text(row)).toContain(`⚠ проверьте объём: ${label}`);
  });

  it("«проверьте состав цены» называет строки; чужое место и «внутри раздела» — свои подписи", () => {
    const unpriced = [
      { position_item_id: 1, title: "Крепление", reason: "no_rate" as const, excluded: false, comment: null },
      { position_item_id: 2, title: "Откачка", reason: "no_total" as const, excluded: false, comment: null },
    ];
    const check = renderRow(sectionKindFixture({ price_state: "check", unpriced }));
    expect(check.row).toHaveTextContent("⚠ проверьте состав цены: нет цены у „Крепление“; нет суммы у „Откачка“");
    const elsewhere = renderRow(
      sectionKindFixture({ key: "kind:2", price_state: "check", price_place: "elsewhere", unpriced })
    );
    expect(elsewhere.row).toHaveTextContent("цена не в разделе — подтвердил администратор");
    const inside = renderRow(sectionKindFixture({ key: "kind:3", price_state: "inside", price_place: "inside" }));
    expect(inside.row).toHaveTextContent("цена внутри раздела — подтвердил администратор");
  });

  it.each([
    ["unknown_vat_base", "база НДС неизвестна"],
    ["volume_pending", "объём считается"],
    ["volume_failed", "модель не ответила"],
    ["volume_none", "объём определить нельзя"],
    ["volume_check", "объём пока не подтверждён"],
    ["price_none", "раздел участником не оценён"],
    ["price_check", "состав цены не проверен"],
    ["no_history", "в истории нет такого раздела"],
  ] satisfies Array<[SectionReason, string]>)("не сравнён (%s): причина и «в итогах — строки»", (reason, label) => {
    const { row } = renderRow(sectionKindFixture({ compared: false, reason, median_pct: null }));
    expect(row).toHaveTextContent(`${label}, в итогах — строки`);
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("—");
  });

  it("без цены за единицу — прочерк и сумма раздела", () => {
    renderRow(sectionKindFixture({ unit_price: null, volume: null, compared: false, reason: "volume_none" }));
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toBe("—151,32 млн ₽");
  });
});

describe("строка раздела: история", () => {
  it("один договор — «по 1 договору», отклонение без цвета и подписано", () => {
    renderRow(sectionKindFixture({ history: sectionHistoryFixture({}, 1) }));
    expect(text(screen.getByTestId("art-fork-kind:1"))).toBe("29 000по 1 договору");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "0");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("к одному договору");
    expect(screen.getByTestId("art-pct-kind:1").className).not.toContain("text-delta");
  });

  it("два договора одного объекта — договоров два, цвета нет", () => {
    renderRow(sectionKindFixture({ history: sectionHistoryFixture({ objects: 1 }, 2) }));
    expect(screen.getByTestId("art-fork-kind:1")).toHaveTextContent("по 2 договорам");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "0");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("к одному объекту");
  });

  it("договоры другого класса подписаны; отрицательное отклонение — своим цветом", () => {
    renderRow(sectionKindFixture({ history: sectionHistoryFixture({ scope: "other_class" }), median_pct: "-3.3" }));
    expect(screen.getByTestId("art-fork-kind:1")).toHaveTextContent("другой класс");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("−3,3 %");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "-1");
  });

  it("договоры охвата — во всплывающей подсказке", async () => {
    renderRow(sectionKindFixture());
    await userEvent.hover(screen.getByTestId("section-history-kind:1"));
    expect(await screen.findByText(/Договор 2 · Объект 2 · 2025/)).toBeInTheDocument();
  });

  it("истории нет — прочерк", () => {
    renderRow(sectionKindFixture({ history: null, compared: false, reason: "no_history", median_pct: null }));
    expect(text(screen.getByTestId("art-fork-kind:1"))).toBe("—");
  });
});

describe("строка раздела: разница, остаток и статья без вида", () => {
  it("разница только разделом: «ниже» показана при нуле строк; нулей не пишем", () => {
    renderRow(sectionKindFixture({ lines_totals: sectionTotalsFixture({ below: pair("-100000.00"), below_lines: 0 }) }));
    expect(text(screen.getByTestId("art-below-kind:1"))).toBe("−100 000,00 ₽");
    expect(text(screen.getByTestId("art-above-kind:1"))).toBe("—");
  });

  it("остаток статьи: сумма под прочерком и «по строкам»", () => {
    const { row } = renderRow(sectionRestFixture());
    expect(row).toHaveTextContent("по строкам");
    expect(text(screen.getByTestId("art-persqm-rest:21"))).toBe("—3,00 млн ₽");
    expect(text(screen.getByTestId("art-above-rest:21"))).toBe("+20 000,00 ₽");
  });

  it.each([
    ["pending", true, "объём считается"],
    ["pending", false, "объём не посчитан: запросы выключены"],
    ["privacy_hold", true, "запрос задержан: в тексте имя из словаря приватности"],
    ["privacy_hold", false, "запрос задержан: в тексте имя из словаря приватности"],
    ["failed", true, "модель не ответила"],
    ["failed", false, "модель не ответила"],
  ] as const)("запрос статьи %s при потоке %s", (status, workerOn, label) => {
    const { row } = renderRow(sectionArticleFixture({ request_status: status }), { workerOn });
    expect(row).toHaveTextContent(label);
  });

  it("статья без запроса — «по строкам»", () => {
    const { row } = renderRow(sectionArticleFixture());
    expect(row).toHaveTextContent("по строкам");
  });

  it("раскрытие: aria-expanded, щелчок и клавиатура; содержимое только раскрытым", async () => {
    const { onToggle } = renderRow(sectionKindFixture());
    const toggle = screen.getByTestId("section-toggle-kind:1");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("раскрытие")).not.toBeInTheDocument();
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("раскрытая строка", () => {
    renderRow(sectionKindFixture(), { open: true });
    expect(screen.getByTestId("section-toggle-kind:1")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("раскрытие")).toBeInTheDocument();
  });
});
