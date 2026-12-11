import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { holdRequests } from "@/test/hold";
import { waveSummaryFixture } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { WaveSummary } from "@/types/domain";

import { WaveSummarySheet } from "./WaveSummarySheet";

/**
 * Сводка волны (спека пересмотра семей §6.5, §6.7, §8; макет `mockup.html`, экран «Сводка волны»):
 * Sheet с поводом, временем, расходом, строками исходов и ссылками, откат с подтверждением по
 * `preview_hash`. Тексты — дословно по макету.
 */

const WAVE_ID = 12;

/** «ЧЧ:ММ» местного времени — так же, как печатает панель. */
function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function dayMonth(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function renderSheet(summary: WaveSummary = waveSummaryFixture(), onClose = vi.fn()) {
  handlerState.waveSummaries[summary.wave_id] = summary;
  renderWithProviders(<WaveSummarySheet waveId={summary.wave_id} onClose={onClose} />);
  return onClose;
}

async function panel() {
  return screen.findByRole("dialog", { name: "Пересмотр семей м²" });
}

function outcome(name: string): HTMLElement {
  const row = screen
    .getAllByTestId("wave-outcome")
    .find((el) => el.getAttribute("data-outcome") === name);
  if (row === undefined) throw new Error(`нет строки исхода ${name}`);
  return row;
}

describe("WaveSummarySheet — шапка панели", () => {
  it("закрытая панель (waveId = null) запросов не шлёт и ничего не рисует", () => {
    renderWithProviders(<WaveSummarySheet waveId={null} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(handlerState.waveRequests).toEqual([]);
  });

  it("заголовок с единицей, пояснение, повод, время и расход — по макету", async () => {
    const summary = waveSummaryFixture();
    renderSheet(summary);

    const sheet = await panel();
    expect(handlerState.waveRequests).toEqual([`summary:${WAVE_ID}`]);
    expect(within(sheet).getByText("Подтверждать ничего не нужно. Здесь видно, что ИИ сделал сам и что оставил вам.")).toBeInTheDocument();

    const first = summary.edits[0].created_at;
    const last = summary.edits[1].created_at;
    expect(within(sheet).getByText("Повод")).toBeInTheDocument();
    expect(sheet).toHaveTextContent(
      `правки семей ${dayMonth(first)}, ${hhmm(first)}–${hhmm(last)}: новая «Монтаж водосточных желобов», изменена «Монтаж ограждений»`
    );
    expect(within(sheet).getByText("Шла")).toBeInTheDocument();
    expect(sheet).toHaveTextContent(`${hhmm(summary.started_at as string)}–${hhmm(summary.finished_at as string)}`);
    expect(within(sheet).getByText("Запросов модели")).toBeInTheDocument();
    expect(sheet).toHaveTextContent("292 · $0,41");
  });

  it("волна ещё идёт: «Шла» показывает «с ЧЧ:ММ, ещё идёт»", async () => {
    const summary = waveSummaryFixture({
      state: "running",
      finished_at: null,
      rollback: { allowed: false, reason: "running", count: 3 },
    });
    renderSheet(summary);

    const sheet = await panel();
    expect(sheet).toHaveTextContent(`с ${hhmm(summary.started_at as string)}, ещё идёт`);
  });

  it("«Закрыть» зовёт onClose", async () => {
    const user = userEvent.setup();
    const onClose = renderSheet();

    const sheet = await panel();
    await user.click(within(sheet).getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("сводка не получена — сообщение вместо цифр", async () => {
    server.use(http.get("/api/v1/semantic/waves/:id", () => new HttpResponse(null, { status: 500 })));
    renderWithProviders(<WaveSummarySheet waveId={WAVE_ID} onClose={vi.fn()} />);

    expect(await screen.findByText("Не удалось получить сводку волны.")).toBeInTheDocument();
  });
});

describe("WaveSummarySheet — строки исходов", () => {
  it("числа и пояснения макета", async () => {
    renderSheet();
    await panel();

    const checked = outcome("checked");
    expect(checked).toHaveTextContent("292");
    expect(checked).toHaveTextContent("проверено");
    expect(checked).toHaveTextContent(
      "все контексты без семьи и с незакреплённой семьёй, плюс 4 закреплённых, которых касалась правка"
    );
    expect(outcome("assigned")).toHaveTextContent("12семья назначенаконтексты без семьи");
    expect(outcome("changed")).toHaveTextContent("7семья сменена");
    expect(outcome("changed")).toHaveTextContent("незакреплённые, уверенность ≥ 0,95");
    expect(outcome("pending")).toHaveTextContent("2ждёт смены");
    expect(outcome("pending")).toHaveTextContent("у контекста есть вариант: семья сменится, когда запишутся значения новой");
    expect(outcome("queued")).toHaveTextContent("3в очереди у вас");
    expect(outcome("queued")).toHaveTextContent("2 без семьи, 1 уверенное возражение закреплённому");
    expect(outcome("doubt")).toHaveTextContent("9ИИ сомневается");
    expect(outcome("doubt")).toHaveTextContent("семья осталась прежней, ИИ предлагал другую ниже порога");
    expect(outcome("yielded")).toHaveTextContent("1уступил вашему решению");
    expect(outcome("yielded")).toHaveTextContent("у контекста уже ждёт ваша смена семьи");
    expect(outcome("confirmed")).toHaveTextContent("258без изменений");
    expect(outcome("confirmed")).toHaveTextContent("ИИ подтвердил прежнюю семью");
  });

  it("строки с нулём, которых нет в макете, не печатаются; ненулевые — печатаются", async () => {
    renderSheet(waveSummaryFixture({ counts: { pending: 0, yielded: 0, unapplied: 3, stale: 2, held: 0 } }));
    await panel();

    expect(
      screen.getAllByTestId("wave-outcome").some((el) => el.getAttribute("data-outcome") === "pending")
    ).toBe(false);
    expect(outcome("unapplied")).toHaveTextContent("3");
    expect(outcome("stale")).toHaveTextContent("2");
  });
});

describe("WaveSummarySheet — очередь на отправку и бюджет", () => {
  const has = (key: string) =>
    screen.getAllByTestId("wave-outcome").some((el) => el.getAttribute("data-outcome") === key);

  it("задания в очереди без блокировки — «в очереди на отправку», без «ждут бюджета»", async () => {
    renderSheet(waveSummaryFixture({ counts: { sending: 3, budget_wait: 0 } }));
    await panel();

    expect(outcome("sending")).toHaveTextContent("3в очереди на отправку");
    expect(has("budget")).toBe(false);
    expect(screen.queryByText("ждут бюджета")).not.toBeInTheDocument();
  });

  it("задания при блокировке бюджета — «ждут бюджета», без «в очереди на отправку»", async () => {
    renderSheet(waveSummaryFixture({ counts: { sending: 0, budget_wait: 2 } }));
    await panel();

    expect(outcome("budget")).toHaveTextContent("2ждут бюджета");
    expect(has("sending")).toBe(false);
    expect(screen.queryByText("в очереди на отправку")).not.toBeInTheDocument();
  });
});

describe("WaveSummarySheet — ссылки", () => {
  it("«показать» у «ждёт смены» ведёт в журнал по волне; у «уступил» ссылок нет; ссылки подчёркнуты", async () => {
    renderSheet();
    await panel();

    const link = within(outcome("pending")).getByRole("link", { name: "показать" });
    expect(link).toHaveAttribute("href", `/families?tab=journal&wave=${WAVE_ID}`);
    expect(link).toHaveClass("underline");
    expect(within(outcome("yielded")).queryByRole("link")).not.toBeInTheDocument();
  });

  it("«в журнал» ведёт в журнал по волне", async () => {
    renderSheet();
    await panel();

    for (const name of ["assigned", "changed"]) {
      expect(within(outcome(name)).getByRole("link", { name: "в журнал" })).toHaveAttribute(
        "href",
        `/families?tab=journal&wave=${WAVE_ID}`
      );
    }
  });

  it("«к очереди»: без семьи — «Семья из списка», возражения — «Смена семьи», обе с единицей", async () => {
    renderSheet();
    await panel();

    const links = within(outcome("queued")).getAllByRole("link", { name: /к очереди/ });
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/families?tab=suggestions&queue=list&unit=5",
      "/families?tab=suggestions&queue=change&unit=5",
    ]);
  });

  it("единица волны не названа — в адресе «none»", async () => {
    renderSheet(waveSummaryFixture({ unit_id: null, unit_code: null }));
    await screen.findByRole("dialog", { name: "Пересмотр семей без единицы" });

    const link = within(outcome("queued")).getAllByRole("link", { name: /к очереди/ })[0];
    expect(link).toHaveAttribute("href", "/families?tab=suggestions&queue=list&unit=none");
  });

  it("«отбор в журнале» ведёт на отбор «ИИ сомневается» с единицей волны", async () => {
    renderSheet();
    await panel();

    expect(within(outcome("doubt")).getByRole("link", { name: "отбор в журнале" })).toHaveAttribute(
      "href",
      "/families?tab=journal&doubts=1&unit=5"
    );
  });

  it("ссылка закрывает панель", async () => {
    const user = userEvent.setup();
    const onClose = renderSheet();
    await panel();

    await user.click(within(outcome("assigned")).getByRole("link", { name: "в журнал" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("WaveSummarySheet — откат", () => {
  it("кнопка «Откатить волну…» и пояснение с числом записей", async () => {
    renderSheet();
    const sheet = await panel();

    expect(within(sheet).getByRole("button", { name: "Откатить волну…" })).toBeEnabled();
    expect(sheet).toHaveTextContent(
      "Вернёт прежние семьи у 19 контекстов, которые волна назначила или сменила. Ваши более поздние решения откат не трогает. Каждую запись можно отменить и по одной — в журнале."
    );
  });

  it("окно показывает числа предпросмотра; подтверждение шлёт показанный preview_hash и закрывает окно", async () => {
    const user = userEvent.setup();
    renderSheet();
    const sheet = await panel();

    await user.click(within(sheet).getByRole("button", { name: "Откатить волну…" }));

    const dialog = await screen.findByRole("dialog", { name: "Откатить волну м²?" });
    await within(dialog).findByText("Вернём прежние семьи");
    expect(dialog).toHaveTextContent("Вернём прежние семьи19");
    expect(dialog).toHaveTextContent("Не тронем: вы правили после волны1");
    expect(dialog).toHaveTextContent("Не тронем: более поздний ответ ИИ0");
    expect(dialog).toHaveTextContent("Не тронем: состояние контекста изменилось0");
    await user.click(within(dialog).getByRole("button", { name: "Откатить" }));

    await waitFor(() =>
      expect(handlerState.waveRequests).toContain(`rollback:${WAVE_ID}:rollback-hash-1`)
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Откатить волну м²?" })).not.toBeInTheDocument()
    );
  });

  it("предпросмотр до подтверждения откат не шлёт", async () => {
    const user = userEvent.setup();
    renderSheet();
    const sheet = await panel();

    await user.click(within(sheet).getByRole("button", { name: "Откатить волну…" }));
    await screen.findByText("Вернём прежние семьи");

    expect(handlerState.waveRequests.filter((r) => r.startsWith("rollback:"))).toEqual([]);
    expect(handlerState.waveRequests).toContain(`rollback-preview:${WAVE_ID}`);
  });

  it("409 preview_changed: сообщение, новый предпросмотр, второе подтверждение — с новым хэшем", async () => {
    const user = userEvent.setup();
    handlerState.waveRollbackConflictsLeft = 1;
    renderSheet();
    const sheet = await panel();

    await user.click(within(sheet).getByRole("button", { name: "Откатить волну…" }));
    const dialog = await screen.findByRole("dialog", { name: "Откатить волну м²?" });
    await within(dialog).findByText("Вернём прежние семьи");
    await user.click(within(dialog).getByRole("button", { name: "Откатить" }));

    expect(
      await within(dialog).findByText("Набор записей изменился, пока окно было открыто. Проверьте новые числа и подтвердите ещё раз.")
    ).toBeInTheDocument();
    await waitFor(() => expect(dialog).toHaveTextContent("Вернём прежние семьи18"));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Откатить" })).toBeEnabled());
    await user.click(within(dialog).getByRole("button", { name: "Откатить" }));

    await waitFor(() =>
      expect(handlerState.waveRequests.filter((r) => r.startsWith("rollback:"))).toEqual([
        `rollback:${WAVE_ID}:rollback-hash-1`,
        `rollback:${WAVE_ID}:rollback-hash-1-next`,
      ])
    );
  });

  it.each([
    ["running", 3, "Волна ещё работает"],
    ["not_done", 0, "Волна ещё работает"],
    ["held", 4, "4 запроса ждут решения по приватности"],
    ["held", 1, "1 запрос ждёт решения по приватности"],
    ["held", 5, "5 запросов ждут решения по приватности"],
    ["unapplied", 2, "Есть неприменённые ответы: 2"],
  ] as const)("откат недопустим (%s, %i): кнопка неактивна, рядом причина", async (reason, count, text) => {
    renderSheet(waveSummaryFixture({ rollback: { allowed: false, reason, count } }));
    const sheet = await panel();

    expect(within(sheet).getByRole("button", { name: "Откатить волну…" })).toBeDisabled();
    expect(within(sheet).getByTestId("rollback-reason")).toHaveTextContent(text);
  });

  it("волна занята к моменту предпросмотра (409 wave_rollback_busy): окно называет причину и подтвердить не даёт", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/v1/semantic/waves/:id/rollback/preview", () =>
        HttpResponse.json(
          { detail: { code: "wave_rollback_busy", message: "busy", reason: "held", count: 2 } },
          { status: 409 }
        )
      )
    );
    renderSheet();
    const sheet = await panel();

    await user.click(within(sheet).getByRole("button", { name: "Откатить волну…" }));

    const dialog = await screen.findByRole("dialog", { name: "Откатить волну м²?" });
    expect(await within(dialog).findByText("2 запроса ждут решения по приватности")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Откатить" })).toBeDisabled();
  });

  it("пока сводка перечитывается после отката, цифры остаются на сером слое", async () => {
    const user = userEvent.setup();
    renderSheet();
    const sheet = await panel();
    await user.click(within(sheet).getByRole("button", { name: "Откатить волну…" }));
    const dialog = await screen.findByRole("dialog", { name: "Откатить волну м²?" });
    await within(dialog).findByText("Вернём прежние семьи");

    const hold = holdRequests("get", `/api/v1/semantic/waves/${WAVE_ID}`);
    await user.click(within(dialog).getByRole("button", { name: "Откатить" }));

    const overlay = await screen.findByTestId("recalc-overlay");
    expect(overlay).toBeInTheDocument();
    expect(outcome("assigned")).toHaveTextContent("12");
    hold.release();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });
});

describe("WaveSummarySheet — охват волны (спека охвата волны §7.3)", () => {
  it("narrow: строка охвата из состава волны, без ссылки на расширение", async () => {
    renderSheet(
      waveSummaryFixture({
        scope: "narrow",
        composition: { touched: 12, search: 5, control: 3, full: 0, expanded: 0, kept: 40 },
      })
    );
    const dialog = await panel();

    expect(within(dialog).getByTestId("wave-scope")).toHaveTextContent(
      "по правке 12 · найдено поиском 5 · контроль 3 · оставлено с прошлым ответом 40 (расхождений из-за правки нет)"
    );
    expect(within(within(dialog).getByTestId("wave-scope")).queryByRole("link")).not.toBeInTheDocument();
  });

  it("expanded: «волна расширена до полной», причина и ссылка «в журнал» по волне", async () => {
    renderSheet(
      waveSummaryFixture({
        scope: "expanded",
        expansion: {
          reason: "control",
          at: "2026-12-04T11:10:00+00:00",
          family_id: 811,
          family_title: "Монтаж водосточных желобов",
          source_wave_id: null,
        },
      })
    );
    const dialog = await panel();

    const line = within(dialog).getByTestId("wave-scope");
    expect(line).toHaveTextContent("волна расширена до полной");
    expect(line).toHaveTextContent(
      "контроль: ответ ушёл в правленую семью «Монтаж водосточных желобов» — спрашиваем всю единицу"
    );
    expect(within(line).getByRole("link", { name: "в журнал" })).toHaveAttribute(
      "href",
      `/families?tab=journal&wave=${WAVE_ID}`
    );
  });

  it("full по причине «share»: «сразу полная: сужение не экономит»; при policy1 строки нет", async () => {
    renderSheet(waveSummaryFixture({ scope: "full", scope_reason: "share" }));
    const dialog = await panel();
    expect(within(dialog).getByTestId("wave-scope")).toHaveTextContent("сразу полная: сужение не экономит");
  });

  it("full по причине «policy1» — строки охвата нет", async () => {
    renderSheet(waveSummaryFixture({ scope: "full", scope_reason: "policy1" }));
    const dialog = await panel();
    expect(within(dialog).queryByTestId("wave-scope")).not.toBeInTheDocument();
  });
});
