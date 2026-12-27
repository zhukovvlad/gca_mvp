import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import {
  excludedAnalogFixture,
  KP_FILE_AUTHOR,
  lumpFixture,
  markViewFixture,
  OUR_PRICE_LINE_ID,
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceAnalogFixture,
  ourPriceParamFixture,
  workLineViewFixture,
  zoneChainFixture,
  panelPosition,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { LineRule, OurPriceLine, OurPriceLineView } from "@/types/domain";

import { SHEET_SECTION } from "./ourPriceCopy";
import { LineSheet, type HarnessProps as LineSheetProps } from "./linePanelHarness";

/**
 * Переключатель правила подбора в панели строки (спека А12 §5, критерий 11): состояние правила
 * живёт в теле панели, просмотр - тот же запрос с `ignore`, «Как считает система» возвращает обычный.
 */

const LINE_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId";
const ADMIN = { id: 1, email: "admin@example.test", role: "admin" } as const;
const MEMBER = { id: 2, email: "member@example.test", role: "member" } as const;

const GLASS = 11;
const LOAD = 12;
const COLOR = 13;

const baseProps: LineSheetProps = {
  tenderId: OUR_PRICE_TENDER_ID,
  roundId: OUR_PRICE_ROUND_ID,
  offerId: OUR_PRICE_OFFER_ID,
  positionItemId: OUR_PRICE_LINE_ID,
  position: panelPosition(),
  vatRate: null,
  onClose: () => {},
};

const params = () => [
  ourPriceParamFixture({ parameter_id: GLASS, name: "Тип остекления/заполнения", value: "двойное", match: "required" }),
  ourPriceParamFixture({
    parameter_id: LOAD,
    name: "Разрывная нагрузка",
    value: "5 кН",
    match: "required",
    releasable: true,
  }),
  ourPriceParamFixture({ parameter_id: COLOR, name: "Цвет", role: "secondary", value: "серый", match: "ignored" }),
];

const TARGET = {
  kind: "freshest" as const,
  analog_id: null,
  active: true,
  reset_reason: null,
  set_by: KP_FILE_AUTHOR,
  set_at: "2026-03-14T09:30:00+00:00",
};

const ruleOf = (over: Partial<LineRule> = {}): LineRule => ({ catalog_ignored: [LOAD], preview: null, ...over });

/** Обычный ответ: правило каталога снимает «разрывную нагрузку»; у строки сохранена цель-аналог. */
function normalView(extra: Partial<OurPriceLineView> = {}, line: Partial<OurPriceLine> = {}): OurPriceLineView {
  return {
    ...workLineViewFixture({ line: { params: params(), choice: TARGET, ...line } }),
    rule: ruleOf(),
    ...extra,
  };
}

const NAMES: Record<number, string> = { [GLASS]: "Тип остекления/заполнения", [LOAD]: "Разрывная нагрузка" };

/** Ответ просмотра: пустые блоки, решений строки нет (спека А12 §4.2). */
function previewView(ignore: number[], extra: Partial<OurPriceLineView> = {}): OurPriceLineView {
  const normal = normalView();
  const ignored = [GLASS, LOAD]
    .filter((id) => ignore.includes(id))
    .map((id) => ({ parameter_id: id, name: NAMES[id], by: id === LOAD ? ("catalog" as const) : ("user" as const) }));
  const required = [GLASS, LOAD]
    .filter((id) => !ignore.includes(id))
    .filter((id) => id === LOAD)
    .map((id) => ({ parameter_id: id, name: NAMES[id] }));
  return {
    ...normal,
    line: {
      ...normal.line,
      choice: null,
      params: normal.line.params.map((p) =>
        p.role === "main" ? { ...p, match: ignore.includes(p.parameter_id) ? ("ignored" as const) : ("required" as const) } : p
      ),
    },
    rule: ruleOf({ preview: { ignored, required_by_user: required } }),
    ...extra,
  };
}

const ignoreOf = (url: string): number[] | null => {
  const q = new URL(url).searchParams;
  if (!q.has("ignore")) return null;
  return q
    .get("ignore")!
    .split(",")
    .filter((s) => s !== "")
    .map(Number);
};

function serve(opts: {
  normal?: () => OurPriceLineView;
  preview?: (ignore: number[]) => OurPriceLineView | Response;
}) {
  const asked: string[] = [];
  server.use(
    http.get(LINE_PATH, ({ request }) => {
      asked.push(request.url);
      const ignore = ignoreOf(request.url);
      if (ignore === null) return HttpResponse.json((opts.normal ?? normalView)());
      const out = (opts.preview ?? previewView)(ignore);
      return out instanceof Response ? out : HttpResponse.json(out);
    })
  );
  return asked;
}

function renderSheet(props: Partial<LineSheetProps> = {}, user: typeof ADMIN | typeof MEMBER = ADMIN) {
  return renderWithProviders(<LineSheet {...baseProps} {...props} />, { initialUser: user });
}

/** Зона и место строки — в свёрнутой справке. */
async function openWhere() {
  const where = await screen.findByTestId("sheet-where");
  const toggle = within(where).getByRole("button", { name: SHEET_SECTION.where });
  if (toggle.getAttribute("aria-expanded") === "false") await userEvent.click(toggle);
}

const rowOf = async (name: string) => {
  const section = await screen.findByTestId("sheet-work-params");
  const row = within(section)
    .getAllByTestId("work-param-row")
    .find((r) => within(r).queryByText(name) !== null);
  if (row === undefined) throw new Error(`нет строки ${name}`);
  return row;
};

/** Галочка «Должен совпасть» строки: поставлена — «должен совпасть», снята — «не учитывать» (дизайн §4.4). */
const toggle = (row: HTMLElement) => within(row).getByRole("checkbox");

const BANNER = "rule-preview-banner";

describe("переключатели правила подбора", () => {
  it("только у главных параметров и только при rule !== null; положение — catalog_ignored", async () => {
    serve({});
    renderSheet();
    const glass = await rowOf("Тип остекления/заполнения");
    const load = await rowOf("Разрывная нагрузка");
    const color = await rowOf("Цвет");
    expect(toggle(glass)).toHaveAttribute("aria-checked", "true");
    expect(toggle(load)).toHaveAttribute("aria-checked", "false");
    expect(toggle(glass)).not.toHaveAttribute("aria-disabled", "true");
    expect(within(color).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(color).getByTestId("work-param-match")).toHaveTextContent("не учитывается");
    expect(screen.queryByTestId(BANNER)).not.toBeInTheDocument();
  });

  it("rule === null: галочка недоступна и стоит в положении каталога, итог — «совпал»", async () => {
    serve({ normal: () => normalView({ rule: null }) });
    renderSheet();
    const glass = await rowOf("Тип остекления/заполнения");
    expect(toggle(glass)).toHaveAttribute("aria-disabled", "true");
    expect(toggle(glass)).toHaveAttribute("aria-checked", "true");
    expect(within(glass).getByTestId("work-param-match")).toHaveTextContent("совпал");
  });

  it("обычный пользователь тоже видит переключатели и получает просмотр", async () => {
    const asked = serve({});
    renderSheet({}, MEMBER);
    const glass = await rowOf("Тип остекления/заполнения");
    await userEvent.click(toggle(glass));
    expect(await screen.findByTestId(BANNER)).toBeInTheDocument();
    expect(ignoreOf(asked[asked.length - 1])).toEqual([GLASS, LOAD]);
  });

  it("переключение шлёт ignore строкой через запятую: снятые каталогом плюс выбранный", async () => {
    const asked = serve({});
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    const last = asked[asked.length - 1];
    expect(new URL(last).searchParams.get("ignore")).toBe(`${GLASS},${LOAD}`);
  });

  it("«должен совпасть» у снятого каталогом: ignore пуст (все главные должны совпасть), параметр ignore есть", async () => {
    const asked = serve({ preview: (ignore) => previewView(ignore) });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Разрывная нагрузка")));
    await screen.findByTestId(BANNER);
    const last = new URL(asked[asked.length - 1]);
    expect(last.searchParams.has("ignore")).toBe(true);
    expect(last.searchParams.get("ignore")).toBe("");
  });

  it("возврат к набору каталога — обычный запрос: плашки нет, запроса с ignore больше не идёт", async () => {
    const asked = serve({});
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    const before = asked.length;
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await waitFor(() => expect(screen.queryByTestId(BANNER)).not.toBeInTheDocument());
    // Ключ равен обычному: ответ берётся из кэша, запроса с ignore нет.
    expect(asked.slice(before).filter((u) => ignoreOf(u) !== null)).toEqual([]);
    expect(toggle(await rowOf("Тип остекления/заполнения"))).toHaveAttribute("aria-checked", "true");
  });

  it("нажатие на недоступную галочку (правила нет) ничего не шлёт", async () => {
    const asked = serve({ normal: () => normalView({ rule: null }) });
    renderSheet();
    const glass = await rowOf("Тип остекления/заполнения");
    const count = asked.length;
    await userEvent.click(toggle(glass));
    expect(asked.length).toBe(count);
    expect(toggle(glass)).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByTestId(BANNER)).not.toBeInTheDocument();
  });
});

describe("плашка просмотра", () => {
  const open = async (ignore?: (n: number[]) => OurPriceLineView | Response) => {
    const asked = serve(ignore === undefined ? {} : { preview: ignore });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    return { asked, banner: await screen.findByTestId(BANNER) };
  };

  it("заголовок, перечень с «(вы)» и «(каталог)», фраза о неизменных итогах", async () => {
    const { banner } = await open();
    expect(banner).toHaveTextContent("Просмотр: ваше правило подбора");
    expect(banner).toHaveTextContent("Не учитывается: тип остекления/заполнения (вы), разрывная нагрузка (каталог)");
    expect(banner).toHaveTextContent("Цифры строки в таблице, итоги, цель и файл подрядчику не меняются.");
    expect(banner).not.toHaveTextContent("Должен совпасть");
  });

  it("«Должен совпасть: … (вы)» — когда пользователь ужесточил правило", async () => {
    const asked = serve({});
    renderSheet();
    await userEvent.click(toggle(await rowOf("Разрывная нагрузка")));
    const banner = await screen.findByTestId(BANNER);
    expect(banner).toHaveTextContent("Должен совпасть: разрывная нагрузка (вы)");
    expect(asked.length).toBeGreaterThan(1);
  });

  it("плашка над «Где строка», нейтральная (не предупреждение)", async () => {
    const { banner } = await open();
    const where = screen.getByTestId("sheet-where");
    expect(banner.compareDocumentPosition(where) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(banner.className).not.toMatch(/warning/);
  });

  it("пометка «изменено вами» и «в каталоге: …» только у отличающихся от каталога", async () => {
    await open();
    const glass = await rowOf("Тип остекления/заполнения");
    const load = await rowOf("Разрывная нагрузка");
    expect(glass).toHaveTextContent("изменено вами");
    expect(glass).toHaveTextContent("в каталоге: должен совпасть");
    expect(load).not.toHaveTextContent("изменено вами");
  });

  it("пометка «… в каталоге: не учитывать» у параметра, возвращённого в «должен совпасть»", async () => {
    serve({});
    renderSheet();
    await userEvent.click(toggle(await rowOf("Разрывная нагрузка")));
    await screen.findByTestId(BANNER);
    expect(await rowOf("Разрывная нагрузка")).toHaveTextContent("в каталоге: не учитывать");
  });

  it("в обычном ответе пометок нет", async () => {
    serve({});
    renderSheet();
    await rowOf("Цвет");
    expect(screen.queryByText(/изменено вами/)).not.toBeInTheDocument();
  });

  it("«Как считает система» возвращает обычный запрос: плашки нет, положение каталога, цель на месте", async () => {
    const { asked } = await open();
    expect(screen.queryByTestId("figure-freshest")).toHaveAttribute("data-selected", "false");
    const count = asked.length;
    await userEvent.click(screen.getByRole("button", { name: "Как считает система" }));
    await waitFor(() => expect(screen.queryByTestId(BANNER)).not.toBeInTheDocument());
    expect(asked.slice(count).filter((u) => ignoreOf(u) !== null)).toEqual([]);
    expect(toggle(await rowOf("Тип остекления/заполнения"))).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("figure-freshest")).toHaveAttribute("data-selected", "true");
  });

  it("подпись применения под переключателем: только когда применение отличается от положения", async () => {
    const { asked } = await open((ignore) => {
      const view = previewView(ignore);
      return {
        ...view,
        line: {
          ...view.line,
          params: view.line.params.map((p) =>
            p.parameter_id === GLASS ? { ...p, match: "required" as const } : p
          ),
        },
      };
    });
    expect(asked.length).toBeGreaterThan(1);
    expect(await rowOf("Тип остекления/заполнения")).toHaveTextContent("сейчас совпал: найдены точные аналоги");
    // «разрывная нагрузка»: положение «не учитывать», применение «не учитывается» — подписи нет.
    expect(await rowOf("Разрывная нагрузка")).not.toHaveTextContent("сейчас совпал");
  });
});

describe("просмотр: что скрыто и что не меняется", () => {
  const withBlocks = (): OurPriceLineView =>
    normalView(
      {
        zone_chain: zoneChainFixture({ model_state: "none", zone: "aboveground" }),
        analogs: [
          ourPriceAnalogFixture({ analog_id: 8001, is_lowest: true }),
          ourPriceAnalogFixture({ analog_id: 8002, contract_id: 102, is_freshest: true }),
        ],
      },
      { lump: lumpFixture({ rule: false, is_lump: false }) }
    );

  const previewWithBlocks = (ignore: number[]) => ({
    ...withBlocks(),
    ...previewView(ignore),
    zone_chain: withBlocks().zone_chain,
    analogs: withBlocks().analogs,
    line: { ...previewView(ignore).line, lump: withBlocks().line.lump },
  });

  it("в обычном ответе блоки и кнопки есть", async () => {
    serve({ normal: withBlocks });
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.getByTestId("sheet-export")).toBeInTheDocument();
    expect(screen.getByTestId("sheet-reference-search")).toBeInTheDocument();
    expect(within(screen.getByTestId("figure-freshest")).getByRole("button")).toBeInTheDocument();
    expect(screen.getByTestId("analog-menu-8001")).toBeInTheDocument();
    await openWhere();
    expect(screen.getByRole("button", { name: "Подземная" })).toBeInTheDocument();
    expect(screen.getByTestId("lump-block")).toBeInTheDocument();
  });

  it("в просмотре скрыты экспорт, справочный поиск, «Вся семья», «По частям», поправка, «К самой низкой»", async () => {
    serve({ normal: withBlocks, preview: previewWithBlocks });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(screen.queryByTestId("sheet-export")).not.toBeInTheDocument());
    expect(screen.queryByTestId("sheet-reference-search")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sheet-family")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sheet-parts")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lump-block")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reference-target")).not.toBeInTheDocument();
  });

  it("в просмотре нет кнопок выбора цели, «комплект» и «не аналог»", async () => {
    serve({ normal: withBlocks, preview: previewWithBlocks });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(screen.queryByTestId("analog-menu-8001")).not.toBeInTheDocument());
    expect(within(screen.getByTestId("figure-freshest")).queryByRole("button")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("figure-lowest")).queryByRole("button")).not.toBeInTheDocument();
  });

  it("у администратора в просмотре нет кнопок зоны (блок виден), в обычном ответе — есть", async () => {
    serve({ normal: withBlocks, preview: previewWithBlocks });
    renderSheet();
    const block = () => screen.getByTestId("sheet-where");
    await openWhere();
    await screen.findByRole("button", { name: "Подземная" });
    expect(within(block()).getByRole("button", { name: "Подземная" })).toBeInTheDocument();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(within(block()).queryByRole("button", { name: "Подземная" })).not.toBeInTheDocument());
    expect(within(block()).getByTestId("zone-readonly")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Как считает система" }));
    expect(await within(block()).findByRole("button", { name: "Подземная" })).toBeInTheDocument();
  });
});

describe("запись закрыта, пока грузится просмотр (ревью Codex, P2)", () => {
  const withTarget = (): OurPriceLineView =>
    normalView({
      analogs: [
        ourPriceAnalogFixture({ analog_id: 8001, is_lowest: true }),
        ourPriceAnalogFixture({ analog_id: 8002, contract_id: 102, is_freshest: true }),
      ],
    });

  /** Все не-GET запросы страницы: запись по цели и по другим путям панели. */
  const watchWrites = () => {
    const writes: string[] = [];
    const onStart = ({ request }: { request: Request }) => {
      if (request.method !== "GET") writes.push(`${request.method} ${new URL(request.url).pathname}`);
    };
    server.events.on("request:start", onStart);
    return { writes, stop: () => server.events.removeListener("request:start", onStart) };
  };

  /**
   * Клавиатура на карточке «Самая низкая»: фокус на её кнопку и Enter; `false` — фокусировать нечего.
   * Не обход Tab'ом: ловушка фокуса листа Base UI возвращает фокус со сторожевых элементов в кадре (rAF), и при
   * запоздалом кадре `userEvent.tab()` ходит по кругу «страж → body → страж», не доходя до карточек (CI
   * PR #114, воспроизведено растянутым rAF 30-100 мс). Вызывать после `waitForDialogFocus()`: иначе начальный
   * фокус листа, тоже в кадре, перехватит фокус между `focus()` и Enter (PR #58, класс B).
   */
  const focusLowestAndEnter = async () => {
    const button = within(screen.getByTestId("figure-lowest")).queryByRole("button");
    if (button === null) return false;
    act(() => button.focus());
    expect(button).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    return true;
  };

  it("до: в обычном ответе фокус и Enter на «Самая низкая» шлют запись", async () => {
    serve({ normal: withTarget });
    renderSheet();
    await screen.findByTestId("figure-lowest");
    await waitForDialogFocus();
    const spy = watchWrites();
    try {
      expect(await focusLowestAndEnter()).toBe(true);
      await waitFor(() => expect(spy.writes.length).toBeGreaterThan(0));
      expect(spy.writes.some((w) => w.includes("/target"))).toBe(true);
    } finally {
      spy.stop();
    }
  });

  it("после: ответ с ignore ещё не пришёл — карточка недоступна с клавиатуры, запросов записи нет", async () => {
    let release: (v: OurPriceLineView) => void = () => {};
    const gate = new Promise<OurPriceLineView>((resolve) => {
      release = resolve;
    });
    const asked = serve({ normal: withTarget });
    server.use(
      http.get(LINE_PATH, async ({ request }) => {
        asked.push(request.url);
        if (ignoreOf(request.url) === null) return HttpResponse.json(withTarget());
        return HttpResponse.json(await gate);
      })
    );
    renderSheet();
    const row = await rowOf("Тип остекления/заполнения");
    await waitForDialogFocus();
    await userEvent.click(toggle(row));
    await waitFor(() => expect(asked.some((u) => ignoreOf(u) !== null)).toBe(true));
    // Плашка правила стоит вместо вывода уже на время загрузки.
    expect(screen.getByTestId(BANNER)).toBeInTheDocument();
    const spy = watchWrites();
    try {
      expect(await focusLowestAndEnter()).toBe(false);
      expect(within(screen.getByTestId("figure-lowest")).queryByRole("button")).not.toBeInTheDocument();
      expect(screen.queryByTestId("sheet-export")).not.toBeInTheDocument();
      expect(screen.queryByTestId("sheet-reference-search")).not.toBeInTheDocument();
      expect(spy.writes).toEqual([]);
    } finally {
      release(previewView([GLASS, LOAD], { analogs: withTarget().analogs }));
      await screen.findByTestId(BANNER);
      spy.stop();
    }
    expect(spy.writes).toEqual([]);
  });
});

describe("просмотр: нет аналогов", () => {
  const noAnalogs = (reason: "composite" | "no_analogs" = "no_analogs") => (ignore: number[]) => {
    const view = previewView(ignore);
    return {
      ...view,
      analogs: [],
      line: {
        ...view.line,
        state: "no_history" as const,
        no_history_reason: reason === "composite" ? ("composite" as const) : view.line.no_history_reason,
        work_rung: null,
        lowest: null,
        freshest: null,
      },
    };
  };

  it("обычная фраза «По вашему правилу аналогов тоже нет.»", async () => {
    serve({ preview: noAnalogs() });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    expect(await screen.findByTestId("preview-no-analogs")).toHaveTextContent("По вашему правилу аналогов тоже нет.");
  });

  it("сборное значение: фраза про такой же набор частей и «Как считает система»", async () => {
    serve({ preview: noAnalogs("composite") });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    const note = await screen.findByTestId("preview-no-analogs");
    expect(note).toHaveTextContent(
      "Аналогов нет: сборное значение требует такого же набора частей. Аналоги по частям — в «Как считает система», блок «По частям»."
    );
    expect(note).not.toHaveTextContent("По вашему правилу");
  });

  it("«К самой низкой» в «Ценах»: в обычном ответе строки без ступени есть, в просмотре скрыта", async () => {
    serve({
      normal: () => ({ ...normalView(), line: { ...normalView().line, work_rung: null } }),
      preview: noAnalogs(),
    });
    renderSheet();
    expect(await screen.findByTestId("sheet-to-ours")).toBeInTheDocument();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(screen.queryByTestId("sheet-to-ours")).not.toBeInTheDocument());
  });

  it("в обычном ответе фразы нет", async () => {
    serve({});
    renderSheet();
    await rowOf("Цвет");
    expect(screen.queryByTestId("preview-no-analogs")).not.toBeInTheDocument();
  });
});

describe("просмотр: «не аналог» и поправка без ступени (ревью)", () => {
  const SNYAT = "Снять в этом тендере";
  const marked = () => [
    excludedAnalogFixture({ analog_id: 9001, title: "Исключённая 9001", marks: [markViewFixture({ kind: "tender" })] }),
  ];
  const noRung = {
    state: "no_history" as const,
    no_history_reason: "excluded" as const,
    work_rung: null,
    lowest: null,
    to_lowest: null,
    analogs_count: 0,
  };

  it("причина excluded: в обычном ответе у отметки «Снять», в просмотре отметка видна, кнопки нет", async () => {
    serve({
      normal: () => normalView({ analogs: [], excluded: marked() }, noRung),
      preview: (ignore) => {
        const view = previewView(ignore, { analogs: [], excluded: marked() });
        return { ...view, line: { ...view.line, ...noRung } };
      },
    });
    renderSheet();
    expect(await screen.findByTitle(SNYAT)).toBeInTheDocument();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(screen.queryByTitle(SNYAT)).not.toBeInTheDocument());
    expect(screen.getByTestId("excluded-mark-9001")).toBeInTheDocument();
  });

  it("исключённые под аналогами ступени: в обычном ответе «Снять» есть, в просмотре нет", async () => {
    serve({
      normal: () => normalView({ excluded: marked() }),
      preview: (ignore) => previewView(ignore, { excluded: marked() }),
    });
    renderSheet();
    const openList = async () => {
      if (screen.queryByTestId("excluded-9001") === null) {
        await userEvent.click(await screen.findByRole("button", { name: "Исключены (1)" }));
      }
      await screen.findByTestId("excluded-9001");
    };
    await openList();
    expect(screen.getByTitle(SNYAT)).toBeInTheDocument();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    await openList();
    expect(screen.getByTestId("excluded-mark-9001")).toBeInTheDocument();
    expect(screen.queryByTitle(SNYAT)).not.toBeInTheDocument();
  });

  it("поправка строки без ступени: в обычном ответе блок есть, в просмотре скрыт", async () => {
    const lump = lumpFixture({ rule: false, is_lump: false });
    serve({
      normal: () => normalView({}, { work_rung: null, lump }),
      preview: (ignore) => {
        const view = previewView(ignore);
        return { ...view, analogs: [], line: { ...view.line, ...noRung, no_history_reason: null, lump } };
      },
    });
    renderSheet();
    expect(await screen.findByTestId("lump-block")).toBeInTheDocument();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    await waitFor(() => expect(screen.queryByTestId("lump-block")).not.toBeInTheDocument());
    expect(screen.getByTestId("preview-no-analogs")).toBeInTheDocument();
  });
});

describe("смена строки и отказ", () => {
  it("смена строки сбрасывает правило; повторное открытие той же строки — положение каталога", async () => {
    const asked = serve({});
    const view = renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    await screen.findByTestId(BANNER);
    view.rerender(<LineSheet {...baseProps} positionItemId={OUR_PRICE_LINE_ID + 1} />);
    await waitFor(() => expect(screen.queryByTestId(BANNER)).not.toBeInTheDocument());
    expect(toggle(await rowOf("Тип остекления/заполнения"))).toHaveAttribute("aria-checked", "true");
    const last = asked[asked.length - 1];
    expect(ignoreOf(last)).toBeNull();
    view.rerender(<LineSheet {...baseProps} positionItemId={OUR_PRICE_LINE_ID} />);
    expect(toggle(await rowOf("Тип остекления/заполнения"))).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByTestId(BANNER)).not.toBeInTheDocument();
  });

  it("отказ 422: текст отказа и кнопка «Как считает система», а не вечная загрузка", async () => {
    const message = "Параметр 11 не главный параметр семьи строки.";
    serve({
      preview: () =>
        HttpResponse.json({ detail: { code: "rule_not_applicable", message } }, { status: 422 }),
    });
    renderSheet();
    await userEvent.click(toggle(await rowOf("Тип остекления/заполнения")));
    const refusal = await screen.findByTestId("rule-refusal");
    expect(refusal).toHaveTextContent(message);
    expect(screen.queryByTestId("sheet-work-params")).not.toBeInTheDocument();
    await userEvent.click(within(refusal).getByRole("button", { name: "Как считает система" }));
    expect(toggle(await rowOf("Тип остекления/заполнения"))).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByTestId("rule-refusal")).not.toBeInTheDocument();
  });
});
