import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sheetsApi } from "@/services/api/sheets";
import { sampleSheet, sampleSheetList, sampleSheetListItem } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, spyOnDownload, waitForDialogFocus, readMultipart } from "@/test/utils";

import SheetsPage from "./SheetsPage";

afterEach(() => vi.restoreAllMocks());

function LocationProbe() {
  return <div data-testid="location">{useLocation().pathname}</div>;
}

function renderPage() {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/sheets" element={<SheetsPage />} />
        <Route path="/sheets/:sheetId" element={<div>Экран проверки</div>} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: "/sheets" }
  );
}

const XLSX = () => new File(["x"], "Ведомость тест.xlsx", {
  type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
});

const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;

/** Перехват загрузки: что ушло в форме, и что ответить. */
function captureUpload(respond: (form: FormData, call: number) => Response) {
  const forms: FormData[] = [];
  server.use(
    http.post("/api/v1/sheets", async ({ request }) => {
      const form = await readMultipart(request);
      forms.push(form);
      return respond(form, forms.length);
    })
  );
  return forms;
}

const created = () => HttpResponse.json(sampleSheet({ id: 7 }), { status: 201 });
const refusal = (code: string, extra: Record<string, unknown> = {}, status = 422) =>
  HttpResponse.json({ detail: { code, message: "сервер", ...extra } }, { status });

async function pickFile(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText(/Перетащите ведомость/);
  await user.upload(fileInput(), XLSX());
  return screen.findByRole("button", { name: "Проверить" });
}

describe("Ведомости: загрузка", () => {
  it("файл с объектом: уходит object_id, открывается проверка", async () => {
    const forms = captureUpload(created);
    const upload = vi.spyOn(sheetsApi, "upload");
    const user = userEvent.setup();
    renderPage();
    const submit = await pickFile(user);

    await user.click(screen.getByRole("combobox", { name: "Объект из базы" }));
    await user.click(await screen.findByRole("option", { name: /ЖК Северный/ }));
    await user.click(submit);

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/sheets/7"));
    expect(forms[0].get("object_id")).toBe("10");
    expect(forms[0].get("area")).toBeNull();
    // Имя и тело файла под jsdom в запросе теряются — смотрим, что отдано транспорту.
    expect(forms[0].has("file")).toBe(true);
    expect(upload.mock.calls[0][0].file.name).toBe("Ведомость тест.xlsx");
  });

  it("файл с площадью: уходит area без object_id", async () => {
    const forms = captureUpload(created);
    const user = userEvent.setup();
    renderPage();
    const submit = await pickFile(user);

    await user.type(screen.getByLabelText("Общая площадь, м²"), "25 000");
    await user.click(submit);

    await waitFor(() => expect(forms).toHaveLength(1));
    expect(forms[0].get("area")).toBe("25 000");
    expect(forms[0].get("object_id")).toBeNull();
  });

  it("файл без объекта и площади", async () => {
    const forms = captureUpload(created);
    const user = userEvent.setup();
    renderPage();
    await user.click(await pickFile(user));

    await waitFor(() => expect(forms).toHaveLength(1));
    expect([...forms[0].keys()]).toEqual(["file"]);
  });

  it("sheet_choice: выбор листа и повтор тем же файлом", async () => {
    const forms = captureUpload((_, call) =>
      call === 1 ? refusal("sheet_choice", { sheets: ["Лист1", "Смета 2"] }) : created()
    );
    const upload = vi.spyOn(sheetsApi, "upload");
    const user = userEvent.setup();
    renderPage();
    await user.click(await pickFile(user));

    await user.click(await screen.findByRole("radio", { name: "Смета 2" }));
    await user.click(screen.getByRole("button", { name: "Проверить" }));

    await waitFor(() => expect(forms).toHaveLength(2));
    expect(forms[1].get("sheet_name")).toBe("Смета 2");
    expect(upload.mock.calls[1][0].file).toBe(upload.mock.calls[0][0].file);
  });

  it.each([
    ["not_xlsx", {}, 422, "Файл не читается как книга Excel (.xlsx)"],
    ["too_large", {}, 422, "Слишком большой лист: не больше 20 000 строк"],
    ["column_missing", { column: "Ед. изм" }, 422, "нет графы «Ед. изм»"],
    ["area_invalid", {}, 422, "Площадь — число больше нуля"],
    ["object_not_found", {}, 422, "Выбранного объекта больше нет"],
  ])("отказ %s — своя фраза, форма и файл остаются", async (code, extra, status, phrase) => {
    captureUpload(() => refusal(code, extra, status));
    const user = userEvent.setup();
    renderPage();
    await user.click(await pickFile(user));

    expect(await screen.findByRole("alert")).toHaveTextContent(phrase);
    expect(screen.getByText("Ведомость тест.xlsx")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Проверить" })).toBeEnabled();
  });

  it("413 — фраза про размер файла", async () => {
    captureUpload(() => HttpResponse.json({ detail: "Файл больше 50 МБ." }, { status: 413 }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await pickFile(user));

    expect(await screen.findByRole("alert")).toHaveTextContent("Файл слишком большой");
  });

  it("«Отмена» убирает выбранный файл", async () => {
    const user = userEvent.setup();
    renderPage();
    await pickFile(user);
    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.getByText(/Перетащите ведомость/)).toBeInTheDocument();
    expect(screen.queryByText("Ведомость тест.xlsx")).not.toBeInTheDocument();
  });
});

describe("Ведомости: список", () => {
  const row = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;

  it("счётчики, вилка с подписью, кто и когда", async () => {
    renderPage();
    const first = await row("Ведомость пример.xlsx");
    expect(first).toHaveTextContent("2 вопроса");
    expect(first).toHaveTextContent("и ещё 4 замечания");
    expect(first).toHaveTextContent("3,6–5,4 млрд ₽");
    expect(first).toHaveTextContent("по 10 статьям из 12");
    expect(first).toHaveTextContent("test@example.com");
    expect(first).toHaveTextContent("29.12.2026");
    expect(first).toHaveTextContent("ЖК «Берег»");
    expect(within(first).getByRole("link", { name: "Ведомость пример.xlsx" })).toHaveAttribute("href", "/sheets/1");

    const second = await row("Ведомость паркинг.xlsx");
    expect(second).toHaveTextContent("Всё разобрано");
    expect(second).toHaveTextContent("без объекта");
    expect(within(second).getByRole("button", { name: "Указать площадь" })).toBeInTheDocument();
  });

  it("полная вилка подписана «Работы по ведомости»", async () => {
    const item = sampleSheetListItem();
    server.use(
      http.get("/api/v1/sheets", () =>
        HttpResponse.json([{ ...item, estimate: { ...item.estimate, is_full: true } }])
      )
    );
    renderPage();
    expect(await row("Ведомость пример.xlsx")).toHaveTextContent("Работы по ведомости");
  });

  it("отбор «Не разобраны» и поиск по файлу и объекту", async () => {
    const user = userEvent.setup();
    renderPage();
    await row("Ведомость паркинг.xlsx");

    await user.click(screen.getByRole("button", { name: "Не разобраны 1" }));
    expect(screen.queryByRole("link", { name: "Ведомость паркинг.xlsx" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ведомость пример.xlsx" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Все 2" }));
    await user.type(screen.getByRole("searchbox", { name: "Поиск ведомостей" }), "берег");
    expect(screen.queryByRole("link", { name: "Ведомость паркинг.xlsx" })).not.toBeInTheDocument();
  });

  it("удаление только при can_delete и только после подтверждения", async () => {
    let deleted = 0;
    server.use(
      http.delete("/api/v1/sheets/1", () => {
        deleted += 1;
        return new HttpResponse(null, { status: 204 });
      })
    );
    const user = userEvent.setup();
    renderPage();
    const first = await row("Ведомость пример.xlsx");
    const second = await row("Ведомость паркинг.xlsx");
    expect(within(second).queryByRole("button", { name: /Удалить/ })).not.toBeInTheDocument();

    await user.click(within(first).getByRole("button", { name: "Удалить: Ведомость пример.xlsx" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(deleted).toBe(0);
    await waitForDialogFocus("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(deleted).toBe(1));
  });

  it("скачивание из списка: есть вопросы — сначала окно с их числом", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/sheets/1/file", () => {
        calls += 1;
        return new HttpResponse("x");
      })
    );
    const user = userEvent.setup();
    renderPage();
    const first = await row("Ведомость пример.xlsx");
    await user.click(within(first).getByRole("button", { name: "Скачать: Ведомость пример.xlsx" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Остались вопросы без решения: 2");
    expect(calls).toBe(0);
  });

  it("скачивание из списка без вопросов — сразу, под именем из ответа", async () => {
    server.use(
      http.get("/api/v1/sheets/2/file", () =>
        new HttpResponse("x", {
          headers: { "Content-Disposition": "attachment; filename*=UTF-8''%D0%90.xlsx" },
        })
      )
    );
    const spy = spyOnDownload();
    try {
      const user = userEvent.setup();
      renderPage();
      const second = await row("Ведомость паркинг.xlsx");
      await user.click(within(second).getByRole("button", { name: "Скачать: Ведомость паркинг.xlsx" }));
      await waitFor(() => expect(spy.lastFilename()).toBe("А.xlsx"));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      spy.restore();
    }
  });

  it("первый вход: приглашение без отборов и таблицы", async () => {
    server.use(http.get("/api/v1/sheets", () => HttpResponse.json([])));
    renderPage();
    expect(await screen.findByText(/прикинем стоимость по нашим договорам/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("ошибка списка видна, загрузка остаётся", async () => {
    server.use(http.get("/api/v1/sheets", () => new HttpResponse(null, { status: 500 })));
    renderPage();
    expect(await screen.findByText("Не удалось получить ведомости.")).toBeInTheDocument();
    expect(screen.getByText(/Перетащите ведомость/)).toBeInTheDocument();
  });

  it("во время удаления прежний список виден под серым слоем", async () => {
    server.use(
      http.delete("/api/v1/sheets/1", async () => {
        await delay("infinite");
        return new HttpResponse(null, { status: 204 });
      }),
      http.get("/api/v1/sheets", () => HttpResponse.json(sampleSheetList()))
    );
    const user = userEvent.setup();
    renderPage();
    const first = await row("Ведомость пример.xlsx");
    await user.click(within(first).getByRole("button", { name: "Удалить: Ведомость пример.xlsx" }));
    await waitForDialogFocus("alertdialog");
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Удалить" }));

    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByText("Ведомость паркинг.xlsx")).toBeInTheDocument();
  });
});

describe("Ведомости: сколько было замечаний", () => {
  it("ориентира нет из-за индекса — в списке назван год", async () => {
    const item = sampleSheetListItem();
    server.use(
      http.get("/api/v1/sheets", () =>
        HttpResponse.json([
          { ...item, estimate: { ...item.estimate, low: null, high: null, counted: 0, missing_index_years: [2027] } },
        ])
      )
    );
    renderPage();
    expect(await screen.findByText("нет индекса инфляции за 2027 год")).toBeInTheDocument();
    expect(screen.queryByText("мало договоров")).not.toBeInTheDocument();
  });

  it("под «Всё разобрано» — «было N»", async () => {
    renderWithProviders(<SheetsPage />, { initialRoute: "/sheets" });
    const row = (await screen.findByRole("link", { name: "Ведомость паркинг.xlsx" })).closest("tr")!;
    expect(row).toHaveTextContent("Всё разобранобыло 31");
  });
});
