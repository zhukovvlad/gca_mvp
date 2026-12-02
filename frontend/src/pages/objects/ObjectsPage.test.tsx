import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import ObjectsPage from "./ObjectsPage";
import { sampleObjects } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { User } from "@/types/auth";
import type { ObjectItem } from "@/types/domain";

const MEMBER: User = { id: 2, email: "reader@example.com", role: "member" };

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderList(options?: Parameters<typeof renderWithProviders>[1]) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/objects" element={<ObjectsPage />} />
        <Route path="/objects/:objectId" element={<div>Карточка объекта</div>} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: "/objects", ...options }
  );
}

function listOf(items: ObjectItem[], total = items.length) {
  return http.get("/api/v1/objects", () =>
    HttpResponse.json({ items, total, page: 1, page_size: 24 })
  );
}

/** Нормализация: пробелы тысяч в приложении — неразрывные. */
function plain(text: string | null) {
  return (text ?? "").replace(/\u00a0/g, " ");
}

describe("Список объектов: плитки (спека «Объект первым» §4.2)", () => {
  it("плитка — ссылка на карточку объекта, подзаголовок показывает общее число", async () => {
    renderList();

    const tile = await screen.findByTestId("object-tile-10");
    expect(within(tile).getByRole("link", { name: "ЖК Северный" })).toHaveAttribute(
      "href",
      "/objects/10"
    );
    expect(screen.getByTestId("object-tile-11")).toBeInTheDocument();
    expect(screen.getByText("Всего: 2")).toBeInTheDocument();
  });

  it("с картинкой — превью в <img>, без картинки — иконка без <img>", async () => {
    server.use(
      listOf([
        { ...sampleObjects[0], image: { id: 7, title: "Фасад", width: 1600, height: 900 } },
        sampleObjects[1],
      ])
    );
    renderList();

    const withImage = await screen.findByTestId("object-tile-10");
    const img = withImage.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", "/api/v1/object-images/7/preview");
    expect(img).toHaveAttribute("loading", "lazy");

    const without = screen.getByTestId("object-tile-11");
    expect(without.querySelector("img")).toBeNull();
    expect(within(without).getByTestId("tile-cover-placeholder")).toBeInTheDocument();
  });

  it("пробелы данных — «Адрес не указан», «Класс не указан», «Площадь не указана» без полоски", async () => {
    server.use(
      listOf([
        {
          ...sampleObjects[1],
          address: "",
          rate_class_id: null,
          rate_class_title: null,
        },
      ])
    );
    renderList();

    const tile = await screen.findByTestId("object-tile-11");
    expect(within(tile).getByText("Адрес не указан")).toBeInTheDocument();
    expect(within(tile).getByText("Класс не указан")).toBeInTheDocument();
    expect(within(tile).getByText("Площадь не указана")).toBeInTheDocument();
    expect(within(tile).queryByTestId("tile-area-bar")).not.toBeInTheDocument();
  });

  it("заполненные адрес и класс показаны, пробелов нет", async () => {
    renderList();

    const tile = await screen.findByTestId("object-tile-10");
    expect(within(tile).getByText("ул. Полярная, 1")).toBeInTheDocument();
    expect(within(tile).getByText("Жилые дома")).toBeInTheDocument();
    expect(within(tile).queryByText("Адрес не указан")).not.toBeInTheDocument();
    expect(within(tile).queryByText("Класс не указан")).not.toBeInTheDocument();
  });

  it("площади — подписи с пробелами тысяч, общая крупно, полоска есть", async () => {
    renderList();

    const tile = await screen.findByTestId("object-tile-10");
    expect(plain(within(tile).getByTestId("tile-area-total").textContent)).toBe("75 741 м²");
    expect(plain(within(tile).getByText(/^Надземная/).textContent)).toBe("Надземная 62 400 м²");
    expect(plain(within(tile).getByText(/^Подземная/).textContent)).toBe("Подземная 13 341 м²");
    expect(plain(within(tile).getByText(/^Полезная/).textContent)).toBe("Полезная 54 210 м²");
    expect(within(tile).getByTestId("tile-area-bar")).toBeInTheDocument();
  });

  it("полезной площади нет — подписи «Полезная» нет", async () => {
    server.use(listOf([{ ...sampleObjects[0], area_useful_sp: null }]));
    renderList();

    const tile = await screen.findByTestId("object-tile-10");
    expect(within(tile).queryByText(/^Полезная/)).not.toBeInTheDocument();
  });
});

describe("Список объектов: поиск, страницы, состояния", () => {
  it("запрос уходит с page_size = 24", async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/objects", ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json({ items: sampleObjects, total: 2, page: 1, page_size: 24 });
      })
    );
    renderList();

    await screen.findByTestId("object-tile-10");
    expect(seen[0].get("page_size")).toBe("24");
    expect(seen[0].get("page")).toBe("1");
  });

  it("новый поиск сбрасывает страницу на первую", async () => {
    const seen: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/objects", ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json({ items: sampleObjects, total: 60, page: 1, page_size: 24 });
      })
    );
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId("object-tile-10");

    await user.click(screen.getByLabelText("Следующая страница"));
    await waitFor(() => expect(seen.at(-1)?.get("page")).toBe("2"));

    await user.type(screen.getByLabelText("Поиск объектов"), "Север");
    await waitFor(() => expect(seen.at(-1)?.get("q")).toBe("Север"));
    expect(seen.at(-1)?.get("page")).toBe("1");
  });

  it("пустой список — «Объектов нет», у admin — подсказка про «Новый объект»", async () => {
    server.use(listOf([]));
    renderList();

    expect(await screen.findByText("Объектов нет")).toBeInTheDocument();
    expect(screen.getByText("Заведите первый объект кнопкой «Новый объект».")).toBeInTheDocument();
  });

  it("пустой список у member — без подсказки про кнопку", async () => {
    server.use(listOf([]));
    renderList({ initialUser: MEMBER });

    expect(await screen.findByText("Объектов нет")).toBeInTheDocument();
    expect(screen.queryByText(/Заведите первый объект/)).not.toBeInTheDocument();
  });

  it("поиск без результата — «Ничего не найдено»", async () => {
    server.use(
      http.get("/api/v1/objects", ({ request }) => {
        const q = new URL(request.url).searchParams.get("q");
        return HttpResponse.json({
          items: q ? [] : sampleObjects,
          total: q ? 0 : 2,
          page: 1,
          page_size: 24,
        });
      })
    );
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId("object-tile-10");

    await user.type(screen.getByLabelText("Поиск объектов"), "нет такого");

    expect(await screen.findByText("Ничего не найдено")).toBeInTheDocument();
    expect(screen.queryByText("Объектов нет")).not.toBeInTheDocument();
  });

  it("ошибка загрузки — текст §5", async () => {
    server.use(http.get("/api/v1/objects", () => new HttpResponse(null, { status: 500 })));
    renderList();

    expect(await screen.findByText("Ошибка загрузки")).toBeInTheDocument();
    expect(screen.getByText("Не удалось получить список объектов.")).toBeInTheDocument();
  });

  it("при смене страницы прежние плитки остаются видны под серым слоем", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/objects", async () => {
        calls += 1;
        if (calls > 1) await new Promise((resolve) => setTimeout(resolve, 150));
        return HttpResponse.json({ items: sampleObjects, total: 60, page: 1, page_size: 24 });
      })
    );
    const user = userEvent.setup();
    renderList();
    await screen.findByTestId("object-tile-10");

    await user.click(screen.getByLabelText("Следующая страница"));

    expect(await screen.findByTestId("recalc-overlay")).toBeInTheDocument();
    expect(screen.getByTestId("object-tile-10")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("recalc-overlay")).not.toBeInTheDocument());
  });
});

describe("Список объектов: права и меню «⋮»", () => {
  it("member не видит ни «Новый объект», ни «⋮»", async () => {
    renderList({ initialUser: MEMBER });

    await screen.findByTestId("object-tile-10");
    expect(screen.queryByRole("button", { name: "Новый объект" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Действия с объектом/ })).not.toBeInTheDocument();
  });

  it("admin видит «⋮» с названием объекта в подписи", async () => {
    renderList();

    expect(
      await screen.findByRole("button", { name: "Действия с объектом «ЖК Северный»" })
    ).toBeInTheDocument();
  });

  it("Review Focus 4: «⋮» открывает меню и не уводит в карточку", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("button", { name: "Действия с объектом «ЖК Северный»" }));

    expect(await screen.findByRole("menuitem", { name: "Изменить" })).toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent("/objects");
    expect(screen.getByTestId("location").textContent).toBe("/objects");
  });

  it("у объекта с тендерами и договорами «Удалить» недоступно, причина названа", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("button", { name: "Действия с объектом «ЖК Северный»" }));

    const item = await screen.findByRole("menuitem", { name: /Удалить/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText("Удалить нельзя: у объекта есть тендеры или договоры")
    ).toBeInTheDocument();
  });

  it("у пустого объекта «Удалить» — подтверждение, затем DELETE", async () => {
    let deleted: string | undefined;
    server.use(
      http.delete("/api/v1/objects/:id", ({ params }) => {
        deleted = String(params.id);
        return new HttpResponse(null, { status: 204 });
      })
    );
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("button", { name: "Действия с объектом «ЖК Южный»" }));
    await user.click(await screen.findByRole("menuitem", { name: /Удалить/ }));
    await waitForDialogFocus("alertdialog");

    expect(screen.getByRole("alertdialog")).toHaveTextContent("Удалить объект «ЖК Южный»?");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Действие необратимо. Картинка останется в библиотеке."
    );
    expect(deleted).toBeUndefined();

    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Удалить" }));

    await waitFor(() => expect(deleted).toBe("11"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("«Изменить» открывает форму объекта", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("button", { name: "Действия с объектом «ЖК Северный»" }));
    await user.click(await screen.findByRole("menuitem", { name: "Изменить" }));

    expect(await screen.findByRole("heading", { name: "Правка объекта" })).toBeInTheDocument();
  });

  it("«Новый объект»: после создания — переход в карточку созданного", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("button", { name: "Новый объект" }));
    await waitForDialogFocus();
    await user.type(screen.getByLabelText(/название/i), "ЖК Западный");
    await user.click(screen.getByRole("button", { name: "Создать" }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/objects/11"));
  });
});
