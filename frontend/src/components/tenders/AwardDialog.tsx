import { useState } from "react";

import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { MoneyUnit } from "@/lib/moneyUnit";
import type { TenderCard, TenderParticipant } from "@/types/domain";

import { cellOf, describeChange, exactMoney, pickView, placeOf, type VatView } from "./biddingModel";
import { ChangeValue } from "./cardParts";
import * as copy from "./tenderCopy";

export interface AwardDialogProps {
  card: TenderCard;
  /** `null` — окно закрыто. */
  participant: TenderParticipant | null;
  roundId: number | undefined;
  view: VatView;
  unit: MoneyUnit;
  pending: boolean;
  onConfirm: (offerId: number) => void;
  onOpenChange: (open: boolean) => void;
  /** Куда вернуть фокус: окно открывает пункт меню, а к закрытию его уже нет. */
  returnFocus: (packageId: number) => HTMLElement | null;
}

/** Подтверждение отметки: называет КП, его место по цене и последствия. */
export function AwardDialog({
  card,
  participant: chosen,
  roundId,
  view,
  unit,
  pending,
  onConfirm,
  onOpenChange,
  returnFocus,
}: AwardDialogProps) {
  // Пока окно закрывается, в нём остаётся прежний участник: закрытие идёт через `open`, и Base UI
  // возвращает фокус, а содержимое не пустеет на глазах.
  const [last, setLast] = useState(chosen);
  if (chosen !== null && chosen !== last) setLast(chosen);
  const participant = chosen ?? last;
  const round = card.rounds.find((r) => r.id === roundId);
  const cell = participant && round ? cellOf(card, round.id, participant.package_id) : undefined;
  if (!participant || !round || !cell || cell.offer_id === null) return null;

  const offerId = cell.offer_id;
  const kp = cell.kp_total;
  const value = kp ? pickView(kp, view) : view === "gross" ? cell.total_including_vat : null;
  const amount =
    value === null
      ? copy.awardAmountUnknown
      : kp
        ? exactMoney(value, view)
        : copy.awardFileAmount(exactMoney(value));
  const final = kp ? participant.final : null;

  return (
    <AlertDialog open={chosen !== null} onOpenChange={(open) => !open && onOpenChange(false)}>
      <AlertDialogContent finalFocus={() => returnFocus(participant.package_id) ?? true}>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.AWARD_TITLE}</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <div className="flex items-start gap-2.5 text-fg">
              <ParticipantBadge no={participant.no} place={placeOf(card, participant.package_id, roundId)} />
              <div>
                <b className="font-semibold">{participant.title}</b>
                <span className="block text-sm text-fg-secondary">
                  этап {round.stage_no}, {amount}
                </span>
              </div>
            </div>
            <p className="mt-2 text-fg-secondary">
              {final === null ? (
                copy.awardPlaceUnknown
              ) : final.rank > 1 ? (
                <>
                  {copy.awardPlace(final.rank, card.verdict?.ranked ?? 0)}
                  <ChangeValue change={describeChange(final.to_lowest.pct, final.to_lowest.amount, view, unit)} />
                  {copy.awardPlaceTail}
                </>
              ) : (
                copy.AWARD_LOWEST
              )}
            </p>
            <ul className="mt-2.5 list-disc pl-[18px]">
              {copy.awardConsequences(round.stage_no).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel render={<Button variant="outline">{copy.CANCEL}</Button>} />
          <AlertDialogAction
            render={
              <Button disabled={pending} onClick={() => onConfirm(offerId)}>
                {copy.AWARD_SUBMIT}
              </Button>
            }
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
