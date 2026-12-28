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
  /** У дошедшего до последнего этапа — имя справа, у выбывшего — номер у конца линии. */
  labels: { packageId: number; y: number }[];
  classLine: { x: number; y: number }[] | null;
}

/** Подпись пунктира «Наш договор класса» среди имён участников. */
export const CLASS_LABEL_ID = -1;

const TOP = 30;
const BOTTOM = 16;
const NAME_STEP = 23;
const TAG_STEP = 18;
/** Радиус кружка выбывшего 8,5 — ближе этого к краю строки его середина не стоит. */
const TAG_EDGE = 9;

function participantsOnFinal(card: TenderCard): number {
  const final = rankedRound(card);
  return card.cells.filter((c) => c.round_id === final?.id && c.estimate_id !== null && c.kp_total !== null).length;
}

/** Сколько участников закончило торг на одном этапе, не дойдя до последнего: самый плотный столбик кружков. */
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
    labels: [...spreadNames(names, height), ...spreadTags(lines.filter((l) => l.endsEarly), lastY, height)],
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

/** Номера выбывших: у каждой станции свой столбик кружков в пределах строки. */
function spreadTags(lines: SchemeLine[], lastY: (line: SchemeLine) => number, height: number) {
  const byRound = new Map<number, { packageId: number; y: number }[]>();
  for (const line of lines) {
    const { roundId } = line.points[line.points.length - 1];
    byRound.set(roundId, [...(byRound.get(roundId) ?? []), { packageId: line.packageId, y: lastY(line) }]);
  }
  return [...byRound.values()].flatMap((tags) => spread(tags, TAG_STEP, TAG_EDGE, height - TAG_EDGE));
}
