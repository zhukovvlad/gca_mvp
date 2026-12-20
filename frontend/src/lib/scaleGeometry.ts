/**
 * Геометрия шкал «цена за м²» и «наши цены и КП»: положение точек числами. Деньги здесь не печатаются
 * и не считаются: на вход идут `Number()` от строк ответа, на выход — доли оси и номера уровней
 * (дизайн §5.2; тот же приём, что `shareOf` в `breakdownModel.ts`).
 */

export interface ScalePoint {
  id: string;
  /** Положение на оси, доля 0…1 (пустая ось — 0,5). */
  x: number;
  /** Точка совпала с КП до копейки: рисуется общей отметкой, а не двумя. */
  coincidesWithKp: boolean;
}

export interface ScaleRange {
  min: number;
  max: number;
}

/** Поля оси по краям, доля размаха: точки не липнут к краю. */
const PAD = 0.04;
/** Окно вокруг единственной цены, доля самой цены. */
const SINGLE_WINDOW = 0.2;

/**
 * Границы оси. Все значения равны (или одно) — окно вокруг цены, а не нулевая ширина: деление на ноль
 * дало бы `NaN` у каждой координаты. Пустой набор — единичная ось.
 */
export function scaleRange(values: number[]): ScaleRange {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return { min: 0, max: 1 };
  let min = Math.min(...finite);
  let max = Math.max(...finite);
  if (max - min < 1) {
    const half = Math.max(Math.abs(min) * SINGLE_WINDOW, 1);
    min -= half;
    max += half;
  }
  const span = max - min;
  return { min: min - span * PAD, max: max + span * PAD };
}

/** «Круглые» шаги оси: 1, 2, 2,5, 5 × 10^k. */
const STEPS = [1, 2, 2.5, 5, 10];

/** Риски оси: не больше пяти делений круглым шагом. Пустая или перевёрнутая ось — без рисок. */
export function axisTicks(range: ScaleRange): number[] {
  const span = range.max - range.min;
  if (!(span > 0)) return [];
  const raw = span / 5;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = (STEPS.find((s) => s * magnitude >= raw) ?? 10) * magnitude;
  const ticks: number[] = [];
  for (let k = Math.ceil(range.min / step); k * step <= range.max; k += 1) ticks.push(k * step);
  return ticks;
}

/**
 * Точки на оси. Совпадение с КП решает вызывающий по строкам (`equalToKopeck`) и передаёт флагом `equalToKp`:
 * геометрия денег не сравнивает. Деления на ноль нет: пустая ось ставит точки по центру.
 */
export function placePoints(
  values: Array<{ id: string; value: number; equalToKp?: boolean }>,
  range: ScaleRange
): ScalePoint[] {
  const span = range.max - range.min;
  return values.map(({ id, value, equalToKp }) => ({
    id,
    x: span > 0 ? (value - range.min) / span : 0.5,
    coincidesWithKp: equalToKp === true,
  }));
}

/**
 * Уровни, на которые разведены точки, чтобы не налезали друг на друга: каждой точке — самый нижний уровень,
 * где в пределах `minGap` пикселей по оси ещё никого нет. Порядок входа — порядок размещения.
 */
export function stackLevels(positions: number[], minGap: number): number[] {
  const placed: Array<{ at: number; level: number }> = [];
  return positions.map((at) => {
    let level = 0;
    while (placed.some((p) => p.level === level && Math.abs(p.at - at) < minGap)) level += 1;
    placed.push({ at, level });
    return level;
  });
}

/** Ось «договоры вокруг медианы»: от ⅓× до 3× — левый и правый край (в обе стороны во столько раз). */
const AROUND_MEDIAN_SPAN = 3;
/** Дальше этой кратности (в любую сторону) договор рисуется «далёким». */
const AROUND_MEDIAN_FAR = 2;

/**
 * Положение договора на логарифмической оси ⅓× … 3×, проценты 0…100 (50 — медиана). Отношение за краем
 * оси прижимается к краю. Отношение не число или не больше нуля — середина: точка не должна уехать в
 * `NaN`. Деньги не печатаются: на вход идёт `Number()` отношения из ответа.
 */
export function aroundMedianPosition(ratio: number): number {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return 50;
  const share = Math.log(ratio) / Math.log(AROUND_MEDIAN_SPAN);
  return 50 + Math.max(-1, Math.min(1, share)) * 50;
}

/** Договор «далеко» от медианы: в два раза и больше в любую сторону. */
export function isFarFromMedian(ratio: number): boolean {
  return ratio > AROUND_MEDIAN_FAR || ratio < 1 / AROUND_MEDIAN_FAR;
}
