/**
 * Карточка тендера под `sampleStageSummary`: тот же участник, четыре этапа (третий в свод не вошёл),
 * второй участник с одним КП и третий с двумя.
 */
import { sampleTenderCard } from "@/test/fixtures";
import type { TenderCard, TenderCell } from "@/types/domain";

export function summaryCell(
  roundId: number,
  packageId: number,
  offerId: number | null,
  patch: Partial<TenderCell> = {},
): TenderCell {
  return {
    round_id: roundId,
    package_id: packageId,
    offer_id: offerId,
    estimate_id: offerId === null ? null : offerId + 1000,
    total_including_vat: offerId === null ? null : "300000000.00",
    kp_total: offerId === null ? null : { net: "250000000.00", shown: "300000000.00" },
    vat_rate: offerId === null ? null : "20",
    file_check: null,
    change: null,
    // Суммы этапов равны или КП на этапе одно: у всех первое место.
    rank: offerId === null ? null : 1,
    ...patch,
  };
}

const round = (id: number, stage_no: number) => ({
  ...sampleTenderCard.rounds[1],
  id,
  stage_no,
  held_on: stage_no === 1 ? "2026-06-01" : null,
});

const participant = (package_id: number, no: number, title: string) => ({
  ...sampleTenderCard.participants[1],
  package_id,
  no,
  title,
});

export function summaryCard(): TenderCard {
  return {
    ...sampleTenderCard,
    rounds: [round(3001, 1), round(3002, 2), round(3003, 3), round(3004, 4)],
    participants: [
      participant(501, 1, "ООО Альфа"),
      participant(502, 2, "ООО Бета"),
      participant(503, 3, "ООО Гамма"),
    ],
    cells: [
      summaryCell(3001, 501, 7001),
      summaryCell(3002, 501, 7002),
      summaryCell(3003, 501, 7003, { kp_total: { net: "125.00", shown: "150.00" } }),
      summaryCell(3004, 501, 7004),
      summaryCell(3001, 502, 7101),
      summaryCell(3001, 503, 7201),
      summaryCell(3002, 503, 7202),
    ],
  };
}
