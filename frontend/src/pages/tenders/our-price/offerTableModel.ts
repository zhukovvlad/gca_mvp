import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, OurPriceLine } from "@/types/domain";
import { type VatView, absDecimal, comparedKpPrice, pick } from "./money";
import type { OfferTreeNode } from "./offerTreeModel";
import { PATH_SEPARATOR } from "./ourPriceCopy";
import { type SortDir, type SortState, compareNullable } from "./sorting";

/** Колонок в таблице «Где дороже и где ниже»: по ним растягиваются строки-разделители. */
export const COLUMNS = 9;

/** Сортировки из меню у заголовка «Работа»: своих столбцов у них нет. */
export const MENU_SORT_KEYS = ["unit", "quantity", "fork"] as const;
export type MenuSortKey = (typeof MENU_SORT_KEYS)[number];
export type SortKey = "work" | "sum" | "kp" | "ours" | "to_ours" | "above" | "below" | "none" | MenuSortKey;

const PAD = "px-[9px] py-[7px] max-[1340px]:px-1.5";
/** Числовая ячейка; у «Ниже» и «Не сравнено» ещё `.opt`: их можно спрятать, когда рядом встанет панель. */
export const NUM_CELL = cn(PAD, "text-right align-top whitespace-nowrap");
export const OPT_CELL = cn(NUM_CELL, "opt");
/** Первая колонка разницы по строкам отделена линией. */
export const GROUP_EDGE = "border-l border-border-default";
export const TITLE_CELL = cn(PAD, "min-w-[230px] text-left align-top whitespace-normal max-[1340px]:min-w-[190px]");
export const TRACK_CELL = cn(PAD, "min-w-[150px] text-left align-top whitespace-normal max-[1340px]:min-w-[112px]");
export const SUB = "block text-sm font-normal text-fg-secondary";

/** Крупное число вывода: кегли крупнее шкалы, по макету. */
export const BIG_NUMBER =
  "text-[46px] leading-[1.05] font-medium tracking-[-0.025em] whitespace-nowrap max-[1340px]:text-[38px] min-[1700px]:text-[54px]";

export const TONE_CLASS = { up: "text-delta-up", down: "text-delta-down" } as const;

export function toneClass(tone: "up" | "down" | null): string | undefined {
  return tone === null ? undefined : TONE_CLASS[tone];
}

export const DEFAULT_SORT: SortState<SortKey> = { key: "to_ours", dir: "desc" };

function compareText(a: string | null, b: string | null, dir: SortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const result = a.localeCompare(b, "ru");
  return dir === "asc" ? result : -result;
}

/** «Дороже»: положительная сумма сверх самой низкой у сопоставимой строки. */
export function aboveValue(line: OurPriceLine, vat: VatView): Decimal | null {
  if (line.state !== "comparable" || line.over_lowest === null) return null;
  return compareDecimalStrings(line.over_lowest.net, "0") === 1 ? pick(line.over_lowest, vat) : null;
}

/** «Ниже»: сумма ниже самой низкой расценки у сопоставимой строки; знак ставится модулем. */
export function belowValue(line: OurPriceLine, vat: VatView): Decimal | null {
  if (line.state !== "comparable" || line.below === null) return null;
  const value = pick(line.below, vat);
  return value === null || compareDecimalStrings(value, "0") === 0 ? null : value;
}

/** «Не сравнено»: сумма строки, которую не с чем сравнить или чья единица другая. */
export function noneValue(line: OurPriceLine, vat: VatView): Decimal | null {
  return line.state === "comparable" ? null : pick(line.kp.total, vat);
}

/** Значение сортировки по колонке; для денег — тот вид, что на экране. */
function decimalOf(line: OurPriceLine, key: SortKey, vat: VatView): Decimal | null {
  switch (key) {
    case "sum":
      return pick(line.kp.total, vat);
    case "kp":
      return comparedKpPrice(line, vat);
    case "ours":
      return pick(line.lowest?.value ?? null, vat);
    case "to_ours": {
      const value = pick(line.to_lowest, vat);
      return value === null ? null : absDecimal(value);
    }
    case "above":
      return aboveValue(line, vat);
    case "below": {
      const value = belowValue(line, vat);
      return value === null ? null : absDecimal(value);
    }
    case "none":
      return noneValue(line, vat);
    case "quantity":
      return line.quantity;
    case "fork":
      return pick(line.range?.min ?? null, vat);
    default:
      return null;
  }
}

export function compareLines(a: OurPriceLine, b: OurPriceLine, sort: SortState<SortKey>, vat: VatView): number {
  if (sort.key === "work") return compareText(a.title, b.title, sort.dir);
  if (sort.key === "unit") return compareText(a.unit, b.unit, sort.dir);
  return compareNullable(decimalOf(a, sort.key, vat), decimalOf(b, sort.key, vat), sort.dir);
}

/** Путь каждой строки: статьи и разделы от корня, номеров сметы нет. */
export function pathsOf(nodes: OfferTreeNode[], trail: string[]): Map<number, string> {
  const paths = new Map<number, string>();
  const walk = (level: OfferTreeNode[], titles: string[]) => {
    for (const node of level) {
      if (node.kind === "line") paths.set(node.line.position_item_id, titles.join(PATH_SEPARATOR));
      else walk(node.children, [...titles, node.title]);
    }
  };
  walk(nodes, trail);
  return paths;
}

/** Открытая строка как подписка: при смене перерисовываются две строки, а не вся таблица. */
export interface OpenLineStore {
  get: () => number | null;
  set: (id: number | null) => void;
  subscribe: (listener: () => void) => () => void;
}

function createOpenLineStore(initial: number | null): OpenLineStore {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (id) => {
      if (id === current) return;
      current = id;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const OpenLineContext = createContext<OpenLineStore>(createOpenLineStore(null));

export function useOpenLineStore(openLine: number | null): OpenLineStore {
  const [store] = useState(() => createOpenLineStore(openLine));
  useLayoutEffect(() => store.set(openLine), [store, openLine]);
  return store;
}

/** Строка, чья панель открыта: таблица её подсвечивает. */
export function useIsOpenLine(id: number): boolean {
  const store = useContext(OpenLineContext);
  return useSyncExternalStore(store.subscribe, () => store.get() === id);
}

/** Строка дерева: уровень (рисует вызывающий на всю ширину таблицы) или строка КП на глубине `depth`. */
export type LayoutEntry =
  | { kind: "group"; key: string; render: (colSpan: number) => ReactNode }
  | { kind: "line"; line: OurPriceLine; depth: number };

/** Порядок строк дерева: внутри уровня — по сортировке, порядок самих уровней задаёт раскладка. */
export function arrangeRows(entries: LayoutEntry[], sort: SortState<SortKey>, vat: VatView): LayoutEntry[] {
  const out: LayoutEntry[] = [];
  let run: Array<Extract<LayoutEntry, { kind: "line" }>> = [];
  const flush = () => {
    run.sort((a, b) => compareLines(a.line, b.line, sort, vat));
    out.push(...run);
    run = [];
  };
  for (const entry of entries) {
    if (entry.kind === "line") run.push(entry);
    else {
      flush();
      out.push(entry);
    }
  }
  flush();
  return out;
}
