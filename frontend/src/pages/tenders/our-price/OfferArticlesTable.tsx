import { Fragment, useMemo, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  Decimal,
  MoneyPair,
  OurPriceLine,
  OurPriceOffer,
  OurPriceOfferArticle,
  SectionConfirmSubject,
  SectionRowView,
} from "@/types/domain";

import { OfferTree } from "./OfferTree";
import { matchesFilter, type NoPriceMode, type OfferFilter } from "./offerFilter";
import { buildOfferTree, type OfferTreeNode } from "./offerTreeModel";
import { absDecimal, formatBelow, formatMoney, formatSigned, pick, type VatView } from "./money";
import {
  ARTICLES_FILTER_LABEL,
  EMPTY_LINES_LABEL,
  FILTER_LABEL,
  FORK_COLUMN_LABEL,
  LEGEND_MISMATCH,
  NO_PRICE_FILTER_HINT,
  NO_PRICE_FILTER_LABEL,
  NO_PRICE_MODE_LABEL,
  OFFER_ARTICLES_TITLE,
  OFFER_COLUMN,
  OFFER_TOTAL_LABEL,
  PER_SQM_BUILDING_UNIT,
  SECTION_COLUMN,
  ROWS_HEAD_NOTE,
  SECTION_HEAD_NOTE,
  SECTION_KIND_COPY,
  SECTION_ONE_CONTRACT_CAPTION,
  sectionContractsCaption,
  VOLUME_OURS_COLUMN,
  VOLUME_TOTAL_LABEL,
  sectionMedianCaption,
  sectionPct,
  WHY_BACK_BUTTON,
  WHY_BACK_TEXT,
} from "./ourPriceCopy";
import { articleKey } from "./ourPriceScreen";
import { SectionConfirmDialog } from "./SectionConfirmDialog";
import { SectionDetails } from "./SectionDetails";
import {
  DiffCell,
  SECTION_CELL,
  SECTION_NUMBER_CELL,
  SECTION_UNIT,
  SectionKindRow,
  TwoBar,
  VolumeCells,
  VolumePerSqmCell,
} from "./SectionKindRow";
import { articleSectionRows, isRowsSection, sectionMatchesFilter } from "./sectionModel";
import { pctSign, SIGN_TEXT_CLASS } from "./verdictModel";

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
  /** Вкладки-фильтры строк над таблицей: те же, что строки «Из чего состоит КП». */
  onFilter: (f: OfferFilter) => void;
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

const DASH = "—";
const COLUMNS = 8;

/** Ширина полосы — доля от `--max`, делит CSS: деньги в JS не переводятся в число. */
const BAR_WIDTH = "w-[calc(var(--v)/var(--max)*100%)]";

function money(pair: MoneyPair | null, vat: VatView, format: (v: Decimal) => string): string {
  const value = pick(pair, vat);
  return value === null ? DASH : format(value);
}

/** Наибольшая из сумм «дороже» и модулей «ниже» по всем статьям; полос нет, пока она не больше нуля. */
function barScale(articles: OurPriceOfferArticle[]): Decimal | null {
  const largest = articles
    .flatMap((a) => [a.lines_totals?.over_lowest?.net ?? null, a.lines_totals?.below ? absDecimal(a.lines_totals.below.net) : null])
    .filter((v): v is Decimal => v !== null)
    .reduce<Decimal | null>((best, v) => (best === null || compareDecimalStrings(v, best) === 1 ? v : best), null);
  return largest !== null && compareDecimalStrings(largest, "0") === 1 ? largest : null;
}

function Bar({ testId, value, max, tone }: { testId: string; value: Decimal; max: Decimal; tone: string }) {
  return (
    <div
      data-testid={testId}
      style={{ "--v": value, "--max": max } as CSSProperties}
      className={cn("h-1.5 rounded-sm", BAR_WIDTH, tone)}
    />
  );
}

/** Шапка таблицы с разделами — по макету: мелкая, приглушённая, по нижнему краю. */
const SECTION_HEAD_ROW =
  "bg-section-header hover:bg-section-header [&>th]:h-auto [&>th]:px-3 [&>th]:py-2.5 [&>th]:align-bottom [&>th]:text-xs [&>th]:leading-[1.35] [&>th]:text-fg-secondary";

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
  onFilter,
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
  const [mode, setMode] = useState<NoPriceMode>("show");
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

  const scale = useMemo(() => barScale(offer.articles), [offer.articles]);
  // Виды разделов действуют: колонки «за единицу», а корень раскрывается в разделы и остаток.
  const withSections = offer.section_rows !== undefined;
  const byVolume = offer.tender.price_basis === "volume";
  // Колонки «за единицу» и отступы разделов: при видах разделов и при оценке по объёмам.
  const sectionLayout = withSections || byVolume;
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

  /** Колонки «КП», вилка и «статья целиком» общие у «Итого» и статьи. */
  function headCells(row: OurPriceOfferArticle | OurPriceOffer["total"], key: string) {
    const min = pick(row.ours_class_per_sqm?.min ?? null, vat);
    const max = pick(row.ours_class_per_sqm?.max ?? null, vat);
    // Цвет итоговой ячейки — по знаку её собственной суммы (дизайн §4.3), как у «на весь объект» карточки вывода.
    const whole = pick(row.whole, vat);
    const wholeSign = whole === null ? 0 : pctSign(whole);
    return (
      <>
        <TableCell data-testid={`art-persqm-${key}`} className="text-right tabular-nums">
          {money(row.per_sqm, vat, (v) => formatMoney(v, ""))}
        </TableCell>
        <TableCell data-testid={`art-fork-${key}`} className="text-right tabular-nums">
          {min !== null && max !== null ? `${formatMoney(min, "")} – ${formatMoney(max, "")}` : DASH}
        </TableCell>
        <TableCell
          data-testid={`art-whole-${key}`}
          data-sign={wholeSign}
          className={cn("text-right tabular-nums", SIGN_TEXT_CLASS[wholeSign])}
        >
          {money(row.whole, vat, formatSigned)}
        </TableCell>
      </>
    );
  }

  /** Ячейки «КП за единицу», «Наши договоры» и «К медиане» корневой статьи при разделах. */
  function sectionHeadCells(article: OurPriceOfferArticle, key: string) {
    const perSqm = pick(article.per_sqm, vat);
    const min = pick(article.ours_class_per_sqm?.min ?? null, vat);
    const max = pick(article.ours_class_per_sqm?.max ?? null, vat);
    const median = pick(article.ours_class_median ?? null, vat);
    const contracts = article.ours_class_contracts ?? 0;
    const pct = article.ours_class_median_pct ?? null;
    // Один договор класса — это одна цена, а не рынок: без цвета.
    const sign = pct === null || contracts === 1 ? 0 : pctSign(pct);
    return (
      <>
        <TableCell data-testid={`art-persqm-${key}`} className={SECTION_NUMBER_CELL}>
          {perSqm === null ? DASH : formatMoney(perSqm, "")}
          {perSqm !== null && <span className={SECTION_UNIT}>{PER_SQM_BUILDING_UNIT}</span>}
        </TableCell>
        <TableCell data-testid={`art-fork-${key}`} className={cn(SECTION_NUMBER_CELL, "text-fg-secondary")}>
          {min !== null && max !== null ? `${formatMoney(min, "")} – ${formatMoney(max, "")}` : DASH}
          {median !== null && <span className={SECTION_UNIT}>{sectionMedianCaption(formatMoney(median, ""))}</span>}
          {contracts > 0 && <span className={SECTION_UNIT}>{sectionContractsCaption(contracts)}</span>}
        </TableCell>
        <TableCell
          data-testid={`art-pct-${key}`}
          data-sign={sign}
          className={cn(SECTION_NUMBER_CELL, sign === 0 ? "text-fg-secondary" : SIGN_TEXT_CLASS[sign])}
        >
          {pct === null ? DASH : sectionPct(pct)}
          {pct !== null && contracts === 1 && <span className={SECTION_UNIT}>{SECTION_ONE_CONTRACT_CAPTION}</span>}
        </TableCell>
      </>
    );
  }

  /** Три первые ячейки «Итого» и статьи при оценке по объёмам. */
  function volumeHeadCells(row: OurPriceOfferArticle | OurPriceOffer["total"], key: string) {
    return (
      <>
        <VolumePerSqmCell rowKey={key} perSqm={row.per_sqm} vat={vat} />
        <VolumeCells rowKey={key} verdict={row.volume_verdict ?? null} vat={vat} />
      </>
    );
  }

  /** Строки раздела или остатка: та же таблица строк, суженная до `line_ids`. */
  function sectionLines(row: SectionRowView, rootNode: OfferTreeNode | undefined, rootTitle: string) {
    const root = rootNode !== undefined && rootNode.kind === "category" ? rootNode.children : [];
    const own = findCategory(root, row.work_category_id);
    // Сравнённый раздел заменяет строки в итогах; у суммы строк торг идёт по ним и отбор действует.
    const compared = row.type === "kind" && row.compared && !isRowsSection(row);
    return (
      <OfferTree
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
        defaultOpen
        onOpenLine={onOpenLine}
      />
    );
  }

  function renderSectionRows(article: OurPriceOfferArticle, rootNode: OfferTreeNode | undefined) {
    const rows = articleSectionRows(offer, article.work_category_id).filter((row) =>
      sectionMatchesFilter(row, filter)
    );
    if (rows.length === 0) {
      return (
        <TableRow>
          <TableCell colSpan={COLUMNS} data-testid="lines-empty" className="bg-surface-sunken px-3 py-3 text-fg-secondary">
            {EMPTY_LINES_LABEL}
          </TableCell>
        </TableRow>
      );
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
          scale={scale}
          workerOn={offer.section_requests?.worker_on ?? false}
          open={forced || open.has(row.key)}
          onToggle={() => toggle(row.key)}
          onOpenRequest={canResolve ? onOpenRequest : undefined}
          onConfirm={canResolve ? (subject) => setConfirming({ key: row.key, subject }) : undefined}
        >
          {row.type === "kind" ? (
            <SectionDetails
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
              defaultLinesOpen={
                forced ||
                (filter !== "all" && (!row.compared || isRowsSection(row))) ||
                (entryLine !== null && row.line_ids.includes(entryLine))
              }
            />
          ) : (
            <div className="px-[18px] py-3.5">{lines}</div>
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
    // Итоговая строка — все четыре суммы: «Статья целиком» и «Дороже / Ниже / Не с чем» — из итогов участника.
    const totals = offer.participants[0].totals;
    const mismatch = offer.total.unit_mismatch_lines;
    return (
      <TableRow
        data-testid="article-total"
        className={cn(
          "border-b-2 bg-surface-sunken font-semibold",
          sectionLayout && "[&>td]:px-3 [&>td]:py-[11px] [&>td]:align-top [&>td]:text-[13px]"
        )}
      >
        <TableCell>{byVolume ? VOLUME_TOTAL_LABEL : OFFER_TOTAL_LABEL}</TableCell>
        {sectionLayout ? (
          <>
            {byVolume ? (
              volumeHeadCells(offer.total, "total")
            ) : (
              <>
                <TableCell data-testid="art-persqm-total" className={SECTION_NUMBER_CELL}>
                  {money(offer.total.per_sqm, vat, (v) => formatMoney(v, ""))}
                  <span className={SECTION_UNIT}>{PER_SQM_BUILDING_UNIT}</span>
                </TableCell>
                <TableCell />
                <TableCell />
              </>
            )}
            <TableCell>
              <TwoBar
                testKey="total"
                above={totals?.over_lowest?.net ?? null}
                below={totals?.below?.net ?? null}
                scale={scale}
              />
            </TableCell>
          </>
        ) : (
          <>
            {headCells(offer.total, "total")}
            <TableCell />
          </>
        )}
        {sectionLayout ? (
          <>
            <DiffCell testId="art-above-total" side="above" value={pick(totals?.over_lowest ?? null, vat)} />
            <DiffCell testId="art-below-total" side="below" value={pick(totals?.below ?? null, vat)} />
            <DiffCell
              testId="art-none-total"
              side="none"
              value={pick(totals?.not_comparable.total ?? null, vat)}
              mismatch={mismatch}
            />
          </>
        ) : (
          <>
            <TableCell data-testid="art-above-total" className="text-right tabular-nums text-delta-up">
              {totals === null ? DASH : money(totals.over_lowest, vat, formatSigned)}
            </TableCell>
            <TableCell data-testid="art-below-total" className="text-right tabular-nums text-delta-down">
              {totals === null ? DASH : money(totals.below, vat, formatBelow)}
            </TableCell>
            <TableCell data-testid="art-none-total" className="text-right text-xs tabular-nums">
              {totals === null ? DASH : money(totals.not_comparable.total, vat, (v) => formatMoney(v, ""))}
              {totals !== null && mismatch > 0 && <span className="block text-warning-text">⚠ {mismatch}</span>}
            </TableCell>
          </>
        )}
      </TableRow>
    );
  }

  function renderArticle(article: OurPriceOfferArticle) {
    const key = articleKey(article.work_category_id);
    const totals = article.lines_totals;
    const above = totals?.over_lowest ?? null;
    const below = totals?.below ?? null;
    const belowValue = below === null ? null : absDecimal(below.net);
    const mismatch = totals?.unit_mismatch_lines ?? 0;
    // Нет строк в категории — прочерк: «0,00 ₽» читался бы как сумма, которой нет.
    const aboveLines = (linesByArticle.get(key) ?? []).filter((line) => matchesFilter(line, "above_lowest")).length;
    const belowLines = totals?.below_lines ?? 0;
    const sectioned = articleSectionRows(offer, article.work_category_id).length > 0;
    // Разницу может давать и сравнённый раздел, а число строк его не считает.
    const hasAbove = aboveLines > 0 || (sectioned && above !== null && compareDecimalStrings(above.net, "0") === 1);
    const hasBelow = belowLines > 0 || (sectioned && below !== null && compareDecimalStrings(below.net, "0") === -1);
    // «Только они» раскрывает все статьи, и корни без таких строк тоже: пустота подписана, а не спрятана.
    const expanded = mode === "only" || open.has(key);
    const defaultOpen = mode === "only" || initialOpen === key;
    const rootNode = rootNodes.get(key);
    return (
      <Fragment key={key}>
        <TableRow
          data-testid={`article-${key}`}
          className={sectionLayout ? cn("hover:bg-surface-hover", expanded && "bg-surface-hover") : undefined}
        >
          <TableCell className={cn("min-w-48 whitespace-normal", sectionLayout && SECTION_CELL)}>
            <button
              type="button"
              data-testid={`article-toggle-${key}`}
              aria-expanded={expanded}
              className={cn("flex items-center gap-1 text-left", sectionLayout && "cursor-pointer font-medium")}
              onClick={() => toggle(key)}
            >
              {expanded ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
              {article.code !== null && <span className="font-mono text-xs text-fg-tertiary">{article.code}</span>}
              {article.title}
            </button>
          </TableCell>
          {byVolume
            ? volumeHeadCells(article, key)
            : withSections
              ? sectionHeadCells(article, key)
              : headCells(article, key)}
          <TableCell className={sectionLayout ? SECTION_CELL : undefined}>
            {sectionLayout && (
              <TwoBar testKey={key} above={above?.net ?? null} below={below?.net ?? null} scale={scale} />
            )}
            {!sectionLayout && scale !== null && (
              <div className="flex w-28 items-center">
                <div className="flex flex-1 justify-end">
                  {belowValue !== null && (
                    <Bar testId={`art-bar-below-${key}`} value={belowValue} max={scale} tone="bg-delta-down-bar" />
                  )}
                </div>
                <div className="h-3 w-px bg-border" />
                <div className="flex-1">
                  {above !== null && (
                    <Bar testId={`art-bar-above-${key}`} value={above.net} max={scale} tone="bg-delta-up-bar" />
                  )}
                </div>
              </div>
            )}
          </TableCell>
          {sectionLayout ? (
            <>
              <DiffCell testId={`art-above-${key}`} side="above" value={hasAbove ? pick(above, vat) : null} />
              <DiffCell testId={`art-below-${key}`} side="below" value={hasBelow ? pick(below, vat) : null} />
              <DiffCell
                testId={`art-none-${key}`}
                side="none"
                value={pick(totals?.not_comparable.total ?? null, vat)}
                mismatch={mismatch}
              />
            </>
          ) : (
            <>
              <TableCell data-testid={`art-above-${key}`} className="text-right tabular-nums text-delta-up">
                {!hasAbove ? DASH : money(above, vat, formatSigned)}
              </TableCell>
              <TableCell data-testid={`art-below-${key}`} className="text-right tabular-nums text-delta-down">
                {!hasBelow ? DASH : money(below, vat, formatBelow)}
              </TableCell>
              <TableCell data-testid={`art-none-${key}`} className="text-right text-xs tabular-nums">
                {money(totals?.not_comparable.total ?? null, vat, (v) => formatMoney(v, ""))}
                {mismatch > 0 && <span className="block text-warning-text">⚠ {mismatch}</span>}
              </TableCell>
            </>
          )}
        </TableRow>
        {expanded && sectioned && renderSectionRows(article, rootNode)}
        {expanded && !sectioned && (
          <TableRow>
            <TableCell colSpan={COLUMNS} className="bg-surface-sunken p-0">
              <OfferTree
                // Раскрытие по умолчанию задаёт, как вошли: адресом статьи или режимом «только они».
                key={String(defaultOpen)}
                nodes={rootNode !== undefined && rootNode.kind === "category" ? rootNode.children : []}
                trail={[article.title]}
                vat={vat}
                rateClass={rateClass}
                canResolve={canResolve}
                mode={mode}
                filter={filter}
                defaultOpen={defaultOpen}
                onOpenLine={onOpenLine}
              />
            </TableCell>
          </TableRow>
        )}
      </Fragment>
    );
  }

  const tab = (key: OfferFilter) => {
    const n = key === "all" ? offer.lines.length : offer.lines.filter((line) => matchesFilter(line, key)).length;
    const pressed = filter === key;
    return (
      <button
        key={key}
        type="button"
        data-testid={key === "all" ? "tile-all" : `tab-${key}`}
        data-count={n}
        aria-pressed={pressed}
        onClick={() => onFilter(pressed && key !== "all" ? "all" : key)}
        className="cursor-pointer rounded-md border-0 bg-transparent px-[11px] py-[5px] text-xs leading-[18px] font-medium whitespace-nowrap text-fg-secondary hover:bg-surface-hover hover:text-fg aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-[0_0_0_1px_var(--border-default)]"
      >
        <span className={cn(key === "above_lowest" || key === "above_freshest" ? "text-delta-up" : key === "below_lowest" ? "text-delta-down" : "")}>
          {FILTER_LABEL[key]}
        </span>
        <span className="ml-1 font-medium text-fg-tertiary tabular-nums">{formatNumber(n)}</span>
      </button>
    );
  };
  const TABS: OfferFilter[] = ["all", "above_lowest", "above_freshest", "below_lowest", "unit_mismatch", "not_comparable"];

  return (
    <section aria-label={OFFER_ARTICLES_TITLE} className="flex flex-col gap-3">
      {sectionLayout ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
          <h2 className="text-base font-semibold leading-[1.35]">{OFFER_ARTICLES_TITLE}</h2>
          <span className="text-xs text-fg-secondary">{rowsOnly ? ROWS_HEAD_NOTE : SECTION_HEAD_NOTE}</span>
        </div>
      ) : (
        <h2 className="text-base font-semibold leading-[1.35]">{OFFER_ARTICLES_TITLE}</h2>
      )}
      <div
        role="group"
        aria-label={ARTICLES_FILTER_LABEL}
        className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-md border border-border-subtle bg-surface-sunken p-[3px]"
      >
        {TABS.map(tab)}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
        <span>
          {NO_PRICE_FILTER_LABEL} · <b data-testid="no-price-count">{noPriceLines}</b>:
        </span>
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={0}
          aria-label={NO_PRICE_FILTER_LABEL}
          value={[mode]}
          onValueChange={(value) => {
            // Нажатая кнопка не снимается: режим всегда один из трёх.
            if (value.length > 0) setMode(value[0] as NoPriceMode);
          }}
        >
          {(Object.keys(NO_PRICE_MODE_LABEL) as NoPriceMode[]).map((item) => (
            <ToggleGroupItem
              key={item}
              value={item}
              className="aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            >
              {NO_PRICE_MODE_LABEL[item]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <span className="text-xs text-fg-secondary">{NO_PRICE_FILTER_HINT}</span>
        <span className="flex-1" />
        <span className="text-xs text-fg-secondary">{LEGEND_MISMATCH}</span>
      </div>
      {filter === "not_comparable" && onShowWhy !== undefined && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-fg-secondary">
          <span>{WHY_BACK_TEXT}</span>
          <button
            type="button"
            data-testid="why-back"
            onClick={onShowWhy}
            className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[13px] font-medium text-accent-text dark:text-accent"
          >
            {WHY_BACK_BUTTON}
          </button>
        </div>
      )}
      <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface">
        <Table className={sectionLayout ? "min-w-[1260px]" : "min-w-[1180px]"}>
          <TableHeader>
            <TableRow className={sectionLayout ? SECTION_HEAD_ROW : undefined}>
              <TableHead className={cn("whitespace-normal", sectionLayout ? "w-[29%]" : "w-[26%]")}>{OFFER_COLUMN.article}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">
                {sectionLayout ? SECTION_COLUMN.kp : OFFER_COLUMN.perSqm}
              </TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">
                {byVolume ? VOLUME_OURS_COLUMN : withSections ? SECTION_COLUMN.ours : FORK_COLUMN_LABEL}
              </TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">
                {sectionLayout ? SECTION_COLUMN.toMedian : OFFER_COLUMN.whole}
              </TableHead>
              <TableHead className="whitespace-normal">{sectionLayout ? SECTION_COLUMN.bars : OFFER_COLUMN.bars}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">{OFFER_COLUMN.above}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">{OFFER_COLUMN.below}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">{OFFER_COLUMN.none}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {renderTotal()}
            {offer.articles.map((article) => renderArticle(article))}
          </TableBody>
        </Table>
      </div>
      {renderConfirm()}
    </section>
  );
}
