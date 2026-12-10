import { screen, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { describe, expect, it } from "vitest";

import ContractLinePage from "./ContractLinePage";
import { sampleContractLine, sampleContractLineOrigin, sampleInflationSeries } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { ContractLine } from "@/types/domain";

/**
 * Страница «Строка в смете договора» (спека 2026-12-04-contract-estimate-line §3).
 *
 * Деньги считает сервер (бэкендовые тесты); здесь — то, за что отвечает ЭКРАН: порядок
 * блоков, «—» против «0,00», состав DOM при любом положении блока управления, запись
 * разрешённых значений в адрес ТОЛЬКО из ответа на текущий адрес (критерий 16), ошибки.
 */

const NB = "\u00a0";
const SERIES_1 = sampleInflationSeries[0].name;
/** NBSP из текстов страницы → обычный пробел: `toHaveTextContent` нормализует пробелы только у узла. */
const sp = (text: string) => text.replace(/\u00a0/g, " ");
const PANEL_LINK =
  "?kp_line=7001&vat_mode=single&single_rate=22&panel_vat=shown&inflation_series_id=1&panel_inflation=1";

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-search">{location.search}</span>;
}

function renderLine(search = "", lineId = sampleContractLine.line_id) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/contracts/:contractId/lines/:positionItemId" element={<ContractLinePage />} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: `/contracts/1/lines/${lineId}${search}` }
  );
}

function address(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId("location-search").textContent ?? "");
}

/** Ответ страницы: образец с поправками; режим и ряд — из запроса, как у штатного обработчика. */
function respondWith(overrides: Partial<ContractLine>) {
  server.use(
    http.get("/api/v1/contracts/:contractId/lines/:positionItemId", () =>
      HttpResponse.json({ ...sampleContractLine, ...overrides })
    )
  );
}

async function selectSeries(name: string) {
  await userEvent.click(screen.getByLabelText("Ряд индексов"));
  await userEvent.click(await screen.findByRole("option", { name }));
}

/** Запрос с `target_month=month` висит до `release()`; прочие идут штатно. */
function holdMonth(month: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("/api/v1/contracts/:contractId/lines/:positionItemId", async ({ request }) => {
      if (new URL(request.url).searchParams.get("target_month") === month) await gate;
    })
  );
  return release;
}

async function ready() {
  await screen.findByTestId("line-prices-caption");
}

describe("Строка в смете договора — состав и порядок", () => {
  it("крошки «Договоры / номер / Строка сметы», номер — ссылка на карточку, заголовок с номером", async () => {
    renderLine();
    await ready();

    const crumbs = screen.getByRole("navigation", { name: "Хлебные крошки" });
    expect(within(crumbs).getByRole("link", { name: "Договоры" })).toHaveAttribute("href", "/contracts");
    expect(within(crumbs).getByRole("link", { name: "Д-2026-0412" })).toHaveAttribute("href", "/contracts/1");
    expect(within(crumbs).getByText("Строка сметы")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Строка в смете договора Д-2026-0412" })
    ).toBeInTheDocument();
  });

  it("порядок блоков: плашка → полоса → блок управления → подпись цен → таблица", async () => {
    renderLine(PANEL_LINK);
    await ready();

    const nodes = [
      screen.getByRole("region", { name: "О договоре" }),
      screen.getByRole("region", { name: "Откуда пришли" }),
      screen.getByRole("region", { name: "Параметры цен" }),
      screen.getByTestId("line-prices-caption"),
      screen.getByTestId("line-table"),
    ];
    for (let i = 0; i < nodes.length - 1; i += 1) {
      expect(
        nodes[i].compareDocumentPosition(nodes[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  });

  it("плашка договора: объект, подрядчик, класс, дата подписания, версия и итог с НДС", async () => {
    renderLine();
    await ready();

    const facts = screen.getByRole("region", { name: "О договоре" });
    expect(within(facts).getByText("ЖК «Северный квартал», корпус 2")).toBeInTheDocument();
    expect(within(facts).getByRole("link", { name: "ЖК «Северный квартал», корпус 2" })).toHaveAttribute(
      "href",
      "/objects/7"
    );
    expect(within(facts).getByText("ООО «СтройМонолит»")).toBeInTheDocument();
    expect(within(facts).getByText("Жильё — комфорт")).toBeInTheDocument();
    expect(within(facts).getByText("14.03.2024")).toBeInTheDocument();
    expect(within(facts).getByText("Основная смета")).toBeInTheDocument();
    expect(within(facts).getByText(/9\s614\s827\s305,48/)).toBeInTheDocument();
    expect(within(facts).getByText(/ставка НДС 20\s%/)).toBeInTheDocument();
  });

  it("таблица: строки пути с отступом по уровню, записи раздела, найденная — подсвечена ровно одна", async () => {
    renderLine();
    await ready();

    const table = screen.getByTestId("line-table");
    expect(within(table).getByText("Общестроительные работы - перегородки и стены")).toBeInTheDocument();
    expect(within(table).getByText("Устройство перегородок и стен надземной части")).toBeInTheDocument();
    expect(within(table).getByText("Обшивка и отделка перегородок")).toBeInTheDocument();

    const target = screen.getByTestId("line-row-29932");
    expect(target).toHaveAttribute("aria-current", "true");
    expect(target).toHaveAttribute("data-target", "true");
    expect(table.querySelectorAll('[data-target="true"]')).toHaveLength(1);

    // Уровень пути растёт, записи раздела стоят на следующем уровне.
    const indent = (id: number) =>
      (screen.getByTestId(`line-row-${id}`).querySelector("[data-indent]") as HTMLElement).dataset.indent;
    expect(indent(29920)).toBe("0");
    expect(indent(29930)).toBe("1");
    expect(indent(29932)).toBe("2");
  });

  it("Review Focus 1: null — «—», файловый ноль — «0,00» без пояснения причины", async () => {
    renderLine();
    await ready();

    const row = screen.getByTestId("line-row-29933");
    const cells = within(row).getAllByRole("cell");
    // №, наименование, ед., объём, материалы, работы, всего, сумма
    expect(cells[4]).toHaveTextContent("—");
    expect(cells[5]).toHaveTextContent("0,00");
    expect(cells[5]).not.toHaveTextContent("—");
    expect(cells[6]).toHaveTextContent("—");
    expect(row).not.toHaveTextContent(/цены нет/i);
  });

  it("Review Focus 3: единственная запись в корневом разделе — таблица из раздела и одной записи, подсветка на месте", async () => {
    respondWith({
      path: [sampleContractLine.path[0]],
      rows: [sampleContractLine.rows[1]],
    });
    renderLine();
    await ready();

    const table = screen.getByTestId("line-table");
    expect(within(table).getAllByRole("row").length).toBe(2 + 1 + 1); // две шапки + раздел + запись
    expect(table.querySelectorAll('[data-target="true"]')).toHaveLength(1);
    expect(screen.getByTestId("line-row-29932")).toHaveAttribute("data-target", "true");
  });

  it("Review Focus 4: путь пуст (запись в корне предложения) — таблица из записей, подсветка на месте", async () => {
    respondWith({ path: [], rows: [sampleContractLine.rows[1]] });
    renderLine();
    await ready();

    expect(screen.getByTestId("line-row-29932")).toHaveAttribute("data-target", "true");
    expect(screen.queryByTestId("line-row-29920")).not.toBeInTheDocument();
  });

  it("числовые колонки — моноширинные цифры и фиксированная ширина", async () => {
    renderLine();
    await ready();

    const cell = within(screen.getByTestId("line-row-29932")).getAllByRole("cell")[6];
    expect(cell.className).toMatch(/tabular-nums/);
    expect(screen.getByTestId("line-table").querySelector("col[data-fixed]")).not.toBeNull();
  });
});

describe("Строка в смете договора — положения блока управления (критерий 6, DOM)", () => {
  const positions: Array<[string, string]> = [
    ["own, номинал", ""],
    ["single, номинал", "vat_mode=single&single_rate=22"],
    ["net, номинал", "vat_mode=net"],
    ["own, привести", "inflation_series_id=1&target_month=2025-08"],
    ["single, привести", "vat_mode=single&single_rate=22&inflation_series_id=1&target_month=2025-08"],
    ["net, привести", "vat_mode=net&inflation_series_id=1&target_month=2025-08"],
  ];

  it.each(
    positions.flatMap(([name, query]) => [
      [`${name}, без полосы`, query, false],
      [`${name}, с полосой`, query ? `${query}&kp_line=7001` : "kp_line=7001", true],
    ] as Array<[string, string, boolean]>)
  )("%s: те же поля, подпись, пояснение и место пометки в DOM", async (_name, query, withStrip) => {
    renderLine(query ? `?${query}` : "");
    await ready();

    expect(screen.getByRole("group", { name: "Режим НДС" })).toBeInTheDocument();
    expect(screen.getByLabelText("Единая ставка")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Режим приведения" })).toBeInTheDocument();
    expect(screen.getByLabelText("Ряд индексов")).toBeInTheDocument();
    expect(screen.getByLabelText("В ценах")).toBeInTheDocument();
    expect(screen.getByTestId("line-prices-caption")).toBeInTheDocument();
    expect(screen.getByTestId("line-estimate-not-latest")).toBeInTheDocument();
    if (withStrip) {
      expect(screen.getByTestId("line-origin-note")).toBeInTheDocument();
    } else {
      expect(screen.queryByRole("region", { name: "Откуда пришли" })).not.toBeInTheDocument();
    }
  });

  it("недоступность: «Единая ставка» — только при «Единая»; «Ряд индексов» — всегда; «Привести» и «В ценах» — только с рядом", async () => {
    renderLine();
    await ready();

    expect(screen.getByLabelText("Единая ставка")).toBeDisabled();
    expect(screen.getByLabelText("Ряд индексов")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Привести" })).toBeDisabled();
    expect(screen.getByLabelText("В ценах")).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Единая" }));
    await waitFor(() => expect(screen.getByLabelText("Единая ставка")).toBeEnabled());

    await selectSeries(SERIES_1);
    expect(screen.getByRole("button", { name: "Привести" })).toBeEnabled();
    expect(screen.getByLabelText("В ценах")).toBeEnabled();
  });

  it("запрос: по умолчанию vat_mode=own, single_rate уходит только в режиме «Единая»", async () => {
    renderLine("?vat_mode=net&single_rate=22");
    await ready();

    const query = new URLSearchParams(handlerState.contractLineRequests[0]);
    expect(query.get("vat_mode")).toBe("net");
    expect(query.has("single_rate")).toBe(false);
    expect(query.has("inflation_series_id")).toBe(false);
  });
});

describe("Строка в смете договора — переход ряда (критерий 12)", () => {
  it("без ряда в адресе выбор ряда не меняет адрес и цифры; «Привести» — запрос с рядом, месяц из ответа в адресе", async () => {
    renderLine();
    await ready();
    const before = handlerState.contractLineRequests.length;

    await selectSeries(SERIES_1);
    expect(address().has("inflation_series_id")).toBe(false);
    expect(handlerState.contractLineRequests.length).toBe(before);
    expect(screen.getByTestId("line-prices-caption")).toHaveTextContent("без приведения");

    await userEvent.click(screen.getByRole("button", { name: "Привести" }));
    await waitFor(() => expect(address().get("inflation_series_id")).toBe("1"));
    await waitFor(() => expect(address().get("target_month")).toBe("2025-08"));
    expect(screen.getByTestId("line-prices-caption")).toHaveTextContent(
      `приведены к августу 2025 по ряду «${SERIES_1}»`
    );
  });

  it("сброс ряда снимает оба параметра", async () => {
    renderLine("?inflation_series_id=1&target_month=2025-08");
    await ready();

    await userEvent.click(screen.getByLabelText("Ряд индексов"));
    await userEvent.click(await screen.findByRole("option", { name: "Выберите ряд" }));

    await waitFor(() => expect(address().has("inflation_series_id")).toBe(false));
    expect(address().has("target_month")).toBe(false);
  });

  it("смена ряда при включённом приведении применяется сразу", async () => {
    renderLine("?inflation_series_id=1&target_month=2025-08");
    await ready();

    await selectSeries(sampleInflationSeries[1].name);
    await waitFor(() => expect(address().get("inflation_series_id")).toBe("2"));
    // Месяц — решение человека или сервера, сброса нет.
    expect(address().get("target_month")).toBe("2025-08");
  });
});

describe("Строка в смете договора — адрес и кадр прошлого ответа (критерий 16)", () => {
  it("прошлый ответ другого месяца показан под серым слоем и в адрес не записан", async () => {
    renderLine("?inflation_series_id=1");
    await waitFor(() => expect(address().get("target_month")).toBe("2025-08"));
    await waitFor(() =>
      expect(screen.getByTestId("line-prices-caption")).toHaveTextContent("августу 2025")
    );

    const release = holdMonth("2025-05");
    fireEvent.change(screen.getByLabelText("В ценах"), { target: { value: "2025-05" } });

    // Новый запрос идёт: слой есть, цифры и подпись — прошлые, адрес держит НОВОЕ значение.
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("line-prices-caption")).toHaveTextContent("августу 2025");
    expect(screen.getByTestId("line-row-29932")).toBeInTheDocument();
    expect(address().get("target_month")).toBe("2025-05");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(address().get("target_month")).toBe("2025-05");

    release();
    await waitFor(() =>
      expect(screen.getByTestId("line-prices-caption")).toHaveTextContent("маю 2025")
    );
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    expect(address().get("target_month")).toBe("2025-05");
  });

  it("ставка прошлого режима не пишется в адрес нового: «Единая 22» → «Без НДС»", async () => {
    renderLine("?vat_mode=single&single_rate=22&kp_line=7001");
    await waitFor(() =>
      expect(screen.getByTestId("line-prices-caption")).toHaveTextContent(sp(`с НДС 22${NB}%`))
    );

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get("/api/v1/contracts/:contractId/lines/:positionItemId", async ({ request }) => {
        if (new URL(request.url).searchParams.get("vat_mode") === "net") await gate;
      })
    );
    await userEvent.click(screen.getByRole("button", { name: "Без НДС" }));

    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(address().get("vat_mode")).toBe("net");
    expect(address().has("single_rate")).toBe(false);

    release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(address().has("single_rate")).toBe(false);
  });

  it("«Единая» без ставки: ставка из ответа (по КП) записана в адрес", async () => {
    renderLine("?vat_mode=single&kp_line=7001");
    await waitFor(() => expect(address().get("single_rate")).toBe("22"));
    expect(address().get("vat_mode")).toBe("single");
  });

  it("база строки неизвестна: сервер ответил «как в файле» — режим в адресе own, «Единая» и «Без НДС» недоступны с пояснением", async () => {
    respondWith({
      prices: { ...sampleContractLine.prices, vat_mode: "own", base_rate: null, own_only: true, rate_options: [] },
    });
    renderLine("?vat_mode=net");

    await waitFor(() => expect(address().get("vat_mode")).toBe("own"));
    const hint = "База НДС строки неизвестна — цены только как в файле";
    expect(screen.getByRole("button", { name: "Единая" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Единая" })).toHaveAttribute("title", hint);
    expect(screen.getByRole("button", { name: "Без НДС" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Без НДС" })).toHaveAttribute("title", hint);
    expect(screen.getByRole("button", { name: "Своя ставка" })).toBeEnabled();
    // Клик по недоступному сегменту адрес не меняет.
    await userEvent.click(screen.getByRole("button", { name: "Без НДС" }));
    expect(address().get("vat_mode")).toBe("own");
  });
});

describe("Строка в смете договора — подпись цен и отказ приведения (критерий 13)", () => {
  it("подпись — одна строка: truncate и полный текст в title", async () => {
    renderLine();
    await ready();

    const caption = screen.getByTestId("line-prices-caption");
    expect(caption.className).toMatch(/\btruncate\b/);
    expect(caption).toHaveAttribute("title", caption.textContent ?? "");
    expect(caption).toHaveTextContent(
      sp(`Цены как в файле договора: с НДС 20${NB}%, без приведения`)
    );
  });

  it("отказ приведения: причина в подписи, ряд остаётся выбранным, состав DOM тот же", async () => {
    const fields = () =>
      Array.from(
        screen.getByRole("region", { name: "Параметры цен" }).querySelectorAll("button, input, label")
      ).map((el) => `${el.tagName}:${el.textContent}`);
    const search = "?inflation_series_id=1&target_month=2025-08";

    const adjusted = renderLine(search);
    await ready();
    const before = fields();
    adjusted.unmount();

    respondWith({
      inflation: null,
      inflation_refusal: { code: "amendment_date_missing", detail: "У допсоглашения нет даты подготовки." },
    });
    renderLine(search);
    await waitFor(() =>
      expect(screen.getByTestId("line-prices-caption")).toHaveTextContent(
        "Цены без приведения: У допсоглашения нет даты подготовки."
      )
    );
    expect(fields()).toEqual(before);
    expect(screen.getByLabelText("Ряд индексов")).toHaveTextContent(SERIES_1);
    expect(screen.getByRole("button", { name: "Привести" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Строка в смете договора — полоса «откуда пришли»", () => {
  it("называет цену КП, подрядчика, тендер, этап; «Вернуться к панели» — адрес панели с её положением", async () => {
    renderLine(PANEL_LINK);
    await ready();

    const strip = screen.getByRole("region", { name: "Откуда пришли" });
    expect(within(strip).getByText("Вы пришли из панели строки КП")).toBeInTheDocument();
    expect(within(strip).getByText("Перегородки из газобетона D600, t=100мм")).toBeInTheDocument();
    expect(within(strip).getByText(/3\s264,11/)).toBeInTheDocument();
    expect(within(strip).getByText("ООО «Альфа Строй»")).toBeInTheDocument();
    expect(within(strip).getByText(/№ 101-ТУ «Генеральный подряд»/)).toBeInTheDocument();
    expect(within(strip).getByText(/этап 2/)).toBeInTheDocument();
    expect(within(strip).getByRole("link", { name: "Вернуться к панели" })).toHaveAttribute(
      "href",
      "/tenders/5/rounds/8/our-price/offers/31?line=7001&vat_mode=own&series=1&inflation=adjust"
    );
  });

  it("после «этап N» стоит ссылка на объект тендера /objects/{id} с его названием", async () => {
    renderLine(PANEL_LINK);
    await ready();

    const strip = screen.getByRole("region", { name: "Откуда пришли" });
    const link = within(strip).getByRole("link", { name: "ЖК Северный" });
    expect(link).toHaveAttribute("href", "/objects/10");
    expect(strip.textContent!.indexOf("этап 2")).toBeLessThan(strip.textContent!.indexOf("ЖК Северный"));
  });

  it("в положении панели: «Цены на странице — в том же виде, что в панели.»", async () => {
    renderLine(PANEL_LINK);
    await waitFor(() =>
      expect(screen.getByTestId("line-origin-note")).toHaveTextContent(
        "Цены на странице — в том же виде, что в панели."
      )
    );
  });

  it("не в положении панели: «В панели цены: …» по положению панели", async () => {
    renderLine(
      "?kp_line=7001&vat_mode=own&panel_vat=shown&inflation_series_id=1&panel_inflation=1&target_month=2025-08"
    );
    await waitFor(() =>
      expect(screen.getByTestId("line-origin-note")).toHaveTextContent(
        sp(`В панели цены: с НДС 22${NB}% по ставке КП, приведены к августу 2025 по ряду «${SERIES_1}».`)
      )
    );
  });

  it("панель без НДС и без ряда: положение «Без НДС» + «Номинал» совпадает", async () => {
    renderLine("?kp_line=7001&vat_mode=net&panel_vat=net");
    await waitFor(() =>
      expect(screen.getByTestId("line-origin-note")).toHaveTextContent("в том же виде, что в панели")
    );
    expect(
      within(screen.getByRole("region", { name: "Откуда пришли" })).getByRole("link", {
        name: "Вернуться к панели",
      })
    ).toHaveAttribute("href", "/tenders/5/rounds/8/our-price/offers/31?line=7001&vat_mode=net");
  });
});

describe("Строка в смете договора — положение панели в `single` (A5.6, A5.7)", () => {
  const back = () =>
    within(screen.getByRole("region", { name: "Откуда пришли" })).getByRole("link", { name: "Вернуться к панели" });
  const backParams = () => new URL(back().getAttribute("href") ?? "", "http://x").searchParams;
  const note = () => screen.getByTestId("line-origin-note");
  const PANEL_SINGLE =
    "?kp_line=7001&vat_mode=single&single_rate=20&panel_vat=single&panel_rate=20&panel_series=1&inflation_series_id=1&panel_inflation=1";

  it("«Вернуться к панели» из «Единая 20 %», ряд 1 и «Привести»: vat_mode=single&single_rate=20&series=1&inflation=adjust", async () => {
    renderLine(PANEL_SINGLE);
    await ready();
    expect(back().getAttribute("href")).toBe(
      "/tenders/5/rounds/8/our-price/offers/31?line=7001&vat_mode=single&single_rate=20&series=1&inflation=adjust"
    );
  });

  it("«Единая 20 % → Без НДС → Открыть в смете → Вернуться → Единая»: панель «Без НДС» несёт ставку 20, а не предвыбор", async () => {
    renderLine("?kp_line=7001&vat_mode=net&panel_vat=net&panel_rate=20");
    await ready();
    const params = backParams();
    expect(params.get("vat_mode")).toBe("net");
    expect(params.get("single_rate")).toBe("20");
    expect(params.has("inflation")).toBe(false);
  });

  it("старое panel_vat=shown читается как own: возврат — vat_mode=own, ряд из panel_inflation", async () => {
    renderLine("?kp_line=7001&vat_mode=single&single_rate=22&panel_vat=shown&panel_inflation=1&inflation_series_id=1");
    await ready();
    const params = backParams();
    expect(params.get("vat_mode")).toBe("own");
    expect(params.get("series")).toBe("1");
    expect(params.get("inflation")).toBe("adjust");
    expect(params.has("single_rate")).toBe(false);
  });

  it("страница в single 20, панель single 20 с тем же рядом: «в том же виде, что в панели» (ставки сравниваются числом: 20.00 и 20)", async () => {
    renderLine(
      "?kp_line=7001&vat_mode=single&single_rate=20&panel_vat=single&panel_rate=20.00&inflation_series_id=1&panel_inflation=1"
    );
    await waitFor(() => expect(note()).toHaveTextContent("Цены на странице — в том же виде, что в панели."));
  });

  it("панель single 22, страница single 20: не совпали — «В панели цены: с НДС 22 % по единой ставке»", async () => {
    renderLine("?kp_line=7001&vat_mode=single&single_rate=20&panel_vat=single&panel_rate=22&inflation_series_id=1&panel_inflation=1");
    await waitFor(() => expect(note()).toHaveTextContent(sp(`В панели цены: с НДС 22${NB}% по единой ставке`)));
  });

  it("панель «Своя ставка» при ставке КП 22 и страница single 22: тоже «в том же виде»", async () => {
    renderLine("?kp_line=7001&vat_mode=single&single_rate=22&panel_vat=own&inflation_series_id=1&panel_inflation=1");
    await waitFor(() => expect(note()).toHaveTextContent("Цены на странице — в том же виде, что в панели."));
  });
});

describe("Строка в смете договора — пометка «Смета не последняя»", () => {
  it("у последней сметы место есть и пустое", async () => {
    renderLine();
    await ready();
    expect(screen.getByTestId("line-estimate-not-latest")).toBeEmptyDOMElement();
  });

  it("у прежней сметы — пометка с номером и датой ДС", async () => {
    respondWith({
      estimate: {
        ...sampleContractLine.estimate,
        latest: false,
        latest_estimate: { amendment_no: 1, loaded_on: "2026-10-05" },
      },
    });
    renderLine();
    await ready();
    expect(screen.getByTestId("line-estimate-not-latest")).toHaveTextContent(
      "Смета не последняя: после неё загружена смета ДС № 1 от 05.10.2026; панель теперь берёт аналоги из неё"
    );
  });
});

describe("Строка в смете договора — ошибки (критерий 5, фронт)", () => {
  const RETURN_TO = { tender_id: 5, round_id: 8, offer_id: 31, kp_line_id: 7001 };

  it("первое открытие, line_not_found с return_to: текст ошибки и рабочая «Вернуться к панели»", async () => {
    server.use(
      http.get("/api/v1/contracts/:contractId/lines/:positionItemId", () =>
        HttpResponse.json(
          {
            detail: {
              code: "line_not_found",
              message: "Строки нет в смете договора.",
              return_to: RETURN_TO,
            },
          },
          { status: 404 }
        )
      )
    );
    renderLine("?kp_line=7001&panel_vat=shown&panel_inflation=3", 999);

    expect(
      await screen.findByText(/Этой строки нет в смете договора — возможно, смету заменили/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Вернитесь к панели: аналоги пересчитаны/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Вернуться к панели" })).toHaveAttribute(
      "href",
      "/tenders/5/rounds/8/our-price/offers/31?line=7001&vat_mode=own&series=3&inflation=adjust"
    );
    expect(screen.getByRole("link", { name: "К карточке договора" })).toHaveAttribute("href", "/contracts/1");
    expect(screen.queryByTestId("line-table")).not.toBeInTheDocument();
  });

  it("line_not_found без return_to: только ссылка на карточку договора", async () => {
    renderLine("", 999);

    expect(
      await screen.findByText(/Этой строки нет в смете договора — возможно, смету заменили/)
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "К карточке договора" })).toHaveAttribute("href", "/contracts/1");
    expect(screen.queryByRole("link", { name: "Вернуться к панели" })).not.toBeInTheDocument();
  });

  it("kp_line_not_found: «Открыть без панели» — тот же адрес без kp_line и panel_*", async () => {
    renderLine("?kp_line=9999&vat_mode=net&inflation_series_id=1&panel_vat=net&panel_inflation=1");

    expect(await screen.findByText("Строки КП из ссылки больше нет")).toBeInTheDocument();
    const href = screen.getByRole("link", { name: "Открыть без панели" }).getAttribute("href") ?? "";
    const [path, query] = href.split("?");
    expect(path).toBe("/contracts/1/lines/29932");
    const params = new URLSearchParams(query);
    expect(params.has("kp_line")).toBe(false);
    for (const key of ["panel_vat", "panel_rate", "panel_series", "panel_inflation"]) expect(params.has(key)).toBe(false);
    expect(params.get("vat_mode")).toBe("net");
    expect(params.get("inflation_series_id")).toBe("1");
  });

  it("прочие 404: общее «не найдено» со ссылкой на список договоров", async () => {
    server.use(
      http.get("/api/v1/contracts/:contractId/lines/:positionItemId", () =>
        HttpResponse.json(
          { detail: { code: "line_is_chapter", message: "Это раздел." } },
          { status: 404 }
        )
      )
    );
    renderLine();

    expect(await screen.findByText("Строка не найдена")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "К списку договоров" })).toHaveAttribute("href", "/contracts");
  });
});

describe("Строка в смете договора — загрузка", () => {
  it("до первого ответа — скелет, а не пустая страница", async () => {
    renderLine();
    expect(screen.getByTestId("line-skeleton")).toBeInTheDocument();
    await ready();
    expect(screen.queryByTestId("line-skeleton")).not.toBeInTheDocument();
  });

  it("предпосылка фикстуры: полоса не нужна без kp_line, origin образца — со ставкой 22", () => {
    expect(sampleContractLine.origin).toBeNull();
    expect(sampleContractLineOrigin.kp_rate).toBe("22");
  });
});

/**
 * Переход внутри приложения на другой адрес — ссылка, «назад» браузера. Тот же маршрут,
 * поэтому страница не перемонтируется и запрос получает прошлый ответ в `placeholderData`.
 */
function NavigateTo({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      перейти
    </button>
  );
}

function renderLineWithNav(search: string, to: string) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/contracts/:contractId/lines/:positionItemId" element={<ContractLinePage />} />
      </Routes>
      <LocationProbe />
      <NavigateTo to={to} />
    </>,
    { initialRoute: `/contracts/1/lines/${sampleContractLine.line_id}${search}` }
  );
}

describe("Строка в смете договора — прошлый ответ только той же строки (Review Focus 2)", () => {
  it.each([
    ["другая строка того же договора", `/contracts/1/lines/29933`],
    ["та же строка в другом договоре", `/contracts/2/lines/${sampleContractLine.line_id}`],
  ])("%s: на время запроса — скелет, а не цифры прошлой строки", async (_name, to) => {
    renderLineWithNav("", to);
    await ready();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get("/api/v1/contracts/:contractId/lines/:positionItemId", async () => {
        await gate;
        return HttpResponse.json(
          { detail: { code: "line_not_found", message: "Строки нет в смете договора." } },
          { status: 404 }
        );
      })
    );
    await userEvent.click(screen.getByRole("button", { name: "перейти" }));

    expect(await screen.findByTestId("line-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("line-row-29932")).not.toBeInTheDocument();
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();

    release();
    expect(
      await screen.findByText(/Этой строки нет в смете договора — возможно, смету заменили/)
    ).toBeInTheDocument();
  });
});

describe("Строка в смете договора — режим own_only не пишется из прошлого ответа (критерий 16)", () => {
  it("адрес сменили на «Без НДС» при базе неизвестной: пока идёт запрос, адрес держит net; режим own — из ответа", async () => {
    const ownOnly = {
      ...sampleContractLine,
      prices: { ...sampleContractLine.prices, base_rate: null, own_only: true, rate_options: [] },
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get("/api/v1/contracts/:contractId/lines/:positionItemId", async ({ request }) => {
        if (new URL(request.url).searchParams.get("vat_mode") === "net") await gate;
        return HttpResponse.json(ownOnly);
      })
    );
    renderLineWithNav("", `/contracts/1/lines/${sampleContractLine.line_id}?vat_mode=net`);
    await ready();
    expect(screen.getByRole("button", { name: "Без НДС" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "перейти" }));

    await new Promise((resolve) => setTimeout(resolve, 50));
    // Без сторожа эффект пишет own из прошлого ответа сразу — до ответа на net.
    expect(address().get("vat_mode")).toBe("net");
    expect(screen.getByTestId("recalc-overlay")).toBeInTheDocument();

    release();
    await waitFor(() => expect(address().get("vat_mode")).toBe("own"));
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
    expect(address().get("vat_mode")).toBe("own");
  });
});

describe("Кнопка скачивания исходного файла сметы", () => {
  const FILE = sampleContractLine.estimate.file!;
  const KP_FILE = { ...FILE, from_kp: true };

  /** Выгрузка файла: считает запросы; ответ ждёт `release()`, если он нужен. */
  function holdFile() {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get("/api/v1/import-jobs/:id/file", async ({ params }) => {
        calls.push(String(params.id));
        await gate;
        return new HttpResponse("PK-fake-xlsx", {
          headers: { "Content-Type": "application/octet-stream" },
        });
      })
    );
    return { calls, release };
  }

  function withFile(file: ContractLine["estimate"]["file"]) {
    respondWith({ estimate: { ...sampleContractLine.estimate, file } });
  }

  it("«Скачать файл сметы» для обычной сметы, «Скачать файл тендера» для копии КП", async () => {
    renderLine();
    await ready();
    expect(screen.getByRole("button", { name: "Скачать файл сметы" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Скачать файл тендера" })).not.toBeInTheDocument();
  });

  it("копия КП — текст «Скачать файл тендера»", async () => {
    withFile(KP_FILE);
    renderLine();
    await ready();
    expect(screen.getByRole("button", { name: "Скачать файл тендера" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Скачать файл сметы" })).not.toBeInTheDocument();
  });

  it("клик запрашивает файл своего задания один раз, повторный клик во время загрузки игнорируется", async () => {
    const { calls, release } = holdFile();
    renderLine();
    await ready();
    const button = screen.getByRole("button", { name: "Скачать файл сметы" });

    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    await userEvent.click(button);
    await userEvent.dblClick(button);
    expect(button).not.toBeDisabled();
    expect(button).toHaveTextContent("Скачать файл сметы");

    release();
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
    expect(calls).toEqual([String(FILE.import_job_id)]);
  });

  it("подсказка называет файл сметы", async () => {
    renderLine();
    await ready();
    await userEvent.hover(screen.getByRole("button", { name: "Скачать файл сметы" }));
    expect(
      await screen.findByText(`Исходный файл сметы, как его загрузили в договор: ${FILE.filename}`)
    ).toBeInTheDocument();
  });

  it("подсказка копии КП называет файл КП", async () => {
    withFile(KP_FILE);
    renderLine();
    await ready();
    await userEvent.hover(screen.getByRole("button", { name: "Скачать файл тендера" }));
    expect(
      await screen.findByText(
        `Смета договора взята из КП победителя. Файл — весь этап тендера, с предложениями всех участников: ${FILE.filename}`
      )
    ).toBeInTheDocument();
  });

  it("у сметы без файла кнопки нет", async () => {
    withFile(null);
    renderLine();
    await ready();
    expect(screen.queryByRole("button", { name: /Скачать файл/ })).not.toBeInTheDocument();
  });

  it("файл удалён ретенцией (410) — тост об этом, кнопка снова доступна", async () => {
    handlerState.fileOutcome = "purged";
    renderLine();
    await ready();
    const button = screen.getByRole("button", { name: "Скачать файл сметы" });

    await userEvent.click(button);

    expect(await screen.findByText(/удалён при очистке хранилища/)).toBeInTheDocument();
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "false"));
  });
});
