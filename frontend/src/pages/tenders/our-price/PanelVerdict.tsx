import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { Decimal, OurPriceLine, ToTarget } from "@/types/domain";

import { comparedKpPrice, formatCellPrice, formatPct, formatShort, pick, type VatView } from "./money";
import {
  PANEL_DIFF_SYSTEM_UNIT,
  PANEL_TARGET_NAME,
  PANEL_VERDICT_LABEL,
  PANEL_VERDICT_LEAD,
  PANEL_VERDICT_TO_TARGET,
  panelToLowest,
  panelUnitDiff,
  panelVolumeDiff,
} from "./ourPriceCopy";
import { verdictOf } from "./verdictModel";

export interface PanelVerdictProps {
  line: OurPriceLine;
  /** Вывод к действующей цели из ответа; `null` — цели нет, и ни процента, ни рублей не пишется. */
  target: ToTarget | null;
  vat: VatView;
  /** Одна строка для закреплённой шапки. */
  compact: boolean;
  /** Подпись состояния строки: под выводом, а без цели — вместо него. */
  state?: ReactNode;
  /** Цена цели из полей ответа — для сжатой строки «цена КП против цены цели». */
  targetPrice?: Decimal | null;
}

const toneText = (tone: "up" | "down" | null) =>
  tone === "up" ? "text-delta-up" : tone === "down" ? "text-delta-down" : undefined;

/**
 * Вывод панели: процент к выбранной цели с её названием и суммой на весь объём; цель не самая низкая —
 * второй строкой процент к самой низкой. Числа — строки и пары ответа, арифметики над деньгами нет.
 */
export function PanelVerdict({ line, target, vat, compact, state, targetPrice = null }: PanelVerdictProps) {
  const total = target === null ? null : pick(target.total, vat);
  const verdict = verdictOf(target?.pct ?? null, total);
  const unit = line.kind === "system" ? PANEL_DIFF_SYSTEM_UNIT : line.unit;

  if (compact) {
    if (target === null) return null;
    const price = comparedKpPrice(line, vat);
    return (
      <span data-testid="panel-verdict-compact">
        <b className={cn("font-semibold whitespace-nowrap", toneText(verdict.tone))}>{formatPct(target.pct)}</b>{" "}
        {PANEL_VERDICT_TO_TARGET}
        {price !== null && targetPrice !== null && (
          <span className="tabular-nums">
            {`, ${formatCellPrice(price)} против ${formatCellPrice(targetPrice)} ₽${unit === null ? "" : `/${unit}`}`}
          </span>
        )}
      </span>
    );
  }

  if (target === null) {
    return (
      <section aria-label={PANEL_VERDICT_LABEL} data-testid="panel-verdict" data-tone="neutral">
        <div className="text-xl leading-tight font-semibold first-letter:uppercase">{state}</div>
      </section>
    );
  }

  const unitDiff = pick(target.unit, vat);
  const perUnit =
    unitDiff === null || unit === null ? null : panelUnitDiff(formatShort(unitDiff, { plus: true }), unit);
  // Разница за единицу — в подсказке суммы; без суммы на объём (нет веса строки) она и есть подпись.
  const volume = total === null ? null : panelVolumeDiff(formatShort(total, { plus: true }));
  const sign = verdict.sign;
  return (
    <section
      aria-label={PANEL_VERDICT_LABEL}
      data-testid="panel-verdict"
      data-tone={sign > 0 ? "up" : sign < 0 ? "down" : "eq"}
    >
      <div className="flex items-center gap-4">
        <b
          data-testid="panel-verdict-pct"
          className={cn(
            "flex-none text-[42px] leading-[1.05] font-medium tracking-[-0.025em] whitespace-nowrap",
            toneText(verdict.tone)
          )}
        >
          {formatPct(target.pct)}
        </b>
        <span className="min-w-0">
          {PANEL_VERDICT_LEAD[sign > 0 ? "up" : sign < 0 ? "down" : "eq"]}: <b className="font-semibold">{PANEL_TARGET_NAME[target.kind]}</b>
          {(volume ?? perUnit) !== null && (
            <span
              data-testid="sheet-to-ours"
              title={volume === null ? undefined : (perUnit ?? undefined)}
              className="block text-[13px] text-fg-secondary"
            >
              {volume ?? perUnit}
            </span>
          )}
        </span>
      </div>
      {target.kind !== "lowest" && line.to_lowest_pct !== null && (
        <p data-testid="panel-verdict-lowest" className="mt-1 text-[13px] text-fg-secondary">
          {panelToLowest(formatPct(line.to_lowest_pct))}
        </p>
      )}
      {state !== undefined && <div className="mt-2 text-[13px]">{state}</div>}
    </section>
  );
}
