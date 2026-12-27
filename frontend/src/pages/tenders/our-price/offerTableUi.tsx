import type { ReactNode } from "react";
import { AlertTriangle, ArrowUpDown } from "lucide-react";

import { DiffTrack } from "@/components/ui-domain/DiffTrack";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { Decimal } from "@/types/domain";

import { formatMoney, formatPct, formatShort } from "./money";
import {
  otherUnitsCaption,
  SORT_MENU_ITEM,
  SORT_MENU_LABEL,
  sortCaption,
  TABLE_COLUMN,
  TABLE_GROUP_DIFFERENCE,
  TABLE_GROUP_UNIT,
  TABLE_NONE,
  trackText,
} from "./ourPriceCopy";
import { SortHead } from "./SortHead";
import { ariaSort, type SortState } from "./sorting";
import { verdictOf } from "./verdictModel";
import { COLUMNS, GROUP_EDGE, MENU_SORT_KEYS, type SortKey, toneClass } from "./offerTableModel";

export function Missing() {
  return <span className="text-fg-tertiary">{TABLE_NONE}</span>;
}

/** Сумма коротко, полная величина — в подсказке. */
export function ShortSum({ value, plus, sum }: { value: Decimal; plus?: boolean; sum?: boolean }) {
  return (
    <span title={formatMoney(value)}>
      {formatShort(value, { plus, sum })}
    </span>
  );
}

/** Отрезок «наша цена → КП»; без сравнения — пунктир вместо отрезка. */
export function Track({ pct, children }: { pct: string | null; children?: ReactNode }) {
  return (
    <>
      {pct === null ? (
        <div
          data-part="no-track"
          aria-hidden="true"
          className="h-[18px] min-w-[120px] bg-[repeating-linear-gradient(90deg,var(--border-default)_0_5px,transparent_5px_10px)] bg-[length:100%_2px] bg-[position:0_8px] bg-no-repeat max-[1340px]:min-w-24"
        />
      ) : (
        <DiffTrack pct={pct} text={trackText(formatPct(pct))} />
      )}
      {children}
    </>
  );
}

/** Процент со знаком и цветом вывода. */
export function Pct({ pct, neutral = false, strong = true }: { pct: string; neutral?: boolean; strong?: boolean }) {
  const { tone } = verdictOf(pct, null);
  return <span className={cn(strong && "font-medium", !neutral && toneClass(tone))}>{formatPct(pct)}</span>;
}

/** Строк статьи или раздела в других единицах. */
export function OtherUnits({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="mt-0.5 flex items-center justify-end gap-1 text-sm font-normal text-warning-text">
      <AlertTriangle className="size-3" aria-hidden="true" />
      {otherUnitsCaption(count)}
    </span>
  );
}

const HEAD = "h-auto px-[9px] py-[7px] align-bottom text-right text-sm leading-[1.3] font-medium whitespace-normal text-fg-secondary max-[1340px]:px-1.5";

export function OfferTableHead({
  sort,
  onSort,
  oursLabel = TABLE_COLUMN.ours,
  unitGroupLabel = TABLE_GROUP_UNIT,
  narrow = false,
}: {
  /** `null` — столбец не выбран: порядок задаёт дерево. */
  sort: SortState<SortKey> | null;
  onSort: (key: SortKey) => void;
  oursLabel?: string;
  unitGroupLabel?: string;
  /** Колонки `.opt` спрятаны: рядом стоит панель, и шапка групп считает на две меньше. */
  narrow?: boolean;
}) {
  // Без выбранной колонки стрелки нет: порядок дерева не совпадает ни с одной.
  const shown: SortState<SortKey | null> = sort ?? { key: null, dir: "desc" };
  const menuSort = MENU_SORT_KEYS.find((key) => key === shown.key);
  const column = (
    key: SortKey,
    label: string,
    className?: string,
    align: "left" | "right" = "right",
    after?: ReactNode
  ) => (
    <TableHead role="columnheader" key={key} aria-sort={ariaSort(shown, key)} className={cn(HEAD, align === "left" && "text-left", className)}>
      <SortHead
        label={label}
        sortKey={key}
        sort={shown}
        onSort={(picked) => picked !== null && onSort(picked)}
        align={align}
        className="h-auto cursor-pointer gap-1 rounded-sm px-0 py-0 text-sm font-medium whitespace-normal hover:bg-transparent hover:text-fg hover:underline dark:hover:bg-transparent"
      />
      {after}
    </TableHead>
  );
  const group = "h-auto border-b-0 px-[9px] pt-[7px] pb-0 text-sm font-semibold whitespace-normal text-fg max-[1340px]:px-1.5";
  return (
    <TableHeader role="rowgroup">
      <TableRow role="row" className="border-b-0 hover:bg-transparent">
        <TableHead role="columnheader" className={group} />
        <TableHead role="columnheader" className={group} />
        <TableHead role="columnheader" colSpan={4} className={cn(group, "text-right")}>
          {unitGroupLabel}
        </TableHead>
        <TableHead role="columnheader" colSpan={narrow ? 1 : 2} className={cn(group, GROUP_EDGE, "text-left")}>
          {TABLE_GROUP_DIFFERENCE}
        </TableHead>
        <TableHead role="columnheader" className={cn(group, "opt")} />
      </TableRow>
      <TableRow role="row" className="hover:bg-transparent">
        {column(
          "work",
          TABLE_COLUMN.work,
          undefined,
          "left",
          <>
            {/* Высота кнопки не больше строки заголовка: без выбранной сортировки шапка та же. */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="ml-1 size-[18px] align-bottom text-fg-secondary"
                    aria-label={SORT_MENU_LABEL}
                  />
                }
              >
                <ArrowUpDown aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-auto min-w-56">
                <DropdownMenuRadioGroup value={menuSort ?? null}>
                  {MENU_SORT_KEYS.map((key) => (
                    // Щелчок, а не смена значения: повторный выбор того же пункта меняет направление.
                    <DropdownMenuRadioItem key={key} value={key} closeOnClick onClick={() => onSort(key)}>
                      {SORT_MENU_ITEM[key]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {menuSort !== undefined && (
              <span data-testid="sort-caption" className="block text-xs font-normal">
                {sortCaption(menuSort, shown.dir)}
              </span>
            )}
          </>
        )}
        {column("sum", TABLE_COLUMN.sum)}
        {column("kp", TABLE_COLUMN.kp)}
        {column("ours", oursLabel)}
        <TableHead role="columnheader" className={cn(HEAD, "text-left")}>
          <span className="block pl-[17%]">{TABLE_COLUMN.track}</span>
        </TableHead>
        {column("to_ours", TABLE_COLUMN.diff)}
        {column("above", TABLE_COLUMN.above, GROUP_EDGE)}
        {column("below", TABLE_COLUMN.below, "opt")}
        {column("none", TABLE_COLUMN.none, "opt")}
      </TableRow>
    </TableHeader>
  );
}

/** Строка на всю ширину таблицы: подпись «ничего нет», раскрытие раздела. */
export function WideRow({
  children,
  testId,
  className,
}: {
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={COLUMNS} data-testid={testId} className={cn("p-0 whitespace-normal", className)}>
        {children}
      </TableCell>
    </TableRow>
  );
}
