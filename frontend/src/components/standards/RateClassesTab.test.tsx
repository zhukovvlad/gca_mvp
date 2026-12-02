import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { RateClassesTab } from "./RateClassesTab";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";

describe("Вкладка «Классы объектов» (спека «Класс — свойство объекта» §4.4)", () => {
  it("пустой справочник: подсказка «Класс задаётся объекту»", async () => {
    server.use(http.get("/api/v1/rate-classes", () => HttpResponse.json([])));
    renderWithProviders(<RateClassesTab />);

    expect(await screen.findByText("Классов нет")).toBeInTheDocument();
    expect(
      screen.getByText("Класс задаётся объекту: по нему сравниваются нормативы.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Класс нужен договору/)).not.toBeInTheDocument();
  });

  it("подтверждение удаления не говорит про значение по умолчанию и снимок договора", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RateClassesTab />);

    await user.click(await screen.findByRole("button", { name: "Удалить класс Промышленные" }));
    await waitForDialogFocus("alertdialog");
    expect(screen.queryByText(/по умолчанию/)).not.toBeInTheDocument();
    expect(screen.queryByText(/снимок/)).not.toBeInTheDocument();
  });

  it("отказ rate_class_in_use показан текстом сервера", async () => {
    const message = "Класс задан у объектов (1) и нормативов (1) — удалить нельзя.";
    server.use(
      http.delete("/api/v1/rate-classes/:id", () =>
        HttpResponse.json({ detail: { code: "rate_class_in_use", message } }, { status: 409 })
      )
    );
    const user = userEvent.setup();
    renderWithProviders(<RateClassesTab />);

    await user.click(await screen.findByRole("button", { name: "Удалить класс Жилые дома" }));
    await waitForDialogFocus("alertdialog");
    await user.click(screen.getByRole("button", { name: "Удалить" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });
});
