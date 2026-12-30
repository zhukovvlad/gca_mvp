import { screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { focusManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sampleModelState, sampleSheet } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { SheetModelState } from "@/types/sheets";

import SheetCheckPage from "./SheetCheckPage";

function renderCheck() {
  return renderWithProviders(
    <Routes>
      <Route path="/sheets/:sheetId" element={<SheetCheckPage />} />
    </Routes>,
    { initialRoute: "/sheets/1" }
  );
}

/** Отдаёт состояния по очереди, последнее повторяется. */
function serve(...states: SheetModelState[]) {
  const calls = { count: 0 };
  server.use(
    http.get("/api/v1/sheets/1", () => {
      const model = states[Math.min(calls.count, states.length - 1)];
      calls.count += 1;
      return HttpResponse.json(sampleSheet({ model }));
    })
  );
  return calls;
}

const strip = () => screen.findByRole("region", { name: "Проверка моделью" });
const ready = () => screen.findByRole("region", { name: "Замечания" });

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
});

describe("Полоса модели на экране проверки", () => {
  it("ни разу не отправляли — кнопка без цены открывает окно", async () => {
    const user = userEvent.setup();
    serve(sampleModelState({ never_sent: true, total: null, needs_confirm: null, price_usd: null, done: 0 }));
    renderCheck();
    await user.click(within(await strip()).getByRole("button", { name: "Проверить моделью" }));
    expect(await screen.findByRole("dialog", { name: "Что уйдёт модели" })).toBeInTheDocument();
  });

  it("всё готово — полосы нет", async () => {
    serve(sampleModelState());
    renderCheck();
    await ready();
    expect(screen.queryByRole("region", { name: "Проверка моделью" })).not.toBeInTheDocument();
  });

  it("поток выключен — кнопки работают, ждущие «Ждёт запуска», замечания видны", async () => {
    serve(
      sampleModelState({
        done: 3,
        queued: 4,
        failed: 1,
        failed_hashes: ["hash-f"],
        retry_price_usd: "0.0600",
        worker_on: false,
      })
    );
    renderCheck();
    const box = await strip();
    expect(box).toHaveTextContent("Ждёт запуска: готово 3 из 8");
    expect(within(box).getByRole("button", { name: "Повторить, около 0,06 $" })).toBeEnabled();
    expect(within(box).queryByRole("button", { name: /Запустить/ })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Замечания" })).toBeInTheDocument();
  });

  it("«Повторить» отправляет отпечатки неудавшихся и окна не открывает", async () => {
    const user = userEvent.setup();
    serve(sampleModelState({ done: 7, failed: 1, failed_hashes: ["hash-f"], retry_price_usd: "0.0600" }));
    const bodies: unknown[] = [];
    server.use(
      http.post("/api/v1/sheets/1/model/retry", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(sampleSheet({ model: sampleModelState({ done: 7, queued: 1, worker_on: false }) }));
      })
    );
    renderCheck();
    await user.click(within(await strip()).getByRole("button", { name: "Повторить, около 0,06 $" }));
    await waitFor(async () => expect(await strip()).toHaveTextContent("Ждёт запуска: готово 7 из 8"));
    expect(bodies).toEqual([{ hashes: ["hash-f"] }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("409 на повторе: состояние перечитывается", async () => {
    const user = userEvent.setup();
    const calls = serve(sampleModelState({ done: 7, failed: 1, failed_hashes: ["hash-f"] }));
    server.use(
      http.post("/api/v1/sheets/1/model/retry", () =>
        HttpResponse.json({ detail: { code: "text_changed", message: "Текст изменился." } }, { status: 409 })
      )
    );
    renderCheck();
    await user.click(within(await strip()).getByRole("button", { name: /Повторить/ }));
    await waitFor(() => expect(calls.count).toBe(2));
  });

  it("«Посмотреть и отправить» открывает окно", async () => {
    const user = userEvent.setup();
    serve(sampleModelState({ done: 7, needs_confirm: 1, price_usd: "0.0600" }));
    renderCheck();
    await user.click(within(await strip()).getByRole("button", { name: "Посмотреть и отправить, около 0,06 $" }));
    expect(await screen.findByRole("dialog", { name: "Что уйдёт модели" })).toBeInTheDocument();
  });

  it("опрос: открытый на «Ждёт денег» доходит до готовности без перезагрузки", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = serve(
      sampleModelState({ done: 5, waiting_budget: 3 }),
      sampleModelState({ done: 5, running: 3 }),
      sampleModelState()
    );
    renderCheck();
    expect(await strip()).toHaveTextContent("Ждёт денег");
    await act(() => vi.advanceTimersByTimeAsync(50_000));
    expect(calls.count).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(await strip()).toHaveTextContent("Модель проверяет");
    expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Проверка моделью" })).not.toBeInTheDocument());
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(calls.count).toBe(3);
  });

  it("поток выключен — опроса нет, возврат на вкладку даёт один запрос", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = serve(sampleModelState({ done: 4, queued: 4, worker_on: false }));
    renderCheck();
    await strip();
    await act(() => vi.advanceTimersByTimeAsync(200_000));
    expect(calls.count).toBe(1);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(calls.count).toBe(2);
  });

  it("новые замечания с опросом не переключают открытое в панели", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const full = sampleSheet({ model: sampleModelState() });
    let count = 0;
    server.use(
      http.get("/api/v1/sheets/1", () => {
        count += 1;
        return HttpResponse.json(
          count === 1
            ? sampleSheet({ model: sampleModelState({ running: 1 }), groups: full.groups.filter((g) => g.id === "typo-1") })
            : full
        );
      })
    );
    renderCheck();
    const panel = () => screen.getByRole("complementary", { name: "Замечание" });
    await ready();
    expect(panel()).toHaveTextContent("Банковская гаранития на аванс");
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    await waitFor(() => expect(document.querySelector('[data-finding="q-month"]')).not.toBeNull());
    expect(panel()).toHaveTextContent("Банковская гаранития на аванс");
  });
});
