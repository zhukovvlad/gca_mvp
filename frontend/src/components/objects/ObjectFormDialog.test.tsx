import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ObjectFormDialog } from "./ObjectFormDialog";
import { sampleObjects } from "@/test/fixtures";
import { server } from "@/test/server";
import { createTestQueryClient, renderWithProviders, waitForDialogFocus } from "@/test/utils";

/**
 * `sampleObjects[0]` (id={@link OBJECT_WITH_AREAS}) несёт заполненную пару
 * площадей — на ней стоят тесты живой суммы и правки. `sampleObjects[1]`
 * (id={@link OBJECT_WITHOUT_AREAS}) несёт законное `NULL`/`NULL` («ТЭП не
 * заведены») — на ней стоит тест пустого состояния (спека §2.3).
 */
const OBJECT_WITH_AREAS = sampleObjects[0].id;
const OBJECT_WITHOUT_AREAS = sampleObjects[1].id;

describe("Диалог правки объекта: площади и живая общая (спека §2.9, §2.10)", () => {
  it("показывает вычисленную общую площадь под полями", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/наземная/i));
    await userEvent.type(screen.getByLabelText(/наземная/i), "62399.70");
    await userEvent.clear(screen.getByLabelText(/подземная/i));
    await userEvent.type(screen.getByLabelText(/подземная/i), "13341.30");
    expect(await screen.findByText("75741")).toBeInTheDocument();
  });

  it("общая не появляется, пока заполнено только одно поле", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITHOUT_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.type(await screen.findByLabelText(/наземная/i), "100");
    expect(screen.queryByTestId("area-total-preview")).not.toBeInTheDocument();
  });

  it("отправляет площади строками, а не числами", async () => {
    let body: unknown;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/наземная/i));
    await userEvent.type(screen.getByLabelText(/наземная/i), "62399,70");
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    // Запятая приведена к точке, значение — строка: <input type="number"> отдал бы float.
    expect((body as Record<string, unknown>).area_aboveground_sp).toBe("62399.70");
  });

  it("правит одну площадь, не трогая вторую", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/подземная/i));
    await userEvent.type(screen.getByLabelText(/подземная/i), "500");
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.area_underground_sp).toBe("500");
  });

  it("сбрасывает обе площади, когда оба поля очищены", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/наземная/i));
    await userEvent.clear(screen.getByLabelText(/подземная/i));
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.area_aboveground_sp).toBeNull();
    expect(body!.area_underground_sp).toBeNull();
  });

  it("показывает отказ сервера человеку", async () => {
    server.use(
      http.patch("/api/v1/objects/:id", () =>
        HttpResponse.json({ detail: "Площади задаются парой" }, { status: 422 })
      )
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/подземная/i));
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    expect(await screen.findByText(/площади задаются парой/i)).toBeInTheDocument();
  });
});

// --- Полезная площадь: третье поле ввода (спека 2026-08-15 §2.7) ---

describe("Диалог правки объекта: полезная площадь (спека 2026-08-15 §2.7)", () => {
  it("подставляет существующее значение при открытии", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    expect(await screen.findByLabelText(/полезная/i)).toHaveValue(
      sampleObjects[0].area_useful_sp
    );
  });

  it("отправляет полезную площадь строкой", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/полезная/i));
    await userEvent.type(screen.getByLabelText(/полезная/i), "45000,25");
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    // Запятая приведена к точке, значение — строка: та же механика, что у пары.
    expect(body!.area_useful_sp).toBe("45000.25");
  });

  it("пустое поле уходит как null", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/полезная/i));
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.area_useful_sp).toBeNull();
  });

  it("в общую площадь не входит: живая сумма считается только по паре", async () => {
    /* Полезная — ЧАСТЬ общей, а не третье слагаемое (спека §2.2). Знаменатель
       ₽/м² не меняется, и предпросмотр обязан это показывать. */
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/полезная/i));
    await userEvent.type(screen.getByLabelText(/полезная/i), "1000");
    expect(await screen.findByTestId("area-total-preview")).toHaveTextContent("75741");
  });
});

// --- Остальные поля объекта: диалог правит объект целиком, а не только ТЭП ---

describe("Диалог правки объекта: остальные поля (спека §2.9)", () => {
  it("показывает название, адрес и класс объекта", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    expect(await screen.findByLabelText(/название/i)).toHaveValue(sampleObjects[0].title);
    expect(screen.getByLabelText(/адрес/i)).toHaveValue(sampleObjects[0].address);
    expect(screen.getByText(sampleObjects[0].rate_class_title!)).toBeInTheDocument();
  });

  it("правит название, не трогая площади", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/название/i));
    await userEvent.type(screen.getByLabelText(/название/i), "Новое имя");
    await userEvent.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.title).toBe("Новое имя");
  });

  it("пустое название не даёт сохранить", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await userEvent.clear(await screen.findByLabelText(/название/i));
    expect(screen.getByRole("button", { name: /сохранить/i })).toBeDisabled();
  });
});

// --- Асинхронная загрузка: тело формы не должно монтироваться до данных ---

describe("Диалог правки объекта: асинхронная загрузка", () => {
  it("показывает загрузку, пока объект не пришёл", async () => {
    server.use(
      http.get("/api/v1/objects/:id", async () => {
        await delay(50);
        return HttpResponse.json(sampleObjects[0]);
      })
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByLabelText(/название/i)).not.toBeInTheDocument();
    expect(await screen.findByLabelText(/название/i)).toBeInTheDocument();
  });

  it("поля заполнены значениями объекта сразу после загрузки", async () => {
    /* Регресс на инициализацию: тело, смонтированное ДО ответа, увидело бы
       undefined в useState и осталось бы пустым навсегда — эффекта, который
       дозаполнил бы поля, в этой конструкции нет. */
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    expect(await screen.findByLabelText(/наземная/i)).toHaveValue(
      sampleObjects[0].area_aboveground_sp
    );
  });

  it("показывает ошибку, если объект не загрузился", async () => {
    server.use(
      http.get("/api/v1/objects/:id", () => new HttpResponse(null, { status: 500 }))
    );
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    expect(await screen.findByText(/не удалось загрузить объект/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /сохранить/i })).not.toBeInTheDocument();
  });
});

// --- «Объект первым»: режим создания и поле «Картинка» (спека §4.4) ---

const IMAGE_31 = { id: 31, title: "Северный парк — вид с бульвара", width: 1600, height: 900 };

/** Объект 10 с картинкой — запись, какой её отдаёт сервер после выбора. */
function objectWithImage() {
  return { ...sampleObjects[0], image: IMAGE_31 };
}

async function pickImageInPicker(user: ReturnType<typeof userEvent.setup>, namePattern: RegExp) {
  const picker = await screen.findByRole("dialog", { name: "Картинка объекта" });
  // Фокус окна ждём до первого действия: Base UI переносит его не сразу.
  await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));
  await user.click(await within(picker).findByRole("button", { name: namePattern }));
  await user.click(within(picker).getByRole("button", { name: "Выбрать" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "Картинка объекта" })).not.toBeInTheDocument()
  );
}

describe("Диалог объекта: создание (спека «Объект первым» §4.4)", () => {
  it("без objectId — «Новый объект», кнопка «Создать», onCreated получает запись", async () => {
    const created: unknown[] = [];
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open onOpenChange={() => {}} onCreated={(o) => created.push(o)} />
    );
    await waitForDialogFocus();

    expect(await screen.findByRole("heading", { name: "Новый объект" })).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Создать" });
    expect(submit).toBeDisabled();

    await user.type(screen.getByLabelText(/название/i), "ЖК Западный");
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ id: 11, title: "ЖК Западный" });
  });

  it("выбранная картинка уходит в POST своим id", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.post("/api/v1/objects", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...sampleObjects[1], id: 12, title: "ЖК Западный" }, { status: 201 });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(<ObjectFormDialog open onOpenChange={() => {}} />);
    await waitForDialogFocus();

    await user.type(await screen.findByLabelText(/название/i), "ЖК Западный");
    await user.click(screen.getByRole("button", { name: "Выбрать или загрузить" }));
    await pickImageInPicker(user, /Башня на набережной/);
    await user.click(screen.getByRole("button", { name: "Создать" }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body!.image_id).toBe(32);
    expect(body!.title).toBe("ЖК Западный");
  });
});

describe("Диалог объекта: поле «Картинка» (спека «Объект первым» §4.4)", () => {
  it("у объекта без картинки — «Картинки нет» и «Выбрать или загрузить»", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITHOUT_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();

    expect(await screen.findByText("Картинка (необязательно)")).toBeInTheDocument();
    expect(screen.getByText("Картинки нет")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Выбрать или загрузить" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Убрать" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("object-image-preview")).not.toBeInTheDocument();
  });

  it("выбор в окне ставит превью по адресу preview и уходит в PATCH", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITHOUT_AREAS });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITHOUT_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();

    await user.click(await screen.findByRole("button", { name: "Выбрать или загрузить" }));
    await pickImageInPicker(user, /Башня на набережной/);

    const preview = await screen.findByTestId("object-image-preview");
    expect(preview).toHaveAttribute("src", "/api/v1/object-images/32/preview");
    expect(screen.getByText("Башня на набережной — общий вид")).toBeInTheDocument();
    expect(screen.getByText("1200 × 800")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Выбрать другую" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.image_id).toBe(32);
  });

  it("«Убрать» снимает картинку и шлёт image_id: null", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get("/api/v1/objects/:id", () => HttpResponse.json(objectWithImage())),
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();

    expect(await screen.findByTestId("object-image-preview")).toHaveAttribute(
      "src",
      "/api/v1/object-images/31/preview"
    );
    await user.click(screen.getByRole("button", { name: "Убрать" }));

    expect(screen.queryByTestId("object-image-preview")).not.toBeInTheDocument();
    expect(screen.getByText("Картинки нет")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.image_id).toBeNull();
  });

  it("правка без смены картинки сохраняет её же id", async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get("/api/v1/objects/:id", () => HttpResponse.json(objectWithImage())),
      http.patch("/api/v1/objects/:id", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: OBJECT_WITH_AREAS });
      })
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await screen.findByTestId("object-image-preview");

    await user.click(screen.getByRole("button", { name: /сохранить/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body!.image_id).toBe(31);
  });
});

// --- Класс объекта: смена и очистка (спека «Класс — свойство объекта» §4.3) ---

const WARNING =
  "Класс сменится у 1 тендера и 1 договора объекта — их сравнения пересчитаются по новому классу";
const NO_CLEAR =
  "Убрать класс нельзя: у объекта есть тендеры и договоры. Класс можно только сменить";

async function pickClass(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByRole("combobox", { name: /класс объекта/i }));
  await user.click(await screen.findByRole("option", { name }));
}

describe("Диалог правки объекта: смена класса (спека «Класс — свойство объекта» §4.3)", () => {
  it("у объекта с тендерами и договорами смена класса — предупреждение", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();

    await pickClass(user, /Промышленные/);
    expect(await screen.findByText(WARNING)).toBeInTheDocument();
  });

  it("смена и возврат прежнего класса — предупреждения нет", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);

    await pickClass(user, /Промышленные/);
    await screen.findByText(WARNING);
    await pickClass(user, /Жилые дома/);
    await waitFor(() => expect(screen.queryByText(WARNING)).not.toBeInTheDocument());
  });

  it("у объекта без тендеров и договоров смена класса — без предупреждения", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITHOUT_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);

    await pickClass(user, /Жилые дома/);
    expect(screen.queryByText(/Класс сменится/)).not.toBeInTheDocument();
    expect(screen.queryByText(NO_CLEAR)).not.toBeInTheDocument();
  });

  it("под полем у объекта с тендерами и договорами — «Убрать класс нельзя»", async () => {
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    expect(await screen.findByText(NO_CLEAR)).toBeInTheDocument();
  });

  it("предупреждение — тона warning", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);
    await pickClass(user, /Промышленные/);
    expect((await screen.findByText(WARNING)).closest("[data-slot='alert']")).toHaveClass(
      "text-warning-text"
    );
  });

  it("после правки со сменой класса сбрасывается весь кэш, без ключа", async () => {
    const queryClient = createTestQueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />,
      { queryClient }
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);
    await pickClass(user, /Промышленные/);
    await user.click(screen.getByRole("button", { name: /сохранить/i }));

    await waitFor(() =>
      expect(spy.mock.calls.some((call) => call[0]?.queryKey === undefined)).toBe(true)
    );
  });

  it("правка без смены класса — прежняя инвалидация, целиком кэш не сбрасывается", async () => {
    const queryClient = createTestQueryClient();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />,
      { queryClient }
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);
    await user.click(screen.getByRole("button", { name: /сохранить/i }));

    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls.every((call) => call[0]?.queryKey !== undefined)).toBe(true);
  });

  it("отказ object_class_in_use показан текстом сервера", async () => {
    server.use(
      http.patch("/api/v1/objects/:id", () =>
        HttpResponse.json(
          { detail: { code: "object_class_in_use", message: "Класс у объекта убрать нельзя." } },
          { status: 409 }
        )
      )
    );
    const user = userEvent.setup();
    renderWithProviders(
      <ObjectFormDialog open objectId={OBJECT_WITH_AREAS} onOpenChange={() => {}} />
    );
    await waitForDialogFocus();
    await screen.findByLabelText(/название/i);
    await user.click(screen.getByRole("button", { name: /сохранить/i }));
    expect(await screen.findByText("Класс у объекта убрать нельзя.")).toBeInTheDocument();
  });
});
