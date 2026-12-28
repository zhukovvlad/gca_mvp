import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { handlerState, jobPayload } from "@/test/handlers";
import { sampleTenderAward, sampleTenderCard } from "@/test/fixtures";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import { cardUnit } from "@/lib/moneyUnit";
import type { RoundImportJob, TenderCard, TenderRoundRow } from "@/types/domain";

import { plain } from "./cardTestData";
import { RoundFile } from "./RoundFile";

const MEMBER = { id: 2, email: "member@example.com", role: "member" } as const;

const loadedRound: TenderRoundRow = sampleTenderCard.rounds[0];
/** Первый этап без файла и без смет. */
const emptyRound: TenderRoundRow = sampleTenderCard.rounds[1];

const job = (extra: Partial<RoundImportJob> = {}): RoundImportJob => ({
  ...(jobPayload("done") as unknown as RoundImportJob),
  id: 9101,
  owner_type: "round",
  filename: "r1.xlsx",
  is_current: true,
  created_at: "2026-06-02T09:00:00Z",
  finished_at: "2026-06-02T10:00:00Z",
  warnings: [],
  warning_groups: [],
  counters: {
    positions_total: 1830,
    matched_cache: 400,
    matched_exact: 330,
    matched_nonposition: 100,
    to_review: 1000,
  },
  ...extra,
});

function serveHistory(jobs: RoundImportJob[]) {
  server.use(http.get("/api/v1/tenders/:id/rounds/:rid/import-jobs", () => HttpResponse.json(jobs)));
}

function Harness({ card, round }: { card: TenderCard; round: TenderRoundRow }) {
  const [open, setOpen] = useState(false);
  return (
    <RoundFile card={card} round={round} view="gross" unit={cardUnit(["1150.00"])} open={open} onOpenChange={setOpen} />
  );
}

function show(
  round: TenderRoundRow,
  { card = sampleTenderCard, ...options }: { card?: TenderCard } & Parameters<typeof renderWithProviders>[1] = {},
) {
  return renderWithProviders(<Harness card={card} round={round} />, options);
}

const region = () => screen.getByRole("region", { name: /Файл этапа/ });
const fileInput = () => document.querySelector('input[type="file"]');
const xlsx = () =>
  new File(["PKfake"], "сводная.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

describe("RoundFile: расчётная стоимость", () => {
  it("загружена: сумма в единице карточки, точная — по фокусу; файл, дата и строки названы", async () => {
    serveHistory([job()]);
    const user = userEvent.setup();
    show({ ...loadedRound, baseline_total: { net: "958.33", shown: "1150.00" } });

    await waitFor(() => expect(plain(region())).toContain("1 830 строк"));
    expect(plain(region())).toContain("r1.xlsx");
    expect(plain(region())).toMatch(/загружен 02\.06\.2026 \d\d:00/);
    expect(plain(region())).toContain("расчётная стоимость 0,00 млн ₽");
    const sum = within(region()).getByText(/0,00/, { selector: "[tabindex]" });
    await user.hover(sum);
    expect(await screen.findByText(/^1\s150,00\s₽ с НДС$/)).toBeInTheDocument();
  });

  it("в файле расчётной стоимости нет", async () => {
    serveHistory([job()]);
    show({ ...loadedRound, baseline_estimate_id: null, baseline_total_including_vat: null });
    await waitFor(() => expect(region()).toHaveTextContent("расчётной стоимости в файле нет"));
  });

  it("файл не загружен: только зона загрузки, о расчётной стоимости ничего", async () => {
    serveHistory([]);
    show(emptyRound);
    expect(await screen.findByRole("button", { name: "Загрузить файл этапа 2" })).toHaveTextContent(
      "Перетащите сводную таблицу этапа 2 или нажмите для выбора",
    );
    expect(region()).not.toHaveTextContent(/расчётн/i);
    expect(screen.queryByRole("button", { name: /Замечания|история/i })).toBeNull();
  });

  it("состав этапа изменён: предупреждение и замена только у администратора", async () => {
    serveHistory([job({ is_current: false })]);
    const partial = { ...loadedRound, current_job_id: null };
    const { unmount } = show(partial);
    expect(await screen.findByText("Состав этапа изменён после загрузки")).toBeInTheDocument();
    expect(region()).not.toHaveTextContent(/Заменить файл может администратор|расчётн/i);
    expect(screen.getByRole("button", { name: "Заменить файл" })).toBeInTheDocument();
    unmount();

    show(partial, { initialUser: MEMBER });
    await waitFor(() => expect(region()).toHaveTextContent("Заменить файл может администратор."));
    expect(screen.queryByRole("button", { name: "Заменить файл" })).toBeNull();
    expect(fileInput()).toBeNull();
  });
});

describe("RoundFile: замечания, распознавание и история", () => {
  const groups: RoundImportJob["warning_groups"] = [
    {
      group: "money",
      items: [
        { text: "Раздел без статьи: «Прочее».", count: 1 },
        { text: "Строка без ссылки на раздел.", count: 3 },
      ],
    },
    { group: "vat", items: [{ text: "Нет строки «Итого с НДС».", count: 1 }] },
    { group: "file", items: [{ text: "Единица не найдена.", count: 1 }] },
  ];

  it("группы в порядке ответа; деньги и НДС раскрыты, «повторяется N раз» — только при повторе", async () => {
    serveHistory([job({ warning_groups: groups })]);
    const user = userEvent.setup();
    show(loadedRound);

    const toggle = await screen.findByRole("button", { name: "Замечания о деньгах и НДС: 3, прочих 1" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("warning-group")).toBeNull();
    await user.click(toggle);

    const shown = screen.getAllByTestId("warning-group");
    expect(shown.map((g) => within(g).getAllByRole("button")[0].textContent)).toEqual([
      "Деньги без статьи: 2суммы не потеряны, но в статьи не попали",
      "НДС: 1ставку или сумму налога не удалось проверить",
      "Устройство файла: 1разобран по фактическим подписям",
    ]);
    expect(plain(shown[0])).toContain("Строка без ссылки на раздел. повторяется 3 раза");
    expect(plain(shown[0]).match(/повторяется/g)).toHaveLength(1);
    expect(shown[2]).not.toHaveTextContent("Единица не найдена.");
    await user.click(within(shown[2]).getByRole("button"));
    expect(shown[2]).toHaveTextContent("Единица не найдена.");
  });

  it("без денежных замечаний кнопка называет все замечания, без замечаний — только строки и историю", async () => {
    serveHistory([job({ warning_groups: [groups[2]] })]);
    const { unmount } = show(loadedRound);
    expect(await screen.findByRole("button", { name: "Замечания к файлу: 1" })).toBeInTheDocument();
    unmount();

    serveHistory([job()]);
    show(loadedRound);
    expect(await screen.findByRole("button", { name: "Строки и история загрузок" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Замечания/ })).toBeNull();
  });

  it("в раскрытии — счётчики распознавания и история загрузок с действующей", async () => {
    serveHistory([job(), job({ id: 9001, filename: "старый.xlsx", is_current: false, status: "error" })]);
    const user = userEvent.setup();
    show(loadedRound);
    await user.click(await screen.findByRole("button", { name: "Строки и история загрузок" }));

    expect(screen.getAllByRole("term").map((n) => n.textContent)).toEqual([
      "Всего строк",
      "Узнаны по прошлым сметам",
      "Совпали точно",
      "Не работы",
      "Ушли в разбор каталога",
    ]);
    expect(screen.getAllByRole("definition").map((n) => plain(n))).toEqual(["1 830", "400", "330", "100", "1 000"]);
    const history = within(screen.getByRole("list", { name: "История загрузок" })).getAllByRole("listitem");
    expect(history[0]).toHaveTextContent(/№ 9101 · r1\.xlsx · 02\.06\.2026 \d\d:00 · готово, действует/);
    expect(history[1]).toHaveTextContent(/старый\.xlsx .* ошибка$/);
  });
});

describe("RoundFile: кто загружает и заменяет", () => {
  it("первый файл загружает сотрудник", async () => {
    serveHistory([]);
    let uploaded = 0;
    server.use(
      http.post("/api/v1/tenders/:id/rounds/:rid/upload", () => {
        uploaded += 1;
        return HttpResponse.json(job(), { status: 200 });
      }),
    );
    const user = userEvent.setup();
    show(emptyRound, { initialUser: MEMBER });
    await screen.findByRole("button", { name: "Загрузить файл этапа 2" });
    await user.upload(fileInput() as HTMLInputElement, xlsx());
    expect(await screen.findByText(/уже был загружен/)).toBeInTheDocument();
    expect(uploaded).toBe(1);
  });

  it("загруженный файл сотрудник не заменяет: ни кнопки, ни перетаскивания", async () => {
    serveHistory([job()]);
    show(loadedRound, { initialUser: MEMBER });
    await screen.findByRole("button", { name: "Строки и история загрузок" });
    expect(screen.queryByRole("button", { name: "Заменить файл" })).toBeNull();
    expect(fileInput()).toBeNull();
  });

  it("при отмеченном победителе замена закрыта: причина читается с клавиатуры, файл не принимается", async () => {
    serveHistory([job()]);
    handlerState.lastRoundUploadReplace = false;
    let uploaded = 0;
    server.use(
      http.post("/api/v1/tenders/:id/rounds/:rid/upload", () => {
        uploaded += 1;
        return HttpResponse.json(job(), { status: 200 });
      }),
    );
    show(loadedRound, {
      card: { ...sampleTenderCard, award: { ...sampleTenderAward, round_id: loadedRound.id } },
    });

    const button = await screen.findByRole("button", { name: "Заменить файл" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription("По этому файлу выбран победитель: заменить файл нельзя.");
    button.focus();
    expect(button).toHaveFocus();
    expect(fileInput()).toBeNull();
    fireEvent.drop(region(), { dataTransfer: { files: [xlsx()], types: ["Files"] } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(uploaded).toBe(0);
  });

  it("администратор заменяет и перетаскиванием на карточку файла", async () => {
    serveHistory([job()]);
    let uploaded = 0;
    server.use(
      http.post("/api/v1/tenders/:id/rounds/:rid/upload", () => {
        uploaded += 1;
        return HttpResponse.json(job(), { status: 200 });
      }),
    );
    show(loadedRound);
    await screen.findByRole("button", { name: "Заменить файл" });
    fireEvent.drop(region(), { dataTransfer: { files: [xlsx()], types: ["Files"] } });
    await waitFor(() => expect(uploaded).toBe(1));
  });

  it("идущий разбор: ход вместо строки файла, прежние суммы названы", async () => {
    serveHistory([job()]);
    server.use(
      http.get("/api/v1/import-jobs/:id", () =>
        HttpResponse.json({ ...jobPayload("parsing"), id: 9101, owner_type: "round", filename: "новый.xlsx" }),
      ),
    );
    show({ ...loadedRound, latest_job: { ...loadedRound.latest_job!, status: "parsing" } });
    expect(await screen.findByRole("progressbar", { name: "Разбор файла" })).toBeInTheDocument();
    await waitFor(() => expect(region()).toHaveTextContent("Пока в таблице прежние суммы."));
    expect(region()).toHaveTextContent("новый.xlsx");
    expect(screen.queryByRole("button", { name: "Заменить файл" })).toBeNull();
  });
});
