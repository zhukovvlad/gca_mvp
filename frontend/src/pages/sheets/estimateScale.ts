/** Положение точек на шкалах ориентира. Только геометрия: денег здесь не считают и не показывают. */

/** Шкала от самого дешёвого до самого дорогого значения с запасом по краям, в процентах. */
export function scaleOf(values: number[]): (value: number) => number {
  const low = Math.min(...values) * 0.97;
  const high = Math.max(...values) * 1.03;
  if (!(high > low)) return () => 50;
  return (value) => ((value - low) / (high - low)) * 100;
}

/** Точка строки статьи: доля от самой дорогой ставки этой статьи. */
export const rowPosition = (value: number, max: number): number => (max > 0 ? 2 + (value / max) * 96 : 50);

/**
 * Уровень подписи для отсортированных положений: две подписи встают в один ряд, только если между
 * серединами помещаются их половины. Положения и ширины — в процентах шкалы.
 */
export function labelLevels(positions: number[], widths: number[]): number[] {
  const last: number[] = [];
  return positions.map((x, i) => {
    let level = 0;
    while (last[level] !== undefined && x - positions[last[level]] < (widths[i] + widths[last[level]]) / 2) level++;
    last[level] = i;
    return level;
  });
}
