import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import ReviewPage from "./ReviewPage";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { MAX_REVIEW_BATCH } from "@/types/domain";
import { renderWithProviders } from "@/test/utils";

/**
 * Типизированный доступ к `process` из теста, живущего в `src`.
 *
 * `tsconfig.app.json` намеренно даёт только `types: ["vite/client"]` — браузерному
 * коду node-API не положены, и добавлять их в область приложения ради теста
 * неправильно (тогда production-код смог бы случайно позвать `fs`). Поэтому
 * доступ идёт приведением `globalThis`, а не через `@types/node`.
 *
 * Почему именно `process`, а не DOM-событие: замер показал, что под jsdom
 * `window`-событие `unhandledrejection` НЕ срабатывает (0 вызовов), а
 * `process.on("unhandledRejection")` срабатывает (1). Первая редакция теста
 * обращалась к `process` напрямую — `tsc` этого не принял, и CI упал бы на
 * отдельном шаге типизации.
 */
function nodeProcess(): {
  on: (event: "unhandledRejection", cb: (reason: unknown) => void) => void;
  off: (event: "unhandledRejection", cb: (reason: unknown) => void) => void;
} {
  const proc = (
    globalThis as {
      process?: {
        on: (event: "unhandledRejection", cb: (reason: unknown) => void) => void;
        off: (event: "unhandledRejection", cb: (reason: unknown) => void) => void;
      };
    }
  ).process;
  if (!proc) throw new Error("process недоступен — проверка отклонений невозможна");
  return proc;
}

/** Перехватывает построчную разметку и копит, что ушло на сервер. */
function captureKind() {
  const sent: { id: unknown; body: unknown }[] = [];
  server.use(
    http.post("/api/v1/review/:id/kind", async ({ params, request }) => {
      sent.push({ id: params.id, body: await request.json() });
      return HttpResponse.json({});
    })
  );
  return sent;
}

async function confirmMark(user: ReturnType<typeof userEvent.setup>, name: string) {
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name }));
}

describe("Экран «Ручной матчинг» (§7.2)", () => {
  it("показывает очередь с весом работы и примерами наименований", async () => {
    renderWithProviders(<ReviewPage />);

    expect(await screen.findByText("Стяжка неведомая")).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("в смете: Стяжка пола 50мм")).toBeInTheDocument();
  });

  it("сначала самые тяжёлые работы (§6.5)", async () => {
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    const rows = screen.getAllByRole("row").slice(1); // без шапки
    expect(within(rows[0]).getByText("Стяжка неведомая")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Кладка непонятная")).toBeInTheDocument();
  });

  it("сортировка по названию меняет порядок", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByRole("button", { name: "По названию" }));

    await waitFor(() => {
      const rows = screen.getAllByRole("row").slice(1);
      expect(within(rows[0]).getByText("Кладка непонятная")).toBeInTheDocument();
    });
  });

  it("фильтр «без единицы» оставляет только строки без единицы", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Единица измерения"));
    await user.click(await screen.findByRole("option", { name: "Без единицы" }));

    await waitFor(() => {
      expect(screen.queryByText("Стяжка неведомая")).not.toBeInTheDocument();
    });
    expect(await screen.findByText("Кладка непонятная")).toBeInTheDocument();
  });

  it("построчная разметка отправляет kind", async () => {
    const sent = captureKind();
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    const row = screen.getByText("Стяжка неведомая").closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Это работа" }));

    await waitFor(() => expect(sent).toEqual([{ id: "700", body: { kind: "POSITION" } }]));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it.each([
    ["Мусор", "Пометить мусором", "TRASH"],
    ["Заголовок", "Пометить заголовком", "HEADER"],
  ])("«%s» ничего не шлёт до подтверждения: названы строка и число позиций", async (button, confirm, kind) => {
    const sent = captureKind();
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");
    const row = () => screen.getByText("Стяжка неведомая").closest("tr") as HTMLElement;

    await user.click(within(row()).getByRole("button", { name: button }));
    let dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("«Стяжка неведомая»");
    expect(dialog).toHaveTextContent("затронет 42 позиции");
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(sent).toEqual([]);

    await user.click(within(row()).getByRole("button", { name: button }));
    dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: confirm }));
    await waitFor(() => expect(sent).toEqual([{ id: "700", body: { kind } }]));
  });

  it("пакетное подтверждение называет число строк и сумму позиций; отмена ничего не шлёт", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Выбрать все строки на странице"));
    await user.click(screen.getByRole("button", { name: "В мусор" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Выбрано строк: 2");
    expect(dialog).toHaveTextContent("затронет 45 позиций");
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(handlerState.lastBatch).toBeNull();
  });

  it("единица печатается обозначением из справочника, а не кодом", async () => {
    renderWithProviders(<ReviewPage />);
    const row = (await screen.findByText("Стяжка неведомая")).closest("tr") as HTMLElement;
    await waitFor(() => expect(within(row).queryByText("M2")).not.toBeInTheDocument());
    expect(within(row).getByText("м²")).toBeInTheDocument();
  });
});

/**
 * Вёрстка таблицы. jsdom не считает раскладку, поэтому тест фиксирует классы,
 * а сама ширина доказана замером стенда: таблица 2916 px в контейнере 1350 px
 * до правки (строка «в смете: …» с `truncate` растягивала автоматическую
 * раскладку по своей полной длине) и не шире контейнера после.
 */
describe("Вёрстка таблицы очереди", () => {
  it("страница на container-wide, таблица с фиксированной раскладкой", async () => {
    const { container } = renderWithProviders(<ReviewPage />);
    const title = await screen.findByText("Стяжка неведомая");

    expect(container.querySelector(".container-wide")).not.toBeNull();
    expect(container.querySelector(".container-page")).toBeNull();
    expect(title.closest("table")).toHaveClass("table-fixed");
  });

  it("название работы режется до двух строк, полный текст в подсказке", async () => {
    renderWithProviders(<ReviewPage />);
    const title = await screen.findByText("Стяжка неведомая");

    expect(title).toHaveClass("line-clamp-2");
    expect(title).toHaveAttribute("title", "Стяжка неведомая");
  });

  it("пример из сметы обрезается в одну строку, полный текст в подсказке", async () => {
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    const sample = screen.getByText("в смете: Стяжка пола 50мм");
    expect(sample).toHaveClass("truncate");
    expect(sample).toHaveAttribute("title", "Стяжка пола 50мм");
  });
});

describe("Пакетная разметка (решение §6.5)", () => {
  it("отправляет выбранные строки одним запросом", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Выбрать «Стяжка неведомая»"));
    await user.click(screen.getByLabelText("Выбрать «Кладка непонятная»"));
    expect(screen.getByText("Выбрано строк: 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "В мусор" }));
    await confirmMark(user, "Пометить мусором");

    await waitFor(() => {
      expect(handlerState.lastBatch).toEqual({ ids: [700, 701], kind: "TRASH" });
    });
  });

  it("«выбрать все» отмечает всю страницу", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Выбрать все строки на странице"));
    expect(screen.getByText("Выбрано строк: 2")).toBeInTheDocument();
  });

  it("после пакета выделение снимается", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Выбрать все строки на странице"));
    await user.click(screen.getByRole("button", { name: "Пометить заголовками" }));
    await confirmMark(user, "Пометить заголовками");

    // Разобранные строки уходят из очереди: оставить выделение значило бы
    // применить следующее действие к строкам, которых на экране уже нет.
    await waitFor(() => {
      expect(screen.queryByText(/Выбрано строк/)).not.toBeInTheDocument();
    });
  });

  it("пропущенные строки не роняют пакет и объясняются отдельно", async () => {
    handlerState.batchSkipsFirst = true;
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Выбрать все строки на странице"));
    await user.click(screen.getByRole("button", { name: "В мусор" }));
    await confirmMark(user, "Пометить мусором");

    expect(await screen.findByText("Размечено строк: 1")).toBeInTheDocument();
    expect(await screen.findByText(/Пропущено: 1/)).toBeInTheDocument();
  });
});

describe("Слияние с каталожной работой (§5)", () => {
  it("предзаполняет поиск и сообщает, к скольким позициям применится решение", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    const row = screen.getByText("Стяжка неведомая").closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Слить" }));

    expect(await screen.findByText(/позиций: 42/)).toBeInTheDocument();
    expect(screen.getByLabelText("Поиск каталожной работы")).toHaveValue("Стяжка неведомая");
  });

  it("сливает с выбранной целью и закрывает диалог", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    const row = screen.getByText("Стяжка неведомая").closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Слить" }));

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Стяжка цементная/ }));
    // Кнопка «Слить» есть и в строке таблицы — берём именно диалоговую.
    await user.click(within(dialog).getByRole("button", { name: "Слить" }));

    await waitFor(() => {
      expect(screen.queryByText(/позиций: 42/)).not.toBeInTheDocument();
    });
  });
});

describe("Права (§3): очередь принадлежит и member", () => {
  it("member видит очередь и действия", async () => {
    renderWithProviders(<ReviewPage />, {
      initialUser: { id: 2, email: "member@example.com", role: "member" },
    });

    expect(await screen.findByText("Стяжка неведомая")).toBeInTheDocument();
    const row = screen.getByText("Стяжка неведомая").closest("tr") as HTMLElement;
    expect(within(row).getByRole("button", { name: "Слить" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Это работа" })).toBeInTheDocument();
  });
});

describe("Найдено собственным ревью: потолок пакета", () => {
  /** Очередь из N строк на одной странице — чтобы «выбрать все» дало >200. */
  function queueOf(count: number) {
    const items = Array.from({ length: count }, (_, index) => ({
      id: 1000 + index,
      standard_job_title: `Работа очереди ${index}`,
      normalized_job_title: `работа очередь ${index}`,
      unit_id: null,
      unit_code: null,
      unit_name: null,
      position_count: 1,
      sample_titles: [],
      created_at: null,
    }));
    server.use(
      http.get("/api/v1/review/queue", () =>
        HttpResponse.json({ items, total: items.length, page: 1, page_size: items.length })
      )
    );
  }

  it(
    "выделение больше потолка объясняется и блокирует пакет",
    async () => {
      queueOf(MAX_REVIEW_BATCH + 1);
      const user = userEvent.setup();
      renderWithProviders(<ReviewPage />);
      await screen.findByText("Работа очереди 0");

      await user.click(screen.getByLabelText("Выбрать все строки на странице"));
      expect(screen.getByText(`Выбрано строк: ${MAX_REVIEW_BATCH + 1}`)).toBeInTheDocument();

      // Иначе сервер отвечает 422 от Pydantic текстом «List should have at most
      // 200 items» — по-английски и без подсказки, что делать.
      expect(screen.getByRole("alert")).toHaveTextContent(
        `не больше ${MAX_REVIEW_BATCH} строк`
      );
      expect(screen.getByRole("button", { name: "В мусор" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Утвердить как работы" })).toBeDisabled();
      expect(handlerState.lastBatch).toBeNull();
    },
    /*
     * Замер: тест идёт ~6,5 с, тогда как все остальные в файле 91–446 мс. Стоимость
     * неизбежна — потолок в 200 строк иначе через интерфейс не достать, а каждая
     * строка очереди несёт чекбокс и четыре кнопки действий. Дешевле не выходит и
     * через несколько страниц: суммарное число смонтированных строк то же.
     *
     * Отсюда таймаут: 60 с — это ~9× локального времени. Прежние 30 с давали 4,6×,
     * а раннер GitHub Actions (2–4 vCPU) на CPU-связанной работе в jsdom медленнее
     * машины разработчика в разы — запас был на грани. Щедрый таймаут не стоит
     * ничего, пока тест проходит быстро, и снимает флаки на медленном раннере.
     */
    60_000
  );

  // Отдельного теста «ровно потолок разрешён» нет намеренно: он стоил бы ещё
  // одного рендера 200 строк (~6 с), а границу и так держат две вещи — строгое
  // сравнение `>` в экране и `max_length=200` на сервере, который проверен
  // тестом бэкенда `test_batch_kind_rejects_empty_and_oversized_batches`.
});

describe("Отказ пакета: выделение сохраняется, отклонение не улетает мимо", () => {
  it("после ошибки сервера выделение остаётся, чтобы повторить пакет", async () => {
    /*
     * Уточнение от внешнего ревью: в отчёте было сказано, что при 422 выделение
     * «уже потеряно» — это неверно. `setSelected` стоит ПОСЛЕ `await
     * mutateAsync`, поэтому отказ его не трогает, и повторить пакет можно.
     *
     * Тест закрепляет именно это. Он же ловит необработанное отклонение промиса:
     * вызов идёт как `void applyBatch(...)`, и без `try/catch` vitest сообщает об
     * unhandled rejection («might cause false positive tests»).
     */
    server.use(
      http.post("/api/v1/review/batch-kind", () =>
        HttpResponse.json({ detail: "Пакет не применён: сбой сервера." }, { status: 500 })
      )
    );

    const user = userEvent.setup();
    renderWithProviders(<ReviewPage />);
    await screen.findByText("Стяжка неведомая");

    await user.click(screen.getByLabelText("Выбрать все строки на странице"));
    expect(screen.getByText("Выбрано строк: 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "В мусор" }));
    await confirmMark(user, "Пометить мусором");

    expect(await screen.findByText("Пакет не применён: сбой сервера.")).toBeInTheDocument();
    expect(screen.getByText("Выбрано строк: 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "В мусор" })).toBeEnabled();
  });

  it("отказ пакета не оставляет необработанного отклонения промиса", async () => {
    /*
     * Проверка сформулирована УТВЕРЖДЕНИЕМ, а не «команда выйдет с кодом 1».
     * Первая редакция полагалась на то, что vitest сам заметит необработанное
     * отклонение и завалит прогон. Это работало, но держалось на поведении
     * раннера: детект асинхронный, зависит от версии и настроек, а в CI условия
     * другие. Проверка, которая может не сработать на чужом раннере, — не
     * проверка. Здесь отклонения ловятся своим слушателем и сравниваются явно.
     */
    server.use(
      http.post("/api/v1/review/batch-kind", () =>
        HttpResponse.json({ detail: "Сбой." }, { status: 500 })
      )
    );

    const rejections: unknown[] = [];
    const capture = (reason: unknown) => rejections.push(reason);
    nodeProcess().on("unhandledRejection", capture);

    try {
      const user = userEvent.setup();
      renderWithProviders(<ReviewPage />);
      await screen.findByText("Стяжка неведомая");
      await user.click(screen.getByLabelText("Выбрать все строки на странице"));
      await user.click(screen.getByRole("button", { name: "В мусор" }));
      await confirmMark(user, "Пометить мусором");
      await screen.findByText("Сбой.");

      // Node сообщает об отклонении на следующем такте после того, как оно
      // осталось необработанным, — даём этому такту случиться.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(rejections).toEqual([]);
    } finally {
      nodeProcess().off("unhandledRejection", capture);
    }
  });
});
