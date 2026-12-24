import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { sectionHistoryFixture, sectionKindFixture, sectionPartFixture } from "@/test/fixtures";
import type { MoneyPair, SectionKindView } from "@/types/domain";

import { SectionDetails } from "./SectionDetails";

const pair = (net: string, shown: string = net): MoneyPair => ({ net, shown });
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

function renderDetails(row: SectionKindView, props: { vat?: "net" | "shown"; open?: boolean; actions?: string } = {}) {
  return render(
    <SectionDetails
      row={row}
      vat={props.vat ?? "net"}
      lines={<div>строки дерева</div>}
      defaultLinesOpen={props.open}
      actions={props.actions === undefined ? undefined : <button type="button">{props.actions}</button>}
    />
  );
}

describe("раскрытие раздела", () => {
  it("основание: объём, сложенные строки, толщина и объём у других", () => {
    renderDetails(sectionKindFixture());
    expect(text(screen.getByTestId("section-basis"))).toBe(
      "4 850 м². Сложено: «Бетонирование стены в грунте», 2 910 м³; толщина 600 мм — из названия раздела. У других участников, медиана: 4 790 м²"
    );
  });

  it("объём не определён — сказано и почему", () => {
    renderDetails(sectionKindFixture({ volume: null, volume_state: "none", basis: [], peers_median_volume: null }));
    expect(text(screen.getByTestId("section-basis"))).toBe("не определён — объём определить нельзя");
  });

  it("три полосы долями из ответа и таблица частей", () => {
    renderDetails(sectionKindFixture());
    const widths = (side: string) =>
      [...screen.getByTestId(`section-bar-${side}`).querySelectorAll("i")].map((i) => i.style.width);
    expect(widths("kp")).toEqual(["49%", "51%"]);
    expect(widths("peers")).toEqual(["47%", "53%"]);
    expect(widths("contracts")).toEqual(["52%", "48%"]);
    expect(text(screen.getByTestId("section-part-0"))).toBe("Траншея2 910 м³25 600,0074,50 млн ₽49 %47 %52 %");
    expect(screen.queryByTestId("section-missing")).not.toBeInTheDocument();
    expect(screen.queryByTestId("section-excluded")).not.toBeInTheDocument();
  });

  it("режим «с НДС» читает shown", () => {
    renderDetails(sectionKindFixture(), { vat: "shown" });
    expect(text(screen.getByTestId("section-part-0"))).toContain("31 232,0090,89 млн ₽");
  });

  it("«нет части»: плашка, подпись в легенде; в «остальном» названы свои части", () => {
    const missing = sectionPartFixture({
      family_id: 3,
      title: "Армирование",
      missing: true,
      volume: null,
      unit_price: null,
      kp: { amount: pair("0.00"), share: "0.0" },
    });
    const rest = sectionPartFixture({
      family_id: null,
      title: "остальное (2)",
      missing: true,
      missing_titles: ["Вывоз грунта"],
    });
    renderDetails(sectionKindFixture({ parts: [sectionPartFixture(), missing, rest] }));
    expect(screen.getByTestId("section-missing")).toHaveTextContent("„Армирование“, „Вывоз грунта“");
    expect(screen.getByTestId("section-legend")).toHaveTextContent("Армирование— у КП 0 ₽");
    expect(screen.getByTestId("section-bar-kp").querySelectorAll("i")).toHaveLength(2);
  });

  it("вынесенные работы суммами по семьям и цена вместе с ними", () => {
    renderDetails(
      sectionKindFixture({
        excluded: {
          net_total: pair("22600000.00"),
          families: [
            { family_id: 7, title: "Jet", net_total: pair("18200000.00") },
            { family_id: 8, title: "Анкеры", net_total: pair("4400000.00") },
          ],
        },
        with_excluded_unit_price: pair("35860"),
      })
    );
    expect(text(screen.getByTestId("section-excluded"))).toContain(
      "Не входит в цену раздела: 22,60 млн ₽. Jet — 18,20 млн ₽, Анкеры — 4,40 млн ₽."
    );
    expect(text(screen.getByTestId("section-excluded"))).toContain("Вместе с вынесенным — 35 860 ₽/м² стены.");
  });

  it("единицы части: разные и без единицы подписаны", () => {
    renderDetails(
      sectionKindFixture({
        parts: [
          sectionPartFixture({ volume: null, unit_code: null, volume_reason: "mixed_units" }),
          sectionPartFixture({ volume: null, unit_code: null, volume_reason: "no_unit" }),
        ],
      })
    );
    expect(screen.getByTestId("section-part-0")).toHaveTextContent("разные единицы");
    expect(screen.getByTestId("section-part-1")).toHaveTextContent("нет единицы");
  });

  it("parts = null — без полос и таблицы", () => {
    renderDetails(sectionKindFixture({ parts: null }));
    expect(screen.queryByTestId("section-bar-kp")).not.toBeInTheDocument();
    expect(screen.queryByTestId("section-parts")).not.toBeInTheDocument();
    expect(screen.getByTestId("section-basis")).toBeInTheDocument();
  });

  it("договоры другого класса — так и подписана третья полоса", () => {
    renderDetails(sectionKindFixture({ history: sectionHistoryFixture({ scope: "other_class" }) }));
    expect(screen.getByText("Наши договоры других классов, медиана")).toBeInTheDocument();
  });

  it("примечание участника у неоценённой строки показано", () => {
    renderDetails(
      sectionKindFixture({
        price_state: "check",
        unpriced: [{ position_item_id: 1, title: "Крепление", reason: "no_rate", excluded: false, comment: "входит в бетон" }],
      })
    );
    expect(screen.getByText("Примечание участника у „Крепление“: входит в бетон")).toBeInTheDocument();
  });

  it("строки раскрываются с клавиатуры; у сравнённого раздела — «для справки»", async () => {
    renderDetails(sectionKindFixture());
    const toggle = screen.getByTestId("section-lines-toggle");
    expect(toggle).toHaveTextContent("Строки раздела (2)");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("строки дерева")).not.toBeInTheDocument();
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("строки дерева")).toBeInTheDocument();
    expect(screen.getByText(/для справки: раздел сравнён целиком/)).toBeInTheDocument();
  });

  it("у несравнённого раздела подписи «для справки» нет", () => {
    renderDetails(sectionKindFixture({ compared: false, reason: "volume_check" }), { open: true });
    expect(screen.getByText("строки дерева")).toBeInTheDocument();
    expect(screen.queryByText(/для справки/)).not.toBeInTheDocument();
  });

  it("кнопка действия — только если передана", () => {
    renderDetails(sectionKindFixture());
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("переданное действие стоит рядом с основанием", () => {
    renderDetails(sectionKindFixture(), { actions: "Действие" });
    expect(screen.getByRole("button", { name: "Действие" })).toBeInTheDocument();
  });
});

describe("раскрытие раздела: описание вида", () => {
  const shown = (description?: string) => {
    render(<SectionDetails row={sectionKindFixture()} vat="net" description={description} lines={<div />} />);
    return text(screen.getByTestId("section-basis"));
  };

  it("загружено — стоит перед числами, без двойной точки", () => {
    expect(shown("площадь стены: объём бетона, делённый на толщину.")).toMatch(
      /^площадь стены: объём бетона, делённый на толщину\. 4 850 м²\. Сложено: /
    );
  });

  it("не загружено — основание как прежде", () => {
    expect(shown()).toMatch(/^4 850 м²\. Сложено: /);
  });
});
