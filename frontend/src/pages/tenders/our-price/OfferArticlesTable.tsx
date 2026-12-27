import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type {
  Decimal,
  OurPriceLine,
  OurPriceOffer,
  OurPriceOfferArticle,
  SectionConfirmSubject,
  SectionRowView,
} from "@/types/domain";

import { KeepRowInPlace } from "./KeepRowInPlace";
import { LongLinesTable } from "./LongLinesTable";
import { FlatListBar, OfferLinesTable } from "./OfferLinesTable";
import { OfferTree, type TreeState } from "./OfferTree";
import { isEntryHidden, treeOrder, type TreeOrder } from "./treeOrder";
import { matchesFilter, matchesNoPriceMode, type NoPriceMode, type OfferFilter } from "./offerFilter";
import { buildOfferTree, type OfferTreeNode } from "./offerTreeModel";
import { formatCellPrice, formatMoney, formatSigned, pick, type VatView } from "./money";
import {
  contractsRange,
  forkRange,
  NO_PRICE_FILTER_HINT,
  NO_PRICE_FILTER_LABEL,
  NO_PRICE_MODE_LABEL,
  NO_PRICE_MODES,
  OFFER_ARTICLES_TITLE,
  ROWS_HEAD_NOTE,
  SECTION_HEAD_NOTE,
  SECTION_KIND_COPY,
  SECTION_ONE_CONTRACT_CAPTION,
  sectionPct,
  TABLE_HEADING,
  TABLE_PRICE_MEDIAN,
  TABLE_WHOLE_KP,
  VOLUME_OURS_COLUMN,
  VOLUME_TOTAL_LABEL,
  WHY_BACK_BUTTON,
  WHY_BACK_TEXT,
  rowsLabel,
} from "./ourPriceCopy";
import { Missing, OfferTableHead, Pct, Track } from "./offerTableUi";
import { articleKey } from "./ourPriceScreen";
import type { LineOrder } from "./lineOrder";
import { compareLines, OpenLineContext, useOpenLineStore } from "./offerTableModel";
import { SectionConfirmDialog } from "./SectionConfirmDialog";
import { SectionDetails } from "./SectionDetails";
import {
  DiffCell,
  SECTION_UNIT,
  SectionKindRow,
  SumCell,
  VolumeCells,
  VolumePerSqmCell,
} from "./SectionKindRow";
import { articleSectionRows, isRowsSection, sectionMatchesFilter } from "./sectionModel";
import { nextSort, type SortState } from "./sorting";
import { pctSign, SIGN_TEXT_CLASS } from "./verdictModel";
import { DEFAULT_SORT, NUM_CELL, TITLE_CELL, TRACK_CELL, pathsOf, type SortKey } from "./offerTableModel";

export interface OfferArticlesTableProps {
  offer: OurPriceOffer;
  vat: VatView;
  filter: OfferFilter;
  /** Ключ статьи, раскрытой при входе (`?article=`): `work_category_id` либо `unallocated`. */
  initialOpen: string | null;
  rateClass: string;
  /** Единая ставка показанного ответа: окно проверки запрашивает деньги в ней же. */
  singleRate?: Decimal | null;
  /** Подпись «ждёт решения администратора» — ссылка на карточку контекста (только `admin`). */
  canResolve?: boolean;
  onOpenLine: (positionItemId: number) => void;
  /** «Показать разбор ↑»: при фильтре «Не с чем сравнить» (только когда у участника есть итоги и разбор). */
  onShowWhy?: () => void;
  /** Строка, с которой открыли экран (`?line=`): её раздел и строки раскрыты сразу. */
  entryLine?: number | null;
  /** Описания видов разделов по id вида; пока не загружены — пусто. */
  kindDescriptions?: ReadonlyMap<number, string>;
  /** Окно вида раздела. */
  onOpenKind?: (kindId: number) => void;
  /** Окно запроса главного объёма; только администратору. */
  onOpenRequest?: (requestId: number) => void;
  /** Порядок строк для стрелок панели и возврата фокуса: меняется с отбором, сортировкой и раскрытиями. */
  onOrder?: (order: LineOrder) => void;
  /** Строка, на которую перешли стрелкой: её статья, раздел и уровни раскрываются. */
  revealLine?: number | null;
  /** Строка открытой панели. */
  openLine?: number | null;
  /** Место колонки панели рядом с таблицей; с ним прячутся «Ниже» и «Не сравнено». */
  side?: ReactNode;
}

/** С какого числа строк плоский список раскладывается пачками, а отбор не раскрывает статьи сам. */
const LONG_LIST = 200;

/** Что в дереве раскрыто и свёрнуто. */
interface Disclosure {
  /** Раскрытые статьи и разделы. */
  open: ReadonlySet<string>;
  /** Статьи и разделы, которые раскрыл отбор, а человек свернул. */
  shut: ReadonlySet<string>;
  /** Раскрытые кнопкой строки без цены — по дереву статьи или раздела. */
  revealed: ReadonlySet<string>;
  /** Свёрнутые уровни дерева: ключ дерева → ключи уровней. */
  closed: ReadonlyMap<string, ReadonlySet<string>>;
  /** Разделы, где свёрнут список строк. */
  closedLines: ReadonlySet<string>;
}

const NOTHING: Disclosure = {
  open: new Set(),
  shut: new Set(),
  revealed: new Set(),
  closed: new Map(),
  closedLines: new Set(),
};

type CategoryNode = Extract<OfferTreeNode, { kind: "category" }>;

/** Статья дерева по id среди `nodes` и их подстатей. */
function findCategory(nodes: OfferTreeNode[], id: number): CategoryNode | null {
  for (const node of nodes) {
    if (node.kind !== "category") continue;
    if (node.id === id) return node;
    const found = findCategory(node.children, id);
    if (found !== null) return found;
  }
  return null;
}

/**
 * Таблица статей разбора (спека 4а §2.14, дизайн 3.3): первая строка — «Итого на м²
 * объекта», дальше статьи; статья раскрывается своими строками. Свёрнутые статьи строк
 * не монтируют: 1 831 строка рисуется только по раскрытым статьям.
 */
export function OfferArticlesTable({
  offer,
  vat,
  filter,
  initialOpen,
  rateClass,
  singleRate = null,
  canResolve,
  onOpenLine,
  onShowWhy,
  entryLine = null,
  kindDescriptions,
  onOpenKind,
  onOpenRequest,
  onOrder,
  revealLine = null,
  openLine = null,
  side = null,
}: OfferArticlesTableProps) {
  /** Раскрытия без отбора: отбор их не трогает, и «Все строки» показывает дерево таким, каким его оставили. */
  const [plain, setPlain] = useState<Disclosure>(() => {
    const keys = new Set(initialOpen === null ? [] : [initialOpen]);
    for (const row of offer.section_rows ?? []) {
      if (entryLine === null || !row.line_ids.includes(entryLine)) continue;
      keys.add(articleKey(row.root_id)).add(row.key);
    }
    return { ...NOTHING, open: keys };
  });
  /** Раскрытия текущего отбора: с новым отбором начинаются заново. */
  const [filtered, setFiltered] = useState<Disclosure>(NOTHING);
  const { open, shut, revealed, closed, closedLines } = filter === "all" ? plain : filtered;
  const setDisclosure = filter === "all" ? setPlain : setFiltered;
  const [mode, setMode] = useState<NoPriceMode>("hide");
  /** Выбранный столбец: дерево выпрямляется в один список; `null` — дерево. */
  const [sort, setSort] = useState<SortState<SortKey> | null>(null);
  /**
   * Отбор раскрывает статьи со своими строками; длинный — нет: сотни строк дерева рисуются секундами, и
   * вместо строк у статьи стоит их число.
   */
  const autoOpen = useMemo(
    () =>
      filter !== "all" &&
      offer.lines.filter((line) => matchesFilter(line, filter) && matchesNoPriceMode(line, mode)).length <= LONG_LIST,
    [offer.lines, filter, mode]
  );
  const [seenFilter, setSeenFilter] = useState({ filter, autoOpen });
  if (seenFilter.filter !== filter || seenFilter.autoOpen !== autoOpen) {
    setSeenFilter({ filter, autoOpen });
    setFiltered(NOTHING);
  }
  const [seenReveal, setSeenReveal] = useState<number | null>(null);
  /** Открытое окно проверки: раздел и предмет. */
  const [confirming, setConfirming] = useState<{ key: string; subject: SectionConfirmSubject } | null>(null);

  const openStore = useOpenLineStore(openLine);
  // Обработчик страницы новый на каждый её рендер; строкам нужен постоянный, иначе перерисовываются все.
  const openRef = useRef(onOpenLine);
  useLayoutEffect(() => {
    openRef.current = onOpenLine;
  });
  const openRow = useCallback((id: number) => openRef.current(id), []);
  const sortBy = useCallback((key: SortKey) => setSort((prev) => nextSort(prev ?? DEFAULT_SORT, key)), []);

  const tree = useMemo(() => buildOfferTree(offer), [offer]);
  const rootNodes = useMemo(() => new Map(tree.map((node) => [articleKey(node.kind === "category" ? node.id : null), node])), [tree]);
  const noPriceLines = useMemo(() => offer.lines.filter((line) => line.state === "no_price").length, [offer.lines]);

  const linesByArticle = useMemo(() => {
    const groups = new Map<string, OurPriceLine[]>();
    for (const line of offer.lines) {
      const key = articleKey(line.article_id);
      const group = groups.get(key);
      if (group) group.push(line);
      else groups.set(key, [line]);
    }
    return groups;
  }, [offer.lines]);

  // Виды разделов действуют: колонки «за единицу», а корень раскрывается в разделы и остаток.
  const withSections = offer.section_rows !== undefined;
  const byVolume = offer.tender.price_basis === "volume";
  const kinds = (offer.section_rows ?? []).filter((row) => row.type === "kind");
  const rowsOnly = kinds.length > 0 && kinds.every(isRowsSection);
  /** Разделы и остатки, где есть строки без цены: их раскрывает режим «только они». */
  const noPriceRows = useMemo(() => {
    const noPrice = new Set(
      offer.lines.filter((line) => line.state === "no_price").map((line) => line.position_item_id)
    );
    return new Set(
      (offer.section_rows ?? []).filter((row) => row.line_ids.some((id) => noPrice.has(id))).map((row) => row.key)
    );
  }, [offer.lines, offer.section_rows]);

  function flip(prev: ReadonlySet<string>, key: string): ReadonlySet<string> {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  }

  /** Свёрнутое забывает свои раскрытия: при новом открытии всё как в первый раз. */
  const without = (prev: Disclosure, keys: string[]): Disclosure => ({
    ...prev,
    revealed: new Set([...prev.revealed].filter((key) => !keys.includes(key))),
    closed: new Map([...prev.closed].filter(([key]) => !keys.includes(key))),
    closedLines: new Set([...prev.closedLines].filter((key) => !keys.includes(key))),
  });

  const isOpen = (key: string) => (autoOpen ? !shut.has(key) : open.has(key));

  /** Раскрывает или сворачивает статью либо раздел; `inner` — деревья внутри, `auto` — раскрыл ли его отбор. */
  function toggle(key: string, wasOpen: boolean, inner: string[], auto: boolean) {
    setDisclosure((prev) => {
      const next = wasOpen ? without(prev, inner) : prev;
      return auto ? { ...next, shut: flip(next.shut, key) } : { ...next, open: flip(next.open, key) };
    });
  }

  function toggleArticle(key: string) {
    const sections = (offer.section_rows ?? []).filter((row) => articleKey(row.root_id) === key);
    toggle(key, isOpen(key), [key, ...sections.map((row) => row.key)], autoOpen);
  }

  const nodesOf = (rootNode: OfferTreeNode | undefined, row?: SectionRowView): OfferTreeNode[] => {
    const root = rootNode !== undefined && rootNode.kind === "category" ? rootNode.children : [];
    if (row === undefined) return root;
    return findCategory(root, row.work_category_id)?.children ?? root;
  };

  /** Сравнённый раздел заменяет строки в итогах: его строки — справка и отбором не сужаются. */
  const isCompared = (row: SectionRowView) => row.type === "kind" && row.compared && !isRowsSection(row);

  /** Строки сравнённого раздела отбору не отвечают, поэтому сам он при отборе не раскрывается. */
  const isRowOpen = (row: SectionRowView) => (isCompared(row) ? open.has(row.key) : isOpen(row.key));

  /** При отборе статья без его строк и разделов не показывается. */
  function hasMatches(key: string, rows: SectionRowView[]): boolean {
    if (filter === "all") return true;
    if (rows.length > 0 && mode !== "only") return rows.some((row) => sectionMatchesFilter(row, filter));
    return (linesByArticle.get(key) ?? []).some(
      (line) => matchesFilter(line, filter) && (mode !== "only" || line.state === "no_price")
    );
  }

  const revealedIn = (treeKey: string, nodes: OfferTreeNode[], lineIds?: ReadonlySet<number>) =>
    revealed.has(treeKey) ||
    (entryLine !== null && (lineIds === undefined || lineIds.has(entryLine)) && isEntryHidden(nodes, entryLine));

  const treeState = (treeKey: string, nodes: OfferTreeNode[], lineIds?: ReadonlySet<number>): TreeState => ({
    revealed: revealedIn(treeKey, nodes, lineIds),
    onReveal: () => setDisclosure((prev) => ({ ...prev, revealed: new Set(prev.revealed).add(treeKey) })),
    closed: closed.get(treeKey) ?? new Set(),
    onToggle: (key) =>
      setDisclosure((prev) => ({
        ...prev,
        closed: new Map(prev.closed).set(treeKey, flip(prev.closed.get(treeKey) ?? new Set(), key)),
      })),
  });

  // Порядок и раскрытия считаются по тем же правилам, по которым таблица рисует: строки свёрнутого не монтируются.
  const { order, trees } = useMemo(() => {
    const all: number[] = [];
    const matching = new Set<number>();
    const rendered = new Set<number>();
    const trees: Array<{ key: string; order: TreeOrder }> = [];
    if (sort !== null) {
      for (const line of [...offer.lines].sort((a, b) => compareLines(a, b, sort, vat))) {
        all.push(line.position_item_id);
        if (matchesFilter(line, filter) && matchesNoPriceMode(line, mode)) {
          matching.add(line.position_item_id);
          rendered.add(line.position_item_id);
        }
      }
      return { order: { all, matching, rendered }, trees };
    }
    const add = (
      treeKey: string,
      nodes: OfferTreeNode[],
      options: { lineIds?: ReadonlySet<number>; filter: OfferFilter; passes: boolean; shown: boolean }
    ) => {
      const shownMode = mode === "hide" && revealedIn(treeKey, nodes, options.lineIds) ? "show" : mode;
      const part = treeOrder(nodes, {
        lineIds: options.lineIds,
        filter: options.filter,
        mode: shownMode,
        closed: closed.get(treeKey) ?? new Set(),
        sort,
        vat,
      });
      trees.push({ key: treeKey, order: part });
      all.push(...part.all);
      if (options.passes) part.matching.forEach((id) => matching.add(id));
      if (options.passes && options.shown) part.rendered.forEach((id) => rendered.add(id));
    };
    for (const article of offer.articles) {
      const key = articleKey(article.work_category_id);
      const expanded = mode === "only" || isOpen(key);
      const rootNode = rootNodes.get(key);
      const rows = articleSectionRows(offer, article.work_category_id);
      if (rows.length === 0) {
        add(key, nodesOf(rootNode), { filter, passes: true, shown: expanded });
        continue;
      }
      for (const row of rows) {
        const rowOpen = (mode === "only" && noPriceRows.has(row.key)) || isRowOpen(row);
        add(row.key, nodesOf(rootNode, row), {
          lineIds: new Set(row.line_ids),
          filter: isCompared(row) ? "all" : filter,
          passes: sectionMatchesFilter(row, filter),
          shown: expanded && rowOpen && !(row.type === "kind" && closedLines.has(row.key)),
        });
      }
    }
    return { order: { all, matching, rendered }, trees };
    // `nodesOf`, `revealedIn`, `isRowOpen` и `isCompared` читают только перечисленное.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer, vat, filter, mode, sort, open, autoOpen, shut, revealed, closed, closedLines, entryLine, rootNodes, noPriceRows]);

  useEffect(() => {
    onOrder?.(order);
  }, [order, onOrder]);

  if (revealLine !== seenReveal) {
    setSeenReveal(revealLine);
    const line = offer.lines.find((item) => item.position_item_id === revealLine);
    if (line !== undefined) {
      const sections = (offer.section_rows ?? []).filter((row) => row.line_ids.includes(line.position_item_id));
      const keys = [articleKey(line.article_id), ...sections.map((row) => row.key)];
      setDisclosure((prev) => {
        const next = new Map(prev.closed);
        for (const tree of trees) {
          const above = tree.order.groups.get(line.position_item_id);
          const levels = next.get(tree.key);
          if (above === undefined || levels === undefined) continue;
          next.set(tree.key, new Set([...levels].filter((key) => !above.includes(key))));
        }
        return {
          ...prev,
          open: new Set([...prev.open, ...keys]),
          shut: new Set([...prev.shut].filter((key) => !keys.includes(key))),
          closed: next,
          closedLines: new Set([...prev.closedLines].filter((key) => !keys.includes(key))),
        };
      });
    }
  }

  /** Ячейки «КП», «Наша цена», отрезок и «Разница» без разделов: вилка класса и статья целиком. */
  function headCells(row: OurPriceOfferArticle | OurPriceOffer["total"], key: string) {
    const perSqm = pick(row.per_sqm, vat);
    const min = pick(row.ours_class_per_sqm?.min ?? null, vat);
    const max = pick(row.ours_class_per_sqm?.max ?? null, vat);
    // Цвет суммы «на весь объект» — по знаку её самой, как у карточки вывода.
    const whole = pick(row.whole, vat);
    const wholeSign = whole === null ? 0 : pctSign(whole);
    return (
      <>
        <TableCell data-testid={`art-persqm-${key}`} className={NUM_CELL}>
          {perSqm === null ? <Missing /> : <span title={formatMoney(perSqm)}>{formatCellPrice(perSqm)}</span>}
        </TableCell>
        <TableCell data-testid={`art-fork-${key}`} className={cn(NUM_CELL, "text-fg-secondary")}>
          {min === null || max === null ? (
            <Missing />
          ) : compareDecimalStrings(min, max) === 0 ? (
            formatCellPrice(min)
          ) : (
            `${formatCellPrice(min)} – ${formatCellPrice(max)}`
          )}
        </TableCell>
        <TableCell className={TRACK_CELL}>
          <Track pct={row.whole_pct} />
        </TableCell>
        <TableCell data-testid={`art-pct-${key}`} className={NUM_CELL}>
          {row.whole_pct !== null && <Pct pct={row.whole_pct} />}
          <span
            data-testid={`art-whole-${key}`}
            data-sign={wholeSign}
            className={cn("block text-sm", SIGN_TEXT_CLASS[wholeSign])}
          >
            {whole === null ? null : formatSigned(whole)}
          </span>
        </TableCell>
      </>
    );
  }

  /** Те же ячейки при разделах: медиана договоров класса и процент к ней. */
  function sectionHeadCells(row: OurPriceOfferArticle | OurPriceOffer["total"], key: string) {
    const perSqm = pick(row.per_sqm, vat);
    const min = pick(row.ours_class_per_sqm?.min ?? null, vat);
    const max = pick(row.ours_class_per_sqm?.max ?? null, vat);
    const article = row as Partial<OurPriceOfferArticle>;
    const median = pick(article.ours_class_median ?? null, vat);
    const contracts = article.ours_class_contracts ?? 0;
    const pct = article.ours_class_median_pct ?? null;
    const sign = pct === null ? 0 : pctSign(pct);
    const fork =
      min === null || max === null || compareDecimalStrings(min, max) === 0
        ? null
        : forkRange(formatCellPrice(min), formatCellPrice(max));
    const ours = median ?? min;
    return (
      <>
        <TableCell data-testid={`art-persqm-${key}`} className={NUM_CELL}>
          {perSqm === null ? <Missing /> : <span title={formatMoney(perSqm)}>{formatCellPrice(perSqm)}</span>}
        </TableCell>
        <TableCell data-testid={`art-fork-${key}`} className={cn(NUM_CELL, "text-fg-secondary")}>
          {ours === null ? <Missing /> : formatCellPrice(ours)}
          {median !== null && contracts > 1 && <span className={SECTION_UNIT}>{TABLE_PRICE_MEDIAN}</span>}
        </TableCell>
        <TableCell className={TRACK_CELL}>
          <Track pct={pct}>
            {(contracts > 0 || fork !== null) && (
              <span data-testid={`art-contracts-${key}`} className={contracts === 1 ? "sr-only" : SECTION_UNIT}>
                {contractsRange(contracts, fork)}
              </span>
            )}
          </Track>
        </TableCell>
        <TableCell
          data-testid={`art-pct-${key}`}
          data-sign={sign}
          title={pct !== null && contracts === 1 ? SECTION_ONE_CONTRACT_CAPTION : undefined}
          className={cn(NUM_CELL, "font-medium", sign === 0 ? "text-fg-secondary" : SIGN_TEXT_CLASS[sign])}
        >
          {pct === null ? null : sectionPct(pct)}
          {/* Один договор назван в выводе вверху: под каждой статьёй подпись повторялась бы. */}
          {pct !== null && contracts === 1 && <span className="sr-only">{SECTION_ONE_CONTRACT_CAPTION}</span>}
        </TableCell>
      </>
    );
  }

  /** Те же ячейки при оценке по объёмам. */
  function volumeHeadCells(row: OurPriceOfferArticle | OurPriceOffer["total"], key: string) {
    return (
      <>
        <VolumePerSqmCell rowKey={key} perSqm={row.per_sqm} vat={vat} />
        <VolumeCells rowKey={key} verdict={row.volume_verdict ?? null} vat={vat} />
      </>
    );
  }

  const priceCells = (row: OurPriceOfferArticle | OurPriceOffer["total"], key: string) =>
    byVolume ? volumeHeadCells(row, key) : withSections ? sectionHeadCells(row, key) : headCells(row, key);

  /** Строки раздела или остатка: та же таблица строк, суженная до `line_ids`. */
  function sectionLines(row: SectionRowView, rootNode: OfferTreeNode | undefined, rootTitle: string) {
    const own = findCategory(nodesOf(rootNode), row.work_category_id);
    // У суммы строк торг идёт по ним и отбор действует.
    const compared = isCompared(row);
    const lineIds = new Set(row.line_ids);
    return (
      <OfferTree
        key={mode}
        nodes={nodesOf(rootNode, row)}
        trail={own === null ? [rootTitle] : [rootTitle, own.title]}
        lineIds={lineIds}
        state={treeState(row.key, nodesOf(rootNode, row), lineIds)}
        reference={compared}
        vat={vat}
        rateClass={rateClass}
        canResolve={canResolve}
        mode={mode}
        // Сравнённый раздел отобран целиком: его строки — справка и отбором не сужаются.
        filter={compared ? "all" : filter}
        entryLine={entryLine}
        onOpenLine={openRow}
        embedded
      />
    );
  }

  function renderSectionRows(article: OurPriceOfferArticle, rootNode: OfferTreeNode | undefined) {
    const rows = articleSectionRows(offer, article.work_category_id).filter((row) =>
      sectionMatchesFilter(row, filter)
    );
    if (rows.length === 0) {
      return <OfferLinesTable embedded lines={[]} vat={vat} rateClass={rateClass} onOpenLine={openRow} />;
    }
    return rows.map((row) => {
      const forced = mode === "only" && noPriceRows.has(row.key);
      const lines = sectionLines(row, rootNode, article.title);
      return (
        <SectionKindRow
          key={row.key}
          row={row}
          vat={vat}
          byVolume={byVolume}
          workerOn={offer.section_requests?.worker_on ?? false}
          open={forced || isRowOpen(row)}
          onToggle={() => toggle(row.key, isRowOpen(row), [row.key], autoOpen && !isCompared(row))}
          onOpenRequest={canResolve ? onOpenRequest : undefined}
          onConfirm={canResolve ? (subject) => setConfirming({ key: row.key, subject }) : undefined}
        >
          {row.type === "kind" ? (
            <SectionDetails
              embedded
              key={String(forced)}
              row={row}
              vat={vat}
              lines={lines}
              linesOpen={!closedLines.has(row.key)}
              onToggleLines={() =>
                setDisclosure((prev) => ({ ...prev, closedLines: flip(prev.closedLines, row.key) }))
              }
              description={kindDescriptions?.get(row.kind_id)}
              actions={
                onOpenKind !== undefined && (
                  <Button type="button" variant="outline" size="sm" onClick={() => onOpenKind(row.kind_id)}>
                    {canResolve ? SECTION_KIND_COPY.edit : SECTION_KIND_COPY.view}
                  </Button>
                )
              }
            />
          ) : (
            lines
          )}
        </SectionKindRow>
      );
    });
  }

  function renderConfirm() {
    const row = offer.section_rows?.find((item) => item.key === confirming?.key);
    const estimateId = offer.participants[0].estimate_id;
    if (confirming === null || row?.type !== "kind" || estimateId === null) return null;
    return (
      <SectionConfirmDialog
        key={`${confirming.key}:${confirming.subject}`}
        kindId={row.kind_id}
        estimateId={estimateId}
        subject={confirming.subject}
        tenderId={offer.tender.id}
        roundId={offer.round.id}
        stageNo={offer.round.stage_no}
        vat={vat}
        singleRate={singleRate}
        priceBasis={{ vatRate: offer.participants[0].vat_rate, targetMonth: offer.inflation?.target_month ?? null }}
        hints={{ peersMedianVolume: row.peers_median_volume, contractsMedian: row.history?.median ?? null }}
        shownRow={row}
        onClose={() => {
          const { key } = confirming;
          setConfirming(null);
          // Кнопка, открывшая окно, после записи пропадает: фокус — на название раздела.
          requestAnimationFrame(() => {
            if (document.activeElement === document.body) {
              document.querySelector<HTMLElement>(`[data-testid="section-toggle-${key}"]`)?.focus();
            }
          });
        }}
      />
    );
  }

  function renderTotal() {
    // Суммы «Дороже / Ниже / Не сравнено» — из итогов участника.
    const totals = offer.participants[0].totals;
    return (
      <TableRow data-testid="article-total" className="bg-surface-sunken font-semibold hover:bg-surface-sunken">
        <TableCell className={TITLE_CELL}>{byVolume ? VOLUME_TOTAL_LABEL : TABLE_WHOLE_KP}</TableCell>
        <SumCell testId="art-sum-total" pair={offer.total.amount} vat={vat} sum />
        {priceCells(offer.total, "total")}
        <DiffCell testId="art-above-total" side="above" value={pick(totals?.over_lowest ?? null, vat)} />
        <DiffCell testId="art-below-total" side="below" value={pick(totals?.below ?? null, vat)} />
        <DiffCell
          testId="art-none-total"
          side="none"
          value={pick(totals?.not_comparable.total ?? null, vat)}
          mismatch={offer.total.unit_mismatch_lines}
        />
      </TableRow>
    );
  }

  function renderArticle(article: OurPriceOfferArticle) {
    const key = articleKey(article.work_category_id);
    const totals = article.lines_totals;
    const above = totals?.over_lowest ?? null;
    const below = totals?.below ?? null;
    // Нет строк в категории — пустая ячейка: «0,00 ₽» читался бы как сумма, которой нет.
    const aboveLines = (linesByArticle.get(key) ?? []).filter((line) => matchesFilter(line, "above_lowest")).length;
    const filterLines =
      filter === "all" ? 0 : (linesByArticle.get(key) ?? []).filter((line) => matchesFilter(line, filter)).length;
    const belowLines = totals?.below_lines ?? 0;
    const sectioned = articleSectionRows(offer, article.work_category_id).length > 0;
    // Разницу может давать и сравнённый раздел, а число строк его не считает.
    const hasAbove = aboveLines > 0 || (sectioned && above !== null && compareDecimalStrings(above.net, "0") === 1);
    const hasBelow = belowLines > 0 || (sectioned && below !== null && compareDecimalStrings(below.net, "0") === -1);
    // «Только они» раскрывает все статьи, и корни без таких строк тоже: пустота подписана, а не спрятана.
    const expanded = mode === "only" || isOpen(key);
    const rootNode = rootNodes.get(key);
    const Chevron = expanded ? ChevronDown : ChevronRight;
    return (
      <Fragment key={key}>
        <TableRow data-testid={`article-${key}`} className={cn("hover:bg-surface-hover", expanded && "bg-surface-hover")}>
          <TableCell className={TITLE_CELL}>
            <button
              type="button"
              data-testid={`article-toggle-${key}`}
              aria-expanded={expanded}
              className="flex cursor-pointer items-start gap-1.5 text-left font-medium"
              onClick={() => toggleArticle(key)}
            >
              <Chevron className="mt-[3px] size-3.5 shrink-0 text-fg-tertiary" aria-hidden />
              {article.code !== null && <span className="min-w-[1.5em] font-normal text-fg-tertiary">{article.code}</span>}
              <span className="[overflow-wrap:anywhere]">
                {article.title}
                {filterLines > 0 && (
                  <span data-testid={`article-lines-${key}`} className="ml-2 inline-block text-sm font-normal whitespace-nowrap text-fg-secondary">
                    {rowsLabel(filterLines)}
                  </span>
                )}
              </span>
            </button>
          </TableCell>
          <SumCell testId={`art-sum-${key}`} pair={article.amount} vat={vat} />
          {priceCells(article, key)}
          <DiffCell testId={`art-above-${key}`} side="above" value={hasAbove ? pick(above, vat) : null} />
          <DiffCell testId={`art-below-${key}`} side="below" value={hasBelow ? pick(below, vat) : null} />
          <DiffCell
            testId={`art-none-${key}`}
            side="none"
            value={pick(totals?.not_comparable.total ?? null, vat)}
            mismatch={totals?.unit_mismatch_lines ?? 0}
          />
        </TableRow>
        {expanded && sectioned && renderSectionRows(article, rootNode)}
        {expanded && !sectioned && (
          <OfferTree
            // Смена режима строк без цены начинает раскрытия заново.
            key={mode}
            nodes={nodesOf(rootNode)}
            state={treeState(key, nodesOf(rootNode))}
            trail={[article.title]}
            vat={vat}
            rateClass={rateClass}
            canResolve={canResolve}
            mode={mode}
            filter={filter}
            entryLine={entryLine}
            onOpenLine={openRow}
            embedded
          />
        )}
      </Fragment>
    );
  }

  /** Все строки одним списком по выбранному столбцу: путь статей и разделов — под названием. */
  const flat = useMemo(() => {
    if (sort === null) return null;
    return {
      sort,
      lines: offer.lines
        .filter((line) => matchesFilter(line, filter) && matchesNoPriceMode(line, mode))
        .sort((a, b) => compareLines(a, b, sort, vat)),
      paths: pathsOf(tree, []),
      referenceIds: new Set(
        (offer.section_rows ?? []).flatMap((row) =>
          row.type === "kind" && row.compared && !isRowsSection(row) ? row.line_ids : []
        )
      ),
    };
  }, [offer, tree, sort, filter, mode, vat]);

  const shownArticles = offer.articles.filter((article) =>
    hasMatches(articleKey(article.work_category_id), articleSectionRows(offer, article.work_category_id))
  );

  return (
    <OpenLineContext.Provider value={openStore}>
    <section aria-label={OFFER_ARTICLES_TITLE} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2
          tabIndex={-1}
          data-table-heading
          className="text-lg font-semibold"
          title={withSections || byVolume ? (rowsOnly ? ROWS_HEAD_NOTE : SECTION_HEAD_NOTE) : undefined}
        >
          {TABLE_HEADING}
        </h2>
        <div className="flex flex-wrap items-center gap-2" title={NO_PRICE_FILTER_HINT}>
          <span className="text-sm text-fg-secondary">
            {NO_PRICE_FILTER_LABEL}, <b data-testid="no-price-count">{noPriceLines}</b>:
          </span>
          <ToggleGroup
            variant="outline"
            size="sm"
            spacing={0}
            aria-label={NO_PRICE_FILTER_LABEL}
            className="overflow-hidden rounded-sm border border-border-default bg-surface"
            value={[mode]}
            onValueChange={(value) => {
              // Нажатая кнопка не снимается: режим всегда один из трёх.
              if (value.length === 0) return;
              // Смена режима начинает раскрытия заново.
              const restart = (prev: Disclosure) => ({ ...NOTHING, open: prev.open, shut: prev.shut });
              setPlain(restart);
              setFiltered(restart);
              setMode(value[0] as NoPriceMode);
            }}
          >
            {NO_PRICE_MODES.map((item) => (
              <ToggleGroupItem
                key={item}
                value={item}
                className="rounded-none border-0 not-last:border-r not-last:border-border-default aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              >
                {NO_PRICE_MODE_LABEL[item]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
      {filter === "not_comparable" && onShowWhy !== undefined && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
          <span>{WHY_BACK_TEXT}</span>
          <button
            type="button"
            data-testid="why-back"
            onClick={onShowWhy}
            className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 font-medium text-accent-text hover:underline dark:text-accent"
          >
            {WHY_BACK_BUTTON}
          </button>
        </div>
      )}
      <KeepRowInPlace narrow={side !== null} openLine={openLine}>
      <div
        data-testid="offer-split"
        className={cn(
          side !== null &&
            "grid grid-cols-[minmax(0,1fr)_460px] gap-4 max-[1340px]:grid-cols-[minmax(0,1fr)_410px] min-[1700px]:grid-cols-[minmax(0,1fr)_540px]"
        )}
      >
      <div
        className={cn(
          "min-w-0 self-start overflow-hidden rounded-lg border border-border-subtle bg-surface",
          side !== null && "[&_.opt]:hidden"
        )}
      >
        {sort !== null && <FlatListBar onRestore={() => setSort(null)} />}
        {flat !== null && flat.lines.length > LONG_LIST ? (
          <LongLinesTable
            lines={flat.lines}
            paths={flat.paths}
            referenceIds={flat.referenceIds}
            sort={flat.sort}
            onSort={sortBy}
            oursLabel={byVolume ? VOLUME_OURS_COLUMN : undefined}
            narrow={side !== null}
            vat={vat}
            rateClass={rateClass}
            canResolve={canResolve === true}
            onOpenLine={openRow}
          />
        ) : (
          <Table>
            <OfferTableHead
              sort={sort}
              onSort={sortBy}
              oursLabel={byVolume ? VOLUME_OURS_COLUMN : undefined}
              narrow={side !== null}
            />
            <TableBody>
              {flat === null ? (
                <>
                  {renderTotal()}
                  {shownArticles.map((article) => renderArticle(article))}
                  {filter !== "all" && shownArticles.length === 0 && (
                    <OfferLinesTable embedded lines={[]} vat={vat} rateClass={rateClass} onOpenLine={openRow} />
                  )}
                </>
              ) : (
                <OfferLinesTable
                  embedded
                  sort={flat.sort}
                  paths={flat.paths}
                  referenceIds={flat.referenceIds}
                  lines={flat.lines}
                  vat={vat}
                  rateClass={rateClass}
                  canResolve={canResolve}
                  onOpenLine={openRow}
                />
              )}
            </TableBody>
          </Table>
        )}
      </div>
      {side}
      </div>
      </KeepRowInPlace>
      {renderConfirm()}
    </section>
    </OpenLineContext.Provider>
  );
}
