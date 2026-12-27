import type { VatView } from "./money";
import { matchesFilter, matchesNoPriceMode, type NoPriceMode, type OfferFilter } from "./offerFilter";
import { arrangeRows, DEFAULT_SORT, type LayoutEntry, type SortKey } from "./offerTableModel";
import { collectLines, pruneOfferTree, type OfferTreeNode } from "./offerTreeModel";
import { UNALLOCATED_ARTICLE } from "./ourPriceCopy";
import type { SortState } from "./sorting";

export type Group = Exclude<OfferTreeNode, { kind: "line" }>;

/** Метка узла в идентификаторах теста и ключах: у «Нераспределённого» нет id. */
export function nodeLabel(node: Group): string {
  return node.kind === "category" ? `cat-${node.id ?? UNALLOCATED_ARTICLE}` : `chap-${node.id}`;
}

/** Строка входа на экран спрятана режимом «скрыть»: она без цены. */
export function isEntryHidden(nodes: OfferTreeNode[], entryLine: number | null): boolean {
  return entryLine !== null && collectLines(nodes).some((l) => l.position_item_id === entryLine && l.state === "no_price");
}

export interface TreeOrder {
  /** Все строки уровней в порядке таблицы. */
  all: number[];
  matching: number[];
  /** Прошедшие отбор и не под свёрнутым уровнем. */
  rendered: number[];
  /** Ключи уровней над строкой: по ним они раскрываются при переходе на неё. */
  groups: Map<number, string[]>;
}

/** Порядок строк дерева, каким его рисует таблица, без монтирования самих строк. */
export function treeOrder(
  nodes: OfferTreeNode[],
  opts: {
    lineIds?: ReadonlySet<number>;
    filter: OfferFilter;
    mode: NoPriceMode;
    closed: ReadonlySet<string>;
    sort: SortState<SortKey> | null;
    vat: VatView;
  }
): TreeOrder {
  const { lineIds, filter, mode, closed, sort, vat } = opts;
  const scoped = lineIds === undefined ? nodes : pruneOfferTree(nodes, (line) => lineIds.has(line.position_item_id));
  // Уровень без строк, но с деньгами, таблица рисует и он разделяет строки: порядок стрелок считается по тем же правилам.
  const keepMoneyOnly = lineIds === undefined && filter === "all" && mode !== "only";
  const visible = pruneOfferTree(
    scoped,
    (line) => matchesFilter(line, filter) && matchesNoPriceMode(line, mode),
    keepMoneyOnly
  );
  const groups = new Map<number, string[]>();
  const ordered = (level: OfferTreeNode[], shut: ReadonlySet<string>): number[] => {
    const entries: LayoutEntry[] = [];
    const walk = (list: OfferTreeNode[], parentKey: string, above: string[]) => {
      for (const node of list) {
        if (node.kind === "line") {
          groups.set(node.line.position_item_id, above);
          entries.push({ kind: "line", line: node.line, depth: node.depth });
          continue;
        }
        const key = `${parentKey}/${nodeLabel(node)}`;
        entries.push({ kind: "group", key, render: () => null });
        if (!shut.has(key)) walk(node.children, key, [...above, key]);
      }
    };
    walk(level, "", []);
    return arrangeRows(entries, sort ?? DEFAULT_SORT, vat).flatMap((entry) =>
      entry.kind === "line" ? [entry.line.position_item_id] : []
    );
  };
  const none: ReadonlySet<string> = new Set();
  const everything = ordered(scoped, none);
  const matching = ordered(visible, none);
  const rendered = closed.size === 0 ? matching : ordered(visible, closed);
  // Не прошедшие отбор встают за своим предшественником: стрелки и фокус считают от их места.
  const all = [...matching];
  const passed = new Set(matching);
  let after: number | null = null;
  for (const id of everything) {
    if (!passed.has(id)) all.splice(after === null ? 0 : all.indexOf(after) + 1, 0, id);
    after = id;
  }
  return { all, matching, rendered, groups };
}

