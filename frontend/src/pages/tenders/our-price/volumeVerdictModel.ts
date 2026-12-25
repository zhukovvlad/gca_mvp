import type { MoneyPair, VolumeVerdict } from "@/types/domain";

import { sectionPct, VOLUME_SHORT, volumeCompared } from "./ourPriceCopy";
import { pctDigits, pctSign, type PctSign } from "./verdictModel";

const NBSP = "\u00A0";

/** Шесть видов вывода по объёмам: по полям ответа, без расчёта. */
export type VolumeVerdictKind = "above" | "below" | "level" | "low" | "nothing" | "no_works";

export function volumeVerdictKind(verdict: VolumeVerdict): VolumeVerdictKind {
  if (verdict.status === "none") return verdict.coverage_pct === null ? "no_works" : "nothing";
  if (verdict.status === "low" || verdict.pct === null) return "low";
  const sign = pctSign(verdict.pct);
  return sign > 0 ? "above" : sign < 0 ? "below" : "level";
}

/** Есть ли корректировки со знаком минус. */
export function hasCorrections(verdict: VolumeVerdict): boolean {
  return pctSign(verdict.negative.net) < 0;
}

/**
 * Доля сравнённого из строки сервера: «49,9 %», «50 %». `0.0` при ненулевой сумме сравнимого —
 * «меньше 0,1 %»: сервер округляет долю вниз.
 */
export function coverageText(share: string, amount: MoneyPair | null): string {
  if (pctSign(share) === 0 && amount !== null && pctSign(amount.net) !== 0) return `меньше 0,1${NBSP}%`;
  return `${pctDigits(share.replace(/\.0+$/, ""))}${NBSP}%`;
}

/**
 * Отклонение в матрице и таблице статей: процент либо причина и «сравнено N %».
 * Без работ с положительной стоимостью — прочерк без второй строки; цвет только у процента.
 */
export function volumeDeviation(verdict: VolumeVerdict): { text: string; sign: PctSign; compared: string | null } {
  const kind = volumeVerdictKind(verdict);
  const compared =
    verdict.coverage_pct === null ? null : volumeCompared(coverageText(verdict.coverage_pct, verdict.amount));
  if (kind === "no_works") return { text: "—", sign: 0, compared: null };
  if (kind === "nothing" || kind === "low") return { text: VOLUME_SHORT[kind], sign: 0, compared };
  const pct = verdict.pct as string;
  return { text: sectionPct(pct), sign: pctSign(pct), compared };
}
