import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { waveSummaryFixture } from "@/test/fixtures";
import { SCHEMA_FAMILY_ID, handlerState, schemaParameter, schemaValue } from "@/test/handlers";
import {
  DOUBT_NEW_FAMILY_SUGGESTION_ID,
  DOUBT_SUGGESTION_ID,
  JOURNAL_ADMIN_EMAIL,
  JOURNAL_BARE_LOCK_SPLIT_ID,
  JOURNAL_COMPOSITE_ID,
  JOURNAL_EQUATED_ID,
  JOURNAL_FAMILY_ASSIGNED_ID,
  JOURNAL_FAMILY_CHANGED_ID,
  JOURNAL_FAMILY_LOCKED_AI_ID,
  JOURNAL_FAMILY_LOCKED_HUMAN_ID,
  JOURNAL_FAMILY_LOCKED_STATE_ID,
  JOURNAL_FAMILY_UNDONE_ID,
  JOURNAL_LOCKED_SPLIT_ID,
  JOURNAL_MERGED_NESTED_ID,
  JOURNAL_MERGED_OLD_ID,
  JOURNAL_MERGE_BACK_ID,
  JOURNAL_RESPLIT_NEW_ID,
  JOURNAL_RESPLIT_OLD_ID,
  JOURNAL_RESTORED_EQUATED_ID,
  JOURNAL_SPLIT_ID,
  JOURNAL_UNDONE_COMPOSITE_ID,
  JOURNAL_VALUE_ADDED_ID,
  automationJournalItems,
  familyJournalItems,
} from "@/test/journalFixtures";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";

import { JournalTab } from "./JournalTab";

/**
 * Вкладка «Журнал ИИ» (спека упрощения каталога §2.7): лента по дням с отборами и карточка записи
 * справа. Обработчики MSW меняют фикстуру, как менял бы сервер, поэтому состояние после действия
 * проверяется перечитанным экраном, а запросы — по журналу `handlerState`.
 */

const LATER = { timeout: 8000 };

function renderTab(entryId?: number) {
  return renderWithProviders(<JournalTab />, {
    initialRoute: entryId === undefined ? "/families?tab=journal" : `/families?tab=journal&entry=${entryId}`,
  });
}

function rowOf(id: number): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-journal-id="${id}"]`);
  if (row === null) throw new Error(`нет строки записи ${id}`);
  return row;
}

function rowIds(): number[] {
  return [...document.querySelectorAll<HTMLElement>("[data-journal-id]")].map((row) =>
    Number(row.dataset.journalId)
  );
}

async function listed() {
  await waitFor(() => expect(rowIds().length).toBeGreaterThan(0), LATER);
}

async function open(user: ReturnType<typeof userEvent.setup>, id: number) {
  await listed();
  await user.click(rowOf(id));
  return screen.findByRole("region", { name: "Запись журнала" }, LATER);
}

function lastRequest(): URLSearchParams {
  return new URLSearchParams(handlerState.journalRequests.at(-1));
}

describe("JournalTab: лента", () => {
  it("печатает записи по дням, с меткой вида словами", async () => {
    renderTab();
    await listed();

    expect(screen.getByText("11 сентября 2026")).toBeInTheDocument();
    expect(screen.getByText("10 сентября 2026")).toBeInTheDocument();
    expect(rowIds()).toHaveLength(8);
    expect(within(rowOf(JOURNAL_VALUE_ADDED_ID)).getByText("Новое значение")).toBeInTheDocument();
    expect(within(rowOf(JOURNAL_SPLIT_ID)).getByText("Деление")).toBeInTheDocument();
    expect(within(rowOf(JOURNAL_COMPOSITE_ID)).getByText("Склейка → составное")).toBeInTheDocument();
    expect(within(rowOf(JOURNAL_EQUATED_ID)).getByText("Приравнено")).toBeInTheDocument();
  });

  it("строка пересказывает запись: части деления, склейка, приравнивание", async () => {
    renderTab();
    await listed();

    expect(rowOf(JOURNAL_SPLIT_ID)).toHaveTextContent(
      "Контекст «Устройство кровли» разделён на 2: Скатная кровля, Плоская кровля"
    );
    expect(rowOf(JOURNAL_COMPOSITE_ID)).toHaveTextContent("«профнастил, металлочерепица» → «профнастил», «металлочерепица»");
    expect(rowOf(JOURNAL_EQUATED_ID)).toHaveTextContent("«профлист» = «профнастил» в «Материал»");
    expect(rowOf(JOURNAL_VALUE_ADDED_ID)).toHaveTextContent("Добавлено «металло-черепица» в «Материал»");
    expect(rowOf(JOURNAL_SPLIT_ID)).toHaveTextContent("Кровельные работы");
  });

  it("вид — переключатель с числами из ответа; выбор шлёт kind, числа остаются", async () => {
    const user = userEvent.setup();
    renderTab();
    await listed();

    expect(screen.getByRole("button", { name: "Все 8" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Деления 3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Склейки 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Новые значения 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Приравнено 2" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Деления 3" }));

    await waitFor(() => expect(lastRequest().get("kind")).toBe("split"), LATER);
    await waitFor(() => expect(rowIds()).toHaveLength(3), LATER);
    expect(screen.getByRole("button", { name: "Приравнено 2" })).toBeInTheDocument();
  });

  it("состояние — выбор из списка, уходит параметром state", async () => {
    const user = userEvent.setup();
    renderTab();
    await listed();

    await user.click(screen.getByRole("combobox", { name: "Состояние" }));
    await user.click(await screen.findByRole("option", { name: "Отменённые" }));

    await waitFor(() => expect(lastRequest().get("state")).toBe("undone"), LATER);
    await waitFor(() => expect(rowIds().sort()).toEqual([JOURNAL_RESTORED_EQUATED_ID, JOURNAL_UNDONE_COMPOSITE_ID]), LATER);
  });

  it("семья — выбор из списка семей, уходит параметром family_id", async () => {
    const user = userEvent.setup();
    renderTab();
    await listed();

    await user.click(screen.getByRole("combobox", { name: "Семья" }));
    await user.click(await screen.findByRole("option", { name: /^Устройство покрытий полов/ }));

    await waitFor(() => expect(lastRequest().get("family_id")).toBe("2"), LATER);
    await waitFor(() => expect(rowIds().sort()).toEqual([JOURNAL_LOCKED_SPLIT_ID, JOURNAL_BARE_LOCK_SPLIT_ID]), LATER);
  });

  it("поиск уходит с задержкой и одним запросом на набранный текст", async () => {
    const user = userEvent.setup();
    renderTab();
    await listed();
    const before = handlerState.journalRequests.length;

    await user.type(screen.getByRole("textbox", { name: "Поиск по журналу" }), "профлист");
    // Пока человек печатает, запросов с q нет.
    expect(handlerState.journalRequests.slice(before).some((s) => new URLSearchParams(s).has("q"))).toBe(false);

    await waitFor(() => expect(lastRequest().get("q")).toBe("профлист"), LATER);
    expect(handlerState.journalRequests.filter((s) => new URLSearchParams(s).has("q"))).toHaveLength(1);
    await waitFor(() => expect(rowIds()).toEqual([JOURNAL_EQUATED_ID]), LATER);
  });

  it("поиск без совпадений — «Записей с такими отборами нет»", async () => {
    const user = userEvent.setup();
    renderTab();
    await listed();

    await user.type(screen.getByRole("textbox", { name: "Поиск по журналу" }), "нет такого текста");

    expect(await screen.findByText("Записей с такими отборами нет", {}, LATER)).toBeInTheDocument();
  });

  it("вторая страница уходит со смещением, первая — без пересечений", async () => {
    const user = userEvent.setup();
    const template = handlerState.journal[0];
    handlerState.journal = Array.from({ length: 25 }, (_, i) => ({
      ...template,
      id: 1000 + i,
      created_at: `2026-11-09T${String(10 + (i % 10)).padStart(2, "0")}:00:${String(i).padStart(2, "0")}+00:00`,
    }));
    renderTab();
    await waitFor(() => expect(rowIds()).toHaveLength(20), LATER);

    await user.click(screen.getByRole("button", { name: "Следующая страница" }));

    await waitFor(() => expect(lastRequest().get("offset")).toBe("20"), LATER);
    await waitFor(() => expect(rowIds()).toHaveLength(5), LATER);
  });
});

describe("JournalTab: деление", () => {
  it("карточка печатает части с нынешним числом строк", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);

    expect(await within(card).findByRole("heading", { name: "Контекст «Устройство кровли» разделён" }, LATER)).toBeInTheDocument();
    const first = within(card).getByText("Скатная кровля").closest("li")!;
    expect(first).toHaveTextContent("14");
    const second = within(card).getByText("Плоская кровля").closest("li")!;
    expect(second).toHaveTextContent("9");
  });

  it("«Отменить — вернуть как было» спрашивает с нынешними числами и отменяет", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);

    await user.click(await within(card).findByRole("button", { name: "Отменить — вернуть как было" }, LATER));
    const dialog = await screen.findByRole("alertdialog");
    await waitForDialogFocus("alertdialog");

    // 14 + 9 = 23: все нынешние строки частей возвращаются в исходный контекст.
    expect(dialog).toHaveTextContent("«Скатная кровля» — 14 строк");
    expect(dialog).toHaveTextContent("«Плоская кровля» — 9 строк");
    expect(dialog).toHaveTextContent("23 строк вернутся в один контекст «Устройство кровли»");

    await user.click(within(dialog).getByRole("button", { name: "Вернуть как было" }));

    await waitFor(() => expect(handlerState.journalActions).toEqual([{ id: JOURNAL_SPLIT_ID, action: "undo", body: null }]), LATER);
    // Отменённая запись остаётся в ленте зачёркнутой, а не исчезает.
    await waitFor(() => expect(rowOf(JOURNAL_SPLIT_ID).querySelector(".line-through")).not.toBeNull(), LATER);
    expect(within(rowOf(JOURNAL_SPLIT_ID)).getByText("отменено")).toBeInTheDocument();
  });

  it("«Не отменять» закрывает диалог без запроса", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);

    await user.click(await within(card).findByRole("button", { name: "Отменить — вернуть как было" }, LATER));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Не отменять" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(handlerState.journalActions).toEqual([]);
    expect(rowOf(JOURNAL_SPLIT_ID).querySelector(".line-through")).toBeNull();
  });

  it("при замке кнопки недоступны, причина — кто, что и когда", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_LOCKED_SPLIT_ID);

    const undo = await within(card).findByRole("button", { name: "Отменить — вернуть как было" }, LATER);
    expect(undo).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Поправить" })).toBeDisabled();
    const note = within(card).getByText(/Отмена недоступна/);
    expect(note).toHaveTextContent("перенос строк");
    expect(note).toHaveTextContent(JOURNAL_ADMIN_EMAIL);
    expect(note).toHaveTextContent("10.09.2026");
  });

  it("замок без события (поля null) показывается нейтрально, без «null»", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_BARE_LOCK_SPLIT_ID);

    const undo = await within(card).findByRole("button", { name: "Отменить — вернуть как было" }, LATER);
    expect(undo).toBeDisabled();
    const note = within(card).getByText(/Отмена недоступна/);
    expect(note.textContent).not.toMatch(/null|undefined|Invalid/);
    expect(note).not.toHaveTextContent("@");
  });

  it("замок, наступивший после показа: отказ 409 несёт locked_by, экран читает код", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);
    await within(card).findByRole("button", { name: "Отменить — вернуть как было" }, LATER);

    // Между показом и нажатием администратор перенёс строки: сервер теперь отказывает.
    const item = handlerState.journal.find((entry) => entry.id === JOURNAL_SPLIT_ID)!;
    item.state = "locked";
    item.undo = {
      available: false,
      locked_by: { event_type: "members_moved", actor_email: JOURNAL_ADMIN_EMAIL, at: "2026-09-11T08:00:00+00:00" },
    };
    await user.click(within(card).getByRole("button", { name: "Отменить — вернуть как было" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Вернуть как было" }));

    const alert = await screen.findByRole("alert", {}, LATER);
    expect(alert).toHaveTextContent("Отмена недоступна");
    expect(alert).toHaveTextContent(JOURNAL_ADMIN_EMAIL);
    expect(alert).not.toHaveTextContent("server text");
  });

  it("«Поправить» отправляет выбранный уровень; новое деление придёт отдельной записью", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);

    await user.click(await within(card).findByRole("button", { name: "Поправить" }, LATER));
    await user.click(within(card).getByRole("combobox", { name: "Уровень разделов" }));
    await user.click(await screen.findByRole("option", { name: "2-й уровень от корня" }));
    await user.click(within(card).getByRole("button", { name: "Отменить и разделить заново" }));

    await waitFor(
      () => expect(handlerState.journalActions).toEqual([{ id: JOURNAL_SPLIT_ID, action: "resplit", body: { level: 1 } }]),
      LATER
    );
    await waitFor(() => expect(rowOf(JOURNAL_SPLIT_ID).querySelector(".line-through")).not.toBeNull(), LATER);
  });

  it("уровень, на котором делить не на что, — подпись по коду, а не текст сервера", async () => {
    const user = userEvent.setup();
    handlerState.journalRefusal = { action: "resplit", status: 409, code: "journal_resplit_no_groups" };
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);

    await user.click(await within(card).findByRole("button", { name: "Поправить" }, LATER));
    await user.click(within(card).getByRole("button", { name: "Отменить и разделить заново" }));

    const alert = await within(card).findByRole("alert", {}, LATER);
    expect(alert).toHaveTextContent("На этом уровне делить не на что");
    expect(alert).not.toHaveTextContent("server text");
    // Запись не изменилась: отказ ничего не отменил.
    expect(rowOf(JOURNAL_SPLIT_ID).querySelector(".line-through")).toBeNull();
  });
});

describe("JournalTab: склейка, новое значение, приравнивание", () => {
  it("склейка: было → стало, части и контексты с параметром", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_COMPOSITE_ID);

    expect(await within(card).findByRole("heading", { name: /стало составным значением из 2 частей/ }, LATER)).toBeInTheDocument();
    const was = within(card).getByTestId("journal-was");
    expect(was).toHaveTextContent("профнастил, металлочерепица");
    const now = within(card).getByTestId("journal-now");
    expect(now).toHaveTextContent("профнастил");
    expect(now).toHaveTextContent("+");
    expect(now).toHaveTextContent("металлочерепица");
    const contexts = within(card).getAllByTestId("journal-context");
    expect(contexts).toHaveLength(2);
    expect(contexts[0]).toHaveTextContent("Устройство кровли, скат");
    expect(contexts[0]).toHaveTextContent("Материал");
    expect(contexts[0]).toHaveTextContent("профнастил + металлочерепица");
  });

  it("знак между частями берётся из вида составного, а не из текста контекстов", async () => {
    const user = userEvent.setup();
    const item = handlerState.journal.find((entry) => entry.id === JOURNAL_COMPOSITE_ID)!;
    item.details = {
      contexts: [{ id: 621, title: "Устройство кровли, скат", parameter_value: "профнастил" }],
      undo_text: "профнастил, металлочерепица",
      composite_kind: "any",
    };
    renderTab();
    const card = await open(user, JOURNAL_COMPOSITE_ID);

    const now = await within(card).findByTestId("journal-now", {}, LATER);
    expect(now).toHaveTextContent("или");
    expect(now).not.toHaveTextContent("+");
  });

  it("склейка: отмена — снова простое значение, с подтверждением", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_COMPOSITE_ID);

    await user.click(await within(card).findByRole("button", { name: "Отменить — снова простое значение" }, LATER));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("2 контекста остаются на нём");
    await user.click(within(dialog).getByRole("button", { name: "Снова простое значение" }));

    await waitFor(() => expect(handlerState.journalActions).toEqual([{ id: JOURNAL_COMPOSITE_ID, action: "undo", body: null }]), LATER);
    await waitFor(() => expect(rowOf(JOURNAL_COMPOSITE_ID).querySelector(".line-through")).not.toBeNull(), LATER);
  });

  it("новое значение: «Слить с…» открывает окно слияния с этим значением источником", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_VALUE_ADDED_ID);

    const merge = await within(card).findByRole("button", { name: /^Слить с/ }, LATER);
    // Кнопка ждёт список значений параметра: до его прихода слить нечего.
    await waitFor(() => expect(merge).toBeEnabled(), LATER);
    await user.click(merge);
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();
    expect(within(dialog).getByRole("combobox", { name: "Параметр" })).toHaveTextContent("Материал");
    expect(within(dialog).getByRole("combobox", { name: "Источник" })).toHaveTextContent("металло-черепица");

    await user.click(within(dialog).getByRole("combobox", { name: "Цель" }));
    await user.click(await screen.findByRole("option", { name: "металлочерепица" }));
    await user.click(within(dialog).getByRole("button", { name: "Слить" }));

    await waitFor(
      () =>
        expect(handlerState.schemaRequests).toContainEqual({
          action: "merge",
          familyId: SCHEMA_FAMILY_ID,
          body: { parameter_id: 101, source_value_id: 1003, target_value_id: 1002 },
        }),
      LATER
    );
  });

  it("новое значение, которого уже нет в схеме: «Слить с…» недоступно, причина названа", async () => {
    const user = userEvent.setup();
    const schema = handlerState.familySchemas[SCHEMA_FAMILY_ID];
    schema.parameters = [schemaParameter(101, 1, "Материал", [schemaValue(1001, "профнастил"), schemaValue(1002, "металлочерепица")])];
    renderTab();
    const card = await open(user, JOURNAL_VALUE_ADDED_ID);

    expect(await within(card).findByText(/в списке параметра его больше нет/, {}, LATER)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /^Слить с/ })).toBeDisabled();
  });

  it("новое значение, у которого value null: «Слить с…» недоступно", async () => {
    const user = userEvent.setup();
    handlerState.journal.find((entry) => entry.id === JOURNAL_VALUE_ADDED_ID)!.value = null;
    renderTab();
    const card = await open(user, JOURNAL_VALUE_ADDED_ID);

    expect(await within(card).findByText(/в списке параметра его больше нет/, {}, LATER)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /^Слить с/ })).toBeDisabled();
  });

  it("состояние: триггер выбора достаточно широк для самого длинного названия", async () => {
    renderTab();
    await listed();

    expect(screen.getByRole("combobox", { name: "Состояние" }).className).toContain("w-60");
  });

  it("приравнивание: «Отвязать» — это отмена, с подтверждением", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_EQUATED_ID);

    expect(await within(card).findByRole("heading", { name: "«профлист» приравнено к «профнастил»" }, LATER)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: /^Отвязать/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("2 контекста перейдут с «профнастил» на него");
    await user.click(within(dialog).getByRole("button", { name: "Отвязать" }));

    await waitFor(() => expect(handlerState.journalActions).toEqual([{ id: JOURNAL_EQUATED_ID, action: "undo", body: null }]), LATER);
    await waitFor(() => expect(rowOf(JOURNAL_EQUATED_ID).querySelector(".line-through")).not.toBeNull(), LATER);
  });

  it("отказ отмены читается по коду: текст занят — своя подпись", async () => {
    const user = userEvent.setup();
    handlerState.journalRefusal = { action: "undo", status: 409, code: "journal_undo_conflict" };
    renderTab();
    const card = await open(user, JOURNAL_EQUATED_ID);

    await user.click(await within(card).findByRole("button", { name: /^Отвязать/ }, LATER));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Отвязать" }));

    const alert = await within(card).findByRole("alert", {}, LATER);
    expect(alert).toHaveTextContent("Исходный текст уже занят другим значением");
    expect(alert).not.toHaveTextContent("server text");
  });
});

describe("JournalTab: отменённые записи", () => {
  it("зачёркнута в ленте; карточка называет, кто и когда отменил; «Вернуть автоматику» снимает решение", async () => {
    const user = userEvent.setup();
    renderTab();
    await listed();
    expect(rowOf(JOURNAL_UNDONE_COMPOSITE_ID).querySelector(".line-through")).not.toBeNull();
    expect(rowOf(JOURNAL_COMPOSITE_ID).querySelector(".line-through")).toBeNull();

    const card = await open(user, JOURNAL_UNDONE_COMPOSITE_ID);
    expect(await within(card).findByText(/Отменено/, {}, LATER)).toHaveTextContent(JOURNAL_ADMIN_EMAIL);

    await user.click(within(card).getByRole("button", { name: "Вернуть автоматику" }));

    await waitFor(
      () => expect(handlerState.journalActions).toEqual([{ id: JOURNAL_UNDONE_COMPOSITE_ID, action: "restore-auto", body: null }]),
      LATER
    );
    expect(await within(card).findByText(/Автоматика возвращена/, {}, LATER)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Вернуть автоматику" })).not.toBeInTheDocument();
  });

  it("после возврата автоматики кнопки нет, остаётся подпись", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_RESTORED_EQUATED_ID);

    expect(await within(card).findByText(/Автоматика возвращена/, {}, LATER)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Вернуть автоматику" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /^Отвязать/ })).not.toBeInTheDocument();
  });

  it("чтение записи ничего не пишет: открытие карточек не шлёт действий", async () => {
    const user = userEvent.setup();
    renderTab();
    await open(user, JOURNAL_SPLIT_ID);
    await user.click(rowOf(JOURNAL_COMPOSITE_ID));
    await screen.findByRole("heading", { name: /стало составным значением/ }, LATER);

    expect(handlerState.journalActions).toEqual([]);
  });
});

describe("JournalTab — семейные записи и отбор «Семья» (пересмотр семей)", () => {
  function withFamilyEntries() {
    handlerState.journal.push(...familyJournalItems());
  }

  function kindsOfLastRequest(): string[] {
    return lastRequest().getAll("kind");
  }

  it("«Семья» — одна кнопка с суммой двух видов; отбор шлёт kind дважды: family_assigned и family_changed", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    await listed();

    // Фикстура: четыре записи «Семья сменена» и две «Семья назначена»; кнопка считает обе.
    const chip = screen.getByRole("button", { name: /^Семья \d+$/ });
    expect(chip).toHaveTextContent("Семья 6");
    expect(screen.getByRole("button", { name: "Все 14" })).toBeInTheDocument();
    await user.click(chip);

    await waitFor(() => expect(kindsOfLastRequest()).toEqual(["family_assigned", "family_changed"]), LATER);
    await waitFor(() => expect(rowIds()).toHaveLength(6), LATER);
    expect(rowIds()).toEqual(expect.arrayContaining([JOURNAL_FAMILY_CHANGED_ID, JOURNAL_FAMILY_ASSIGNED_ID]));
  });

  it("одиночный отбор прежних видов уходит одним kind, «Все» — без kind", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    await listed();

    await user.click(screen.getByRole("button", { name: "Склейки 2" }));
    await waitFor(() => expect(kindsOfLastRequest()).toEqual(["composite"]), LATER);

    await user.click(screen.getByRole("button", { name: "Все 14" }));
    await waitFor(() => expect(kindsOfLastRequest()).toEqual([]), LATER);
  });

  it("строка ленты: «было → стало» смены, назначение без «было», метка вида словами", async () => {
    withFamilyEntries();
    renderTab();
    await listed();

    expect(within(rowOf(JOURNAL_FAMILY_CHANGED_ID)).getByText("Семья сменена")).toBeInTheDocument();
    expect(rowOf(JOURNAL_FAMILY_CHANGED_ID)).toHaveTextContent(
      "«Ограждение кровли h=1200 из оцинкованной трубы» — «Монтаж ограждений» → «Ограждения кровли»"
    );
    expect(within(rowOf(JOURNAL_FAMILY_ASSIGNED_ID)).getByText("Семья назначена")).toBeInTheDocument();
    expect(rowOf(JOURNAL_FAMILY_ASSIGNED_ID)).toHaveTextContent(
      "«Желоб водосточный оцинкованный Ø125» — «Монтаж водосточных желобов»"
    );
    expect(rowOf(JOURNAL_FAMILY_UNDONE_ID)).toHaveTextContent("отменено, закреплено");
  });

  it("карточка смены: было → стало, уверенность при пороге, отмена с последствием из макета", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    const card = await open(user, JOURNAL_FAMILY_CHANGED_ID);

    expect(await within(card).findByText("Ограждение кровли h=1200 из оцинкованной трубы", {}, LATER)).toBeInTheDocument();
    expect(within(card).getByText("было")).toBeInTheDocument();
    expect(within(card).getByText("Монтаж ограждений")).toBeInTheDocument();
    expect(within(card).getByText("стало")).toBeInTheDocument();
    expect(within(card).getByText("Ограждения кровли")).toBeInTheDocument();
    expect(within(card).getByText("0,97 при пороге 0,95")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Отменить — вернуть «Монтаж ограждений» и закрепить" })).toBeEnabled();
    expect(
      within(card).getByText(
        "Следующие волны не будут менять семью этого контекста, пока вы его не открепите. Если ИИ снова будет уверен в другой семье, вы увидите это в очереди «Смена семьи»."
      )
    ).toBeInTheDocument();
  });

  it("карточка назначения: «без семьи» → семья; «Отменить — оставить без семьи» и последствие про запрет", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    const card = await open(user, JOURNAL_FAMILY_ASSIGNED_ID);

    expect(await within(card).findByText("без семьи", {}, LATER)).toBeInTheDocument();
    expect(within(card).getByText("0,98 при пороге 0,95")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Отменить — оставить без семьи" })).toBeEnabled();
    expect(
      within(card).getByText(
        "Контекст вернётся без семьи, и ИИ больше не назначит ему «Монтаж водосточных желобов». Другую семью он назначить сможет."
      )
    ).toBeInTheDocument();
  });

  it("«Отменить» смены без диалога шлёт undo; карточка становится «отменено, закреплено», без «Открепить»", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    const card = await open(user, JOURNAL_FAMILY_CHANGED_ID);

    await user.click(await within(card).findByRole("button", { name: "Отменить — вернуть «Монтаж ограждений» и закрепить" }, LATER));

    await waitFor(
      () => expect(handlerState.journalActions).toEqual([{ id: JOURNAL_FAMILY_CHANGED_ID, action: "undo", body: null }]),
      LATER
    );
    expect(await within(card).findByText("отменено, закреплено", {}, LATER)).toBeInTheDocument();
    expect(within(card).getByText(/Вы отменили смену/)).toBeInTheDocument();
    expect(within(card).getByText(/Семья закреплена: волны её не меняют\./)).toBeInTheDocument();
    expect(within(card).getByText("отмена вернула и закрепила")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Открепить" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Вернуть автоматику" })).toBeInTheDocument();
    expect(handlerState.pinRequests).toEqual([]);
  });

  it("отменённая смена с закреплением: подпись исхода, ссылка на контекст, нет «Открепить», есть «Вернуть автоматику»", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    const card = await open(user, JOURNAL_FAMILY_UNDONE_ID);

    expect(await within(card).findByText("отмена вернула и закрепила", {}, LATER)).toBeInTheDocument();
    expect(within(card).queryByText(/^сейчас/)).not.toBeInTheDocument();
    expect(within(card).getByText(/Текущую семью и закрепление смотрите в карточке контекста/)).toBeInTheDocument();
    expect(within(card).getAllByRole("link", { name: /Открыть контекст/ })).toHaveLength(1);
    expect(within(card).queryByRole("button", { name: "Открепить" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Вернуть автоматику" })).toBeInTheDocument();
  });

  it("отмена через ожидание (via_pending): подпись «отмена вернёт после выбора варианта»", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    const undone = handlerState.journal.find((entry) => entry.id === JOURNAL_FAMILY_UNDONE_ID);
    if (undone?.change?.undo_decision == null) throw new Error("в фикстуре нет решения отмены");
    undone.change.undo_decision = { ...undone.change.undo_decision, via_pending: true };
    renderTab();
    const card = await open(user, JOURNAL_FAMILY_UNDONE_ID);

    expect(await within(card).findByText("отмена вернёт после выбора варианта", {}, LATER)).toBeInTheDocument();
    expect(within(card).queryByText("отмена вернула и закрепила")).not.toBeInTheDocument();
  });

  it.each([
    [JOURNAL_FAMILY_LOCKED_HUMAN_ID, "после записи семью контекста назначил, сменил или закрепил человек"],
    [JOURNAL_FAMILY_LOCKED_AI_ID, "после записи ИИ назначил контексту семью по более позднему ответу"],
    [JOURNAL_FAMILY_LOCKED_STATE_ID, "семья контекста уже не та, что поставила запись"],
  ])("запертая запись %i: locked_by-строка превращается в подпись, отмена недоступна", async (id, fragment) => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    const card = await open(user, id);

    expect(await within(card).findByText(new RegExp(fragment), {}, LATER)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: /^Отменить — / })).toBeDisabled();
    expect(card).not.toHaveTextContent(/human|later_ai|state_changed/);
  });

  it("отказ journal_undo_locked с locked_by-строкой печатает ту же подпись", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    renderTab();
    const card = await open(user, JOURNAL_FAMILY_CHANGED_ID);
    await within(card).findByRole("button", { name: /^Отменить — / }, LATER);
    // Запись заперта уже после показа карточки: сервер отвечает 409 с `locked_by`-строкой.
    const entry = handlerState.journal.find((e) => e.id === JOURNAL_FAMILY_CHANGED_ID)!;
    entry.state = "locked";
    entry.undo = { available: true, locked_by: "later_ai" };

    await user.click(within(card).getByRole("button", { name: /^Отменить — / }));

    expect(await within(card).findByRole("alert", {}, LATER)).toHaveTextContent(
      "после записи ИИ назначил контексту семью по более позднему ответу"
    );
  });

  it("отмена семейной записи перечитывает карточку контекста записи и очереди предложений", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    const queryClient = createTestQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    renderWithProviders(<JournalTab />, { initialRoute: "/families?tab=journal", queryClient });
    await listed();
    await user.click(rowOf(JOURNAL_FAMILY_CHANGED_ID));
    const card = await screen.findByRole("region", { name: "Запись журнала" }, LATER);

    await user.click(await within(card).findByRole("button", { name: /^Отменить — / }, LATER));

    await waitFor(() => {
      const keys = invalidate.mock.calls.map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey));
      expect(keys).toContain(JSON.stringify(["semantic-contexts", "card", 9000 + JOURNAL_FAMILY_CHANGED_ID]));
      expect(keys).toContain(JSON.stringify(["semantic-queue", "suggestions"]));
    }, LATER);
  });

  it("«Вернуть автоматику» отменённой семейной записи тоже перечитывает карточку и очереди", async () => {
    const user = userEvent.setup();
    withFamilyEntries();
    const queryClient = createTestQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    renderWithProviders(<JournalTab />, { initialRoute: "/families?tab=journal", queryClient });
    await listed();
    await user.click(rowOf(JOURNAL_FAMILY_UNDONE_ID));
    const card = await screen.findByRole("region", { name: "Запись журнала" }, LATER);

    await user.click(await within(card).findByRole("button", { name: "Вернуть автоматику" }, LATER));

    await waitFor(() => {
      const keys = invalidate.mock.calls.map((call) => JSON.stringify((call[0] as { queryKey: unknown }).queryKey));
      expect(keys).toContain(JSON.stringify(["semantic-contexts", "card", 9000 + JOURNAL_FAMILY_UNDONE_ID]));
      expect(keys).toContain(JSON.stringify(["semantic-queue", "suggestions"]));
    }, LATER);
  });
});

describe("JournalTab — отбор «ИИ сомневается» и DoubtCard", () => {
  async function openDoubts(user: ReturnType<typeof userEvent.setup>) {
    renderTab();
    await listed();
    await user.click(await screen.findByRole("button", { name: "ИИ сомневается 2" }, LATER));
    return screen.findByTestId("doubt-card", {}, LATER);
  }

  it("кнопка «ИИ сомневается N» несёт total ответа; нажатие переключает ленту на элементы отбора", async () => {
    const user = userEvent.setup();
    const card = await openDoubts(user);

    expect(screen.getByRole("button", { name: "ИИ сомневается 2" })).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelectorAll("[data-doubt-id]")).toHaveLength(2);
    expect(rowIds()).toHaveLength(0);
    expect(card).toBeInTheDocument();
    expect(handlerState.journalDoubtRequests.length).toBeGreaterThan(0);
  });

  it("DoubtCard: сейчас → ИИ предлагает, уверенность ниже порога, пояснение, последствие и три действия", async () => {
    const user = userEvent.setup();
    const card = await openDoubts(user);

    expect(within(card).getByText("Отлив оконный из оцинкованной стали")).toBeInTheDocument();
    expect(within(card).getByText("сейчас")).toBeInTheDocument();
    expect(within(card).getByText("Монтаж отливов")).toBeInTheDocument();
    expect(within(card).getByText("ИИ предлагает")).toBeInTheDocument();
    expect(within(card).getByText("0,71 — ниже порога 0,95")).toBeInTheDocument();
    expect(within(card).getByText(/Пояснение ИИ: отлив из того же металла/)).toBeInTheDocument();
    expect(
      within(card).getByText("Делать ничего не обязательно: семья остаётся прежней. Следующая волна спросит ИИ снова.")
    ).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Сменить на «Монтаж водосточных желобов»" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Закрепить «Монтаж отливов»" })).toBeInTheDocument();
  });

  it("«Сменить на «X»» подтверждает предложение (suggestions/confirm) этим id", async () => {
    const user = userEvent.setup();
    const card = await openDoubts(user);

    await user.click(within(card).getByRole("button", { name: "Сменить на «Монтаж водосточных желобов»" }));

    await waitFor(() => expect(handlerState.confirmSuggestionsRequests).toEqual([[DOUBT_SUGGESTION_ID]]), LATER);
  });

  it("«Закрепить «A»» шлёт POST …/pin контекста сомнения", async () => {
    const user = userEvent.setup();
    const card = await openDoubts(user);

    await user.click(within(card).getByRole("button", { name: "Закрепить «Монтаж отливов»" }));

    await waitFor(
      () => expect(handlerState.pinRequests).toEqual([{ method: "POST", contextId: 9501, familyId: null }]),
      LATER
    );
  });

  it("сомнение «нужна новая семья»: «Создать семью…» открывает окно с именем от ИИ, «Сменить на» нет, пометка о прежнем списке", async () => {
    const user = userEvent.setup();
    await openDoubts(user);
    await user.click(document.querySelector<HTMLElement>(`[data-doubt-id="${DOUBT_NEW_FAMILY_SUGGESTION_ID}"]`)!);
    const card = await screen.findByTestId("doubt-card", {}, LATER);

    await waitFor(() => expect(within(card).getByText("Парапетная крышка из оцинкованной стали")).toBeInTheDocument(), LATER);
    expect(within(card).getByText("новую семью «Парапетные крышки»")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /^Сменить на/ })).not.toBeInTheDocument();
    expect(within(card).getByTestId("doubt-stale-note")).toHaveTextContent("Ответ дан на прежний список семей");
    await user.click(within(card).getByRole("button", { name: "Создать семью…" }));

    const dialog = await screen.findByRole("dialog", {}, LATER);
    expect(within(dialog).getByLabelText("Имя")).toHaveValue("Парапетные крышки");
  });

  it("повторное нажатие на «ИИ сомневается» и выбор вида возвращают ленту журнала", async () => {
    const user = userEvent.setup();
    await openDoubts(user);

    await user.click(screen.getByRole("button", { name: "Приравнено 2" }));

    await waitFor(() => expect(rowIds()).toHaveLength(2), LATER);
    expect(screen.queryByTestId("doubt-card")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ИИ сомневается 2" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("JournalTab — волна в журнале", () => {
  const WAVE_ID = 12;

  function hhmm(iso: string): string {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  /** Две записи волны 12 (единица м²) среди прочих; сводка волны — для подписи над лентой. */
  function withWave() {
    const items = familyJournalItems();
    items[0].wave = { wave_id: WAVE_ID, unit_code: "M2" };
    items[1].wave = { wave_id: WAVE_ID, unit_code: "M2" };
    handlerState.journal.push(...items);
    handlerState.waveSummaries[WAVE_ID] = waveSummaryFixture();
  }

  it("запись волны в ленте и в карточке подписана «· волна м²»; запись без волны — без подписи", async () => {
    const user = userEvent.setup();
    withWave();
    renderTab();
    await listed();

    expect(within(rowOf(JOURNAL_FAMILY_CHANGED_ID)).getByText("· волна м²")).toBeInTheDocument();
    expect(within(rowOf(JOURNAL_FAMILY_UNDONE_ID)).queryByText(/волна/)).not.toBeInTheDocument();

    const card = await open(user, JOURNAL_FAMILY_CHANGED_ID);
    expect(card).toHaveTextContent("· волна м²");
  });

  it("отбор по волне: запрос уходит с wave_id, в ленте только записи волны, над лентой — «волна м², ЧЧ:ММ–ЧЧ:ММ»", async () => {
    withWave();
    renderWithProviders(<JournalTab waveId={WAVE_ID} />, { initialRoute: "/families?tab=journal&wave=12" });
    await listed();

    expect(lastRequest().get("wave_id")).toBe(String(WAVE_ID));
    await waitFor(() => expect(rowIds()).toEqual([JOURNAL_FAMILY_CHANGED_ID, JOURNAL_FAMILY_ASSIGNED_ID]), LATER);
    const summary = waveSummaryFixture();
    expect(await screen.findByTestId("journal-wave-note", {}, LATER)).toHaveTextContent(
      `волна м², ${hhmm(summary.started_at as string)}–${hhmm(summary.finished_at as string)}`
    );
  });

  it("«Показать всю ленту» снимает отбор по волне: следующий запрос — без wave_id", async () => {
    const user = userEvent.setup();
    withWave();
    renderWithProviders(<JournalTab waveId={WAVE_ID} />, { initialRoute: "/families?tab=journal&wave=12" });
    await listed();

    await user.click(await screen.findByRole("button", { name: "Показать всю ленту" }, LATER));

    await waitFor(() => expect(lastRequest().has("wave_id")).toBe(false), LATER);
    expect(screen.queryByTestId("journal-wave-note")).not.toBeInTheDocument();
  });

  it("без отбора по волне wave_id в запрос не попадает", async () => {
    withWave();
    renderTab();
    await listed();

    expect(lastRequest().has("wave_id")).toBe(false);
    expect(screen.queryByTestId("journal-wave-note")).not.toBeInTheDocument();
  });

  it("вход doubts=1&unit=5: отбор «ИИ сомневается» включён, запрос отбора — с unit_id", async () => {
    renderWithProviders(<JournalTab doubts unitId={5} />, { initialRoute: "/families?tab=journal&doubts=1&unit=5" });

    expect(await screen.findByRole("button", { name: /^ИИ сомневается/ }, LATER)).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(document.querySelectorAll("[data-doubt-id]").length).toBeGreaterThan(0), LATER);
    expect(
      handlerState.journalDoubtRequests.some((query) => new URLSearchParams(query).get("unit_id") === "5")
    ).toBe(true);
  });

  it("вход doubts=1 без единицы: запрос отбора без unit_id", async () => {
    renderWithProviders(<JournalTab doubts />, { initialRoute: "/families?tab=journal&doubts=1" });

    await waitFor(() => expect(document.querySelectorAll("[data-doubt-id]").length).toBeGreaterThan(0), LATER);
    expect(
      handlerState.journalDoubtRequests.every((query) => !new URLSearchParams(query).has("unit_id"))
    ).toBe(true);
  });
});

describe("JournalTab — отмена автоматикой, слияние в корень, уровень от ближайшего раздела", () => {
  const AUTO_RESPLIT = "отменено автоматикой: поделено заново";
  const AUTO_MERGED = "отменено автоматикой: разделы ответили одинаково, части слиты";

  function withAutomationEntries() {
    handlerState.journal.push(...automationJournalItems());
  }

  function noActions(card: HTMLElement) {
    expect(within(card).queryByRole("button", { name: "Отменить — вернуть как было" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Поправить" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Вернуть автоматику" })).not.toBeInTheDocument();
  }

  it("в ленте отменённое автоматикой зачёркнуто и подписано «отменено автоматикой», запись слияния имеет свой вид", async () => {
    withAutomationEntries();
    renderTab();
    await listed();

    const old = rowOf(JOURNAL_RESPLIT_OLD_ID);
    expect(old.querySelector(".line-through")).not.toBeNull();
    expect(within(old).getByText("отменено автоматикой")).toBeInTheDocument();
    expect(within(old).queryByText("отменено")).not.toBeInTheDocument();
    expect(within(rowOf(JOURNAL_MERGE_BACK_ID)).getByText("Части слиты")).toBeInTheDocument();
    expect(rowOf(JOURNAL_MERGE_BACK_ID)).toHaveTextContent("Устройство подвесного потолка");
    expect(rowOf(JOURNAL_MERGE_BACK_ID)).toHaveTextContent("подвесной");
    expect(rowOf(JOURNAL_MERGE_BACK_ID).querySelector(".line-through")).toBeNull();
  });

  it("слияния — отдельная кнопка отбора с числом из ответа; «Все» считает их тоже", async () => {
    const user = userEvent.setup();
    withAutomationEntries();
    renderTab();
    await listed();

    expect(screen.getByRole("button", { name: "Все 13" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Слияния 1" }));

    await waitFor(() => expect(lastRequest().get("kind")).toBe("merge_back"), LATER);
    await waitFor(() => expect(rowIds()).toEqual([JOURNAL_MERGE_BACK_ID]), LATER);
  });

  it("деление, поделённое заново автоматикой: подпись со ссылкой на новую запись, действий нет, e-mail нет", async () => {
    withAutomationEntries();
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_RESPLIT_OLD_ID);

    const note = await within(card).findByText(AUTO_RESPLIT, { exact: false }, LATER);
    expect(note).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: new RegExp(`запись ${JOURNAL_RESPLIT_NEW_ID}`) })).toHaveAttribute(
      "href",
      `/families?tab=journal&entry=${JOURNAL_RESPLIT_NEW_ID}`
    );
    expect(card).not.toHaveTextContent("@");
    expect(card).not.toHaveTextContent("Автоматически система его больше не делит");
    noActions(card);
  });

  it("ссылка открывает новую запись деления: карточка и выбранная строка меняются", async () => {
    withAutomationEntries();
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_RESPLIT_OLD_ID);

    await user.click(await within(card).findByRole("link", { name: new RegExp(`запись ${JOURNAL_RESPLIT_NEW_ID}`) }, LATER));

    await waitFor(() => expect(rowOf(JOURNAL_RESPLIT_NEW_ID)).toHaveAttribute("aria-selected", "true"), LATER);
    expect(rowOf(JOURNAL_RESPLIT_OLD_ID)).toHaveAttribute("aria-selected", "false");
    expect(await screen.findByRole("heading", { name: "Контекст «Устройство стен» разделён" }, LATER)).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Запись журнала" })).getByText("запись 302", { exact: false })).toBeInTheDocument();
  });

  it("деление, слитое в корень: подпись про одинаковые ответы разделов со ссылкой на запись слияния", async () => {
    withAutomationEntries();
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_MERGED_OLD_ID);

    expect(await within(card).findByText(AUTO_MERGED, { exact: false }, LATER)).toBeInTheDocument();
    expect(within(card).queryByText(AUTO_RESPLIT, { exact: false })).not.toBeInTheDocument();
    expect(within(card).getByRole("link", { name: new RegExp(`запись ${JOURNAL_MERGE_BACK_ID}`) })).toHaveAttribute(
      "href",
      `/families?tab=journal&entry=${JOURNAL_MERGE_BACK_ID}`
    );
    noActions(card);

    await user.click(within(card).getByRole("link", { name: new RegExp(`запись ${JOURNAL_MERGE_BACK_ID}`) }));
    expect(
      await screen.findByRole("heading", { name: "Части слиты обратно: разделы ответили одинаково" }, LATER)
    ).toBeInTheDocument();
  });

  it("запись слияния: позиция, значение, число строк, заменённые деления ссылками; действий нет", async () => {
    withAutomationEntries();
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_MERGE_BACK_ID);

    expect(
      await within(card).findByRole("heading", { name: "Части слиты обратно: разделы ответили одинаково" }, LATER)
    ).toBeInTheDocument();
    expect(card).toHaveTextContent("Устройство подвесного потолка");
    expect(card).toHaveTextContent("подвесной");
    expect(card).toHaveTextContent("3 строки");
    for (const id of [JOURNAL_MERGED_OLD_ID, JOURNAL_MERGED_NESTED_ID]) {
      expect(within(card).getByRole("link", { name: new RegExp(`запись ${id}`) })).toHaveAttribute(
        "href",
        `/families?tab=journal&entry=${id}`
      );
    }
    noActions(card);
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    expect(handlerState.journalActions).toEqual([]);
  });

  it("уровень от ближайшего раздела подписан «N-й от ближайшего раздела»; «Поправить» даёт уровни от корня без «(сейчас)»", async () => {
    withAutomationEntries();
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_RESPLIT_NEW_ID);

    expect(await within(card).findByText("1-й от ближайшего раздела", {}, LATER)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Поправить" }));
    await user.click(within(card).getByRole("combobox", { name: "Уровень разделов" }));

    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "1-й уровень от корня",
      "2-й уровень от корня",
      "3-й уровень от корня",
      "4-й уровень от корня",
      "5-й уровень от корня",
    ]);
    expect(document.body).not.toHaveTextContent("(сейчас)");
  });

  it("у записи от корня уровень подписан от корня и в «Поправить» помечен «(сейчас)»", async () => {
    const user = userEvent.setup();
    renderTab();
    const card = await open(user, JOURNAL_SPLIT_ID);

    expect(await within(card).findByText("3-й уровень от корня", {}, LATER)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Поправить" }));
    await user.click(within(card).getByRole("combobox", { name: "Уровень разделов" }));

    expect(await screen.findByRole("option", { name: "3-й уровень от корня (сейчас)" })).toBeInTheDocument();
    expect(screen.getAllByRole("option").filter((option) => option.textContent?.includes("(сейчас)"))).toHaveLength(1);
  });
});
