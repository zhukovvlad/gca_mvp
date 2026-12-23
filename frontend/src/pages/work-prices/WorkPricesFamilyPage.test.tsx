import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { handlerState } from "@/test/handlers";
import { holdRequests } from "@/test/hold";
import {
  sampleWorkPriceCard,
  sampleWorkPriceContexts,
  sampleWorkPriceContractsTab,
  sampleWorkPriceLines,
  sampleWorkPriceVariants,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { WorkPriceFamilyResponse } from "@/types/domain";

import WorkPricesFamilyPage from "./WorkPricesFamilyPage";

const BASE = "/api/v1/work-prices/families/:familyId";
const CONTEXTS = `${BASE}/variants/:variantId/contexts`;
const LINES = `${BASE}/contexts/:contextId/lines`;
const CONTRACTS = `${BASE}/contracts`;

function Probe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderCard(search = "", familyId = 701) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/work-prices/:familyId" element={<WorkPricesFamilyPage />} />
        <Route path="/work-prices" element={<div data-testid="list-stub" />} />
      </Routes>
      <Probe />
    </>,
    { initialRoute: `/work-prices/${familyId}${search}` }
  );
}

async function loaded() {
  await screen.findByTestId("price-plate");
}

function currentSearch(): URLSearchParams {
  const text = screen.getByTestId("location").textContent ?? "";
  return new URLSearchParams(text.includes("?") ? text.slice(text.indexOf("?")) : "");
}

function requests(part: string) {
  return handlerState.workPriceCardRequests.filter((r) => r.part === part);
}

function envelope(version: string) {
  return {
    pool_version: version,
    caption: sampleWorkPriceCard.caption,
    inflation: null,
    target_month: null,
    single_rate: null,
    rate_options: sampleWorkPriceCard.rate_options,
  };
}

function replyCard(patch: Partial<WorkPriceFamilyResponse>) {
  server.use(http.get(BASE, () => HttpResponse.json({ ...sampleWorkPriceCard, ...patch })));
}

function variantRow(id: number): HTMLElement {
  const row = screen.getAllByTestId("variant-row").find((r) => r.getAttribute("data-variant") === String(id));
  if (!row) throw new Error(`нет варианта ${id}`);
  return row;
}

async function openVariant(id: number) {
  await userEvent.click(variantRow(id));
  await screen.findByTestId("context-rows");
}

function contextRow(id: number): HTMLElement {
  const row = screen.getAllByTestId("context-row").find((r) => r.getAttribute("data-context") === String(id));
  if (!row) throw new Error(`нет контекста ${id}`);
  return row;
}

describe("«Цены работ»: карточка семьи", () => {
  describe("адрес и запрос", () => {
    it("вкладка по умолчанию — «Состав семьи»; tab=contracts открывает «Договоры»; в адресе только заданное", async () => {
      renderCard();
      await loaded();
      expect(screen.getByRole("tab", { name: /Состав семьи/ })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByTestId("composition-tab")).toBeInTheDocument();
      expect(screen.queryByTestId("contracts-tab")).not.toBeInTheDocument();
      expect(requests("contracts")).toHaveLength(0);

      await userEvent.click(screen.getByRole("tab", { name: /Договоры/ }));
      await screen.findByTestId("contracts-tab");
      await waitFor(() => expect(currentSearch().get("tab")).toBe("contracts"));
      await userEvent.click(screen.getByRole("tab", { name: /Состав семьи/ }));
      await waitFor(() => expect(currentSearch().has("tab")).toBe(false));
    });

    it("tab=contracts из адреса сразу открывает вкладку «Договоры»", async () => {
      renderCard("?tab=contracts");
      await screen.findByTestId("contracts-tab");
      expect(screen.getByRole("tab", { name: /Договоры/ })).toHaveAttribute("aria-selected", "true");
    });

    it("показ цен, фильтры и q из адреса уходят в запрос карточки; без ключей запрос без лишнего", async () => {
      renderCard(
        "?vat_mode=single&single_rate=22&inflation=adjust&series=2&target_month=2026-05" +
          "&work_types=1,none&zone=underground&rate_class=7&period_from=2025-01&period_to=2026-03&values=12:801,12:none&q=плит"
      );
      await loaded();
      const sent = requests("card").at(-1)!.params;
      expect(sent.get("vat_mode")).toBe("single");
      expect(sent.get("single_rate")).toBe("22");
      expect(sent.get("inflation_series_id")).toBe("2");
      expect(sent.get("target_month")).toBe("2026-05");
      expect(sent.get("work_types")).toBe("1,none");
      expect(sent.get("zone")).toBe("underground");
      expect(sent.get("rate_class_id")).toBe("7");
      expect(sent.get("period_from")).toBe("2025-01");
      expect(sent.get("period_to")).toBe("2026-03");
      expect(sent.get("values")).toBe("12:801,12:none");
      expect(sent.get("q")).toBe("плит");
    });

    it("фильтр состава действует на обе вкладки: те же параметры уходят и в «Договоры»", async () => {
      renderCard("?tab=contracts&values=12:801&zone=underground&vat_mode=own");
      await screen.findByTestId("contracts-tab");
      const sent = requests("contracts").at(-1)!.params;
      expect(sent.get("values")).toBe("12:801");
      expect(sent.get("zone")).toBe("underground");
      expect(sent.get("vat_mode")).toBe("own");
      expect(screen.getByTestId("contracts-lead")).toHaveTextContent("Учтён фильтр состава: толщина: 150 мм, зона: подземная");
      expect(screen.getByTestId("contracts-lead")).toHaveTextContent("отклонения без НДС");
    });

    it("мусор в адресе не уходит в запрос", async () => {
      renderCard("?work_types=abc&zone=moon&rate_class=x&period_from=2025-13&values=oops&q=п");
      await loaded();
      const sent = requests("card").at(-1)!.params;
      for (const key of ["work_types", "zone", "rate_class_id", "period_from", "values", "q"]) {
        expect(sent.has(key)).toBe(false);
      }
    });

    it("«Договоры» грузятся заранее — при наведении на вкладку", async () => {
      renderCard();
      await loaded();
      expect(requests("contracts")).toHaveLength(0);
      await userEvent.hover(screen.getByRole("tab", { name: /Договоры/ }));
      await waitFor(() => expect(requests("contracts")).toHaveLength(1));
      await userEvent.click(screen.getByRole("tab", { name: /Договоры/ }));
      await screen.findByTestId("contracts-tab");
    });
  });

  describe("шапка", () => {
    it("название семьи, «₽ за м³ · N договоров на M объектах, K подрядчиков · цены с – по»", async () => {
      renderCard();
      await loaded();
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Устройство плит перекрытий монолитных");
      const sub = screen.getByTestId("family-sub");
      expect(sub).toHaveTextContent("₽ за м³ · 7 договоров на 7 объектах, 5 подрядчиков · цены мар 2024 – июн 2026");
    });

    it("подписи цен — с сервера; без приведения — «без приведения»", async () => {
      renderCard();
      await loaded();
      expect(screen.getByTestId("prices-caption")).toHaveTextContent("Суммы показаны без НДС (нетто). · без приведения");
    });
  });

  describe("плита", () => {
    it("каждый вид — свой блок, общей медианы нет; три договора и больше — обычная цена, число договоров, подрядчиков, средняя половина", async () => {
      renderCard();
      await loaded();
      const blocks = screen.getAllByTestId("plate-type");
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toHaveAttribute("data-type", "1");
      expect(within(blocks[0]).getByText("Обычная цена, генподряд")).toBeInTheDocument();
      expect(within(blocks[0]).getByTestId("plate-value")).toHaveTextContent("9 800");
      expect(blocks[0]).toHaveTextContent("5 договоров, 3 подрядчика");
      expect(within(blocks[0]).getByTestId("plate-middle")).toHaveTextContent("9 100–10 400");
      // Вилка целиком неразрывна: перенос возможен только перед ней.
      expect(within(blocks[0]).getByTestId("plate-middle").className).toContain("whitespace-nowrap");
      expect(within(blocks[0]).getByTestId("plate-dominant")).toHaveTextContent("3 из 5 — ООО «Северный ряд»");
      // Общей цены по видам нет: «Обычная цена» — одна, у генподряда.
      expect(screen.getAllByText(/^Обычная цена,/)).toHaveLength(1);
    });

    it("меньше трёх договоров — диапазон строк и подпись «цены всех строк; обычная цена — от трёх договоров»", async () => {
      renderCard();
      await loaded();
      const block = screen.getAllByTestId("plate-type")[1];
      expect(block).toHaveAttribute("data-type", "2");
      expect(within(block).getByTestId("plate-value")).toHaveTextContent("7 200–8 100");
      expect(within(block).getByTestId("plate-range-caption")).toHaveTextContent(
        "2 договора, 8 строк — цены всех строк; обычная цена — от трёх договоров"
      );
      expect(within(block).queryByTestId("plate-middle")).not.toBeInTheDocument();
    });

    it("равные края вилки — одно число", async () => {
      const single = {
        ...sampleWorkPriceCard.types[1],
        low: "7500.00",
        high: "7500.00",
        contracts: 1,
        lines: 1,
        contract_prices: [],
      };
      replyCard({ types: [single] });
      renderCard();
      await loaded();
      expect(screen.getByTestId("plate-value")).toHaveTextContent(/^7\s?500\s?₽\/м³$/);
    });

    it("большой разброс помечен; без строк у семьи — «В истории нет строк этой семьи», при фильтре — «нет данных»", async () => {
      replyCard({ types: [{ ...sampleWorkPriceCard.types[0], homogeneous: false }] });
      const view = renderCard();
      await loaded();
      expect(screen.getByTestId("plate-spread")).toHaveTextContent("разброс большой: уточните параметры");
      view.unmount();

      replyCard({ types: [], cloud: [], variants: [], excluded: { total: 0, by_reason: {} } });
      renderCard();
      await loaded();
      expect(screen.getByTestId("plate-empty")).toHaveTextContent("В истории нет строк этой семьи");
    });

    it("зона строго: пусто — «Данных нет… Цены другой зоны сюда не подставляются»", async () => {
      replyCard({ types: [], cloud: [], variants: [] });
      renderCard("?zone=underground");
      await loaded();
      expect(screen.getByTestId("plate-empty")).toHaveTextContent("Цены другой зоны сюда не подставляются");
    });
  });

  describe("пустая выборка при заданном q", () => {
    it("сообщение с запросом и «Снять поиск» убирает q из адреса; карточка не падает", async () => {
      replyCard({ types: [], cloud: [], variants: [], excluded: { total: 0, by_reason: {} }, query_applied: true });
      renderCard("?work_types=3&q=плитки");
      await loaded();
      const note = screen.getByTestId("query-empty");
      expect(note).toHaveTextContent("В выбранных видах нет строк по запросу «плитки».");
      expect(screen.getByTestId("plate-empty")).toBeInTheDocument();
      await userEvent.click(within(note).getByRole("button", { name: "Снять поиск" }));
      await waitFor(() => expect(currentSearch().has("q")).toBe(false));
      expect(currentSearch().get("work_types")).toBe("3");
    });

    it("сервер q не применил или пусто из-за зоны — обычное пустое состояние, без сообщения о запросе", async () => {
      replyCard({ types: [], cloud: [], variants: [], query_applied: false });
      const view = renderCard("?work_types=3&q=плитки");
      await loaded();
      expect(screen.queryByTestId("query-empty")).not.toBeInTheDocument();
      view.unmount();
      replyCard({ types: [], cloud: [], variants: [], query_applied: true });
      renderCard("?zone=underground&q=плитки");
      await loaded();
      expect(screen.queryByTestId("query-empty")).not.toBeInTheDocument();
    });

    it("без q сообщения нет", async () => {
      replyCard({ types: [], cloud: [], variants: [] });
      renderCard("?work_types=3");
      await loaded();
      expect(screen.queryByTestId("query-empty")).not.toBeInTheDocument();
    });
  });

  describe("облако", () => {
    it("точка на пару «контекст × договор», цвет вида; полоса и пунктир обычной цены; далёкая точка подписана выноской", async () => {
      renderCard();
      await loaded();
      const points = screen.getAllByTestId("cloud-point");
      expect(points).toHaveLength(sampleWorkPriceCard.cloud.length);
      expect(points[0].style.fill).toMatch(/var\(--work-type-[12]\)/);
      // Полоса и пунктир — только у вида с обычной ценой.
      expect(screen.getAllByTestId("cloud-band")).toHaveLength(1);
      expect(screen.getAllByTestId("cloud-median")).toHaveLength(1);
      // 3,5 к обычной цене: «в 4 раза выше медианы», объект договора под ней.
      const callout = screen.getByTestId("cloud-callout");
      expect(callout).toHaveTextContent("в 4 раза выше медианы");
      expect(callout).toHaveTextContent("«Квартал «Озёрный», корпус 1»");
    });

    it("нажатие по точке открывает «Состав»: вариант, контекст и его строки смет", async () => {
      renderCard("?tab=contracts");
      await screen.findByTestId("contracts-tab");
      const point = screen
        .getAllByTestId("cloud-point")
        .find((p) => p.getAttribute("data-context") === "504" && p.getAttribute("data-contract") === "11")!;
      fireEvent.click(point);
      await screen.findByTestId("composition-tab");
      await waitFor(() => expect(currentSearch().has("tab")).toBe(false));
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "true");
      expect(await screen.findByTestId("estimate-lines")).toHaveTextContent("1 строка сметы в контексте «Плита покрытия технического этажа»");
      expect(contextRow(504)).toHaveAttribute("aria-expanded", "true");
    });
  });

  describe("«Не вошли в цены»", () => {
    it("строка «Не вошли в цены: N строк» и раскрытие с причинами словами, частые первыми", async () => {
      renderCard();
      await loaded();
      const block = screen.getByTestId("excluded-lines");
      expect(block).toHaveTextContent("Не вошли в цены: 14 строк");
      expect(screen.queryByTestId("excluded-reason")).not.toBeInTheDocument();
      await userEvent.click(within(block).getByRole("button", { name: /Не вошли в цены/ }));
      const reasons = await screen.findAllByTestId("excluded-reason");
      expect(reasons.map((r) => r.textContent)).toEqual(["6комплект или ставка", "5нет единицы", "3архивный контекст"]);
    });

    it("все причины названы словами; без потерь блока нет", async () => {
      replyCard({
        excluded: {
          total: 13,
          by_reason: {
            price_error: 1,
            lump: 1,
            no_vat_base: 1,
            no_unit: 1,
            below_min: 1,
            chapter: 1,
            no_variant: 1,
            archived: 1,
            system: 1,
            no_price: 1,
            no_weight: 1,
            no_chain: 2,
          },
        },
      });
      const view = renderCard();
      await loaded();
      await userEvent.click(screen.getByRole("button", { name: /Не вошли в цены/ }));
      const text = (await screen.findAllByTestId("excluded-reason")).map((r) => r.textContent ?? "").join("|");
      for (const word of [
        "отмечена ошибка цены",
        "комплект или ставка",
        "нет базы НДС",
        "нет единицы",
        "цена меньше 1 ₽",
        "глава сметы",
        "контекст без варианта",
        "архивный контекст",
        "система",
        "нет цены",
        "нет объёма",
        "нет раздела",
      ]) {
        expect(text).toContain(word);
      }
      view.unmount();

      replyCard({ excluded: { total: 0, by_reason: {} } });
      renderCard();
      await loaded();
      expect(screen.queryByTestId("excluded-lines")).not.toBeInTheDocument();
    });
  });

  describe("фильтры", () => {
    it("вид договора: все виды справочника с числом договоров, вид без договоров выключен; выбор пишется в адрес и в запрос", async () => {
      renderCard();
      await loaded();
      await userEvent.click(screen.getByTestId("filter-types"));
      const menu = await screen.findByTestId("filter-types-menu");
      expect(within(menu).getByRole("checkbox", { name: /^Генподряд/ })).toBeChecked();
      expect(within(menu).getByRole("checkbox", { name: /^Отделка/ })).toBeChecked();
      const off = within(menu).getByRole("checkbox", { name: /^Инженерные системы/ });
      expect(off).toHaveAttribute("aria-disabled", "true");
      expect(menu).toHaveTextContent("договоров нет");
      expect(menu).toHaveTextContent("5 договоров");

      await userEvent.click(within(menu).getByRole("checkbox", { name: /^Отделка/ }));
      await waitFor(() => expect(currentSearch().get("work_types")).toBe("1"));
      await waitFor(() => expect(requests("card").at(-1)!.params.get("work_types")).toBe("1"));
      expect(screen.getByTestId("filter-types")).toHaveTextContent("генподряд");

      // Последний выбранный вид не снимается.
      await userEvent.click(within(await screen.findByTestId("filter-types-menu")).getByRole("checkbox", { name: /^Генподряд/ }));
      expect(currentSearch().get("work_types")).toBe("1");
      // Возврат ко всем видам снимает ключ.
      await userEvent.click(within(screen.getByTestId("filter-types-menu")).getByRole("checkbox", { name: /^Отделка/ }));
      await waitFor(() => expect(currentSearch().has("work_types")).toBe(false));
    });

    it("«Вид не указан» — отдельная строка вида, серый цвет", async () => {
      replyCard({
        filters: {
          ...sampleWorkPriceCard.filters,
          work_types: [...sampleWorkPriceCard.filters.work_types, { key: "none", title: "Вид не указан", count: 1 }],
        },
      });
      renderCard();
      await loaded();
      await userEvent.click(screen.getByTestId("filter-types"));
      const menu = await screen.findByTestId("filter-types-menu");
      expect(within(menu).getByRole("checkbox", { name: /^Вид не указан/ })).toBeChecked();
    });

    it("зона, класс и период пишутся в адрес", async () => {
      renderCard();
      await loaded();
      await userEvent.click(screen.getByTestId("filter-zone"));
      await userEvent.click(await within(await screen.findByTestId("filter-zone-menu")).findByRole("option", { name: /Подземная/ }));
      await waitFor(() => expect(currentSearch().get("zone")).toBe("underground"));
      await waitFor(() => expect(requests("card").at(-1)!.params.get("zone")).toBe("underground"));

      await userEvent.click(screen.getByTestId("filter-class"));
      await userEvent.click(await within(await screen.findByTestId("filter-class-menu")).findByRole("option", { name: /Комфорт/ }));
      await waitFor(() => expect(currentSearch().get("rate_class")).toBe("7"));
      expect(requests("card").at(-1)!.params.get("rate_class_id")).toBe("7");

      await userEvent.click(screen.getByTestId("filter-period"));
      const menu = await screen.findByTestId("filter-period-menu");
      fireEvent.change(within(menu).getByLabelText("С месяца"), { target: { value: "2025-02" } });
      await waitFor(() => expect(currentSearch().get("period_from")).toBe("2025-02"));
    });

    it("фасеты: значения с числом строк, «не уточнено» — отдельно, конфликт не выбирается; выбор пишется в адрес", async () => {
      renderCard();
      await loaded();
      const row = screen.getByTestId("facet-row");
      expect(within(row).getByRole("button", { name: "все" })).toHaveAttribute("aria-pressed", "true");
      expect(within(row).getByRole("button", { name: /^150\u00a0мм/ })).toHaveTextContent("34");
      expect(within(row).getByRole("button", { name: /не уточнено/ })).toHaveTextContent("5");
      expect(within(row).getByTestId("facet-conflict")).toHaveTextContent("конфликт 1");

      await userEvent.click(within(row).getByRole("button", { name: /^150\u00a0мм/ }));
      await waitFor(() => expect(currentSearch().get("values")).toBe("12:801"));
      await userEvent.click(within(row).getByRole("button", { name: /^200\u00a0мм/ }));
      await waitFor(() => expect(currentSearch().get("values")).toBe("12:801,12:802"));
      await userEvent.click(within(row).getByRole("button", { name: /не уточнено/ }));
      await waitFor(() => expect(currentSearch().get("values")).toBe("12:801,12:802,12:none"));
      expect(requests("card").at(-1)!.params.get("values")).toBe("12:801,12:802,12:none");
      await userEvent.click(within(row).getByRole("button", { name: "все" }));
      await waitFor(() => expect(currentSearch().has("values")).toBe(false));
    });
  });

  describe("фасеты: порядок и свёртка длинного списка", () => {
    function facetCard(count: number) {
      // B100 — меньше всех строк, но первым по алфавиту; порядок должен идти по числу строк.
      const values = Array.from({ length: count }, (_, i) => ({
        key: String(900 + i),
        value_id: 900 + i,
        text: i === count - 1 ? "B100" : `B${20 + i}`,
        lines: 1000 - i * 10,
      }));
      replyCard({
        filters: {
          ...sampleWorkPriceCard.filters,
          facets: [
            {
              parameter_id: 12,
              name: "Класс бетона",
              values: [...values, { key: "none", value_id: null, text: null, lines: 7 }],
            },
          ],
        },
      });
    }

    it("значения идут по убыванию числа строк, а не по алфавиту; «не уточнено» последним", async () => {
      facetCard(3);
      renderCard();
      await loaded();
      const row = screen.getByTestId("facet-row");
      const names = within(row)
        .getAllByRole("button")
        .map((b) => b.textContent?.replace(/\s+/g, " ").trim());
      expect(names).toEqual(["все", "B20 1 000", "B21 990", "B100 980", "не уточнено 7"]);
    });

    it("длинный список показывает первые 14 значений и «ещё N»; выбранное из свёрнутой части видно всегда", async () => {
      facetCard(17);
      renderCard("?values=12:916");
      await loaded();
      const row = screen.getByTestId("facet-row");
      // 14 первых + выбранное 917-е значение (B100, индекс 16 → ключ 916) из свёрнутой части.
      expect(within(row).getAllByRole("button", { name: /^B/ })).toHaveLength(15);
      expect(within(row).getByRole("button", { name: /^B100/ })).toHaveAttribute("aria-pressed", "true");
      expect(within(row).queryByRole("button", { name: /^B34/ })).not.toBeInTheDocument();
      const more = within(row).getByTestId("facet-more");
      expect(more).toHaveTextContent("ещё 2");
      await userEvent.click(more);
      expect(within(row).getAllByRole("button", { name: /^B/ })).toHaveLength(17);
      await userEvent.click(within(row).getByTestId("facet-more"));
      expect(within(row).getAllByRole("button", { name: /^B/ })).toHaveLength(15);
    });
  });

  describe("варианты", () => {
    it("варианты с одним договором свёрнуты строкой «Ещё N вариантов…», по нажатию показываются и сворачиваются обратно", async () => {
      renderCard();
      await loaded();
      expect(screen.getAllByTestId("variant-row").map((r) => r.getAttribute("data-variant"))).toEqual(["801", "802", "805"]);
      const more = screen.getByTestId("singles-more");
      expect(more).toHaveTextContent("Ещё 2 варианта…");
      await userEvent.click(more);
      expect(screen.getAllByTestId("variant-row").map((r) => r.getAttribute("data-variant"))).toEqual([
        "801",
        "802",
        "803",
        "804",
        "805",
      ]);
      expect(screen.queryByTestId("singles-more")).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId("singles-less"));
      expect(screen.getAllByTestId("variant-row")).toHaveLength(3);
    });

    it("в группе «не уточнено» варианты с одним договором тоже свёрнуты своей строкой и раскрываются отдельно", async () => {
      const base = sampleWorkPriceVariants.find((v) => v.variant_id === 805)!;
      const single = (id: number) => ({
        ...base,
        variant_id: id,
        contracts: 1,
        lines: 1,
        single_contract: true,
        types: [{ ...base.types[0], contract_prices: base.types[0].contract_prices.slice(0, 1) }],
      });
      replyCard({ variants: [...sampleWorkPriceVariants, single(806), single(807), single(808)] });
      renderCard();
      await loaded();
      const ids = () => screen.getAllByTestId("variant-row").map((r) => r.getAttribute("data-variant"));
      expect(ids()).toEqual(["801", "802", "805"]);
      const more = screen.getByTestId("unspecified-singles-more");
      expect(more).toHaveTextContent("Ещё 3 варианта…");
      // Свёртка основной группы не затронута.
      expect(screen.getByTestId("singles-more")).toHaveTextContent("Ещё 2 варианта…");
      await userEvent.click(more);
      expect(ids()).toEqual(["801", "802", "805", "806", "807", "808"]);
      expect(screen.queryByTestId("unspecified-singles-more")).not.toBeInTheDocument();
      expect(screen.getByTestId("singles-more")).toBeInTheDocument();
      await userEvent.click(screen.getByTestId("unspecified-singles-less"));
      expect(ids()).toEqual(["801", "802", "805"]);
    });

    it("шапка шкалы подписывает несколько рисок общей оси, в строках — линии сетки на тех же отметках", async () => {
      renderCard();
      await loaded();
      const head = screen.getAllByText(/тыс$|^\d/, { selector: "span.absolute" });
      expect(head.length).toBeGreaterThanOrEqual(3);
      const lines = within(variantRow(801)).getByTestId("mini-axis").querySelectorAll("i");
      expect(lines.length).toBe(head.length);
    });

    it("варианты с неуточнёнными параметрами — отдельной группой ниже", async () => {
      renderCard();
      await loaded();
      const group = screen.getByTestId("group-unspecified");
      expect(group).toHaveTextContent("Уточнены не все главные параметры");
      const rows = screen.getAllByTestId("variant-row");
      const last = rows[rows.length - 1];
      expect(last).toHaveAttribute("data-variant", "805");
      expect(group.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(group.compareDocumentPosition(rows[0]) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
      expect(last).toHaveTextContent("Главные параметры не уточнены");
    });

    it("строка варианта: значения параметров с единицей, цена по видам (обычная или вилка), «N договоров, M строк»", async () => {
      renderCard();
      await loaded();
      const first = variantRow(801);
      expect(first).toHaveTextContent("150 мм");
      expect(within(first).getByTestId("variant-usual")).toHaveTextContent("9 800");
      expect(within(first).getByTestId("variant-range")).toHaveTextContent("7 200–8 100");
      expect(first).toHaveTextContent("4 договора");
      expect(first).toHaveTextContent("34 строки");
      expect(within(first).getByTestId("mini-axis")).toBeInTheDocument();
      expect(within(variantRow(805)).getByTestId("variant-range")).toBeInTheDocument();
    });

    it("порядок «дешевле» ставит вариант с меньшей ценой выше; «больше договоров» — по числу договоров", async () => {
      renderCard();
      await loaded();
      await userEvent.click(screen.getByTestId("singles-more"));
      await userEvent.click(screen.getByRole("button", { name: "дешевле" }));
      // Вариант 801: меньшая из цен видов (вилка отделки от 7 200), 805 — 8 800 в unspecified-группе внизу.
      expect(screen.getAllByTestId("variant-row").map((r) => r.getAttribute("data-variant"))).toEqual([
        "801",
        "802",
        "803",
        "804",
        "805",
      ]);
      await userEvent.click(screen.getByRole("button", { name: "больше договоров" }));
      expect(screen.getAllByTestId("variant-row")[0]).toHaveAttribute("data-variant", "801");
    });
  });

  describe("раскрытия в три ступени", () => {
    it("вариант → контексты → строки смет; каждая ступень грузится по требованию", async () => {
      renderCard();
      await loaded();
      expect(requests("contexts")).toHaveLength(0);
      expect(requests("lines")).toHaveLength(0);

      await openVariant(801);
      expect(requests("contexts")).toHaveLength(1);
      expect(requests("contexts")[0].id).toBe(801);
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "true");
      const rows = screen.getAllByTestId("context-row");
      expect(rows.map((r) => r.getAttribute("data-context"))).toEqual(["501", "501", "504"]);
      expect(contextRow(504)).toHaveTextContent("Плита покрытия технического этажа");
      expect(contextRow(504)).toHaveTextContent("раздел не указан");
      expect(screen.getAllByTestId("context-row")[0]).toHaveTextContent("Подземная");
      expect(screen.getAllByTestId("context-row")[0]).toHaveTextContent("ООО «Северный ряд» · ГП-11/24 · мар 2024");
      expect(requests("lines")).toHaveLength(0);

      await userEvent.click(contextRow(501));
      const sheet = await screen.findByTestId("estimate-lines");
      expect(requests("lines")).toHaveLength(1);
      expect(requests("lines")[0].id).toBe(501);
      expect(sheet).toHaveTextContent("2 строки сметы в контексте «Плита перекрытия, бетон B25, 150 мм», от дешёвой к дорогой");
      const lines = within(sheet).getAllByTestId("estimate-line");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toHaveTextContent("Устройство плиты перекрытия толщиной 150 мм");
      expect(lines[0]).toHaveTextContent("Квартал «Озёрный», корпус 1");
      expect(lines[0]).toHaveTextContent("Монолитные работы");
      expect(lines[0]).toHaveTextContent("120,5 м³");
      expect(lines[0]).toHaveTextContent("8 900");

      // Повторное нажатие сворачивает контекст, вариант остаётся раскрытым.
      await userEvent.click(contextRow(501));
      await waitFor(() => expect(screen.queryByTestId("estimate-lines")).not.toBeInTheDocument());
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "true");
      await userEvent.click(variantRow(801));
      await waitFor(() => expect(screen.queryByTestId("context-rows")).not.toBeInTheDocument());
    });

    it("запрос раскрытия несёт те же показ цен и выбор, что карточка", async () => {
      renderCard("?vat_mode=own&values=12:801");
      await loaded();
      await openVariant(801);
      await userEvent.click(contextRow(501));
      await screen.findByTestId("estimate-lines");
      for (const part of ["contexts", "lines"]) {
        const sent = requests(part)[0].params;
        expect(sent.get("vat_mode")).toBe("own");
        expect(sent.get("values")).toBe("12:801");
      }
    });

    it("далёкая цена контекста помечена «в N раза выше медианы»; обычная — без пометки", async () => {
      renderCard();
      await loaded();
      await openVariant(801);
      expect(within(contextRow(504)).getByTestId("context-far")).toHaveTextContent("в 3,5 раза выше медианы");
      expect(within(contextRow(501)).queryByTestId("context-far")).not.toBeInTheDocument();
    });
  });

  describe("версия пула", () => {
    it("одно раскрытие согласно, другое — нет: пересогласования всё равно ограничены, пометка у несогласной части остаётся", async () => {
      let cardCalls = 0;
      let foreign = 0;
      server.use(
        http.get(BASE, () => {
          cardCalls += 1;
          return HttpResponse.json({ ...sampleWorkPriceCard, pool_version: `card-${cardCalls}` });
        }),
        http.get(CONTEXTS, ({ params }) => {
          const variant = Number(params.variantId);
          // 801 читает тот же снимок, что и карточка; 802 — всегда следующий (записи идут подряд).
          foreign += variant === 802 ? 1 : 0;
          const version = variant === 802 ? `foreign-${foreign}` : `card-${cardCalls}`;
          return HttpResponse.json({ ...envelope(version), contexts: sampleWorkPriceContexts[variant] ?? [] });
        })
      );
      renderCard();
      await loaded();
      await openVariant(801);
      await userEvent.click(variantRow(802));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(cardCalls).toBeLessThanOrEqual(4);
      expect(within(screen.getAllByTestId("context-rows").at(-1) as HTMLElement).getByRole("alert")).toHaveTextContent(
        "Данные раздела изменились"
      );
    });

    function poolSequence(options: { cardVersions?: string[]; card2?: Partial<WorkPriceFamilyResponse> }) {
      const calls = { card: 0 };
      const versions = options.cardVersions ?? ["pool-v1", "pool-v2"];
      // Раскрытия и вкладка отвечают меткой, которой сервер ответил на последний запрос карточки.
      const current = () => versions[Math.min(Math.max(calls.card - 1, 0), versions.length - 1)];
      server.use(
        http.get(BASE, () => {
          const version = versions[Math.min(calls.card, versions.length - 1)];
          const second = calls.card >= 1;
          calls.card += 1;
          return HttpResponse.json({ ...sampleWorkPriceCard, ...(second ? options.card2 : {}), pool_version: version });
        }),
        http.get(CONTEXTS, ({ params }) =>
          HttpResponse.json({ ...envelope(current()), contexts: sampleWorkPriceContexts[Number(params.variantId)] ?? [] })
        ),
        http.get(LINES, ({ params }) =>
          HttpResponse.json({ ...envelope(current()), lines: sampleWorkPriceLines[Number(params.contextId)] ?? [] })
        )
      );
      return calls;
    }

    it("ответ раскрытия с другой версией: карточка, раскрытие перезапрашиваются разом, цикла нет", async () => {
      const calls = poolSequence({});
      let contextCalls = 0;
      server.use(
        http.get(CONTEXTS, ({ params }) => {
          contextCalls += 1;
          return HttpResponse.json({ ...envelope("pool-v2"), contexts: sampleWorkPriceContexts[Number(params.variantId)] ?? [] });
        })
      );
      renderCard();
      await loaded();
      await openVariant(801);
      await waitFor(() => expect(calls.card).toBe(2));
      await waitFor(() => expect(contextCalls).toBeGreaterThanOrEqual(2));
      await new Promise((resolve) => setTimeout(resolve, 150));
      // Метка совпала с меткой карточки: дальше перезапросов нет.
      expect(calls.card).toBe(2);
      const contextsDone = contextCalls;
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(contextCalls).toBe(contextsDone);
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "true");
    });

    it("пока идёт перезапрос по версии, прежние цифры видны под RecalcOverlay, без Skeleton", async () => {
      let calls = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.use(
        http.get(BASE, async () => {
          calls += 1;
          if (calls >= 2) await gate;
          return HttpResponse.json({ ...sampleWorkPriceCard, pool_version: calls >= 2 ? "pool-v2" : "pool-v1" });
        }),
        http.get(CONTEXTS, () => HttpResponse.json({ ...envelope("pool-v2"), contexts: sampleWorkPriceContexts[801] }))
      );
      renderCard();
      await loaded();
      await openVariant(801);
      const overlay = await screen.findByTestId("recalc-overlay");
      expect(overlay).toHaveTextContent("Пересчитываем карточку…");
      expect(screen.getAllByTestId("plate-value")[0]).toHaveTextContent("9 800");
      expect(screen.queryByTestId("card-skeleton")).not.toBeInTheDocument();
      release();
      await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    });

    it("404 not_in_pool чужой версии на раскрытии: карточка перезапрошена; контекст, которого в пуле нет, свёрнут с пометкой", async () => {
      const calls = poolSequence({});
      server.use(
        http.get(LINES, () =>
          HttpResponse.json(
            { detail: { code: "not_in_pool", message: "Контекста 504 нет в текущей версии данных.", pool_version: "pool-v2" } },
            { status: 404 }
          )
        )
      );
      renderCard();
      await loaded();
      await openVariant(801);
      await userEvent.click(contextRow(504));
      await screen.findByTestId("vanished-note");
      expect(screen.getByTestId("vanished-note")).toHaveTextContent("Контекст изменился, состав обновлён");
      expect(screen.queryByTestId("estimate-lines")).not.toBeInTheDocument();
      expect(contextRow(504)).toHaveAttribute("aria-expanded", "false");
      // Вариант остаётся раскрытым, контекст 501 цел.
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "true");
      expect(calls.card).toBe(2);
    });

    it("контекст, которого нет в новом ответе контекстов, сворачивается с пометкой; снять пометку — раскрыть что-то ещё", async () => {
      const calls = poolSequence({});
      let contextCalls = 0;
      server.use(
        http.get(CONTEXTS, () => {
          contextCalls += 1;
          // После смены версии контекста 504 в варианте больше нет.
          const list = contextCalls === 1 ? sampleWorkPriceContexts[801] : sampleWorkPriceContexts[801].filter((c) => c.context_id !== 504);
          return HttpResponse.json({ ...envelope(contextCalls === 1 ? "pool-v1" : "pool-v2"), contexts: list });
        }),
        http.get(LINES, ({ params }) => HttpResponse.json({ ...envelope("pool-v2"), lines: sampleWorkPriceLines[Number(params.contextId)] ?? [] }))
      );
      renderCard();
      await loaded();
      await openVariant(801);
      await userEvent.click(contextRow(504));
      await screen.findByTestId("vanished-note");
      expect(calls.card).toBe(2);
      expect(screen.queryByText("Плита покрытия технического этажа")).not.toBeInTheDocument();
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "true");
      await userEvent.click(contextRow(501));
      await waitFor(() => expect(screen.queryByTestId("vanished-note")).not.toBeInTheDocument());
    });

    it("вариант, которого нет в новой карточке, сворачивается с пометкой", async () => {
      poolSequence({ card2: { variants: sampleWorkPriceCard.variants.filter((v) => v.variant_id !== 801) } });
      server.use(
        http.get(CONTEXTS, ({ params }) =>
          HttpResponse.json({ ...envelope("pool-v2"), contexts: sampleWorkPriceContexts[Number(params.variantId)] ?? [] })
        )
      );
      renderCard();
      await loaded();
      await openVariant(801);
      await screen.findByTestId("vanished-note");
      expect(screen.queryByTestId("context-rows")).not.toBeInTheDocument();
      expect(screen.queryAllByTestId("variant-row").some((r) => r.getAttribute("data-variant") === "801")).toBe(false);
    });

    it("404 not_in_pool с меткой самой карточки — раскрытие варианта свёрнуто без перезапроса карточки", async () => {
      server.use(
        http.get(CONTEXTS, () =>
          HttpResponse.json(
            { detail: { code: "not_in_pool", message: "Варианта 801 нет в текущей версии данных.", pool_version: "pool-v1" } },
            { status: 404 }
          )
        )
      );
      renderCard();
      await loaded();
      await userEvent.click(variantRow(801));
      await screen.findByTestId("vanished-note");
      expect(variantRow(801)).toHaveAttribute("aria-expanded", "false");
      expect(requests("card")).toHaveLength(1);
    });

    it("раскрытие снова и снова с чужой меткой: два пересогласования, затем «Данные раздела изменились…» в раскрытии", async () => {
      let cardCalls = 0;
      let contextCalls = 0;
      server.use(
        http.get(BASE, () => {
          cardCalls += 1;
          return HttpResponse.json({ ...sampleWorkPriceCard, pool_version: `card-${cardCalls}` });
        }),
        http.get(CONTEXTS, ({ params }) => {
          contextCalls += 1;
          return HttpResponse.json({
            ...envelope(`part-${contextCalls}`),
            contexts: sampleWorkPriceContexts[Number(params.variantId)] ?? [],
          });
        })
      );
      renderCard();
      await loaded();
      await openVariant(801);
      const rows = screen.getByTestId("context-rows");
      await waitFor(() =>
        expect(within(rows).getByRole("alert")).toHaveTextContent("Данные раздела изменились во время загрузки — обновите страницу.")
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(cardCalls).toBe(3);
      expect(screen.queryAllByTestId("context-row")).toHaveLength(0);
    });

    it("вкладка «Договоры» с другой версией пула тоже перезапрашивает карточку", async () => {
      const calls = poolSequence({});
      server.use(
        http.get(CONTRACTS, () => HttpResponse.json({ ...envelope("pool-v2"), ...sampleWorkPriceContractsTab }))
      );
      renderCard("?tab=contracts");
      await screen.findByTestId("contract-row", {}, { timeout: 3000 }).catch(() => undefined);
      await waitFor(() => expect(calls.card).toBe(2));
    });
  });

  describe("вкладка «Договоры»", () => {
    it("договор строкой: объект, полоса отклонения, процент со знаком, общие варианты; «сравнивать рано» — одной строкой внизу", async () => {
      renderCard("?tab=contracts");
      const rows = await screen.findAllByTestId("contract-row");
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent("Квартал «Озёрный», корпус 1");
      expect(within(rows[0]).getByTestId("contract-deviation")).toHaveTextContent("−12 %");
      expect(within(rows[1]).getByTestId("contract-deviation")).toHaveTextContent("+18 %");
      expect(rows[0]).toHaveTextContent("4");
      expect(rows[0]).toHaveAttribute("title", expect.stringContaining("ООО «Северный ряд»"));
      const early = screen.getByTestId("contracts-early");
      expect(early).toHaveTextContent("Сравнивать рано, меньше трёх общих вариантов:");
      expect(early).toHaveTextContent("Дом на набережной (+4 % в 2 вариантах)");
      expect(early).toHaveTextContent("Школа в Липовой роще (общих нет)");
      expect(screen.getByTestId("contracts-lead")).toHaveTextContent(
        "Дороже или дешевле других договоров того же вида в тех же вариантах работ"
      );
    });

    it("отклонения без НДС при любом режиме НДС и после приведения — подпись говорит; без фильтров фразы о составе нет", async () => {
      renderCard("?tab=contracts");
      await screen.findAllByTestId("contract-row");
      expect(screen.getByTestId("contracts-lead")).not.toHaveTextContent("Учтён фильтр состава");
      expect(screen.getByTestId("contracts-lead")).not.toHaveTextContent("отклонения без НДС");
    });
  });

  describe("загрузка и ошибки", () => {
    it("первая загрузка — Skeleton на месте плиты, вкладок и строк; потом карточка", async () => {
      const held = holdRequests("get", BASE);
      renderCard();
      expect(await screen.findByTestId("card-skeleton")).toBeInTheDocument();
      expect(screen.queryByTestId("price-plate")).not.toBeInTheDocument();
      held.release();
      await loaded();
      expect(screen.queryByTestId("card-skeleton")).not.toBeInTheDocument();
    });

    it("смена фильтра держит прежнюю карточку под RecalcOverlay, без Skeleton", async () => {
      renderCard();
      await loaded();
      const held = holdRequests("get", BASE);
      await userEvent.click(screen.getByTestId("filter-zone"));
      await userEvent.click(await within(await screen.findByTestId("filter-zone-menu")).findByRole("option", { name: /Подземная/ }));
      await screen.findByTestId("recalc-overlay");
      expect(screen.getAllByTestId("plate-value")[0]).toBeInTheDocument();
      expect(screen.queryByTestId("card-skeleton")).not.toBeInTheDocument();
      held.release();
      await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    });

    it("404 family_not_found — экран «Семья не найдена» со ссылкой на список", async () => {
      renderCard("", 999);
      expect(await screen.findByTestId("family-not-found")).toHaveTextContent("Семья не найдена");
      expect(screen.getByRole("link", { name: /К списку/ })).toHaveAttribute("href", "/work-prices");
    });

    it("номер семьи не число — тот же экран, запроса нет", async () => {
      renderWithProviders(
        <Routes>
          <Route path="/work-prices/:familyId" element={<WorkPricesFamilyPage />} />
        </Routes>,
        { initialRoute: "/work-prices/abc" }
      );
      expect(await screen.findByTestId("family-not-found")).toBeInTheDocument();
      expect(requests("card")).toHaveLength(0);
    });

    it("422 amendment_date_missing — отказ приведения тем же баннером, что на «Против нашей цены»; пилюли и управление остаются", async () => {
      server.use(
        http.get(BASE, () =>
          HttpResponse.json(
            {
              detail: {
                code: "amendment_date_missing",
                message: "У допсоглашений нет собственной даты подготовки: Д-7.",
                estimate_ids: [5],
              },
            },
            { status: 422 }
          )
        )
      );
      renderCard("?inflation=adjust&series=2");
      const banner = await screen.findByTestId("inflation-refusal");
      expect(banner).toHaveTextContent("У допсоглашений нет собственной даты подготовки: Д-7.");
      expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "refused");
      expect(screen.queryByTestId("card-error")).not.toBeInTheDocument();
      expect(screen.getByTestId("pill-vat")).toBeInTheDocument();
    });

    it("прочая ошибка — сообщение сервера в Alert", async () => {
      server.use(
        http.get(BASE, () => HttpResponse.json({ detail: "Что-то пошло не так" }, { status: 500 }))
      );
      renderCard();
      expect(await screen.findByTestId("card-error")).toHaveTextContent("Что-то пошло не так");
    });

    it("ссылка «Цены работ» в крошках ведёт в список и несёт показ цен", async () => {
      renderCard("?vat_mode=own&zone=underground");
      await loaded();
      const crumb = screen.getByRole("link", { name: "Цены работ" });
      expect(crumb.getAttribute("href")).toBe("/work-prices?vat_mode=own");
    });

    it("единая ставка карточки несётся в запрос из адреса; режим НДС пилюли называет показанный кадр", async () => {
      renderCard("?vat_mode=single&single_rate=22");
      await loaded();
      expect(requests("card").at(-1)!.params.get("single_rate")).toBe("22");
      expect(screen.getByTestId("pill-vat")).toHaveTextContent("единая ставка");
    });
  });
});
