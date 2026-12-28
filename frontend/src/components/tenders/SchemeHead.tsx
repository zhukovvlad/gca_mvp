/** Ячейки первой строки шапки при схеме: её название слева и заголовок мест по этапам справа. */
import { TableCell } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { TenderCard } from "@/types/domain";

import { placeRounds, rankedCount } from "./biddingModel";
import { FIRST_COLUMN } from "./cardParts";
import { NAME_INSET, NAMES_FROM_STAGE_EDGE, PLACE_WIDTH } from "./schemeGeometry";
import * as copy from "./tenderCopy";

export function SchemeTitleCell({ ourLine, net }: { ourLine: boolean; net: boolean }) {
  return (
    <TableCell
      className={cn(
        "px-2.5 pt-[9px] pb-1 text-left align-top text-sm font-normal whitespace-normal text-fg-secondary max-[1340px]:px-[7px]",
        FIRST_COLUMN,
      )}
    >
      <b className="block text-base font-semibold text-fg">{copy.SCHEME_TITLE}</b>
      <span className="mt-1 block max-w-[36ch]">
        {copy.SCHEME_HINT}
        {ourLine && ` ${copy.SCHEME_OUR_HINT}`}
      </span>
      {net && (
        <span className="mt-1 block max-w-[36ch]">
          <b className="font-semibold">{copy.SCHEME_NET_LEAD}</b> {copy.SCHEME_NET_WHY}
        </span>
      )}
    </TableCell>
  );
}

/** `nameWidth` — `null`, когда мест справа нет: ячейка остаётся пустой. */
export function PlacesHeadCell({ card, span, nameWidth }: { card: TenderCard; span: number; nameWidth: number | null }) {
  const rounds = placeRounds(card);
  return (
    <TableCell colSpan={span} data-testid="places-head" className="relative p-0">
      {nameWidth !== null && (
        <div
          className="absolute bottom-1 text-center text-sm leading-[1.3] text-fg-secondary"
          style={{ left: NAMES_FROM_STAGE_EDGE + NAME_INSET + nameWidth + NAME_INSET }}
        >
          <b className="mb-[3px] block font-semibold text-fg">{copy.PLACES_HEAD}</b>
          <span className="flex">
            {rounds.map((round) => (
              <span key={round.id} className="block whitespace-nowrap" style={{ width: PLACE_WIDTH }}>
                <span className="block">{copy.stageTitle(round.stage_no)}</span>
                <span className="block">{copy.placesOf(rankedCount(card, round.id))}</span>
              </span>
            ))}
          </span>
        </div>
      )}
    </TableCell>
  );
}
