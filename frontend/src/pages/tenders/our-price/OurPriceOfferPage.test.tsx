import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import userEvent from "@testing-library/user-event";
import { useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { handlerState } from "@/test/handlers";
import { holdRequests } from "@/test/hold";
import {
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  nodeTotalsFixture,
  ourPriceAnalogFixture,
  ourPriceLineFixture,
  ourPriceLineViewFixture,
  ourPriceOfferFixture,
  ourPriceSectionOfferFixture,
  sectionArticleFixture,
  sectionKindDefFixture,
  sectionWindowFixture,
  sectionKindFixture,
  sectionRestFixture,
  sectionTotalsFixture,
  ourPriceTreeOfferFixture,
  sampleTenderCard,
  workLineFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import { OUR_PRICE_POLL_MS } from "@/services/queries";
import type { MoneyPair, OurPriceLine, OurPriceOffer, TenderCard } from "@/types/domain";

import OurPriceOfferPage from "./OurPriceOfferPage";
import {
  ERROR_TITLE,
  errorLabel,
  TILE_LABEL,
  KP_FILE_BLOCKED_NOTE,
  KP_FILE_EXPORT_LABEL,
  KP_NOT_ADJUSTED_NOTE,
  LINE_STATE_LABEL,
  otherUnitsCaption,
  TABLE_WHOLE_KP,
  NO_INFLATION_CAPTION,
  PER_SQM_REASON_LABEL,
  PER_SQM_UNIT,
  PRICES_CAPTION_NET,
  PANEL_CLOSE_LABEL,
  PANEL_NEXT_LABEL,
  PANEL_PREV_LABEL,
  VAT_BASE_ASSIGN_LABEL,
  VAT_BASE_FIELD_LABEL,
  VAT_BASE_SAVE_LABEL,
  WAITING_ADMIN_LABEL,
} from "./ourPriceCopy";
import { ourPriceVolumeOfferFixture, volumeVerdictFixture, sectionHistoryFixture } from "@/test/fixtures";

const OFFER_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId";
const TENDER_PATH = "/api/v1/tenders/:id";
const STAGE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price`;
const ROUTE = `${STAGE}/offers/${OUR_PRICE_OFFER_ID}`;

const pair = (net: string, shown: string | null): MoneyPair => ({ net, shown });

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="loc">{location.pathname + location.search}</div>;
}

/** Карточка тендера с этапом 31: участники А (КП), Б (КП без сметы), В (КП); этап 32 — чужой. */
function tenderCard(): TenderCard {
  return {
    ...sampleTenderCard,
    id: OUR_PRICE_TENDER_ID,
    rounds: [
      { ...sampleTenderCard.rounds[0], id: OUR_PRICE_ROUND_ID, stage_no: 3 },
      { ...sampleTenderCard.rounds[0], id: 32, stage_no: 4 },
    ],
    participants: [
      { package_id: 501, contractor_id: 401, title: "Подрядчик А", inn: "1", no: 1, bargain: null, final: null },
      { package_id: 502, contractor_id: 402, title: "Подрядчик Б", inn: "2", no: 2, bargain: null, final: null },
      { package_id: 503, contractor_id: 403, title: "Подрядчик В", inn: "3", no: 3, bargain: null, final: null },
      { package_id: 504, contractor_id: 404, title: "Подрядчик Г", inn: "4", no: 4, bargain: null, final: null },
      { package_id: 505, contractor_id: 405, title: "Подрядчик Д", inn: "5", no: 5, bargain: null, final: null },
    ],
    // Ячейки чужого этапа стоят первыми: поиск ячейки без проверки этапа нашёл бы их.
    cells: [
      { round_id: 32, package_id: 501, offer_id: 7009, estimate_id: 9009, total_including_vat: "3.00", kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
      { round_id: 32, package_id: 504, offer_id: 7010, estimate_id: 9010, total_including_vat: "4.00", kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
      { round_id: OUR_PRICE_ROUND_ID, package_id: 501, offer_id: 7001, estimate_id: 9001, total_including_vat: "1.00", kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
      { round_id: OUR_PRICE_ROUND_ID, package_id: 502, offer_id: 7002, estimate_id: null, total_including_vat: null, kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
      { round_id: OUR_PRICE_ROUND_ID, package_id: 503, offer_id: 7003, estimate_id: 9003, total_including_vat: "2.00", kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
      { round_id: OUR_PRICE_ROUND_ID, package_id: 504, offer_id: null, estimate_id: null, total_including_vat: null, kp_total: null, vat_rate: null, rank: null, file_check: null, change: null },
    ],
  };
}

/** Три участника этапа: А (КП), Б (без сметы), В (КП). */
function withRoundOffers(base: OurPriceOffer = ourPriceOfferFixture()): OurPriceOffer {
  const [head] = base.round_offers;
  const current = {
    ...head,
    offer_id: OUR_PRICE_OFFER_ID,
    no: 1,
    rank: 2,
    contractor: { ...head.contractor, title: "Подрядчик А" },
  };
  const named = (title: string) => ({ ...current.contractor, title });
  return {
    ...base,
    round_offers: [
      current,
      { ...current, offer_id: 7002, no: 2, rank: null, contractor: named("Подрядчик Б"), state: "no_estimate", kp_total: null },
      { ...current, offer_id: 7003, no: 3, rank: 1, contractor: named("Подрядчик В"), kp_total: pair("210000000.00", "256200000.00") },
    ],
  };
}

const PAGE_ROUTES = [
  { path: "/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId", element: <OurPriceOfferPage /> },
  // Прочие адреса — уходы со страницы: пробник адреса остаётся виден.
  { path: "*", element: null },
];

function renderPage(search = "", options: { card?: boolean; role?: "admin" | "member" } = {}) {
  if (options.card !== false) server.use(http.get(TENDER_PATH, () => HttpResponse.json(tenderCard())));
  return renderWithProviders(
    <LocationProbe />,
    { routes: PAGE_ROUTES, initialRoute: ROUTE + search, initialUser: { id: 1, email: "u@example.com", role: options.role ?? "admin" } }
  );
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const offerRequests = () => handlerState.ourPriceRequests.filter((r) => r.kind === "offer");
const seriesParam = (index: number) => new URL(offerRequests()[index].url).searchParams.get("inflation_series_id");

async function loaded() {
  await screen.findByTestId("verdict-card");
}

/** Меню «Параметров цен» — под пилюлей страницы участника: открывается щелчком, закрыто — вне дерева. */
async function openMenu(which: "vat" | "inflation") {
  await userEvent.click(screen.getByTestId(`pill-${which}`));
  return screen.findByRole("dialog", { name: which === "vat" ? "НДС" : "Поправка на инфляцию" });
}

function line(id: number, article: number | null, overrides: Partial<OurPriceLine> = {}): OurPriceLine {
  return ourPriceLineFixture({
    position_item_id: id,
    article_id: article,
    category_id: article,
    title: `Работа ${id}`,
    ...overrides,
  });
}

/** Поля дерева ответа для набора строк: каждая статья — корень-лист, итоги — по числу строк. */
function treeFieldsOf(lines: OurPriceLine[]): Pick<OurPriceOffer, "categories" | "node_totals"> {
  const ids = [...new Set(lines.map((l) => l.category_id))];
  const totalsOf = (own: OurPriceLine[]) =>
    nodeTotalsFixture(own.length, own.filter((l) => l.state === "no_price").length);
  return {
    categories: ids
      .filter((id): id is number => id !== null)
      .map((id) => ({ id, parent_id: null, code: String(id), title: `Статья ${id}`, sort_order: id })),
    node_totals: {
      categories: Object.fromEntries(ids.map((id) => [String(id), totalsOf(lines.filter((l) => l.category_id === id))])),
      chapters: Object.fromEntries(
        ids.map((id) => [String(id), { "6000": totalsOf(lines.filter((l) => l.category_id === id)) }])
      ),
    },
  };
}

function offerWith(lines: OurPriceLine[], patch: Partial<OurPriceOffer> = {}): OurPriceOffer {
  return { ...ourPriceOfferFixture(), ...treeFieldsOf(lines), lines, ...patch };
}

function serve(offer: OurPriceOffer) {
  server.use(http.get(OFFER_PATH, () => HttpResponse.json(offer)));
}

const lineRows = () => document.querySelectorAll('[data-testid^="line-"]');
const lineIds = () =>
  [...lineRows()].map((row) => Number(row.getAttribute("data-testid")?.slice("line-".length))).sort((a, b) => a - b);

/** Восемь строк одной статьи: по две на «ниже», по одной на «дороже» и «в вилке», два расхождения единиц, две без сравнения. */
function filterLines(): OurPriceLine[] {
  // Сервер отдаёт «ниже» отрицательным (спека 4а §2.8): цена КП минус минимум ступени.
  const below = pair("-300.00", "-366.00");
  return [
    line(1, 11, { state: "comparable", position: "below", to_lowest: pair("-300.00", "-366.00"), over_lowest: pair("0.00", "0.00"), below }),
    line(2, 11, { state: "comparable", position: "above", to_lowest: pair("200.00", "244.00"), over_lowest: pair("200.00", "244.00"), below: null }),
    line(3, 11, { state: "comparable", position: "below", to_lowest: pair("-50.00", "-61.00"), over_lowest: pair("0.00", "0.00"), below }),
    line(4, 11, { state: "unit_mismatch", position: null, to_lowest: pair("900.00", "1098.00"), over_lowest: pair("900.00", "1098.00"), below }),
    line(5, 11, { state: "unit_mismatch", position: null, to_lowest: pair("-90.00", "-109.80"), over_lowest: pair("90.00", "109.80"), below }),
    line(6, 11, { state: "no_history", position: null, to_lowest: null, over_lowest: null, below: null, range: null, lowest: null, rung: null }),
    line(7, 11, { state: "no_variant", waiting_admin: true, position: null, to_lowest: null, over_lowest: null, below: null, range: null, lowest: null, rung: null }),
    line(8, 11, { state: "comparable", position: "in", to_lowest: pair("-10.00", "-12.20"), over_lowest: pair("0.00", "0.00"), below: null }),
  ];
}

function filterOffer(): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const participant = base.participants[0];
  return offerWith(filterLines(), {
    participants: [
      {
        ...participant,
        totals: {
          ...participant.totals!,
          below_lines: 2,
          unit_mismatch_lines: 2,
          not_comparable: {
            total: pair("8000.00", "9760.00"),
            by_state: {
              no_history: { lines: 1, amount: pair("5000.00", "6100.00") },
              no_variant: { lines: 1, amount: pair("3000.00", "3660.00") },
            },
          },
        },
      },
    ],
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("состояния экрана", () => {
  it("первая загрузка — скелет без чужих цифр, затем экран; корень — container-wide", async () => {
    const hold = holdRequests("get", OFFER_PATH);
    const { container } = renderPage();
    expect(container.querySelector(".container-wide .animate-pulse")).not.toBeNull();
    expect(screen.queryByTestId("verdict-card")).not.toBeInTheDocument();
    hold.release();
    await loaded();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    expect(container.querySelector(".container-wide [data-testid='round-header']")).not.toBeNull();
  });

  it.each([
    [404, errorLabel(404)],
    [500, errorLabel(500)],
  ])("ответ %i: подпись причины, без скелета; корень — container-wide", async (status, label) => {
    server.use(http.get(OFFER_PATH, () => HttpResponse.json({ detail: "x" }, { status })));
    const { container } = renderPage();
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    expect(screen.getByText(label).closest(".container-wide")).not.toBeNull();
  });

  it("шапка: участник, этап, дата, объект, класс и подпись цен", async () => {
    renderPage();
    await loaded();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("КП «Подрядчик А» против нашей цены");
    const header = screen.getByTestId("round-header");
    expect(header).toHaveTextContent("10.03.2026");
    expect(header).toHaveTextContent("Объект Т");
    expect(header).toHaveTextContent("Класс 2");
    expect(header).toHaveTextContent(PRICES_CAPTION_NET);
  });

  it("подзаголовок: «Этап N, дата» и площадь с разрядами; подписи крошки в нём нет", async () => {
    renderPage();
    await loaded();
    const header = screen.getByTestId("round-header");
    expect(header).toHaveTextContent("Этап 3, 10.03.2026 · объект Объект Т · 5 000,00 м² · класс Класс 2");
    expect(header).not.toHaveTextContent("этап 3: все участники");
  });
});

const stations = () => Array.from(screen.getByTestId("per-sqm-strip").querySelectorAll<HTMLElement>('[data-part="station"]'));
const stationTitles = () => stations().map((s) => s.title.replace(/\s/g, " ")).join("|");
const kpRing = () => within(screen.getByTestId("per-sqm-strip")).getByTestId("participant-badge");
const left = (el: HTMLElement) => parseFloat(el.style.left);

describe("путь и переключатель участников", () => {
  it("путь: тендер, этап со ссылкой назад с переключателями адреса, участник без ссылки", async () => {
    renderPage("?vat_mode=own&series=3&inflation=adjust&article=11");
    await loaded();
    const nav = screen.getByRole("navigation", { name: "Хлебные крошки" });
    expect(within(nav).getByRole("link", { name: "Тендеры" })).toHaveAttribute("href", "/tenders");
    expect(within(nav).getByRole("link", { name: "Тендер Т" })).toHaveAttribute("href", `/tenders/${OUR_PRICE_TENDER_ID}`);
    expect(within(nav).getByRole("link", { name: "этап 3: все участники" })).toHaveAttribute(
      "href",
      `${STAGE}?vat_mode=own&series=3&inflation=adjust`
    );
    expect(within(nav).queryByRole("link", { name: "Подрядчик А" })).not.toBeInTheDocument();
    expect(nav).toHaveTextContent("Подрядчик А");
  });

  it("возврат к этапу без переключателей — без хвоста адреса", async () => {
    renderPage();
    await loaded();
    const nav = screen.getByRole("navigation", { name: "Хлебные крошки" });
    expect(within(nav).getByRole("link", { name: "этап 3: все участники" })).toHaveAttribute("href", STAGE);
  });

  it("участники — из round_offers ответа: место и сумма этапа, текущий отмечен; карточка тендера не запрашивается", async () => {
    let cardRequests = 0;
    server.use(
      http.get(TENDER_PATH, () => {
        cardRequests += 1;
        return HttpResponse.json(tenderCard());
      })
    );
    serve(withRoundOffers());
    renderPage("?vat_mode=single&single_rate=22&series=3&inflation=adjust&article=11&line=5", { card: false });
    await loaded();
    const switcher = screen.getByTestId("participant-switcher");
    // Участник без сметы не показан; у оставшихся место из ответа и свой цвет.
    const badges = within(switcher).getAllByTestId("participant-badge");
    expect(badges.map((badge) => badge.querySelector("[aria-hidden]")?.textContent)).toEqual(["2", "1"]);
    expect(badges[0]).toHaveClass("bg-kp-1");
    expect(badges[1]).toHaveClass("bg-kp-3");
    expect(badges[0]).toHaveAttribute("title", "2-е место по цене из 2 на этапе 3");
    const other = within(switcher).getByRole("link", { name: /Подрядчик В/ });
    expect(other).toHaveAttribute("href", `${STAGE}/offers/7003?vat_mode=single&single_rate=22&series=3&inflation=adjust`);
    expect(other).toHaveTextContent("256 млн");
    expect(within(switcher).queryByText(/Подрядчик Б/)).not.toBeInTheDocument();
    expect(within(switcher).queryByRole("link", { name: /Подрядчик А/ })).not.toBeInTheDocument();
    expect(within(switcher).getByText("Подрядчик А").closest("[aria-current]")).not.toBeNull();
    expect(other).not.toHaveAttribute("aria-current");
    expect(cardRequests).toBe(0);
    expect(handlerState.ourPriceRequests.filter((r) => r.kind === "round")).toHaveLength(0);
  });

  it("смена участника сбрасывает отбор строк", async () => {
    serve(withRoundOffers(filterOffer()));
    renderPage("?article=11", { card: false });
    await loaded();
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(screen.getByTestId("tile-below_lowest")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(screen.getByTestId("participant-switcher")).getByRole("link", { name: /Подрядчик В/ }));
    await waitFor(() => expect(screen.getByTestId("tile-all")).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByTestId("tile-below_lowest")).toHaveAttribute("aria-pressed", "false");
  });

  it("суммы в переключателе — в показанном виде цен", async () => {
    serve(withRoundOffers());
    renderPage("?vat=net", { card: false });
    await loaded();
    const link = within(screen.getByTestId("participant-switcher")).getByRole("link", { name: /Подрядчик В/ });
    expect(link).toHaveTextContent("210 млн");
    expect(link).not.toHaveTextContent("256 млн");
  });

  it("у участника без суммы в переключателе — «нет суммы»", async () => {
    const offer = withRoundOffers();
    serve({ ...offer, round_offers: offer.round_offers.map((item) => ({ ...item, kp_total: null })) });
    renderPage("", { card: false });
    await loaded();
    expect(screen.getByTestId("participant-switcher")).toHaveTextContent("нет суммы");
  });

  it("карточка тендера недоступна — экран и переключатель участников на месте", async () => {
    server.use(http.get(TENDER_PATH, () => HttpResponse.json({ detail: "x" }, { status: 500 })));
    serve(withRoundOffers());
    renderPage("", { card: false });
    await loaded();
    expect(screen.getByTestId("participant-switcher")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  });

  it("в этапе единственное КП — переключателя нет: других участников нет", async () => {
    const offer = withRoundOffers();
    serve({ ...offer, round_offers: offer.round_offers.slice(0, 1) });
    renderPage("", { card: false });
    await loaded();
    expect(screen.queryByTestId("participant-switcher")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  });
});

describe("плитки-фильтры", () => {
  it("счётчики плиток равны totals ответа и числу строк под фильтром", async () => {
    const offer = filterOffer();
    serve(offer);
    renderPage("?article=11");
    await loaded();
    const totals = offer.participants[0].totals!;
    const notComparable = Object.values(totals.not_comparable.by_state).reduce((sum, row) => sum + row.lines, 0);

    const expected = { below_lowest: totals.below_lines, unit_mismatch: totals.unit_mismatch_lines, not_comparable: notComparable, above_lowest: 1 };
    for (const [filter, count] of Object.entries(expected)) {
      const tile = screen.getByTestId(`tile-${filter}`);
      expect(tile).toHaveAttribute("data-count", String(count));
      fireEvent.click(tile);
      expect(lineRows()).toHaveLength(count);
      fireEvent.click(tile);
    }
    expect(screen.getByTestId("tile-all")).toHaveAttribute("data-count", "8");
    expect(lineRows()).toHaveLength(8);
  });

  it("«дороже»: только сопоставимая строка с over_lowest > 0; over_lowest «0.00» и строки разных единиц не входят", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    expect(lineIds()).toEqual([2]);
  });

  it("«ниже всего, что платили»: сопоставимые с below; unit_mismatch с заполненным below не входят", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(lineIds()).toEqual([1, 3]);
  });

  it("«разные единицы учёта»: обе строки с to_lowest 900 и −90 — и ни в «дороже», ни в «ниже»", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("tile-unit_mismatch"));
    expect(lineIds()).toEqual([4, 5]);
    fireEvent.click(screen.getByTestId("tile-unit_mismatch"));
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    expect(lineIds()).not.toContain(4);
    expect(lineIds()).not.toContain(5);
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(lineIds()).not.toContain(4);
    expect(lineIds()).not.toContain(5);
  });

  it("«не с чем сравнить»: остальные не-сопоставимые, без разных единиц", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("tile-not_comparable"));
    expect(lineIds()).toEqual([6, 7]);
  });

  it("плитка нажата — aria-pressed; повторный щелчок и «Все строки» снимают фильтр", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    const above = screen.getByTestId("tile-above_lowest");
    const all = screen.getByTestId("tile-all");
    expect(all).toHaveAttribute("aria-pressed", "true");
    // Вкладка «Все строки» выбрана — состояние несёт aria-pressed, вид — стиль нажатой вкладки.
    expect(above).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(above);
    expect(above).toHaveAttribute("aria-pressed", "true");
    expect(all).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(above).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(all);
    expect(lineRows()).toHaveLength(8);
    expect(all).toHaveAttribute("aria-pressed", "true");
  });

  it("подписи плиток — названия фильтров; суммы плиток — из totals в выбранном виде", async () => {
    serve(filterOffer());
    renderPage("?vat_mode=own");
    await loaded();
    const tile = (name: string) => screen.getByTestId(`tile-${name}`);
    const full = (name: string) => tile(name).querySelector("b")!.title.replace(/\s/g, " ");
    expect(tile("above_lowest")).toHaveTextContent(TILE_LABEL.above_lowest);
    expect(tile("above_lowest")).toHaveTextContent("+146 тыс ₽");
    expect(full("above_lowest")).toBe("+146 400,00 ₽");
    expect(tile("below_lowest")).toHaveTextContent("−36,6 тыс ₽");
    expect(tile("below_lowest")).not.toHaveTextContent("+36,6");
    expect(full("unit_mismatch")).toBe("6 100,00 ₽");
    expect(full("not_comparable")).toBe("9 760,00 ₽");
    const menu = await openMenu("vat");
    fireEvent.click(within(menu).getByRole("button", { name: "Без НДС" }));
    await waitFor(() => expect(full("above_lowest")).toBe("+120 000,00 ₽"));
  });

  it("цена за м², процент к медиане и сумма «дороже на»; в виде «с НДС» — показанные цена и медиана", async () => {
    renderPage();
    await loaded();
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("110 000 ₽/м²");
    expect(screen.getByTestId("verdict-pct")).toHaveTextContent("+10,0 %");
    expect(screen.getByTestId("verdict-base")).toHaveTextContent("к нашему договору класса");
    expect(screen.getByTestId("strip-median-flag")).toHaveTextContent("100 000");
    const menu = await openMenu("vat");
    fireEvent.click(within(menu).getByRole("button", { name: "Своя ставка" }));
    await waitFor(() => expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("134 200 ₽/м²"));
    expect(screen.getByTestId("strip-median-flag")).toHaveTextContent("122 000");
  });

  it("процент к медиане: плюс — «delta-up», минус — «delta-down»; нет медианы — процента нет вовсе", async () => {
    const base = ourPriceOfferFixture();
    const withMedian = (pct: string | null, median = base.participants[0].class_median_per_sqm) => ({
      ...base,
      participants: [{ ...base.participants[0], class_median_pct: pct, class_median_per_sqm: median }],
    });
    serve(withMedian("-5.0"));
    const first = renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-pct")).toHaveTextContent("−5,0 %");
    expect(screen.getByTestId("verdict-pct")).toHaveClass("text-delta-down");
    first.unmount();
    serve(withMedian("5.0"));
    const second = renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-pct")).toHaveTextContent("+5,0 %");
    expect(screen.getByTestId("verdict-pct")).toHaveClass("text-delta-up");
    second.unmount();
    serve(withMedian(null, null));
    renderPage();
    await loaded();
    expect(screen.queryByTestId("verdict-pct")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-no-median")).toBeInTheDocument();
  });

  it("нет ₽/м² и нет причины — прочерк, а не пустая карточка", async () => {
    const base = ourPriceOfferFixture();
    serve({ ...base, participants: [{ ...base.participants[0], per_sqm: null, per_sqm_reason: null, class_median_pct: null }] });
    renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-reason")).toHaveTextContent("—");
  });

  const withoutPrice = (history: "points" | "empty"): OurPriceOffer => {
    const base = ourPriceOfferFixture();
    return {
      ...base,
      history: history === "empty" ? { ...base.history, contracts: [], per_sqm: [] } : base.history,
      participants: [
        { ...base.participants[0], state: "unknown_vat_base", per_sqm: null, per_sqm_reason: "unknown_vat_base", class_median_pct: null, totals: null },
      ],
    };
  };

  it("нет ₽/м² (база неизвестна): заголовок карточки — причина полем участника; линия по договорам истории без кольца КП", async () => {
    serve(withoutPrice("points"));
    renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-reason")).toHaveTextContent(capitalized(PER_SQM_REASON_LABEL.unknown_vat_base));
    expect(screen.getByTestId("per-sqm-strip")).toBeInTheDocument();
    expect(stations()).toHaveLength(1);
    expect(screen.queryByTestId("strip-me-flag")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-note")).toHaveTextContent("На весь объект — не посчитать");
  });

  it("нет ₽/м² и нет точек истории — шкалы нет", async () => {
    serve(withoutPrice("empty"));
    renderPage();
    await loaded();
    expect(screen.queryByTestId("per-sqm-strip")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-rank")).toHaveTextContent("Наших договоров этого вида работ в истории нет");
  });

  it("участник без базы: «Единая 20 %», затем «Без НДС» — карточка, шкала, таблица договоров и итоговая вилка статей печатают одно число договора класса; КП-черты нет (спека §2.6)", async () => {
    server.use(
      http.get(OFFER_PATH, ({ request }) => {
        handlerState.ourPriceRequests.push({ kind: "offer", url: request.url });
        const rate = new URL(request.url).searchParams.get("single_rate");
        const base = withoutPrice("points");
        // Нетто договора класса 118 072,57; в единой 20 % — 141 687,08.
        const classPair = { net: "118072.57", shown: rate === null ? null : "141687.08" };
        // Как отдаёт сервер (`_cell_of`): у КП без базы вилка класса в статьях и итоге есть только при единой ставке.
        const fork = rate === null ? null : { min: classPair, max: classPair };
        return HttpResponse.json({
          ...base,
          history: { ...base.history, shown_rate: rate, per_sqm: [{ contract_id: 101, ...classPair }] },
          participants: [{ ...base.participants[0], class_median_per_sqm: classPair }],
          articles: [{ ...base.articles[0], ours_class_per_sqm: fork }],
          total: { ...base.total, ours_class_per_sqm: fork },
        });
      })
    );
    renderPage("?vat_mode=single&single_rate=20");
    await waitFor(() => expect(stationTitles()).toContain("141 687"));
    // Единая 20 %: запрос несёт single_rate, одно число — в карточке, на линии, в таблице и в вилке.
    expect(new URL(offerRequests().at(-1)!.url).searchParams.get("single_rate")).toBe("20");
    expect(screen.getByTestId("strip-median-flag")).toHaveTextContent("141 687");
    expect(screen.queryByTestId("strip-me-flag")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("verdict-all-toggle"));
    expect(screen.getByTestId("all-row-101")).toHaveTextContent("141 687");
    expect(screen.getByTestId("art-fork-total")).toHaveTextContent("141 687");
    // «Без НДС»: запрос без single_rate, «нет» у вилки (shown пуст), нетто — на линии и в таблице.
    const menu = await openMenu("vat");
    fireEvent.click(within(menu).getByRole("button", { name: "Без НДС" }));
    await waitFor(() => expect(stationTitles()).toContain("118 073"));
    expect(new URL(offerRequests().at(-1)!.url).searchParams.has("single_rate")).toBe(false);
    expect(screen.getByTestId("strip-median-flag")).toHaveTextContent("118 073");
    expect(screen.getByTestId("all-row-101")).toHaveTextContent("118 073");
    expect(screen.getByTestId("art-fork-total")).toHaveTextContent(/^нет$/);
    expect(screen.queryByTestId("strip-me-flag")).not.toBeInTheDocument();
  });

  it("пустая история и известная цена КП — кольцо КП по центру линии, причины нет", async () => {
    const base = ourPriceOfferFixture();
    serve({ ...base, history: { ...base.history, contracts: [], per_sqm: [] } });
    renderPage();
    await loaded();
    expect(left(kpRing())).toBeCloseTo(50);
    expect(stations()).toHaveLength(0);
    expect(screen.queryByTestId("verdict-reason")).not.toBeInTheDocument();
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("110 000");
  });

  it("totals нет: плитки показывают прочерки в суммах, счётчики считаются по строкам, фильтр работает", async () => {
    const base = filterOffer();
    serve({ ...base, participants: [{ ...base.participants[0], totals: null }] });
    renderPage("?article=11");
    await loaded();
    expect(screen.getByTestId("tile-above_lowest")).toHaveTextContent("—");
    expect(screen.getByTestId("tile-below_lowest")).toHaveAttribute("data-count", "2");
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(lineIds()).toEqual([1, 3]);
  });
});

describe("блок «Почему не с чем сравнить»", () => {
  it("блока нет при «Все строки» и других плитках; есть при «Не с чем сравнить» после карточки вывода и плиток", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    expect(screen.queryByTestId("breakdown")).toBeNull();
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    expect(screen.queryByTestId("breakdown")).toBeNull();
    fireEvent.click(screen.getByTestId("tile-not_comparable"));
    const block = screen.getByTestId("breakdown");
    const card = screen.getByTestId("verdict-card");
    const tiles = screen.getByTestId("tile-not_comparable");
    expect(card.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tiles.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("повторное нажатие плитки и «Все строки» убирают блок; новое нажатие — без выбора и подсветки", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    const tile = screen.getByTestId("tile-not_comparable");
    fireEvent.click(tile);
    fireEvent.click(screen.getByTestId("reason-no_variant"));
    fireEvent.click(screen.getByTestId("seg-waiting"));
    expect(screen.getByTestId("reason-list")).toBeInTheDocument();

    fireEvent.click(tile);
    expect(screen.queryByTestId("breakdown")).toBeNull();
    fireEvent.click(tile);
    expect(screen.getByTestId("reason-no_variant")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("reason-list")).toBeNull();
    expect(screen.getByTestId("group-waiting")).toHaveAttribute("data-highlighted", "false");

    fireEvent.click(screen.getByTestId("reason-no_variant"));
    fireEvent.click(screen.getByTestId("tile-all"));
    expect(screen.queryByTestId("breakdown")).toBeNull();
    fireEvent.click(tile);
    expect(screen.getByTestId("reason-no_variant")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("reason-list")).toBeNull();
  });

  it("строка списка причины открывает ту же панель, что и таблица; ссылки каталога — только admin", async () => {
    serve(filterOffer());
    const view = renderPage("?article=11", { role: "admin" });
    await loaded();
    fireEvent.click(screen.getByTestId("tile-not_comparable"));
    expect(screen.getByTestId("link-queue-waiting")).toHaveAttribute("href", "/families?tab=suggestions");
    fireEvent.click(screen.getByTestId("reason-no_variant"));
    fireEvent.click(screen.getByTestId("family-none"));
    fireEvent.click(screen.getByTestId("variant-none-none"));
    const row = screen.getAllByTestId(/^bline-/)[0];
    const id = row.getAttribute("data-testid")!.replace("bline-", "");
    fireEvent.click(row.querySelector("button") as HTMLElement);
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", id);
    view.unmount();

    serve(filterOffer());
    renderPage("?article=11", { role: "member" });
    await loaded();
    fireEvent.click(screen.getByTestId("tile-not_comparable"));
    expect(screen.getByTestId("group-waiting")).toBeInTheDocument();
    expect(screen.queryByTestId("link-queue-waiting")).toBeNull();
  });
});

describe("линия договоров в выводе", () => {
  const withHistory = (history: Partial<OurPriceOffer["history"]>): OurPriceOffer => {
    const base = ourPriceOfferFixture();
    return { ...base, history: { ...base.history, ...history } };
  };

  it("станция — у договора с ₽/м²: класс объекта крупнее; договор без ₽/м² не стоит; цена КП подписана", async () => {
    const base = ourPriceOfferFixture();
    serve(
      withHistory({
        contracts: [
          { ...base.history.contracts[0], id: 101 },
          { ...base.history.contracts[0], id: 102, rate_class: { id: 3, title: "Класс 3" }, object_title: "Объект З" },
          { ...base.history.contracts[0], id: 103 },
        ],
        per_sqm: [
          { contract_id: 101, net: "100000", shown: null, whole: { net: "5000000000", shown: null }, kp_pct: "10.0" },
          { contract_id: 102, net: "80000", shown: null, whole: null, kp_pct: null },
        ],
      })
    );
    renderPage();
    await loaded();
    expect(stations()).toHaveLength(2);
    expect(stations().filter((s) => s.dataset.same === "true")).toHaveLength(1);
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("КП 110 000 ₽/м²");
    // Договоры — в таблице «Все договоры», каждый со своей ценой; договор без ₽/м² в ней не стоит.
    fireEvent.click(screen.getByTestId("verdict-all-toggle"));
    expect(screen.getByTestId("all-row-101")).toHaveTextContent("100 000");
    expect(screen.getByTestId("all-row-102")).toHaveTextContent("Объект З");
    expect(screen.queryByTestId("all-row-103")).not.toBeInTheDocument();
    // «На эту площадь» и «КП к договору» — из ответа; без площади ячейки пусты.
    expect(screen.getByTestId("all-row-101-whole")).toHaveTextContent("5,00 млрд");
    expect(screen.getByTestId("all-row-101-pct")).toHaveTextContent("+10,0 %");
    expect(screen.getByTestId("all-row-101-pct")).toHaveClass("text-delta-up");
    expect(screen.getByTestId("all-row-102-whole")).toBeEmptyDOMElement();
    expect(screen.getByTestId("all-row-102-pct")).toBeEmptyDOMElement();
    // Станция «Это КП» — цветом участника.
    expect(screen.getByTestId("all-row-me").querySelector("i")).toHaveClass("border-kp-1");
  });

  it("положение — доли оси, не NaN: КП правее более дешёвого договора и внутри линии", async () => {
    serve(withHistory({ per_sqm: [{ contract_id: 101, net: "100000", shown: null }] }));
    renderPage();
    await loaded();
    expect(left(stations()[0])).toBeGreaterThan(0);
    expect(left(kpRing())).toBeGreaterThan(left(stations()[0]));
    expect(left(kpRing())).toBeLessThan(100);
  });

  it("КП дешевле всех договоров: кольцо КП левее станции договора", async () => {
    serve(withHistory({ per_sqm: [{ contract_id: 101, net: "120000", shown: null }] }));
    renderPage();
    await loaded();
    expect(left(kpRing())).toBeLessThan(left(stations()[0]));
    expect(left(kpRing())).toBeGreaterThan(0);
  });

  it("общая ставка известна, но показ в нетто: подписи в нетто", async () => {
    serve(withHistory({ shown_rate: "22.00", per_sqm: [{ contract_id: 101, net: "100000", shown: "122000" }] }));
    renderPage();
    await loaded();
    expect(stationTitles()).toContain("100 000");
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("110 000");
  });

  it("все значения равны — всё по центру, без деления на ноль; ранг «вровень», а не «ниже всех»", async () => {
    serve(withHistory({ per_sqm: [{ contract_id: 101, net: "110000", shown: null }] }));
    renderPage();
    await loaded();
    expect(left(stations()[0])).toBeCloseTo(50);
    expect(left(kpRing())).toBeCloseTo(50);
    expect(screen.getByTestId("verdict-rank")).toHaveTextContent("КП вровень с 1 из 1");
    expect(screen.getByTestId("verdict-rank")).not.toHaveTextContent("ниже всех");
  });

  it("shown_rate пуст при ?vat=shown: у договоров нет значения «с НДС» — станций нет, КП в показанном виде", async () => {
    serve(withHistory({ shown_rate: null, per_sqm: [{ contract_id: 101, net: "100000", shown: null }] }));
    renderPage("?vat=shown");
    await loaded();
    expect(stations()).toHaveLength(0);
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("134 200");
  });

  it("общая ставка известна: при ?vat=shown подписи в показанном виде", async () => {
    serve(withHistory({ shown_rate: "22.00", per_sqm: [{ contract_id: 101, net: "100000", shown: "122000" }] }));
    renderPage("?vat=shown");
    await loaded();
    expect(stationTitles()).toContain("122 000");
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("134 200");
  });
});

describe("таблица статей", () => {
  function threeArticles(): OurPriceOffer {
    const base = ourPriceOfferFixture();
    const head = base.articles[0];
    const noTotals = { ...head.lines_totals! };
    return offerWith(
      [
        line(1, 11),
        line(2, 11),
        line(3, 12),
        line(4, null),
      ],
      {
        articles: [
          {
            ...head,
            work_category_id: 11,
            code: "01",
            title: "Статья 1",
            lines_totals: { ...noTotals, over_lowest: pair("120000.00", "146400.00"), below: pair("-30000.00", "-36600.00") },
          },
          {
            ...head,
            work_category_id: 12,
            code: "02",
            title: "Статья 2",
            per_sqm: null,
            whole: null,
            ours_class_per_sqm: null,
            lines_totals: { ...noTotals, over_lowest: pair("60000.00", "73200.00"), below: pair("-90000.00", "-109800.00") },
          },
          {
            ...head,
            work_category_id: null,
            code: null,
            title: "Нераспределённое",
            lines_totals: { ...noTotals, over_lowest: null, below: null },
          },
        ],
      }
    );
  }

  it("свёрнуто по умолчанию: ни одной строки в DOM; щелчок раскрывает и сворачивает статью", async () => {
    serve(threeArticles());
    renderPage();
    await loaded();
    expect(lineRows()).toHaveLength(0);
    const toggle = screen.getByTestId("article-toggle-11");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(lineIds()).toEqual([1, 2]);
    fireEvent.click(toggle);
    expect(lineRows()).toHaveLength(0);
  });

  it("раскрытые статьи не мешают друг другу: строки — каждой своей", async () => {
    serve(threeArticles());
    renderPage();
    await loaded();
    fireEvent.click(screen.getByTestId("article-toggle-12"));
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    expect(lineIds()).toEqual([1, 2, 3]);
  });

  it("?article=<id> раскрывает эту статью при входе, остальные свёрнуты", async () => {
    serve(threeArticles());
    renderPage("?article=12");
    await loaded();
    expect(lineIds()).toEqual([3]);
    expect(screen.getByTestId("article-toggle-12")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("article-toggle-11")).toHaveAttribute("aria-expanded", "false");
  });

  it("?article=unallocated раскрывает «Нераспределённое» — статью без id", async () => {
    serve(threeArticles());
    renderPage("?article=unallocated");
    await loaded();
    expect(lineIds()).toEqual([4]);
  });

  it("?article= с чужим значением ничего не раскрывает", async () => {
    serve(threeArticles());
    renderPage("?article=999");
    await loaded();
    expect(lineRows()).toHaveLength(0);
  });

  it("?article=11abc — не 11", async () => {
    serve(threeArticles());
    renderPage("?article=11abc");
    await loaded();
    expect(lineRows()).toHaveLength(0);
  });

  it("1 831 строка: свёрнутые статьи строк не монтируют, раскрытая — только свои", async () => {
    const lines: OurPriceLine[] = [];
    for (let i = 1; i <= 1831; i++) lines.push(line(i, i <= 600 ? 11 : i <= 1200 ? 12 : null));
    serve({ ...threeArticles(), lines });
    renderPage();
    await loaded();
    expect(lineRows()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    expect(lineRows()).toHaveLength(600);
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    fireEvent.click(screen.getByTestId("article-toggle-unallocated"));
    expect(lineRows()).toHaveLength(631);
  }, 30000);

  it("число строк на плитке — с разрядами", async () => {
    const lines: OurPriceLine[] = [];
    for (let i = 1; i <= 1234; i++) lines.push(line(i, 11, { position: "below", below: pair("-1.00", "-1.22") }));
    serve({ ...threeArticles(), lines });
    renderPage();
    await loaded();
    expect(screen.getByTestId("tile-below_lowest")).toHaveTextContent("1 234");
    expect(screen.getByTestId("tile-all")).toHaveAttribute("data-count", "1234");
  }, 30000);

  it("статья без строк под фильтром: подпись вместо пустой таблицы", async () => {
    serve(threeArticles());
    renderPage("?article=12");
    await loaded();
    fireEvent.click(screen.getByTestId("tile-unit_mismatch"));
    expect(lineRows()).toHaveLength(0);
    expect(screen.getByTestId("lines-empty")).toBeInTheDocument();
  });

  it("значения строки статьи: ₽/м², вилка, «целиком», суммы по строкам, пустое — «нет»", async () => {
    serve(threeArticles());
    renderPage();
    await loaded();
    expect(screen.getByTestId("art-persqm-11")).toHaveTextContent("110 000");
    expect(screen.getByTestId("art-fork-11")).toHaveTextContent("90 000 – 130 000");
    expect(screen.getByTestId("art-whole-11")).toHaveTextContent("+500 000,00 ₽");
    expect(screen.getByTestId("art-above-11")).toHaveTextContent("+120 тыс");
    expect(screen.getByTestId("art-below-11")).toHaveTextContent("−30,0 тыс");
    expect(screen.getByTestId("art-below-11")).not.toHaveTextContent("+30,0");
    expect(screen.getByTestId("art-persqm-12")).toHaveTextContent("нет");
    expect(screen.getByTestId("art-fork-12")).toHaveTextContent("нет");
    expect(screen.getByTestId("art-whole-12")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("art-above-unallocated")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("art-below-unallocated")).toHaveTextContent(/^$/);
  });

  it("«статья целиком»: тон и data-sign — по знаку собственной суммы ячейки; ноль и прочерк — без тона", async () => {
    const base = ourPriceOfferFixture();
    const head = base.articles[0];
    const article = (id: number, whole: MoneyPair | null) => ({ ...head, work_category_id: id, title: `Статья ${id}`, whole });
    serve(
      offerWith([line(1, 11), line(2, 12), line(3, 13), line(4, 14)], {
        total: { ...base.total, whole: pair("-700.00", "-854.00") },
        articles: [
          article(11, pair("500000.00", "610000.00")),
          article(12, pair("-500000.00", "-610000.00")),
          article(13, pair("0.00", "0.00")),
          article(14, null),
        ],
      })
    );
    renderPage();
    await loaded();
    const cell = (key: string) => screen.getByTestId(`art-whole-${key}`);
    expect(cell("11")).toHaveAttribute("data-sign", "1");
    expect(cell("11")).toHaveClass("text-delta-up");
    expect(cell("12")).toHaveAttribute("data-sign", "-1");
    expect(cell("12")).toHaveClass("text-delta-down");
    for (const key of ["13", "14"]) {
      expect(cell(key)).toHaveAttribute("data-sign", "0");
      expect(cell(key)).not.toHaveClass("text-delta-up");
      expect(cell(key)).not.toHaveClass("text-delta-down");
    }
    // Итоговая строка — по своей сумме, у неё общая ячейка с таблицей статей.
    expect(cell("total")).toHaveAttribute("data-sign", "-1");
    expect(cell("total")).toHaveClass("text-delta-down");
  });

  it("процент к медиане отрицательный, сумма на весь объект положительная: у суммы и итоговой ячейки свой знак, у процента свой", async () => {
    const base = ourPriceOfferFixture();
    const contracts = [base.history.contracts[0], { ...base.history.contracts[0], id: 103 }];
    serve({
      ...base,
      history: { ...base.history, contracts, per_sqm: [...base.history.per_sqm, { contract_id: 103, net: "105000", shown: null }] },
      participants: [{ ...base.participants[0], class_median_pct: "-5.0" }],
    });
    renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-pct")).toHaveAttribute("data-sign", "-1");
    expect(screen.getByTestId("verdict-pct")).toHaveClass("text-delta-down");
    for (const el of [screen.getByTestId("verdict-whole"), screen.getByTestId("art-whole-total")]) {
      expect(el).toHaveAttribute("data-sign", "1");
      expect(el).toHaveClass("text-delta-up");
      expect(el).not.toHaveClass("text-delta-down");
    }
  });

  it("нет строк в категории — пусто, а не «0»; есть строки с нулевой суммой — ноль", async () => {
    const base = ourPriceOfferFixture();
    const head = base.articles[0];
    const zero = pair("0.00", "0.00");
    const totals = { ...head.lines_totals! };
    const inLine = { position: "in" as const, over_lowest: zero, below: null };
    serve(
      offerWith([line(1, 11, inLine), line(2, 12, { ...inLine, over_lowest: pair("5.00", "6.10") })], {
        articles: [
          { ...head, work_category_id: 11, title: "Статья 1", lines_totals: { ...totals, over_lowest: zero, below: zero, below_lines: 0 } },
          { ...head, work_category_id: 12, title: "Статья 2", lines_totals: { ...totals, over_lowest: zero, below: zero, below_lines: 1 } },
        ],
      })
    );
    renderPage();
    await loaded();
    expect(screen.getByTestId("art-above-11")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("art-below-11")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("art-above-12")).toHaveTextContent(/^0$/);
    expect(screen.getByTestId("art-below-12")).toHaveTextContent(/^0$/);
  });

  it("не с чем сравнить и разные единицы — в одной ячейке: сумма и ⚠ с числом строк", async () => {
    serve(threeArticles());
    renderPage();
    await loaded();
    const none = screen.getByTestId("art-none-11");
    expect(none).toHaveTextContent("8,00 тыс");
    expect(none).toHaveTextContent(otherUnitsCaption(1));
  });

  it("отрезок «наша цена → КП» статьи — по проценту статьи целиком; без сравнения — пунктир", async () => {
    const offer = threeArticles();
    offer.articles[1] = { ...offer.articles[1], whole_pct: null };
    serve(offer);
    renderPage();
    await loaded();
    const track = (key: string) => screen.getByTestId(`article-${key}`).querySelector('[data-part="no-track"]');
    expect(screen.getByTestId("art-pct-11")).toHaveTextContent("+22,2 %");
    expect(track("11")).toBeNull();
    expect(track("12")).not.toBeNull();
  });

  it("строка ступени получает класс объекта тендера", async () => {
    renderPage("?article=11");
    await loaded();
    expect(screen.getByTestId("rung-5001")).toHaveTextContent("вариант · Класс 2 · 3 дог.");
  });

  it("новый ?article= на том же участнике раскрывает новую статью, прежняя сворачивается", async () => {
    function GoTo({ to }: { to: string }) {
      const navigate = useNavigate();
      return (
        <button type="button" data-testid="go" onClick={() => navigate(to)}>
          go
        </button>
      );
    }
    serve(threeArticles());
    server.use(http.get(TENDER_PATH, () => HttpResponse.json(tenderCard())));
    renderWithProviders(
      <GoTo to={`${ROUTE}?article=12`} />,
      { routes: PAGE_ROUTES, initialRoute: `${ROUTE}?article=11` }
    );
    await loaded();
    expect(lineIds()).toEqual([1, 2]);
    fireEvent.click(screen.getByTestId("go"));
    await waitFor(() => expect(lineIds()).toEqual([3]));
  });

  it("итоговая строка не раскрывается и стоит первой", async () => {
    serve(threeArticles());
    renderPage();
    await loaded();
    const total = screen.getByTestId("article-total");
    expect(total).toHaveTextContent(TABLE_WHOLE_KP);
    expect(within(total).queryByRole("button")).not.toBeInTheDocument();
    const rows = screen.getAllByTestId(/^article-(total|\d+|unallocated)$/);
    expect(rows[0]).toBe(total);
  });

  it("разные единицы: подпись только при ненулевом числе строк", async () => {
    const offer = threeArticles();
    offer.articles[1] = { ...offer.articles[1], lines_totals: { ...offer.articles[1].lines_totals!, unit_mismatch_lines: 0 } };
    serve(offer);
    renderPage();
    await loaded();
    expect(screen.getByTestId("art-none-11")).toHaveTextContent(otherUnitsCaption(1));
    expect(screen.getByTestId("art-none-12")).not.toHaveTextContent("в других единицах");
    expect(screen.getByTestId("art-none-12")).toHaveTextContent("8,00 тыс");
  });

  it("у статьи нет сумм по строкам (lines_totals = null): колонки сумм пусты", async () => {
    const offer = threeArticles();
    offer.articles[2] = { ...offer.articles[2], lines_totals: null };
    serve(offer);
    renderPage();
    await loaded();
    for (const col of ["above", "below", "none"]) {
      expect(screen.getByTestId(`art-${col}-unallocated`)).toHaveTextContent(/^$/);
    }
  });

  it("ни у одной статьи нет сумм по строкам — колонки разницы пусты у всех", async () => {
    const offer = threeArticles();
    serve({ ...offer, articles: offer.articles.map((a) => ({ ...a, lines_totals: null })) });
    renderPage();
    await loaded();
    for (const id of ["11", "12", "unallocated"]) {
      for (const col of ["above", "below", "none"]) expect(screen.getByTestId(`art-${col}-${id}`)).toHaveTextContent(/^$/);
    }
  });

  it("суммы по строкам нулевые: «не сравнено» не печатает нуль, «дороже» без строк пусто", async () => {
    const offer = threeArticles();
    const zero = (a: OurPriceOffer["articles"][number]) => ({
      ...a,
      lines_totals: {
        ...a.lines_totals!,
        over_lowest: pair("0.00", "0.00"),
        below: pair("0.00", "0.00"),
        below_lines: 0,
        unit_mismatch_lines: 0,
        not_comparable: { total: pair("0.00", "0.00"), by_state: {} },
      },
    });
    serve({ ...offer, lines: offer.lines.map((l) => ({ ...l, position: null, over_lowest: null })), articles: offer.articles.map(zero) });
    renderPage();
    await loaded();
    for (const col of ["above", "below", "none"]) expect(screen.getByTestId(`art-${col}-11`)).toHaveTextContent(/^$/);
  });

  it("раскрытая статья без единой строки в ответе: подпись, а не ошибка", async () => {
    const offer = threeArticles();
    serve({ ...offer, articles: [...offer.articles, { ...offer.articles[0], work_category_id: 13, title: "Статья 3" }] });
    renderPage("?article=13");
    await loaded();
    expect(screen.getByTestId("lines-empty")).toBeInTheDocument();
  });
});

describe("НДС и ИПЦ", () => {
  it("при включённом ряде подпись шапки говорит, что КП не приводится", async () => {
    renderPage("?inflation=3&article=11");
    await loaded();
    const header = screen.getByTestId("round-header");
    await waitFor(() => expect(header).toHaveTextContent(KP_NOT_ADJUSTED_NOTE));
    expect(header).toHaveTextContent("Цены приведены к марту 2026 по ряду «Ряд А»; ");
  });

  it("без ряда пояснения про КП нет", async () => {
    renderPage();
    await loaded();
    expect(screen.getByTestId("round-header")).not.toHaveTextContent(KP_NOT_ADJUSTED_NOTE);
  });
  it("переключатель НДС — без запроса: цифры строки берутся из shown", async () => {
    renderPage("?article=11");
    await loaded();
    expect(offerRequests()).toHaveLength(1);
    expect(screen.getByTestId("to-ours-5001").title.replace(/\s/g, " ")).toBe("+20 000,00 ₽");
    const menu = await openMenu("vat");
    fireEvent.click(within(menu).getByRole("button", { name: "Своя ставка" }));
    await waitFor(() => expect(screen.getByTestId("to-ours-5001").title.replace(/\s/g, " ")).toBe("+24 400,00 ₽"));
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=own");
    expect(screen.getByTestId("loc")).toHaveTextContent("article=11");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(offerRequests()).toHaveLength(1);
  });

  it("amendment_date_missing при прямом заходе: номинальные цифры вторым запросом, баннер, «цены без приведения»", async () => {
    handlerState.ourPriceRefusal = "amendment_date_missing";
    renderPage("?inflation=3&article=11");
    await loaded();
    expect(offerRequests()).toHaveLength(2);
    expect(seriesParam(0)).toBe("3");
    expect(seriesParam(1)).toBeNull();
    expect(screen.getByTestId("inflation-refusal")).toHaveTextContent("У допсоглашения договора 1 нет даты подготовки сметы.");
    expect(screen.getByTestId("round-header")).toHaveTextContent(NO_INFLATION_CAPTION);
    expect(screen.getByTestId("loc")).toHaveTextContent("series=3&inflation=adjust");
    expect(screen.getByTestId("to-ours-5001").title.replace(/\s/g, " ")).toBe("+20 000,00 ₽");
    // Критерий 9а: после отказа ИПЦ «В ценах» — всё тот же round.target_month номинального ответа.
    const menu = await openMenu("inflation");
    expect((within(menu).getByLabelText("В ценах") as HTMLInputElement).value).toBe("2026-03");
    expect(within(menu).getByLabelText("В ценах")).toBeDisabled();
    expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "refused");
  });

  it("missing_inflation_years: баннер называет выбранный ряд; закрытие диалога ряда перезапрашивает разбор", async () => {
    handlerState.ourPriceRefusal = "missing_inflation_years";
    renderPage("?inflation=3");
    await loaded();
    const banner = screen.getByTestId("inflation-refusal");
    await waitFor(() => expect(banner).toHaveTextContent("Выбран ряд «Ряд 2024 года, выведен из обращения»"));
    const before = offerRequests().filter((r) => new URL(r.url).searchParams.get("inflation_series_id") === "3").length;
    await userEvent.click(within(banner).getByRole("button"));
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(
        offerRequests().filter((r) => new URL(r.url).searchParams.get("inflation_series_id") === "3").length
      ).toBeGreaterThan(before)
    );
  });

  it("база участника неизвестна, у этапа базы есть: «Своя ставка» недоступна с подсказкой, «Единая» и «Без НДС» доступны; ?vat=shown показан как «Без НДС»", async () => {
    const base = ourPriceOfferFixture();
    serve({ ...base, participants: [{ ...base.participants[0], vat_rate: null }] });
    renderPage("?vat=shown&article=11");
    await loaded();
    const menu = await openMenu("vat");
    const own = within(menu).getByRole("button", { name: "Своя ставка" });
    expect(own).toBeDisabled();
    expect(own).toHaveAttribute("title", "База НДС КП неизвестна");
    expect(within(menu).getByRole("button", { name: "Единая" })).not.toBeDisabled();
    expect(within(menu).getByRole("button", { name: "Без НДС" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("to-ours-5001").title.replace(/\s/g, " ")).toBe("+20 000,00 ₽");
    expect(screen.getByTestId("round-header")).toHaveTextContent(PRICES_CAPTION_NET);
  });

  it("rates == []: «Своя ставка» и «Единая» недоступны, vat_mode=single показан «Без НДС», запроса с single_rate нет (Review Focus 2)", async () => {
    server.use(
      http.get(OFFER_PATH, ({ request }) => {
        handlerState.ourPriceRequests.push({ kind: "offer", url: request.url });
        return HttpResponse.json(ourPriceOfferFixture({ rates: [] }));
      })
    );
    renderPage("?vat_mode=single&single_rate=20&article=11");
    await loaded();
    const menu = await openMenu("vat");
    expect(within(menu).getByRole("button", { name: "Своя ставка" })).toBeDisabled();
    expect(within(menu).getByRole("button", { name: "Единая" })).toBeDisabled();
    expect(within(menu).getByRole("button", { name: "Без НДС" })).toHaveAttribute("aria-pressed", "true");
    expect(offerRequests().every((r) => !new URL(r.url).searchParams.has("single_rate"))).toBe(true);
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=single&single_rate=20");
  });

  it("«Единая 20 %»: запрос single_rate=20, цифры и подпись цен в 20 %, у участника с базой — подпись «единая ставка»", async () => {
    renderPage("?vat_mode=single&single_rate=20&article=11");
    await waitFor(() => expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("132 000"));
    expect(offerRequests().map((r) => new URL(r.url).searchParams.get("single_rate"))).toEqual([null, "20"]);
    expect(screen.getByTestId("round-header")).toHaveTextContent("Цены с НДС 20 % — единая ставка");
  });

  it("«Параметры цен» на странице участника — две пилюли с меню, а не открытая карточка; меню открываются по щелчку", async () => {
    renderPage("?inflation=3");
    await loaded();
    const region = screen.getByRole("region", { name: "Параметры цен" });
    expect(within(region).getByTestId("pill-vat")).toHaveTextContent("Без НДС");
    await waitFor(() => expect(screen.getByTestId("pill-inflation")).toHaveTextContent("Приведено к марту 2026"));
    expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "adjusted");
    // Закрытое меню не в дереве: ни «Режим НДС», ни рамки «Поправка на инфляцию» на странице нет.
    expect(screen.queryByRole("group", { name: "Режим НДС" })).not.toBeInTheDocument();
    expect(screen.queryByText("Поправка на инфляцию")).not.toBeInTheDocument();
    const menu = await openMenu("vat");
    expect(within(menu).getByRole("group", { name: "Режим НДС" })).toBeInTheDocument();
    expect(screen.getByTestId("prices-caption")).toHaveTextContent("Цены без НДС");
  });

  it("«Своя ставка»: «Цены с НДС 22 % — ставка КП»", async () => {
    renderPage("?vat_mode=own&article=11");
    await loaded();
    expect(screen.getByTestId("prices-caption")).toHaveTextContent("Цены с НДС 22 % — ставка КП");
  });

  it("поле «В ценах» — round.target_month в «Номинале» и после «Привести» (критерий 9а)", async () => {
    renderPage("?article=11");
    await loaded();
    const menu = await openMenu("inflation");
    const month = () => within(menu).getByLabelText("В ценах") as HTMLInputElement;
    expect(month().value).toBe("2026-03");
    expect(month()).toBeDisabled();
    fireEvent.click(within(menu).getByRole("button", { name: "Привести" }));
    await waitFor(() => expect(screen.getByTestId("round-header")).toHaveTextContent("Цены приведены к марту 2026"));
    expect(month().value).toBe("2026-03");
  });

  it("с рядом: подпись приведения из ответа", async () => {
    renderPage("?inflation=3");
    await loaded();
    expect(screen.getByTestId("round-header")).toHaveTextContent("Цены приведены к марту 2026");
  });

  it("смена ряда: серый слой поверх прежних цифр, пока идёт запрос", async () => {
    renderPage();
    await loaded();
    const shownSum = screen.getByTestId("verdict-kp").textContent;
    const menu = await openMenu("inflation");
    const toggle = within(menu).getByRole("button", { name: "Привести" });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    const hold = holdRequests("get", OFFER_PATH);
    fireEvent.click(toggle);
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("verdict-kp")).toHaveTextContent(shownSum!);
    hold.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });
});

describe("пилюли «Параметров цен» называют показанные цифры", () => {
  it("смена НДС: пока ответа нет, пилюля и подпись цен называют прежний режим, меню — уже новый; после ответа — новый везде", async () => {
    renderPage("?vat_mode=own");
    await loaded();
    expect(screen.getByTestId("pill-vat")).toHaveTextContent("НДС: своя ставка");
    expect(screen.getByTestId("prices-caption")).toHaveTextContent("Цены с НДС 22 % — ставка КП");
    const menu = await openMenu("vat");
    const hold = holdRequests("get", OFFER_PATH);
    fireEvent.click(within(menu).getByRole("button", { name: "Единая" }));
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    // Запрошено новое, показано прежнее: пилюля не расходится с подписью и таблицей под слоем.
    expect(screen.getByTestId("pill-vat")).toHaveTextContent("НДС: своя ставка");
    expect(screen.getByTestId("prices-caption")).toHaveTextContent("ставка КП");
    // Внутри меню выбор уже новый.
    expect(within(menu).getByRole("button", { name: "Единая" })).toHaveAttribute("aria-pressed", "true");
    expect(within(menu).getByRole("button", { name: "Своя ставка" })).toHaveAttribute("aria-pressed", "false");
    hold.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(screen.getByTestId("pill-vat")).toHaveTextContent(/НДС: единая 22\s%/);
    expect(screen.getByTestId("prices-caption")).toHaveTextContent("единая ставка");
  });

  it("смена приведения: пока ответа нет, пилюля остаётся «Номинал» и подпись «без приведения», меню — «Привести» нажато; после ответа — «Приведено»", async () => {
    renderPage();
    await loaded();
    expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "plain");
    const menu = await openMenu("inflation");
    const toggle = within(menu).getByRole("button", { name: "Привести" });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    const hold = holdRequests("get", OFFER_PATH);
    fireEvent.click(toggle);
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "plain");
    expect(screen.getByTestId("pill-inflation")).toHaveTextContent("Номинал");
    expect(screen.getByTestId("prices-caption")).toHaveTextContent("без приведения");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    hold.release();
    await waitFor(() => expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "adjusted"));
    expect(screen.getByTestId("pill-inflation")).toHaveTextContent("Приведено к марту 2026");
  });
});

describe("прежние цифры под слоем — только своего участника", () => {
  it("после отказа ИПЦ смена ряда — серый слой над номинальными цифрами, а не скелет", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(OFFER_PATH, async ({ request }) => {
        const series = new URL(request.url).searchParams.get("inflation_series_id");
        if (series === "3") {
          return HttpResponse.json(
            { detail: { code: "missing_inflation_years", message: "m", missing_years: [2024] } },
            { status: 422 }
          );
        }
        if (series === "2") await gate;
        return HttpResponse.json(ourPriceOfferFixture({ withInflation: series !== null }));
      })
    );
    const { container } = renderPage("?inflation=3");
    await screen.findByTestId("inflation-refusal");
    await loaded();
    const menu = await openMenu("inflation");
    await userEvent.click(within(menu).getByRole("combobox", { name: /Ряд индексов/ }));
    await userEvent.click(await screen.findByRole("option", { name: /Внутренняя оценка/ }));
    await waitFor(() => expect(screen.queryByTestId("inflation-refusal")).not.toBeInTheDocument());
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("verdict-card")).toBeInTheDocument();
    expect(container.querySelector(".animate-pulse")).toBeNull();
    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("переход к другому участнику: скелет, цифр прежнего участника под слоем нет", async () => {
    function GoTo({ to }: { to: string }) {
      const navigate = useNavigate();
      return (
        <button type="button" data-testid="go" onClick={() => navigate(to)}>
          go
        </button>
      );
    }
    const { container } = renderWithProviders(
      <GoTo to={`${STAGE}/offers/7003`} />,
      { routes: PAGE_ROUTES, initialRoute: ROUTE }
    );
    await loaded();
    const hold = holdRequests("get", OFFER_PATH);
    fireEvent.click(screen.getByTestId("go"));
    await waitFor(() => expect(hold.seen.count).toBe(1));
    expect(screen.queryByTestId("verdict-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(container.querySelector(".container-wide .animate-pulse")).not.toBeNull();
    hold.release();
  });
});

describe("плашка каталога и опрос", () => {
  it("in_progress 1 → 0: строка из «в разборе» становится сопоставимой без перезагрузки, плашка гаснет", async () => {
    let calls = 0;
    server.use(
      http.get(OFFER_PATH, () => {
        const parsing = calls++ === 0;
        return HttpResponse.json(
          offerWith(
            [
              line(5001, 11, parsing
                ? { state: "in_progress", position: null, to_lowest: null, over_lowest: null, below: null, range: null, lowest: null, rung: null }
                : { state: "comparable" }),
            ],
            { progress: { lines_total: 10, in_progress: parsing ? 1 : 0, waiting_admin: 0 } }
          )
        );
      })
    );
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage("?article=11");
    await vi.waitFor(() => expect(screen.getByTestId("catalog-progress")).toBeInTheDocument());
    expect(screen.getByTestId("track-5001")).toHaveTextContent(LINE_STATE_LABEL.in_progress);

    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(screen.queryByTestId("catalog-progress")).not.toBeInTheDocument());
    expect(screen.getByTestId("to-ours-5001").title.replace(/\s/g, " ")).toBe("+20 000,00 ₽");
    expect(screen.getByTestId("track-5001")).not.toHaveTextContent(LINE_STATE_LABEL.in_progress);
    expect(calls).toBe(2);
  });

  it("опрос идёт без серого слоя", async () => {
    handlerState.ourPriceOfferInProgress = [3, 3];
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage();
    await vi.waitFor(() => expect(screen.getByTestId("catalog-progress")).toBeInTheDocument());
    const hold = holdRequests("get", OFFER_PATH);
    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(hold.seen.count).toBe(1));
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-card")).toBeInTheDocument();
    hold.release();
  });
});

describe("открытие строки и маршрут", () => {
  it("щелчок по строке отдаёт position_item_id точке входа панели", async () => {
    renderPage("?article=11");
    await loaded();
    expect(screen.getByTestId("offer-page")).not.toHaveAttribute("data-open-line");
    fireEvent.click(screen.getByTestId("line-5001"));
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "5001");
  });

  it("смена участника сбрасывает фильтр плиток и открытую строку: панель не открывается со строкой чужого КП", async () => {
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    expect(screen.getByTestId("tile-above_lowest")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("line-5001"));
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "5001");

    const link = screen.getByTestId("participant-switcher").querySelector("a");
    expect(link).not.toBeNull();
    fireEvent.click(link as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/offers/7003"));
    await loaded();

    expect(screen.getByTestId("offer-page")).not.toHaveAttribute("data-open-line");
    expect(screen.getByTestId("tile-all")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("tile-above_lowest")).toHaveAttribute("aria-pressed", "false");
  });

  it("единица ₽/м² — одна, из ourPriceCopy: вывод печатает её у цены КП", async () => {
    expect(PER_SQM_UNIT).toBe("₽/м²");
    renderPage();
    await loaded();
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent(PER_SQM_UNIT);
  });

  it("вне RequireAdmin: member открывает разбор по адресу", async () => {
    server.use(http.get("/api/auth/me", () => HttpResponse.json({ id: 2, email: "m@example.com", role: "member" })));
    window.history.pushState({}, "", ROUTE);
    render(<App />);
    expect(await screen.findByTestId("verdict-card", undefined, { timeout: 5000 })).toBeInTheDocument();
    window.history.pushState({}, "", "/");
  });
});

describe("ссылка с подписи «ждёт решения администратора»", () => {
  it("admin: подпись строки ведёт на карточку её контекста на странице «Семьи»", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();

    const link = within(screen.getByTestId("track-7")).getByRole("link", { name: WAITING_ADMIN_LABEL });

    expect(link).toHaveAttribute("href", "/families?context=501");
  });

  it("member: подпись есть, ссылки нет", async () => {
    serve(filterOffer());
    renderPage("?article=11", { role: "member" });
    await loaded();

    expect(screen.getByTestId("track-7")).toHaveTextContent(WAITING_ADMIN_LABEL);
    expect(within(screen.getByTestId("track-7")).queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("выгрузка файла подрядчику и база НДС", () => {
  const unknownBase = (): OurPriceOffer => {
    const base = ourPriceOfferFixture();
    return {
      ...base,
      participants: [
        { ...base.participants[0], state: "unknown_vat_base", vat_rate: null, per_sqm: null, per_sqm_reason: "unknown_vat_base", class_median_pct: null, totals: null },
      ],
    };
  };
  const exportLink = () => screen.getByRole("link", { name: KP_FILE_EXPORT_LABEL });

  it("кнопка выгрузки ведёт на страницу предпросмотра без ряда ИПЦ", async () => {
    renderPage();
    await loaded();
    expect(exportLink()).toHaveAttribute("href", `${ROUTE}/file`);
  });

  it("с рядом ИПЦ в адресе ссылка несёт тот же ряд", async () => {
    renderPage("?vat_mode=single&single_rate=22&series=5&inflation=adjust");
    await loaded();
    expect(exportLink()).toHaveAttribute(
      "href",
      `${ROUTE}/file?vat_mode=single&single_rate=22&series=5&inflation=adjust`
    );
  });

  it("у member кнопка выгрузки есть, а «Назначить базу НДС» нет", async () => {
    renderPage("", { role: "member" });
    await loaded();
    expect(exportLink()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("при известной базе «Назначить базу НДС» нет даже у admin", async () => {
    renderPage();
    await loaded();
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("база неизвестна: выгрузка неактивна с подписью, у admin рядом «Назначить базу НДС»", async () => {
    serve(unknownBase());
    renderPage();
    await loaded();
    expect(screen.queryByRole("link", { name: KP_FILE_EXPORT_LABEL })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: KP_FILE_EXPORT_LABEL })).toBeDisabled();
    expect(screen.getByTestId("round-header")).toHaveTextContent(KP_FILE_BLOCKED_NOTE);
    expect(screen.getByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).toBeInTheDocument();
  });

  it("база неизвестна, member: выгрузка неактивна, назначить нельзя", async () => {
    serve(unknownBase());
    renderPage("", { role: "member" });
    await loaded();
    expect(screen.getByRole("button", { name: KP_FILE_EXPORT_LABEL })).toBeDisabled();
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("после назначения базы разбор перезапрошен, КП сравнимо, выгрузка активна", async () => {
    let assigned = false;
    server.use(
      http.get(OFFER_PATH, () => HttpResponse.json(assigned ? ourPriceOfferFixture() : unknownBase())),
      http.patch("/api/v1/estimates/:id/vat", async () => {
        assigned = true;
        return HttpResponse.json({
          estimate_id: 9001,
          vat_rate_base_override: "22",
          vat_rate_target: null,
          vat_rate_updated_at: "2026-03-15T10:00:00+00:00",
        });
      })
    );
    const user = userEvent.setup();
    renderPage();
    await loaded();
    await user.click(screen.getByRole("button", { name: VAT_BASE_ASSIGN_LABEL }));
    await waitForDialogFocus();
    await user.type(screen.getByLabelText(VAT_BASE_FIELD_LABEL), "22");
    await user.click(screen.getByRole("button", { name: VAT_BASE_SAVE_LABEL }));
    await waitFor(() => expect(exportLink()).toHaveAttribute("href", `${ROUTE}/file`));
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });
});

describe("неизвестная база НДС и сортировка общей таблицы", () => {
  it("база неизвестна: сумм в выводе нет, есть причина и «Назначить базу НДС», файл заперт", async () => {
    const base = ourPriceOfferFixture();
    serve({
      ...base,
      total: { ...base.total, amount: null },
      participants: [
        { ...base.participants[0], state: "unknown_vat_base", vat_rate: null, per_sqm: null, per_sqm_reason: "unknown_vat_base", class_median_pct: null, class_median_whole: null, to_class_median: null, totals: null },
      ],
    });
    renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-card")).toHaveTextContent("нет суммы");
    expect(screen.queryByTestId("verdict-kp")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-difference")).not.toBeInTheDocument();
    expect(screen.getByTestId("verdict-reason")).toHaveTextContent(capitalized(PER_SQM_REASON_LABEL.unknown_vat_base));
    expect(screen.getByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: KP_FILE_EXPORT_LABEL })).toBeDisabled();
  });

  it("нажатие на заголовок столбца — один плоский список с пометкой; «вернуть дерево» возвращает статьи", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    expect(screen.queryByTestId("tree-restore")).not.toBeInTheDocument();
    const table = screen.getByTestId("article-total").closest("table")!;
    fireEvent.click(within(table).getByRole("button", { name: /Разница/ }));
    expect(screen.getByTestId("tree-restore")).toBeInTheDocument();
    expect(screen.queryByTestId(/^article-(\d+|unallocated)$/)).not.toBeInTheDocument();
    // Строки без цены в списке скрыты, как и в дереве.
    expect(lineRows()).toHaveLength(ourPriceTreeOfferFixture().lines.filter((l) => l.state !== "no_price").length);
    fireEvent.click(screen.getByTestId("tree-restore"));
    expect(screen.queryByTestId("tree-restore")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^article-(\d+|unallocated)$/)).toHaveLength(3);
  });

  it("в плоском списке отбор плиткой действует", async () => {
    serve(filterOffer());
    renderPage();
    await loaded();
    const table = screen.getByTestId("article-total").closest("table")!;
    fireEvent.click(within(table).getByRole("button", { name: /Дороже/ }));
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(lineRows()).toHaveLength(2);
  });
});

describe("дерево статей и разделов", () => {
  const modeButton = (name: string) => screen.getByRole("button", { name });
  const rootToggle = (key: string) => screen.getByTestId(`article-toggle-${key}`);

  it("корни — прежние строки статей с колонками ₽/м², вилка, «статья целиком»; нижних уровней в свёрнутом нет", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    expect(screen.getAllByTestId(/^article-(\d+|unallocated)$/)).toHaveLength(3);
    expect(screen.getByTestId("art-persqm-11")).toHaveTextContent("110 000");
    expect(screen.getByTestId("art-fork-11")).toHaveTextContent("90 000 – 130 000");
    expect(screen.getByTestId("art-whole-11")).toHaveTextContent("+500 000,00");
    expect(screen.queryByTestId(/^node-/)).toBeNull();
    expect(lineRows()).toHaveLength(0);
  });

  it("раскрытая статья сразу показывает строки: группы внутри неё раскрыты и сворачиваются", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    fireEvent.click(rootToggle("11"));
    expect(screen.getByTestId("node-cat-31")).toBeInTheDocument();
    expect(lineIds()).toEqual([1, 3, 4, 8]);
    fireEvent.click(screen.getByTestId("node-toggle-cat-21"));
    expect(screen.queryByTestId("node-cat-31")).toBeNull();
    expect(lineRows()).toHaveLength(0);
  });

  it("?article=11 раскрывает свою ветку; чужие корни свёрнуты", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?article=11");
    await loaded();
    expect(lineIds()).toEqual([1, 3, 4, 8]);
    expect(rootToggle("12")).toHaveAttribute("aria-expanded", "false");
  });

  it("?article=unallocated раскрывает ветку «Нераспределённого»", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?article=unallocated");
    await loaded();
    expect(lineIds()).toEqual([7]);
    expect(screen.getByTestId("node-chap-6050")).toBeInTheDocument();
  });

  it("режим строк без цены: «скрыть / показывать / только они», по умолчанию «скрыть», счётчик строк", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    const group = screen.getByRole("group", { name: "Строки без цены в КП" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["скрыть", "показывать", "только они"]);
    expect(modeButton("скрыть")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("no-price-count")).toHaveTextContent("3");
  });

  it("«Показать N строк без цены» под раскрытой статьёй раскрывает их только там", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("show-no-price"));
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(modeButton("скрыть")).toHaveAttribute("aria-pressed", "true");
  });

  it("вход по ?line= на строку без цены её не теряет", async () => {
    serve(ourPriceTreeOfferFixture());
    server.use(
      http.get(`${OFFER_PATH}/lines/:positionItemId`, () => HttpResponse.json(ourPriceLineViewFixture()))
    );
    renderPage("?line=2");
    await screen.findByTestId("line-sheet");
    expect(screen.getByTestId("line-2")).toBeInTheDocument();
  });

  it("«только они» раскрывает все статьи; видны только строки без цены; итоги прежние", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    fireEvent.click(modeButton("только они"));
    expect(modeButton("только они")).toHaveAttribute("aria-pressed", "true");
    expect(rootToggle("11")).toHaveAttribute("aria-expanded", "true");
    expect(lineIds()).toEqual([2, 5, 9]);
    expect(screen.getByTestId("node-lines-cat-21")).toHaveTextContent("7 строк");
    expect(screen.getByTestId("node-no-price-cat-21")).toHaveTextContent("3 без цены");
  });

  it("«показывать»: строки без цены на месте, кнопки под статьёй нет; итоги прежние", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?article=11");
    await loaded();
    expect(screen.getAllByTestId(/^article-(\d+|unallocated)$/)).toHaveLength(3);
    expect(screen.getByTestId("node-lines-cat-21")).toHaveTextContent("7 строк");
    fireEvent.click(modeButton("показывать"));
    expect(lineIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
    expect(screen.queryByTestId("show-no-price")).toBeNull();
    expect(screen.getByTestId("node-lines-cat-21")).toHaveTextContent("7 строк");
  });

  it("возврат на «скрыть» после «только они» не оставляет всё раскрытым", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    fireEvent.click(modeButton("только они"));
    fireEvent.click(modeButton("скрыть"));
    expect(lineRows()).toHaveLength(0);
    expect(rootToggle("11")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId(/^node-/)).toBeNull();
  });

  it("корень без строк в режиме «только они» остаётся, раскрыт и честно пуст", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage();
    await loaded();
    fireEvent.click(modeButton("только они"));
    expect(rootToggle("12")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("lines-empty").length).toBeGreaterThan(0);
  });

  it("клик по строке в дереве открывает панель строки", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("line-3"));
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "3");
  });
});

describe("параметр line: открытая строка живёт в адресе", () => {
  const articleOpen = (key: string) => screen.getByTestId(`article-toggle-${key}`).getAttribute("aria-expanded");

  it("?line= строки вложенной категории (category_id != article_id): панель этой строки, раскрыт корень article_id", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?line=1");
    await loaded();
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "1");
    expect(articleOpen("11")).toBe("true");
    expect(articleOpen("12")).toBe("false");
    expect(screen.queryByTestId("article-toggle-31")).not.toBeInTheDocument();
  });

  it("?line= строки «Нераспределённого»: раскрыто оно", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?line=7");
    await loaded();
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "7");
    expect(articleOpen("unallocated")).toBe("true");
    expect(articleOpen("11")).toBe("false");
  });

  it("неизвестная строка: панели нет, ошибки нет", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?line=999");
    await loaded();
    expect(screen.getByTestId("offer-page")).not.toHaveAttribute("data-open-line");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText(ERROR_TITLE)).not.toBeInTheDocument();
  });

  it("явный ?article= сильнее статьи строки", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?line=1&article=12");
    await loaded();
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "1");
    expect(articleOpen("12")).toBe("true");
    expect(articleOpen("11")).toBe("false");
  });

  it("открытие строки из таблицы пишет line в адрес; закрытие панели снимает его", async () => {
    serve(ourPriceTreeOfferFixture());
    renderPage("?article=11");
    await loaded();
    fireEvent.click(screen.getByTestId("line-3"));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("line=3"));
    expect(screen.getByTestId("loc")).toHaveTextContent("article=11");
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "3");

    fireEvent.click(within(await screen.findByTestId("line-sheet")).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.getByTestId("loc")).not.toHaveTextContent("line="));
    expect(screen.getByTestId("loc")).toHaveTextContent("article=11");
    expect(screen.getByTestId("offer-page")).not.toHaveAttribute("data-open-line");
  });

  it("переход к соседнему участнику: адрес без line, панель закрыта", async () => {
    renderPage("?article=11&line=5001&vat=shown");
    await loaded();
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "5001");
    const link = screen.getByTestId("participant-switcher").querySelector("a");
    expect(link).not.toBeNull();
    fireEvent.click(link as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("/offers/7003"));
    await loaded();
    expect(screen.getByTestId("loc")).not.toHaveTextContent("line=");
    expect(screen.getByTestId("loc")).toHaveTextContent("vat_mode=own");
    expect(screen.getByTestId("offer-page")).not.toHaveAttribute("data-open-line");
  });

  it("отказ приведения: панель получает свой отказ и идёт без ряда, ссылка аналога «Открыть в смете» — тоже без inflation_series_id", async () => {
    handlerState.ourPriceRefusal = "amendment_date_missing";
    server.use(
      http.get("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId", ({ request }) => {
        // Как сервер: с рядом приведение отказывает, без ряда — номинальные цифры.
        if (new URL(request.url).searchParams.has("inflation_series_id")) {
          return HttpResponse.json(
            { detail: { code: "amendment_date_missing", message: "У допсоглашения нет даты.", estimate_ids: [9001] } },
            { status: 422 }
          );
        }
        return HttpResponse.json({
          ...ourPriceLineViewFixture(),
          line: workLineFixture({ position_item_id: 5001 }),
          analogs: [ourPriceAnalogFixture({ analog_id: 8001, contract_id: 14 })],
        });
      })
    );
    renderPage("?inflation=3&line=5001");
    await loaded();
    const analog = await screen.findByTestId("analog-8001");
    fireEvent.click(within(analog).getByTestId("analog-head-8001"));
    const href = within(analog).getByRole("link", { name: /Открыть в смете/ }).getAttribute("href");
    // Показаны номинальные цифры: ряда в запросе страницы строки нет; выбор «Привести» с рядом 3 для возврата остаётся.
    expect(href).toBe("/contracts/14/lines/8001?vat_mode=net&panel_vat=net&panel_series=3&panel_inflation=3&kp_line=5001");
  });
});

describe("возврат фокуса при закрытии панели строки (решение 10)", () => {
  const opener = (id: string) => document.querySelector<HTMLElement>(`[data-line-open="${id}"]`) as HTMLElement;

  async function openByKeyboard(id: string) {
    const button = opener(id);
    expect(button).not.toBeNull();
    button.focus();
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    return button;
  }

  it("открыто с клавиатуры из таблицы, закрыто кнопкой «Закрыть»: фокус вернулся на кнопку строки", async () => {
    renderPage("?article=11");
    await loaded();
    const button = await openByKeyboard("5001");
    const sheet = await screen.findByTestId("line-sheet");
    fireEvent.click(within(sheet).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("закрыто клавишей Esc: фокус там же, на кнопке строки", async () => {
    renderPage("?article=11");
    await loaded();
    const button = await openByKeyboard("5001");
    const sheet = await screen.findByTestId("line-sheet");
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("открыто из строки блока «Почему не с чем сравнить»: фокус возвращается на её кнопку", async () => {
    serve(filterOffer());
    renderPage("?article=11", { role: "admin" });
    await loaded();
    fireEvent.click(screen.getByTestId("tile-not_comparable"));
    fireEvent.click(screen.getByTestId("reason-no_variant"));
    fireEvent.click(screen.getByTestId("family-none"));
    fireEvent.click(screen.getByTestId("variant-none-none"));
    const row = screen.getAllByTestId(/^bline-/)[0];
    const button = row.querySelector<HTMLElement>("[data-line-open]") as HTMLElement;
    expect(button).not.toBeNull();
    button.focus();
    fireEvent.click(button);
    const sheet = await screen.findByTestId("line-sheet");
    fireEvent.click(within(sheet).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).toBeNull());
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("вход по ?line= (источника нет): фокус — на кнопку строки, если она на экране, иначе на заголовок страницы", async () => {
    renderPage("?article=11&line=5001");
    await loaded();
    const sheet = await screen.findByTestId("line-sheet");
    fireEvent.click(within(sheet).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).toBeNull());
    await waitFor(() => expect(opener("5001")).toHaveFocus());
  });

  it("статья открытой строки свёрнута и панель закрыта: фокус — на ближайшую показанную строку ниже", async () => {
    // Строка 5001 — в статье 11, раскрыта статья 12: кнопки открытия 5001 на экране нет.
    const head = ourPriceOfferFixture().articles[0];
    serve(
      offerWith([line(5001, 11), line(5002, 12)], {
        articles: [
          { ...head, work_category_id: 11, title: "Статья 1" },
          { ...head, work_category_id: 12, title: "Статья 2" },
        ],
      })
    );
    renderPage("?article=12&line=5001");
    await loaded();
    const sheet = await screen.findByTestId("line-sheet");
    expect(document.querySelector('[data-line-open="5002"]')).not.toBeNull();
    expect(document.querySelector('[data-line-open="5001"]')).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).toBeNull());
    await waitFor(() => expect(opener("5002")).toHaveFocus());
  });

  it("все статьи свёрнуты: фокус после закрытия — на заголовке таблицы, а не на body", async () => {
    renderPage("?article=11&line=5001");
    await loaded();
    const sheet = await screen.findByTestId("line-sheet");
    fireEvent.click(screen.getByTestId("article-toggle-11"));
    expect(document.querySelector("[data-line-open]")).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).toBeNull());
    await waitFor(() => expect(document.querySelector("[data-table-heading]")).toHaveFocus());
  });
});

const mediaQuery = (media: string, matches: boolean) =>
  ({
    matches,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as MediaQueryList;

describe("панель строки колонкой: стрелки и фокус по порядку таблицы", () => {
  const opener = (id: number) => document.querySelector<HTMLElement>(`[data-line-open="${id}"]`);
  const twoArticles = () => {
    const head = ourPriceOfferFixture().articles[0];
    return offerWith([line(5001, 11), line(5002, 12)], {
      articles: [
        { ...head, work_category_id: 11, title: "Статья 1" },
        { ...head, work_category_id: 12, title: "Статья 2" },
      ],
    });
  };
  const button = (panel: HTMLElement, name: string) => within(panel).getByRole("button", { name });

  beforeEach(() => {
    vi.mocked(window.matchMedia).mockImplementation(
      (query: string) =>
        mediaQuery(query, query.includes("min-width"))
    );
  });
  afterEach(() => {
    vi.mocked(window.matchMedia).mockImplementation(
      (query: string) => mediaQuery(query, false)
    );
  });

  it("таблица рядом с панелью доступна, колонки «Ниже» и «Не сравнено» помечены спрятанными", async () => {
    renderPage("?article=11&line=5001");
    await loaded();
    const panel = await screen.findByTestId("line-panel");
    expect(screen.queryByTestId("line-sheet")).toBeNull();
    const table = screen.getByTestId("article-total").closest("table")!;
    expect(screen.getAllByRole("table")).toContain(table);
    expect(panel).not.toHaveAttribute("aria-modal");
    expect(screen.getByTestId("offer-split").className).toContain("grid-cols");
    expect(table.closest(".min-w-0")!.className).toContain("[&_.opt]:hidden");
    expect(screen.getByTestId("line-5001")).toHaveAttribute("data-open", "true");
  });

  it("строка свёрнутой статьи — сосед; переход раскрывает статью, фокус на другой стрелке у края", async () => {
    serve(twoArticles());
    renderPage("?article=11&line=5001");
    await loaded();
    const panel = await screen.findByTestId("line-panel");
    expect(opener(5002)).toBeNull();
    expect(button(panel, PANEL_PREV_LABEL)).toBeDisabled();
    fireEvent.click(button(panel, PANEL_NEXT_LABEL));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("line=5002"));
    await waitFor(() => expect(opener(5002)).not.toBeNull());
    await waitFor(() => expect(button(screen.getByTestId("line-panel"), PANEL_PREV_LABEL)).toHaveFocus());
    expect(button(screen.getByTestId("line-panel"), PANEL_NEXT_LABEL)).toBeDisabled();
  });

  it("стрелки идут по отбору: не прошедшие его строки пропускаются", async () => {
    serve(filterOffer());
    renderPage("?article=11&line=1");
    await loaded();
    await screen.findByTestId("line-panel");
    fireEvent.click(screen.getByTestId("tile-below_lowest"));
    fireEvent.click(button(screen.getByTestId("line-panel"), PANEL_NEXT_LABEL));
    await waitFor(() => expect(screen.getByTestId("loc")).toHaveTextContent("line=3"));
  });

  it("отбор сменён и панель закрыта: фокус — на ближайшей показанной строке", async () => {
    serve(filterOffer());
    renderPage("?article=11&line=1");
    await loaded();
    const panel = await screen.findByTestId("line-panel");
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    expect(opener(1)).toBeNull();
    fireEvent.click(button(panel, PANEL_CLOSE_LABEL));
    await waitFor(() => expect(screen.queryByTestId("line-panel")).toBeNull());
    await waitFor(() => expect(opener(2)).toHaveFocus());
    expect(screen.getByTestId("offer-split").className).not.toContain("grid-cols");
  });

  it("стрелка при несохранённом тексте открывает вопрос, а не переходит", async () => {
    serve(offerWith([line(5001, 11), line(5002, 11)]));
    renderPage("?article=11&line=5001");
    await loaded();
    const panel = await screen.findByTestId("line-panel");
    fireEvent.change(await within(panel).findByRole("textbox", { name: /Комментарий/ }), {
      target: { value: "Черновик" },
    });
    fireEvent.click(button(panel, PANEL_NEXT_LABEL));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent("line=5001");
    // Esc закрывает вопрос, а панель с текстом остаётся.
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByTestId("line-panel")).toBeInTheDocument();
    expect(screen.getByTestId("loc")).toHaveTextContent("line=5001");
  });
});

describe("КП без базы НДС: строки и итоговая вилка статей (спека §2.6)", () => {
  /** Участник без базы: итогов нет, у каждой строки нет цены; статус у строк — свой (`in_progress` ядро проверяет раньше НДС). */
  const noBaseOffer = (): OurPriceOffer => {
    const base = filterOffer();
    const lines = base.lines.map((l, index) => ({
      ...l,
      state: index === 0 ? ("in_progress" as const) : ("unknown_vat_base" as const),
      position: null,
      kp: { unit_price: null, total: null },
      range: null,
      lowest: null,
      to_lowest: null,
      over_lowest: null,
      below: null,
    }));
    return {
      ...base,
      lines,
      participants: [
        { ...base.participants[0], state: "unknown_vat_base", vat_rate: null, per_sqm: null, per_sqm_reason: "unknown_vat_base", class_median_pct: null, totals: null },
      ],
    };
  };

  it("строка в разборе каталога — статус «каталог ещё разбирает» и «нет» у цены КП; остальные — «база НДС КП неизвестна» и тоже «нет»", async () => {
    const offer = noBaseOffer();
    serve(offer);
    renderPage("?article=11");
    await loaded();
    const [inProgress, unknown] = offer.lines;
    const idA = inProgress.position_item_id;
    const idB = unknown.position_item_id;
    expect(screen.getByTestId(`track-${idA}`)).toHaveTextContent(LINE_STATE_LABEL.in_progress);
    expect(screen.getByTestId(`track-${idA}`)).not.toHaveTextContent(LINE_STATE_LABEL.unknown_vat_base);
    expect(screen.getByTestId(`kp-${idA}`)).toHaveTextContent(/^нет$/);
    expect(screen.getByTestId(`track-${idB}`)).toHaveTextContent(LINE_STATE_LABEL.unknown_vat_base);
    expect(screen.getByTestId(`kp-${idB}`)).toHaveTextContent(/^нет$/);
    // Строки такого КП — все «не с чем сравнить»: фильтр работает, разбора нет (итогов нет).
    fireEvent.click(screen.getByTestId("tile-not_comparable"));
    expect(lineRows()).toHaveLength(offer.lines.length);
    expect(screen.queryByTestId("breakdown")).not.toBeInTheDocument();
  });

  it("итоговая строка статей: при «Единой» — вилка класса из ответа, колонки КП и суммы — прочерки; без неё — прочерк", async () => {
    server.use(
      http.get(OFFER_PATH, ({ request }) => {
        const rate = new URL(request.url).searchParams.get("single_rate");
        const base = noBaseOffer();
        const classPair = { net: "118072.57", shown: rate === null ? null : "141687.08" };
        const fork = rate === null ? null : { min: classPair, max: classPair };
        return HttpResponse.json({
          ...base,
          articles: base.articles.map((a) => ({ ...a, ours_class_per_sqm: fork })),
          total: { ...base.total, per_sqm: null, whole: null, ours_class_per_sqm: fork },
        });
      })
    );
    renderPage("?vat_mode=single&single_rate=20");
    await waitFor(() => expect(screen.getByTestId("art-fork-total")).toHaveTextContent("141 687"));
    expect(screen.getByTestId("art-persqm-total")).toHaveTextContent(/^нет$/);
    for (const id of ["art-whole-total", "art-above-total", "art-below-total", "art-none-total"]) {
      expect(screen.getByTestId(id)).toHaveTextContent(/^$/);
    }
    const menu = await openMenu("vat");
    fireEvent.click(within(menu).getByRole("button", { name: "Без НДС" }));
    await waitFor(() => expect(screen.getByTestId("art-fork-total")).toHaveTextContent(/^нет$/));
  });
});

describe("Новый облик: «КП на м²» и состав КП вместе", () => {
  it("цена за м² в выводе и фильтры состава — одна страница: вывод есть, у состава пять фильтров со счётчиками", async () => {
    serve(filterOffer());
    renderPage("?article=11");
    await loaded();
    expect(screen.getByTestId("verdict-card")).toBeInTheDocument();
    expect(screen.getByTestId("strip-me-flag")).toHaveTextContent("110 000");
    for (const key of ["above_lowest", "above_freshest", "below_lowest", "unit_mismatch", "not_comparable"] as const) {
      expect(screen.getByTestId(`tile-${key}`)).toHaveTextContent(TILE_LABEL[key]);
    }
    expect(screen.getByTestId("tile-above_lowest")).toHaveTextContent("+120 тыс ₽");
    expect(screen.getByTestId("tile-above_freshest")).toHaveTextContent("+90,0 тыс ₽");
  });
});

describe("разделы нулевого цикла", () => {
  const spaced = (testId: string) => screen.getByTestId(testId).textContent?.replace(/\s+/g, " ") ?? "";

  function serve(offer: () => OurPriceOffer = () => ourPriceSectionOfferFixture()) {
    server.use(http.get(OFFER_PATH, () => HttpResponse.json(offer())));
  }

  /** Подписи столбцов — вторая строка шапки: над ней подписи групп. */
  const headers = () => {
    const [, columns] = within(screen.getByTestId("article-total").closest("table")!).getAllByRole("row");
    return within(columns).getAllByRole("columnheader").map((th) => th.textContent);
  };

  /** Разница статьи 11 только от сравнённого раздела: строк с ней нет. */
  function onlySection(side: "below" | "above"): OurPriceOffer {
    const diff = side === "below" ? { below: pair("-100000.00", "-122000.00") } : { over_lowest: pair("100000.00", "122000.00") };
    const totals = sectionTotalsFixture({ ...diff, compared_sections: 1, compared_section_lines: 2 });
    const offer = ourPriceSectionOfferFixture([
      sectionKindFixture({ lines_totals: totals }),
      sectionRestFixture({ lines_totals: sectionTotalsFixture() }),
      sectionArticleFixture(),
    ]);
    offer.articles[0].lines_totals = totals;
    offer.lines = offer.lines.map((l) => ({ ...l, over_lowest: l.section?.compared ? l.over_lowest : pair("0.00", "0.00") }));
    return offer;
  }

  it("без section_rows — прежние колонки и ни одной строки раздела", async () => {
    renderPage("?article=11");
    await loaded();
    expect(headers()).toEqual(["Статья и работа", "Сумма КП", "КП", "Наша цена", "наша цена → КП", "Разница", "Дороже", "Ниже", "Не сравнено"]);
    expect(screen.queryByTestId(/^section-row-/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("art-contracts-11")).not.toBeInTheDocument();
  });

  it("колонки макета; корень раскрывается в разделы, остаток и статьи, корень без них — в строки", async () => {
    serve();
    renderPage("?article=11");
    await loaded();
    expect(headers()).toEqual(["Статья и работа", "Сумма КП", "КП", "Наша цена", "наша цена → КП", "Разница", "Дороже", "Ниже", "Не сравнено"]);
    expect(screen.getAllByTestId(/^section-row-/).map((row) => row.dataset.testid)).toEqual([
      "section-row-kind:1",
      "section-row-rest:21",
      "section-row-article:22",
    ]);
    expect(screen.queryByTestId("line-1")).not.toBeInTheDocument();
    expect(spaced("art-persqm-11")).toBe("110 000");
    expect(spaced("art-fork-11")).toBe("100 000медиана");
    expect(spaced("art-contracts-11")).toBe("3 договора, от 90 000 до 130 000");
    expect(spaced("art-pct-11")).toBe("+10,0 %");
    expect(screen.getByTestId("art-pct-11")).toHaveAttribute("data-sign", "1");
    await userEvent.click(screen.getByTestId("article-toggle-12"));
    expect(screen.getByTestId("line-5")).toBeInTheDocument();
  });

  it("один договор класса — «медиана» не подписывается, процент в цвете; без выбранной колонки порядок задаёт дерево", async () => {
    const offer = ourPriceSectionOfferFixture();
    offer.articles[0].ours_class_contracts = 1;
    serve(() => offer);
    renderPage();
    await loaded();
    expect(spaced("art-fork-11")).toBe("100 000");
    expect(screen.getByTestId("art-pct-11")).toHaveAttribute("data-sign", "1");
    expect(screen.getByTestId("art-pct-11")).toHaveClass("text-delta-up");
    expect(screen.getByRole("columnheader", { name: "Разница" })).toHaveAttribute("aria-sort", "none");
  });

  it("корень и раздел раскрываются с клавиатуры, aria-expanded верен", async () => {
    serve();
    renderPage();
    await loaded();
    const root = screen.getByTestId("article-toggle-11");
    expect(root).toHaveAttribute("aria-expanded", "false");
    root.focus();
    await userEvent.keyboard("{Enter}");
    expect(root).toHaveAttribute("aria-expanded", "true");
    const section = screen.getByTestId("section-toggle-kind:1");
    expect(section).toHaveAttribute("aria-expanded", "false");
    section.focus();
    await userEvent.keyboard(" ");
    expect(section).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("section-details-kind:1")).toBeInTheDocument();
  });

  it("строки разделены по разделу и остатку; суммы отклонений сравнённого серые и «для справки», у остатка — нет", async () => {
    serve();
    renderPage("?article=11");
    await loaded();
    await userEvent.click(screen.getByTestId("section-toggle-kind:1"));
    const details = screen.getByTestId("section-details-kind:1");
    expect(screen.getAllByTestId(/^line-\d+$/).map((row) => row.dataset.testid).sort()).toEqual([
      "line-1",
      "line-2",
    ]);
    expect(screen.getByTestId("to-ours-1")).toHaveAttribute("data-reference", "true");
    expect(screen.getByTestId("to-ours-1").className).toContain("text-fg-tertiary");
    expect(screen.getByTestId("to-ours-1").className).not.toContain("grayscale");
    expect(within(details).getByText(/для справки: раздел сравнён целиком/)).toBeInTheDocument();
    expect(screen.getByTestId("to-ours-1")).toHaveAttribute("title", "Отклонение, для справки");
    // Раздел сметы «Траншея» весь в разделе вида — его число пишется; «Стена 600 мм» — частично, числа нет.
    expect(screen.getByTestId("node-lines-chap-6101")).toBeInTheDocument();
    expect(screen.getByTestId("node-toggle-chap-6100")).toBeInTheDocument();
    expect(screen.queryByTestId("node-lines-chap-6100")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("section-toggle-rest:21"));
    expect(screen.getByTestId("to-ours-3")).not.toHaveAttribute("data-reference");
    // Тот же раздел сметы здесь показан частично: числа всего уровня не пишутся.
    expect(screen.getAllByTestId("node-toggle-chap-6100")).toHaveLength(2);
    expect(screen.queryByTestId("node-lines-chap-6100")).not.toBeInTheDocument();
  });

  it.each([
    ["below", "below_lowest", "art-below-11", "−100 тыс", "art-above-11"],
    ["above", "above_lowest", "art-above-11", "+100 тыс", "art-below-11"],
  ] as const)("разницу статьи дают только разделы (%s)", async (side, filter, cell, sum, other) => {
    serve(() => onlySection(side));
    renderPage("?article=11");
    await loaded();
    expect(spaced(cell)).toBe(sum);
    expect(spaced(other)).toBe("");
    expect(screen.getByTestId(`tile-${filter}`)).toHaveAttribute("data-count", "0");
    // Сумму плитки дали разделы: «0 строк» рядом с ней не пишется.
    expect(screen.getByTestId(`tile-${filter}`)).toHaveTextContent("по разделам");
    expect(screen.getByTestId(`tile-${filter}`)).not.toHaveTextContent("0 строк");
    await userEvent.click(screen.getByTestId(`tile-${filter}`));
    expect(screen.getByTestId("section-row-kind:1")).toBeInTheDocument();
    expect(screen.queryByTestId("section-row-rest:21")).not.toBeInTheDocument();
    expect(screen.queryByTestId("section-row-article:22")).not.toBeInTheDocument();
  });

  it("разницы нет ни у строк, ни у разделов — пустая ячейка и пустой отбор под корнем", async () => {
    serve(() => {
      const offer = onlySection("below");
      offer.articles[0].lines_totals = sectionTotalsFixture();
      offer.section_rows = [sectionKindFixture({ lines_totals: sectionTotalsFixture() })];
      return offer;
    });
    renderPage("?article=11");
    await loaded();
    expect(spaced("art-below-11")).toBe("");
    expect(spaced("art-above-11")).toBe("");
    await userEvent.click(screen.getByTestId("tile-below_lowest"));
    expect(screen.queryByTestId("section-row-kind:1")).not.toBeInTheDocument();
    expect(screen.getByTestId("lines-empty")).toBeInTheDocument();
  });

  it("строки сравнённого раздела не входят в счётчики плиток", async () => {
    serve();
    renderPage("?article=11");
    await loaded();
    // Из пяти строк с разницей «дороже» две лежат в сравнённом разделе.
    expect(screen.getByTestId("tile-above_lowest")).toHaveAttribute("data-count", "3");
    expect(screen.getByTestId("tile-all")).toHaveAttribute("data-count", "5");
  });

  it("переключатель НДС меняет раздел и его строки вместе", async () => {
    serve();
    renderPage("?article=11&vat_mode=net");
    await loaded();
    await userEvent.click(screen.getByTestId("section-toggle-kind:1"));
    expect(spaced("art-persqm-kind:1")).toContain("31 200");
    expect(spaced("kp-1")).toContain("1 200");
    const menu = await openMenu("vat");
    fireEvent.click(within(menu).getByRole("button", { name: "Своя ставка" }));
    await waitFor(() => expect(spaced("art-persqm-kind:1")).toContain("38 064"));
    expect(spaced("kp-1")).toContain("1 464");
  });

  it("объём статьи не посчитан при выключенном потоке — сказано под названием", async () => {
    serve(() =>
      ourPriceSectionOfferFixture(
        [sectionArticleFixture({ request_status: "pending" })],
        { waiting: 1, held: 0, failed: 0, worker_on: false }
      )
    );
    renderPage("?article=11");
    await loaded();
    expect(screen.getByTestId("section-row-article:22")).toHaveTextContent("объём не посчитан: запросы выключены");
  });

  it("«только они» без цены раскрывает раздел и остаток, где такие строки есть", async () => {
    serve(() => {
      const offer = ourPriceSectionOfferFixture();
      offer.lines[2] = { ...offer.lines[2], state: "no_price" };
      return offer;
    });
    renderPage();
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "только они" }));
    expect(screen.getByTestId("section-toggle-rest:21")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("section-toggle-kind:1")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("line-3")).toBeInTheDocument();
  });

  describe("обновление без перезагрузки", () => {
    afterEach(() => vi.useRealTimers());

    const waiting = (worker_on: boolean, counts: { waiting?: number; held?: number; failed?: number }) =>
      ourPriceSectionOfferFixture([sectionArticleFixture({ request_status: "pending" })], {
        waiting: 0,
        held: 0,
        failed: 0,
        worker_on,
        ...counts,
      });

    it("waiting = 1: строка вида появляется сама; после waiting = 0 запросов больше нет", async () => {
      let calls = 0;
      serve(() => {
        calls += 1;
        return calls === 1 ? waiting(true, { waiting: 1 }) : ourPriceSectionOfferFixture([sectionKindFixture()]);
      });
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      renderPage("?article=11");
      await vi.waitFor(() => expect(screen.getByTestId("section-row-article:22")).toBeInTheDocument());
      expect(screen.queryByTestId("catalog-progress")).not.toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
      await vi.waitFor(() => expect(screen.getByTestId("section-row-kind:1")).toBeInTheDocument());
      await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS * 3));
      expect(calls).toBe(2);
    });

    it.each([
      ["поток выключен", false, { waiting: 1 }],
      ["только задержанные", true, { held: 1 }],
      ["только неудавшиеся", true, { failed: 1 }],
    ] as const)("%s — опроса нет", async (_name, workerOn, counts) => {
      let calls = 0;
      serve(() => {
        calls += 1;
        return waiting(workerOn, counts);
      });
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      renderPage("?article=11");
      await vi.waitFor(() => expect(screen.getByTestId("section-row-article:22")).toBeInTheDocument());
      await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS * 3));
      expect(calls).toBe(1);
    });
  });
});

describe("разделы: вид, запрос и вход по строке", () => {
  const spaced = (testId: string) => screen.getByTestId(testId).textContent?.replace(/\s+/g, " ") ?? "";

  function serve(offer: () => OurPriceOffer = () => ourPriceSectionOfferFixture()) {
    const seen = { offer: 0, kinds: 0 };
    server.use(
      http.get(OFFER_PATH, () => {
        seen.offer += 1;
        return HttpResponse.json(offer());
      }),
      http.get("/api/v1/section-kinds", () => {
        seen.kinds += 1;
        return HttpResponse.json([sectionKindDefFixture()]);
      }),
      http.get("/api/v1/section-kinds/1/estimates", () => HttpResponse.json(sectionWindowFixture())),
      http.get("/api/units", () => HttpResponse.json([])),
      http.get("/api/v1/semantic/families", () => HttpResponse.json({ items: [] }))
    );
    return seen;
  }

  async function openSection() {
    await userEvent.click(await screen.findByTestId("section-toggle-kind:1"));
  }

  it("описание вида стоит в основании перед числами; без section_rows виды не запрашиваются", async () => {
    const seen = serve();
    renderPage("?article=11");
    await openSection();
    await waitFor(() =>
      expect(spaced("section-basis")).toMatch(/^площадь стены: объём бетона, делённый на толщину\. 4 850 м²/)
    );
    expect(seen.kinds).toBe(1);
  });

  it("без section_rows запроса видов нет", async () => {
    const seen = serve(() => ourPriceOfferFixture());
    renderPage("?article=11");
    await loaded();
    expect(seen.kinds).toBe(0);
  });

  it.each([
    ["admin", "Изменить описание"],
    ["member", "Описание объёма"],
  ] as const)("%s: кнопка «%s» открывает окно вида", async (role, name) => {
    serve();
    renderPage("?article=11", { role });
    await openSection();
    await userEvent.click(screen.getByRole("button", { name }));
    expect(await screen.findByTestId("section-estimates")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Описание главного объёма" }) !== null).toBe(role === "admin");
  });

  it("?line= на строку внутри раздела раскрывает корень, раздел и строки; фокус после панели — на строке", async () => {
    serve();
    server.use(
      http.get(`${OFFER_PATH}/lines/:positionItemId`, () => HttpResponse.json(ourPriceLineViewFixture()))
    );
    renderPage("?line=2");
    await screen.findByTestId("line-sheet");
    expect(screen.getByTestId("section-toggle-kind:1")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("section-lines-toggle")).toHaveAttribute("aria-expanded", "true");
    const opener = () => document.querySelector<HTMLElement>('[data-line-open="2"]');
    expect(opener()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(document.activeElement).toBe(opener()));
  });

  it("без ?line= разделы свёрнуты", async () => {
    serve();
    renderPage("?article=11");
    await loaded();
    expect(screen.getByTestId("section-toggle-kind:1")).toHaveAttribute("aria-expanded", "false");
  });

  /** Статья с неудавшимся запросом; после действия сервер ждёт ответ, потом присылает строку вида. */
  function requestScene(status: "privacy_hold" | "failed", workerOn = true) {
    let stage: "stuck" | "waiting" | "done" = "stuck";
    const sent: string[] = [];
    const offer = () => {
      const article = (request_status: "pending" | "failed" | "privacy_hold") =>
        sectionArticleFixture({ request_status, request_id: 61 });
      return stage === "done"
        ? ourPriceSectionOfferFixture([sectionKindFixture()])
        : ourPriceSectionOfferFixture([article(stage === "stuck" ? status : "pending")], {
            waiting: stage === "waiting" ? 1 : 0,
            held: stage === "stuck" && status === "privacy_hold" ? 1 : 0,
            failed: stage === "stuck" && status === "failed" ? 1 : 0,
            worker_on: workerOn,
          });
    };
    const seen = serve(offer);
    server.use(
      http.get("/api/v1/section-kinds/requests/61", () =>
        HttpResponse.json({
          id: 61,
          status,
          attempts: 3,
          work_category_id: 22,
          privacy_matches: status === "privacy_hold" ? [{ text: "ромашка", kind: "object", where: "context" }] : [],
          privacy_released_at: null,
          error: status === "failed" ? "таймаут" : null,
          text: "Раздел S1",
        })
      ),
      http.post("/api/v1/section-kinds/requests/61/:action", ({ params }) => {
        sent.push(String(params.action));
        stage = "waiting";
        return new HttpResponse(null, { status: 204 });
      })
    );
    return { sent, seen, answer: () => (stage = "done") };
  }

  it.each([
    ["privacy_hold", "Отпустить", "release"],
    ["failed", "Спросить ещё раз", "retry"],
  ] as const)(
    "%s: из статьи «%s»; подпись «объём считается», опрос возобновлён, строка вида появляется сама",
    async (status, button, action) => {
      const scene = requestScene(status);
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      renderPage("?article=11");
      await loaded();
      await userEvent.click(screen.getByRole("button", { name: "Что с запросом" }));
      await userEvent.click(await screen.findByRole("button", { name: button }));
      await waitFor(() => expect(screen.getByTestId("section-row-article:22")).toHaveTextContent("объём считается"));
      expect(scene.sent).toEqual([action]);
      scene.answer();
      await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
      expect(await screen.findByTestId("section-row-kind:1")).toBeInTheDocument();
    }
  );

  it("member видит подпись без кнопки и запрос не читает", async () => {
    requestScene("failed");
    renderPage("?article=11", { role: "member" });
    await loaded();
    expect(screen.getByTestId("section-row-article:22")).toHaveTextContent("модель не ответила");
    expect(screen.queryByRole("button", { name: "Что с запросом" })).not.toBeInTheDocument();
  });

  it("пока запись не перечитана, прежние цифры — под слоем пересчёта; потом слоя нет", async () => {
    requestScene("failed");
    renderPage("?article=11");
    await loaded();
    await userEvent.click(screen.getByRole("button", { name: "Что с запросом" }));
    const hold = holdRequests("get", OFFER_PATH);
    await userEvent.click(await screen.findByRole("button", { name: "Спросить ещё раз" }));
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("section-row-article:22")).toHaveTextContent("модель не ответила");
    hold.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });
});

describe("разделы: деньги «Итого»", () => {
  it("коротко, с полной суммой в title", async () => {
    server.use(
      http.get(OFFER_PATH, () => {
        const offer = ourPriceSectionOfferFixture();
        const totals = offer.participants[0].totals!;
        totals.over_lowest = pair("30240000.00", "36892800.00");
        totals.below = pair("-2700000.00", "-3294000.00");
        totals.not_comparable = { total: pair("118400000.00", "144448000.00"), by_state: {} };
        return HttpResponse.json(offer);
      })
    );
    renderPage();
    await loaded();
    const cell = (side: string) => screen.getByTestId(`art-${side}-total`);
    expect(["above", "below", "none"].map((s) => cell(s).textContent!.replace(/\s+/g, " ").split("⚠")[0])).toEqual([
      "+30,2 млн",
      "−2,70 млн",
      "118 млн",
    ]);
    expect(cell("above").title.replace(/\s/g, " ")).toBe("+30 240 000,00 ₽");
  });
});

describe("оценка по объёмам", () => {
  const flat = (node: HTMLElement) => (node.textContent ?? "").replace(/\s/g, " ");

  function volumeSections(): OurPriceOffer {
    const offer = ourPriceVolumeOfferFixture();
    const sections = ourPriceSectionOfferFixture();
    return {
      ...offer,
      lines: sections.lines,
      categories: sections.categories,
      node_totals: sections.node_totals,
      section_rows: [
        sectionKindFixture({ history: sectionHistoryFixture({ scope: "any" }), volume_verdict: volumeVerdictFixture() }),
        sectionRestFixture({ volume_verdict: volumeVerdictFixture({ status: "low", pct: null, coverage_pct: "33.3" }) }),
      ],
    };
  }

  it("вывод по объёмам вместо ₽/м²: ни шкалы, ни ранга, ни «Всех договоров», класса нет", async () => {
    serve(ourPriceVolumeOfferFixture());
    renderPage();
    await loaded();
    expect(screen.getByTestId("verdict-card")).toHaveTextContent("Сравнимые работы дороже");
    expect(screen.queryByTestId("per-sqm-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-rank")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-all-toggle")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 }).parentElement).not.toHaveTextContent("Класс 2");
    const total = screen.getByTestId("article-total");
    expect(flat(total)).toContain("Итого");
    expect(flat(screen.getByTestId("art-persqm-total"))).toBe("110 000₽/м² здания, справочно");
    expect(flat(screen.getByTestId("art-fork-total"))).toBe("125,00 млн ₽за те же объёмыв КП 150,00 млн ₽");
    expect(flat(screen.getByTestId("art-pct-11"))).toBe("+20,0 %сравнено 80 %");
    expect(screen.getByRole("columnheader", { name: "По нашим ценам" })).toBeInTheDocument();
  });

  it("строки второго уровня: у сравнённого раздела цена за единицу без «другого класса», у прочих — суммы", async () => {
    serve(volumeSections());
    renderPage("?article=11");
    await loaded();
    await userEvent.click(screen.getByTestId("section-toggle-kind:1"));
    expect(screen.getByTestId("section-row-kind:1")).not.toHaveTextContent("другой класс");
    expect(screen.getByTestId("section-bar-contracts").getAttribute("aria-label")).toMatch(/^Наши договоры, медиана:/);
    expect(flat(screen.getByTestId("art-persqm-kind:1"))).toContain("₽/м² стены");
    expect(flat(screen.getByTestId("art-persqm-rest:21"))).toBe("нет");
    expect(flat(screen.getByTestId("art-sum-rest:21"))).toBe("3,00 млн");
    expect(flat(screen.getByTestId("art-pct-rest:21"))).toBe("мало данныхсравнено 33,3 %");
    expect(flat(screen.getByTestId("art-fork-rest:21"))).toContain("за те же объёмы");
  });

  it("строка-система: своя причина состояния на экране", async () => {
    const offer = ourPriceVolumeOfferFixture();
    serve({ ...offer, lines: [ourPriceLineFixture({ state: "not_by_area", article_id: 11, category_id: 11 })] });
    renderPage("?article=11");
    await loaded();
    expect(await screen.findByText("комплект: в нулевом цикле цена на м² здания не сравнивается")).toBeInTheDocument();
  });
});
