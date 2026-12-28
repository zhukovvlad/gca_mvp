/**
 * Карточка для тестов компонентов: два этапа, суммы в миллиардах, все виды строк таблицы.
 * «Бета» дешевле всех на этапе 2, «Альфа» вторая, «Эпсилон» делит первое место с «Бетой»,
 * у «Гаммы» неизвестна ставка, «Дельта» на этап 2 не пришла.
 */
import { sampleTenderCard } from "@/test/fixtures";
import type { TenderCard, TenderCell, TenderParticipant, TenderRoundRow } from "@/types/domain";

export const NBSP = "\u00a0";
/** Текст узла без неразрывных пробелов — чтобы сверять суммы глазами. */
export const plain = (node: Element) => (node.textContent ?? "").replaceAll(NBSP, " ");

const money = (net: string, shown: string | null) => ({ net, shown });

function round(id: number, stageNo: number): TenderRoundRow {
  return {
    ...sampleTenderCard.rounds[0],
    id,
    stage_no: stageNo,
    label: null,
    held_on: null,
    current_job_id: 9000 + stageNo,
    baseline_total: null,
    baseline_total_including_vat: null,
    baseline_estimate_id: null,
    unallocated_pending_sections: 0,
  };
}

export function cell(
  roundId: number,
  packageId: number,
  offerId: number,
  net: string | null,
  shown: string,
  extra: Partial<TenderCell> = {},
): TenderCell {
  return {
    round_id: roundId,
    package_id: packageId,
    offer_id: offerId,
    estimate_id: offerId + 1000,
    total_including_vat: shown,
    kp_total: net === null ? null : money(net, shown),
    vat_rate: net === null ? null : "20",
    file_check: { state: "converged", delta: "0.00", reason: null },
    change: null,
    rank: null,
    ...extra,
  };
}

const empty = (roundId: number, packageId: number): TenderCell => ({
  ...cell(roundId, packageId, 0, null, "0"),
  offer_id: null,
  estimate_id: null,
  total_including_vat: null,
  file_check: null,
});

function participant(
  no: number,
  title: string,
  extra: Partial<TenderParticipant> = {},
): TenderParticipant {
  return {
    package_id: 500 + no,
    contractor_id: 20 + no,
    title,
    inn: `770000000${no}`,
    no,
    bargain: null,
    final: null,
    ...extra,
  };
}

const bargain = (pct: string | null, amount: ReturnType<typeof money> | null) => ({
  from_round_id: 3001,
  to_round_id: 3002,
  pct,
  amount,
  reason: null,
});

export function richCard(): TenderCard {
  return {
    ...sampleTenderCard,
    rounds: [round(3001, 1), round(3002, 2)],
    participants: [
      participant(1, "ООО Альфа", {
        bargain: bargain("-3.2", money("-575000000.00", "-690000000.00")),
        final: { rank: 3, to_lowest: { pct: "5.0", amount: money("850000000.00", "1020000000.00") } },
      }),
      participant(2, "ООО Бета", {
        bargain: bargain("0.0", money("0.00", "0.00")),
        final: { rank: 1, to_lowest: { pct: "0.0", amount: money("0.00", "0.00") } },
      }),
      participant(3, "ООО Гамма"),
      participant(4, "ООО Дельта"),
      participant(5, "ООО Эпсилон", {
        bargain: { from_round_id: null, to_round_id: null, pct: null, amount: null, reason: "single_offer" },
        final: { rank: 1, to_lowest: { pct: "0.0", amount: money("0.00", "0.00") } },
      }),
    ],
    cells: [
      cell(3001, 501, 7001, "17775000000.00", "21330000000.00", { rank: 2 }),
      cell(3001, 502, 7002, "17000000000.00", "20400000000.00", { rank: 1 }),
      cell(3001, 503, 7003, null, "22000000000.00"),
      cell(3001, 504, 7004, "18000000000.00", "21600000000.00", { rank: 3 }),
      empty(3001, 505),
      cell(3002, 501, 7011, "17200000000.00", "20640000000.00", {
        rank: 3,
        change: { from_round_id: 3001, pct: "-3.2", amount: money("-575000000.00", "-690000000.00") },
      }),
      cell(3002, 502, 7012, "16350000000.00", "19620000000.00", { rank: 1 }),
      cell(3002, 503, 7013, null, "22500000000.00"),
      empty(3002, 504),
      cell(3002, 505, 7015, "16350000000.00", "19620000000.00", { rank: 1 }),
    ],
    verdict: {
      kind: "lowest",
      round_id: 3002,
      package_id: 502,
      ranked: 3,
      unranked: 1,
      second: { package_id: 505, rank: 1, pct: "0.0", amount: money("0.00", "0.00") },
    },
  };
}
