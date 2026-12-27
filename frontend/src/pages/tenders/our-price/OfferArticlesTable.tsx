import { Fragment, useMemo, useState } from "react";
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

import { FlatListBar, OfferLinesTable } from "./OfferLinesTable";
import { OfferTree } from "./OfferTree";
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
} from "./ourPriceCopy";
import { Missing, OfferTableHead, Pct, Track } from "./offerTableUi";
import { articleKey } from "./ourPriceScreen";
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
}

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
}: OfferArticlesTableProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const keys = new Set(initialOpen === null ? [] : [initialOpen]);
    for (const row of offer.section_rows ?? []) {
      if (entryLine === null || !row.line_ids.includes(entryLine)) continue;
      keys.add(articleKey(row.root_id)).add(row.key);
    }
    return keys;
  });
  const [mode, setMode] = useState<NoPriceMode>("hide");
  /** Выбранный столбец: дерево выпрямляется в один список; `null` — дерево. */
  const [sort, setSort] = useState<SortState<SortKey> | null>(null);
  /** Открытое окно проверки: раздел и предмет. */
  const [confirming, setConfirming] = useState<{ key: string; subject: SectionConfirmSubject } | null>(null);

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

  function toggle(key: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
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
    const root = rootNode !== undefined && rootNode.kind === "category" ? rootNode.children : [];
    const own = findCategory(root, row.work_category_id);
    // Сравнённый раздел заменяет строки в итогах; у суммы строк торг идёт по ним и отбор действует.
    const compared = row.type === "kind" && row.compared && !isRowsSection(row);
    return (
      <OfferTree
        key={mode}
        nodes={own === null ? root : own.children}
        trail={own === null ? [rootTitle] : [rootTitle, own.title]}
        lineIds={new Set(row.line_ids)}
        reference={compared}
        vat={vat}
        rateClass={rateClass}
        canResolve={canResolve}
        mode={mode}
        // Сравнённый раздел отобран целиком: его строки — справка и отбором не сужаются.
        filter={compared ? "all" : filter}
        entryLine={entryLine}
        onOpenLine={onOpenLine}
        embedded
      />
    );
  }

  function renderSectionRows(article: OurPriceOfferArticle, rootNode: OfferTreeNode | undefined) {
    const rows = articleSectionRows(offer, article.work_category_id).filter((row) =>
      sectionMatchesFilter(row, filter)
    );
    if (rows.length === 0) {
      return <OfferLinesTable embedded lines={[]} vat={vat} rateClass={rateClass} onOpenLine={onOpenLine} />;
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
          open={forced || open.has(row.key)}
          onToggle={() => toggle(row.key)}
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
    const belowLines = totals?.below_lines ?? 0;
    const sectioned = articleSectionRows(offer, article.work_category_id).length > 0;
    // Разницу может давать и сравнённый раздел, а число строк его не считает.
    const hasAbove = aboveLines > 0 || (sectioned && above !== null && compareDecimalStrings(above.net, "0") === 1);
    const hasBelow = belowLines > 0 || (sectioned && below !== null && compareDecimalStrings(below.net, "0") === -1);
    // «Только они» раскрывает все статьи, и корни без таких строк тоже: пустота подписана, а не спрятана.
    const expanded = mode === "only" || open.has(key);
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
              onClick={() => toggle(key)}
            >
              <Chevron className="mt-[3px] size-3.5 shrink-0 text-fg-tertiary" aria-hidden />
              {article.code !== null && <span className="min-w-[1.5em] font-normal text-fg-tertiary">{article.code}</span>}
              <span className="[overflow-wrap:anywhere]">{article.title}</span>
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
            nodes={rootNode !== undefined && rootNode.kind === "category" ? rootNode.children : []}
            trail={[article.title]}
            vat={vat}
            rateClass={rateClass}
            canResolve={canResolve}
            mode={mode}
            filter={filter}
            entryLine={entryLine}
            onOpenLine={onOpenLine}
            embedded
          />
        )}
      </Fragment>
    );
  }

  /** Все строки одним списком по выбранному столбцу: путь статей и разделов — под названием. */
  function renderFlat(sorted: SortState<SortKey>) {
    const referenceIds = new Set(
      (offer.section_rows ?? []).flatMap((row) =>
        row.type === "kind" && row.compared && !isRowsSection(row) ? row.line_ids : []
      )
    );
    return (
      <OfferLinesTable
        embedded
        sort={sorted}
        paths={pathsOf(tree, [])}
        referenceIds={referenceIds}
        lines={offer.lines.filter((line) => matchesFilter(line, filter) && matchesNoPriceMode(line, mode))}
        vat={vat}
        rateClass={rateClass}
        canResolve={canResolve}
        onOpenLine={onOpenLine}
      />
    );
  }

  return (
    <section aria-label={OFFER_ARTICLES_TITLE} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2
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
              if (value.length > 0) setMode(value[0] as NoPriceMode);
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
      <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface">
        {sort !== null && <FlatListBar onRestore={() => setSort(null)} />}
        <Table>
          <OfferTableHead
            sort={sort}
            onSort={(key) => setSort((prev) => nextSort(prev ?? DEFAULT_SORT, key))}
            oursLabel={byVolume ? VOLUME_OURS_COLUMN : undefined}
          />
          <TableBody>
            {sort === null ? (
              <>
                {renderTotal()}
                {offer.articles.map((article) => renderArticle(article))}
              </>
            ) : (
              renderFlat(sort)
            )}
          </TableBody>
        </Table>
      </div>
      {renderConfirm()}
    </section>
  );
}
