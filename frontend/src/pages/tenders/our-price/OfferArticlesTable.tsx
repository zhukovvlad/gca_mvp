import { Fragment, useMemo, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Decimal, MoneyPair, OurPriceLine, OurPriceOffer, OurPriceOfferArticle } from "@/types/domain";

import { OfferTree } from "./OfferTree";
import { matchesFilter, type NoPriceMode, type OfferFilter } from "./offerFilter";
import { buildOfferTree } from "./offerTreeModel";
import { absDecimal, formatBelow, formatMoney, formatSigned, pick, type VatView } from "./money";
import {
  ARTICLES_FILTER_LABEL,
  FILTER_LABEL,
  FORK_COLUMN_LABEL,
  LEGEND_MISMATCH,
  NO_PRICE_FILTER_HINT,
  NO_PRICE_FILTER_LABEL,
  NO_PRICE_MODE_LABEL,
  OFFER_ARTICLES_TITLE,
  OFFER_COLUMN,
  OFFER_TOTAL_LABEL,
  WHY_BACK_BUTTON,
  WHY_BACK_TEXT,
} from "./ourPriceCopy";
import { articleKey } from "./ourPriceScreen";
import { pctSign, SIGN_TEXT_CLASS } from "./verdictModel";

export interface OfferArticlesTableProps {
  offer: OurPriceOffer;
  vat: VatView;
  filter: OfferFilter;
  /** Ключ статьи, раскрытой при входе (`?article=`): `work_category_id` либо `unallocated`. */
  initialOpen: string | null;
  rateClass: string;
  /** Подпись «ждёт решения администратора» — ссылка на карточку контекста (только `admin`). */
  canResolve?: boolean;
  onOpenLine: (positionItemId: number) => void;
  /** Вкладки-фильтры строк над таблицей: те же, что строки «Из чего состоит КП». */
  onFilter: (f: OfferFilter) => void;
  /** «Показать разбор ↑»: при фильтре «Не с чем сравнить» (только когда у участника есть итоги и разбор). */
  onShowWhy?: () => void;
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
  canResolve,
  onOpenLine,
  onFilter,
  onShowWhy,
}: OfferArticlesTableProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() =>
    initialOpen === null ? new Set() : new Set([initialOpen])
  );
  const [mode, setMode] = useState<NoPriceMode>("show");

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

  function renderTotal() {
    // Итоговая строка — все четыре суммы: «Статья целиком» и «Дороже / Ниже / Не с чем» — из итогов участника.
    const totals = offer.participants[0].totals;
    const mismatch = offer.total.unit_mismatch_lines;
    return (
      <TableRow data-testid="article-total" className="border-b-2 bg-surface-sunken font-semibold">
        <TableCell>{OFFER_TOTAL_LABEL}</TableCell>
        {headCells(offer.total, "total")}
        <TableCell />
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
    // «Только они» раскрывает все статьи, и корни без таких строк тоже: пустота подписана, а не спрятана.
    const expanded = mode === "only" || open.has(key);
    const defaultOpen = mode === "only" || initialOpen === key;
    const rootNode = rootNodes.get(key);
    return (
      <Fragment key={key}>
        <TableRow data-testid={`article-${key}`}>
          <TableCell className="min-w-48 whitespace-normal">
            <button
              type="button"
              data-testid={`article-toggle-${key}`}
              aria-expanded={expanded}
              className="flex items-center gap-1 text-left"
              onClick={() => toggle(key)}
            >
              {expanded ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
              {article.code !== null && <span className="font-mono text-xs text-fg-muted">{article.code}</span>}
              {article.title}
            </button>
          </TableCell>
          {headCells(article, key)}
          <TableCell>
            {scale !== null && (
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
          <TableCell data-testid={`art-above-${key}`} className="text-right tabular-nums text-delta-up">
            {aboveLines === 0 ? DASH : money(above, vat, formatSigned)}
          </TableCell>
          <TableCell data-testid={`art-below-${key}`} className="text-right tabular-nums text-delta-down">
            {belowLines === 0 ? DASH : money(below, vat, formatBelow)}
          </TableCell>
          <TableCell data-testid={`art-none-${key}`} className="text-right text-xs tabular-nums">
            {money(totals?.not_comparable.total ?? null, vat, (v) => formatMoney(v, ""))}
            {mismatch > 0 && <span className="block text-warning-text">⚠ {mismatch}</span>}
          </TableCell>
        </TableRow>
        {expanded && (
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
      <h2 className="text-base font-semibold leading-[1.35]">{OFFER_ARTICLES_TITLE}</h2>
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
        <Table className="min-w-[1180px]">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[26%] whitespace-normal">{OFFER_COLUMN.article}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">{OFFER_COLUMN.perSqm}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">{FORK_COLUMN_LABEL}</TableHead>
              <TableHead className="min-w-24 whitespace-normal text-right">{OFFER_COLUMN.whole}</TableHead>
              <TableHead className="whitespace-normal">{OFFER_COLUMN.bars}</TableHead>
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
    </section>
  );
}
