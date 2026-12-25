import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { Decimal, MoneyPair, OurPriceParticipant, PriceBasis, VolumeVerdict } from "@/types/domain";

import { VatBaseDialog } from "./VatBaseDialog";
import { formatBelow, formatMoney, pick, type VatView } from "./money";
import {
  CARD_LABEL,
  CHEAPEST_PER_SQM_LABEL,
  comparedWithSections,
  contractsWithContractor,
  DETAIL_LINK_LABEL,
  EMPTY_REASON_LABEL,
  emptyReasonOf,
  freshestCoverageNote,
  kpFileSentLink,
  linesCount,
  medianCaption,
  PER_SQM_UNIT,
  sectionPct,
  VAT_NET_LABEL,
  VAT_UNKNOWN_LABEL,
  vatShownLabel,
  VOLUME_CARD,
  VOLUME_CHEAPEST,
  VOLUME_PER_SQM_UNIT,
  volumeCompared,
} from "./ourPriceCopy";
import { pctSign, SIGN_TEXT_CLASS } from "./verdictModel";
import { coverageText, volumeVerdictKind } from "./volumeVerdictModel";

export interface ParticipantCardProps {
  participant: OurPriceParticipant;
  view: VatView;
  /** Единая ставка показанного ответа: подпись карточки при `single`. */
  singleRate?: string | null;
  /** Основание цены тендера; без него — как `area`. */
  priceBasis?: PriceBasis;
  /** Минимальный ₽/м² среди участников этапа — решает страница по нетто. */
  cheapest: boolean;
  /** Адрес разбора; `null` — разбирать нечего (КП не загружено). */
  href: string | null;
  tenderId: number;
  roundId: number;
}

function vatCaption(participant: OurPriceParticipant, view: VatView, singleRate: string | null): string {
  if (participant.vat_rate === null) return VAT_UNKNOWN_LABEL;
  if (view === "net") return VAT_NET_LABEL;
  return vatShownLabel(singleRate ?? participant.vat_rate);
}

function Row({
  label,
  value,
  tone,
  note,
}: {
  label: string;
  value: string;
  tone?: "dear" | "cheap";
  /** Подпись под строкой: покрытие самых свежих (спека лестницы аналогов §2.12). */
  note?: string | null;
}) {
  return (
    <>
      <dt className="text-fg-secondary">{label}</dt>
      <dd
        className={cn(
          "text-right tabular-nums",
          tone === "dear" && "text-delta-up",
          tone === "cheap" && "text-delta-down"
        )}
      >
        {value}
      </dd>
      {note != null && (
        <dd data-testid="freshest-coverage" className="col-span-2 -mt-0.5 text-[0.6875rem] text-fg-secondary">
          {note}
        </dd>
      )}
    </>
  );
}

/** Верх карточки при оценке по объёмам: отклонение сравнимых работ и доля сравнённого. */
function VolumeHeadline({ verdict }: { verdict: VolumeVerdict }) {
  const kind = volumeVerdictKind(verdict);
  if (kind === "no_works") return <p className="text-xs text-fg-secondary">{VOLUME_CARD.no_works}</p>;
  const compared = volumeCompared(coverageText(verdict.coverage_pct as string, verdict.amount));
  if (kind === "nothing" || kind === "low") {
    return (
      <p className="text-xs text-fg-secondary">
        {VOLUME_CARD[kind]}, {compared}
      </p>
    );
  }
  const pct = verdict.pct as string;
  const sign = pctSign(pct);
  return (
    <p>
      <span
        data-testid="card-volume-pct"
        className={cn("text-lg font-semibold whitespace-nowrap tabular-nums", SIGN_TEXT_CLASS[sign])}
      >
        {sectionPct(pct)}
      </span>{" "}
      <small className="text-xs text-fg-secondary">
        {VOLUME_CARD.toMedian}, {compared}
      </small>
    </p>
  );
}

/**
 * Карточка участника экрана этапа (спека 4а §2.13): ₽/м² и отклонение от медианы
 * наших договоров класса, суммы «выше самых низких и самых свежих / ниже самой низкой / разные
 * единицы / не с чем сравнить» и вход в разбор. Числа выбирает `pick`.
 * При оценке по объёмам сначала отклонение по объёмам, ₽/м² ниже и без площади карточка не гаснет.
 */
export function ParticipantCard({
  participant,
  view,
  singleRate = null,
  priceBasis = "area",
  cheapest,
  href,
  tenderId,
  roundId,
}: ParticipantCardProps) {
  const byVolume = priceBasis === "volume";
  const emptyReason = emptyReasonOf(participant);
  // Без площади работы всё равно сравнены: вместо ₽/м² — прочерк.
  const reason = byVolume && emptyReason === "no_area" ? null : emptyReason;
  const perSqm =
    byVolume && participant.per_sqm !== null && pctSign(participant.per_sqm.net) <= 0
      ? null
      : pick(participant.per_sqm, view);
  const totals = participant.totals;
  const money = (pair: MoneyPair | null, format: (v: Decimal) => string = formatMoney): string => {
    const value: Decimal | null = pick(pair, view);
    return value === null ? "—" : format(value);
  };
  return (
    <Card
      data-testid={`card-${participant.offer_id}`}
      data-reason={reason ?? undefined}
      size="sm"
    >
      <CardHeader>
        <CardTitle className="flex flex-wrap items-baseline justify-between gap-2">
          <span>{participant.contractor.title}</span>
          {!byVolume && cheapest && <Badge variant="secondary">{CHEAPEST_PER_SQM_LABEL}</Badge>}
        </CardTitle>
        {participant.state !== "no_estimate" && (
          <p className="text-xs text-fg-secondary">{vatCaption(participant, view, singleRate)}</p>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {reason !== null ? (
          <>
            <p className="text-fg-secondary">{EMPTY_REASON_LABEL[reason]}</p>
            {reason === "unknown_vat_base" && participant.estimate_id !== null && (
              <VatBaseDialog estimateId={participant.estimate_id} tenderId={tenderId} roundId={roundId} />
            )}
          </>
        ) : (
          <>
            {byVolume && participant.volume_verdict != null && (
              <VolumeHeadline verdict={participant.volume_verdict} />
            )}
            <p>
              <span className="text-xl tabular-nums">
                {perSqm === null ? "—" : formatMoney(perSqm, "")}
              </span>
              <span className="text-xs text-fg-secondary">
                {" "}
                {byVolume ? VOLUME_PER_SQM_UNIT : PER_SQM_UNIT}
                {byVolume && cheapest && `, ${VOLUME_CHEAPEST}`}
              </span>
              {participant.class_median_pct !== null && (
                <span
                  className={cn(
                    "ml-2 tabular-nums text-xs",
                    participant.class_median_pct.startsWith("-") ? "text-delta-down" : "text-delta-up"
                  )}
                >
                  {medianCaption(participant.class_median_pct)}
                </span>
              )}
            </p>
            {totals !== null && (
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                <Row label={CARD_LABEL.overLowest} value={money(totals.over_lowest)} tone="dear" />
                <Row
                  label={CARD_LABEL.overFreshest}
                  value={money(totals.over_freshest)}
                  tone="dear"
                  note={freshestCoverageNote(totals)}
                />
                <Row
                  label={CARD_LABEL.below}
                  value={`${money(totals.below, formatBelow)} · ${linesCount(totals.below_lines)}`}
                  tone="cheap"
                />
                <Row label={CARD_LABEL.unitMismatch} value={linesCount(totals.unit_mismatch_lines)} />
                <Row label={CARD_LABEL.notComparable} value={money(totals.not_comparable.total)} />
              </dl>
            )}
            {(totals?.compared_sections ?? 0) > 0 && (
              <p data-testid="card-compared" className="text-xs text-fg-secondary">
                {comparedWithSections(linesCount(totals?.comparable_lines ?? 0), totals?.compared_sections ?? 0)}
              </p>
            )}
          </>
        )}
        {participant.ours_with_contractor > 0 && (
          <Badge variant="outline">{contractsWithContractor(participant.ours_with_contractor)}</Badge>
        )}
        {participant.state === "no_estimate" && participant.sent_files_count > 0 && (
          <div>
            <Link
              to={`/tenders/${tenderId}/rounds/${roundId}/our-price/offers/${participant.offer_id}/file`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {kpFileSentLink(participant.sent_files_count)}
            </Link>
          </div>
        )}
        {href !== null && (
          <div>
            <Link to={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
              {DETAIL_LINK_LABEL}
            </Link>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
