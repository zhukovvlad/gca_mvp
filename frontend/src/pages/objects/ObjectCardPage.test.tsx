import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import ObjectCardPage from "./ObjectCardPage";
import { sampleObjectCard, sampleObjects, sampleTenderAward, sampleTenderCard } from "@/test/fixtures";
import { jobPayload } from "@/test/handlers";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { User } from "@/types/auth";
import type { ObjectCard, ObjectCardContract } from "@/types/domain";

const MEMBER: User = { id: 2, email: "reader@example.com", role: "member" };

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderCard(
  objectId = 10,
  options?: Parameters<typeof renderWithProviders>[1]
) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/objects" element={<div>Список объектов</div>} />
        <Route path="/objects/:objectId" element={<ObjectCardPage />} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: `/objects/${objectId}`, ...options }
  );
}

function cardHandler(build: () => ObjectCard) {
  return http.get("/api/v1/objects/:id/card", () => HttpResponse.json(build()));
}

/** Карточка 10, где у договора 101 заменены поля — для сценариев «взять КП». */
function withContract101(patch: Partial<ObjectCardContract>) {
  return () => {
    const card = sampleObjectCard();
    card.contracts = card.contracts.map((c) => (c.id === 101 ? { ...c, ...patch } : c));
    return card;
  };
}

function plain(text: string | null) {
  return (text ?? "").replace(/\u00a0/g, " ");
}

const TAKE_KP = "Взять смету из КП победителя";
const IMPORTING = "Смета импортируется…";

describe("Карточка объекта: шапка и данные (спека «Объект первым» §4.3)", () => {
  it("404 — «Объект не найден» со ссылкой к списку", async () => {
    renderCard(999);

    expect(await screen.findByText("Объект не найден")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "К списку объектов" })).toHaveAttribute(
      "href",
      "/objects"
    );
  });

  it("ошибка сервера — «Ошибка загрузки» и текст §5", async () => {
    server.use(http.get("/api/v1/objects/:id/card", () => new HttpResponse(null, { status: 500 })));
    renderCard();

    expect(await screen.findByText("Ошибка загрузки")).toBeInTheDocument();
    expect(screen.getByText("Не удалось получить объект.")).toBeInTheDocument();
  });

  it("подписи «Договор хранит класс на момент своего создания» нет, класс показан", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    expect(await screen.findByText("Жилые дома")).toBeInTheDocument();
    expect(screen.queryByText(/Договор хранит класс/)).not.toBeInTheDocument();
  });

  it("название, адрес и хлебные крошки", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    expect(await screen.findByRole("heading", { name: "ЖК Северный" })).toBeInTheDocument();
    expect(screen.getByText("ул. Полярная, 1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Объекты" })).toHaveAttribute("href", "/objects");
  });

  it("адреса нет — «Адрес не указан»", async () => {
    server.use(
      cardHandler(() => ({
        ...sampleObjectCard(),
        object: { ...sampleObjects[0], address: "" },
      }))
    );
    renderCard();

    expect(await screen.findByText("Адрес не указан")).toBeInTheDocument();
  });

  it("с картинкой — обложка <img …/cover>, без картинки — обложки нет", async () => {
    server.use(
      cardHandler(() => ({
        ...sampleObjectCard(),
        object: {
          ...sampleObjects[0],
          image: { id: 7, title: "Фасад", width: 1600, height: 900 },
        },
      }))
    );
    const { unmount } = renderCard();

    const cover = await screen.findByTestId("object-cover");
    expect(cover).toHaveAttribute("src", "/api/v1/object-images/7/cover");
    unmount();

    server.use(cardHandler(sampleObjectCard));
    renderCard();
    await screen.findByRole("heading", { name: "ЖК Северный" });
    expect(screen.queryByTestId("object-cover")).not.toBeInTheDocument();
  });

  it("«Данные объекта» — класс и четыре площади", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    const block = await screen.findByTestId("object-data");
    expect(within(block).getByText("Данные объекта")).toBeInTheDocument();
    expect(within(block).getByText("Жилые дома")).toBeInTheDocument();
    const text = plain(block.textContent);
    expect(text).toMatch(/Надземная площадь, м²\s*62 399,70/);
    expect(text).toMatch(/Подземная площадь, м²\s*13 341,30/);
    expect(text).toMatch(/Общая площадь, м²\s*75 741,00/);
    expect(text).toMatch(/Полезная площадь, м²\s*54 210,00/);
  });
});

describe("Карточка объекта: работы по видам", () => {
  it("группы: по названию вида, «Вид работ не указан» последней, счётчики", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    const groups = await screen.findAllByTestId(/^work-group-/);
    expect(groups.map((g) => g.getAttribute("data-testid"))).toEqual([
      "work-group-1",
      "work-group-5",
      "work-group-none",
    ]);
    expect(within(groups[0]).getByRole("heading", { name: "Генеральный подряд" })).toBeInTheDocument();
    expect(within(groups[1]).getByRole("heading", { name: "Фасады" })).toBeInTheDocument();
    expect(within(groups[2]).getByRole("heading", { name: "Вид работ не указан" })).toBeInTheDocument();
    expect(within(groups[0]).getByText("1 тендер · 1 договор")).toBeInTheDocument();
    expect(within(groups[1]).getByText("1 тендер · 1 договор")).toBeInTheDocument();
    expect(within(groups[2]).getByText("1 тендер · 0 договоров")).toBeInTheDocument();
  });

  it("строка тендера: номер-ссылка, предмет, этапы, состояние, победитель, история", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    const row = await screen.findByTestId("tender-row-300");
    expect(within(row).getByRole("link", { name: "Т-2026-001" })).toHaveAttribute(
      "href",
      "/tenders/300"
    );
    expect(within(row).getByText("Генподряд на строительство")).toBeInTheDocument();
    expect(within(row).getByText("этапов 2")).toBeInTheDocument();
    expect(within(row).getByText("победитель выбран")).toBeInTheDocument();
    expect(within(row).getByText("ООО СтройПодряд")).toBeInTheDocument();
    expect(
      within(row).getByText("Этап 1: победитель ОСНОВА, договор не заключён 12.11.2026")
    ).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Открыть тендер" })).toHaveAttribute(
      "href",
      "/tenders/300"
    );
  });

  it("тендер без этапов — «идёт», с этапом — «идёт, этап N»", async () => {
    server.use(
      cardHandler(() => {
        const card = sampleObjectCard();
        card.tenders = card.tenders.map((t) =>
          t.id === 301 ? { ...t, state: "running", last_stage_no: 3, award: null } : t
        );
        return card;
      })
    );
    renderCard();

    const none = await screen.findByTestId("tender-row-302");
    expect(within(none).getByText("идёт")).toBeInTheDocument();
    expect(within(screen.getByTestId("tender-row-301")).getByText("идёт, этап 3")).toBeInTheDocument();
  });

  it("договор лежит под своим тендером, даже если вид у него другой", async () => {
    server.use(
      cardHandler(() => {
        const card = sampleObjectCard();
        card.contracts = card.contracts.map((c) =>
          c.id === 100 ? { ...c, work_type: { id: 5, title: "Фасады" } } : c
        );
        return card;
      })
    );
    renderCard();

    const tenderGroup = await screen.findByTestId("tender-group-300");
    expect(within(tenderGroup).getByTestId("contract-row-100")).toBeInTheDocument();
    const facades = screen.getByTestId("work-group-5");
    expect(within(facades).queryByTestId("contract-row-100")).not.toBeInTheDocument();
  });

  it("строка договора: номер, подрядчик, сумма, дата, ссылки, без класса; «сметы нет» только без смет", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    const row = await screen.findByTestId("contract-row-100");
    expect(within(row).getByRole("link", { name: "ГП-2026-001" })).toHaveAttribute(
      "href",
      "/contracts/100"
    );
    expect(within(row).getByText("ООО СтройПодряд")).toBeInTheDocument();
    // Класс — свойство объекта: в строке договора его нет (спека 2026-12-02 §4.4).
    expect(within(row).queryByText("Жилые дома")).not.toBeInTheDocument();
    expect(within(row).getByText("01.03.2026")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "Карточка договора" })).toHaveAttribute(
      "href",
      "/contracts/100"
    );
    expect(within(row).getByRole("link", { name: "Паспорт" })).toHaveAttribute(
      "href",
      "/contracts/100/passport"
    );
    expect(within(row).queryByText("сметы нет")).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("contract-row-101")).getByText("сметы нет")
    ).toBeInTheDocument();
  });

  it("пустой объект — «Работ на объекте пока нет» и обе кнопки создания (admin)", async () => {
    renderCard(11);

    expect(await screen.findByText("Работ на объекте пока нет")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Новый тендер" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("button", { name: "Новый договор" }).length).toBeGreaterThanOrEqual(1);
  });
});

describe("Карточка объекта: права (критерий 13)", () => {
  it("member видит карточку без единой кнопки записи", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard(10, { initialUser: MEMBER });

    await screen.findByTestId("tender-row-300");
    for (const name of [
      "Изменить объект",
      "Новый тендер",
      "Новый договор",
      "Удалить",
      "Завести договор",
      TAKE_KP,
    ]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.getAllByRole("link", { name: "Открыть тендер" })).toHaveLength(3);
  });

  it("member на пустом объекте — без кнопок создания", async () => {
    renderCard(11, { initialUser: MEMBER });

    expect(await screen.findByText("Работ на объекте пока нет")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Новый тендер" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Новый договор" })).not.toBeInTheDocument();
  });

  it("admin: «Завести договор» только у тендера с победителем без договора", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    await screen.findByTestId("tender-row-300");
    expect(within(screen.getByTestId("tender-row-301")).getByRole("button", { name: "Завести договор" })).toBeInTheDocument();
    expect(within(screen.getByTestId("tender-row-300")).queryByRole("button", { name: "Завести договор" })).not.toBeInTheDocument();
    expect(within(screen.getByTestId("tender-row-302")).queryByRole("button", { name: "Завести договор" })).not.toBeInTheDocument();
  });

  it("«Завести договор» открывает форму из отметки победителя", async () => {
    server.use(
      cardHandler(sampleObjectCard),
      http.get("/api/v1/tenders/301", () =>
        HttpResponse.json({ ...sampleTenderCard, id: 301, tender_number: "Т-2026-002", award: sampleTenderAward })
      )
    );
    const user = userEvent.setup();
    renderCard();

    await user.click(
      within(await screen.findByTestId("tender-row-301")).getByRole("button", { name: "Завести договор" })
    );

    expect(await screen.findByRole("heading", { name: "Новый договор по тендеру" })).toBeInTheDocument();
  });
});

describe("Карточка объекта: «Взять смету из КП победителя» (§3.5, Review Focus 5)", () => {
  it("кнопка есть только при can_take_award_kp", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    await screen.findByTestId("contract-row-100");
    expect(within(screen.getByTestId("contract-row-101")).getByRole("button", { name: TAKE_KP })).toBeInTheDocument();
    expect(within(screen.getByTestId("contract-row-100")).queryByRole("button", { name: TAKE_KP })).not.toBeInTheDocument();
  });

  it("после 202 — «Смета импортируется…», по завершении без ручного обновления плашки «сметы нет» нет", async () => {
    let phase: "idle" | "pending" | "done" = "idle";
    let polls = 0;
    server.use(
      http.get("/api/v1/objects/:id/card", () => {
        const card = sampleObjectCard();
        card.contracts = card.contracts.map((c) => {
          if (c.id !== 101) return c;
          if (phase === "pending")
            return { ...c, can_take_award_kp: false, import_job: { id: 513, status: "pending", error_text: null } };
          if (phase === "done")
            return { ...c, can_take_award_kp: false, estimates_count: 1, import_job: null };
          return c;
        });
        return HttpResponse.json(card);
      }),
      http.post("/api/v1/contracts/:id/estimate-from-award", async () => {
        phase = "pending";
        return HttpResponse.json(
          { job: { ...jobPayload("pending"), id: 513, contract_id: 101 } },
          { status: 202 }
        );
      }),
      http.get("/api/v1/import-jobs/513", () => {
        polls += 1;
        if (polls >= 2) {
          phase = "done";
          return HttpResponse.json({ ...jobPayload("done"), id: 513 });
        }
        return HttpResponse.json({ ...jobPayload("pending"), id: 513 });
      })
    );
    const user = userEvent.setup();
    renderCard();

    const row = await screen.findByTestId("contract-row-101");
    expect(within(row).getByText("сметы нет")).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: TAKE_KP }));

    expect(await within(row).findByText(IMPORTING)).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: TAKE_KP })).not.toBeInTheDocument();

    await waitFor(
      () => expect(within(screen.getByTestId("contract-row-101")).queryByText(IMPORTING)).not.toBeInTheDocument(),
      { timeout: 8000 }
    );
    const done = screen.getByTestId("contract-row-101");
    expect(within(done).queryByText("сметы нет")).not.toBeInTheDocument();
    expect(within(done).queryByRole("button", { name: TAKE_KP })).not.toBeInTheDocument();
  });

  it("карточка смонтирована с import_job = pending — сразу «Смета импортируется…», кнопки нет", async () => {
    server.use(
      cardHandler(
        withContract101({
          can_take_award_kp: false,
          import_job: { id: 520, status: "pending", error_text: null },
        })
      ),
      http.get("/api/v1/import-jobs/520", () =>
        HttpResponse.json({ ...jobPayload("pending"), id: 520 })
      )
    );
    renderCard();

    const row = await screen.findByTestId("contract-row-101");
    expect(within(row).getByText(IMPORTING)).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: TAKE_KP })).not.toBeInTheDocument();
  });

  it("import_job = error — «Импорт сметы не удался: …» и кнопка снова доступна", async () => {
    server.use(
      cardHandler(
        withContract101({
          can_take_award_kp: true,
          import_job: { id: 521, status: "error", error_text: "Файл этапа не разобран." },
        })
      )
    );
    renderCard();

    const row = await screen.findByTestId("contract-row-101");
    expect(within(row).getByText("Импорт сметы не удался: Файл этапа не разобран.")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: TAKE_KP })).toBeEnabled();
    expect(within(row).queryByText(IMPORTING)).not.toBeInTheDocument();
  });

  it("двойное нажатие даёт один запрос, пока команда в полёте", async () => {
    let posts = 0;
    server.use(
      cardHandler(sampleObjectCard),
      http.post("/api/v1/contracts/:id/estimate-from-award", async () => {
        posts += 1;
        await delay(300);
        return HttpResponse.json(
          { job: { ...jobPayload("pending"), id: 513, contract_id: 101 } },
          { status: 202 }
        );
      }),
      http.get("/api/v1/import-jobs/513", () =>
        HttpResponse.json({ ...jobPayload("pending"), id: 513 })
      )
    );
    const user = userEvent.setup();
    renderCard();

    const button = within(await screen.findByTestId("contract-row-101")).getByRole("button", { name: TAKE_KP });
    await user.dblClick(button);
    await waitFor(() => expect(posts).toBe(1));
    // Пока команда в полёте, кнопки в строке нет — вместо неё «Смета импортируется…».
    expect(
      within(screen.getByTestId("contract-row-101")).queryByRole("button", { name: TAKE_KP })
    ).not.toBeInTheDocument();
    await user.click(button);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(posts).toBe(1);
  });
});

describe("Карточка объекта: формы и удаление", () => {
  it("«Новый тендер»: форма с запертым объектом, после создания пользователь остаётся на карточке", async () => {
    let cardReads = 0;
    server.use(
      http.get("/api/v1/objects/:id/card", () => {
        cardReads += 1;
        return HttpResponse.json(sampleObjectCard());
      })
    );
    const user = userEvent.setup();
    renderCard();

    await user.click(await screen.findByRole("button", { name: "Новый тендер" }));
    await waitForDialogFocus();
    expect(await screen.findByTestId("locked-object")).toHaveTextContent("ЖК Северный");

    const readsBefore = cardReads;
    await user.type(await screen.findByLabelText("Номер тендера"), "Т-2026-900");
    await user.click(screen.getByRole("combobox", { name: /Вид работ/ }));
    await user.click(await screen.findByRole("option", { name: /Фасады/ }));
    await user.type(screen.getByLabelText("Предмет тендера"), "Кровельные работы");
    await user.click(screen.getByRole("button", { name: "Создать тендер" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("location")).toHaveTextContent("/objects/10");
    await waitFor(() => expect(cardReads).toBeGreaterThan(readsBefore));
  });

  it("«Новый договор»: форма с запертым объектом", async () => {
    server.use(cardHandler(sampleObjectCard));
    const user = userEvent.setup();
    renderCard();

    await user.click(await screen.findByRole("button", { name: "Новый договор" }));

    expect(await screen.findByTestId("locked-object")).toHaveTextContent("ЖК Северный");
    expect(screen.getByTestId("location")).toHaveTextContent("/objects/10");
  });

  it("«Изменить объект» открывает форму правки", async () => {
    server.use(cardHandler(sampleObjectCard));
    const user = userEvent.setup();
    renderCard();

    await user.click(await screen.findByRole("button", { name: "Изменить объект" }));

    expect(await screen.findByRole("heading", { name: "Правка объекта" })).toBeInTheDocument();
  });

  it("у объекта с тендерами и договорами кнопки «Удалить» нет", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    await screen.findByTestId("tender-row-300");
    expect(screen.queryByRole("button", { name: "Удалить" })).not.toBeInTheDocument();
  });

  it("удаление пустого объекта — подтверждение и переход в список", async () => {
    let deleted: string | undefined;
    server.use(
      http.delete("/api/v1/objects/:id", ({ params }) => {
        deleted = String(params.id);
        return new HttpResponse(null, { status: 204 });
      })
    );
    const user = userEvent.setup();
    renderCard(11);

    await user.click(await screen.findByRole("button", { name: "Удалить" }));
    await waitForDialogFocus("alertdialog");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Удалить объект «ЖК Южный»?");
    expect(deleted).toBeUndefined();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Удалить" }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(/^\/objects$/));
    expect(deleted).toBe("11");
  });
});

describe("Карточка объекта: ведомости до рассылки", () => {
  it("блок стоит между данными объекта и работами, прежние части на месте", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard();

    const block = await screen.findByRole("heading", { name: "Ведомости до рассылки" });
    const data = screen.getByTestId("object-data");
    const works = screen.getByRole("heading", { name: "Работы на объекте" });
    expect(data.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(works) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: /Изменить объект/ })).toBeInTheDocument();
  });

  it("member тоже видит блок и может загрузить", async () => {
    server.use(cardHandler(sampleObjectCard));
    renderCard(10, { initialUser: MEMBER });

    expect(await screen.findByRole("button", { name: "Проверить ведомость" })).toBeInTheDocument();
  });
});
