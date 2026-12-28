import { describe, expect, it } from "vitest";

import type { TenderCard, TenderOurClass } from "@/types/domain";

import { cell, richCard } from "./cardTestData";
import { CLASS_LABEL_ID, layoutScheme, schemeHeight } from "./schemeGeometry";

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

  it("номера выбывших у одной станции не налезают друг на друга", () => {
    const base = richCard();
    const card = {
      ...base,
      cells: base.cells
        .filter((c) => !(c.round_id === 3001 && (c.package_id === 505 || c.package_id === 504)))
        .concat(
          cell(3001, 504, 7004, "18000000000.00", "1.00"),
          cell(3001, 505, 7005, "18000000000.00", "1.00"),
        )
        .filter((c) => !(c.round_id === 3002 && c.package_id === 505)),
    };
    const result = layout(card);
    const ys = [504, 505].map((id) => result.labels.find((l) => l.packageId === id)!.y).sort((a, b) => a - b);
    expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(18);
  });

  it.each([2, 9, 14])("%i выбывших с одной нижней ценой: кружки целиком внутри строки и не налезают", (count) => {
    const base = richCard();
    const ids = Array.from({ length: count }, (_, i) => 600 + i);
    const card: TenderCard = {
      ...base,
      participants: [...ids, 700].map((package_id, i) => ({ ...base.participants[0], package_id, no: i + 1 })),
      cells: [
        ...ids.map((id, i) => cell(3001, id, 100 + i, "100.00", "100.00")),
        cell(3002, 700, 200, "200.00", "200.00"),
      ],
      verdict: null,
    };
    const ys = layout(card)
      .labels.filter((l) => l.packageId !== 700)
      .map((l) => l.y)
      .sort((a, b) => a - b);
    expect(ys).toHaveLength(count);
    expect(ys[0] - 8.5).toBeGreaterThanOrEqual(0);
    expect(ys.at(-1)! + 8.5).toBeLessThanOrEqual(schemeHeight(card));
    for (let i = 1; i < ys.length; i += 1) expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(18 - 1e-9);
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
