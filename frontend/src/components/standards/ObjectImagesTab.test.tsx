import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { ObjectImagesTab } from "./ObjectImagesTab";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";

const MEMBER = { id: 2, email: "member@example.com", role: "member" as const };
const USED = "Северный парк — вид с бульвара";
const FREE = "Башня на набережной — общий вид";

async function renderTab(options: Parameters<typeof renderWithProviders>[1] = {}) {
  const view = renderWithProviders(<ObjectImagesTab />, options);
  await screen.findByText(USED);
  return view;
}

function cardOf(title: string): HTMLElement {
  return screen.getByText(title).closest("article") as HTMLElement;
}

describe("Вкладка «Картинки объектов»", () => {
  it("карточка: размеры и вес, использование, кто и когда загрузил", async () => {
    await renderTab();

    const used = cardOf(USED);
    expect(within(used).getByText("1600 × 900 · 214 КБ")).toBeInTheDocument();
    expect(within(used).getByText("Используется: ЖК Северный")).toBeInTheDocument();
    expect(within(used).getByText("загрузил a.petrov@example.com, 01.12.2026")).toBeInTheDocument();

    const free = cardOf(FREE);
    expect(within(free).getByText("1200 × 800 · 140 КБ")).toBeInTheDocument();
    expect(within(free).getByText("Не используется")).toBeInTheDocument();
  });

  it("превью идёт мимо axios — адрес /object-images/{id}/preview", async () => {
    await renderTab();
    const img = cardOf(USED).querySelector("img");
    expect(img).toHaveAttribute("src", expect.stringContaining("/object-images/31/preview"));
  });

  it("загрузка через кнопку добавляет карточку", async () => {
    const user = userEvent.setup();
    await renderTab();

    expect(screen.getByRole("button", { name: "Загрузить картинку" })).toBeInTheDocument();
    await user.upload(
      screen.getByLabelText("Файл картинки"),
      new File(["x"], "Новый фасад.png", { type: "image/png" })
    );

    expect(await screen.findByText("Картинка")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("повтор: сказано, что такая картинка уже есть", async () => {
    server.use(
      http.post("/api/v1/object-images", () =>
        HttpResponse.json(
          {
            image: {
              id: 32,
              title: FREE,
              width: 1200,
              height: 800,
              cover_bytes: 143360,
              uploaded_by_email: "a.petrov@example.com",
              created_at: "2026-12-01T10:05:00Z",
              objects: [],
            },
            existing: true,
          },
          { status: 200 }
        )
      )
    );
    const user = userEvent.setup();
    await renderTab();

    await user.upload(
      screen.getByLabelText("Файл картинки"),
      new File(["x"], "копия.png", { type: "image/png" })
    );

    expect(await screen.findByText("Такая картинка уже есть в библиотеке")).toBeInTheDocument();
  });

  it("отказ сервера печатается над сеткой его текстом, в role=alert", async () => {
    server.use(
      http.post("/api/v1/object-images", () =>
        HttpResponse.json(
          { detail: { code: "image_too_small", message: "Картинка меньше 600 × 300 px." } },
          { status: 422 }
        )
      )
    );
    const user = userEvent.setup();
    await renderTab();

    await user.upload(
      screen.getByLabelText("Файл картинки"),
      new File(["x"], "мелкая.png", { type: "image/png" })
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("мелкая.png");
    expect(alert).toHaveTextContent("Картинка меньше 600 × 300 px.");
  });

  it("файл не того типа отбрасывается с отказом, а не молча", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { container } = await renderTab();

    const zone = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="file"]:not([aria-label])')
    )[0];
    await user.upload(zone, new File(["x"], "План БТИ.pdf", { type: "application/pdf" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("План БТИ.pdf");
    expect(alert).toHaveTextContent("Это не картинка JPG, PNG или WebP.");
  });

  it("переименование на месте", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.click(screen.getByRole("button", { name: `Переименовать картинку ${FREE}` }));
    const field = screen.getByLabelText("Новое название картинки");
    await user.clear(field);
    await user.type(field, "Башня — вид с воды");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Башня — вид с воды")).toBeInTheDocument();
    expect(screen.queryByLabelText("Новое название картинки")).not.toBeInTheDocument();
  });

  it("«Отмена» переименования оставляет название", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.click(screen.getByRole("button", { name: `Переименовать картинку ${FREE}` }));
    await user.type(screen.getByLabelText("Новое название картинки"), "x");
    await user.click(screen.getByRole("button", { name: "Отмена" }));

    expect(screen.getByText(FREE)).toBeInTheDocument();
  });

  it("свободную картинку удаляют с подтверждением", async () => {
    const user = userEvent.setup();
    await renderTab();

    await user.click(screen.getByRole("button", { name: `Удалить картинку ${FREE}` }));
    expect(await screen.findByText(`Удалить картинку «${FREE}»?`)).toBeInTheDocument();
    await waitForDialogFocus("alertdialog");
    await user.click(screen.getByRole("button", { name: "Удалить" }));

    await waitFor(() => expect(screen.queryByText(FREE)).not.toBeInTheDocument());
  });

  it("используемую удалить нельзя: кнопка недоступна, подсказка называет число объектов", async () => {
    const user = userEvent.setup();
    await renderTab();

    const button = screen.getByRole("button", { name: `Удалить картинку ${USED}` });
    expect(button).toHaveAttribute("aria-disabled", "true");

    await user.hover(button);
    await waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-content"]')).toHaveTextContent(
        "используется: объектов — 1"
      )
    );
    await user.click(button);
    expect(screen.queryByText(/Удалить картинку «/)).not.toBeInTheDocument();
  });

  it("у member кнопок записи нет", async () => {
    await renderTab({ initialUser: MEMBER });

    expect(screen.queryByRole("button", { name: "Загрузить картинку" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Переименовать/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Удалить картинку/ })).not.toBeInTheDocument();
  });
});
