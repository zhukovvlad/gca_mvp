import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { TenderFormDialog } from "./TenderFormDialog";
import { sampleObjects, sampleTenderCard } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";

/**
 * `TenderFormDialog` (спека §2.13, задача 12) — по образцу
 * `ContractFormDialog.test.tsx`: своя выделенная проверка формы, а не только
 * упоминание кнопки открытия со страницы (finding ревью задачи 12).
 *
 * Режим создания и режим правки — РАЗНЫЕ формы (объект/номер/класс
 * фиксируются снимком и в правке не редактируются вовсе — не задизейблены, а
 * отсутствуют), поэтому у каждого свой блок тестов.
 */
type User = ReturnType<typeof userEvent.setup>;

/** Вид работ выбирается из справочника (MSW: «Фасады» — id 5, «Кровля» — id 6). */
async function pickWorkType(user: User, name: RegExp = /Фасады/) {
  await user.click(screen.getByRole("combobox", { name: /Вид работ/ }));
  await user.click(await screen.findByRole("option", { name }));
}

describe("Форма тендера: создание", () => {
  it("создать тендер нельзя без объекта, вида работ и предмета", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TenderFormDialog open onOpenChange={() => {}} />);
    await waitForDialogFocus();

    const submit = await screen.findByRole("button", { name: "Создать тендер" });
    expect(submit).toBeDisabled();

    await user.click(screen.getByRole("combobox", { name: /Объект/ }));
    await user.click(await screen.findByText("ЖК Северный"));
    expect(submit).toBeDisabled();

    await user.type(screen.getByLabelText("Номер тендера"), "Т-2026-777");
    expect(submit).toBeDisabled();

    await user.type(screen.getByLabelText("Предмет тендера"), "Генподряд");
    // Объект, номер и предмет заполнены, вида работ нет — отправка всё ещё закрыта,
    // а условие названо у поля.
    expect(submit).toBeDisabled();
    expect(screen.getByText("Без вида работ тендер не создать")).toBeInTheDocument();

    await pickWorkType(user);
    await waitFor(() => expect(submit).toBeEnabled());
    expect(screen.queryByText("Без вида работ тендер не создать")).not.toBeInTheDocument();
  });

  it("отправляет ИМЕННО выбранные object_id и введённые номер/предмет — класса в запросе нет (у объекта он есть)", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post("/api/v1/tenders", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...sampleTenderCard, id: 777 }, { status: 201 });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(<TenderFormDialog open onOpenChange={() => {}} />);
    await waitForDialogFocus();

    await user.click(screen.getByRole("combobox", { name: /Объект/ }));
    await user.click(await screen.findByText("ЖК Северный")); // id 10
    expect(await screen.findByTestId("object-class-readonly")).toHaveTextContent(
      "Класс объекта: Жилые дома"
    );
    await user.type(screen.getByLabelText("Номер тендера"), "Т-2026-777");
    await pickWorkType(user, /Кровля/); // id 6
    await user.type(screen.getByLabelText("Предмет тендера"), "Генподряд на реконструкцию");

    await user.click(screen.getByRole("button", { name: "Создать тендер" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.object_id).toBe(10);
    expect(Object.keys(body!)).not.toContain("rate_class_id");
    expect(Object.keys(body!)).not.toContain("object_rate_class_id");
    expect(body!.work_type_id).toBe(6);
    expect(body!.tender_number).toBe("Т-2026-777");
    expect(body!.title).toBe("Генподряд на реконструкцию");
  });

  it("у объекта с классом — строка «Класс объекта: …», выбора класса и блокировки отправки нет", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TenderFormDialog open onOpenChange={() => {}} />);
    await waitForDialogFocus();

    expect(screen.queryByRole("combobox", { name: /Класс объект/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: /Объект/ }));
    await user.click(await screen.findByText("ЖК Северный"));
    await user.type(screen.getByLabelText("Номер тендера"), "Т-2026-778");
    await pickWorkType(user);
    await user.type(screen.getByLabelText("Предмет тендера"), "Генподряд");

    expect(screen.getByText("меняется в карточке объекта")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Создать тендер" })).toBeEnabled()
    );
  });

  describe("объект без класса", () => {
    const classless = {
      ...sampleObjects[1],
      id: 12,
      title: "МИРА",
      rate_class_id: null,
      rate_class_title: null,
    };

    function useClasslessObject() {
      server.use(
        http.get("/api/v1/objects", () =>
          HttpResponse.json({ items: [classless], total: 1, page: 1, page_size: 20 })
        ),
        http.get("/api/v1/objects/:id", () => HttpResponse.json(classless))
      );
    }

    async function fillRest(user: User) {
      await user.type(screen.getByLabelText("Номер тендера"), "Т-2026-790");
      await pickWorkType(user);
      await user.type(screen.getByLabelText("Предмет тендера"), "Кровельные работы");
    }

    it("пометка «сохранится у объекта», текст про тендер, «Создать тендер» закрыта до выбора класса", async () => {
      useClasslessObject();
      const user = userEvent.setup();
      renderWithProviders(<TenderFormDialog open onOpenChange={() => {}} />);
      await waitForDialogFocus();

      await user.click(await screen.findByRole("combobox", { name: /Объект/ }));
      await user.click(await screen.findByText("МИРА"));
      await fillRest(user);

      expect(await screen.findByText("сохранится у объекта")).toBeInTheDocument();
      expect(
        screen.getByText("У объекта класса нет. Выберите его, иначе тендер не создать")
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Создать тендер" })).toBeDisabled();
    });

    it("выбранный класс уходит object_rate_class_id своим id", async () => {
      useClasslessObject();
      let body: Record<string, unknown> | undefined;
      server.use(
        http.post("/api/v1/tenders", async ({ request }) => {
          body = (await request.json()) as Record<string, unknown>;
          return HttpResponse.json({ ...sampleTenderCard, id: 777 }, { status: 201 });
        })
      );
      const user = userEvent.setup();
      renderWithProviders(<TenderFormDialog open onOpenChange={() => {}} />);
      await waitForDialogFocus();

      await user.click(await screen.findByRole("combobox", { name: /Объект/ }));
      await user.click(await screen.findByText("МИРА"));
      await fillRest(user);
      await user.click(await screen.findByRole("combobox", { name: /Класс объекта/ }));
      await user.click(await screen.findByRole("option", { name: /Промышленные/ }));
      const submit = screen.getByRole("button", { name: "Создать тендер" });
      await waitFor(() => expect(submit).toBeEnabled());
      await user.click(submit);

      await waitFor(() => expect(body).toBeDefined());
      expect(body!.object_rate_class_id).toBe(2);
      expect(Object.keys(body!)).not.toContain("rate_class_id");
    });

    it("отказ object_class_conflict показан текстом сервера, объект перечитан", async () => {
      let objectReads = 0;
      server.use(
        http.get("/api/v1/objects/:id", () => {
          objectReads += 1;
          return HttpResponse.json(sampleObjects[0]);
        }),
        http.post("/api/v1/tenders", () =>
          HttpResponse.json(
            {
              detail: {
                code: "object_class_conflict",
                message: "Класс объекта уже задан другим пользователем.",
              },
            },
            { status: 409 }
          )
        )
      );
      const user = userEvent.setup();
      renderWithProviders(<TenderFormDialog open onOpenChange={() => {}} />);
      await waitForDialogFocus();

      await user.click(await screen.findByRole("combobox", { name: /Объект/ }));
      await user.click(await screen.findByText("ЖК Северный"));
      await fillRest(user);
      await waitFor(() => expect(objectReads).toBe(1));
      const submit = screen.getByRole("button", { name: "Создать тендер" });
      await waitFor(() => expect(submit).toBeEnabled());
      await user.click(submit);

      expect(
        await screen.findByText("Класс объекта уже задан другим пользователем.")
      ).toBeInTheDocument();
      await waitFor(() => expect(objectReads).toBe(2));
    });
  });
});

describe("Форма тендера: правка", () => {
  it("объект, номер и класс НЕ редактируются — полей нет вовсе, а не задизейблены", async () => {
    renderWithProviders(
      <TenderFormDialog open onOpenChange={() => {}} tender={sampleTenderCard} />
    );

    await screen.findByRole("heading", { name: "Правка тендера" });
    expect(screen.queryByRole("combobox", { name: /Объект/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Номер тендера")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /Класс объект/ })).not.toBeInTheDocument();
  });

  it("отправляет ТОЛЬКО предмет и примечания — ничего больше", async () => {
    let body: unknown;
    server.use(
      http.patch("/api/v1/tenders/:id", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...sampleTenderCard, ...(body as Record<string, unknown>) });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <TenderFormDialog open onOpenChange={() => {}} tender={sampleTenderCard} />
    );
    await waitForDialogFocus();

    const titleInput = await screen.findByLabelText("Предмет тендера");
    await user.clear(titleInput);
    await user.type(titleInput, "Новый предмет тендера");
    await user.type(screen.getByLabelText("Примечания"), "уточнение по итогам");

    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(body).toBeDefined());
    // Строгое равенство, а не «содержит поля»: если бы правка вдруг послала
    // ещё и object_id/tender_number/rate_class_id (например по недосмотру
    // после рефакторинга формы), это утверждение бы это поймало — «содержит»
    // пропустило бы лишние поля молча.
    expect(body).toEqual({ title: "Новый предмет тендера", notes: "уточнение по итогам" });
  });
});

describe("Форма тендера: запертый объект (спека «Объект первым» §4.4)", () => {
  const lockedObject = { id: 11, title: "ЖК Южный" };

  it("поле объекта — LockedField, выбора объекта нет", async () => {
    renderWithProviders(
      <TenderFormDialog open onOpenChange={() => {}} lockedObject={lockedObject} />
    );

    expect(await screen.findByTestId("locked-object")).toHaveTextContent("ЖК Южный");
    expect(screen.queryByRole("combobox", { name: /Объект/ })).not.toBeInTheDocument();
  });

  it("в запросе — id запертого объекта", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post("/api/v1/tenders", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...sampleTenderCard, id: 777 }, { status: 201 });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <TenderFormDialog open onOpenChange={() => {}} lockedObject={lockedObject} />
    );
    await waitForDialogFocus();

    await user.type(await screen.findByLabelText("Номер тендера"), "Т-2026-780");
    await pickWorkType(user);
    await user.type(screen.getByLabelText("Предмет тендера"), "Кровельные работы");
    await user.click(screen.getByRole("button", { name: "Создать тендер" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.object_id).toBe(11);
    expect(body!.work_type_id).toBe(5);
  });
});

describe("Форма тендера: вид работ в правке (спека «Объект первым» §4.4, Review Focus 1)", () => {
  it("у старого тендера без вида поле пустое, смена только предмета уходит без work_type_id", async () => {
    let body: unknown;
    server.use(
      http.patch("/api/v1/tenders/:id", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...sampleTenderCard, ...(body as Record<string, unknown>) });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <TenderFormDialog
        open
        onOpenChange={() => {}}
        tender={{ ...sampleTenderCard, work_type: null }}
      />
    );
    await waitForDialogFocus();

    expect(screen.getByRole("combobox", { name: /Вид работ/ })).toHaveTextContent(
      "Выберите вид работ"
    );
    const titleInput = await screen.findByLabelText("Предмет тендера");
    await user.clear(titleInput);
    await user.type(titleInput, "Новый предмет");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body).toEqual({ title: "Новый предмет", notes: null });
  });

  it("у старого тендера без вида выбранный вид уходит в запрос", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/tenders/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...sampleTenderCard, ...body });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <TenderFormDialog
        open
        onOpenChange={() => {}}
        tender={{ ...sampleTenderCard, work_type: null }}
      />
    );
    await waitForDialogFocus();

    await pickWorkType(user, /Кровля/);
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.work_type_id).toBe(6);
  });

  it("у тендера с видом он показан, смена уходит в запрос, снять вид нельзя", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/tenders/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...sampleTenderCard, ...body });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <TenderFormDialog open onOpenChange={() => {}} tender={sampleTenderCard} />
    );
    await waitForDialogFocus();

    const field = screen.getByRole("combobox", { name: /Вид работ/ });
    expect(field).toHaveTextContent("Фасады");
    // Снять нельзя: ни кнопки «Убрать», ни пункта «без вида» в списке.
    await user.click(field);
    await screen.findByRole("option", { name: /Кровля/ });
    expect(screen.queryByRole("button", { name: /убрать|снять/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /без вида|не указан/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("option", { name: /Кровля/ }));
    expect(screen.getByRole("combobox", { name: /Вид работ/ })).toHaveTextContent("Кровля");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.work_type_id).toBe(6);
  });
});
