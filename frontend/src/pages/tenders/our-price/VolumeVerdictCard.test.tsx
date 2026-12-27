import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ourPriceVolumeOfferFixture, volumePartFixture } from "@/test/fixtures";
import { renderWithProviders } from "@/test/utils";
import type { MoneyPair, OurPriceOffer, OurPriceParticipant, VolumeVerdict } from "@/types/domain";

import {
  PER_SQM_REASON_LABEL,
  VOLUME_HEADLINE,
  VOLUME_NOTE_PRICES,
  VOLUME_PARTS_LOW_TITLE,
  VOLUME_PARTS_TITLE,
} from "./ourPriceCopy";
import type { VatView } from "./money";
import { VolumeVerdictCard } from "./VolumeVerdictCard";

const pair = (net: string, shown: string): MoneyPair => ({ net, shown });

function offerWith(over: Partial<VolumeVerdict> = {}, participant: Partial<OurPriceParticipant> = {}): OurPriceOffer {
  const offer = ourPriceVolumeOfferFixture(over);
  return { ...offer, participants: [{ ...offer.participants[0], ...participant }] };
}

function renderCard(offer: OurPriceOffer, vat: VatView = "net") {
  return renderWithProviders(<VolumeVerdictCard offer={offer} vat={vat} />);
}

const card = () => screen.getByTestId("verdict-card");
const text = () => (card().textContent ?? "").replace(/\s/g, " ");

describe("VolumeVerdictCard: виды вывода", () => {
  it("дороже: процент с плюсом и цветом, заголовок, три суммы и доля", () => {
    renderCard(offerWith());
    const pct = screen.getByTestId("verdict-pct");
    expect(pct.textContent?.replace(/\s/g, "")).toBe("+20,0%");
    expect(pct).toHaveClass("text-delta-up");
    expect(card()).toHaveTextContent(VOLUME_HEADLINE.above);
    expect(text()).toContain("медианы наших договоров на те же объёмы");
    expect(screen.getByTestId("volume-kp").textContent?.replace(/\s/g, " ")).toBe("150,00 млн ₽");
    expect(screen.getByTestId("volume-ours").textContent?.replace(/\s/g, " ")).toBe("125,00 млн ₽");
    expect(screen.getByTestId("volume-difference").textContent?.replace(/\s/g, " ")).toBe("+25,00 млн ₽");
    expect(screen.getByTestId("volume-difference")).toHaveClass("text-delta-up");
    expect(text()).toContain("Сравнено 80 % стоимости работ КП.");
    expect(text()).not.toContain("один договор опирается");
    expect(text()).toContain(VOLUME_NOTE_PRICES);
    expect(text()).toContain("110 000 ₽/м² здания, справочно");
    expect(screen.getByTestId("verdict-kp").textContent).toContain("млн");
  });

  it("дешевле: минус и синий тон", () => {
    renderCard(offerWith({ pct: "-11.1", difference: pair("-5000000", "-6100000") }));
    expect(screen.getByTestId("verdict-pct").textContent?.replace(/\s/g, "")).toBe("−11,1%");
    expect(screen.getByTestId("verdict-pct")).toHaveClass("text-delta-down");
    expect(card()).toHaveTextContent(VOLUME_HEADLINE.below);
    expect(screen.getByTestId("volume-difference")).toHaveClass("text-delta-down");
  });

  it.each(["0.0", "-0.0"])("на уровне при %s: без знака и без цвета", (pct) => {
    renderCard(offerWith({ pct, difference: pair("10000", "12200") }));
    const big = screen.getByTestId("verdict-pct");
    expect(big.textContent?.replace(/\s/g, "")).toBe("0,0%");
    expect(big.className).not.toMatch(/text-delta/);
    expect(screen.getByTestId("volume-difference").className).not.toMatch(/text-delta/);
    expect(card()).toHaveTextContent(VOLUME_HEADLINE.level);
  });

  it("сравнено мало: процента нет, разница без цвета, части под подписью, часть без pct — «мало» с рублями", () => {
    const offer = offerWith(
      { status: "low", pct: null, coverage_pct: "49.9" },
      {
        volume_parts: [
          volumePartFixture({ kind_id: null, title: "Остальные работы", contracts: null, pct: null, coverage_pct: "30.0" }),
        ],
      }
    );
    renderCard(offer);
    expect(card()).toHaveTextContent(VOLUME_HEADLINE.low);
    expect(screen.queryByTestId("verdict-pct")).not.toBeInTheDocument();
    expect(screen.getByTestId("volume-difference").className).not.toMatch(/text-delta/);
    expect(text()).toContain("Сравнено 49,9 % стоимости работ КП.");
    expect(card()).toHaveTextContent(VOLUME_PARTS_LOW_TITLE);
    expect(card()).not.toHaveTextContent(VOLUME_PARTS_TITLE);
    const part = screen.getByTestId("volume-part-rest");
    expect(part.textContent?.replace(/\s/g, " ")).toContain("мало");
    expect(part.textContent?.replace(/\s/g, " ")).toContain("+20,00 млн ₽");
  });

  it("не с чем сравнить: ни сумм, ни частей, ни фразы про объёмы", () => {
    renderCard(
      offerWith(
        { status: "none", pct: null, coverage_pct: "0.0", amount: null, ours: null, difference: null },
        { volume_parts: [] }
      )
    );
    expect(card()).toHaveTextContent(VOLUME_HEADLINE.nothing);
    expect(screen.queryByTestId("volume-pair")).not.toBeInTheDocument();
    expect(screen.queryByTestId("volume-parts")).not.toBeInTheDocument();
    expect(text()).toContain("Сравнено 0 % стоимости работ КП.");
    expect(card()).not.toHaveTextContent(VOLUME_NOTE_PRICES);
    expect(screen.getByTestId("verdict-kp")).toBeInTheDocument();
    expect(text()).toContain("справочно");
  });

  it("нет работ для сравнения: доля не считается; у неположительной суммы нет справки на м²", () => {
    renderCard(
      offerWith(
        { status: "none", pct: null, coverage_pct: null, amount: null, ours: null, difference: null },
        { volume_parts: [], per_sqm: pair("-100", "-122") }
      )
    );
    expect(card()).toHaveTextContent(VOLUME_HEADLINE.no_works);
    expect(text()).toContain("Доля сравнённого не считается.");
    expect(text()).not.toContain("Сравнено 0");
    expect(text()).not.toContain("справочно");
  });

  it("без площади справки на м² нет", () => {
    renderCard(offerWith({}, { per_sqm: null, per_sqm_reason: "no_area" }));
    expect(text()).not.toContain("справочно");
    expect(screen.getByTestId("verdict-pct")).toBeInTheDocument();
  });

  it("участник не посчитан — причина вместо вывода", () => {
    renderCard(offerWith({}, { state: "unknown_vat_base", per_sqm: null, per_sqm_reason: "unknown_vat_base", volume_verdict: null, volume_parts: [] }));
    expect(card().textContent?.toLowerCase()).toContain(PER_SQM_REASON_LABEL.unknown_vat_base.toLowerCase());
    expect(screen.queryByTestId("volume-pair")).not.toBeInTheDocument();
  });
});

describe("VolumeVerdictCard: доли и корректировки", () => {
  it("ненулевая сумма при 0.0 — «меньше 0,1 %»; один договор — вторая фраза", () => {
    renderCard(offerWith({ status: "low", pct: null, coverage_pct: "0.0", single_contract_pct: "33.3" }));
    expect(text()).toContain("Сравнено меньше 0,1 % стоимости работ КП.");
    expect(text()).toContain("На один договор опирается 33,3 %.");
  });

  it("корректировки со знаком минус: их сумма и полная сумма КП", () => {
    renderCard(offerWith({ negative: pair("-50000000", "-61000000") }));
    expect(text()).toContain(
      "Корректировки со знаком минус, −50,00 млн ₽, в долю не входят; сумма КП вместе с ними — 190,00 млн ₽."
    );
  });

  it("без корректировок фразы нет", () => {
    renderCard(offerWith());
    expect(text()).not.toContain("Корректировки со знаком минус");
  });
});

describe("VolumeVerdictCard: части и НДС", () => {
  it("части — в порядке ответа: название, подпись, отклонение, разница", () => {
    renderCard(offerWith());
    expect(card()).toHaveTextContent(VOLUME_PARTS_TITLE);
    const rows = within(screen.getByTestId("volume-parts")).getAllByRole("listitem");
    const lines = rows.map((row) => (row.textContent ?? "").replace(/\s/g, " "));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Стена в грунте");
    expect(lines[0]).toContain("100,00 млн ₽, один договор");
    expect(lines[0]).toContain("+25,0 %");
    expect(lines[0]).toContain("+20,00 млн ₽");
    expect(lines[1]).toContain("Остальные работы, 3 строки");
    expect(lines[1]).toContain("50,00 млн ₽, по строкам; сравнено 62,5 % таких работ");
    expect(lines[1]).toContain("+11,1 %");
    // Наибольшая по модулю разница — полная полоса вправо, вторая — доля от неё (делит CSS).
    const bar = within(rows[1]).getByTestId("art-bar-above-part-rest");
    expect(bar.style.getPropertyValue("--v")).toBe("5000000.00");
    expect(bar.style.getPropertyValue("--max")).toBe("20000000.00");
  });

  it("переключатель НДС меняет суммы, проценты — нет", () => {
    renderCard(offerWith(), "shown");
    expect(screen.getByTestId("volume-kp").textContent?.replace(/\s/g, " ")).toBe("183,00 млн ₽");
    expect(screen.getByTestId("volume-ours").textContent?.replace(/\s/g, " ")).toBe("152,50 млн ₽");
    expect(screen.getByTestId("volume-difference").textContent?.replace(/\s/g, " ")).toBe("+30,50 млн ₽");
    expect(screen.getByTestId("volume-part-1").textContent?.replace(/\s/g, " ")).toContain("+24,40 млн ₽");
    expect(screen.getByTestId("verdict-pct").textContent?.replace(/\s/g, "")).toBe("+20,0%");
    expect(text()).toContain("Сравнено 80 % стоимости работ КП.");
    expect(text()).toContain("134 200 ₽/м² здания, справочно");
  });
});

describe("VolumeVerdictCard: сумма КП и чего при оценке по объёмам нет", () => {
  it("сумма КП — из итогов участника, в показанном виде; цена на м² — справочно", () => {
    renderCard(offerWith(), "shown");
    expect(screen.getByTestId("verdict-kp").textContent?.replace(/\s/g, " ")).toContain("232 млн");
    expect(text()).toContain("₽/м² здания, справочно");
  });

  it("линии наших договоров и разницы за м² нет", () => {
    renderCard(offerWith());
    expect(screen.queryByTestId("per-sqm-strip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-difference")).not.toBeInTheDocument();
    expect(screen.queryByTestId("verdict-rank")).not.toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("суммы КП нет в ответе — «нет суммы», а не ноль", () => {
    renderCard(offerWith({}, { totals: null }));
    expect(screen.getByTestId("verdict-kp")).toHaveTextContent("нет суммы");
  });
});
