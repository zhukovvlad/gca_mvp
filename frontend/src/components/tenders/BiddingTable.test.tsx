import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";

import { cardUnit } from "@/lib/moneyUnit";
import { sampleAwardHistoryWithNotConcluded, sampleTenderAward, sampleTenderOurClass } from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { renderWithProviders } from "@/test/utils";
import type { TenderCard } from "@/types/domain";

import { BiddingTable, type BiddingTableProps } from "./BiddingTable";
import { NBSP, plain, richCard } from "./cardTestData";
import { LOCK } from "./tenderCopy";

const MEMBER = { id: 2, email: "member@example.com", role: "member" } as const;
const UNIT = cardUnit(["21330000000.00"]);

function renderTable(props: Partial<BiddingTableProps> = {}, options: Parameters<typeof renderWithProviders>[1] = {}) {
  const all: BiddingTableProps = {
    card: richCard(),
    view: "gross",
    onViewChange: vi.fn(),
    unit: UNIT,
    our: { reason: "no_area", contracts: 0, area: null, rounds: [], cells: [] },
    ourFailed: false,
    onRetryOur: vi.fn(),
    selectedRoundId: 3002,
    onSelectRound: vi.fn(),
    onOpenFile: vi.fn(),
    onOpenUnallocated: vi.fn(),
    selectedOfferIds: new Set<number>(),
    onToggleOffer: vi.fn(),
    onSelectParticipant: vi.fn(),
    onClearSelection: vi.fn(),
    ...props,
  };
  return { ...renderWithProviders(<BiddingTable {...all} />, options), props: all };
}

const rowOf = (name: string) => screen.getByText(name, { selector: "button, b" }).closest("tr") as HTMLElement;
/** Столбцы строки участника: участник, этап 1, этап 2, к самой низкой, за торг, действия. */
const cellsOf = (name: string) => within(rowOf(name)).getAllByRole("cell");
const amountLink = (name: string, stage: number) =>
  within(rowOf(name)).getByRole("link", { name: new RegExp(`этап ${stage}:`) });

async function menu(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name }));
  await screen.findAllByRole("menuitem");
  return user;
}

const item = (name: string) => screen.getByRole("menuitem", { name });

/** Карточка с действующей отметкой на «Бету» этапа 2. */
function awarded(withContract: boolean): TenderCard {
  return {
    ...richCard(),
    award: {
      ...sampleTenderAward,
      package_id: 502,
      round_id: 3002,
      contract: withContract ? { id: 100, contract_number: "1", signed_date: "2026-06-26" } : null,
    },
    award_history: [{ ...sampleAwardHistoryWithNotConcluded[2], package_id: 502, round_id: 3002 }],
  };
}

/** Альфа отмечена на этапе 2, затем «договор не заключён». */
function closed(): TenderCard {
  return {
    ...richCard(),
    award_history: sampleAwardHistoryWithNotConcluded.slice(0, 2).map((e) => ({ ...e, package_id: 501, round_id: 3002 })),
  };
}

describe("Таблица торга: порядок строк и подписи мест", () => {
  it("сначала по месту, затем с неизвестной ставкой, затем без КП на этапе", () => {
    renderTable();
    const rows = screen.getAllByRole("row").slice(1).map(plain);
    const at = (text: string) => rows.findIndex((row) => row.includes(text));
    expect(at("ООО Бета")).toBeLessThan(at("ООО Эпсилон"));
    expect(at("ООО Эпсилон")).toBeLessThan(at("ООО Альфа"));
    expect(at("ООО Альфа")).toBeLessThan(at("Место по цене не определить: ставка НДС неизвестна"));
    expect(at("Место по цене не определить: ставка НДС неизвестна")).toBeLessThan(at("ООО Гамма"));
    expect(at("ООО Гамма")).toBeLessThan(at("Нет КП на этапе 2"));
    expect(at("Нет КП на этапе 2")).toBeLessThan(at("ООО Дельта"));
    expect(screen.queryAllByTestId("our-row")).toHaveLength(0);
  });

  it("первая — «самая низкая», равная ей — словами, а не нулевой разницей", () => {
    renderTable();
    expect(cellsOf("ООО Бета")[3]).toHaveTextContent("самая низкая");
    expect(plain(cellsOf("ООО Эпсилон")[3])).toBe("та же цена");
    expect(plain(cellsOf("ООО Альфа")[3])).toContain("+5,0 %");
    expect(plain(cellsOf("ООО Альфа")[3])).toContain("+1,02 млрд ₽");
  });

  it("равенство без НДС при разных суммах с НДС названо «та же цена без НДС»", () => {
    const card = richCard();
    card.participants[4].final = { rank: 1, to_lowest: { pct: "0.0", amount: { net: "0.00", shown: null } } };
    renderTable({ card });
    expect(plain(cellsOf("ООО Эпсилон")[3])).toBe("та же цена без НДС");
  });

  it("у строк без КП на этапе и без ставки столбец разницы пуст", () => {
    renderTable();
    expect(cellsOf("ООО Гамма")[3]).toBeEmptyDOMElement();
    expect(cellsOf("ООО Дельта")[3]).toBeEmptyDOMElement();
  });
});

describe("Таблица торга: суммы и изменения", () => {
  it("единица у каждой суммы, точная — в доступном имени и подсказке на фокусе", async () => {
    const user = userEvent.setup();
    renderTable();
    const link = amountLink("ООО Альфа", 2);
    expect(plain(link)).toBe("20,64");
    expect(plain(link.parentElement as Element)).toBe("20,64 млрд ₽");
    expect(link).toHaveAttribute("aria-label", `ООО Альфа, этап 2: 20,64${NBSP}млрд${NBSP}₽, открыть разбор КП`);
    expect(link).toHaveAttribute("href", "/tenders/300/rounds/3002/our-price/offers/7011");

    link.focus();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    await user.tab();
    expect(link).toHaveFocus();
    await waitFor(() =>
      expect(plain(document.querySelector('[data-slot="tooltip-content"]') as Element)).toContain("20 640 000 000")
    );
  });

  it("разница своей единицей: миллионы у суммы в миллиардах", () => {
    renderTable();
    expect(plain(cellsOf("ООО Альфа")[2])).toContain("−3,2 %");
    expect(plain(cellsOf("ООО Альфа")[4])).toContain("−690 млн ₽");
  });

  it("удорожание — красным, удешевление — бирюзовым, 0,0 % — без знака и цвета", () => {
    const card = richCard();
    card.cells[1] = { ...card.cells[1], change: null };
    card.cells[6] = { ...card.cells[6], change: { from_round_id: 3001, pct: "15.4", amount: { net: "1.00", shown: "1.00" } } };
    renderTable({ card });
    expect(within(cellsOf("ООО Бета")[2]).getByText("+15,4 %")).toHaveClass("text-delta-up");
    // Разрыв с самой низкой — не изменение цены: знак есть, цвета нет.
    expect(within(cellsOf("ООО Альфа")[3]).getByText("+5,0 %").className).not.toMatch(/text-delta/);
    expect(within(cellsOf("ООО Альфа")[4]).getByText("−3,2 %")).toHaveClass("text-delta-down");
    const zero = within(cellsOf("ООО Бета")[4]).getByText("0,0 %");
    expect(zero.className).not.toMatch(/text-delta/);
  });

  it("без положительной базы — рубли, а в «С НДС» при разных ставках «—» с причиной", () => {
    const card = richCard();
    card.participants[0].bargain = {
      from_round_id: 3001,
      to_round_id: 3002,
      pct: null,
      amount: { net: "-575000000.00", shown: null },
      reason: null,
    };
    const { unmount } = renderTable({ card });
    expect(plain(cellsOf("ООО Альфа")[4])).toContain("—");
    expect(cellsOf("ООО Альфа")[4]).toHaveTextContent("а ставки НДС у этих КП разные");
    unmount();

    renderTable({ card, view: "net" });
    expect(plain(cellsOf("ООО Альфа")[4])).toContain("−575 млн ₽");
    expect(cellsOf("ООО Альфа")[4]).toHaveTextContent("Процент не считается");
  });

  it("одно КП — словами; нет базы НДС — пометка, «нет сметы» и «не участвовал»", () => {
    const card = richCard();
    card.cells[8] = { ...card.cells[8], offer_id: 7014, estimate_id: null };
    renderTable({ card, view: "net" });
    expect(cellsOf("ООО Эпсилон")[4]).toHaveTextContent("одно КП");
    expect(cellsOf("ООО Гамма")[2]).toHaveTextContent("нет базы НДС");
    expect(cellsOf("ООО Дельта")[2]).toHaveTextContent("нет сметы");
    expect(cellsOf("ООО Эпсилон")[1]).toHaveTextContent("—Не участвовал в этапе");
    for (const blank of [cellsOf("ООО Дельта")[2], cellsOf("ООО Эпсилон")[1]]) {
      expect(within(blank).queryByRole("link")).toBeNull();
      expect(within(blank).queryByRole("checkbox")).toBeNull();
    }
  });

  it.each([
    ["admin", undefined],
    ["member", MEMBER],
  ])("%s: у каждой ячейки с КП — ссылка на разбор своего предложения, у каждой строки — меню", (_, initialUser) => {
    renderTable({}, initialUser ? { initialUser } : {});
    expect(amountLink("ООО Альфа", 1)).toHaveAttribute("href", "/tenders/300/rounds/3001/our-price/offers/7001");
    expect(amountLink("ООО Альфа", 2)).toHaveAttribute("href", "/tenders/300/rounds/3002/our-price/offers/7011");
    expect(screen.getAllByRole("button", { name: /^Действия: / })).toHaveLength(5);
  });

  it("у member и при действующей отметке пункт разбора — та же ссылка", async () => {
    renderTable({ card: awarded(false) }, { initialUser: MEMBER });
    await menu("Действия: ООО Бета");
    expect(item("Разбор КП этапа 2 против нашей цены")).toHaveAttribute(
      "href",
      "/tenders/300/rounds/3002/our-price/offers/7012"
    );
  });

  it("расхождение статей с итогом файла подписано суммой файла", () => {
    const card = richCard();
    card.cells[5] = {
      ...card.cells[5],
      total_including_vat: "20700000000.00",
      file_check: { state: "diverged", delta: "60000000.00", reason: null },
    };
    renderTable({ card });
    expect(plain(cellsOf("ООО Альфа")[2])).toContain("в файле 20,70 млрд ₽ с НДС");
  });

  it("сноска о разных ставках называет обе и ставки этапа — под этапом", () => {
    const card = richCard();
    card.cells[0] = { ...card.cells[0], vat_rate: "22" };
    renderTable({ card });
    expect(screen.getByText(/Ставки НДС у КП разные: 20 и 22 %\./)).toBeInTheDocument();
  });

  it("строка нашего договора и расчётной стоимости; без площади — только причина под таблицей", () => {
    const card = richCard();
    card.rounds[0].baseline_total = { net: "16000000000.00", shown: "19200000000.00" };
    card.rounds[0].baseline_total_including_vat = "19200000000.00";
    const first = renderTable({ card, our: { ...sampleTenderOurClass, cells: [{ offer_id: 7011, pct: "11.1" }] } });
    expect(screen.getByTestId("our-row")).toHaveTextContent("Наш договор класса");
    expect(plain(screen.getByTestId("baseline-row"))).toContain("19,20 млрд ₽");
    expect(screen.getByRole("columnheader", { name: /К нашему договору/ })).toBeInTheDocument();
    expect(within(cellsOf("ООО Альфа")[5]).getByText("+11,1 %")).toBeInTheDocument();
    first.unmount();

    renderTable();
    expect(screen.queryByTestId("our-row")).toBeNull();
    expect(screen.queryByTestId("baseline-row")).toBeNull();
    expect(screen.getByText(/у объекта нет площади/)).toBeInTheDocument();
  });

  it("без схемы все заголовки в шапке, под «Участник» — что значит номер и вид НДС", () => {
    renderTable();
    const [head, body] = screen.getAllByRole("rowgroup");
    expect(within(head).getByRole("columnheader", { name: /К самой низкой/ })).toBeInTheDocument();
    expect(within(head).getByRole("columnheader", { name: /^Участник/ })).toHaveTextContent(
      "номер — место по цене на этапе 2"
    );
    expect(head).toHaveTextContent("в этапах — сумма КП с НДС");
    expect(within(body).queryAllByRole("columnheader")).toHaveLength(0);
  });

  it("со схемой заголовки стоят под ней и названы один раз", () => {
    renderTable({ schemeRow: () => <tr data-testid="scheme-stub" /> });
    const [head, body] = screen.getAllByRole("rowgroup");
    for (const name of [/^Участник/, /К самой низкой/, /За торг/, /Действия/]) {
      expect(screen.getAllByRole("columnheader", { name })).toHaveLength(1);
      expect(within(body).getByRole("columnheader", { name })).toBeInTheDocument();
    }
    expect(within(body).getByRole("columnheader", { name: /^Этап 1\s*с НДС$/ })).toHaveAttribute("scope", "col");
    expect(head).toHaveTextContent("Схема торга");
    expect(head).toHaveTextContent("Линия — участник, выше — дороже.");
    expect(within(head).getByRole("button", { name: "Действия с этапом 1" })).toBeInTheDocument();
    expect(body.firstElementChild).toHaveAttribute("data-testid", "scheme-stub");
  });

  it("в кружке строки — место на последнем этапе с КП", () => {
    renderTable();
    const badge = (name: string) => within(rowOf(name)).getByTestId("participant-badge");
    expect(badge("ООО Альфа")).toHaveTextContent("3-е место по цене из 3 на этапе 2");
    expect(badge("ООО Альфа").querySelector("[aria-hidden]")).toHaveTextContent("3");
    expect(badge("ООО Гамма").querySelector("[aria-hidden]")).toHaveTextContent("?");
    expect(badge("ООО Дельта").querySelector("[aria-hidden]")).toHaveTextContent("–");
  });

  it("строка схемы встаёт первой в теле таблицы на всю ширину", () => {
    renderTable({
      schemeRow: (columns) => (
        <tr data-testid="scheme">
          <td colSpan={columns + 1}>схема</td>
        </tr>
      ),
    });
    const body = screen.getAllByRole("rowgroup")[1];
    expect(body.firstElementChild).toBe(screen.getByTestId("scheme"));
  });
});

describe("Таблица торга: выбор этапов для свода", () => {
  it("флажки только у участника с двумя КП; клик по имени и по флажку сообщает выбор", async () => {
    const user = userEvent.setup();
    const { props } = renderTable();
    expect(within(rowOf("ООО Альфа")).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(rowOf("ООО Дельта")).queryAllByRole("checkbox")).toHaveLength(0);

    await user.click(within(rowOf("ООО Альфа")).getByRole("button", { name: "ООО Альфа" }));
    expect(props.onSelectParticipant).toHaveBeenCalledWith(501);
    await user.click(screen.getByRole("checkbox", { name: "В свод: ООО Альфа, этап 2" }));
    expect(props.onToggleOffer).toHaveBeenCalledWith(7011);
  });

  it("выключенная кнопка свода стоит в порядке Tab и читает причину", () => {
    renderTable({ selectedOfferIds: new Set([7001]) });
    const button = screen.getByRole("button", { name: "Свод по этапам (1)" });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription("Отметьте хотя бы два этапа одного участника");
  });
});

describe("Таблица торга: меню и запреты", () => {
  it("admin без отметки: всё доступно тому, у кого есть КП последнего этапа", async () => {
    renderTable();
    await menu("Действия: ООО Бета");
    expect(item("Отметить победителем…")).not.toHaveAttribute("aria-disabled", "true");
    expect(item("Удалить участника…")).not.toHaveAttribute("aria-disabled", "true");
    expect(item("Разбор КП этапа 2 против нашей цены")).toHaveAttribute(
      "href",
      "/tenders/300/rounds/3002/our-price/offers/7012"
    );
  });

  it("member: в меню участника и этапа нет действий администратора", async () => {
    renderTable({}, { initialUser: MEMBER });
    const user = await menu("Действия: ООО Бета");
    expect(screen.getAllByRole("menuitem").map(plain)).toEqual([
      "Разбор КП этапа 2 против нашей цены",
      "Свод по всем этапам",
    ]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    await menu("Действия с этапом 2");
    expect(screen.getAllByRole("menuitem").map(plain)).toEqual([
      "Этап против нашей цены",
      "Ручной разнос разделов",
      "Файл и замечания",
    ]);
  });

  it.each([
    ["участник без КП последнего этапа", richCard, "Действия: ООО Дельта", "Отметить победителем…", LOCK.notFinal],
    ["участник с одним КП", richCard, "Действия: ООО Эпсилон", "Свод по всем этапам", "Нужны КП хотя бы двух этапов"],
    ["победитель уже отмечен", () => awarded(false), "Действия: ООО Альфа", "Отметить победителем…", LOCK.awarded],
    ["удалить победителя без договора", () => awarded(false), "Действия: ООО Бета", "Удалить участника…", LOCK.participantMarked],
    ["удалить победителя с договором", () => awarded(true), "Действия: ООО Бета", "Удалить участника…", LOCK.participantSigned],
    ["удалить участника из закрытой отметки", closed, "Действия: ООО Альфа", "Удалить участника…", LOCK.history],
    ["удалить этап отметки", () => awarded(false), "Действия с этапом 2", "Удалить этап…", LOCK.roundMarked],
    ["удалить этап с договором", () => awarded(true), "Действия с этапом 2", "Удалить этап…", LOCK.roundSigned],
    ["удалить этап закрытой отметки", closed, "Действия с этапом 2", "Удалить этап…", LOCK.history],
    ["заменить файл отметки", () => awarded(false), "Действия с этапом 2", "Заменить файл…", LOCK.replaceActive],
    ["заменить файл закрытой отметки", closed, "Действия с этапом 2", "Заменить файл…", LOCK.replaceClosed],
  ] as const)("%s — пункт выключен, причина видна и читается", async (_, card, menuName, label, reason) => {
    renderTable({ card: card() });
    await menu(menuName);
    const entry = item(label);
    expect(entry).toHaveAttribute("aria-disabled", "true");
    expect(entry).toHaveAccessibleDescription(reason);
    expect(within(entry).getByText(reason)).not.toHaveClass("sr-only");
  });

  it("обе отметки сразу: этап и участник закрытой остаются запрещены историей", async () => {
    const card = awarded(false);
    card.award_history = [...closed().award_history, ...card.award_history];
    renderTable({ card });
    const user = await menu("Действия: ООО Альфа");
    expect(item("Удалить участника…")).toHaveAccessibleDescription(LOCK.history);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
    await menu("Действия с этапом 2");
    expect(item("Удалить этап…")).toHaveAccessibleDescription(LOCK.history);
    expect(item("Заменить файл…")).toHaveAccessibleDescription(LOCK.replaceActive);
  });

  it("выключенный пункт достижим стрелками с клавиатуры", async () => {
    const user = userEvent.setup();
    renderTable({ card: awarded(false) });
    screen.getByRole("button", { name: "Действия: ООО Альфа" }).focus();
    await user.keyboard("{Enter}");
    await screen.findAllByRole("menuitem");
    await user.keyboard("{End}{ArrowUp}");
    await waitFor(() => expect(item("Отметить победителем…")).toHaveFocus());
  });

  it("победитель: подсветка строки и метка один раз; без отметки подсветки нет", () => {
    const first = renderTable({ card: awarded(false) });
    expect(rowOf("ООО Бета")).toHaveAttribute("data-winner", "true");
    for (const c of cellsOf("ООО Бета")) expect(c).toHaveClass("bg-accent-soft");
    expect(screen.getAllByText("победитель")).toHaveLength(1);
    expect(cellsOf("ООО Бета")[0]).toHaveTextContent("победитель");
    first.unmount();

    renderTable();
    expect(rowOf("ООО Бета")).not.toHaveAttribute("data-winner");
    expect(screen.queryByText("победитель")).toBeNull();
  });

  it("участник прижат влево, суммы — вправо", () => {
    renderTable();
    const [first, ...rest] = cellsOf("ООО Альфа");
    expect(first.firstElementChild).toHaveClass("text-left");
    for (const c of rest) expect(c).toHaveClass("text-right");
    const heads = screen.getAllByRole("columnheader");
    expect(heads[0]).toHaveClass("text-left");
    for (const head of heads.slice(1, 3)) expect(head).toHaveClass("text-right");
  });
});

describe("Таблица торга: отметка победителя из меню участника", () => {
  async function openAward(name = "ООО Бета", card?: TenderCard) {
    handlerState.tenderRoundState = "both-loaded-with-beta";
    renderTable(card ? { card } : {});
    const user = await menu(`Действия: ${name}`);
    await user.click(item("Отметить победителем…"));
    return { user, dialog: await screen.findByRole("alertdialog", { name: "Отметить победителем?" }) };
  }

  it("окно называет участника, этап, сумму и место; команда уходит только после подтверждения", async () => {
    const { user, dialog } = await openAward("ООО Альфа");
    expect(dialog).toHaveTextContent("ООО Альфа");
    expect(plain(dialog)).toContain("этап 2");
    expect(plain(dialog)).toContain("20 640 000 000");
    expect(plain(dialog)).toContain("Это 3-я цена из 3");
    expect(handlerState.lastAwardCommand).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Отметить победителем" }));
    await waitFor(() => expect(handlerState.lastAwardCommand?.body).toEqual({ offer_id: 7011 }));
  });

  it("пока команда идёт, повторить её нельзя — и после повторного открытия окна", async () => {
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post("/api/v1/tenders/:id/awards", async () => {
        calls += 1;
        await gate;
        return new HttpResponse(null, { status: 201 });
      })
    );
    const { user, dialog } = await openAward();
    try {
      await user.click(within(dialog).getByRole("button", { name: "Отметить победителем" }));
      expect(within(dialog).getByRole("button", { name: "Отметить победителем" })).toBeDisabled();
      await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await menu("Действия: ООО Бета");
      await user.click(item("Отметить победителем…"));
      const again = await screen.findByRole("alertdialog");
      expect(within(again).getByRole("button", { name: "Отметить победителем" })).toBeDisabled();
      expect(calls).toBe(1);
    } finally {
      release();
    }
  });

  it("отказ сервера показан его текстом", async () => {
    const detail = "В тендере уже отмечен победитель — ТОО Монолит, этап 2";
    server.use(http.post("/api/v1/tenders/:id/awards", () => HttpResponse.json({ detail }, { status: 409 })));
    const spy = vi.spyOn(toast, "error");
    const { user, dialog } = await openAward();
    await user.click(within(dialog).getByRole("button", { name: "Отметить победителем" }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith(detail));
    spy.mockRestore();
  });

  it("этап выбирается по номеру, а не по порядку в ответе", async () => {
    const card = richCard();
    card.rounds.reverse();
    const { user, dialog } = await openAward("ООО Бета", card);
    await user.click(within(dialog).getByRole("button", { name: "Отметить победителем" }));
    await waitFor(() => expect(handlerState.lastAwardCommand?.body).toEqual({ offer_id: 7012 }));
  });

  it("неизвестная ставка: вместо места — причина", async () => {
    const { dialog } = await openAward("ООО Гамма");
    expect(dialog).toHaveTextContent("ставка НДС этого КП неизвестна. Отметить победителя можно.");
  });

  it("«Отмена» не шлёт команду", async () => {
    const { user, dialog } = await openAward();
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(handlerState.lastAwardCommand).toBeNull();
  });
});

describe("Таблица торга: правая линия сумм и площадь", () => {
  it("ячейка с флажком не прижата к правой границе", () => {
    renderTable();
    for (const checkbox of screen.getAllByRole("checkbox")) {
      const cell = checkbox.closest("td")!;
      expect(cell).toHaveClass("[&:has([role=checkbox])]:pr-2.5", "max-[1340px]:[&:has([role=checkbox])]:pr-[7px]");
      expect(cell).not.toHaveClass("[&:has([role=checkbox])]:pr-0");
    }
  });

  it("площадь нашего договора — целые квадратные метры", () => {
    renderTable({ our: { ...sampleTenderOurClass, reason: null, contracts: 3, area: "120973.60" } });
    expect(plain(screen.getByTestId("our-row"))).toContain("медиана 3 договоров на 120 974 м²");
  });
});

describe("Окно отметки: фокус после закрытия", () => {
  const trigger = () => screen.getByRole("button", { name: "Действия: ООО Альфа" });

  async function openAward() {
    const user = await menu("Действия: ООО Альфа");
    await user.click(item("Отметить победителем…"));
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    return user;
  }

  it("Escape закрывает окно и возвращает фокус на меню участника", async () => {
    renderTable();
    const user = await openAward();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(trigger()).toHaveFocus());
  });

  it("после успешной отметки фокус тоже на меню участника", async () => {
    server.use(http.post("/api/v1/tenders/:id/awards", () => HttpResponse.json({}, { status: 201 })));
    renderTable();
    const user = await openAward();
    await user.click(screen.getByRole("button", { name: "Отметить победителем" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(trigger()).toHaveFocus());
  });
});
