import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OUR_PRICE_LINE_ID,
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceLineFixture,
  ourPriceLineViewFixture,
  panelPosition,
  workLineViewFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { OurPriceLineView } from "@/types/domain";

import { LineSheet, type HarnessProps } from "./linePanelHarness";
import {
  PANEL_CLOSE_LABEL,
  PANEL_NEXT_LABEL,
  PANEL_PREV_LABEL,
  panelRungPreview,
  SHEET_SECTION,
} from "./ourPriceCopy";

const LINE_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId";
const ADMIN = { id: 1, email: "admin@example.test", role: "admin" } as const;

/** Ширина окна: лист или колонка; смена сообщается подписчикам, как это делает браузер. */
let wide = true;
const listeners = new Set<() => void>();
const media = (query: string, matches: () => boolean) =>
  ({
    get matches() {
      return matches();
    },
    media: query,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }) as unknown as MediaQueryList;

function resize(toWide: boolean) {
  wide = toWide;
  act(() => listeners.forEach((listener) => listener()));
}

type Callback = (entries: Array<Partial<IntersectionObserverEntry>>) => void;
let observers: Array<{ callback: Callback; root: Element | Document | null }> = [];

beforeEach(() => {
  wide = true;
  listeners.clear();
  observers = [];
  vi.mocked(window.matchMedia).mockImplementation((query: string) =>
    media(query, () => query.includes("min-width") && wide)
  );
});

afterEach(() => {
  vi.mocked(window.matchMedia).mockImplementation((query: string) => media(query, () => false));
  vi.unstubAllGlobals();
});

function serve(make: (search: URLSearchParams) => OurPriceLineView = () => workLineViewFixture()) {
  server.use(http.get(LINE_PATH, ({ request }) => HttpResponse.json(make(new URL(request.url).searchParams))));
}

/** Строка-система с лестницей: действующая ступень — та, что в ответе без `level`. */
const systemView = (search: URLSearchParams): OurPriceLineView => {
  const base = ourPriceLineFixture();
  const level = search.get("level") as "v" | "f" | null;
  const scope = search.get("scope") as "cls" | "all" | null;
  return {
    ...ourPriceLineViewFixture(),
    line: ourPriceLineFixture({
      kind: "system",
      rung: {
        level: level ?? base.rung!.level,
        scope: scope ?? base.rung!.scope,
        auto: level === null,
        threshold_met: true,
      },
    }),
  };
};

const onClose = vi.fn();
const onGoTo = vi.fn();
const props: HarnessProps = {
  tenderId: OUR_PRICE_TENDER_ID,
  roundId: OUR_PRICE_ROUND_ID,
  offerId: OUR_PRICE_OFFER_ID,
  positionItemId: OUR_PRICE_LINE_ID,
  position: panelPosition(),
  vatRate: "22",
  onClose,
  onGoTo,
  participant: { no: 2, title: "Подрядчик Б" },
};

const render = (over: Partial<HarnessProps> = {}) => {
  onClose.mockClear();
  onGoTo.mockClear();
  return renderWithProviders(<LineSheet {...props} {...over} />, { initialUser: ADMIN });
};

const panel = () => screen.getByTestId("line-panel");
const button = (name: string) => within(panel()).getByRole("button", { name });
const loaded = () => screen.findByTestId("sheet-prices");

describe("LinePanel: два вместилища", () => {
  it("на широком окне — `aside` без модальности, на узком — лист", async () => {
    serve();
    render();
    await loaded();
    expect(panel().tagName).toBe("ASIDE");
    expect(panel()).not.toHaveAttribute("aria-modal");
    expect(screen.queryByTestId("line-sheet")).not.toBeInTheDocument();
    expect(document.querySelector("[data-base-ui-inert]")).toBeNull();
    expect(document.body.style.overflow).not.toBe("hidden");
    resize(false);
    expect(await screen.findByTestId("line-sheet")).toBeInTheDocument();
    expect(screen.queryByTestId("line-panel")).not.toBeInTheDocument();
  });

  it("смена ширины сохраняет строку, черновик и фокус на поле", async () => {
    serve();
    render();
    await loaded();
    const field = await screen.findByRole("textbox", { name: /Комментарий/ });
    fireEvent.change(field, { target: { value: "Черновик комментария" } });
    field.focus();
    fireEvent.focus(field);
    resize(false);
    const sheet = await screen.findByTestId("line-sheet");
    const moved = await within(sheet).findByRole("textbox", { name: /Комментарий/ });
    expect(moved).toHaveValue("Черновик комментария");
    await waitFor(() => expect(moved).toHaveFocus());
    resize(true);
    const back = await within(await screen.findByTestId("line-panel")).findByRole("textbox", { name: /Комментарий/ });
    expect(back).toHaveValue("Черновик комментария");
    await waitFor(() => expect(back).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("смена ширины сохраняет просмотр ступени", async () => {
    serve(systemView);
    render();
    await loaded();
    await userEvent.click(await screen.findByTestId("rung-v-all"));
    await screen.findByTestId("panel-rung-preview");
    resize(false);
    const sheet = await screen.findByTestId("line-sheet");
    expect(await within(sheet).findByTestId("panel-rung-preview")).toBeInTheDocument();
    expect(within(sheet).getByTestId("rung-v-all")).toHaveAttribute("aria-checked", "true");
  });

  it.each([
    ["колонке", true, "line-panel"],
    ["листе", false, "line-sheet"],
  ] as const)("в %s — все разделы и действия строки", async (_, isWide, testId) => {
    wide = isWide;
    serve();
    render();
    await loaded();
    const box = screen.getByTestId(testId);
    for (const id of ["sheet-comparison", "sheet-target", "sheet-export", "sheet-work-params", "sheet-other-types"]) {
      expect(within(box).getByTestId(id)).toBeInTheDocument();
    }
    for (const name of [PANEL_PREV_LABEL, PANEL_NEXT_LABEL, PANEL_CLOSE_LABEL]) {
      expect(within(box).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(within(box).getByTestId("analog-menu-8001")).toBeInTheDocument();
  });

  it("порядок разделов: вывод, сравнение, цель, в файл, подбор, шире, справка", async () => {
    serve();
    render();
    await loaded();
    const order = [
      screen.getByTestId("panel-verdict"),
      screen.getByTestId("sheet-comparison"),
      screen.getByTestId("sheet-target"),
      screen.getByTestId("sheet-export"),
      screen.getByTestId("sheet-work-params"),
      screen.getByTestId("sheet-other-types"),
      screen.getByTestId("sheet-where"),
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByRole("heading", { level: 3, name: SHEET_SECTION.comparison })).toBeInTheDocument();
  });

  it("КП стоит на линии кольцом участника, меню станции — у каждого договора", async () => {
    serve();
    render();
    await loaded();
    const rail = within(screen.getByTestId("analogs-table"));
    const ring = within(rail.getByTestId("rail-kp")).getByTestId("participant-badge");
    expect(ring).toBeEmptyDOMElement();
    expect(rail.getByTestId("rail-kp")).toHaveTextContent("Подрядчик Б");
    expect(rail.getAllByTestId("rail-station")).toHaveLength(rail.getAllByTestId(/^analog-menu-/).length);
  });
});

describe("LinePanel: стрелки", () => {
  it("ведут к соседям; на краю стрелка недоступна", async () => {
    serve();
    render({ prev: null, next: 77 });
    await loaded();
    expect(button(PANEL_PREV_LABEL)).toBeDisabled();
    fireEvent.click(button(PANEL_NEXT_LABEL));
    expect(onGoTo).toHaveBeenCalledWith(77);
  });

  it("фокус после перехода остаётся на нажатой стрелке", async () => {
    serve();
    const view = render({ prev: 1, next: 2 });
    await loaded();
    fireEvent.click(button(PANEL_NEXT_LABEL));
    view.rerender(<LineSheet {...props} positionItemId={2} prev={1} next={3} />);
    await waitFor(() => expect(button(PANEL_NEXT_LABEL)).toHaveFocus());
  });

  it("на краю — на второй стрелке", async () => {
    serve();
    const view = render({ prev: 1, next: 2 });
    await loaded();
    fireEvent.click(button(PANEL_NEXT_LABEL));
    view.rerender(<LineSheet {...props} positionItemId={2} prev={1} next={null} />);
    await waitFor(() => expect(button(PANEL_PREV_LABEL)).toHaveFocus());
  });

  it("строка одна: обе недоступны, фокус — на «Закрыть»", async () => {
    serve();
    const view = render({ prev: null, next: 2 });
    await loaded();
    fireEvent.click(button(PANEL_NEXT_LABEL));
    view.rerender(<LineSheet {...props} positionItemId={2} prev={null} next={null} />);
    await waitFor(() => expect(button(PANEL_CLOSE_LABEL)).toHaveFocus());
    expect(button(PANEL_PREV_LABEL)).toBeDisabled();
    expect(button(PANEL_NEXT_LABEL)).toBeDisabled();
  });
});

describe("LinePanel: Esc и фокус колонки", () => {
  const esc = (target: Element = document.body) => fireEvent.keyDown(target, { key: "Escape" });

  it("Esc закрывает колонку", async () => {
    serve();
    render();
    await loaded();
    esc(button(PANEL_CLOSE_LABEL));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("щелчок вне колонки ничего не меняет", async () => {
    serve();
    render();
    await loaded();
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    expect(onClose).not.toHaveBeenCalled();
    expect(panel()).toBeInTheDocument();
  });

  it("при открытом меню станции Esc закрывает меню, колонку — повторное нажатие", async () => {
    serve();
    render();
    await loaded();
    await userEvent.click(screen.getByTestId("analog-menu-8001"));
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("при открытом окне отметки Esc закрывает окно, колонка остаётся", async () => {
    serve();
    render();
    await loaded();
    await userEvent.click(screen.getByTestId("analog-menu-8001"));
    await userEvent.click(await screen.findByTestId("analog-mark-tender-8001"));
    await screen.findByTestId("mark-scope");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("mark-scope")).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(["tooltip", "dialog", "alertdialog", "listbox"])("при открытом слое «%s» Esc колонку не трогает", async (role) => {
    serve();
    render();
    await loaded();
    const layer = document.body.appendChild(document.createElement("div"));
    layer.setAttribute("role", role);
    esc();
    expect(onClose).not.toHaveBeenCalled();
    layer.remove();
    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("нажатие, уже обработанное содержимым, колонку не закрывает", async () => {
    serve();
    render();
    await loaded();
    const own = panel();
    own.addEventListener("keydown", (event) => event.preventDefault());
    esc(own);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("колонка закрылась вместе с фокусом — он возвращается туда, куда скажет владелец", async () => {
    serve();
    const target = document.body.appendChild(document.createElement("button"));
    const returnFocus = () => target;
    const view = render({ returnFocus });
    await loaded();
    button(PANEL_CLOSE_LABEL).focus();
    view.rerender(<LineSheet {...props} returnFocus={returnFocus} positionItemId={null} />);
    await waitFor(() => expect(target).toHaveFocus());
    target.remove();
  });
});

describe("LinePanel: просмотр ступени", () => {
  it("подпись «Просмотр» с названием ступени; в файл — действующая; возврат к действующей снимает подпись", async () => {
    serve(systemView);
    render();
    await loaded();
    const effective = ourPriceLineFixture().rung!;
    const before = (await screen.findByTestId("export-ours")).textContent;
    await userEvent.click(screen.getByTestId("rung-v-all"));
    const note = await screen.findByTestId("panel-rung-preview");
    expect(note).toHaveTextContent(panelRungPreview("").trim());
    expect(note).toHaveTextContent("В файл подрядчику идёт действующая ступень");
    expect(screen.getByTestId("export-ours").textContent).toBe(before);
    await userEvent.click(screen.getByTestId(`rung-${effective.level}-${effective.scope}`));
    await waitFor(() => expect(screen.queryByTestId("panel-rung-preview")).not.toBeInTheDocument());
  });

  it("в файл уходит число действующей ступени, хотя у просматриваемой оно другое", async () => {
    serve((search) => {
      const view = systemView(search);
      const net = search.get("level") === null ? "100.00" : "250.00";
      return { ...view, line: { ...view.line, file_ours: { net, shown: net } } };
    });
    render();
    await loaded();
    const goes = () => screen.getByTestId("export-ours").textContent;
    await waitFor(() => expect(goes()).toContain("100,00"));
    await userEvent.click(screen.getByTestId("rung-v-all"));
    await screen.findByTestId("panel-rung-preview");
    expect(goes()).toContain("100,00");
    expect(goes()).not.toContain("250,00");
  });
});

describe("LinePanel: сжатый вывод", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: Callback, options?: IntersectionObserverInit) {
          observers.push({ callback, root: options?.root ?? null });
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  const out = { isIntersecting: false, boundingClientRect: { top: -40 } as DOMRectReadOnly, rootBounds: null };

  it.each([
    ["окна", (root: Element | Document | null) => root === null],
    ["колонки", (root: Element | Document | null) => root !== null],
  ] as const)("появляется при прокрутке %s", async (_, pick) => {
    serve();
    render();
    await loaded();
    await waitFor(() => expect(observers.some((o) => o.root === panel())).toBe(true));
    expect(screen.queryByTestId("sheet-stick-verdict")).not.toBeInTheDocument();
    act(() => observers.filter((o) => pick(o.root)).at(-1)!.callback([out]));
    expect(await screen.findByTestId("sheet-stick-verdict")).toHaveTextContent("к цели");
  });
});

describe("«В файл подрядчику» при просмотре ступени", () => {
  /** Ответы действующей ступени и просмотра различаются ценой и комментарием. */
  function serveRungs(effective: () => Promise<Response | null> | Response | null) {
    server.use(
      http.get(LINE_PATH, async ({ request }) => {
        const search = new URL(request.url).searchParams;
        const preview = search.has("level");
        if (!preview && search.has("single_rate")) {
          const own = await effective();
          if (own !== null) return own;
        }
        const view = systemView(search);
        return HttpResponse.json({
          ...view,
          line: { ...view.line, file_ours: preview ? { net: "777", shown: "777" } : { net: "111", shown: "111" } },
          comment: { kind: "custom", text: preview ? "из просмотра" : "действующий", template_text: null },
        });
      })
    );
  }

  /** Включить просмотр ступени и сменить ставку: у действующей и у просмотра новые запросы. */
  async function previewThenChangeRate(effective: () => Promise<Response | null> | Response | null) {
    serveRungs(effective);
    const view = render();
    await loaded();
    await userEvent.click(await screen.findByTestId("rung-v-all"));
    await screen.findByTestId("panel-rung-preview");
    const draft = within(panel()).getByRole("textbox", { name: /Комментарий/ });
    fireEvent.change(draft, { target: { value: "черновик" } });
    view.rerender(<LineSheet {...props} position={panelPosition({ vatMode: "single", singleRate: "20" })} />);
  }

  const section = () => screen.getByTestId("sheet-export");
  const noFields = () => {
    expect(within(section()).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(section()).queryByTestId("comment-save")).not.toBeInTheDocument();
    expect(within(section()).queryByTestId("agreed-save")).not.toBeInTheDocument();
    expect(section()).not.toHaveTextContent("777");
    expect(section()).not.toHaveTextContent("из просмотра");
  };

  it("действующая ступень с ошибкой: ни цены, ни комментария просмотра; «Повторить» возвращает блок", async () => {
    let fail = true;
    await previewThenChangeRate(() => (fail ? HttpResponse.json({ detail: "сбой" }, { status: 500 }) : null));
    const retry = await within(section()).findByRole("button", { name: "Повторить" });
    noFields();
    fail = false;
    fireEvent.click(retry);
    expect(await within(section()).findByRole("textbox", { name: /Комментарий/ })).toHaveValue("черновик");
    expect(section()).toHaveTextContent("111");
    expect(section()).not.toHaveTextContent("777");
  });

  it("действующая ступень ещё грузится: скелет вместо цены и полей", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previewThenChangeRate(async () => {
      await gate;
      return null;
    });
    await waitFor(() => expect(within(section()).getByTestId("export-loading")).toBeInTheDocument());
    noFields();
    await act(async () => release());
    expect(await within(section()).findByRole("textbox", { name: /Комментарий/ })).toHaveValue("черновик");
    expect(section()).toHaveTextContent("111");
  });
});
