import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type {
  Decimal,
  OurPriceCell,
  OurPriceFork,
  OurPriceParticipant,
  OurPriceRound,
  OurPriceRoundArticle,
} from "@/types/domain";

import { formatMoney, formatSigned, pick, type VatView } from "./money";
import {
  ARTICLE_COLUMN_LABEL,
  ARTICLES_TITLE,
  EMPTY_REASON_LABEL,
  emptyReasonOf,
  FORK_COLUMN_LABEL,
  LEGEND_BEST,
  LEGEND_CHEAP,
  LEGEND_DEAR,
  LEGEND_MISMATCH,
  MATRIX_HINT,
  VAT_MIXED_RATES_LABEL,
  VAT_NET_LABEL,
  VAT_UNKNOWN_LABEL,
  vatShownLabel,
  UNALLOCATED_ARTICLE,
  VOLUME_MATRIX_HINT,
  VOLUME_MATRIX_TITLE,
  VOLUME_TOTAL_LABEL,
} from "./ourPriceCopy";
import { SortHead } from "./SortHead";
import { ariaSort, compareNullable, nextSort, type SortDir, type SortState } from "./sorting";
import { pctSign, SIGN_TEXT_CLASS } from "./verdictModel";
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
}

/** Ключ сортировки: статья, вилка класса либо участник (`offer_id`). */
type SortKey = "article" | "fork" | number;

type Tone = "dear" | "cheap";

const TONE_CLASS: Record<Tone, string> = {
  dear: "bg-delta-up-soft text-delta-up",
  cheap: "bg-delta-down-soft text-delta-down",
};

function compareOrder(a: number | null, b: number | null, dir: SortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
}

/**
 * Окраска ячейки: выше `max` вилки наших договоров класса — `dear`, ниже `min` —
 * `cheap`. Сравнение по нетто, в любом виде показа: ось сравнения не меняется от
 * переключателя НДС (спека 4а §2.9).
 */
function toneOf(perSqmNet: Decimal | null, fork: OurPriceFork | null): Tone | null {
  if (perSqmNet === null || fork === null) return null;
  if (compareDecimalStrings(perSqmNet, fork.max.net) === 1) return "dear";
  if (compareDecimalStrings(perSqmNet, fork.min.net) === -1) return "cheap";
  return null;
}

/** ₽/м² ячейки, которую печатают: при оценке по объёмам неположительная сумма — прочерк. */
function printedPerSqm(cell: OurPriceCell | undefined, byVolume: boolean) {
  const perSqm = cell?.per_sqm ?? null;
  return perSqm !== null && byVolume && pctSign(perSqm.net) <= 0 ? null : perSqm;
}

/**
 * Подпись ставки участника под его заголовком колонки: участник без базы — «база НДС неизвестна»
 * в любом режиме; при единой ставке — она (эхо ответа), иначе ставка КП.
 */
function participantVatCaption(
  participant: OurPriceParticipant,
  view: VatView,
  singleRate: string | null
): string {
  if (participant.vat_rate === null) return VAT_UNKNOWN_LABEL;
  if (view === "net") return VAT_NET_LABEL;
  return vatShownLabel(singleRate ?? participant.vat_rate);
}

function forkCaption(round: OurPriceRound, view: VatView, singleRate: string | null): string {
  if (view === "net") return VAT_NET_LABEL;
  const rate = singleRate ?? round.history.shown_rate;
  return rate === null ? VAT_MIXED_RATES_LABEL : vatShownLabel(rate);
}

/** Вилка общей колонки: `shown` при единой ставке или при одной ставке участников, иначе нетто. */
function forkView(round: OurPriceRound, view: VatView, singleRate: string | null): VatView {
  return view === "shown" && (singleRate !== null || round.history.shown_rate !== null) ? "shown" : "net";
}

/**
 * Таблица «статьи × участники» экрана этапа (спека 4а §2.13): первая строка —
 * «Итого», дальше статьи по номеру классификатора; колонка вилки наших договоров
 * класса и по колонке на участника. Цену и сумму «целиком» выбирает `pick` — ни
 * одной арифметики над деньгами. При оценке по объёмам колонки вилки и фона нет,
 * под ценой — отклонение сравнимых работ и доля сравнённого.
 */
export function ArticlesMatrix({ round, view, singleRate = null, offerHref }: ArticlesMatrixProps) {
  const [sort, setSort] = useState<SortState<SortKey>>({ key: "article", dir: "asc" });

  const byVolume = round.tender.price_basis === "volume";

  function onSort(key: SortKey) {
    setSort((prev) => nextSort(prev, key));
  }

  const rows = useMemo(() => {
    const { dir, key } = sort;
    const cellNet = (article: OurPriceRoundArticle, offerId: number) =>
      printedPerSqm(article.cells.find((c) => c.offer_id === offerId), byVolume)?.net ?? null;
    return [...round.articles].sort((a, b) => {
      let result: number;
      if (key === "fork") {
        result = compareNullable(
          a.ours_class_per_sqm?.min.net ?? null,
          b.ours_class_per_sqm?.min.net ?? null,
          dir
        );
      } else if (typeof key === "number") {
        result = compareNullable(cellNet(a, key), cellNet(b, key), dir);
      } else {
        result = compareOrder(a.sort_order, b.sort_order, dir);
      }
      return result !== 0 ? result : compareOrder(a.sort_order, b.sort_order, "asc");
    });
  }, [round.articles, sort, byVolume]);

  const fView = forkView(round, view, singleRate);

  function renderCell(article: OurPriceRoundArticle, rowKey: string, participant: OurPriceParticipant) {
    const cell: OurPriceCell | undefined = article.cells.find((c) => c.offer_id === participant.offer_id);
    const perSqm = printedPerSqm(cell, byVolume);
    const value = pick(perSqm, view);
    const verdict = byVolume ? (cell?.volume_verdict ?? null) : null;
    const deviation = verdict === null ? null : volumeDeviation(verdict);
    const testId = `cell-${rowKey}-${participant.offer_id}`;
    if (cell === undefined || (value === null && deviation === null)) {
      const reason = emptyReasonOf(participant);
      return (
        <TableCell
          key={participant.offer_id}
          data-testid={testId}
          data-reason={reason ?? undefined}
          title={reason === null ? undefined : EMPTY_REASON_LABEL[reason]}
          className="text-right text-fg-tertiary"
        >
          —
        </TableCell>
      );
    }
    const tone = byVolume ? null : toneOf(cell.per_sqm?.net ?? null, article.ours_class_per_sqm);
    const cheapestNet = article.cells.reduce<Decimal | null>((best, c) => {
      const net = printedPerSqm(c, byVolume)?.net ?? null;
      if (net === null) return best;
      return best === null || compareDecimalStrings(net, best) === -1 ? net : best;
    }, null);
    const cheapest =
      perSqm !== null && cheapestNet !== null && compareDecimalStrings(perSqm.net, cheapestNet) === 0;
    const whole = pick(cell.whole, view);
    return (
      <TableCell
        key={participant.offer_id}
        data-testid={testId}
        data-tone={tone ?? undefined}
        data-cheapest={cheapest ? "true" : undefined}
        className={cn("p-0 text-right", tone !== null && TONE_CLASS[tone])}
      >
        <Link
          to={offerHref(
            participant.offer_id,
            rowKey === "total" ? null : (article.work_category_id ?? UNALLOCATED_ARTICLE)
          )}
          className="block px-2 py-1.5 hover:outline hover:outline-2 hover:-outline-offset-2 hover:outline-border"
        >
          <span
            className={cn(
              "tabular-nums",
              cheapest && "underline decoration-2 underline-offset-4"
            )}
          >
            {value === null ? "—" : formatMoney(value, "")}
          </span>
          {deviation !== null && (
            <span
              data-testid={`${testId}-volume`}
              className={cn(
                "block text-xs whitespace-nowrap tabular-nums",
                deviation.sign === 0 ? "text-fg-secondary" : SIGN_TEXT_CLASS[deviation.sign]
              )}
            >
              {deviation.text}
            </span>
          )}
          {deviation?.compared != null && (
            <span className="block text-xs whitespace-nowrap text-fg-tertiary tabular-nums">{deviation.compared}</span>
          )}
          <span className="block whitespace-normal tabular-nums text-xs text-fg-secondary">
            {whole !== null && formatSigned(whole)}
            {cell.unit_mismatch_lines > 0 && (
              <span className="text-warning-text">
                {whole !== null && " · "}⚠ {cell.unit_mismatch_lines}
              </span>
            )}
          </span>
        </Link>
      </TableCell>
    );
  }

  function renderRow(article: OurPriceRoundArticle, rowKey: string, isTotal: boolean) {
    const fork = article.ours_class_per_sqm;
    const min = pick(fork?.min ?? null, fView);
    const max = pick(fork?.max ?? null, fView);
    return (
      <TableRow
        key={rowKey}
        data-testid={`row-${rowKey}`}
        className={isTotal ? "border-b-2 bg-surface-sunken font-semibold" : undefined}
      >
        <TableCell
          className={cn(
            "sticky left-0 z-10 w-64 min-w-48 whitespace-normal",
            isTotal ? "bg-surface-sunken" : "bg-surface"
          )}
        >
          {article.code !== null && (
            <span className="mr-1 font-mono text-xs text-fg-tertiary">{article.code}</span>
          )}
          {isTotal && byVolume ? VOLUME_TOTAL_LABEL : article.title}
        </TableCell>
        {!byVolume && (
          <TableCell data-testid={`fork-${rowKey}`} className="text-right tabular-nums">
            {min !== null && max !== null ? `${formatMoney(min, "")} – ${formatMoney(max, "")}` : "—"}
          </TableCell>
        )}
        {round.participants.map((participant) => renderCell(article, rowKey, participant))}
      </TableRow>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{byVolume ? VOLUME_MATRIX_TITLE : ARTICLES_TITLE}</CardTitle>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary">
          {!byVolume && (
            <>
              <span className="rounded-md bg-delta-up-soft px-1.5 text-delta-up">{LEGEND_DEAR}</span>
              <span className="rounded-md bg-delta-down-soft px-1.5 text-delta-down">{LEGEND_CHEAP}</span>
            </>
          )}
          <span>{LEGEND_BEST}</span>
          <span>{LEGEND_MISMATCH}</span>
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead aria-sort={ariaSort(sort, "article")} className="sticky left-0 z-10 bg-surface">
                <SortHead
                  label={ARTICLE_COLUMN_LABEL}
                  sortKey="article"
                  sort={sort}
                  onSort={onSort}
                />
              </TableHead>
              {!byVolume && (
                <TableHead data-testid="fork-head" aria-sort={ariaSort(sort, "fork")} className="text-right">
                  <SortHead label={FORK_COLUMN_LABEL} sortKey="fork" sort={sort} onSort={onSort} align="right" />
                  <span className="block text-xs font-normal text-fg-secondary">
                    {forkCaption(round, view, singleRate)}
                  </span>
                </TableHead>
              )}
              {round.participants.map((participant) => (
                <TableHead
                  key={participant.offer_id}
                  data-testid={`col-${participant.offer_id}`}
                  aria-sort={ariaSort(sort, participant.offer_id)}
                  className="text-right"
                >
                  <SortHead
                    label={participant.contractor.title}
                    sortKey={participant.offer_id}
                    sort={sort}
                    onSort={onSort}
                    align="right"
                  />
                  <span className="block text-xs font-normal text-fg-secondary">
                    {participantVatCaption(participant, view, singleRate)}
                  </span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {renderRow(round.total, "total", true)}
            {rows.map((article) => renderRow(article, String(article.work_category_id), false))}
          </TableBody>
        </Table>
        <p data-testid="matrix-hint" className="mt-2 text-xs text-fg-secondary">
          {byVolume ? VOLUME_MATRIX_HINT : MATRIX_HINT}
        </p>
      </CardContent>
    </Card>
  );
}
