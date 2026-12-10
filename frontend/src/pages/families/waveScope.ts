import type { WaveInfo } from "@/types/domain";

/** Строка волны расширенной до полной (спека охвата волны §7.3). */
export const EXPANDED_LABEL = "волна расширена до полной";

const FULL_REASON_TEXT: Partial<Record<NonNullable<WaveInfo["scope_reason"]>, string>> = {
  share: "сразу полная: сужение не экономит",
  unit_change: "сразу полная: семья сменила единицу",
  forced: "сразу полная: принят остаток расширенной волны",
};

/**
 * Строка охвата под строкой волны (спека охвата волны §7.3): суженная — состав по ролям, у готовой —
 * с хвостом; расширенная — причина расширения; полная — причина, если она не ревизия и не общая
 * политика; без подписи — `null`.
 */
export function scopeLineOf(wave: WaveInfo): string | null {
  if (wave.scope === "narrow") {
    const c = wave.composition;
    if (c === null) return null;
    const line = `по правке ${c.touched} · найдено поиском ${c.search} · контроль ${c.control} · оставлено с прошлым ответом ${c.kept}`;
    return wave.state === "done" ? `${line} (расхождений из-за правки нет)` : line;
  }
  if (wave.scope === "expanded") {
    const e = wave.expansion;
    if (e === null) return null;
    if (e.reason === "inherited") return "принят остаток расширенной волны";
    const family = e.family_title === null ? "" : ` «${e.family_title}»`;
    return `контроль: ответ ушёл в правленую семью${family} — спрашиваем всю единицу`;
  }
  if (wave.scope === "full" && wave.scope_reason !== null) return FULL_REASON_TEXT[wave.scope_reason] ?? null;
  return null;
}
