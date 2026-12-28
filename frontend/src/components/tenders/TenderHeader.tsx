import { Link } from "react-router-dom";
import { ArrowRight, Download, Plus } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { OUR_PRICE_ENTRY_NO_ESTIMATES } from "@/pages/tenders/our-price/ourPriceCopy";
import { useTenderChangesExport } from "@/services/queries";
import type { TenderCard } from "@/types/domain";

import { hasEstimates, rankedRound } from "./biddingModel";
import { HeaderButton, MENU_CLASS, MenuAction, MenuTrigger } from "./cardParts";
import * as copy from "./tenderCopy";
import { lockReason } from "./tenderLocks";

export interface TenderHeaderProps {
  card: TenderCard;
  isAdmin: boolean;
  onNewRound: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export function TenderHeader({ card, isAdmin, onNewRound, onEdit, onDelete }: TenderHeaderProps) {
  const changes = useTenderChangesExport();
  const rounds = card.rounds.length;
  const comparable = rounds > 1 && card.cells.some((c) => c.estimate_id !== null);
  const last = rankedRound(card);
  const workType = card.work_type?.title;
  const newRoundLock = lockReason(card, "add_round");
  const objectLine = [card.rate_class_title, card.object_address].filter(Boolean).join(", ");

  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4 pt-1.5 pb-4">
      <div className="grid min-w-0 flex-[1_1_420px] gap-[3px] max-[700px]:basis-full">
        <h1 className="text-3xl font-semibold text-fg tracking-[-0.01em] text-balance">{card.object_title}</h1>
        <p className="max-w-[80ch] text-[16px] text-fg">
          <b className="font-semibold">{card.tender_number}</b> · {card.title}
        </p>
        <p className="text-sm text-fg-secondary">
          {workType && workType !== card.title ? `${copy.workTypeLine(workType)} · ` : ""}
          <Link to={`/objects/${card.object_id}`} className="underline underline-offset-2 hover:text-fg">
            {objectLine}
          </Link>
        </p>
        {card.notes && <p className="text-sm text-fg-secondary">{copy.notesLine(card.notes)}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-[3px] max-[700px]:w-full">
        {rounds > 0 && (
          <HeaderButton
            variant="outline"
            reason={comparable ? null : copy.CHANGES_EXPORT_NEEDS}
            disabled={changes.isPending}
            onClick={() => changes.mutate({ tenderId: card.id, tenderNumber: card.tender_number })}
          >
            <Download aria-hidden />
            {changes.isPending ? copy.CHANGES_EXPORT_PENDING : copy.CHANGES_EXPORT}
          </HeaderButton>
        )}
        {isAdmin && rounds > 0 && (
          <HeaderButton variant="outline" reason={newRoundLock} onClick={onNewRound}>
            <Plus aria-hidden />
            {copy.NEW_ROUND}
          </HeaderButton>
        )}
        {last &&
          (hasEstimates(card, last.id) ? (
            <Link
              to={`/tenders/${card.id}/rounds/${last.id}/our-price`}
              className={cn(buttonVariants(), "rounded-md px-3 text-base")}
            >
              {copy.roundAgainstOurs(last.stage_no)}
              <ArrowRight aria-hidden />
            </Link>
          ) : (
            <HeaderButton reason={OUR_PRICE_ENTRY_NO_ESTIMATES}>
              {copy.roundAgainstOurs(last.stage_no)}
              <ArrowRight aria-hidden />
            </HeaderButton>
          ))}
        {isAdmin && (
          <DropdownMenu>
            <MenuTrigger label={copy.TENDER_MENU} />
            <DropdownMenuContent align="end" className={MENU_CLASS}>
              <MenuAction label={copy.EDIT_TENDER} onClick={onEdit} />
              {newRoundLock !== null && <MenuAction label={copy.NEW_ROUND} reason={newRoundLock} />}
              <DropdownMenuSeparator />
              <MenuAction
                label={copy.DELETE_TENDER}
                reason={lockReason(card, "delete_tender")}
                danger
                onClick={onDelete}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
