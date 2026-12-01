import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { WorkTypeCombobox } from "./WorkTypeCombobox";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";

/** Контролируемая обвязка: комбобокс не хранит значение сам, его держит форма. */
function Harness({ onChange }: { onChange?: (id: number | null) => void }) {
  const [value, setValue] = useState<number | null>(null);
  return (
    <WorkTypeCombobox
      id="work-type"
      value={value}
      onChange={(id) => {
        setValue(id);
        onChange?.(id);
      }}
    />
  );
}

describe("WorkTypeCombobox: выбор вида работ (спека «Объект первым» §4.4)", () => {
  it("ищет по подстроке без учёта регистра", async () => {
    const user = userEvent.setup();
    renderWithProviders(<Harness />);

    await user.click(screen.getByRole("combobox"));
    expect(await screen.findByRole("option", { name: /Фасады/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Кровля/ })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Название вида работ"), "РОВЛ");

    await waitFor(() => {
      expect(screen.queryByRole("option", { name: /Фасады/ })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("option", { name: /Кровля/ })).toBeInTheDocument();
  });

  it("admin создаёт вид из поиска, и новый вид выбран", async () => {
    const chosen: Array<number | null> = [];
    const user = userEvent.setup();
    renderWithProviders(<Harness onChange={(id) => chosen.push(id)} />);

    await user.click(screen.getByRole("combobox"));
    await user.type(await screen.findByPlaceholderText("Название вида работ"), "Земляные работы");
    await user.click(await screen.findByText(/Создать вид работ/));

    // Новая запись в MSW получает следующий за максимальным id (в фикстуре 5, 6, 7).
    await waitFor(() => expect(chosen).toEqual([8]));
    expect(screen.getByRole("combobox")).toHaveTextContent("Земляные работы");
  });

  it("дубль — тост с текстом сервера, вид не выбран", async () => {
    const chosen: Array<number | null> = [];
    const user = userEvent.setup();
    renderWithProviders(<Harness onChange={(id) => chosen.push(id)} />);

    await user.click(screen.getByRole("combobox"));
    await user.type(await screen.findByPlaceholderText("Название вида работ"), "фасады");
    await user.click(await screen.findByText(/Создать вид работ/));

    expect(await screen.findByText("Вид работ с таким названием уже есть.")).toBeInTheDocument();
    expect(chosen).toEqual([]);
  });

  it("у member пункта создания нет, а выбор работает", async () => {
    const chosen: Array<number | null> = [];
    const user = userEvent.setup();
    renderWithProviders(<Harness onChange={(id) => chosen.push(id)} />, {
      initialUser: { id: 2, email: "member@example.com", role: "member" },
    });

    await user.click(screen.getByRole("combobox"));
    await screen.findByRole("option", { name: /Кровля/ });
    expect(screen.queryByText(/Создать вид работ/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("option", { name: /Кровля/ }));
    expect(chosen).toEqual([6]);
  });

  it("создание при пустом поиске не уходит на сервер, а говорит об этом", async () => {
    let posts = 0;
    server.use(
      http.post("/api/v1/work-types", () => {
        posts += 1;
        return HttpResponse.json({ detail: "не должно уйти" }, { status: 409 });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(<Harness />);

    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByText("Создать вид работ"));

    expect(await screen.findByText(/Введите название вида работ/)).toBeInTheDocument();
    expect(posts).toBe(0);
  });
});
