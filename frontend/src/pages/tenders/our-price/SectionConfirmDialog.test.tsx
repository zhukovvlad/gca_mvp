import { act, screen, waitFor, within } from "@testing-library/react";
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { qk } from "@/services/queryKeys";
import { holdRequests } from "@/test/hold";
import {
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceSectionOfferFixture,
  sectionEstimateFixture,
  sectionKindDefFixture,
  sectionKindFixture,
  sectionWindowFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type {
  MoneyPair,
  OurPriceOffer,
  SectionConfirmSubject,
  SectionEstimateBasisRow,
  SectionEstimateView,
  SectionKindDef,
  SectionUnpriced,
} from "@/types/domain";

import OurPriceOfferPage from "./OurPriceOfferPage";
import { SectionConfirmDialog, type SectionConfirmDialogProps } from "./SectionConfirmDialog";

const WINDOW = "/api/v1/section-kinds/1/estimates";
const pair = (net: string, shown: string = net): MoneyPair => ({ net, shown });
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

const piles: SectionKindDef = sectionKindDefFixture({
  title: "Буросекущиеся сваи",
  unit_label: "м³ бетона",
  unit_code: "M3",
  divisor: "none",
});

function basisRow(id: number, title: string, volume: string | null = "620", thickness: number | string | null = null) {
  return {
    position_item_id: id,
    title,
    unit_code: "M3",
    volume,
    thickness_mm: thickness,
    thickness_from: null,
  } satisfies SectionEstimateBasisRow;
}
const REINFORCED = basisRow(1, "Сваи армированные");
const PLAIN = basisRow(2, "Сваи без армирования");

/** Смета на проверке объёма: модель 620, сверка `check`. */
function checking(check = "1240", overrides: Partial<SectionEstimateView> = {}): SectionEstimateView {
  return sectionEstimateFixture({
    volume: "620",
    volume_state: "check",
    volume_reasons: ["mismatch"],
    model_volume: "620",
    check_volume: check,
    net_total: pair("52390000", "63915800"),
    model_basis: [REINFORCED],
    check_basis: [REINFORCED, PLAIN],
    model_unit_price: pair("84500", "103090"),
    check_unit_price: pair("42250", "51545"),
    fingerprint: { volume: `fp-volume-${check}`, price: "fp-price" },
    ...overrides,
  });
}

const unpriced = (overrides: Partial<SectionUnpriced> = {}): SectionUnpriced => ({
  position_item_id: 9,
  title: "Армирование стены",
  reason: "no_rate",
  excluded: false,
  comment: "не включено в стоимость",
  ...overrides,
});

const conflict = () => HttpResponse.json({ detail: { code: "coverage_changed", message: "изменено" } }, { status: 409 });

interface Sent {
  path: string;
  body: unknown;
}

function serve(estimate: () => SectionEstimateView, answer?: () => Response | undefined) {
  const sent: Sent[] = [];
  const windows: URL[] = [];
  server.use(
    http.get(WINDOW, ({ request }) => {
      windows.push(new URL(request.url));
      return HttpResponse.json(sectionWindowFixture([estimate()], piles));
    }),
    http.put("/api/v1/section-kinds/1/estimates/:estimateId/:subject", async ({ request }) => {
      const path = new URL(request.url).pathname.replace("/api/v1/section-kinds/1/estimates/", "");
      sent.push({ path, body: await request.json() });
      return answer?.() ?? new HttpResponse(null, { status: 204 });
    })
  );
  return { sent, windows };
}

function renderDialog(
  subject: SectionConfirmSubject = "volume",
  props: Partial<SectionConfirmDialogProps> = {},
  client = createTestQueryClient()
) {
  const onClose = vi.fn();
  renderWithProviders(
    <SectionConfirmDialog
      kindId={1}
      estimateId={9001}
      subject={subject}
      tenderId={5}
      roundId={31}
      stageNo={3}
      vat="net"
      singleRate={null}
      hints={{ peersMedianVolume: "1240", contractsMedian: pair("39900", "48678") }}
      onClose={onClose}
      {...props}
    />,
    { queryClient: client }
  );
  return { onClose, client };
}

const dialog = () => screen.getByRole("dialog");
const confirmButton = () => within(dialog()).getByRole("button", { name: "Подтвердить" });
const radio = (name: RegExp) => within(dialog()).getByRole("radio", { name });
const MODEL = /620 м³ — выбрала модель/;
const CHECK = /1\s240 м³ — сверка по каталогу/;
const OWN = /Своё число/;
const own = () => within(dialog()).getByRole("textbox", { name: "Свой объём, м³" });
const changed = () => within(dialog()).queryByText(/Состав раздела изменился/);

async function loaded() {
  await screen.findByRole("radio", { name: /Своё число|Не в разделе/ });
  await waitForDialogFocus();
}

async function refetch(client: ReturnType<typeof createTestQueryClient>) {
  await act(() => client.refetchQueries({ queryKey: qk.sectionKinds.all }));
}

afterEach(() => focusManager.setFocused(undefined));

describe("окно объёма: что показано", () => {
  it("модель и сверка со строками и ценой за единицу, своё число, ориентиры; ничего не выбрано", async () => {
    serve(() => checking());
    renderDialog();
    await loaded();
    expect(text(dialog())).toContain("Объём раздела: буросекущиеся сваи");
    expect(text(dialog())).toContain("КП Подрядчик А, этап 3. Смета участника не меняется.");
    expect(text(dialog())).toContain(
      "Два расчёта объёма не сходятся. Выберите верный: на него делится сумма раздела, 52,39 млн ₽."
    );
    expect(radio(MODEL)).toHaveAccessibleDescription(/Сваи армированные\s*620 м³/);
    expect(radio(MODEL)).toHaveAccessibleDescription(/Не учтено: Сваи без армирования, 620 м³\./);
    expect(radio(MODEL)).toHaveAccessibleDescription(/Цена раздела — 84\s500 ₽\/м³\./);
    expect(radio(CHECK)).toHaveAccessibleDescription(/Сваи армированные\s*620 м³\s*Сваи без армирования\s*620 м³/);
    expect(radio(CHECK)).toHaveAccessibleDescription(/Цена раздела — 42\s250 ₽\/м³\./);
    expect(within(dialog()).getAllByRole("radio")).toHaveLength(3);
    within(dialog())
      .getAllByRole("radio")
      .forEach((item) => expect(item).not.toBeChecked());
    expect(confirmButton()).toBeDisabled();
    expect(text(dialog())).toContain("У других участников, медиана — 1 240 м³. Наши договоры, медиана — 39 900 ₽/м³.");
    expect(text(dialog())).toContain("Описание раздела и другие сметы — в раскрытом разделе");
  });

  it("режим «с НДС» и единая ставка: деньги из shown, ставка уходит в запрос", async () => {
    const { windows } = serve(() => checking());
    renderDialog("volume", { vat: "shown", singleRate: "22" });
    await loaded();
    expect(text(dialog())).toContain("63,92 млн ₽");
    expect(radio(MODEL)).toHaveAccessibleDescription(/103\s090 ₽\/м³/);
    expect(text(dialog())).toContain("48 678 ₽/м³");
    expect(windows[0].searchParams.get("single_rate")).toBe("22");
    expect([windows[0].searchParams.get("tender_id"), windows[0].searchParams.get("round_id")]).toEqual(["5", "31"]);
  });

  it("источника без числа нет; без договоров сказано, что объём сохранится", async () => {
    serve(() => checking("1240", { model_volume: null, model_basis: [], model_unit_price: null }));
    renderDialog("volume", { hints: { peersMedianVolume: null, contractsMedian: null } });
    await loaded();
    expect(within(dialog()).queryByRole("radio", { name: /выбрала модель/ })).not.toBeInTheDocument();
    expect(within(dialog()).getAllByRole("radio")).toHaveLength(2);
    expect(text(dialog())).toContain(
      "Наших договоров с таким разделом нет: объём сохранится, а сравнение появится вместе с договором."
    );
    expect(text(dialog())).not.toContain("У других участников");
  });

  it("нет сверки — только модель и своё число, причина названа", async () => {
    serve(() =>
      checking("1240", { check_volume: null, check_basis: [], check_unit_price: null, volume_reasons: ["no_check"] })
    );
    renderDialog();
    await loaded();
    expect(within(dialog()).queryByRole("radio", { name: /сверка по каталогу/ })).not.toBeInTheDocument();
    expect(within(dialog()).getAllByRole("radio")).toHaveLength(2);
    expect(radio(MODEL)).not.toHaveAccessibleDescription(/Не учтено/);
    expect(text(dialog())).toContain("Сверить не с чем. Выберите объём: на него делится сумма раздела, 52,39 млн ₽.");
  });

  it("строка с толщиной показывает делитель; дробная толщина приходит строкой", async () => {
    serve(() => checking("1240", { model_basis: [basisRow(1, "Стена", "2910", "162.5")] }));
    renderDialog();
    await loaded();
    expect(radio(MODEL)).toHaveAccessibleDescription(/Стена\s*2\s910 м³ ÷ 162,5 мм/);
  });
});

describe("окно объёма: запись", () => {
  it.each([
    [MODEL, "model"],
    [CHECK, "check"],
  ])("%s уходит источником без числа, с отпечатком показанного ответа; окно закрывается", async (name, source) => {
    const { sent } = serve(() => checking());
    const { onClose } = renderDialog();
    await loaded();
    await userEvent.click(radio(name));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual([{ path: "9001/volume", body: { source, fingerprint: "fp-volume-1240" } }]);
  });

  it("своё число «1 300,5» уходит как 1300.5; набор в поле сам выбирает вариант", async () => {
    const { sent } = serve(() => checking());
    renderDialog();
    await loaded();
    await userEvent.type(own(), "1 300,5");
    expect(radio(OWN)).toBeChecked();
    await userEvent.click(confirmButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ source: "manual", volume: "1300.5", fingerprint: "fp-volume-1240" });
  });

  it.each(["", "0", "abc"])("своё число «%s» не уходит", async (value) => {
    const { sent } = serve(() => checking());
    renderDialog();
    await loaded();
    await userEvent.click(radio(OWN));
    if (value !== "") await userEvent.type(own(), value);
    expect(confirmButton()).toBeDisabled();
    await userEvent.type(own(), "{Enter}");
    expect(sent).toEqual([]);
  });

  it("Enter в поле своего числа подтверждает", async () => {
    const { sent } = serve(() => checking());
    renderDialog();
    await loaded();
    await userEvent.type(own(), "100{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it("отказ сервера назван его словами, окно открыто", async () => {
    serve(
      () => checking(),
      () => HttpResponse.json({ detail: "объём не принят" }, { status: 400 })
    );
    const { onClose } = renderDialog();
    await loaded();
    await userEvent.click(radio(MODEL));
    await userEvent.click(confirmButton());
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent("объём не принят");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("окно: только свежий ответ", () => {
  it("в кэше 1 240, сервер отдаёт 1 300: до ответа выбирать нечего, затем новые числа и строки", async () => {
    const client = createTestQueryClient();
    client.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, gcTime: Infinity } });
    client.setQueryData(qk.sectionKinds.window(1, 5, 31), sectionWindowFixture([checking("1240")], piles));
    const { sent } = serve(() =>
      checking("1300", { check_basis: [REINFORCED, basisRow(3, "Сваи новые", "680")] })
    );
    const hold = holdRequests("get", WINDOW);
    renderDialog("volume", {}, client);
    await waitFor(() => expect(hold.seen.count).toBe(1));
    expect(within(dialog()).queryByRole("radio")).not.toBeInTheDocument();
    expect(text(dialog())).not.toContain("1 240 м³ —");
    expect(confirmButton()).toBeDisabled();

    hold.release();
    await loaded();
    expect(radio(/1\s300 м³ — сверка/)).toHaveAccessibleDescription(/Сваи новые\s*680 м³/);
    await userEvent.click(radio(/1\s300 м³ — сверка/));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ source: "check", fingerprint: "fp-volume-1300" });
  });

  it("новый ответ с другим отпечатком снимает выбор и объясняет; выбор заново шлёт новый отпечаток", async () => {
    let check = "1240";
    const { sent } = serve(() => checking(check));
    const { client } = renderDialog();
    await loaded();
    await userEvent.click(radio(CHECK));
    expect(changed()).not.toBeInTheDocument();
    check = "1300";
    await refetch(client);
    expect(await within(dialog()).findByText(/Состав раздела изменился/)).toBeInTheDocument();
    within(dialog())
      .getAllByRole("radio")
      .forEach((item) => expect(item).not.toBeChecked());
    expect(confirmButton()).toBeDisabled();
    await userEvent.click(radio(/1\s300 м³/));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ source: "check", fingerprint: "fp-volume-1300" });
  });

  it("тот же отпечаток после возврата окна браузера в фокус: выбор и своё число на месте", async () => {
    const { windows } = serve(() => checking());
    renderDialog();
    await loaded();
    await userEvent.type(own(), "100");
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(windows).toHaveLength(2));
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(radio(OWN)).toBeChecked();
    expect(own()).toHaveValue("100");
    expect(changed()).not.toBeInTheDocument();
  });

  it("смена отпечатка цены не трогает выбор объёма", async () => {
    let price = "p1";
    serve(() => checking("1240", { fingerprint: { volume: "v", price } }));
    const { client } = renderDialog();
    await loaded();
    await userEvent.click(radio(MODEL));
    price = "p2";
    await refetch(client);
    expect(radio(MODEL)).toBeChecked();
    expect(changed()).not.toBeInTheDocument();
  });

  it("409 coverage_changed: окно перечитано, выбор снят, повторной записи нет", async () => {
    let check = "1240";
    const { sent, windows } = serve(
      () => checking(check),
      () => {
        check = "1300";
        return conflict();
      }
    );
    const { onClose } = renderDialog();
    await loaded();
    await userEvent.click(radio(CHECK));
    await userEvent.click(confirmButton());
    expect(await within(dialog()).findByText(/Состав раздела изменился/)).toBeInTheDocument();
    expect(radio(/1\s300 м³/)).not.toBeChecked();
    expect(windows).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect(confirmButton()).toBeDisabled();
    expect(within(dialog()).queryByRole("alert")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("409 при прежнем отпечатке тоже снимает выбор", async () => {
    serve(() => checking(), conflict);
    renderDialog();
    await loaded();
    await userEvent.click(radio(MODEL));
    await userEvent.click(confirmButton());
    expect(await within(dialog()).findByText(/Состав раздела изменился/)).toBeInTheDocument();
    expect(radio(MODEL)).not.toBeChecked();
  });

  it("409, а перечитать не удалось: ошибка видна, по прежним числам записать нельзя", async () => {
    let broken = false;
    const { sent } = serve(
      () => checking(),
      () => {
        broken = true;
        return conflict();
      }
    );
    server.use(
      http.get(WINDOW, () =>
        broken
          ? HttpResponse.json({ detail: "сервер не ответил" }, { status: 500 })
          : HttpResponse.json(sectionWindowFixture([checking()], piles))
      )
    );
    const { client } = renderDialog();
    await loaded();
    await userEvent.click(radio(CHECK));
    await userEvent.click(confirmButton());
    expect(await within(dialog()).findByRole("alert")).toHaveTextContent("сервер не ответил");
    expect(changed()).not.toBeInTheDocument();
    await userEvent.click(radio(CHECK));
    expect(confirmButton()).toBeDisabled();
    expect(sent).toHaveLength(1);

    broken = false;
    await refetch(client);
    await waitFor(() => expect(within(dialog()).queryByRole("alert")).not.toBeInTheDocument());
    await userEvent.click(radio(CHECK));
    expect(confirmButton()).toBeEnabled();
  });

  it("свежая смета без оценённого раздела: объём не подтвердить", async () => {
    serve(() => checking("1240", { price_state: "none", net_total: null }));
    renderDialog();
    expect(await screen.findByText(/подрядчик не оценил этот раздел/)).toBeInTheDocument();
    expect(within(dialog()).queryByRole("radio")).not.toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
  });

  it("строк без цены в свежей смете уже нет: место цены не подтвердить", async () => {
    serve(() => sectionEstimateFixture());
    renderDialog("price");
    expect(await screen.findByText(/строк без цены в разделе нет/)).toBeInTheDocument();
    expect(within(dialog()).queryByRole("radio")).not.toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
  });

  it("ответ по смете пропал — подтверждать нечего", async () => {
    serve(() => checking("1240", { fingerprint: null }));
    renderDialog();
    expect(await screen.findByText(/Подтверждать пока нечего/)).toBeInTheDocument();
    expect(within(dialog()).queryByRole("radio")).not.toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
  });

  it("отказ загрузки назван", async () => {
    server.use(http.get(WINDOW, () => HttpResponse.json({ detail: "нет такого вида" }, { status: 404 })));
    renderDialog();
    expect(await screen.findByText("нет такого вида")).toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
  });
});

describe("окно цены", () => {
  const priceEstimate = (rows: SectionUnpriced[], overrides: Partial<SectionEstimateView> = {}) =>
    sectionEstimateFixture({ price_state: "check", unpriced: rows, ...overrides });
  const INSIDE = /Внутри раздела/;
  const ELSEWHERE = /Не в разделе/;

  it.each([
    ["обычная строка без цены", [unpriced()], [true, true], null],
    ["вынесенная без цены", [unpriced({ excluded: true })], [false, true], /без цены вынесенная работа/],
    ["у своей строки потеряна сумма", [unpriced({ reason: "no_total" })], [false, false], /у строки потеряна сумма/],
  ] as const)("%s: доступность вариантов и причина", async (_, rows, enabled, note) => {
    serve(() => priceEstimate([...rows]));
    renderDialog("price");
    await loaded();
    expect(text(dialog())).toContain("Где цена: буросекущиеся сваи");
    expect(text(dialog())).toContain("Примечание участника: „не включено в стоимость“.");
    expect([INSIDE, ELSEWHERE].map((name) => radio(name).getAttribute("aria-disabled") !== "true")).toEqual([
      ...enabled,
    ]);
    if (note === null) expect(text(dialog())).not.toContain("недоступно");
    else expect(text(dialog())).toMatch(note);
    expect(confirmButton()).toBeDisabled();
  });

  it("потерянная сумма: выбрать и отправить нечего", async () => {
    const { sent } = serve(() => priceEstimate([unpriced({ reason: "no_total" })]));
    renderDialog("price");
    await loaded();
    expect(text(dialog())).toContain("У строки „Армирование стены“ в КП нет суммы. Где подрядчик её учёл?");
    await userEvent.click(radio(INSIDE));
    await userEvent.click(radio(ELSEWHERE));
    expect(confirmButton()).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it("вынесенная без цены: «Не в разделе» записывается, «Внутри» не выбирается", async () => {
    const { sent } = serve(() => priceEstimate([unpriced({ excluded: true })]));
    renderDialog("price");
    await loaded();
    await userEvent.click(radio(INSIDE));
    expect(confirmButton()).toBeDisabled();
    await userEvent.click(radio(ELSEWHERE));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ path: "9001/price", body: { place: "elsewhere", fingerprint: "fp-price" } });
  });

  it.each([
    [INSIDE, "inside"],
    [ELSEWHERE, "elsewhere"],
  ])("обычная строка: %s уходит с отпечатком цены", async (name, place) => {
    const { sent } = serve(() => priceEstimate([unpriced()]));
    renderDialog("price");
    await loaded();
    await userEvent.click(radio(name));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ path: "9001/price", body: { place, fingerprint: "fp-price" } });
  });

  it("несколько строк: названы все, примечания — по строкам", async () => {
    serve(() => priceEstimate([unpriced(), unpriced({ position_item_id: 10, title: "Откачка", comment: "учтено выше" })]));
    renderDialog("price");
    await loaded();
    expect(text(dialog())).toContain(
      "У строк „Армирование стены“, „Откачка“ в КП нет цены. Где подрядчик их учёл?"
    );
    expect(text(dialog())).toContain("Примечание участника у „Откачка“: учтено выше");
  });

  it("выбор стрелками", async () => {
    serve(() => priceEstimate([unpriced()]));
    renderDialog("price");
    await loaded();
    act(() => radio(INSIDE).focus());
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(radio(ELSEWHERE)).toBeChecked());
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(radio(INSIDE)).toBeChecked());
  });
});

describe("«Изменить»: отмечен нынешний выбор", () => {
  const record = {
    active: true,
    volume: null,
    volume_source: null,
    price_place: null,
    confirmed_at: "2026-03-14T09:30:00+00:00",
    confirmed_by: { id: 1, email: "a@example.test" },
    changed: [],
  };

  it.each([
    ["model", MODEL],
    ["check", CHECK],
  ] as const)("объём из источника %s", async (volume_source, name) => {
    serve(() =>
      checking("1240", {
        volume_state: "confirmed_by_admin",
        confirmations: [{ ...record, subject: "volume", volume: "620", volume_source }],
      })
    );
    renderDialog();
    await loaded();
    expect(radio(name)).toBeChecked();
    expect(confirmButton()).toBeEnabled();
  });

  it("своё число — в поле с запятой", async () => {
    serve(() =>
      checking("1240", {
        volume_state: "confirmed_by_admin",
        confirmations: [{ ...record, subject: "volume", volume: "1300.500000", volume_source: "manual" }],
      })
    );
    renderDialog();
    await loaded();
    expect(radio(OWN)).toBeChecked();
    expect(own()).toHaveValue("1300,5");
  });

  it.each([
    ["inside", /Внутри раздела/],
    ["elsewhere", /Не в разделе/],
  ] as const)("место цены %s", async (price_place, name) => {
    serve(() =>
      sectionEstimateFixture({
        unpriced: [unpriced()],
        confirmations: [{ ...record, subject: "price", price_place }],
      })
    );
    renderDialog("price");
    await loaded();
    expect(radio(name)).toBeChecked();
  });

  it("снятое подтверждение не отмечается", async () => {
    serve(() =>
      checking("1240", {
        confirmations: [{ ...record, active: false, subject: "volume", volume_source: "model" }],
      })
    );
    renderDialog();
    await loaded();
    expect(radio(MODEL)).not.toBeChecked();
  });
});

describe("окно на странице разбора", () => {
  const OFFER = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId";
  const ROUTE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price/offers/${OUR_PRICE_OFFER_ID}`;

  const onCheck = () =>
    sectionKindFixture({
      title: "Буросекущиеся сваи",
      unit_label: "м³ бетона",
      net_total: pair("52390000", "63915800"),
      volume: "620",
      volume_state: "check",
      volume_reasons: ["mismatch"],
      model_volume: "620",
      check_volume: "1240",
      compared: false,
      reason: "volume_check",
      median_pct: null,
    });
  const confirmed = (compared: boolean) =>
    sectionKindFixture({
      title: "Буросекущиеся сваи",
      unit_label: "м³ бетона",
      volume: "1240",
      volume_state: "confirmed_by_admin",
      compared,
      reason: compared ? null : "no_history",
      median_pct: compared ? "7.6" : null,
      ...(compared ? {} : { history: null }),
    });

  function renderPage(offer: () => OurPriceOffer, role: "admin" | "member" = "admin") {
    let requests = 0;
    server.use(
      http.get(OFFER, () => {
        requests += 1;
        return HttpResponse.json(offer());
      }),
      http.get("/api/v1/tenders/:id", () => new HttpResponse(null, { status: 404 }))
    );
    renderWithProviders(
      <Routes>
        <Route path="/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId" element={<OurPriceOfferPage />} />
      </Routes>,
      { initialRoute: `${ROUTE}?article=11`, initialUser: { id: 1, email: "u@example.test", role } }
    );
    return { requests: () => requests };
  }

  const byVolume = (offer: OurPriceOffer): OurPriceOffer => ({
    ...offer,
    tender: { ...offer.tender, price_basis: "volume" },
  });
  const row = () => screen.findByTestId("section-row-kind:1");
  const ask = async () => within(await row()).getByRole("button", { name: "Проверить объём" });

  it.each([
    ["area", () => ourPriceSectionOfferFixture([onCheck()])],
    ["volume", () => byVolume(ourPriceSectionOfferFixture([onCheck()]))],
  ] as const)("%s: кнопка открывает окно этого участника и раздела", async (_, offer) => {
    const { windows } = serve(() => checking());
    renderPage(offer);
    await userEvent.click(await ask());
    await loaded();
    expect(text(dialog())).toContain("Объём раздела: буросекущиеся сваи");
    expect(windows[0].pathname).toBe(WINDOW);
  });

  it("member видит «подтверждает администратор» и не видит кнопок", async () => {
    renderPage(() => ourPriceSectionOfferFixture([onCheck()]), "member");
    expect(await row()).toHaveTextContent("подтверждает администратор");
    expect(screen.queryByRole("button", { name: "Проверить объём" })).not.toBeInTheDocument();
  });

  it.each([
    [true, "+7,6 %"],
    [false, "объём подтверждён, аналогов пока нет"],
  ] as const)("после записи разбор перечитан под слоем пересчёта (аналоги: %s)", async (compared, expected) => {
    let done = false;
    serve(
      () => checking(),
      () => {
        done = true;
        return undefined;
      }
    );
    const page = renderPage(() => ourPriceSectionOfferFixture([done ? confirmed(compared) : onCheck()]));
    await userEvent.click(await ask());
    await loaded();
    const hold = holdRequests("get", OFFER);
    await userEvent.click(radio(CHECK));
    await userEvent.click(confirmButton());
    await waitFor(() => expect(hold.seen.count).toBe(1));
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    hold.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await row()).toHaveTextContent(expected);
    expect(page.requests()).toBe(2);
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("Esc закрывает без записи и возвращает фокус на кнопку; разбор не перечитывается", async () => {
    const { sent } = serve(() => checking());
    const page = renderPage(() =>
      ourPriceSectionOfferFixture([{ ...onCheck(), net_total: pair("52390000.00", "63915800.00") }])
    );
    const button = await ask();
    act(() => button.focus());
    await userEvent.keyboard("{Enter}");
    await loaded();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(button).toHaveFocus());
    expect(sent).toEqual([]);
    expect(page.requests()).toBe(1);
  });

  it("числа окна разошлись с разбором: закрытие без записи перечитывает разбор", async () => {
    serve(() => checking("1300"));
    const page = renderPage(() => ourPriceSectionOfferFixture([onCheck()]));
    await userEvent.click(await ask());
    await loaded();
    expect(page.requests()).toBe(1);
    await userEvent.click(within(dialog()).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(page.requests()).toBe(2));
  });

  it.each([
    ["место цены прежнее", "inside", 1],
    ["место цены сменил другой администратор", "elsewhere", 2],
  ] as const)("%s: закрытие без записи", async (_, place, requests) => {
    const lines = [unpriced()];
    serve(() =>
      checking("1240", {
        price_state: place === "inside" ? "inside" : "check",
        unpriced: lines,
        confirmations: [
          {
            subject: "price",
            active: true,
            volume: null,
            volume_source: null,
            price_place: place,
            confirmed_at: "2026-03-14T09:30:00+00:00",
            confirmed_by: { id: 2, email: "b@example.test" },
            changed: [],
          },
        ],
      })
    );
    const page = renderPage(() =>
      ourPriceSectionOfferFixture([{ ...onCheck(), price_state: "inside", price_place: "inside", unpriced: lines }])
    );
    await userEvent.click(within(await row()).getByRole("button", { name: "Изменить место цены" }));
    await loaded();
    await userEvent.click(within(dialog()).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(page.requests()).toBe(requests));
  });

  it("«Изменить» открывает то же окно; после записи фокус — на строке раздела, если кнопка пропала", async () => {
    let done = false;
    serve(
      () =>
        checking("1240", {
          confirmations: [
            {
              subject: "volume",
              active: true,
              volume: "1240",
              volume_source: "check",
              price_place: null,
              confirmed_at: "2026-03-14T09:30:00+00:00",
              confirmed_by: { id: 1, email: "a@example.test" },
              changed: [],
            },
          ],
        }),
      () => {
        done = true;
        return undefined;
      }
    );
    renderPage(() => ourPriceSectionOfferFixture([done ? confirmed(true) : onCheck()]));
    await userEvent.click(await ask());
    await loaded();
    await userEvent.click(confirmButton());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("section-toggle-kind:1")).toHaveFocus());
    await userEvent.click(within(await row()).getByRole("button", { name: "Изменить объём" }));
    await loaded();
    expect(radio(CHECK)).toBeChecked();
  });
});
