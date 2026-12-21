import type { WorkPriceCloudPoint } from "@/types/domain";

/** Высота облака в координатах SVG. */
export const CLOUD_HEIGHT = 230;
/** Высота, в которую укладывается рой: дальше точка не помещается и уходит в «+N». */
export const SWARM_LIMIT = (CLOUD_HEIGHT - 40) / 2 - 2;
const MAX_ATTEMPTS = 4;

/**
 * Точка облака: один договор и одна показанная цена на несколько работ — одна метка (это одно ценовое решение,
 * а не много). У одиночной точки `points` из одного элемента.
 */
export interface CloudDot {
  /** Точки пар «контекст × договор», слитые в метку; первая — та, к которой ведёт нажатие. */
  points: WorkPriceCloudPoint[];
  /** Первая точка группы: цена, вид, договор, отношение к обычной цене. */
  point: WorkPriceCloudPoint;
  lines: number;
}

/** Слияние точек одного договора с одной ценой в рублях (как цена видна на экране), одним фасетом, ступенью и направлением выброса. */
export function groupCloud(points: WorkPriceCloudPoint[], priceKey: (price: string) => string): CloudDot[] {
  const groups = new Map<string, CloudDot>();
  for (const point of points) {
    const key = `${point.contract_id}|${priceKey(point.price)}|${point.in_filter}|${point.outlier}|${point.outlier_above}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { points: [point], point, lines: point.lines });
    else {
      group.points.push(point);
      group.lines += point.lines;
    }
  }
  return [...groups.values()];
}

export interface PlacedPoint {
  dot: CloudDot;
  x: number;
  y: number;
  r: number;
}

/** Радиус точки по числу строк (размер — «больше строк — крупнее»), с запасом на сжатие при тесноте. */
export function radius(dot: CloudDot, scale: number): number {
  const count = dot.points.length;
  return count >= 5 ? Math.min(19, 10 + Math.sqrt(count) * 0.8) : Math.min(12, 4.5 + Math.sqrt(dot.lines) * 1.6) * scale;
}

/**
 * Рой точек: каждая точка — на своей цене по оси X, по Y сдвигается от середины, пока не перестанет налезать на
 * уже поставленные. Точка, которой не хватило высоты, уходит в `overflow` («+N»); при переполнении размеры
 * сжимаются, до четырёх попыток. Деньги не считаются: `x` приходит готовой координатой оси.
 */
export function layoutCloud(
  dots: CloudDot[],
  xOf: (dot: CloudDot) => number
): { placed: PlacedPoint[]; overflow: Array<{ dot: CloudDot; x: number }> } {
  let scale = dots.length > 260 ? 0.75 : 1;
  let placed: PlacedPoint[] = [];
  let overflow: Array<{ dot: CloudDot; x: number }> = [];
  const sorted = [...dots].sort((a, b) => b.lines - a.lines || Number(a.point.price) - Number(b.point.price));
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    placed = [];
    overflow = [];
    for (const dot of sorted) {
      const x = xOf(dot);
      const r = radius(dot, scale);
      let y: number | null;
      for (let k = 0; ; k += 1) {
        const candidate = k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 2;
        const free = placed.every((q) => (q.x - x) ** 2 + (q.y - candidate) ** 2 >= (q.r + r + 1.5) ** 2);
        if (free) {
          y = candidate;
          break;
        }
        if (Math.abs(candidate) + r > SWARM_LIMIT) {
          y = null;
          break;
        }
      }
      if (y === null) overflow.push({ dot, x });
      else placed.push({ dot, x, y, r });
    }
    if (overflow.length === 0 || attempt === MAX_ATTEMPTS - 1) break;
    scale *= 0.8;
  }
  return { placed, overflow };
}

