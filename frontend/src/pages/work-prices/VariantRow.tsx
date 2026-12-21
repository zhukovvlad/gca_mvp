import { ChevronRight } from "lucide-react";

import { compareDecimalStrings } from "@/lib/decimal";
import { isOutOfLogRange, type LogRange, logPosition, logTicks, tickLabel } from "@/lib/scaleGeometry";
import { cn } from "@/lib/utils";
import type { WorkPriceTypeKey, WorkPriceTypeStats, WorkPriceVariant } from "@/types/domain";

import { ringStyle } from "./outlierRing";
import { VARIANT_GRID, variantTitle } from "./variantModel";
import { count, rub } from "./workPriceFormat";
import {
  CONTRACTS_RANGE_HINT,
  contractsWord,
  linesWord,
  outlierNote,
  RING_LEGEND,
  SPREAD_BIG_SHORT,
  VARIANT_RANGE_HINT,
} from "./workPricesCopy";
import { workTypeColor } from "./workTypeColor";

/** Цена вида в варианте: обычная при трёх договорах и больше (с пометкой разброса), иначе вилка всех строк. */
function TypePrice({ stats }: { stats: WorkPriceTypeStats }) {
  if (stats.usual !== null) {
    return (
      <>
        <span className="font-semibold tabular-nums" data-testid="variant-usual">
          {rub(stats.usual)}
        </span>
        {stats.contract_low !== null && stats.contract_high !== null && (
          <span
            className="block text-[11px] font-normal text-fg-secondary tabular-nums"
            title={CONTRACTS_RANGE_HINT}
            data-testid="variant-contracts-range"
          >
            {compareDecimalStrings(stats.contract_low, stats.contract_high) === 0
              ? rub(stats.contract_low)
              : `${rub(stats.contract_low)}–${rub(stats.contract_high)}`}
          </span>
        )}
        {!stats.homogeneous && (
          <span className="block text-[11px]" style={{ color: "var(--warning-text)" }}>
            {SPREAD_BIG_SHORT}
          </span>
        )}
      </>
    );
  }
  const single = compareDecimalStrings(stats.low, stats.high) === 0;
  return (
    <span className="text-xs text-fg-secondary tabular-nums" title={VARIANT_RANGE_HINT} data-testid="variant-range">
      {single ? rub(stats.low) : `${rub(stats.low)}–${rub(stats.high)}`}
    </span>
  );
}

/** Мини-шкала варианта (дизайн §6.4): точка — медиана договора, ус — его строки от дешёвой к дорогой, полоса — средняя половина. */
function MiniAxis({
  types,
  axis,
  typeOrder,
}: {
  types: WorkPriceTypeStats[];
  axis: LogRange;
  typeOrder: readonly WorkPriceTypeKey[];
}) {
  const pct = (value: string) => logPosition(Number(value), axis) * 100;
  const ticks = logTicks(axis);
  const single = types.length === 1;
  return (
    <div
      role="img"
      aria-label="Цены договоров варианта на шкале"
      title={RING_LEGEND}
      className="relative h-[26px]"
      data-testid="mini-axis"
    >
      <div className="pointer-events-none absolute inset-0">
        {ticks.map((t) => (
          <i key={t} className="absolute top-0 bottom-0 w-px bg-border-subtle" style={{ left: `${logPosition(t, axis) * 100}%` }} />
        ))}
      </div>
      <div className="absolute inset-x-0 top-1/2 h-px bg-border-default" />
      {types.map((stats) => {
        const color = workTypeColor(stats.work_type_id, typeOrder);
        return (
          <span key={String(stats.work_type_id)}>
            {single && stats.usual !== null && stats.q1 !== null && stats.q3 !== null && (
              <div
                className="absolute top-1/2 h-2.5 -translate-y-1/2 rounded-full"
                style={{
                  left: `${pct(stats.q1)}%`,
                  width: `${Math.max(1, pct(stats.q3) - pct(stats.q1))}%`,
                  background: "var(--work-band)",
                }}
              />
            )}
            {stats.contract_prices.map((p) =>
              compareDecimalStrings(p.high, p.low) === 1 ? (
                <span
                  key={`wh-${p.contract_id}`}
                  className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-sm opacity-45"
                  style={{
                    left: `${pct(p.low)}%`,
                    width: `${Math.max(0.5, pct(p.high) - pct(p.low))}%`,
                    background: color,
                  }}
                />
              ) : null
            )}
            {stats.contract_prices.map((p) => (
              <span
                key={`dot-${p.contract_id}`}
                data-testid="mini-dot"
                data-ring={p.outlier === 0 ? undefined : p.outlier}
                title={
                  p.outlier === 0 || stats.usual === null
                    ? undefined
                    : outlierNote(p.outlier, compareDecimalStrings(p.price, stats.usual) === 1)
                }
                className={cn(
                  "absolute top-1/2 size-[9px] -translate-x-1/2 -translate-y-1/2 border border-surface",
                  isOutOfLogRange(Number(p.price), axis) ? "rounded-[2px]" : "rounded-full"
                )}
                style={{ left: `${pct(p.price)}%`, background: color, ...ringStyle(p.outlier) }}
              />
            ))}
            {stats.usual !== null && (
              <div
                className="absolute top-1/2 h-[18px] w-0.5 -translate-x-px -translate-y-1/2 rounded-[1px]"
                style={{ left: `${pct(stats.usual)}%`, background: single ? "var(--text-primary)" : color }}
              />
            )}
          </span>
        );
      })}
    </div>
  );
}

/** Шапка шкалы над списком вариантов: общая ось семьи с подписями рисок. */
export function ScaleHead({ axis, unit, left, basis }: { axis: LogRange; unit: string | null; left: string; basis: string }) {
  return (
    <div
      className={cn(
        VARIANT_GRID,
        "sticky top-0 z-[5] border-b border-border-subtle bg-surface px-6 pt-2.5 pb-0.5 text-[11px] text-fg-tertiary"
      )}
    >
      <span>{left}</span>
      <div className="relative h-[18px] max-md:hidden">
        {logTicks(axis).map((t) => (
          <span
            key={t}
            className="absolute -translate-x-1/2 whitespace-nowrap before:absolute before:top-[-5px] before:left-1/2 before:h-1 before:w-px before:bg-border-default"
            style={{ left: `${logPosition(t, axis) * 100}%` }}
          >
            {tickLabel(t)}
          </span>
        ))}
      </div>
      <span className="text-right max-md:hidden">₽{unit === null ? "" : `/${unit}`}</span>
      <span className="text-right max-md:hidden">{basis}</span>
    </div>
  );
}

/**
 * Строка варианта (дизайн §6.4): значения главных параметров, мини-шкала, цена по видам и «N договоров, M
 * строк». Раскрытый вариант — светлый фон уровня и кромка слева (первая ступень раскрытия).
 */
export function VariantRow({
  variant,
  axis,
  typeOrder,
  open,
  onToggle,
  controlsId,
}: {
  variant: WorkPriceVariant;
  axis: LogRange;
  typeOrder: readonly WorkPriceTypeKey[];
  open: boolean;
  onToggle: () => void;
  controlsId: string;
}) {
  const { title, unknown } = variantTitle(variant);
  const many = variant.types.length > 1;
  return (
    <button
      type="button"
      data-testid="variant-row"
      data-variant={variant.variant_id}
      aria-expanded={open}
      aria-controls={controlsId}
      onClick={onToggle}
      className={cn(
        VARIANT_GRID,
        "relative w-full cursor-pointer border-0 border-b px-6 py-2 text-left",
        open
          ? "border-b-transparent bg-level1 shadow-[inset_3px_0_0_var(--work-type-1)]"
          : "border-b-border-subtle bg-transparent hover:bg-surface-hover",
        variant.unspecified && "italic"
      )}
    >
      <span className="flex min-w-0 items-start gap-2">
        <ChevronRight
          aria-hidden
          className={cn("mt-[3px] size-3.5 flex-none text-fg-tertiary transition-transform", open && "rotate-90 text-fg")}
        />
        <span className="min-w-0">
          <span
            className={cn(
              "block text-[13px] leading-[1.35]",
              open ? "font-semibold" : "font-medium",
              variant.unspecified && "font-normal text-fg-secondary"
            )}
          >
            {title}
          </span>
          {unknown !== "" && <span className="block text-xs leading-[1.35] text-fg-tertiary not-italic">{unknown}</span>}
        </span>
      </span>
      <span className="max-md:hidden">
        <MiniAxis types={variant.types} axis={axis} typeOrder={typeOrder} />
      </span>
      <span className="text-right text-[13px] not-italic">
        {variant.types.map((stats) => (
          <span key={String(stats.work_type_id)} className="flex items-center justify-end gap-1.5 leading-normal">
            {many && (
              <span
                aria-hidden
                className="size-[7px] rounded-full"
                style={{ background: workTypeColor(stats.work_type_id, typeOrder) }}
              />
            )}
            {many && <span className="sr-only">{stats.title}</span>}
            <span className="text-right">
              <TypePrice stats={stats} />
            </span>
          </span>
        ))}
      </span>
      <span className="text-right text-xs leading-[1.35] text-fg-secondary not-italic max-md:hidden">
        {variant.contracts} {contractsWord(variant.contracts)}
        <br />
        {count(variant.lines)} {linesWord(variant.lines)}
      </span>
    </button>
  );
}
