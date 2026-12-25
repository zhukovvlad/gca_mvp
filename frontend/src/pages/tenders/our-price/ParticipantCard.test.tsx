import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ParticipantCard } from "./ParticipantCard";
import { ourPriceOfferFixture, ourPriceRoundFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, OurPriceOffer, OurPriceParticipant, OurPriceTotals } from "@/types/domain";

import {
  CARD_LABEL,
  CHEAPEST_PER_SQM_LABEL,
  kpFileSentLink,
  PER_SQM_REASON_LABEL,
  VAT_BASE_ASSIGN_LABEL,
  WAITING_ADMIN_LABEL,
} from "./ourPriceCopy";
import type { VatView } from "./money";
import { volumeVerdictFixture } from "@/test/fixtures";
import type { VolumeVerdict } from "@/types/domain";

const [OK, NO_ESTIMATE, UNKNOWN_BASE] = ourPriceRoundFixture().participants;

function renderCard(
  participant: OurPriceParticipant,
  over: { view?: VatView; cheapest?: boolean; href?: string | null; role?: "admin" | "member" } = {}
) {
  return renderWithProviders(
    <ParticipantCard
      tenderId={1}
      roundId={2}
      participant={participant}
      view={over.view ?? "net"}
      cheapest={over.cheapest ?? false}
      href={over.href === undefined ? "/o/7001" : over.href}
    />,
    { initialUser: { id: 1, email: "u@example.test", role: over.role ?? "admin" } }
  );
}

describe("ParticipantCard", () => {
  it("участник с КП в нетто: ₽/м², медиана класса и пять сумм карточки", () => {
    renderCard(OK);
    const card = screen.getByTestId("card-7001");
    expect(card).toHaveTextContent("Подрядчик А");
    expect(card).toHaveTextContent("110 000,00");
    expect(card).toHaveTextContent("+10,0 % к медиане наших");
    expect(card).toHaveTextContent(/КП выше самых низких расценок\s*120 000,00/);
    expect(card).toHaveTextContent(/КП выше самых свежих расценок\s*90 000,00/);
    expect(card).toHaveTextContent(/Ниже самой низкой расценки\s*−30 000,00\s*₽\s*·\s*2 стр\./);
    expect(card).toHaveTextContent(/Разные единицы\s*1 стр\./);
    expect(card).toHaveTextContent(/Не с чем сравнить\s*8 000,00/);
    expect(card).toHaveTextContent("без НДС");
  });

  it("в режиме shown суммы берутся из поля shown, подпись — ставка участника", () => {
    renderCard(OK, { view: "shown" });
    const card = screen.getByTestId("card-7001");
    expect(card).toHaveTextContent("134 200,00");
    expect(card).not.toHaveTextContent("110 000,00");
    expect(card).toHaveTextContent(/КП выше самых низких расценок\s*146 400,00/);
    expect(card).toHaveTextContent(/КП выше самых свежих расценок\s*109 800,00/);
    expect(card).toHaveTextContent("с НДС 22 %");
  });

  it("знак медианы: минус остаётся, ноль без плюса", () => {
    const { unmount } = renderCard({ ...OK, class_median_pct: "-5.5" });
    expect(screen.getByTestId("card-7001")).toHaveTextContent("-5,5 % к медиане наших");
    unmount();
    renderCard({ ...OK, class_median_pct: "0.0" });
    expect(screen.getByTestId("card-7001")).toHaveTextContent("0,0 % к медиане наших");
    expect(screen.getByTestId("card-7001")).not.toHaveTextContent("+0,0");
  });

  it("тона сумм: «выше» — delta-up, «ниже» — delta-down, без warning и info", () => {
    renderCard(OK);
    const valueOf = (label: string) => screen.getByText(label).nextElementSibling as HTMLElement;
    for (const label of [CARD_LABEL.overLowest, CARD_LABEL.overFreshest]) {
      expect(valueOf(label)).toHaveClass("text-delta-up");
      expect(valueOf(label)).not.toHaveClass("text-warning-text");
    }
    expect(valueOf(CARD_LABEL.below)).toHaveClass("text-delta-down");
    expect(valueOf(CARD_LABEL.below)).not.toHaveClass("text-info-text");
    expect(valueOf(CARD_LABEL.unitMismatch).className).not.toMatch(/delta/);
  });

  it("тон медианы: плюс — delta-up, минус — delta-down", () => {
    const { unmount } = renderCard({ ...OK, class_median_pct: "7.5" });
    expect(screen.getByText("+7,5 % к медиане наших")).toHaveClass("text-delta-up");
    unmount();
    renderCard({ ...OK, class_median_pct: "-5.5" });
    expect(screen.getByText("-5,5 % к медиане наших")).toHaveClass("text-delta-down");
  });

  it.each([
    [0, null],
    [1, "у нас 1 договор с ним"],
    [2, "у нас 2 договора с ним"],
    [5, "у нас 5 договоров с ним"],
    [11, "у нас 11 договоров с ним"],
    [21, "у нас 21 договор с ним"],
  ])("«у нас N договоров с ним»: N = %i", (n, text) => {
    renderCard({ ...OK, ours_with_contractor: n });
    const card = screen.getByTestId("card-7001");
    if (text === null) expect(card).not.toHaveTextContent(/у нас \d/);
    else expect(card).toHaveTextContent(text);
  });

  it("«дешевле всех на м²» — только когда cheapest", () => {
    const { unmount } = renderCard(OK, { cheapest: true });
    expect(screen.getByTestId("card-7001")).toHaveTextContent(CHEAPEST_PER_SQM_LABEL);
    unmount();
    renderCard(OK, { cheapest: false });
    expect(screen.getByTestId("card-7001")).not.toHaveTextContent(CHEAPEST_PER_SQM_LABEL);
  });

  it("кнопка «Разобрать по строкам →» ведёт по адресу; без адреса её нет", () => {
    const { unmount } = renderCard(OK, { href: "/o/7001?vat=shown" });
    expect(within(screen.getByTestId("card-7001")).getByRole("link")).toHaveAttribute(
      "href",
      "/o/7001?vat=shown"
    );
    unmount();
    renderCard(OK, { href: null });
    expect(within(screen.getByTestId("card-7001")).queryByRole("link")).not.toBeInTheDocument();
  });

  it("no_estimate: «КП не загружено», чисел и кнопки нет", () => {
    renderCard(NO_ESTIMATE, { href: null });
    const card = screen.getByTestId("card-7002");
    expect(card).toHaveTextContent("КП не загружено");
    expect(card).not.toHaveTextContent("КП выше самых низких расценок");
    expect(card).not.toHaveTextContent("₽/м²");
    expect(within(card).queryByRole("link")).not.toBeInTheDocument();
  });

  it("unknown_vat_base: причина полем и подписью, суммы не рисуются, кнопка есть", () => {
    renderCard(UNKNOWN_BASE, { view: "shown", href: "/o/7003" });
    const card = screen.getByTestId("card-7003");
    expect(card).toHaveAttribute("data-reason", "unknown_vat_base");
    expect(card).toHaveTextContent(PER_SQM_REASON_LABEL.unknown_vat_base);
    expect(card).not.toHaveTextContent("КП выше самых низких расценок");
    expect(within(card).getByRole("link")).toBeInTheDocument();
  });

  it("unknown_vat_base: у admin в карточке «Назначить базу НДС»", () => {
    renderCard(UNKNOWN_BASE, { href: "/o/7003" });
    expect(within(screen.getByTestId("card-7003")).getByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).toBeInTheDocument();
  });

  it("unknown_vat_base: у member «Назначить базу НДС» нет", () => {
    renderCard(UNKNOWN_BASE, { href: "/o/7003", role: "member" });
    expect(within(screen.getByTestId("card-7003")).queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("другие причины пустоты и обычная карточка: «Назначить базу НДС» нет даже у admin", () => {
    const { unmount } = renderCard(OK);
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
    unmount();
    const { unmount: second } = renderCard(NO_ESTIMATE, { href: null });
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
    second();
    renderCard({ ...OK, per_sqm: null, per_sqm_reason: "no_area", class_median_pct: null });
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("unknown_vat_base без сметы в ответе (estimate_id = null): назначать некому", () => {
    renderCard({ ...UNKNOWN_BASE, estimate_id: null }, { href: null });
    expect(screen.queryByRole("button", { name: VAT_BASE_ASSIGN_LABEL })).not.toBeInTheDocument();
  });

  it("per_sqm_reason = no_area у участника с КП: подпись причины вместо ₽/м²", () => {
    renderCard({ ...OK, per_sqm: null, per_sqm_reason: "no_area", class_median_pct: null });
    const card = screen.getByTestId("card-7001");
    expect(card).toHaveAttribute("data-reason", "no_area");
    expect(card).toHaveTextContent(PER_SQM_REASON_LABEL.no_area);
    expect(card).not.toHaveTextContent("110 000,00");
  });

  it("слова про администратора карточка не говорит: это подпись строк, а не участника", () => {
    renderCard(OK);
    expect(screen.getByTestId("card-7001")).not.toHaveTextContent(WAITING_ADMIN_LABEL);
  });

  it("без сметы с отправленными файлами: ссылка на страницу файла; без файлов и со сметой - нет", () => {
    const { unmount } = renderCard({ ...NO_ESTIMATE, sent_files_count: 2 });
    const link = screen.getByRole("link", { name: kpFileSentLink(2) });
    expect(link).toHaveAttribute("href", "/tenders/1/rounds/2/our-price/offers/7002/file");
    unmount();

    const none = renderCard({ ...NO_ESTIMATE, sent_files_count: 0 });
    expect(screen.queryByRole("link", { name: /Отправленные файлы/ })).not.toBeInTheDocument();
    none.unmount();

    renderCard({ ...OK, sent_files_count: 3 });
    expect(screen.queryByRole("link", { name: /Отправленные файлы/ })).not.toBeInTheDocument();
  });
});

const pair = (net: string, shown: string | null = net): MoneyPair => ({ net, shown });

function offerWith(totals: Partial<OurPriceTotals>): OurPriceOffer {
  const offer = ourPriceOfferFixture();
  const participant = { ...offer.participants[0], totals: { ...offer.participants[0].totals!, ...totals } };
  return { ...offer, participants: [participant] };
}

/** Покрытие самых свежих (спека §2.12) в карточке участника: пусто, нет датированных, часть, все. */
describe("покрытие самых свежих расценок (§2.12): карточка участника", () => {
  const CASES = [
    {
      name: "нет сравнимых строк: «—» без подписи",
      totals: { comparable_lines: 0, freshest_lines: 0, over_freshest: null },
      money: "—",
      note: null,
    },
    {
      name: "сравнимые есть, датированных нет: «—» и «нет датированных расценок»",
      totals: { comparable_lines: 4, freshest_lines: 0, over_freshest: null },
      money: "—",
      note: "у сравнимых строк нет датированных расценок",
    },
    {
      name: "часть: сумма и «по 3 из 4 строк»",
      totals: { comparable_lines: 4, freshest_lines: 3, over_freshest: pair("7000.00", "8540.00") },
      money: "+7 000,00",
      note: "по 3 из 4 строк",
    },
    {
      name: "все: сумма без подписи",
      totals: { comparable_lines: 4, freshest_lines: 4, over_freshest: pair("9000.00", "10980.00") },
      money: "+9 000,00",
      note: null,
    },
  ] as const;

  it.each(CASES)("карточка участника: $name", ({ totals, money, note }) => {
    const offer = offerWith(totals);
    renderWithProviders(
      <ParticipantCard tenderId={1} roundId={2} participant={offer.participants[0]} view="net" cheapest={false} href={null} />
    );
    const card = screen.getByTestId(`card-${offer.participants[0].offer_id}`);
    expect(card).toHaveTextContent(CARD_LABEL.overFreshest);
    expect(card).toHaveTextContent(money.replace("+", ""));
    if (note === null) expect(screen.queryByTestId("freshest-coverage")).not.toBeInTheDocument();
    else expect(screen.getByTestId("freshest-coverage")).toHaveTextContent(note);
  });
});

describe("карточка участника: разделы, сравнённые целиком", () => {
  const withSections = (compared_sections: number | undefined) =>
    offerWith({ comparable_lines: 4, compared_sections }).participants[0];

  it.each([
    [1, "1 раздел"],
    [3, "3 раздела"],
    [7, "7 разделов"],
  ])("%i: «и %s целиком» к числу сравнимых строк", (n, word) => {
    renderCard(withSections(n));
    expect(screen.getByTestId("card-compared").textContent?.replace(/\s+/g, " ")).toBe(
      `Сравнено: 4 стр. и ${word} целиком`
    );
  });

  it.each([0, undefined])("разделов %s — текст прежний", (n) => {
    renderCard(withSections(n));
    expect(screen.queryByTestId("card-compared")).not.toBeInTheDocument();
    expect(screen.getByTestId("card-7001")).not.toHaveTextContent("целиком");
  });
});

describe("ParticipantCard при оценке по объёмам", () => {
  function volumeCard(
    over: Partial<VolumeVerdict> = {},
    patch: Partial<OurPriceParticipant> = {},
    cheapest = false
  ) {
    renderWithProviders(
      <ParticipantCard
        tenderId={1}
        roundId={2}
        priceBasis="volume"
        participant={{
          ...OK,
          class_median_pct: null,
          class_median_per_sqm: null,
          volume_verdict: volumeVerdictFixture(over),
          ...patch,
        }}
        view="net"
        cheapest={cheapest}
        href="/o/7001"
      />,
      { initialUser: { id: 1, email: "u@example.test", role: "admin" } }
    );
    return (screen.getByTestId("card-7001").textContent ?? "").replace(/\s/g, " ");
  }

  it("сначала отклонение и доля, ниже ₽/м² здания; «дешевле всех» в строке", () => {
    const text = volumeCard({}, {}, true);
    expect(text).toContain("+20,0 %");
    expect(text).toContain("сравнимые работы к медиане, сравнено 80 %");
    expect(text).toContain("110 000,00 ₽/м² здания, дешевле всех");
    expect(text.indexOf("+20,0 %")).toBeLessThan(text.indexOf("110 000,00"));
    expect(screen.getByTestId("card-volume-pct")).toHaveClass("text-delta-up");
    expect(text).not.toContain("к медиане наших");
  });

  it("на уровне — без знака и цвета", () => {
    expect(volumeCard({ pct: "-0.0" })).toContain("0,0 %");
    expect(screen.getByTestId("card-volume-pct").className).not.toMatch(/text-delta/);
  });

  it.each([
    [{ status: "low", pct: null, coverage_pct: "49.9" }, "Мало данных для вывода, сравнено 49,9 %"],
    [{ status: "none", pct: null, coverage_pct: "0.0", amount: null }, "Не с чем сравнить, сравнено 0 %"],
    [{ status: "none", pct: null, coverage_pct: null, amount: null }, "Нет работ для сравнения, доля не считается"],
  ] as const)("%o", (over, expected) => {
    expect(volumeCard(over)).toContain(expected);
  });

  it("без площади карточка не гаснет: прочерк вместо ₽/м², суммы на месте", () => {
    const text = volumeCard({}, { per_sqm: null, per_sqm_reason: "no_area" });
    expect(screen.getByTestId("card-7001")).not.toHaveAttribute("data-reason");
    expect(text).toContain("— ₽/м² здания");
    expect(text).toContain("+20,0 %");
    expect(text).toContain("120 000,00");
  });

  it("неположительная сумма КП — прочерк вместо ₽/м²", () => {
    const text = volumeCard({}, { per_sqm: { net: "-20", shown: "-24.4" } });
    expect(text).toContain("— ₽/м² здания");
    expect(text).not.toContain("-20,00");
  });
});
