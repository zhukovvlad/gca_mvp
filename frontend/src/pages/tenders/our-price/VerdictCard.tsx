import { ContractLine } from "@/components/ui-domain/ContractLine";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { placePoints, scaleRange } from "@/lib/scaleGeometry";
import { cn } from "@/lib/utils";
import type { OurPriceOffer } from "@/types/domain";

import { BigSum } from "./BigSum";
import { absDecimal, formatMoney, formatPct, formatPrice, formatShort, pick, type VatView } from "./money";
import {
  comparedWithSections,
  EMPTY_REASON_LABEL,
  lineKpLabel,
  lineMedianLabel,
  linesCount,
  lineStationsNote,
  noteOneContract,
  NOTE_NO_MEDIAN,
  NOTE_NO_PER_SQM,
  NOTE_WHOLE_LEAD,
  NOTE_WHOLE_UNAVAILABLE,
  noteWholeBase,
  noteWholeZero,
  RANK_TOGGLE,
  RANK_TOGGLE_OPEN,
  stationTitle,
  VERDICT_CHEAPER,
  VERDICT_DEARER,
  VERDICT_DIFFERENCE,
  VERDICT_LABEL,
  verdictLevelHeadline,
  verdictLevelNote,
  VERDICT_NO_CLASS,
  VERDICT_NO_HISTORY,
  VERDICT_NO_PCT,
  verdictPctBase,
  VERDICT_SUM_LABEL,
  verdictSumBase,
} from "./ourPriceCopy";
import {
  formatWholeSigned,
  historyPoints,
  pctSign,
  rankCounts,
  rankSegments,
  verdictKind,
  verdictOf,
  SIGN_TEXT_CLASS,
} from "./verdictModel";

export interface VerdictCardProps {
  offer: OurPriceOffer;
  vat: VatView;
  /** Таблица «Все договоры по цене» открыта: кнопка в карточке, сама таблица — на странице. */
  allOpen: boolean;
  onToggleAll: () => void;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const LABEL = "text-fg-secondary";

/** Подпись у линии держится в её границах: у краёв выравнивается по краю, а не по середине точки. */
function labelAnchor(x: number): string {
  return x < 15 ? "" : x > 85 ? "-translate-x-full" : "-translate-x-1/2";
}

/**
 * Вывод одного КП: «Сумма КП», «КП дороже на» с процентом к медиане наших договоров класса, линия договоров
 * с местом КП и строка ранга со входом в таблицу «Все договоры». Сочетания полей — `verdictKind`; процент и
 * сумма разницы — из ответа, на клиенте деньги не считаются.
 */
export function VerdictCard({ offer, vat, allOpen, onToggleAll }: VerdictCardProps) {
  const participant = offer.participants[0];
  const points = historyPoints(offer, vat);
  const kind = verdictKind(participant, points.length);
  const kp = pick(participant.per_sqm, vat);
  const classPoints = points.filter((p) => p.sameClass);
  const oneContract = classPoints.length === 1;
  const sum = pick(participant.totals?.kp_total ?? offer.total.amount, vat);
  const medianWhole = pick(participant.class_median_whole, vat);
  const difference = kind.kind === "no_per_sqm" ? null : pick(participant.to_class_median, vat);
  const verdict = verdictOf(kind.kind === "pct" ? kind.pct : null, difference);
  const level = verdict.word === "на уровне";
  const toneClass = verdict.tone === null ? undefined : verdict.tone === "up" ? "text-delta-up" : "text-delta-down";
  const whole = pick(offer.total.whole, vat);
  const lowestValue = pick(offer.total.ours_class_per_sqm?.min ?? null, vat);
  const lowest = lowestValue === null ? null : formatMoney(lowestValue, "");

  const counts = kp === null ? null : rankCounts(kp, points.map((p) => p.value));
  const rank = rankSegments(counts, points.length);

  let second;
  if (kind.kind === "no_per_sqm") {
    second = (
      <span data-testid="verdict-reason" className="max-w-[34ch] text-md text-fg-secondary">
        {kind.reason === null ? NOTE_NO_PER_SQM : capitalize(EMPTY_REASON_LABEL[kind.reason])}
      </span>
    );
  } else {
    const reason =
      kind.kind === "no_pct" ? (
        <span data-testid="verdict-no-pct" className={LABEL}>
          {VERDICT_NO_PCT}
        </span>
      ) : kind.kind === "no_median" ? (
        <span data-testid="verdict-no-median" className={LABEL}>
          {kind.why === "no_history" ? VERDICT_NO_HISTORY : VERDICT_NO_CLASS}
        </span>
      ) : null;
    second = (
      <>
        <span className={LABEL}>
          {level
            ? verdictLevelHeadline(oneContract)
            : verdict.word === "дороже"
              ? VERDICT_DEARER
              : verdict.word === "ниже"
                ? VERDICT_CHEAPER
                : VERDICT_DIFFERENCE}
        </span>
        {difference !== null && !level && (
          <span data-sign={verdict.sign} data-testid="verdict-difference-box">
            <BigSum
              testId="verdict-difference"
              value={verdict.tone === null ? difference : absDecimal(difference)}
              tone={toneClass}
              plus={verdict.tone === null}
            />
          </span>
        )}
        {kind.kind === "pct" && (
          <span>
            <b data-testid="verdict-pct" data-sign={verdict.sign} className={cn("font-medium", toneClass)}>
              {level && difference !== null
                ? verdictLevelNote(formatPct(kind.pct), formatWholeSigned(difference))
                : formatPct(kind.pct)}
            </b>{" "}
            {!level && (
              <span data-testid="verdict-base" className={LABEL}>
                {verdictPctBase(oneContract)}
              </span>
            )}
          </span>
        )}
        {reason}
      </>
    );
  }

  let note = null;
  if (kind.kind === "no_median") note = NOTE_NO_MEDIAN;
  // Причина без ₽/м² уже названа рядом с суммой; без причины эта же фраза стоит там сама.
  else if (kind.kind === "no_per_sqm") note = kind.reason === null ? null : NOTE_NO_PER_SQM;
  else {
    if (whole === null) note = NOTE_WHOLE_UNAVAILABLE;
    else if (!oneContract) {
      const wholeSign = pctSign(whole);
      note =
        wholeSign === 0 ? (
          noteWholeZero(lowest, oneContract)
        ) : (
          <>
            {NOTE_WHOLE_LEAD}{" "}
            <b data-testid="verdict-whole" data-sign={wholeSign} className={cn("font-medium", SIGN_TEXT_CLASS[wholeSign])}>
              {formatWholeSigned(whole)}
            </b>{" "}
            {noteWholeBase(lowest, oneContract)}.
          </>
        );
    }
  }

  const single = classPoints[0];
  const comparedSections = participant.totals?.compared_sections ?? 0;

  return (
    <Card
      role="region"
      aria-label={VERDICT_LABEL}
      data-testid="verdict-card"
      className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-11 gap-y-4 rounded-md border border-border-subtle bg-surface px-[22px] py-4 ring-0 max-[1340px]:gap-x-7 max-[1100px]:grid-cols-2 max-sm:grid-cols-1"
    >
      <div className="grid gap-0.5">
        <span className={LABEL}>{VERDICT_SUM_LABEL}</span>
        <BigSum testId={sum === null ? undefined : "verdict-kp"} value={sum} />
        {medianWhole !== null && (
          <span data-testid="verdict-median" className={LABEL} title={formatMoney(medianWhole)}>
            {verdictSumBase(`${formatShort(medianWhole, { sum: true })} ₽`, oneContract)}
          </span>
        )}
      </div>
      <div data-testid="verdict-main" className="grid gap-0.5">
        {second}
      </div>
      <div className="min-w-0 max-[1100px]:col-span-full">
        <HistoryLine offer={offer} vat={vat} tone={verdict.tone} />
        <div data-testid="verdict-rank" className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span>
            {rank.map((segment, i) =>
              segment.bold ? (
                <b key={i} className="font-medium">
                  {segment.text}
                </b>
              ) : (
                <span key={i}>{segment.text}</span>
              )
            )}
            {"."}
            {oneContract && kind.kind !== "no_per_sqm" && single !== undefined && (
              <span className={LABEL}> {noteOneContract(single.object, single.year)}</span>
            )}
          </span>
          {points.length > 0 && (
            <Button
              type="button"
              variant="link"
              data-testid="verdict-all-toggle"
              aria-expanded={allOpen}
              aria-controls={allOpen ? "all-contracts" : undefined}
              onClick={onToggleAll}
              className="h-auto cursor-pointer p-0 text-base font-medium text-fg underline underline-offset-2"
            >
              {allOpen ? RANK_TOGGLE_OPEN : RANK_TOGGLE}
            </Button>
          )}
        </div>
        {(note !== null || comparedSections > 0) && (
          <p data-testid="verdict-note" className="m-0 mt-1 text-sm text-fg-secondary">
            {note}
            {comparedSections > 0 && (
              <span data-testid="verdict-compared" className="block">
                {comparedWithSections(linesCount(participant.totals?.comparable_lines ?? 0), comparedSections)}
              </span>
            )}
          </p>
        )}
      </div>
    </Card>
  );
}

/** Линия наших договоров с местом КП. Положение — по ценам без НДС, подписи — в показанном виде. */
function HistoryLine({ offer, vat, tone }: { offer: OurPriceOffer; vat: VatView; tone: "up" | "down" | null }) {
  const participant = offer.participants[0];
  const points = historyPoints(offer, vat);
  const netOf = new Map(offer.history.per_sqm.map((row) => [row.contract_id, row.net]));
  const stations = points.map((point) => ({
    id: point.id,
    net: netOf.get(point.id) ?? point.value,
    same: point.sameClass,
    label: stationTitle(point.object, point.year, point.rateClass, point.sameClass, formatPrice(point.value)),
  }));
  const kpNet = participant.per_sqm?.net ?? null;
  const kpShown = pick(participant.per_sqm, vat);
  const medianNet = participant.class_median_per_sqm?.net ?? null;
  const medianShown = pick(participant.class_median_per_sqm, vat);
  // Без договоров линия остаётся местом цены КП за м².
  if (points.length === 0 && (kpNet === null || kpShown === null)) return null;
  const no = offer.round_offers.find((item) => item.offer_id === participant.offer_id)?.no ?? 1;

  const values = [...stations.map((s) => Number(s.net)), ...(kpNet === null ? [] : [Number(kpNet)])];
  const min = String(Math.min(...values));
  const max = String(Math.max(...values));
  const range = scaleRange([Number(min), Number(max)]);
  const at = (value: string) => placePoints([{ id: "p", value: Number(value) }], range)[0].x * 100;
  const kpAt = kpNet === null ? null : at(kpNet);
  const medianAt = medianNet === null ? null : at(medianNet);
  const oneContract = points.filter((p) => p.sameClass).length === 1;
  const topNet = stations.reduce<(typeof stations)[number] | undefined>(
    (best, s) => (best === undefined || Number(s.net) > Number(best.net) ? s : best),
    undefined
  );
  const topPoint = points.find((p) => p.id === topNet?.id);
  const ring = kpNet === null || kpShown === null ? [] : [{ no, net: kpNet, label: lineKpLabel(formatPrice(kpShown)) }];

  return (
    <div data-testid="per-sqm-strip" className="relative mx-1 h-[70px]">
      <div className="absolute inset-x-0 top-[21px]">
        <ContractLine
          stations={stations}
          rings={ring}
          domain={{ min, max }}
          median={medianNet}
          verdict={{ tone }}
          text={lineStationsNote(points.length)}
        />
      </div>
      {kpAt !== null && kpShown !== null && (
        <b
          data-testid="strip-me-flag"
          className={cn("absolute top-0 text-base font-semibold whitespace-nowrap", labelAnchor(kpAt))}
          style={{ left: `${kpAt}%` }}
        >
          {lineKpLabel(formatPrice(kpShown))}
        </b>
      )}
      {medianAt !== null && medianShown !== null && (
        <span
          data-testid="strip-median-flag"
          className={cn("absolute bottom-0 text-sm whitespace-nowrap text-fg-secondary", labelAnchor(medianAt))}
          style={{ left: `${medianAt}%` }}
        >
          {lineMedianLabel(formatPrice(medianShown), oneContract)}
        </span>
      )}
      {topPoint !== undefined && (medianAt === null || medianAt < 55) && (
        <span className="absolute right-0 bottom-0 text-sm whitespace-nowrap text-fg-secondary">
          {topPoint.object} {formatPrice(topPoint.value)}
        </span>
      )}
    </div>
  );
}
