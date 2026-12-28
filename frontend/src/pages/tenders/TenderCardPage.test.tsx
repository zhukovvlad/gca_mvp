import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import TenderCardPage from "./TenderCardPage";
import { qk } from "@/services/queryKeys";
import { handlerState } from "@/test/handlers";
import {
  sampleAwardHistoryWithNotConcluded,
  sampleRoundUnallocated,
  sampleTenderAward,
  sampleTenderCard,
  sampleTenderOurClass,
} from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, spyOnDownload, waitForDialogFocus } from "@/test/utils";

/**
 * Карточка тендера: шапка, вывод, таблица торга «участник × этап» — ПРЯМОУГОЛЬНИК
 * (у каждого участника есть ячейка в каждом этапе) — и панель выбранного этапа.
 * `?round=` выбирает этап, `?vat=` — вид НДС, действия администратора — только `admin`.
 */
/** Зонд текущего URL (задача 12, §2.7): `useLocation` работает у любого узла
 *  внутри `<MemoryRouter>`, ему не нужен собственный совпавший `<Route>` —
 *  поэтому он просто сосед `<Routes>`, а не второй маршрут на тот же путь. */
function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function currentSearch() {
  return screen.getByTestId("location").textContent;
}

function renderCard(options?: Parameters<typeof renderWithProviders>[1] & { initialRoute?: string }) {
  const { initialRoute = "/tenders/300", ...rest } = options ?? {};
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/tenders/:tenderId" element={<TenderCardPage />} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute, ...rest }
  );
}

type Sent = ReturnType<typeof userEvent.setup>;

/** Таблица торга — первая на странице; ниже история загрузок. */
const bidding = () => within(screen.getAllByRole("table")[0]);
const rowOf = (name: string) => bidding().getByText(name, { selector: "button, b" }).closest("tr") as HTMLElement;

async function openMenu(user: Sent, name: string) {
  await user.click(await screen.findByRole("button", { name }));
}

async function chooseItem(user: Sent, menu: string, item: string | RegExp) {
  await openMenu(user, menu);
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

const loaded = async () => {
  await screen.findByRole("button", { name: "С НДС" });
  return rowOf("ООО Альфа");
};
const checked = () => screen.queryAllByRole("checkbox", { checked: true });

describe("Карточка тендера (§2.13, §2.14)", () => {
  it("решётка 2×2: «—» у (этап 1, Бета), «нет сметы» у (этап 2, Бета)", async () => {
    renderCard();

    expect(await loaded()).toBeInTheDocument();
    const betaRow = rowOf("ООО Бета");
    const betaCells = within(betaRow).getAllByRole("cell");
    // Участник · этап 1 (3001) · этап 2 (3002) · [удаление]
    expect(betaCells[1]).toHaveTextContent("—");
    expect(betaCells[2]).toHaveTextContent("нет сметы");
  });

  it("шапка: объект заголовком, номер и предмет, класс с адресом ссылкой на объект, без бейджа", async () => {
    renderCard();

    await loaded();
    expect(screen.getByRole("heading", { level: 1, name: "ЖК Северный" })).toBeInTheDocument();
    expect(screen.getByText("Т-2026-001", { selector: "b" })).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Жилые дома, ул. Северная, 1" });
    expect(link).toHaveAttribute("href", "/objects/10");
    expect(link.parentElement).toHaveTextContent("Вид работ: Фасады · Жилые дома, ул. Северная, 1");
    expect(screen.queryByText("Класс объектов")).not.toBeInTheDocument();
  });

  it("примечание и вид работ, совпадающий с предметом тендера", async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({ ...sampleTenderCard, title: "Фасады", notes: "Переторжка до пятницы" })
      )
    );
    renderCard();

    await loaded();
    expect(screen.getByText("Примечание: Переторжка до пятницы")).toBeInTheDocument();
    expect(screen.queryByText(/Вид работ:/)).toBeNull();
  });

  it("без ?round выбран последний по stage_no этап", async () => {
    renderCard();
    // Заголовок панели этапа — `<h2>`, отдельно от кнопки выбора раунда в
    // решётке (у неё та же подпись «Этап N»): проверяем именно панель.
    expect(await screen.findByRole("heading", { name: "Файл этапа 2", level: 2 })).toBeInTheDocument();
  });

  it("?round=3001 выбирает этап 1 и показывает называет расчётную стоимость при tenderRoundState=loaded", async () => {
    renderCard({ initialRoute: "/tenders/300?round=3001" });
    expect(await screen.findByRole("heading", { name: "Файл этапа 1", level: 2 })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Файл этапа 1" })).toHaveTextContent("расчётная стоимость 0,00")
    );
  });

  it('tenderRoundState="changed" → «состав этапа изменён»', async () => {
    handlerState.tenderRoundState = "changed";
    renderCard({ initialRoute: "/tenders/300?round=3001" });
    expect(await screen.findByText("Состав этапа изменён после загрузки")).toBeInTheDocument();
  });

  it("member не видит действий администратора, но видит остальное", async () => {
    const user = userEvent.setup();
    renderCard({ initialUser: { id: 2, email: "member@example.com", role: "member" } });
    await loaded();

    expect(screen.queryByRole("button", { name: "Ещё действия с тендером" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Новый этап/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Изменения КП/ })).toBeInTheDocument();

    await openMenu(user, "Действия с этапом 1");
    expect(await screen.findByRole("menuitem", { name: "Этап против нашей цены" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Удалить этап…" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Заменить файл…" })).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());

    await openMenu(user, "Действия: ООО Альфа");
    expect(await screen.findByRole("menuitem", { name: "Свод по всем этапам" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Отметить победителем…" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Удалить участника…" })).toBeNull();
  });

  /**
   * Прямоугольник решётки — требование, а не следствие удачных фикстур.
   * Здесь ячейка (этап 1, Бета) убрана из ответа сервера ЦЕЛИКОМ (не просто
   * `offer_id: null` в существующей записи, как в стандартной фикстуре), и
   * грид обязан показать «—», а не молча пропустить клетку — иначе строка
   * Беты имела бы на одну ячейку меньше строки Альфы.
   */
  it("решётка остаётся прямоугольником, даже если сервер не прислал ячейку вовсе", async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          cells: sampleTenderCard.cells.filter((c) => !(c.round_id === 3001 && c.package_id === 502)),
        })
      )
    );
    renderCard();

    await loaded();
    const betaRow = rowOf("ООО Бета");
    const betaCells = within(betaRow).getAllByRole("cell");
    expect(betaCells[1]).toHaveTextContent("—");
  });
});

describe("Вход «Против нашей цены»: кнопка шапки и меню этапа", () => {
  const MEMBER = { id: 2, email: "member@example.com", role: "member" } as const;

  it("кнопка шапки — про последний этап с КП, у admin и member", async () => {
    for (const options of [{}, { initialUser: MEMBER }]) {
      const { unmount } = renderCard({ initialRoute: "/tenders/300?round=3002", ...options });
      const link = await screen.findByRole("link", { name: "Этап 1 против нашей цены" });
      expect(link).toHaveAttribute("href", "/tenders/300/rounds/3001/our-price");
      unmount();
    }
  });

  it("меню этапа с КП ведёт на его экран, у этапа без смет пункт выключен и причина написана", async () => {
    const user = userEvent.setup();
    renderCard();

    await openMenu(user, "Действия с этапом 1");
    expect(await screen.findByRole("menuitem", { name: "Этап против нашей цены" })).toHaveAttribute(
      "href",
      "/tenders/300/rounds/3001/our-price"
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());

    await openMenu(user, "Действия с этапом 2");
    const item = await screen.findByRole("menuitem", { name: "Этап против нашей цены" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).not.toHaveAttribute("href");
    expect(item).toHaveAccessibleDescription("Файл этапа не загружен");
    expect(within(item).getByText("Файл этапа не загружен")).not.toHaveClass("sr-only");
  });

  it("нажатие на пункт меню участника и на кнопку шапки уводит на экраны 4а", async () => {
    function PathProbe() {
      return <div data-testid="path">{useLocation().pathname}</div>;
    }
    for (const via of ["menu", "header"] as const) {
      const user = userEvent.setup();
      const { unmount } = renderWithProviders(
        <>
          <Routes>
            <Route path="/tenders/:tenderId" element={<TenderCardPage />} />
            <Route path="/tenders/:tenderId/rounds/:roundId/our-price/*" element={<div>экран 4а</div>} />
          </Routes>
          <PathProbe />
        </>,
        { initialRoute: "/tenders/300?round=3001" }
      );
      await loaded();
      if (via === "menu") {
        await chooseItem(user, "Действия: ООО Альфа", "Разбор КП этапа 1 против нашей цены");
        expect(await screen.findByText("экран 4а")).toBeInTheDocument();
        expect(screen.getByTestId("path")).toHaveTextContent("/tenders/300/rounds/3001/our-price/offers/7001");
      } else {
        await user.click(screen.getByRole("link", { name: "Этап 1 против нашей цены" }));
        expect(await screen.findByText("экран 4а")).toBeInTheDocument();
        expect(screen.getByTestId("path")).toHaveTextContent(/^\/tenders\/300\/rounds\/3001\/our-price$/);
      }
      unmount();
    }
  });

  it("смена этапа меняет адрес и пункт разбора в меню участника", async () => {
    handlerState.tenderRoundState = "both-loaded";
    const user = userEvent.setup();
    renderCard({ initialRoute: "/tenders/300?round=3001" });
    await loaded();

    await user.click(screen.getByRole("button", { name: "Этап 2" }));
    expect(currentSearch()).toBe("?round=3002");
    expect(screen.getByRole("button", { name: "Этап 2" })).toHaveAttribute("aria-pressed", "true");
    await openMenu(user, "Действия: ООО Альфа");
    expect(
      await screen.findByRole("menuitem", { name: "Разбор КП этапа 2 против нашей цены" })
    ).toHaveAttribute("href", "/tenders/300/rounds/3002/our-price/offers/7003");
  });
});

/**
 * Интерактивное покрытие четырёх admin-диалогов карточки (finding ревью
 * задачи 12): раньше тесты проверяли только ОТСУТСТВИЕ кнопок у `member`, ни
 * разу не открывая их как `admin` и не проверяя эффект. По образцу
 * `ContractCardPage.test.tsx` ("admin удаляет договор с карточки и уходит со
 * страницы") — тот же приём, на который уже ссылается комментарий
 * `TenderDeleteDialog` в самом компоненте.
 */
describe("Admin-диалоги карточки тендера — открытие и эффект", () => {
  it('"Новый этап" предлагает СЛЕДУЮЩИЙ по порядку номер и шлёт именно его', async () => {
    // sampleTenderCard несёт ДВА раунда (stage_no 1 и 2) — предложенный номер
    // обязан быть 3. Off-by-one (например nextStageNo = rounds.length без +1,
    // или взятый из последнего round.stage_no без +1) дал бы 2 — тест ловит
    // это и по подписи в диалоге, и по фактически отправленному телу.
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post("/api/v1/tenders/:id/rounds", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(sampleTenderCard, { status: 201 });
      })
    );
    const user = userEvent.setup();
    renderCard();
    await loaded();

    await user.click(screen.getByRole("button", { name: "Новый этап" }));
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();
    expect(dialog).toHaveTextContent("Этап 3");

    await user.type(within(dialog).getByLabelText("Название этапа"), "Третий этап");
    await user.click(within(dialog).getByRole("button", { name: "Создать этап" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.stage_no).toBe(3);
    expect(body!.label).toBe("Третий этап");
  });

  /**
   * Удаление СРЕДНЕГО раунда оставляет дыру в нумерации (этапы [1, 3]) —
   * `rounds.length + 1` предложил бы 3 и столкнулся бы с уже существующим
   * этапом (сервер отвечает 409, диалог без ручного поля номера зацикливается
   * на отказе). Фикстура здесь — НЕ contiguous [1, 2] из предыдущего теста:
   * именно на contiguous паре `rounds.length + 1` и `max(stage_no) + 1` дают
   * одно и то же число и тест не отличил бы формулы.
   */
  it('"Новый этап" после удаления среднего раунда предлагает max(stage_no)+1, а не rounds.length+1', async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          rounds: [
            sampleTenderCard.rounds[0],
            { ...sampleTenderCard.rounds[1], id: 3003, stage_no: 3 },
          ],
          cells: sampleTenderCard.cells.map((c) => (c.round_id === 3002 ? { ...c, round_id: 3003 } : c)),
        })
      )
    );
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post("/api/v1/tenders/:id/rounds", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(sampleTenderCard, { status: 201 });
      })
    );
    const user = userEvent.setup();
    renderCard();
    await loaded();

    await user.click(screen.getByRole("button", { name: "Новый этап" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Этап 4");

    await user.click(within(dialog).getByRole("button", { name: "Создать этап" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.stage_no).toBe(4);
  });

  it('"Удалить этап" из меню этапа шлёт id ИМЕННО этого этапа, а не выбранного в адресе', async () => {
    let deletedTenderId: string | undefined;
    let deletedRoundId: string | undefined;
    server.use(
      http.delete("/api/v1/tenders/:id/rounds/:rid", ({ params }) => {
        deletedTenderId = String(params.id);
        deletedRoundId = String(params.rid);
        return new HttpResponse(null, { status: 204 });
      })
    );
    const user = userEvent.setup();
    // Выбран по умолчанию последний этап (3002) — удаляется тот, чьё меню открыто.
    renderCard();
    await loaded();

    await chooseItem(user, "Действия с этапом 1", "Удалить этап…");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Удалить этап 1?");
    await user.click(within(dialog).getByRole("button", { name: "Удалить этап" }));

    await waitFor(() => expect(deletedRoundId).toBe("3001"));
    expect(deletedTenderId).toBe("300");
  });

  it('"Удалить" тендер: гейт по ТОЧНОМУ номеру (обе стороны) и правильный id уходит в запрос', async () => {
    let deletedId: string | undefined;
    server.use(
      http.delete("/api/v1/tenders/:id", ({ params }) => {
        deletedId = String(params.id);
        return new HttpResponse(null, { status: 204 });
      })
    );
    const user = userEvent.setup();
    renderCard();
    await loaded();

    await chooseItem(user, "Ещё действия с тендером", "Удалить тендер…");
    const dialog = await screen.findByRole("alertdialog");
    await waitForDialogFocus("alertdialog");
    const confirmBtn = within(dialog).getByRole("button", { name: "Удалить тендер" });
    expect(confirmBtn).toBeDisabled();

    const input = within(dialog).getByLabelText(/Введите номер тендера/);
    // Неверная строка НЕ разблокирует кнопку — иначе опечатка удалила бы не
    // тот тендер.
    await user.type(input, "Т-2026-999");
    expect(confirmBtn).toBeDisabled();

    // Верная строка — разблокирует.
    await user.clear(input);
    await user.type(input, sampleTenderCard.tender_number);
    await waitFor(() => expect(confirmBtn).toBeEnabled());

    await user.click(confirmBtn);

    await waitFor(() => expect(deletedId).toBe(String(sampleTenderCard.id)));
    // Успешное удаление уводит на `/tenders` — в тесте зарегистрирован только
    // маршрут карточки (см. `renderCard`), поэтому вся разметка карточки
    // пропадает; тот же приём, что в `ContractCardPage.test.tsx`.
    await waitFor(() => {
      expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    });
  });
});

/**
 * Выбор предложений для свода по этапам (спека 2026-08-27-stage-summary-design.md
 * §2.16, задача 7): плитка есть только у ячейки с offer_id и estimate_id разом;
 * чужие плитки недоступны, пока выбрана хотя бы одна; клик по имени участника
 * выбирает все его сметы; кнопка ведёт на /summary с offer_id по возрастанию.
 *
 * Кнопка следует образцу `ContractsPage` ("Сравнить выбранные (N)"): ниже двух
 * выбранных — обычная disabled-кнопка (роль `button`), от двух — рендерится
 * ссылкой (роль `link`) с адресом. Disabled-ссылка осталась бы кликабельной,
 * поэтому у неактивной кнопки другая роль, а не одна и та же с атрибутом.
 */
describe("Выбор предложений для свода (спека свода §2.1)", () => {
  const boxes = (name: string) => within(rowOf(name)).queryAllByRole("checkbox");
  const summaryButton = () => screen.getByRole("button", { name: /Свод по этапам/ });

  it("флажки — только у участника с двумя и более КП; без таких участников панели выбора нет", async () => {
    handlerState.tenderRoundState = "both-loaded";
    const first = renderCard();
    await loaded();
    expect(boxes("ООО Альфа")).toHaveLength(2);
    expect(boxes("ООО Бета")).toHaveLength(0);
    first.unmount();

    handlerState.tenderRoundState = "loaded";
    renderCard();
    await loaded();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Свод по этапам/ })).toBeNull();
  });

  it("отметка выбирает; кнопка активна от двух; другой участник начинает выбор заново", async () => {
    // У обоих участников по две сметы.
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          cells: sampleTenderCard.cells.map((c) => {
            const offers: Record<string, number> = { "3001-501": 7001, "3002-501": 7003, "3001-502": 7004, "3002-502": 7002 };
            const offerId = offers[`${c.round_id}-${c.package_id}`];
            return { ...sampleTenderCard.cells[0], ...{ round_id: c.round_id, package_id: c.package_id }, offer_id: offerId, estimate_id: offerId + 1000 };
          }),
        })
      )
    );
    const user = userEvent.setup();
    renderCard();
    await loaded();
    expect(summaryButton()).toHaveAttribute("aria-disabled", "true");
    expect(summaryButton()).toHaveAccessibleDescription("Отметьте хотя бы два этапа одного участника");
    expect(screen.getByRole("status")).toHaveTextContent("Отметьте этапы одного участника, чтобы собрать свод");

    await user.click(boxes("ООО Альфа")[0]);
    expect(boxes("ООО Альфа")[0]).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("ООО Альфа: этап 1. Отметьте ещё хотя бы один");

    await user.click(boxes("ООО Бета")[1]);
    expect(checked()).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("ООО Бета: этап 2");
    expect(boxes("ООО Альфа")[0]).not.toBeChecked();

    await user.click(boxes("ООО Альфа")[0]);
    await user.click(boxes("ООО Альфа")[1]);
    expect(screen.getByRole("status")).toHaveTextContent("ООО Альфа: этапы 1, 2");
    expect(screen.getByRole("link", { name: "Свод по этапам (2)" })).toHaveAttribute(
      "href",
      "/tenders/300/summary?offers=7001&offers=7003"
    );

    await user.click(screen.getByRole("button", { name: "Снять выбор" }));
    expect(checked()).toHaveLength(0);
  });

  it("клик по имени участника выбирает все его сметы; повторный снимает", async () => {
    handlerState.tenderRoundState = "both-loaded";
    const user = userEvent.setup();
    renderCard();
    const name = await screen.findByRole("button", { name: "ООО Альфа" });
    await user.click(name);
    expect(checked()).toHaveLength(2);
    await user.click(name);
    expect(checked()).toHaveLength(0);
  });

  it("предложение без сметы не получает флажка и не входит в выбор по имени", async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          rounds: [...sampleTenderCard.rounds, { ...sampleTenderCard.rounds[1], id: 3003, stage_no: 3 }],
          cells: [
            ...sampleTenderCard.cells.map((c) =>
              c.round_id === 3002 && c.package_id === 501 ? { ...c, offer_id: 7003 } : c
            ),
            { ...sampleTenderCard.cells[0], round_id: 3003, offer_id: 7005, estimate_id: 8005 },
          ],
        })
      )
    );
    const user = userEvent.setup();
    renderCard();
    await user.click(await screen.findByRole("button", { name: "ООО Альфа" }));

    expect(checked()).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Свод по этапам (2)" })).toHaveAttribute(
      "href",
      "/tenders/300/summary?offers=7001&offers=7005"
    );
  });

  it("без выбора карточка сохраняет факты решётки: «—», «нет сметы», суммы", async () => {
    renderCard();
    await loaded();
    const betaCells = within(rowOf("ООО Бета")).getAllByRole("cell");
    expect(betaCells[1]).toHaveTextContent("—");
    expect(betaCells[2]).toHaveTextContent("нет сметы");
    expect(within(rowOf("ООО Альфа")).getByRole("link", { name: /этап 1/ })).toHaveTextContent("0,00");
  });

  /**
   * Выбор — id предложений в состоянии страницы. Перезалив файла этапа даёт этапу новый
   * offer_id: старый обязан уйти из выбора, живой — остаться.
   */
  it("перезалив раунда с выбранными плитками снимает только устаревший id, а не весь выбор", async () => {
    handlerState.tenderRoundState = "both-loaded";
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    renderCard({ queryClient });
    await loaded();

    await user.click(boxes("ООО Альфа")[0]);
    await user.click(boxes("ООО Альфа")[1]);
    expect(checked()).toHaveLength(2);

    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          cells: sampleTenderCard.cells.map((c) =>
            c.round_id === 3002 && c.package_id === 501
              ? { ...c, offer_id: 9003, estimate_id: 9008, total_including_vat: "1400.00" }
              : c
          ),
        })
      )
    );
    await queryClient.invalidateQueries({ queryKey: qk.tenders.card(sampleTenderCard.id) });

    await waitFor(() => expect(checked()).toHaveLength(1));
    expect(screen.getByRole("status")).toHaveTextContent("ООО Альфа: этап 1");
    expect(summaryButton()).toHaveTextContent("Свод по этапам (1)");
    expect(boxes("ООО Альфа")[0]).toBeChecked();
  });
});

/**
 * Кнопка «Изменения КП» (спека 2026-09-16-tender-changes-export-design.md
 * §2.1, §2.11, план фичи, Task 5) — книга собирается по ВСЕМ участникам
 * тендера с двумя и более сметами, поэтому кнопка стоит рядом со «Сводом по
 * этапам», но, в отличие от него, НЕ зависит от выбора плиток на решётке.
 */
describe("Кнопка «Изменения КП» (спека 2026-09-16-tender-changes-export-design.md §2.1, §2.11)", () => {
  it("активна без единого выбранного этапа и запрашивает книгу по id тендера карточки", async () => {
    handlerState.tenderRoundState = "both-loaded";
    const user = userEvent.setup();
    renderCard();
    await loaded();

    // Ничего не выбрано на решётке — «Свод по этапам» неактивен, а «Изменения
    // КП» ему не пара в этом смысле: ей нечего выбирать (спека §2.1 — книга
    // на всех участников и все их этапы).
    expect(screen.getByRole("button", { name: /Свод по этапам/ })).toHaveAttribute("aria-disabled", "true");
    const button = screen.getByRole("button", { name: /Изменения КП/ });
    expect(button).toBeEnabled();

    await user.click(button);

    await waitFor(() =>
      expect(handlerState.lastChangesExportTenderId).toBe(sampleTenderCard.id)
    );
  });

  /**
   * Внешнее ревью H3: `useTenderChangesExport` принимает номер тендера от
   * вызывающего (тем же приёмом, что `useContractSummaryReport` принимает
   * `filename`) — карточка обязана его передать, а не звать хук с одним
   * `tenderId`, иначе имя файла на диске осталось бы зашитой строкой,
   * неразличимой между тендерами.
   */
  it("имя скачанного файла несёт номер тендера карточки, а не зашитую строку", async () => {
    const user = userEvent.setup();
    renderCard();
    await loaded();

    const download = spyOnDownload();
    try {
      await user.click(screen.getByRole("button", { name: /Изменения КП/ }));
      await waitFor(() => expect(download.lastFilename()).toBeDefined());
      expect(download.lastFilename()).toContain(sampleTenderCard.tender_number);
      expect(download.lastFilename()).not.toBe("Изменения КП.xlsx");
    } finally {
      download.restore();
    }
  });

  it("422 no_comparable_participants доходит до человека ТЕКСТОМ СЕРВЕРА, а не «Request failed with status code 422»", async () => {
    handlerState.changesExportOutcome = "no_comparable";
    const user = userEvent.setup();
    renderCard();
    await loaded();

    await user.click(screen.getByRole("button", { name: /Изменения КП/ }));

    // Блоб-ответ разбирается тем же путём, что у трёх выгрузок §7.6
    // (`toastReportError`/`reportErrorMessage`) — без него человек увидел бы
    // англоязычную заглушку axios вместо причины отказа.
    expect(
      await screen.findByText(/В тендере нет участников с двумя и более сметами/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Request failed with status code/)).not.toBeInTheDocument();
  });
});

/**
 * Триггер разноса в заголовке этапа решётки и URL-контракт `?unallocated=`
 * (спека этапного разноса §2.7, план — задача 12): три состояния триггера
 * по счётчику `unallocated_pending_sections` раунда, открытие пишет параметр
 * СОХРАНЯЯ прочие, закрытие удаляет только его, а чужой или устаревший
 * `round_id` не запускает GET вовсе — проверка на уровне запроса, а не по
 * видимому отсутствию Sheet (оно ничего не доказывает: и валидный, и
 * невалидный id одинаково не показывают заголовок, пока запрос не ответил).
 */
describe("Триггер разноса и ?unallocated= (§2.7)", () => {
  it("метка этапа: число разделов без статьи при 24, нет метки при нуле и при null", async () => {
    // both-loaded трогает только счётчик раунда 3002 (0); у 3001 остаётся 24.
    handlerState.tenderRoundState = "both-loaded";
    renderCard();
    const badge = await screen.findByTestId("unallocated-trigger-3001");
    expect(badge).toHaveTextContent("24 раздела без статьи");
    expect(badge).toHaveClass("bg-warning-soft", "text-warning-text");
    expect(screen.queryByTestId("unallocated-trigger-3002")).toBeNull();
  });

  it("при нуле разнос открывается из меню этапа и пишет параметр (A)", async () => {
    handlerState.tenderRoundState = "both-loaded"; // 3002 -> 0
    const user = userEvent.setup();
    renderCard();
    await loaded();

    await chooseItem(user, "Действия с этапом 2", "Ручной разнос разделов");
    expect(await screen.findByRole("heading", { name: "Разнос статей — Этап 2" })).toBeInTheDocument();
    expect(currentSearch()).toBe("?unallocated=3002");
  });

  it("при null метки нет, а пункт разноса выключен с причиной", async () => {
    const user = userEvent.setup();
    renderCard();
    await loaded();
    expect(screen.queryByTestId("unallocated-trigger-3002")).toBeNull();
    await openMenu(user, "Действия с этапом 2");
    const item = await screen.findByRole("menuitem", { name: "Ручной разнос разделов" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAccessibleDescription("Файл этапа не загружен");
  });

  it("клик пишет ?unallocated=<round_id>, сохраняя ?round=; закрытие удаляет только unallocated", async () => {
    const user = userEvent.setup();
    renderCard({ initialRoute: "/tenders/300?round=3002" });

    await user.click(await screen.findByTestId("unallocated-trigger-3001"));
    expect(await screen.findByRole("heading", { name: "Разнос статей — Этап 1" })).toBeInTheDocument();
    expect(currentSearch()).toBe("?round=3002&unallocated=3001");

    // Имя кнопки закрытия Sheet — русифицированный sr-only текст примитива
    // shadcn (frontend/src/components/ui/sheet.tsx: `<span class="sr-only">Закрыть</span>`).
    await user.click(screen.getByRole("button", { name: /Close|Закрыть/ }));
    await waitFor(() => expect(currentSearch()).toBe("?round=3002"));
  });

  it("чужой ?unallocated=999 и раунд без offer-смет (3002 при null) не запускают запрос", async () => {
    let hits = 0;
    server.use(
      http.get("/api/v1/tenders/:id/rounds/:rid/unallocated", () => {
        hits += 1;
        return HttpResponse.json(sampleRoundUnallocated);
      })
    );

    renderCard({ initialRoute: "/tenders/300?unallocated=999" });
    await loaded();
    expect(screen.queryByRole("heading", { name: /Разнос статей/ })).toBeNull();

    cleanup();
    renderCard({ initialRoute: "/tenders/300?unallocated=3002" });
    await loaded();
    expect(hits).toBe(0);
  });

  /**
   * Находка D ревью — настоящий пробел поведения, не пробел теста: фоновый
   * рефетч карточки может обнулить счётчик УЖЕ открытого раунда (его
   * offer-сметы пропали). `unallocatedRound` тогда становится `undefined`, и
   * проп `open` у `UnallocatedSheet` падает в `false` КАК ПРОП — колбэк
   * `onOpenChange` у контролируемого диалога на смену пропа не зовётся (это
   * не пользовательское закрытие), и мёртвый `?unallocated=` остался бы в
   * адресе навсегда, если бы страница не сняла его сама.
   *
   * Открываем Sheet СРАЗУ по URL (без клика) — заодно доказывает прямую
   * загрузку по ссылке; затем чиним карточку сервера так, будто раунд лишился
   * offer-смет, и инвалидируем её тем же приёмом, что и тест «перезалив
   * раунда» выше (реальный рефетч через `queryClient`, а не подмена состояния
   * компонента напрямую).
   */
  it("рефетч карточки обнуляет счётчик открытого раунда — параметр снимается сам, Sheet закрывается (D)", async () => {
    const queryClient = createTestQueryClient();
    renderCard({ initialRoute: "/tenders/300?unallocated=3001", queryClient });

    expect(await screen.findByRole("heading", { name: "Разнос статей — Этап 1" })).toBeInTheDocument();
    expect(currentSearch()).toBe("?unallocated=3001");

    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          rounds: sampleTenderCard.rounds.map((r) =>
            r.id === 3001 ? { ...r, unallocated_pending_sections: null } : r
          ),
        })
      )
    );
    await queryClient.invalidateQueries({ queryKey: qk.tenders.card(sampleTenderCard.id) });

    await waitFor(() => expect(currentSearch()).toBe(""));
    expect(screen.queryByRole("heading", { name: /Разнос статей/ })).toBeNull();
  });
});

/**
 * Отметка победителя на карточке тендера (спека Б2 §2.8): плашка и решётка
 * перерисовываются после каждой команды — обработчики MSW меняют «серверное»
 * состояние, как менял бы сервер, а экран проверяется ПОСЛЕ перечитывания.
 */
describe("Победитель тендера на карточке (Б2)", () => {
  const FINAL_STATE = "both-loaded-with-beta" as const;
  const NEW_ROUND_BLOCKED = "Отмечен победитель. Снимите отметку или запишите, что договор не заключён";
  const newRound = () => screen.findByRole("button", { name: /Новый этап/ });

  function awarded() {
    handlerState.tenderRoundState = FINAL_STATE;
    handlerState.tenderAwardState = { award: sampleTenderAward, history: [sampleAwardHistoryWithNotConcluded[2]] };
  }

  async function markItem(user: Sent) {
    await openMenu(user, "Действия: ООО Бета");
    return screen.findByRole("menuitem", { name: "Отметить победителем…" });
  }

  it("победитель не отмечен: подсказка в выводе и разрешённый пункт в меню участника", async () => {
    handlerState.tenderRoundState = FINAL_STATE;
    const user = userEvent.setup();
    renderCard();

    expect(await screen.findByText(/Победитель не отмечен/)).toBeInTheDocument();
    expect(await markItem(user)).not.toHaveAttribute("aria-disabled", "true");
  });

  it("отметка: команда только после подтверждения, затем вывод о победителе и запрет нового этапа", async () => {
    handlerState.tenderRoundState = FINAL_STATE;
    const user = userEvent.setup();
    renderCard();

    await user.click(await markItem(user));
    const dialog = await screen.findByRole("alertdialog", { name: "Отметить победителем?" });
    await waitForDialogFocus("alertdialog");
    expect(handlerState.lastAwardCommand).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Отметить победителем" }));

    expect(await screen.findByText(/Договора пока нет/)).toBeInTheDocument();
    expect(screen.getByText("Победитель")).toBeInTheDocument();
    expect(handlerState.lastAwardCommand).toEqual({
      kind: "award",
      tenderId: 300,
      awardId: null,
      body: { offer_id: 7002 },
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const again = await markItem(user);
    expect(again).toHaveAttribute("aria-disabled", "true");
    expect(again).toHaveAccessibleDescription("Победитель уже отмечен");
    await user.keyboard("{Escape}");
    expect(await newRound()).toHaveAttribute("aria-disabled", "true");
  });

  it("«Новый этап» при отметке недоступен: диалог не открывается, причина названа", async () => {
    awarded();
    const user = userEvent.setup();
    renderCard();

    const button = await newRound();
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveAccessibleDescription(NEW_ROUND_BLOCKED);
  });

  it("наведение на недоступный «Новый этап» показывает подсказку с причиной", async () => {
    awarded();
    const user = userEvent.setup();
    renderCard();

    await user.hover(await newRound());

    await waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveTextContent(NEW_ROUND_BLOCKED)
    );
  });

  it("«Новый этап» без отметки и при закрытой «не заключён» доступен", async () => {
    handlerState.tenderRoundState = FINAL_STATE;
    handlerState.tenderAwardState = { award: null, history: sampleAwardHistoryWithNotConcluded.slice(0, 2) };
    const user = userEvent.setup();
    renderCard();

    const button = await newRound();
    expect(button).not.toHaveAttribute("aria-disabled");
    await user.click(button);

    expect(await screen.findByRole("dialog", { name: "Новый этап" })).toBeInTheDocument();
  });

  it("«Договор не заключён»: после записи плашка «не отмечен», в истории строка, «Новый этап» доступен", async () => {
    awarded();
    const user = userEvent.setup();
    renderCard();

    await chooseItem(user, "Другие действия с победителем", "Договор не заключён…");
    const dialog = await screen.findByRole("dialog", { name: "Договор не заключён" });
    await waitForDialogFocus();
    await user.type(within(dialog).getByLabelText("Дата"), "2026-01-15");
    await user.type(within(dialog).getByLabelText("Комментарий"), "Не согласовали размер аванса");
    await user.click(within(dialog).getByRole("button", { name: "Записать" }));

    expect(await screen.findByText(/Победитель не отмечен/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Договор не заключён" })).toBeNull());
    const rows = screen.getAllByTestId("award-history-row");
    expect(rows[rows.length - 1]).toHaveTextContent("«Не согласовали размер аванса»");
    expect(screen.getByRole("button", { name: /Новый этап/ })).not.toHaveAttribute("aria-disabled");
  });

  it("«Снять отметку»: после подтверждения плашка «не отмечен», следа в истории нет", async () => {
    awarded();
    const user = userEvent.setup();
    renderCard();

    await chooseItem(user, "Другие действия с победителем", "Снять отметку…");
    const dialog = await screen.findByRole("alertdialog", { name: "Снять отметку?" });
    await waitForDialogFocus("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Снять отметку" }));

    expect(await screen.findByText(/Победитель не отмечен/)).toBeInTheDocument();
    expect(screen.queryByTestId("award-history-row")).toBeNull();
    // Отметку снова можно поставить: пункт вернулся в меню (само меню есть всегда).
    expect(await markItem(user)).not.toHaveAttribute("aria-disabled", "true");
  });

  it("привязка договора: плашка показывает договор, карточка договора перезапрашивается", async () => {
    awarded();
    const user = userEvent.setup();
    const qc = createTestQueryClient();
    // Без наблюдателя запись с gcTime 0 исчезает сразу, и признак устаревания не прочесть.
    qc.setQueryDefaults(qk.contracts.card(202), { gcTime: Infinity });
    qc.setQueryData(qk.contracts.card(202), { id: 202 });
    renderCard({ queryClient: qc });

    await chooseItem(user, "Другие действия с победителем", "Привязать существующий договор…");
    await user.click(await screen.findByRole("radio", { name: /№ 12\/2024/ }));
    await user.click(screen.getByRole("button", { name: "Привязать" }));

    expect(await screen.findByText(/Договор № 12\/2024/)).toHaveTextContent("от 03.04.2024");
    expect(screen.getByRole("link", { name: "Открыть договор" })).toHaveAttribute("href", "/contracts/202");
    expect(screen.queryByRole("button", { name: "Другие действия с победителем" })).toBeNull();
    expect(qc.getQueryState(qk.contracts.card(202))?.isInvalidated).toBe(true);
  });

  it("«Создать договор» доводит до перехода в карточку договора", async () => {
    awarded();
    const user = userEvent.setup();
    renderWithProviders(
      <>
        <Routes>
          <Route path="/tenders/:tenderId" element={<TenderCardPage />} />
          <Route path="/contracts/:id" element={<div>карточка договора</div>} />
        </Routes>
        <LocationProbe />
      </>,
      { initialRoute: "/tenders/300" }
    );

    await user.click(await screen.findByRole("button", { name: "Создать договор" }));
    await waitForDialogFocus();
    await waitFor(() => expect(screen.getByTestId("locked-class")).toHaveTextContent("Жилые дома"));
    await user.type(screen.getByLabelText("Номер договора"), "45/2026-ГП");
    await user.type(screen.getByLabelText("Дата подписания"), "2026-06-26");
    await user.click(screen.getByRole("button", { name: "Создать договор" }));

    expect(await screen.findByText("карточка договора")).toBeInTheDocument();
    expect(handlerState.lastAwardContract).toMatchObject({ tenderId: 300, awardId: 7 });
  });

  it("отказ сервера при «Договор не заключён» показан его текстом", async () => {
    awarded();
    server.use(
      http.post("/api/v1/tenders/:id/awards/:aid/not-concluded", () =>
        HttpResponse.json(
          { detail: "Нельзя: по этой отметке заключён договор № 45/2026-ГП. Сначала удалите договор или отвяжите его от тендера." },
          { status: 409 }
        )
      )
    );
    const user = userEvent.setup();
    renderCard();

    await chooseItem(user, "Другие действия с победителем", "Договор не заключён…");
    const dialog = await screen.findByRole("dialog", { name: "Договор не заключён" });
    await waitForDialogFocus();
    await user.type(within(dialog).getByLabelText("Дата"), "2026-01-15");
    await user.click(within(dialog).getByRole("button", { name: "Записать" }));

    expect(await screen.findByText(/по этой отметке заключён договор № 45\/2026-ГП/)).toBeInTheDocument();
    expect(screen.getByText("ТОО Монолит")).toBeInTheDocument();
    expect(screen.getByText("Победитель")).toBeInTheDocument();
  });
});

describe("Состояния страницы, вид НДС и наш договор", () => {
  it("«Тендер не найден» и «Сервер не ответил» — разные состояния, у второго «Повторить»", async () => {
    const missing = renderCard({ initialRoute: "/tenders/999" });
    expect(await screen.findByText("Тендер не найден")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
    missing.unmount();

    let fail = true;
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        fail ? HttpResponse.json({ detail: "boom" }, { status: 500 }) : HttpResponse.json(sampleTenderCard)
      )
    );
    const user = userEvent.setup();
    renderCard();
    expect(await screen.findByText("Не удалось загрузить тендер")).toBeInTheDocument();
    expect(screen.queryByText("Тендер не найден")).toBeNull();

    fail = false;
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await loaded()).toBeInTheDocument();
  });

  it("пока карточка грузится — место занято и названо", () => {
    renderCard();
    expect(screen.getByLabelText("Загружаем тендер")).toHaveAttribute("aria-busy", "true");
  });

  it("тендер без этапов: приглашение создать первый, у member — без кнопки", async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({ ...sampleTenderCard, rounds: [], participants: [], cells: [], verdict: null })
      )
    );
    const user = userEvent.setup();
    const admin = renderCard();
    expect(await screen.findByRole("heading", { name: "Этапов пока нет" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Изменения КП/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Создать этап 1" }));
    expect(await screen.findByRole("dialog", { name: "Новый этап" })).toHaveTextContent("Этап 1");
    admin.unmount();

    renderCard({ initialUser: { id: 2, email: "member@example.com", role: "member" } });
    expect(await screen.findByRole("heading", { name: "Этапов пока нет" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Создать этап 1" })).toBeNull();
  });

  it("одна ставка — «С НДС»; выбор уходит в адрес и переживает открытие по ссылке", async () => {
    const user = userEvent.setup();
    const first = renderCard();
    await loaded();
    expect(screen.getByRole("button", { name: "С НДС" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Без НДС" }));
    expect(currentSearch()).toBe("?vat=net");
    expect(screen.getByRole("button", { name: "Без НДС" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("columnheader", { name: /^Этап 1\s*без НДС$/ })).toBeInTheDocument();
    // Единица от переключения не меняется.
    expect(within(rowOf("ООО Альфа")).getByRole("link", { name: /этап 1:/ }).parentElement).toHaveTextContent("млн ₽");
    // Повторный клик по нажатой кнопке вид не снимает.
    await user.click(screen.getByRole("button", { name: "Без НДС" }));
    expect(currentSearch()).toBe("?vat=net");
    first.unmount();

    renderCard({ initialRoute: "/tenders/300?vat=net" });
    await loaded();
    expect(screen.getByRole("button", { name: "Без НДС" })).toHaveAttribute("aria-pressed", "true");
  });

  it("две ставки — карточка открывается «Без НДС», «С НДС» из адреса сильнее", async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          cells: sampleTenderCard.cells.map((c) =>
            c.round_id === 3002 && c.package_id === 502
              ? { ...c, estimate_id: 8002, kp_total: { net: "1000.00", shown: "1220.00" }, vat_rate: "22" }
              : c
          ),
        })
      )
    );
    const first = renderCard();
    await loaded();
    expect(screen.getByRole("button", { name: "Без НДС" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Ставки НДС у КП разные: 20 и 22 %\./)).toBeInTheDocument();
    first.unmount();

    renderCard({ initialRoute: "/tenders/300?vat=gross" });
    await loaded();
    expect(screen.getByRole("button", { name: "С НДС" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Разница в рублях есть только там/)).toBeInTheDocument();
  });

  it("пока наш договор считается — столбец на месте, таблица видна", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get("/api/v1/tenders/:id/our-class", async () => {
        await gate;
        return HttpResponse.json(sampleTenderOurClass);
      })
    );
    renderCard();
    try {
      await loaded();
      expect(screen.getByRole("columnheader", { name: /К нашему договору/ })).toBeInTheDocument();
      expect(screen.getByTestId("our-row")).toBeInTheDocument();
      expect(screen.getAllByText("Считаем", { exact: false }).length).toBeGreaterThan(0);
    } finally {
      release();
    }
    expect(await screen.findByText("медиана 2 договоров на 1 000 м²")).toBeInTheDocument();
    expect(screen.queryByText("Считаем", { exact: false })).toBeNull();
  });

  it("отказ нашего договора не ломает таблицу; «Повторить» повторяет запрос", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/tenders/:id/our-class", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ detail: "boom" }, { status: 500 })
          : HttpResponse.json(sampleTenderOurClass);
      })
    );
    const user = userEvent.setup();
    renderCard();
    const row = await screen.findByTestId("our-row");
    expect(await within(row).findByText(/не удалось посчитать/)).toBeInTheDocument();
    expect(within(rowOf("ООО Альфа")).getByRole("link", { name: /этап 1/ })).toBeInTheDocument();

    await user.click(within(row).getByRole("button", { name: "Повторить" }));
    expect(await screen.findByText("медиана 2 договоров на 1 000 м²")).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it.each([
    ["by_volume", /Нулевой цикл/],
    ["no_contracts", /в классе нет наших договоров/],
    ["no_area", /у объекта нет площади/],
  ] as const)("причина %s — под таблицей, ни строки, ни столбца", async (reason, text) => {
    server.use(
      http.get("/api/v1/tenders/:id/our-class", () =>
        HttpResponse.json({ reason, contracts: 0, area: null, rounds: [], cells: [] })
      )
    );
    renderCard();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByTestId("our-row")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: /К нашему договору/ })).toBeNull();
  });

  it("панель этапа: загрузка и история остаются на странице", async () => {
    renderCard({ initialRoute: "/tenders/300?round=3001" });
    expect(await screen.findByRole("heading", { name: "Файл этапа 1", level: 2 })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Заменить файл" })).toBeInTheDocument();
    await userEvent.setup().click(await screen.findByRole("button", { name: /Замечания|история загрузок/ }));
    expect(screen.getByRole("list", { name: "История загрузок" })).toBeInTheDocument();
  });

  it("«Файл и замечания» и «Заменить файл…» открывают панель этого этапа", async () => {
    handlerState.tenderRoundState = "both-loaded";
    const user = userEvent.setup();
    renderCard();
    await loaded();

    await chooseItem(user, "Действия с этапом 1", "Файл и замечания");
    expect(currentSearch()).toBe("?round=3001");
    expect(await screen.findByRole("list", { name: "История загрузок" })).toBeInTheDocument();
    await chooseItem(user, "Действия с этапом 2", "Заменить файл…");
    expect(currentSearch()).toBe("?round=3002");
  });
});

describe("Схема торга на карточке", () => {
  const schemeRow = () => screen.queryByTestId("scheme-row");
  const participantRows = () => [...document.querySelectorAll("tr[data-participant]")].map((r) => r.textContent);
  /** Отрезок линии шапки, на котором стоит станция этапа. */
  const rail = () => document.querySelector("[data-station]")!.parentElement!;

  it("кнопка убирает и возвращает схему, отметка живёт в адресе, таблица та же", async () => {
    const user = userEvent.setup();
    renderCard({ initialRoute: "/tenders/300?vat=net" });
    await loaded();
    expect(schemeRow()).toBeInTheDocument();
    expect(rail()).toHaveClass("before:hidden");
    const before = participantRows();

    await user.click(screen.getByRole("button", { name: "Скрыть схему" }));
    expect(schemeRow()).toBeNull();
    expect(currentSearch()).toBe("?vat=net&scheme=off");
    expect(rail()).not.toHaveClass("before:hidden");
    expect(participantRows()).toEqual(before);

    await user.click(screen.getByRole("button", { name: "Показать схему" }));
    expect(schemeRow()).toBeInTheDocument();
    expect(currentSearch()).toBe("?vat=net");
  });

  it("scheme=off из адреса переживает открытие страницы", async () => {
    renderCard({ initialRoute: "/tenders/300?scheme=off" });
    await loaded();
    expect(schemeRow()).toBeNull();
    expect(screen.getByRole("button", { name: "Показать схему" })).toHaveAttribute("aria-pressed", "false");
  });

  it("при одном этапе нет ни схемы, ни кнопки", async () => {
    server.use(
      http.get("/api/v1/tenders/:id", () =>
        HttpResponse.json({
          ...sampleTenderCard,
          rounds: [sampleTenderCard.rounds[0]],
          cells: sampleTenderCard.cells.filter((c) => c.round_id === 3001),
        })
      )
    );
    renderCard();
    await loaded();
    expect(schemeRow()).toBeNull();
    expect(screen.queryByRole("button", { name: /схему/ })).toBeNull();
  });
});
