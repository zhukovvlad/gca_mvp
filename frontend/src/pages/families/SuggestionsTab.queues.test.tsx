import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { revisionUnitFixture } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";

import { SuggestionsTab } from "./SuggestionsTab";

/**
 * Очереди «Новая» и «Ошибки» внутри вкладки «Предложения» (спека semantic-suggestions
 * §2.12): переключатель, счётчики, фильтры, решения и их последствия для экрана.
 * Данные — фикстура `handlers.ts`: «Новая» 4 строки (две в м²), «Ошибки» 2 задания и
 * 5 задержанных (три из них несёт одна строка единицы м²).
 */

async function renderTab(onOpenFamily?: (id: number) => void) {
  const queryClient = createTestQueryClient();
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  renderWithProviders(<SuggestionsTab onOpenFamily={onOpenFamily} />, { queryClient });
  await screen.findAllByTestId("suggestion-group");
  return { invalidate };
}

function invalidatedKeys(invalidate: { mock: { calls: unknown[][] } }): string[] {
  return invalidate.mock.calls.map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey));
}

async function openQueue(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole("tab", { name }));
}

afterEach(() => {
  localStorage.clear();
});

describe("SuggestionsTab — переключатель очередей", () => {
  it("три очереди со счётчиками: список, новая, ошибки вместе с задержанными", async () => {
    await renderTab();

    await waitFor(() => expect(screen.getByRole("tab", { name: /Новая/ })).toHaveTextContent("4"));
    expect(screen.getByRole("tab", { name: /Семья из списка/ })).toHaveTextContent("6");
    await waitFor(() => expect(screen.getByRole("tab", { name: /Ошибки/ })).toHaveTextContent("7"));
  });

  it("«Новая»: строки очереди, фильтры полосы и «многовладельческие» пропадают", async () => {
    const user = userEvent.setup();
    await renderTab();

    await openQueue(user, /Новая/);

    expect(await screen.findByTestId("new-queue")).toBeInTheDocument();
    expect(screen.getAllByTestId("new-row")).toHaveLength(4);
    expect(screen.queryAllByTestId("suggestion-group")).toHaveLength(0);
    expect(screen.queryByLabelText("Уверенность")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("только многовладельческие")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Единица")).toBeInTheDocument();
  });

  it("«Новая»: единица фильтрует эту очередь, запрос идёт с queue=new и unit", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Новая/);
    await screen.findByTestId("new-queue");

    await user.click(screen.getByLabelText("Единица"));
    await user.click(await screen.findByRole("option", { name: "м²" }));

    await waitFor(() => {
      const newRequests = handlerState.suggestionsRequests.filter((q) => q.includes("queue=new"));
      expect(new URLSearchParams(newRequests.at(-1)).get("unit")).toBe("5");
    });
    await waitFor(() => expect(screen.getAllByTestId("new-row")).toHaveLength(2));
  });

  it("«Ошибки»: задания и задержанные, фильтра единицы нет", async () => {
    const user = userEvent.setup();
    await renderTab();

    await openQueue(user, /Ошибки/);

    expect(await screen.findByTestId("errors-queue")).toBeInTheDocument();
    expect(screen.getAllByTestId("error-job")).toHaveLength(2);
    expect(screen.getByTestId("privacy-hold")).toBeInTheDocument();
    expect(screen.queryByLabelText("Единица")).not.toBeInTheDocument();
  });

  it("возврат в «Семья из списка» возвращает группы и фильтр полосы", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Ошибки/);
    await screen.findByTestId("errors-queue");

    await openQueue(user, /Семья из списка/);

    expect(await screen.findAllByTestId("suggestion-group")).toHaveLength(3);
    expect(screen.getByLabelText("Уверенность")).toBeInTheDocument();
  });
});

describe("SuggestionsTab — решения в очередях «Новая» и «Ошибки»", () => {
  it("«Завести семью…»: строка уходит из очереди, счётчик убывает, баннера «список семей изменён» нет", async () => {
    const user = userEvent.setup();
    const { invalidate } = await renderTab();
    await openQueue(user, /Новая/);
    await screen.findByTestId("new-queue");
    expect(screen.queryByTestId("banner-stale-unit")).not.toBeInTheDocument();

    const row = screen
      .getAllByTestId("new-row")
      .find((r) => /Гидрошпонка/.test(r.textContent ?? "")) as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Завести семью…" }));
    await waitForDialogFocus();
    await user.type(screen.getByLabelText(/Определение/), "Входит: шпонки. Не входит: мастики.");
    await user.click(screen.getByRole("combobox", { name: "Категория" }));
    await user.click(await screen.findByRole("option", { name: "Работа" }));
    await user.click(screen.getByRole("button", { name: "Сохранить и активировать" }));

    await waitFor(() => expect(screen.getAllByTestId("new-row")).toHaveLength(3));
    expect(screen.queryByText(/Гидрошпонка ТЕХНОНИКОЛЬ/)).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Новая/ })).toHaveTextContent("3");
    expect(screen.queryByTestId("banner-stale-unit")).not.toBeInTheDocument();
    expect(screen.queryByText(/список семей изменён/)).not.toBeInTheDocument();
    expect(invalidatedKeys(invalidate)).toEqual(
      expect.arrayContaining([
        JSON.stringify(["semantic-queue","suggestions"]),
        JSON.stringify(["semantic-queue","jobs"]),
        JSON.stringify(["semantic-queue","status"]),
        JSON.stringify(["work-families"]),
        JSON.stringify(["semantic-contexts"]),
      ])
    );
  });

  it("«Завести семью…» → «такая семья уже есть» → «Открыть семью» передаёт номер семьи наружу", async () => {
    const user = userEvent.setup();
    handlerState.createFamilyOutcome = "exists";
    const onOpenFamily = vi.fn();
    await renderTab(onOpenFamily);
    await openQueue(user, /Новая/);
    await screen.findByTestId("new-queue");

    const row = screen
      .getAllByTestId("new-row")
      .find((r) => /Гидрошпонка/.test(r.textContent ?? "")) as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Завести семью…" }));
    await waitForDialogFocus();
    await user.type(screen.getByLabelText(/Определение/), "Входит: шпонки.");
    await user.click(screen.getByRole("combobox", { name: "Категория" }));
    await user.click(await screen.findByRole("option", { name: "Работа" }));
    await user.click(screen.getByRole("button", { name: "Сохранить и активировать" }));

    const exists = await screen.findByTestId("family-exists");
    await user.click(within(exists).getByRole("button", { name: "Открыть семью" }));
    expect(onOpenFamily).toHaveBeenCalledWith(43);
  });

  it("«Повторить»: задание уходит из очереди ошибок, счётчик убывает", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Ошибки/);
    await screen.findByTestId("errors-queue");

    await user.click(
      within(screen.getAllByTestId("error-job")[0]).getByRole("button", { name: "Повторить" })
    );

    await waitFor(() => expect(screen.getAllByTestId("error-job")).toHaveLength(1));
    expect(screen.getByRole("tab", { name: /Ошибки/ })).toHaveTextContent("6");
  });

  it("«Отправить все K»: строка единицы уходит вместе с тремя заданиями, счётчик ошибок убывает на K", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Ошибки/);
    await screen.findByTestId("unit-hold-group");

    await user.click(screen.getByRole("button", { name: "Отправить все 3" }));

    await waitFor(() => expect(screen.queryByTestId("unit-hold-group")).not.toBeInTheDocument());
    expect(screen.getAllByTestId("held-job")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: /Ошибки/ })).toHaveTextContent("4");
  });

  it("«Отправить» по строке: задание уходит из блока, счётчик ошибок убывает", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Ошибки/);
    const row = (await screen.findAllByTestId("held-job")).find((r) =>
      /Монтаж вентиляции/.test(r.textContent ?? "")
    ) as HTMLElement;

    await user.click(within(row).getByRole("button", { name: "Отправить" }));

    await waitFor(() => expect(screen.getAllByTestId("held-job")).toHaveLength(1));
    expect(screen.getByRole("tab", { name: /Ошибки/ })).toHaveTextContent("6");
  });

  it("«Не отправлять» по строке: задание уходит из блока, счётчик ошибок убывает", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Ошибки/);
    const row = (await screen.findAllByTestId("held-job")).find((r) =>
      /Монтаж вентиляции/.test(r.textContent ?? "")
    ) as HTMLElement;

    await user.click(within(row).getByRole("button", { name: "Не отправлять" }));

    await waitFor(() => expect(screen.getAllByTestId("held-job")).toHaveLength(1));
    expect(screen.getByRole("tab", { name: /Ошибки/ })).toHaveTextContent("6");
  });

  it("409 job_changed перечитывает очередь, запрос не повторяется", async () => {
    const user = userEvent.setup();
    handlerState.jobsConflict = true;
    const { invalidate } = await renderTab();
    await openQueue(user, /Ошибки/);
    const row = (await screen.findAllByTestId("held-job")).find((r) =>
      /Монтаж вентиляции/.test(r.textContent ?? "")
    ) as HTMLElement;
    invalidate.mockClear();

    await user.click(within(row).getByRole("button", { name: "Отправить" }));

    expect(await screen.findByText("Задание изменилось, обновите экран.")).toBeInTheDocument();
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([JSON.stringify(["semantic-queue","suggestions"]), JSON.stringify(["semantic-queue","jobs"]), JSON.stringify(["semantic-queue","status"])]));
    expect(handlerState.jobsConflictCalls).toBe(1);
  });

  it("«Новая» не загрузилась — сообщение об ошибке вместо очереди", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/v1/semantic/suggestions", ({ request }) =>
        new URL(request.url).searchParams.get("queue") === "new"
          ? HttpResponse.json({ detail: "boom" }, { status: 500 })
          : undefined
      )
    );
    await renderTab();
    await openQueue(user, /Новая/);

    expect(await screen.findByText("Не удалось получить очередь «Новая».")).toBeInTheDocument();
    expect(screen.queryByTestId("new-queue")).not.toBeInTheDocument();
  });

  it("задания не загрузились — сообщение об ошибке вместо очереди «Ошибки»", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/v1/semantic/jobs", () => HttpResponse.json({ detail: "boom" }, { status: 500 }))
    );
    await renderTab();
    await openQueue(user, /Ошибки/);

    expect(await screen.findByText("Не удалось получить задания очереди.")).toBeInTheDocument();
    expect(screen.queryByTestId("errors-queue")).not.toBeInTheDocument();
  });

  it("«Открыть семью» из блока задержанных передаёт номер семьи наружу", async () => {
    const user = userEvent.setup();
    const onOpenFamily = vi.fn();
    await renderTab(onOpenFamily);
    await openQueue(user, /Ошибки/);

    await user.click(await screen.findByRole("button", { name: "Открыть семью" }));

    expect(onOpenFamily).toHaveBeenCalledWith(501);
  });
});

describe("SuggestionsTab — опрос", () => {
  function countRequests() {
    const counts: Record<string, number> = {};
    const listener = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/v1/semantic/")) return;
      const key = `${url.pathname.split("/").pop()}${url.searchParams.get("queue") ?? url.searchParams.get("status") ?? ""}`;
      counts[key] = (counts[key] ?? 0) + 1;
    };
    server.events.on("request:start", listener);
    return { counts, stop: () => server.events.removeListener("request:start", listener) };
  }

  it("через минуту перечитываются только сводка и видимая очередь; переключение перечитывает скрытую", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const probe = countRequests();
    try {
      renderWithProviders(<SuggestionsTab />, { queryClient: createTestQueryClient() });
      await vi.waitFor(() => expect(screen.getAllByTestId("suggestion-group").length).toBeGreaterThan(0));
      await vi.waitFor(() => expect(probe.counts.status).toBe(1));
      await vi.waitFor(() => expect(probe.counts.jobserror).toBe(1));
      await vi.waitFor(() => expect(probe.counts.suggestionschange).toBe(1));
      const before = { ...probe.counts };

      await vi.advanceTimersByTimeAsync(61_000);

      await vi.waitFor(() => expect(probe.counts.status).toBe(before.status + 1));
      await vi.waitFor(() => expect(probe.counts.suggestionslist).toBe(before.suggestionslist + 1));
      expect(probe.counts.suggestionsnew).toBe(before.suggestionsnew);
      expect(probe.counts.suggestionschange).toBe(before.suggestionschange);
      expect(probe.counts.jobserror).toBe(before.jobserror);
      expect(probe.counts.jobsprivacy_hold).toBe(before.jobsprivacy_hold);

      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await openQueue(user, /Ошибки/);

      await vi.waitFor(() => expect(probe.counts.jobserror).toBe(before.jobserror + 1));
      await vi.waitFor(() =>
        expect(probe.counts.jobsprivacy_hold).toBe(before.jobsprivacy_hold + 1)
      );

      // Каждая скрытая очередь перечитывается своим переключением.
      await openQueue(user, /Новая/);
      await vi.waitFor(() => expect(probe.counts.suggestionsnew).toBe(before.suggestionsnew + 1));
      await openQueue(user, /Смена семьи/);
      await vi.waitFor(() => expect(probe.counts.suggestionschange).toBe(before.suggestionschange + 1));
      const listBefore = probe.counts.suggestionslist;
      await openQueue(user, /Семья из списка/);
      await vi.waitFor(() => expect(probe.counts.suggestionslist).toBe(listBefore + 1));
    } finally {
      probe.stop();
      vi.useRealTimers();
    }
  });
});

describe("SuggestionsTab — очередь «Смена семьи»", () => {
  // Ожидание после действия, за которым следует запрос, — с запасом под нагрузку `just ci`.
  const LATER = { timeout: 8000 };

  it("единица уходит в запрос очереди смены", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Смена семьи/);
    await waitFor(() => expect(screen.getAllByTestId("suggestion-group")).toHaveLength(2), LATER);

    await user.click(screen.getByLabelText("Единица"));
    await user.click(await screen.findByRole("option", { name: "м²" }));

    await waitFor(() => {
      const changeRequests = handlerState.suggestionsRequests.filter((q) => q.includes("queue=change"));
      expect(new URLSearchParams(changeRequests.at(-1)).get("unit")).toBe("5");
    }, LATER);
  });

  it("«только многовладельческие» уходит в запрос очереди смены", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Смена семьи/);
    await waitFor(() => expect(screen.getAllByTestId("suggestion-group")).toHaveLength(2), LATER);

    await user.click(screen.getByRole("checkbox", { name: "только многовладельческие" }));

    await waitFor(() => {
      const changeRequests = handlerState.suggestionsRequests.filter((q) => q.includes("queue=change"));
      expect(new URLSearchParams(changeRequests.at(-1)).get("multi_owner")).toBe("true");
    }, LATER);
    // Многовладельческих строк в очереди смены фикстуры нет: сервер вернул пустую очередь.
    expect(await screen.findByText("Смен семьи нет", {}, LATER)).toBeInTheDocument();
  });

  it("очередь смены не загрузилась — сообщение об ошибке вместо групп", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/v1/semantic/suggestions", ({ request }) =>
        new URL(request.url).searchParams.get("queue") === "change"
          ? HttpResponse.json({ detail: "boom" }, { status: 500 })
          : undefined
      )
    );
    await renderTab();
    await openQueue(user, /Смена семьи/);

    expect(await screen.findByText("Не удалось получить очередь «Смена семьи».", {}, LATER)).toBeInTheDocument();
    expect(screen.queryAllByTestId("suggestion-group")).toHaveLength(0);
  });

  it("четвёртая очередь со счётчиком: три предложения смены в двух группах", async () => {
    await renderTab();

    await waitFor(() => expect(screen.getByRole("tab", { name: /Смена семьи/ })).toHaveTextContent("3"), LATER);
  });

  it("открывает группы «семья → семья + полоса», запрос идёт с queue=change", async () => {
    const user = userEvent.setup();
    await renderTab();

    await openQueue(user, /Смена семьи/);

    await waitFor(() => expect(screen.getAllByTestId("suggestion-group")).toHaveLength(2), LATER);
    const groups = screen.getAllByTestId("suggestion-group");
    expect(groups[0]).toHaveTextContent("Кровельные работы → Геотекстиль");
    expect(handlerState.suggestionsRequests.some((q) => q.includes("queue=change"))).toBe(true);
  });

  it("у очереди есть фильтры единицы и полосы, как у «Семьи из списка»", async () => {
    const user = userEvent.setup();
    await renderTab();

    await openQueue(user, /Смена семьи/);
    await screen.findAllByTestId("suggestion-group");

    expect(screen.getByLabelText("Единица")).toBeInTheDocument();
    expect(screen.getByLabelText("Уверенность")).toBeInTheDocument();
  });

  it("полоса уходит в запрос очереди смены и сужает её", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Смена семьи/);
    await screen.findAllByTestId("suggestion-group");

    await user.click(screen.getByLabelText("Уверенность"));
    await user.click(await screen.findByRole("option", { name: "< 0,7" }));

    await waitFor(() => {
      const changeRequests = handlerState.suggestionsRequests.filter((q) => q.includes("queue=change"));
      expect(new URLSearchParams(changeRequests.at(-1)).get("band")).toBe("low");
    }, LATER);
    await waitFor(() => expect(screen.getAllByTestId("suggestion-group")).toHaveLength(1), LATER);
  });

  it("подтверждённая группа уходит из очереди, счётчик убывает", async () => {
    const user = userEvent.setup();
    const { invalidate } = await renderTab();
    await openQueue(user, /Смена семьи/);
    const groups = await screen.findAllByTestId("suggestion-group");

    await user.click(within(groups[0]).getByRole("button", { name: "Подтвердить отмеченные 2" }));

    await waitFor(() => expect(screen.getAllByTestId("suggestion-group")).toHaveLength(1), LATER);
    await waitFor(() => expect(screen.getByRole("tab", { name: /Смена семьи/ })).toHaveTextContent("1"), LATER);
    expect(handlerState.confirmSuggestionsRequests).toEqual([[21, 22]]);
    expect(invalidatedKeys(invalidate)).toContain(JSON.stringify(["semantic-queue", "suggestions"]));
  });

  it("очередь «Семья из списка» после появления четвёртой не изменилась: три группы, шесть строк", async () => {
    await renderTab();

    expect(screen.getAllByTestId("suggestion-group")).toHaveLength(3);
    expect(screen.getByRole("tab", { name: /Семья из списка/ })).toHaveTextContent("6");
  });
});

describe("SuggestionsTab — пересмотр семей: пояснения очередей и пометки", () => {
  it("над «Семьёй из списка» — пояснение из макета: только контексты без семьи, сомнение видно в журнале", async () => {
    await renderTab();

    expect(screen.getByTestId("queue-note")).toHaveTextContent(
      "Здесь только контексты без семьи, которым ИИ не смог уверенно подобрать семью. Контексты с семьёй сюда больше не попадают: если ИИ в них сомневается, семья остаётся, а сомнение видно в Журнале ИИ, отбор «ИИ сомневается»."
    );
  });

  it("над «Сменой семьи» — своё пояснение: уверенное возражение закреплённому или отменённому решению", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Смена семьи/);

    expect(screen.getByTestId("queue-note")).toHaveTextContent(
      "Здесь только случаи, где ИИ уверенно возражает вашему решению: семью вы закрепили или отменили ИИ, а он с уверенностью не ниже порога предлагает другую. Незакреплённые контексты ИИ меняет сам и пишет об этом в журнал."
    );
  });

  it("у остальных очередей пояснения нет", async () => {
    const user = userEvent.setup();
    await renderTab();
    await openQueue(user, /Новая/);
    await screen.findByTestId("new-queue");

    expect(screen.queryByTestId("queue-note")).not.toBeInTheDocument();
  });

  it("«Смена семьи»: pinned_at ответа сервера превращается в «закреплено вами ДД.ММ» на строке", async () => {
    const user = userEvent.setup();
    handlerState.changeGroups[0].rows[0].pinned_at = "2026-11-21T10:05:00+00:00";
    await renderTab();
    await openQueue(user, /Смена семьи/);
    const groups = await screen.findAllByTestId("suggestion-group");

    expect(await within(groups[0]).findByTestId("row-pinned-mark")).toHaveTextContent("закреплено вами 21.11");
  });

  it("«Новая»: строка с ответом на прежнюю конфигурацию несёт пометку, строка с текущим ответом — нет", async () => {
    const user = userEvent.setup();
    handlerState.newRows[0].answer_state = "config";
    await renderTab();
    await openQueue(user, /Новая/);
    await screen.findByTestId("new-queue");

    const rows = screen.getAllByTestId("new-row");
    expect(within(rows[0]).getByTestId("row-stale-note")).toHaveTextContent("Ответ дан на прежней конфигурации");
    expect(within(rows[1]).queryByTestId("row-stale-note")).not.toBeInTheDocument();
  });
});

describe("SuggestionsTab — «Ревизия единицы…»", () => {
  const REVISION_UNITS = [
    revisionUnitFixture({ unit_id: 5, unit_code: "M2", unanswered: 82 }),
    revisionUnitFixture({ unit_id: 3, unit_code: "M3", unanswered: 1 }),
    revisionUnitFixture({ unit_id: null, unit_code: null, unanswered: 3 }),
  ];

  it("кнопка стоит справа от отборов и несёт число единиц из revision_units", async () => {
    handlerState.queueStatus.revision_units = REVISION_UNITS;
    await renderTab();

    const button = await screen.findByRole("button", { name: /Ревизия единицы…/ });
    expect(button).toHaveTextContent("3");
    await waitFor(() => expect(button).toHaveAttribute("data-tone", "warning"));
    expect(
      screen.getByLabelText("Единица").compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("revision_units пуст — кнопка без числа", async () => {
    await renderTab();

    const button = await screen.findByRole("button", { name: /Ревизия единицы…/ });
    expect(button.textContent).toBe("Ревизия единицы…");
    await waitFor(() => expect(button).toHaveAttribute("data-tone", "ok"));
  });

  it("окно со списком единиц: «<ед.> — без ответа N»", async () => {
    const user = userEvent.setup();
    handlerState.queueStatus.revision_units = REVISION_UNITS;
    await renderTab();

    await user.click(await screen.findByRole("button", { name: /Ревизия единицы…/ }));

    const dialog = await screen.findByRole("dialog", { name: "Ревизия единицы" });
    const items = within(dialog).getAllByRole("button", { name: / — без ответа / });
    expect(items.map((b) => b.textContent)).toEqual([
      "м² — без ответа 82 · полного прохода не было",
      "м³ — без ответа 1 · полного прохода не было",
      "без единицы — без ответа 3 · полного прохода не было",
    ]);
  });

  it("список пуст — так и написано", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.click(await screen.findByRole("button", { name: /Ревизия единицы…/ }));

    const dialog = await screen.findByRole("dialog", { name: "Ревизия единицы" });
    expect(within(dialog).getByText("Единиц без точного ответа нет.")).toBeInTheDocument();
  });

  it("путь «список → единица → предпросмотр» не шлёт подтверждения; подтверждение шлёт id единицы и показанный хэш", async () => {
    const user = userEvent.setup();
    handlerState.queueStatus.revision_units = REVISION_UNITS;
    await renderTab();

    await user.click(await screen.findByRole("button", { name: /Ревизия единицы…/ }));
    const list = await screen.findByRole("dialog", { name: "Ревизия единицы" });
    await user.click(within(list).getByRole("button", { name: /^м² — без ответа 82/ }));

    const preview = await screen.findByRole("dialog", { name: "Ревизия единицы м²" });
    await within(preview).findByText(/Ожидаемая цена при попадании в кэш/);
    expect(handlerState.previewRequests).toEqual(["unit:5"]);
    // До кнопки подтверждения платного запроса нет.
    expect(handlerState.reaskConfirmRequests).toEqual([]);

    await waitFor(() => expect(within(preview).getByRole("button", { name: "Поставить в очередь" })).toBeEnabled());
    await user.click(within(preview).getByRole("button", { name: "Поставить в очередь" }));
    await waitFor(() =>
      expect(handlerState.reaskConfirmRequests).toEqual([
        { path: "/unit-reask", body: { unit_id: 5, preview_hash: "preview-hash-1" } },
      ])
    );
  });

  it("«без единицы» из списка шлёт unit_id null", async () => {
    const user = userEvent.setup();
    handlerState.queueStatus.revision_units = REVISION_UNITS;
    await renderTab();

    await user.click(await screen.findByRole("button", { name: /Ревизия единицы…/ }));
    const list = await screen.findByRole("dialog", { name: "Ревизия единицы" });
    await user.click(within(list).getByRole("button", { name: /^без единицы — без ответа 3/ }));

    await screen.findByRole("dialog", { name: "Ревизия единицы без единицы" });
    await waitFor(() => expect(handlerState.previewRequests).toEqual(["unit:null"]));
  });

  it("единица выбрана в отборе — окно сразу открывает её предпросмотр, без списка", async () => {
    const user = userEvent.setup();
    handlerState.queueStatus.revision_units = REVISION_UNITS;
    await renderTab();
    await user.click(screen.getByRole("combobox", { name: "Единица" }));
    await user.click(await screen.findByRole("option", { name: "м³" }));

    await user.click(await screen.findByRole("button", { name: /Ревизия единицы…/ }));

    expect(await screen.findByRole("dialog", { name: "Ревизия единицы м³" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Ревизия единицы" })).not.toBeInTheDocument();
    await waitFor(() => expect(handlerState.previewRequests).toEqual(["unit:3"]));
    expect(handlerState.reaskConfirmRequests).toEqual([]);
  });
});

describe("SuggestionsTab — вход по адресу", () => {
  it("initialQueue=change открывает «Смену семьи» и пояснение этой очереди", async () => {
    renderWithProviders(<SuggestionsTab initialQueue="change" />);

    expect(await screen.findByTestId("queue-note")).toHaveTextContent("уверенно возражает вашему решению");
    expect(screen.getByRole("tab", { name: /Смена семьи/ })).toHaveAttribute("aria-selected", "true");
  });

  it("initialUnit из адреса выставляет отбор единицы", async () => {
    renderWithProviders(<SuggestionsTab initialQueue="list" initialUnit={3} />);

    await screen.findAllByTestId("suggestion-group");
    expect(screen.getByRole("combobox", { name: "Единица" })).toHaveTextContent("м³");
    expect(new URLSearchParams(handlerState.suggestionsRequests.at(-1)).get("unit")).toBe("3");
  });
});
