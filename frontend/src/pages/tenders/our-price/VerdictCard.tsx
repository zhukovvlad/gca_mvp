import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { OurPriceOffer } from "@/types/domain";

import { formatMoney, pick, type VatView } from "./money";
import {
  comparedWithSections,
  EMPTY_REASON_LABEL,
  linesCount,
  noteOneContract,
  NOTE_NO_MEDIAN,
  NOTE_NO_PER_SQM,
  NOTE_WHOLE_LEAD,
  NOTE_WHOLE_UNAVAILABLE,
  noteWholeBase,
  noteWholeZero,
  PER_SQM_UNIT,
  RANK_TOGGLE,
  SCALE_FLAG_KP,
  SCALE_FLAG_MEDIAN,
  SCALE_FLAG_ONE,
  SCALE_LABEL,
  SCALE_LEGEND_CLASS,
  SCALE_LEGEND_OTHER,
  SCALE_TIP_CLASS,
  SCALE_TITLE,
  scaleFlagEqual,
  scaleTick,
  VERDICT_ABOVE,
  VERDICT_BELOW,
  VERDICT_KP_WORD,
  VERDICT_LABEL,
  VERDICT_LEVEL,
  VERDICT_NO_CLASS,
  VERDICT_NO_HISTORY,
  VERDICT_NO_PCT,
  VERDICT_PAIR_KP,
  VERDICT_PAIR_MEDIAN,
  VERDICT_PAIR_ONE,
  verdictLead,
  verdictMedianBase,
} from "./ourPriceCopy";
import { axisTicks, placePoints, scaleRange, stackLevels } from "./scaleGeometry";
import {
  formatRubles,
  formatWholeSigned,
  historyPoints,
  pctDigits,
  pctSign,
  rankCounts,
  rankSegments,
  equalToKopeck,
  signMark,
  verdictKind,
  type HistoryPoint,
  SIGN_TEXT_CLASS,
  type PctSign,
} from "./verdictModel";

export interface VerdictCardProps {
  offer: OurPriceOffer;
  vat: VatView;
  /** Таблица «Все договоры по цене за м²» открыта: кнопка в карточке, сама таблица — на странице. */
  allOpen: boolean;
  onToggleAll: () => void;
}

type Tone = "up" | "down" | "eq";

/** Ширина элемента в пикселях: шкала SVG строится по ней; без измерения (jsdom) — запасная. */
function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

const FALLBACK_WIDTH = 640;
const DOT = 10;
const LEVEL_STEP = DOT + 2;
const EDGE = 6;

interface ScaleProps {
  points: HistoryPoint[];
  kp: string | null;
  median: string | null;
  oneContract: boolean;
  tone: Tone;
}

/**
 * Шкала цен за м²: точки договоров (класс объекта — цветом, другие классы — серым), пунктир медианы класса,
 * черта КП. Положение точек считает `scaleGeometry` над `Number()` строк ответа; подписи денег — сами строки.
 * Совпавшие точка и КП — одна отметка: точка в кольце цвета КП, черта через неё.
 */
function VerdictScale({ points, kp, median, oneContract, tone }: ScaleProps) {
  const box = useRef<HTMLDivElement>(null);
  const measured = useElementWidth(box);
  const width = measured > 0 ? measured : FALLBACK_WIDTH;
  const [hover, setHover] = useState<{ id: number; x: number; y: number } | null>(null);

  const kpValue = kp === null ? null : Number(kp);
  const medianValue = median === null ? null : Number(median);
  const range = scaleRange([
    ...points.map((p) => Number(p.value)),
    ...(kpValue === null ? [] : [kpValue]),
  ]);
  const toX = (fraction: number) => EDGE + fraction * (width - 2 * EDGE);
  const ticks = axisTicks(range);
  const ordered = [...points].sort((a, b) => Number(b.sameClass) - Number(a.sameClass));
  const placed = placePoints(
    ordered.map((p) => ({
      id: String(p.id),
      value: Number(p.value),
      equalToKp: kp !== null && equalToKopeck(p.value, kp),
    })),
    range
  );
  const levels = stackLevels(placed.map((p) => toX(p.x)), LEVEL_STEP);
  const top = 44;
  const base = top + (Math.max(0, ...levels) + 1) * LEVEL_STEP + 6;
  const height = base + 20;
  const kx = kpValue === null ? null : toX(placePoints([{ id: "kp", value: kpValue }], range)[0].x);
  const mx = medianValue === null ? null : toX(placePoints([{ id: "m", value: medianValue }], range)[0].x);
  const equal = kp === null ? 0 : rankCounts(kp, points.map((p) => p.value)).equal;
  const close = kx !== null && mx !== null && Math.abs(kx - mx) < 200;
  let away: "left" | "right" = kx !== null && mx !== null && mx < kx ? "left" : "right";
  if (mx !== null) {
    if (away === "left" && mx < 200) away = "right";
    if (away === "right" && width - mx < 200) away = "left";
  }
  const medianTop = close ? 26 : 4;
  const flagHalf = equal > 0 ? 110 : 58;
  const hovered = hover === null ? undefined : points.find((p) => p.id === hover.id);

  return (
    <div
      ref={box}
      data-testid="per-sqm-strip"
      role="img"
      aria-label={SCALE_LABEL}
      className="relative"
      style={{ height }}
    >
      <svg width={width} height={height} className="block overflow-visible">
        {ticks.map((t) => {
          const x = toX((t - range.min) / (range.max - range.min));
          return (
            <g key={t}>
              <line x1={x} x2={x} y1={top - 6} y2={base} className="stroke-border-subtle" />
              <text x={x} y={base + 15} textAnchor="middle" className="fill-fg-tertiary text-[11px] tabular-nums">
                {scaleTick(t)}
              </text>
            </g>
          );
        })}
        <line x1={0} x2={width} y1={base} y2={base} className="stroke-border-default" />
        {mx !== null && (
          <line
            data-testid="strip-median"
            data-value={median ?? undefined}
            x1={mx}
            x2={mx}
            y1={medianTop + 2}
            y2={base}
            strokeWidth={1.5}
            strokeDasharray="3 3"
            className="stroke-accent"
          />
        )}
        {kx !== null && kp !== null && (
          <line
            data-testid="strip-me"
            data-tone={tone}
            data-value={kp}
            data-x={placePoints([{ id: "kp", value: Number(kp) }], range)[0].x}
            x1={kx}
            x2={kx}
            y1={18}
            y2={base}
            strokeWidth={2}
            className={tone === "up" ? "stroke-delta-up" : tone === "down" ? "stroke-delta-down" : "stroke-fg"}
          />
        )}
        {ordered.map((point, i) => {
          const spot = placed[i];
          const cx = toX(spot.x);
          const cy = base - DOT / 2 - 3 - levels[i] * LEVEL_STEP;
          const lit = hover?.id === point.id;
          return (
            <g key={point.id}>
              <circle
                data-testid={`strip-dot-${point.id}`}
                data-same-class={point.sameClass}
                data-value={point.value}
                data-x={spot.x}
                data-coincides={spot.coincidesWithKp}
                cx={cx}
                cy={cy}
                r={DOT / 2}
                strokeWidth={spot.coincidesWithKp ? 2.5 : lit ? 2 : 1.5}
                className={cn(
                  point.sameClass ? "fill-accent" : "fill-dot-other",
                  spot.coincidesWithKp || lit ? "stroke-fg" : "stroke-surface"
                )}
              />
              <circle
                cx={cx}
                cy={cy}
                r={DOT / 2 + 4}
                fill="transparent"
                onMouseEnter={(e) => setHover({ id: point.id, x: e.clientX, y: e.clientY })}
                onMouseMove={(e) => setHover({ id: point.id, x: e.clientX, y: e.clientY })}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          );
        })}
      </svg>
      {mx !== null && median !== null && (
        <span
          data-testid="strip-median-flag"
          className="pointer-events-none absolute text-xs leading-none whitespace-nowrap text-accent-text dark:text-accent"
          style={{
            left: mx,
            top: medianTop,
            transform: away === "left" ? "translateX(calc(-100% - 6px))" : "translateX(6px)",
          }}
        >
          {oneContract ? SCALE_FLAG_ONE : SCALE_FLAG_MEDIAN} <b className="font-semibold">{formatRubles(median)}</b>
        </span>
      )}
      {kx !== null && kp !== null && (
        <span
          data-testid="strip-me-flag"
          className={cn(
            "pointer-events-none absolute top-0 -translate-x-1/2 rounded-[5px] px-[7px] py-1 text-xs leading-none font-semibold whitespace-nowrap text-mark-on",
            tone === "up" ? "bg-delta-up" : tone === "down" ? "bg-delta-down" : "bg-fg"
          )}
          style={{ left: Math.min(Math.max(kx, flagHalf), width - flagHalf) }}
        >
          {SCALE_FLAG_KP} <b className="font-semibold">{formatRubles(kp)}</b>
          {equal > 0 && ` · ${scaleFlagEqual(equal)}`}
        </span>
      )}
      {hover !== null && hovered !== undefined && (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[60] max-w-[300px] rounded-lg border border-border-default bg-surface px-2.5 py-[7px] text-xs leading-[1.45] shadow-[var(--shadow-popover)]"
          style={{ left: hover.x + 14, top: hover.y + 14 }}
        >
          <b className="text-[13px] font-semibold">
            {hovered.object} · {hovered.year}
          </b>
          <br />
          <span className="text-fg-tertiary">
            {hovered.rateClass}
            {hovered.sameClass ? ` · ${SCALE_TIP_CLASS}` : ""}
          </span>
          <br />
          <span className="tabular-nums">
            {formatMoney(hovered.value, "")}
            {" "}
            {PER_SQM_UNIT}
          </span>
        </div>
      )}
    </div>
  );
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Карточка вывода страницы участника (дизайн §4.3, спека §2.4–§2.6): крупный процент КП к медиане наших
 * договоров класса, пара «КП / медиана», шкала ₽/м², строка ранга и вход в таблицу «Все договоры». Сочетания
 * полей — `verdictKind`; процент и сумма «на весь объект» — каждое со своим знаком и своей базой.
 * Деньги — строки ответа; сравнения — `compareDecimalStrings`.
 */
export function VerdictCard({ offer, vat, allOpen, onToggleAll }: VerdictCardProps) {
  const participant = offer.participants[0];
  const points = historyPoints(offer, vat);
  const kind = verdictKind(participant, points.length);
  const kp = pick(participant.per_sqm, vat);
  const median = pick(participant.class_median_per_sqm, vat);
  const classPoints = points.filter((p) => p.sameClass);
  const oneContract = classPoints.length === 1;
  const whole = pick(offer.total.whole, vat);
  const lowestValue = pick(offer.total.ours_class_per_sqm?.min ?? null, vat);
  const lowest = lowestValue === null ? null : formatMoney(lowestValue, "");

  const pctTone: PctSign = kind.kind === "pct" ? kind.sign : 0;
  // Как в макете: «вниз» только при минусе, «вровень» только при нуле; без процента — тот же оранжевый, что при плюсе.
  const scaleTone: Tone = kind.kind === "pct" ? (pctTone < 0 ? "down" : pctTone === 0 ? "eq" : "up") : "up";

  const counts = kp === null ? null : rankCounts(kp, points.map((p) => p.value));
  const rank = rankSegments(counts, points.length);

  const unit = <small className="ml-0.5 text-[13px] font-medium tracking-normal text-fg-secondary">{PER_SQM_UNIT}</small>;
  const unitBig = (
    <span className="ml-2 text-[22px] font-medium tracking-normal text-fg-secondary max-sm:ml-0">{PER_SQM_UNIT}</span>
  );

  let main;
  if (kind.kind === "no_per_sqm") {
    main = (
      <span data-testid="verdict-reason" className="max-w-[24ch] pb-1.5 text-[26px] leading-tight font-medium tracking-[-0.01em] text-fg-secondary">
        {kind.reason === null ? "—" : capitalize(EMPTY_REASON_LABEL[kind.reason])}
      </span>
    );
  } else if (kind.kind === "pct") {
    main = (
      <>
        <span
          data-testid="verdict-pct"
          data-sign={kind.sign}
          className={cn(
            "text-[96px] leading-[0.9] font-semibold tracking-[-0.035em] tabular-nums max-sm:text-[64px]",
            SIGN_TEXT_CLASS[kind.sign]
          )}
        >
          {signMark(kind.sign)}
          {pctDigits(kind.pct)}
          <span className="ml-1 text-[60px] tracking-[-0.01em] max-sm:text-[40px]">%</span>
        </span>
        <span className="flex flex-col gap-0.5 pb-1.5">
          <strong className="text-lg font-semibold">
            {kind.sign > 0 ? VERDICT_ABOVE : kind.sign < 0 ? VERDICT_BELOW : VERDICT_LEVEL}
          </strong>
          <span data-testid="verdict-base" className="text-[13px] text-fg-secondary">
            {verdictMedianBase(median === null ? "—" : formatMoney(median, ""))}
          </span>
        </span>
      </>
    );
  } else {
    main = (
      <>
        <span
          data-testid="verdict-kp-big"
          className="text-[56px] leading-none font-semibold tracking-[-0.03em] whitespace-nowrap tabular-nums max-sm:text-[40px]"
        >
          {kp === null ? "—" : formatMoney(kp, "")}
          {unitBig}
        </span>
        <span className="flex flex-col gap-0.5 pb-1.5">
          <strong className="text-lg font-semibold">{VERDICT_KP_WORD}</strong>
          <span data-testid={kind.kind === "no_pct" ? "verdict-no-pct" : "verdict-no-median"} className="text-[13px] text-fg-secondary">
            {kind.kind === "no_pct" ? VERDICT_NO_PCT : kind.why === "no_history" ? VERDICT_NO_HISTORY : VERDICT_NO_CLASS}
          </span>
        </span>
      </>
    );
  }

  let note;
  if (kind.kind === "no_per_sqm") note = NOTE_NO_PER_SQM;
  else if (kind.kind === "no_median") note = NOTE_NO_MEDIAN;
  else if (whole === null) note = NOTE_WHOLE_UNAVAILABLE;
  else {
    const wholeSign = pctSign(whole);
    note =
      wholeSign === 0 ? (
        noteWholeZero(lowest, oneContract)
      ) : (
        <>
          {NOTE_WHOLE_LEAD}{" "}
          <b data-testid="verdict-whole" data-sign={wholeSign} className={cn("font-semibold tabular-nums", SIGN_TEXT_CLASS[wholeSign])}>
            {formatWholeSigned(whole)}
          </b>{" "}
          {noteWholeBase(lowest, oneContract)}.
        </>
      );
  }

  const single = classPoints[0];
  const showScale = points.length > 0 || kp !== null;
  const comparedSections = participant.totals?.compared_sections ?? 0;

  return (
    <Card
      role="region"
      aria-label={VERDICT_LABEL}
      data-testid="verdict-card"
      className="gap-[22px] rounded-2xl border border-border-subtle bg-surface px-7 pt-[26px] pb-6 ring-0 max-sm:min-w-0 max-sm:px-4"
    >
      <p className="m-0 text-[13px] text-fg-secondary">{verdictLead(offer.tender.rate_class.title)}</p>
      <div data-testid="verdict-main" className="flex min-h-[100px] items-end gap-5 max-sm:min-h-0 max-sm:flex-wrap max-sm:gap-x-4 max-sm:gap-y-2.5">
        {main}
      </div>
      <div>
        <div data-testid="verdict-pair" className="flex gap-9 border-t border-border-subtle pt-[18px] max-sm:flex-wrap max-sm:gap-x-6 max-sm:gap-y-3">
          <div>
            <span className="block text-xs text-fg-secondary">{VERDICT_PAIR_KP}</span>
            <span data-testid="verdict-kp" className="text-[22px] font-semibold tracking-[-0.01em] tabular-nums">
              {kind.kind === "no_per_sqm" || kp === null ? (
                "—"
              ) : (
                <>
                  {formatMoney(kp, "")}
                  {unit}
                </>
              )}
            </span>
          </div>
          <div>
            <span className="block text-xs text-fg-secondary">{oneContract ? VERDICT_PAIR_ONE : VERDICT_PAIR_MEDIAN}</span>
            <span data-testid="verdict-median" className="text-[22px] font-semibold tracking-[-0.01em] text-fg-secondary tabular-nums">
              {median === null ? (
                "—"
              ) : (
                <>
                  {formatMoney(median, "")}
                  {unit}
                </>
              )}
            </span>
          </div>
        </div>
        {showScale && (
          <div className="mt-[18px]">
            <div className="mb-0.5 flex flex-wrap justify-between gap-3 text-xs text-fg-tertiary">
              <span>{SCALE_TITLE}</span>
              <span className="inline-flex gap-3.5">
                <span className="inline-flex items-center gap-[5px]">
                  <i className="inline-block size-2 rounded-full bg-accent" />
                  {SCALE_LEGEND_CLASS}
                </span>
                <span className="inline-flex items-center gap-[5px]">
                  <i className="inline-block size-2 rounded-full bg-dot-other" />
                  {SCALE_LEGEND_OTHER}
                </span>
              </span>
            </div>
            <VerdictScale points={points} kp={kp} median={median} oneContract={oneContract} tone={scaleTone} />
          </div>
        )}
        <div
          data-testid="verdict-rank"
          className={cn("flex flex-wrap items-baseline justify-between gap-3 text-[13px] text-fg-secondary", showScale ? "mt-1.5" : "mt-[18px]")}
        >
          <span>
            {rank.map((segment, i) =>
              segment.bold ? (
                <b key={i} className="font-semibold text-fg">
                  {segment.text}
                </b>
              ) : (
                <span key={i}>{segment.text}</span>
              )
            )}
          </span>
          {points.length > 0 && (
            <Button
              type="button"
              variant="link"
              size="sm"
              data-testid="verdict-all-toggle"
              aria-expanded={allOpen}
              aria-controls={allOpen ? "all-contracts" : undefined}
              onClick={onToggleAll}
              className="h-auto gap-1 p-0 text-[13px] font-medium text-accent-text no-underline hover:no-underline dark:text-accent"
            >
              {RANK_TOGGLE}
              <ChevronDown className={cn("size-2.5 transition-transform", allOpen && "rotate-180")} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <p data-testid="verdict-note" className="m-0 mt-auto max-w-[64ch] text-[13px] text-fg-secondary">
        {note}
        {oneContract && kind.kind !== "no_per_sqm" && kind.kind !== "no_median" && single !== undefined && (
          <> {noteOneContract(single.object, single.year)}</>
        )}
        {comparedSections > 0 && (
          <span data-testid="verdict-compared" className="block">
            {comparedWithSections(linesCount(participant.totals?.comparable_lines ?? 0), comparedSections)}
          </span>
        )}
      </p>
    </Card>
  );
}
