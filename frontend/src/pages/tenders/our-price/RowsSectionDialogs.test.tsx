import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import {
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceRowsOfferFixture,
  rowsSectionFixture,
  sectionEstimateFixture,
  sectionKindDefFixture,
  sectionWindowFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type {
  MoneyPair,
  OurPriceOffer,
  SectionConfirmSubject,
  SectionEstimateView,
  SectionKindDef,
  SectionUnpriced,
} from "@/types/domain";

import OurPriceOfferPage from "./OurPriceOfferPage";
import { SectionConfirmDialog, type SectionConfirmDialogProps } from "./SectionConfirmDialog";
import { SectionKindDialog } from "./SectionKindDialog";

const pair = (net: string, shown: string = net): MoneyPair => ({ net, shown });
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

const concrete: SectionKindDef = sectionKindDefFixture({
  title: "Подземная часть",
  code: "4.1",
  unit_label: "м³ бетона",
  unit_code: "M3",
  divisor: "none",
  volume_method: "rows",
  check_families: [{ id: 31, title: "Устройство жб конструкций", unit_code: "M3" }],
  excluded_families: [],
});

const unpriced = (id: number, title: string, overrides: Partial<SectionUnpriced> = {}): SectionUnpriced => ({
  position_item_id: id,
  title,
  reason: "no_rate",
  excluded: false,
  comment: null,
  missing_volume: "800",
  ...overrides,
});
const FIVE = [
  unpriced(1, "Перекрытия подземные", { comment: "включено в надземную часть" }),
  unpriced(2, "Стены"),
  unpriced(3, "Пилоны"),
  unpriced(4, "Балки", { comment: "учтено ниже" }),
  unpriced(5, "Лестницы"),
];
const LOST = unpriced(1, "Перекрытия подземные", { reason: "no_total", missing_volume: null });

/** Смета участника: сумма строк 16 200 м³, у части строк нет семьи. */
function rowsEstimate(overrides: Partial<SectionEstimateView> = {}): SectionEstimateView {
  return sectionEstimateFixture({
    volume_method: "rows",
    request_id: null,
    volume: null,
    volume_state: "check",
    volume_reasons: ["other_rows"],
    model_volume: null,
    check_volume: "16200",
    net_total: pair("680000000", "816000000"),
    check_unit_price: pair("41975", "50370"),
    price_state: "ok",
    volume_source: null,
    missing_volume: "0",
    peers_median_volume: "19400",
    volume_facts: { lump_share: "0.0", no_volume_share: "0.0", other_volume: "3200" },
    rows_count: 58,
    fingerprint: { volume: "fp-volume", price: "fp-price" },
    ...overrides,
  });
}

/** Раздел с недостачей: объём сверен, решения о цене нет. */
const short = (overrides: Partial<SectionEstimateView> = {}) =>
  rowsEstimate({
    volume: "16200",
    volume_state: "confirmed",
    volume_reasons: [],
    price_state: "check",
    missing_volume: "3200",
    unpriced: FIVE,
    ...overrides,
  });

const refusal = (status: number, code: string, message: string) => () =>
  HttpResponse.json({ detail: { code, message } }, { status });

function serve(
  estimates: () => SectionEstimateView[],
  answer?: () => Response,
  kind: SectionKindDef = concrete
) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  const windows = { count: 0 };
  const record = async ({ request }: { request: Request }) => {
    const path = new URL(request.url).pathname.replace(/^\/api\/v1\/section-kinds\/\d+\/?/, "");
    const body = request.method === "DELETE" ? null : await request.json();
    sent.push({ method: request.method, path, body });
    return answer?.() ?? new HttpResponse(null, { status: 204 });
  };
  server.use(
    http.get("/api/v1/section-kinds/:id/estimates", () => {
      windows.count += 1;
      return HttpResponse.json(sectionWindowFixture(estimates(), kind));
    }),
    http.get("/api/units", () =>
      HttpResponse.json([
        { id: 1, code: "M3", name: "Кубический метр", symbol: "м3", dimension: "volume", base_unit_id: null },
      ])
    ),
    http.get("/api/v1/semantic/families", () => HttpResponse.json({ items: [] })),
    http.post("/api/v1/section-kinds/:id/preview", record),
    http.put("/api/v1/section-kinds/:id", record),
    http.put("/api/v1/section-kinds/:id/estimates/:estimateId/:subject", record),
    http.delete("/api/v1/section-kinds/:id/estimates/:estimateId/:subject", record)
  );
  return { sent, windows };
}

function renderConfirm(subject: SectionConfirmSubject = "volume", props: Partial<SectionConfirmDialogProps> = {}) {
  const onClose = vi.fn();
  const client = createTestQueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  renderWithProviders(
    <SectionConfirmDialog
      kindId={1}
      estimateId={9001}
      subject={subject}
      tenderId={5}
      roundId={31}
      stageNo={3}
      vat="shown"
      singleRate={null}
      priceBasis={{ vatRate: "20.00", targetMonth: "2026-09" }}
      hints={{ peersMedianVolume: null, contractsMedian: pair("39800", "47760") }}
      onClose={onClose}
      {...props}
    />,
    { queryClient: client }
  );
  return { onClose, invalidate };
}

const dialog = () => screen.getByRole("dialog");
const confirmButton = () => within(dialog()).getByRole("button", { name: "Подтвердить" });
const radios = () => within(dialog()).getAllByRole("radio");
const radio = (name: RegExp) => within(dialog()).getByRole("radio", { name });
const SUM = /м³ — сумма объёмов строк/;
const OWN = /Своё число/;
const INSIDE = /Внутри раздела/;
const ELSEWHERE = /Не в разделе/;
const own = () => within(dialog()).getByRole("textbox", { name: "Свой объём, м³" });

async function loaded() {
  await screen.findByRole("radio", { name: /Своё число|Не в разделе/ });
  await waitForDialogFocus();
}

describe("окно объёма раздела «сумма строк»", () => {
  it("сумма строк и своё число, варианта модели нет; тексты макета, ничего не выбрано", async () => {
    serve(() => [rowsEstimate()]);
    renderConfirm();
    await loaded();
    expect(text(dialog())).toContain("Объём раздела: подземная часть");
    expect(text(dialog())).toContain("КП Подрядчик А, этап 3. Смета участника не меняется.");
    expect(text(dialog())).toContain(
      "В сумму строк не вошли 3 200 м³: у строк нет семьи каталога или они из другой семьи. Выберите объём: на него делится сумма раздела, 816,00 млн ₽."
    );
    expect(radios()).toHaveLength(2);
    expect(within(dialog()).queryByRole("radio", { name: /модель/ })).not.toBeInTheDocument();
    expect(radio(SUM)).toHaveAccessibleName(/^16\s200 м³ — сумма объёмов строк$/);
    expect(radio(SUM)).toHaveAccessibleDescription(
      /Строки «Устройство жб конструкций» с ценой\.\s*Цена раздела — 50\s370 ₽\/м³\./
    );
    radios().forEach((item) => expect(item).not.toBeChecked());
    expect(confirmButton()).toBeDisabled();
    expect(text(dialog())).toContain("У других участников, медиана — 19 400 м³. Наши договоры, медиана — 47 760 ₽/м³.");
    expect(text(dialog())).not.toContain("пока не решено");
  });

  it("сложить нечего: комплект — только своё число", async () => {
    serve(() => [
      rowsEstimate({
        volume_reasons: ["lump", "empty"],
        check_volume: null,
        check_unit_price: null,
        missing_volume: null,
        volume_facts: { lump_share: "100.0", no_volume_share: "0.0", other_volume: "0" },
      }),
    ]);
    renderConfirm();
    await loaded();
    expect(text(dialog())).toContain(
      "Сложить нечего: стоимость раздела стоит комплектом, «1 м³». Выберите объём: на него делится сумма раздела, 816,00 млн ₽."
    );
    expect(radios()).toHaveLength(1);
    expect(radios()[0]).toHaveAccessibleName("Своё число");
  });

  it.each([
    [["lump"], "16200", "25 % стоимости стоит комплектом, «1 м³». Выберите объём"],
    [["no_volume"], "16200", "У работ на 12 % стоимости нет объёма. Выберите объём"],
    [["empty"], null, "Сложить нечего: у строк бетона нет объёма. Выберите объём"],
  ] as const)("причина %s названа со своим числом", async (reasons, check, expected) => {
    serve(() => [
      rowsEstimate({
        volume_reasons: [...reasons],
        check_volume: check,
        volume_facts: { lump_share: "25.0", no_volume_share: "12.0", other_volume: "0" },
      }),
    ]);
    renderConfirm();
    await loaded();
    expect(text(dialog())).toContain(expected);
  });

  it.each([
    ["1620", true],
    ["1621", false],
  ] as const)("недостача %s из 16 200 м³: цена за куб видна — %s", async (missing, shown) => {
    serve(() => [rowsEstimate({ missing_volume: missing })]);
    renderConfirm();
    await loaded();
    const description = () => radio(SUM);
    if (shown) {
      expect(description()).toHaveAccessibleDescription(/Цена раздела — 50\s370 ₽\/м³\./);
      expect(text(dialog())).not.toContain("добавятся");
    } else {
      expect(description()).toHaveAccessibleDescription(
        /Если цена окажется внутри раздела, к ним добавятся недостающие 1\s621 м³\./
      );
      expect(text(dialog())).not.toContain("Цена раздела");
    }
  });

  it("недостача неизвестна — ни цены, ни обещания добавить кубы", async () => {
    serve(() => [rowsEstimate({ volume_reasons: ["lump"], missing_volume: null })]);
    renderConfirm();
    await loaded();
    expect(text(dialog())).not.toContain("Цена раздела");
    expect(text(dialog())).not.toContain("добавятся");
  });

  it("вопрос о цене открыт — сказано, что раздел останется построчным", async () => {
    serve(() => [short({ volume_state: "check", volume_reasons: ["other_rows"] })]);
    renderConfirm();
    await loaded();
    expect(text(dialog())).toContain(
      "Объём сохранится, но раздел останется построчным, пока не решено, где цена строк без цены."
    );
  });

  it("сумма строк пишется источником check с отпечатком ответа", async () => {
    const { sent } = serve(() => [rowsEstimate()]);
    const { onClose } = renderConfirm();
    await loaded();
    await userEvent.click(radio(SUM));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual([
      { method: "PUT", path: "estimates/9001/volume", body: { source: "check", fingerprint: "fp-volume" } },
    ]);
  });

  it("своё число пишется источником manual; с негодным числом «Подтвердить» заперта", async () => {
    const { sent } = serve(() => [rowsEstimate()]);
    const { onClose } = renderConfirm();
    await loaded();
    await userEvent.click(radio(OWN));
    expect(confirmButton()).toBeDisabled();
    await userEvent.type(own(), "0");
    expect(confirmButton()).toBeDisabled();
    await userEvent.clear(own());
    await userEvent.type(own(), "18000,5");
    await userEvent.click(confirmButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent[0].body).toEqual({ source: "manual", volume: "18000.5", fingerprint: "fp-volume" });
  });

  it("409: окно перечитано, выбор снят", async () => {
    let current = rowsEstimate();
    const { sent, windows } = serve(
      () => [current],
      () => {
        current = rowsEstimate({ check_volume: "17000", fingerprint: { volume: "fp-new", price: "fp-price" } });
        return refusal(409, "coverage_changed", "изменено")();
      }
    );
    const { onClose } = renderConfirm();
    await loaded();
    await userEvent.click(radio(SUM));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(radio(SUM)).toHaveAccessibleName(/^17\s000 м³/));
    radios().forEach((item) => expect(item).not.toBeChecked());
    expect(text(dialog())).toContain("Состав раздела изменился: показаны новые данные, выберите заново.");
    expect(confirmButton()).toBeDisabled();
    expect(windows.count).toBeGreaterThan(1);
    expect(sent).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("строк раздела в смете нет — подтверждать нечего, про модель не говорится", async () => {
    serve(() => [rowsEstimate({ has_rows: false, fingerprint: null, price_state: null, volume_facts: null })]);
    renderConfirm();
    expect(await screen.findByText("Подтверждать нечего: строк раздела в этой смете нет.")).toBeInTheDocument();
    expect(text(dialog())).not.toContain("модели");
  });
});

describe("ставка НДС и месяц приведения в окнах", () => {
  const BOTH: SectionConfirmSubject[] = ["volume", "price"];

  it.each(BOTH)("окно %s: ставка КП и месяц", async (subject) => {
    serve(() => [short()]);
    renderConfirm(subject);
    await loaded();
    expect(text(dialog())).toContain("Цены с НДС 20 %, договоры приведены к сентябрю 2026.");
  });

  it.each([
    [{ vat: "net" }, "Цены без НДС, договоры приведены к сентябрю 2026."],
    [{ singleRate: "22" }, "Цены с НДС 22 %, договоры приведены к сентябрю 2026."],
    [{ priceBasis: { vatRate: "20", targetMonth: null } }, "Цены с НДС 20 %, договоры без приведения."],
    // без сведений о приведении месяц не называется
    [{ priceBasis: undefined }, "Цены с НДС по ставке КП."],
  ] as const)("режим %o", async (props, expected) => {
    serve(() => [short()]);
    renderConfirm("volume", props);
    await loaded();
    expect(text(dialog())).toContain(expected);
  });
});

describe("окно «где цена» раздела «сумма строк»", () => {
  it("пять строк без цены: три и «ещё 2», раскрытие показывает все с примечаниями", async () => {
    serve(() => [short()]);
    renderConfirm("price");
    await loaded();
    expect(text(dialog())).toContain("Где цена: подземная часть");
    expect(text(dialog())).toContain(
      "У 5 строк, в том числе „Перекрытия подземные“, в КП нет цены. Не хватает 3 200 м³. Где подрядчик их учёл?"
    );
    const list = () => within(dialog()).getByRole("list", { name: "Строки без цены" });
    expect(within(list()).getAllByRole("listitem")).toHaveLength(3);
    expect(text(list())).toContain("Примечание участника: „включено в надземную часть“.");
    expect(text(list())).not.toContain("учтено ниже");
    await userEvent.click(within(dialog()).getByRole("button", { name: "ещё 2" }));
    expect(within(list()).getAllByRole("listitem")).toHaveLength(5);
    expect(text(list())).toContain("Примечание участника: „учтено ниже“.");
    expect(radio(INSIDE)).toHaveAccessibleDescription(
      /Раздел сравнивается целиком: к 16\s200 м³ строк с ценой добавятся недостающие 3\s200 м³\./
    );
    expect(radio(ELSEWHERE)).toHaveAccessibleDescription(/остаётся сравнение по строкам/);
  });

  it("свой объём: делитель — ваше число, недостающие не прибавляются", async () => {
    serve(() => [short({ volume: "18000", volume_state: "confirmed_by_admin", volume_source: "manual" })]);
    renderConfirm("price");
    await loaded();
    expect(radio(INSIDE)).toHaveAccessibleDescription(/Раздел сравнивается целиком: делитель — ваше число, 18\s000 м³\./);
    expect(text(dialog())).not.toContain("добавятся");
  });

  it("потерянная сумма запирает оба варианта и называет причину", async () => {
    serve(() => [short({ unpriced: [LOST], missing_volume: "0" })]);
    renderConfirm("price");
    await loaded();
    expect(text(dialog())).toContain("У строки „Перекрытия подземные“ в КП нет суммы.");
    expect(text(dialog())).not.toContain("Где подрядчик");
    expect(radio(INSIDE)).toHaveAttribute("aria-disabled", "true");
    expect(radio(ELSEWHERE)).toHaveAttribute("aria-disabled", "true");
    expect(text(dialog())).toContain(
      "Место цены не подтверждается: у строки потеряна сумма, нужна верная смета."
    );
    expect(confirmButton()).toBeDisabled();
  });

  it("комплекты без объёма: сначала подтвердить объём", async () => {
    serve(() => [
      short({ volume: null, volume_state: "check", volume_reasons: ["lump"], missing_volume: null }),
    ]);
    renderConfirm("price");
    await loaded();
    expect(radio(INSIDE)).toHaveAttribute("aria-disabled", "true");
    expect(radio(ELSEWHERE)).toHaveAttribute("aria-disabled", "true");
    expect(text(dialog())).toContain(
      "Сначала подтвердите объём раздела: без него не посчитать, сколько кубов не хватает."
    );
    expect(text(dialog())).not.toContain("Не хватает");
    expect(confirmButton()).toBeDisabled();
  });

  it.each([
    [INSIDE, "inside"],
    [ELSEWHERE, "elsewhere"],
  ] as const)("запись %s уходит с отпечатком цены", async (name, place) => {
    const { sent } = serve(() => [short()]);
    const { onClose } = renderConfirm("price");
    await loaded();
    await userEvent.click(radio(name));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual([{ method: "PUT", path: "estimates/9001/price", body: { place, fingerprint: "fp-price" } }]);
  });

  it("422 volume_first — понятный текст, окно остаётся", async () => {
    serve(() => [short()], refusal(422, "volume_first", "volume_first"));
    const { onClose } = renderConfirm("price");
    await loaded();
    await userEvent.click(radio(INSIDE));
    await userEvent.click(confirmButton());
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent(
      "Сначала подтвердите объём раздела: без него не посчитать, сколько кубов не хватает."
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["3200", false],
    ["4000", true],
  ] as const)("закрытие без записи: недостача %s перечитывает разбор — %s", async (missing, reread) => {
    serve(() => [short({ missing_volume: missing })]);
    const { invalidate } = renderConfirm("price", {
      shownRow: rowsSectionFixture({
        volume: "16200",
        volume_state: "confirmed",
        check_volume: "16200",
        net_total: pair("680000000", "816000000"),
        price_state: "check",
        price_place: null,
        unpriced: FIVE,
        missing_volume: "3200",
      }),
    });
    await loaded();
    await userEvent.click(within(dialog()).getByRole("button", { name: "Отмена" }));
    expect(invalidate).toHaveBeenCalledTimes(reread ? 1 : 0);
  });
});

/* Страница целиком: кнопка открывает окно, клавиатура и фокус. */

function renderPage(offer: () => OurPriceOffer, role: "admin" | "member" = "admin", query = "") {
  const requests = { count: 0 };
  server.use(
    http.get("/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId", () => {
      requests.count += 1;
      return HttpResponse.json(offer());
    }),
    http.get("/api/v1/tenders/:id", () => new HttpResponse(null, { status: 404 }))
  );
  renderWithProviders(
    <Routes>
      <Route path="/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId" element={<OurPriceOfferPage />} />
    </Routes>,
    {
      initialRoute: `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price/offers/${OUR_PRICE_OFFER_ID}?article=4${query}`,
      initialUser: { id: 1, email: "u@example.test", role },
    }
  );
  return { requests };
}

const asked = () =>
  ourPriceRowsOfferFixture([
    rowsSectionFixture({
      volume: null,
      volume_state: "check",
      volume_reasons: ["other_rows"],
      check_volume: "16200",
      price_state: "check",
      unpriced: FIVE,
      missing_volume: "3200",
      unit_price: null,
      compared: false,
      reason: "volume_check",
      median_pct: null,
    }),
  ]);
const estimateOfPage = () => short({ estimate_id: asked().participants[0].estimate_id! });
const sectionRow = () => screen.findByTestId("section-row-kind:7");

describe("клавиатура и права на странице", () => {
  it.each([
    ["без приведения", undefined, "договоры без приведения."],
    ["с приведением", "2026-09", "договоры приведены к сентябрю 2026."],
  ] as const)("страница передаёт окну ставку КП и месяц: %s", async (_name, month, tail) => {
    serve(() => [estimateOfPage()]);
    const offer = asked();
    offer.participants[0].vat_rate = "20";
    if (month !== undefined) {
      offer.inflation = {
        series_id: 3,
        series_name: "Ряд А",
        series_note: null,
        series_updated_at: null,
        target_month: month,
        has_forecast: false,
        used_years: [],
        sentence: "Цены приведены.",
      };
    }
    renderPage(() => offer, "admin", "&vat_mode=own");
    await userEvent.click(within(await sectionRow()).getByRole("button", { name: /Указать, где цена/ }));
    await loaded();
    expect(text(dialog())).toContain(`Цены с НДС 20 %, ${tail}`);
  });

  it.each([
    ["Проверить объём", SUM, OWN],
    ["Указать, где цена", INSIDE, ELSEWHERE],
  ] as const)("«%s»: выбор стрелками, Esc закрывает, фокус на кнопке", async (name, first, second) => {
    serve(() => [estimateOfPage()]);
    renderPage(asked);
    const opener = within(await sectionRow()).getByRole("button", { name });
    opener.focus();
    await userEvent.keyboard("{Enter}");
    await loaded();
    await waitForDialogFocus();
    // Tab по окну в jsdom гоняется с кадрами Base UI: доступность с клавиатуры — по tabindex
    expect(radio(first)).toHaveAttribute("tabindex", "0");
    act(() => radio(first).focus());
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(radio(second)).toBeChecked());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("member кнопок подтверждения не видит", async () => {
    renderPage(asked, "member");
    const row = await sectionRow();
    expect(row).toHaveTextContent("подтверждает администратор");
    expect(within(row).queryByRole("button", { name: /Проверить объём|Указать, где цена/ })).not.toBeInTheDocument();
  });
});

/* Окно вида. */

function renderKind(canEdit = true, kindId = 1) {
  renderWithProviders(
    <SectionKindDialog kindId={kindId} tenderId={5} roundId={31} canEdit={canEdit} onClose={vi.fn()} />,
    { initialUser: { id: 1, email: "u@example.test", role: canEdit ? "admin" : "member" } }
  );
}

async function opened() {
  await screen.findByTestId("section-estimates");
  await waitForDialogFocus();
}

const contract = (overrides: Partial<SectionEstimateView> = {}) =>
  short({
    estimate_id: 9002,
    offer_id: null,
    contract_id: 11,
    title: "Объект Ясный",
    number: "Д-1",
    unpriced: FIVE.slice(0, 4),
    rows_count: 5,
    ...overrides,
  });
const smeta = (id: number) => screen.getByTestId(`section-estimate-${id}`);

describe("окно вида раздела «сумма строк»", () => {
  it("нет колонки «Модель», вынесенных семей и выбора единицы; у сметы «без цены N из M строк»", async () => {
    serve(() => [rowsEstimate({ unpriced: [FIVE[0]], rows_count: 21 }), contract()]);
    renderKind();
    await opened();
    const heads = within(screen.getByTestId("section-estimates")).getAllByRole("columnheader");
    expect(heads.map((head) => head.textContent)).toEqual(["Смета", "Сумма строк", "Состояние"]);
    expect(screen.queryByTestId("section-excluded-families")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Объём складывается по семьям" })).toHaveTextContent(
      "Устройство жб конструкций"
    );
    expect(screen.queryByRole("textbox", { name: "Подпись единицы" })).not.toBeInTheDocument();
    expect(text(smeta(9001))).toContain("без цены 1 из 21 строки");
    expect(text(smeta(9002))).toContain("без цены 4 из 5 строк");
    expect(text(smeta(9001))).toContain("16 200 м³");
  });

  it("описание сохраняется сразу, без предпросмотра запросов", async () => {
    const { sent } = serve(() => [rowsEstimate()]);
    renderKind();
    await opened();
    const description = screen.getByRole("textbox", { name: "Описание главного объёма" });
    await userEvent.clear(description);
    await userEvent.type(description, "Кубы бетона");
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText("Сохранено.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "PUT", path: "", body: { description: "Кубы бетона", version: 3 } }]);
    expect(screen.queryByTestId("section-preview")).not.toBeInTheDocument();
  });

  it("«Где цена» есть у участника и договора; при потерянной сумме и неизвестной недостаче — нет", async () => {
    serve(() => [
      short(),
      contract(),
      contract({ estimate_id: 9003, unpriced: [LOST] }),
      contract({ estimate_id: 9004, missing_volume: null }),
    ]);
    renderKind();
    await opened();
    const button = (id: number) => within(smeta(id)).queryByRole("button", { name: "Где цена" });
    expect(button(9001)).toBeInTheDocument();
    expect(button(9002)).toBeInTheDocument();
    expect(button(9003)).not.toBeInTheDocument();
    expect(button(9004)).not.toBeInTheDocument();
  });

  it("member: ни «Где цена», ни подтверждения объёма, описание только читается", async () => {
    serve(() => [contract()]);
    renderKind(false);
    await opened();
    expect(screen.queryByRole("button", { name: /Где цена|объём/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByTestId("section-excluded-families")).not.toBeInTheDocument();
    expect(text(smeta(9002))).toContain("без цены 4 из 5 строк");
  });

  it("панель объёма: сумма строк и своё число, модели нет; панель цены называет три строки", async () => {
    const { sent } = serve(() => [contract({ unpriced: FIVE, rows_count: 9 })]);
    renderKind();
    await opened();
    await userEvent.click(within(smeta(9002)).getByRole("button", { name: "Где цена" }));
    expect(text(screen.getByTestId("confirm-price"))).toContain(
      "Без цены: „Перекрытия подземные“, „Стены“, „Пилоны“ и ещё 2"
    );
    await userEvent.click(within(smeta(9002)).getByRole("button", { name: "Изменить объём" }));
    const panel = screen.getByTestId("confirm-volume");
    expect(within(panel).queryByRole("button", { name: /Модель/ })).not.toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /Сумма строк 16\s200 м³/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Подтвердить" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ source: "check", fingerprint: "fp-volume" });
  });

  it("подтверждения названы: сумма строк, а у снятых — что изменилось", async () => {
    const record = {
      volume_source: null,
      price_place: null,
      confirmed_at: "2026-09-01T10:00:00Z",
      confirmed_by: { id: 1, email: "a@example.test" },
    };
    serve(() => [
      rowsEstimate({
        confirmations: [
          { ...record, subject: "volume", active: true, volume: "16200", volume_source: "check", changed: [] },
          {
            ...record,
            subject: "price",
            active: false,
            volume: null,
            price_place: "inside",
            changed: ["base", "families", "method", "missing", "rows", "sum", "unpriced"],
          },
        ],
      }),
    ]);
    renderKind();
    await opened();
    expect(text(smeta(9001))).toContain("объём 16 200 м³ (сумма строк)");
    expect(text(smeta(9001))).toContain(
      "снято: изменились объём раздела, семьи, способ объёма, недостающие кубы, строки раздела, сумма объёмов строк, строки без цены"
    );
  });

  it("«Не в разделе» у договора: разбор перечитан, договор ушёл из вилки", async () => {
    let elsewhere = false;
    serve(
      () => [contract()],
      () => {
        elsewhere = true;
        return new HttpResponse(null, { status: 204 });
      }
    );
    const page = renderPage(() => {
      const offer = ourPriceRowsOfferFixture();
      const [first, ...rest] = offer.section_rows!;
      if (!elsewhere || first.type !== "kind" || first.history === null) return offer;
      return {
        ...offer,
        section_rows: [
          { ...first, history: { ...first.history, contracts: first.history.contracts.slice(1) } },
          ...rest,
        ],
      };
    });
    const row = await sectionRow();
    expect(text(row)).toContain("по 3 договорам");
    await userEvent.click(screen.getByTestId("section-toggle-kind:7"));
    await userEvent.click(await screen.findByRole("button", { name: "Изменить описание" }));
    await opened();
    await userEvent.click(within(smeta(9002)).getByRole("button", { name: "Где цена" }));
    const before = page.requests.count;
    await act(async () => {
      await userEvent.click(within(smeta(9002)).getByRole("button", { name: "Не в разделе" }));
    });
    await waitFor(() => expect(page.requests.count).toBeGreaterThan(before));
    await waitFor(() => expect(text(screen.getByTestId("section-row-kind:7"))).toContain("по 2 договорам"));
  });
});
