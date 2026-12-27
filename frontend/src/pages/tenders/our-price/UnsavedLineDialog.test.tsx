import { onlineManager } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useLayoutEffect } from "react";
import { useLocation, useNavigate, type NavigateFunction } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ourPriceLineFixture,
  ourPriceLineViewFixture,
  ourPriceOfferFixture,
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { MoneyPair, OurPriceOffer } from "@/types/domain";

import OurPriceOfferPage from "./OurPriceOfferPage";
import { COMMENT_TO_TEMPLATE, KP_FILE_EXPORT_LABEL, UNSAVED_TITLE } from "./ourPriceCopy";
import { PARAMS_COPY } from "./paramsCopy";

const OFFER_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId";
const LINE_PATH = `${OFFER_PATH}/lines/:positionItemId`;
const STAGE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price`;
const ROUTE = `${STAGE}/offers/${OUR_PRICE_OFFER_ID}`;
const OPEN = `${ROUTE}?article=11&line=5001`;

const MEMBER = { id: 2, email: "m@example.test", role: "member" } as const;
const pair = (net: string, shown: string): MoneyPair => ({ net, shown });

type Decision = "agreed" | "comment";
type Outcome = "ok" | "field" | "fail";

/** Сервер решений с памятью: сохранённое видно в следующем ответе панели. */
let server_: {
  agreed: Record<number, MoneyPair | null>;
  comment: Record<number, string>;
  sent: { method: string; decision: Decision; line: number; body: unknown }[];
  outcome: Record<Decision, Outcome>;
  gates: Partial<Record<Decision, Promise<void>>>;
  /** Задержка и сбой чтения панели; комментарий, который шаблон ставит при удалении своего. */
  read: Promise<void> | null;
  readFails: boolean;
  template: string;
};

function hold(decision: Decision) {
  let release!: () => void;
  server_.gates[decision] = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => act(async () => release());
}

function holdRead() {
  let release!: () => void;
  server_.read = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => act(async () => release());
}

function offer(): OurPriceOffer {
  const base = ourPriceOfferFixture();
  const lines = [5001, 5002].map((id) =>
    ourPriceLineFixture({ position_item_id: id, article_id: 11, category_id: 11, title: `Работа ${id}` })
  );
  const [head] = base.round_offers;
  const current = { ...head, offer_id: OUR_PRICE_OFFER_ID, no: 1 };
  return {
    ...base,
    lines,
    round_offers: [current, { ...current, offer_id: 7003, no: 3, contractor: { ...head.contractor, title: "Подрядчик В" } }],
  };
}

beforeEach(() => {
  server_ = { agreed: {}, comment: {}, sent: [], outcome: { agreed: "ok", comment: "ok" }, gates: {}, read: null, readFails: false, template: "" };
  const decide = async ({ request, params }: { request: Request; params: Record<string, unknown> }) => {
    const decision = params.decision as Decision;
    const line = Number(params.positionItemId);
    const text = await request.text();
    const body = text === "" ? null : (JSON.parse(text) as { value?: string; text?: string });
    server_.sent.push({ method: request.method, decision, line, body });
    await server_.gates[decision];
    const outcome = server_.outcome[decision];
    if (outcome === "fail") return HttpResponse.json({ detail: "Сбой записи" }, { status: 500 });
    if (outcome === "field") {
      const code = decision === "agreed" ? "invalid_agreed" : "comment_too_long";
      return HttpResponse.json({ detail: { code, message: `Отказ: ${decision}` } }, { status: 422 });
    }
    if (decision === "comment") server_.comment[line] = body?.text ?? server_.template;
    else server_.agreed[line] = body === null ? null : pair(`${body.value}.00`, `${body.value}.00`);
    return new HttpResponse(null, { status: 204 });
  };
  server.use(
    http.get(OFFER_PATH, () => HttpResponse.json(offer())),
    http.get(LINE_PATH, async ({ request, params }) => {
      await server_.read;
      const ignored = new URL(request.url).searchParams.has("ignore");
      if (server_.readFails && !ignored) return HttpResponse.json({ detail: "Сбой чтения" }, { status: 500 });
      const id = Number(params.positionItemId);
      const view = ourPriceLineViewFixture();
      const color = { parameter_id: 1, name: "Цвет", role: "main" as const, value_kind: "text" as const, unit: null };
      return HttpResponse.json({
        ...view,
        line: { ...view.line, params: [{ ...color, value: "серый", match: ignored ? "ignored" : "required", releasable: true }], position_item_id: id, title: `Работа ${id}`, export_agreed: server_.agreed[id] ?? null },
        comment: { kind: "custom", text: server_.comment[id] ?? "", template_text: null },
        rule: {
          catalog_ignored: [],
          preview: ignored ? { ignored: [{ parameter_id: 1, name: "Цвет", by: "user" }], required_by_user: [] } : null,
        },
      });
    }),
    http.put(`${LINE_PATH}/:decision`, decide),
    http.delete(`${LINE_PATH}/:decision`, decide)
  );
});

const defaultMedia = vi.mocked(window.matchMedia).getMockImplementation()!;
afterEach(() => {
  vi.mocked(window.matchMedia).mockImplementation(defaultMedia);
});

let navigate: NavigateFunction;
let visited: string[];

function Probe() {
  const location = useLocation();
  const go = useNavigate();
  const address = location.pathname + location.search;
  useLayoutEffect(() => {
    navigate = go;
  });
  useLayoutEffect(() => {
    visited.push(address);
  }, [address]);
  return <div data-testid="loc">{address}</div>;
}

const ROUTES = [
  { path: "/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId", element: <OurPriceOfferPage /> },
  { path: "*", element: <p>другой экран</p> },
];

/** Вход с предыдущего адреса, чтобы у «Назад» было куда вернуться. */
async function open(options: { member?: boolean; address?: string } = {}) {
  visited = [];
  renderWithProviders(<Probe />, {
    routes: ROUTES,
    initialRoute: "/start",
    ...(options.member ? { initialUser: MEMBER } : {}),
  });
  await act(async () => void navigate(options.address ?? OPEN));
  await screen.findByTestId("export-block", undefined, { timeout: 5000 });
  visited = [];
}

/** Широкий экран: панель стоит колонкой, а не листом. */
function useColumn() {
  vi.mocked(window.matchMedia).mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("min-width"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }) as unknown as MediaQueryList
  );
}

const address = () => screen.getByTestId("loc").textContent ?? "";
const agreed = () => screen.getByLabelText(/^Договорились/) as HTMLInputElement;
const comment = () => screen.getByLabelText("Комментарий для подрядчика") as HTMLTextAreaElement;
const type = (field: HTMLElement, text: string) => fireEvent.change(field, { target: { value: text } });
const dialog = () => screen.queryByRole("alertdialog");
const inDialog = (name: string) => within(screen.getByRole("alertdialog")).getByRole("button", { name });
const saveAndGo = () => inDialog("Сохранить и перейти");
const sent = () => server_.sent.map((r) => `${r.method} ${r.decision} ${r.line}`);
const gone = () => waitFor(() => expect(dialog()).not.toBeInTheDocument());

/** Все пути ухода от открытой строки. */
const PATHS: [string, () => unknown, string][] = [
  ["другая строка", () => fireEvent.click(screen.getByTestId("line-5002")), "line=5002"],
  ["кнопка закрытия", () => fireEvent.click(screen.getByRole("button", { name: "Закрыть" })), "?article=11"],
  [
    "Esc",
    () => {
      agreed().focus();
      return userEvent.keyboard("{Escape}");
    },
    "?article=11",
  ],
  [
    "другой участник",
    () => fireEvent.click(screen.getByText("Подрядчик В").closest("a") as HTMLElement),
    "/offers/7003",
  ],
  ["ссылка на другой экран", () => fireEvent.click(screen.getByText(KP_FILE_EXPORT_LABEL).closest("a") as HTMLElement), "/file"],
  ["«Назад» браузера", () => act(async () => void navigate(-1)), "/start"],
];

async function leave(path = 0) {
  await PATHS[path][1]();
  await screen.findByRole("alertdialog");
}

describe("вопрос о несохранённом при уходе от строки", () => {
  it.each(PATHS)("с правкой: %s — окно, адрес прежний", async (_, act_, to) => {
    await open();
    type(agreed(), "700");
    await act_();
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(UNSAVED_TITLE);
    expect(address()).toBe(OPEN);
    fireEvent.click(inDialog("Не сохранять"));
    await waitFor(() => expect(address()).toContain(to));
    await gone();
    expect(visited).toHaveLength(1);
    expect(server_.sent).toEqual([]);
  });

  it.each(PATHS)("без правки: %s — уходит сразу", async (_, act_, to) => {
    await open();
    await act_();
    await waitFor(() => expect(address()).toContain(to));
    expect(dialog()).not.toBeInTheDocument();
  });

  it("названы только изменённые поля", async () => {
    await open();
    type(comment(), "новый");
    await leave();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Не сохранены: комментарий.");
    expect(screen.getByRole("alertdialog")).not.toHaveTextContent("Договорились");
    fireEvent.click(inDialog("Остаться"));
    await gone();
    type(agreed(), "700");
    await leave();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Не сохранены: «Договорились», комментарий.");
  });

  it.each([
    ["«Остаться»", async () => fireEvent.click(inDialog("Остаться"))],
    ["Esc", async () => userEvent.keyboard("{Escape}")],
  ])("%s: адрес, строка и текст прежние; следующий уход снова спрашивает", async (_, stay) => {
    await open();
    type(agreed(), "700");
    await leave();
    await waitForDialogFocus("alertdialog");
    await stay();
    await gone();
    expect(address()).toBe(OPEN);
    expect(screen.getByTestId("offer-page")).toHaveAttribute("data-open-line", "5001");
    expect(agreed()).toHaveValue("700");
    expect(visited).toEqual([]);
    await leave();
  });

  it("«Сохранить и перейти»: «Договорились», затем комментарий, переход один раз", async () => {
    await open();
    type(comment(), "новый");
    type(agreed(), "700");
    await leave();
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(address()).toContain("line=5002"));
    await gone();
    expect(sent()).toEqual(["PUT agreed 5001", "PUT comment 5001"]);
    expect(server_.sent[0].body).toEqual({ value: "700", basis: "net" });
    expect(visited).toHaveLength(1);
  });

  it("«Сохранить и перейти» из «Назад»: переход назад один раз", async () => {
    await open();
    type(agreed(), "700");
    await leave(5);
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(address()).toBe("/start"));
    expect(visited).toEqual(["/start"]);
  });

  it("первое поле принято, второе отказано: переход не идёт, повторно шлётся только второе", async () => {
    await open();
    server_.outcome.comment = "field";
    type(agreed(), "700");
    type(comment(), "длинный");
    await leave();
    fireEvent.click(saveAndGo());
    await gone();
    expect(await screen.findByTestId("comment-error")).toHaveTextContent("Отказ: comment");
    expect(address()).toBe(OPEN);
    expect(comment()).toHaveValue("длинный");
    await waitFor(() => expect(comment()).toHaveFocus());
    expect(screen.queryByTestId("agreed-error")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("agreed-save")).toBeDisabled());

    server_.outcome.comment = "ok";
    await leave();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Не сохранены: комментарий.");
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(sent()).toEqual(["PUT agreed 5001", "PUT comment 5001", "PUT comment 5001"]);
  });

  it.each([
    ["лист", "«Договорились»", "agreed", false],
    ["лист", "комментарий", "comment", false],
    ["колонка", "«Договорились»", "agreed", true],
    ["колонка", "комментарий", "comment", true],
  ] as const)("%s, %s: кадр фокуса окна, запоздавший до ответа, не уводит фокус", async (_, __, name, wide) => {
    if (wide) useColumn();
    await open();
    expect(screen.queryByTestId("line-panel") !== null).toBe(wide);
    const field = name === "agreed" ? agreed() : comment();
    server_.outcome[name] = "field";
    type(field, "700");
    // Начальный фокус окна Base UI ставит кадром: придерживаем его, как на загруженной машине.
    const held: FrameRequestCallback[] = [];
    const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => held.push(callback));
    await leave();
    await act(async () => {});
    frames.mockRestore();
    expect(held.length).toBeGreaterThan(0);
    // Кадр приходит сразу после того, как поле получило фокус.
    const focus = field.focus.bind(field);
    vi.spyOn(field, "focus").mockImplementation((options) => {
      focus(options);
      held.splice(0).forEach((callback) => callback(performance.now()));
    });
    fireEvent.click(saveAndGo());
    await gone();
    await waitFor(() => expect(field).toHaveFocus());
  });

  it("отказ «Договорились»: комментарий не отправляется, фокус на поле", async () => {
    await open();
    server_.outcome.agreed = "field";
    type(agreed(), "0");
    type(comment(), "новый");
    await leave();
    fireEvent.click(saveAndGo());
    await gone();
    await waitFor(() => expect(agreed()).toHaveFocus());
    expect(screen.getByTestId("agreed-error")).toHaveTextContent("Отказ: agreed");
    expect(sent()).toEqual(["PUT agreed 5001"]);
    expect(address()).toBe(OPEN);
  });

  it("отказ без текста у поля: окно закрыто, строка на месте, фокус на поле", async () => {
    await open();
    server_.outcome.comment = "fail";
    type(comment(), "новый");
    await leave();
    fireEvent.click(saveAndGo());
    await gone();
    expect(await screen.findByText("Сбой записи")).toBeInTheDocument();
    await waitFor(() => expect(comment()).toHaveFocus());
    expect(comment()).toHaveValue("новый");
    expect(screen.queryByTestId("comment-error")).not.toBeInTheDocument();
    expect(address()).toBe(OPEN);
  });

  it("задержанный ответ: два щелчка — по запросу на поле, остальное исхода не меняет", async () => {
    await open();
    const releaseAgreed = hold("agreed");
    const releaseComment = hold("comment");
    type(agreed(), "700");
    type(comment(), "новый");
    await leave();
    const button = saveAndGo();
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    expect(inDialog("Сохраняем…")).toBeDisabled();
    expect(inDialog("Не сохранять")).toBeDisabled();
    expect(inDialog("Остаться")).toBeDisabled();
    fireEvent.click(inDialog("Не сохранять"));
    fireEvent.click(inDialog("Остаться"));
    await userEvent.keyboard("{Escape}");
    await act(async () => void navigate(-1));
    expect(dialog()).toBeInTheDocument();
    expect(address()).toBe(OPEN);

    await releaseAgreed();
    await waitFor(() => expect(server_.sent).toHaveLength(2));
    await act(async () => void navigate(-1));
    expect(address()).toBe(OPEN);
    await releaseComment();
    await waitFor(() => expect(address()).toContain("line=5002"));
    await gone();
    expect(sent()).toEqual(["PUT agreed 5001", "PUT comment 5001"]);
    expect(visited).toHaveLength(1);
  });

  it("задержанный отказ: кнопки снова доступны при следующем вопросе, «Не сохранять» уводит", async () => {
    await open();
    server_.outcome.agreed = "field";
    const release = hold("agreed");
    type(agreed(), "700");
    await leave();
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(inDialog("Остаться")).toBeDisabled());
    await release();
    await gone();
    await leave();
    expect(saveAndGo()).toBeEnabled();
    expect(inDialog("Остаться")).toBeEnabled();
    fireEvent.click(inDialog("Не сохранять"));
    await waitFor(() => expect(address()).toContain("line=5002"));
  });

  it("уход, пока поле сохраняет своя кнопка: второго запроса нет, после успеха — переход", async () => {
    await open();
    const release = hold("agreed");
    type(agreed(), "700");
    fireEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    await leave();
    expect(inDialog("Сохраняем…")).toBeDisabled();
    expect(inDialog("Остаться")).toBeDisabled();
    await release();
    await waitFor(() => expect(address()).toContain("line=5002"));
    await gone();
    expect(sent()).toEqual(["PUT agreed 5001"]);
    expect(visited).toHaveLength(1);
  });

  it("уход, пока поле сохраняет своя кнопка: отказ — строка на месте, ошибка и фокус у поля", async () => {
    await open();
    server_.outcome.comment = "field";
    const release = hold("comment");
    type(comment(), "длинный");
    fireEvent.click(screen.getByTestId("comment-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    await leave();
    await release();
    await gone();
    expect(address()).toBe(OPEN);
    expect(screen.getByTestId("comment-error")).toBeInTheDocument();
    await waitFor(() => expect(comment()).toHaveFocus());
    expect(sent()).toEqual(["PUT comment 5001"]);
  });

  it("своя кнопка сохраняет одно поле, другое тоже изменено: вопрос остаётся про другое", async () => {
    await open();
    const release = hold("agreed");
    type(agreed(), "700");
    type(comment(), "новый");
    fireEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    await leave();
    await release();
    await waitFor(() => expect(saveAndGo()).toBeEnabled());
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Не сохранены: комментарий.");
    expect(address()).toBe(OPEN);
  });

  it("набранное после нажатия своей кнопки не теряется: уход отправляет новое значение", async () => {
    await open();
    const release = hold("agreed");
    type(agreed(), "700");
    fireEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    type(agreed(), "800");
    await release();
    await waitFor(() => expect(screen.getByTestId("agreed-save")).toBeEnabled());
    expect(agreed()).toHaveValue("800");
    await leave();
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(server_.sent.map((r) => (r.body as { value: string }).value)).toEqual(["700", "800"]);
  });

  it("пустое «Договорились» у строки с решением уходит удалением", async () => {
    server_.agreed[5001] = pair("500.00", "500.00");
    await open();
    type(agreed(), "");
    await leave();
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(sent()).toEqual(["DELETE agreed 5001"]);
  });

  it("на следующей строке поля свои, без чужого черновика и ошибки", async () => {
    await open();
    server_.outcome.agreed = "field";
    type(agreed(), "700");
    fireEvent.click(screen.getByTestId("agreed-save"));
    await screen.findByTestId("agreed-error");
    await leave();
    fireEvent.click(inDialog("Не сохранять"));
    await waitFor(() => expect(address()).toContain("line=5002"));
    await waitFor(() => expect(agreed()).toHaveValue(""));
    expect(screen.queryByTestId("agreed-error")).not.toBeInTheDocument();
  });

  it.each([
    ["лист", false],
    ["колонка", true],
  ])("%s: отказ при включённом просмотре правила возвращает обычный вид с полем и ошибкой", async (_, wide) => {
    if (wide) useColumn();
    server.use(
      http.get(LINE_PATH, ({ request }) => {
        const view = ourPriceLineViewFixture();
        const ignored = new URL(request.url).searchParams.has("ignore");
        return HttpResponse.json({
          ...view,
          line: {
            ...view.line,
            params: [
              {
                parameter_id: 1,
                name: "Цвет",
                role: "main",
                value_kind: "text",
                unit: null,
                value: "серый",
                match: ignored ? "ignored" : "required",
                releasable: true,
              },
            ],
          },
          rule: {
            catalog_ignored: [],
            preview: ignored ? { ignored: [{ parameter_id: 1, name: "Цвет", by: "user" }], required_by_user: [] } : null,
          },
        });
      })
    );
    await open();
    server_.outcome.agreed = "field";
    const release = hold("agreed");
    type(agreed(), "700");
    fireEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    fireEvent.click(within(screen.getByTestId(wide ? "line-panel" : "line-sheet")).getByRole("checkbox"));
    await screen.findByTestId("rule-preview-banner");
    expect(screen.queryByTestId("export-block")).not.toBeInTheDocument();
    await leave();
    await release();
    await gone();
    expect(await screen.findByTestId("agreed-error")).toHaveTextContent("Отказ: agreed");
    expect(screen.queryByTestId("rule-preview-banner")).not.toBeInTheDocument();
    expect(screen.queryByText(PARAMS_COPY.rule.previewTitle)).not.toBeInTheDocument();
    expect(agreed()).toHaveValue("700");
    await waitFor(() => expect(agreed()).toHaveFocus());
  });

  it("смена НДС, ряда, отбора, сортировки и статьи черновик не теряет и не спрашивает; база прежняя", async () => {
    await open();
    type(agreed(), "700");
    for (const search of [
      "?article=11&line=5001&vat_mode=own",
      "?article=11&line=5001&vat_mode=single&single_rate=20",
      "?article=11&line=5001&series=2&inflation=adjust",
      "?article=12&line=5001&unit=sum",
    ]) {
      await act(async () => void navigate(ROUTE + search, { replace: true }));
      expect(address()).toBe(ROUTE + search);
      expect(dialog()).not.toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId("tile-above_lowest"));
    fireEvent.click(screen.getByTestId("tile-all"));
    await waitFor(() => expect(agreed()).toHaveValue("700"));
    fireEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    expect(server_.sent[0].body).toEqual({ value: "700", basis: "net" });
  });

  it("сортировка и просмотр правила черновик не теряют", async () => {
    server.use(
      http.get(LINE_PATH, ({ request }) => {
        const view = ourPriceLineViewFixture();
        const ignored = new URL(request.url).searchParams.has("ignore");
        const color = { parameter_id: 1, name: "Цвет", role: "main" as const, value_kind: "text" as const, unit: null };
        return HttpResponse.json({
          ...view,
          line: { ...view.line, params: [{ ...color, value: "серый", match: ignored ? "ignored" : "required", releasable: true }] },
          rule: {
            catalog_ignored: [],
            preview: ignored ? { ignored: [{ parameter_id: 1, name: "Цвет", by: "user" }], required_by_user: [] } : null,
          },
        });
      })
    );
    await open();
    type(agreed(), "700");
    fireEvent.click(document.querySelector("th button") as HTMLElement);
    const checkbox = () => within(screen.getByTestId("line-sheet")).getByRole("checkbox");
    fireEvent.click(checkbox());
    await screen.findByTestId("rule-preview-banner");
    expect(screen.queryByTestId("export-block")).not.toBeInTheDocument();
    fireEvent.click(checkbox());
    await screen.findByTestId("export-block");
    expect(agreed()).toHaveValue("700");
    expect(dialog()).not.toBeInTheDocument();
  });

  it("два щелчка «Не сохранять» в одном такте — один переход", async () => {
    await open();
    type(agreed(), "700");
    await leave();
    const button = inDialog("Не сохранять");
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(visited).toHaveLength(1);
  });

  it("запись принята, экран ещё перечитывается: «Назад» исхода не меняет", async () => {
    await open();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    type(comment(), "новый");
    await leave();
    server.use(
      http.get(OFFER_PATH, async () => {
        await gate;
        return HttpResponse.json(offer());
      })
    );
    fireEvent.click(saveAndGo());
    // Панель уже отдала сохранённый текст (правки нет, `beforeunload` снят), а разбор участника ещё идёт.
    await waitFor(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });
    await act(async () => void navigate(-1));
    expect(address()).toBe(OPEN);
    expect(dialog()).toBeInTheDocument();
    await act(async () => release());
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(visited).toHaveLength(1);
    expect(sent()).toEqual(["PUT comment 5001"]);
  });

  it("сети нет: отказ сразу, окно закрыто, текст на месте, повтор возможен", async () => {
    await open();
    server.use(http.put(`${LINE_PATH}/:decision`, () => HttpResponse.error()));
    type(agreed(), "700");
    await leave();
    onlineManager.setOnline(false);
    try {
      fireEvent.click(saveAndGo());
      await gone();
      expect(address()).toBe(OPEN);
      expect(agreed()).toHaveValue("700");
      await waitFor(() => expect(agreed()).toHaveFocus());
      expect(screen.getByTestId("agreed-save")).toBeEnabled();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("«К шаблону», закрыли и снова открыли ту же строку: поздний ответ не стирает набранное", async () => {
    server_.comment[5001] = "был";
    await open();
    const release = hold("comment");
    fireEvent.click(screen.getByRole("button", { name: COMMENT_TO_TEMPLATE }));
    await waitFor(() => expect(sent()).toEqual(["DELETE comment 5001"]));
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("export-block")).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId("line-5001"));
    await screen.findByTestId("export-block");
    type(comment(), "набрано заново");
    await release();
    // Поле «вернулось к шаблону» и на сервере, а набранное осталось черновиком.
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(comment()).toHaveValue("набрано заново");
  });

  it("«К шаблону», набрали сразу после щелчка: ответ не стирает набранное", async () => {
    server_.comment[5001] = "был";
    await open();
    const release = hold("comment");
    fireEvent.click(screen.getByRole("button", { name: COMMENT_TO_TEMPLATE }));
    await waitFor(() => expect(sent()).toEqual(["DELETE comment 5001"]));
    type(comment(), "набрано следом");
    await release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(comment()).toHaveValue("набрано следом");
  });

  it("beforeunload стоит, только пока есть правка", async () => {
    await open();
    const prevented = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(prevented()).toBe(false);
    type(agreed(), "700");
    expect(prevented()).toBe(true);
    type(agreed(), "");
    expect(prevented()).toBe(false);
  });

  it("перевод на вход при истёкшей сессии не спрашивает", async () => {
    await open();
    type(agreed(), "700");
    await act(async () => void navigate("/login", { replace: true }));
    expect(address()).toBe("/login");
    expect(dialog()).not.toBeInTheDocument();
  });

  it("у member полей нет и вопроса нет", async () => {
    await open({ member: true });
    expect(within(screen.getByTestId("export-block")).queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("line-5002"));
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(dialog()).not.toBeInTheDocument();
  });
});

describe("вопрос о несохранённом при панели-колонке: фокус", () => {
  const width = (wide: boolean) =>
    vi.mocked(window.matchMedia).mockImplementation(
      (query: string) =>
        ({
          matches: wide && query.includes("min-width"),
          media: query,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList
    );
  beforeEach(() => width(true));
  afterEach(() => width(false));
  const row = (id: number) => document.querySelector<HTMLElement>(`[data-line-open="${id}"]`)!;

  it.each(["Не сохранять", "Сохранить и перейти"])("закрыли с правкой, «%s»: фокус — на строке таблицы", async (choice) => {
    const user = userEvent.setup();
    await open();
    type(comment(), "новый");
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    await waitForDialogFocus("alertdialog");
    await user.click(inDialog(choice));
    await waitFor(() => expect(screen.queryByTestId("line-panel")).not.toBeInTheDocument());
    await gone();
    await waitFor(() => expect(row(5001)).toHaveFocus());
  });

  it("стрелка, «Остаться», затем щелчок по той же строке таблицы: фокус остаётся в таблице", async () => {
    const user = userEvent.setup();
    await open();
    type(comment(), "новый");
    await user.click(screen.getByRole("button", { name: "Следующая строка" }));
    await waitForDialogFocus("alertdialog");
    await user.click(inDialog("Остаться"));
    await gone();
    type(comment(), "");
    await user.click(row(5002));
    await waitFor(() => expect(address()).toContain("line=5002"));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100))));
    expect(row(5002)).toHaveFocus();
  });
});

describe("уход во время записи", () => {
  const FIELDS = [
    {
      name: "agreed" as const,
      field: () => agreed(),
      title: "«Договорились»",
      save: "agreed-save",
      seed: () => (server_.agreed[5001] = pair("100.00", "100.00")),
      a: "100.00",
      b: "200",
      written: "200",
    },
    {
      name: "comment" as const,
      field: () => comment(),
      title: "комментарий",
      save: "comment-save",
      seed: () => (server_.comment[5001] = "А"),
      a: "А",
      b: "Б",
      written: "Б",
    },
  ];
  const another = () => fireEvent.click(screen.getByTestId("line-5002"));

  async function sendB(f: (typeof FIELDS)[number]) {
    f.seed();
    await open();
    await waitFor(() => expect(f.field()).toHaveValue(f.a));
    const release = hold(f.name);
    type(f.field(), f.b);
    fireEvent.click(screen.getByTestId(f.save));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    return release;
  }

  it.each(FIELDS)("$title: вернули старый текст до ухода — уход держится, после записи окно спрашивает", async (f) => {
    const release = await sendB(f);
    type(f.field(), f.a);
    another();
    await screen.findByRole("alertdialog");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(`Не сохранены: ${f.title}.`);
    expect(address()).toBe(OPEN);
    await release();
    await waitFor(() => expect(saveAndGo()).toBeEnabled());
    expect(screen.getByRole("alertdialog")).toHaveTextContent(`Не сохранены: ${f.title}.`);
    expect(address()).toBe(OPEN);
    fireEvent.click(saveAndGo());
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(server_.sent).toHaveLength(2);
  });

  it.each(FIELDS)("$title: вернули старый текст при открытом окне — окно остаётся", async (f) => {
    const release = await sendB(f);
    another();
    await screen.findByRole("alertdialog");
    type(f.field(), f.a);
    await release();
    await waitFor(() => expect(saveAndGo()).toBeEnabled());
    expect(address()).toBe(OPEN);
  });

  it.each(FIELDS)("$title: отказ сервера снимок не меняет — старый текст снова не правка", async (f) => {
    server_.outcome[f.name] = "fail";
    const release = await sendB(f);
    type(f.field(), f.a);
    another();
    await screen.findByRole("alertdialog");
    await release();
    await gone();
    expect(address()).toBe(OPEN);
    another();
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(dialog()).not.toBeInTheDocument();
  });

  it.each(FIELDS)("$title: старый ответ панели после записи не возвращает прежний снимок", async (f) => {
    const release = await sendB(f);
    type(f.field(), f.a);
    const read = holdRead();
    server_.readFails = true;
    another();
    await screen.findByRole("alertdialog");
    await release();
    // Запись принята, новое чтение ещё идёт: на экране прежние данные.
    expect(address()).toBe(OPEN);
    await read();
    await waitFor(() => expect(screen.getByTestId(f.save)).toBeEnabled());
    expect(dialog()).toBeInTheDocument();
    expect(address()).toBe(OPEN);
    fireEvent.click(inDialog("Остаться"));
    await gone();
    // Блок снят и смонтирован заново на тех же старых данных.
    const checkbox = () => within(screen.getByTestId("line-sheet")).getByRole("checkbox");
    fireEvent.click(checkbox());
    await screen.findByTestId("rule-preview-banner");
    expect(screen.queryByTestId("export-block")).not.toBeInTheDocument();
    fireEvent.click(checkbox());
    await screen.findByTestId("export-block");
    expect(screen.getByTestId(f.save)).toBeEnabled();
    another();
    await screen.findByRole("alertdialog");
  });

  it.each(FIELDS)("$title: ничего не осталось — уход продолжается сам", async (f) => {
    const release = await sendB(f);
    another();
    await screen.findByRole("alertdialog");
    await release();
    await waitFor(() => expect(address()).toContain("line=5002"));
    await gone();
  });

  it("удаление решения записывает «пусто»: возвращённое число остаётся правкой", async () => {
    server_.agreed[5001] = pair("100.00", "100.00");
    await open();
    await waitFor(() => expect(agreed()).toHaveValue("100.00"));
    const release = hold("agreed");
    type(agreed(), "");
    fireEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    type(agreed(), "100.00");
    another();
    await screen.findByRole("alertdialog");
    await release();
    await waitFor(() => expect(saveAndGo()).toBeEnabled());
    expect(address()).toBe(OPEN);
  });

  async function toTemplate() {
    server_.comment[5001] = "А";
    server_.template = "Шаблон";
    await open();
    await waitFor(() => expect(comment()).toHaveValue("А"));
    const release = hold("comment");
    fireEvent.click(screen.getByRole("button", { name: COMMENT_TO_TEMPLATE }));
    await waitFor(() => expect(server_.sent).toHaveLength(1));
    return release;
  }

  it("«К шаблону»: набранное при неизвестном шаблоне — правка", async () => {
    const release = await toTemplate();
    type(comment(), "другое");
    type(comment(), "А");
    server_.readFails = true;
    another();
    await screen.findByRole("alertdialog");
    await release();
    await waitFor(() => expect(saveAndGo()).toBeEnabled());
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Не сохранены: комментарий.");
    expect(address()).toBe(OPEN);
  });

  it("«К шаблону»: набранное совпало с прочитанным шаблоном — не правка", async () => {
    const release = await toTemplate();
    type(comment(), "Шаблон");
    another();
    await screen.findByRole("alertdialog");
    await release();
    await waitFor(() => expect(address()).toContain("line=5002"));
  });

  it("«К шаблону» без набранного уход не держит", async () => {
    await toTemplate();
    another();
    await waitFor(() => expect(address()).toContain("line=5002"));
    expect(dialog()).not.toBeInTheDocument();
  });

  it("вопрос браузера при закрытии вкладки — и при записи с возвращённым текстом", async () => {
    const release = await sendB(FIELDS[1]);
    type(comment(), "А");
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(true);
    await release();
    await waitFor(() => expect(screen.getByTestId("comment-save")).toBeEnabled());
    expect(unload()).toBe(true);
  });
});
