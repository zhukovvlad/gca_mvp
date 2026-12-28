import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";

import { sampleStageSummary, stageSummaryAllUnknown, stageSummaryNet } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { holdRequests } from "@/test/hold";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { StageSummary, TenderCard } from "@/types/domain";

import StageSummaryPage from "./StageSummaryPage";
import { summaryCard, summaryCell } from "./summaryCard.testdata";

const ALL = "/tenders/300/summary?offers=7002&offers=7001&offers=7004";
const SUMMARY_PATH = "/api/v1/tenders/:id/stage-summary";

/** Все запросы свода за тест: по ним видно, что неполный выбор сервер не беспокоит. */
let summaryRequests: string[] = [];

function useCard(card: TenderCard = summaryCard()) {
  server.use(http.get("/api/v1/tenders/:id", () => HttpResponse.json(card)));
}

function useSummary(summary: StageSummary) {
  server.use(http.get(SUMMARY_PATH, () => HttpResponse.json(summary)));
}

beforeEach(() => {
  summaryRequests = [];
  server.events.removeAllListeners();
  server.events.on("request:start", ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/stage-summary")) summaryRequests.push(url.search);
  });
  useCard();
});

function Address() {
  const location = useLocation();
  return (
    <output data-testid="address" data-navigation={useNavigationType()}>
      {location.pathname + location.search}
    </output>
  );
}

function renderSummary(route = ALL) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/tenders/:tenderId/summary" element={<StageSummaryPage />} />
      </Routes>
      <Address />
    </>,
    { initialRoute: route },
  );
}

const address = () => screen.getByTestId("address");
const offersInAddress = () => new URLSearchParams(address().textContent!.split("?")[1]).getAll("offers");
const vatButton = (name: "С НДС" | "Без НДС") => screen.getByRole("button", { name });

const REFUSALS: ReadonlyArray<readonly [string, RegExp]> = [
  ["tender_not_found", /Тендер не найден/],
  ["offer_not_found", /Предложение не найдено/],
  ["too_few_offers", /хотя бы два/],
  ["one_offer_per_round", /одно предложение/],
  ["single_participant", /по одному участнику/],
  ["offer_has_no_estimate", /нет сметы/],
];

describe("Свод по этапам — страница", () => {
  it("шапка: участник, этапы 3 из 4, ставка и номинальный уровень, переходы", async () => {
    renderSummary();
    await screen.findByRole("table");
    expect(screen.getByRole("heading", { level: 1, name: "Свод по этапам" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Участник" })).toHaveTextContent("ООО Альфа");
    const line = screen.getByRole("list", { name: "Итог по этапам" });
    expect(within(line).getAllByRole("checkbox", { checked: true })).toHaveLength(3);
    expect(within(screen.getByTestId("stage-3")).getByText("не в своде")).toBeInTheDocument();
    expect(screen.getByTestId("bargain")).toHaveTextContent("с НДС 20 %");
    expect(screen.getByTestId("notes")).toHaveTextContent("Цены номинальные");
    expect(screen.getByRole("link", { name: "К тендеру" })).toHaveAttribute("href", "/tenders/300");
    expect(screen.getByRole("link", { name: "Разбор КП этапа 4" })).toHaveAttribute(
      "href",
      "/tenders/300/rounds/3004/our-price/offers/7004",
    );
  });

  it("числа вывода и счётчики — по полям ответа, не по вычислению клиента", async () => {
    renderSummary();
    await screen.findByRole("table");
    expect(within(screen.getByTestId("bargain")).getByText("−50,0 %")).toBeInTheDocument();
    expect(screen.getByTestId("notes")).toHaveTextContent("Строк в последнем КП: 1, суммы есть у 1 статей из 2.");
    expect(within(screen.getByTestId("row-total")).getByTestId("total-change")).toHaveTextContent("−50,0 %");
  });

  it("менявшаяся ставка: «С НДС» выключена с причиной, ставки названы", async () => {
    handlerState.stageSummaryOutcome = "net";
    renderSummary();
    await screen.findByRole("table");
    expect(screen.getByTestId("bargain")).toHaveTextContent("без НДС: ставка менялась, 0 и 20 %");
    expect(vatButton("С НДС")).toHaveAttribute("aria-disabled", "true");
    expect(vatButton("С НДС")).toHaveAttribute(
      "title",
      "Ставка НДС между этапами менялась: суммы с НДС нельзя сравнивать",
    );
    expect(vatButton("Без НДС")).toHaveAttribute("aria-pressed", "true");
  });

  it("без единой известной базы причина своя", async () => {
    expect(stageSummaryAllUnknown().display.reason).toBe("no_known_rates");
    handlerState.stageSummaryOutcome = "all_unknown";
    renderSummary();
    await screen.findByRole("table");
    expect(vatButton("С НДС")).toHaveAttribute(
      "title",
      "База НДС неизвестна у всех выбранных этапов: суммы с НДС не посчитать",
    );
  });

  it("?vat=gross при выключенной «С НДС» показывает «Без НДС»; нажатие ничего не меняет", async () => {
    const user = userEvent.setup();
    handlerState.stageSummaryOutcome = "net";
    renderSummary(`${ALL}&vat=gross`);
    await screen.findByRole("table");
    expect(vatButton("Без НДС")).toHaveAttribute("aria-pressed", "true");
    const before = address().textContent;
    await user.click(vatButton("С НДС"));
    expect(address().textContent).toBe(before);
    expect(vatButton("С НДС")).toHaveAttribute("aria-pressed", "false");
  });

  it("сверка с файлом названа в исходных суммах файла и в виде «без НДС»", async () => {
    const summary = stageSummaryNet();
    summary.columns[1].convergence = { ...summary.columns[1].convergence, converged: false, delta: "-10.00" };
    useSummary(summary);
    renderSummary();
    await screen.findByRole("table");
    expect(screen.getByTestId("notes")).toHaveTextContent("Сверяем в исходных суммах файла, с НДС, при любом виде");
  });

  it("без единой известной ставки сумм в «Итого» нет", async () => {
    handlerState.stageSummaryOutcome = "all_unknown";
    renderSummary();
    await screen.findByRole("table");
    expect(screen.getByTestId("row-total")).toHaveTextContent("нет базы НДС");
    expect(screen.getByTestId("row-total")).not.toHaveTextContent("₽");
  });

  it("суммы этапов на линии и в «Итого» одни и те же", async () => {
    const summary = structuredClone(sampleStageSummary);
    ["180000000.00", "120000000.00", "90000000.00"].forEach((value, i) => {
      summary.total.cells[i] = { ...summary.total.cells[i], amount: { net: value, shown: value } };
    });
    useSummary(summary);
    renderSummary();
    await screen.findByRole("table");
    const cells = within(screen.getByTestId("row-total")).getAllByRole("cell");
    [
      [1, "180,0"],
      [2, "120,0"],
      [4, "90,0"],
    ].forEach(([stageNo, sum], i) => {
      expect(cells[i + 1]).toHaveTextContent(`${sum} млн ₽`);
      expect(screen.getByTestId(`stage-${stageNo}`)).toHaveTextContent(`${sum} млн ₽`);
    });
  });

  it("колонка без базы НДС: ячейки и «Итого» без сумм, «С НДС» остаётся доступной", async () => {
    handlerState.stageSummaryOutcome = "unknown_vat";
    renderSummary();
    await screen.findByRole("table");
    const six = screen.getByTestId("row-6");
    expect(within(six).getAllByRole("cell")[2]).toHaveTextContent("нет базы НДС");
    expect(within(six).getAllByRole("cell")[2]).not.toHaveTextContent(/\d/);
    expect(within(screen.getByTestId("row-total")).getAllByRole("cell")[2]).toHaveTextContent("нет базы НДС");
    expect(vatButton("С НДС")).not.toHaveAttribute("aria-disabled");
  });

  it("доступность «С НДС» — из ответа свода: ставки этапов вне выбора и других участников не в счёт", async () => {
    const card = summaryCard();
    card.cells = card.cells.map((cell) =>
      cell.package_id === 501 && cell.offer_id !== 7003 ? { ...cell, vat_rate: "22" } : cell,
    );
    useCard(card);
    useSummary({ ...sampleStageSummary, display: { ...sampleStageSummary.display, rates_by_column: ["22", "22", "22"] } });
    renderSummary();
    await screen.findByRole("table");
    expect(vatButton("С НДС")).toHaveAttribute("aria-pressed", "true");
    expect(vatButton("С НДС")).not.toHaveAttribute("aria-disabled");
    // Ставка этапа без известного значения в подписи не названа.
    expect(screen.getByTestId("bargain")).toHaveTextContent("с НДС 22 %");
    expect(screen.getByTestId("bargain")).not.toHaveTextContent("20 %");
  });

  it("отмеченный этап с другой ставкой выключает «С НДС» — по новому ответу", async () => {
    const user = userEvent.setup();
    server.use(
      http.get(SUMMARY_PATH, ({ request }) => {
        const offers = new URL(request.url).searchParams.getAll("offers");
        return HttpResponse.json(offers.includes("7003") ? stageSummaryNet() : sampleStageSummary);
      }),
    );
    renderSummary();
    await screen.findByRole("table");
    expect(vatButton("С НДС")).not.toHaveAttribute("aria-disabled");
    await user.click(screen.getByRole("checkbox", { name: "Этап 3" }));
    await waitFor(() => expect(vatButton("С НДС")).toHaveAttribute("aria-disabled", "true"));
    expect(offersInAddress()).toEqual(["7001", "7002", "7003", "7004"]);
    expect(address()).toHaveAttribute("data-navigation", "REPLACE");
  });

  it("пока новый ответ идёт, прежние цифры видны под слоем пересчёта", async () => {
    const user = userEvent.setup();
    renderSummary();
    await screen.findByRole("table");
    const held = holdRequests("get", SUMMARY_PATH);
    await user.click(screen.getByRole("checkbox", { name: "Этап 2" }));
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("row-total")).toHaveTextContent("180,00");
    held.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).toBeNull());
  });

  it("«Разбор КП» ведёт к КП нового выбора, пока ответ ещё прежний", async () => {
    const user = userEvent.setup();
    renderSummary();
    await screen.findByRole("table");
    const held = holdRequests("get", SUMMARY_PATH);
    await user.click(screen.getByRole("combobox", { name: "Участник" }));
    await user.click(await screen.findByRole("option", { name: "ООО Гамма" }));
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    const own = summaryCard().cells.find((c) => c.offer_id === 7202)!;
    const stageNo = summaryCard().rounds.find((r) => r.id === own.round_id)!.stage_no;
    expect(screen.getByRole("link", { name: `Разбор КП этапа ${stageNo}` })).toHaveAttribute(
      "href",
      `/tenders/300/rounds/${own.round_id}/our-price/offers/7202`,
    );
    held.release();
  });

  it("смена участника переписывает КП на все его КП со сметой", async () => {
    const user = userEvent.setup();
    renderSummary();
    await screen.findByRole("table");
    await user.click(screen.getByRole("combobox", { name: "Участник" }));
    await user.click(await screen.findByRole("option", { name: "ООО Гамма" }));
    await waitFor(() => expect(offersInAddress()).toEqual(["7201", "7202"]));
    expect(address()).toHaveAttribute("data-navigation", "REPLACE");
  });

  it.each([
    ["без ?offers", "/tenders/300/summary"],
    ["с одним КП", "/tenders/300/summary?offers=7001"],
  ])("%s: выбор и «Отметьте хотя бы два этапа», свод не запрашивается", async (_name, route) => {
    renderSummary(route);
    expect(await screen.findByText("Отметьте хотя бы два этапа")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Итог по этапам" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(summaryRequests).toEqual([]);
  });

  it("второй отмеченный этап собирает свод", async () => {
    const user = userEvent.setup();
    renderSummary("/tenders/300/summary?offers=7001");
    await user.click(await screen.findByRole("checkbox", { name: "Этап 2" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(summaryRequests).toHaveLength(1);
  });

  it("порядок и отбор статей живут в адресе", async () => {
    const user = userEvent.setup();
    renderSummary();
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: "По вкладу" }));
    await user.click(screen.getByRole("checkbox", { name: /Только изменившиеся \(2 из 2\)/ }));
    expect(address().textContent).toContain("order=contribution");
    expect(address().textContent).toContain("changed=1");
    expect(address()).toHaveAttribute("data-navigation", "REPLACE");
    await user.click(screen.getByRole("button", { name: "По порядку статей" }));
    await user.click(screen.getByRole("checkbox", { name: /Только изменившиеся/ }));
    expect(address().textContent).not.toMatch(/order=|changed=/);
  });

  it("порядок и отбор берутся из адреса", async () => {
    renderSummary(`${ALL}&order=contribution&changed=1`);
    await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "По вкладу" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("checkbox", { name: /Только изменившиеся/ })).toBeChecked();
  });

  it("переключатель «Без НДС» меняет суммы и пишется в адрес", async () => {
    const user = userEvent.setup();
    renderSummary();
    await screen.findByRole("table");
    await user.click(vatButton("Без НДС"));
    expect(address().textContent).toContain("vat=net");
    expect(screen.getByTestId("bargain")).toHaveTextContent("без НДС");
  });

  it("статья из вывода подсвечивается в таблице и получает фокус", async () => {
    const user = userEvent.setup();
    renderSummary();
    await screen.findByRole("table");
    await user.click(within(screen.getByTestId("movers-down")).getByRole("button", { name: "Фасадные работы" }));
    const row = screen.getByTestId("row-6");
    expect(row).toHaveAttribute("data-lit", "true");
    expect(row.contains(document.activeElement)).toBe(true);
  });

  it.each(REFUSALS)("отказ %s → причина и ссылка «К тендеру»", async (outcome, text) => {
    handlerState.stageSummaryOutcome = outcome as typeof handlerState.stageSummaryOutcome;
    renderSummary();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "К тендеру" })).toHaveAttribute("href", "/tenders/300");
  });

  it("карточка не загрузилась: повтор запрашивает её снова", async () => {
    const user = userEvent.setup();
    server.use(http.get("/api/v1/tenders/:id", () => HttpResponse.json({}, { status: 500 }), { once: true }));
    renderSummary();
    await user.click(await screen.findByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("«разнести» ведёт на карточку тендера с ?unallocated=<round_id> своей колонки", async () => {
    renderSummary();
    await screen.findByRole("table");
    const [first, second, third] = sampleStageSummary.columns.map((column) => column.round_id);
    expect(screen.getByTestId(`allocate-${first}`)).toHaveAttribute("href", `/tenders/300?unallocated=${first}`);
    expect(screen.getByTestId(`allocate-${second}`)).toHaveAttribute("href", `/tenders/300?unallocated=${second}`);
    expect(screen.queryByTestId(`allocate-${third}`)).toBeNull();
    expect(screen.getAllByRole("link", { name: "разнести" })).toHaveLength(2);
  });

  it("у участника без отмеченных КП в адресе берётся победитель", async () => {
    useCard({ ...summaryCard(), award: { package_id: 503 } as TenderCard["award"] });
    renderSummary("/tenders/300/summary");
    expect(await screen.findByRole("combobox", { name: "Участник" })).toHaveTextContent("ООО Гамма (победитель)");
  });

  it("участник без победителя — первый, из кого свод собирается", async () => {
    const card = summaryCard();
    card.cells = [summaryCell(3001, 501, 7001), ...card.cells.filter((cell) => cell.package_id !== 501)];
    useCard(card);
    renderSummary("/tenders/300/summary");
    expect(await screen.findByRole("combobox", { name: "Участник" })).toHaveTextContent("ООО Гамма");
  });
});

/** Ширину задаёт корневой блок на каждой ветке возврата; здесь проверяется только класс. */
describe("Ширина страницы — на каждой ветке возврата", () => {
  function pageRoot(container: HTMLElement): HTMLElement {
    // Среди прямых потомков: next-themes вставляет перед разметкой <script>, sonner после неё — <section>.
    const root = Array.from(container.children).find((el) => el.tagName === "DIV");
    expect(root).toBeDefined();
    return root as HTMLElement;
  }

  it("готовый свод", async () => {
    const { container } = renderSummary();
    await screen.findByRole("table");
    expect(pageRoot(container)).toHaveClass("container-wide");
  });

  it("загрузка: до ответа на месте свода скелет — в том же контейнере", () => {
    const { container } = renderSummary();
    expect(screen.queryByRole("table")).toBeNull();
    expect(pageRoot(container)).toHaveClass("container-wide");
  });

  it("выбор меньше двух этапов", async () => {
    const { container } = renderSummary("/tenders/300/summary");
    await screen.findByText("Отметьте хотя бы два этапа");
    expect(pageRoot(container)).toHaveClass("container-wide");
  });

  it.each(REFUSALS)("отказ %s", async (outcome, text) => {
    handlerState.stageSummaryOutcome = outcome as typeof handlerState.stageSummaryOutcome;
    const { container } = renderSummary();
    await screen.findByText(text);
    expect(pageRoot(container)).toHaveClass("container-wide");
  });
});
