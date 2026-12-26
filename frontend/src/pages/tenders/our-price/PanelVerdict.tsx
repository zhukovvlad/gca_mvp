import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import type { OurPriceLine } from "@/types/domain";

import { formatMoney, formatSigned, pick, type VatView } from "./money";
import {
  PANEL_DIFF_LEAD,
  PANEL_DIFF_SYSTEM_UNIT,
  PANEL_VERDICT_LABEL,
  PANEL_VERDICT_COMPACT_TEXT,
  PANEL_VERDICT_TEXT,
  panelDiffUnit,
  panelDiffVolume,
} from "./ourPriceCopy";
import { pctDigits, pctSign, signMark, type PctSign } from "./verdictModel";

export interface PanelVerdictProps {
  line: OurPriceLine;
  vat: VatView;
  /** Сжатый вывод для закреплённой шапки: одна строка «+8,2 % КП выше нашей самой низкой цены · сумма». */
  compact: boolean;
  /**
   * Подпись состояния строки (`sheet-state`): у сравнимой строки стоит нижней строкой вывода («в нашей вилке»),
   * у несравнимой — самим выводом, как «Похоже на комплект» в макете.
   */
  state?: ReactNode;
}

type Tone = "up" | "down" | "eq";

const TONE_OF_SIGN: Record<PctSign, Tone> = { 1: "up", [-1]: "down", 0: "eq" };

/**
 * Вывод панели (дизайн §4.4, макет `.verdict`): крупный процент к нашей самой низкой цене, фраза и три цифры.
 * Процент — строка ответа `to_lowest_pct`; знак и тон решает сравнение с нулём, а не первый символ: `"0.0"` и
 * `"-0.0"` — «0,0 %» без знака и цвета, «КП на уровне нашей самой низкой цены» (спека §2.5). Сумма и разница за
 * единицу — готовые пары сервера в показанном виде; арифметики над деньгами нет. Процента нет (строка не
 * сравнима, самой низкой нет) — нейтральный вывод с состоянием строки.
 */
export function PanelVerdict({ line, vat, compact, state }: PanelVerdictProps) {
  const pct = line.to_lowest_pct;
  const sign = pct === null ? null : pctSign(pct);
  const tone: Tone | null = sign === null ? null : TONE_OF_SIGN[sign];
  const total = pick(line.to_lowest, vat);

  if (compact) {
    if (pct === null || sign === null || tone === null) return null;
    return (
      <span data-testid="panel-verdict-compact">
        <b className={cn("font-semibold", tone === "up" && "text-delta-up", tone === "down" && "text-delta-down")}>
          {signMark(sign)}
          {pctDigits(pct)}
          {" "}%
        </b>{" "}
        {PANEL_VERDICT_COMPACT_TEXT[tone]}
        {total !== null && sign !== 0 && (
          <>
            {" · "}
            <span className="tabular-nums">{formatSigned(total)}</span>
          </>
        )}
      </span>
    );
  }

  if (pct === null || sign === null || tone === null) {
    return (
      <section
        aria-label={PANEL_VERDICT_LABEL}
        data-testid="panel-verdict"
        data-tone="neutral"
        className="grid min-h-[124px] gap-2 rounded-lg border border-border bg-surface-sunken px-[18px] pt-4 pb-3.5"
      >
        {state !== undefined && <div className="text-xl leading-tight font-semibold first-letter:uppercase">{state}</div>}
        <p className="text-[13px] text-fg-secondary">
          {PANEL_DIFF_LEAD}{" "}
          <b className="font-semibold text-fg">
            {total === null ? "—" : formatSigned(total)}
          </b>
        </p>
      </section>
    );
  }

  const unitDiff = pick(line.to_lowest_unit, vat);
  const system = line.kind === "system";
  const volume = system || line.quantity === null ? null : formatMoney(line.quantity, "");
  const unitWord = system ? PANEL_DIFF_SYSTEM_UNIT : line.unit;
  return (
    <section
      aria-label={PANEL_VERDICT_LABEL}
      data-testid="panel-verdict"
      data-tone={tone}
      className={cn(
        "grid min-h-[124px] gap-2 rounded-lg border px-[18px] pt-4 pb-3.5",
        tone === "up" && "border-delta-up/30 bg-delta-up-soft",
        tone === "down" && "border-delta-down/30 bg-delta-down-soft",
        tone === "eq" && "border-border bg-surface-sunken"
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span
          data-testid="panel-verdict-pct"
          className={cn(
            "text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] tabular-nums",
            tone === "up" && "text-delta-up",
            tone === "down" && "text-delta-down"
          )}
        >
          {signMark(sign)}
          {pctDigits(pct)}
          {" "}%
        </span>
        <span className="text-[15px] font-medium">{PANEL_VERDICT_TEXT[tone]}</span>
      </div>
      <p className="text-[13px] text-fg-secondary">
        {PANEL_DIFF_LEAD}{" "}
        <b
          data-testid="sheet-to-ours"
          className={cn(
            "font-semibold tabular-nums text-fg",
            tone === "up" && "text-delta-up",
            tone === "down" && "text-delta-down"
          )}
        >
          {total === null ? "—" : formatSigned(total)}
        </b>
        {volume !== null && ` ${panelDiffVolume(volume, line.unit)}`}
        {unitDiff !== null && unitWord !== null && (
          <>
            {" · "}
            <b
              className={cn(
                "font-semibold tabular-nums text-fg",
                tone === "up" && "text-delta-up",
                tone === "down" && "text-delta-down"
              )}
            >
              {formatSigned(unitDiff)}
            </b>{" "}
            {panelDiffUnit(unitWord)}
          </>
        )}
      </p>
      {state !== undefined && (
        <div className="flex items-center gap-2 border-t border-fg/10 pt-2 text-[13px] text-fg">{state}</div>
      )}
    </section>
  );
}
