import type { StagePlace } from "@/components/ui-domain/stagePlace";
import type { OurPriceParticipantState } from "@/types/domain";

interface StageParticipant {
  rank: number | null;
  state: OurPriceParticipantState;
}

/** Место участника для кружка; `participants` — все участники этапа. */
export function participantPlace(
  participants: StageParticipant[],
  participant: StageParticipant,
  stageNo: number
): StagePlace {
  return {
    stageNo,
    ranked: participants.filter((item) => item.rank !== null).length,
    rank: participant.rank,
    hasOffer: participant.state !== "no_estimate",
  };
}
