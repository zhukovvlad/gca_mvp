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

/**
 * Ступень выброса по готовому отношению цены договора к обычной цене вида: 1 — в 2–3 раза в любую сторону,
 * 2 — в 3 раза и больше, 0 — нет. Деньги не считаются: сравнивается отношение, посчитанное сервером.
 */
export function outlierStep(ratio: number): 0 | 1 | 2 {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return 0;
  const times = Math.max(ratio, 1 / ratio);
  if (times >= AROUND_MEDIAN_SPAN - 1e-9) return 2;
  if (times >= AROUND_MEDIAN_FAR - 1e-9) return 1;
  return 0;
}

/** Договор «далеко» от медианы: в два раза и больше в любую сторону. */
export function isFarFromMedian(ratio: number): boolean {
  return ratio > AROUND_MEDIAN_FAR || ratio < 1 / AROUND_MEDIAN_FAR;
}

// ---------------------------------------------------------------------------
//  Логарифмическая ось карточки «Цен работ»: облако и мини-шкалы вариантов (дизайн §6.3, §6.4)
// ---------------------------------------------------------------------------

export interface LogRange {
  lo: number;
  hi: number;
}

/** Ось уже этой кратности расширяется вокруг середины: точки не слипаются в одну черту. */
const LOG_MIN_SPAN = 2.2;
const LOG_WIDEN = 1.6;

/**
 * Границы логарифмической оси по ценам (числа, не деньги: на вход идёт `Number()` строк ответа). `trim` —
 * мини-шкалы вариантов: края берутся по 3-му и 97-му процентилю, редкие выбросы остаются за краем и рисуются
 * квадратом; без него — облако, где ось охватывает все точки. Нет положительных значений — ось 1…10.
 */
export function logRange(values: number[], options: { trim?: boolean } = {}): LogRange {
  const sorted = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return { lo: 1, hi: 10 };
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
  const trim = options.trim === true;
  const pad = trim ? 1.15 : 1.12;
  let lo = (trim ? pick(0.03) : sorted[0]) / pad;
  let hi = (trim ? pick(0.97) : sorted[sorted.length - 1]) * pad;
  if (hi / lo < LOG_MIN_SPAN) {
    const mid = Math.sqrt(hi * lo);
    lo = mid / LOG_WIDEN;
    hi = mid * LOG_WIDEN;
  }
  return { lo, hi };
}

/** Положение цены на логарифмической оси, 0…1; цена не больше нуля или не число — левый край. */
export function logPosition(value: number, range: LogRange): number {
  if (!(value > 0) || !Number.isFinite(value)) return 0;
  const share = (Math.log(value) - Math.log(range.lo)) / (Math.log(range.hi) - Math.log(range.lo));
  return Math.max(0, Math.min(1, share));
}

/** Цена за краем оси (рисуется квадратом, а не кругом). */
export function isOutOfLogRange(value: number, range: LogRange): boolean {
  return value < range.lo || value > range.hi;
}

/** Риски ближе этой доли логарифмической ширины оси друг к другу сливаются: остаётся первая. */
const TICK_MIN_GAP = 0.08;

/** Круглые наборы множителей: от редкого к частому; частые пробуются, когда редкий даёт меньше трёх рисок. */
const COARSE_SETS = [[1, 2, 5], [1, 2.5, 5], [1, 3], [1]];
const FINE_SETS = [
  [1, 1.5, 2, 3, 5, 7],
  [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8],
];

function ticksOf(range: LogRange, set: number[]): number[] {
  const ticks: number[] = [];
  for (let e = Math.floor(Math.log10(range.lo)) - 1; e <= Math.ceil(Math.log10(range.hi)); e += 1) {
    for (const m of set) {
      const t = m * 10 ** e;
      if (t >= range.lo && t <= range.hi) ticks.push(t);
    }
  }
  return ticks;
}

/** Убирает риску, которая ближе к предыдущей, чем `TICK_MIN_GAP` логарифмической ширины оси. */
function thinTicks(ticks: number[], range: LogRange): number[] {
  const width = Math.log(range.hi) - Math.log(range.lo);
  const kept: number[] = [];
  for (const t of ticks) {
    const last = kept[kept.length - 1];
    if (last === undefined || (Math.log(t) - Math.log(last)) / width >= TICK_MIN_GAP) kept.push(t);
  }
  return kept;
}

/** Пять равноудалённых по логарифму рисок, округлённых до `digits` значащих цифр; вне оси — отброшены. */
function evenTicks(range: LogRange, digits: number): number[] {
  const low = Math.log(range.lo);
  const high = Math.log(range.hi);
  const found = new Set<number>();
  for (let k = 0; k <= 4; k += 1) {
    const t = Math.exp(low + (high - low) * (0.1 + 0.2 * k));
    const unit = 10 ** (Math.floor(Math.log10(t)) - digits + 1);
    found.add(Math.round(t / unit) * unit);
  }
  return [...found].filter((t) => t >= range.lo && t <= range.hi).sort((x, y) => x - y);
}

/**
 * Риски оси: 1, 2, 5 × 10^k; если рисок больше восьми — реже (1, 2,5, 5), затем 1, 3, затем только 1. Узкая ось
 * с меньше чем тремя рисками берёт пять рисок по логарифму, округлённых до старшего разряда; риска, округлённая
 * за край оси, отбрасывается (край подписан только тем, что на нём есть). Если округление слило соседние
 * (900 тыс и 1 млн) или рисок осталось меньше трёх, пробуются более частые круглые наборы, затем округление
 * до двух значащих цифр. В любом наборе близкие риски (меньше 8 % ширины оси) не рисуются.
 */
export function logTicks(range: LogRange): number[] {
  let ticks: number[] = [];
  for (const set of COARSE_SETS) {
    ticks = thinTicks(ticksOf(range, set), range);
    if (ticks.length <= 8) break;
  }
  if (ticks.length >= 3) return ticks;
  const rounded = evenTicks(range, 1);
  // Округление ничего не потеряло (28 тыс – 95 тыс: 30, 40, 50, 70, 80) — оставляем как есть.
  if (rounded.length >= 3 && thinTicks(rounded, range).length === rounded.length) return rounded;
  for (const set of FINE_SETS) {
    const fine = thinTicks(ticksOf(range, set), range);
    if (fine.length >= 3 && fine.length <= 8) return fine;
  }
  const precise = thinTicks(evenTicks(range, 2), range);
  const coarse = thinTicks(rounded, range);
  return precise.length > coarse.length ? precise : coarse;
}

/** Подпись риски: «20 тыс», «1 млн», меньше десяти тысяч — число как есть. */
export function tickLabel(value: number): string {
  const nb = "\u00a0";
  const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, nb);
  if (value >= 1e6) {
    const millions = Math.round((value / 1e6) * 10) / 10;
    return `${group(millions).replace(".", ",")}${nb}млн`;
  }
  if (value >= 1e4) return `${group(Math.round(value / 1e3))}${nb}тыс`;
  return group(Number.isInteger(value) ? value : Math.round(value * 100) / 100).replace(".", ",");
}
