import { describe, expect, it } from "vitest";

import type { TenderCard, TenderOurClass } from "@/types/domain";

import { cell, richCard } from "./cardTestData";
import {
  boxesOverlap,
  CLASS_LABEL_ID,
  cutToWidth,
  exitLeader,
  layoutScheme,
  placeExitNames,
  placeSums,
  schemeColumns,
  schemeHeight,
  schemeObstacles,
  segmentHitsBox,
  shortName,
  type Box,
  type Obstacle,
} from "./schemeGeometry";

const stations = [
  { roundId: 3001, x: 100 },
  { roundId: 3002, x: 300 },
];

const our = (first: string, second: string): TenderOurClass => ({
  reason: null,
  contracts: 2,
  area: "1000",
  rounds: [
    { round_id: 3001, whole: { net: first, shown: first } },
    { round_id: 3002, whole: { net: second, shown: second } },
  ],
  cells: [],
});

const layout = (card: TenderCard, ourClass?: TenderOurClass) =>
  layoutScheme(card, ourClass, stations, schemeHeight(card));
const line = (card: TenderCard, packageId: number) => layout(card).lines.find((l) => l.packageId === packageId)!;
const yAt = (card: TenderCard, packageId: number, roundId: number) =>
  line(card, packageId).points.find((p) => p.roundId === roundId)!.y;

/** Карточка из двух этапов и участников с заданными суммами без НДС на последнем. */
function crowd(nets: string[]): TenderCard {
  const base = richCard();
  return {
    ...base,
    participants: nets.map((_, i) => ({ ...base.participants[0], package_id: 600 + i, no: i + 1 })),
    cells: nets.map((net, i) => cell(3002, 600 + i, 100 + i, net, net)),
    verdict: null,
  };
}

describe("layoutScheme", () => {
  it("выше — дороже, станции — по этапам, в пределах высоты", () => {
    const card = richCard();
    expect(yAt(card, 504, 3001)).toBeLessThan(yAt(card, 501, 3001));
    expect(yAt(card, 501, 3002)).toBeLessThan(yAt(card, 502, 3002));
    expect(line(card, 501).points.map((p) => p.x)).toEqual([100, 300]);
    for (const point of layout(card).lines.flatMap((l) => l.points)) {
      expect(point.y).toBeGreaterThanOrEqual(30);
      expect(point.y).toBeLessThanOrEqual(schemeHeight(card) - 16);
    }
  });

  it("форма считается по суммам без НДС: суммы с налогом её не меняют", () => {
    const card = richCard();
    const taxed = {
      ...card,
      cells: card.cells.map((c) => (c.kp_total ? { ...c, kp_total: { net: c.kp_total.net, shown: "1.00" } } : c)),
    };
    expect(layout(taxed)).toEqual(layout(card));
  });

  it("КП без ставки точки не имеет, пропущенный этап без станции, у выбывшего endsEarly", () => {
    const card = richCard();
    expect(layout(card).lines.map((l) => l.packageId).sort()).toEqual([501, 502, 504, 505]);
    expect(line(card, 505).points.map((p) => p.roundId)).toEqual([3002]);
    expect(line(card, 504).points.map((p) => p.roundId)).toEqual([3001]);
    expect(line(card, 504).endsEarly).toBe(true);
    expect(line(card, 501).endsEarly).toBe(false);
  });

  it("пунктир нашего договора — по этапам, без ответа и при причине его нет", () => {
    const card = richCard();
    const lines = layout(card, our("15000000000", "15500000000")).classLine!;
    expect(lines.map((p) => p.x)).toEqual([100, 300]);
    expect(lines[1].y).toBeLessThan(lines[0].y);
    expect(layout(card).classLine).toBeNull();
    expect(layout(card, { ...our("1", "2"), reason: "no_area" }).classLine).toBeNull();
    expect(layout(card).labels.some((l) => l.packageId === CLASS_LABEL_ID)).toBe(false);
  });

  it("подписи имён стоят в порядке цен и не ближе наименьшего шага", () => {
    const card = crowd(["1000", "10000", "1005", "1010", "995", "10010", "5000", "5010", "5020"].map((v) => `${v}00000`));
    const height = schemeHeight(card);
    const labels = layoutScheme(card, our("100000000", "100200000"), stations, height).labels;
    expect(labels.map((l) => l.packageId)).toEqual([605, 601, 608, 607, 606, 603, 602, CLASS_LABEL_ID, 600, 604]);
    for (let i = 1; i < labels.length; i += 1) {
      expect(labels[i].y - labels[i - 1].y).toBeGreaterThanOrEqual(23 - 1e-9);
    }
    expect(labels[0].y).toBeGreaterThanOrEqual(12);
    expect(labels.at(-1)!.y).toBeLessThanOrEqual(height - 10);
  });

  it("все суммы равны и станций нет — без NaN", () => {
    const equal = crowd(["5000000", "5000000", "5000000"]);
    const result = layout(equal, our("5000000", "5000000"));
    const numbers = [
      ...result.lines.flatMap((l) => l.points.flatMap((p) => [p.x, p.y])),
      ...result.labels.map((l) => l.y),
      ...result.classLine!.map((p) => p.y),
    ];
    expect(numbers.every(Number.isFinite)).toBe(true);
    const empty = layoutScheme(richCard(), undefined, [], 210);
    expect(empty).toEqual({ lines: [], labels: [], classLine: null });
  });

  it("высота известна из карточки: не меньше 210 и по строке на участника последнего этапа", () => {
    expect(schemeHeight(richCard())).toBe(210);
    expect(schemeHeight(crowd(Array.from({ length: 9 }, () => "1000000")))).toBe(40 + 9 * 25);
  });
});

const measure = (text: string) => text.length * 7;

/** Независимая сверка: точки вдоль отрезка против прямоугольника. */
const touches = (box: Box, o: Obstacle) =>
  Array.from({ length: 201 }, (_, i) => i / 200).some((t) => {
    const x = o.x1 + (o.x2 - o.x1) * t;
    const y = o.y1 + (o.y2 - o.y1) * t;
    return x > box.left - o.radius && x < box.right + o.radius && y > box.top - o.radius && y < box.bottom + o.radius;
  });

const overlapping = (boxes: Box[]) =>
  boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => boxesOverlap(a, b)));

/** `count` выбывших после этапа 1 с суммами почти у одной высоты и один дошедший. */
function exitsCard(count: number): TenderCard {
  const base = richCard();
  const ids = Array.from({ length: count }, (_, i) => 600 + i);
  return {
    ...base,
    participants: [...ids, 700].map((package_id, i) => ({
      ...base.participants[0],
      package_id,
      no: i + 1,
      title: `ООО «Участник ${package_id}»`,
    })),
    cells: [
      ...ids.map((id, i) => cell(3001, id, 100 + i, `${100 + i}.00`, "1.00")),
      cell(3001, 700, 199, "105.00", "1.00"),
      cell(3002, 700, 200, "200.00", "200.00"),
    ],
    verdict: null,
  };
}

function exitsOf(card: TenderCard) {
  const height = schemeHeight(card);
  const result = layoutScheme(card, undefined, stations, height);
  const obstacles = schemeObstacles(result, 700);
  const nameOf = (id: number) => card.participants.find((p) => p.package_id === id)!.title;
  return { height, result, obstacles, ...placeExitNames(result.lines, stations, { width: 600, height, obstacles, measure, nameOf }) };
}

describe("имена выбывших", () => {
  it.each([2, 9, 14])("%i выбывших у одной станции: имена внутри строки и не пересекаются", (count) => {
    const { names, height } = exitsOf(exitsCard(count));
    expect(names).toHaveLength(count);
    expect(overlapping(names.map((n) => n.box))).toEqual([]);
    for (const { box } of names) {
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(height);
    }
    expect(names.some((n) => n.shifted)).toBe(true);
    expect(names.every((n) => n.shifted || n.y === n.end.y)).toBe(true);
  });

  it("выноска — занятое место: чужое имя на неё не садится", () => {
    const { names, taken } = exitsOf(exitsCard(6));
    expect(taken.length).toBe(names.length + names.filter((n) => n.shifted).length);
    expect(overlapping(names.map((n) => n.box))).toEqual([]);
  });

  /** Имена выбывших по суммам участников на двух этапах, `null` — выбыл после первого. */
  const columnOf = (nets: [number, number | null][]) => {
    const height = 210;
    const base = richCard();
    const card: TenderCard = {
      ...base,
      participants: nets.map((_, i) => ({ ...base.participants[0], package_id: 600 + i, no: i + 1 })),
      cells: nets.flatMap(([first, last], i) => [
        cell(3001, 600 + i, 100 + i, `${first}`, `${first}`),
        ...(last === null ? [] : [cell(3002, 600 + i, 200 + i, `${last}`, `${last}`)]),
      ]),
      verdict: null,
    };
    const at = [
      { roundId: 3001, x: 120 },
      { roundId: 3002, x: 270 },
    ];
    const result = layoutScheme(card, undefined, at, height);
    return placeExitNames(result.lines, at, {
      width: 600,
      height,
      obstacles: schemeObstacles(result, undefined),
      measure: (text) => text.length * 6,
      nameOf: (id) => `Участник ${id - 599}`,
    }).names;
  };
  const crossed = (names: ReturnType<typeof columnOf>) =>
    names.flatMap((a) =>
      names
        .filter((b) => a !== b && a.shifted && exitLeader(a.end, a.x, a.y).some((part) => segmentHitsBox(part, b.box)))
        .map((b) => `${a.packageId}→${b.packageId}`),
    );

  it("выноска не проходит через имя, поставленное раньше неё", () => {
    const names = columnOf([[123, null], [175, null], [87, null], [181, null], [55, null], [91, null], [59, 153], [106, 49]]);
    expect(names).toHaveLength(6);
    expect(names.some((name) => name.shifted)).toBe(true);
    expect(crossed(names)).toEqual([]);
  });

  it("на любом столбике до одиннадцати выбывших имена и выноски не мешают друг другу", () => {
    let seed = 7;
    const next = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    for (let run = 0; run < 400; run += 1) {
      const nets = Array.from({ length: 2 + next(10) }, (): [number, null] => [50 + next(140), null]);
      const names = columnOf([...nets, [50 + next(140), 50 + next(140)]]);
      const overlaps = names.flatMap((a, i) => names.slice(i + 1).filter((b) => boxesOverlap(a.box, b.box)));
      expect({ nets, count: names.length, crossed: crossed(names), overlaps: overlaps.length }).toEqual({
        nets,
        count: nets.length,
        crossed: [],
        overlaps: 0,
      });
    }
  });

  it("имя без формы собственности и кавычек, сокращено до ширины до следующей станции", () => {
    expect(shortName("ООО «Альфа Строй»")).toBe("Альфа Строй");
    expect(shortName('АО "Бета"')).toBe("Бета");
    expect(shortName("Гамма")).toBe("Гамма");
    const card = exitsCard(1);
    card.participants[0].title = "ООО «Очень длинное название подрядной организации»";
    const { names } = exitsOf(card);
    expect(names[0].text).toMatch(/^Очень длинное.*…$/);
    expect(measure(names[0].text)).toBeLessThanOrEqual(300 - 100 - 48);
    expect(cutToWidth("abc", 100, measure)).toBe("abc");
  });
});

describe("суммы выделенной линии", () => {
  const spots = (card: TenderCard, id: number) => {
    const height = schemeHeight(card);
    const result = layoutScheme(card, undefined, stations, height);
    const obstacles = schemeObstacles(result, id);
    const line = result.lines.find((l) => l.packageId === id)!;
    const sums = placeSums(
      line.points.map((p) => ({ ...p, text: "17,00", final: p.roundId === 3002 })),
      { height, obstacles, taken: [], measure },
    );
    return { sums, obstacles, height };
  };

  it("не пересекают друг друга и ни одну линию, а на последнем этапе не заходят правее станции", () => {
    for (const card of [richCard(), exitsCard(9)]) {
      for (const { package_id } of card.participants) {
        if (!layout(card).lines.some((l) => l.packageId === package_id)) continue;
        const { sums, obstacles, height } = spots(card, package_id);
        expect(overlapping(sums.map((s) => s.box))).toEqual([]);
        for (const sum of sums) {
          expect(obstacles.filter((o) => touches(sum.box, o))).toEqual([]);
          expect(sum.box.top).toBeGreaterThanOrEqual(0);
          expect(sum.box.bottom).toBeLessThanOrEqual(height);
          if (sum.roundId === 3002) expect(sum.x).toBeLessThan(300);
        }
      }
    }
  });

  it("свободного места нет — суммы нет", () => {
    const wall = { x1: 0, y1: 100, x2: 600, y2: 100, radius: 100 };
    const point = [{ roundId: 3001, x: 100, y: 100, text: "17,00", final: false }];
    expect(placeSums(point, { height: 210, obstacles: [wall], taken: [], measure })).toEqual([]);
    expect(placeSums(point, { height: 210, obstacles: [], taken: [], measure })).toHaveLength(1);
  });

  it("отрезок и прямоугольник: касание радиусом, мимо и насквозь", () => {
    const box = { left: 10, top: 10, right: 20, bottom: 20 };
    const at = (x1: number, y1: number, x2: number, y2: number, radius = 0) =>
      segmentHitsBox({ x1, y1, x2, y2, radius }, box);
    expect(at(0, 15, 30, 15)).toBe(true);
    expect(at(0, 0, 30, 5)).toBe(false);
    expect(at(0, 8, 30, 8, 3)).toBe(true);
    expect(at(0, 40, 40, 0)).toBe(true);
    expect(at(25, 15, 25, 15, 4)).toBe(false);
  });
});

describe("ширины столбцов при схеме", () => {
  const input = { width: 1600, viewport: 1700, stages: 2, placeStages: 2, nameWidth: 120, showOur: true };
  const total = (c: NonNullable<ReturnType<typeof schemeColumns>>, stages: number) =>
    c.first + c.stage * stages + c.totals.reduce((a, b) => a + b, 0) + c.actions;

  it("сумма равна ширине таблицы, этапу не больше 440, правая зона — под имена и места", () => {
    const columns = schemeColumns(input)!;
    expect(total(columns, 2)).toBeCloseTo(1600);
    expect(columns.places).toBe(true);
    expect(columns.stage).toBeLessThanOrEqual(440);
    expect(columns.totals).toHaveLength(3);
    const wide = schemeColumns({ ...input, width: 2400 })!;
    expect(wide.stage).toBe(440);
    expect(total(wide, 2)).toBeCloseTo(2400);
  });

  it("этапу меньше порога — мест нет, зона по именам и заголовкам", () => {
    const columns = schemeColumns({ ...input, width: 1080, viewport: 1280, stages: 3, placeStages: 3 })!;
    expect(columns.places).toBe(false);
    expect(total(columns, 3)).toBeCloseTo(1080);
  });

  it("узкое окно и тесная таблица — раскладка браузера", () => {
    expect(schemeColumns({ ...input, viewport: 1000 })).toBeNull();
    expect(schemeColumns({ ...input, width: 0 })).toBeNull();
    expect(schemeColumns({ ...input, width: 900, viewport: 1024, stages: 6 })).toBeNull();
  });
});
