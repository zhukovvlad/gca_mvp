import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import {
  sectionEstimateFixture,
  sectionKindDefFixture,
  sectionWindowFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";
import { OUR_PRICE_POLL_MS } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type { SectionKindWindow, SectionUnpriced } from "@/types/domain";

import { SectionKindDialog } from "./SectionKindDialog";

const WINDOW = "/api/v1/section-kinds/1/estimates";
const units = [
  { id: 1, code: "M3", name: "Кубический метр", symbol: "м3", dimension: "volume", base_unit_id: null },
  { id: 2, code: "M2", name: "Квадратный метр", symbol: "м2", dimension: "area", base_unit_id: null },
  { id: 3, code: "TON", name: "Тонна", symbol: "т", dimension: "mass", base_unit_id: null },
  { id: 4, code: "PCS", name: "Штука", symbol: "шт", dimension: "count", base_unit_id: null },
];
const family = (id: number, title: string, unit_code: string) => ({ id, title, unit_code, unit_symbol: unit_code });
const text = (node: HTMLElement) => node.textContent?.replace(/\s+/g, " ") ?? "";

/** Тело и адрес каждой записи — по порядку отправки. */
interface Sent {
  method: string;
  path: string;
  body: unknown;
}

function serve(window: () => SectionKindWindow, answers: Partial<Record<string, () => Response>> = {}) {
  const sent: Sent[] = [];
  const seen = { window: 0 };
  const record = async ({ request }: { request: Request }) => {
    const path = new URL(request.url).pathname.replace("/api/v1/section-kinds/", "");
    const body = request.method === "DELETE" ? null : await request.json();
    sent.push({ method: request.method, path, body });
    const answer = answers[`${request.method} ${path}`];
    if (answer) return answer();
    if (path.endsWith("/preview")) return HttpResponse.json({ requests: 4, reserve_usd: "0.1234" });
    return path === "1" ? HttpResponse.json(window().kind) : new HttpResponse(null, { status: 204 });
  };
  server.use(
    http.get(WINDOW, ({ request }) => {
      seen.window += 1;
      const url = new URL(request.url);
      expect([url.searchParams.get("tender_id"), url.searchParams.get("round_id")]).toEqual(["5", "31"]);
      return HttpResponse.json(window());
    }),
    http.get("/api/units", () => HttpResponse.json(units)),
    http.get("/api/v1/semantic/families", () =>
      HttpResponse.json({
        items: [
          family(31, "Бетонирование стены", "M3"),
          family(32, "Грунтовые анкеры", "PCS"),
          family(33, "Бетонирование свай", "M3"),
          family(34, "Цементация грунта", "M"),
        ],
      })
    ),
    http.post("/api/v1/section-kinds/1/preview", record),
    http.put("/api/v1/section-kinds/1", record),
    http.put("/api/v1/section-kinds/1/estimates/:estimateId/:subject", record),
    http.delete("/api/v1/section-kinds/1/estimates/:estimateId/:subject", record)
  );
  return { sent, seen };
}

function renderDialog(canEdit = true, client = createTestQueryClient()) {
  const onClose = vi.fn();
  renderWithProviders(
    <SectionKindDialog kindId={1} tenderId={5} roundId={31} canEdit={canEdit} onClose={onClose} />,
    { queryClient: client, initialUser: { id: 1, email: "u@example.test", role: canEdit ? "admin" : "member" } }
  );
  return { onClose, client };
}

async function opened() {
  await screen.findByTestId("section-estimates");
  await waitForDialogFocus();
}

const description = () => screen.getByRole("textbox", { name: "Описание главного объёма" });
const save = () => screen.getByRole("button", { name: /^(Сохранить|Подтвердить и сохранить)$/ });
const conflict = (code: string) => () =>
  HttpResponse.json({ detail: { code, message: "изменено" } }, { status: 409 });

describe("окно вида: чтение", () => {
  it("member видит описание, единицу, семьи и сметы без единой кнопки записи", async () => {
    serve(() =>
      sectionWindowFixture([
        sectionEstimateFixture({
          request_status: "failed",
          confirmations: [],
          unpriced: [{ position_item_id: 1, title: "Траншея", reason: "no_rate", excluded: false, comment: null }],
        }),
      ])
    );
    renderDialog(false);
    await opened();
    expect(screen.getByRole("dialog")).toHaveTextContent("Главный объём: стена в грунте");
    expect(screen.getByRole("dialog")).toHaveTextContent("Статья 2.4. Описание одно на все сметы: КП и договоры.");
    expect(screen.getByTestId("section-description-text")).toHaveTextContent("площадь стены");
    expect(screen.getByTestId("section-check-families")).toHaveTextContent("Бетонирование стены");
    expect(screen.getByTestId("section-excluded-families")).toHaveTextContent("Грунтовые анкеры");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    // Крестик окна и «Закрыть» — всё, что можно нажать.
    expect(screen.getAllByRole("button").map((b) => b.textContent).filter(Boolean)).toEqual(["Закрыть", "Close"]);
    expect(text(screen.getByTestId("estimate-state"))).toBe("модель не ответила");
  });

  it("таблица смет: участник и договор, два объёма, состояния словами", async () => {
    serve(() =>
      sectionWindowFixture([
        sectionEstimateFixture(),
        sectionEstimateFixture({
          estimate_id: 9002,
          offer_id: null,
          contract_id: 8,
          number: "Д-8",
          title: "Объект Восьмой",
          check_volume: null,
          volume_state: "check",
          volume_reasons: ["no_check"],
          price_state: "check",
        }),
        sectionEstimateFixture({ estimate_id: 9003, has_rows: false, model_volume: null, check_volume: null }),
        sectionEstimateFixture({ estimate_id: 9004, request_status: "pending", fingerprint: null }),
      ])
    );
    renderDialog(false);
    await opened();
    expect(text(screen.getByTestId("section-estimate-9001"))).toBe("Подрядчик А4 850 м²4 850 м²подтверждён");
    expect(text(screen.getByTestId("section-estimate-9002"))).toBe(
      "Договор Д-8 · Объект Восьмой4 850 м²—проверьте объём: сверить не с чем; проверьте состав цены"
    );
    expect(text(screen.getByTestId("section-estimate-9003"))).toContain("статьи в смете нет");
    expect(text(screen.getByTestId("section-estimate-9004"))).toContain("объём считается");
  });

  it("поток выключен — «не посчитан», а не «считается»", async () => {
    serve(() =>
      sectionWindowFixture(
        [sectionEstimateFixture({ request_status: "pending" })],
        sectionKindDefFixture(),
        false
      )
    );
    renderDialog(false);
    await opened();
    expect(screen.getByTestId("estimate-state")).toHaveTextContent("объём не посчитан: запросы выключены");
  });

  it("отказ загрузки назван", async () => {
    server.use(
      http.get(WINDOW, () => HttpResponse.json({ detail: "Вид не этого вида работ." }, { status: 404 }))
    );
    renderDialog(false);
    expect(await screen.findByText("Вид не этого вида работ.")).toBeInTheDocument();
  });
});

describe("окно вида: правка описания и семей", () => {
  it("без правок сохранять нечего; сначала предпросмотр с числом запросов и резервом, потом запись", async () => {
    const { sent } = serve(() => sectionWindowFixture());
    renderDialog();
    await opened();
    expect(save()).toBeDisabled();
    await userEvent.clear(description());
    await userEvent.type(description(), "новое описание");
    await userEvent.click(save());
    expect(await screen.findByTestId("section-preview")).toHaveTextContent(
      "Будет отправлено запросов: 4, резерв до $0,12"
    );
    expect(sent).toEqual([{ method: "POST", path: "1/preview", body: { description: "новое описание" } }]);
    await userEvent.click(screen.getByRole("button", { name: "Подтвердить и сохранить" }));
    await screen.findByText("Сохранено.");
    expect(sent.at(-1)).toEqual({ method: "PUT", path: "1", body: { description: "новое описание", version: 3 } });
    expect(sent).toHaveLength(2);
  });

  it("правка после предпросмотра отменяет его: записи без нового числа нет", async () => {
    const { sent } = serve(() => sectionWindowFixture());
    renderDialog();
    await opened();
    await userEvent.type(description(), " и ещё");
    await userEvent.click(save());
    await screen.findByTestId("section-preview");
    await userEvent.type(description(), "!");
    expect(screen.queryByTestId("section-preview")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByTestId("section-preview");
    expect(sent.map((s) => s.method)).toEqual(["POST", "POST"]);
  });

  it("пустое описание не сохраняется", async () => {
    serve(() => sectionWindowFixture());
    renderDialog();
    await opened();
    await userEvent.clear(description());
    expect(save()).toBeDisabled();
  });

  it("семьи: убрать и добавить; в сверку у толщины предлагаются только семьи в м³, вынести — любые свободные", async () => {
    const { sent } = serve(() => sectionWindowFixture());
    renderDialog();
    await opened();
    const check = screen.getByTestId("section-check-families");
    const excluded = screen.getByTestId("section-excluded-families");
    await userEvent.click(within(check).getByRole("combobox"));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Бетонирование свайм³"]);
    await userEvent.click(screen.getByRole("option", { name: /Бетонирование свай/ }));
    await userEvent.click(within(excluded).getByRole("button", { name: "Убрать семью „Грунтовые анкеры“" }));
    await userEvent.click(within(excluded).getByRole("combobox"));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Грунтовые анкерышт",
      "Цементация грунтам",
    ]);
    await userEvent.click(screen.getByRole("option", { name: /Цементация/ }));
    await userEvent.click(save());
    await screen.findByTestId("section-preview");
    expect(sent[0].body).toEqual({ check_families: [31, 33], excluded_families: [34] });
  });

  it("единица: выбор меняет и подпись; вернуть прежнюю — правки нет", async () => {
    const { sent } = serve(() => sectionWindowFixture(undefined, sectionKindDefFixture({ divisor: "none" })));
    renderDialog();
    await opened();
    const unit = await screen.findByRole("button", { name: "т" });
    await userEvent.click(unit);
    expect(screen.getByRole("textbox", { name: "Подпись единицы" })).toHaveValue("т");
    await userEvent.click(screen.getByRole("button", { name: "м²" }));
    expect(screen.getByRole("textbox", { name: "Подпись единицы" })).toHaveValue("м² стены");
    expect(save()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "м³" }));
    await userEvent.click(save());
    await screen.findByTestId("section-preview");
    expect(sent[0].body).toEqual({ unit_id: 1, unit_label: "м³" });
  });

  it("единица вида с делением на толщину — только м²", async () => {
    serve(() => sectionWindowFixture());
    renderDialog();
    await opened();
    expect(await screen.findByRole("button", { name: "м²" })).toBeInTheDocument();
    for (const name of ["м³", "м", "т", "месяц"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("409 kind_changed: окно перечитано, описание не потеряно, запись не повторена; следующая — с новой версией", async () => {
    let version = 3;
    const answers = { "PUT 1": conflict("kind_changed") };
    const { sent, seen } = serve(
      () => sectionWindowFixture(undefined, sectionKindDefFixture({ version })),
      answers
    );
    renderDialog();
    await opened();
    await userEvent.clear(description());
    await userEvent.type(description(), "моё описание");
    await userEvent.click(save());
    await screen.findByTestId("section-preview");
    version = 4;
    await userEvent.click(screen.getByRole("button", { name: "Подтвердить и сохранить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Вид изменён, пока вы его правили");
    await waitFor(() => expect(seen.window).toBe(2));
    expect(description()).toHaveValue("моё описание");
    expect(sent.filter((s) => s.method === "PUT")).toHaveLength(1);
    expect(sent.at(-1)!.body).toMatchObject({ version: 3 });
    delete (answers as Partial<typeof answers>)["PUT 1"];
    // Предпросмотр отменён: снова сначала число запросов.
    await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await screen.findByTestId("section-preview");
    await userEvent.click(screen.getByRole("button", { name: "Подтвердить и сохранить" }));
    await screen.findByText("Сохранено.");
    expect(sent.at(-1)!.body).toEqual({ description: "моё описание", version: 4 });
  });

  it("отказ предпросмотра назван, записи нет", async () => {
    const { sent } = serve(() => sectionWindowFixture(), {
      "POST 1/preview": () =>
        HttpResponse.json({ detail: { code: "family_inactive", message: "семья не действует" } }, { status: 422 }),
    });
    renderDialog();
    await opened();
    await userEvent.type(description(), "!");
    await userEvent.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("семья не действует");
    expect(screen.queryByTestId("section-preview")).not.toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it("запись делает устаревшими разбор, экран этапа и панели строк", async () => {
    serve(() => sectionWindowFixture());
    const client = createTestQueryClient();
    client.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
    const keys = [
      qk.tenders.ourPriceRound(5, 31, null, null),
      qk.tenders.ourPriceOffer(5, 31, 7001, null, null),
      qk.tenders.ourPriceLine(5, 31, 7001, 1, null, null, null, null, null, null),
    ];
    keys.forEach((key) => client.setQueryData(key, { kept: true }));
    renderDialog(true, client);
    await opened();
    await userEvent.type(description(), "!");
    await userEvent.click(save());
    await screen.findByTestId("section-preview");
    expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([false, false, false]);
    await userEvent.click(screen.getByRole("button", { name: "Подтвердить и сохранить" }));
    await screen.findByText("Сохранено.");
    expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true]);
  });
});

const unpriced = (over: Partial<SectionUnpriced> = {}): SectionUnpriced => ({
  position_item_id: 1,
  title: "Траншея",
  reason: "no_rate",
  excluded: false,
  comment: null,
  ...over,
});

describe("окно вида: подтверждения", () => {
  const row = () => screen.getByTestId("section-estimate-9001");
  /** Подпись зависит от состояния объёма, сама она проверена отдельным тестом. */
  const VOLUME_ACTION = /^(Подтвердить|Изменить) объём$/;

  it.each([
    ["check", "ok", "Подтвердить объём"],
    ["confirmed", "check", "Изменить объём"],
    ["none", "none", null],
  ] as const)("объём %s, цена %s — действие «%s»", async (volume_state, price_state, label) => {
    serve(() => sectionWindowFixture([sectionEstimateFixture({ volume_state, price_state })]));
    renderDialog();
    await opened();
    const names = within(row())
      .queryAllByRole("button", { name: VOLUME_ACTION })
      .map((button) => button.textContent);
    expect(names).toEqual(label === null ? [] : [label]);
  });

  async function openPanel(name: string | RegExp) {
    await userEvent.click(within(row()).getByRole("button", { name }));
  }

  it.each([
    ["Модель 620 м²", "model"],
    ["Сверка 1 240 м²", "check"],
  ])("объём «%s» уходит источником без числа, с отпечатком объёма", async (name, source) => {
    const { sent } = serve(() =>
      sectionWindowFixture([sectionEstimateFixture({ model_volume: "620", check_volume: "1240" })])
    );
    renderDialog();
    await opened();
    await openPanel(VOLUME_ACTION);
    const panel = screen.getByTestId("confirm-volume");
    await userEvent.click(within(panel).getByRole("button", { name: new RegExp(name.replace(/ /g, "\\s")) }));
    await userEvent.click(within(panel).getByRole("button", { name: "Подтвердить" }));
    await waitFor(() => expect(screen.queryByTestId("confirm-volume")).not.toBeInTheDocument());
    expect(sent).toEqual([
      { method: "PUT", path: "1/estimates/9001/volume", body: { source, fingerprint: "fp-volume" } },
    ]);
  });

  it.each(["", "0", "0,000000", "-5", "abc", "1,2345678", "1000000000001"])(
    "своё число «%s» не отправляется",
    async (value) => {
      const { sent } = serve(() => sectionWindowFixture());
      renderDialog();
      await opened();
      await openPanel(VOLUME_ACTION);
      const panel = screen.getByTestId("confirm-volume");
      await userEvent.click(within(panel).getByRole("button", { name: "Своё число" }));
      if (value !== "") await userEvent.type(within(panel).getByRole("textbox"), value);
      expect(within(panel).getByRole("button", { name: "Подтвердить" })).toBeDisabled();
      await userEvent.type(within(panel).getByRole("textbox"), "{Enter}");
      expect(sent).toEqual([]);
    }
  );

  it.each([
    ["3 244,08", "3244.08"],
    ["1 300,5", "1300.5"],
    ["0,000001", "0.000001"],
    ["1000000000000", "1000000000000"],
  ])("своё число «%s» уходит строкой %s", async (typed, volume) => {
    const { sent } = serve(() => sectionWindowFixture());
    renderDialog();
    await opened();
    await openPanel(VOLUME_ACTION);
    const panel = screen.getByTestId("confirm-volume");
    await userEvent.click(within(panel).getByRole("button", { name: "Своё число" }));
    await userEvent.type(within(panel).getByRole("textbox"), typed);
    await userEvent.click(within(panel).getByRole("button", { name: "Подтвердить" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ source: "manual", volume, fingerprint: "fp-volume" });
  });

  it("источник без объёма недоступен; без ответа модели подтверждать нечего", async () => {
    serve(() =>
      sectionWindowFixture([
        sectionEstimateFixture({ model_volume: null }),
        sectionEstimateFixture({ estimate_id: 9002, fingerprint: null, unpriced: [unpriced()] }),
      ])
    );
    renderDialog();
    await opened();
    await openPanel(VOLUME_ACTION);
    const panel = screen.getByTestId("confirm-volume");
    expect(within(panel).getByRole("button", { name: "Модель" })).toBeDisabled();
    expect(within(panel).getByRole("button", { name: /Сверка/ })).not.toBeDisabled();
    const other = screen.getByTestId("section-estimate-9002");
    expect(within(other).queryByRole("button")).not.toBeInTheDocument();
    expect(within(row()).queryByRole("button", { name: "Где цена" })).not.toBeInTheDocument();
  });

  it.each([
    ["обычная строка без цены", [unpriced()], [false, false], null],
    ["вынесенная без цены", [unpriced({ excluded: true })], [true, false], "без цены вынесенная работа"],
    ["потеряна сумма", [unpriced({ reason: "no_total" })], [true, true], "у строки потеряна сумма"],
  ] as const)("цена, %s: кнопки и причина", async (_, rows, disabled, note) => {
    serve(() => sectionWindowFixture([sectionEstimateFixture({ unpriced: [...rows] })]));
    renderDialog();
    await opened();
    await openPanel("Где цена");
    const panel = screen.getByTestId("confirm-price");
    const buttons = ["Внутри раздела", "Не в разделе"].map(
      (name) => within(panel).getByRole("button", { name }) as HTMLButtonElement
    );
    expect(buttons.map((b) => b.disabled)).toEqual([...disabled]);
    expect(panel).toHaveTextContent("Без цены: „Траншея“");
    if (note === null) expect(panel).not.toHaveTextContent("недоступно");
    else expect(panel).toHaveTextContent(note);
  });

  it.each([
    ["Внутри раздела", "inside"],
    ["Не в разделе", "elsewhere"],
  ])("место цены «%s» уходит с отпечатком цены", async (name, place) => {
    const { sent } = serve(() => sectionWindowFixture([sectionEstimateFixture({ unpriced: [unpriced()] })]));
    renderDialog();
    await opened();
    await openPanel("Где цена");
    await userEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: "PUT",
      path: "1/estimates/9001/price",
      body: { place, fingerprint: "fp-price" },
    });
  });

  it("409 coverage_changed: окно перечитано, запись не повторена, следующая — с новым отпечатком", async () => {
    let mark = "fp-volume";
    const answers: Partial<Record<string, () => Response>> = {
      "PUT 1/estimates/9001/volume": conflict("coverage_changed"),
    };
    const { sent, seen } = serve(
      () => sectionWindowFixture([sectionEstimateFixture({ fingerprint: { volume: mark, price: "p" } })]),
      answers
    );
    renderDialog();
    await opened();
    await userEvent.type(description(), " правка");
    await openPanel(VOLUME_ACTION);
    const panel = screen.getByTestId("confirm-volume");
    await userEvent.click(within(panel).getByRole("button", { name: "Своё число" }));
    await userEvent.type(within(panel).getByRole("textbox"), "100");
    mark = "fp-new";
    await userEvent.click(within(panel).getByRole("button", { name: "Подтвердить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Состав раздела изменился");
    await waitFor(() => expect(seen.window).toBe(2));
    expect(sent).toHaveLength(1);
    expect(description()).toHaveValue("площадь стены: объём бетона, делённый на толщину. правка");
    expect(within(panel).getByRole("textbox")).toHaveValue("100");
    delete answers["PUT 1/estimates/9001/volume"];
    await userEvent.click(within(panel).getByRole("button", { name: "Подтвердить" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body).toMatchObject({ fingerprint: "fp-new" });
  });

  it("действующее и снятое подтверждения: что выбрано, что изменилось, «Снять»", async () => {
    const record = {
      confirmed_at: "2026-03-14T09:30:00+00:00",
      confirmed_by: { id: 1, email: "a@example.test" },
    };
    const { sent } = serve(() =>
      sectionWindowFixture([
        sectionEstimateFixture({
          volume_state: "confirmed_by_admin",
          confirmations: [
            {
              ...record,
              subject: "volume",
              active: true,
              volume: "3244.08",
              volume_source: "manual",
              price_place: null,
              changed: [],
            },
            {
              ...record,
              subject: "price",
              active: false,
              volume: null,
              volume_source: null,
              price_place: "inside",
              changed: ["rows", "unpriced"],
            },
          ],
        }),
      ])
    );
    renderDialog();
    await opened();
    expect(text(row())).toContain("объём 3 244,08 м² (своё число) · a@example.test");
    expect(text(row())).toContain("цена внутри раздела");
    expect(text(row())).toContain("снято: изменились строки раздела, строки без цены");
    await userEvent.click(within(row()).getByRole("button", { name: /^Снять: цена внутри/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "DELETE", path: "1/estimates/9001/price" });
  });

  it("запрос договора из таблицы смет: «Что с запросом» открывает окно запроса поверх", async () => {
    serve(() =>
      sectionWindowFixture([
        sectionEstimateFixture({
          offer_id: null,
          contract_id: 8,
          number: "Д-8",
          request_status: "privacy_hold",
          request_id: 77,
          fingerprint: null,
        }),
      ])
    );
    server.use(
      http.get("/api/v1/section-kinds/requests/77", () =>
        HttpResponse.json({
          id: 77,
          status: "privacy_hold",
          attempts: 0,
          work_category_id: 21,
          privacy_matches: [{ text: "ромашка", kind: "object", where: "context" }],
          privacy_released_at: null,
          error: null,
          text: "Раздел S1: ромашка",
        })
      )
    );
    renderDialog();
    await opened();
    await openPanel("Что с запросом");
    expect(await screen.findByTestId("request-matches")).toHaveTextContent("ромашка");
    expect(screen.getByRole("button", { name: "Отпустить" })).toBeInTheDocument();
  });
});

describe("окно вида: опрос", () => {
  it("пока смета ждёт ответа модели, окно перечитывается само; ответ пришёл — опроса нет", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let pending = true;
      const { seen } = serve(() =>
        sectionWindowFixture([sectionEstimateFixture({ request_status: pending ? "pending" : null })])
      );
      renderDialog(false);
      await vi.waitFor(() => expect(screen.getByTestId("estimate-state")).toHaveTextContent("объём считается"));
      pending = false;
      await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
      await vi.waitFor(() => expect(screen.getByTestId("estimate-state")).toHaveTextContent("подтверждён"));
      expect(seen.window).toBe(2);
      await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS * 3));
      expect(seen.window).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
