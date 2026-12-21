import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { handlerState } from "@/test/handlers";
import { holdRequests } from "@/test/hold";
import { sampleWorkPriceFamilies, sampleWorkPricesList } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { WorkPriceFamilyRow, WorkPricesListResponse } from "@/types/domain";

import WorkPricesListPage from "./WorkPricesListPage";

const PATH = "/api/v1/work-prices/families";

function Probe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderPage(search = "") {
  return renderWithProviders(
    <>
      <WorkPricesListPage />
      <Probe />
    </>,
    { initialRoute: `/work-prices${search}` }
  );
}

async function loaded() {
  await screen.findAllByTestId("family-row");
}

function currentSearch(): URLSearchParams {
  const text = screen.getByTestId("location").textContent ?? "";
  return new URLSearchParams(text.includes("?") ? text.slice(text.indexOf("?")) : "");
}

function lastRequest(): URLSearchParams {
  const calls = handlerState.workPricesRequests;
  return calls[calls.length - 1];
}

function rowOf(title: string): HTMLElement {
  const row = screen.getAllByTestId("family-row").find((r) => r.textContent?.includes(title));
  if (!row) throw new Error(`нет строки «${title}»`);
  return row;
}

function columnHeader(title: string): HTMLElement {
  const head = screen.getAllByRole("columnheader").find((h) => h.textContent?.startsWith(title));
  if (!head) throw new Error(`нет столбца «${title}»`);
  return head;
}

function replyWith(patch: Partial<WorkPricesListResponse>) {
  server.use(http.get(PATH, () => HttpResponse.json({ ...sampleWorkPricesList, ...patch })));
}

function family(overrides: Partial<WorkPriceFamilyRow>): WorkPriceFamilyRow {
  return { ...sampleWorkPriceFamilies[0], ...overrides };
}

describe("«Цены работ»: список семей", () => {
  describe("состояние в адресе", () => {
    it("НДС, приведение, категория, единица, порядок, виды и поиск из адреса уходят в запрос и в вид выбора", async () => {
      renderPage(
        "?vat_mode=single&single_rate=22&inflation=adjust&series=2&target_month=2026-05" +
          "&category=1&unit=3&sort=usual&dir=asc&work_types=1,none&q=плит"
      );
      await loaded();
      const sent = lastRequest();
      expect(sent.get("vat_mode")).toBe("single");
      expect(sent.get("single_rate")).toBe("22");
      expect(sent.get("inflation_series_id")).toBe("2");
      expect(sent.get("target_month")).toBe("2026-05");
      expect(sent.get("category_id")).toBe("1");
      expect(sent.get("unit_id")).toBe("3");
      expect(sent.get("sort")).toBe("usual");
      expect(sent.get("dir")).toBe("asc");
      expect(sent.get("work_types")).toBe("1,none");
      expect(sent.get("q")).toBe("плит");
      expect(screen.getByRole("searchbox")).toHaveValue("плит");
      expect(within(screen.getByRole("group", { name: "Категория" })).getByRole("button", { name: "Работа" })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(within(screen.getByRole("group", { name: "Единица" })).getByRole("button", { name: /^м³/ })).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      expect(columnHeader("Обычная цена, ₽")).toHaveAttribute("aria-sort", "ascending");
    });

    it("без ключей запрос — без НДС, по числу строк, без лишних параметров", async () => {
      renderPage();
      await loaded();
      const sent = lastRequest();
      expect(sent.get("vat_mode")).toBe("net");
      expect(sent.get("sort")).toBe("lines");
      expect(sent.get("dir")).toBe("desc");
      for (const key of ["single_rate", "inflation_series_id", "target_month", "category_id", "unit_id", "work_types", "q"]) {
        expect(sent.has(key)).toBe(false);
      }
    });

    it("выбор категории и единицы пишется в адрес; единица уходит номером, а не символом", async () => {
      renderPage();
      await loaded();
      await userEvent.click(within(screen.getByRole("group", { name: "Категория" })).getByRole("button", { name: "Затраты и услуги" }));
      await waitFor(() => expect(currentSearch().get("category")).toBe("2"));
      expect(lastRequest().get("category_id")).toBe("2");

      await userEvent.click(within(screen.getByRole("group", { name: "Единица" })).getByRole("button", { name: /^м²/ }));
      await waitFor(() => expect(currentSearch().get("unit")).toBe("5"));
      expect(lastRequest().get("unit_id")).toBe("5");

      await userEvent.click(within(screen.getByRole("group", { name: "Единица" })).getByRole("button", { name: /^другие/ }));
      await waitFor(() => expect(currentSearch().get("unit")).toBe("other"));
      expect(lastRequest().get("unit_id")).toBe("other");

      // Остальной выбор при этом не потерян.
      expect(currentSearch().get("category")).toBe("2");
      expect(currentSearch().get("unit")).toBe("other");
    });

    it("единицы без семей не показываются", async () => {
      renderPage();
      await loaded();
      const units = within(screen.getByRole("group", { name: "Единица" }));
      expect(units.queryByRole("button", { name: /^шт/ })).not.toBeInTheDocument();
      expect(units.getByRole("button", { name: /^м³/ })).toBeInTheDocument();
    });

    it("основная единица с семьями, но без номера в справочнике, кнопки не получает: символ в запрос не уходит", async () => {
      replyWith({ units: [...sampleWorkPricesList.units, { key: "т", unit_id: null, title: "т", families: 3 }] });
      renderPage();
      await loaded();
      const units = within(screen.getByRole("group", { name: "Единица" }));
      expect(units.queryByRole("button", { name: /^т/ })).not.toBeInTheDocument();
      for (const call of handlerState.workPricesRequests) expect(call.get("unit_id")).not.toBe("т");
    });

    it("поиск уходит в адрес и в запрос с паузой набора 300 мс; одного знака мало — запрос без q", async () => {
      renderPage();
      await loaded();
      const before = handlerState.workPricesRequests.length;
      await userEvent.type(screen.getByRole("searchbox"), "п");
      await new Promise((resolve) => setTimeout(resolve, 450));
      expect(currentSearch().get("q")).toBe("п");
      expect(handlerState.workPricesRequests.length).toBe(before);

      await userEvent.type(screen.getByRole("searchbox"), "лит");
      // Пока идёт набор, адрес ещё прежний.
      expect(currentSearch().get("q")).toBe("п");
      await waitFor(() => expect(currentSearch().get("q")).toBe("плит"));
      await waitFor(() => expect(lastRequest().get("q")).toBe("плит"));
      expect(handlerState.workPricesRequests.length).toBe(before + 1);

      await userEvent.clear(screen.getByRole("searchbox"));
      await waitFor(() => expect(currentSearch().has("q")).toBe(false));
    });
  });

  describe("строка семьи", () => {
    it("вид один — цена без метки вида; обычная цена показана как есть", async () => {
      renderPage();
      await loaded();
      const row = rowOf("Устройство плит перекрытий монолитных");
      expect(within(row).queryByTestId("type-label")).not.toBeInTheDocument();
      expect(within(row).getAllByTestId("family-price")).toHaveLength(1);
      expect(within(row).getByTestId("family-price")).toHaveTextContent("9 800");
      expect(within(row).queryByTestId("price-range")).not.toBeInTheDocument();
    });

    it("видов два — две строки цены, у каждой метка вида; у вида без обычной цены — вилка строк", async () => {
      renderPage();
      await loaded();
      const row = rowOf("Кладка стен из газобетонных блоков");
      const prices = within(row).getAllByTestId("family-price");
      expect(prices).toHaveLength(2);
      const labels = within(row).getAllByTestId("type-label");
      expect(labels).toHaveLength(2);
      expect(labels[0]).toHaveAttribute("title", "Генподряд: 4 договора");
      expect(labels[1]).toHaveAttribute("title", "Отделка: 2 договора");
      expect(labels[0].style.background).toBe("var(--work-type-1)");
      expect(labels[1].style.background).toBe("var(--work-type-2)");
      // От 100 ₽ — целые рубли, как в макете (1 450,50 → 1 451); до 100 ₽ — с копейками.
      expect(prices[0]).toHaveTextContent("1 451");
      expect(prices[1]).toHaveTextContent("1 210–1 390");
      expect(within(prices[1]).getByTestId("price-range")).toHaveAttribute("title", expect.stringContaining("Меньше трёх договоров"));
    });

    it("без медианы: диапазон строк и подпись «медианы нет: меньше трёх договоров у каждого вида»; равные края — одно число", async () => {
      renderPage();
      await loaded();
      const row = rowOf("Окраска фасадов силикатной краской");
      expect(within(row).getByTestId("price-range")).toHaveTextContent("640–810");
      expect(within(row).getByTestId("no-median")).toHaveTextContent("медианы нет: меньше трёх договоров у каждого вида");
      expect(within(row).queryByTestId("around-median")).not.toBeInTheDocument();
      const single = rowOf("Монтаж дымовых клапанов");
      expect(within(single).getByTestId("price-range")).toHaveTextContent(/^5 200$/);
      // Один вид «Вид не указан» — метки вида нет и у него.
      expect(within(single).queryByTestId("type-label")).not.toBeInTheDocument();
    });

    it("«договоры вокруг медианы»: точка на оси по отношению, выброс — кольцо, заливка — цвет вида", async () => {
      renderPage();
      await loaded();
      const row = rowOf("Устройство плит перекрытий монолитных");
      const dots = within(row).getAllByTestId("around-dot");
      expect(dots).toHaveLength(5);
      // 1,00 — середина оси; 2,4 — кольцо ступени 1 (2–3 раза), у края 3× она ещё не прижата.
      expect(dots[2].style.left).toBe("50%");
      expect(dots[2].style.background).toBe("var(--work-type-1)");
      expect(dots[4]).toHaveAttribute("data-ring", "1");
      expect(dots[4].style.boxShadow).toContain("var(--outlier-ring)");
      expect(dots[4].style.background).toBe("var(--work-type-1)");
      expect(parseFloat(dots[4].style.left)).toBeGreaterThan(50);
      expect(dots[0]).not.toHaveAttribute("data-ring");
      expect(dots[0].style.boxShadow).not.toContain("outlier");
    });

    it("единица — символ из справочника по номеру, без номера — прочерк; категория, кроме «Работа», называется под семьёй", async () => {
      renderPage();
      await loaded();
      expect(within(rowOf("Устройство плит перекрытий монолитных")).getAllByRole("cell")[1]).toHaveTextContent("м³");
      expect(within(rowOf("Кладка стен из газобетонных блоков")).getAllByRole("cell")[1]).toHaveTextContent("м²");
      const dampers = rowOf("Монтаж дымовых клапанов");
      expect(within(dampers).getAllByRole("cell")[1]).toHaveTextContent("—");
      expect(within(dampers).getByText("Затраты и услуги")).toBeInTheDocument();
      expect(within(rowOf("Кладка стен из газобетонных блоков")).queryByText("Работа")).not.toBeInTheDocument();
    });

    it("период цен — месяцы по порядку; у семьи без периода — прочерк", async () => {
      renderPage();
      await loaded();
      expect(within(rowOf("Устройство плит перекрытий монолитных")).getAllByRole("cell")[6]).toHaveTextContent("мар 2024 – сен 2026");
      expect(within(rowOf("Окраска фасадов силикатной краской")).getAllByRole("cell")[6]).toHaveTextContent(/^фев 2026$/);
      expect(within(rowOf("Монтаж дымовых клапанов")).getAllByRole("cell")[6]).toHaveTextContent(/^—$/);
    });
  });

  describe("сводка", () => {
    it("плита: семьи с обычной ценой, доля строк смет, договоры по видам и подрядчик с большинством", async () => {
      renderPage();
      await loaded();
      expect(screen.getByTestId("kpi-families")).toHaveTextContent("2 из 4");
      expect(screen.getByTestId("kpi-lines")).toHaveTextContent("95 %");
      expect(screen.getByTestId("kpi-contracts")).toHaveTextContent("14");
      const note = screen.getByTestId("kpi-contracts-note");
      expect(note).toHaveTextContent("8 из них — ООО «Северный ряд»");
      expect(note).toHaveTextContent("По видам: 11 — генподряд, 2 — отделка, 1 — вид не указан");
    });

    it("один вид и нет подрядчика с большинством — «Все договоры — …, других видов ещё нет»", async () => {
      replyWith({
        summary: {
          ...sampleWorkPricesList.summary,
          dominant: null,
          contracts_by_type: [{ work_type_id: 1, title: "Генподряд", contracts: 3 }],
        },
      });
      renderPage();
      await loaded();
      expect(screen.getByTestId("kpi-contracts-note")).toHaveTextContent(/^Все договоры — генподряд, других видов ещё нет$/);
    });

    it("нет строк смет — вместо доли прочерк, а не NaN", async () => {
      replyWith({ summary: { ...sampleWorkPricesList.summary, lines_total: 0, lines_under_usual: 0 } });
      renderPage();
      await loaded();
      expect(screen.getByTestId("kpi-lines")).toHaveTextContent(/^—$/);
    });
  });

  describe("загрузка", () => {
    it("первая загрузка — Skeleton на месте плиты и строк, без прежних цифр; после ответа заготовок нет", async () => {
      const hold = holdRequests("get", PATH);
      renderPage();
      expect(await screen.findByTestId("list-skeleton")).toBeInTheDocument();
      expect(screen.getByTestId("controls-skeleton")).toBeInTheDocument();
      expect(screen.queryByTestId("family-row")).not.toBeInTheDocument();
      expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
      hold.release();
      await loaded();
      expect(screen.queryByTestId("list-skeleton")).not.toBeInTheDocument();
      expect(screen.queryByTestId("controls-skeleton")).not.toBeInTheDocument();
    });

    it("смена фильтра держит прежние строки под RecalcOverlay, а не Skeleton; после ответа слой снят и строки новые", async () => {
      renderPage();
      await loaded();
      expect(screen.getAllByTestId("family-row")).toHaveLength(4);
      const hold = holdRequests("get", PATH);
      await userEvent.click(within(screen.getByRole("group", { name: "Категория" })).getByRole("button", { name: "Затраты и услуги" }));
      expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
      // Старые цифры остаются видны под слоем; заготовок нет.
      expect(screen.getAllByTestId("family-row")).toHaveLength(4);
      expect(screen.queryByTestId("list-skeleton")).not.toBeInTheDocument();
      hold.release();
      await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
      expect(screen.getAllByTestId("family-row")).toHaveLength(1);
    });

    it("смена НДС держит пилюлю и подпись прежнего кадра, пока идёт новый ответ", async () => {
      renderPage();
      await loaded();
      expect(screen.getByTestId("pill-vat")).toHaveTextContent("Без НДС");
      const hold = holdRequests("get", PATH);
      await userEvent.click(screen.getByTestId("pill-vat"));
      const menu = await screen.findByRole("dialog", { name: "НДС" });
      fireEvent.click(within(menu).getByRole("button", { name: "Своя ставка" }));
      expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
      expect(screen.getByTestId("pill-vat")).toHaveTextContent("Без НДС");
      expect(screen.getByTestId("prices-caption")).toHaveTextContent("Суммы показаны без НДС (нетто).");
      expect(currentSearch().get("vat_mode")).toBe("own");
      hold.release();
      await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
      expect(screen.getByTestId("pill-vat")).toHaveTextContent("НДС: своя ставка");
    });
  });

  describe("приведение", () => {
    it("«Привести» без ряда в адресе ждёт список рядов и берёт первый активный; месяц — свободное поле", async () => {
      renderPage("?inflation=adjust&target_month=2026-05");
      await loaded();
      const sent = lastRequest();
      expect(sent.get("inflation_series_id")).toBe("1");
      expect(sent.get("target_month")).toBe("2026-05");
      // Все запросы уже с рядом: запроса «без ряда» при «Привести» не было.
      for (const call of handlerState.workPricesRequests) expect(call.get("inflation_series_id")).toBe("1");
    });

    it("месяц «В ценах» правится и пишется в адрес", async () => {
      renderPage("?inflation=adjust&series=1");
      await loaded();
      await userEvent.click(screen.getByTestId("pill-inflation"));
      const menu = await screen.findByRole("dialog", { name: "Поправка на инфляцию" });
      const month = within(menu).getByLabelText("В ценах");
      expect(month).toBeEnabled();
      fireEvent.change(month, { target: { value: "2026-08" } });
      await waitFor(() => expect(currentSearch().get("target_month")).toBe("2026-08"));
      await waitFor(() => expect(lastRequest().get("target_month")).toBe("2026-08"));
    });

    it("отказ приведения: сообщение сервера, пилюля «не выполнено», управление остаётся", async () => {
      server.use(
        http.get(PATH, () =>
          HttpResponse.json(
            { detail: { code: "amendment_date_missing", message: "У договора № 14 нет даты дополнительного соглашения." } },
            { status: 422 }
          )
        )
      );
      renderPage("?inflation=adjust&series=1");
      const alert = await screen.findByTestId("list-error");
      expect(alert).toHaveTextContent("У договора № 14 нет даты дополнительного соглашения.");
      expect(screen.getByTestId("pill-inflation")).toHaveAttribute("data-tone", "refused");
      expect(screen.getByTestId("pill-vat")).toBeInTheDocument();
      expect(screen.queryByTestId("list-skeleton")).not.toBeInTheDocument();
    });
  });

  describe("переход в карточку", () => {
    it("q несёт только семья, найденная по строке; найденная по названию открывается без q", async () => {
      renderPage("?q=плит");
      await waitFor(() => expect(screen.getAllByTestId("family-row")).toHaveLength(2));
      const byTitle = within(rowOf("Устройство плит перекрытий монолитных")).getByRole("link");
      const byLine = within(rowOf("Кладка стен из газобетонных блоков")).getByRole("link");
      expect(new URL(byTitle.getAttribute("href")!, "http://x").pathname).toBe("/work-prices/701");
      expect(new URL(byTitle.getAttribute("href")!, "http://x").searchParams.has("q")).toBe(false);
      const lineUrl = new URL(byLine.getAttribute("href")!, "http://x");
      expect(lineUrl.pathname).toBe("/work-prices/702");
      expect(lineUrl.searchParams.get("q")).toBe("плит");
      // Строка, по которой нашли, названа под семьёй.
      expect(within(rowOf("Кладка стен из газобетонных блоков")).getByTestId("match-line")).toHaveTextContent(
        "в строке сметы: «Кладка по контуру, плит D500»"
      );
      expect(within(rowOf("Устройство плит перекрытий монолитных")).queryByTestId("match-line")).not.toBeInTheDocument();
    });

    it("слова запроса подсвечены в названии семьи и в найденной строке сметы", async () => {
      renderPage("?q=плит");
      await waitFor(() => expect(screen.getAllByTestId("family-row")).toHaveLength(2));
      const marks = (row: HTMLElement) => Array.from(row.querySelectorAll("mark")).map((m) => m.textContent);
      expect(marks(rowOf("Устройство плит перекрытий монолитных"))).toEqual(["плит"]);
      expect(marks(rowOf("Кладка стен из газобетонных блоков"))).toEqual(["плит"]);
    });

    it("без поиска ни одна ссылка не несёт q", async () => {
      renderPage();
      await loaded();
      for (const link of screen.getAllByRole("link", { name: /./ }).filter((l) => l.getAttribute("href")?.startsWith("/work-prices/"))) {
        expect(new URL(link.getAttribute("href")!, "http://x").searchParams.has("q")).toBe(false);
      }
    });

    it("НДС, приведение и виды из адреса переезжают в карточку; ставку, выбранную сервером, список переносит сам", async () => {
      replyWith({ single_rate: "22" });
      renderPage("?vat_mode=single&inflation=adjust&series=2&target_month=2026-05&work_types=1&category=1&unit=3&sort=spread&dir=asc");
      await loaded();
      const href = within(rowOf("Устройство плит перекрытий монолитных")).getByRole("link").getAttribute("href")!;
      const url = new URL(href, "http://x");
      expect(url.pathname).toBe("/work-prices/701");
      expect(url.searchParams.get("vat_mode")).toBe("single");
      expect(url.searchParams.get("single_rate")).toBe("22");
      expect(url.searchParams.get("inflation")).toBe("adjust");
      expect(url.searchParams.get("series")).toBe("2");
      expect(url.searchParams.get("target_month")).toBe("2026-05");
      expect(url.searchParams.get("work_types")).toBe("1");
      // Фильтры списка в карточку не едут.
      for (const key of ["category", "unit", "sort", "dir"]) expect(url.searchParams.has(key)).toBe(false);
    });

    it("без режима «Единая» ставка ответа в адрес не добавляется", async () => {
      replyWith({ single_rate: "22" });
      renderPage("?vat_mode=own");
      await loaded();
      const url = new URL(within(rowOf("Устройство плит перекрытий монолитных")).getByRole("link").getAttribute("href")!, "http://x");
      expect(url.searchParams.get("vat_mode")).toBe("own");
      expect(url.searchParams.has("single_rate")).toBe(false);
    });

    it("клик по строке ведёт в карточку один раз", async () => {
      renderPage();
      await loaded();
      await userEvent.click(within(rowOf("Устройство плит перекрытий монолитных")).getAllByRole("cell")[2]);
      await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/work-prices/701"));
    });
  });

  describe("порядок по столбцам", () => {
    const SORTABLE = ["Семья работ", "Договоров", "Строк", "Обычная цена, ₽", "Договоры вокруг медианы", "Период цен"];

    it("переключателя «больше строк / больше разброс» нет; «Ед.» не сортируется", async () => {
      renderPage();
      await loaded();
      expect(screen.queryByRole("group", { name: "Порядок" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "больше разброс" })).not.toBeInTheDocument();
      expect(within(columnHeader("Ед.")).queryByRole("button")).not.toBeInTheDocument();
      for (const title of SORTABLE) expect(within(columnHeader(title)).getByRole("button")).toBeInTheDocument();
    });

    it("порядок по умолчанию — больше строк сверху: столбец «Строк» помечен, адрес без ключей", async () => {
      renderPage();
      await loaded();
      expect(columnHeader("Строк")).toHaveAttribute("aria-sort", "descending");
      for (const title of SORTABLE.filter((t) => t !== "Строк")) expect(columnHeader(title)).not.toHaveAttribute("aria-sort");
      expect(currentSearch().has("sort")).toBe(false);
      expect(currentSearch().has("dir")).toBe(false);
    });

    it("меню столбца ставит sort и dir в адрес и в запрос, помечает столбец и возвращает к умолчанию", async () => {
      renderPage();
      await loaded();
      await userEvent.click(within(columnHeader("Период цен")).getByRole("button"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "По возрастанию" }));
      await waitFor(() => expect(currentSearch().get("sort")).toBe("period"));
      expect(currentSearch().get("dir")).toBe("asc");
      await waitFor(() => expect(lastRequest().get("dir")).toBe("asc"));
      expect(lastRequest().get("sort")).toBe("period");
      expect(columnHeader("Период цен")).toHaveAttribute("aria-sort", "ascending");
      expect(columnHeader("Строк")).not.toHaveAttribute("aria-sort");

      await userEvent.click(within(columnHeader("Семья работ")).getByRole("button"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "По убыванию" }));
      await waitFor(() => expect(currentSearch().get("sort")).toBe("title"));
      expect(currentSearch().get("dir")).toBe("desc");
      expect(columnHeader("Семья работ")).toHaveAttribute("aria-sort", "descending");

      await userEvent.click(within(columnHeader("Строк")).getByRole("button"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "По убыванию" }));
      await waitFor(() => expect(currentSearch().has("sort")).toBe(false));
      expect(currentSearch().has("dir")).toBe(false);
    });

    it("прежняя ссылка sort=spread без dir — по убыванию; смена порядка возвращает «Показать ещё» к первым ста", async () => {
      const many = Array.from({ length: 130 }, (_, i) => family({ family_id: 900 + i, title: `Семья ${i}` }));
      replyWith({ families: many });
      renderPage("?sort=spread");
      await waitFor(() => expect(screen.getAllByTestId("family-row")).toHaveLength(100));
      expect(columnHeader("Договоры вокруг медианы")).toHaveAttribute("aria-sort", "descending");
      await userEvent.click(screen.getByRole("button", { name: /Показать ещё/ }));
      expect(screen.getAllByTestId("family-row")).toHaveLength(130);

      await userEvent.click(within(columnHeader("Договоров")).getByRole("button"));
      await userEvent.click(await screen.findByRole("menuitem", { name: "По возрастанию" }));
      await waitFor(() => expect(currentSearch().get("sort")).toBe("contracts"));
      await waitFor(() => expect(screen.getAllByTestId("family-row")).toHaveLength(100));
    });
  });

  describe("подвал списка", () => {
    it("пустая выборка — подсказка; длинный список — по сто строк с кнопкой «Показать ещё»", async () => {
      replyWith({ families: [] });
      const empty = renderPage();
      expect(await screen.findByTestId("list-foot")).toHaveTextContent("Ничего не нашлось");
      empty.unmount();

      const many = Array.from({ length: 130 }, (_, i) => family({ family_id: 900 + i, title: `Семья ${i}` }));
      replyWith({ families: many });
      renderPage();
      await waitFor(() => expect(screen.getAllByTestId("family-row")).toHaveLength(100));
      expect(screen.getByTestId("list-foot")).toHaveTextContent("Показаны первые 100 из 130.");
      await userEvent.click(screen.getByRole("button", { name: /Показать ещё/ }));
      expect(screen.getAllByTestId("family-row")).toHaveLength(130);
      expect(screen.queryByRole("button", { name: /Показать ещё/ })).not.toBeInTheDocument();
    });
  });
});
