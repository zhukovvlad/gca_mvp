import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TableHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";

import type { ListSort, SortDir } from "./listSelection";
import { SORT_ASC, SORT_DESC } from "./workPricesCopy";

/**
 * Заголовок сортируемого столбца (образец — `SortHead` в UDP): подпись и значок открывают меню
 * «По возрастанию / По убыванию». Активный столбец — акцентный значок, яркий текст и `aria-sort` на `th`.
 */
export function SortHead({
  sortKey,
  active,
  dir,
  onSort,
  className,
  children,
}: {
  sortKey: ListSort;
  /** Ключ порядка, который сейчас выбран в адресе. */
  active: ListSort;
  dir: SortDir;
  onSort: (key: ListSort, dir: SortDir) => void;
  className?: string;
  children: ReactNode;
}) {
  const isActive = active === sortKey;
  return (
    <TableHead
      className={className}
      aria-sort={isActive ? (dir === "asc" ? "ascending" : "descending") : undefined}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          type="button"
          className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded px-1 -ml-1 select-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:outline-none",
            isActive && "text-fg"
          )}
        >
          {children}
          <ChevronsUpDown size={14} className={isActive ? "text-accent" : "text-fg-muted"} aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={4} className="w-auto min-w-40 whitespace-nowrap">
          <DropdownMenuItem className="flex items-center gap-2" onClick={() => onSort(sortKey, "asc")}>
            <ArrowUp size={13} className="text-fg-tertiary" aria-hidden />
            {SORT_ASC}
          </DropdownMenuItem>
          <DropdownMenuItem className="flex items-center gap-2" onClick={() => onSort(sortKey, "desc")}>
            <ArrowDown size={13} className="text-fg-tertiary" aria-hidden />
            {SORT_DESC}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </TableHead>
  );
}
