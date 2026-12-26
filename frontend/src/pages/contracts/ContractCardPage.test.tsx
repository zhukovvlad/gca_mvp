import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";

import ContractCardPage from "./ContractCardPage";
import { JOB_POLL_INTERVAL_MS } from "@/services/jobPolling";
import {
  linkedContractCard,
  sampleContractCard,
  sampleFailedJob,
  sampleImportJobs,
  sampleObjects,
} from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type {
  ContractCard,
  ContractImportJob,
  EstimateOrigin,
  ImportJobStatus,
} from "@/types/domain";

/**
 * `renderCard` — единственный хелпер файла, настраивающий MSW-ответ карточки,
 * объекта и текущего пользователя (спека §2.9, задача 8). Расширен тремя
 * необязательными полями поверх исходных опций `renderWithProviders`:
 *
 * - `objectAreas` — подменяет площади объекта карточки (id объекта — 10, тот же,
 *   что у ГП-2026-001): тест пустого состояния «ТЭП не заведены» и тест трёх
 *   величин не могут делить один и тот же ответ сервера.
 * - `terms` — подменяет любую из шести коммерческих условий поверх
 *   `sampleContractCard`.
 * - `role` — короткая запись для `initialUser`, не ломающая существующие
 *   вызовы, которые передают `initialUser` напрямую.
 */
function renderCard(
  options?: Parameters<typeof renderWithProviders>[1] & {
    objectAreas?: {
      above: string | null;
      under: string | null;
      total: string | null;
      useful?: string | null;
    };
    terms?: Partial<
      Pick<
        ContractCard,
        | "advance_pct"
        | "advance_note"
        | "bank_guarantee_pct"
        | "bank_guarantee_note"
        | "retention_pct"
        | "retention_note"
      >
    >;
    role?: "admin" | "member";
  }
) {
  const { objectAreas, terms, role, ...renderOptions } = options ?? {};

  if (objectAreas) {
    server.use(
      http.get("/api/v1/objects/:id", () =>
        HttpResponse.json({
          ...sampleObjects[0],
          area_aboveground_sp: objectAreas.above,
          area_underground_sp: objectAreas.under,
          area_total_sp: objectAreas.total,
          // Ключ необязательный, и умолчание — `null`, а не значение фикстуры:
          // существующие вызовы `objectAreas` описывают состояние площадей
          // ЦЕЛИКОМ, и подмешанная полезная площадь из `sampleObjects[0]`
          // сделала бы их вход не тем, который они называют.
          area_useful_sp: objectAreas.useful ?? null,
        })
      )
    );
  }

  if (terms) {
    server.use(
      http.get("/api/v1/contracts/:id", () =>
        HttpResponse.json({ ...sampleContractCard, ...terms })
      )
    );
  }

  return renderWithProviders(
    <Routes>
      <Route path="/contracts/:contractId" element={<ContractCardPage />} />
    </Routes>,
    {
      initialRoute: "/contracts/100",
      ...(role
        ? {
            initialUser: {
              id: role === "admin" ? 1 : 2,
              email: role === "admin" ? "admin@example.com" : "member@example.com",
              role,
            },
          }
        : {}),
      ...renderOptions,
    }
  );
}

/** Кладёт файл в dropzone: сам input скрыт, поэтому ищем его по типу. */
async function dropXlsx(user: ReturnType<typeof userEvent.setup>) {
  const file = new File(["PKfake"], "смета.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, file);
}

describe("Карточка договора (§7.1)", () => {
  it("показывает реквизиты, класс и сумму строкой", async () => {
    renderCard();

    expect(await screen.findByRole("heading", { name: "ГП-2026-001" })).toBeInTheDocument();
    expect(screen.getByText("Иванов И.И.")).toBeInTheDocument();
    expect(screen.getByText(/1\s234\s567\s890,12/)).toBeInTheDocument();
  });

  it("«Класс объекта» — ссылка на объект, без бейджа (спека «Класс — свойство объекта» §4.4)", async () => {
    renderCard();

    await screen.findByRole("heading", { name: "ГП-2026-001" });
    const field = screen.getByText("Класс объекта").parentElement as HTMLElement;
    const link = within(field).getByRole("link", { name: "Жилые дома" });
    expect(link).toHaveAttribute("href", `/objects/${sampleContractCard.object_id}`);
    expect(field.querySelector("[data-slot='badge']")).toBeNull();
    expect(screen.queryByText("Класс объектов")).not.toBeInTheDocument();
  });

  it("показывает загруженную смету", async () => {
    renderCard();
    expect(await screen.findByText("Исходная смета")).toBeInTheDocument();
    expect(screen.getByText("1830")).toBeInTheDocument();
  });

  it("в истории отличает актуальную смету от вытесненной заменой", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });

    await user.click(screen.getByRole("tab", { name: /История загрузок/ }));

    const current = (await screen.findByText("смета-актуальная.xlsx")).closest("tr");
    const replaced = screen.getByText("смета-вытесненная.xlsx").closest("tr");
    expect(within(current as HTMLElement).getByText("актуальная")).toBeInTheDocument();
    expect(within(replaced as HTMLElement).getByText("вытеснена заменой")).toBeInTheDocument();
  });

  it("даёт скачать исходник каждого задания", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: /История загрузок/ }));

    // Кнопка, а не ссылка: разбор статуса (404 против 410) обязан делать экран,
    // а не браузер — см. describe «Скачивание исходника» ниже. Прежний тест здесь
    // проверял `href` и тем закреплял как раз то поведение, которое ревью и
    // признало недостаточным.
    const buttons = await screen.findAllByRole("button", { name: /скачать/ });
    expect(buttons).toHaveLength(4);
  });

  it("показывает предупреждения задания", async () => {
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: /История загрузок/ }));

    expect(await screen.findByText(/предупреждений: 1/)).toBeInTheDocument();
  });
});

describe("Карточка договора: подпись под суммой (спека «Сумма договора из сметы» §5, §6.2)", () => {
  function renderWithSource(source: ContractCard["total_amount_source"]) {
    server.use(
      http.get("/api/v1/contracts/:id", () =>
        HttpResponse.json({ ...sampleContractCard, total_amount_source: source })
      )
    );
    return renderCard();
  }

  it.each([
    [
      "estimate без пересчёта",
      { state: "estimate", vat_base: null, vat_target: null },
      "Из сметы договора",
    ],
    [
      "estimate с пересчётом",
      { state: "estimate", vat_base: "20.00", vat_target: "22.00" },
      "Из сметы договора, с пересчётом НДС 20 % → 22 %",
    ],
    [
      "no_total",
      { state: "no_total", vat_base: null, vat_target: null },
      "Смета не даёт итога «Итого с НДС» — сумма правится вручную",
    ],
    [
      "negative_total",
      { state: "negative_total", vat_base: null, vat_target: null },
      "Итог сметы отрицательный — сумма правится вручную",
    ],
  ] as [string, ContractCard["total_amount_source"], string][])(
    "%s: подпись стоит в поле суммы",
    async (_name, source, caption) => {
      renderWithSource(source);

      await screen.findByRole("heading", { name: "ГП-2026-001" });
      const field = screen.getByText("Сумма договора").parentElement as HTMLElement;
      expect(within(field).getByText(caption)).toBeInTheDocument();
    }
  );

  it("none — подписи нет", async () => {
    renderCard();

    await screen.findByRole("heading", { name: "ГП-2026-001" });
    const field = screen.getByText("Сумма договора").parentElement as HTMLElement;
    expect(within(field).queryByText(/Из сметы договора/)).not.toBeInTheDocument();
    expect(within(field).queryByText(/сумма правится вручную/)).not.toBeInTheDocument();
  });
});

describe("Загрузка сметы: три исхода §5", () => {
  it("202 — задание принято, но смета появится позже", async () => {
    handlerState.jobStatuses = ["pending", "parsing", "done"];
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: "Загрузка" }));

    await dropXlsx(user);

    // Экран обязан показать, что работа ещё идёт, а не что «загружено».
    expect(
      await screen.findByText(/Смета появится в карточке после завершения/)
    ).toBeInTheDocument();
  });

  it(
    "поллинг доводит задание до done, показывает счётчики и останавливается",
    async () => {
      handlerState.jobStatuses = ["parsing", "matching", "done"];
      const user = userEvent.setup();
      renderCard();
      await screen.findByRole("heading", { name: "ГП-2026-001" });
      await user.click(screen.getByRole("tab", { name: "Загрузка" }));

      await dropXlsx(user);

      expect(await screen.findByText("Готово", {}, { timeout: 8000 })).toBeInTheDocument();
      expect(screen.getByText("На разбор")).toBeInTheDocument();

      // Поллинг прекратился: окно ожидания заведомо больше интервала опроса,
      // поэтому «счётчик не вырос» означает именно остановку, а не совпадение.
      const pollsAtDone = handlerState.jobPolls;
      await new Promise((resolve) => setTimeout(resolve, JOB_POLL_INTERVAL_MS * 2));
      expect(handlerState.jobPolls).toBe(pollsAtDone);
    },
    /*
     * Замер: ~6,2 с. Время почти целиком — настоящие ожидания: три опроса с
     * интервалом 1,5 с плюс окно 3 с, доказывающее остановку. Ускорить, не потеряв
     * смысл, нельзя: окно обязано быть больше интервала опроса.
     *
     * 60 с — ~10× замера. Фиксированные ожидания от скорости раннера не зависят, но
     * рендер и обработка зависят, а GitHub Actions медленнее; прежние 20 с давали
     * лишь 3× запаса.
     */
    60_000
  );

  it("200 — тот же файл: объясняет, что ничего не изменилось", async () => {
    handlerState.uploadOutcome = "idempotent";
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: "Загрузка" }));

    await dropXlsx(user);

    expect(await screen.findByText(/уже был загружен для этой сметы/)).toBeInTheDocument();
  });

  it("409 — не ошибка, а предложение заменить (admin)", async () => {
    handlerState.uploadOutcome = "conflict";
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: "Загрузка" }));

    await dropXlsx(user);

    expect(await screen.findByText("Смета уже загружена")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Заменить смету" }));

    await waitFor(() => expect(handlerState.lastUploadReplace).toBe(true));
  });

  it("409 у member — замену не предлагает, показывает отказ текстом (§5)", async () => {
    handlerState.uploadOutcome = "conflict";
    const user = userEvent.setup();
    renderCard({ initialUser: { id: 2, email: "member@example.com", role: "member" } });
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: "Загрузка" }));

    await dropXlsx(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(/replace=true/);
    expect(screen.queryByRole("button", { name: "Заменить смету" })).not.toBeInTheDocument();
    expect(handlerState.lastUploadReplace).toBe(false);
  });
});

describe("Права на карточке (§6.2)", () => {
  it("admin видит правку карточки", async () => {
    renderCard();
    expect(await screen.findByRole("button", { name: /Правка/ })).toBeInTheDocument();
  });

  it("member правку не видит, но карточку и загрузку — да", async () => {
    renderCard({ initialUser: { id: 2, email: "member@example.com", role: "member" } });
    await screen.findByRole("heading", { name: "ГП-2026-001" });

    expect(screen.queryByRole("button", { name: /Правка/ })).not.toBeInTheDocument();
    // Загрузка смет — право member по §3, вкладка остаётся.
    expect(screen.getByRole("tab", { name: "Загрузка" })).toBeInTheDocument();
  });
});

describe("Удаление договора с карточки (спека §2.6)", () => {
  it("admin удаляет договор с карточки и уходит со страницы", async () => {
    const user = userEvent.setup();
    renderCard({ role: "admin" });
    await screen.findByRole("button", { name: /Удалить/ });

    await user.click(screen.getByRole("button", { name: /Удалить/ }));
    await waitForDialogFocus("alertdialog");
    await user.type(screen.getByLabelText(/Введите номер договора/), "ГП-2026-001");
    await user.click(screen.getByRole("button", { name: "Удалить договор" }));

    // Роутер здесь MemoryRouter, `window.location` он не трогает; уход виден тем,
    // что маршрут карточки (единственный, объявленный в `renderCard`) больше не
    // совпадает и вся её разметка пропала — заголовок с номером договора исчез.
    // Строка "ЖК Северный" из плана не годится сюда замером: она стоит внутри
    // составной подписи PageHeader (`${object_title} · ${contractor_title}`),
    // и `queryByText` по умолчанию ищет ТОЧНОЕ совпадение узла — оно никогда не
    // совпадёт с одной лишь частью строки, и утверждение было бы вакуозным
    // (истинным что до, что после удаления).
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: "ГП-2026-001" })).not.toBeInTheDocument();
    });
  });

  it("member кнопки удаления не видит", async () => {
    renderCard({ role: "member" });
    // `findByText` здесь неоднозначен: "ГП-2026-001" стоит и в хлебной крошке
    // (`Breadcrumbs`, последний элемент — `<span>`), и в заголовке `PageHeader` —
    // те же грабли, что уже описаны у соседнего теста "кнопки правки ТЭП нет у
    // member" выше по файлу.
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    expect(screen.queryByRole("button", { name: /Удалить/ })).not.toBeInTheDocument();
  });
});

/**
 * ТЭП объекта и коммерческие условия — оба блока на чтение (спека §2.9, §2.5).
 *
 * ТЭП берутся `useObject(contract.object_id)` — ОТДЕЛЬНЫМ запросом, не из
 * карточки договора (класс объекта в карточке — с фичи «Класс — свойство
 * объекта» ссылка на объект, а не поле ТЭП). Без
 * пустого состояния «ТЭП не заведены» Ф5 давала бы формы для данных, которых
 * нигде не видно до Ф6 (AGENTS.md §9.1).
 */
describe("Карточка договора: ТЭП объекта и коммерческие условия (§2.9, §2.5)", () => {
  it("показывает ТЭП объекта тремя величинами", async () => {
    renderCard({ objectAreas: { above: "62399.70", under: "13341.30", total: "75741.00" } });
    expect(await screen.findByText("62 399,70")).toBeInTheDocument();
    expect(screen.getByText("13 341,30")).toBeInTheDocument();
    expect(screen.getByText("75 741,00")).toBeInTheDocument();
  });

  it("показывает «ТЭП не заведены», когда площадей нет", async () => {
    renderCard({ objectAreas: { above: null, under: null, total: null } });
    expect(await screen.findByText(/тэп не заведены/i)).toBeInTheDocument();
  });

  /*
    Полезная площадь (спека 2026-08-15). Дефект вносит эта же фича и чинит его
    она же: пустое состояние висело на `area_total_sp === null`, а по границе
    §2.4 полезная заводится БЕЗ пары — и карточка утверждала бы «ТЭП не
    заведены» про заведённые данные.

    Случаи 2 и 4 — контроль неизменности существующего поведения. Оба обязаны
    быть зелёными и ДО правки: если хоть один красен, неверна предпосылка
    теста, а не реализация ([false-test-premises]).
  */
  it("показывает четыре величины, когда заведены и пара, и полезная", async () => {
    renderCard({
      objectAreas: {
        above: "62399.70",
        under: "13341.30",
        total: "75741.00",
        useful: "54210.00",
      },
    });
    expect(await screen.findByText("62 399,70")).toBeInTheDocument();
    expect(screen.getByText("13 341,30")).toBeInTheDocument();
    expect(screen.getByText("75 741,00")).toBeInTheDocument();
    expect(screen.getByText("54 210,00")).toBeInTheDocument();
  });

  it("не показывает строку полезной площади, когда её нет", async () => {
    /* Не «—» и не пустая строка, а ОТСУТСТВИЕ строки: прочерк читался бы как
       заведённый ноль. Контроль неизменности — этот вход и сейчас рисует ровно
       три величины. */
    renderCard({
      objectAreas: { above: "62399.70", under: "13341.30", total: "75741.00", useful: null },
    });
    expect(await screen.findByText("75 741,00")).toBeInTheDocument();
    expect(screen.queryByText(/полезная площадь/i)).not.toBeInTheDocument();
  });

  it("не пишет «ТЭП не заведены», когда заведена одна полезная площадь", async () => {
    renderCard({ objectAreas: { above: null, under: null, total: null, useful: "54210.00" } });
    expect(await screen.findByText("54 210,00")).toBeInTheDocument();
    expect(screen.queryByText(/тэп не заведены/i)).not.toBeInTheDocument();
  });

  it("показывает отказ, когда объект не загрузился", async () => {
    /* Регресс на молчаливое исчезновение блока: прежняя редакция рисовала ТЭП
       только при `objectQ.data`, поэтому на отказе запроса объекта карточка
       теряла обязательный блок целиком — без площадей, без пустого состояния и
       без причины. Пустое состояние здесь читалось бы как «ТЭП не заведены»,
       то есть как факт о данных, которого мы не знаем. */
    server.use(
      http.get("/api/v1/objects/:id", () => new HttpResponse(null, { status: 500 }))
    );
    renderCard();
    expect(await screen.findByText(/не удалось загрузить тэп объекта/i)).toBeInTheDocument();
    expect(screen.queryByText(/тэп не заведены/i)).not.toBeInTheDocument();
  });

  it("показывает загрузку, пока ТЭП объекта не пришли", async () => {
    server.use(
      http.get("/api/v1/objects/:id", async () => {
        await delay(50);
        return HttpResponse.json(sampleObjects[0]);
      })
    );
    renderCard();
    expect(await screen.findByText("Загрузка…")).toBeInTheDocument();
    expect(await screen.findByText("75 741,00")).toBeInTheDocument();
  });

  it("не запрашивает объект по подставному id, пока договор не загружен", async () => {
    /* Хук ТЭП вызывается до ранних `return`, то есть при первом рендере
       идентификатора объекта ещё нет. Пока он подставлялся нулём, каждое
       открытие карточки давало лишний `GET /objects/0` со штатным 404. */
    const requested: string[] = [];
    server.use(
      http.get("/api/v1/objects/:id", ({ params }) => {
        requested.push(String(params.id));
        return HttpResponse.json(sampleObjects[0]);
      })
    );
    renderCard();
    await waitFor(() => expect(requested).toContain(String(sampleObjects[0].id)));
    /* Множество, а не «нет нуля»: подставным значением может стать и `0`, и
       `undefined` — смотря где снята защита, в вызове или в самом хуке.
       Утверждение «запрошен ровно этот идентификатор и никакой другой» ловит
       обе мутации, а «нет нуля» пропустило бы вторую. Дубли терпим: их дало бы
       безобидное повторное чтение того же объекта. */
    expect(new Set(requested)).toEqual(new Set([String(sampleObjects[0].id)]));
  });

  it("показывает процент условия вместе с его оговоркой", async () => {
    renderCard({ terms: { advance_pct: "30", advance_note: "двумя траншами" } });
    const advance = await screen.findByTestId("term-advance");
    expect(advance).toHaveTextContent("30");
    expect(advance).toHaveTextContent("двумя траншами");
  });

  it("показывает оговорку и тогда, когда процента нет", async () => {
    renderCard({ terms: { advance_pct: null, advance_note: "аванс не предусмотрен" } });
    expect(await screen.findByTestId("term-advance")).toHaveTextContent("аванс не предусмотрен");
  });

  it("кнопка правки ТЭП открывает диалог объекта", async () => {
    renderCard({ role: "admin" });
    await userEvent.click(await screen.findByRole("button", { name: /тэп объекта/i }));
    expect(await screen.findByLabelText(/наземная/i)).toBeInTheDocument();
  });

  it("кнопки правки ТЭП нет у member", async () => {
    renderCard({ role: "member" });
    // Дожидаемся загрузки карточки тем же способом, что и остальные тесты файла
    // (`findByText(/договор/i)` из плана неоднозначен: карточка уже несёт и
    // хлебную крошку «Договоры», и подпись «Сумма договора» — `findByText`
    // требует единственного совпадения и падает на самой этой строке).
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    expect(screen.queryByRole("button", { name: /тэп объекта/i })).not.toBeInTheDocument();
  });
});

describe("История загрузок: аудит не должен врать (разбор внешнего ревью)", () => {
  async function openHistory(user: ReturnType<typeof userEvent.setup>) {
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: /История загрузок/ }));
    await screen.findByText("смета-актуальная.xlsx");
  }

  it("«вытеснена заменой» стоит только у задания, которое смету создавало", async () => {
    const user = userEvent.setup();
    await openHistory(user);

    const replaced = screen.getByText("смета-вытесненная.xlsx").closest("tr") as HTMLElement;
    const failed = screen.getByText("смета-битая.xlsx").closest("tr") as HTMLElement;
    const running = screen.getByText("смета-в-работе.xlsx").closest("tr") as HTMLElement;

    expect(within(replaced).getByText("вытеснена заменой")).toBeInTheDocument();
    // Упавшее и незавершённое задания смету не создавали никогда — подпись про
    // замену была бы прямой ложью об аудите.
    expect(within(failed).queryByText("вытеснена заменой")).toBeNull();
    expect(within(failed).getByText("смета не создана")).toBeInTheDocument();
    expect(within(running).queryByText("вытеснена заменой")).toBeNull();
    expect(within(running).getByText("загрузка не завершена")).toBeInTheDocument();
  });

  it("показывает ТЕКСТЫ предупреждений, а не только их число (DoD)", async () => {
    const user = userEvent.setup();
    await openHistory(user);

    // Данные лежат в БД, и после перезагрузки страницы панель загрузки пуста —
    // без текстов в истории DoD «в карточке видны предупреждения» не выполняется.
    expect(
      screen.getByText("Единица измерения «пог.м» не найдена (позиций: 3).")
    ).toBeInTheDocument();
  });

  it("показывает счётчики матчинга завершённого задания (DoD)", async () => {
    const user = userEvent.setup();
    await openHistory(user);

    const current = screen.getByText("смета-актуальная.xlsx").closest("tr") as HTMLElement;
    expect(current).toHaveTextContent("всего 1830");
    expect(current).toHaveTextContent("на разбор 1000");
  });

  it("показывает текст ошибки упавшего задания", async () => {
    const user = userEvent.setup();
    await openHistory(user);
    expect(
      screen.getByText("Не удалось разобрать файл: не найдена шапка сметы.")
    ).toBeInTheDocument();
  });
});

describe("Скачивание исходника: 404 и 410 различимы (§5)", () => {
  async function clickDownload(user: ReturnType<typeof userEvent.setup>) {
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: /История загрузок/ }));
    const buttons = await screen.findAllByRole("button", { name: /скачать/ });
    await user.click(buttons[0]);
  }

  it("410 — объясняет, что файл удалён ретенцией, а запись аудита жива", async () => {
    handlerState.fileOutcome = "purged";
    const user = userEvent.setup();
    await clickDownload(user);

    expect(await screen.findByText(/удалён при очистке хранилища/)).toBeInTheDocument();
    // И это не путается с «задания нет».
    expect(screen.queryByText("Задание импорта не найдено.")).not.toBeInTheDocument();
  });

  it("404 — говорит именно про отсутствующее задание", async () => {
    handlerState.fileOutcome = "missing";
    const user = userEvent.setup();
    await clickDownload(user);

    expect(await screen.findByText("Задание импорта не найдено.")).toBeInTheDocument();
    expect(screen.queryByText(/удалён при очистке хранилища/)).not.toBeInTheDocument();
  });

  it("успех не показывает никакого отказа", async () => {
    const user = userEvent.setup();
    await clickDownload(user);

    await waitFor(() => {
      expect(screen.queryByText(/удалён при очистке/)).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Задание импорта не найдено.")).not.toBeInTheDocument();
  });
});

/**
 * Договор с основанием «по тендеру» (спека Б2 §2.6, §2.8, дизайн §2.4).
 *
 * Карточка, история загрузок и опрос задания — три разных ответа сервера, и они
 * обязаны меняться ВМЕСТЕ, как их менял бы сервер: тест, у которого обработчик
 * карточки не знает о завершении задания, не отличил бы опрос от его отсутствия.
 */
describe("Карточка договора с основанием «по тендеру» (спека Б2 §2.8)", () => {
  const COPY_JOB_ID = 512;

  function copyJob(status: ImportJobStatus): ContractImportJob {
    return {
      ...sampleFailedJob,
      id: COPY_JOB_ID,
      filename: "кп-этап-2.xlsx",
      status,
      error_text: status === "error" ? "Не удалось разобрать файл КП." : null,
      is_current: status === "done",
      finished_at: status === "done" || status === "error" ? "2026-03-04T08:00:03Z" : null,
    };
  }

  /**
   * Поведение сервера для договора 100, связанного с тендером. `polls` — что
   * отдаёт `GET /import-jobs/512` на каждом опросе (последнее значение держится);
   * карточка и история сменяются тогда, когда задание дошло до терминального
   * статуса: `done` даёт смету-копию, `error` оставляет «сметы пока нет».
   */
  function serveLinkedContract(options: {
    jobs: ContractImportJob[];
    polls?: ImportJobStatus[];
    origin?: EstimateOrigin;
  }) {
    const state = {
      jobPolls: 0,
      unlinked: false,
      // Меняется только опросом: «задание завершилось» знает лишь он.
      phase: undefined as ImportJobStatus | undefined,
    };
    const polls = options.polls ?? [];
    server.use(
      http.get("/api/v1/contracts/:id", () =>
        HttpResponse.json(
          state.unlinked
            ? sampleContractCard
            : linkedContractCard(
                state.phase === "done" ? "from_offer" : (options.origin ?? "no_estimate")
              )
        )
      ),
      http.get("/api/v1/contracts/:id/import-jobs", () =>
        HttpResponse.json(
          polls.length > 0 ? [copyJob(state.phase ?? options.jobs[0].status)] : options.jobs
        )
      ),
      http.get("/api/v1/import-jobs/:id", () => {
        const status = polls[Math.min(state.jobPolls, polls.length - 1)];
        state.jobPolls += 1;
        if (status === "done" || status === "error") state.phase = status;
        return HttpResponse.json(copyJob(status));
      }),
      http.delete("/api/v1/contracts/:id/tender-award", () => {
        state.unlinked = true;
        return HttpResponse.json(sampleContractCard);
      })
    );
    return state;
  }

  it("статус задания в истории — словом, а не кодом", async () => {
    const user = userEvent.setup();
    serveLinkedContract({ jobs: [copyJob("done")], origin: "from_offer" });
    renderCard();

    await user.click(await screen.findByRole("tab", { name: /История загрузок \(1\)/ }));

    const row = (await screen.findByText("кп-этап-2.xlsx")).closest("tr") as HTMLElement;
    expect(within(row).getByText("Готово")).toBeInTheDocument();
    expect(within(row).queryByText("done")).not.toBeInTheDocument();
    expect(within(row).getByTitle("кп-этап-2.xlsx")).toBeInTheDocument();
  });

  it("договор без основания: строки «Основание» и кнопки отвязки нет", async () => {
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });

    expect(screen.queryByText("Основание")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Отвязать от тендера" })).not.toBeInTheDocument();
  });

  it("договор без основания не опрашивает задания: их ведёт панель загрузки", async () => {
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    // В истории фикстуры есть незавершённое задание; без основания опрос не заводится.
    await screen.findByRole("tab", { name: /История загрузок \(4\)/ });
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(handlerState.jobPolls).toBe(0);
  });

  it("загружена отдельно: основание, пометка и доступная отвязка", async () => {
    serveLinkedContract({ jobs: [copyJob("done")], origin: "uploaded_separately" });
    renderCard();

    expect(await screen.findByText("Основание")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Т-2026-001/ })).toHaveAttribute("href", "/tenders/300");
    expect(screen.getByText(/этап 2 · финал/)).toBeInTheDocument();
    expect(screen.getByText("загружена отдельно")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отвязать от тендера" })).toBeEnabled();
  });

  it("договор без сметы и без активного задания: «сметы пока нет» и доступная отвязка", async () => {
    serveLinkedContract({ jobs: [copyJob("error")], origin: "no_estimate" });
    renderCard();

    expect(await screen.findByText("сметы пока нет")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отвязать от тендера" })).toBeEnabled();
  });

  it("копия КП: кнопки нет, на её месте подсказка «удалите договор»", async () => {
    serveLinkedContract({ jobs: [copyJob("done")], origin: "from_offer" });
    renderCard();

    expect(await screen.findByText("получена из КП")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Отвязать от тендера" })).not.toBeInTheDocument();
    expect(
      screen.getByText(/договор создан из КП победителя, поэтому отвязать его от тендера нельзя — если победитель не тот, удалите договор/i)
    ).toBeInTheDocument();
  });

  it("member видит основание, но кнопки отвязки у него нет", async () => {
    serveLinkedContract({ jobs: [copyJob("done")], origin: "uploaded_separately" });
    renderCard({ role: "member" });

    expect(await screen.findByText("загружена отдельно")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Отвязать от тендера" })).not.toBeInTheDocument();
  });

  it("пока импорт идёт, отвязка недоступна с подсказкой «идёт импорт сметы»", async () => {
    // Опрос не заводим: список заданий с активным заданием, а `GET /import-jobs`
    // отдаёт вечный `pending`.
    serveLinkedContract({ jobs: [copyJob("pending")], polls: ["pending"] });
    renderCard();

    const button = await screen.findByRole("button", { name: "Отвязать от тендера" });
    expect(button).toBeDisabled();
    expect(screen.getByText(/идёт импорт сметы/i)).toBeInTheDocument();
    expect(screen.getByText("сметы пока нет")).toBeInTheDocument();
  });

  it("активное задание — любое не done/error, а не только pending: отвязка недоступна, опрос идёт", async () => {
    // Задание копии уже разбирается (`importing`): оно так же активно, как
    // `pending`, и сервер отказал бы в отвязке тем же. Предикат «активное»
    // сравнивается с терминальными статусами, а не с одним `pending`.
    const state = serveLinkedContract({ jobs: [copyJob("importing")], polls: ["importing"] });
    renderCard();

    const button = await screen.findByRole("button", { name: "Отвязать от тендера" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByText(/идёт импорт сметы/i)).toBeInTheDocument();
    await waitFor(() => expect(state.jobPolls).toBeGreaterThan(0));
  });

  it("правка договора без основания: объект и подрядчик доступны, подсказки «из тендера» нет", async () => {
    const user = userEvent.setup();
    renderCard();

    await user.click(await screen.findByRole("button", { name: /Правка/ }));
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();

    expect(within(dialog).getByRole("combobox", { name: /Объект/ })).toBeEnabled();
    expect(within(dialog).getByRole("combobox", { name: /Подрядчик/ })).toBeEnabled();
    expect(within(dialog).queryByText(/берутся из тендера/)).not.toBeInTheDocument();
  });

  it(
    "опрос копии: pending → done без перезагрузки — «получена из КП», кнопка исчезла, подсказка появилась",
    async () => {
      serveLinkedContract({ jobs: [copyJob("pending")], polls: ["pending", "done"] });
      renderCard();

      expect(await screen.findByText("сметы пока нет")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Отвязать от тендера" })).toBeDisabled();

      expect(await screen.findByText("получена из КП", {}, { timeout: 10_000 })).toBeInTheDocument();
      expect(screen.queryByText("сметы пока нет")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Отвязать от тендера" })).not.toBeInTheDocument();
      expect(screen.getByText(/договор создан из КП победителя/i)).toBeInTheDocument();
    },
    30_000
  );

  it(
    "опрос копии: pending → error — «сметы пока нет» остаётся, отвязка доступна, в истории текст ошибки",
    async () => {
      const user = userEvent.setup();
      serveLinkedContract({ jobs: [copyJob("pending")], polls: ["pending", "error"] });
      renderCard();

      expect(await screen.findByText("сметы пока нет")).toBeInTheDocument();
      await waitFor(
        () => expect(screen.getByRole("button", { name: "Отвязать от тендера" })).toBeEnabled(),
        { timeout: 10_000 }
      );
      expect(screen.getByText("сметы пока нет")).toBeInTheDocument();
      expect(screen.queryByText("получена из КП")).not.toBeInTheDocument();

      await user.click(screen.getByRole("tab", { name: /История загрузок/ }));
      expect(await screen.findByText("Не удалось разобрать файл КП.")).toBeInTheDocument();
    },
    30_000
  );

  it("опрос заводится и когда карточку открыли заново: задание найдено в истории", async () => {
    const state = serveLinkedContract({ jobs: [copyJob("pending")], polls: ["pending", "pending"] });
    renderCard();

    await screen.findByText("сметы пока нет");
    await waitFor(() => expect(state.jobPolls).toBeGreaterThan(0));
  });

  it("отвязка: подтверждение снимает основание, строка и кнопка пропадают", async () => {
    const user = userEvent.setup();
    serveLinkedContract({ jobs: [copyJob("done")], origin: "uploaded_separately" });
    renderCard();

    await user.click(await screen.findByRole("button", { name: "Отвязать от тендера" }));
    await waitForDialogFocus("alertdialog");
    await user.click(screen.getByRole("button", { name: "Отвязать" }));

    await waitFor(() => expect(screen.queryByText("Основание")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Отвязать от тендера" })).not.toBeInTheDocument();
  });

  it("правка связанного договора: стороны заперты, подсказка зависит от пометки", async () => {
    const user = userEvent.setup();
    serveLinkedContract({ jobs: [copyJob("done")], origin: "uploaded_separately" });
    renderCard();

    await user.click(await screen.findByRole("button", { name: /Правка/ }));
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();

    expect(within(dialog).getByRole("combobox", { name: /Объект/ })).toBeDisabled();
    expect(within(dialog).getByRole("combobox", { name: /Подрядчик/ })).toBeDisabled();
    expect(within(dialog).getByText(/берутся из тендера/)).toBeInTheDocument();
    expect(within(dialog).getByText(/отвяжите договор/)).toBeInTheDocument();
  });

  it("правка договора-копии: подсказка называет «удалите договор»", async () => {
    const user = userEvent.setup();
    serveLinkedContract({ jobs: [copyJob("done")], origin: "from_offer" });
    renderCard();

    await user.click(await screen.findByRole("button", { name: /Правка/ }));
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();

    expect(within(dialog).getByRole("combobox", { name: /Объект/ })).toBeDisabled();
    expect(within(dialog).getByText(/берутся из тендера/)).toBeInTheDocument();
    expect(within(dialog).getByText(/удалите договор/)).toBeInTheDocument();
  });
});

describe("Ссылки и вид работ (спека «Объект первым» §4.7)", () => {
  it("объект в подзаголовке — ссылка на /objects/{id}, подрядчик рядом остаётся текстом", async () => {
    renderCard();

    const link = await screen.findByRole("link", { name: "ЖК Северный" });
    expect(link).toHaveAttribute("href", "/objects/10");
    expect(screen.getByText(/ООО СтройПодряд/)).toBeInTheDocument();
  });

  it("поле «Вид работ» показывает вид договора", async () => {
    renderCard();

    await screen.findByRole("heading", { name: "ГП-2026-001" });
    expect(screen.getByText("Вид работ").nextElementSibling).toHaveTextContent("Фасады");
  });

  it("пустая вкладка «Сметы» при can_take_award_kp: вторая строка §5 и кнопка (admin)", async () => {
    let posted = 0;
    server.use(
      http.get("/api/v1/contracts/:id", () =>
        HttpResponse.json({ ...linkedContractCard("no_estimate"), can_take_award_kp: true })
      ),
      // Незавершённых заданий нет: кнопка доступна (с активным заданием она отключена).
      http.get("/api/v1/contracts/:id/import-jobs", () => HttpResponse.json([])),
      http.post("/api/v1/contracts/:id/estimate-from-award", () => {
        posted += 1;
        return HttpResponse.json(
          { job: { ...sampleImportJobs[0], id: 513, status: "pending" } },
          { status: 202 }
        );
      })
    );
    const user = userEvent.setup();
    renderCard();

    expect(
      await screen.findByText("или возьмите КП победителя тендера № Т-2026-001 (этап 2)")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Взять смету из КП победителя" }));
    await waitFor(() => expect(posted).toBe(1));
  });

  it("двойное нажатие — один запрос; после 202 кнопка недоступна до перечитанной карточки", async () => {
    let posts = 0;
    let cardReads = 0;
    server.use(
      http.get("/api/v1/contracts/:id", async () => {
        cardReads += 1;
        // Перечитанная карточка приходит с задержкой и всё ещё с can_take_award_kp = true.
        if (cardReads > 1) await delay(400);
        return HttpResponse.json({ ...linkedContractCard("no_estimate"), can_take_award_kp: true });
      }),
      http.get("/api/v1/contracts/:id/import-jobs", () => HttpResponse.json([])),
      http.post("/api/v1/contracts/:id/estimate-from-award", async () => {
        posts += 1;
        await delay(100);
        return HttpResponse.json(
          { job: { ...sampleImportJobs[0], id: 513, status: "pending" } },
          { status: 202 }
        );
      })
    );
    const user = userEvent.setup();
    renderCard();

    const button = await screen.findByRole("button", { name: "Взять смету из КП победителя" });
    await user.dblClick(button);
    await waitFor(() => expect(posts).toBe(1));
    // 202 получен, карточка ещё перечитывается: кнопка недоступна.
    await waitFor(() => expect(cardReads).toBeGreaterThan(1));
    expect(button).toBeDisabled();
    await user.click(button);
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(posts).toBe(1);
  });

  it("быстрый отказ импорта до первого перечитывания: кнопка снова доступна, повтор уходит", async () => {
    let posts = 0;
    let cardReads = 0;
    let jobReads = 0;
    const failedJob = {
      ...sampleImportJobs[0],
      id: 513,
      status: "error",
      is_current: false,
      estimate_id: null,
      error_text: "Не удалось разобрать файл.",
    };
    server.use(
      // Карточка ни разу не вернула can_take_award_kp = false: блок не размонтируется.
      http.get("/api/v1/contracts/:id", () => {
        cardReads += 1;
        return HttpResponse.json({ ...linkedContractCard("no_estimate"), can_take_award_kp: true });
      }),
      http.get("/api/v1/contracts/:id/import-jobs", () =>
        HttpResponse.json(posts > 0 ? [failedJob] : [])
      ),
      http.get("/api/v1/import-jobs/:id", () => {
        jobReads += 1;
        return HttpResponse.json(failedJob);
      }),
      http.post("/api/v1/contracts/:id/estimate-from-award", () => {
        posts += 1;
        return HttpResponse.json(
          { job: { ...sampleImportJobs[0], id: 513, status: "pending" } },
          { status: 202 }
        );
      })
    );
    const user = userEvent.setup();
    renderCard();

    const button = await screen.findByRole("button", { name: "Взять смету из КП победителя" });
    await user.click(button);
    await waitFor(() => expect(posts).toBe(1));
    await waitFor(() => expect(jobReads).toBeGreaterThan(0));
    await waitFor(() => expect(cardReads).toBeGreaterThan(1));

    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(posts).toBe(2));
  });

  it("member на пустой вкладке «Сметы» не видит ни кнопки, ни строки про КП победителя", async () => {
    server.use(
      http.get("/api/v1/contracts/:id", () =>
        HttpResponse.json({ ...linkedContractCard("no_estimate"), can_take_award_kp: true })
      )
    );
    renderCard({ role: "member" });

    expect(await screen.findByText("Смет пока нет")).toBeInTheDocument();
    expect(screen.queryByText(/или возьмите КП победителя/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Взять смету из КП победителя" })
    ).not.toBeInTheDocument();
  });
});

describe("История загрузок: копия КП победителя (02.12.2026)", () => {
  it("поясняет файл этапа у копии и подписывает кнопку «файл этапа»; у обычного задания — «скачать»", async () => {
    const copy: ContractImportJob = {
      ...sampleImportJobs[0],
      id: 701,
      filename: "Этап 2 сводная.xlsx",
      kp_copy: { participant: "ООО Вымысел", stage_no: 2, tender_number: "Т-77" },
    };
    const plain: ContractImportJob = { ...sampleImportJobs[0], id: 702, filename: "обычная.xlsx", kp_copy: null };
    server.use(
      http.get("/api/v1/contracts/:id/import-jobs", () => HttpResponse.json([copy, plain]))
    );
    const user = userEvent.setup();
    renderCard();
    await screen.findByRole("heading", { name: "ГП-2026-001" });
    await user.click(screen.getByRole("tab", { name: /История загрузок/ }));

    const copyRow = (await screen.findByText("Этап 2 сводная.xlsx")).closest("tr") as HTMLElement;
    const plainRow = screen.getByText("обычная.xlsx").closest("tr") as HTMLElement;
    expect(
      within(copyRow).getByText(
        /Файл всего этапа 2 тендера № Т-77: в смету взят только блок участника «ООО Вымысел»/
      )
    ).toBeInTheDocument();
    expect(within(copyRow).getByRole("button", { name: /файл этапа/ })).toBeInTheDocument();
    expect(within(copyRow).queryByRole("button", { name: /скачать/ })).toBeNull();
    expect(within(plainRow).queryByText(/Файл всего этапа/)).toBeNull();
    expect(within(plainRow).getByRole("button", { name: /скачать/ })).toBeInTheDocument();
  });
});
