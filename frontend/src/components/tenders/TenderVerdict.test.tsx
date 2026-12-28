import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { cardUnit } from "@/lib/moneyUnit";
import {
  sampleAwardHistoryWithNotConcluded,
  sampleObjects,
  sampleTenderAward,
  sampleTenderAwardWithContract,
  sampleTenderCard,
  sampleTenderOurClass,
} from "@/test/fixtures";
import { handlerState } from "@/test/handlers";
import { server } from "@/test/server";
import { renderWithProviders, waitForDialogFocus } from "@/test/utils";
import type { TenderAward, TenderAwardEvent, TenderCard } from "@/types/domain";

import { plain, richCard } from "./cardTestData";
import { TenderVerdict, type TenderVerdictProps } from "./TenderVerdict";

const MEMBER = { id: 2, email: "member@example.com", role: "member" } as const;
const WINNER_ACTIONS = ["Привязать существующий договор…", "Договор не заключён…", "Снять отметку…"];

/** Отметка тендера 300 на КП «ООО Бета» этапа 2 богатой карточки. */
const award: TenderAward = {
  ...sampleTenderAward,
  package_id: 502,
  round_id: 3002,
  total_including_vat: "19620000000.00",
};

function cardWith(value: TenderAward | null, history: TenderAwardEvent[] = []): TenderCard {
  return { ...richCard(), award: value, award_history: history };
}

function LocationProbe() {
  return <div data-testid="path">{useLocation().pathname}</div>;
}

function renderVerdict(
  card: TenderCard,
  props: Partial<TenderVerdictProps> = {},
  options: Parameters<typeof renderWithProviders>[1] = {},
) {
  return renderWithProviders(
    <>
      <Routes>
        <Route
          path="/tenders/:id"
          element={
            <TenderVerdict
              card={card}
              view="gross"
              unit={cardUnit(["21330000000.00"])}
              our={undefined}
              ourPending={false}
              {...props}
            />
          }
        />
        <Route path="/contracts/:id" element={<div>карточка договора</div>} />
      </Routes>
      <LocationProbe />
    </>,
    { initialRoute: "/tenders/300", ...options }
  );
}

const verdict = () => screen.getByRole("region", { name: "Вывод по тендеру" });

async function winnerItem(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Другие действия с победителем" }));
  return { user, item: await screen.findByRole("menuitem", { name }) };
}

describe("Вывод: победитель не отмечен", () => {
  it("самое дешёвое КП, сумма в единице карточки, место второго и торг; действий с победителем нет", () => {
    renderVerdict(cardWith(null));
    const text = plain(verdict());
    expect(text).toContain("Дешевле всех на этапе 2");
    expect(text).toContain("ООО Бета");
    expect(text).toContain("19,62 млрд ₽");
    expect(text).toContain("с НДС 20 %, этап 2");
    expect(text).toContain("самая низкая цена");
    expect(text).toContain("та же цена");
    expect(text).toContain("0,0 % за торг");
    expect(text).toContain("Победитель не отмечен. Отметка — в меню строки участника.");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Победитель")).toBeNull();
  });

  it("в кружке — место по цене на последнем этапе с КП, а не порядок участника", () => {
    renderVerdict(cardWith(null));
    const badge = within(verdict()).getByTestId("participant-badge");
    expect(badge).toHaveTextContent("1-е место по цене из 3 на этапе 2");
    expect(badge.querySelector("[aria-hidden]")).toHaveTextContent("1");
  });

  it("member подсказки про меню не получает; точная сумма — на фокусе", async () => {
    const user = userEvent.setup();
    renderVerdict(cardWith(null), {}, { initialUser: MEMBER });
    expect(plain(verdict())).not.toContain("Отметка — в меню строки участника");
    await user.tab();
    await waitFor(() =>
      expect(plain(document.querySelector('[data-slot="tooltip-content"]') as Element)).toContain("19 620 000 000")
    );
  });

  it("ставка неизвестна у всех — сказано, что дешевле не определить", () => {
    const card = cardWith(null);
    card.verdict = { kind: "undetermined", round_id: 3002, package_id: null, ranked: 0, unranked: 4, second: null };
    renderVerdict(card);
    expect(plain(verdict())).toContain("Кто дешевле, не определить: у КП этапа 2 неизвестна ставка НДС.");
  });

  it("КП нет ни на одном этапе — вывода нет", () => {
    renderVerdict({ ...cardWith(null), verdict: null });
    expect(screen.queryByRole("region", { name: "Вывод по тендеру" })).toBeNull();
  });

  it("наш договор: процент и медиана; пока считается — место занято", () => {
    const first = renderVerdict(cardWith(null), {
      our: {
        ...sampleTenderOurClass,
        rounds: [{ round_id: 3002, whole: { net: "15000000000.00", shown: "18000000000.00" } }],
        cells: [{ offer_id: 7012, pct: "9.0" }],
      },
    });
    expect(plain(verdict())).toContain("+9,0 % к нашему договору");
    expect(plain(verdict())).toContain("18,00 млрд ₽");
    first.unmount();

    renderVerdict(cardWith(null), { ourPending: true });
    expect(plain(verdict())).toContain("к нашему договору");
  });
});

describe("Вывод: отмечен, договора нет", () => {
  it("называет победителя, сумму КП, дату и даёт «Создать договор» и три пункта меню", async () => {
    renderVerdict(cardWith(award));
    const text = plain(verdict());
    expect(text).toContain("Победитель");
    expect(text).toContain("ТОО Монолит");
    expect(text).toContain("19,62 млрд ₽");
    expect(text).toContain("Договора пока нет");
    expect(text).toContain("20.01.2026");
    expect(screen.getByRole("button", { name: "Создать договор" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Открыть договор" })).toBeNull();

    await winnerItem(WINNER_ACTIONS[0]);
    expect(screen.getAllByRole("menuitem").map(plain)).toEqual(WINNER_ACTIONS);
  });

  it("«Снять отметку…» выделена как удаление, «Договор не заключён…» — обычный пункт", async () => {
    renderVerdict(cardWith(award));
    const { item } = await winnerItem("Снять отметку…");
    expect(item).toHaveClass("data-[variant=destructive]:text-delta-up");
    expect(screen.getByRole("menuitem", { name: "Договор не заключён…" })).toHaveAttribute("data-variant", "default");
  });

  it("сумма КП неизвестна — «итог недоступен»", () => {
    const card = cardWith(award);
    card.cells[6] = { ...card.cells[6], kp_total: null, total_including_vat: null, vat_rate: null };
    renderVerdict(card);
    expect(plain(verdict())).toContain("итог недоступен, этап 2");
    expect(plain(verdict())).not.toContain("млрд ₽");
  });

  it("member видит вывод, но не действия", () => {
    renderVerdict(cardWith(award), {}, { initialUser: MEMBER });
    expect(screen.getByText("ТОО Монолит")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("Вывод: отмечен, договор есть", () => {
  it.each([
    ["admin", undefined],
    ["member", MEMBER],
  ])("%s видит номер, дату и ссылку «Открыть договор», действий нет", (_, initialUser) => {
    renderVerdict(cardWith({ ...award, contract: sampleTenderAwardWithContract.contract }), {}, initialUser ? { initialUser } : {});
    expect(plain(verdict())).toContain("Договор № 45/2026-ГП");
    expect(plain(verdict())).toContain("от 26.06.2026");
    expect(plain(verdict())).not.toContain("Договора пока нет");
    expect(screen.getByRole("link", { name: "Открыть договор" })).toHaveAttribute("href", "/contracts/100");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("Вывод: история отметок", () => {
  it("есть «не заключён» — порядок сервера, «действующая отметка» только у действующей строки", () => {
    renderVerdict(cardWith(award, sampleAwardHistoryWithNotConcluded));
    const rows = screen.getAllByTestId("award-history-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("22.12.2025");
    expect(rows[0]).toHaveTextContent("отмечен ООО Альфа");
    expect(rows[1]).toHaveTextContent("15.01.2026");
    expect(rows[1]).toHaveTextContent("договор с ООО Альфа не заключён: «Не согласовали размер аванса»");
    expect(rows[2]).toHaveTextContent("20.01.2026");
    expect(rows[2]).toHaveTextContent("отмечен ТОО Монолит");
    expect(rows.map((r) => r.textContent?.includes("действующая отметка"))).toEqual([false, false, true]);
  });

  it("в истории только «отмечен» — блока истории нет", () => {
    renderVerdict(cardWith(award, [sampleAwardHistoryWithNotConcluded[2]]));
    expect(screen.queryByTestId("award-history-row")).toBeNull();
  });

  it("действующей отметки нет, «не заключён» есть — вывод о цене и история", () => {
    renderVerdict(cardWith(null, sampleAwardHistoryWithNotConcluded.slice(0, 2)));
    expect(plain(verdict())).toContain("Победитель не отмечен.");
    expect(screen.getAllByTestId("award-history-row")).toHaveLength(2);
    expect(plain(verdict())).not.toContain("действующая отметка");
  });

  it("запись «не заключён» без комментария не печатает пустые кавычки", () => {
    const history = sampleAwardHistoryWithNotConcluded.slice(0, 2).map((e) => ({ ...e, note: null }));
    renderVerdict(cardWith(null, history));
    expect(screen.getAllByTestId("award-history-row")[1]).not.toHaveTextContent("«");
  });
});

describe("Вывод: окна действий", () => {
  it("«Снять отметку…» открывает окно подтверждения", async () => {
    renderVerdict(cardWith(award));
    const { user, item } = await winnerItem("Снять отметку…");
    await user.click(item);
    expect(await screen.findByRole("alertdialog", { name: "Снять отметку?" })).toBeInTheDocument();
  });

  it("«Договор не заключён…» открывает окно с датой", async () => {
    renderVerdict(cardWith(award));
    const { user, item } = await winnerItem("Договор не заключён…");
    await user.click(item);
    const dialog = await screen.findByRole("dialog", { name: "Договор не заключён" });
    expect(within(dialog).getByLabelText("Дата")).toBeInTheDocument();
  });

  it("«Привязать существующий договор…» открывает окно со списком кандидатов", async () => {
    renderVerdict(cardWith(award));
    const { user, item } = await winnerItem("Привязать существующий договор…");
    await user.click(item);
    const dialog = await screen.findByRole("dialog", { name: "Привязать существующий договор" });
    expect(await within(dialog).findAllByRole("radio")).toHaveLength(2);
  });

  it("«Создать договор»: форма из отметки, объект — object_id карточки тендера, а не её класс", async () => {
    // Снимок класса тендера (rate_class_id 10) не совпадает с объектом: если бы
    // форма получила его вместо object_id, она запросила бы объект 10.
    const requested: number[] = [];
    server.use(
      http.get("/api/v1/objects/:id", ({ params }) => {
        requested.push(Number(params.id));
        return HttpResponse.json(sampleObjects[1]);
      })
    );
    const user = userEvent.setup();
    renderVerdict({ ...cardWith(award), object_id: 11, object_title: "ЖК Южный", rate_class_id: 10 });
    await user.click(screen.getByRole("button", { name: "Создать договор" }));

    expect(await screen.findByText("Новый договор по тендеру")).toBeInTheDocument();
    expect(screen.getByTestId("locked-object")).toHaveTextContent("ЖК Южный");
    await waitFor(() => expect(requested).toContain(11));
    expect(requested).not.toContain(10);
  });

  it("договор создан — переход в карточку договора", async () => {
    const user = userEvent.setup();
    renderVerdict({ ...sampleTenderCard, award: sampleTenderAward, award_history: [] });
    await user.click(screen.getByRole("button", { name: "Создать договор" }));
    await waitForDialogFocus();
    await waitFor(() => expect(screen.getByTestId("locked-class")).toHaveTextContent("Жилые дома"));
    await user.type(screen.getByLabelText("Номер договора"), "45/2026-ГП");
    await user.type(screen.getByLabelText("Дата подписания"), "2026-06-26");
    await user.click(screen.getByRole("button", { name: "Создать договор" }));

    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/contracts/102"));
    expect(handlerState.lastAwardContract?.awardId).toBe(7);
  });
});
