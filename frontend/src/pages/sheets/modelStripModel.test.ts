import { describe, expect, it } from "vitest";

import { sampleModelState } from "@/test/fixtures";

import { pollInterval, stripLines } from "./modelStripModel";

const titles = (patch: Parameters<typeof sampleModelState>[0]) => stripLines(sampleModelState(patch)).map((l) => l.title);
const never = { never_sent: true, total: null, needs_confirm: null, price_usd: null, done: 0 } as const;

describe("Полоса модели: строки", () => {
  it("ни одна не отправлялась — «ещё не проверяла», кнопка без цены", () => {
    const [line, ...rest] = stripLines(sampleModelState(never));
    expect(line.title).toBe("Модель ведомость ещё не проверяла");
    expect(line.action).toBe("send");
    expect(line.disabledReason).toBeNull();
    expect(rest).toEqual([]);
  });

  it.each([{ running: 1 }, { queued: 4 }])("идёт или ждёт: %o — «Модель проверяет»", (patch) => {
    const [line] = stripLines(sampleModelState({ done: 4, ...patch }));
    expect(line.title).toBe("Модель проверяет: готово 4 из 8");
    expect(line.action).toBeNull();
  });

  it("поток выключен — ждущие «Ждёт запуска», а идущая вручную «Модель проверяет»", () => {
    expect(titles({ done: 4, queued: 4, worker_on: false })).toEqual(["Ждёт запуска: готово 4 из 8"]);
    expect(titles({ done: 4, queued: 3, running: 1, worker_on: false })).toEqual(["Модель проверяет: готово 4 из 8"]);
  });

  it("названия заказчика не заданы — ждущие стоят, повтор закрыт, причина названа, опроса нет", () => {
    const state = sampleModelState({
      done: 3,
      queued: 4,
      failed: 1,
      failed_hashes: ["hash-f"],
      customer_names_missing: true,
    });
    const [waiting, failed] = stripLines(state);
    expect(waiting.title).toBe("Ждёт запуска: готово 3 из 8");
    expect(waiting.hint).toContain("не заданы названия заказчика");
    expect(failed.disabledReason).toContain("не заданы названия заказчика");
    expect(pollInterval(state)).toBe(false);
  });

  it("ждёт денег — с числом частей и временем", () => {
    const now = new Date();
    now.setHours(9, 40, 0, 0);
    const [line] = stripLines(sampleModelState({ done: 5, waiting_budget: 3, budget_frees_at: now.toISOString() }));
    expect(line.title).toBe("Ждёт денег: готово 5 из 8");
    expect(line.hint).toContain("3 части");
    expect(line.hint).toContain("09:40");
  });

  it("текст изменился — «Посмотреть и отправить»", () => {
    const [line] = stripLines(sampleModelState({ done: 7, needs_confirm: 1 }));
    expect(line.title).toBe("Текст изменился: 1 из 8 ждёт подтверждения");
    expect(line.action).toBe("review");
  });

  it("не удалось — «Повторить»", () => {
    const [line] = stripLines(sampleModelState({ done: 6, failed: 2, failed_hashes: ["a", "b"] }));
    expect(line.title).toBe("Не удалось проверить: 2 из 8");
    expect(line.action).toBe("retry");
  });

  it("всё готово — полосы нет", () => {
    expect(stripLines(sampleModelState())).toEqual([]);
  });

  it("четыре состояния сразу — заголовок по порядку таблицы, остальные ниже со своими кнопками", () => {
    const lines = stripLines(
      sampleModelState({ done: 4, running: 1, waiting_budget: 1, needs_confirm: 1, failed: 1, failed_hashes: ["a"] })
    );
    expect(lines.map((l) => l.title)).toEqual([
      "Модель проверяет: готово 4 из 8",
      "1 часть ждёт денег",
      "1 часть ждёт подтверждения",
      "1 часть не удалась",
    ]);
    expect(lines.map((l) => l.action)).toEqual([null, null, "review", "retry"]);
  });

  it("без идущих заголовком становится ожидание денег", () => {
    expect(titles({ done: 4, waiting_budget: 2, failed: 2, failed_hashes: ["a"] })).toEqual([
      "Ждёт денег: готово 4 из 8",
      "2 части не удались",
    ]);
  });
});

describe("Полоса модели: опрос", () => {
  it("3 с, пока идут или ждут очереди", () => {
    expect(pollInterval(sampleModelState({ running: 1 }))).toBe(3000);
    expect(pollInterval(sampleModelState({ queued: 1, waiting_budget: 1 }))).toBe(3000);
  });
  it("60 с при одном ожидании денег", () => {
    expect(pollInterval(sampleModelState({ waiting_budget: 2 }))).toBe(60_000);
  });
  it("иначе и при выключенном потоке — нет", () => {
    expect(pollInterval(sampleModelState())).toBe(false);
    expect(pollInterval(sampleModelState({ failed: 1, needs_confirm: 1 }))).toBe(false);
    expect(pollInterval(sampleModelState({ queued: 3, running: 1, worker_on: false }))).toBe(false);
  });
});
