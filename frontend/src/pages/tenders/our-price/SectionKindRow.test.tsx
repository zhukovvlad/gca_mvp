import { render, screen, within } from "@testing-library/react";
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
import type { MoneyPair, SectionConfirmSubject, SectionKindView, SectionReason, SectionRowView } from "@/types/domain";

import { SectionKindRow } from "./SectionKindRow";

const pair = (net: string, shown: string = net): MoneyPair => ({ net, shown });
/** Пробелы разрядов — неразрывные: тест читает их обычными. */
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

function renderRow(
  row: SectionRowView,
  props: {
    workerOn?: boolean;
    open?: boolean;
    vat?: "net" | "shown";
    onConfirm?: (subject: SectionConfirmSubject) => void;
  } = {}
) {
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
       
        workerOn={props.workerOn ?? true}
        open={props.open ?? false}
        onToggle={onToggle}
        onConfirm={props.onConfirm}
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
    expect(text(screen.getByTestId("art-sum-kind:1"))).toBe("151 млн");
    expect(text(screen.getByTestId("art-fork-kind:1"))).toBe("29 000медиана");
    expect(text(screen.getByTestId("section-contracts-kind:1"))).toBe("по 2 договорам, от 28 000 до 30 000");
    expect(text(screen.getByTestId("art-pct-kind:1"))).toBe("+7,6 %");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "1");
    expect(text(screen.getByTestId("art-above-kind:1"))).toBe("+15,5 млн");
    expect(text(screen.getByTestId("art-below-kind:1"))).toBe("");
    expect(row).not.toHaveTextContent("в итогах — строки");
  });

  it("режим «с НДС» читает shown у всех денег строки", () => {
    renderRow(sectionKindFixture(), { vat: "shown" });
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toContain("38 064");
    expect(text(screen.getByTestId("art-fork-kind:1"))).toContain("35 380");
    expect(text(screen.getByTestId("section-contracts-kind:1"))).toContain("от 34 160 до 36 600");
    expect(text(screen.getByTestId("art-above-kind:1"))).toBe("+18,9 млн");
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
    expect(screen.getByTestId("art-pct-kind:1")).toBeEmptyDOMElement();
  });

  it.each([
    ["no_check", "сверить не с чем"],
    ["not_assembled", "объём не собран"],
    ["unclear_section", "часть работы — в разделе, вид которого не ясен"],
    ["no_volume", "у части главных работ нет объёма"],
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
    expect(screen.getByTestId("art-pct-kind:1")).toBeEmptyDOMElement();
  });

  it("без цены за единицу — «нет», сумма раздела в своей колонке", () => {
    renderRow(sectionKindFixture({ unit_price: null, volume: null, compared: false, reason: "volume_none" }));
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toBe("нет");
    expect(text(screen.getByTestId("art-sum-kind:1"))).toBe("151 млн");
  });
});

describe("строка раздела: история", () => {
  it("один договор — «по 1 договору», отклонение без цвета и подписано", () => {
    renderRow(sectionKindFixture({ history: sectionHistoryFixture({}, 1) }));
    expect(text(screen.getByTestId("art-fork-kind:1"))).toBe("29 000");
    expect(screen.getByTestId("section-contracts-kind:1")).toHaveTextContent("по 1 договору");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "0");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("к одному договору");
    expect(screen.getByTestId("art-pct-kind:1").className).not.toContain("text-delta");
  });

  it("два договора одного объекта — договоров два, цвета нет", () => {
    renderRow(sectionKindFixture({ history: sectionHistoryFixture({ objects: 1 }, 2) }));
    expect(screen.getByTestId("section-contracts-kind:1")).toHaveTextContent("по 2 договорам");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "0");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("к одному объекту");
  });

  it("договоры другого класса подписаны; отрицательное отклонение — своим цветом", () => {
    renderRow(sectionKindFixture({ history: sectionHistoryFixture({ scope: "other_class" }), median_pct: "-3.3" }));
    expect(screen.getByTestId("section-contracts-kind:1")).toHaveTextContent("другой класс");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveTextContent("−3,3 %");
    expect(screen.getByTestId("art-pct-kind:1")).toHaveAttribute("data-sign", "-1");
  });

  it("договоры охвата — во всплывающей подсказке", async () => {
    renderRow(sectionKindFixture());
    await userEvent.hover(screen.getByTestId("section-history-kind:1"));
    expect(await screen.findByText(/Договор 2 · Объект 2 · 2025/)).toBeInTheDocument();
  });

  it("истории нет — «нет», без подписи договоров", () => {
    renderRow(sectionKindFixture({ history: null, compared: false, reason: "no_history", median_pct: null }));
    expect(text(screen.getByTestId("art-fork-kind:1"))).toBe("нет");
    expect(screen.queryByTestId("section-contracts-kind:1")).not.toBeInTheDocument();
  });
});

describe("строка раздела: разница, остаток и статья без вида", () => {
  it("разница только разделом: «ниже» показана при нуле строк; нулей не пишем", () => {
    renderRow(sectionKindFixture({ lines_totals: sectionTotalsFixture({ below: pair("-100000.00"), below_lines: 0 }) }));
    expect(text(screen.getByTestId("art-below-kind:1"))).toBe("−100 тыс");
    expect(text(screen.getByTestId("art-above-kind:1"))).toBe("");
  });

  it("остаток статьи: сумма в своей колонке и «по строкам»", () => {
    const { row } = renderRow(sectionRestFixture());
    expect(row).toHaveTextContent("по строкам");
    expect(text(screen.getByTestId("art-persqm-rest:21"))).toBe("");
    expect(text(screen.getByTestId("art-sum-rest:21"))).toBe("3,00 млн");
    expect(text(screen.getByTestId("art-above-rest:21"))).toBe("+20,0 тыс");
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

describe("деньги колонок разницы", () => {
  const rest = (net: { above?: string; below?: string; none?: string }) =>
    sectionRestFixture({
      lines_totals: sectionTotalsFixture({
        over_lowest: pair(net.above ?? "0.00"),
        below: pair(net.below ?? "0.00"),
        not_comparable: { total: pair(net.none ?? "0.00"), by_state: {} },
      }),
    });
  const cell = (side: string) => screen.getByTestId(`art-${side}-rest:21`);

  it("коротко без валюты, полная сумма — в title", () => {
    renderRow(rest({ above: "30240000.00", below: "-2700000.00", none: "118400000.00" }));
    expect([text(cell("above")), text(cell("below")), text(cell("none"))]).toEqual([
      "+30,2 млн",
      "−2,70 млн",
      "118 млн",
    ]);
    expect(cell("above").title.replace(/\s/g, " ")).toBe("+30 240 000,00 ₽");
    expect(cell("below").title.replace(/\s/g, " ")).toBe("−2 700 000,00 ₽");
    expect(cell("none").title.replace(/\s/g, " ")).toBe("118 400 000,00 ₽");
    expect(cell("above")).toHaveClass("text-delta-up");
    expect(cell("below")).toHaveClass("text-delta-down");
  });

  it("меньше миллиона — рублями, а не «0,00 млн»; миллиард — «млрд»", () => {
    renderRow(rest({ above: "4000.00", below: "-999999.00", none: "1250000000.00" }));
    expect([text(cell("above")), text(cell("below")), text(cell("none"))]).toEqual([
      "+4,00 тыс",
      "−1 000 тыс",
      "1,25 млрд",
    ]);
  });

  it("нулевая разница — пустая ячейка без подсказки", () => {
    renderRow(rest({ none: "0.00" }));
    for (const side of ["above", "below", "none"]) {
      expect(text(cell(side))).toBe("");
      expect(cell(side)).not.toHaveAttribute("title");
    }
  });
});

describe("раздел, который подрядчик не заполнил", () => {
  const empty = (net: string) =>
    sectionKindFixture({
      net_total: pair(net),
      volume: null,
      volume_state: "none",
      model_volume: null,
      check_volume: null,
      basis: [],
      price_state: "none",
      unit_price: null,
      compared: false,
      reason: "volume_none",
      history: null,
      median_pct: null,
    });

  it("сумма ровно ноль: одна подпись и «нет» без «0 ₽»", () => {
    const { row } = renderRow(empty("0.00"));
    expect(row).toHaveTextContent("в этом КП раздел не заполнен");
    expect(row).not.toHaveTextContent("объём определить нельзя");
    expect(row).not.toHaveTextContent("в итогах — строки");
    expect(row).not.toHaveTextContent("⚠");
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toBe("нет");
  });

  it("сумма не ноль — прежние подписи и сумма", () => {
    const { row } = renderRow(empty("500.00"));
    expect(row).not.toHaveTextContent("не заполнен");
    expect(row).toHaveTextContent("объём определить нельзя, в итогах — строки");
    expect(text(screen.getByTestId("art-persqm-kind:1"))).toBe("нет");
    expect(text(screen.getByTestId("art-sum-kind:1"))).toBe("500");
  });
});

describe("«Что с запросом» у статьи", () => {
  const render_ = (row: SectionRowView, onOpenRequest?: (id: number) => void) =>
    render(
      <Table>
        <TableBody>
          <SectionKindRow
            row={row}
            vat="net"
           
            workerOn
            open={false}
            onToggle={() => {}}
            onOpenRequest={onOpenRequest}
          >
            <div />
          </SectionKindRow>
        </TableBody>
      </Table>
    );
  const button = () => screen.queryByRole("button", { name: "Что с запросом" });

  it.each(["privacy_hold", "failed"] as const)("%s: кнопка отдаёт request_id статьи", async (status) => {
    const open = vi.fn();
    render_(sectionArticleFixture({ request_status: status, request_id: 61 }), open);
    await userEvent.click(button()!);
    expect(open).toHaveBeenCalledWith(61);
  });

  it.each([
    ["ждёт", { request_status: "pending", request_id: 61 }],
    ["запроса нет", { request_status: null, request_id: null }],
    ["не создан", { request_status: "failed", request_id: null }],
  ] as const)("%s — кнопки нет", (_, over) => {
    render_(sectionArticleFixture(over), vi.fn());
    expect(button()).not.toBeInTheDocument();
  });

  it("без права (member) — только подпись", () => {
    render_(sectionArticleFixture({ request_status: "failed", request_id: 61 }));
    expect(button()).not.toBeInTheDocument();
    expect(screen.getByText("модель не ответила")).toBeInTheDocument();
  });
});

describe("строка раздела: кнопки проверки", () => {
  const unpriced = [{ position_item_id: 1, title: "Армирование", reason: "no_rate" as const, excluded: false, comment: null }];
  const checkVolume = (overrides: Partial<SectionKindView> = {}) =>
    sectionKindFixture({
      volume_state: "check",
      volume_reasons: ["mismatch"],
      model_volume: "620",
      check_volume: "1240",
      compared: false,
      reason: "volume_check",
      median_pct: null,
      ...overrides,
    });
  const checkPrice = (overrides: Partial<SectionKindView> = {}) =>
    sectionKindFixture({ price_state: "check", unpriced, compared: false, reason: "price_check", ...overrides });
  const VOLUME = "Проверить объём";
  const PRICE = "Указать, где цена";
  const names = (row: HTMLElement) =>
    within(row)
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent)
      .filter((name) => [VOLUME, PRICE, "Изменить объём", "Изменить место цены"].includes(name ?? ""));

  it.each([
    ["объём на проверке", checkVolume(), [VOLUME]],
    ["на проверке при неоценённом составе цены", checkVolume({ price_state: "check", unpriced }), [VOLUME, PRICE]],
    ["модель не ответила", checkVolume({ volume_reasons: ["model_failed"] }), []],
    ["раздел не оценён", checkVolume({ price_state: "none" }), []],
    ["аналогов нет", checkVolume({ history: null }), [VOLUME]],
    ["состав цены на проверке", checkPrice(), [PRICE]],
    ["строк без цены нет", checkPrice({ unpriced: [] }), []],
    ["всё сверено", sectionKindFixture(), []],
    ["объём подтверждён", sectionKindFixture({ volume_state: "confirmed_by_admin" }), ["Изменить объём"]],
    ["подтверждён, но раздел не оценён", sectionKindFixture({ volume_state: "confirmed_by_admin", price_state: "none" }), []],
    ["цена внутри раздела", sectionKindFixture({ price_state: "inside", price_place: "inside", unpriced }), ["Изменить место цены"]],
    ["цена не в разделе", checkPrice({ price_place: "elsewhere" }), ["Изменить место цены"]],
  ] as const)("%s", (_, row, expected) => {
    const rendered = renderRow(row, { onConfirm: vi.fn() });
    expect(names(rendered.row)).toEqual([...expected]);
    expect(rendered.row).not.toHaveTextContent("подтверждает администратор");
    if (row.type === "kind" && row.volume_state === "check") expect(rendered.row).toHaveTextContent("⚠ проверьте объём");
  });

  it.each([
    ["объём", checkVolume(), VOLUME, "volume"],
    ["цена", checkPrice(), PRICE, "price"],
    ["изменить объём", sectionKindFixture({ volume_state: "confirmed_by_admin" }), "Изменить объём", "volume"],
    ["изменить место", sectionKindFixture({ price_state: "inside", price_place: "inside" }), "Изменить место цены", "price"],
  ] as const)("кнопка «%s» называет предмет", async (_, row, name, subject) => {
    const onConfirm = vi.fn();
    renderRow(row, { onConfirm });
    await userEvent.click(screen.getByRole("button", { name }));
    expect(onConfirm).toHaveBeenCalledWith(subject);
  });

  it.each([
    ["объём", checkVolume()],
    ["цена", checkPrice()],
  ])("не администратору вместо кнопки (%s) — кто подтверждает; предупреждение остаётся", (_, row) => {
    const rendered = renderRow(row);
    expect(names(rendered.row)).toEqual([]);
    expect(rendered.row).toHaveTextContent("подтверждает администратор");
    expect(rendered.row).toHaveTextContent("⚠ проверьте");
  });

  it.each([
    sectionKindFixture({ volume_state: "confirmed_by_admin" }),
    sectionKindFixture({ price_state: "inside", price_place: "inside" }),
  ])("не администратору «Изменить» не видно и подписи о подтверждении нет", (row) => {
    const rendered = renderRow(row);
    expect(names(rendered.row)).toEqual([]);
    expect(rendered.row).not.toHaveTextContent("подтверждает администратор");
  });

  it("объём подтверждён, договоров нет — «объём подтверждён, аналогов пока нет»", () => {
    const rendered = renderRow(
      sectionKindFixture({ volume_state: "confirmed_by_admin", compared: false, reason: "no_history", history: null })
    );
    expect(rendered.row).toHaveTextContent("объём подтверждён, аналогов пока нет, в итогах — строки");
  });

  it("без подтверждения «аналогов нет» подписано по-прежнему", () => {
    const rendered = renderRow(sectionKindFixture({ compared: false, reason: "no_history", history: null }));
    expect(rendered.row).toHaveTextContent("в истории нет такого раздела, в итогах — строки");
  });
});
