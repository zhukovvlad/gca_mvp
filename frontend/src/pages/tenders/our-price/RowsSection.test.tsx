import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { Table, TableBody } from "@/components/ui/table";
import {
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceRowsOfferFixture,
  ourPriceSectionOfferFixture,
  rowsSectionFixture,
  sectionHistoryFixture,
  sectionKindDefFixture,
  sectionPartFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, OurPriceOffer, SectionKindView, SectionStructureView, SectionUnpriced } from "@/types/domain";

import { NotComparableBreakdown } from "./NotComparableBreakdown";
import OurPriceOfferPage from "./OurPriceOfferPage";
import { SectionKindRow } from "./SectionKindRow";

const OFFER_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId";
const ROUTE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price/offers/${OUR_PRICE_OFFER_ID}`;
const NOT_COMPARED = "раздел не сравнён, остаётся сравнение по строкам";

const pair = (net: string, shown: string = net): MoneyPair => ({ net, shown });
/** Пробелы разрядов — неразрывные: тест читает их обычными. */
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

function renderRow(row: SectionKindView, role: "admin" | "member" = "admin") {
  const onConfirm = role === "admin" ? vi.fn() : undefined;
  const wrap = (children: ReactNode) => (
    <Table>
      <TableBody>{children}</TableBody>
    </Table>
  );
  const { unmount } = render(
    wrap(
      <SectionKindRow row={row} vat="net" workerOn open={false} onToggle={vi.fn()} onConfirm={onConfirm}>
        <div />
      </SectionKindRow>
    )
  );
  return { onConfirm, unmount, row: screen.getByTestId(`section-row-${row.key}`) };
}

const cell = (name: "persqm" | "fork" | "pct" | "above" | "below" | "none") =>
  text(screen.getByTestId(`art-${name}-kind:7`));

const contracts = () => text(screen.getByTestId("section-contracts-kind:7"));

const noRate = (id: number, title: string): SectionUnpriced => ({
  position_item_id: id,
  title,
  reason: "no_rate",
  excluded: false,
  comment: null,
  missing_volume: "800",
});
const FOUR = [noRate(11, "Стены"), noRate(12, "Плиты"), noRate(13, "Балки"), noRate(14, "Пилоны")];

/* Случаи макета. */
const lump = () =>
  rowsSectionFixture({
    volume: null,
    volume_state: "check",
    volume_reasons: ["lump"],
    check_volume: null,
    unit_price: null,
    compared: false,
    reason: "volume_check",
    median_pct: null,
    missing_volume: null,
    volume_facts: { lump_share: "100.0", no_volume_share: "0.0", other_volume: "0" },
  });
const otherRows = () =>
  rowsSectionFixture({
    volume: null,
    volume_state: "check",
    volume_reasons: ["other_rows"],
    check_volume: "16200",
    unit_price: null,
    compared: false,
    reason: "volume_check",
    median_pct: null,
    volume_facts: { lump_share: "0.0", no_volume_share: "0.0", other_volume: "3200" },
  });
const missing = (overrides: Partial<SectionKindView> = {}) =>
  rowsSectionFixture({
    volume: "16200",
    check_volume: "16200",
    price_state: "check",
    unpriced: FOUR,
    unit_price: null,
    compared: false,
    reason: "price_check",
    median_pct: null,
    missing_volume: "3200",
    ...overrides,
  });
const both = () =>
  missing({
    volume: null,
    volume_state: "check",
    volume_reasons: ["other_rows"],
    check_volume: "13000",
    reason: "volume_check",
    volume_facts: { lump_share: "0.0", no_volume_share: "0.0", other_volume: "3200" },
  });
const lost = () =>
  missing({
    volume: "19400",
    check_volume: "19400",
    unpriced: [{ ...noRate(21, "Перекрытия подземные"), reason: "no_total", missing_volume: null }],
    missing_volume: "0",
  });
const noHistory = () =>
  rowsSectionFixture({ history: null, compared: false, reason: "no_history", median_pct: null });

describe("раздел «сумма строк»: случаи макета", () => {
  it("сравнён: объём, цена за куб, договоры своего класса и отклонение", () => {
    const { row } = renderRow(rowsSectionFixture());
    expect(text(row)).toContain("19 400 м³ бетона — сумма объёмов строк");
    expect(text(row)).not.toContain("по описанию");
    expect(cell("persqm")).toBe("41 200₽/м³ бетона");
    expect(cell("fork")).toBe("39 800медиана");
    expect(contracts()).toBe("по 3 договорам класса «Класс 2», от 36 900 до 44 100");
    expect(cell("pct")).toBe("+3,5 %");
    expect(row).not.toHaveTextContent(NOT_COMPARED);
  });

  it.each(["other_class", "any"] as const)("договоры всех классов (%s) подписаны «все классы»", (scope) => {
    renderRow(rowsSectionFixture({ history: sectionHistoryFixture({ scope }, 5) }));
    expect(contracts()).toContain("по 5 договорам, все классы");
    expect(contracts()).not.toContain("другой класс");
  });

  it("комплекты: доля стоимости, кнопка и объём у других участников", () => {
    const { row } = renderRow(lump());
    expect(text(row)).toContain("⚠ проверьте объём: 100 % стоимости стоит комплектом, „1 м³“");
    expect(screen.getByRole("button", { name: "Проверить объём" })).toBeInTheDocument();
    expect(text(row)).toContain("у других участников 19 400 м³");
    expect(text(row)).toContain(NOT_COMPARED);
    expect(text(row)).not.toContain("в итогах — строки");
    expect(cell("persqm")).toBe("нет");
    expect(cell("pct")).toBe("");
  });

  it("чужая семья: кубы строк без семьи, без суммы сверки", () => {
    const { row } = renderRow(otherRows());
    expect(text(row)).toContain("⚠ проверьте объём: 3 200 м³ — у строк без семьи каталога или из другой семьи");
    expect(text(row)).not.toContain("сверка");
  });

  it.each([
    ["no_volume", "у работ на 12 % стоимости нет объёма"],
    ["empty", "сложить нечего: у строк бетона нет объёма"],
  ] as const)("причина %s", (reason, expected) => {
    const { row } = renderRow(
      rowsSectionFixture({
        ...lump(),
        volume_reasons: [reason],
        volume_facts: { lump_share: "0.0", no_volume_share: "12.4", other_volume: "0" },
      })
    );
    expect(text(row)).toContain(`⚠ проверьте объём: ${expected}`);
  });

  it("несколько причин — через точку с запятой в порядке ответа", () => {
    const { row } = renderRow(
      rowsSectionFixture({
        ...lump(),
        volume_reasons: ["lump", "other_rows"],
        volume_facts: { lump_share: "40.0", no_volume_share: "0.0", other_volume: "900" },
      })
    );
    expect(text(row)).toContain(
      "40 % стоимости стоит комплектом, „1 м³“; 900 м³ — у строк без семьи каталога или из другой семьи"
    );
  });

  it("недостача: строки без цены, кубы и объём у других участников", () => {
    const { row } = renderRow(missing());
    expect(text(row)).toContain(
      "⚠ проверьте состав цены: 4 строки без цены, не хватает 3 200 м³: у других участников в разделе 19 400 м³"
    );
    expect(screen.getByRole("button", { name: "Указать, где цена" })).toBeInTheDocument();
    expect(text(row)).toContain("16 200 м³ бетона — сумма объёмов строк");
    expect(text(row)).toContain(NOT_COMPARED);
    expect(cell("persqm")).toBe("нет");
  });

  it("недостача без других участников — без хвоста про них", () => {
    const { row } = renderRow(missing({ unpriced: [FOUR[0]], peers_median_volume: null, missing_volume: "800" }));
    expect(text(row)).toContain("1 строка без цены, не хватает 800 м³");
    expect(text(row)).not.toContain("у других участников");
  });

  it("обе причины: объём и цена со своими кнопками", () => {
    const { row } = renderRow(both());
    expect(text(row)).toContain("⚠ проверьте объём: 3 200 м³");
    expect(text(row)).toContain("⚠ проверьте состав цены: 4 строки без цены");
    expect(screen.getByRole("button", { name: "Проверить объём" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Указать, где цена" })).toBeInTheDocument();
  });

  it("потерянная сумма называет строку", () => {
    const { row } = renderRow(lost());
    expect(text(row)).toContain("⚠ проверьте состав цены: нет суммы у „Перекрытия подземные“");
    expect(text(row)).not.toContain("не хватает");
    expect(cell("pct")).toBe("");
  });

  it("нет истории: «нет» и чего не хватает", () => {
    const { row } = renderRow(noHistory());
    expect(cell("fork")).toBe("нетнужны договоры двух объектов");
    expect(text(row)).toContain(NOT_COMPARED);
    expect(cell("persqm")).toBe("41 200₽/м³ бетона");
    expect(cell("pct")).toBe("");
  });

  it.each([
    ["unknown_vat_base", "база НДС неизвестна"],
    ["price_none", "раздел участником не оценён"],
  ] as const)("причина, которой нет в предупреждениях (%s), названа рядом", (reason, label) => {
    const { row } = renderRow(rowsSectionFixture({ compared: false, reason, median_pct: null }));
    expect(row).toHaveTextContent(`${label}, ${NOT_COMPARED}`);
  });

  it.each([
    ["сравнён", () => rowsSectionFixture()],
    ["комплекты", lump],
    ["чужая семья", otherRows],
    ["недостача", missing],
    ["обе причины", both],
    ["потерянная сумма", lost],
    ["нет истории", noHistory],
  ] as const)("%s: «Дороже», «Ниже» и «Не с чем» — по строкам", (_name, make) => {
    renderRow(make());
    expect(cell("above")).toBe("+9,80 млн");
    expect(cell("below")).toBe("−4,20 млн");
    expect(cell("none")).toBe("640 млн");
  });
});

describe("раздел «сумма строк»: решения администратора", () => {
  it("своё число: подпись и «Изменить»", async () => {
    const { row, onConfirm } = renderRow(
      rowsSectionFixture({ volume: "18000", volume_state: "confirmed_by_admin", volume_source: "manual" })
    );
    expect(text(row)).toContain("18 000 м³ бетона — своё число, подтвердил администратор");
    await userEvent.click(screen.getByRole("button", { name: "Изменить объём" }));
    expect(onConfirm).toHaveBeenCalledWith("volume");
  });

  it("подтверждённая сумма строк", () => {
    const { row } = renderRow(rowsSectionFixture({ volume_state: "confirmed_by_admin", volume_source: "check" }));
    expect(text(row)).toContain("19 400 м³ бетона — сумма объёмов строк, подтвердил администратор");
  });

  it("цена внутри раздела: из чего сложен делитель", () => {
    const { row } = renderRow(
      rowsSectionFixture({
        volume: "19400",
        check_volume: "16200",
        missing_volume: "3200",
        price_state: "inside",
        price_place: "inside",
        unpriced: FOUR,
      })
    );
    expect(text(row)).toContain("19 400 м³ бетона — 16 200 м³ у строк с ценой и 3 200 м³ недостающих");
    expect(text(row)).toContain("цена внутри раздела — подтвердил администратор");
    expect(screen.getByRole("button", { name: "Изменить место цены" })).toBeInTheDocument();
  });

  it("«не в разделе» при своём объёме: число видно, цены и отклонения нет", () => {
    const { row } = renderRow(
      missing({
        volume: "17000",
        volume_state: "confirmed_by_admin",
        volume_source: "manual",
        price_place: "elsewhere",
      })
    );
    expect(text(row)).toContain("17 000 м³ бетона — своё число");
    expect(cell("persqm")).toBe("нет");
    expect(cell("pct")).toBe("");
    expect(screen.getByRole("button", { name: "Изменить объём" })).toHaveTextContent("Изменить");
    expect(screen.getByRole("button", { name: "Изменить место цены" })).toHaveTextContent("Изменить");
  });

  it("не администратору — кто подтверждает, без кнопок", () => {
    const { row } = renderRow(both(), "member");
    expect(text(row).match(/подтверждает администратор/g)).toHaveLength(2);
    expect(within(row).queryByRole("button", { name: /Проверить|Указать|Изменить/ })).toBeNull();
  });
});

function renderPage(offer: OurPriceOffer, search = "?article=4", role: "admin" | "member" = "admin") {
  server.use(http.get(OFFER_PATH, () => HttpResponse.json(offer)));
  return renderWithProviders(
    <Routes>
      <Route path="/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId" element={<OurPriceOfferPage />} />
    </Routes>,
    { initialRoute: ROUTE + search, initialUser: { id: 1, email: "u@example.com", role } }
  );
}

const loaded = () => screen.findByTestId("verdict-card");
const openSection = (key: string) => userEvent.click(screen.getByTestId(`section-toggle-${key}`));

describe("разбор генподряда с разделами «сумма строк»", () => {
  it("пометка над таблицей говорит о торге по строкам", async () => {
    renderPage(ourPriceRowsOfferFixture());
    await loaded();
    const heading = screen.getByRole("heading", { name: "Где дороже и где ниже" });
    expect(heading).toHaveAttribute("title", "раздел сравнивается целиком за свой объём; торг идёт по строкам");
  });

  it("колонки за единицу вместо «Статья целиком»", async () => {
    renderPage(ourPriceRowsOfferFixture());
    await loaded();
    const heads = screen.getAllByRole("columnheader").map(text);
    expect(heads.join("|")).toContain("За единицу");
    expect(heads).toEqual(expect.arrayContaining(["КП", "Наша цена", "Разница"].map((name) => expect.stringContaining(name))));
    expect(heads).not.toContain("Статья целиком, ₽");
  });

  it("статья раскрывается в две части и «Остальное статьи», а оно — в строки", async () => {
    renderPage(ourPriceRowsOfferFixture());
    await loaded();
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid^="section-row-"]')];
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "section-row-kind:7",
      "section-row-kind:8",
      "section-row-rest:4",
    ]);
    const rest = screen.getByTestId("section-toggle-rest:4");
    expect(text(rest)).toBe("Остальное статьи");
    expect(screen.queryByTestId("line-4")).toBeNull();
    await userEvent.click(rest);
    expect(screen.getByTestId("line-4")).toBeInTheDocument();
  });

  it("раскрытый раздел: чем считается, что торг по строкам, без «для справки»", async () => {
    server.use(
      http.get("/api/v1/section-kinds", () =>
        HttpResponse.json([sectionKindDefFixture({ id: 7, description: "Сумма объёмов строк, м³" })])
      )
    );
    renderPage(ourPriceRowsOfferFixture());
    await loaded();
    await openSection("kind:7");
    const details = screen.getByTestId("section-details-kind:7");
    expect(await within(details).findByText(/^Сумма объёмов строк, м³$/)).toBeInTheDocument();
    expect(text(details)).toContain(
      "Раздел отвечает, дорог ли бетон в целом. Торг идёт по строкам: их суммы стоят в «Дороже расценки» и «Ниже платили»."
    );
    expect(screen.getByTestId("line-1")).toBeInTheDocument();
    expect(screen.getByTestId("line-2")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("для справки");
  });

  it("описание ещё не загружено — основание всё равно названо; состава по семьям нет", async () => {
    renderPage(ourPriceRowsOfferFixture([rowsSectionFixture({ parts: [sectionPartFixture()] })]));
    await loaded();
    await openSection("kind:7");
    expect(text(screen.getByTestId("section-basis"))).toBe("сумма объёмов строк");
    expect(screen.queryByTestId("section-parts")).toBeNull();
    expect(screen.queryByTestId("section-structures")).toBeNull();
    expect(screen.queryByTestId("section-unpriced-toggle")).toBeNull();
  });

  it("сводка по видам конструкций: объём, доля, цены и отклонение; без договоров — «не с чем сравнить»", async () => {
    const structure = (overrides: Partial<SectionStructureView>): SectionStructureView => ({
      title: "Фундаментная плита",
      titles: [],
      volume: "9100.40",
      share: "37.6",
      unit_price: pair("33000", "39600"),
      contracts_median: pair("31800", "38160"),
      contracts: 8,
      median_pct: "3.8",
      ...overrides,
    });
    const none = { contracts_median: null, contracts: 0, median_pct: null };
    renderPage(
      ourPriceRowsOfferFixture([
        rowsSectionFixture({
          structures: [
            structure({}),
            structure({ title: "Стены", median_pct: "-2.7" }),
            structure({ title: "Остальное", titles: ["Рампы", "Лестницы"], volume: null, unit_price: null, ...none }),
          ],
        }),
      ])
    );
    await loaded();
    await openSection("kind:7");
    const rows = within(screen.getByTestId("section-structures")).getAllByRole("row");
    const cells = (row: HTMLElement) => [...row.children].map((el) => text(el as HTMLElement));
    expect(rows.map(cells)).toEqual([
      ["Вид конструкции", "Объём, м³", "Доля стоимости", "КП, ₽/м³", "Наши договоры, ₽/м³", "наша цена → КП", "Разница"],
      ["Фундаментная плита", "9 100", "38 %", "33 000", "31 8008 договоров", "", "+3,8 %"],
      ["Стены", "9 100", "38 %", "33 000", "31 8008 договоров", "", "−2,7 %"],
      ["Остальное: рампы, лестницы", "—", "38 %", "—", "не с чем сравнить", "", ""],
    ]);
    expect(rows[1].children[6]).toHaveClass("text-delta-up");
    expect(rows[2].children[6]).toHaveClass("text-delta-down");
    expect(within(rows[1]).getByTitle("медиана по 8 договорам")).toBeInTheDocument();
  });

  it("строки без цены свёрнуты, а внутри собраны по примечанию", async () => {
    const same = "Предусмотрено в пункте Плиты";
    const at = (id: number, title: string, comment: string | null, structure: string) => ({
      ...noRate(id, title),
      comment,
      structure,
    });
    renderPage(
      ourPriceRowsOfferFixture([
        rowsSectionFixture({
          unpriced: [
            at(1, "Корпус 6", null, "Стены"),
            at(2, "Корпус 8", same, "Стены"),
            at(3, "Плиты перекрытий", ` ${same} `, "Перекрытия и покрытие"),
            at(4, "Корпус 8", same, "Стены"),
            at(5, "Корпус 9", same, "Вид не указан"),
          ],
        }),
      ])
    );
    await loaded();
    await openSection("kind:7");
    const details = screen.getByTestId("section-details-kind:7");
    expect(text(details)).not.toContain(same);
    const toggle = screen.getByTestId("section-unpriced-toggle");
    expect(text(toggle)).toBe("Строки без цены (5)");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const rows = within(screen.getByTestId("section-unpriced")).getAllByRole("row").slice(1);
    const listed = (row: HTMLElement) => [...row.children[1].children].map((el) => text(el as HTMLElement));
    expect(rows.map((row) => [text(row.children[0] as HTMLElement), listed(row)])).toEqual([
      [same, ["Стены: Корпус 8 — 2 шт.", "Плиты перекрытий", "Корпус 9"]],
      ["без примечания", ["Стены: Корпус 6"]],
    ]);
    expect(text(screen.getByTestId("section-lines-toggle"))).toBe("Все строки раздела (2)");
  });

  it("объём раздела — целыми кубами, мелкий — как есть", () => {
    const { row, unmount } = renderRow(rowsSectionFixture({ volume: "31256.11" }));
    expect(text(row)).toContain("31 256 м³ бетона — сумма объёмов строк");
    unmount();
    expect(text(renderRow(rowsSectionFixture({ volume: "6.25" })).row)).toContain("6,25 м³ бетона");
  });

  it("несравнённый раздел так и назван в раскрытии", async () => {
    renderPage(ourPriceRowsOfferFixture([lump()]));
    await loaded();
    await openSection("kind:7");
    const details = text(screen.getByTestId("section-details-kind:7"));
    expect(details).toContain("Раздел целиком не сравнён.");
    expect(details).not.toContain("дорог ли бетон");
  });

  it("у раздела `model` подпись прежняя", async () => {
    renderPage(ourPriceSectionOfferFixture(), "?article=11");
    await loaded();
    await openSection("kind:1");
    const details = text(screen.getByTestId("section-details-kind:1"));
    expect(details).toContain("Отклонения по строкам — для справки");
    expect(details).not.toContain("дорог ли бетон");
  });

  it("строки сравнённого раздела участвуют в отборе", async () => {
    const offer = ourPriceRowsOfferFixture();
    offer.lines[1] = { ...offer.lines[1], state: "no_history", over_lowest: null, to_lowest: null, below: null };
    offer.lines[0] = { ...offer.lines[0], state: "comparable", over_lowest: pair("100.00"), to_lowest: pair("100.00") };
    renderPage(offer);
    await loaded();
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    await openSection("kind:7");
    expect(screen.getByTestId("line-1")).toBeInTheDocument();
    expect(screen.queryByTestId("line-2")).toBeNull();
  });

  it("вкладки строк и карточка вывода те же, что без разделов", async () => {
    const snapshot = () => ({
      tabs: [...document.querySelectorAll<HTMLElement>("[data-count]")].map(
        (node) => `${node.dataset.testid}:${node.dataset.count}`
      ),
      verdict: text(screen.getByTestId("verdict-card")),
    });
    const withRows = ourPriceRowsOfferFixture();
    const view = renderPage(withRows);
    await loaded();
    const first = snapshot();
    view.unmount();
    const without = { ...withRows };
    delete without.section_rows;
    renderPage(without);
    await loaded();
    expect(snapshot()).toEqual(first);
    expect(first.tabs.length).toBeGreaterThan(0);
  });

  it("цели и решения по строкам те же, что без разделов", async () => {
    const lineMarkup = async () => {
      await loaded();
      return [1, 2].map((id) => screen.getByTestId(`line-${id}`).innerHTML.replace(/(id|aria-\w+)="[^"]*"/g, ""));
    };
    const offer = ourPriceRowsOfferFixture();
    const view = renderPage(offer);
    await loaded();
    await openSection("kind:7");
    const first = await lineMarkup();
    view.unmount();
    const without = { ...offer };
    delete without.section_rows;
    renderPage(without);
    expect(await lineMarkup()).toEqual(first);
  });
});

describe("«Почему не с чем сравнить»: часть суммы в сравнённых разделах", () => {
  function renderBreakdown(covered?: { lines: number; amount: MoneyPair | null }) {
    const offer = ourPriceRowsOfferFixture();
    const totals = offer.participants[0].totals!;
    offer.participants[0] = {
      ...offer.participants[0],
      totals: {
        ...totals,
        not_comparable: {
          total: pair("900000000.00"),
          by_state: { no_history: { lines: 3, amount: pair("900000000.00") } },
        },
        ...(covered === undefined ? {} : { covered_by_sections: covered }),
      },
    };
    renderWithProviders(
      <NotComparableBreakdown
        offer={offer}
        vat="net"
        canOpenCatalog={false}
        onOpenLine={vi.fn()}
        selected={null}
        highlight={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />
    );
    return { block: screen.getByTestId("breakdown"), summary: text(screen.getByTestId("why-summary")) };
  }

  it("строка «Из них …» при сумме больше нуля; сумма блока прежняя", () => {
    const { block, summary } = renderBreakdown({ lines: 2, amount: pair("640100000.00") });
    expect(text(block)).toContain(
      "Из них 640 млн ₽ — железобетон, который сравнён разделом целиком, за м³ бетона."
    );
    expect(summary).toContain("900 млн ₽");
  });

  it.each([
    ["нулевая сумма", { lines: 0, amount: pair("0.00") }],
    ["сумма неизвестна", { lines: 1, amount: null }],
    ["поля нет", undefined],
  ] as const)("%s — строки нет", (_name, covered) => {
    const { block, summary } = renderBreakdown(covered);
    expect(text(block)).not.toContain("Из них");
    expect(summary).toContain("900 млн ₽");
  });
});
