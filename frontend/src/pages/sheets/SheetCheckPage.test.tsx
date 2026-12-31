import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sampleSheet, sampleSheetGroups, sheetGroup, sheetRow } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, spyOnDownload, waitForDialogFocus, readMultipart } from "@/test/utils";
import type { SheetCheck, SheetFindingGroup, SheetRowDecision } from "@/types/sheets";

import SheetCheckPage from "./SheetCheckPage";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function renderCheck(search = "") {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/sheets/:sheetId" element={<SheetCheckPage />} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: `/sheets/1${search}` }
  );
}

function serve(build: () => SheetCheck) {
  server.use(http.get("/api/v1/sheets/1", () => HttpResponse.json(build())));
}

const DONE: SheetRowDecision = { action: "keep", value: null, by: "test@example.com", at: "2026-12-30T10:00:00+03:00" };

function decided(groups: SheetFindingGroup[], keys: string[], decision: SheetRowDecision = DONE) {
  return groups.map((g) => ({
    ...g,
    rows: g.rows.map((r) => (keys.includes(r.key) ? { ...r, decision } : r)),
  }));
}

/** Перехват решения: тело запроса и ответ сервера. */
function captureDecisions(respond: (body: { items: string[]; action: string; value?: string }) => Response | Promise<Response>) {
  const bodies: { items: string[]; action: string; value?: string; revision: number }[] = [];
  server.use(
    http.post("/api/v1/sheets/1/decisions", async ({ request }) => {
      const body = (await request.json()) as (typeof bodies)[number];
      bodies.push(body);
      return respond(body);
    })
  );
  return bodies;
}

const withDecided = (keys: string[], decision?: SheetRowDecision) =>
  HttpResponse.json(sampleSheet({ groups: decided(sampleSheetGroups(), keys, decision) }));

const list = () => screen.getByRole("region", { name: "Замечания" });
const panel = () => screen.getByRole("complementary", { name: "Замечание" });
const line = (id: string) => document.querySelector(`[data-finding="${id}"]`) as HTMLElement;
const lineIds = () => [...list().querySelectorAll("[data-finding]")].map((e) => e.getAttribute("data-finding"));
const headings = () => within(list()).getAllByRole("heading").map((h) => h.textContent);
const ready = () => screen.findByRole("region", { name: "Замечания" });

afterEach(() => vi.restoreAllMocks());

describe("Проверка: раскладки и порядок", () => {
  it("части: две линии разделов; порядок — вопросы с важными сверху, статьи, опечатки", async () => {
    renderCheck();
    await ready();
    const ways = screen.getByRole("group", { name: "Разделы ведомости" });
    expect(within(ways).getByRole("heading", { name: "Фиксированная часть" })).toBeInTheDocument();
    expect(within(ways).getByRole("heading", { name: "Опциональная часть" })).toBeInTheDocument();
    expect(lineIds()).toEqual(["q-month", "q-zero", "art-2", "typo-1", "art-1", "typo-2"]);
    expect(headings()[0]).toContain("Сначала вопросы");
    expect(within(line("q-month")).getByText("важный вопрос")).toBeInTheDocument();
  });

  it("разделы верхнего уровня без частей: одна линия без заголовков частей", async () => {
    const sheet = sampleSheet();
    serve(() => ({ ...sheet, parts: [], sections: sheet.sections.map((s) => ({ ...s, part: null })) }));
    renderCheck();
    await ready();
    const ways = screen.getByRole("group", { name: "Разделы ведомости" });
    expect(within(ways).queryByRole("heading")).not.toBeInTheDocument();
    expect(within(ways).getAllByRole("button")).toHaveLength(3);
  });

  it("файл без разделов: линии нет, «Остальные замечания»", async () => {
    const groups = sampleSheetGroups().map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, section: null, part: null })) }));
    serve(() => sampleSheet({ parts: [], sections: [], groups }));
    renderCheck();
    await ready();
    expect(screen.queryByRole("group", { name: "Разделы ведомости" })).not.toBeInTheDocument();
    expect(headings().map((h) => h!.replace(/\d+ замечани.*/, ""))).toEqual(["Сначала вопросы", "Остальные замечания"]);
  });

  it("раздел без замечаний выключен; нажатие на раздел отбирает и пишет в адрес", async () => {
    const user = userEvent.setup();
    renderCheck();
    await ready();
    expect(screen.getByRole("button", { name: /1\.2 Котлован/ })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /2\.2 Фасады/ }));
    expect(lineIds()).toEqual(["art-1", "typo-2"]);
    expect(screen.getByTestId("location")).toHaveTextContent("section=40");
  });

  it("обновление страницы сохраняет вид, раздел и открытое замечание", async () => {
    renderCheck("?kind=typo&section=40&f=typo-2");
    await ready();
    expect(lineIds()).toEqual(["typo-2"]);
    expect(screen.getByRole("button", { name: /Опечатки/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /2\.2 Фасады/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(panel()).getByText(/Опечатка, графа «Наименование»/)).toBeInTheDocument();
  });

  it("нажатие на замечание открывает его и пишет в адрес", async () => {
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(within(line("q-zero")).getByRole("button", { name: /Количество 0 без пояснения/ }));
    expect(screen.getByTestId("location")).toHaveTextContent("f=q-zero");
    expect(within(panel()).getByRole("heading", { name: "Количество 0 без пояснения" })).toBeInTheDocument();
  });

  it("раздел без статьи: сказано, что графа пустая, а при готовой замене пояснения нет", async () => {
    renderCheck("?f=art-2");
    await ready();
    expect(line("art-2")).toHaveTextContent("Графа «Статья» пустая.");
    expect(line("art-1")).not.toHaveTextContent("Графа «Статья» пустая.");
  });

  it("названий правил и кодов на экране нет", async () => {
    renderCheck();
    await ready();
    expect(document.body.textContent).not.toMatch(/quantity_|month_one|article_missing|number_repeat|typo|question|accept|keep/);
  });

  it("сводка: сколько осталось по видам", async () => {
    serve(() => sampleSheet({ groups: decided(sampleSheetGroups(), ["k-typo-1"]) }));
    renderCheck();
    await ready();
    expect(screen.getByText("осталось из 6 замечаний")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Опечатки/ })).toHaveTextContent("осталось 1 из 2");
  });

  it("файл похож на КП — предупреждение", async () => {
    serve(() => sampleSheet({ looks_like_offer: true }));
    renderCheck();
    await ready();
    expect(screen.getByText(/похож на КП/)).toBeInTheDocument();
  });

  it("чужой номер — «Ведомость не найдена»", async () => {
    renderWithProviders(
      <Routes>
        <Route path="/sheets/:sheetId" element={<SheetCheckPage />} />
      </Routes>,
      { initialRoute: "/sheets/99" }
    );
    expect(await screen.findByText("Ведомость не найдена")).toBeInTheDocument();
  });
});

describe("Проверка: решения", () => {
  it("«Принять» шлёт ключи и меняет экран по ответу", async () => {
    const bodies = captureDecisions(() => withDecided(["k-typo-1"], { ...DONE, action: "accept" }));
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(within(line("typo-1")).getByRole("button", { name: "Принять" }));

    expect(await within(line("typo-1")).findByText("Принято")).toBeInTheDocument();
    expect(bodies[0]).toEqual({ items: ["k-typo-1"], action: "accept", revision: 1 });
    expect(screen.getByRole("button", { name: /Опечатки/ })).toHaveTextContent("осталось 1 из 2");
  });

  it("«Нет» оставляет как есть, «Вернуть» отменяет", async () => {
    const bodies = captureDecisions(() => withDecided(["k-typo-1"]));
    const undone: unknown[] = [];
    server.use(
      http.delete("/api/v1/sheets/1/decisions", async ({ request }) => {
        undone.push(await request.json());
        return HttpResponse.json(sampleSheet());
      })
    );
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(within(line("typo-1")).getByRole("button", { name: "Нет" }));
    expect(await within(line("typo-1")).findByText("Оставлено")).toBeInTheDocument();
    expect(bodies[0].action).toBe("keep");

    await user.click(within(line("typo-1")).getByRole("button", { name: "Вернуть замечание" }));
    expect(await within(line("typo-1")).findByRole("button", { name: "Принять" })).toBeInTheDocument();
    expect(undone[0]).toEqual({ items: ["k-typo-1"], revision: 1 });
  });

  it("«Исправить» в двух строках: значение и оба ключа; открывается следующее", async () => {
    const bodies = captureDecisions(() => withDecided(["k-month-1", "k-month-2"], { ...DONE, action: "answer", value: "24" }));
    const user = userEvent.setup();
    renderCheck("?f=q-month");
    await ready();
    const fix = within(panel()).getByRole("button", { name: "Исправить в 2 строках" });
    expect(fix).toBeDisabled();
    await user.type(within(panel()).getByLabelText("Срок, мес"), "24");
    await user.click(fix);

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("f=q-zero"));
    expect(bodies[0]).toEqual({ items: ["k-month-1", "k-month-2"], action: "answer", value: "24", revision: 1 });
    expect(within(line("q-month")).getByText("Исправлено")).toBeInTheDocument();
  });

  it("статья без подсказки: выбирается из списка, уходит код", async () => {
    const bodies = captureDecisions(() => withDecided(["k-art-2"], { ...DONE, action: "answer", value: "1.2. Обеспечение финансовых условий" }));
    const user = userEvent.setup();
    renderCheck("?f=art-2");
    await ready();
    await user.click(within(panel()).getByRole("combobox", { name: "Статья" }));
    await user.click(await screen.findByRole("option", { name: "1.2. Обеспечение финансовых условий" }));
    await user.click(within(panel()).getByRole("button", { name: "Исправить" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].value).toBe("1.2");
  });

  it("отказ сервера: вид прежний, причина видна, набранный ответ цел", async () => {
    captureDecisions(() =>
      HttpResponse.json({ detail: { code: "value_invalid", message: "Значение не подходит для этой графы." } }, { status: 422 })
    );
    const user = userEvent.setup();
    renderCheck("?f=q-zero");
    await ready();
    await user.type(within(panel()).getByLabelText("Количество, мес"), "абв");
    await user.click(within(panel()).getByRole("button", { name: "Исправить" }));

    expect(await screen.findByText("Значение не подходит для этой графы.")).toBeInTheDocument();
    expect(within(panel()).getByLabelText("Количество, мес")).toHaveValue("абв");
    expect(within(line("q-zero")).queryByText("Исправлено")).not.toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("f=q-zero");
  });

  it("409 sheet_changed перечитывает проверку", async () => {
    let reads = 0;
    serve(() => sampleSheet({ revision: ++reads }));
    captureDecisions(() => HttpResponse.json({ detail: { code: "sheet_changed", message: "Файл заменили." } }, { status: 409 }));
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(within(line("typo-1")).getByRole("button", { name: "Принять" }));
    await waitFor(() => expect(reads).toBe(2));
    expect(await screen.findByText("Файл ведомости заменили — проверка перечитана.")).toBeInTheDocument();
  });

  it("во время записи прежние данные под серым слоем", async () => {
    captureDecisions(async () => {
      await delay("infinite");
      return new HttpResponse(null);
    });
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(within(line("typo-1")).getByRole("button", { name: "Принять" }));
    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(line("typo-1")).toHaveTextContent("гаранития");
  });

  it("расчётная ячейка: «Принять» и «Исправить» недоступны, подпись, «Оставить» работает", async () => {
    const formula = sheetGroup({
      id: "f",
      rows: [sheetRow({ key: "k-f", row_no: 5, quantity: "0", text: "0", editable: false })],
    });
    const formulaTypo = sheetGroup({
      id: "ft",
      kind: "typo",
      rule: "typo",
      column: "title",
      fragment: "мусра",
      replacement: "мусора",
      rows: [sheetRow({ key: "k-ft", row_no: 6, title: "Вывоз мусра", text: "Вывоз мусра", editable: false })],
    });
    serve(() => sampleSheet({ groups: [formula, formulaTypo] }));
    const bodies = captureDecisions(() => HttpResponse.json(sampleSheet({ groups: decided([formula, formulaTypo], ["k-f"]) })));
    const user = userEvent.setup();
    renderCheck("?f=f");
    await ready();
    expect(within(panel()).getByText("в ячейке расчёт, исправьте в Excel")).toBeInTheDocument();
    expect(within(panel()).getByRole("button", { name: "Исправить" })).toBeDisabled();
    expect(within(line("ft")).getByRole("button", { name: "Принять" })).toBeDisabled();
    await user.click(within(panel()).getByRole("button", { name: "Оставить как есть" }));
    await waitFor(() => expect(bodies[0]).toMatchObject({ items: ["k-f"], action: "keep" }));
  });

  it("«Принять все»: только при отборе опечаток или статей, число и ключи показанных", async () => {
    const bodies = captureDecisions(() => withDecided(["k-typo-2"], { ...DONE, action: "accept" }));
    const user = userEvent.setup();
    renderCheck();
    await ready();
    expect(screen.queryByRole("button", { name: /Принять все/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Вопросы/ }));
    expect(screen.queryByRole("button", { name: /Принять все/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Статьи/ }));
    // Из двух статей без подсказки одна: массово принимать можно только с готовой заменой.
    expect(screen.getByRole("button", { name: "Принять все статьи (1)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Опечатки/ }));
    expect(screen.getByRole("button", { name: "Принять все опечатки (2)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /2\.2 Фасады/ }));
    await user.click(screen.getByRole("button", { name: "Принять все опечатки (1)" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ items: ["k-typo-2"], action: "accept", revision: 1 });
  });
});

describe("Проверка: скачивание и замена файла", () => {
  function fileHandlers(counter: { file: number; changes: number }) {
    server.use(
      http.get("/api/v1/sheets/1/file", () => {
        counter.file += 1;
        return new HttpResponse("x", { headers: { "Content-Disposition": "attachment; filename*=UTF-8''a.xlsx" } });
      }),
      http.get("/api/v1/sheets/1/changes", () => {
        counter.changes += 1;
        return new HttpResponse("x", { headers: { "Content-Disposition": "attachment; filename*=UTF-8''b.xlsx" } });
      })
    );
  }

  it("остались вопросы — окно называет их число; можно вернуться или скачать", async () => {
    const counter = { file: 0, changes: 0 };
    fileHandlers(counter);
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(screen.getByRole("button", { name: "Скачать ведомость" }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Остались вопросы без решения: 2");
    await waitForDialogFocus();
    await user.click(within(dialog).getByRole("button", { name: "Вернуться" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(counter.file).toBe(0);

    await user.click(screen.getByRole("button", { name: "Скачать ведомость" }));
    dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();
    await user.click(within(dialog).getByRole("button", { name: "Скачать" }));
    await waitFor(() => expect(counter.file).toBe(1));
  });

  it("вопросов нет — файл сразу, даже с опечатками и статьями", async () => {
    serve(() => sampleSheet({ groups: sampleSheetGroups().filter((g) => g.kind !== "question") }));
    const counter = { file: 0, changes: 0 };
    fileHandlers(counter);
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(screen.getByRole("button", { name: "Скачать ведомость" }));
    await waitFor(() => expect(counter.file).toBe(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("список правок скачивается отдельно, под своим именем", async () => {
    const counter = { file: 0, changes: 0 };
    fileHandlers(counter);
    const spy = spyOnDownload();
    try {
      const user = userEvent.setup();
      renderCheck();
      await ready();
      await user.click(screen.getByRole("button", { name: "Список правок" }));
      await waitFor(() => expect(spy.lastFilename()).toBe("b.xlsx"));
      expect(counter).toEqual({ file: 0, changes: 1 });
    } finally {
      spy.restore();
    }
  });

  it("отказ скачивания виден на экране", async () => {
    server.use(
      http.get("/api/v1/sheets/1/changes", () =>
        HttpResponse.json({ detail: "Файл ведомости больше не хранится." }, { status: 410 })
      )
    );
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(screen.getByRole("button", { name: "Список правок" }));
    expect(await screen.findByText("Файл ведомости больше не хранится.")).toBeInTheDocument();
  });

  it("замена файла: сколько решений перешло и сколько принять заново", async () => {
    const forms: FormData[] = [];
    server.use(
      http.put("/api/v1/sheets/1/file", async ({ request }) => {
        forms.push(await readMultipart(request));
        return HttpResponse.json({ kept: 3, dropped: 2, revision: 2 });
      })
    );
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(["x"], "новый.xlsx"));
    expect(await screen.findByText(/Перешло решений: 3, принять заново: 2/)).toBeInTheDocument();
    expect(forms[0].get("revision")).toBe("1");
  });

  it("замена: выбор листа повторяет тем же файлом", async () => {
    const forms: FormData[] = [];
    server.use(
      http.put("/api/v1/sheets/1/file", async ({ request }) => {
        forms.push(await readMultipart(request));
        return forms.length === 1
          ? HttpResponse.json({ detail: { code: "sheet_choice", message: "m", sheets: ["А", "Б"] } }, { status: 422 })
          : HttpResponse.json({ kept: 0, dropped: 0, revision: 2 });
      })
    );
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(["x"], "новый.xlsx"));
    await user.click(await screen.findByRole("radio", { name: "Б" }));
    await waitForDialogFocus();
    await user.click(screen.getByRole("button", { name: "Проверить" }));
    await waitFor(() => expect(forms).toHaveLength(2));
    expect(forms[1].get("sheet_name")).toBe("Б");
  });

  it("объект или площадь меняются из шапки", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put("/api/v1/sheets/1/target", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(sampleSheet({ object: null, area: "25000" }));
      })
    );
    const user = userEvent.setup();
    renderCheck();
    await ready();
    await user.click(screen.getByRole("button", { name: "Изменить объект или площадь" }));
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();
    await user.type(within(dialog).getByLabelText("Общая площадь, м²"), "25000");
    await user.click(within(dialog).getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByText(/25\s000 м²/)).toBeInTheDocument();
    expect(bodies[0]).toEqual({ area: "25000" });
  });
});

describe("Проверка: длинный список", () => {
  const many = () =>
    Array.from({ length: 400 }, (_, i) =>
      sheetGroup({ id: `g${i}`, rows: [sheetRow({ key: `k${i}`, row_no: 100 + i, title: `Строка ${i}` })] })
    );

  it("400 замечаний рисуются пачками", async () => {
    serve(() => sampleSheet({ groups: many() }));
    renderCheck();
    await ready();
    const batches = list().querySelectorAll("[data-batch]");
    expect(batches).toHaveLength(8);
    expect(batches[0].querySelectorAll("[data-finding]")).toHaveLength(50);
    expect(batches[0]).toHaveClass("[content-visibility:auto]");
  });

  it("«Дальше» прокручивает к замечанию и переносит фокус", async () => {
    serve(() => sampleSheet({ groups: many() }));
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    const user = userEvent.setup();
    renderCheck("?f=g60");
    await ready();
    expect(within(panel()).getByText("61 из 400")).toBeInTheDocument();
    await user.click(within(panel()).getByRole("button", { name: "Дальше" }));

    expect(screen.getByTestId("location")).toHaveTextContent("f=g61");
    await waitFor(() => expect(line("g61").contains(document.activeElement)).toBe(true));
    expect(scrolled).toContain(line("g61"));
  });
});

describe("Проверка: панель опечатки", () => {
  it("вид замечания не повторён под заголовком", async () => {
    const group = sheetGroup({
      id: "typo-x",
      kind: "typo",
      rule: "typo",
      column: "title",
      why: "опечатка",
      replacement: "мусора",
      fragment: "мусра",
      rows: [sheetRow({ key: "k-x", row_no: 5, title: "Вывоз мусра", text: "Вывоз мусра" })],
    });
    serve(() => sampleSheet({ groups: [group] }));
    renderCheck();
    await ready();
    expect(within(panel()).queryByText("опечатка", { exact: true })).not.toBeInTheDocument();
    expect(within(panel()).getByText("Опечатка, графа «Наименование»")).toBeInTheDocument();
  });
});
