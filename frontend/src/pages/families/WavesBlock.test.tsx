import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { holdRequests } from "@/test/hold";
import { waveInfoFixture, waveSummaryFixture } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { renderWithProviders } from "@/test/utils";
import type { BudgetPause, WaveInfo } from "@/types/domain";

import { WavesBlock } from "./WavesBlock";

/**
 * Блок «Пересмотр семей» над очередями (спека пересмотра семей §8, макет `mockup.html`, экран
 * «Предложения»): строка на единицу из `status.waves`, четыре состояния, тексты — дословно по макету.
 */

const NOW = new Date("2026-12-04T11:00:00+00:00");

/** «ЧЧ:ММ» местного времени — так же, как печатает блок. */
function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function renderBlock(waves: WaveInfo[], budgetPause: BudgetPause | null = null, onOpenSummary = vi.fn()) {
  renderWithProviders(<WavesBlock waves={waves} budgetPause={budgetPause} onOpenSummary={onOpenSummary} />);
  return onOpenSummary;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

const WAITING = {
  wave_id: 21,
  state: "waiting" as const,
  last_edit_at: "2026-12-04T10:58:00+00:00",
  due_at: "2026-12-04T11:03:00+00:00",
  started_at: null,
  planned: null,
  answered: 0,
};

const WAITING_LATER = {
  state: "waiting" as const,
  last_edit_at: "2026-12-04T10:58:00+00:00",
  due_at: "2026-12-04T11:03:00+00:00",
  started_at: null,
  planned: null,
  answered: 0,
};

describe("WavesBlock — состав блока", () => {
  it("пустой список волн — блока нет", () => {
    renderBlock([]);
    expect(screen.queryByTestId("waves-block")).not.toBeInTheDocument();
    expect(screen.queryByText("Пересмотр семей")).not.toBeInTheDocument();
  });

  it("несколько волн одной единицы (идёт + ждёт) — строка на волну, а не на единицу", () => {
    renderBlock([
      waveInfoFixture({ wave_id: 31 }),
      waveInfoFixture({ wave_id: 32, ...WAITING_LATER }),
    ]);

    const rows = screen.getAllByTestId("wave-row");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["running", "waiting"]);
  });

  it("заголовок и подзаголовок — по макету; строка на единицу, единица — символом из справочника", async () => {
    renderBlock([
      waveInfoFixture(),
      waveInfoFixture({ wave_id: 12, unit_id: 5, unit_code: "M2", state: "done", finished_at: "2026-12-04T10:20:00+00:00" }),
      waveInfoFixture({ wave_id: 13, unit_id: null, unit_code: null }),
    ]);

    expect(screen.getByRole("heading", { name: "Пересмотр семей" })).toBeInTheDocument();
    expect(
      screen.getByText("после правок справочника ИИ сам переспрашивает контексты единицы и применяет уверенные ответы")
    ).toBeInTheDocument();
    const rows = screen.getAllByTestId("wave-row");
    expect(rows).toHaveLength(3);
    await waitFor(() => expect(within(rows[0]).getByText("м³")).toBeInTheDocument());
    expect(within(rows[1]).getByText("м²")).toBeInTheDocument();
    expect(within(rows[2]).getByText("без единицы")).toBeInTheDocument();
  });
});

describe("WavesBlock — «Ждёт конца правок»", () => {
  it("печатает возраст последней правки и время до старта, кнопки «Сводка» нет", () => {
    renderBlock([waveInfoFixture(WAITING)]);

    const row = screen.getByTestId("wave-row");
    expect(row).toHaveAttribute("data-state", "waiting");
    expect(within(row).getByText("Ждёт конца правок")).toBeInTheDocument();
    expect(row).toHaveTextContent(
      "последняя правка семей 2 мин назад, волна начнётся через ≈ 3 мин, если правок больше не будет"
    );
    expect(within(row).getByRole("button", { name: "Начать сейчас" })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "Сводка" })).not.toBeInTheDocument();
  });

  it("срок прошёл, а тик ещё не запустил: «с минуты на минуту»", () => {
    renderBlock([waveInfoFixture({ ...WAITING, due_at: "2026-12-04T10:59:30+00:00" })]);
    expect(screen.getByTestId("wave-row")).toHaveTextContent(
      "последняя правка семей 2 мин назад, волна начнётся с минуты на минуту, если правок больше не будет"
    );
  });

  it("«Начать сейчас» зовёт start-now этой волны; пока идёт запрос, слой «Сохраняем…» над прежними строками", async () => {
    const user = userEvent.setup();
    handlerState.waveSummaries[21] = waveSummaryFixture({ wave_id: 21, state: "waiting", started_at: null, finished_at: null });
    const hold = holdRequests("post", "/api/v1/semantic/waves/21/start-now");
    renderBlock([waveInfoFixture(WAITING)]);

    await user.click(screen.getByRole("button", { name: "Начать сейчас" }));

    const overlay = await screen.findByTestId("recalc-overlay");
    expect(overlay).toHaveTextContent("Сохраняем…");
    expect(screen.getByTestId("wave-row")).toHaveTextContent("Ждёт конца правок");
    hold.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });

  it("после «Начать сейчас» запрос ушёл ровно один раз и с номером волны", async () => {
    const user = userEvent.setup();
    handlerState.waveSummaries[21] = waveSummaryFixture({ wave_id: 21, state: "waiting", started_at: null, finished_at: null });
    renderBlock([waveInfoFixture(WAITING)]);

    await user.click(screen.getByRole("button", { name: "Начать сейчас" }));

    await waitFor(() => expect(handlerState.waveRequests).toEqual(["start-now:21"]));
  });
});

describe("WavesBlock — «Идёт»", () => {
  it("прогресс «X из Y» и три числа; «Сводка» открывает сводку этой волны", async () => {
    const user = userEvent.setup();
    const onOpenSummary = renderBlock([waveInfoFixture()]);

    const row = screen.getByTestId("wave-row");
    expect(row).toHaveAttribute("data-state", "running");
    expect(within(row).getByText("Идёт")).toBeInTheDocument();
    expect(row).toHaveTextContent("1 246 из 2 010");
    expect(row).toHaveTextContent("сменено само 21");
    expect(row).toHaveTextContent("в очередь 2");
    expect(row).toHaveTextContent("ИИ сомневается 17");
    expect(within(row).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "62");
    expect(within(row).queryByRole("button", { name: "Начать сейчас" })).not.toBeInTheDocument();

    await user.click(within(row).getByRole("button", { name: "Сводка" }));
    expect(onOpenSummary).toHaveBeenCalledWith(11);
  });

  it("«сменено само» — и назначенные, и сменённые контексты", () => {
    renderBlock([waveInfoFixture({ counts: { assigned: 5, changed: 21 } })]);
    expect(screen.getByTestId("wave-row")).toHaveTextContent("сменено само 26");
  });
});

describe("WavesBlock — «Ждёт бюджета»", () => {
  const BUDGET = waveInfoFixture({ wave_id: 14, state: "budget", planned: 1681, answered: 1369 });

  it("при паузе — «продолжим в ЧЧ:ММ» из budget_pause.until и «осталось N из M»", () => {
    const until = "2026-12-04T11:30:00+00:00";
    renderBlock([BUDGET], { until, source: "openrouter_key_limit", limit_usd: null, spend_usd: null, attempt_id: 5 });

    const row = screen.getByTestId("wave-row");
    expect(row).toHaveAttribute("data-state", "budget");
    expect(within(row).getByText("Ждёт бюджета")).toBeInTheDocument();
    expect(row).toHaveTextContent(`суточный лимит исчерпан, продолжим в ${hhmm(until)} · осталось 312 из 1 681`);
    expect(within(row).getByRole("button", { name: "Сводка" })).toBeInTheDocument();
  });

  it("без паузы (суточный бюджет) срока нет, остаток — есть", () => {
    renderBlock([BUDGET]);
    const row = screen.getByTestId("wave-row");
    expect(row).toHaveTextContent("суточный лимит исчерпан · осталось 312 из 1 681");
    expect(row).not.toHaveTextContent("продолжим");
  });
});

describe("WavesBlock — «Готово»", () => {
  it("время окончания и пять чисел: проверено, назначено, сменено, в очередь, ИИ сомневается", async () => {
    const user = userEvent.setup();
    const finished = "2026-12-04T11:20:00+00:00";
    const onOpenSummary = renderBlock([
      waveInfoFixture({
        wave_id: 12,
        state: "done",
        finished_at: finished,
        planned: 292,
        answered: 292,
        counts: { assigned: 12, changed: 7, queued: 3, doubt: 9 },
      }),
    ]);

    const row = screen.getByTestId("wave-row");
    expect(row).toHaveAttribute("data-state", "done");
    expect(within(row).getByText("Готово")).toBeInTheDocument();
    expect(row).toHaveTextContent(`сегодня, ${hhmm(finished)}`);
    expect(row).toHaveTextContent("проверено 292");
    expect(row).toHaveTextContent("назначено 12");
    expect(row).toHaveTextContent("сменено 7");
    expect(row).toHaveTextContent("в очередь 3");
    expect(row).toHaveTextContent("ИИ сомневается 9");

    await user.click(within(row).getByRole("button", { name: "Сводка" }));
    expect(onOpenSummary).toHaveBeenCalledWith(12);
  });

  it("волна не сегодняшняя — дата перед временем", () => {
    const finished = "2026-12-02T15:05:00+00:00";
    renderBlock([waveInfoFixture({ state: "done", finished_at: finished })]);
    expect(screen.getByTestId("wave-row")).toHaveTextContent(`02.12, ${hhmm(finished)}`);
  });
});

describe("WavesBlock — охват волны (спека охвата волны §7.3)", () => {
  const COMPOSITION = { touched: 12, search: 5, control: 3, full: 0, expanded: 0, kept: 40 };
  const NARROW_LINE = "по правке 12 · найдено поиском 5 · контроль 3 · оставлено с прошлым ответом 40";

  function scopeLine(): HTMLElement | null {
    return screen.queryByTestId("wave-scope");
  }

  it("narrow идёт: строка охвата из состава волны", () => {
    renderBlock([waveInfoFixture({ scope: "narrow", composition: COMPOSITION })]);

    expect(scopeLine()).toHaveTextContent(NARROW_LINE);
    expect(scopeLine()).not.toHaveTextContent("расхождений");
  });

  it("narrow готова: с хвостом «(расхождений из-за правки нет)»", () => {
    renderBlock([
      waveInfoFixture({
        state: "done",
        finished_at: "2026-12-04T11:20:00+00:00",
        scope: "narrow",
        composition: COMPOSITION,
      }),
    ]);

    expect(scopeLine()).toHaveTextContent(`${NARROW_LINE} (расхождений из-за правки нет)`);
  });

  it("expanded по контролю: «волна расширена до полной» в строке волны и причина с названием семьи ниже", () => {
    renderBlock([
      waveInfoFixture({
        scope: "expanded",
        expansion: {
          reason: "control",
          at: "2026-12-04T11:10:00+00:00",
          family_id: 811,
          family_title: "Монтаж водосточных желобов",
          source_wave_id: null,
        },
      }),
    ]);

    expect(screen.getByTestId("wave-row")).toHaveTextContent("волна расширена до полной");
    expect(scopeLine()).toHaveTextContent(
      "контроль: ответ ушёл в правленую семью «Монтаж водосточных желобов» — спрашиваем всю единицу"
    );
  });

  it("expanded по остатку: «принят остаток расширенной волны»", () => {
    renderBlock([
      waveInfoFixture({
        scope: "expanded",
        expansion: { reason: "inherited", at: "2026-12-04T11:10:00+00:00", family_id: null, family_title: null, source_wave_id: 9 },
      }),
    ]);

    expect(screen.getByTestId("wave-row")).toHaveTextContent("волна расширена до полной");
    expect(scopeLine()).toHaveTextContent("принят остаток расширенной волны");
    expect(scopeLine()).not.toHaveTextContent("контроль:");
  });

  it.each([
    ["share", "сразу полная: сужение не экономит"],
    ["unit_change", "сразу полная: семья сменила единицу"],
    ["forced", "сразу полная: принят остаток расширенной волны"],
  ] as const)("full, причина %s: «%s»", (reason, text) => {
    renderBlock([waveInfoFixture({ scope: "full", scope_reason: reason })]);

    expect(scopeLine()).toHaveTextContent(text);
    expect(screen.getByTestId("wave-row")).not.toHaveTextContent("волна расширена");
  });

  it.each(["revision", "policy1"] as const)("full, причина %s, и ждущая волна — строки охвата нет", (reason) => {
    renderBlock([waveInfoFixture({ scope: "full", scope_reason: reason })]);
    expect(scopeLine()).not.toBeInTheDocument();
  });

  it("ждущая волна (scope null) — строки охвата нет", () => {
    renderBlock([waveInfoFixture({ ...WAITING, scope: null, composition: null })]);
    expect(scopeLine()).not.toBeInTheDocument();
  });
});
