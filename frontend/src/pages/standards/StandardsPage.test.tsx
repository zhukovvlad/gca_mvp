import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import StandardsPage from "./StandardsPage";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";

describe("Экран «Нормативы» (§7.3)", () => {
  it("показывает ставки строками и различает открытый период", async () => {
    renderWithProviders(<StandardsPage />);

    expect(await screen.findByText("Кладка кирпичная")).toBeInTheDocument();
    // 1000.33 — точная ставка; форматирование не округляет.
    expect(screen.getByText(/1\s000,33/)).toBeInTheDocument();
    expect(screen.getByText("открыт")).toBeInTheDocument();
  });

  it("фильтр «действующие сегодня» отсекает закрытый период", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await screen.findByText("Стяжка цементная");

    // Именно checkbox: Label с тем же текстом тоже находится по имени.
    await user.click(screen.getByRole("checkbox", { name: "Только действующие сегодня" }));

    // У «Стяжки» период закрыт 2025-01-01, а сегодня — позже: она уходит.
    await waitFor(() => {
      expect(screen.queryByText("Стяжка цементная")).not.toBeInTheDocument();
    });
    expect(await screen.findByText("Кладка кирпичная")).toBeInTheDocument();
  });

  it("переутверждение предлагается только для открытого периода", async () => {
    renderWithProviders(<StandardsPage />);
    await screen.findByText("Кладка кирпичная");

    const open = screen.getByText("Кладка кирпичная").closest("tr") as HTMLElement;
    const closed = screen.getByText("Стяжка цементная").closest("tr") as HTMLElement;

    expect(within(open).getByRole("button", { name: /Переутвердить/ })).toBeInTheDocument();
    // Закрытый переутверждать нечего — сервер на это отвечает 422, и кнопки нет.
    expect(within(closed).queryByRole("button", { name: /Переутвердить/ })).toBeNull();
  });
});

describe("Экран «Справочники» (спека «Объект первым» §4.6)", () => {
  it("заголовок и подзаголовок — тексты спеки", async () => {
    renderWithProviders(<StandardsPage />);

    expect(screen.getByRole("heading", { name: "Справочники" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Нормативы расценок, классы объектов, виды работ, картинки объектов и индексы инфляции"
      )
    ).toBeInTheDocument();
  });

  it("вкладки идут в порядке спеки", async () => {
    renderWithProviders(<StandardsPage />);

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Нормативы",
      "Классы объектов",
      "Виды работ",
      "Картинки объектов",
      "Индексы инфляции",
    ]);
  });

  it.each([
    ["?tab=inflation", "Индексы инфляции"],
    ["?tab=нет-такой", "Нормативы"],
  ])("ссылка %s открывает вкладку «%s»", (search, name) => {
    renderWithProviders(<StandardsPage />, { initialRoute: `/standards${search}` });
    expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
  });

  it("«Новый норматив» есть только во вкладке «Нормативы»", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);

    expect(screen.getByRole("button", { name: /Новый норматив/ })).toBeInTheDocument();
    for (const name of ["Классы объектов", "Виды работ", "Картинки объектов", "Индексы инфляции"]) {
      await user.click(screen.getByRole("tab", { name }));
      expect(screen.queryByRole("button", { name: /Новый норматив/ })).not.toBeInTheDocument();
    }
  });

  it("вкладки «Виды работ» и «Картинки объектов» показывают свои справочники", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);

    await user.click(screen.getByRole("tab", { name: "Виды работ" }));
    expect(await screen.findByText("Фасады")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Картинки объектов" }));
    expect(await screen.findByText("Северный парк — вид с бульвара")).toBeInTheDocument();
  });
});

describe("Диалог переутверждения (§4)", () => {
  async function openReapprove(user: ReturnType<typeof userEvent.setup>) {
    renderWithProviders(<StandardsPage />);
    await screen.findByText("Кладка кирпичная");
    const row = screen.getByText("Кладка кирпичная").closest("tr") as HTMLElement;
    await user.click(within(row).getByRole("button", { name: /Переутвердить/ }));
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();
    return dialog;
  }

  it("объясняет, что история не переписывается", async () => {
    const user = userEvent.setup();
    await openReapprove(user);

    expect(
      screen.getByText(/отклонения\s+смет до этой даты не изменятся/)
    ).toBeInTheDocument();
  });

  it("предзаполняет ставку как «прежняя × индекс» точно, без float", async () => {
    const user = userEvent.setup();
    await openReapprove(user);

    await user.type(screen.getByLabelText("Индекс инфляции"), "1.075");

    // 1000.33 × 1.075 = 1075.35475 — ровно, без хвоста двоичной дроби.
    expect(screen.getByLabelText("Новая ставка")).toHaveValue("1075.35475");
  });

  it("правка ставки вручную отменяет предзаполнение", async () => {
    const user = userEvent.setup();
    await openReapprove(user);

    await user.type(screen.getByLabelText("Новая ставка"), "1200");
    await user.type(screen.getByLabelText("Индекс инфляции"), "1.5");

    // Перетереть введённое значило бы отменить решение человека.
    expect(screen.getByLabelText("Новая ставка")).toHaveValue("1200");
  });

  it("переутверждает и сообщает, каким числом закрыт прежний период", async () => {
    const user = userEvent.setup();
    await openReapprove(user);

    await user.type(screen.getByLabelText("Действует с"), "2026-01-01");
    await user.type(screen.getByLabelText("Индекс инфляции"), "1.075");
    await user.click(screen.getByRole("button", { name: "Переутвердить" }));

    expect(
      await screen.findByText(/прежний период закрыт 2026-01-01/)
    ).toBeInTheDocument();
  });

  it("без ставки и без индекса переутвердить нельзя", async () => {
    const user = userEvent.setup();
    await openReapprove(user);

    await user.type(screen.getByLabelText("Действует с"), "2026-01-01");
    expect(screen.getByRole("button", { name: "Переутвердить" })).toBeDisabled();
  });
});

describe("Вкладка «Классы объектов» (решение §6.1)", () => {
  it("показывает классы со счётчиками использования", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(screen.getByRole("tab", { name: "Классы объектов" }));

    expect(await screen.findByText("Жилые дома")).toBeInTheDocument();
    const row = screen.getByText("Жилые дома").closest("tr") as HTMLElement;
    expect(within(row).getByText("2")).toBeInTheDocument(); // договоров
  });

  it("создаёт класс", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(screen.getByRole("tab", { name: "Классы объектов" }));

    await user.type(
      await screen.findByLabelText("Название класса (обязательно)"),
      "Социальные объекты"
    );
    await user.click(screen.getByRole("button", { name: /Добавить класс/ }));

    expect(await screen.findByText("Класс объектов создан")).toBeInTheDocument();
  });

  it("дубликат названия объясняется человеку, а не молчит", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(screen.getByRole("tab", { name: "Классы объектов" }));

    await user.type(await screen.findByLabelText("Название класса (обязательно)"), "Жилые дома");
    await user.click(screen.getByRole("button", { name: /Добавить класс/ }));

    expect(
      await screen.findByText("Класс объектов с таким названием уже есть.")
    ).toBeInTheDocument();
  });

  /**
   * Кнопка «Добавить класс» гасится условием `!title.trim()`, и до этой правки
   * условие не было названо нигде — ни подписью, ни сообщением. Пользователь
   * прочитал форму как сломанную (спека §1.1: технической поломки нет, поле
   * принимает ввод, кнопка переключается).
   *
   * Объяснение висит на ПОЛЕ, а не на кнопке: нативный `disabled` убирает кнопку
   * из tab-порядка, и её `aria-describedby` клавиатурный пользователь не получил
   * бы вовсе. Механизм — тот же, что у `passport-top-n` в `SettingsPage`.
   */
  it("обязательность названия названа у поля, а не только гашением кнопки", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(screen.getByRole("tab", { name: "Классы объектов" }));

    const field = await screen.findByLabelText("Название класса (обязательно)");
    expect(field).toBeRequired();

    // Утверждение о СВЯЗИ, а не о наличии атрибута: подпись, на которую никто не
    // ссылается, условия не называет.
    const hintId = field.getAttribute("aria-describedby");
    expect(hintId).toBeTruthy();
    expect(document.getElementById(hintId as string)).toHaveTextContent(
      "Например: Жилые дома. Без названия класс не добавить"
    );
  });

  it("пустое поле названия выглядит пустым: placeholder нет, пример живёт в подписи", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(screen.getByRole("tab", { name: "Классы объектов" }));

    const field = await screen.findByLabelText("Название класса (обязательно)");
    expect(field).toHaveValue("");
    // `placeholder="Жилые дома"` читался как уже введённое значение.
    expect(field).not.toHaveAttribute("placeholder");
    expect(
      screen.getByText("Например: Жилые дома. Без названия класс не добавить")
    ).toBeInTheDocument();
  });

  it("удаление занятого класса предупреждает, чем он занят", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(screen.getByRole("tab", { name: "Классы объектов" }));
    await screen.findByText("Жилые дома");

    await user.click(screen.getByRole("button", { name: "Удалить класс Жилые дома" }));

    // Класс — свойство объекта (спека 2026-12-02 §4.4): занятость — объекты и нормативы.
    expect(
      await screen.findByText(/Класс задан у объектов \(1\) и нормативов \(1\) — сервер откажет/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/снимок/)).not.toBeInTheDocument();
  });
});

describe("Найдено собственным ревью: подтверждение и текст отказа", () => {
  it("удаление норматива спрашивает подтверждение и объясняет последствие", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await screen.findByText("Кладка кирпичная");

    await user.click(
      screen.getByRole("button", { name: "Удалить норматив Кладка кирпичная" })
    );

    // Один клик по корзине не должен уничтожать утверждённую ставку.
    expect(await screen.findByText("Удалить норматив?")).toBeInTheDocument();
    expect(screen.getByText(/«нет норматива» и «ноль процентов» это разные вещи/))
      .toBeInTheDocument();
    expect(screen.getByText(/нужно переутверждение, а не удаление/)).toBeInTheDocument();
  });

  it("отмена подтверждения оставляет норматив на месте", async () => {
    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await screen.findByText("Кладка кирпичная");

    await user.click(
      screen.getByRole("button", { name: "Удалить норматив Кладка кирпичная" })
    );
    await user.click(await screen.findByRole("button", { name: "Отмена" }));

    await waitFor(() => {
      expect(screen.queryByText("Удалить норматив?")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Кладка кирпичная")).toBeInTheDocument();
    expect(screen.queryByText("Норматив удалён")).not.toBeInTheDocument();
  });

  it("сообщение валидации Pydantic доходит до человека, а не «status code 422»", async () => {
    server.use(
      http.post("/api/v1/rate-standards", () =>
        HttpResponse.json(
          {
            detail: [
              {
                type: "value_error",
                loc: ["body", "standard_unit_rate"],
                msg: "Value error, Передавайте значение строкой, а не числом с плавающей точкой.",
              },
            ],
          },
          { status: 422 }
        )
      )
    );

    const user = userEvent.setup();
    renderWithProviders(<StandardsPage />);
    await user.click(await screen.findByRole("button", { name: /Новый норматив/ }));

    // Всё внутри диалога: «Класс объектов» есть и в фильтре списка за ним.
    const dialog = await screen.findByRole("dialog");
    await waitForDialogFocus();
    await user.type(within(dialog).getByLabelText("Работа из каталога"), "Кладка");
    await user.click(await within(dialog).findByText("Кладка кирпичная"));
    await user.click(within(dialog).getByLabelText("Класс объектов"));
    await user.click(await screen.findByRole("option", { name: "Жилые дома" }));
    await user.type(within(dialog).getByLabelText("Ставка за единицу"), "100");
    await user.type(within(dialog).getByLabelText("Действует с"), "2027-01-01");
    await user.click(within(dialog).getByRole("button", { name: "Создать норматив" }));

    expect(
      await screen.findByText(
        "Передавайте значение строкой, а не числом с плавающей точкой."
      )
    ).toBeInTheDocument();
  });
});
