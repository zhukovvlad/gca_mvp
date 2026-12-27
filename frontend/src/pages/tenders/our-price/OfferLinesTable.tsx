import { Fragment, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { compareDecimalStrings } from "@/lib/decimal";
import { roundDecimal } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { OurPriceLine } from "@/types/domain";

import {
  absDecimal,
  comparedKpPrice,
  comparedUnit,
  formatCellPrice,
  formatMoney,
  formatQuantity,
  formatShort,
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
  FLAT_LIST_NOTE,
  forkRange,
  lineStateLabel,
  lumpCaption,
  RUNG_LEVEL_LABEL,
  RUNG_MANUAL_INACTIVE_TAG,
  RUNG_MANUAL_TAG,
  SECTION_REFERENCE_COLUMN,
  TABLE_PRICE_LOWEST,
  TARGET_MARK,
  TREE_RESTORE_LABEL,
  workRungCaption,
} from "./ourPriceCopy";
import { LineParamsCell } from "./LineParamsCell";
import { LineStateMark } from "./LineStateText";
import { ContextTag, FamilyLabel, PricePosition, ReasonTag, SourceMark, TargetMark, type TargetKind } from "./OfferMarks";
import { Missing, OfferTableHead, Pct, Track, WideRow } from "./offerTableUi";
import { nextSort, type SortState } from "./sorting";
import {
  aboveValue,
  belowValue,
  noneValue,
  COLUMNS,
  DEFAULT_SORT,
  GROUP_EDGE,
  NUM_CELL,
  OPT_CELL,
  SUB,
  TITLE_CELL,
  TRACK_CELL,
  compareLines,
  type SortKey,
} from "./offerTableModel";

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
  /** Строки сравнённого раздела: суммы отклонений серые и подписаны «для справки». */
  reference?: boolean;
  /** Только строки таблицы, без своей шапки и сортировки: их ставит общая таблица статей. */
  embedded?: boolean;
  /** Сортировка общей таблицы, когда строки стоят в ней одним списком. */
  sort?: SortState<SortKey> | null;
  /** Путь под названием — в плоском списке общей таблицы. */
  paths?: ReadonlyMap<number, string>;
  /** Строки сравнённых разделов в общем списке: их отклонения тоже только для справки. */
  referenceIds?: ReadonlySet<number>;
}

/** Подпись ступени «вариант · Класс 2 · 3 дог.» кусками; у строки без ступени пусто. */
function rungParts(line: OurPriceLine, rateClass: string): string[] {
  // Работа на лестнице аналогов: ступень и число аналогов, класс объекта в подписи не нужен.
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

/** Отступ строки дерева на ступень глубины, rem. */
export const INDENT_REM = 1.125;

/** Вид метки цели под расценкой. */
const TARGET_KIND: Record<string, TargetKind> = { freshest: "freshest", contractor: "contractor", analog: "pinned", reference: "target" };

/** Отступ строки под статьёй. */
const LINE_INDENT_REM = 2.125;

interface LineRowProps {
  line: OurPriceLine;
  depth: number;
  vat: VatView;
  rateClass: string;
  canResolve: boolean;
  reference: boolean;
  path: string | undefined;
  onOpenLine: (positionItemId: number) => void;
}

/** Строка КП: работа, сумма, цены за единицу, отрезок к самой низкой и разница по строке. */
function LineRow({ line, depth, vat, rateClass, canResolve, reference, path, onOpenLine }: LineRowProps) {
  const id = line.position_item_id;
  const noPrice = line.state === "no_price";
  // Строка без цены: «0» из ответа — не цена, суммы у неё нет.
  const total = noPrice ? null : pick(line.kp.total, vat);
  const price = noPrice ? null : comparedKpPrice(line, vat);
  const lowest = pick(line.lowest?.value ?? null, vat);
  const targetMark = line.target_kind === null ? undefined : TARGET_MARK[line.target_kind];
  // Нет показанной цены (база НДС неизвестна) — метки нет, а не прочерк: решение от вида не зависит.
  const agreed = line.agreed === null ? null : pick(line.agreed, vat);
  const diff = pick(line.to_lowest, vat);
  const comparable = line.state === "comparable";
  const pct = comparable ? line.to_lowest_pct : null;
  const label = lineStateLabel(line);
  const rung = rungParts(line, rateClass);
  const manual = manualMark(line);
  const min = pick(line.range?.min ?? null, vat);
  const max = pick(line.range?.max ?? null, vat);
  const fork =
    min !== null && max !== null && compareDecimalStrings(min, max) !== 0
      ? forkRange(formatCellPrice(min), formatCellPrice(max))
      : null;
  const above = aboveValue(line, vat);
  const below = belowValue(line, vat);
  const none = noPrice ? null : noneValue(line, vat);
  const muted = reference ? "text-fg-tertiary" : undefined;

  return (
    <TableRow
      data-testid={`line-${id}`}
      data-no-price={noPrice ? "true" : undefined}
      className="cursor-pointer border-border-subtle bg-section-header hover:bg-surface-hover"
      onClick={() => onOpenLine(id)}
    >
      <TableCell className={TITLE_CELL} style={{ paddingLeft: `${LINE_INDENT_REM + Math.max(0, depth - 1) * INDENT_REM}rem` }}>
        <div data-testid={`work-${id}`} className="leading-[1.35]">
          {/* Кнопка открытия панели: Enter и пробел дают щелчок, он всплывает к строке; фокус вернётся на неё. */}
          <button
            type="button"
            data-line-open={id}
            className="line-clamp-3 cursor-pointer text-left font-medium text-fg [overflow-wrap:anywhere]"
            title={line.title}
          >
            {line.title}
          </button>
          {path !== undefined && (
            <span data-testid={`path-${id}`} className={SUB}>
              {path}
            </span>
          )}
          <span className={SUB}>
            {line.quantity !== null && (
              <span data-testid={`qty-${id}`}>
                {formatQuantity(roundDecimal(line.quantity, 2))}
                {line.unit === null ? "" : ` ${line.unit}`}
              </span>
            )}
            {line.quantity !== null && line.family !== null && " · "}
            {line.family !== null && (
              <span data-testid="params-family">
                <FamilyLabel name={line.family} />
              </span>
            )}
          </span>
          <LineParamsCell inline family={null} params={line.params} basis={line.params_basis} />
        </div>
      </TableCell>
      <TableCell data-testid={`sum-${id}`} className={cn(NUM_CELL, "font-medium")}>
        {total === null ? <Missing /> : <span title={formatMoney(total)}>{formatShort(total)}</span>}
      </TableCell>
      <TableCell data-testid={`kp-${id}`} className={NUM_CELL}>
        {price === null ? (
          <Missing />
        ) : (
          <>
            <span title={formatMoney(price)}>{formatCellPrice(price)}</span>
            <span className={SUB}>{comparedUnit(line)}</span>
          </>
        )}
      </TableCell>
      <TableCell data-testid={`ours-${id}`} className={cn(NUM_CELL, "text-fg-secondary")}>
        {lowest === null ? (
          <Missing />
        ) : (
          <>
            <span title={formatMoney(lowest)}>{formatCellPrice(lowest)}</span>
            {line.kind === "system" && <span className={SUB}>{comparedUnit(line)}</span>}
            <span className={SUB}>{TABLE_PRICE_LOWEST}</span>
          </>
        )}
        {(targetMark !== undefined || line.lowest?.from_all_classes === true || agreed !== null) && (
          <span className="mt-1 flex flex-col items-end gap-1">
            {targetMark !== undefined && (
              <span data-testid={`target-mark-${id}`}>
                <TargetMark kind={line.target_kind === null ? "target" : (TARGET_KIND[line.target_kind] ?? "target")} label={targetMark} />
              </span>
            )}
            {line.lowest?.from_all_classes === true && <ContextTag text={ALL_CLASSES_LABEL} />}
            {agreed !== null && (
              <span data-testid={`agreed-${id}`}>
                <TargetMark kind="contractor" label={agreedCaption(formatUnitPrice(agreed))} />
              </span>
            )}
          </span>
        )}
      </TableCell>
      <TableCell data-testid={`track-${id}`} className={TRACK_CELL}>
        <Track pct={pct}>
          {/* Сопоставимая без процента положение всё равно называет; у остальных — причина. */}
          {!comparable && label !== null && (
            <span className="block">
              {noPrice ? (
                <span className="text-sm text-fg-secondary">{label}</span>
              ) : (
                <LineStateMark line={line} label={label} canResolve={canResolve} />
              )}
            </span>
          )}
          {(rung.length > 0 || manual !== null) && (
            <span data-testid={`rung-${id}`} className={cn(SUB, "line-clamp-2 leading-[1.35]")} title={rung.join(" · ")}>
              {rung.join(" · ")}
              {manual !== null && (
                <>
                  {rung.length > 0 && " · "}
                  {manual}
                </>
              )}
            </span>
          )}
          {fork !== null && (
            <span data-testid={`fork-${id}`} className={cn(SUB, "leading-[1.35]")}>
              {fork}
              {line.kind === "system" && ` ${comparedUnit(line)}`}
            </span>
          )}
          {comparable && label !== null && line.position !== null && (
            <span className="block">
              <PricePosition position={line.position === "in" ? "inside" : line.position} label={label} />
            </span>
          )}
          {line.state === "lump_sum" && line.lump !== null && (
            <span data-testid={`lump-caption-${id}`} className={cn(SUB, "leading-[1.35]")}>
              {lumpCaption(line.lump)}
            </span>
          )}
        </Track>
      </TableCell>
      <TableCell
        data-testid={`to-ours-${id}`}
        data-reference={reference ? "true" : undefined}
        title={reference ? SECTION_REFERENCE_COLUMN : diff === null ? undefined : formatSigned(diff)}
        className={cn(NUM_CELL, muted)}
      >
        {pct !== null ? (
          <Pct pct={pct} neutral={reference} />
        ) : diff === null ? null : (
          <span className="text-fg-tertiary">{formatShort(diff, { plus: true })}</span>
        )}
      </TableCell>
      <TableCell data-testid={`above-${id}`} className={cn(NUM_CELL, GROUP_EDGE, muted ?? "text-delta-up")}>
        {above !== null && <span title={formatSigned(above)}>{formatShort(above, { plus: true })}</span>}
      </TableCell>
      <TableCell data-testid={`below-${id}`} className={cn(OPT_CELL, muted ?? "text-delta-down")}>
        {below !== null && (
          <span title={formatSigned(`-${absDecimal(below)}`)}>{formatShort(`-${absDecimal(below)}`)}</span>
        )}
      </TableCell>
      <TableCell data-testid={`none-${id}`} className={cn(OPT_CELL, muted ?? "text-fg-secondary")}>
        {none !== null && <span title={formatMoney(none)}>{formatShort(none)}</span>}
      </TableCell>
    </TableRow>
  );
}

/**
 * Строки КП в колонках общей таблицы статей: дерево по раскладке либо плоский список по выбранному столбцу.
 * По умолчанию строки идут по модулю разницы, сильнее всего расходящиеся — сверху; числа сравниваются
 * десятичными строками, пустые — в конце.
 */
export function OfferLinesTable({
  lines,
  layout,
  vat,
  rateClass,
  canResolve = false,
  onOpenLine,
  reference = false,
  embedded = false,
  sort: outerSort = null,
  paths: outerPaths,
  referenceIds,
}: OfferLinesTableProps) {
  const [ownSort, setSort] = useState<SortState<SortKey>>(DEFAULT_SORT);
  // Столбец выбрал пользователь: дерево выпрямляется в список. До этого сортировка по умолчанию
  // упорядочивает строки внутри каждого уровня.
  const [userSorted, setUserSorted] = useState(false);
  const sort = embedded ? (outerSort ?? DEFAULT_SORT) : ownSort;
  const paths = embedded ? outerPaths : layout !== undefined && userSorted ? layout.paths : undefined;
  const treeMode = layout !== undefined && (embedded || !userSorted);

  const sorted = useMemo(() => [...lines].sort((a, b) => compareLines(a, b, sort, vat)), [lines, sort, vat]);

  // Дерево: строки внутри уровня — в порядке общей сортировки; порядок самих уровней задаёт раскладка.
  type BodyRow =
    | { kind: "group"; key: string; render: (colSpan: number) => ReactNode }
    | { kind: "line"; line: OurPriceLine; depth: number };
  const bodyRows: BodyRow[] = [];
  if (!treeMode || layout === undefined) {
    for (const line of sorted) bodyRows.push({ kind: "line", line, depth: 0 });
  } else {
    const byId = new Map(sorted.map((line) => [line.position_item_id, line]));
    const rank = new Map(sorted.map((line, index) => [line.position_item_id, index]));
    let run: Array<{ id: number; depth: number }> = [];
    const flush = () => {
      run.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
      for (const { id, depth } of run) {
        const line = byId.get(id);
        if (line !== undefined) bodyRows.push({ kind: "line", line, depth });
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

  const rows = bodyRows.map((entry) =>
    entry.kind === "group" ? (
      <Fragment key={entry.key}>{entry.render(COLUMNS)}</Fragment>
    ) : (
      <LineRow
        // Ключ строки — позиция, а не место в сортировке: иначе раскрытие параметров переезжает к соседней.
        key={entry.line.position_item_id}
        line={entry.line}
        depth={entry.depth}
        vat={vat}
        rateClass={rateClass}
        canResolve={canResolve}
        reference={reference || referenceIds?.has(entry.line.position_item_id) === true}
        path={paths?.get(entry.line.position_item_id)}
        onOpenLine={onOpenLine}
      />
    )
  );

  if (embedded) {
    if (bodyRows.length === 0) {
      return (
        <WideRow testId="lines-empty" className="px-3 py-3 text-fg-secondary">
          {EMPTY_LINES_LABEL}
        </WideRow>
      );
    }
    return <>{rows}</>;
  }

  if (bodyRows.length === 0) {
    return (
      <p data-testid="lines-empty" className="px-2 py-3 text-sm text-fg-secondary">
        {EMPTY_LINES_LABEL}
      </p>
    );
  }

  return (
    <>
      {layout !== undefined && userSorted && (
        <FlatListBar
          onRestore={() => {
            setSort(DEFAULT_SORT);
            setUserSorted(false);
          }}
        />
      )}
      <Table>
        <OfferTableHead
          sort={ownSort}
          onSort={(key) => {
            setSort((prev) => nextSort(prev, key));
            setUserSorted(true);
          }}
        />
        <TableBody>{rows}</TableBody>
      </Table>
    </>
  );
}

/** Полоса над плоским списком: называет порядок и возвращает дерево. */
export function FlatListBar({ onRestore }: { onRestore: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border-subtle bg-accent-soft px-3.5 py-2.5">
      <span>{FLAT_LIST_NOTE}</span>
      <Button type="button" variant="outline" size="sm" data-testid="tree-restore" onClick={onRestore}>
        {TREE_RESTORE_LABEL}
      </Button>
    </div>
  );
}
