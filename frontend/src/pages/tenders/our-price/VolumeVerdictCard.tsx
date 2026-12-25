import { Card } from "@/components/ui/card";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, MoneyPair, OurPriceOffer, VolumePart } from "@/types/domain";

import { absDecimal, formatMoney, pick, type VatView } from "./money";
import {
  EMPTY_REASON_LABEL,
  emptyReasonOf,
  sectionPct,
  VERDICT_LABEL,
  VOLUME_BASE,
  VOLUME_COVERAGE_LEAD,
  VOLUME_COVERAGE_TAIL,
  VOLUME_HEADLINE,
  VOLUME_LEAD,
  VOLUME_NO_SHARE,
  VOLUME_NOTE_PER_SQM_LEAD,
  VOLUME_NOTE_PER_SQM_TAIL,
  VOLUME_NOTE_PRICES,
  VOLUME_PAIR,
  VOLUME_PART_LOW,
  VOLUME_PARTS_LOW_TITLE,
  VOLUME_PARTS_TITLE,
  volumeCorrections,
  volumePartContracts,
  volumeRestCaption,
  volumeRestTitle,
  volumeSingleContract,
} from "./ourPriceCopy";
import { TwoBar } from "./SectionKindRow";
import { formatCompact, formatWholeSigned, pctDigits, pctSign, SIGN_TEXT_CLASS, signMark } from "./verdictModel";
import { coverageText, hasCorrections, volumeVerdictKind } from "./volumeVerdictModel";

export interface VolumeVerdictCardProps {
  offer: OurPriceOffer;
  vat: VatView;
}

const DASH = "—";
const REASON = "max-w-[24ch] pb-1.5 text-[26px] leading-tight font-medium tracking-[-0.01em] text-fg-secondary";

/** Наибольшая по модулю разница частей — масштаб полос. */
function partsScale(parts: VolumePart[]): Decimal | null {
  return parts.reduce<Decimal | null>((best, part) => {
    if (part.difference === null) return best;
    const value = absDecimal(part.difference.net);
    return best === null || compareDecimalStrings(value, best) === 1 ? value : best;
  }, null);
}

function PartRow({ part, vat, scale }: { part: VolumePart; vat: VatView; scale: Decimal | null }) {
  const key = part.kind_id === null ? "rest" : String(part.kind_id);
  const amount = pick(part.amount, vat);
  const difference = pick(part.difference, vat);
  const net = part.difference?.net ?? null;
  const sign = net === null ? 0 : pctSign(net);
  const sum = amount === null ? DASH : formatCompact(amount);
  const caption =
    part.kind_id === null
      ? part.coverage_pct === null
        ? sum
        : `${sum}, ${volumeRestCaption(coverageText(part.coverage_pct, part.amount))}`
      : part.contracts === null
        ? sum
        : `${sum}, ${volumePartContracts(part.contracts)}`;
  return (
    <li
      data-testid={`volume-part-${key}`}
      className="grid grid-cols-[minmax(0,1.5fr)_minmax(70px,1fr)_64px_92px] items-center gap-3 border-t border-border-subtle py-1.5 text-[13px] max-sm:grid-cols-[minmax(0,1fr)_56px_84px]"
    >
      <span className="min-w-0">
        {part.kind_id === null ? volumeRestTitle(part.title, part.lines) : part.title}
        <small className="block text-[11.5px] text-fg-tertiary tabular-nums">{caption}</small>
      </span>
      <span className="min-w-0 max-sm:hidden [&>div]:w-full [&>div]:max-w-[150px]">
        <TwoBar
          testKey={`part-${key}`}
          above={sign > 0 ? net : null}
          below={sign < 0 ? net : null}
          scale={scale}
        />
      </span>
      <span
        className={cn(
          "text-right tabular-nums",
          part.pct === null ? "text-fg-secondary" : SIGN_TEXT_CLASS[pctSign(part.pct)]
        )}
      >
        {part.pct === null ? VOLUME_PART_LOW : sectionPct(part.pct)}
      </span>
      <span className="text-right whitespace-nowrap tabular-nums">
        {difference === null ? DASH : formatWholeSigned(difference)}
      </span>
    </li>
  );
}

function Figure({
  testId,
  label,
  pair,
  vat,
  format = formatCompact,
  className,
}: {
  testId: string;
  label: string;
  pair: MoneyPair | null;
  vat: VatView;
  format?: (value: Decimal) => string;
  className?: string;
}) {
  const value = pick(pair, vat);
  return (
    <div>
      <span className="block text-xs text-fg-secondary">{label}</span>
      <span data-testid={testId} className={cn("text-[22px] font-semibold tracking-[-0.01em] tabular-nums", className)}>
        {value === null ? DASH : format(value)}
      </span>
    </div>
  );
}

/**
 * Карточка вывода участника при оценке по объёмам: отклонение сравнимых работ от медианы наших договоров
 * на те же объёмы, три суммы, доля сравнённого и части, из которых сложилась разница. Деньги и проценты —
 * строки ответа.
 */
export function VolumeVerdictCard({ offer, vat }: VolumeVerdictCardProps) {
  const participant = offer.participants[0];
  const verdict = participant.volume_verdict ?? null;
  const kind = verdict === null ? null : volumeVerdictKind(verdict);
  const parts = participant.volume_parts ?? [];
  const compared = kind === "above" || kind === "below" || kind === "level" || kind === "low";

  let main;
  if (verdict === null || kind === null) {
    const reason = emptyReasonOf(participant);
    const label = reason === null ? DASH : EMPTY_REASON_LABEL[reason];
    main = (
      <span data-testid="verdict-reason" className={REASON}>
        {label.charAt(0).toUpperCase() + label.slice(1)}
      </span>
    );
  } else if (kind === "above" || kind === "below" || kind === "level") {
    const pct = verdict.pct as string;
    const sign = pctSign(pct);
    main = (
      <>
        <span
          data-testid="verdict-pct"
          data-sign={sign}
          className={cn(
            "text-[96px] leading-[0.9] font-semibold tracking-[-0.035em] tabular-nums max-sm:text-[64px]",
            SIGN_TEXT_CLASS[sign]
          )}
        >
          {signMark(sign)}
          {pctDigits(pct)}
          <span className="ml-1 text-[60px] tracking-[-0.01em] max-sm:text-[40px]">%</span>
        </span>
        <span className="flex flex-col gap-0.5 pb-1.5">
          <strong className="text-lg font-semibold">{VOLUME_HEADLINE[kind]}</strong>
          <span className="text-[13px] text-fg-secondary">{VOLUME_BASE}</span>
        </span>
      </>
    );
  } else {
    main = (
      <span data-testid="verdict-reason" className={REASON}>
        {VOLUME_HEADLINE[kind]}
      </span>
    );
  }

  // Тон разницы — по знаку вывода: «мало» и «на уровне» без цвета.
  const differenceTone = kind === "above" ? "text-delta-up" : kind === "below" ? "text-delta-down" : undefined;
  const single = verdict?.single_contract_pct ?? null;
  const negative = verdict === null || !hasCorrections(verdict) ? null : pick(verdict.negative, vat);
  const total = pick(participant.totals?.kp_total ?? null, vat);
  const perSqm = participant.per_sqm !== null && pctSign(participant.per_sqm.net) > 0 ? pick(participant.per_sqm, vat) : null;

  return (
    <Card
      role="region"
      aria-label={VERDICT_LABEL}
      data-testid="verdict-card"
      className="gap-[22px] rounded-2xl border border-border-subtle bg-surface px-7 pt-[26px] pb-6 ring-0 max-sm:min-w-0 max-sm:px-4"
    >
      <p className="m-0 text-[13px] text-fg-secondary">{VOLUME_LEAD}</p>
      <div data-testid="verdict-main" className="flex min-h-[100px] flex-wrap items-end gap-5 max-sm:min-h-0 max-sm:gap-x-4 max-sm:gap-y-2.5">
        {main}
      </div>
      {verdict !== null && compared && (
        <div data-testid="volume-pair" className="flex flex-wrap gap-x-8 gap-y-3 border-t border-border-subtle pt-[18px]">
          <Figure testId="volume-kp" label={VOLUME_PAIR.kp} pair={verdict.amount} vat={vat} />
          <Figure testId="volume-ours" label={VOLUME_PAIR.ours} pair={verdict.ours} vat={vat} className="text-fg-secondary" />
          <Figure
            testId="volume-difference"
            label={VOLUME_PAIR.difference}
            pair={verdict.difference}
            vat={vat}
            format={formatWholeSigned}
            className={differenceTone}
          />
        </div>
      )}
      {verdict !== null && (
        <p data-testid="volume-coverage" className="m-0 text-[13px] text-fg-secondary">
          {verdict.coverage_pct === null ? (
            VOLUME_NO_SHARE
          ) : (
            <>
              {VOLUME_COVERAGE_LEAD}{" "}
              <b className="font-semibold text-fg tabular-nums">{coverageText(verdict.coverage_pct, verdict.amount)}</b>{" "}
              {VOLUME_COVERAGE_TAIL}
            </>
          )}
          {single !== null && pctSign(single) !== 0 && ` ${volumeSingleContract(coverageText(single, null))}`}
          {negative !== null && total !== null && ` ${volumeCorrections(formatWholeSigned(negative), formatCompact(total))}`}
        </p>
      )}
      {compared && parts.length > 0 && (
        <div data-testid="volume-parts">
          <p className="mb-1 text-xs text-fg-tertiary">{kind === "low" ? VOLUME_PARTS_LOW_TITLE : VOLUME_PARTS_TITLE}</p>
          <ul className="m-0 list-none p-0">
            {parts.map((part) => (
              <PartRow key={part.kind_id ?? "rest"} part={part} vat={vat} scale={partsScale(parts)} />
            ))}
          </ul>
        </div>
      )}
      {verdict !== null && (
        <p data-testid="verdict-note" className="m-0 mt-auto max-w-[64ch] text-[13px] text-fg-secondary">
          {compared && `${VOLUME_NOTE_PRICES} `}
          {perSqm !== null && (
            <>
              {VOLUME_NOTE_PER_SQM_LEAD} <span className="whitespace-nowrap tabular-nums">{formatMoney(perSqm)}</span>{" "}
              {VOLUME_NOTE_PER_SQM_TAIL}
            </>
          )}
        </p>
      )}
    </Card>
  );
}
