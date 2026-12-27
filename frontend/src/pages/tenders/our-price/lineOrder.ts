/** Порядок строк таблицы статей: по нему ходят стрелки панели и возвращается фокус. */
export interface LineOrder {
  /** Все строки КП в порядке таблицы, включая свёрнутые статьи и спрятанные отбором. */
  all: number[];
  /** Прошедшие отбор и режим «без цены»: по ним ходят стрелки. */
  matching: ReadonlySet<number>;
  /** Смонтированные сейчас: на них можно поставить фокус. */
  rendered: ReadonlySet<number>;
}

/** Первый номер из `ids` по направлению `step` от места `from` (само место не берётся), прошедший проверку. */
function nearest(ids: number[], from: number, step: 1 | -1, take: ReadonlySet<number>): number | null {
  for (let i = from + step; i >= 0 && i < ids.length; i += step) {
    if (take.has(ids[i])) return ids[i];
  }
  return null;
}

/** Соседи строки по прошедшим отбор; строка вне отбора — ближайшие прошедшие выше и ниже. */
export function neighbours(order: LineOrder, id: number): { prev: number | null; next: number | null } {
  const at = order.all.indexOf(id);
  if (at < 0) return { prev: null, next: null };
  return { prev: nearest(order.all, at, -1, order.matching), next: nearest(order.all, at, 1, order.matching) };
}

/** Куда вернуть фокус после закрытия: сама строка, ближайшая показанная ниже, затем выше; `null` — некуда. */
export function focusLineAfterClose(order: LineOrder, id: number): number | null {
  if (order.rendered.has(id)) return id;
  const at = order.all.indexOf(id);
  if (at < 0) return null;
  return nearest(order.all, at, 1, order.rendered) ?? nearest(order.all, at, -1, order.rendered);
}

export function sameOrder(a: LineOrder, b: LineOrder): boolean {
  const sameSet = (x: ReadonlySet<number>, y: ReadonlySet<number>) =>
    x.size === y.size && [...x].every((id) => y.has(id));
  return (
    a.all.length === b.all.length &&
    a.all.every((id, i) => b.all[i] === id) &&
    sameSet(a.matching, b.matching) &&
    sameSet(a.rendered, b.rendered)
  );
}
