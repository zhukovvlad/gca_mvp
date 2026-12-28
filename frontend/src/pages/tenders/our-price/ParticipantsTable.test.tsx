import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ParticipantsTable } from "./ParticipantsTable";
import { ourPriceOfferFixture, ourPriceRoundFixture, volumeVerdictFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type {
  MoneyPair,
  OurPriceOffer,
  OurPriceParticipant,
  OurPriceRound,
  OurPriceTotals,
  VolumeVerdict,
} from "@/types/domain";

import {
  CHEAPEST_LABEL,
  kpFileSentLink,
  MIXED_RATES_WARNING,
  PARTICIPANT_COLUMNS,
  PER_SQM_REASON_LABEL,
  VAT_BASE_ASSIGN_LABEL,
  VAT_MIXED_RATES_LABEL,
  WAITING_ADMIN_LABEL,
} from "./ourPriceCopy";
import type { VatView } from "./money";

const ROUND = ourPriceRoundFixture();
const [OK, NO_ESTIMATE, UNKNOWN_BASE] = ROUND.participants;

/** Текст узла с обычными пробелами: разряды и единицы склеены неразрывными. */
const flat = (node: HTMLElement) => (node.textContent ?? "").replace(/\s/g, " ");
const row = (id: number) => screen.getByTestId(`participant-${id}`);
const part = (name: string, id = 7001) => within(row(id)).getByTestId(`participant-${name}`);

function renderTable(
  over: Partial<OurPriceRound> = {},
  options: {
    view?: VatView;
    singleRate?: string | null;
    role?: "admin" | "member";
    onNet?: () => void;
    onSingle?: () => void;
  } = {}
) {
  return renderWithProviders(
    <ParticipantsTable
      round={{ ...ROUND, ...over }}
      view={options.view ?? "net"}
      singleRate={options.singleRate ?? null}
      offerHref={(offerId) => `/o/${offerId}`}
      onNet={options.onNet}
      onSingle={options.onSingle}
    />,
    { initialUser: { id: 1, email: "u@example.test", role: options.role ?? "admin" } }
  );
}

/** Таблица с одним участником — тем самым состоянием, что проверяется. */
function renderRow(
  participant: OurPriceParticipant,
  over: { view?: VatView; role?: "admin" | "member" } = {}
) {
  return renderTable({ participants: [participant] }, over);
}

describe("ParticipantsTable: строка участника", () => {
  it("участник с КП в нетто: сумма, ₽/м², разница с медианой и отклонения по строкам", () => {
    renderRow(OK);
    expect(row(7001)).toHaveTextContent("Подрядчик А");
    expect(flat(part("per-sqm"))).toBe("110 000");
    expect(within(part("per-sqm")).getByTitle(/110\s000,00/)).toBeInTheDocument();
    expect(flat(part("difference"))).toBe("+10,0 %+50,0 млн");
    expect(flat(part("over"))).toContain("+120 тыс");
    expect(flat(part("fresh"))).toBe("к свежим +90,0 тыс");
    expect(flat(part("below"))).toBe("−30,0 тыс2 строки");
    expect(flat(part("mismatch"))).toBe("1 строка");
    expect(flat(part("not-comparable"))).toBe("8,00 тыс7,1 % суммы КП");
    expect(row(7001)).toHaveTextContent("без НДС");
  });

  it("в режиме shown суммы берутся из поля shown, подпись — ставка участника", () => {
    renderRow(OK, { view: "shown" });
    expect(flat(part("per-sqm"))).toBe("134 200");
    expect(flat(row(7001))).not.toContain("110 000");
    expect(flat(part("over"))).toContain("+146 тыс");
    expect(flat(part("fresh"))).toContain("+110 тыс");
    expect(flat(part("difference"))).toContain("+61,0 млн");
    expect(flat(row(7001))).toContain("с НДС 22 %");
  });

  it("знак медианы: минус остаётся, ноль без плюса и со словом «на уровне»", () => {
    const { unmount } = renderRow({ ...OK, class_median_pct: "-5.5" });
    expect(flat(part("difference"))).toContain("−5,5 %");
    unmount();
    renderRow({ ...OK, class_median_pct: "-0.0" });
    expect(flat(part("difference"))).toContain("0,0 %на уровне, +50,0 млн");
    expect(flat(part("difference"))).not.toContain("+0,0");
    expect(within(part("difference")).getByTestId("participant-pct").className).not.toMatch(/text-delta/);
  });

  it("тона сумм: «выше» — delta-up, «ниже» — delta-down, без warning и info", () => {
    renderRow(OK);
    expect(part("over").querySelector("b")).toHaveClass("text-delta-up");
    expect(part("over").innerHTML).not.toContain("warning");
    expect(part("below").querySelector("b")).toHaveClass("text-delta-down");
    expect(part("below").innerHTML).not.toContain("info");
    expect(part("mismatch").outerHTML).not.toMatch(/delta/);
  });

  it("тон медианы: плюс — delta-up, минус — delta-down", () => {
    const { unmount } = renderRow({ ...OK, class_median_pct: "7.5" });
    expect(screen.getByTestId("participant-pct")).toHaveClass("text-delta-up");
    unmount();
    renderRow({ ...OK, class_median_pct: "-5.5" });
    expect(screen.getByTestId("participant-pct")).toHaveClass("text-delta-down");
  });

  it.each([
    [0, "наших договоров с ним нет"],
    [1, "у нас с ним 1 договор"],
    [2, "у нас с ним 2 договора"],
    [5, "у нас с ним 5 договоров"],
    [11, "у нас с ним 11 договоров"],
    [21, "у нас с ним 21 договор"],
  ])("«у нас с ним N договоров»: N = %i", (n, text) => {
    renderRow({ ...OK, ours_with_contractor: n });
    expect(row(7001)).toHaveTextContent(text);
    if (n === 0) expect(row(7001)).not.toHaveTextContent(/у нас с ним/);
  });

  it("«дешевле всех» — под суммой только у самого дешёвого, кнопка у него синяя", () => {
    const other = { ...OK, offer_id: 7002, per_sqm: { net: "100000", shown: "122000" } };
    renderTable({ participants: [OK, other] });
    expect(part("sum", 7002)).toHaveTextContent(CHEAPEST_LABEL);
    expect(part("sum", 7001)).not.toHaveTextContent(CHEAPEST_LABEL);
    expect(within(row(7002)).getByRole("link")).toHaveClass("bg-primary");
    // Штатное наведение варианта по умолчанию на светлой теме не дотягивает по контрасту.
    expect(within(row(7002)).getByRole("link")).toHaveClass("hover:bg-action-hover");
    expect(within(row(7001)).getByRole("link")).not.toHaveClass("bg-primary");
  });

  it("кнопка «По строкам» ведёт по адресу разбора; без сметы её нет", () => {
    const { unmount } = renderRow(OK);
    expect(within(row(7001)).getByRole("link", { name: "По строкам" })).toHaveAttribute("href", "/o/7001");
    unmount();
    renderRow({ ...OK, estimate_id: null });
    expect(within(row(7001)).queryByRole("link")).not.toBeInTheDocument();
  });

  it("no_estimate: «КП не загружено», чисел и кнопки нет", () => {
    renderRow(NO_ESTIMATE);
    expect(row(7002)).toHaveTextContent("КП не загружено");
    expect(within(row(7002)).queryByTestId("participant-over")).not.toBeInTheDocument();
    expect(within(row(7002)).queryByTestId("participant-per-sqm")).not.toBeInTheDocument();
    expect(within(row(7002)).queryByRole("link")).not.toBeInTheDocument();
  });

  it("unknown_vat_base: причина полем и подписью, суммы не рисуются, кнопка есть", () => {
    renderRow(UNKNOWN_BASE, { view: "shown" });
    expect(row(7003)).toHaveAttribute("data-reason", "unknown_vat_base");
    expect(row(7003)).toHaveTextContent(PER_SQM_REASON_LABEL.unknown_vat_base);
    expect(within(row(7003)).queryByTestId("participant-over")).not.toBeInTheDocument();
    expect(within(row(7003)).queryByTestId("participant-sum")).not.toBeInTheDocument();
    expect(within(row(7003)).getByRole("link")).toBeInTheDocument();
  });

  it("unknown_vat_base: у admin в строке «Назначить базу НДС»", () => {
    renderRow(UNKNOWN_BASE);
    expect(within(row(7003)).getByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).toBeInTheDocument();
  });

  it("unknown_vat_base: у member «Назначить базу НДС» нет", () => {
    renderRow(UNKNOWN_BASE, { role: "member" });
    expect(within(row(7003)).queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("другие причины пустоты и обычная строка: «Назначить базу НДС» нет даже у admin", () => {
    const { unmount } = renderRow(OK);
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
    unmount();
    const { unmount: second } = renderRow(NO_ESTIMATE);
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
    second();
    renderRow({ ...OK, per_sqm: null, per_sqm_reason: "no_area", class_median_pct: null });
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("unknown_vat_base без сметы в ответе (estimate_id = null): назначать некому", () => {
    renderRow({ ...UNKNOWN_BASE, estimate_id: null });
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("per_sqm_reason = no_area у участника с КП: причина вместо сравнения за м², сумма КП видна", () => {
    renderRow({ ...OK, per_sqm: null, per_sqm_reason: "no_area", class_median_pct: null, to_class_median: null });
    expect(row(7001)).toHaveAttribute("data-reason", "no_area");
    expect(row(7001)).toHaveTextContent(PER_SQM_REASON_LABEL.no_area);
    expect(flat(row(7001))).not.toContain("110 000");
    expect(flat(part("per-sqm"))).toBe("—");
    expect(flat(part("sum"))).not.toContain("—");
    expect(flat(part("over"))).toContain("+120 тыс");
  });

  it("слова про администратора строка не говорит: это подпись строк КП, а не участника", () => {
    renderRow(OK);
    expect(row(7001)).not.toHaveTextContent(WAITING_ADMIN_LABEL);
  });

  it("без сметы с отправленными файлами: ссылка на страницу файла; без файлов и со сметой - нет", () => {
    const { unmount } = renderRow({ ...NO_ESTIMATE, sent_files_count: 2 });
    const link = screen.getByRole("link", { name: kpFileSentLink(2) });
    expect(link).toHaveAttribute(
      "href",
      `/tenders/${ROUND.tender.id}/rounds/${ROUND.round.id}/our-price/offers/7002/file`
    );
    unmount();

    const none = renderRow({ ...NO_ESTIMATE, sent_files_count: 0 });
    expect(screen.queryByRole("link", { name: /Отправленные файлы/ })).not.toBeInTheDocument();
    none.unmount();

    renderRow({ ...OK, sent_files_count: 3 });
    expect(screen.queryByRole("link", { name: /Отправленные файлы/ })).not.toBeInTheDocument();
  });
});

const pair = (net: string, shown: string | null = net): MoneyPair => ({ net, shown });

function offerWith(totals: Partial<OurPriceTotals>): OurPriceOffer {
  const offer = ourPriceOfferFixture();
  const participant = { ...offer.participants[0], totals: { ...offer.participants[0].totals!, ...totals } };
  return { ...offer, participants: [participant] };
}

/** Покрытие самых свежих расценок в строке участника */
describe("покрытие самых свежих расценок: строка участника", () => {
  const CASES = [
    {
      name: "нет сравнимых строк: «—» без подписи",
      totals: { comparable_lines: 0, freshest_lines: 0, over_freshest: null },
      money: "—",
      note: null,
    },
    {
      name: "сравнимые есть, датированных нет: «—» и «нет датированных расценок»",
      totals: { comparable_lines: 4, freshest_lines: 0, over_freshest: null },
      money: "—",
      note: "у сравнимых строк нет датированных расценок",
    },
    {
      name: "часть: сумма и «по 3 из 4 строк»",
      totals: { comparable_lines: 4, freshest_lines: 3, over_freshest: pair("7000.00", "8540.00") },
      money: "+7,00 тыс",
      note: "по 3 из 4 строк",
    },
    {
      name: "все: сумма без подписи",
      totals: { comparable_lines: 4, freshest_lines: 4, over_freshest: pair("9000.00", "10980.00") },
      money: "+9,00 тыс",
      note: null,
    },
  ] as const;

  it.each(CASES)("строка участника: $name", ({ totals, money, note }) => {
    const offer = offerWith(totals);
    renderRow(offer.participants[0]);
    expect(screen.getByRole("columnheader", { name: PARTICIPANT_COLUMNS.overLowest })).toBeInTheDocument();
    expect(flat(part("fresh", offer.participants[0].offer_id))).toBe(`к свежим ${money}`);
    if (note === null) expect(screen.queryByTestId("freshest-coverage")).not.toBeInTheDocument();
    else expect(screen.getByTestId("freshest-coverage")).toHaveTextContent(note);
  });
});

describe("строка участника: разделы, сравнённые целиком", () => {
  const withSections = (compared_sections: number | undefined) =>
    offerWith({ comparable_lines: 4, compared_sections }).participants[0];

  it.each([
    [1, "1 раздел"],
    [3, "3 раздела"],
    [7, "7 разделов"],
  ])("%i: «и %s целиком» к числу сравнимых строк", (n, word) => {
    renderRow(withSections(n));
    expect(flat(screen.getByTestId("participant-compared"))).toBe(`Сравнено: 4 стр. и ${word} целиком`);
  });

  it.each([0, undefined])("разделов %s — подписи нет", (n) => {
    renderRow(withSections(n));
    expect(screen.queryByTestId("participant-compared")).not.toBeInTheDocument();
    expect(row(7001)).not.toHaveTextContent("целиком");
  });
});

describe("ParticipantsTable при оценке по объёмам", () => {
  function volumeRow(
    over: Partial<VolumeVerdict> = {},
    patch: Partial<OurPriceParticipant> = {}
  ) {
    renderTable({
      tender: { ...ROUND.tender, price_basis: "volume" },
      history: { ...ROUND.history, per_sqm: [] },
      ours_class: null,
      participants: [
        {
          ...OK,
          class_median_pct: null,
          class_median_per_sqm: null,
          volume_verdict: volumeVerdictFixture(over),
          ...patch,
        },
      ],
    });
    return flat(row(7001));
  }

  it("отклонение и доля, ₽/м² здания справочно, «дешевле всех» под суммой; нашего договора и линии нет", () => {
    volumeRow();
    expect(flat(screen.getByTestId("participant-volume-pct"))).toBe("+20,0 %");
    expect(screen.getByTestId("participant-volume-pct")).toHaveClass("text-delta-up");
    expect(row(7001)).toHaveTextContent("80 %");
    expect(flat(part("per-sqm"))).toBe("110 000");
    expect(part("sum")).toHaveTextContent(CHEAPEST_LABEL);
    expect(screen.getByRole("columnheader", { name: "₽/м² здания, справочно" })).toBeInTheDocument();
    expect(screen.queryByTestId("ours-row")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByTestId("participant-difference")).not.toBeInTheDocument();
  });

  it("на уровне — без знака и цвета", () => {
    expect(volumeRow({ pct: "-0.0" })).toContain("0,0 %");
    expect(screen.getByTestId("participant-volume-pct").className).not.toMatch(/text-delta/);
  });

  it.each([
    [{ status: "low", pct: null, coverage_pct: "49.9" }, "Мало данных для вывода49,9 %"],
    [{ status: "none", pct: null, coverage_pct: "0.0", amount: null }, "Не с чем сравнить0 %"],
    [{ status: "none", pct: null, coverage_pct: null, amount: null }, "Нет работ для сравнения, доля не считается—"],
  ] as const)("%o", (over, expected) => {
    expect(volumeRow(over)).toContain(expected);
    expect(screen.queryByTestId("participant-volume-pct")).not.toBeInTheDocument();
  });

  it("без площади строка не гаснет: прочерк вместо ₽/м², суммы на месте", () => {
    volumeRow({}, { per_sqm: null, per_sqm_reason: "no_area" });
    expect(row(7001)).not.toHaveAttribute("data-reason");
    expect(flat(part("per-sqm"))).toBe("—");
    expect(flat(screen.getByTestId("participant-volume-pct"))).toBe("+20,0 %");
    expect(flat(part("over"))).toContain("+120 тыс");
  });

  it("неположительная сумма КП — прочерк вместо ₽/м²", () => {
    volumeRow({}, { per_sqm: { net: "-20", shown: "-24.4" } });
    expect(flat(part("per-sqm"))).toBe("—");
    expect(flat(row(7001))).not.toContain("20,00");
    expect(part("sum")).not.toHaveTextContent(CHEAPEST_LABEL);
  });
});

describe("первая строка и номера", () => {
  it("один договор класса — «Наш договор класса», объект и год, на эту площадь, без НДС", () => {
    renderTable();
    const ours = screen.getByTestId("ours-row");
    expect(flat(ours)).toContain("Наш договор классаОбъект Ж, 2025, на эту площадь, без НДС");
    expect(flat(ours)).toContain("500 млн");
    expect(flat(screen.getByTestId("ours-per-sqm"))).toBe("100 000");
    expect(within(ours).getByRole("img").querySelectorAll('[data-same="true"]')).toHaveLength(1);
    expect(screen.getAllByRole("row")[1]).toBe(ours);
  });

  it("несколько договоров класса — «Медиана» и их число", () => {
    renderTable({ ours_class: { ...ROUND.ours_class!, contracts: 3 } });
    expect(flat(screen.getByTestId("ours-row"))).toContain("Медиана наших договоров класса3 договора");
  });

  it("место на линии одинаково во всех трёх режимах НДС, кольцо цветом участника без знака", () => {
    const positions = () =>
      within(row(7001))
        .getAllByTestId("participant-badge")
        .filter((b) => b.dataset.as === "ring")
        .map((b) => [b.textContent, b.className.match(/border-kp-\d/)?.[0], b.style.left]);
    const seen = (
      [
        ["net", null],
        ["shown", null],
        ["shown", "20"],
      ] as const
    ).map(([view, singleRate]) => {
      const rendered = renderTable({}, { view, singleRate });
      const at = positions();
      rendered.unmount();
      return at;
    });
    expect(seen[0]).toHaveLength(1);
    expect(seen[0][0].slice(0, 2)).toEqual(["", "border-kp-1"]);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it("цвет — по участнику, знак — место из ответа, порядок строк прежний", () => {
    renderTable({ participants: [{ ...OK, no: 3, rank: 1 }, { ...NO_ESTIMATE, no: 1 }] });
    const badges = (id: number) => within(row(id)).getAllByTestId("participant-badge");
    const signs = (id: number) => badges(id).map((b) => b.querySelector("[aria-hidden]")?.textContent ?? "");
    // в строке КП два кружка: место у названия и кольцо на линии, без знака
    expect(signs(7001)).toEqual(["1", ""]);
    expect(signs(7002)).toEqual(["–"]);
    expect(badges(7001)[0]).toHaveClass("bg-kp-3");
    expect(badges(7001)[1]).toHaveClass("border-kp-3");
    expect(badges(7002)[0]).toHaveClass("bg-kp-1");
    expect(screen.getAllByTestId(/^participant-7/).map((r) => r.dataset.testid)).toEqual([
      "participant-7001",
      "participant-7002",
    ]);
  });

  it("участник без базы НДС и неположительная сумма нулевого цикла не бывают «дешевле всех»", () => {
    const unknown = { ...UNKNOWN_BASE, per_sqm: { net: "1", shown: null } };
    renderTable({ participants: [OK, unknown] });
    expect(part("sum")).toHaveTextContent(CHEAPEST_LABEL);
  });

  it("без площади «дешевле всех» решается по сумме КП без НДС", () => {
    const noArea = (p: OurPriceParticipant, id: number, net: string): OurPriceParticipant => ({
      ...p,
      offer_id: id,
      per_sqm: null,
      per_sqm_reason: "no_area",
      totals: { ...p.totals!, kp_total: { net, shown: net } },
    });
    renderTable({ participants: [noArea(OK, 7001, "900"), noArea(OK, 7002, "800")] });
    expect(part("sum", 7002)).toHaveTextContent(CHEAPEST_LABEL);
    expect(part("sum", 7001)).not.toHaveTextContent(CHEAPEST_LABEL);
  });
});

describe("разные ставки участников", () => {
  const mixed = () => ({ history: { ...ROUND.history, shown_rate: null } });

  it("«Своя ставка»: наш договор без НДС с причиной, предупреждение и два действия", () => {
    const onNet = vi.fn();
    const onSingle = vi.fn();
    renderTable(mixed(), { view: "shown", onNet, onSingle });
    expect(flat(screen.getByTestId("ours-row"))).toContain(VAT_MIXED_RATES_LABEL);
    expect(flat(screen.getByTestId("ours-per-sqm"))).toBe("100 000");
    const warning = screen.getByTestId("mixed-rates");
    expect(warning).toHaveTextContent(MIXED_RATES_WARNING);
    fireEvent.click(within(warning).getByRole("button", { name: "Без НДС" }));
    fireEvent.click(within(warning).getByRole("button", { name: "Единая ставка" }));
    expect(onNet).toHaveBeenCalledTimes(1);
    expect(onSingle).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["net", null],
    ["shown", "20"],
  ] as const)("режим %s (ставка %s) — предупреждения нет", (view, singleRate) => {
    renderTable(mixed(), { view, singleRate });
    expect(screen.queryByTestId("mixed-rates")).not.toBeInTheDocument();
  });
});

describe("доля несравнимого в сумме КП", () => {
  const withTotals = (kp: ReturnType<typeof pair> | null) => {
    const [first, ...others] = ourPriceRoundFixture().participants;
    const totals = first.totals!;
    return {
      participants: [
        {
          ...first,
          totals: {
            ...totals,
            kp_total: kp,
            comparable_amount: pair("32000.00", "39040.00"),
            unit_mismatch_amount: pair("0.00", "0.00"),
            outside_lines: null,
            not_comparable: { ...totals.not_comparable, total: pair("8000.00", "9760.00") },
          },
        },
        ...others,
      ],
    };
  };

  it("под суммой несравнимого — доля от суммы КП", () => {
    renderTable(withTotals(pair("40000.00", "48800.00")));
    expect(flat(part("not-comparable"))).toContain("20,0 % суммы КП");
  });

  it.each([null, pair("0.00", "0.00")])("нет суммы КП — нет подписи: %o", (kp) => {
    renderTable(withTotals(kp));
    expect(flat(part("not-comparable"))).not.toContain("суммы КП");
  });
});
