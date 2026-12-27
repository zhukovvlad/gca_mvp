import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { handlerState } from "@/test/handlers";
import {
  agreedFixture,
  KP_FILE_AUTHOR,
  KP_FILE_TEMPLATE_TEXT,
  OUR_PRICE_LINE_ID,
  OUR_PRICE_OFFER_ID,
  OUR_PRICE_ROUND_ID,
  OUR_PRICE_TENDER_ID,
  excludedAnalogFixture,
  ourPriceAnalogFixture,
  ourPriceLineFixture,
  ourPriceLineViewFixture,
  ourPriceParamFixture,
  workLineFixture,
  zoneChainFixture,
  panelPosition,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";
import { OUR_PRICE_POLL_MS } from "@/services/queries";
import { qk } from "@/services/queryKeys";
import type {
  ManualRung,
  MoneyPair,
  OurPriceLine,
  OurPriceLineView,
  OurPriceRungContract,
  ZoneChainInfo,
} from "@/types/domain";

import { LineSheet, type HarnessProps as LineSheetProps } from "./linePanelHarness";
import OurPriceOfferPage from "./OurPriceOfferPage";
import {
  ALL_CLASSES_LABEL,
  CONTRACT_LOWER_BOUND,
  COMMENT_TO_TEMPLATE,
  CONTRACT_WITH_CONTRACTOR,
  GROUP_OUTSIDE,
  GROUP_THIS_LINE,
  LINE_STATE_LABEL,
  RUNG_AUTO_TAG,
  SAVING_LABEL,
  SHEET_ERROR_LABEL,
  SHEET_SECTION,
  UNIT_WARN_TITLE,
  VAT_DROPPED_NOTE,
  WAITING_ADMIN_LABEL,
  VAT_NET_LABEL,
  VAT_UNKNOWN_LABEL,
} from "./ourPriceCopy";

const LINE_PATH = "/api/v1/tenders/:id/rounds/:roundId/our-price/offers/:offerId/lines/:positionItemId";
const STAGE = `/tenders/${OUR_PRICE_TENDER_ID}/rounds/${OUR_PRICE_ROUND_ID}/our-price`;
const ROUTE = `${STAGE}/offers/${OUR_PRICE_OFFER_ID}`;

const pair = (net: string, shown: string | null): MoneyPair => ({ net, shown });

interface Asked {
  pid: string;
  level: string | null;
  scope: string | null;
}

/** Ответы панели по запросу; запросы записываются, ответ на выбранную ступень можно придержать. */
function serveView(make: (asked: Asked) => OurPriceLineView, opts: { hold?: Promise<void> } = {}) {
  const asked: Asked[] = [];
  server.use(
    http.get(LINE_PATH, async ({ request, params }) => {
      const search = new URL(request.url).searchParams;
      const item: Asked = { pid: String(params.positionItemId), level: search.get("level"), scope: search.get("scope") };
      asked.push(item);
      if (item.level !== null && opts.hold) await opts.hold;
      return HttpResponse.json(make(item));
    })
  );
  return asked;
}

function view(line: Partial<OurPriceLine> = {}, rest: Partial<OurPriceLineView> = {}): OurPriceLineView {
  return { ...ourPriceLineViewFixture(), line: ourPriceLineFixture(line), ...rest };
}

/** Строка на выбранной ступени ответа: автоматическая — когда ступень не просили. */
function onRung(asked: Asked, line: Partial<OurPriceLine> = {}): Partial<OurPriceLine> {
  const base = ourPriceLineFixture();
  return {
    ...line,
    rung: {
      level: (asked.level as "v" | "p" | "f" | null) ?? base.rung!.level,
      scope: (asked.scope as "cls" | "all" | null) ?? base.rung!.scope,
      auto: asked.level === null,
      threshold_met: true,
    },
  };
}

const baseProps: LineSheetProps = {
  tenderId: OUR_PRICE_TENDER_ID,
  roundId: OUR_PRICE_ROUND_ID,
  offerId: OUR_PRICE_OFFER_ID,
  positionItemId: OUR_PRICE_LINE_ID,
  position: panelPosition(),
  vatRate: null,
  onClose: () => {},
};

function renderSheet(props: Partial<LineSheetProps> = {}, initialUser?: { id: number; email: string; role: "admin" | "member" }) {
  return renderWithProviders(<LineSheet {...baseProps} {...props} />, initialUser ? { initialUser } : {});
}

async function opened() {
  return screen.findByTestId("line-sheet");
}

const rung = (level: string, scope: string) => screen.getByTestId(`rung-${level}-${scope}`);

function contract(id: number, over: Partial<OurPriceRungContract> = {}): OurPriceRungContract {
  return {
    contract_id: id,
    object_title: `Объект ${id}`,
    number: `Договор ${id}`,
    year: 2020 + (id % 10),
    rate_class: { id: 2, title: "Класс 2" },
    contractor_id: 400 + id,
    contractor_title: `Подрядчик ${400 + id}`,
    rate: pair("900", "1098"),
    is_lower_bound: false,
    with_this_contractor: false,
    ratio: null,
    ...over,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("цены панели", () => {
  it("без НДС: подпись, цена КП, объём, разница со знаком, самая низкая — целью", async () => {
    serveView(() => view({ work_rung: workLineFixture().work_rung }));
    renderSheet();
    await opened();
    const prices = await screen.findByTestId("sheet-prices");
    expect(screen.getByTestId("sheet-basis")).toHaveTextContent("без НДС");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 200");
    expect(screen.getByTestId("sheet-quantity")).toHaveTextContent("100");
    expect(screen.getByTestId("sheet-to-ours")).toHaveTextContent("+20,0 тыс ₽ на весь объём");
    expect(screen.getByTestId("figure-lowest")).toHaveTextContent("1 000");
    expect(screen.getByTestId("figure-lowest")).not.toHaveTextContent("1 220");
    expect(screen.queryByTestId("sheet-all-classes")).not.toBeInTheDocument();
    // Второстепенные параметры живут в разделе «Работа», а не в «Ценах».
    expect(prices).not.toHaveTextContent("Цвет");
    // Заголовок панели — строка ответа, подзаголовок — её семья без значений параметров.
    const sheet = screen.getByTestId("line-sheet");
    expect(within(sheet).getByRole("heading", { name: "Работа 1" })).toBeInTheDocument();
    expect(sheet).toHaveTextContent("Семья 1");
    expect(sheet).not.toHaveTextContent("Семья 1 · Вариант 1");
  });

  it("цена КП и цены сравнения подписаны рублями за единицу измерения строки", async () => {
    serveView(() => view({ unit: "м3" }));
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 200 ₽/м3");
    expect(screen.getByTestId("sheet-basis")).toHaveTextContent("₽/м3,");
    expect(screen.getByTestId("sheet-quantity")).toHaveTextContent("100 м3");
  });

  it("строка без единицы: цена подписана просто рублями", async () => {
    serveView(() => view({ unit: null }));
    renderSheet();
    expect(await screen.findByTestId("sheet-kp-price")).toHaveTextContent(/^1 200 ₽$/);
  });

  it("система: сравниваемая цена — цена группы за м² объекта; сумма самой строки остаётся справкой", async () => {
    serveView(() =>
      view({
        kind: "system",
        unit: "компл",
        kp: { unit_price: pair("39230327.87", "47860000.00"), total: pair("39230327.87", "47860000.00") },
        group: { lines: 3, share: "1", kp_per_sqm: pair("786", "959") },
      })
    );
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("786,00 ₽/м²");
    expect(screen.getByTestId("sheet-kp-price")).not.toHaveTextContent("39 230 327");
    expect(screen.getByTestId("sheet-kp-total")).toHaveTextContent("39,2 млн ₽");
    expect(screen.getByTestId("sheet-kp-total").getAttribute("title")?.replace(/\s/g, " ")).toContain("39 230 327,87");
    expect(screen.getByTestId("sheet-basis")).toHaveTextContent("₽/м²");
  });

  it("наша расценка взята по всем классам — у неё подпись «все классы»", async () => {
    serveView(() => view({ lowest: { value: pair("1000", "1220"), analog_id: null, contract_id: null, from_all_classes: true } }));
    renderSheet();
    expect(await screen.findByTestId("sheet-all-classes")).toHaveTextContent(ALL_CLASSES_LABEL);
  });

  it("с НДС: подпись называет ставку и «договоры — по ставке КП», цифры в ставке КП", async () => {
    serveView(() => view({ work_rung: workLineFixture().work_rung }));
    renderSheet({ position: panelPosition({ vatMode: "own" }), vatRate: "22.00" });
    expect(await screen.findByTestId("sheet-basis")).toHaveTextContent("с НДС 22 % (договоры — по ставке КП)");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 464");
    expect(screen.getByTestId("sheet-to-ours")).toHaveTextContent("+24,4 тыс ₽ на весь объём");
    expect(screen.getByTestId("figure-lowest")).toHaveTextContent("1 220");
  });

  it("с НДС, но без ставки КП: подпись не «без НДС», а «база НДС неизвестна»; цифры — прочерки", async () => {
    serveView(() => view({ kp: { unit_price: pair("1200", null), total: pair("120000.00", null) }, to_lowest: pair("20000.00", null), lowest: { value: pair("1000", null), analog_id: null, contract_id: null, from_all_classes: false } }));
    renderSheet({ position: panelPosition({ vatMode: "own" }), vatRate: null });
    const basis = await screen.findByTestId("sheet-basis");
    expect(basis).toHaveTextContent(VAT_UNKNOWN_LABEL);
    expect(basis).not.toHaveTextContent(VAT_NET_LABEL);
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("—");
  });

  it("разница отрицательна — знак «−»", async () => {
    serveView(() => view({}, { to_target: { kind: "lowest", pct: "-10.0", unit: pair("-3", "-3.66"), total: pair("-300.00", "-366.00") } }));
    renderSheet();
    expect(await screen.findByTestId("sheet-to-ours")).toHaveTextContent("−300 ₽ на весь объём");
  });

  it("цели нет: ни процента, ни рублей — и не нули", async () => {
    serveView(() => view({ to_lowest: null, lowest: null }, { to_target: null }));
    renderSheet();
    expect(await screen.findByTestId("panel-verdict")).toHaveAttribute("data-tone", "neutral");
    expect(screen.queryByTestId("sheet-to-ours")).not.toBeInTheDocument();
    expect(screen.queryByTestId("figure-lowest")).not.toBeInTheDocument();
  });

  it("«В файл подрядчику» стоит после сравнения и цели, выпавшие по НДС — внутри сравнения", async () => {
    serveView(() =>
      view(
        { work_rung: workLineFixture().work_rung },
        { vat_dropped: [{ contract_id: 301, object_title: "Объект Ж", number: "Договор 9", year: 2024 }] }
      )
    );
    renderSheet();
    await screen.findByTestId("sheet-prices");
    const titles = within(screen.getByTestId("line-sheet"))
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(titles.indexOf(SHEET_SECTION.comparison)).toBeLessThan(titles.indexOf(SHEET_SECTION.target));
    expect(titles.indexOf(SHEET_SECTION.target)).toBeLessThan(titles.indexOf(SHEET_SECTION.export));
    expect(within(screen.getByTestId("sheet-comparison")).getByText(SHEET_SECTION.vatDropped)).toBeInTheDocument();
  });
});

describe("лестница", () => {
  it("ступени ответа с числом договоров; авто помечена, выбранная выделена, остальные нет", async () => {
    serveView((asked) => view(onRung(asked)));
    renderSheet();
    await screen.findByTestId("rung-v-cls");
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(rung("v", "cls")).toHaveTextContent("3 дог.");
    expect(rung("v", "all")).toHaveTextContent("5 дог.");
    expect(rung("f", "cls")).toHaveTextContent("4 дог.");
    expect(rung("f", "all")).toHaveTextContent("6 дог.");
    expect(rung("v", "cls")).toHaveAttribute("aria-checked", "true");
    expect(rung("v", "cls")).toHaveTextContent(RUNG_AUTO_TAG);
    // Ступень подписана уровнем и охватом: «класс объекта» / «все классы» (название класса — у договоров).
    expect(rung("v", "cls")).toHaveTextContent("вариант · класс объекта");
    expect(rung("f", "all")).toHaveTextContent("вся семья · все классы");
    expect(rung("f", "all")).not.toHaveTextContent("класс объекта");
    for (const other of [rung("v", "all"), rung("f", "cls"), rung("f", "all")]) {
      expect(other).toHaveAttribute("aria-checked", "false");
      expect(other).not.toHaveTextContent(RUNG_AUTO_TAG);
    }
  });

  it("ступень с 0 договоров не нажимается и запроса не шлёт; ступень с договорами — нажимается", async () => {
    const asked = serveView((a) =>
      view(
        onRung(a, {
          rungs: [
            { level: "v", scope: "cls", contracts: 3, selectable: true },
            { level: "f", scope: "all", contracts: 0, selectable: false },
          ],
        })
      )
    );
    renderSheet();
    await screen.findByTestId("rung-f-all");
    expect(rung("f", "all")).toBeDisabled();
    expect(rung("v", "cls")).toBeEnabled();
    fireEvent.click(rung("f", "all"));
    expect(asked).toHaveLength(1);
  });

  it("выбор ступени — запрос с level и scope; серый слой над прежними цифрами; потом выбранная выделена, авто осталась на своей", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked = serveView(
      (a) => (a.level === null ? view(onRung(a)) : view(onRung(a, { kp: { unit_price: pair("1300", "1586"), total: null } }), { contracts: [] })),
      { hold }
    );
    renderSheet();
    await screen.findByTestId("rung-v-cls");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 200");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();

    fireEvent.click(rung("v", "all"));
    await waitFor(() => expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument());
    expect(asked[asked.length - 1]).toMatchObject({ level: "v", scope: "all" });
    // Выбранная выделена сразу, пока ответ на неё ещё идёт: прежний ответ стоит на авто.
    expect(rung("v", "all")).toHaveAttribute("aria-checked", "true");
    expect(rung("v", "cls")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 200");
    expect(screen.getByTestId("contract-101")).toBeInTheDocument();

    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 300");
    expect(screen.queryByTestId("contract-101")).not.toBeInTheDocument();
    expect(rung("v", "all")).toHaveAttribute("aria-checked", "true");
    expect(rung("v", "cls")).toHaveAttribute("aria-checked", "false");
    expect(rung("v", "cls")).toHaveTextContent(RUNG_AUTO_TAG);
    expect(rung("v", "all")).not.toHaveTextContent(RUNG_AUTO_TAG);
  });

  describe("клавиатура: радиогруппа", () => {
    const withRungs = (contracts: [number, number, number, number]) => (a: Asked) =>
      view(
        onRung(a, {
          rungs: [
            { level: "v", scope: "cls", contracts: contracts[0], selectable: true },
            { level: "v", scope: "all", contracts: contracts[1], selectable: true },
            { level: "f", scope: "cls", contracts: contracts[2], selectable: true },
            { level: "f", scope: "all", contracts: contracts[3], selectable: true },
          ],
        })
      );

    it("стрелка вправо выбирает следующую ступень и переводит на неё фокус", async () => {
      const asked = serveView(withRungs([3, 5, 4, 6]));
      renderSheet();
      await screen.findByTestId("rung-v-cls");
      // Начальный фокус диалога Base UI ставится в кадре (rAF): фокус ступени,
      // поставленный раньше, диалог перехватит, и стрелка уйдёт мимо.
      await waitForDialogFocus();
      const user = userEvent.setup();
      rung("v", "cls").focus();
      await user.keyboard("{ArrowRight}");
      await waitFor(() => expect(rung("v", "all")).toHaveAttribute("aria-checked", "true"));
      expect(asked[asked.length - 1]).toMatchObject({ level: "v", scope: "all" });
      expect(rung("v", "all")).toHaveFocus();
      expect(rung("v", "cls")).toHaveAttribute("aria-checked", "false");
    });

    it("стрелка влево с первой ступени переходит на последнюю; вниз — как вправо, вверх — как влево", async () => {
      serveView(withRungs([3, 5, 4, 6]));
      renderSheet();
      await screen.findByTestId("rung-v-cls");
      // Начальный фокус диалога Base UI ставится в кадре (rAF): фокус ступени,
      // поставленный раньше, диалог перехватит, и стрелка уйдёт мимо.
      await waitForDialogFocus();
      const user = userEvent.setup();
      rung("v", "cls").focus();
      await user.keyboard("{ArrowLeft}");
      await waitFor(() => expect(rung("f", "all")).toHaveAttribute("aria-checked", "true"));
      await user.keyboard("{ArrowUp}");
      await waitFor(() => expect(rung("f", "cls")).toHaveAttribute("aria-checked", "true"));
      await user.keyboard("{ArrowDown}");
      await waitFor(() => expect(rung("f", "all")).toHaveAttribute("aria-checked", "true"));
    });

    it("ступень без договоров пропускается", async () => {
      serveView(withRungs([3, 5, 0, 6]));
      renderSheet();
      await screen.findByTestId("rung-v-cls");
      // Начальный фокус диалога Base UI ставится в кадре (rAF): фокус ступени,
      // поставленный раньше, диалог перехватит, и стрелка уйдёт мимо.
      await waitForDialogFocus();
      const user = userEvent.setup();
      rung("v", "all").focus();
      await user.keyboard("{ArrowRight}");
      await waitFor(() => expect(rung("f", "all")).toHaveAttribute("aria-checked", "true"));
      expect(rung("f", "cls")).toHaveAttribute("aria-checked", "false");
    });

    it("другая клавиша выбор не меняет и запроса не шлёт", async () => {
      const asked = serveView(withRungs([3, 5, 4, 6]));
      renderSheet();
      await screen.findByTestId("rung-v-cls");
      // Начальный фокус диалога Base UI ставится в кадре (rAF): фокус ступени,
      // поставленный раньше, диалог перехватит, и стрелка уйдёт мимо.
      await waitForDialogFocus();
      const user = userEvent.setup();
      rung("v", "cls").focus();
      await user.keyboard("a");
      expect(asked).toHaveLength(1);
      expect(rung("v", "cls")).toHaveAttribute("aria-checked", "true");
    });

    it("стрелка не прокручивает панель: действие клавиши по умолчанию отменено", async () => {
      serveView(withRungs([3, 5, 4, 6]));
      renderSheet();
      await screen.findByTestId("rung-v-cls");
      expect(fireEvent.keyDown(rung("v", "cls"), { key: "ArrowDown" })).toBe(false);
      expect(fireEvent.keyDown(rung("v", "cls"), { key: "a" })).toBe(true);
    });

    it("в Tab-порядке одна ступень — выбранная", async () => {
      serveView(withRungs([3, 5, 4, 6]));
      renderSheet();
      await screen.findByTestId("rung-v-cls");
      expect(rung("v", "cls")).toHaveAttribute("tabindex", "0");
      for (const other of [rung("v", "all"), rung("f", "cls"), rung("f", "all")]) {
        expect(other).toHaveAttribute("tabindex", "-1");
      }
    });
  });

  it("«Вернуть автоматическую» есть только при выбранной ступени и снимает выбор", async () => {
    serveView((a) => view(onRung(a)));
    renderSheet();
    await screen.findByTestId("rung-v-cls");
    expect(screen.queryByTestId("rung-reset")).not.toBeInTheDocument();
    fireEvent.click(rung("f", "cls"));
    const reset = await screen.findByTestId("rung-reset");
    fireEvent.click(reset);
    await waitFor(() => expect(rung("v", "cls")).toHaveAttribute("aria-checked", "true"));
    expect(screen.queryByTestId("rung-reset")).not.toBeInTheDocument();
    expect(rung("f", "cls")).toHaveAttribute("aria-checked", "false");
  });

  it("смена строки сбрасывает выбор ступени: новая строка открывается на авто", async () => {
    const asked = serveView((a) => view(onRung(a)));
    function Harness() {
      const [pid, setPid] = useState(OUR_PRICE_LINE_ID);
      return (
        <>
          <button type="button" data-testid="next" onClick={() => setPid(5002)}>
            next
          </button>
          <LineSheet {...baseProps} positionItemId={pid} />
        </>
      );
    }
    renderWithProviders(<Harness />);
    await screen.findByTestId("rung-v-cls");
    fireEvent.click(rung("f", "all"));
    await waitFor(() => expect(rung("f", "all")).toHaveAttribute("aria-checked", "true"));

    fireEvent.click(screen.getByTestId("next"));
    await waitFor(() => expect(asked.some((a) => a.pid === "5002")).toBe(true));
    const second = asked.filter((a) => a.pid === "5002");
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ level: null, scope: null });
    await waitFor(() => expect(rung("v", "cls")).toHaveAttribute("aria-checked", "true"));
    expect(rung("f", "all")).toHaveAttribute("aria-checked", "false");
  });

  it("строка без ступени: подпись состояния и ни одной ступени", async () => {
    serveView(() =>
      view(
        { state: "no_history", position: null, to_lowest: null, lowest: null, range: null, rung: null, rungs: [] },
        { contracts: [] }
      )
    );
    renderSheet();
    expect(await screen.findByTestId("sheet-state")).toHaveTextContent(LINE_STATE_LABEL.no_history);
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });
});

describe("системная строка", () => {
  const family = (): OurPriceLine[] => [
    ourPriceLineFixture({
      position_item_id: 5001,
      title: "Система 1",
      kind: "system",
      group: { lines: 2, share: "0.4", kp_per_sqm: pair("500", "610") },
    }),
    ourPriceLineFixture({
      position_item_id: 5002,
      title: "Система 2",
      kind: "system",
      group: { lines: 2, share: "0.6", kp_per_sqm: pair("500", "610") },
    }),
    ourPriceLineFixture({ position_item_id: 5003, title: "Система 3", kind: "system", group: null }),
  ];

  it("подпись «N строк КП вместе» и вся семья: свои строки с группой, чужая вне группы, открытая отмечена", async () => {
    serveView(() => view({ kind: "system", group: { lines: 2, share: "0.4", kp_per_sqm: pair("500", "610") } }, { group_lines: family() }));
    renderSheet();
    expect(await screen.findByTestId("group-caption")).toHaveTextContent("2 строки КП вместе");
    expect(screen.getAllByTestId(/^group-line-/)).toHaveLength(3);
    expect(screen.getByTestId("group-line-5001")).toHaveTextContent("Система 1");
    expect(screen.getByTestId("group-line-5001")).toHaveTextContent(GROUP_THIS_LINE);
    expect(screen.getByTestId("group-line-5002")).not.toHaveTextContent(GROUP_THIS_LINE);
    expect(screen.getByTestId("group-line-5002")).toHaveTextContent("группа из 2 стр.");
    expect(screen.getByTestId("group-line-5003")).toHaveTextContent(GROUP_OUTSIDE);
    expect(screen.getByTestId("group-line-5001")).not.toHaveTextContent(GROUP_OUTSIDE);
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("500,00 ₽/м²");
  });

  it("строка другой группы семьи подписана размером СВОЕЙ группы, а не группы открытой строки", async () => {
    const other = ourPriceLineFixture({
      position_item_id: 5004,
      title: "Система 4",
      kind: "system",
      group: { lines: 3, share: "0.2", kp_per_sqm: pair("700", "854") },
    });
    serveView(() =>
      view(
        { kind: "system", group: { lines: 2, share: "0.4", kp_per_sqm: pair("500", "610") } },
        { group_lines: [...family(), other] }
      )
    );
    renderSheet();
    expect(await screen.findByTestId("group-line-5004")).toHaveTextContent("группа из 3 стр.");
    expect(screen.getByTestId("group-line-5002")).toHaveTextContent("группа из 2 стр.");
  });

  it("суммы строк семьи — в выбранном виде НДС", async () => {
    serveView(() =>
      view({ kind: "system", group: { lines: 2, share: "0.4", kp_per_sqm: pair("500", "610") } }, { group_lines: family() })
    );
    renderSheet({ position: panelPosition({ vatMode: "own" }), vatRate: "22" });
    const member = await screen.findByTestId("group-line-5002");
    expect(member).toHaveTextContent("146 400,00");
    expect(member).not.toHaveTextContent("120 000,00");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("610,00");
  });

  it("выбор ступени меняет семью в панели: список берётся из ответа на выбранную ступень", async () => {
    serveView((a) =>
      view(
        onRung(a, { kind: "system", group: { lines: 2, share: "0.4", kp_per_sqm: pair("500", "610") } }),
        { group_lines: a.level === null ? family() : family().slice(0, 2) }
      )
    );
    renderSheet();
    await screen.findByTestId("group-line-5003");
    fireEvent.click(rung("f", "all"));
    await waitFor(() => expect(screen.queryByTestId("group-line-5003")).not.toBeInTheDocument());
    expect(screen.getByTestId("group-line-5001")).toBeInTheDocument();
    expect(screen.getByTestId("group-line-5002")).toBeInTheDocument();
  });

  it("у работы (group_lines пуст, group = null) блока семьи нет", async () => {
    serveView(() => view({ kind: "work", group: null }, { group_lines: [] }));
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.queryByTestId("group-caption")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sheet-family")).not.toBeInTheDocument();
  });
});

describe("договоры ступени", () => {
  it("объект, год, класс, номер, ставка; нижняя граница, «договор с этим подрядчиком» и кратность — каждое только у своего договора", async () => {
    serveView(() =>
      view(
        {},
        {
          contracts: [
            contract(101, { is_lower_bound: true, with_this_contractor: true, rate: pair("900.123", "1098.15") }),
            contract(102, { ratio: "7.5", rate: pair("9000", "10980") }),
            contract(103),
            // Каждая пометка по отдельности: подмена одного флага другим на 101 (оба true) не видна.
            contract(104, { with_this_contractor: true }),
            contract(105, { is_lower_bound: true }),
          ],
        }
      )
    );
    renderSheet();
    const first = await screen.findByTestId("contract-101");
    expect(first).toHaveTextContent("Объект 101");
    expect(first).toHaveTextContent("2021");
    expect(first).toHaveTextContent("Класс 2");
    expect(first).toHaveTextContent("Договор 101");
    expect(first).toHaveTextContent("Подрядчик 501");
    expect(first).not.toHaveTextContent("Подрядчик 502");
    expect(first).toHaveTextContent("900,12");
    expect(first).toHaveTextContent(CONTRACT_LOWER_BOUND);
    expect(first).toHaveTextContent(CONTRACT_WITH_CONTRACTOR);
    expect(first).not.toHaveTextContent("проверьте единицу учёта");

    const odd = screen.getByTestId("contract-102");
    expect(odd).toHaveTextContent("×7,5 к остальным договорам — проверьте единицу учёта");
    expect(odd).not.toHaveTextContent(CONTRACT_LOWER_BOUND);
    expect(odd).not.toHaveTextContent(CONTRACT_WITH_CONTRACTOR);

    const plain = screen.getByTestId("contract-103");
    expect(plain).not.toHaveTextContent(CONTRACT_LOWER_BOUND);
    expect(plain).not.toHaveTextContent(CONTRACT_WITH_CONTRACTOR);
    expect(plain).not.toHaveTextContent("проверьте единицу учёта");
    expect(plain).toHaveAttribute("data-lower-bound", "false");
    expect(first).toHaveAttribute("data-lower-bound", "true");

    const withContractor = screen.getByTestId("contract-104");
    expect(withContractor).toHaveTextContent(CONTRACT_WITH_CONTRACTOR);
    expect(withContractor).not.toHaveTextContent(CONTRACT_LOWER_BOUND);
    const lowerOnly = screen.getByTestId("contract-105");
    expect(lowerOnly).toHaveTextContent(CONTRACT_LOWER_BOUND);
    expect(lowerOnly).not.toHaveTextContent(CONTRACT_WITH_CONTRACTOR);

    // Выделение: нижняя граница — метка и точка цели на линии; кратность — предупреждающая строка.
    expect(lowerOnly.closest("li")).toHaveAttribute("data-target", "true");
    expect(odd.closest("li")).not.toHaveAttribute("data-target");
    expect(within(odd).getByText(/к остальным договорам/)).toHaveClass("text-warning-text");
    for (const row of [plain, withContractor]) expect(row.closest("li")).not.toHaveAttribute("data-target");
  });

  it("ставка договора — в выбранном виде: с НДС берётся показанная", async () => {
    serveView(() => view({}, { contracts: [contract(101, { rate: pair("900.123", "1098.15") })] }));
    renderSheet({ position: panelPosition({ vatMode: "own" }), vatRate: "22" });
    expect(await screen.findByTestId("contract-101")).toHaveTextContent("1 098");
    expect(screen.getByTestId("contract-101")).not.toHaveTextContent("900,123");
  });

  it("выпавшие из-за базы НДС — отдельными строками; без них секции нет", async () => {
    serveView(() =>
      view(
        {},
        {
          vat_dropped: [
            { contract_id: 201, object_title: "Объект 201", number: "Договор 201", year: 2019 },
            { contract_id: 202, object_title: "Объект 202", number: "Договор 202", year: 2018 },
          ],
        }
      )
    );
    renderSheet();
    const row = await screen.findByTestId("vat-dropped-201");
    expect(row).toHaveTextContent("Объект 201");
    expect(row).toHaveTextContent("Договор 201");
    expect(row).toHaveTextContent("2019");
    expect(row).toHaveTextContent(VAT_DROPPED_NOTE);
    expect(screen.getByTestId("vat-dropped-202")).toHaveTextContent(VAT_DROPPED_NOTE);
    // Выпавший договор не попадает в список договоров ступени.
    expect(screen.queryByTestId("contract-201")).not.toBeInTheDocument();
  });

  it("без ступени (нет истории) выпавшие договоры всё равно названы", async () => {
    serveView(() =>
      view(
        { state: "no_history", position: null, to_lowest: null, lowest: null, range: null, rung: null, rungs: [] },
        {
          contracts: [],
          vat_dropped: [{ contract_id: 201, object_title: "Объект 201", number: "Договор 201", year: 2019 }],
        }
      )
    );
    renderSheet();
    const row = await screen.findByTestId("vat-dropped-201");
    expect(row).toHaveTextContent(VAT_DROPPED_NOTE);
    expect(screen.getByTestId("sheet-state")).toHaveTextContent(LINE_STATE_LABEL.no_history);
  });

  it("выпавших нет — секции нет", async () => {
    serveView(() => view({}, { vat_dropped: [] }));
    renderSheet();
    await screen.findByTestId("contract-101");
    expect(screen.queryByTestId("sheet-vat-dropped")).not.toBeInTheDocument();
  });
});

describe("плашка «Разные единицы учёта?»", () => {
  it("цена КП и договоры расходятся: объяснение на цифрах — кратность КП, медиана, кратности договоров", async () => {
    serveView(() =>
      view({
        state: "unit_mismatch",
        position: null,
        unit_mismatch: { kp_ratio: "12.5", all_outliers: false, analogs: [], contracts: [{ contract_id: 101, ratio: "7.5" }] },
      })
    );
    renderSheet();
    const warn = await screen.findByTestId("unit-warn");
    expect(warn).toHaveTextContent(UNIT_WARN_TITLE);
    expect(warn).toHaveTextContent("в 12,5 раз");
    expect(warn).toHaveTextContent("1 100,00");
    expect(warn).toHaveTextContent("×7,5");
  });

  it("расходятся только договоры (kp_ratio = null): про цену КП в плашке нет ни слова", async () => {
    serveView(() =>
      view({
        state: "unit_mismatch",
        position: null,
        unit_mismatch: { kp_ratio: null, all_outliers: false, analogs: [], contracts: [{ contract_id: 101, ratio: "9" }] },
      })
    );
    renderSheet();
    const warn = await screen.findByTestId("unit-warn");
    expect(warn).toHaveTextContent("×9");
    expect(warn).not.toHaveTextContent("Цена КП отличается");
  });

  it("расходится только цена КП (договоров с кратностью нет): строки про договоры нет", async () => {
    serveView(() =>
      view({ state: "unit_mismatch", position: null, unit_mismatch: { kp_ratio: "6", all_outliers: false, analogs: [], contracts: [] } })
    );
    renderSheet();
    const warn = await screen.findByTestId("unit-warn");
    expect(warn).toHaveTextContent("в 6 раз");
    expect(warn).not.toHaveTextContent("Наши договоры расходятся");
  });

  it("у сопоставимой строки (unit_mismatch = null) плашки нет", async () => {
    serveView(() => view({ unit_mismatch: null }));
    renderSheet();
    await screen.findByTestId("sheet-prices");
    expect(screen.queryByTestId("unit-warn")).not.toBeInTheDocument();
    expect(screen.queryByText(UNIT_WARN_TITLE)).not.toBeInTheDocument();
  });
});

describe("панель как окно", () => {
  it("без строки панели нет и запроса нет", async () => {
    const asked = serveView(() => view());
    renderSheet({ positionItemId: null });
    expect(screen.queryByTestId("line-sheet")).not.toBeInTheDocument();
    expect(asked).toHaveLength(0);
  });

  it("крестик зовёт onClose", async () => {
    serveView(() => view());
    const onClose = vi.fn();
    renderSheet({ onClose });
    await screen.findByTestId("sheet-prices");
    fireEvent.click(within(screen.getByTestId("line-sheet")).getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("перезапрос той же ступени (новый ответ разбора) — без серого слоя: слой только у предпросмотра", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    server.use(
      http.get(LINE_PATH, async () => {
        calls += 1;
        if (calls === 1) return HttpResponse.json(view());
        await hold;
        return HttpResponse.json(view({}, { to_target: { kind: "lowest", pct: "-10.0", unit: pair("-3", "-3.66"), total: pair("-300.00", "-366.00") } }));
      })
    );
    const queryClient = createTestQueryClient();
    renderWithProviders(<LineSheet {...baseProps} />, { queryClient });
    expect(await screen.findByTestId("sheet-to-ours")).toHaveTextContent("+20,0 тыс ₽ на весь объём");

    act(() => {
      void queryClient.invalidateQueries({
        queryKey: qk.tenders.ourPriceLinesOfOffer(OUR_PRICE_TENDER_ID, OUR_PRICE_ROUND_ID, OUR_PRICE_OFFER_ID),
      });
    });
    await waitFor(() => expect(calls).toBe(2));
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(screen.getByTestId("sheet-to-ours")).toHaveTextContent("+20,0 тыс ₽ на весь объём");

    release();
    await waitFor(() => expect(screen.getByTestId("sheet-to-ours")).toHaveTextContent("−300 ₽"));
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
  });

  it("ширина 680 px — тем же вариантным префиксом, что у базового Sheet", async () => {
    serveView(() => view());
    renderSheet();
    expect((await opened()).className).toContain("data-[side=right]:sm:max-w-[680px]");
  });

  it("отказ сервера — подпись отказа, а не пустая панель", async () => {
    server.use(http.get(LINE_PATH, () => HttpResponse.json({ detail: "x" }, { status: 404 })));
    renderSheet();
    expect(await screen.findByText(SHEET_ERROR_LABEL)).toBeInTheDocument();
    expect(screen.queryByTestId("sheet-prices")).not.toBeInTheDocument();
  });

  it("первая загрузка — скелет, цифр нет", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(LINE_PATH, async () => {
        await hold;
        return HttpResponse.json(view());
      })
    );
    renderSheet();
    await opened();
    expect(screen.queryByTestId("sheet-prices")).not.toBeInTheDocument();
    expect(screen.getByTestId("line-sheet").querySelector(".animate-pulse")).not.toBeNull();
    release();
    expect(await screen.findByTestId("sheet-prices")).toBeInTheDocument();
  });
});

describe("в составе страницы разбора", () => {
  function renderPage(search = "?article=11") {
    return renderWithProviders(
      <></>,
      {
        routes: [{ path: "/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId", element: <OurPriceOfferPage /> }], initialRoute: ROUTE + search, initialUser: { id: 1, email: "u@example.com", role: "admin" } }
    );
  }
  const requestsOf = (kind: string) => handlerState.ourPriceRequests.filter((r) => r.kind === kind);

  it("щелчок по строке открывает панель этой строки; закрытие снимает её", async () => {
    renderPage();
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    await screen.findByTestId("line-sheet");
    expect(new URL(requestsOf("line")[0].url).pathname).toContain(`/lines/${OUR_PRICE_LINE_ID}`);
    fireEvent.click(within(screen.getByTestId("line-sheet")).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(screen.queryByTestId("line-sheet")).not.toBeInTheDocument());
    expect(screen.getByTestId("offer-page")).not.toHaveAttribute("data-open-line");
  });

  it("предпросмотр ступени не меняет цифры страницы разбора и не повторяет её запрос", async () => {
    renderPage();
    await screen.findByTestId("verdict-card");
    const tiles = ["verdict-card", "tile-above_lowest", "tile-below_lowest"].map((id) => screen.getByTestId(id).textContent);
    const toOurs = screen.getByTestId(`to-ours-${OUR_PRICE_LINE_ID}`).textContent;
    const offerCalls = requestsOf("offer").length;

    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    await screen.findByTestId("rung-f-all");
    fireEvent.click(rung("f", "all"));
    await waitFor(() => expect(rung("f", "all")).toHaveAttribute("aria-checked", "true"));
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());

    const preview = requestsOf("line").map((r) => new URL(r.url).searchParams.get("level"));
    expect(preview).toContain("f");
    expect(["verdict-card", "tile-above_lowest", "tile-below_lowest"].map((id) => screen.getByTestId(id).textContent)).toEqual(tiles);
    expect(screen.getByTestId(`to-ours-${OUR_PRICE_LINE_ID}`).textContent).toBe(toOurs);
    expect(requestsOf("offer")).toHaveLength(offerCalls);
  });

  it("с рядом ИПЦ панель запрашивается за тем же рядом", async () => {
    renderPage("?inflation=3&article=11");
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    await screen.findByTestId("sheet-prices");
    expect(requestsOf("line").map((r) => new URL(r.url).searchParams.get("inflation_series_id"))).toEqual(["3"]);
  });

  it("A5.5, A5.6: «Единая 20 %» со страницы — панель просит single_rate=20, «Открыть в смете» ведёт в single 20 с положением панели", async () => {
    const asked = serveView(() => ({
      ...ourPriceLineViewFixture({ singleRate: "20" }),
      line: workLineFixture({ position_item_id: OUR_PRICE_LINE_ID }),
      analogs: [ourPriceAnalogFixture({ analog_id: 8001, contract_id: 14 })],
    }));
    renderPage("?vat_mode=single&single_rate=20&series=1&inflation=adjust&article=11");
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    const analog = await screen.findByTestId("analog-8001");
    fireEvent.click(within(analog).getByTestId("analog-head-8001"));
    expect(asked.length).toBeGreaterThan(0);
    for (const r of requestsOf("line")) expect(new URL(r.url).searchParams.get("single_rate")).toBe("20");
    const params = new URL(
      within(analog).getByRole("link", { name: /Открыть в смете/ }).getAttribute("href") ?? "",
      "http://x"
    ).searchParams;
    expect(params.get("vat_mode")).toBe("single");
    expect(params.get("single_rate")).toBe("20");
    expect(params.get("panel_vat")).toBe("single");
    expect(params.get("panel_rate")).toBe("20");
    expect(params.get("panel_series")).toBe("1");
    expect(params.get("inflation_series_id")).toBe("1");
  });

  it("A5.6: «Без НДС» при ставке 20 в адресе — ссылка в смету в net, но panel_rate=20 едет (ставка не зависит от режима)", async () => {
    serveView(() => ({
      ...ourPriceLineViewFixture(),
      line: workLineFixture({ position_item_id: OUR_PRICE_LINE_ID }),
      analogs: [ourPriceAnalogFixture({ analog_id: 8001, contract_id: 14 })],
    }));
    renderPage("?vat_mode=net&single_rate=20&article=11");
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    const analog = await screen.findByTestId("analog-8001");
    fireEvent.click(within(analog).getByTestId("analog-head-8001"));
    const params = new URL(
      within(analog).getByRole("link", { name: /Открыть в смете/ }).getAttribute("href") ?? "",
      "http://x"
    ).searchParams;
    expect(params.get("vat_mode")).toBe("net");
    expect(params.get("panel_vat")).toBe("net");
    expect(params.get("panel_rate")).toBe("20");
    for (const r of requestsOf("line")) expect(new URL(r.url).searchParams.has("single_rate")).toBe(false);
  });

  it("при отказе ИПЦ панель получает свой отказ и сама откатывается на номинал: запрос с рядом, затем без него", async () => {
    handlerState.ourPriceRefusal = "amendment_date_missing";
    renderPage("?inflation=3&article=11");
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    expect(await screen.findByTestId("sheet-prices")).toBeInTheDocument();
    expect(screen.queryByText(SHEET_ERROR_LABEL)).not.toBeInTheDocument();
    const series = requestsOf("line").map((r) => new URL(r.url).searchParams.get("inflation_series_id"));
    // Панель спрашивает за рядом экрана, получает отказ и сама идёт за номиналом (без ряда).
    expect(series).toEqual(["3", null]);
  });

  it("вид НДС и ставка участника доходят до панели: «с НДС» — цифры и подпись в ставке КП", async () => {
    renderPage("?vat=shown&article=11");
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    expect(await screen.findByTestId("sheet-basis")).toHaveTextContent("(договоры — по ставке КП)");
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 464");
  });

  it("каталог доразобрал строки: открытая панель перезапрошена и уже не «в разборе», без закрытия", async () => {
    handlerState.ourPriceOfferInProgress = [1, 0];
    handlerState.ourPriceLineStates = ["in_progress", "comparable"];
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    renderPage();
    await vi.waitFor(() => expect(screen.getByTestId("catalog-progress")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));
    await vi.waitFor(() => expect(screen.getByTestId("sheet-state")).toHaveTextContent(LINE_STATE_LABEL.in_progress));

    await act(() => vi.advanceTimersByTimeAsync(OUR_PRICE_POLL_MS));
    await vi.waitFor(() => expect(screen.queryByTestId("catalog-progress")).not.toBeInTheDocument());
    // Сравнимая строка подписи положения не несёт: вместо «в разборе» пришёл вывод.
    await vi.waitFor(() => expect(screen.getByTestId("panel-verdict")).not.toHaveTextContent(LINE_STATE_LABEL.in_progress));
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(requestsOf("offer")).toHaveLength(2);
    expect(requestsOf("line")).toHaveLength(2);
    expect(screen.getByTestId("line-sheet")).toBeInTheDocument();
  });
});

function manualRung(over: Partial<ManualRung> = {}): ManualRung {
  return {
    level: "v",
    scope: "all",
    active: true,
    reset_reason: null,
    target: "line",
    set_by: KP_FILE_AUTHOR,
    set_at: "2026-03-14T09:30:00+00:00",
    ...over,
  };
}

const MEMBER = { id: 2, email: "member@example.test", role: "member" } as const;
const kpDecisions = () => handlerState.kpFileRequests.filter((r) => r.kind === "decision");
const AGREED_PATH = `${LINE_PATH}/agreed`;

describe("«Для выгрузки»: сохранение под серым слоем", () => {
  it("«Договорились»: после ответа поле показывает сохранённое число, слоя нет", async () => {
    let agreed: OurPriceLine["agreed"] = null;
    serveView(() => view({ agreed }));
    renderSheet();
    const field = await screen.findByLabelText(/Договорились/);
    await waitForDialogFocus();
    await userEvent.type(field, "1234.5");
    agreed = agreedFixture({ net: "1234.5" });
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(kpDecisions()).toHaveLength(1));
    await waitFor(() => expect(screen.getByLabelText(/Договорились/)).toHaveValue("1234.50"));
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(screen.getByTestId("agreed-save")).toBeDisabled();
  });

  it("пока запрос идёт, над панелью серый слой с подписью сохранения; старые цифры видны", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    serveView(() => view());
    server.use(
      http.put(AGREED_PATH, async () => {
        await hold;
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderSheet();
    await screen.findByLabelText(/Договорились/);
    await waitForDialogFocus();
    await userEvent.type(screen.getByLabelText(/Договорились/), "5");
    await userEvent.click(screen.getByTestId("agreed-save"));
    const overlay = await screen.findByTestId("recalc-overlay");
    expect(overlay).toHaveTextContent(SAVING_LABEL);
    expect(screen.getByTestId("sheet-kp-price")).toHaveTextContent("1 200");
    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("слой стоит до прихода новых цифр: запрос решения ответил, а перезапрос панели ещё идёт", async () => {
    let release!: () => void;
    let gate: Promise<void> | null = null;
    server.use(
      http.get(LINE_PATH, async () => {
        if (gate !== null) await gate;
        return HttpResponse.json(view());
      })
    );
    renderSheet();
    await screen.findByLabelText(/Договорились/);
    await waitForDialogFocus();
    await userEvent.type(screen.getByLabelText(/Договорились/), "5");
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await userEvent.click(screen.getByTestId("agreed-save"));
    await waitFor(() => expect(kpDecisions()).toHaveLength(1));
    // Решение сохранено, перезапрос держится: слой на месте, а поле ещё не сброшено.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId("recalc-overlay")).toHaveTextContent(SAVING_LABEL);
    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("переключатель НДС запроса не шлёт: ни слоя, ни обращения к серверу", async () => {
    const asked = serveView(() => view());
    const { rerender } = renderSheet();
    await screen.findByLabelText("Договорились, ₽ за м2 без НДС");
    const before = asked.length;
    rerender(<LineSheet {...baseProps} position={panelPosition({ vatMode: "own" })} vatRate="22.00" />);
    expect(await screen.findByLabelText("Договорились, ₽ за м2 с НДС 22 %")).toBeInTheDocument();
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(asked).toHaveLength(before);
  });

  it("«к шаблону» у своего текста без шаблона: DELETE ушёл, после ответа метки «свой текст» нет", async () => {
    let custom = true;
    serveView(() =>
      view(
        {},
        {
          comment: custom
            ? { kind: "custom", text: "Свой текст", template_text: null }
            : { kind: "template", text: KP_FILE_TEMPLATE_TEXT, template_text: KP_FILE_TEMPLATE_TEXT },
        }
      )
    );
    renderSheet();
    expect(await screen.findByTestId("comment-tag")).toHaveTextContent("свой текст");
    custom = false;
    await userEvent.click(screen.getByRole("button", { name: COMMENT_TO_TEMPLATE }));
    await waitFor(() => expect(kpDecisions()).toHaveLength(1));
    expect(kpDecisions()[0].method).toBe("DELETE");
    await waitFor(() => expect(screen.getByTestId("comment-tag")).toHaveTextContent("шаблон"));
    expect(screen.getByTestId("comment-tag")).not.toHaveTextContent("свой текст");
  });
});

describe("ручная ступень в панели", () => {
  it("действующая ручная ступень помечена «ручная» вместо «авто»", async () => {
    serveView((asked) =>
      view({
        ...onRung(asked),
        manual_rung: manualRung(),
        rung: { level: "v", scope: "all", auto: false, threshold_met: true },
      })
    );
    renderSheet();
    await screen.findByTestId("rung-v-all");
    expect(rung("v", "all")).toHaveTextContent("ручная");
    expect(rung("v", "all")).not.toHaveTextContent(RUNG_AUTO_TAG);
    expect(rung("v", "cls")).not.toHaveTextContent(RUNG_AUTO_TAG);
  });

  it("недействующая ручная ступень: плашка, а «авто» остаётся на автоматической ступени", async () => {
    serveView((asked) => view({ ...onRung(asked), manual_rung: manualRung({ active: false, reset_reason: "rung_empty" }) }));
    renderSheet();
    expect(await screen.findByTestId("rung-inactive")).toHaveTextContent("на этой ступени больше нет договоров");
    expect(rung("v", "cls")).toHaveTextContent(RUNG_AUTO_TAG);
    expect(rung("v", "all")).not.toHaveTextContent("ручная");
  });

  it("выбор другой ступени → «Сохранить эту ступень» → PUT; выбор сбрасывается, кнопка пропадает", async () => {
    serveView((asked) => view(onRung(asked)));
    renderSheet();
    await screen.findByTestId("rung-v-cls");
    expect(screen.queryByRole("button", { name: "Сохранить эту ступень" })).not.toBeInTheDocument();
    fireEvent.click(rung("v", "all"));
    const save = await screen.findByRole("button", { name: "Сохранить эту ступень" });
    await userEvent.click(save);
    await waitFor(() => expect(kpDecisions()).toHaveLength(1));
    expect(kpDecisions()[0].method).toBe("PUT");
    expect(kpDecisions()[0].body).toEqual({ level: "v", scope: "all" });
    await waitFor(() => expect(screen.queryByTestId("rung-reset")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Сохранить эту ступень" })).not.toBeInTheDocument();
  });

  it("member: полей и кнопок сохранения нет ни в «Для выгрузки», ни под лестницей", async () => {
    serveView((asked) => view({ ...onRung(asked), manual_rung: manualRung() }));
    renderSheet({}, MEMBER);
    await screen.findByTestId("export-block");
    fireEvent.click(rung("v", "cls"));
    expect(within(screen.getByTestId("export-block")).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(screen.getByTestId("export-block")).queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Сохранить эту ступень" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Вернуть авто" })).not.toBeInTheDocument();
  });
});

describe("LineSheet: сохранённая ступень без лестницы", () => {
  const noLadder = (manual: ManualRung | null) =>
    view({ state: "no_variant", rungs: [], rung: null, manual_rung: manual }, { contracts: [] });

  it("вариант снят: причина и «Вернуть авто» видны, нажатие шлёт DELETE .../rung", async () => {
    serveView(() => noLadder(manualRung({ active: false, reset_reason: "key_changed" })));
    renderSheet();
    expect(await screen.findByTestId("rung-inactive")).toBeInTheDocument();
    expect(screen.queryByTestId("rung-v-cls")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Вернуть авто" }));
    await waitFor(() => expect(kpDecisions()).toHaveLength(1));
    expect(kpDecisions()[0].method).toBe("DELETE");
    expect(kpDecisions()[0].url).toMatch(/\/rung$/);
  });

  it("member: причина видна, кнопки нет", async () => {
    serveView(() => noLadder(manualRung({ active: false, reset_reason: "key_changed" })));
    renderSheet({}, MEMBER);
    expect(await screen.findByTestId("rung-inactive")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Вернуть авто" })).not.toBeInTheDocument();
  });

  it("без ручной ступени и без лестницы - ничего", async () => {
    serveView(() => noLadder(null));
    renderSheet();
    await screen.findByTestId("export-block");
    expect(screen.queryByTestId("rung-inactive")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Вернуть авто" })).not.toBeInTheDocument();
  });
});

describe("LineSheet: подпись «ждёт решения администратора»", () => {
  const waitingView = () => view({ state: "no_variant", waiting_admin: true, context_id: 777, rungs: [], rung: null }, { contracts: [] });

  it("открытое предложение: ссылка на очередь «Предложения» с единицей и контекстом", async () => {
    serveView(() =>
      view(
        { state: "no_variant", waiting_admin: true, suggestion_queue: "list", context_id: 777, unit_id: 5, rungs: [], rung: null },
        { contracts: [] }
      )
    );
    renderSheet({ canResolve: true });

    const state = await screen.findByTestId("sheet-state");

    expect(within(state).getByRole("link", { name: WAITING_ADMIN_LABEL })).toHaveAttribute(
      "href",
      "/families?tab=suggestions&queue=list&unit=5&context=777"
    );
  });

  it("открытое предложение новой семьи: ссылка на очередь «Новая»", async () => {
    serveView(() =>
      view(
        { state: "no_variant", waiting_admin: true, suggestion_queue: "new", context_id: 777, unit_id: 5, rungs: [], rung: null },
        { contracts: [] }
      )
    );
    renderSheet({ canResolve: true });

    const state = await screen.findByTestId("sheet-state");

    expect(within(state).getByRole("link", { name: WAITING_ADMIN_LABEL })).toHaveAttribute(
      "href",
      "/families?tab=suggestions&queue=new&unit=5&context=777"
    );
  });

  it("admin: подпись состояния — ссылка на карточку контекста", async () => {
    serveView(waitingView);
    renderSheet({ canResolve: true });

    const state = await screen.findByTestId("sheet-state");

    expect(within(state).getByRole("link", { name: WAITING_ADMIN_LABEL })).toHaveAttribute(
      "href",
      "/families?context=777"
    );
  });

  it("member: тот же текст без ссылки", async () => {
    serveView(waitingView);
    renderSheet({ canResolve: false });

    const state = await screen.findByTestId("sheet-state");

    expect(state).toHaveTextContent(WAITING_ADMIN_LABEL);
    expect(within(state).queryByRole("link")).not.toBeInTheDocument();
  });

  // Роль доходит до панели со страницы разбора: проводка `canResolve` страницы,
  // а не только проп панели в изоляции.
  it.each([
    ["admin", true],
    ["member", false],
  ] as const)("на странице разбора: %s — ссылка в подписи панели: %s", async (role, linked) => {
    serveView(waitingView);
    renderWithProviders(
      <></>,
      {
        routes: [{ path: "/tenders/:tenderId/rounds/:roundId/our-price/offers/:offerId", element: <OurPriceOfferPage /> }], initialRoute: `${ROUTE}?article=11`, initialUser: { id: 1, email: "u@example.com", role } }
    );
    await screen.findByTestId("verdict-card");
    fireEvent.click(screen.getByTestId(`line-${OUR_PRICE_LINE_ID}`));

    const state = await screen.findByTestId("sheet-state");

    expect(state).toHaveTextContent(WAITING_ADMIN_LABEL);
    if (linked) {
      expect(within(state).getByRole("link", { name: WAITING_ADMIN_LABEL })).toHaveAttribute("href", "/families?context=777");
    } else {
      expect(within(state).queryByRole("link")).not.toBeInTheDocument();
    }
  });
});

describe("LineSheet: блок «Зона места»", () => {
  const ADMIN_USER = { id: 1, email: "admin@example.test", role: "admin" } as const;
  const MEMBER_USER = { id: 2, email: "member@example.test", role: "member" } as const;
  const bare: Partial<OurPriceLine> = { article: null, chapter_path: [] };

  it("работа без статьи и пути, но с цепочкой: секция «Где строка» есть, в ней блок", async () => {
    serveView(() => view({ ...bare }, { zone_chain: zoneChainFixture() }));
    renderSheet({}, ADMIN_USER);

    const where = await screen.findByTestId("sheet-where");

    expect(within(where).getByTestId("line-zone-block")).toBeInTheDocument();
    expect(where).toHaveTextContent("Зона места");
    expect(within(where).queryByTestId("line-where")).not.toBeInTheDocument();
  });

  it("при статье и пути блок стоит после пути", async () => {
    serveView(() => view({}, { zone_chain: zoneChainFixture() }));
    renderSheet({}, ADMIN_USER);

    const where = await screen.findByTestId("sheet-where");
    const path = within(where).getByTestId("where-path");
    const zone = within(where).getByTestId("line-zone-block");

    expect(path.compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("работа без цепочки: секция есть, блок одной строкой", async () => {
    serveView(() => view({ ...bare, section_chain_id: null }, { zone_chain: null }));
    renderSheet({}, ADMIN_USER);

    const zone = await screen.findByTestId("line-zone-block");

    expect(zone).toHaveTextContent(
      "Зона места · не определена — строка стоит вне разделов сметы, зону назначить некуда"
    );
  });

  it("система: блока нет", async () => {
    serveView(() => view({ kind: "system", ...bare }, { zone_chain: null }));
    renderSheet({}, ADMIN_USER);

    await opened();
    await screen.findByTestId("sheet-prices");

    expect(screen.queryByTestId("line-zone-block")).not.toBeInTheDocument();
  });

  it("no_zone: у admin «Сравнение» зовёт выбрать зону выше", async () => {
    serveView(() => view({ state: "no_zone" }, { zone_chain: zoneChainFixture({ model_state: "none" }) }));
    renderSheet({}, ADMIN_USER);

    const compare = await screen.findByTestId("sheet-comparison");

    expect(compare).toHaveTextContent("Не с чем сравнить: зона раздела не определена — выберите её выше");
  });

  it("no_zone: у member тот же текст без хвоста", async () => {
    serveView(() => view({ state: "no_zone" }, { zone_chain: zoneChainFixture({ model_state: "none" }) }));
    renderSheet({}, MEMBER_USER);

    const compare = await screen.findByTestId("sheet-comparison");

    expect(compare.textContent).toContain("Не с чем сравнить: зона раздела не определена");
    expect(compare).not.toHaveTextContent("выберите её выше");
  });

  it("no_zone у строки вне разделов сметы: «строка вне разделов сметы», без «выберите её выше»", async () => {
    serveView(() => view({ state: "no_zone", section_chain_id: null }, { zone_chain: null }));
    renderSheet({}, ADMIN_USER);

    const compare = await screen.findByTestId("sheet-comparison");

    expect(compare).toHaveTextContent("Не с чем сравнить: строка вне разделов сметы");
    expect(compare).not.toHaveTextContent("выберите её выше");
    expect(compare).not.toHaveTextContent("зона раздела не определена");
  });

  it("сравнимая строка: раздела «Сравнение» с текстом «Не с чем сравнить» нет", async () => {
    serveView(() => view({ state: "comparable" }, { zone_chain: zoneChainFixture({ zone: "whole", zone_source: "rule", model_state: null }) }));
    renderSheet({}, ADMIN_USER);

    await screen.findByTestId("line-zone-block");

    expect(screen.queryByText(/Не с чем сравнить/)).not.toBeInTheDocument();
  });

  it("у member в блоке нет кнопок зон и ссылки на очередь", async () => {
    serveView(() => view({}, { zone_chain: zoneChainFixture({ zone: "whole", zone_source: "rule", model_state: null }) }));
    renderSheet({}, MEMBER_USER);

    const zone = await screen.findByTestId("line-zone-block");

    expect(within(zone).queryByRole("link")).not.toBeInTheDocument();
    expect(within(zone).queryByRole("button", { name: "Подземная" })).not.toBeInTheDocument();
    expect(zone).toHaveTextContent("Зону раздела меняет администратор.");
  });

  it("сохранение, ответ панели 500, панель закрыта и открыта снова: кнопки закрыты до успешного ответа, после него смена требует окна", async () => {
    const user = userEvent.setup();
    const decisions: string[] = [];
    let current = zoneChainFixture({ rows_contracts: 0, model_state: "none" });
    let decided = false;
    let panelOk = false;
    server.use(
      http.put("/api/v1/semantic/section-chains/:id/zone", async ({ request }) => {
        const { zone } = (await request.json()) as { zone: string };
        decisions.push(zone);
        current = zoneChainFixture({
          zone: zone as ZoneChainInfo["zone"],
          zone_source: "human",
          decided_at: "2026-11-19T12:00:00+00:00",
          model_state: null,
        });
        decided = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(LINE_PATH, () => {
        if (decided && !panelOk) return new HttpResponse(null, { status: 500 });
        return HttpResponse.json({ ...ourPriceLineViewFixture(), zone_chain: current });
      })
    );
    const names = ["Подземная", "Надземная", "Территория", "Весь объект"];
    const zoneBlock = () => screen.getByTestId("line-zone-block");
    // Как в приложении, кэш переживает закрытие панели (в тестовом клиенте gcTime = 0 его бы стёр).
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 300_000, staleTime: 0 } });
    const view = renderWithProviders(<LineSheet {...baseProps} />, { initialUser: ADMIN_USER, queryClient });
    const openWhere = async () => {
      const where = await screen.findByTestId("sheet-where");
      const toggle = within(where).getByRole("button", { name: SHEET_SECTION.where });
      if (toggle.getAttribute("aria-expanded") === "false") await user.click(toggle);
    };
    await openWhere();

    await user.click(within(zoneBlock()).getByRole("button", { name: "Подземная" }));
    await screen.findByTestId("zone-stale", undefined, { timeout: 8000 });
    expect(decisions).toEqual(["underground"]);

    view.rerender(<LineSheet {...baseProps} positionItemId={null} />);
    await waitFor(() => expect(screen.queryByTestId("line-zone-block")).not.toBeInTheDocument());
    view.rerender(<LineSheet {...baseProps} />);
    await screen.findByTestId("line-zone-block", undefined, { timeout: 8000 });
    await openWhere();
    await screen.findByTestId("zone-stale", undefined, { timeout: 8000 });
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument(), { timeout: 8000 });

    for (const name of names) {
      expect(within(zoneBlock()).getByRole("button", { name })).toBeDisabled();
    }
    await user.click(within(zoneBlock()).getByRole("button", { name: "Весь объект" }));
    expect(decisions).toEqual(["underground"]);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    panelOk = true;
    await user.click(within(zoneBlock()).getByRole("button", { name: "Обновить" }));
    await waitFor(() => expect(screen.queryByTestId("zone-stale")).not.toBeInTheDocument(), { timeout: 8000 });
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument(), { timeout: 8000 });
    expect(screen.getByTestId("zone-name")).toHaveTextContent("Подземная часть");

    await user.click(within(zoneBlock()).getByRole("button", { name: "Весь объект" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Подземная часть → Весь объект");
    expect(decisions).toEqual(["underground"]);
  });
});

describe("«Открыть в смете» из панели: адрес строится из положения панели", () => {
  function serveWork(line: OurPriceLine) {
    serveView(() => ({
      ...ourPriceLineViewFixture(),
      line,
      analogs: [ourPriceAnalogFixture({ analog_id: 8001, contract_id: 14 })],
      excluded: [excludedAnalogFixture({ analog_id: 8101, contract_id: 15 })],
    }));
  }
  const hrefOf = (testId: string) =>
    within(screen.getByTestId(testId)).getByRole("link", { name: /Открыть в смете/ }).getAttribute("href");

  it("«с НДС», ставка 22, ряд 3: ссылка аналога и исключённого несёт single, shown и ряд", async () => {
    serveWork(workLineFixture({ position_item_id: OUR_PRICE_LINE_ID }));
    renderSheet({ position: panelPosition({ vatMode: "own", seriesId: 3, adjust: true }), vatRate: "22" });
    await opened();
    const analog = await screen.findByTestId("analog-8001");
    fireEvent.click(within(analog).getByTestId("analog-head-8001"));
    const query = `vat_mode=single&single_rate=22&panel_vat=own&inflation_series_id=3&panel_series=3&panel_inflation=3&kp_line=${OUR_PRICE_LINE_ID}`;
    expect(within(analog).getByRole("link", { name: /Открыть в смете/ })).toHaveAttribute(
      "href",
      `/contracts/14/lines/8001?${query}`
    );
    fireEvent.click(screen.getByRole("button", { name: /Исключены \(/ }));
    expect(hrefOf("excluded-8101")).toBe(`/contracts/15/lines/8101?${query}`);
  });

  it("«без НДС» и без ряда (отказ приведения отдаёт seriesId = null): net и ни одного параметра ряда", async () => {
    serveWork(workLineFixture({ position_item_id: OUR_PRICE_LINE_ID }));
    renderSheet({ position: panelPosition(), vatRate: "22" });
    await opened();
    const analog = await screen.findByTestId("analog-8001");
    fireEvent.click(within(analog).getByTestId("analog-head-8001"));
    expect(within(analog).getByRole("link", { name: /Открыть в смете/ })).toHaveAttribute(
      "href",
      `/contracts/14/lines/8001?vat_mode=net&panel_vat=net&kp_line=${OUR_PRICE_LINE_ID}`
    );
  });

  it("строка без аналогов только с исключёнными (no_history_reason = excluded): ссылка у исключённого тоже", async () => {
    serveWork(
      workLineFixture({ position_item_id: OUR_PRICE_LINE_ID, work_rung: null, no_history_reason: "excluded" })
    );
    renderSheet({ position: panelPosition(), vatRate: null });
    await opened();
    const excluded = await screen.findByTestId("excluded-8101");
    expect(within(excluded).getByRole("link", { name: /Открыть в смете/ })).toHaveAttribute(
      "href",
      `/contracts/15/lines/8101?vat_mode=net&panel_vat=net&kp_line=${OUR_PRICE_LINE_ID}`
    );
  });
});

describe("панель: единая ставка, свой показанный кадр и «Открыть в смете» (A5.4-A5.6)", () => {
  /** Цена строки КП в показанном поле зависит от ставки запроса: 20 -> 1 200, 22 -> 1 220, без ставки -> 1 464. */
  const SHOWN_BY_RATE: Record<string, string> = { "20": "1200", "22": "1220" };
  const single = (singleRate: string, over: Partial<Parameters<typeof panelPosition>[0]> = {}) =>
    panelPosition({ vatMode: "single", singleRate, ...over });

  /** Приведение показанного ответа: ряд из запроса, имя «Ряд N» (нет ряда в запросе — ключа нет, номинал). */
  function inflationOf(search: URLSearchParams): Pick<OurPriceLineView, "inflation"> {
    const series = search.get("inflation_series_id");
    if (series === null) return {};
    return {
      inflation: {
        series_id: Number(series),
        series_name: `Ряд ${series}`,
        series_note: null,
        series_updated_at: null,
        target_month: "2026-03",
        has_forecast: false,
        used_years: [],
        sentence: `Цены приведены к марту 2026 по ряду «Ряд ${series}».`,
      },
    };
  }

  function workView(search: URLSearchParams, withInflation = false): OurPriceLineView {
    const rate = search.get("single_rate");
    const shown = rate === null ? "1464" : (SHOWN_BY_RATE[rate] ?? "1");
    return {
      ...ourPriceLineViewFixture({ singleRate: rate }),
      ...(withInflation ? inflationOf(search) : {}),
      line: workLineFixture({
        position_item_id: OUR_PRICE_LINE_ID,
        kp: { unit_price: pair("1000", shown), total: pair("100000.00", "146400.00") },
      }),
      analogs: [ourPriceAnalogFixture({ analog_id: 8001, contract_id: 14 })],
    };
  }

  function gateOf() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  const REFUSAL = {
    detail: { code: "missing_inflation_years", message: "В ряду нет значений за 2024 год.", missing_years: [2024] },
  };

  /** Запросы панели по порядку (адрес параметров); `hold` придерживает ответ на запрос, если вернёт промис. */
  function serveWork(
    hold: (search: URLSearchParams) => Promise<void> | null = () => null,
    refuseSeries?: string,
    withInflation = false
  ) {
    const asked: URLSearchParams[] = [];
    server.use(
      http.get(LINE_PATH, async ({ request }) => {
        const search = new URL(request.url).searchParams;
        asked.push(search);
        if (refuseSeries !== undefined && search.get("inflation_series_id") === refuseSeries) {
          return HttpResponse.json(REFUSAL, { status: 422 });
        }
        const held = hold(search);
        if (held !== null) await held;
        return HttpResponse.json(workView(search, withInflation));
      })
    );
    return asked;
  }

  const analogLink = () =>
    within(screen.getByTestId("analog-8001")).getByRole("link", { name: /Открыть в смете/, hidden: true });
  const linkParams = () => new URL(analogLink().getAttribute("href") ?? "", "http://x").searchParams;
  const kpPrice = () => screen.getByTestId("sheet-kp-price");
  const basis = () => screen.getByTestId("sheet-basis");

  it("A5.5: при «Единая 20 %» запросы панели несут single_rate=20, а при «Своя ставка» и «Без НДС» ставки в запросе нет", async () => {
    const asked = serveWork();
    const view = renderSheet({ position: single("20") });
    await screen.findByTestId("analog-8001");
    expect(asked.length).toBeGreaterThan(0);
    for (const search of asked) expect(search.get("single_rate")).toBe("20");

    asked.length = 0;
    view.rerender(<LineSheet {...baseProps} position={panelPosition({ vatMode: "net", singleRate: "20" })} />);
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    await screen.findByTestId("analog-8001");
    for (const search of asked) expect(search.has("single_rate")).toBe(false);
  });

  it("A5.4: «Единая 20 %» + ряд 1 → ряд 2, ответ панели — отказ, номинальный задержан: ссылка — с рядом 1 и ставкой 20; после — без ряда", async () => {
    const nominal = gateOf();
    let holding = false;
    const asked = serveWork(
      (search) => (holding && search.get("inflation_series_id") === null ? nominal.promise : null),
      "2"
    );
    const view = renderSheet({ position: single("20", { seriesId: 1, adjust: true }) });
    await screen.findByTestId("analog-8001");
    expect(linkParams().get("inflation_series_id")).toBe("1");
    expect(linkParams().get("single_rate")).toBe("20");

    holding = true;
    view.rerender(<LineSheet {...baseProps} position={single("20", { seriesId: 2, adjust: true })} />);
    // Отказ на ряд 2 пришёл, номинальный запрос ушёл и держится.
    await waitFor(() =>
      expect(asked.filter((s) => s.get("inflation_series_id") === null && s.get("single_rate") === "20")).toHaveLength(1)
    );
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    expect(linkParams().get("inflation_series_id")).toBe("1");
    expect(linkParams().get("single_rate")).toBe("20");
    // Возврат несёт выбор пользователя (ряд 2), пока страница строки открывается по показанному (ряд 1).
    expect(linkParams().get("panel_series")).toBe("2");
    expect(linkParams().get("panel_inflation")).toBe("2");

    nominal.release();
    await waitFor(() => expect(linkParams().has("inflation_series_id")).toBe(false));
    expect(linkParams().get("single_rate")).toBe("20");
    // После отказа выбор остаётся «Привести» с рядом 2: «Вернуться к панели» вернёт его, а страница — в номинале.
    expect(linkParams().get("panel_inflation")).toBe("2");
    expect(linkParams().get("panel_series")).toBe("2");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
  });

  it("A5.4а: та же обстановка (ряд 1 → ряд 2, отказ, номинальный задержан): обе подписи приведения называют ряд 1, как цифры; после отката подписей приведения нет", async () => {
    const nominal = gateOf();
    let holding = false;
    const asked = serveWork(
      (search) => (holding && search.get("inflation_series_id") === null ? nominal.promise : null),
      "2",
      true
    );
    const view = renderSheet({ position: single("20", { seriesId: 1, adjust: true }) });
    await screen.findByTestId("analog-8001");
    const caption = () => screen.getByTestId("panel-inflation-caption");
    const foot = () => screen.getByTestId("panel-foot-prices");
    expect(caption()).toHaveTextContent("приведены к марту 2026 по ряду «Ряд 1»");
    expect(foot()).toHaveTextContent("приведены к марту 2026 по ряду «Ряд 1»");

    holding = true;
    view.rerender(<LineSheet {...baseProps} position={single("20", { seriesId: 2, adjust: true })} />);
    await waitFor(() =>
      expect(asked.filter((s) => s.get("inflation_series_id") === null && s.get("single_rate") === "20")).toHaveLength(1)
    );
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();
    // Номинальный ответ задержан: цифры ряда 1 и обе подписи — ряда 1; ряд 2 нигде не назван.
    expect(linkParams().get("inflation_series_id")).toBe("1");
    expect(caption()).toHaveTextContent("«Ряд 1»");
    expect(foot()).toHaveTextContent("«Ряд 1»");
    expect(screen.getByTestId("line-sheet")).not.toHaveTextContent("Ряд 2");

    nominal.release();
    await waitFor(() => expect(linkParams().has("inflation_series_id")).toBe(false));
    // Откат на номинал: цифры без приведения — подписи над рядом нет, подпись в подвале это называет.
    expect(screen.queryByTestId("panel-inflation-caption")).not.toBeInTheDocument();
    expect(foot()).toHaveTextContent("без приведения");
    expect(screen.getByTestId("line-sheet")).not.toHaveTextContent("Ряд");
    expect(screen.queryByText("КП не приводится — он уже в ценах этапа")).not.toBeInTheDocument();
  });

  it("A5.5, критерий 5а: «Единая 20 %» → «Единая 22 %» (ответ задержан) → «Своя ставка» (задержан): под слоем прежние цифры с их подписью и ссылкой, и ни разу цифры одной ставки под подписью другой", async () => {
    const g22 = gateOf();
    const gOwn = gateOf();
    serveWork((search) => {
      if (search.get("single_rate") === "22") return g22.promise;
      if (search.get("single_rate") === null) return gOwn.promise;
      return null;
    });
    // Ответ без ставки придерживается только после первого показа: на старте идёт 20.
    const view = renderSheet({ position: single("20") });
    await screen.findByTestId("analog-8001");
    expect(basis()).toHaveTextContent("с НДС 20 % — единая ставка");
    expect(kpPrice()).toHaveTextContent("1 200");

    view.rerender(<LineSheet {...baseProps} position={single("22")} />);
    await waitFor(() => expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument());
    expect(basis()).toHaveTextContent("с НДС 20 % — единая ставка");
    expect(kpPrice()).toHaveTextContent("1 200");
    expect(linkParams().get("single_rate")).toBe("20");

    g22.release();
    await waitFor(() => expect(basis()).toHaveTextContent("с НДС 22 % — единая ставка"));
    expect(kpPrice()).toHaveTextContent("1 220");
    expect(linkParams().get("single_rate")).toBe("22");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();

    view.rerender(<LineSheet {...baseProps} position={panelPosition({ vatMode: "own", singleRate: "22" })} vatRate="22.00" />);
    await waitFor(() => expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument());
    expect(basis()).toHaveTextContent("с НДС 22 % — единая ставка");
    expect(kpPrice()).toHaveTextContent("1 220");

    gOwn.release();
    await waitFor(() => expect(basis()).toHaveTextContent("(договоры — по ставке КП)"));
    expect(kpPrice()).toHaveTextContent("1 464");
    expect(linkParams().get("vat_mode")).toBe("single");
    expect(linkParams().get("panel_vat")).toBe("own");
  });

  it("критерий 5а: ответ, пришедший не по порядку, поверх текущего положения не показывается", async () => {
    const g22 = gateOf();
    serveWork((search) => (search.get("single_rate") === "22" ? g22.promise : null));
    const view = renderSheet({ position: single("20") });
    await screen.findByTestId("analog-8001");
    view.rerender(<LineSheet {...baseProps} position={single("22")} />);
    await waitFor(() => expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument());
    view.rerender(<LineSheet {...baseProps} position={single("20")} />);
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    g22.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(basis()).toHaveTextContent("с НДС 20 % — единая ставка");
    expect(kpPrice()).toHaveTextContent("1 200");
    expect(linkParams().get("single_rate")).toBe("20");
  });

  it("A5.6: из «Единая 20 %» и ряда 2 «Открыть в смете» — single 20 и положение панели single / 20 / ряд 2", async () => {
    serveWork();
    renderSheet({ position: single("20", { seriesId: 2, adjust: true }), savedSingleRate: "20" });
    await screen.findByTestId("analog-8001");
    const params = linkParams();
    expect(params.get("vat_mode")).toBe("single");
    expect(params.get("single_rate")).toBe("20");
    expect(params.get("panel_vat")).toBe("single");
    expect(params.get("panel_rate")).toBe("20");
    expect(params.get("panel_series")).toBe("2");
    expect(params.get("inflation_series_id")).toBe("2");
  });

  it("A5.6: «Единая 20 % → Без НДС»: ссылка в net, а панель несёт сохранённую ставку 20", async () => {
    serveWork();
    renderSheet({ position: panelPosition({ vatMode: "net", singleRate: "20" }), savedSingleRate: "20" });
    await screen.findByTestId("analog-8001");
    const params = linkParams();
    expect(params.get("vat_mode")).toBe("net");
    expect(params.has("single_rate")).toBe(false);
    expect(params.get("panel_vat")).toBe("net");
    expect(params.get("panel_rate")).toBe("20");
  });
});


describe("панель: закреплённая шапка со сжатым выводом", () => {
  type Callback = (entries: Array<Partial<IntersectionObserverEntry>>) => void;

  it("пока блок вывода виден — в шапке одно наименование и «Закрыть»; ушёл за верх — сжатый вывод; вернулся — исчез", async () => {
    let notify: Callback | null = null;
    class ObserverStub {
      constructor(callback: Callback) {
        notify = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", ObserverStub);
    try {
      serveView(() => view({ to_lowest_pct: "8.2" }));
      renderSheet();
      await screen.findByTestId("panel-verdict");
      const stick = screen.getByTestId("sheet-stick");
      const closeButton = () => within(screen.getByTestId("line-sheet")).getByRole("button", { name: "Закрыть" });
      expect(closeButton()).toBeInTheDocument();
      expect(screen.queryByTestId("sheet-stick-verdict")).not.toBeInTheDocument();

      act(() => notify?.([{ isIntersecting: false, boundingClientRect: { top: -40 } as DOMRectReadOnly, rootBounds: null }]));
      const compact = await screen.findByTestId("sheet-stick-verdict");
      expect(compact).toHaveTextContent("+20,0 % к цели");
      expect(stick).toHaveAttribute("data-stuck", "true");
      // «Закрыть» видна и у сжатой шапки.
      expect(closeButton()).toBeInTheDocument();

      act(() => notify?.([{ isIntersecting: true, boundingClientRect: { top: 80 } as DOMRectReadOnly, rootBounds: null }]));
      await waitFor(() => expect(screen.queryByTestId("sheet-stick-verdict")).not.toBeInTheDocument());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("режим «Своё правило», ответ просмотра ещё грузится: сжатая шапка и полный вывод не показывают процент и сумму «к нашей цене»", async () => {
    let notify: Callback | null = null;
    class ObserverStub {
      constructor(callback: Callback) {
        notify = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", ObserverStub);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const asked: string[] = [];
      server.use(
        http.get(LINE_PATH, async ({ request }) => {
          asked.push(request.url);
          if (new URL(request.url).searchParams.has("ignore")) await gate;
          return HttpResponse.json({
            ...ourPriceLineViewFixture(),
            line: ourPriceLineFixture({
              to_lowest_pct: "8.2",
              params: [ourPriceParamFixture({ parameter_id: 11, name: "Тип остекления", value: "двойное", match: "required" })],
            }),
            rule: { catalog_ignored: [], preview: null },
          });
        })
      );
      renderSheet({}, { id: 1, email: "admin@example.test", role: "admin" });
      await screen.findByTestId("panel-verdict");
      const section = await screen.findByTestId("sheet-work-params");
      await userEvent.click(within(section).getByRole("checkbox"));
      await waitFor(() => expect(asked.some((u) => new URL(u).searchParams.has("ignore"))).toBe(true));
      // Плашка правила стоит вместо вывода уже на время загрузки ответа.
      expect(screen.getByTestId("rule-preview-banner")).toBeInTheDocument();

      act(() => notify?.([{ isIntersecting: false, boundingClientRect: { top: -40 } as DOMRectReadOnly, rootBounds: null }]));
      const compact = await screen.findByTestId("sheet-stick-verdict");
      expect(compact).not.toHaveTextContent("8,2");
      expect(compact).not.toHaveTextContent("%");
      expect(compact).not.toHaveTextContent("20 000");
      expect(screen.queryByTestId("panel-verdict-compact")).not.toBeInTheDocument();
      // Полный вывод в этом режиме тоже скрыт (дизайн §4.4): ни процента, ни «к нашей цене».
      expect(screen.queryByTestId("panel-verdict")).not.toBeInTheDocument();
      expect(screen.queryByTestId("sheet-to-ours")).not.toBeInTheDocument();
    } finally {
      release();
      vi.unstubAllGlobals();
    }
  });
});
