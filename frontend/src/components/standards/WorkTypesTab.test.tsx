import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { WorkTypesTab } from "./WorkTypesTab";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";

const MEMBER = { id: 2, email: "member@example.com", role: "member" as const };

async function renderTab(options: Parameters<typeof renderWithProviders>[1] = {}) {
  renderWithProviders(<WorkTypesTab />, options);
  await screen.findByText("Фасады");
}

function rowOf(title: string): HTMLElement {
  return screen.getByText(title).closest("tr") as HTMLElement;
}

describe("Вкладка «Виды работ»", () => {
  it("показывает виды работ со счётчиками тендеров и договоров", async () => {
    await renderTab();

    const head = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(head).toEqual(expect.arrayContaining(["Вид работ", "Тендеров", "Договоров"]));
    expect(within(rowOf("Фасады")).getAllByText("1")).toHaveLength(2);
    expect(within(rowOf("Кровля")).getAllByText("0")).toHaveLength(2);
  });

  it("добавляет вид работ и очищает поле", async () => {
    const user = userEvent.setup();
    await renderTab();

    const field = screen.getByLabelText("Название вида работ");
    await user.type(field, "Инженерные сети");
    await user.click(screen.getByRole("button", { name: /Добавить вид работ/ }));

    expect(await screen.findByText("Инженерные сети")).toBeInTheDocument();
    expect(field).toHaveValue("");
  });

  it("без названия добавить нельзя", async () => {
    await renderTab();
    expect(screen.getByRole("button", { name: /Добавить вид работ/ })).toBeDisabled();
  });

  it("дубликат объясняется текстом сервера", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.type(screen.getByLabelText("Название вида работ"), "фасады");
    await user.click(screen.getByRole("button", { name: /Добавить вид работ/ }));

    expect(await screen.findByText("Вид работ с таким названием уже есть.")).toBeInTheDocument();
  });

  it("переименование на месте: «Сохранить» меняет название", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.click(screen.getByRole("button", { name: "Переименовать Кровля" }));
    const field = screen.getByLabelText("Новое название вида работ");
    expect(field).toHaveValue("Кровля");
    await user.clear(field);
    await user.type(field, "Кровельные работы");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Кровельные работы")).toBeInTheDocument();
    expect(screen.queryByLabelText("Новое название вида работ")).not.toBeInTheDocument();
  });

  it("«Отмена» оставляет прежнее название и не шлёт запрос", async () => {
    let patched = 0;
    server.use(
      http.patch("/api/v1/work-types/:id", () => {
        patched += 1;
        return HttpResponse.json({});
      })
    );
    const user = userEvent.setup();
    await renderTab();

    await user.click(screen.getByRole("button", { name: "Переименовать Кровля" }));
    await user.type(screen.getByLabelText("Новое название вида работ"), " новая");
    await user.click(screen.getByRole("button", { name: "Отмена" }));

    expect(screen.getByText("Кровля")).toBeInTheDocument();
    expect(screen.queryByLabelText("Новое название вида работ")).not.toBeInTheDocument();
    expect(patched).toBe(0);
  });

  it("удаление свободного вида — с подтверждением", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.click(screen.getByRole("button", { name: "Удалить вид работ Кровля" }));
    expect(await screen.findByText("Удалить вид работ «Кровля»?")).toBeInTheDocument();
    await waitForDialogFocus("alertdialog");
    await user.click(screen.getByRole("button", { name: "Удалить" }));

    await waitFor(() => expect(screen.queryByText("Кровля")).not.toBeInTheDocument());
  });

  it("используемый вид: «Удалить» недоступна, подсказка называет счётчики, диалог не открывается", async () => {
    const user = userEvent.setup();
    await renderTab();

    const button = screen.getByRole("button", { name: "Удалить вид работ Фасады" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription("используется: тендеров — 1, договоров — 1");

    await user.hover(button);
    await waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveTextContent(
        "используется: тендеров — 1, договоров — 1"
      )
    );

    await user.click(button);
    expect(screen.queryByText(/Удалить вид работ «/)).not.toBeInTheDocument();
  });

  it("у member кнопок записи нет", async () => {
    await renderTab({ initialUser: MEMBER });

    expect(screen.queryByLabelText("Название вида работ")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Добавить вид работ/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Переименовать/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Удалить вид работ/ })).not.toBeInTheDocument();
  });
});
