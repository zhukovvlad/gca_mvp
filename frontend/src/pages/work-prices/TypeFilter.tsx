import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { WorkPriceCardFilters, WorkPriceFilterOption, WorkPriceTypeKey } from "@/types/domain";

import { count } from "./workPriceFormat";
import {
  contractsWord,
  FILTER_CLASS,
  FILTER_CLASS_ALL,
  FILTER_NO_LINES,
  FILTER_PERIOD,
  FILTER_PERIOD_ALL,
  FILTER_PERIOD_FROM,
  FILTER_PERIOD_TO,
  FILTER_TYPE_OFF,
  FILTER_TYPE_OFF_HINT,
  FILTER_TYPES,
  FILTER_TYPES_ALL,
  FILTER_TYPES_HINT,
  FILTER_ZONE,
  FILTER_ZONE_ALL,
  linesWord,
} from "./workPricesCopy";
import { workTypeColor } from "./workTypeColor";
import { monthLabel } from "./workPriceFormat";

const PILL =
  "inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-full border py-0 pr-[11px] pl-3 text-xs font-medium whitespace-nowrap " +
  "aria-expanded:border-border-strong aria-expanded:shadow-[var(--shadow-focus)]";
const PILL_PLAIN = "border-border-default bg-surface text-fg hover:border-border-strong";
const PILL_SET = "border-accent-border bg-accent-soft text-fg";

function FilterPill({
  name,
  value,
  set,
  testId,
  children,
}: {
  name: string;
  value: string;
  /** Выбор отличается от умолчания: пилюля подсвечена. */
  set: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger className={cn(PILL, set ? PILL_SET : PILL_PLAIN)} data-testid={testId}>
        <span className="font-normal text-fg-secondary">{name}</span> {value}
        <ChevronDown className="size-2.5 text-fg-tertiary" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={12}
        data-testid={`${testId}-menu`}
        className="w-auto min-w-60 gap-0 rounded-lg bg-surface p-1.5"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

const OPTION =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-surface-hover " +
  "aria-selected:font-medium aria-selected:bg-accent-soft";

function OptionRow({
  selected,
  onClick,
  label,
  note,
}: {
  selected: boolean;
  onClick: () => void;
  label: string;
  note?: string;
}) {
  return (
    <button type="button" role="option" aria-selected={selected} className={OPTION} onClick={onClick}>
      {label}
      {note !== undefined && <span className="ml-auto pl-4 text-xs font-normal text-fg-tertiary">{note}</span>}
    </button>
  );
}

/** Ключ вида для адреса: номер вида или `none`. */
const typeToken = (key: WorkPriceTypeKey): string => String(key);

/**
 * Вид договора (дизайн §6.3): все виды справочника, у каждого число договоров в семье; вид без договоров
 * показан, но выключен. Без `work_types` в адресе выбраны все виды с договорами. Последний выбранный вид снять
 * нельзя: пустой выбор сервер понимает как «все виды, каждый отдельно».
 */
export function TypeFilter({
  options,
  selected,
  typeOrder,
  onChange,
}: {
  options: WorkPriceFilterOption<WorkPriceTypeKey>[];
  /** Выбранные виды из адреса (`work_types`); `null` — не задан, действуют все виды с договорами. */
  selected: string | null;
  typeOrder: readonly WorkPriceTypeKey[];
  /** Новый выбор строкой для адреса; `null` — снять ключ (все виды). */
  onChange: (value: string | null) => void;
}) {
  const withContracts = options.filter((o) => o.count > 0);
  const chosen = new Set(selected === null ? withContracts.map((o) => typeToken(o.key)) : selected.split(","));
  const effective = options.filter((o) => chosen.has(typeToken(o.key)));
  const all = withContracts.every((o) => chosen.has(typeToken(o.key)));
  const label = all ? FILTER_TYPES_ALL : effective.map((o) => o.title.toLowerCase()).join(", ");

  function toggle(option: WorkPriceFilterOption<WorkPriceTypeKey>) {
    const token = typeToken(option.key);
    const next = new Set(chosen);
    if (next.has(token)) {
      if (next.size === 1) return;
      next.delete(token);
    } else next.add(token);
    const ordered = options.filter((o) => next.has(typeToken(o.key))).map((o) => typeToken(o.key));
    const everything = withContracts.every((o) => next.has(typeToken(o.key))) && ordered.length === withContracts.length;
    onChange(everything ? null : ordered.join(","));
  }

  return (
    <FilterPill name={FILTER_TYPES} value={label} set={!all} testId="filter-types">
      <div role="group" aria-label={FILTER_TYPES}>
        {options.map((option) => {
          const off = option.count === 0;
          return (
            <label
              key={typeToken(option.key)}
              title={off ? FILTER_TYPE_OFF_HINT : undefined}
              className={cn(
                "flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px]",
                off ? "cursor-default text-fg-tertiary" : "cursor-pointer hover:bg-surface-hover"
              )}
            >
              <Checkbox
                checked={!off && chosen.has(typeToken(option.key))}
                disabled={off}
                onCheckedChange={() => toggle(option)}
              />
              <span
                aria-hidden
                className="size-2.5 flex-none rounded-full"
                style={{ background: off ? "var(--work-deemph)" : workTypeColor(option.key, typeOrder) }}
              />
              {option.title}
              <span className="ml-auto pl-4 text-xs text-fg-tertiary">
                {off ? FILTER_TYPE_OFF : `${option.count} ${contractsWord(option.count)}`}
              </span>
            </label>
          );
        })}
      </div>
      <div className="my-1 h-px bg-border-subtle" />
      <p className="px-2 py-1.5 text-xs text-fg-secondary">{FILTER_TYPES_HINT}</p>
    </FilterPill>
  );
}

function linesNote(n: number): string {
  return n === 0 ? FILTER_NO_LINES : `${count(n)} ${linesWord(n)}`;
}

/** Фильтры карточки: вид договора, зона, класс объекта и период (дизайн §6.3). Выбор живёт в адресе. */
export function CardFilterBar({
  filters,
  typeOrder,
  workTypes,
  zone,
  rateClass,
  periodFrom,
  periodTo,
  onWorkTypes,
  onZone,
  onRateClass,
  onPeriod,
}: {
  filters: WorkPriceCardFilters;
  typeOrder: readonly WorkPriceTypeKey[];
  workTypes: string | null;
  zone: string | null;
  rateClass: number | null;
  periodFrom: string | null;
  periodTo: string | null;
  onWorkTypes: (value: string | null) => void;
  onZone: (value: string | null) => void;
  onRateClass: (value: number | null) => void;
  onPeriod: (from: string | null, to: string | null) => void;
}) {
  const zoneTitle = filters.zones.find((z) => z.key === zone)?.title;
  const classTitle = filters.rate_classes.find((c) => c.key === rateClass)?.title;
  const periodSet = periodFrom !== null || periodTo !== null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TypeFilter options={filters.work_types} selected={workTypes} typeOrder={typeOrder} onChange={onWorkTypes} />
      <FilterPill name={FILTER_ZONE} value={zoneTitle ?? FILTER_ZONE_ALL} set={zone !== null} testId="filter-zone">
        <div role="listbox" aria-label={FILTER_ZONE}>
          <OptionRow selected={zone === null} label={FILTER_ZONE_ALL} onClick={() => onZone(null)} />
          {filters.zones.map((option) => (
            <OptionRow
              key={option.key}
              selected={zone === option.key}
              label={option.title}
              note={linesNote(option.count)}
              onClick={() => onZone(option.key)}
            />
          ))}
        </div>
      </FilterPill>
      <FilterPill
        name={FILTER_CLASS}
        value={classTitle ?? FILTER_CLASS_ALL}
        set={rateClass !== null}
        testId="filter-class"
      >
        <div role="listbox" aria-label={FILTER_CLASS}>
          <OptionRow selected={rateClass === null} label={FILTER_CLASS_ALL} onClick={() => onRateClass(null)} />
          {filters.rate_classes.map((option) => (
            <OptionRow
              key={option.key}
              selected={rateClass === option.key}
              label={option.title}
              note={linesNote(option.count)}
              onClick={() => onRateClass(option.key)}
            />
          ))}
        </div>
      </FilterPill>
      <FilterPill
        name={FILTER_PERIOD}
        value={periodSet ? `${monthLabel(periodFrom)} – ${monthLabel(periodTo)}` : FILTER_PERIOD_ALL}
        set={periodSet}
        testId="filter-period"
      >
        <div className="flex flex-col gap-2 p-2">
          <label className="flex flex-col gap-1 text-xs text-fg-secondary">
            {FILTER_PERIOD_FROM}
            <Input
              type="month"
              value={periodFrom ?? ""}
              min={filters.period.from ?? undefined}
              max={filters.period.to ?? undefined}
              onChange={(event) => onPeriod(event.target.value === "" ? null : event.target.value, periodTo)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-secondary">
            {FILTER_PERIOD_TO}
            <Input
              type="month"
              value={periodTo ?? ""}
              min={filters.period.from ?? undefined}
              max={filters.period.to ?? undefined}
              onChange={(event) => onPeriod(periodFrom, event.target.value === "" ? null : event.target.value)}
            />
          </label>
        </div>
      </FilterPill>
    </div>
  );
}
