import { useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, TriangleAlert } from "lucide-react";

import { isRunning } from "@/components/imports/jobStatus";
import { AwardDialog } from "@/components/tenders/AwardDialog";
import { ParticipantDeleteDialog } from "@/components/tenders/ParticipantDeleteDialog";
import { RoundDeleteDialog } from "@/components/tenders/RoundDeleteDialog";
import { triggerLabel } from "@/components/unallocated/roundUnallocatedCopy";
import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import { Skeleton } from "@/components/ui-domain/Skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCurrentUser } from "@/hooks/useAuth";
import { formatDate, formatDecimalMoney, roundDecimal } from "@/lib/format";
import { formatNumberInUnit, deltaUnit, formatInUnit, type MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import { OUR_PRICE_ENTRY_NO_ESTIMATES } from "@/pages/tenders/our-price/ourPriceCopy";
import { useAwardWinner } from "@/services/queries";
import type { Decimal, TenderCard, TenderCell, TenderOurClass, TenderParticipant, TenderRoundRow } from "@/types/domain";

import {
  cellOf,
  describeChange,
  estimateCells,
  exactMoney,
  formatPctValue,
  hasEstimates,
  knownRates,
  orderedRows,
  pickView,
  placeOf,
  rankedRound,
  stageRates,
  tieLabel,
  TONE_CLASS,
  type VatView,
} from "./biddingModel";
import {
  ChangeValue,
  ExactTip,
  FIRST_COLUMN,
  MENU_CLASS,
  MenuAction,
  MenuTrigger,
  Sum,
  Tag,
  Unit,
  SEGMENT_CLASS,
  SEGMENTS_CLASS,
} from "./cardParts";
import { PlacesHeadCell, SchemeTitleCell } from "./SchemeHead";
import * as copy from "./tenderCopy";
import { lockReason } from "./tenderLocks";
import { useSchemeColumns } from "./useSchemeColumns";

/** Что таблица сообщает схеме: кого выделить и сколько места под именами справа. */
export interface SchemeHover {
  /** Участник под курсором, а без него — в строке с фокусом. */
  packageId: number | null;
  /** Закреплённый щелчком по схеме. */
  pinned: number | null;
  onHover: (packageId: number | null) => void;
  /** Повторный вызов с тем же участником снимает закрепление. */
  onPin: (packageId: number) => void;
  /** Ширина самого длинного имени, когда справа есть места по этапам; иначе `null`. */
  nameColumn: number | null;
}

export interface BiddingTableProps {
  card: TenderCard;
  view: VatView;
  onViewChange: (view: VatView) => void;
  unit: MoneyUnit;
  our: TenderOurClass | undefined;
  ourFailed: boolean;
  onRetryOur: () => void;
  /** Этап, файл которого открыт ниже таблицы. */
  selectedRoundId: number | undefined;
  onSelectRound: (roundId: number) => void;
  onOpenFile: (roundId: number) => void;
  onOpenUnallocated: (roundId: number) => void;
  /** Выбор для свода: предложения ровно одного участника. */
  selectedOfferIds: ReadonlySet<number>;
  onToggleOffer: (offerId: number) => void;
  onSelectParticipant: (packageId: number) => void;
  onClearSelection: () => void;
  /** Строка схемы торга над суммами; получает число столбцов правее участника и наведение. */
  schemeRow?: (columns: number, hover: SchemeHover) => ReactNode;
  /** Без обработчика кнопки схемы нет: при одном этапе показывать нечего. */
  onToggleScheme?: () => void;
}

const HEAD =
  "h-auto border-b border-border-subtle px-2.5 pt-[9px] pb-[9px] text-right align-top text-sm leading-[1.3] font-medium whitespace-normal text-fg-secondary max-[1340px]:px-[7px]";
const CELL =
  "border-b border-border-subtle px-2.5 py-[9px] text-right align-middle whitespace-nowrap max-[1340px]:px-[7px] max-[1340px]:py-2 [&:has([role=checkbox])]:pr-2.5 max-[1340px]:[&:has([role=checkbox])]:pr-[7px]";
const SUB = "block text-sm font-normal whitespace-normal text-fg-secondary";
const FIN = "bg-section-header";
/** Над схемой у шапки нет нижней черты: вертикали станций продолжаются в строку схемы. */
const HEAD_SCHEME = "border-b-0 pb-1";

const BEST = "rounded-[3px] bg-key px-1.5 py-px font-semibold whitespace-nowrap text-key-fg";

export function BiddingTable(props: BiddingTableProps) {
  const {
    card,
    view,
    onViewChange,
    unit,
    our,
    ourFailed,
    onRetryOur,
    selectedRoundId,
    onSelectRound,
    onOpenFile,
    onOpenUnallocated,
    selectedOfferIds,
    onToggleOffer,
    onSelectParticipant,
    onClearSelection,
    schemeRow,
    onToggleScheme,
  } = props;
  const withScheme = schemeRow !== undefined;
  const [hover, setHover] = useState<{ packageId: number; from: "row" | "scheme" } | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const [pinnedCard, setPinnedCard] = useState(card.id);
  if (pinnedCard !== card.id) {
    setPinnedCard(card.id);
    setPinned(null);
  }
  const frame = useRef<HTMLDivElement>(null);
  const widths = useSchemeColumns(frame, card, our, withScheme);
  const schemeHover: SchemeHover = {
    packageId: hover?.packageId ?? focused,
    pinned,
    onHover: (packageId) => setHover(packageId === null ? null : { packageId, from: "scheme" }),
    onPin: (packageId) => setPinned((previous) => (previous === packageId ? null : packageId)),
    nameColumn: widths?.places ? widths.nameWidth : null,
  };
  const { data: user } = useCurrentUser();
  const isAdmin = user?.role === "admin";
  const navigate = useNavigate();
  const award = useAwardWinner(card.id);
  const [toAward, setToAward] = useState<TenderParticipant | null>(null);
  const [participantToDelete, setParticipantToDelete] = useState<TenderParticipant | null>(null);
  const [roundToDelete, setRoundToDelete] = useState<TenderRoundRow | null>(null);

  const rounds = card.rounds;
  const final = rankedRound(card);
  const rows = orderedRows(card);
  const rates = knownRates(card);
  const gross = view === "gross";
  /** Ставки разные, а вид «С НДС»: то, что сравнивается между КП, берётся без налога. */
  const netOnly = gross && rates.length > 1;
  const showOur = our === undefined || our.reason === null;
  const columns = rounds.length + 2 + (showOur ? 1 : 0) + 1;
  const hasBaseline = rounds.some((r) => r.baseline_total !== null || r.baseline_total_including_vat !== null);
  const canPick = card.participants.some((p) => estimateCells(card, p.package_id).length > 1);

  const picked = card.cells.filter((c) => c.offer_id !== null && selectedOfferIds.has(c.offer_id));
  const pickedParticipant = card.participants.find((p) => p.package_id === picked[0]?.package_id);
  const pickedStages = rounds
    .filter((r) => picked.some((c) => c.round_id === r.id))
    .map((r) => r.stage_no)
    .sort((a, b) => a - b);

  const offerHref = (roundId: number, offerId: number) =>
    `/tenders/${card.id}/rounds/${roundId}/our-price/offers/${offerId}`;

  function summaryHref(offerIds: Iterable<number>) {
    const params = new URLSearchParams();
    [...offerIds].sort((a, b) => a - b).forEach((id) => params.append("offers", String(id)));
    return `/tenders/${card.id}/summary?${params.toString()}`;
  }

  function stageTag(round: TenderRoundRow) {
    const status = round.latest_job?.status;
    if (status !== undefined && isRunning(status)) return <Tag>{copy.UPLOADING_TAG}</Tag>;
    if (status === "error") {
      return (
        <Tag tone="warn">
          <TriangleAlert aria-hidden className="size-3.5" />
          {copy.REJECTED_TAG}
        </Tag>
      );
    }
    if (round.current_job_id === null && !hasEstimates(card, round.id)) return <Tag>{copy.NO_FILE_TAG}</Tag>;
    const pending = round.unallocated_pending_sections ?? 0;
    if (pending === 0) return null;
    return (
      <Button
        type="button"
        variant="ghost"
        data-testid={`unallocated-trigger-${round.id}`}
        className="h-auto gap-1 rounded-md bg-warning-soft px-[7px] py-px text-left text-sm font-medium whitespace-normal text-warning-text hover:bg-warning-soft hover:text-warning-text hover:underline dark:hover:bg-warning-soft"
        onClick={() => onOpenUnallocated(round.id)}
      >
        <TriangleAlert aria-hidden className="size-3.5" />
        {triggerLabel(pending)}
      </Button>
    );
  }

  function stageHead(round: TenderRoundRow, index: number) {
    const isFinal = round.id === final?.id;
    const roundRates = stageRates(card, round.id);
    const loaded = hasEstimates(card, round.id);
    const noEstimates = loaded
      ? null
      : round.current_job_id === null
        ? copy.FILE_NOT_LOADED
        : OUR_PRICE_ENTRY_NO_ESTIMATES;
    return (
      <TableHead key={round.id} className={cn(HEAD, isFinal && FIN, withScheme && HEAD_SCHEME)}>
        <span
          aria-hidden
          className={cn(
            "relative -mx-2.5 mb-1 block h-[18px] before:absolute before:inset-x-0 before:top-[7px] before:h-1 before:bg-line-track before:content-[''] max-[1340px]:-mx-[7px]",
            index === 0 && "before:left-auto before:w-[39px]",
            index === rounds.length - 1 && "before:right-7",
            (rounds.length === 1 || withScheme) && "before:hidden",
            withScheme && "mt-1",
          )}
        >
          <span
            data-station={round.id}
            className={cn(
              "absolute rounded-full border-our bg-surface",
              isFinal ? "top-0 right-[19px] size-[18px] border-[5px]" : "top-[3px] right-[22px] size-3 border-[3px]",
              !loaded && "border-dotted",
            )}
          />
        </span>
        <span className="-mr-1.5 inline-flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            aria-pressed={round.id === selectedRoundId}
            title={copy.SHOW_STAGE_FILE}
            onClick={() => onSelectRound(round.id)}
            className="h-auto rounded-md px-[7px] py-[3px] text-base font-semibold text-fg aria-pressed:bg-key aria-pressed:text-key-fg dark:aria-pressed:hover:bg-key"
          >
            {copy.stageTitle(round.stage_no)}
          </Button>
          <DropdownMenu>
            <MenuTrigger label={copy.stageMenu(round.stage_no)} className="size-[26px]" />
            <DropdownMenuContent align="end" className={MENU_CLASS}>
              <MenuAction
                label={copy.STAGE_AGAINST_OURS}
                reason={noEstimates}
                render={<Link to={`/tenders/${card.id}/rounds/${round.id}/our-price`} />}
              />
              <MenuAction
                label={copy.STAGE_UNALLOCATED}
                reason={round.unallocated_pending_sections === null ? copy.FILE_NOT_LOADED : null}
                onClick={() => onOpenUnallocated(round.id)}
              />
              <MenuAction
                label={copy.STAGE_FILE}
                reason={round.current_job_id === null && !loaded && !round.latest_job ? copy.FILE_NOT_LOADED : null}
                onClick={() => onOpenFile(round.id)}
              />
              {isAdmin && (
                <>
                  <DropdownMenuSeparator />
                  <MenuAction
                    label={copy.STAGE_REPLACE}
                    reason={
                      lockReason(card, "replace_file", { roundId: round.id }) ??
                      (round.current_job_id === null && !loaded ? copy.NOTHING_TO_REPLACE : null)
                    }
                    onClick={() => onOpenFile(round.id)}
                  />
                  <MenuAction
                    label={copy.STAGE_DELETE}
                    reason={lockReason(card, "delete_round", { roundId: round.id })}
                    danger
                    onClick={() => setRoundToDelete(round)}
                  />
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
        <span className={SUB}>
          {round.held_on && formatDate(round.held_on)}
          {netOnly && roundRates.length === 1 && `, ${copy.stageRate(roundRates[0])}`}
          {round.label && <span className="block">{round.label}</span>}
        </span>
        <span className="mt-1 block empty:hidden">{stageTag(round)}</span>
      </TableHead>
    );
  }

  function participantHead() {
    return (
      <TableHead scope="col" className={cn(HEAD, "align-bottom", FIRST_COLUMN)}>
        {copy.PARTICIPANT_HEAD}
        {final && <span className={SUB}>{copy.participantPlaceSub(final.stage_no)}</span>}
        {/* Под схемой вид НДС называют заголовки этапов, без неё — только эта подпись. */}
        {!withScheme && <span className={SUB}>{copy.participantHeadSub(gross)}</span>}
      </TableHead>
    );
  }

  function totalHeads() {
    return (
      <>
        <TableHead scope="col" className={cn(HEAD, "border-l border-l-border-default align-bottom")}>
          {copy.GAP_HEAD}
          {final && <span className={SUB}>{copy.onStage(final.stage_no)}</span>}
        </TableHead>
        <TableHead scope="col" className={cn(HEAD, "align-bottom")}>
          {copy.BARGAIN_HEAD}
          <span className={SUB}>{copy.BARGAIN_HEAD_SUB}</span>
        </TableHead>
        {showOur && (
          <TableHead scope="col" className={cn(HEAD, "align-bottom")}>
            {copy.OUR_HEAD}
            {final && <span className={SUB}>{copy.onStage(final.stage_no)}</span>}
          </TableHead>
        )}
        <TableHead scope="col" className={cn(HEAD, "w-11 align-bottom")}>
          <span className="sr-only">{copy.ACTIONS_HEAD}</span>
        </TableHead>
      </>
    );
  }

  /** Заголовки столбцов под схемой: над своими числами. */
  function columnHeadRow() {
    return (
      <TableRow data-testid="column-heads" className="border-0 hover:bg-transparent">
        {participantHead()}
        {rounds.map((round) => (
          <TableHead key={round.id} scope="col" className={cn(HEAD, "align-bottom", round.id === final?.id && FIN)}>
            {copy.stageTitle(round.stage_no)}
            <span className={SUB}>{copy.viewWord(gross)}</span>
          </TableHead>
        ))}
        {totalHeads()}
      </TableRow>
    );
  }

  function offerCell(participant: TenderParticipant, round: TenderRoundRow, several: boolean) {
    const cell = cellOf(card, round.id, participant.package_id);
    if (!cell || cell.offer_id === null) {
      return (
        <span title={copy.NOT_PARTICIPATED} className="text-fg-tertiary">
          —<span className="sr-only">{copy.NOT_PARTICIPATED}</span>
        </span>
      );
    }
    if (cell.estimate_id === null) return <Tag tone="warn">{copy.NO_ESTIMATE}</Tag>;

    const offerId = cell.offer_id;
    const roundRates = stageRates(card, round.id);
    return (
      <>
        <span className="inline-flex items-center gap-[5px] max-[1340px]:gap-0.5">
          {several && (
            <span
              title={copy.takeToSummary(round.stage_no)}
              className="grid size-[26px] place-items-center rounded-md hover:bg-key max-[1340px]:w-6"
            >
              <Checkbox
                aria-label={copy.takeToSummaryLabel(participant.title, round.stage_no)}
                checked={selectedOfferIds.has(offerId)}
                onCheckedChange={() => onToggleOffer(offerId)}
              />
            </span>
          )}
          {kpLink(participant, round, cell, offerId)}
        </span>
        {cell.change && (
          <span className={SUB}>
            <ChangeValue change={describeChange(cell.change.pct, cell.change.amount, view, unit)} />
          </span>
        )}
        {cell.kp_total === null && gross ? (
          <span className={cn(SUB, "text-warning-text")}>{copy.VAT_UNKNOWN}</span>
        ) : (
          gross &&
          roundRates.length > 1 &&
          cell.vat_rate !== null && <span className={SUB}>{copy.stageRate(cell.vat_rate)}</span>
        )}
        {cell.kp_total !== null && cell.file_check?.state === "diverged" && cell.total_including_vat !== null && (
          <span className={cn(SUB, "text-warning-text")}>
            <ExactTip exact={`${copy.IN_FILE_TITLE}. ${exactMoney(cell.total_including_vat, "gross")}`}>
              {copy.inFile(formatInUnit(cell.total_including_vat, unit))}
            </ExactTip>
          </span>
        )}
      </>
    );
  }

  function kpLink(participant: TenderParticipant, round: TenderRoundRow, cell: TenderCell, offerId: number) {
    const value = cell.kp_total ? pickView(cell.kp_total, view) : gross ? cell.total_including_vat : null;
    const isFinal = round.id === final?.id;
    const text =
      value !== null ? formatNumberInUnit(value, unit) : gross ? copy.TOTAL_UNAVAILABLE : copy.NO_VAT_BASE;
    const hint =
      cell.kp_total === null
        ? `${copy.NO_VAT_BASE_TITLE}${value === null ? "" : `. ${exactMoney(value)}`}`
        : `${exactMoney(value as Decimal, view)}. ${copy.OPEN_KP}`;
    return (
      <span className="whitespace-nowrap">
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to={offerHref(round.id, offerId)}
                aria-label={copy.openKpLabel(
                  participant.title,
                  round.stage_no,
                  value !== null ? formatInUnit(value, unit) : text,
                )}
              />
            }
            className={cn(
              "-mx-[5px] rounded-[3px] px-[5px] py-0.5 underline decoration-border-default underline-offset-[3px] hover:bg-key hover:text-key-fg hover:decoration-current",
              isFinal && value !== null && "text-[16px] font-semibold",
            )}
          >
            {text}
          </TooltipTrigger>
          <TooltipContent>{hint}</TooltipContent>
        </Tooltip>
        {value !== null && <Unit unit={unit} />}
      </span>
    );
  }

  function gapCell(participant: TenderParticipant) {
    const standing = participant.final;
    if (!standing || !final || !cellOf(card, final.id, participant.package_id)?.kp_total) return null;
    if (participant === rows.ranked[0]) return <b className={BEST}>{copy.LOWEST}</b>;
    const tie = tieLabel({ ...standing.to_lowest, rank: standing.rank }, view);
    if (tie !== null) return <b className="font-semibold">{tie}</b>;
    const change = describeChange(standing.to_lowest.pct, standing.to_lowest.amount, view, unit);
    return (
      <>
        <b className="font-semibold">
          <ChangeValue change={change} plain />
        </b>
        {standing.to_lowest.pct !== null && rublesLine(standing.to_lowest.amount && pickView(standing.to_lowest.amount, view))}
      </>
    );
  }

  /** Рубли под процентом; разные ставки в виде «С НДС» — прочерк с причиной. */
  function rublesLine(amount: Decimal | null) {
    if (amount === null) {
      return (
        <span className={SUB}>
          <ExactTip exact={copy.NO_GROSS_AMOUNT}>
            —<span className="sr-only">. {copy.NO_GROSS_AMOUNT}</span>
          </ExactTip>
        </span>
      );
    }
    return (
      <span className={SUB}>
        <ExactTip exact={formatDecimalMoney(amount).replace(/^-/, "−")}>
          {formatInUnit(amount, deltaUnit(amount, unit), { sign: true })}
        </ExactTip>
      </span>
    );
  }

  function bargainCell(participant: TenderParticipant) {
    const bargain = participant.bargain;
    if (!bargain) return null;
    if (bargain.reason !== null) {
      return (
        <span className="text-fg-tertiary">
          {bargain.reason === "single_offer" ? copy.SINGLE_OFFER : copy.NOT_COUNTABLE}
        </span>
      );
    }
    return (
      <>
        <b className="font-semibold">
          <ChangeValue change={describeChange(bargain.pct, bargain.amount, view, unit)} />
        </b>
        {bargain.pct !== null && rublesLine(bargain.amount && pickView(bargain.amount, view))}
      </>
    );
  }

  function ourPctCell(participant: TenderParticipant) {
    const cell = final && cellOf(card, final.id, participant.package_id);
    if (!cell?.kp_total) return null;
    if (our === undefined) return ourFailed ? null : <Skeleton className="inline-block h-[13px] w-[62px]" />;
    const entry = our.cells.find((c) => c.offer_id === cell.offer_id);
    if (!entry) return null;
    if (entry.pct === null) return <span className="text-fg-tertiary">—</span>;
    const pct = formatPctValue(entry.pct);
    return <b className={cn("font-semibold", pct.tone && TONE_CLASS[pct.tone])}>{pct.text}</b>;
  }

  function leaveRow(event: FocusEvent<HTMLTableRowElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
  }

  function participantRow(participant: TenderParticipant) {
    const won = card.award?.package_id === participant.package_id;
    const estimates = estimateCells(card, participant.package_id);
    const several = estimates.length > 1;
    const selectedRound = rounds.find((r) => r.id === selectedRoundId);
    const selectedCell = estimates.find((c) => c.round_id === selectedRoundId);
    const isPicked = pickedParticipant?.package_id === participant.package_id;
    const lit = hover?.from === "scheme" && hover.packageId === participant.package_id;
    const marked = lit || (withScheme && pinned === participant.package_id);
    const background = marked ? "bg-surface-hover" : won || isPicked ? "bg-accent-soft" : undefined;
    const cellClass = cn(CELL, "group-hover:bg-surface-hover");
    return (
      <TableRow
        key={participant.package_id}
        data-winner={won ? "true" : undefined}
        data-participant={participant.package_id}
        data-lit={lit ? "true" : undefined}
        data-pinned={withScheme && pinned === participant.package_id ? "true" : undefined}
        className="group border-0 hover:bg-transparent"
        onMouseEnter={withScheme ? () => setHover({ packageId: participant.package_id, from: "row" }) : undefined}
        onMouseLeave={withScheme ? () => setHover(null) : undefined}
        onFocus={withScheme ? () => setFocused(participant.package_id) : undefined}
        onBlur={withScheme ? leaveRow : undefined}
      >
        <TableCell className={cn(cellClass, FIRST_COLUMN, "whitespace-normal", background)}>
          <div className="flex items-start gap-2.5 text-left">
            <ParticipantBadge no={participant.no} place={placeOf(card, participant.package_id)} />
            <div>
              {several ? (
                <Button
                  type="button"
                  variant="ghost"
                  title={copy.SELECT_ALL_STAGES}
                  onClick={() => onSelectParticipant(participant.package_id)}
                  className="h-auto min-h-6 justify-start rounded-[3px] p-0 text-left text-base font-semibold whitespace-normal text-fg underline-offset-[3px] hover:bg-transparent hover:underline dark:hover:bg-transparent"
                >
                  {participant.title}
                </Button>
              ) : (
                <b className="font-semibold max-[700px]:break-words">{participant.title}</b>
              )}
              <span className={SUB}>
                {copy.inn(participant.inn)}{" "}
                {won && (
                  <Tag tone="key">
                    <Check aria-hidden className="size-3.5" />
                    {copy.WINNER_TAG}
                  </Tag>
                )}
              </span>
            </div>
          </div>
        </TableCell>
        {rounds.map((round) => (
          <TableCell key={round.id} className={cn(cellClass, round.id === final?.id && FIN, background)}>
            {offerCell(participant, round, several)}
          </TableCell>
        ))}
        <TableCell className={cn(cellClass, "border-l border-l-border-default", background)}>
          {gapCell(participant)}
        </TableCell>
        <TableCell className={cn(cellClass, background)}>{bargainCell(participant)}</TableCell>
        {showOur && <TableCell className={cn(cellClass, background)}>{ourPctCell(participant)}</TableCell>}
        <TableCell className={cn(cellClass, "w-11", background)}>
          <DropdownMenu>
            <MenuTrigger label={copy.participantMenu(participant.title)} />
            <DropdownMenuContent align="end" className={MENU_CLASS}>
              {selectedRound && selectedCell?.offer_id != null && (
                <MenuAction
                  label={copy.offerAgainstOurs(selectedRound.stage_no)}
                  render={<Link to={offerHref(selectedRound.id, selectedCell.offer_id)} />}
                />
              )}
              <MenuAction
                label={copy.SUMMARY_ALL}
                reason={several ? null : copy.SUMMARY_ALL_NEEDS}
                onClick={() => navigate(summaryHref(estimates.map((c) => c.offer_id as number)))}
              />
              {isAdmin && (
                <>
                  <DropdownMenuSeparator />
                  <MenuAction
                    label={copy.MARK_WINNER}
                    reason={lockReason(card, "award", { packageId: participant.package_id })}
                    onClick={() => setToAward(participant)}
                  />
                  <MenuAction
                    label={copy.DELETE_PARTICIPANT}
                    reason={lockReason(card, "delete_participant", { packageId: participant.package_id })}
                    danger
                    onClick={() => setParticipantToDelete(participant)}
                  />
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
    );
  }

  function groupRow(label: string) {
    return (
      <TableRow className="border-0 hover:bg-transparent">
        <TableCell
          colSpan={columns + 1}
          className="border-b border-border-subtle bg-section-header px-2.5 py-1.5 text-left text-sm text-fg-secondary"
        >
          {label}
        </TableCell>
      </TableRow>
    );
  }

  const ourCell = cn(CELL, "bg-surface-sunken");

  function ourRow() {
    if (!showOur) return null;
    return (
      <TableRow data-testid="our-row" className="border-0 hover:bg-transparent">
        <TableCell className={cn(ourCell, FIRST_COLUMN, "whitespace-normal max-[1000px]:bg-surface-sunken")}>
          <div className="flex items-start gap-2.5">
            <span aria-hidden className="m-[3px] size-[18px] flex-none rounded-full border-[5px] border-our bg-surface" />
            <div>
              <b className="font-semibold">{copy.OUR_ROW}</b>
              {our && our.area !== null && (
                <span className={SUB}>{copy.ourRowSub(our.contracts, formatArea(our.area))}</span>
              )}
              {our === undefined && ourFailed && (
                <span className={SUB}>
                  {copy.OUR_ROW_FAILED}{" "}
                  <Button type="button" variant="outline" size="xs" onClick={onRetryOur}>
                    {copy.RETRY}
                  </Button>
                </span>
              )}
            </div>
          </div>
        </TableCell>
        {rounds.map((round) => {
          const whole = our?.rounds.find((r) => r.round_id === round.id)?.whole;
          const net = netOnly || (whole !== undefined && gross && whole.shown === null);
          return (
            <TableCell key={round.id} className={ourCell}>
              {our === undefined && !ourFailed && (
                <>
                  <Skeleton className="inline-block h-[13px] w-[62px]" />
                  <span className="sr-only">{copy.OUR_LOADING}</span>
                </>
              )}
              {whole && (
                <>
                  <Sum amount={(net ? whole.net : pickView(whole, view)) as Decimal} unit={unit} view={net ? "net" : view} />
                  {net && <span className={SUB}>{copy.NET_SUFFIX}</span>}
                </>
              )}
            </TableCell>
          );
        })}
        <TableCell className={cn(ourCell, "border-l border-l-border-default")} />
        <TableCell className={ourCell} />
        <TableCell className={ourCell} />
        <TableCell className={ourCell} />
      </TableRow>
    );
  }

  function baselineRow() {
    if (!hasBaseline) return null;
    return (
      <TableRow data-testid="baseline-row" className="border-0 hover:bg-transparent">
        <TableCell className={cn(ourCell, FIRST_COLUMN, "whitespace-normal max-[1000px]:bg-surface-sunken")}>
          <div className="flex items-start gap-2.5">
            <span aria-hidden className="mx-1 my-[3px] size-4 flex-none rounded-md border-[3px] border-our bg-surface" />
            <div>
              <b className="font-semibold">{copy.BASELINE_ROW}</b>
              <span className={SUB}>{copy.BASELINE_ROW_SUB}</span>
            </div>
          </div>
        </TableCell>
        {rounds.map((round) => {
          const value = round.baseline_total
            ? pickView(round.baseline_total, view)
            : gross
              ? round.baseline_total_including_vat
              : null;
          return (
            <TableCell key={round.id} className={ourCell}>
              {value === null ? (
                <span className="text-fg-tertiary">
                  {round.baseline_total_including_vat !== null ? copy.NO_VAT_BASE : "—"}
                </span>
              ) : (
                <>
                  <Sum amount={value} unit={unit} view={round.baseline_total ? view : undefined} />
                  {!round.baseline_total && <span className={cn(SUB, "text-warning-text")}>{copy.VAT_UNKNOWN}</span>}
                </>
              )}
            </TableCell>
          );
        })}
        <TableCell className={cn(ourCell, "border-l border-l-border-default")} />
        <TableCell className={ourCell} />
        {showOur && <TableCell className={ourCell} />}
        <TableCell className={ourCell} />
      </TableRow>
    );
  }

  const count = selectedOfferIds.size;

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-[22px] pb-2.5">
        <h2 className="text-[19px] leading-tight font-semibold text-fg">{copy.TABLE_TITLE}</h2>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {onToggleScheme && (
            <Button
              type="button"
              variant="outline"
              aria-pressed={withScheme}
              onClick={onToggleScheme}
              className="rounded-md px-3 text-base"
            >
              {withScheme ? copy.SCHEME_HIDE : copy.SCHEME_SHOW}
            </Button>
          )}
          <ToggleGroup
            aria-label={copy.VAT_LABEL}
            spacing={0}
            value={[view]}
            onValueChange={(next) => next.length > 0 && onViewChange(next[0] as VatView)}
            className={SEGMENTS_CLASS}
          >
            {(["net", "gross"] as const).map((value) => (
              <ToggleGroupItem
                key={value}
                value={value}
                className={SEGMENT_CLASS}
              >
                {value === "net" ? copy.VAT_NET : copy.VAT_GROSS}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>

      {canPick && (
        <div className="mb-2 flex min-h-8 flex-wrap items-center justify-between gap-x-5 gap-y-1.5">
          <span role="status" className="text-fg-secondary">
            {count > 0 && pickedParticipant ? (
              <>
                <b className="font-semibold text-fg">{pickedParticipant.title}</b>: {copy.pickedStages(pickedStages)}
                {count < 2 && `. ${copy.PICK_ONE_MORE}`}
              </>
            ) : (
              copy.PICK_HINT
            )}
          </span>
          <span className="flex items-center gap-3.5">
            <Button
              type="button"
              variant="link"
              onClick={onClearSelection}
              className={cn("h-auto p-0 text-base text-fg underline", count === 0 && "invisible")}
            >
              {copy.PICK_CLEAR}
            </Button>
            {count >= 2 ? (
              <Link to={summaryHref(selectedOfferIds)} className={cn(buttonVariants({ variant: "outline" }), "rounded-md px-3 text-base")}>
                {copy.summaryButton(count)}
              </Link>
            ) : (
              <Button
                variant="outline"
                aria-disabled="true"
                aria-describedby="summary-needs"
                title={copy.SUMMARY_NEEDS}
                className="cursor-not-allowed rounded-md border-dashed bg-transparent px-3 text-base text-fg-tertiary hover:bg-transparent hover:text-fg-tertiary dark:hover:bg-transparent"
              >
                {copy.summaryButton(count)}
              </Button>
            )}
            <span id="summary-needs" className="sr-only">
              {copy.SUMMARY_NEEDS}
            </span>
          </span>
        </div>
      )}

      <div ref={frame} data-testid="scheme-frame" className="rounded-lg border border-border-subtle bg-surface">
        <Table className="text-base" style={widths ? { tableLayout: "fixed" } : undefined}>
          {widths && (
            <colgroup>
              <col style={{ width: widths.first }} />
              {rounds.map((round) => (
                <col key={round.id} style={{ width: widths.stage }} />
              ))}
              {widths.totals.map((width, i) => (
                <col key={i} style={{ width }} />
              ))}
              <col style={{ width: widths.actions }} />
            </colgroup>
          )}
          <TableHeader>
            <TableRow className="border-0 hover:bg-transparent">
              {withScheme ? (
                <SchemeTitleCell ourLine={our?.reason === null} net={netOnly} />
              ) : (
                participantHead()
              )}
              {rounds.map(stageHead)}
              {withScheme ? (
                <PlacesHeadCell card={card} span={columns - rounds.length} nameWidth={schemeHover.nameColumn} />
              ) : (
                totalHeads()
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {schemeRow?.(columns, schemeHover)}
            {withScheme && columnHeadRow()}
            {ourRow()}
            {baselineRow()}
            {rows.ranked.map(participantRow)}
            {rows.unknownVat.length > 0 && groupRow(copy.UNKNOWN_GROUP)}
            {rows.unknownVat.map(participantRow)}
            {rows.absent.length > 0 && final && groupRow(copy.absentGroup(final.stage_no))}
            {rows.absent.map(participantRow)}
          </TableBody>
        </Table>
      </div>

      <p className="max-w-[110ch] px-0.5 pt-2 text-sm text-fg-secondary">
        {rates.length > 1 && `${copy.mixedRatesNote(rates, gross, schemeRow !== undefined)} `}
        {our?.reason === "by_volume" && `${copy.BY_VOLUME_NOTE} `}
        {our?.reason === "no_contracts" && `${copy.NO_CONTRACTS_NOTE} `}
        {our?.reason === "no_area" && `${copy.NO_AREA_NOTE} `}
        {copy.OPEN_KP_HINT}
      </p>

      <AwardDialog
        card={card}
        participant={toAward}
        roundId={final?.id}
        view={view}
        unit={unit}
        pending={award.isPending}
        onConfirm={(offerId) => award.mutate(offerId, { onSuccess: () => setToAward(null) })}
        onOpenChange={() => setToAward(null)}
        returnFocus={(packageId) =>
          document.querySelector<HTMLElement>(`tr[data-participant="${packageId}"] [aria-haspopup="menu"]`)
        }
      />
      <RoundDeleteDialog tenderId={card.id} round={roundToDelete} onOpenChange={() => setRoundToDelete(null)} />
      <ParticipantDeleteDialog
        tenderId={card.id}
        participant={participantToDelete}
        onOpenChange={() => setParticipantToDelete(null)}
      />
    </section>
  );
}

/** Площадь целыми квадратными метрами, с разрядами. */
function formatArea(area: Decimal): string {
  return roundDecimal(area, 0).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
}
