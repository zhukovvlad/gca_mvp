import { toast } from "sonner";

import { cellOf, estimateCells, formatPctValue, placeOf } from "@/components/tenders/biddingModel";
import { Sum, Tag } from "@/components/tenders/cardParts";
import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDate } from "@/lib/format";
import type { MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { StageSummary, StageSummaryChange, TenderCard, TenderCell, TenderRoundRow } from "@/types/domain";

import * as copy from "./cellCopy";
import { pickAmount, printedView, type VatView } from "./moneyView";
import { signClass, signedAmount } from "./summaryModel";

/** Выбор участника и линия его этапов: что вошло в свод, а что осталось за ним. */

export function ParticipantSelect({
  card,
  packageId,
  onSelect,
}: {
  card: TenderCard;
  packageId: number;
  onSelect: (packageId: number) => void;
}) {
  const current = card.participants.find((p) => p.package_id === packageId);
  const items = card.participants.map((p) => {
    const enough = estimateCells(card, p.package_id).length >= 2;
    const name = card.award?.package_id === p.package_id ? copy.winnerName(p.title) : p.title;
    return { value: p.package_id, label: enough ? name : copy.singleKpName(p.title), disabled: !enough };
  });

  return (
    <span className="inline-flex items-center gap-2">
      {current && <ParticipantBadge no={current.no} place={placeOf(card, current.package_id)} />}
      <Select items={items} value={packageId} onValueChange={(next) => next !== null && onSelect(next as number)}>
        <SelectTrigger aria-label={copy.PARTICIPANT_LABEL} className="max-w-[360px] bg-surface text-base font-semibold">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} className="w-auto min-w-(--anchor-width)">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value} disabled={item.disabled} className="text-base">
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  );
}

function percentText(change: StageSummaryChange, view: VatView, previousStage: number) {
  if (change.kind === "percent" && change.pct !== null) {
    const pct = formatPctValue(change.pct);
    return (
      <>
        <span className={pct.tone ? signClass(pct.tone === "up" ? 1 : -1) : undefined}>{pct.text}</span>
        {copy.toStage("", previousStage)}
      </>
    );
  }
  if (change.reason === "unknown_vat_base") return copy.NOTHING_TO_COMPARE;
  const value = change.kind === "abs_only" ? pickAmount(change.amount, view) : null;
  if (value === null) return null;
  const amount = signedAmount(value);
  return <span className={signClass(amount.sign)}>{copy.withoutPct(amount.text)}</span>;
}

interface StageProps {
  round: TenderRoundRow;
  cell: TenderCell | undefined;
  checked: boolean;
  /** Порядковый номер среди отмеченных этапов; `-1` — не отмечен. */
  position: number;
  isLastChecked: boolean;
  isLast: boolean;
  summary: StageSummary | undefined;
  view: VatView;
  unit: MoneyUnit;
  onToggle: (offerId: number) => void;
}

function Stage({ round, cell, checked, position, isLastChecked, isLast, summary, view, unit, onToggle }: StageProps) {
  const offerId = cell?.offer_id ?? null;
  const usable = offerId !== null && cell?.estimate_id != null;
  const index = summary && checked ? summary.columns.findIndex((column) => column.offer_id === offerId) : -1;
  const total = index >= 0 ? summary!.total.cells[index] : undefined;

  // Сумма отмеченного этапа — из свода, остальных — из карточки.
  const pair = total ? (total.amount_unavailable_reason ? null : total.amount) : (cell?.kp_total ?? null);
  const value = pickAmount(pair, view);

  let sub = null;
  if (usable && !checked) sub = copy.NOT_IN_SUMMARY;
  else if (position === 0) sub = copy.COUNT_FROM_HERE;
  else if (total && index > 0) sub = percentText(total.change, view, summary!.columns[index - 1].stage_no);

  return (
    <li
      data-testid={`stage-${round.stage_no}`}
      data-selected={checked || undefined}
      className={cn("relative min-w-0 max-[1000px]:min-w-[150px]", isLast ? "min-w-[170px] flex-none" : "flex-1")}
    >
      <span aria-hidden className="relative mb-1 block h-5">
        {!isLast && <span className="absolute top-[7px] -right-2 left-2 h-1.5 bg-our" />}
        <span
          className={cn(
            "absolute rounded-full border-our bg-surface",
            isLastChecked ? "top-px size-[18px] border-[5px]" : "top-1 size-3 border-[3px]",
            !checked && "border-dotted",
          )}
        />
      </span>
      <div className="flex flex-wrap items-center gap-x-2">
        <Label className="flex items-center gap-2 text-base font-semibold text-fg">
          <Checkbox checked={checked} disabled={!usable} onCheckedChange={() => offerId !== null && onToggle(offerId)} />
          {copy.stageName(round.stage_no)}
        </Label>
        <span className="text-sm text-fg-secondary">
          {[round.held_on ? formatDate(round.held_on) : copy.noDate, round.label].filter(Boolean).join(" · ")}
        </span>
      </div>
      <span className="mt-1 block text-[22px] leading-tight font-semibold whitespace-nowrap">
        {offerId === null ? (
          <span className="text-base font-normal text-fg-tertiary">{copy.NO_OFFER}</span>
        ) : !usable ? (
          <Tag>{copy.NO_ESTIMATE}</Tag>
        ) : value === null ? (
          <Tag>{copy.NO_VAT_BASE}</Tag>
        ) : (
          <Sum amount={value} unit={unit} view={printedView(pair, view)} />
        )}
      </span>
      <span className="block text-sm text-fg-secondary">{sub}</span>
    </li>
  );
}

export function StageLine({
  card,
  packageId,
  selected,
  summary,
  view,
  unit,
  onChange,
}: {
  card: TenderCard;
  packageId: number;
  /** Отмеченные КП участника. */
  selected: number[];
  summary: StageSummary | undefined;
  view: VatView;
  unit: MoneyUnit;
  onChange: (offerIds: number[]) => void;
}) {
  const rounds = [...card.rounds].sort((a, b) => a.stage_no - b.stage_no);
  const stages = rounds.map((round) => ({ round, cell: cellOf(card, round.id, packageId) }));
  const chosen = stages
    .map((stage) => stage.cell?.offer_id)
    .filter((offerId): offerId is number => offerId != null && selected.includes(offerId));

  const toggle = (offerId: number) => {
    const removing = chosen.includes(offerId);
    // Свод из двух этапов не разбирается до одного: снять можно, только пока их не стало два.
    if (removing && chosen.length === 2) {
      toast(copy.NEEDS_TWO);
      return;
    }
    onChange(
      stages
        .map((stage) => stage.cell?.offer_id)
        .filter(
          (id): id is number => id != null && (id === offerId ? !removing : chosen.includes(id)),
        ),
    );
  };

  return (
    <ol aria-label={copy.TOTALS_LABEL} className="flex gap-x-2 max-[1000px]:overflow-x-auto">
      {stages.map(({ round, cell }, i) => {
        const position = cell?.offer_id != null ? chosen.indexOf(cell.offer_id) : -1;
        return (
          <Stage
            key={round.id}
            round={round}
            cell={cell}
            checked={position >= 0}
            position={position}
            isLastChecked={position >= 0 && position === chosen.length - 1}
            isLast={i === stages.length - 1}
            summary={summary}
            view={view}
            unit={unit}
            onToggle={toggle}
          />
        );
      })}
    </ol>
  );
}
