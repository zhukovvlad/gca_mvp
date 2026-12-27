import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";

import { INDENT_REM, OfferLinesTable } from "./OfferLinesTable";
import { WideRow } from "./offerTableUi";
import type { SortState } from "./sorting";
import { matchesFilter, matchesNoPriceMode, type NoPriceMode, type OfferFilter } from "./offerFilter";
import { collectLines, pruneOfferTree, type OfferTreeNode } from "./offerTreeModel";
import { formatMoney, formatShort, pick, type VatView } from "./money";
import {
  CHAPTER_MARK,
  nodeKpLabel,
  noPriceCountLabel,
  rowsLabel,
  showNoPriceLabel,
} from "./ourPriceCopy";
import { isEntryHidden, nodeLabel } from "./treeOrder";
import type { Group } from "./treeOrder";
import { pathsOf, type LayoutEntry, type SortKey } from "./offerTableModel";

export interface OfferTreeProps {
  /** Дети корневой статьи: промежуточные статьи, разделы сметы и строки. */
  nodes: OfferTreeNode[];
  /** Названия предков `nodes` (корневая статья): начало пути в плоском списке. */
  trail: string[];
  vat: VatView;
  rateClass: string;
  canResolve?: boolean;
  mode: NoPriceMode;
  filter: OfferFilter;
  /** Строка, с которой открыли экран: спрятанная режимом «скрыть», она показана сразу. */
  entryLine?: number | null;
  onOpenLine: (positionItemId: number) => void;
  /**
   * Только эти строки (раздел или остаток статьи). У уровня, где часть строк сюда не входит, число и сумма
   * из ответа не пишутся: они про весь уровень.
   */
  lineIds?: ReadonlySet<number>;
  /** Строки сравнённого раздела: отклонения только для справки. */
  reference?: boolean;
  /** Строки общей таблицы статей: без своей шапки. */
  embedded?: boolean;
  sort?: SortState<SortKey> | null;
  /** Раскрытия, которые держит общая таблица статей (по ним она знает порядок строк); без них — свои. */
  state?: TreeState;
}

export interface TreeState {
  /** Спрятанные строки без цены показаны кнопкой. */
  revealed: boolean;
  onReveal: () => void;
  /** Ключи свёрнутых уровней. */
  closed: ReadonlySet<string>;
  onToggle: (key: string) => void;
}

/** Уровни, у которых после отбора строк раздела осталось меньше строк, чем в их итоге. */
function partialGroups(nodes: OfferTreeNode[], found: Set<string> = new Set()): Set<string> {
  for (const node of nodes) {
    if (node.kind === "line") continue;
    if (collectLines(node.children).length !== node.totals.lines) found.add(nodeLabel(node));
    partialGroups(node.children, found);
  }
  return found;
}

interface GroupRowProps {
  node: Group;
  testKey: string;
  open: boolean;
  vat: VatView;
  colSpan: number;
  onToggle: () => void;
  /** На экране не все строки уровня: его числа не пишутся. */
  partial: boolean;
}

/** Уровень дерева: название, число строк, сумма КП и «N без цены» — всё из ответа, ничего не считается. */
function GroupRow({ node, testKey, open, vat, colSpan, onToggle, partial }: GroupRowProps) {
  const { totals } = node;
  const kp = pick(totals.kp_total, vat);
  return (
    <TableRow data-testid={`node-${testKey}`} className="bg-surface-sunken hover:bg-surface-sunken">
      <TableCell
        colSpan={colSpan}
        className="px-[9px] py-[5px] whitespace-normal"
        style={{ paddingLeft: `${node.depth * INDENT_REM + 0.5}rem` }}
      >
        <div>
          <button
            type="button"
            data-testid={`node-toggle-${testKey}`}
            aria-expanded={open}
            className="cursor-pointer text-left font-medium whitespace-normal"
            onClick={onToggle}
          >
            {open ? (
              <ChevronDown className="mr-1 inline-block size-4 align-[-3px]" aria-hidden />
            ) : (
              <ChevronRight className="mr-1 inline-block size-4 align-[-3px]" aria-hidden />
            )}
            {node.kind === "chapter" && (
              <span className="mr-1 rounded border px-1 text-[0.6875rem] font-normal text-fg-secondary">{CHAPTER_MARK}</span>
            )}
            {node.kind === "category" && node.code !== null && (
              <span className="mr-1 font-normal text-fg-tertiary">{node.code}</span>
            )}
            {node.title}
          </button>
          {!partial && (
            <span className="ml-2.5 inline-flex flex-wrap items-baseline gap-x-2 text-sm text-fg-secondary">
              {totals.no_price > 0 && (
                <span data-testid={`node-no-price-${testKey}`} className="font-medium text-danger-text">
                  {noPriceCountLabel(totals.no_price)}
                </span>
              )}
              <span data-testid={`node-lines-${testKey}`}>{rowsLabel(totals.lines)}</span>
              <span data-testid={`node-kp-${testKey}`} title={kp === null ? undefined : formatMoney(kp)}>
                {nodeKpLabel(kp === null ? "—" : `${formatShort(kp)} ₽`)}
              </span>
            </span>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/**
 * Содержимое раскрытой корневой статьи: промежуточные и конечные статьи, разделы сметы и строки КП в одной
 * таблице (спека упрощения каталога §2.10). Фильтры (плитка, «без цены») меняют только видимость строк и
 * уровней; итоги уровней — те же по всем строкам узла.
 */
export function OfferTree({
  nodes,
  trail,
  vat,
  rateClass,
  canResolve,
  mode,
  filter,
  entryLine = null,
  onOpenLine,
  lineIds,
  reference,
  embedded,
  sort,
  state,
}: OfferTreeProps) {
  const scoped = useMemo(
    () => (lineIds === undefined ? nodes : pruneOfferTree(nodes, (line) => lineIds.has(line.position_item_id))),
    [nodes, lineIds]
  );
  const partial = useMemo(() => (lineIds === undefined ? new Set<string>() : partialGroups(scoped)), [scoped, lineIds]);
  // Спрятанные строки без цены раскрываются только здесь, где нажали.
  const [ownRevealed, setRevealed] = useState(() => isEntryHidden(scoped, entryLine));
  const revealed = state?.revealed ?? ownRevealed;
  const shownMode = mode === "hide" && revealed ? "show" : mode;
  const hidden = useMemo(
    () =>
      shownMode === "hide"
        ? collectLines(scoped).filter((line) => matchesFilter(line, filter) && line.state === "no_price").length
        : 0,
    [scoped, filter, shownMode]
  );
  const visible = useMemo(
    () =>
      pruneOfferTree(
        scoped,
        (line) => matchesFilter(line, filter) && matchesNoPriceMode(line, shownMode),
        lineIds === undefined && filter === "all" && shownMode !== "only"
      ),
    [scoped, lineIds, filter, shownMode]
  );
  const lines = useMemo(() => collectLines(visible), [visible]);
  const paths = useMemo(() => pathsOf(visible, trail), [visible, trail]);
  const [ownClosed, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const flipped = state?.closed ?? ownClosed;

  function toggle(key: string) {
    if (state !== undefined) {
      state.onToggle(key);
      return;
    }
    setFlipped((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  const entries: LayoutEntry[] = [];
  const walk = (level: OfferTreeNode[], parentKey: string) => {
    for (const node of level) {
      if (node.kind === "line") {
        entries.push({ kind: "line", line: node.line, depth: node.depth });
        continue;
      }
      const testKey = nodeLabel(node);
      const key = `${parentKey}/${testKey}`;
      const open = !flipped.has(key);
      entries.push({
        kind: "group",
        key,
        render: (colSpan) => (
          <GroupRow
            node={node}
            testKey={testKey}
            open={open}
            vat={vat}
            colSpan={colSpan}
            onToggle={() => toggle(key)}
            partial={partial.has(testKey)}
          />
        ),
      });
      if (open) walk(node.children, key);
    }
  };
  walk(visible, "");

  const table = (
    <OfferLinesTable
      lines={lines}
      layout={{ entries, paths }}
      vat={vat}
      rateClass={rateClass}
      canResolve={canResolve}
      onOpenLine={onOpenLine}
      reference={reference}
      embedded={embedded}
      sort={sort}
    />
  );
  if (hidden === 0) return table;
  return (
    <>
      {/* Всё спрятано — вместо «нет строк» одна кнопка. */}
      {entries.length > 0 && table}
      <WideRow className="bg-surface-sunken px-[9px] py-1 pl-[26px]">
        <Button
          type="button"
          variant="link"
          data-testid="show-no-price"
          onClick={() => (state === undefined ? setRevealed(true) : state.onReveal())}
          className="h-auto cursor-pointer p-0 text-sm font-medium text-fg underline underline-offset-2"
        >
          {showNoPriceLabel(hidden)}
        </Button>
      </WideRow>
    </>
  );
}
