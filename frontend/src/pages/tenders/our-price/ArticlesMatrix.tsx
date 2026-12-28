import { ArrowDown, ArrowUp, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { ParticipantBadge } from "@/components/ui-domain/ParticipantBadge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { compareDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  Decimal,
  OurPriceCell,
  OurPriceFork,
  OurPriceParticipant,
  OurPriceRound,
  OurPriceRoundArticle,
} from "@/types/domain";

import { participantPlace } from "./participantPlace";
import { formatMoney, formatPct, formatPrice, formatShort, pick, type VatView } from "./money";
import {
  ARTICLE_COLUMN_LABEL,
  ARTICLES_TITLE,
  EMPTY_REASON_LABEL,
  emptyReasonOf,
  HEAT_LEGEND,
  MATRIX_CHEAPEST_LEGEND,
  MATRIX_EMPTY_LABEL,
  matrixHint,
  MATRIX_MISMATCH_LEGEND,
  MATRIX_MISMATCH_TITLE,
  MATRIX_TOTAL_LABEL,
  oursColumnLabel,
  PER_SQM_REASON_LABEL,
  UNALLOCATED_ARTICLE,
  UNIT_GROUP_LABEL,
  UNIT_SQM_LABEL,
  UNIT_SUM_LABEL,
  VOLUME_MATRIX_HINT,
  VOLUME_TOTAL_LABEL,
} from "./ourPriceCopy";
import { commonVatCaption, commonView, participantVatCaption, type UnitMode } from "./ourPriceScreen";
import { SortHead } from "./SortHead";
import { ariaSort, compareNullable, nextSort, type SortDir, type SortState } from "./sorting";
import { heatStep, pctSign, verdictOf } from "./verdictModel";
import { volumeDeviation } from "./volumeVerdictModel";

export interface ArticlesMatrixProps {
  round: OurPriceRound;
  view: VatView;
  /** Единая ставка показанного ответа: колонки при `single` подписаны ею, а не ставкой КП. */
  singleRate?: string | null;
  /**
   * Адрес разбора участника: `null` — без раскрытой статьи («Итого»),
   * `UNALLOCATED_ARTICLE` — строка «Нераспределённое».
   */
  offerHref: (offerId: number, article: number | typeof UNALLOCATED_ARTICLE | null) => string;
  unit?: UnitMode;
  onUnit?: (unit: UnitMode) => void;
}

/** Ключ сортировки: статья, вилка класса либо участник (`offer_id`). */
type SortKey = "article" | "fork" | number;

const HEAT_CLASS = {
  up1: "bg-heat-up-1",
  up2: "bg-heat-up-2",
  up3: "bg-heat-up-3",
  down1: "bg-heat-down-1",
  down2: "bg-heat-down-2",
} as const;
/** На самых густых заливках красный и бирюзовый не читаются: текст основным цветом. */
const DENSE_HEAT: string[] = ["up3", "down2"];

const HEAD_CLASS = "h-auto px-3 py-[7px] text-right align-bottom text-sm leading-[1.3] font-medium whitespace-normal text-fg-secondary";
const CELL_CLASS = "px-3 py-[7px] text-right align-top";
const SWATCH_CLASS = "mr-[5px] inline-block h-3 w-[18px] rounded-[2px] align-[-1px]";
const CHEAPEST_CLASS = "-mx-[5px] rounded-[3px] bg-key px-[5px] font-semibold text-key-fg";
const UNIT_ITEM_CLASS =
  "cursor-pointer bg-surface px-3 font-medium first:rounded-l-md! last:rounded-r-md! aria-pressed:bg-action aria-pressed:text-action-text dark:aria-pressed:bg-action";
const SORT_CLASS = "-mx-1 cursor-pointer text-sm whitespace-normal hover:bg-transparent hover:underline dark:hover:bg-transparent";

function compareOrder(a: number | null, b: number | null, dir: SortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
}

/** Сторона ячейки от вилки наших договоров класса. По нетто: переключатель НДС ось не меняет. */
function sideOf(perSqmNet: Decimal | null, fork: OurPriceFork | null): "above" | "below" | "inside" {
  if (perSqmNet === null || fork === null) return "inside";
  if (compareDecimalStrings(perSqmNet, fork.max.net) === 1) return "above";
  if (compareDecimalStrings(perSqmNet, fork.min.net) === -1) return "below";
  return "inside";
}

/**
 * Пара, по которой ячейка сортируется и сравнивается: сумма статьи (площадь у участников общая, поэтому
 * ₽/м² дал бы тот же порядок). При оценке по объёмам неположительная сумма не участвует.
 */
function keyPair(cell: OurPriceCell | undefined, byVolume: boolean) {
  const pair = cell?.amount ?? cell?.per_sqm ?? null;
  return pair !== null && byVolume && pctSign(pair.net) <= 0 ? null : pair;
}

/**
 * Таблица «статьи и участники» экрана этапа: первая строка — всё КП, дальше статьи по номеру
 * классификатора; колонка наших договоров класса и по колонке на участника. Цену и сумму выбирает `pick` —
 * ни одной арифметики над деньгами. При оценке по объёмам колонки наших договоров и заливки нет, под
 * ценой — отклонение сравнимых работ и доля сравнённого.
 */
export function ArticlesMatrix({
  round,
  view,
  singleRate = null,
  offerHref,
  unit = "sqm",
  onUnit,
}: ArticlesMatrixProps) {
  const [sort, setSort] = useState<SortState<SortKey>>({ key: "article", dir: "asc" });

  const byVolume = round.tender.price_basis === "volume";
  const area = round.tender.object.area_total_sp;
  const noArea = area === null || compareDecimalStrings(area, "0") !== 1;
  const bySum = noArea || unit === "sum";

  function onSort(key: SortKey) {
    setSort((prev) => nextSort(prev, key));
  }

  const rows = useMemo(() => {
    const { dir, key } = sort;
    const cellNet = (article: OurPriceRoundArticle, offerId: number) =>
      keyPair(article.cells.find((c) => c.offer_id === offerId), byVolume)?.net ?? null;
    return [...round.articles].sort((a, b) => {
      let result: number;
      if (key === "fork") {
        result = compareNullable(a.ours_class_per_sqm?.min.net ?? null, b.ours_class_per_sqm?.min.net ?? null, dir);
      } else if (typeof key === "number") {
        result = compareNullable(cellNet(a, key), cellNet(b, key), dir);
      } else {
        result = compareOrder(a.sort_order, b.sort_order, dir);
      }
      return result !== 0 ? result : compareOrder(a.sort_order, b.sort_order, "asc");
    });
  }, [round.articles, sort, byVolume]);

  const fView = commonView(round.history.shown_rate, view, singleRate);
  const classContracts = round.history.contracts.filter(
    (c) => c.rate_class.id === round.tender.rate_class.id
  );
  const hint = matrixHint(
    round.tender.rate_class.title,
    classContracts.map((c) => ({ object: c.object_title, year: c.year }))
  );

  const printed = (value: Decimal) => (bySum ? formatShort(value, { sum: true }) : formatPrice(value));

  function renderCell(
    article: OurPriceRoundArticle,
    rowKey: string,
    rowTitle: string,
    participant: OurPriceParticipant
  ) {
    const cell: OurPriceCell | undefined = article.cells.find((c) => c.offer_id === participant.offer_id);
    const pair = keyPair(cell, byVolume);
    const value = pick(pair === null ? null : bySum ? (cell?.amount ?? null) : (cell?.per_sqm ?? null), view);
    const verdict = byVolume ? (cell?.volume_verdict ?? null) : null;
    const deviation = verdict === null ? null : volumeDeviation(verdict);
    const testId = `cell-${rowKey}-${participant.offer_id}`;
    if (cell === undefined || (value === null && deviation === null)) {
      const reason = emptyReasonOf(participant);
      const shownReason = bySum && reason === "no_area" ? null : reason;
      return (
        <TableCell
          key={participant.offer_id}
          data-testid={testId}
          data-reason={shownReason ?? undefined}
          title={shownReason === null ? undefined : EMPTY_REASON_LABEL[shownReason]}
          className={cn(CELL_CLASS, "text-fg-tertiary")}
        >
          {byVolume && cell !== undefined && cell.amount !== null ? "—" : MATRIX_EMPTY_LABEL}
        </TableCell>
      );
    }
    const side = byVolume ? "inside" : sideOf(cell.per_sqm?.net ?? null, article.ours_class_per_sqm);
    // Строка всего КП идёт на своей подложке, без заливки.
    const step = rowKey === "total" ? 0 : heatStep(cell.whole_pct, side);
    const heat = step === 0 ? null : (`${side === "above" ? "up" : "down"}${step}` as keyof typeof HEAT_CLASS);
    const dense = heat !== null && DENSE_HEAT.includes(heat);
    // Ноль и отрицательная сумма — «цены нет»: дешевле всех такая ячейка не бывает.
    const priced = (c: OurPriceCell) => {
      const net = keyPair(c, byVolume)?.net ?? null;
      // Цена за м², печатающаяся нулём (копеечная заглушка), — тоже ноль на экране.
      const printedZero = c.per_sqm !== null && pctSign(roundDecimal(c.per_sqm.net, 2)) <= 0;
      return net !== null && pctSign(net) > 0 && !printedZero ? net : null;
    };
    const cheapestNet = article.cells.reduce<Decimal | null>((best, c) => {
      const net = priced(c);
      if (net === null) return best;
      return best === null || compareDecimalStrings(net, best) === -1 ? net : best;
    }, null);
    const ownNet = priced(cell);
    const cheapest = ownNet !== null && cheapestNet !== null && compareDecimalStrings(ownNet, cheapestNet) === 0;
    const whole = pick(cell.whole, view);
    const diff = verdictOf(cell.whole_pct, whole, {
      kpPositive: cell.amount === null || pctSign(cell.amount.net) > 0,
    });
    const tone = dense || diff.tone === null ? null : diff.tone === "up" ? "text-delta-up" : "text-delta-down";
    const deviationTone =
      deviation === null || deviation.sign === 0 ? null : deviation.sign > 0 ? "text-delta-up" : "text-delta-down";
    return (
      <TableCell
        key={participant.offer_id}
        data-testid={testId}
        data-tone={heat === null ? undefined : side === "above" ? "dear" : "cheap"}
        data-heat={heat ?? undefined}
        data-cheapest={cheapest ? "true" : undefined}
        className={cn(CELL_CLASS, "p-0", heat !== null && HEAT_CLASS[heat])}
      >
        <Link
          to={offerHref(
            participant.offer_id,
            rowKey === "total" ? null : (article.work_category_id ?? UNALLOCATED_ARTICLE)
          )}
          aria-label={`${participant.contractor.title}, ${rowTitle}: ${value === null ? "—" : printed(value)}`}
          className="block px-3 py-[7px] hover:underline"
        >
          <span className={cn("whitespace-nowrap", cheapest && CHEAPEST_CLASS)} title={value === null ? undefined : formatMoney(value)}>
            {value === null ? "—" : printed(value)}
          </span>
          <span
            data-testid={`${testId}-diff`}
            className={cn(
              "block text-sm font-normal",
              // Разница, сумма и значок — одна строка; у оценки по объёмам подпись длинная и переносится.
              deviation === null ? "whitespace-nowrap" : "whitespace-normal",
              dense ? "text-fg" : "text-fg-secondary"
            )}
          >
            {deviation !== null ? (
              <>
                <span data-testid={`${testId}-volume`} className={cn("whitespace-nowrap", deviationTone && cn("font-semibold", deviationTone))}>
                  {deviation.text}
                </span>
                {deviation.compared !== null && <span className="whitespace-nowrap">, {deviation.compared}</span>}
              </>
            ) : (
              <>
                {cell.whole_pct !== null && diff.word !== null && (
                  <>
                    <b className={cn("font-semibold whitespace-nowrap", dense ? "text-fg" : tone)}>
                      {formatPct(cell.whole_pct)}
                    </b>
                    {whole !== null && ", "}
                  </>
                )}
                {whole !== null && (
                  <span className="whitespace-nowrap" title={formatMoney(whole)}>
                    {formatShort(whole, { plus: true })}
                  </span>
                )}
              </>
            )}
            {cell.unit_mismatch_lines > 0 && (
              <>
                {" "}
                <span className="whitespace-nowrap" title={MATRIX_MISMATCH_TITLE}>
                  <TriangleAlert aria-label={MATRIX_MISMATCH_TITLE} className="inline size-[13px] align-[-2px]" />
                  {cell.unit_mismatch_lines}
                </span>
              </>
            )}
          </span>
        </Link>
      </TableCell>
    );
  }

  function renderRow(article: OurPriceRoundArticle, rowKey: string, isTotal: boolean) {
    const fork = bySum ? article.ours_class_whole : article.ours_class_per_sqm;
    const min = pick(fork?.min ?? null, fView);
    const max = pick(fork?.max ?? null, fView);
    const title = isTotal ? (byVolume ? VOLUME_TOTAL_LABEL : MATRIX_TOTAL_LABEL) : article.title;
    return (
      <TableRow
        key={rowKey}
        data-testid={`row-${rowKey}`}
        className={isTotal ? "bg-surface-sunken font-semibold hover:bg-surface-sunken" : undefined}
      >
        <TableCell
          className={cn(
            CELL_CLASS,
            "sticky left-0 z-10 min-w-[230px] text-left whitespace-normal max-[1340px]:min-w-[190px]",
            isTotal ? "bg-surface-sunken" : "bg-surface"
          )}
        >
          {isTotal ? (
            title
          ) : (
            <span className="flex">
              <span className="w-8 flex-none text-sm text-fg-tertiary">{article.code}</span>
              <span>{title}</span>
            </span>
          )}
        </TableCell>
        {!byVolume && (
          <TableCell data-testid={`fork-${rowKey}`} className={cn(CELL_CLASS, !isTotal && "text-fg-secondary")}>
            {min === null || max === null
              ? MATRIX_EMPTY_LABEL
              : compareDecimalStrings(min, max) === 0
                ? printed(min)
                : `${printed(min)} – ${printed(max)}`}
          </TableCell>
        )}
        {round.participants.map((participant) => renderCell(article, rowKey, title, participant))}
      </TableRow>
    );
  }

  const arrow = (key: SortKey) =>
    sort.key === key ? (sort.dir === "asc" ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />) : null;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pt-[10px] pb-2.5">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{ARTICLES_TITLE}</h2>
          {!byVolume && (
            <p data-testid="matrix-hint" className="text-base text-fg-secondary">
              {hint}
            </p>
          )}
        </div>
        <ToggleGroup
          aria-label={UNIT_GROUP_LABEL}
          variant="outline"
          spacing={0}
          value={[bySum ? "sum" : "sqm"]}
          onValueChange={(next) => {
            const chosen = next[0] as UnitMode | undefined;
            if (chosen !== undefined) onUnit?.(chosen);
          }}
        >
          <ToggleGroupItem
            value="sqm"
            disabled={noArea}
            title={noArea ? PER_SQM_REASON_LABEL.no_area : undefined}
            className={UNIT_ITEM_CLASS}
          >
            {UNIT_SQM_LABEL}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="sum"
            className={UNIT_ITEM_CLASS}
          >
            {UNIT_SUM_LABEL}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div data-testid="matrix-legend" className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pb-2.5 text-sm text-fg-secondary">
        {!byVolume &&
          HEAT_LEGEND.map(({ step, label }) => (
            <span key={step}>
              <i data-heat={step} className={cn(SWATCH_CLASS, HEAT_CLASS[step])} />
              {label}
            </span>
          ))}
        <span>
          <span className={cn(CHEAPEST_CLASS, "mr-[3px] ml-0")}>128</span> {MATRIX_CHEAPEST_LEGEND}
        </span>
        <span>
          <TriangleAlert aria-hidden className="inline size-[13px] align-[-2px]" /> {MATRIX_MISMATCH_LEGEND}
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface">
        <Table className="text-base">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead
                aria-sort={ariaSort(sort, "article")}
                className={cn(HEAD_CLASS, "sticky left-0 z-10 bg-surface text-left")}
              >
                <SortHead label={ARTICLE_COLUMN_LABEL} sortKey="article" sort={sort} onSort={onSort} className={SORT_CLASS} />
              </TableHead>
              {!byVolume && (
                <TableHead data-testid="fork-head" aria-sort={ariaSort(sort, "fork")} className={HEAD_CLASS}>
                  <SortHead
                    label={oursColumnLabel(classContracts.length)}
                    sortKey="fork"
                    sort={sort}
                    onSort={onSort}
                    align="right"
                    className={cn(SORT_CLASS, "text-right")}
                  />
                  <span className="block font-normal">
                    {commonVatCaption(round.history.shown_rate, view, singleRate)}
                  </span>
                </TableHead>
              )}
              {round.participants.map((participant) => (
                <TableHead
                  key={participant.offer_id}
                  data-testid={`col-${participant.offer_id}`}
                  aria-sort={ariaSort(sort, participant.offer_id)}
                  className={HEAD_CLASS}
                >
                  <button
                    type="button"
                    onClick={() => onSort(participant.offer_id)}
                    className="ml-auto flex cursor-pointer items-center justify-end gap-[9px] rounded-md text-right text-base text-fg outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-3 [&_svg]:flex-none"
                  >
                    <ParticipantBadge
                      no={participant.no}
                      place={participantPlace(round.participants, participant, round.round.stage_no)}
                    />
                    <b className="min-w-0 font-semibold break-words">{participant.contractor.title}</b>
                    {arrow(participant.offer_id)}
                  </button>
                  <span className="block font-normal">{participantVatCaption(participant, view, singleRate)}</span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {renderRow(round.total, "total", true)}
            {rows.map((article) => renderRow(article, String(article.work_category_id), false))}
          </TableBody>
        </Table>
      </div>
      {byVolume && (
        <p data-testid="matrix-hint" className="mt-2 text-sm text-fg-secondary">
          {VOLUME_MATRIX_HINT}
        </p>
      )}
    </div>
  );
}
