import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { sampleModelState, sampleOutgoing, sampleOutgoingPart, sampleSheet } from "@/test/fixtures";
import { server } from "@/test/server";
import { DEFAULT_TEST_USER, renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { SheetModelState, SheetOutgoing } from "@/types/sheets";

import SheetCheckPage from "./SheetCheckPage";

const NEVER = sampleModelState({ never_sent: true, total: null, needs_confirm: null, price_usd: null, done: 0 });

interface Setup {
  model?: SheetModelState;
  outgoing?: () => SheetOutgoing;
  role?: "admin" | "member";
}

async function open({ model = NEVER, outgoing = () => sampleOutgoing(), role = "admin" }: Setup = {}) {
  const user = userEvent.setup();
  server.use(
    http.get("/api/auth/me", () => HttpResponse.json({ ...DEFAULT_TEST_USER, role })),
    http.get("/api/v1/sheets/1", () => HttpResponse.json(sampleSheet({ model }))),
    http.get("/api/v1/sheets/1/outgoing", () => HttpResponse.json(outgoing()))
  );
  renderWithProviders(
    <Routes>
      <Route path="/sheets/:sheetId" element={<SheetCheckPage />} />
    </Routes>,
    { initialRoute: "/sheets/1", initialUser: { ...DEFAULT_TEST_USER, role } }
  );
  const trigger = await screen.findByRole("button", { name: /Проверить моделью|Посмотреть и отправить/ });
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Что уйдёт модели" });
  await waitForDialogFocus();
  await within(dialog).findByRole("tab", { name: /Незнакомые слова/ });
  return { user, dialog, trigger };
}

const tab = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: RegExp) => {
  await user.click(within(dialog).getByRole("tab", { name }));
  return within(dialog).getByRole("tabpanel");
};
const send = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Имён, адресов и реквизитов нет, отправить" });

function captureChanges(respond: (body: Record<string, unknown>) => Response) {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.put("/api/v1/sheets/1/outgoing", async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return respond(body);
    })
  );
  return bodies;
}

const smaller = () =>
  HttpResponse.json(sampleOutgoing({ unfamiliar: [], totals: { rows: 2, parts: 1, price_usd: "0.2500" } }));

describe("Окно «Что уйдёт модели»", () => {
  it("четыре вкладки с числами, внизу строки, части и цена", async () => {
    const { dialog } = await open();
    expect(within(dialog).getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Незнакомые слова 2",
      "Весь текст 3",
      "Скрыто 2",
      "Не уйдут 3",
    ]);
    expect(dialog).toHaveTextContent("3 строки, 2 части, около 0,50 $");
  });

  it("«Весь текст» — ровно строки ответа и заголовки частей, без имени файла и объекта", async () => {
    const { user, dialog } = await open();
    const panel = await tab(user, dialog, /Весь текст/);
    expect(panel).toHaveTextContent("Кладка [объект] Norden");
    expect(panel).toHaveTextContent("Комментарий: Комментарий Axis");
    expect(panel).toHaveTextContent("Разделы, в которых начинается эта часть: 2 Отделка");
    expect(panel).not.toHaveTextContent("Фасад подрядчика");
    expect(dialog).not.toHaveTextContent("Ведомость пример.xlsx");
    expect(dialog).not.toHaveTextContent("ЖК «Берег»".concat(" · "));
  });

  it("поиск по тексту", async () => {
    const { user, dialog } = await open();
    const panel = await tab(user, dialog, /Весь текст/);
    const find = within(panel).getByRole("searchbox", { name: "Найти в тексте" });
    await user.type(find, "покраска");
    await waitFor(() => expect(panel).not.toHaveTextContent("Кладка"));
    expect(panel).toHaveTextContent("Покраска Axis");
    await user.clear(find);
    await user.type(find, "нетакого");
    expect(await within(panel).findByText("Такого текста нет.")).toBeInTheDocument();
  });

  it("«Скрыть слово» сохраняется сразу, числа и цена обновляются", async () => {
    const { user, dialog } = await open();
    const bodies = captureChanges(smaller);
    await user.click(within(dialog).getAllByRole("button", { name: "Скрыть слово" })[0]);
    await waitFor(() => expect(dialog).toHaveTextContent("2 строки, 1 часть, около 0,25 $"));
    expect(bodies).toEqual([{ revision: 1, hide: ["Norden"] }]);
    expect(within(dialog).getByRole("tab", { name: /Незнакомые слова/ })).toHaveTextContent("0");
  });

  it("после действия фокус остаётся в окне, хотя нажатая строка исчезла", async () => {
    const { user, dialog } = await open();
    captureChanges(smaller);
    within(dialog).getAllByRole("button", { name: "Скрыть слово" })[0].focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(dialog).toHaveTextContent("2 строки"));
    await waitFor(() => expect(within(dialog).getByRole("tab", { name: /Незнакомые/ })).toHaveFocus());
  });

  it("«Не отправлять строку» из слова и из текста", async () => {
    const { user, dialog } = await open();
    const bodies = captureChanges(() => HttpResponse.json(sampleOutgoing()));
    await user.click(within(dialog).getAllByRole("button", { name: "Не отправлять строку" })[0]);
    await waitFor(() => expect(bodies).toHaveLength(1));
    const panel = await tab(user, dialog, /Весь текст/);
    await waitFor(() => expect(send(dialog)).toBeEnabled());
    await user.click(within(panel).getByRole("button", { name: "Не отправлять строку 20" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([{ revision: 1, skip: [13] }, { revision: 1, skip: [20] }]);
  });

  it("«Скрыть везде» и отказ, если такого текста нет", async () => {
    const { user, dialog } = await open();
    const bodies = captureChanges(() =>
      HttpResponse.json({ detail: { code: "word_not_found", message: "x" } }, { status: 422 })
    );
    const panel = await tab(user, dialog, /Весь текст/);
    await user.type(within(panel).getByRole("textbox", { name: /надо скрыть/ }), "Марс{Enter}");
    expect(await screen.findByText("Такого текста в ведомости нет.")).toBeInTheDocument();
    expect(bodies).toEqual([{ revision: 1, hide: ["Марс"] }]);
    expect(within(panel).getByRole("textbox", { name: /надо скрыть/ })).toHaveValue("Марс");
  });

  it("вернуть слово и строку", async () => {
    const { user, dialog } = await open();
    const bodies = captureChanges(() => HttpResponse.json(sampleOutgoing()));
    const hidden = await tab(user, dialog, /Скрыто/);
    expect(hidden).toHaveTextContent("уйдёт «[объект]»");
    expect(within(hidden).getAllByRole("button", { name: "Вернуть" })).toHaveLength(1);
    await user.click(within(hidden).getByRole("button", { name: "Вернуть" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    const no = await tab(user, dialog, /Не уйдут/);
    await waitFor(() => expect(send(dialog)).toBeEnabled());
    await user.click(within(no).getByRole("button", { name: "Вернуть" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([{ revision: 1, show: ["Вяземский"] }, { revision: 1, restore: [16] }]);
  });

  it("причины задержки названы словами; admin отпускает слово", async () => {
    const { user, dialog } = await open();
    const bodies: unknown[] = [];
    server.use(
      http.post("/api/v1/sheets/1/outgoing/release", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(sampleOutgoing());
      })
    );
    const no = await tab(user, dialog, /Не уйдут/);
    expect(no).toHaveTextContent("Похоже на подрядчика «фасадстрой»");
    expect(no).toHaveTextContent("Есть телефон");
    expect(no).toHaveTextContent("Убрали вручную");
    await user.click(within(no).getByRole("button", { name: "Это обычное слово" }));
    await waitFor(() => expect(bodies).toEqual([{ revision: 1, kind: "contractor", text: "фасадстрой", rows_hash: "rows-hash" }]));
  });

  it("member кнопки «Это обычное слово» не видит", async () => {
    const { user, dialog } = await open({ role: "member" });
    const no = await tab(user, dialog, /Не уйдут/);
    expect(no).toHaveTextContent("Похоже на подрядчика");
    expect(within(no).queryByRole("button", { name: "Это обычное слово" })).not.toBeInTheDocument();
  });

  it("часть, не прошедшая проверку по заголовку, названа и не отправляется", async () => {
    const outgoing = () =>
      sampleOutgoing({
        parts: [
          sampleOutgoingPart(),
          sampleOutgoingPart({
            request_hash: "hash-b",
            row_nos: [20],
            lines: ["1|работа|Покраска|шт|5|"],
            blocked: true,
            header_block: { marks: ["address"], entries: [] },
          }),
        ],
      });
    const { user, dialog } = await open({ outgoing });
    const hashes: unknown[] = [];
    server.use(
      http.post("/api/v1/sheets/1/model", async ({ request }) => {
        hashes.push(await request.json());
        return HttpResponse.json(sampleSheet());
      })
    );
    const no = await tab(user, dialog, /Не уйдут/);
    expect(no).toHaveTextContent("Часть 2 целиком");
    expect(no).toHaveTextContent("в заголовке адрес");
    await user.click(send(dialog));
    await waitFor(() => expect(hashes).toEqual([{ hashes: ["hash-a"] }]));
  });

  it("отправляются отпечатки показанного текста, окно закрывается, фокус — на полосе", async () => {
    const { user, dialog } = await open();
    const bodies: unknown[] = [];
    server.use(
      http.post("/api/v1/sheets/1/model", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(
          sampleSheet({ model: sampleModelState({ done: 0, queued: 2, total: 2, worker_on: false }) })
        );
      })
    );
    await user.click(send(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(bodies).toEqual([{ hashes: ["hash-a", "hash-b"] }]);
    const box = screen.getByRole("region", { name: "Проверка моделью" });
    expect(box).toHaveTextContent("Ждёт запуска: готово 0 из 2");
    await waitFor(() => expect(box.contains(document.activeElement), document.activeElement?.outerHTML.slice(0, 200)).toBe(true));
  });

  it("названия заказчика не заданы — причина видна, отправить нельзя", async () => {
    const { dialog } = await open({ outgoing: () => sampleOutgoing({ customer_names_missing: true }) });
    expect(await within(dialog).findByText(/не заданы названия заказчика/)).toBeInTheDocument();
    expect(send(dialog)).toBeDisabled();
  });

  it("409 text_changed — окно остаётся и перечитывает текст", async () => {
    let reads = 0;
    const { user, dialog } = await open({
      outgoing: () => {
        reads += 1;
        return reads === 1
          ? sampleOutgoing()
          : sampleOutgoing({ totals: { rows: 1, parts: 1, price_usd: "0.1000" } });
      },
    });
    server.use(
      http.post("/api/v1/sheets/1/model", () =>
        HttpResponse.json({ detail: { code: "text_changed", message: "x" } }, { status: 409 })
      )
    );
    await user.click(send(dialog));
    expect(await within(dialog).findByText(/Текст изменился, пока окно было открыто/)).toBeInTheDocument();
    await waitFor(() => expect(dialog).toHaveTextContent("1 строка, 1 часть, около 0,10 $"));
  });

  it("повторное подтверждение: только изменившиеся части, остальное по переключателю", async () => {
    const { user, dialog } = await open({
      model: sampleModelState({ done: 1, total: 2, needs_confirm: 1, price_usd: "0.0600" }),
      outgoing: () =>
        sampleOutgoing({
          parts: [
            sampleOutgoingPart({ state: "done" }),
            sampleOutgoingPart({ request_hash: "hash-b", row_nos: [20], lines: ["1|работа|Покраска Axis|шт|5|"] }),
          ],
        }),
    });
    expect(dialog).toHaveTextContent("1 строка, 1 часть из 2, около 0,06 $");
    expect(within(dialog).getByRole("tab", { name: /Незнакомые слова/ })).toHaveTextContent("1");
    const panel = await tab(user, dialog, /Весь текст/);
    expect(panel).toHaveTextContent("Покраска Axis");
    expect(panel).not.toHaveTextContent("Кладка");
    await user.click(within(dialog).getByRole("switch", { name: "Показать всю ведомость" }));
    expect(panel).toHaveTextContent("Кладка");
  });

  it("закрытие возвращает фокус на кнопку, которая открыла окно", async () => {
    const { user, trigger } = await open();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("1 500 строк открываются и ищутся без заметной задержки", async () => {
    const nos = Array.from({ length: 1500 }, (_, i) => i + 1);
    const outgoing = () =>
      sampleOutgoing({
        parts: [sampleOutgoingPart({ row_nos: nos, lines: nos.map((n) => `${n}|работа|Строка номер ${n}|шт|1|`) })],
        unfamiliar: [],
        totals: { rows: 1500, parts: 1, price_usd: "0.5000" },
      });
    const { user, dialog } = await open({ outgoing });
    const started = performance.now();
    const panel = await tab(user, dialog, /Весь текст/);
    await user.type(within(panel).getByRole("searchbox", { name: "Найти в тексте" }), "1499");
    await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(1));
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);
});
