import { Link, useNavigate } from "react-router-dom";

import { TableCell, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import type { WorkPriceFamilyRow, WorkPriceTypeKey, WorkPriceTypeStats } from "@/types/domain";

import { ContractsAroundMedian } from "./ContractsAroundMedian";
import { highlight } from "./highlight";
import { periodLabel, rub } from "./workPriceFormat";
import { MATCH_LINE_PREFIX, NO_UNIT, RANGE_HINT, typeSwatchTitle } from "./workPricesCopy";
import { workTypeColor } from "./workTypeColor";

const MATCH_TITLE_LIMIT = 110;

function shortTitle(title: string): string {
  return title.length > MATCH_TITLE_LIMIT ? `${title.slice(0, MATCH_TITLE_LIMIT)}…` : title;
}

/** Цена вида в ячейке: обычная цена, а без неё — вилка строк «от – до» (равные края — одно число). */
function TypePrice({ stats }: { stats: WorkPriceTypeStats }) {
  if (stats.usual !== null) return <span className="tabular-nums">{rub(stats.usual)}</span>;
  const single = compareDecimalStrings(stats.low, stats.high) === 0;
  return (
    <span className="text-xs text-fg-secondary tabular-nums" title={RANGE_HINT} data-testid="price-range">
      {single ? rub(stats.low) : `${rub(stats.low)}–${rub(stats.high)}`}
    </span>
  );
}

/**
 * Строка списка семей (дизайн §6.2). Цены — по видам: у вида с обычной ценой она, иначе вилка; метки вида
 * нет, если вид в семье один, и есть у каждой строки цены, если видов несколько. Переход — по названию
 * (ссылка) и по строке; адрес перехода собирает страница.
 */
export function FamilyRow({
  row,
  unitSymbol,
  categoryTitle,
  typeOrder,
  words,
  to,
}: {
  row: WorkPriceFamilyRow;
  unitSymbol: string | null;
  /** Название категории, если её стоит назвать под семьёй (не «Работа»). */
  categoryTitle: string | null;
  typeOrder: readonly WorkPriceTypeKey[];
  words: string[];
  to: string;
}) {
  const navigate = useNavigate();
  const many = row.types.length > 1;
  return (
    <TableRow
      data-testid="family-row"
      className="cursor-pointer border-0 hover:bg-surface-hover"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a")) return;
        navigate(to);
      }}
    >
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 align-top whitespace-normal">
        <Link
          to={to}
          className="font-medium text-accent-text underline decoration-accent-border underline-offset-[3px] dark:text-accent"
        >
          {highlight(row.title, words)}
        </Link>
        {row.match?.kind === "line" && (
          <span data-testid="match-line" className="mt-0.5 block text-xs text-fg-secondary">
            {MATCH_LINE_PREFIX}«{highlight(shortTitle(row.match.title), words)}»
          </span>
        )}
        {categoryTitle !== null && <span className="mt-0.5 block text-xs text-fg-tertiary">{categoryTitle}</span>}
      </TableCell>
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 align-top">{unitSymbol ?? NO_UNIT}</TableCell>
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 text-right align-top tabular-nums">{row.contracts}</TableCell>
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 text-right align-top tabular-nums">
        {row.lines.toLocaleString("ru-RU")}
      </TableCell>
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 align-top">
        {row.types.map((stats) => (
          <div
            key={String(stats.work_type_id)}
            data-testid="family-price"
            className="flex items-center justify-end gap-1.5 leading-[1.45] whitespace-nowrap"
          >
            {many && (
              <span
                data-testid="type-label"
                title={typeSwatchTitle(stats.title, stats.contracts)}
                className="inline-block size-[7px] rounded-full"
                style={{ background: workTypeColor(stats.work_type_id, typeOrder) }}
              >
                <span className="sr-only">{stats.title}</span>
              </span>
            )}
            <TypePrice stats={stats} />
          </div>
        ))}
      </TableCell>
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 align-top">
        <ContractsAroundMedian row={row} typeOrder={typeOrder} />
      </TableCell>
      <TableCell className="border-b border-border-subtle px-3.5 py-2.5 align-top text-fg-secondary whitespace-nowrap">
        {periodLabel(row.period)}
      </TableCell>
    </TableRow>
  );
}
