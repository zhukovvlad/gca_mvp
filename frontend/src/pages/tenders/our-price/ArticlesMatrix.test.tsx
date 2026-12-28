import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ArticlesMatrix } from "./ArticlesMatrix";
import { ourPriceRoundFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, OurPriceCell, OurPriceRound, OurPriceRoundArticle } from "@/types/domain";

import { EMPTY_REASON_LABEL, PER_SQM_REASON_LABEL, VAT_MIXED_RATES_LABEL } from "./ourPriceCopy";
import type { VatView } from "./money";
import type { UnitMode } from "./ourPriceScreen";
import { ourPriceVolumeRoundFixture, volumeVerdictFixture } from "@/test/fixtures";
import type { VolumeVerdict } from "@/types/domain";

const pair = (net: string, shown: string | null): MoneyPair => ({ net, shown });
const FORK = { min: pair("100", "122"), max: pair("200", "244") };

function cell(perSqm: MoneyPair | null, over: Partial<OurPriceCell> = {}): OurPriceCell {
  return {
    per_sqm: perSqm,
    whole: perSqm === null ? null : pair("5000.00", "6100.00"),
    amount: perSqm,
    whole_pct: perSqm === null ? null : "30.0",
    unit_mismatch_lines: 0,
    ours_class_per_sqm: FORK,
    ...over,
  };
}

function article(
  id: number | null,
  sortOrder: number | null,
  perSqm: Array<MoneyPair | null>,
  over: Partial<OurPriceRoundArticle> = {}
): OurPriceRoundArticle {
  const offers = [7001, 7002, 7003];
  return {
    work_category_id: id,
    code: id === null ? null : String(id).padStart(2, "0"),
    title: id === null ? "Итого на м² объекта" : `Статья ${id}`,
    sort_order: sortOrder,
    ours_class_per_sqm: FORK,
    ours_class_whole: null,
    cells: offers.map((offer_id, i) => ({ offer_id, ...cell(perSqm[i] ?? null) })),
    ...over,
  };
}

/** Два участника с КП (7001, 7002) и один с неизвестной базой (7003). */
function roundWith(articles: OurPriceRoundArticle[], overrides: Partial<OurPriceRound> = {}): OurPriceRound {
  const base = ourPriceRoundFixture();
  const [a, b, c] = base.participants;
  return {
    ...base,
    participants: [
      a,
      { ...b, state: "ok", estimate_id: 9002, per_sqm: pair("150", "183"), per_sqm_reason: null, vat_rate: "22" },
      c,
    ],
    articles,
    total: article(null, null, [pair("150", "183"), pair("160", "195.2")]),
    ...overrides,
  };
}

function renderMatrix(
  round: OurPriceRound,
  view: VatView = "net",
  extra: { unit?: UnitMode; onUnit?: (unit: UnitMode) => void } = {}
) {
  return renderWithProviders(
    <ArticlesMatrix
      round={round}
      view={view}
      {...extra}
      offerHref={(offerId, articleId) =>
        `/o/${offerId}${articleId === null ? "" : `?article=${articleId}`}`
      }
    />
  );
}

const rowIds = () => screen.getAllByTestId(/^row-/).map((el) => el.getAttribute("data-testid"));
const headerButton = (name: RegExp) => screen.getByRole("button", { name });
const flat = (node: HTMLElement) => (node.textContent ?? "").replace(/\s/g, " ");

describe("ArticlesMatrix", () => {
  it("первая строка «Итого», дальше статьи по sort_order, а не по порядку ответа", () => {
    renderMatrix(
      roundWith([
        article(12, 2, [pair("150", "183")]),
        article(11, 1, [pair("150", "183")]),
        article(13, 3, [pair("150", "183")]),
      ])
    );
    expect(rowIds()).toEqual(["row-total", "row-11", "row-12", "row-13"]);
  });

  it("колонки: статья, вилка класса, по колонке на участника", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "183")])]));
    const head = screen.getAllByRole("columnheader").map((h) => h.textContent ?? "");
    expect(head).toHaveLength(2 + 3);
    expect(head[2]).toContain("Подрядчик А");
    expect(head[3]).toContain("Подрядчик Б");
    expect(head[4]).toContain("Подрядчик В");
  });

  it("кружок в шапке колонки: место из ответа, цвет по участнику, а не по колонке", () => {
    const base = roundWith([article(11, 1, [pair("150", "183")])]);
    const [a, b, c] = base.participants;
    renderMatrix({ ...base, participants: [{ ...a, no: 5, rank: 2 }, b, { ...c, no: 4, state: "ok", rank: 1 }] });
    const badges = [7001, 7002, 7003].map((id) =>
      within(screen.getByTestId(`col-${id}`)).getByTestId("participant-badge")
    );
    expect(badges.map((badge) => badge.querySelector("[aria-hidden]")?.textContent)).toEqual(["2", "?", "1"]);
    expect(badges[0]).toHaveClass("bg-kp-5");
    expect(badges[2]).toHaveClass("bg-kp-4");
    expect(badges[0]).toHaveAttribute("title", `2-е место по цене из 2 на этапе ${base.round.stage_no}`);
  });

  it("net показывает нетто, shown — поле в ставке участника", () => {
    const round = roundWith([article(11, 1, [pair("110000", "134200")])]);
    const { unmount } = renderMatrix(round, "net");
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("110 000");
    expect(screen.getByTestId("cell-11-7001")).not.toHaveTextContent("134 200");
    unmount();
    renderMatrix(round, "shown");
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("134 200");
    expect(screen.getByTestId("cell-11-7001")).not.toHaveTextContent("110 000");
  });

  it("под ценой — процент к нижней границе и разница «статья целиком» выбранного вида", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "183")])]), "shown");
    expect(flat(screen.getByTestId("cell-11-7001"))).toContain("+30,0 %, +6,10 тыс");
  });

  it("цвет: выше max вилки — dear, ниже min — cheap, внутри и ровно на границах — без цвета", () => {
    renderMatrix(
      roundWith([
        article(11, 1, [pair("200.01", "1"), pair("99.99", "1")]),
        article(12, 2, [pair("200", "1"), pair("100", "1")]),
        article(13, 3, [pair("150", "1"), pair("1000", "1")]),
      ])
    );
    expect(screen.getByTestId("cell-11-7001")).toHaveAttribute("data-tone", "dear");
    expect(screen.getByTestId("cell-11-7002")).toHaveAttribute("data-tone", "cheap");
    expect(screen.getByTestId("cell-12-7001")).not.toHaveAttribute("data-tone");
    expect(screen.getByTestId("cell-12-7002")).not.toHaveAttribute("data-tone");
    expect(screen.getByTestId("cell-13-7001")).not.toHaveAttribute("data-tone");
    expect(screen.getByTestId("cell-13-7002")).toHaveAttribute("data-tone", "dear");
  });

  it("цвет сравнивает нетто даже в режиме shown", () => {
    // shown огромно, а нетто внутри вилки: цвета быть не должно.
    renderMatrix(roundWith([article(11, 1, [pair("150", "99999")])]), "shown");
    expect(screen.getByTestId("cell-11-7001")).not.toHaveAttribute("data-tone");
  });

  it("без вилки класса цвета нет", () => {
    renderMatrix(roundWith([article(11, 1, [pair("999", "1")], { ours_class_per_sqm: null })]));
    expect(screen.getByTestId("cell-11-7001")).not.toHaveAttribute("data-tone");
  });

  it("заливка ячеек: дороже — heat-up, дешевле — heat-down, без warning и info", () => {
    const art = article(11, 1, [pair("200.01", "1"), pair("99.99", "1")]);
    art.cells[1] = { ...art.cells[1], whole_pct: "-30.0" };
    renderMatrix(roundWith([art]));
    const dear = screen.getByTestId("cell-11-7001");
    const cheap = screen.getByTestId("cell-11-7002");
    expect(dear).toHaveClass("bg-heat-up-2");
    expect(dear.querySelector("b")).toHaveClass("text-delta-up");
    expect(dear.innerHTML).not.toMatch(/warning/);
    expect(cheap).toHaveClass("bg-heat-down-2");
    expect(cheap.innerHTML).not.toMatch(/info/);
  });

  it.each([
    ["4.9", undefined, undefined],
    ["5.0", "dear", "bg-heat-up-1"],
    ["24.9", "dear", "bg-heat-up-1"],
    ["25.0", "dear", "bg-heat-up-2"],
    ["75.0", "dear", "bg-heat-up-3"],
  ])("выше вилки на %s %% — ступень заливки", (wholePct, tone, className) => {
    const art = article(11, 1, [pair("250", "1")]);
    art.cells[0] = { ...art.cells[0], whole_pct: wholePct };
    renderMatrix(roundWith([art]));
    const target = screen.getByTestId("cell-11-7001");
    if (tone === undefined) expect(target).not.toHaveAttribute("data-tone");
    else expect(target).toHaveClass(className as string);
  });

  it("на самой густой заливке процент и сумма — основным цветом", () => {
    const art = article(11, 1, [pair("250", "1")]);
    art.cells[0] = { ...art.cells[0], whole_pct: "80.0" };
    renderMatrix(roundWith([art]));
    const b = screen.getByTestId("cell-11-7001").querySelector("b")!;
    expect(b).toHaveClass("text-fg");
    expect(b).not.toHaveClass("text-delta-up");
  });

  it("внутри вилки без заливки, даже когда процент к нижней границе положителен", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "1")])]));
    expect(flat(screen.getByTestId("cell-11-7001"))).toContain("+30,0 %");
    expect(screen.getByTestId("cell-11-7001").className).not.toMatch(/bg-heat/);
  });

  it("без процента (сумма не положительна) — число как есть, без цвета и заливки", () => {
    const art = article(11, 1, [pair("-250", "1")]);
    art.cells[0] = { ...art.cells[0], whole_pct: null, whole: pair("-5000", "-6100") };
    renderMatrix(roundWith([art]));
    const target = screen.getByTestId("cell-11-7001");
    expect(flat(target)).toContain("−250");
    expect(flat(target)).toContain("−5,00 тыс");
    expect(target).not.toHaveAttribute("data-tone");
    expect(target.innerHTML).not.toMatch(/text-delta/);
  });

  it("легенда: пять ступеней теми же заливками, что у ячеек", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "183")])]));
    const legend = screen.getByTestId("matrix-legend");
    expect(flat(legend)).toContain("дороже наших на 5–25 %");
    expect(flat(legend)).toContain("больше 75 %");
    for (const [step, cls] of [["up1", "bg-heat-up-1"], ["up3", "bg-heat-up-3"], ["down2", "bg-heat-down-2"]]) {
      expect(legend.querySelector(`[data-heat="${step}"]`)).toHaveClass(cls);
    }
  });

  it("самая дешёвая по статье подчёркнута, остальные и пустые — нет", () => {
    renderMatrix(roundWith([article(11, 1, [pair("9", "1"), pair("10", "1")])]));
    expect(screen.getByTestId("cell-11-7001")).toHaveAttribute("data-cheapest", "true");
    expect(screen.getByTestId("cell-11-7002")).not.toHaveAttribute("data-cheapest");
    expect(screen.getByTestId("cell-11-7003")).not.toHaveAttribute("data-cheapest");
  });

  it("пустая ячейка участника с КП (статьи нет) — «нет» без причины, не «дешевле всех» и не мешает отметить остальных", () => {
    // 7002 — участник с КП; сервер отдал per_sqm = null: сумма статьи 0 или строк статьи нет
    renderMatrix(roundWith([article(11, 1, [pair("10", "1"), null])]));
    expect(screen.getByTestId("cell-11-7001")).toHaveAttribute("data-cheapest", "true");
    const empty = screen.getByTestId("cell-11-7002");
    expect(empty).toHaveTextContent("нет");
    expect(empty).not.toHaveTextContent("0,00");
    expect(empty).not.toHaveAttribute("data-cheapest");
    expect(empty).not.toHaveAttribute("data-reason");
  });

  it("ничья по минимуму: подчёркнуты обе", () => {
    renderMatrix(roundWith([article(11, 1, [pair("10.0", "1"), pair("10", "1")])]));
    expect(screen.getByTestId("cell-11-7001")).toHaveAttribute("data-cheapest", "true");
    expect(screen.getByTestId("cell-11-7002")).toHaveAttribute("data-cheapest", "true");
  });

  it("сортировка по колонке участника — числовая, не по строке; повторный клик меняет направление; пустые в конце", () => {
    renderMatrix(
      roundWith([
        article(11, 1, [pair("9", "1")]),
        article(12, 2, [pair("10", "1")]),
        article(13, 3, [null]),
        article(14, 4, [pair("100", "1")]),
      ])
    );
    fireEvent.click(headerButton(/Подрядчик А/));
    expect(rowIds()).toEqual(["row-total", "row-11", "row-12", "row-14", "row-13"]);
    fireEvent.click(headerButton(/Подрядчик А/));
    expect(rowIds()).toEqual(["row-total", "row-14", "row-12", "row-11", "row-13"]);
  });

  it("сортировка по вилке класса и возврат к порядку статей", () => {
    renderMatrix(
      roundWith([
        article(11, 1, [pair("150", "1")], { ours_class_per_sqm: { min: pair("90", "1"), max: pair("200", "1") } }),
        article(12, 2, [pair("150", "1")], { ours_class_per_sqm: { min: pair("80", "1"), max: pair("200", "1") } }),
      ])
    );
    fireEvent.click(headerButton(/Наш договор|Наши договоры/));
    expect(rowIds()).toEqual(["row-total", "row-12", "row-11"]);
    fireEvent.click(headerButton(/Статья/));
    expect(rowIds()).toEqual(["row-total", "row-11", "row-12"]);
  });

  it("сортировка по колонке «Статья» тоже меняет направление: повторный клик — обратный порядок номеров", () => {
    renderMatrix(
      roundWith([
        article(11, 1, [pair("150", "1")], { ours_class_per_sqm: { min: pair("80", "1"), max: pair("200", "1") } }),
        article(12, 2, [pair("150", "1")], { ours_class_per_sqm: { min: pair("90", "1"), max: pair("200", "1") } }),
      ])
    );
    // Сначала уводим сортировку на другую колонку, чтобы клики по «Статье» шли из явного состояния.
    fireEvent.click(headerButton(/Наш договор|Наши договоры/));
    fireEvent.click(headerButton(/Статья/));
    expect(rowIds()).toEqual(["row-total", "row-11", "row-12"]);
    fireEvent.click(headerButton(/Статья/));
    expect(rowIds()).toEqual(["row-total", "row-12", "row-11"]);
  });

  it("клик по ячейке с ценой ведёт в разбор с ?article=, итог — без статьи", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "1")])]));
    expect(within(screen.getByTestId("cell-11-7001")).getByRole("link")).toHaveAttribute(
      "href",
      "/o/7001?article=11"
    );
    expect(within(screen.getByTestId("cell-total-7001")).getByRole("link")).toHaveAttribute(
      "href",
      "/o/7001"
    );
  });

  it("ячейка участника с неизвестной базой пуста, причина — полем и подписью, ссылки нет", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "1")])]));
    const empty = screen.getByTestId("cell-11-7003");
    expect(empty).toHaveAttribute("data-reason", "unknown_vat_base");
    expect(empty).toHaveAttribute("title", EMPTY_REASON_LABEL.unknown_vat_base);
    expect(within(empty).queryByRole("link")).not.toBeInTheDocument();
  });

  it("участник без сметы: причина no_estimate", () => {
    const base = ourPriceRoundFixture();
    renderMatrix({ ...base, articles: [article(11, 1, [pair("150", "1")])], total: article(null, null, []) });
    const empty = screen.getByTestId("cell-11-7002");
    expect(empty).toHaveAttribute("data-reason", "no_estimate");
    expect(empty).toHaveAttribute("title", EMPTY_REASON_LABEL.no_estimate);
  });

  it("⚠ с числом строк разных единиц; при нуле значка нет", () => {
    const withMismatch = article(11, 1, [pair("150", "1"), pair("160", "1")]);
    withMismatch.cells[0] = { ...withMismatch.cells[0], unit_mismatch_lines: 3 };
    renderMatrix(roundWith([withMismatch]));
    const marked = within(screen.getByTestId("cell-11-7001")).getByTitle("Строк в разных единицах");
    expect(marked).toHaveTextContent("3");
    expect(within(screen.getByTestId("cell-11-7002")).queryByTitle("Строк в разных единицах")).not.toBeInTheDocument();
  });

  it("колонка вилки: в режиме shown при одной ставке — shown и подпись ставки", () => {
    const round = roundWith([article(11, 1, [pair("150", "1")])], {
      history: { ...ourPriceRoundFixture().history, shown_rate: "22" },
    });
    renderMatrix(round, "shown");
    expect(screen.getByTestId("fork-11")).toHaveTextContent("122,00");
    expect(screen.getByTestId("fork-11")).not.toHaveTextContent("100,00");
    expect(screen.getByTestId("fork-head")).toHaveTextContent("с НДС 22 %");
  });

  it("колонка вилки: shown_rate = null — остаётся нетто с подписью «ставки участников разные»", () => {
    const round = roundWith([article(11, 1, [pair("150", "1")])]);
    expect(round.history.shown_rate).toBeNull();
    renderMatrix(round, "shown");
    expect(screen.getByTestId("fork-11")).toHaveTextContent("100,00");
    expect(screen.getByTestId("fork-11")).not.toHaveTextContent("122,00");
    expect(screen.getByTestId("fork-head")).toHaveTextContent(VAT_MIXED_RATES_LABEL);
  });

  it("шапка участника в shown несёт ставку именно его: с НДС 22 % и «база неизвестна»", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "1")])]), "shown");
    expect(screen.getByTestId("col-7001")).toHaveTextContent("с НДС 22 %");
    expect(screen.getByTestId("col-7003")).toHaveTextContent("база НДС неизвестна");
  });
});

describe("ArticlesMatrix: правки по ревью", () => {
  it("первый клик по «Статье» сортирует: порядок меняется на обратный, второй возвращает", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "1")]), article(12, 2, [pair("150", "1")])]));
    fireEvent.click(headerButton(/Статья/));
    expect(rowIds()).toEqual(["row-total", "row-12", "row-11"]);
    fireEvent.click(headerButton(/Статья/));
    expect(rowIds()).toEqual(["row-total", "row-11", "row-12"]);
  });

  it("«Нераспределённое» ведёт в разбор с ?article=unallocated, «Итого» — без статьи", () => {
    renderMatrix(
      roundWith([article(null, 5, [pair("150", "1")], { title: "Нераспределённое" })])
    );
    expect(within(screen.getByTestId("cell-null-7001")).getByRole("link")).toHaveAttribute(
      "href",
      "/o/7001?article=unallocated"
    );
    expect(within(screen.getByTestId("cell-total-7001")).getByRole("link")).toHaveAttribute(
      "href",
      "/o/7001"
    );
  });

  it("вторая строка ячейки: знак виден, ноль без знака, пояснение под таблицей", () => {
    const art = article(11, 1, [pair("150", "1"), pair("160", "1"), pair("170", "1")]);
    art.cells[0] = { ...art.cells[0], whole: pair("5000.00", "6100.00") };
    art.cells[1] = { ...art.cells[1], whole: pair("-5000.00", "-6100.00") };
    art.cells[2] = { ...art.cells[2], whole: pair("0.00", "0.00") };
    renderMatrix(roundWith([art]));
    expect(flat(screen.getByTestId("cell-11-7001"))).toContain("+5,00 тыс");
    expect(flat(screen.getByTestId("cell-11-7002"))).toContain("−5,00 тыс");
    expect(flat(screen.getByTestId("cell-11-7003"))).not.toContain("+0");
    expect(flat(screen.getByTestId("cell-11-7003"))).not.toContain("−0");
    expect(screen.getByTestId("matrix-hint")).toHaveTextContent("разница с нашим договором класса");
  });
});

describe("вёрстка: умещается у четырёх участников, дальше — прокрутка с закреплённой первой колонкой", () => {
  it("первая колонка закреплена в шапке и в строках; колонки участников не уже минимума", () => {
    renderMatrix(roundWith([article(1, 1, [pair("100", "122")])]));
    expect(screen.getByRole("columnheader", { name: /Статья/ })).toHaveClass("sticky", "left-0");
    expect(screen.getByTestId("row-1").querySelector("td")).toHaveClass("sticky", "left-0");
  });

  it("название статьи переносится в своей колонке, а не расширяет таблицу", () => {
    renderMatrix(roundWith([article(1, 1, [pair("100", "122")])]));
    expect(screen.getByTestId("row-1").querySelector("td")).toHaveClass("whitespace-normal");
  });
});

describe("сравнения — по полным строкам сервера, а не по напечатанным", () => {
  it("«дешевле всех» в статье: на экране оба 150,00, отмечен тот, чья полная строка меньше", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150.004", "183"), pair("150.001", "183")])]));
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("150,00");
    expect(screen.getByTestId("cell-11-7002")).toHaveTextContent("150,00");
    expect(screen.getByTestId("cell-11-7002")).toHaveAttribute("data-cheapest", "true");
    expect(screen.getByTestId("cell-11-7001")).not.toHaveAttribute("data-cheapest");
  });

  it("окраска: выше максимума вилки на тысячную — «дороже», хотя напечатано 200,00 при максимуме 200,00", () => {
    renderMatrix(roundWith([article(11, 1, [pair("200.004", "244")])]));
    expect(screen.getByTestId("cell-11-7001")).toHaveTextContent("200,00");
    expect(screen.getByTestId("cell-11-7001")).toHaveAttribute("data-tone", "dear");
  });
});

describe("ArticlesMatrix при оценке по объёмам", () => {
  const cellOf = () => screen.getByTestId("cell-11-7001");

  function volumeMatrix(over: Partial<VolumeVerdict> = {}, perSqm: MoneyPair | null = pair("110000", "134200")) {
    const round = ourPriceVolumeRoundFixture(over);
    const patch = (cells: OurPriceRound["total"]["cells"]) =>
      cells.map((c) => (c.offer_id === 7001 ? { ...c, per_sqm: perSqm, amount: perSqm ?? c.amount } : c));
    return renderMatrix({
      ...round,
      articles: round.articles.map((a) => ({ ...a, cells: patch(a.cells) })),
      total: { ...round.total, cells: patch(round.total.cells) },
    });
  }

  it("без вилки и фона; под ценой отклонение цветом и доля; ячейка ведёт в разбор", () => {
    volumeMatrix();
    expect(screen.queryByTestId("fork-head")).not.toBeInTheDocument();
    expect(screen.queryByTestId("fork-11")).not.toBeInTheDocument();
    expect(cellOf()).not.toHaveAttribute("data-tone");
    expect(cellOf().className).not.toMatch(/bg-delta/);
    expect(flat(cellOf())).toContain("110 000+20,0 %, сравнено 80 %");
    expect(screen.getByTestId("cell-11-7001-volume")).toHaveClass("text-delta-up");
    expect(within(cellOf()).getByRole("link")).toHaveAttribute("href", expect.stringContaining("7001"));
    expect(flat(screen.getByTestId("matrix-hint"))).toContain("Проценты участников между собой не сравнивайте");
  });

  it.each([
    [{ pct: "0.0" }, "0,0 %, сравнено 80 %"],
    [{ status: "low", pct: null, coverage_pct: "33.3" }, "мало данных, сравнено 33,3 %"],
    [{ status: "none", pct: null, coverage_pct: "0.0", amount: null }, "не с чем сравнить, сравнено 0 %"],
  ] as const)("%o — без цвета", (over, expected) => {
    volumeMatrix(over);
    expect(flat(cellOf())).toContain(expected);
    expect(screen.getByTestId("cell-11-7001-volume").className).not.toMatch(/text-delta/);
  });

  it("доля не считается — прочерк без «сравнено»", () => {
    volumeMatrix({ status: "none", pct: null, coverage_pct: null, amount: null });
    expect(screen.getByTestId("cell-11-7001-volume")).toHaveTextContent("—");
    expect(cellOf()).not.toHaveTextContent("сравнено");
  });

  it("неположительная сумма — прочерк без метки «дешевле всех»; без площади отклонение видно", () => {
    const view = volumeMatrix({}, pair("-5", "-6.1"));
    expect(cellOf()).not.toHaveAttribute("data-cheapest");
    expect(flat(cellOf()).startsWith("—")).toBe(true);
    view.unmount();
    volumeMatrix({}, null);
    expect(flat(cellOf())).toContain("—+20,0 %, сравнено 80 %");
  });

  it("переключатель НДС меняет цену, проценты — нет", () => {
    const round = ourPriceVolumeRoundFixture();
    renderMatrix({ ...round, articles: round.articles.map((a) => ({ ...a })) }, "shown");
    expect(flat(cellOf())).toContain("134 200+20,0 %, сравнено 80 %");
  });

  it("у посчитанного участника без вывода прежний прочерк", () => {
    renderMatrix({ ...ourPriceVolumeRoundFixture(), articles: ourPriceVolumeRoundFixture().articles.map((a) => ({ ...a, cells: a.cells.map((c) => ({ ...c, volume_verdict: c.offer_id === 7002 ? volumeVerdictFixture() : null, per_sqm: null })) })) });
    expect(cellOf()).toHaveTextContent("—");
    expect(within(cellOf()).queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("вид «Сумма»", () => {
  const sums = () => {
    const art = article(11, 1, [pair("150", "183"), pair("160", "195.2")], {
      ours_class_whole: { min: pair("500000000", "610000000"), max: pair("650000000", "793000000") },
    });
    art.cells[0] = { ...art.cells[0], amount: pair("13470000000", "16433400000") };
    art.cells[1] = { ...art.cells[1], amount: pair("872000000", "1063840000") };
    return art;
  };

  it("в ячейке — сумма статьи, в колонке наших договоров — вилка на площадь", () => {
    renderMatrix(roundWith([sums()]), "net", { unit: "sum" });
    expect(flat(screen.getByTestId("cell-11-7001"))).toContain("13,47 млрд");
    expect(flat(screen.getByTestId("cell-11-7002"))).toContain("872 млн");
    expect(flat(screen.getByTestId("fork-11"))).toBe("500 млн – 650 млн");
  });

  it("переключатель сообщает о выборе", () => {
    const onUnit = vi.fn();
    renderMatrix(roundWith([sums()]), "net", { onUnit });
    fireEvent.click(screen.getByRole("button", { name: "Сумма, ₽" }));
    expect(onUnit).toHaveBeenCalledWith("sum");
  });

  it("переключение вида порядок строк не меняет", () => {
    const rows = [11, 12, 13].map((id, i) => {
      const art = article(id, i + 1, [pair(String([30, 10, 20][i]), "1")]);
      art.cells[0] = { ...art.cells[0], amount: pair(String([3000, 1000, 2000][i]), "1") };
      return art;
    });
    const view = renderMatrix(roundWith(rows), "net", { unit: "sqm" });
    fireEvent.click(headerButton(/Подрядчик А/));
    const bySqm = rowIds();
    view.rerender(<ArticlesMatrix round={roundWith(rows)} view="net" unit="sum" offerHref={() => "/o"} />);
    expect(bySqm).toEqual(["row-total", "row-12", "row-13", "row-11"]);
    expect(rowIds()).toEqual(bySqm);
  });

  it("без площади включена «Сумма», «₽ на м²» недоступна с причиной", () => {
    const base = roundWith([sums()]);
    renderMatrix({ ...base, tender: { ...base.tender, object: { ...base.tender.object, area_total_sp: null } } });
    const sqm = screen.getByRole("button", { name: "₽ на м²" });
    expect(sqm).toBeDisabled();
    expect(sqm).toHaveAttribute("title", PER_SQM_REASON_LABEL.no_area);
    expect(screen.getByRole("button", { name: "Сумма, ₽" })).toHaveAttribute("aria-pressed", "true");
    expect(flat(screen.getByTestId("cell-11-7001"))).toContain("13,47 млрд");
  });
});

describe("нулевой цикл: неположительная сумма статьи", () => {
  const volume = (noArea: boolean) => {
    const base = ourPriceVolumeRoundFixture();
    const verdict = volumeVerdictFixture();
    const make = (id: number, amount: string) => ({
      ...article(id, id, []),
      cells: [
        {
          offer_id: 7001,
          ...cell(noArea ? null : pair(amount, amount), { amount: pair(amount, amount), volume_verdict: verdict }),
        },
      ],
    });
    return {
      ...base,
      tender: {
        ...base.tender,
        object: { ...base.tender.object, area_total_sp: noArea ? null : base.tender.object.area_total_sp },
      },
      articles: [make(11, "-500"), make(12, "300"), make(13, "0"), make(14, "100")],
    };
  };

  it.each([
    ["sqm", false],
    ["sum", false],
    ["sum", true],
  ] as const)("вид %s, без площади %s: прочерк, низ списка в обе стороны, отклонение остаётся", (unit, noArea) => {
    renderMatrix(volume(noArea), "net", { unit });
    fireEvent.click(headerButton(/Подрядчик А/));
    expect(rowIds()).toEqual(["row-total", "row-14", "row-12", "row-11", "row-13"]);
    fireEvent.click(headerButton(/Подрядчик А/));
    expect(rowIds()).toEqual(["row-total", "row-12", "row-14", "row-11", "row-13"]);
    for (const id of [11, 13]) {
      expect(flat(screen.getByTestId(`cell-${id}-7001`)).startsWith("—")).toBe(true);
      expect(flat(screen.getByTestId(`cell-${id}-7001-volume`))).toBe("+20,0 %");
    }
  });

  it("у тендера с ценой за м² отрицательная сумма печатается и сортируется как число", () => {
    renderMatrix(
      roundWith([article(11, 1, [pair("-500", "-500")]), article(12, 2, [pair("300", "300")])]),
      "net",
      { unit: "sum" }
    );
    fireEvent.click(headerButton(/Подрядчик А/));
    expect(rowIds()).toEqual(["row-total", "row-11", "row-12"]);
    expect(flat(screen.getByTestId("cell-11-7001"))).toContain("−500");
  });
});

describe("ArticlesMatrix: «дешевле всех» и строка разницы", () => {
  it.each(["sqm", "sum"] as const)("%s: ячейка с нулевой суммой не бывает дешевле всех, метку берёт следующий", (unit) => {
    renderMatrix(
      roundWith([article(11, 1, [pair("0.00", "0.00"), pair("150", "183")])]),
      "net",
      { unit }
    );
    expect(screen.getByTestId("cell-11-7001")).not.toHaveAttribute("data-cheapest");
    expect(screen.getByTestId("cell-11-7002")).toHaveAttribute("data-cheapest", "true");
  });

  it("разница, сумма и значок — без переноса; «Наш договор» и имя участника — вправо", () => {
    renderMatrix(roundWith([article(11, 1, [pair("150", "183")])]));
    expect(screen.getByTestId("cell-11-7001-diff")).toHaveClass("whitespace-nowrap");
    expect(screen.getByRole("button", { name: "Сумма, ₽" })).toHaveClass("cursor-pointer");
    expect(within(screen.getByTestId("fork-head")).getByRole("button")).toHaveClass("text-right");
    expect(within(screen.getByTestId("col-7001")).getByRole("button")).toHaveClass("text-right");
    expect(screen.getByTestId("col-7001").querySelector("b")).not.toHaveClass("text-left");
  });
});

describe("ArticlesMatrix: копеечная заглушка", () => {
  it("цена за м², печатающаяся нулём, не бывает дешевле всех при ненулевой сумме", () => {
    const base = article(11, 1, [pair("150", "183"), pair("160", "195")]);
    const cells = base.cells.map((c) =>
      c.offer_id === 7001 ? { ...c, amount: pair("0.01", "0.01"), per_sqm: pair("0.0000000677", "0.0000000827") } : c
    );
    renderMatrix(roundWith([{ ...base, cells }]));
    expect(screen.getByTestId("cell-11-7001")).not.toHaveAttribute("data-cheapest");
    expect(screen.getByTestId("cell-11-7002")).toHaveAttribute("data-cheapest", "true");
  });
});
