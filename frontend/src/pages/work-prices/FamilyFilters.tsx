import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SEGMENTED_GROUP_CLASS,
  SEGMENTED_ITEM_ACTIVE_CLASS,
  SEGMENTED_ITEM_CLASS,
} from "@/components/ui-domain/controlStyles";
import { cn } from "@/lib/utils";
import type { WorkPricesCategoryOption, WorkPricesUnitOption } from "@/types/domain";

import { type ListSort, SORT_LINES_KEY, SORT_SPREAD_KEY, unitParam } from "./listSelection";

import {
  CATEGORY_ALL,
  CATEGORY_LABEL,
  SEARCH_LABEL,
  SEARCH_PLACEHOLDER,
  SORT_LABEL,
  SORT_LINES,
  SORT_SPREAD,
  UNIT_ALL,
  UNIT_LABEL,
} from "./workPricesCopy";

function Segment({
  label,
  count,
  pressed,
  onClick,
}: {
  label: string;
  count?: number;
  pressed: boolean;
  onClick: () => void;
}) {
  const text = count === undefined ? label : `${label} ${count}`;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={pressed}
      data-label={text}
      className={cn(SEGMENTED_ITEM_CLASS, pressed && SEGMENTED_ITEM_ACTIVE_CLASS)}
      onClick={onClick}
    >
      {label}
      {count !== undefined && <span className="ml-1 font-normal opacity-70">{count}</span>}
    </Button>
  );
}

/**
 * Фильтры списка (дизайн §6.2): поиск по словам, категория, единица и порядок. Выбор живёт в адресе —
 * страница передаёт значения и обработчики; здесь только вид.
 */
export function FamilyFilters({
  search,
  onSearch,
  categories,
  category,
  onCategory,
  units,
  unit,
  onUnit,
  sort,
  onSort,
}: {
  search: string;
  onSearch: (value: string) => void;
  categories: WorkPricesCategoryOption[];
  /** Выбранная категория (`category_id`); `null` — все. */
  category: number | null;
  onCategory: (id: number | null) => void;
  units: WorkPricesUnitOption[];
  /** Выбранная единица (номер строкой или `other`); `null` — любая. */
  unit: string | null;
  onUnit: (value: string | null) => void;
  sort: ListSort;
  onSort: (sort: ListSort) => void;
}) {
  const unitOptions = units
    .map((option) => ({ option, value: unitParam(option) }))
    .filter(
      (entry): entry is { option: WorkPricesUnitOption; value: string } =>
        entry.value !== null && (entry.option.families > 0 || entry.value === unit)
    );
  const unitTotal = units.reduce((sum, option) => sum + option.families, 0);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="relative block max-w-[620px] min-w-[260px] flex-[1_1_420px]">
        <span className="sr-only">{SEARCH_LABEL}</span>
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-tertiary"
          aria-hidden
        />
        <Input
          type="search"
          value={search}
          maxLength={100}
          autoComplete="off"
          placeholder={SEARCH_PLACEHOLDER}
          onChange={(event) => onSearch(event.target.value)}
          className="h-10 bg-surface pr-3.5 pl-9 text-sm dark:bg-surface"
        />
      </label>
      <div role="group" aria-label={CATEGORY_LABEL} className={SEGMENTED_GROUP_CLASS}>
        <Segment label={CATEGORY_ALL} pressed={category === null} onClick={() => onCategory(null)} />
        {categories
          .filter((c) => c.category_id !== null && (c.families > 0 || c.category_id === category))
          .map((c) => (
            <Segment
              key={c.category_id}
              label={c.title}
              pressed={category === c.category_id}
              onClick={() => onCategory(c.category_id)}
            />
          ))}
      </div>
      <div role="group" aria-label={UNIT_LABEL} className={SEGMENTED_GROUP_CLASS}>
        <Segment label={UNIT_ALL} count={unitTotal} pressed={unit === null} onClick={() => onUnit(null)} />
        {unitOptions.map(({ option, value }) => (
          <Segment
            key={value}
            label={option.title}
            count={option.families}
            pressed={unit === value}
            onClick={() => onUnit(value)}
          />
        ))}
      </div>
      <div role="group" aria-label={SORT_LABEL} className={cn(SEGMENTED_GROUP_CLASS, "ml-auto")}>
        <Segment label={SORT_LINES} pressed={sort === SORT_LINES_KEY} onClick={() => onSort(SORT_LINES_KEY)} />
        <Segment label={SORT_SPREAD} pressed={sort === SORT_SPREAD_KEY} onClick={() => onSort(SORT_SPREAD_KEY)} />
      </div>
    </div>
  );
}
