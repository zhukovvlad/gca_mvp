import type { CSSProperties } from "react";

/**
 * Кольцо выброса в две ступени (решение 21.12): заливка точки остаётся цветом вида, вокруг неё — зазор цвета
 * поверхности 2 px и кольцо токена `--outlier-ring`: 1,5 px — в 2–3 раза от обычной цены, 3 px — в 3 раза и больше.
 */
export function ringStyle(step: 0 | 1 | 2): CSSProperties {
  if (step === 0) return {};
  const ring = step === 1 ? 1.5 : 3;
  return { boxShadow: `0 0 0 2px var(--bg-surface), 0 0 0 ${2 + ring}px var(--outlier-ring)` };
}
