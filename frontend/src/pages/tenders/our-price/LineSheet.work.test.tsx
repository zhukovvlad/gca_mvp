import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { handlerState } from "@/test/handlers";
import {
  agreedFixture,
  articleRefFixture,
  chapterPathFixture,
  compositeLineViewFixture,
  excludedAnalogFixture,
  contractorFigureFixture,
  KP_FILE_AUTHOR,
  lumpFixture,
  lumpLineFixture,
  markViewFixture,
  OUR_PRICE_LINE_ID,
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  ourPriceAnalogFixture,
  ourPriceLineFixture,
  ourPriceLineViewFixture,
  ourPriceParamFixture,
  workLineViewFixture,
  zoneChainFixture,
  panelPosition,
  referenceSearchFixture,
  referenceSearchRowFixture,
  sectionKindFixture,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import { ANALOG_UNAVAILABLE_TOAST } from "@/services/queries";
import type {
  AvailableWorkType,
  LumpView,
  MoneyPair,
  OtherTypeLadder,
  OurPriceLine,
  OurPriceLineView,
  ReferenceSearchTypeGroup,
  TargetChoice,
} from "@/types/domain";

import { LineSheet, type HarnessProps as LineSheetProps } from "./linePanelHarness";
import { formatUnitPrice } from "./money";
import { PARAMS_COPY } from "./paramsCopy";
import { OTHER_TYPES_COPY, REF_SEARCH, SAVING_LABEL, SHEET_SECTION, UNIT_WARN_ALL_OUTLIERS, zoneQueueHref } from "./ourPriceCopy";

const LINE_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId";
const ADMIN = { id: 1, email: "admin@example.test", role: "admin" } as const;
const MEMBER = { id: 2, email: "member@example.test", role: "member" } as const;
const pair = (net: string, shown: string | null): MoneyPair => ({ net, shown });

const baseProps: LineSheetProps = {
  tenderId: OUR_PRICE_TENDER_ID,
  roundId: OUR_PRICE_ROUND_ID,
  offerId: OUR_PRICE_OFFER_ID,
  positionItemId: OUR_PRICE_LINE_ID,
  position: panelPosition(),
  vatRate: null,
  onClose: () => {},
};

function serve(make: () => OurPriceLineView) {
  const asked: string[] = [];
  server.use(
    http.get(LINE_PATH, ({ request }) => {
      asked.push(request.url);
      return HttpResponse.json(make());
    })
  );
  return asked;
}

function renderSheet(props: Partial<LineSheetProps> = {}, user: typeof ADMIN | typeof MEMBER = ADMIN) {
  return renderWithProviders(<LineSheet {...baseProps} {...props} />, { initialUser: user });
}

const choice = (over: Partial<TargetChoice> = {}): TargetChoice => ({
  kind: "freshest",
  analog_id: null,
  active: true,
  reset_reason: null,
  set_by: KP_FILE_AUTHOR,
  set_at: "2026-03-14T09:30:00+00:00",
  ...over,
});

const targets = () => handlerState.kpFileRequests.filter((r) => r.kind === "decision" && r.url.includes("/target"));

describe("панель строки-работы: сравнение", () => {
  it("подпись ступени, зона и число аналогов в договорах", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    const comparison = await screen.findByTestId("sheet-comparison");
    expect(comparison).toHaveTextContent("тот же вариант");
    expect(comparison).toHaveTextContent("2 аналога в 2 договорах");
    expect(screen.getByTestId("sheet-zone")).toHaveTextContent("надземная часть");
  });

  describe("область подбора по зоне", () => {
    const three = () => [
      ourPriceAnalogFixture({ analog_id: 1, zone: "aboveground" }),
      ourPriceAnalogFixture({ analog_id: 2, contract_id: 102, zone: "aboveground" }),
      ourPriceAnalogFixture({ analog_id: 3, contract_id: 103, zone: "whole" }),
    ];
    const scoped = (zone_scope: "own" | "other" | "any", analogs = three()) =>
      workLineViewFixture({
        line: {
          zone: "underground",
          analogs_count: analogs.length,
          work_rung: { no: 1, released: [], nearest: [], other_class: false, zone_scope },
        },
        analogs,
      });

    it("own: ни второй метки, ни пояснения, ни меток зоны у аналогов", async () => {
      serve(() => scoped("own"));
      renderSheet();
      const comparison = await screen.findByTestId("sheet-comparison");
      expect(comparison).not.toHaveTextContent("другая зона");
      expect(comparison).not.toHaveTextContent("зона не определена");
      expect(screen.queryByTestId("zone-scope-why")).not.toBeInTheDocument();
      expect(screen.queryByText(/^зона:/)).not.toBeInTheDocument();
    });

    it("other: метка «другая зона», пояснение со списком зон и метки зон у аналогов", async () => {
      serve(() => scoped("other"));
      renderSheet();
      const comparison = await screen.findByTestId("sheet-comparison");
      expect(comparison).toHaveTextContent("другая зона");
      expect(screen.getByTestId("zone-scope-why")).toHaveTextContent(
        "В зоне «Подземная часть» аналогов нет — взяты из зон «Надземная часть» (2) и «Весь объект» (1)."
      );
      expect(within(screen.getByTestId("analog-1")).getByText("зона: Надземная")).toBeInTheDocument();
      expect(within(screen.getByTestId("analog-3")).getByText("зона: Весь объект")).toBeInTheDocument();
    });

    it("any: метка «зона не определена», пояснение спеки и «зона: не определена» у аналога без зоны", async () => {
      serve(() =>
        scoped("any", [
          ourPriceAnalogFixture({ analog_id: 1, zone: null }),
          ourPriceAnalogFixture({ analog_id: 2, contract_id: 102, zone: "territory" }),
        ])
      );
      renderSheet();
      const comparison = await screen.findByTestId("sheet-comparison");
      expect(comparison).toHaveTextContent("зона не определена");
      expect(screen.getByTestId("zone-scope-why")).toHaveTextContent(
        "Зона раздела не определена — аналоги из всех зон. Когда зону выберут, сравнение пересчитается."
      );
      expect(within(screen.getByTestId("analog-1")).getByText("зона: не определена")).toBeInTheDocument();
      expect(within(screen.getByTestId("analog-2")).getByText("зона: Территория")).toBeInTheDocument();
    });
  });

  describe("семья с флажком «зона обязательна»", () => {
    const base = { family: "Двери", work_rung: null, lowest: null, to_lowest: null, analogs_count: 0 };

    it("no_zone_match: строка над справкой", async () => {
      serve(() =>
        workLineViewFixture({ line: { ...base, state: "no_history", no_history_reason: "no_zone_match" }, analogs: [] })
      );
      renderSheet();
      expect(await screen.findByTestId("zone-required-note")).toHaveTextContent(
        "У семьи «Двери» зона обязательна: аналоги из других зон не берутся в сравнение. Они ниже — для справки."
      );
    });

    it("no_zone: префикс к тексту «Сравнения»", async () => {
      serve(() => ({
        ...workLineViewFixture({ line: { ...base, state: "no_zone", zone: null, section_chain_id: 91 }, analogs: [] }),
        zone_chain: zoneChainFixture({ model_state: "none" }),
      }));
      renderSheet({}, MEMBER);
      expect(await screen.findByTestId("no-zone-compare")).toHaveTextContent(
        "У семьи «Двери» зона обязательна. Не с чем сравнить: зона раздела не определена"
      );
      expect(screen.queryByTestId("zone-required-note")).not.toBeInTheDocument();
    });

    it("обычные строки (comparable и no_family) этих текстов не имеют", async () => {
      serve(() => workLineViewFixture());
      const first = renderSheet();
      await screen.findByTestId("sheet-comparison");
      expect(screen.queryByTestId("zone-required-note")).not.toBeInTheDocument();
      expect(screen.queryByText(/зона обязательна/)).not.toBeInTheDocument();
      first.unmount();
      serve(() => workLineViewFixture({ line: { ...base, state: "no_history", no_history_reason: "no_family" }, analogs: [] }));
      renderSheet();
      await screen.findByTestId("sheet-state");
      expect(screen.queryByTestId("zone-required-note")).not.toBeInTheDocument();
    });
  });

  it("ступень 2 с другим классом: «без …» и «другой класс»", async () => {
    serve(() =>
      workLineViewFixture({ line: { work_rung: { no: 4, released: ["Марка W", "Толщина"], nearest: [], other_class: true, zone_scope: "own" } } })
    );
    renderSheet();
    expect(await screen.findByTestId("sheet-comparison")).toHaveTextContent("без учёта: марка W, толщина · другой класс");
  });

  describe("ближайшее значение шкалы (А14)", () => {
    const near = {
      name: "Класс бетона по прочности",
      kp_value: "B35",
      values: ["B35", "B40"],
      kp_contracts: 1,
      direction: "up" as const,
      without_value: false,
      after: [],
    };

    it("с nearest: подпись ступени с «ближайшее: …» и абзац nearest-why рядом с абзацем зоны", async () => {
      serve(() =>
        workLineViewFixture({
          line: { work_rung: { no: 4, released: [], nearest: [near], other_class: false, zone_scope: "any" } },
        })
      );
      renderSheet();
      const comparison = await screen.findByTestId("sheet-comparison");
      expect(comparison).toHaveTextContent("ближайшее: класс бетона по прочности B35–B40 ↑");
      expect(screen.getByTestId("nearest-why")).toHaveTextContent(
        "Класс бетона по прочности B35 на этой ступени — только в 1 договоре, добавлено B40, выше, чем в КП. Цены аналогов не пересчитаны."
      );
      expect(screen.getByTestId("zone-scope-why")).toBeInTheDocument();
    });

    it("без nearest абзаца нет", async () => {
      serve(() => workLineViewFixture());
      renderSheet();
      await screen.findByTestId("sheet-comparison");
      expect(screen.queryByTestId("nearest-why")).not.toBeInTheDocument();
    });

    it("колонка «При подборе»: «ближайшее: B40» у параметра с nearest", async () => {
      serve(() =>
        workLineViewFixture({
          line: {
            work_rung: { no: 4, released: [], nearest: [near], other_class: false, zone_scope: "own" },
            params: [
              ourPriceParamFixture({
                name: "Класс бетона по прочности",
                value: "B35",
                match: "nearest",
                nearest: { values: ["B40"], without_value: false },
              }),
            ],
          },
        })
      );
      renderSheet();
      const section = await screen.findByTestId("sheet-work-params");
      expect(within(section).getByTestId("work-param-row")).toHaveTextContent("ближайшее: B40");
    });
  });

  it("две карточки: цена, объект и договор, дата цены, разница КП к ней со знаком", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    const low = await screen.findByTestId("figure-lowest");
    expect(low).toHaveTextContent("самая низкая");
    expect(low).toHaveTextContent("1 000");
    expect(low).toHaveTextContent("Объект Ж");
    expect(low).toHaveTextContent("ГП-08");
    expect(low).toHaveTextContent("03.2025");
    expect(low).toHaveTextContent("+20,0 тыс");
    const fresh = screen.getByTestId("figure-freshest");
    expect(fresh).toHaveTextContent("самая свежая");
    expect(fresh).toHaveTextContent("1 100");
    expect(fresh).toHaveTextContent("Объект З");
    expect(fresh).toHaveTextContent("08.2026");
    expect(fresh).toHaveTextContent("+10,0 тыс");
  });

  it("у работы нет лестницы ступеней, договоров ступени и ручной ступени", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.queryByTestId("rung-v-cls")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sheet-contracts")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Сохранить эту ступень" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Вернуть авто" })).not.toBeInTheDocument();
  });

  it("у системы лестница на месте, а справки аналогов нет", async () => {
    serve(() => ({ ...workLineViewFixture(), line: ourPriceLineFixture({ kind: "system" }), analogs: [] }));
    renderSheet();
    expect(await screen.findByTestId("rung-v-cls")).toBeInTheDocument();
    expect(screen.queryByTestId("figure-lowest")).not.toBeInTheDocument();
    expect(screen.queryByTestId("analogs-table")).not.toBeInTheDocument();
  });

  it("самой свежей нет: у карточки подпись, а не ноль и не пустота", async () => {
    serve(() => workLineViewFixture({ line: { freshest: null, to_freshest: null } }));
    renderSheet();
    const fresh = await screen.findByTestId("figure-freshest");
    expect(fresh).toHaveTextContent("нет аналога с датой цены");
    expect(fresh).not.toHaveTextContent("0,00");
  });

  it("все аналоги — выбросы: цифр нет, плашка «Разные единицы учёта?», справка помечена", async () => {
    serve(() =>
      workLineViewFixture({
        line: {
          state: "unit_mismatch",
          position: null,
          lowest: null,
          freshest: null,
          to_lowest: null,
          to_freshest: null,
          over_lowest: null,
          over_freshest: null,
          target_kind: null,
          unit_mismatch: {
            kp_ratio: null,
            all_outliers: true,
            analogs: [
              { analog_id: 8001, ratio: "10" },
              { analog_id: 8002, ratio: "0.1" },
            ],
            contracts: [],
          },
        },
        analogs: [
          ourPriceAnalogFixture({ analog_id: 8001, outlier_ratio: "10", selectable: false }),
          ourPriceAnalogFixture({ analog_id: 8002, outlier_ratio: "0.1", selectable: false }),
        ],
      })
    );
    renderSheet();
    const warn = await screen.findByTestId("unit-warn");
    expect(warn).toHaveTextContent(UNIT_WARN_ALL_OUTLIERS);
    expect(screen.queryByTestId("figure-lowest")).not.toBeInTheDocument();
    expect(screen.getByTestId("analog-8001")).toHaveTextContent("×10 к остальным — проверьте единицу учёта");
    expect(screen.getByTestId("analog-8002")).toHaveTextContent("в 10 раз меньше остальных — проверьте единицу учёта");
  });

  it("справка: колонки и строки аналогов; свежая и низкая помечены", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("analogs-table");
    expect(within(screen.getByTestId("analog-8001")).getByText("самая низкая")).toBeInTheDocument();
    expect(within(screen.getByTestId("analog-8002")).getByText("самая свежая")).toBeInTheDocument();
    expect(screen.getByTestId("analog-head-8001")).not.toHaveTextContent("договор с этим подрядчиком");
  });
});

describe("причины «не с чем сравнить» у работы", () => {
  const empty: Partial<OurPriceLine> = {
    state: "no_history",
    position: null,
    work_rung: null,
    lowest: null,
    freshest: null,
    to_lowest: null,
    to_freshest: null,
    over_lowest: null,
    over_freshest: null,
    range: null,
    target_kind: null,
    analogs_count: 0,
  };

  it.each([
    ["no_family", "в договорах нет работ этой семьи"],
    ["path_conflict", "нет аналога: параметры расходятся по разделам сметы"],
    ["no_params", "нет аналога с этими параметрами"],
    ["no_zone_match", "нет аналога в зоне «надземная часть»"],
  ] as const)("no_history · %s: причина текстом", async (reason, text) => {
    serve(() => workLineViewFixture({ line: { ...empty, no_history_reason: reason }, analogs: [] }));
    renderSheet();
    expect(await screen.findByTestId("sheet-state")).toHaveTextContent(text);
  });

  it("no_zone у admin: «ждёт решения администратора» — ссылка в очередь «Зоны» с цепочкой", async () => {
    serve(() =>
      workLineViewFixture({
        line: { ...empty, state: "no_zone", zone: null, waiting_admin: true, section_chain_id: 91 },
        analogs: [],
      })
    );
    renderSheet({ canResolve: true }, ADMIN);
    const link = await within(await screen.findByTestId("sheet-state")).findByRole("link", {
      name: "ждёт решения администратора",
    });
    expect(link).toHaveAttribute("href", zoneQueueHref(91));
    expect(link).toHaveAttribute("href", "/families?tab=suggestions&queue=zones&chain=91");
  });

  it("no_zone не у admin: тот же текст без ссылки", async () => {
    serve(() =>
      workLineViewFixture({
        line: { ...empty, state: "no_zone", zone: null, waiting_admin: true, section_chain_id: 91 },
        analogs: [],
      })
    );
    renderSheet({}, MEMBER);
    const state = await screen.findByTestId("sheet-state");
    expect(state).toHaveTextContent("ждёт решения администратора");
    expect(within(state).queryByRole("link")).not.toBeInTheDocument();
  });

  it("no_zone без ожидания администратора: подпись состояния без ссылки", async () => {
    serve(() =>
      workLineViewFixture({
        line: { ...empty, state: "no_zone", zone: null, waiting_admin: false, section_chain_id: 91 },
        analogs: [],
      })
    );
    renderSheet({}, ADMIN);
    const state = await screen.findByTestId("sheet-state");
    expect(state).toHaveTextContent("зона раздела не определена");
    expect(within(state).queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("панель работы: ширина и порядок секций", () => {
  it("ширина панели 680 px вместо базовой lg", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    const sheet = screen.getByTestId("line-sheet");
    expect(sheet.className).toContain("max-w-[680px]");
    expect(sheet.className).not.toContain("max-w-lg");
  });

  const titles = () =>
    within(screen.getByTestId("line-sheet"))
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);

  it("работа: сравнение, цель, в файл, параметры, искать шире с поиском по договорам", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(titles()).toEqual([
      SHEET_SECTION.comparison,
      SHEET_SECTION.target,
      SHEET_SECTION.export,
      PARAMS_COPY.sectionTitle,
      SHEET_SECTION.wider,
      SHEET_SECTION.where,
    ]);
  });

  it("сборная строка: сравнение с разбором по частям, в файл, параметры, искать шире", async () => {
    serve(() => compositeLineViewFixture());
    renderSheet();
    await screen.findByTestId("composite-no-target");
    const order = titles();
    expect(order.indexOf(SHEET_SECTION.comparison)).toBeLessThan(order.indexOf(SHEET_SECTION.export));
    expect(order.indexOf(SHEET_SECTION.export)).toBeLessThan(order.indexOf(PARAMS_COPY.sectionTitle));
    expect(order.indexOf(PARAMS_COPY.sectionTitle)).toBeLessThan(order.indexOf(SHEET_SECTION.wider));
    expect(screen.getByTestId("sheet-parts")).toBeInTheDocument();
  });
});

describe("панель работы: «где строка»", () => {
  it("строка КП: цепочка статей и полный путь по смете КП с номерами", async () => {
    serve(() =>
      workLineViewFixture({
        line: { chapter_path: chapterPathFixture("Корпус 2", "Плиты", "Перекрытия") },
      })
    );
    renderSheet();
    const where = await screen.findByTestId("sheet-where");
    expect(within(where).getByTestId("where-article")).toHaveTextContent("4 Несущие конструкции");
    expect(within(where).getByTestId("where-article")).toHaveTextContent("4.2.4 Вертикальные конструкции");
    expect(within(where).getByTestId("where-path")).toHaveTextContent("п. 4 — Корпус 2");
    expect(within(where).getByTestId("where-path")).toHaveTextContent("п. 4.1.2 — Перекрытия");
    expect(where).toHaveTextContent("в смете КП");
  });

  it("карточка аналога из другой статьи показывает свою статью и свой путь, а не статью строки КП", async () => {
    const other = articleRefFixture({
      id: 32,
      code: "4.2.2",
      title: "Первый этаж",
      chain: [
        { id: 11, code: "4", title: "Несущие конструкции" },
        { id: 32, code: "4.2.2", title: "Первый этаж" },
      ],
    });
    serve(() =>
      workLineViewFixture({
        analogs: [
          ourPriceAnalogFixture({ analog_id: 8001, is_lowest: true }),
          ourPriceAnalogFixture({
            analog_id: 8002,
            article: other,
            chapter_path: chapterPathFixture("Смета договора", "Корпус 3"),
          }),
        ],
      })
    );
    renderSheet();
    await screen.findByTestId("analog-8002");
    const mine = within(screen.getByTestId("analog-8002")).getByTestId("line-where");
    expect(mine).toHaveTextContent("4.2.2 Первый этаж");
    expect(mine).not.toHaveTextContent("4.2.4");
    expect(mine).toHaveTextContent("в смете договора");
    expect(mine).toHaveTextContent("п. 4.1 — Корпус 3");
    const same = within(screen.getByTestId("analog-8001")).getByTestId("line-where");
    expect(same).toHaveTextContent("4.2.4 Вертикальные конструкции");
    expect(within(screen.getByTestId("sheet-where")).getByTestId("where-article")).not.toHaveTextContent("4.2.2");
  });

  it("пути нет и статьи нет: цепочки статей и пути не рисуются (в секции только блок зоны), панель открывается", async () => {
    serve(() =>
      workLineViewFixture({
        line: { article: null, chapter_path: [] },
        analogs: [ourPriceAnalogFixture({ analog_id: 8001, article: null, chapter_path: [] })],
      })
    );
    renderSheet();
    expect(await screen.findByTestId("sheet-comparison")).toBeInTheDocument();
    const where = screen.getByTestId("sheet-where");
    expect(within(where).queryByTestId("line-where")).not.toBeInTheDocument();
    expect(within(where).getByTestId("line-zone-block")).toBeInTheDocument();
    // У аналога без статьи и пути блок «где строка» остаётся ради входа «Открыть в смете»: без списков.
    const analog = within(screen.getByTestId("analog-8001"));
    expect(analog.queryByTestId("where-article")).not.toBeInTheDocument();
    expect(analog.queryByTestId("where-path")).not.toBeInTheDocument();
    expect(analog.getByRole("link", { name: /Открыть в смете/, hidden: true })).toBeInTheDocument();
  });
});

describe("панель работы: не больше восьми аналогов", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      ourPriceAnalogFixture({
        analog_id: 9000 + i,
        contract_id: 200 + i,
        object_title: `Объект ${i}`,
        price: pair(String(1000 + i * 10), String(1220 + i * 10)),
      })
    );
  const shownIds = () =>
    screen.getAllByTestId(/^analog-\d+$/).map((r) => Number(r.getAttribute("data-testid")!.slice(7)));

  it("двенадцать аналогов: восемь станций и «Ещё 4 аналога»", async () => {
    serve(() => workLineViewFixture({ analogs: many(12) }));
    renderSheet();
    await screen.findByTestId("analogs-table");
    expect(shownIds()).toHaveLength(8);
    expect(screen.getByTestId("analogs-more")).toHaveTextContent("Ещё 4 аналога");
  });

  it("по цене от низкой; аналоги с метками цели видны и из хвоста", async () => {
    const list = many(12);
    list[10] = { ...list[10], is_lowest: true, price: pair("5000", "6100") };
    list[11] = { ...list[11], is_freshest: true, price: pair("6000", "7320") };
    serve(() =>
      workLineViewFixture({
        line: {
          lowest: { value: pair("5000", "6100"), analog_id: 9010, contract_id: 210, from_all_classes: false },
          freshest: { value: pair("6000", "7320"), analog_id: 9011, contract_id: 211, period: "2026-08" },
          contractor: contractorFigureFixture({ analog_id: 9009, contract_id: 209 }),
        },
        analogs: list,
      })
    );
    renderSheet();
    await screen.findByTestId("analogs-table");
    expect(shownIds()).toEqual([9000, 9001, 9002, 9003, 9004, 9009, 9010, 9011]);
  });

  it("закреплённый аналог из хвоста после выбора виден среди восьми, а кнопки у него нет", async () => {
    serve(() =>
      workLineViewFixture({
        line: { target_kind: "analog", choice: choice({ kind: "analog", analog_id: 9010 }) },
        analogs: many(12),
      })
    );
    renderSheet();
    await screen.findByTestId("analogs-table");
    openStations();
    expect(shownIds()).toContain(9010);
    expect(shownIds()).toHaveLength(8);
    expect(within(screen.getByTestId("analog-9010")).queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
    expect(within(screen.getByTestId("analog-9010")).getByText("цель")).toBeInTheDocument();
  });

  it("«ещё N» раскрывает остальные, «свернуть» возвращает восемь", async () => {
    serve(() => workLineViewFixture({ analogs: many(10) }));
    renderSheet();
    await userEvent.click(await screen.findByRole("button", { name: "Ещё 2 аналога" }));
    expect(shownIds()).toHaveLength(10);
    await userEvent.click(screen.getByRole("button", { name: "свернуть" }));
    expect(shownIds()).toHaveLength(8);
  });
});

/** Подробности аналога и «сделать целью» — под щелчком по его строке. */
const openStations = () =>
  document.querySelectorAll('[data-testid^="analog-head-"]').forEach((head) => fireEvent.click(head));

describe("карточки цели в панели", () => {
  it("по умолчанию — самая низкая (авто); у admin кнопки на карточках", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    const low = await screen.findByTestId("figure-lowest");
    expect(low).toHaveAttribute("data-selected", "true");
    expect(within(low).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByTestId("figure-freshest")).getByRole("button")).toBeEnabled();
  });

  it("не admin: карточки с цифрами, ни кнопок на них, ни «сделать целью» у аналогов", async () => {
    serve(() => workLineViewFixture());
    renderSheet({}, MEMBER);
    expect(await screen.findByTestId("figure-lowest")).toHaveAttribute("data-selected", "true");
    expect(within(screen.getByTestId("figure-lowest")).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
  });

  it("«сделать целью» стоит только у аналога с selectable и только у admin", async () => {
    serve(() =>
      workLineViewFixture({
        analogs: [
          ourPriceAnalogFixture({ analog_id: 8001, selectable: true }),
          ourPriceAnalogFixture({ analog_id: 8002, selectable: false, outlier_ratio: "9" }),
        ],
      })
    );
    renderSheet();
    await screen.findByTestId("analogs-table");
    openStations();
    expect(within(screen.getByTestId("analog-8001")).getByRole("button", { name: "сделать целью" })).toBeInTheDocument();
    expect(within(screen.getByTestId("analog-8002")).queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
  });

  it("«сделать целью» есть и у аналога, на котором уже стоит метка стратегии", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("analogs-table");
    openStations();
    expect(within(screen.getByTestId("analog-8001")).getByText("самая низкая")).toBeInTheDocument();
    expect(within(screen.getByTestId("analog-8001")).getByRole("button", { name: "сделать целью" })).toBeInTheDocument();
  });

  it("unit_mismatch с selectable=true: выбор цели только у сравнимой строки — кнопок нет", async () => {
    serve(() =>
      workLineViewFixture({
        line: {
          state: "unit_mismatch",
          position: null,
          unit_mismatch: { kp_ratio: "9", all_outliers: false, analogs: [], contracts: [] },
          target_kind: null,
        },
      })
    );
    renderSheet();
    await screen.findByTestId("analogs-table");
    openStations();
    expect(screen.queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
    expect(within(screen.getByTestId("figure-freshest")).queryByRole("button")).not.toBeInTheDocument();
  });

  it("цель — аналог: карточка «выбранный аналог», у аналога метка «цель» вместо кнопки", async () => {
    serve(() =>
      workLineViewFixture({ line: { target_kind: "analog", choice: choice({ kind: "analog", analog_id: 8002 }) } })
    );
    renderSheet();
    expect(await screen.findByTestId("figure-pinned")).toHaveTextContent("выбранный аналог");
    const mine = screen.getByTestId("analog-8002");
    expect(within(mine).queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
    expect(within(mine).getByText("цель")).toBeInTheDocument();
  });

  it("цель — стратегия: у аналога, на которого она сейчас указывает, метка «цель», а кнопка остаётся", async () => {
    serve(() => workLineViewFixture({ line: { target_kind: "freshest", choice: choice() } }));
    renderSheet();
    await screen.findByTestId("analogs-table");
    openStations();
    const fresh = screen.getByTestId("analog-8002");
    expect(within(fresh).getByText("цель")).toBeInTheDocument();
    expect(within(fresh).getByRole("button", { name: "сделать целью" })).toBeInTheDocument();
  });

  it("выбор не действует: плашка с причиной, самая низкая нажата", async () => {
    serve(() =>
      workLineViewFixture({
        line: {
          target_kind: "lowest",
          choice: choice({ kind: "analog", analog_id: 8003, active: false, reset_reason: "analog_unavailable" }),
        },
      })
    );
    renderSheet();
    expect(await screen.findByTestId("target-inactive")).toHaveTextContent(
      "Выбор не действует: аналога больше нет на ступени"
    );
    expect(screen.getByTestId("figure-lowest")).toHaveAttribute("data-selected", "true");
  });

  it("у строки без сравнения карточек и кнопок нет", async () => {
    serve(() =>
      workLineViewFixture({
        line: { state: "no_history", no_history_reason: "no_family", target_kind: null, freshest: null, lowest: null },
        analogs: [],
      })
    );
    renderSheet();
    await screen.findByTestId("sheet-state");
    expect(screen.queryByTestId("figure-lowest")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
  });
});

describe("«В файл подрядчику»: сохранение цели", () => {
  it("без ряда ИПЦ параметр в адрес не попадает", async () => {
    serve(() => workLineViewFixture());
    renderSheet({ position: panelPosition() });
    await userEvent.click(within(await screen.findByTestId("figure-freshest")).getByRole("button"));
    await waitFor(() => expect(targets()).toHaveLength(1));
    expect(new URL(targets()[0].url).searchParams.has("inflation_series_id")).toBe(false);
  });

  it("«сделать целью» у аналога: PUT с kind analog и его analog_id, рядом ИПЦ экрана", async () => {
    serve(() => workLineViewFixture());
    renderSheet({ position: panelPosition({ seriesId: 3, adjust: true }) });
    await screen.findByTestId("analogs-table");
    openStations();
    await userEvent.click(within(screen.getByTestId("analog-8002")).getByRole("button", { name: "сделать целью" }));
    await waitFor(() => expect(targets()).toHaveLength(1));
    expect(targets()[0].body).toEqual({ kind: "analog", analog_id: 8002 });
    expect(new URL(targets()[0].url).searchParams.get("inflation_series_id")).toBe("3");
  });

  it("после сохранения панель перезапрошена и показывает новую цель", async () => {
    let saved = false;
    const asked = serve(() =>
      saved ? workLineViewFixture({ line: { target_kind: "freshest", choice: choice() } }) : workLineViewFixture()
    );
    server.use(
      http.put(`${LINE_PATH}/target`, () => {
        saved = true;
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderSheet();
    await userEvent.click(within(await screen.findByTestId("figure-freshest")).getByRole("button"));
    await waitFor(() => expect(screen.getByTestId("figure-freshest")).toHaveAttribute("data-selected", "true"));
    expect(asked.length).toBeGreaterThanOrEqual(2);
  });

  it("пока цель сохраняется — серый слой с подписью сохранения над старыми цифрами", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    serve(() => workLineViewFixture());
    server.use(
      http.put(`${LINE_PATH}/target`, async () => {
        await hold;
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderSheet();
    await userEvent.click(within(await screen.findByTestId("figure-freshest")).getByRole("button"));
    const overlay = await screen.findByTestId("recalc-overlay");
    expect(overlay).toHaveTextContent(SAVING_LABEL);
    expect(screen.getByTestId("figure-lowest")).toHaveTextContent("1 000");
    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("422 analog_unavailable: тост «аналог больше не в остатке» и перезапрос панели", async () => {
    handlerState.kpFileDecisionOutcome = "analog_unavailable";
    const asked = serve(() => workLineViewFixture());
    renderSheet({ position: panelPosition({ seriesId: 3, adjust: true }) });
    await screen.findByTestId("analogs-table");
    openStations();
    const before = asked.length;
    await userEvent.click(within(screen.getByTestId("analog-8002")).getByRole("button", { name: "сделать целью" }));
    expect(await screen.findByText(ANALOG_UNAVAILABLE_TOAST)).toBeInTheDocument();
    await waitFor(() => expect(asked.length).toBeGreaterThan(before));
  });
});

describe("сборная строка", () => {
  it("состояние: нет аналога, в строке несколько значений параметра с его именем", async () => {
    serve(() => compositeLineViewFixture());
    renderSheet();
    expect(await screen.findByTestId("sheet-state")).toHaveTextContent(
      "нет аналога: в строке несколько значений параметра «Тип конструкции»"
    );
  });

  it("пояснение «цели нет» с именем параметра; карточек цели нет", async () => {
    serve(() => compositeLineViewFixture());
    renderSheet();
    const why = await screen.findByTestId("composite-no-target");
    expect(why).toHaveTextContent("Цели нет");
    expect(why).toHaveTextContent("Тип конструкции");
    expect(screen.queryByTestId("figure-lowest")).not.toBeInTheDocument();
  });

  it("«по частям»: части со своими цифрами, без кнопок цели", async () => {
    serve(() => compositeLineViewFixture());
    renderSheet();
    const parts = await screen.findByTestId("parts-reference");
    expect(within(parts).getByTestId("part-501")).toHaveTextContent("36 200,12");
    expect(within(parts).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
  });

  it("«в файл подрядчику»: число «—», «в файл ничего не идёт», шаблона комментария нет", async () => {
    serve(() => compositeLineViewFixture());
    renderSheet();
    const block = await screen.findByTestId("export-block");
    expect(within(block).getByTestId("export-ours")).toHaveTextContent("—");
    expect(within(block).getByTestId("export-source")).toHaveTextContent("в файл ничего не идёт");
    expect(within(block).getByLabelText("Комментарий для подрядчика")).toHaveValue("");
  });

  it("«Договорились»: число уходит в файл, источник — «договорились · вписано вручную»", async () => {
    serve(() =>
      compositeLineViewFixture({
        line: { agreed: agreedFixture({ net: "43000.00", shown: "52460.00" }), target_kind: "agreed" },
      })
    );
    renderSheet();
    const block = await screen.findByTestId("export-block");
    expect(within(block).getByTestId("export-ours")).toHaveTextContent("43 000,00");
    expect(within(block).getByTestId("export-source")).toHaveTextContent("договорились · вписано вручную");
    expect(within(block).getByTestId("export-source")).not.toHaveTextContent("перекрывает цель");
  });

  it("сборная строка в виде «с НДС»: справка по частям берёт shown", async () => {
    serve(() => compositeLineViewFixture());
    renderSheet({ position: panelPosition({ vatMode: "own" }), vatRate: "22.00" });
    expect(await screen.findByTestId("part-501")).toHaveTextContent("44 164,15");
  });
});

describe("деньги панели работы — строками, без арифметики", () => {
  it("копеечный хвост цены печатается по правилам форматтера, а не по Number", async () => {
    serve(() =>
      workLineViewFixture({
        line: {
          lowest: {
            value: pair("1234.56789012345678901234", "1506.17"),
            analog_id: 8001,
            contract_id: 101,
            from_all_classes: false,
          },
          to_lowest: pair("0.004", "0.005"),
        },
      })
    );
    renderSheet();
    const low = await screen.findByTestId("figure-lowest");
    expect(low).toHaveTextContent("1 235");
  });
});

describe("панель строки: параметры варианта", () => {
  const withParams = (line: Partial<OurPriceLine>): OurPriceLineView => {
    const base = ourPriceLineViewFixture();
    return { ...base, line: { ...base.line, ...line } };
  };

  it("подзаголовок — семья, без склейки со значениями и подписью варианта", async () => {
    serve(() => withParams({ family: "Семья Т", variant_label: "Семья Т · вариант 1" }));
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.getByText("Семья Т")).toBeInTheDocument();
    expect(screen.queryByText(/вариант 1/)).not.toBeInTheDocument();
  });

  it("без семьи — строки семьи в справке нет", async () => {
    serve(() => withParams({ family: null, variant_label: null, params: [] }));
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.queryByTestId("sheet-where-family")).not.toBeInTheDocument();
  });

  it("в «Ценах» нет строки «Второстепенные»", async () => {
    serve(() => withParams({ params: [ourPriceParamFixture({ name: "Цвет", role: "secondary", value: "серый" })] }));
    renderSheet();
    expect(await screen.findByTestId("sheet-prices")).not.toHaveTextContent("Второстепенные");
  });

  it("раздел параметров стоит после блока выгрузки и до справки, при непустом params", async () => {
    serve(() => withParams({ params: [ourPriceParamFixture({ name: "Параметр Т", value: "значение Т" })] }));
    renderSheet();
    const work = await screen.findByTestId("sheet-work-params");
    const after = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(screen.getByTestId("sheet-export").compareDocumentPosition(work) & after).toBeTruthy();
    expect(work.compareDocumentPosition(screen.getByTestId("sheet-where")) & after).toBeTruthy();
    expect(work).toHaveTextContent("Параметр Т");
    expect(work).toHaveTextContent("значение Т");
  });

  it("params пуст — раздела «Работа» нет", async () => {
    serve(() => withParams({ params: [] }));
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.queryByTestId("sheet-work-params")).not.toBeInTheDocument();
  });

  it("основание catalog доходит до заголовка колонки «При подборе»", async () => {
    serve(() => withParams({ params_basis: "catalog", params: [ourPriceParamFixture({ match: "ignored" })] }));
    renderSheet();
    const work = await screen.findByTestId("sheet-work-params");
    expect(work).toHaveTextContent("(аналогов нет — настройка каталога)");
    expect(work).toHaveTextContent("можно не учитывать");
  });

  it("колонки аналогов: имя из analog_columns, значение и подсветка у аналога", async () => {
    serve(() => {
      const view = workLineViewFixture({
        line: { work_rung: { no: 2, released: ["Марка W"], nearest: [], other_class: false, zone_scope: "own" } },
        analogs: [
          ourPriceAnalogFixture({
            analog_id: 8001,
            released_values: [{ value: "W8", conflict: false, differs: true, side: null }],
          }),
        ],
      });
      return { ...view, analog_columns: [{ name: "Марка W" }] };
    });
    renderSheet();
    const card = await screen.findByTestId("analog-released-8001");
    expect(card).toHaveTextContent("Марка W");
    const value = within(card).getByTestId("analog-released-value");
    expect(value).toHaveTextContent("W8");
    expect(value).toHaveAttribute("data-differs", "true");
  });

  it("analog_columns пуст — у аналогов колонок нет", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("analog-8001");
    expect(screen.queryByTestId("analog-released-8001")).not.toBeInTheDocument();
  });
});

describe("панель строки, похожей на комплект", () => {
  // toHaveTextContent сворачивает пробельные символы в тексте элемента, но не в ожидаемой строке: здесь — обычные пробелы.
  const NB = " ";
  const boss = { id: 7, email: "boss@example.test" };

  const lumpView = (lump: Partial<LumpView> = {}, line: Partial<OurPriceLine> = {}): OurPriceLineView => ({
    ...workLineViewFixture(),
    line: lumpLineFixture(
      { position_item_id: OUR_PRICE_LINE_ID, kind: "work", article: articleRefFixture(), ...line },
      lump
    ),
    analogs: [],
    contracts: [],
  });

  it("блок «Сравнение»: метка, «не сравнивается» и пояснение с цифрами правила дословно", async () => {
    serve(() => lumpView());
    renderSheet();
    const comparison = await screen.findByTestId("sheet-comparison");
    expect(within(comparison).getByText("Похоже на комплект")).toBeInTheDocument();
    expect(comparison).toHaveTextContent("не сравнивается");
    expect(screen.getByTestId("lump-why")).toHaveTextContent(
      `В смете: 1 м2 × 69${NB}259${NB}002,83${NB}₽ без НДС. Обычная ставка семьи «Монтаж воздуховодов вентиляции» — 4${NB}077,00${NB}₽ за м2 ` +
        `(медиана 5 строк с настоящим объёмом). Цена строки выше в 16${NB}989 раз: похоже на цену комплекта, а не квадратного метра. ` +
        "Со ставками договоров её не сравнить."
    );
  });

  it("метка состояния не дублируется строкой под заголовком, сравнения целей и аналогов нет", async () => {
    serve(() => lumpView());
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.queryByTestId("sheet-state")).not.toBeInTheDocument();
    expect(screen.getAllByText("Похоже на комплект")).toHaveLength(1);
    expect(screen.queryByTestId("analog-8001")).not.toBeInTheDocument();
  });

  it("ставки нет — пояснение без ставки", async () => {
    serve(() => lumpView({ typical: null, typical_lines: 0, ratio: null, unit: "шт", family: "Выключатель" }));
    renderSheet();
    expect(await screen.findByTestId("lump-why")).toHaveTextContent(
      `В смете: 1 шт × 69${NB}259${NB}002,83${NB}₽. Обычной ставки у семьи «Выключатель» в этой единице нет ` +
        "(строк с настоящим объёмом меньше трёх), а одна шт за такую цену — похоже на комплект."
    );
  });

  it("поправка «это комплект» при rule = false — пояснение о поправке", async () => {
    serve(() =>
      lumpView({
        rule: false,
        override: { verdict: "lump", set_by: boss, set_at: "2026-11-22T09:30:00+00:00" },
      })
    );
    renderSheet();
    expect(await screen.findByTestId("lump-why")).toHaveTextContent(
      "Поправлено вручную: boss@example.test, 22.11.2026. Правило считает строку ставкой."
    );
  });

  it("в виде «с НДС» цены показанные и подписаны ставкой КП", async () => {
    serve(() => lumpView());
    renderSheet({ position: panelPosition({ vatMode: "own" }), vatRate: "22.00" });
    expect(await screen.findByTestId("lump-why")).toHaveTextContent(`× 84${NB}495${NB}983,45${NB}₽ с НДС 22 %.`);
  });

  it("admin видит под пояснением переключатель из трёх положений; member — нет", async () => {
    serve(() => lumpView());
    const { unmount } = renderSheet();
    const block = await screen.findByTestId("lump-block");
    expect(within(block).getByRole("button", { name: "Как решило правило (комплект)" })).toBeInTheDocument();
    expect(within(block).getByRole("button", { name: "Это комплект" })).toBeInTheDocument();
    expect(within(block).getByRole("button", { name: "Это ставка" })).toBeInTheDocument();
    unmount();
    renderSheet({}, MEMBER);
    await screen.findByTestId("lump-why");
    expect(screen.queryByTestId("lump-block")).not.toBeInTheDocument();
  });

  it("member при поправке видит подпись «поправлено вручную», но не кнопки", async () => {
    serve(() =>
      lumpView({ override: { verdict: "lump", set_by: boss, set_at: "2026-11-22T09:30:00+00:00" } })
    );
    renderSheet({}, MEMBER);
    expect(await screen.findByTestId("lump-override-note")).toHaveTextContent(
      "поправлено вручную: boss@example.test, 22.11.2026"
    );
    expect(screen.queryByRole("button", { name: "Это ставка" })).not.toBeInTheDocument();
  });

  it("выбор «Это ставка» уходит PUT-ом и панель перечитывается", async () => {
    const user = userEvent.setup();
    const asked = serve(() => lumpView());
    const puts: unknown[] = [];
    server.use(
      http.put("/api/v1/position-items/:id/lump-sum", async ({ request, params }) => {
        puts.push({ id: params.id, body: await request.json() });
        return HttpResponse.json({});
      })
    );
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "Это ставка" }));
    await waitFor(() => expect(puts).toEqual([{ id: String(OUR_PRICE_LINE_ID), body: { verdict: "rate" } }]));
    // Первый GET — открытие панели, второй — перечитывание после поправки.
    await waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(2));
  });

  it("сравнимая строка с lump: блок поправки — в справке «Комплект или ставка», после сравнения", async () => {
    serve(() => workLineViewFixture({ line: { lump: lumpFixture({ rule: false, is_lump: false }) } }));
    renderSheet();
    const block = await screen.findByTestId("lump-block");
    expect(screen.getByTestId("sheet-lump")).toContainElement(block);
    expect(
      screen.getByTestId("sheet-comparison").compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("строка с lump: null — блока поправки нет", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.queryByTestId("lump-block")).not.toBeInTheDocument();
  });
});

describe("панель строки-работы: исключённые из аналогов (спека «Не аналог» §8)", () => {
  const excluded = (id: number, over = {}) =>
    excludedAnalogFixture({ analog_id: id, title: `Исключённая ${id}`, ...over });
  const withExcluded = (items: ReturnType<typeof excluded>[], line = {}) => ({
    ...workLineViewFixture({ line }),
    excluded: items,
  });
  const noAnalogs = (items: ReturnType<typeof excluded>[]): OurPriceLineView => ({
    ...workLineViewFixture({
      line: { state: "no_history", no_history_reason: "excluded", work_rung: null, lowest: null, to_lowest: null, analogs_count: 0 },
      analogs: [],
    }),
    excluded: items,
  });

  it("«Исключены (N)» под аналогами, свёрнут; без исключённых блока нет", async () => {
    serve(() => withExcluded([excluded(1), excluded(2)]));
    renderSheet();
    const comparison = await screen.findByTestId("sheet-comparison");
    const toggle = within(comparison).getByRole("button", { name: "Исключены (2)" });
    expect(screen.queryByTestId("excluded-1")).not.toBeInTheDocument();
    const lastAnalog = within(comparison).getAllByTestId(/^analog-\d+$/).at(-1)!;
    expect(lastAnalog.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("список пуст — «Исключены» нет", async () => {
    serve(() => workLineViewFixture());
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.queryByRole("button", { name: /Исключены/ })).not.toBeInTheDocument();
  });

  it("строка «почему ушёл дальше» стоит над карточками «Сравнения», когда пара следа раньше пары work_rung", async () => {
    serve(() =>
      withExcluded([excluded(1, { step: { rung: 4, zone_scope: "own" } })], {
        work_rung: { no: 4, released: ["Марка"], nearest: [], other_class: false, zone_scope: "other" },
      })
    );
    renderSheet();
    const why = await screen.findByTestId("excluded-moved-on");
    expect(why).toHaveTextContent("Ступень 4, другие зоны: на ступени 4 своей зоны аналоги исключены вручную (1)");
    const cards = screen.getByTestId("figure-lowest");
    expect(why.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("строки «почему ушёл дальше» нет, когда след на самой паре work_rung", async () => {
    serve(() => withExcluded([excluded(1, { step: { rung: 1, zone_scope: "own" } })]));
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.queryByTestId("excluded-moved-on")).not.toBeInTheDocument();
  });

  it("причина excluded: пояснение спеки, раскрытый список, подпись состояния", async () => {
    serve(() => noAnalogs([excluded(1), excluded(2)]));
    renderSheet();
    expect(await screen.findByTestId("sheet-state")).toHaveTextContent("Аналоги исключены вручную");
    expect(screen.getByTestId("excluded-no-compare")).toHaveTextContent(
      "Найденные строки договоров отмечены «не аналог». Сравнить не с чем."
    );
    expect(screen.getByRole("button", { name: "Исключены (2)" })).toBeInTheDocument();
    expect(screen.getByTestId("excluded-1")).toBeInTheDocument();
    expect(screen.getByTestId("excluded-2")).toBeInTheDocument();
  });

  it("admin: у отметки «Снять»; member: отметки видны, «Снять» нет", async () => {
    const make = () => noAnalogs([excluded(1, { marks: [markViewFixture({ kind: "tender" })] })]);
    serve(make);
    const admin = renderSheet({}, ADMIN);
    expect(await screen.findByTitle("Снять в этом тендере")).toBeInTheDocument();
    admin.unmount();
    serve(make);
    renderSheet({}, MEMBER);
    await screen.findByTestId("excluded-1");
    expect(screen.getByTestId("excluded-mark-1")).toHaveTextContent("не аналог в этом тендере");
    expect(screen.queryByRole("button", { name: /Снять|Вернуть/ })).not.toBeInTheDocument();
  });

  it("«Снять в этом тендере» шлёт DELETE с ключами строки КП панели и перечитывает панель", async () => {
    const deletes: string[] = [];
    const asked = serve(() => noAnalogs([excluded(5, { marks: [markViewFixture({ kind: "tender" })] })]));
    server.use(
      http.delete(`${LINE_PATH}/not-analog/:analogId`, ({ request }) => {
        deletes.push(new URL(request.url).pathname);
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderSheet();
    await userEvent.click(await screen.findByTitle("Снять в этом тендере"));
    await waitFor(() =>
      expect(deletes).toEqual([
        `/api/v1/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price/offers/${OUR_PRICE_OFFER_ID}/lines/${OUR_PRICE_LINE_ID}/not-analog/5`,
      ])
    );
    await waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(2));
  });
});

describe("панель строки: другие виды договоров", () => {
  const general = { id: 3, title: "Генподряд" };
  const finishing = { id: 12, title: "Отделка" };
  const finishingLadder = (over: Partial<OtherTypeLadder> = {}): OtherTypeLadder => ({
    work_type: finishing,
    rung: { no: 1, released: [], nearest: [], other_class: false, zone_scope: "own" },
    contracts: 2,
    analogs: 3,
    range: { min: pair("1000", "1220"), max: pair("2000", "2440"), median: pair("1500", "1830") },
    refused: null,
    ...over,
  });

  /** Панель со своим ответом: виды истории и лестницы подключённых видов приходят, как у сервера, по параметру. */
  function serveTypes(opts: {
    tender: OurPriceLineView["tender_work_type"];
    available: AvailableWorkType[];
    other?: OtherTypeLadder[];
  }) {
    const asked: string[] = [];
    server.use(
      http.get(LINE_PATH, ({ request }) => {
        asked.push(request.url);
        const withExtra = new URL(request.url).searchParams.has("extra_work_types");
        return HttpResponse.json({
          ...workLineViewFixture(),
          tender_work_type: opts.tender,
          available_work_types: opts.available,
          other_types: withExtra ? (opts.other ?? []) : [],
        });
      })
    );
    return asked;
  }
  const extraOf = (url: string) => new URL(url).searchParams.get("extra_work_types");

  it("в истории нет других видов: переключатель выключен, подсказка называет вид тендера", async () => {
    serveTypes({ tender: general, available: [] });
    renderSheet();
    const section = await screen.findByTestId("sheet-other-types");
    expect(within(screen.getByTestId("sheet-wider")).getByRole("heading", { name: SHEET_SECTION.wider })).toBeInTheDocument();
    expect(within(section).getByTestId("other-types-toggle-off")).toBeDisabled();
    expect(within(section).getByTestId("other-types-hint")).toHaveTextContent("В истории только договоры вида «Генподряд»");
  });

  it("выбранные виды попадают в extra_work_types запроса панели; без выбора параметра нет", async () => {
    const asked = serveTypes({
      tender: general,
      available: [
        { work_type: finishing, contracts: 2 },
        { work_type: null, contracts: 1 },
      ],
      other: [finishingLadder()],
    });
    renderSheet();
    const user = userEvent.setup();
    await screen.findByTestId("sheet-other-types");
    expect(extraOf(asked[0])).toBeNull();

    await user.click(screen.getByTestId("other-type-toggle-12"));
    await waitFor(() => expect(extraOf(asked[asked.length - 1])).toBe("12"));
    await user.click(screen.getByTestId("other-type-toggle-none"));
    await waitFor(() => expect(extraOf(asked[asked.length - 1])).toBe("12,none"));
    await user.click(screen.getByTestId("other-type-toggle-12"));
    await waitFor(() => expect(extraOf(asked[asked.length - 1])).toBe("none"));
  });

  it("блок вида: название, ступень, число аналогов и договоров, вилка и медиана", async () => {
    serveTypes({
      tender: general,
      available: [{ work_type: finishing, contracts: 2 }],
      other: [finishingLadder()],
    });
    renderSheet();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("other-type-toggle-12"));
    const card = await screen.findByTestId("other-type-12");
    expect(card).toHaveTextContent("Отделка");
    expect(card).toHaveTextContent("тот же вариант");
    expect(card).toHaveTextContent("3 аналога в 2 договорах");
    expect(within(card).getByTestId("other-type-range-12")).toHaveTextContent("Вилка");
    expect(within(card).getByTestId("other-type-range-12")).toHaveTextContent("медиана");
    expect(within(card).getByTestId("other-type-range-12").textContent).toContain(formatUnitPrice("1500"));
  });

  it("отказ приведения вида — текстом отказа, без цен", async () => {
    serveTypes({
      tender: general,
      available: [{ work_type: finishing, contracts: 2 }],
      other: [
        finishingLadder({
          rung: null,
          contracts: 0,
          analogs: 0,
          range: null,
          refused: { code: "amendment_date_missing", message: "У допсоглашений нет собственной даты подготовки: Д-7." },
        }),
      ],
    });
    renderSheet();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("other-type-toggle-12"));
    expect(await screen.findByTestId("other-type-refused-12")).toHaveTextContent(
      "У допсоглашений нет собственной даты подготовки: Д-7."
    );
    expect(screen.queryByTestId("other-type-range-12")).not.toBeInTheDocument();
  });

  it("тендер без вида: подсказка и кнопка вида «без вида» с подписью", async () => {
    serveTypes({
      tender: null,
      available: [
        { work_type: general, contracts: 4 },
        { work_type: null, contracts: 1 },
      ],
    });
    renderSheet();
    expect(await screen.findByTestId("tender-without-type")).toHaveTextContent(OTHER_TYPES_COPY.tenderWithoutType);
    expect(screen.getByTestId("other-type-toggle-none")).toHaveTextContent(`${OTHER_TYPES_COPY.withoutType}, 1 договор`);
    expect(screen.getByTestId("other-type-toggle-3")).toHaveTextContent("Генподряд, 4 договора");
  });
});

describe("панель строки: «Вся история семьи» (спека «Цены работ» §8.5)", () => {
  const general = { id: 3, title: "Генподряд" };
  const withFamily = (over: Partial<OurPriceLine>, tender: OurPriceLineView["tender_work_type"] = general) =>
    serve(() => ({ ...workLineViewFixture({ line: over }), tender_work_type: tender }));
  const link = () => screen.findByTestId("sheet-family-history");

  it("ссылка ведёт на карточку семьи с зоной строки и видом договора тендера", async () => {
    withFamily({ family_id: 72, zone: "underground" });
    renderSheet();
    const anchor = await link();
    expect(anchor).toHaveTextContent("Вся история семьи");
    const url = new URL(anchor.getAttribute("href") ?? "", "http://x");
    expect(url.pathname).toBe("/work-prices/72");
    expect(url.searchParams.get("zone")).toBe("underground");
    expect(url.searchParams.get("work_types")).toBe("3");
  });

  it("показ цен экрана едет в адрес карточки", async () => {
    withFamily({ family_id: 72, zone: "aboveground" });
    renderWithProviders(<LineSheet {...baseProps} />, {
      initialUser: ADMIN,
      initialRoute: "/tenders/1?vat_mode=single&single_rate=20",
    });
    const url = new URL((await link()).getAttribute("href") ?? "", "http://x");
    expect(url.searchParams.get("vat_mode")).toBe("single");
    expect(url.searchParams.get("single_rate")).toBe("20");
  });

  it("тендер без вида — work_types=none; строка без зоны — без zone", async () => {
    withFamily({ family_id: 72, zone: null }, null);
    renderSheet();
    const url = new URL((await link()).getAttribute("href") ?? "", "http://x");
    expect(url.searchParams.get("work_types")).toBe("none");
    expect(url.searchParams.has("zone")).toBe(false);
  });

  it("у строки без семьи ссылки нет", async () => {
    withFamily({ family_id: null });
    renderSheet();
    await screen.findByTestId("sheet-comparison");
    expect(screen.queryByTestId("sheet-family-history")).not.toBeInTheDocument();
  });
});

describe("поиск по договорам: подключённые виды договоров", () => {
  const finishing = { id: 12, title: "Отделка" };
  const group = (over: Partial<ReferenceSearchTypeGroup> = {}): ReferenceSearchTypeGroup => ({
    work_type: finishing,
    refused: null,
    rows: [referenceSearchRowFixture({ analog_id: 7701, title: "Шпатлёвка стен (отделка)", work_type: finishing })],
    total_lines: 1,
    truncated: false,
    ...over,
  });

  async function connectAndSearch(result: ReturnType<typeof referenceSearchFixture>) {
    server.use(
      http.get(LINE_PATH, () =>
        HttpResponse.json({
          ...workLineViewFixture(),
          tender_work_type: { id: 3, title: "Генподряд" },
          available_work_types: [{ work_type: finishing, contracts: 2 }],
        })
      )
    );
    handlerState.referenceSearchResult = result;
    renderSheet();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("other-type-toggle-12"));
    await user.type(await screen.findByTestId("reference-search-input"), "шпатл");
    await user.click(screen.getByRole("button", { name: "Найти" }));
    return user;
  }

  const asked = () => handlerState.referenceSearchRequests.map((u) => new URL(u).searchParams);

  it("подключённый вид уходит в extra_work_types поиска; без подключения параметра нет", async () => {
    handlerState.referenceSearchResult = referenceSearchFixture([]);
    server.use(http.get(LINE_PATH, () => HttpResponse.json(workLineViewFixture())));
    renderSheet();
    await userEvent.type(await screen.findByTestId("reference-search-input"), "шпатл");
    await userEvent.click(screen.getByRole("button", { name: "Найти" }));
    await waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0].has("extra_work_types")).toBe(false);
  });

  it("группа вида под основной выдачей: метка вида, строки, число", async () => {
    await connectAndSearch(
      referenceSearchFixture([referenceSearchRowFixture({ analog_id: 7700, title: "Шпатлёвка стен" })], {
        other_types: [group()],
      })
    );
    const block = await screen.findByTestId("search-type-12");
    expect(block).toHaveTextContent("Отделка");
    expect(block).toHaveTextContent("Шпатлёвка стен (отделка)");
    expect(block).toHaveTextContent("1 строка");
    await waitFor(() => expect(asked().at(-1)?.get("extra_work_types")).toBe("12"));
    // Основная выдача осталась своей.
    expect(screen.getByTestId("reference-search-found")).toBeInTheDocument();
  });

  it("группа другого вида только для просмотра: нет выбора цели, а в своей группе он есть", async () => {
    await connectAndSearch(
      referenceSearchFixture([referenceSearchRowFixture({ analog_id: 7701, title: "Шпатлёвка своя" })], {
        other_types: [group()],
      })
    );
    const block = await screen.findByTestId("search-type-12");
    expect(block).toHaveTextContent("Шпатлёвка стен (отделка)");
    expect(within(block).queryByRole("button")).not.toBeInTheDocument();
    const own = screen.getByTestId("reference-search-found").parentElement as HTMLElement;
    expect(within(own).getAllByRole("button", { name: "сделать целью" }).length).toBeGreaterThan(0);
    expect(within(block).queryByRole("button", { name: "сделать целью" })).not.toBeInTheDocument();
  });

  it("свой вид пуст, а подключённый нашёл: пояснение о своём виде и группа", async () => {
    await connectAndSearch(referenceSearchFixture([], { other_types: [group()] }));
    expect(await screen.findByTestId("search-type-12")).toBeInTheDocument();
    expect(screen.getByTestId("reference-search-empty")).toHaveTextContent(REF_SEARCH.emptyOwnType);
  });

  it("отказ приведения вида — пояснение без строк; обрезка группы названа", async () => {
    await connectAndSearch(
      referenceSearchFixture([], {
        other_types: [
          group({
            rows: [],
            total_lines: 0,
            refused: { code: "amendment_date_missing", message: "У допсоглашений нет собственной даты подготовки: Д-7." },
          }),
        ],
      })
    );
    expect(await screen.findByTestId("search-type-refused-12")).toHaveTextContent("Д-7");
  });

  it("группа обрезана — подпись «показаны первые»", async () => {
    await connectAndSearch(referenceSearchFixture([], { other_types: [group({ truncated: true, total_lines: 80 })] }));
    expect(await screen.findByTestId("search-type-truncated-12")).toHaveTextContent("показаны первые");
  });
});

describe("панель строки сравнённого раздела", () => {
  const rows = [sectionKindFixture()];
  const served = (section: OurPriceLine["section"]) =>
    serve(() => workLineViewFixture({ line: { section } }));
  const note = () => screen.queryByTestId("sheet-section-note");

  it.each([ADMIN, MEMBER])("плашка называет раздел; сравнение и аналоги на месте ($role)", async (user) => {
    served({ kind_id: 1, compared: true });
    renderSheet({ sectionRows: rows }, user);
    const comparison = await screen.findByTestId("sheet-comparison");
    expect(note()).toHaveTextContent("Раздел „Стена в грунте“ сравнён целиком; отклонение строки — для справки");
    expect(comparison).toHaveTextContent("2 аналога в 2 договорах");
  });

  it("раздел разбор не прислал — плашка без названия", async () => {
    served({ kind_id: 9, compared: true });
    renderSheet({ sectionRows: rows });
    await screen.findByTestId("sheet-comparison");
    expect(note()).toHaveTextContent("Раздел сравнён целиком");
  });

  it.each([
    ["раздел не сравнён", { kind_id: 1, compared: false }],
    ["строка вне разделов", null],
    ["поля нет", undefined],
  ])("%s — плашки нет", async (_, section) => {
    served(section);
    renderSheet({ sectionRows: rows });
    await screen.findByTestId("sheet-comparison");
    expect(note()).not.toBeInTheDocument();
  });
});
