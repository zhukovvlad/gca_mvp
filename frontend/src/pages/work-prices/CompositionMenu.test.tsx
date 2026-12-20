import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { handlerState } from "@/test/handlers";
import { sampleWorkPriceCard } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { WorkFamily, WorkPriceFamilyResponse } from "@/types/domain";

import WorkPricesFamilyPage from "./WorkPricesFamilyPage";

const BASE = "/api/v1/work-prices/families/:familyId";
const NEW_FAMILY = "/api/v1/semantic/contexts/:id/new-family";
const PENDING = "/api/v1/semantic/contexts/:id/pending-family";
/** `pending_at` из ответа переноса — с микросекундами: потеря даст ложный `409`. */
const PENDING_AT = "2026-12-20T10:15:30.123456+00:00";

function family(id: number, title: string, over: Partial<WorkFamily> = {}): WorkFamily {
  const base = handlerState.workFamilies[0];
  return { ...base, id, title, unit_id: 3, unit_code: "M3", unit_symbol: "м³", status: "active", ...over };
}

function seedFamilies() {
  handlerState.workFamilies = [
    family(701, "Устройство плит перекрытий монолитных"),
    family(702, "Устройство плит покрытия"),
    family(703, "Устройство плит на другой единице", { unit_id: 5, unit_symbol: "м²", unit_code: "M2" }),
    family(704, "Плиты в черновике", { status: "draft" }),
  ];
}

/** Сколько раз карточка запрошена с этого стенда (свой обработчик карточки не пишет в общий журнал). */
const cardCalls = { count: 0 };

function renderCard(canEdit = true) {
  seedFamilies();
  cardCalls.count = 0;
  server.use(
    // Контексты карточки «Цен работ» — не контексты каталога тестового стенда: переносу отвечаем сами.
    http.post("/api/v1/semantic/contexts/:id/family", async ({ params, request }) => {
      const body = (await request.json()) as { family_id: number | null };
      const contextId = Number(params.id);
      handlerState.lastAssignFamilyRequest = { contextId, body };
      return HttpResponse.json(
        body.family_id === null
          ? { outcome: "assigned", context_id: contextId, family_id: null, superseded_suggestion_id: null, pending_at: null }
          : {
              outcome: "pending",
              context_id: contextId,
              family_id: body.family_id,
              superseded_suggestion_id: null,
              pending_at: PENDING_AT,
            }
      );
    }),
    http.delete(PENDING, ({ params, request }) => {
      const query = new URL(request.url).searchParams;
      handlerState.cancelPendingFingerprints.push({
        contextId: Number(params.id),
        expectedFamilyId: query.get("expected_family_id"),
        expectedAt: query.get("expected_at"),
      });
      return HttpResponse.json({});
    }),
    http.get(BASE, () => {
      cardCalls.count += 1;
      return HttpResponse.json({
        ...sampleWorkPriceCard,
        family: { ...sampleWorkPriceCard.family, can_edit: canEdit },
      } satisfies WorkPriceFamilyResponse);
    })
  );
  return renderWithProviders(
    <Routes>
      <Route path="/work-prices/:familyId" element={<WorkPricesFamilyPage />} />
      <Route path="/families" element={<div data-testid="families-stub" />} />
    </Routes>,
    { initialRoute: "/work-prices/701" }
  );
}

function contextRow(id: number): HTMLElement {
  const row = screen.getAllByTestId("context-row").find((r) => r.getAttribute("data-context") === String(id));
  if (!row) throw new Error(`нет контекста ${id}`);
  return row;
}

async function openContexts() {
  await screen.findByTestId("price-plate");
  const row = screen.getAllByTestId("variant-row").find((r) => r.getAttribute("data-variant") === "801")!;
  await userEvent.click(row);
  await screen.findByTestId("context-rows");
}

async function openMenu(contextId: number, item: string) {
  await userEvent.click(within(contextRow(contextId)).getByRole("button", { name: "Действия с контекстом" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
}

async function pickFamily(title: string) {
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("combobox", { name: "Семья" }));
  await userEvent.click(await screen.findByRole("option", { name: new RegExp(title) }));
  return dialog;
}

function cardRequests() {
  return cardCalls.count;
}

async function movePending(title = "Устройство плит покрытия") {
  await openContexts();
  await openMenu(501, "Перенести в другую семью…");
  const dialog = await pickFamily(title);
  await userEvent.click(within(dialog).getByRole("button", { name: "Перенести" }));
  await screen.findByTestId("session-changes");
}

describe("«Цены работ»: правка состава", () => {
  describe("видимость", () => {
    it("меню «⋯» у каждого контекста и кнопка «Открыть в «Семьях и контекстах»» — только при can_edit", async () => {
      renderCard(true);
      await openContexts();
      expect(screen.getAllByRole("button", { name: "Действия с контекстом" })).toHaveLength(2);
      const open = screen.getByRole("button", { name: "Открыть в «Семьях и контекстах»" });
      expect(open).toHaveAttribute("href", "/families");
    });

    it("не администратор: ни меню, ни кнопки", async () => {
      renderCard(false);
      await openContexts();
      expect(screen.queryByRole("button", { name: "Действия с контекстом" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Открыть в «Семьях и контекстах»" })).not.toBeInTheDocument();
    });

    it("«⋯» стоит в последней ячейке строки контекста, после числа строк; шапка колонки пустая", async () => {
      renderCard();
      await openContexts();
      const cells = within(contextRow(501)).getAllByRole("cell");
      expect(within(cells[cells.length - 1]).getByRole("button", { name: "Действия с контекстом" })).toBeInTheDocument();
      expect(within(cells[0]).queryByRole("button", { name: "Действия с контекстом" })).not.toBeInTheDocument();
      const heads = within(screen.getByTestId("context-rows")).getAllByRole("columnheader");
      expect(heads[heads.length - 1]).toHaveTextContent("");
    });

    it("меню узкое (270 px), пункты с курсором-указателем, «Исключить» красный и при наведении", async () => {
      renderCard();
      await openContexts();
      await userEvent.click(within(contextRow(501)).getByRole("button", { name: "Действия с контекстом" }));
      const exclude = await screen.findByRole("menuitem", { name: "Исключить из семьи" });
      const popup = exclude.closest("[data-slot='dropdown-menu-content']") as HTMLElement;
      expect(popup.className).toContain("w-[270px]");
      expect(popup.className).not.toContain("w-auto");
      const move = screen.getByRole("menuitem", { name: "Перенести в другую семью…" });
      expect(move.className).toContain("cursor-pointer");
      expect(exclude.className).toContain("cursor-pointer");
      // Подсветка пункта (focus) не должна перебивать красный цвет.
      expect(exclude.className).toContain("focus:text-danger-text");
      expect(exclude.className).not.toContain("focus:text-fg");
    });

    it("кнопка «Открыть в «Семьях и контекстах»» не даёт ошибок в консоли (nativeButton)", async () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      renderCard();
      await openContexts();
      expect(screen.getByRole("button", { name: "Открыть в «Семьях и контекстах»" })).toBeInTheDocument();
      const text = spy.mock.calls.map((c) => c.map(String).join(" ")).join("\n");
      spy.mockRestore();
      expect(text).not.toContain("nativeButton");
    });

    it("нажатие на меню не раскрывает строки контекста", async () => {
      renderCard();
      await openContexts();
      const row = contextRow(501);
      await userEvent.click(within(row).getByRole("button", { name: "Действия с контекстом" }));
      await screen.findByRole("menuitem", { name: "Перенести в другую семью…" });
      expect(row).toHaveAttribute("aria-expanded", "false");
      await userEvent.click(screen.getByRole("menuitem", { name: "Перенести в другую семью…" }));
      await screen.findByRole("dialog");
      expect(contextRow(501)).toHaveAttribute("aria-expanded", "false");
    });
  });

  describe("перенос в другую семью", () => {
    it("предлагает только действующие семьи той же единицы и без текущей", async () => {
      renderCard();
      await openContexts();
      await openMenu(501, "Перенести в другую семью…");
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(within(dialog).getByRole("combobox", { name: "Семья" }));
      await screen.findByRole("option", { name: /Устройство плит покрытия/ });
      const names = screen.getAllByRole("option").map((o) => o.textContent);
      expect(names.filter((n) => !n?.startsWith("Создать"))).toEqual(["Устройство плит покрытия · м³"]);
      expect(handlerState.familiesRequests.at(-1)).toContain("status=active");
      expect(handlerState.familiesRequests.at(-1)).toContain("unit_id=3");
    });

    it("шлёт family_id выбранной семьи; в «Правках состава» — «Отменить перенос», у контекста серая строка без меню; раздел перечитан", async () => {
      renderCard();
      const before = () => cardRequests();
      const contexts = () => handlerState.workPriceCardRequests.filter((r) => r.part === "contexts").length;
      await openContexts();
      const contextsBefore = contexts();
      await openMenu(501, "Перенести в другую семью…");
      const picker = await pickFamily("Устройство плит покрытия");
      await userEvent.click(within(picker).getByRole("button", { name: "Перенести" }));
      await screen.findByTestId("session-changes");
      expect(handlerState.lastAssignFamilyRequest).toEqual({ contextId: 501, body: { family_id: 702 } });
      const changes = screen.getByTestId("session-changes");
      expect(changes).toHaveTextContent("Правки состава в этой сессии");
      expect(changes).toHaveTextContent("переносится в «Устройство плит покрытия»");
      expect(within(changes).getByRole("button", { name: "Отменить перенос" })).toBeInTheDocument();
      const row = contextRow(501);
      expect(within(row).getByTestId("context-state")).toHaveTextContent(
        "Переносится в «Устройство плит покрытия»: ждёт разбора значений по её схеме. До тех пор строки считаются здесь."
      );
      expect(within(row).queryByRole("button", { name: "Действия с контекстом" })).not.toBeInTheDocument();
      // Раздел перечитан целиком: карточка запрошена заново, раскрытие осталось открытым.
      await waitFor(() => expect(before()).toBeGreaterThan(1));
      await waitFor(() => expect(contexts()).toBeGreaterThan(contextsBefore));
      expect(screen.getByTestId("context-rows")).toBeInTheDocument();
    });
  });

  describe("перенос в новую семью", () => {
    async function openNewDialog() {
      renderCard();
      await openContexts();
      await openMenu(501, "Перенести в новую семью…");
      return screen.findByRole("dialog");
    }

    async function fill(dialog: HTMLElement) {
      await userEvent.type(within(dialog).getByLabelText("Название семьи"), "Плиты технического этажа");
      await userEvent.type(within(dialog).getByLabelText("Определение"), "Входит: плиты технических этажей.");
      await userEvent.click(within(dialog).getByRole("combobox", { name: "Категория" }));
      await userEvent.click(await screen.findByRole("option", { name: "Работа" }));
    }

    it("единица показана и не правится; без названия, определения и категории кнопка закрыта", async () => {
      const dialog = await openNewDialog();
      const unit = within(dialog).getByTestId("new-family-unit");
      expect(unit).toHaveValue("м³");
      expect(unit).toHaveAttribute("readonly");
      const confirm = within(dialog).getByRole("button", { name: "Создать и перенести" });
      expect(confirm).toBeDisabled();
      await fill(dialog);
      expect(confirm).toBeEnabled();
    });

    it("запрос несёт название, определение и категорию, но не единицу; перенос ждёт — отпечаток из ответа", async () => {
      const dialog = await openNewDialog();
      await fill(dialog);
      await userEvent.click(within(dialog).getByRole("button", { name: "Создать и перенести" }));
      const changes = await screen.findByTestId("session-changes");
      expect(handlerState.newFamilyRequests).toHaveLength(1);
      expect(handlerState.newFamilyRequests[0].contextId).toBe(501);
      const body = handlerState.newFamilyRequests[0].body;
      expect(body.title).toBe("Плиты технического этажа");
      expect(body.definition).toBe("Входит: плиты технических этажей.");
      expect(typeof body.family_category_id).toBe("number");
      expect(Object.keys(body).sort()).toEqual(["definition", "family_category_id", "title"]);
      expect(changes).toHaveTextContent("перенесён в новую семью «Плиты технического этажа»");
      await userEvent.click(within(changes).getByRole("button", { name: "Отменить перенос" }));
      await waitFor(() => expect(handlerState.cancelPendingFingerprints).toHaveLength(1));
      expect(handlerState.cancelPendingFingerprints[0]).toEqual({
        contextId: 501,
        expectedFamilyId: "9001",
        expectedAt: "2026-12-20T10:20:00.000001+00:00",
      });
    });

    it("family_exists: «Такая семья уже есть» и переход к переносу в неё", async () => {
      const dialog = await openNewDialog();
      server.use(
        http.post(NEW_FAMILY, () =>
          HttpResponse.json(
            { detail: { code: "family_exists", message: "такая семья уже есть", family_id: 702 } },
            { status: 409 }
          )
        )
      );
      await fill(dialog);
      await userEvent.click(within(dialog).getByRole("button", { name: "Создать и перенести" }));
      const exists = await within(dialog).findByTestId("family-exists");
      expect(exists).toHaveTextContent("Такая семья уже есть");
      await userEvent.click(within(exists).getByRole("button", { name: "Перенести в неё" }));
      const move = await screen.findByRole("dialog");
      expect(within(move).getByRole("heading", { name: "Перенести в другую семью" })).toBeInTheDocument();
      expect(await within(move).findByRole("combobox", { name: "Семья" })).toHaveTextContent("Устройство плит покрытия");
      await userEvent.click(within(move).getByRole("button", { name: "Перенести" }));
      await waitFor(() =>
        expect(handlerState.lastAssignFamilyRequest).toEqual({ contextId: 501, body: { family_id: 702 } })
      );
    });

    it("context_archived: текст отказа; 422: текст ошибки ввода", async () => {
      const dialog = await openNewDialog();
      server.use(
        http.post(NEW_FAMILY, () =>
          HttpResponse.json({ detail: { code: "context_archived", message: "контекст архивирован" } }, { status: 409 })
        )
      );
      await fill(dialog);
      await userEvent.click(within(dialog).getByRole("button", { name: "Создать и перенести" }));
      expect(await within(dialog).findByTestId("new-family-refusal")).toHaveTextContent(
        "Контекст в архиве: менять его нельзя."
      );
      server.use(http.post(NEW_FAMILY, () => HttpResponse.json({ detail: "определение семьи обязательно" }, { status: 422 })));
      await userEvent.click(within(dialog).getByRole("button", { name: "Создать и перенести" }));
      await waitFor(() =>
        expect(within(dialog).getByTestId("new-family-refusal")).toHaveTextContent("определение семьи обязательно")
      );
    });
  });

  describe("исключение из семьи", () => {
    it("подтверждение с «Отменить нельзя»; запрос с family_id null; у применённой правки отмены нет", async () => {
      renderCard();
      await openContexts();
      await openMenu(501, "Исключить из семьи");
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent("Отменить нельзя.");
      await userEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(handlerState.lastAssignFamilyRequest).toBeNull();

      await openMenu(501, "Исключить из семьи");
      await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Исключить" }));
      const changes = await screen.findByTestId("session-changes");
      expect(handlerState.lastAssignFamilyRequest).toEqual({ contextId: 501, body: { family_id: null } });
      expect(changes).toHaveTextContent("исключён из семьи, строки ушли в «Без семьи»");
      expect(changes).toHaveTextContent("вернуть — только новым переносом");
      expect(within(changes).queryByRole("button", { name: "Отменить перенос" })).not.toBeInTheDocument();
      expect(within(contextRow(501)).getByTestId("context-state")).toHaveTextContent("Исключён из семьи");
    });
  });

  describe("отмена переноса по отпечатку", () => {
    it("DELETE несёт семью-цель и pending_at строкой из ответа без пересборки; после отмены правки в списке нет", async () => {
      renderCard();
      await movePending();
      await userEvent.click(within(screen.getByTestId("session-changes")).getByRole("button", { name: "Отменить перенос" }));
      await waitFor(() => expect(handlerState.cancelPendingFingerprints).toHaveLength(1));
      expect(handlerState.cancelPendingFingerprints[0]).toEqual({
        contextId: 501,
        expectedFamilyId: "702",
        expectedAt: PENDING_AT,
      });
      await waitFor(() => expect(screen.queryByTestId("session-changes")).not.toBeInTheDocument());
    });

    it("409 pending_changed с pending: null — «перенос уже применён», кнопка пропадает, карточка перезапрошена", async () => {
      renderCard();
      await movePending();
      server.use(
        http.delete(PENDING, () =>
          HttpResponse.json(
            { detail: { code: "pending_changed", message: "ожидание уже другое или снято", pending: null } },
            { status: 409 }
          )
        )
      );
      const before = cardRequests();
      await userEvent.click(within(screen.getByTestId("session-changes")).getByRole("button", { name: "Отменить перенос" }));
      expect(await screen.findByTestId("undo-refused")).toHaveTextContent("Отменить нельзя: перенос уже применён");
      expect(screen.queryByRole("button", { name: "Отменить перенос" })).not.toBeInTheDocument();
      await waitFor(() => expect(cardRequests()).toBeGreaterThan(before));
    });

    it("409 pending_changed с другим ожиданием — «перенос заменён другим»", async () => {
      renderCard();
      await movePending();
      server.use(
        http.delete(PENDING, () =>
          HttpResponse.json(
            {
              detail: {
                code: "pending_changed",
                message: "ожидание уже другое или снято",
                pending: { family_id: 9, at: "2026-12-20T11:00:00+00:00" },
              },
            },
            { status: 409 }
          )
        )
      );
      await userEvent.click(within(screen.getByTestId("session-changes")).getByRole("button", { name: "Отменить перенос" }));
      expect(await screen.findByTestId("undo-refused")).toHaveTextContent("Отменить нельзя: перенос заменён другим");
      expect(screen.queryByRole("button", { name: "Отменить перенос" })).not.toBeInTheDocument();
    });
  });
});
