import { describe, expect, it } from "vitest";

import {
  defaultVatView,
  describeChange,
  knownRates,
  orderedRows,
  placeOf,
  placeRounds,
  tieLabel,
} from "./biddingModel";
import { richCard } from "./cardTestData";
import { sampleTenderCard } from "@/test/fixtures";
import { cardUnit } from "@/lib/moneyUnit";
import type { TenderCard, TenderCell, TenderParticipant } from "@/types/domain";

const cell = (packageId: number, rate: string | null, over: Partial<TenderCell> = {}): TenderCell => ({
  round_id: 3002,
  package_id: packageId,
  offer_id: packageId + 100,
  estimate_id: packageId + 200,
  total_including_vat: "1200.00",
  kp_total: rate === null ? null : { net: "1000.00", shown: "1200.00" },
  vat_rate: rate,
  file_check: null,
  change: null,
  rank: null,
  ...over,
});

const participant = (id: number, no: number, rank: number | null): TenderParticipant => ({
  ...sampleTenderCard.participants[0],
  package_id: id,
  no,
  final: rank === null ? null : { rank, to_lowest: { pct: "0.0", amount: null } },
});

const card = (cells: TenderCell[], participants = sampleTenderCard.participants): TenderCard => ({
  ...sampleTenderCard,
  participants,
  cells,
  verdict: { kind: "lowest", round_id: 3002, package_id: 1, ranked: 1, unranked: 0, second: null },
});

describe("ставки и вид по умолчанию", () => {
  it("одна известная ставка — «С НДС», КП без ставки не в счёт", () => {
    const one = card([cell(1, "20"), cell(2, "20.00"), cell(3, null)]);
    expect(knownRates(one)).toEqual(["20"]);
    expect(defaultVatView(one)).toBe("gross");
  });

  it("две ставки — «Без НДС», даже если они на разных этапах", () => {
    const two = card([cell(1, "20", { round_id: 3001 }), cell(1, "22")]);
    expect(knownRates(two)).toEqual(["20", "22"]);
    expect(defaultVatView(two)).toBe("net");
  });

  it("ни одной известной — «С НДС»: показаны итоги файлов", () => {
    expect(defaultVatView(card([cell(1, null)]))).toBe("gross");
  });
});

describe("порядок строк", () => {
  it("по месту, равные — по номеру; ниже КП без ставки, ниже без КП на этапе", () => {
    const rows = orderedRows(
      card(
        [
          cell(1, "20"),
          cell(2, "20"),
          cell(3, "20"),
          cell(4, null),
          cell(5, "20", { round_id: 3001 }),
          cell(6, "20", { estimate_id: null }),
        ],
        [
          participant(6, 6, null),
          participant(5, 5, null),
          participant(4, 4, null),
          participant(3, 3, 1),
          participant(2, 2, 2),
          participant(1, 1, 1),
        ],
      ),
    );

    expect(rows.ranked.map((p) => p.package_id)).toEqual([1, 3, 2]);
    expect(rows.unknownVat.map((p) => p.package_id)).toEqual([4]);
    expect(rows.absent.map((p) => p.package_id)).toEqual([5, 6]);
  });
});

describe("подпись равного места", () => {
  const tied = (shown: string | null, rank = 1) => ({ pct: "0.0", amount: { net: "0.00", shown }, rank });

  it("«Без НДС» — «та же цена»", () => {
    expect(tieLabel(tied("0.01"), "net")).toBe("та же цена");
  });

  it("«С НДС» — по показанной разнице", () => {
    expect(tieLabel(tied("0.00"), "gross")).toBe("та же цена");
    expect(tieLabel(tied("-0.00"), "gross")).toBe("та же цена");
    expect(tieLabel(tied("0.01"), "gross")).toBe("та же цена без НДС");
    expect(tieLabel(tied(null), "gross")).toBe("та же цена без НДС");
  });

  it("место ниже первого подписи не имеет", () => {
    expect(tieLabel(tied("0.00", 2), "gross")).toBeNull();
  });
});

describe("изменение между двумя КП", () => {
  const unit = cardUnit(["2000000000.00"]);
  const say = (pct: string | null, shown: string | null, view: "net" | "gross" = "gross") => {
    const change = describeChange(pct, { net: "-5000000.00", shown }, view, unit);
    return { ...change, text: change.text.replaceAll("\u00a0", " ") };
  };

  it("процент со знаком «минус» и запятой, цвет — по знаку", () => {
    expect(say("-5.2", null)).toMatchObject({ text: "−5,2 %", tone: "down", reason: null });
    expect(say("12.34", null)).toMatchObject({ text: "+12,3 %", tone: "up" });
  });

  it("то, что округлилось до нуля, — без знака и без цвета, в том числе «-0.0»", () => {
    for (const pct of ["0.0", "-0.0", "0.04", "-0.04"]) {
      expect(say(pct, null)).toMatchObject({ text: "0,0 %", tone: null });
    }
  });

  it("процента нет — рубли своего вида; в виде «Без НДС» берётся нетто", () => {
    expect(say(null, "-6000000.00")).toMatchObject({ text: "−6 млн ₽", tone: "down" });
    expect(say(null, "-6000000.00", "net")).toMatchObject({ text: "−5 млн ₽", tone: "down" });
  });

  it("ни процента, ни рублей — «—» с причиной", () => {
    const change = say(null, null);
    expect(change.text).toBe("—");
    expect(change.tone).toBeNull();
    expect(change.reason).toBe(
      "Процент не считается: сумма, с которой сравниваем, нулевая или отрицательная, а ставки НДС у этих КП разные",
    );
  });
});

describe("место по цене", () => {
  it("берётся из ячейки этапа, по умолчанию — последнего с КП; «из скольких» — число мест этапа", () => {
    expect(placeOf(richCard(), 501)).toEqual({ stageNo: 2, ranked: 3, rank: 3, hasOffer: true });
    expect(placeOf(richCard(), 501, 3001)).toEqual({ stageNo: 1, ranked: 3, rank: 2, hasOffer: true });
    expect(placeOf(richCard(), 503)).toMatchObject({ rank: null, hasOffer: true });
    expect(placeOf(richCard(), 504)).toMatchObject({ rank: null, hasOffer: false });
  });

  it("на клиенте не вычисляется: суммы говорят одно, а место — с сервера", () => {
    const card = richCard();
    card.cells = card.cells.map((c) => (c.round_id === 3002 && c.package_id === 501 ? { ...c, rank: 9 } : c));
    expect(placeOf(card, 501).rank).toBe(9);
  });

  it("этапы мест — с файлом и не позже последнего с КП", () => {
    const card = richCard();
    card.rounds = [...card.rounds, { ...card.rounds[1], id: 3003, stage_no: 3 }];
    expect(placeRounds(card).map((r) => r.id)).toEqual([3001, 3002]);
    card.cells = card.cells.filter((c) => c.round_id !== 3001);
    expect(placeRounds(card).map((r) => r.id)).toEqual([3002]);
  });
});
