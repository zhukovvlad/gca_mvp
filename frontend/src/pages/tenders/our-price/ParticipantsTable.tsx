import { Link } from "react-router-dom";

import { ContractLine } from "@/components/ui-domain/ContractLine";
import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, MoneyPair, OurPriceParticipant, OurPriceRound, VolumeVerdict } from "@/types/domain";

import { participantPlace } from "./participantPlace";
import { breakdownGroups, shareOf, stripParts, stripShareMode } from "./breakdownModel";
import { formatMoney, formatPct, formatPrice, formatShort, pick, type VatView } from "./money";
import {
  BREAKDOWN_COPY,
  CHEAPEST_LABEL,
  comparedWithSections,
  contractsCount,
  contractsWithContractor,
  DETAIL_LINK_LABEL,
  EMPTY_REASON_LABEL,
  emptyReasonOf,
  freshestCaption,
  freshestCoverageNote,
  kpFileSentLink,
  linesCount,
  linesWords,
  lineStationsNote,
  MIXED_RATES_NET_ACTION,
  MIXED_RATES_SINGLE_ACTION,
  MIXED_RATES_WARNING,
  NO_CONTRACTS_WITH_CONTRACTOR,
  ON_THIS_AREA,
  OURS_NO_CLASS,
  oursRowTitle,
  PARTICIPANT_COLUMNS,
  PCT_NO_BASE,
  VOLUME_CARD,
  VOLUME_PER_SQM_REFERENCE,
} from "./ourPriceCopy";
import { commonVatCaption, commonView, participantVatCaption } from "./ourPriceScreen";
import { pctSign, verdictOf } from "./verdictModel";
import { VatBaseDialog } from "./VatBaseDialog";
import { coverageText, hasCorrections, volumeVerdictKind } from "./volumeVerdictModel";

export interface ParticipantsTableProps {
  round: OurPriceRound;
  view: VatView;
  /** Единая ставка показанного ответа: ею подписаны суммы при «Единой». */
  singleRate?: string | null;
  /** Адрес разбора участника. */
  offerHref: (offerId: number) => string;
  /** Действия предупреждения о разных ставках участников. */
  onNet?: () => void;
  onSingle?: () => void;
}

const HEAD_CLASS =
  "h-auto px-2 py-2.5 text-right align-bottom text-sm leading-[1.3] font-medium whitespace-normal text-fg-secondary max-[1340px]:px-[7px]";
const CELL_CLASS = "px-2 py-[9px] text-right align-middle max-[1340px]:px-[7px]";
const SUB_CLASS = "block text-sm font-normal whitespace-normal text-fg-secondary";
const TONE_TEXT = { up: "text-delta-up", down: "text-delta-down" } as const;

/** Сумма с полной величиной в подсказке; пустая — прочерк. */
function Money({ value, plus, sum, className }: { value: Decimal | null; plus?: boolean; sum?: boolean; className?: string }) {
  if (value === null) return <span className="text-fg-tertiary">—</span>;
  return (
    <span className={cn("whitespace-nowrap", className)} title={formatMoney(value)}>
      {formatShort(value, { plus, sum })}
    </span>
  );
}

/**
 * «N % суммы КП» у несравнимого — по тому же правилу долей, что на экране одного КП: без положительной
 * суммы КП, при отрицательных частях и корректировках долей нет.
 */
function shareCaption({ totals, volume_verdict: verdict }: OurPriceParticipant): string | null {
  const kp = totals?.kp_total ?? null;
  if (totals === null || kp === null || (verdict != null && hasCorrections(verdict))) return null;
  const groups = breakdownGroups(totals);
  if (stripShareMode(kp, stripParts(totals, groups), groups).kind !== "shares") return null;
  return BREAKDOWN_COPY.shareOfKp(shareOf(totals.not_comparable.total, kp));
}

/** ₽/м², которые печатают: при оценке по объёмам неположительная сумма — прочерк. */
function printedPerSqm(participant: OurPriceParticipant, byVolume: boolean): MoneyPair | null {
  const pair = participant.per_sqm;
  return pair !== null && byVolume && pctSign(pair.net) <= 0 ? null : pair;
}

/**
 * «Дешевле всех» — по нетто: ₽/м², а без площади — сумма КП. Участник без базы НДС не участвует, при оценке
 * по объёмам не участвует и неположительная сумма.
 */
function cheapestIds(participants: OurPriceParticipant[], byVolume: boolean): Set<number> {
  const bySqm = participants.some((p) => p.per_sqm !== null);
  const values = participants.flatMap((p) => {
    if (p.state === "unknown_vat_base") return [];
    const net = (bySqm ? p.per_sqm : (p.totals?.kp_total ?? null))?.net ?? null;
    if (net === null || (byVolume && pctSign(net) <= 0)) return [];
    return [{ id: p.offer_id, net }];
  });
  const best = values.reduce<Decimal | null>(
    (min, v) => (min === null || compareDecimalStrings(v.net, min) === -1 ? v.net : min),
    null
  );
  return new Set(values.filter((v) => compareDecimalStrings(v.net, best as Decimal) === 0).map((v) => v.id));
}

/** Общая ось линий: все наши договоры и КП всех участников, нетто. */
function axisDomain(round: OurPriceRound): { min: Decimal; max: Decimal } {
  const values = [
    ...round.history.per_sqm.map((row) => row.net),
    ...round.participants.flatMap((p) => (p.per_sqm === null ? [] : [p.per_sqm.net])),
    ...(round.ours_class === null ? [] : [round.ours_class.per_sqm.net]),
  ];
  const pick1 = (better: -1 | 1) =>
    values.reduce((best, v) => (compareDecimalStrings(v, best) === better ? v : best), values[0] ?? "0");
  return { min: pick1(-1), max: pick1(1) };
}

/** Отклонение по объёмам и доля сравнённого — две колонки строки участника. */
function VolumeCells({ verdict }: { verdict: VolumeVerdict | null }) {
  if (verdict === null) {
    return (
      <>
        <TableCell className={CELL_CLASS}>—</TableCell>
        <TableCell className={CELL_CLASS}>—</TableCell>
      </>
    );
  }
  const kind = volumeVerdictKind(verdict);
  const pct = kind === "above" || kind === "below" || kind === "level" ? (verdict.pct as string) : null;
  const tone = verdictOf(pct, null).tone;
  return (
    <>
      <TableCell className={cn(CELL_CLASS, "whitespace-normal")}>
        {pct !== null ? (
          <b data-testid="participant-volume-pct" className={cn("text-[17px] font-semibold whitespace-nowrap", tone && TONE_TEXT[tone])}>
            {formatPct(pct)}
          </b>
        ) : (
          <span className="text-fg-secondary">{VOLUME_CARD[kind as "low" | "nothing" | "no_works"]}</span>
        )}
      </TableCell>
      <TableCell className={CELL_CLASS}>
        {verdict.coverage_pct === null ? "—" : coverageText(verdict.coverage_pct, verdict.amount)}
      </TableCell>
    </>
  );
}

/** Процент и сумма к медиане наших договоров класса на эту площадь. */
function Difference({ participant, view }: { participant: OurPriceParticipant; view: VatView }) {
  const pct = participant.class_median_pct;
  const amount = pick(participant.to_class_median, view);
  if (pct === null && amount === null) {
    return <span className="text-fg-secondary">{participant.class_median_per_sqm === null ? OURS_NO_CLASS : "—"}</span>;
  }
  const verdict = verdictOf(pct, amount);
  const big = cn("block text-[17px] font-semibold whitespace-nowrap", verdict.tone && TONE_TEXT[verdict.tone]);
  return (
    <div title={pct === null ? PCT_NO_BASE : undefined}>
      {pct !== null ? (
        <b data-testid="participant-pct" className={big}>
          {formatPct(pct)}
        </b>
      ) : (
        <b className={big}>
          <Money value={amount} plus />
        </b>
      )}
      <span className={SUB_CLASS}>
        {verdict.word === "на уровне" && `${verdict.word}, `}
        {pct === null ? verdict.word : amount !== null && <Money value={amount} plus />}
      </span>
    </div>
  );
}

/**
 * Таблица участников этапа: сумма КП, ₽/м², линия «наш договор класса → КП», разница и отклонения по строкам.
 * Первой строкой — наш договор класса (медиана, если их несколько). При оценке по объёмам вместо линии и
 * разницы — отклонение сравнимых работ и доля сравнённого, строки наших договоров нет.
 */
export function ParticipantsTable({ round, view, singleRate = null, offerHref, onNet, onSingle }: ParticipantsTableProps) {
  const byVolume = round.tender.price_basis === "volume";
  const { participants, ours_class: ours, history } = round;
  const cheapest = cheapestIds(participants, byVolume);
  const domain = axisDomain(round);
  const oursView = commonView(history.shown_rate, view, singleRate);
  const classId = round.tender.rate_class.id;
  const contracts = history.per_sqm.flatMap((row) => {
    const contract = history.contracts.find((c) => c.id === row.contract_id);
    return contract === undefined ? [] : [{ contract, row, same: contract.rate_class.id === classId }];
  });
  const classContracts = contracts.filter((c) => c.same);
  const mixedRates = view === "shown" && singleRate === null && history.shown_rate === null;
  // Колонки после «₽/м²»: линия и разница либо отклонение по объёмам и доля.
  const middle = 2;
  const columns = 8 + middle;

  const oursRow = !byVolume && (
    <TableRow data-testid="ours-row" className="bg-surface-sunken hover:bg-surface-sunken">
      <TableCell className={cn(CELL_CLASS, "max-w-[330px] pl-2 text-left whitespace-normal")}>
        <b className="font-semibold">{oursRowTitle(ours?.contracts ?? 0)}</b>
        <span className={SUB_CLASS}>
          {[
            ours === null
              ? null
              : ours.contracts === 1 && classContracts.length === 1
                ? `${classContracts[0].contract.object_title}, ${classContracts[0].contract.year}`
                : contractsCount(ours.contracts),
            ours?.whole == null ? null : ON_THIS_AREA,
          ]
            .filter(Boolean)
            .map((part) => `${part}, `)}
          <span className="whitespace-nowrap">{commonVatCaption(history.shown_rate, view, singleRate)}</span>
        </span>
      </TableCell>
      <TableCell className={CELL_CLASS}>
        <b className="text-[17px] font-medium">
          <Money value={pick(ours?.whole ?? null, oursView)} sum />
        </b>
      </TableCell>
      <TableCell data-testid="ours-per-sqm" className={CELL_CLASS}>
        {ours === null ? "—" : formatPrice(pick(ours.per_sqm, oursView) as Decimal)}
      </TableCell>
      <TableCell className={cn(CELL_CLASS, "px-4")}>
        {contracts.length > 0 && (
          <ContractLine
            stations={contracts.map(({ contract, row, same }) => ({
              id: contract.id,
              net: row.net,
              same,
              label: `${contract.object_title}, ${contract.year}: ${formatPrice(row.net)} ₽/м² без НДС`,
            }))}
            rings={[]}
            domain={domain}
            median={null}
            text={lineStationsNote(contracts.length)}
          />
        )}
      </TableCell>
      <TableCell className={CELL_CLASS} />
      <TableCell colSpan={columns - 5} className={cn(CELL_CLASS, "text-left whitespace-normal text-fg-secondary")}>
        {ours === null ? OURS_NO_CLASS : lineStationsNote(contracts.length)}
      </TableCell>
    </TableRow>
  );

  function row(participant: OurPriceParticipant) {
    const { no } = participant;
    const emptyReason = emptyReasonOf(participant);
    // Без площади работы всё равно сравнены: вместо ₽/м² — прочерк, строка не гаснет.
    const reason = byVolume && emptyReason === "no_area" ? null : emptyReason;
    const stopped = reason === "no_estimate" || reason === "unknown_vat_base";
    const perSqm = pick(printedPerSqm(participant, byVolume), view);
    const totals = participant.totals;
    const href = participant.estimate_id === null ? null : offerHref(participant.offer_id);
    const isCheapest = cheapest.has(participant.offer_id);
    const median = participant.class_median_per_sqm?.net ?? ours?.per_sqm.net ?? null;
    const coverage = totals === null ? null : freshestCoverageNote(totals);
    const over = pick(totals?.over_lowest ?? null, view);
    const fresh = pick(totals?.over_freshest ?? null, view);
    const notComparableShare = shareCaption(participant);
    return (
      <TableRow
        key={participant.offer_id}
        data-testid={`participant-${participant.offer_id}`}
        data-reason={reason ?? undefined}
      >
        <TableCell className={cn(CELL_CLASS, "text-left whitespace-normal")}>
          <span className="flex items-center gap-[9px]">
            <ParticipantBadge no={no} place={participantPlace(participants, participant, round.round.stage_no)} />
            <span className="max-w-[215px] min-w-0 max-[1340px]:max-w-[150px]">
              <b className="font-semibold break-words">{participant.contractor.title}</b>
              <span className={SUB_CLASS}>
                {participant.ours_with_contractor > 0
                  ? contractsWithContractor(participant.ours_with_contractor)
                  : NO_CONTRACTS_WITH_CONTRACTOR}
                {participant.state !== "no_estimate" && (
                  <>
                    , <span className="whitespace-nowrap">{participantVatCaption(participant, view, singleRate)}</span>
                  </>
                )}
              </span>
              {(totals?.compared_sections ?? 0) > 0 && (
                <span data-testid="participant-compared" className={SUB_CLASS}>
                  {comparedWithSections(linesCount(totals?.comparable_lines ?? 0), totals?.compared_sections ?? 0)}
                </span>
              )}
            </span>
          </span>
        </TableCell>

        {stopped ? (
          <TableCell colSpan={columns - 2} className={cn(CELL_CLASS, "text-left whitespace-normal text-fg-secondary")}>
            <span className="flex flex-wrap items-center gap-3">
              {EMPTY_REASON_LABEL[reason]}
              {reason === "unknown_vat_base" && participant.estimate_id !== null && (
                <VatBaseDialog estimateId={participant.estimate_id} tenderId={round.tender.id} roundId={round.round.id} />
              )}
            </span>
          </TableCell>
        ) : (
          <>
            <TableCell data-testid="participant-sum" className={CELL_CLASS}>
              <b className="text-[17px] font-medium">
                <Money value={pick(totals?.kp_total ?? null, view)} sum />
              </b>
              {isCheapest && <span className="block text-sm font-semibold text-key-fg">{CHEAPEST_LABEL}</span>}
            </TableCell>
            <TableCell data-testid="participant-per-sqm" className={cn(CELL_CLASS, "whitespace-nowrap")}>
              {perSqm === null ? "—" : <span title={formatMoney(perSqm)}>{formatPrice(perSqm)}</span>}
            </TableCell>
            {byVolume ? (
              <VolumeCells verdict={participant.volume_verdict ?? null} />
            ) : reason === "no_area" ? (
              <TableCell colSpan={middle} className={cn(CELL_CLASS, "text-left whitespace-normal text-fg-secondary")}>
                {EMPTY_REASON_LABEL.no_area}
              </TableCell>
            ) : (
              <>
                <TableCell className={cn(CELL_CLASS, "px-4")}>
                  {participant.per_sqm !== null && (
                    <ContractLine
                      stations={[]}
                      rings={[{ no, net: participant.per_sqm.net, label: participant.contractor.title }]}
                      domain={domain}
                      median={median}
                      text={`${participant.contractor.title}: КП ${perSqm === null ? "—" : formatPrice(perSqm)} ₽/м²${
                        ours === null ? "" : `, наш договор класса ${formatPrice(pick(ours.per_sqm, view) ?? ours.per_sqm.net)} ₽/м²`
                      }`}
                    />
                  )}
                </TableCell>
                <TableCell data-testid="participant-difference" className={CELL_CLASS}>
                  <Difference participant={participant} view={view} />
                </TableCell>
              </>
            )}
            <TableCell data-testid="participant-over" className={CELL_CLASS}>
              <b className="block font-semibold text-delta-up">
                <Money value={over} plus />
              </b>
              <span data-testid="participant-fresh" className={cn(SUB_CLASS, "whitespace-nowrap")}>
                {fresh === null ? freshestCaption("—") : <>к свежим <Money value={fresh} plus className="text-delta-up" /></>}
              </span>
              {coverage !== null && (
                <span data-testid="freshest-coverage" className={SUB_CLASS}>
                  {coverage}
                </span>
              )}
            </TableCell>
            <TableCell data-testid="participant-below" className={CELL_CLASS}>
              {totals === null || totals.below_lines === 0 ? (
                <span className="text-fg-tertiary">{linesWords(0)}</span>
              ) : (
                <>
                  <b className="block font-semibold text-delta-down">
                    <Money value={pick(totals.below, view)} />
                  </b>
                  <span className={SUB_CLASS}>{linesWords(totals.below_lines)}</span>
                </>
              )}
            </TableCell>
            <TableCell data-testid="participant-mismatch" className={CELL_CLASS}>
              {totals === null ? "—" : linesWords(totals.unit_mismatch_lines)}
            </TableCell>
            <TableCell data-testid="participant-not-comparable" className={CELL_CLASS}>
              <Money value={pick(totals?.not_comparable.total ?? null, view)} />
              {notComparableShare !== null && <span className={SUB_CLASS}>{notComparableShare}</span>}
            </TableCell>
          </>
        )}

        <TableCell className={CELL_CLASS}>
          {href !== null && (
            <Link
              to={href}
              className={cn(
                buttonVariants({ variant: isCheapest ? "default" : "outline" }),
                isCheapest && "hover:bg-action-hover",
                "max-[1340px]:px-2"
              )}
            >
              {DETAIL_LINK_LABEL}
            </Link>
          )}
          {participant.state === "no_estimate" && participant.sent_files_count > 0 && (
            <Link
              to={`/tenders/${round.tender.id}/rounds/${round.round.id}/our-price/offers/${participant.offer_id}/file`}
              className={buttonVariants({ variant: "outline" })}
            >
              {kpFileSentLink(participant.sent_files_count)}
            </Link>
          )}
        </TableCell>
      </TableRow>
    );
  }

  return (
    <section className="overflow-hidden rounded-lg border border-border-subtle bg-surface">
      <Table data-testid="participants" className="text-base">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={cn(HEAD_CLASS, "text-left")}>{PARTICIPANT_COLUMNS.participant}</TableHead>
            <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.sum}</TableHead>
            <TableHead className={HEAD_CLASS}>
              {byVolume ? VOLUME_PER_SQM_REFERENCE : PARTICIPANT_COLUMNS.perSqm}
            </TableHead>
            {byVolume ? (
              <>
                <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.verdict}</TableHead>
                <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.coverage}</TableHead>
              </>
            ) : (
              <>
                <TableHead className={cn(HEAD_CLASS, "w-1/4 px-4 text-left")}>{PARTICIPANT_COLUMNS.line}</TableHead>
                <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.difference}</TableHead>
              </>
            )}
            <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.overLowest}</TableHead>
            <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.below}</TableHead>
            <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.unitMismatch}</TableHead>
            <TableHead className={HEAD_CLASS}>{PARTICIPANT_COLUMNS.notComparable}</TableHead>
            <TableHead className={HEAD_CLASS}>
              <span className="sr-only">{PARTICIPANT_COLUMNS.actions}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {oursRow}
          {participants.map(row)}
        </TableBody>
      </Table>
      {mixedRates && (
        <div data-testid="mixed-rates" className="flex flex-wrap items-center gap-3 border-t border-border-subtle bg-warning-soft px-4 py-2.5 text-sm">
          <span>{MIXED_RATES_WARNING}</span>
          <Button type="button" variant="outline" size="sm" onClick={onNet}>
            {MIXED_RATES_NET_ACTION}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onSingle}>
            {MIXED_RATES_SINGLE_ACTION}
          </Button>
        </div>
      )}
    </section>
  );
}
