import { Fragment, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Pencil } from "lucide-react";
import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import type { Decimal, OurPriceLine } from "@/types/domain";

import {
  absDecimal,
  comparedKpPrice,
  comparedUnit,
  formatMoney,
  formatSigned,
  formatUnitPrice,
  pick,
  type VatView,
} from "./money";
import {
  agreedCaption,
  ALL_CLASSES_LABEL,
  contractsShort,
  EMPTY_LINES_LABEL,
  LINE_COLUMN,
  lineStateLabel,
  lumpCaption,
  RUNG_LEVEL_LABEL,
  RUNG_MANUAL_INACTIVE_TAG,
  RUNG_MANUAL_TAG,
  SECTION_REFERENCE_COLUMN,
  TARGET_MARK,
  TREE_RESTORE_LABEL,
  workRungCaption,
} from "./ourPriceCopy";
import { LineParamsCell } from "./LineParamsCell";
import { LineStateMark } from "./LineStateText";
import { ContextTag, ReasonTag, SourceMark, TargetMark, type TargetKind } from "./OfferMarks";
import { SortHead } from "./SortHead";
import { ariaSort, compareNullable, nextSort, type SortDir, type SortState } from "./sorting";

/** Строка дерева: уровень (рисует вызывающий на всю ширину таблицы) или строка КП на глубине `depth`. */
export type LayoutEntry =
  | { kind: "group"; key: string; render: (colSpan: number) => ReactNode }
  | { kind: "line"; line: OurPriceLine; depth: number };

/** Раскладка таблицы деревом; пока пользователь не выбрал столбец сортировки, строки идут по ней. */
export interface LineLayout {
  entries: LayoutEntry[];
  /** Путь из статей и разделов под названием строки (`position_item_id` → текст) в плоском, отсортированном списке. */
  paths: ReadonlyMap<number, string>;
}

export interface OfferLinesTableProps {
  lines: OurPriceLine[];
  layout?: LineLayout;
  vat: VatView;
  /** Название класса объекта: подпись ступени «… · класс · N дог.». */
  rateClass: string;
  /** Подпись «ждёт решения администратора» — ссылка на карточку контекста (только `admin`). */
  canResolve?: boolean;
  onOpenLine: (positionItemId: number) => void;
  /** Строки сравнённого раздела: суммы отклонений серые и подписаны «для справки»; метки и полосы цветные. */
  reference?: boolean;
}

type SortKey = "work" | "unit" | "quantity" | "kp" | "fork" | "ours" | "to_ours";

function compareText(a: string | null, b: string | null, dir: SortDir): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const result = a.localeCompare(b, "ru");
  return dir === "asc" ? result : -result;
}

/** Значение сортировки по колонке; для денег — тот вид, что на экране. */
function decimalOf(line: OurPriceLine, key: SortKey, vat: VatView): Decimal | null {
  switch (key) {
    case "quantity":
      return line.quantity;
    case "kp":
      return comparedKpPrice(line, vat);
    case "fork":
      return pick(line.range?.min ?? null, vat);
    case "ours":
      return pick(line.lowest?.value ?? null, vat);
    case "to_ours": {
      const value = pick(line.to_lowest, vat);
      return value === null ? null : absDecimal(value);
    }
    default:
      return null;
  }
}

function compareLines(a: OurPriceLine, b: OurPriceLine, sort: SortState<SortKey>, vat: VatView): number {
  if (sort.key === "work") return compareText(a.title, b.title, sort.dir);
  if (sort.key === "unit") return compareText(a.unit, b.unit, sort.dir);
  return compareNullable(decimalOf(a, sort.key, vat), decimalOf(b, sort.key, vat), sort.dir);
}

/** Подпись ступени «вариант · Класс 2 · 3 дог.» теговыми кусками; у строки без ступени пусто. */
function rungParts(line: OurPriceLine, rateClass: string): string[] {
  // Работа на лестнице аналогов: ступень §2.8 и число аналогов, класс объекта в подписи не нужен.
  if (line.work_rung !== null) {
    const caption = workRungCaption(line);
    return caption === null ? [] : caption.split(" · ");
  }
  const rung = line.rung;
  if (rung === null) return [];
  const contracts = line.rungs.find((r) => r.level === rung.level && r.scope === rung.scope)?.contracts;
  return [
    RUNG_LEVEL_LABEL[rung.level],
    rung.scope === "cls" ? rateClass : ALL_CLASSES_LABEL,
    contracts === undefined ? null : contractsShort(contracts),
  ].filter((part): part is string => part !== null);
}

const TARGET_KIND: Record<string, TargetKind> = { freshest: "freshest", contractor: "contractor", analog: "pinned", reference: "target" };

/** Метка ручной ступени у подписи: действующая — «ручная», сохранённая, но не действующая — «ручная не действует». */
function manualMark(line: OurPriceLine): ReactNode {
  const manual = line.manual_rung;
  if (manual === null) return null;
  return manual.active ? (
    <SourceMark icon={<Pencil />} text={RUNG_MANUAL_TAG} />
  ) : (
    <ReasonTag tone="cat" icon={<AlertTriangle />} text={RUNG_MANUAL_INACTIVE_TAG} />
  );
}

/** Наибольший модуль разницы по строкам таблицы: только геометрия мини-полосы, деньги не считаются. */
function diffScaleOf(lines: OurPriceLine[], vat: VatView): number {
  let largest = 0;
  for (const line of lines) {
    const value = pick(line.to_lowest, vat);
    if (value !== null) largest = Math.max(largest, Number(absDecimal(value)) || 0);
  }
  return largest;
}

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, OurPriceLine>();

const DASH = "—";

const DEFAULT_SORT: SortState<SortKey> = { key: "to_ours", dir: "desc" };

/** Отступ строки дерева на ступень глубины, rem. */
export const INDENT_REM = 1.125;

/** Желаемые ширины числовых колонок (раскладка автоматическая: вилка расширяется по тексту); колонка работы берёт остаток. */
const COLUMN_WIDTH: Record<string, string | undefined> = {
  unit: "w-16",
  quantity: "w-24",
  kp: "w-28",
  fork: "w-44",
  ours: "w-28",
  to_ours: "w-44",
};

/**
 * Строки статьи разбора (спека 4а §2.14, дизайн 3.3): работа и вариант, единица, объём,
 * цена КП, вилка наших договоров со ступенью, наша расценка и разница со знаком.
 * По умолчанию строки идут по модулю разницы, сильнее всего расходящиеся — сверху;
 * числа сравниваются десятичными строками, пустые — в конце.
 */
export function OfferLinesTable({
  lines,
  layout,
  vat,
  rateClass,
  canResolve = false,
  onOpenLine,
  reference = false,
}: OfferLinesTableProps) {
  const [sort, setSort] = useState<SortState<SortKey>>(DEFAULT_SORT);
  // Столбец выбрал пользователь: дерево выпрямляется в список. До этого сортировка по умолчанию
  // упорядочивает строки внутри каждого уровня.
  const [userSorted, setUserSorted] = useState(false);
  const paths = layout !== undefined && userSorted ? layout.paths : null;
  const treeMode = layout !== undefined && !userSorted;

  const sorted = useMemo(
    () => [...lines].sort((a, b) => compareLines(a, b, sort, vat)),
    [lines, sort, vat]
  );

  const diffScale = useMemo(() => diffScaleOf(lines, vat), [lines, vat]);

  const columns = useMemo(() => {
    return [
      helper.display({
        id: "work",
        header: LINE_COLUMN.work,
        cell: ({ row }) => {
          const line = row.original;
          return (
            <div data-testid={`work-${line.position_item_id}`}>
              {/* Кнопка открытия панели: Enter и пробел дают щелчок, он всплывает к строке; фокус вернётся на неё. */}
              <button
                type="button"
                data-line-open={line.position_item_id}
                className="line-clamp-3 text-left font-semibold text-fg"
                title={line.title}
              >
                {line.title}
              </button>
              {paths?.has(line.position_item_id) && (
                <span
                  data-testid={`path-${line.position_item_id}`}
                  className="block text-[0.6875rem] leading-snug text-fg-secondary"
                >
                  {paths.get(line.position_item_id)}
                </span>
              )}
              <LineParamsCell family={line.family} params={line.params} basis={line.params_basis} />
            </div>
          );
        },
      }),
      helper.display({
        id: "unit",
        header: LINE_COLUMN.unit,
        cell: ({ row }) => row.original.unit ?? DASH,
      }),
      helper.display({
        id: "quantity",
        header: LINE_COLUMN.quantity,
        cell: ({ row }) => (
          <span data-testid={`qty-${row.original.position_item_id}`} className="tabular-nums">
            {row.original.quantity === null ? DASH : formatMoney(row.original.quantity, "")}
          </span>
        ),
      }),
      helper.display({
        id: "kp",
        header: LINE_COLUMN.kpPrice,
        cell: ({ row }) => {
          const price = comparedKpPrice(row.original, vat);
          return (
            <span data-testid={`kp-${row.original.position_item_id}`} className="tabular-nums">
              {price === null ? (
                DASH
              ) : (
                <>
                  {formatUnitPrice(price)}
                  <span className="block text-[0.6875rem] text-fg-secondary">{comparedUnit(row.original)}</span>
                </>
              )}
            </span>
          );
        },
      }),
      helper.display({
        id: "fork",
        header: LINE_COLUMN.fork,
        cell: ({ row }) => {
          const line = row.original;
          const min = pick(line.range?.min ?? null, vat);
          const max = pick(line.range?.max ?? null, vat);
          const parts = rungParts(line, rateClass);
          const manual = manualMark(line);
          return (
            <div>
              <span data-testid={`fork-${line.position_item_id}`} className="tabular-nums">
                {min !== null && max !== null ? `${formatUnitPrice(min)} – ${formatUnitPrice(max)}` : DASH}
                {line.kind === "system" && min !== null && max !== null && (
                  <span className="block text-[11.5px] leading-[1.4] text-fg-secondary">{comparedUnit(line)}</span>
                )}
              </span>
              {(parts.length > 0 || manual !== null) && (
                <span
                  data-testid={`rung-${line.position_item_id}`}
                  className="mt-[5px] flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-normal"
                >
                  {parts.map((part, index) => (
                    <Fragment key={index}>
                      {index > 0 && <span className="sr-only"> · </span>}
                      <ContextTag text={part} />
                    </Fragment>
                  ))}
                  {manual !== null && (
                    <>
                      {parts.length > 0 && <span className="sr-only"> · </span>}
                      {manual}
                    </>
                  )}
                </span>
              )}
            </div>
          );
        },
      }),
      helper.display({
        id: "ours",
        header: LINE_COLUMN.ours,
        cell: ({ row }) => {
          const line = row.original;
          const value = pick(line.lowest?.value ?? null, vat);
          const targetMark = line.target_kind === null ? undefined : TARGET_MARK[line.target_kind];
          // Нет показанной цены (база НДС неизвестна) — метки нет, а не прочерк: решение от вида не зависит.
          const agreed = line.agreed === null ? null : pick(line.agreed, vat);
          const meta = targetMark !== undefined || line.lowest?.from_all_classes === true || agreed !== null;
          return (
            <span data-testid={`ours-${line.position_item_id}`}>
              <span className="tabular-nums">{value === null ? DASH : formatUnitPrice(value)}</span>
              {line.kind === "system" && value !== null && (
                <span className="block text-[11.5px] leading-[1.4] text-fg-secondary">{comparedUnit(line)}</span>
              )}
              {meta && (
                <span className="mt-[5px] flex flex-col items-end gap-1">
                  {targetMark !== undefined && line.target_kind !== null && (
                    <span data-testid={`target-mark-${line.position_item_id}`}>
                      <TargetMark kind={TARGET_KIND[line.target_kind] ?? "target"} label={targetMark} />
                    </span>
                  )}
                  {line.lowest?.from_all_classes === true && <ContextTag text={ALL_CLASSES_LABEL} />}
                  {agreed !== null && (
                    <span data-testid={`agreed-${line.position_item_id}`}>
                      <TargetMark kind="contractor" label={agreedCaption(formatUnitPrice(agreed))} />
                    </span>
                  )}
                </span>
              )}
            </span>
          );
        },
      }),
      helper.display({
        id: "to_ours",
        header: reference ? SECTION_REFERENCE_COLUMN : LINE_COLUMN.toOurs,
        cell: ({ row }) => {
          const line = row.original;
          const diff = pick(line.to_lowest, vat);
          const label = lineStateLabel(line);
          const muted = line.state === "unit_mismatch" || line.state === "lump_sum";
          const bar =
            diff === null || muted || diffScale <= 0 || compareDecimalStrings(diff, "0") === 0
              ? null
              : Math.max(2, Math.min(100, (Math.abs(Number(diff)) / diffScale) * 100)) / 2;
          return (
            <div
              data-testid={`to-ours-${line.position_item_id}`}
              data-reference={reference ? "true" : undefined}
              className={reference ? "text-fg-tertiary" : undefined}
            >
              <div className="flex items-center justify-end gap-2">
                {bar !== null && diff !== null && (
                  <span aria-hidden="true" className="relative h-2 w-16 flex-none">
                    <span className="absolute inset-y-[-3px] left-1/2 border-l border-border-strong" />
                    <i
                      style={{ width: `${bar}%` }}
                      className={cn(
                        "absolute inset-y-0 block",
                        compareDecimalStrings(diff, "0") === 1 ? "left-1/2 bg-delta-up-bar" : "right-1/2 bg-delta-down-bar"
                      )}
                    />
                  </span>
                )}
                <span className={cn("font-semibold tabular-nums", muted && "text-fg-tertiary")}>
                  {diff === null ? DASH : formatSigned(diff)}
                </span>
              </div>
              {label !== null && (
                <div className="mt-[5px] flex flex-col items-end gap-[3px]">
                  <LineStateMark line={line} label={label} canResolve={canResolve} />
                  {line.state === "lump_sum" && line.lump !== null && (
                    <span
                      data-testid={`lump-caption-${line.position_item_id}`}
                      className="block max-w-[250px] text-right text-[11.5px] leading-[1.4] text-fg-secondary"
                    >
                      {lumpCaption(line.lump)}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        },
      }),
    ];
  }, [vat, rateClass, canResolve, paths, diffScale, reference]);

  // Ключ строки — позиция, а не место в сортировке: иначе локальное состояние
  // ячейки (раскрытие параметров) переезжает к соседней строке при пересортировке.
  const table = useTable({
    features,
    columns,
    data: sorted,
    getRowId: (line) => String(line.position_item_id),
  });

  // Дерево: строки внутри уровня — в порядке общей сортировки; порядок самих уровней задаёт раскладка.
  const rows = table.getRowModel().rows;
  type BodyRow =
    | { kind: "group"; key: string; render: (colSpan: number) => ReactNode }
    | { kind: "line"; row: (typeof rows)[number]; depth: number };
  const bodyRows: BodyRow[] = [];
  if (!treeMode || layout === undefined) {
    for (const row of rows) bodyRows.push({ kind: "line", row, depth: 0 });
  } else {
    const rowById = new Map(rows.map((row) => [row.original.position_item_id, row]));
    const rank = new Map(rows.map((row, index) => [row.original.position_item_id, index]));
    let run: Array<{ id: number; depth: number }> = [];
    const flush = () => {
      run.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
      for (const { id, depth } of run) {
        const row = rowById.get(id);
        if (row !== undefined) bodyRows.push({ kind: "line", row, depth });
      }
      run = [];
    };
    for (const entry of layout.entries) {
      if (entry.kind === "line") {
        run.push({ id: entry.line.position_item_id, depth: entry.depth });
      } else {
        flush();
        bodyRows.push(entry);
      }
    }
    flush();
  }

  if (bodyRows.length === 0) {
    return (
      <p data-testid="lines-empty" className="px-2 py-3 text-sm text-fg-secondary">
        {EMPTY_LINES_LABEL}
      </p>
    );
  }

  const numeric = new Set(["quantity", "kp", "ours", "to_ours"]);
  const columnCount = table.getAllColumns().length;
  const body = (
    <Table>
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => (
              <TableHead
                key={header.id}
                aria-sort={ariaSort(sort, header.column.id as SortKey)}
                className={cn(numeric.has(header.column.id) && "text-right", COLUMN_WIDTH[header.column.id])}
              >
                <SortHead
                  label={String(header.column.columnDef.header)}
                  sortKey={header.column.id as SortKey}
                  sort={sort}
                  onSort={(key) => {
                    setSort((prev) => nextSort(prev, key));
                    setUserSorted(true);
                  }}
                  align={numeric.has(header.column.id) ? "right" : "left"}
                />
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {bodyRows.map((entry) => {
          if (entry.kind === "group") return <Fragment key={entry.key}>{entry.render(columnCount)}</Fragment>;
          const { row, depth } = entry;
          const noPrice = row.original.state === "no_price";
          return (
            <TableRow
              key={row.id}
              data-testid={`line-${row.original.position_item_id}`}
              data-no-price={noPrice ? "true" : undefined}
              className={cn("cursor-pointer", noPrice && "bg-danger-soft text-danger-text hover:bg-danger-soft")}
              onClick={() => onOpenLine(row.original.position_item_id)}
            >
              {row.getAllCells().map((cell) => (
                <TableCell
                  key={cell.id}
                  style={
                    cell.column.id === "work" && depth > 0 ? { paddingLeft: `${depth * INDENT_REM + 0.5}rem` } : undefined
                  }
                  className={cn(
                    "align-top",
                    numeric.has(cell.column.id) && "text-right",
                    cell.column.id === "work" && "whitespace-normal"
                  )}
                >
                  <table.FlexRender cell={cell} />
                </TableCell>
              ))}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );

  if (layout === undefined || !userSorted) return body;
  return (
    <>
      <div className="px-2 py-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="tree-restore"
          onClick={() => {
            setSort(DEFAULT_SORT);
            setUserSorted(false);
          }}
        >
          {TREE_RESTORE_LABEL}
        </Button>
      </div>
      {body}
    </>
  );
}
