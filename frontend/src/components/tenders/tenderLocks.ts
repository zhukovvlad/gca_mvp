/**
 * Запреты действий карточки и их причины — из отметок победителя. Сервер проверяет всё сам; экран
 * называет отказ заранее. Закрытая отметка («договор не заключён») запрещает удаление навсегда,
 * поэтому её причина важнее действующей: снятие отметки не поможет.
 */
import type { TenderCard, TenderRoundRow } from "@/types/domain";

import { LOCK } from "./tenderCopy";

export type TenderAction =
  | "add_round"
  | "replace_file"
  | "delete_round"
  | "delete_participant"
  | "delete_tender"
  | "award";

export interface TenderActionTarget {
  roundId?: number;
  packageId?: number;
}

const finalRound = (card: TenderCard): TenderRoundRow | undefined =>
  card.rounds.reduce<TenderRoundRow | undefined>(
    (last, round) => (last === undefined || round.stage_no > last.stage_no ? round : last),
    undefined,
  );

export function lockReason(card: TenderCard, action: TenderAction, target: TenderActionTarget = {}): string | null {
  const { award } = card;
  const signed = award !== null && award.contract !== null;
  const closed = card.award_history.filter((event) => event.kind === "not_concluded");
  const activeRound = award !== null && award.round_id === target.roundId;
  const closedRound = closed.some((event) => event.round_id === target.roundId);

  switch (action) {
    case "add_round":
      return award === null ? null : signed ? LOCK.newRoundSigned : LOCK.newRound;
    case "replace_file":
      if (activeRound) return LOCK.replaceActive;
      return closedRound ? LOCK.replaceClosed : null;
    case "delete_round":
      if (closedRound) return LOCK.history;
      if (!activeRound) return null;
      return signed ? LOCK.roundSigned : LOCK.roundMarked;
    case "delete_participant":
      if (closed.some((event) => event.package_id === target.packageId)) return LOCK.history;
      if (award === null || award.package_id !== target.packageId) return null;
      return signed ? LOCK.participantSigned : LOCK.participantMarked;
    case "delete_tender":
      return signed ? LOCK.tenderSigned : null;
    case "award": {
      if (award !== null) return LOCK.awarded;
      const final = finalRound(card);
      const offered = card.cells.some(
        (cell) =>
          cell.round_id === final?.id &&
          cell.package_id === target.packageId &&
          cell.offer_id !== null &&
          cell.estimate_id !== null,
      );
      return offered ? null : LOCK.notFinal;
    }
  }
}
