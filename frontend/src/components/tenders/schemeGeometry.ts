/**
 * Геометрия схемы торга: линии участников над столбцами этапов. На вход идут `Number()` от сумм без НДС,
 * на выход — только координаты; денег здесь не печатают и не складывают.
 */
import { scaleRange } from "@/lib/scaleGeometry";
import type { TenderCard, TenderOurClass } from "@/types/domain";

import { rankedRound } from "./biddingModel";

export interface SchemeStation {
  roundId: number;
  x: number;
}
export interface SchemeLine {
  packageId: number;
  no: number;
  points: { roundId: number; x: number; y: number }[];
  endsEarly: boolean;
}
export interface SchemeLayout {
  lines: SchemeLine[];
  /** Имена справа: участники последнего этапа и «Наш договор класса». Выбывших ставит `placeExitNames`. */
  labels: { packageId: number; y: number }[];
  classLine: { x: number; y: number }[] | null;
}

/** Подпись пунктира «Наш договор класса» среди имён участников. */
export const CLASS_LABEL_ID = -1;

const TOP = 30;
const BOTTOM = 16;
const NAME_STEP = 23;
const TAG_STEP = 18;
/** Полувысота имени выбывшего с запасом — ближе этого к краю строки столбик имён не стоит. */
const TAG_EDGE = 9;

function participantsOnFinal(card: TenderCard): number {
  const final = rankedRound(card);
  return card.cells.filter((c) => c.round_id === final?.id && c.estimate_id !== null && c.kp_total !== null).length;
}

/** Сколько участников закончило торг на одном этапе, не дойдя до последнего: самый плотный столбик имён. */
function densestExit(card: TenderCard): number {
  const final = rankedRound(card);
  const stageNo = new Map(card.rounds.map((r) => [r.id, r.stage_no]));
  const exits = new Map<number, number>();
  for (const { package_id } of card.participants) {
    const priced = card.cells.filter((c) => c.package_id === package_id && c.estimate_id !== null && c.kp_total !== null);
    if (priced.length === 0) continue;
    const last = priced.reduce((a, b) => (stageNo.get(b.round_id)! > stageNo.get(a.round_id)! ? b : a)).round_id;
    if (last !== final?.id) exits.set(last, (exits.get(last) ?? 0) + 1);
  }
  return Math.max(0, ...exits.values());
}

/** Высота строки схемы известна до измерения ширины: таблица не прыгает, когда схема дорисовывается. */
export function schemeHeight(card: TenderCard): number {
  const tags = 2 * TAG_EDGE + (densestExit(card) - 1) * TAG_STEP;
  return Math.max(210, 40 + participantsOnFinal(card) * 25, tags);
}

export function layoutScheme(
  card: TenderCard,
  ourClass: TenderOurClass | undefined,
  stations: readonly SchemeStation[],
  height: number,
): SchemeLayout {
  const final = rankedRound(card);
  const ordered = [...card.rounds].sort((a, b) => a.stage_no - b.stage_no);
  const xOf = new Map(stations.map((s) => [s.roundId, s.x]));

  const raw = [...card.participants]
    .sort((a, b) => a.no - b.no)
    .map((participant) => ({
      participant,
      points: ordered.flatMap((round) => {
        const cell = card.cells.find((c) => c.round_id === round.id && c.package_id === participant.package_id);
        const x = xOf.get(round.id);
        if (x === undefined || !cell?.kp_total || cell.offer_id === null || cell.estimate_id === null) return [];
        return [{ roundId: round.id, x, value: Number(cell.kp_total.net) }];
      }),
    }))
    .filter((line) => line.points.length > 0);

  const ours =
    ourClass && ourClass.reason === null
      ? ordered.flatMap((round) => {
          const whole = ourClass.rounds.find((r) => r.round_id === round.id)?.whole;
          const x = xOf.get(round.id);
          return whole && x !== undefined ? [{ roundId: round.id, x, value: Number(whole.net) }] : [];
        })
      : [];

  const values = [...raw.flatMap((line) => line.points), ...ours].map((p) => p.value);
  const { min, max } = scaleRange(values);
  const yOf = (value: number) => TOP + ((max - value) / (max - min)) * (height - TOP - BOTTOM);

  const lines: SchemeLine[] = raw.map(({ participant, points }) => ({
    packageId: participant.package_id,
    no: participant.no,
    points: points.map(({ roundId, x, value }) => ({ roundId, x, y: yOf(value) })),
    endsEarly: points[points.length - 1].roundId !== final?.id,
  }));

  const lastY = (line: SchemeLine) => line.points[line.points.length - 1].y;
  const classOnFinal = ours.find((p) => p.roundId === final?.id);
  const names = lines.filter((l) => !l.endsEarly).map((l) => ({ packageId: l.packageId, y: lastY(l) }));
  if (classOnFinal) names.push({ packageId: CLASS_LABEL_ID, y: yOf(classOnFinal.value) });

  return {
    lines,
    labels: spreadNames(names, height),
    classLine: ours.length > 0 ? ours.map(({ x, value }) => ({ x, y: yOf(value) })) : null,
  };
}

/** Имена разводятся в обе стороны от своих цен, порядок цен сохраняется. */
function spreadNames(labels: { packageId: number; y: number }[], height: number) {
  const step = Math.min(NAME_STEP, (height - 24) / Math.max(1, labels.length - 1));
  return spread(labels, step, 12, height - 10);
}

/** Сдвиг вниз от цены, затем вверх от нижнего края: шаг выдержан, все подписи между `top` и `bottom`. */
function spread(labels: { packageId: number; y: number }[], step: number, top: number, bottom: number) {
  const sorted = [...labels].sort((a, b) => a.y - b.y);
  let previous = top - step;
  for (const label of sorted) previous = label.y = Math.max(label.y, previous + step);
  let limit = bottom;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    sorted[i].y = Math.min(sorted[i].y, limit);
    limit = sorted[i].y - step;
  }
  return sorted;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Занятое на картинке: отрезок толщиной `2 * radius`; узел линии — отрезок нулевой длины. */
export interface Obstacle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  radius: number;
}

export type Measure = (text: string) => number;

export const boxesOverlap = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Пересекает ли отрезок прямоугольник, расширенный на радиус отрезка. */
export function segmentHitsBox({ x1, y1, x2, y2, radius }: Obstacle, box: Box): boolean {
  let from = 0;
  let to = 1;
  const sides: [number, number][] = [
    [x1 - x2, x1 - (box.left - radius)],
    [x2 - x1, box.right + radius - x1],
    [y1 - y2, y1 - (box.top - radius)],
    [y2 - y1, box.bottom + radius - y1],
  ];
  for (const [speed, room] of sides) {
    if (speed === 0) {
      if (room < 0) return false;
    } else if (speed < 0) from = Math.max(from, room / speed);
    else to = Math.min(to, room / speed);
  }
  return from <= to;
}

/** Линии участников с узлами, точки пунктира и выноски к именам справа. */
export function schemeObstacles(layout: SchemeLayout, hot: number | undefined, leaders: Obstacle[] = []): Obstacle[] {
  const dot = (p: { x: number; y: number }, radius: number) => ({ x1: p.x, y1: p.y, x2: p.x, y2: p.y, radius });
  const lines = layout.lines.flatMap((line) => {
    const isHot = line.packageId === hot;
    return [
      ...line.points.map((p) => dot(p, isHot ? 9.5 : 6)),
      ...line.points.slice(1).map((p, i) => ({
        x1: line.points[i].x,
        y1: line.points[i].y,
        x2: p.x,
        y2: p.y,
        radius: isHot ? 4 : 2,
      })),
    ];
  });
  const ours = (layout.classLine ?? []).map((p, i, all) => {
    const previous = all[Math.max(0, i - 1)];
    return { x1: previous.x, y1: previous.y, x2: p.x, y2: p.y, radius: 3 };
  });
  return [...lines, ...ours, ...leaders];
}

/** Имя без формы собственности и внешних кавычек. */
export function shortName(title: string): string {
  return title
    .replace(/^(ООО|ОАО|АО|ПАО|ЗАО|ИП)\s+/, "")
    .replace(/^[«"](.*)[»"]$/, "$1");
}

export function cutToWidth(text: string, width: number, measure: Measure): string {
  if (measure(text) <= width) return text;
  let kept = text;
  while (kept.length > 1 && measure(`${kept}…`) > width) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}…`;
}

export interface ExitName {
  packageId: number;
  text: string;
  /** Начало подписи и её середина по высоте. */
  x: number;
  y: number;
  /** Конец линии участника. */
  end: { roundId: number; x: number; y: number };
  /** Имя отодвинуто от конца линии — к нему идёт выноска. */
  shifted: boolean;
  box: Box;
}

const NAME_HALF = 8;
const EXIT_GAP = 13;
const SHIFT_X = 14;
const SHIFTS = [0, -14, 14, -20, 20, -28, 28, -38, 38, -50, 50, -64, 64, -80, 80];

/**
 * Имена выбывших у конца их линии: сначала рядом, затем всё дальше по высоте. Друг на друга и на выноски имя
 * не садится никогда, на линии — только когда чище места нет. `taken` — занятое под имена и выноски.
 */
export function placeExitNames(
  lines: readonly SchemeLine[],
  stations: readonly SchemeStation[],
  options: { width: number; height: number; obstacles: readonly Obstacle[]; measure: Measure; nameOf: (packageId: number) => string },
): { names: ExitName[]; taken: Box[] } {
  const { width, height, obstacles, measure, nameOf } = options;
  const columns = stations.map((s) => s.x).sort((a, b) => a - b);
  const exits = lines
    .filter((line) => line.endsEarly)
    .map((line) => ({ packageId: line.packageId, end: line.points[line.points.length - 1] }))
    .sort((a, b) => a.end.x - b.end.x || a.end.y - b.end.y);

  const taken: Box[] = [];
  const names: ExitName[] = [];
  const rounds = [...new Set(exits.map((e) => e.end.roundId))];
  for (const roundId of rounds) {
    const column = exits
      .filter((e) => e.end.roundId === roundId)
      .map(({ packageId, end }) => {
        const next = columns.find((x) => x > end.x) ?? width;
        const text = cutToWidth(shortName(nameOf(packageId)), next - end.x - 48, measure);
        return { packageId, end, text, width: measure(text) };
      });
    const near = nearestSpots(column, taken, obstacles, height);
    // Поодиночке столбик оставил щели и кому-то места не хватило — тогда все имена равным шагом.
    const placed = near.length === column.length ? near : evenSpots(column, height);
    for (const name of placed) {
      const { end, x, y, shifted, box } = name;
      taken.push(box);
      if (shifted) taken.push(leaderBox(end, x, y));
      names.push(name);
    }
  }
  return { names, taken };
}

interface ExitDraft {
  packageId: number;
  text: string;
  width: number;
  end: ExitName["end"];
}

function exitName({ packageId, text, width, end }: ExitDraft, shift: number, x: number): ExitName {
  const y = end.y + shift;
  const box = { left: x - 2, top: y - NAME_HALF, right: x + width + 2, bottom: y + NAME_HALF };
  return { packageId, text, x, y, end, shifted: shift !== 0, box };
}

/** Выноска от конца линии к отодвинутому имени: наклонная и короткая полка перед именем. */
export function exitLeader(end: { x: number; y: number }, x: number, y: number): Obstacle[] {
  const from = { x: end.x + 6, y: end.y + Math.sign(y - end.y) * 4 };
  return [
    { x1: from.x, y1: from.y, x2: x - 6, y2: y, radius: 1 },
    { x1: x - 6, y1: y, x2: x - 3, y2: y, radius: 1 },
  ];
}

/** Выноска кончается за 3 px до имени: соседнее отодвинутое имя встаёт вровень с ним. */
const leaderBox = (end: { x: number; y: number }, x: number, y: number): Box => ({
  left: end.x + 4,
  top: Math.min(end.y, y) - 1,
  right: x - 3,
  bottom: Math.max(end.y, y) + 1,
});

/** Каждому имени — ближайшее к концу его линии и самое чистое место; кому не нашлось, того в ответе нет. */
function nearestSpots(
  column: readonly ExitDraft[],
  before: readonly Box[],
  obstacles: readonly Obstacle[],
  height: number,
): ExitName[] {
  const taken = [...before];
  const placed: Box[] = [];
  const shifts = [...SHIFTS];
  for (let far = 96; far < height; far += 16) shifts.push(-far, far);
  return column.flatMap((draft) => {
    let best: { cost: number; name: ExitName } | null = null;
    for (const shift of shifts) {
      const name = exitName(draft, shift, draft.end.x + EXIT_GAP + (shift ? SHIFT_X : 0));
      const { box } = name;
      if (box.top < 0 || box.bottom > height || taken.some((other) => boxesOverlap(box, other))) continue;
      // И наоборот: выноска к этому имени не идёт через уже поставленные.
      if (name.shifted && exitLeader(name.end, name.x, name.y).some((part) => placed.some((other) => segmentHitsBox(part, other)))) continue;
      const cost = obstacles.filter((o) => segmentHitsBox(o, box)).length * 100 + Math.abs(shift);
      if (!best || cost < best.cost) best = { cost, name };
    }
    if (!best) return [];
    const { name } = best;
    taken.push(name.box);
    placed.push(name.box);
    if (name.shifted) taken.push(leaderBox(name.end, name.x, name.y));
    return [name];
  });
}

/** Все имена столбика отодвинуты и разведены равным шагом; высота строки это вмещает. */
function evenSpots(column: readonly ExitDraft[], height: number): ExitName[] {
  const spots = spread(
    column.map((draft) => ({ packageId: draft.packageId, y: draft.end.y })),
    2 * NAME_HALF,
    NAME_HALF,
    height - NAME_HALF,
  );
  return spots.map(({ packageId, y }) => {
    const draft = column.find((d) => d.packageId === packageId)!;
    return { ...exitName(draft, y - draft.end.y, draft.end.x + EXIT_GAP + SHIFT_X), shifted: true };
  });
}

export interface SchemeSum {
  roundId: number;
  text: string;
  /** Начало подписи и её базовая линия. */
  x: number;
  y: number;
  box: Box;
}

/** Суммы выделенной линии — только на свободном месте; не нашлось — суммы нет, она есть в таблице. */
export function placeSums(
  sums: readonly { roundId: number; x: number; y: number; text: string; final: boolean }[],
  options: { height: number; obstacles: readonly Obstacle[]; taken: readonly Box[]; measure: Measure },
): SchemeSum[] {
  const { height, obstacles, measure } = options;
  const taken = [...options.taken];
  return sums.flatMap(({ roundId, x, y, text, final }) => {
    const w = measure(text);
    const spots = [[-w - 13, -12], [-w - 13, 24], [13, -12], [13, 24], [-w / 2, -17], [-w / 2, 29]];
    for (const [dx, dy] of spots) {
      // Правее последнего этапа идут выноски и имена.
      if (final && dx > 0) continue;
      const box = { left: x + dx - 2, top: y + dy - 13, right: x + dx + w + 2, bottom: y + dy + 3 };
      if (box.top < 0 || box.bottom > height) continue;
      if (obstacles.some((o) => segmentHitsBox(o, box)) || taken.some((other) => boxesOverlap(box, other))) continue;
      taken.push(box);
      return [{ roundId, text, x: x + dx, y: y + dy, box }];
    }
    return [];
  });
}

/** Ширина столбца мест одного этапа: вмещает «10 из 12». */
export const PLACE_WIDTH = 60;
/** Середина станции левее правого края столбца этапа на 28 px: имена начинаются на 12 px правее столбца. */
export const NAMES_FROM_STAGE_EDGE = 12;
/** От начала зоны имён до имени и от имени до мест. */
export const NAME_INSET = 26;
const ACTIONS_WIDTH = 44;
const MAX_STAGE = 440;
/** Уже этого сумма с флажком в столбец этапа не входит: раскладку отдаём браузеру. */
const MIN_FIXED_STAGE = 120;

export interface SchemeColumns {
  first: number;
  stage: number;
  totals: number[];
  actions: number;
  /** Справа помещаются имена целиком и места по этапам. */
  places: boolean;
}

/**
 * Ширины столбцов при схеме: справа — под имена и места, этапу — не шире 440, остальное первому столбцу.
 * `null` — раскладку решает браузер (узкое окно или тесный стол).
 */
export function schemeColumns(input: {
  width: number;
  viewport: number;
  stages: number;
  placeStages: number;
  nameWidth: number;
  /** Есть ли столбец «К нашему договору». */
  showOur: boolean;
}): SchemeColumns | null {
  const { width, viewport, stages, placeStages, nameWidth, showOur } = input;
  if (viewport <= 1000 || width <= 0 || stages === 0) return null;
  const scale = viewport >= 1700 ? 1.14 : 1;
  const base = (showOur ? [118, 118, 140] : [118, 118]).map((w) => w * scale);
  const sum = base.reduce((a, b) => a + b, 0);
  const min = Math.max(sum + ACTIONS_WIDTH, nameWidth + NAME_INSET + 28);
  const full = Math.max(min, nameWidth + 2 * NAME_INSET + 14 + placeStages * PLACE_WIDTH + 12);
  const minStage = viewport < 1341 ? 138 : 165;
  const minFirst = viewport < 1341 ? 250 : 290;
  const places = width - full - minFirst >= stages * minStage;
  const zone = places ? full : min;
  const wanted = Math.max(minStage, Math.min(MAX_STAGE, (width - zone - 320) / stages));
  const first = Math.max(minFirst, width - zone - stages * wanted);
  const stage = (width - zone - first) / stages;
  if (stage < MIN_FIXED_STAGE) return null;
  return {
    first,
    stage,
    totals: base.map((w) => w + ((zone - ACTIONS_WIDTH - sum) * w) / sum),
    actions: ACTIONS_WIDTH,
    places,
  };
}
