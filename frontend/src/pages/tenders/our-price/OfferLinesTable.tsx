import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { OurPriceLine } from "@/types/domain";

import { lineCells } from "./lineCells";
import { absDecimal, formatMoney, formatSigned, type VatView } from "./money";
import {
  EMPTY_LINES_LABEL,
  FLAT_LIST_NOTE,
  SECTION_REFERENCE_COLUMN,
  TABLE_PRICE_LOWEST,
  TREE_RESTORE_LABEL,
} from "./ourPriceCopy";
import { LineParamsCell } from "./LineParamsCell";
import { LineStateMark } from "./LineStateText";
import { ContextTag, FamilyLabel, PricePosition, ReasonTag, SourceMark, TargetMark, type TargetKind } from "./OfferMarks";
import { Missing, OfferTableHead, Pct, Track, WideRow } from "./offerTableUi";
import { nextSort, type SortState } from "./sorting";
import {
  COLUMNS,
  DEFAULT_SORT,
  GROUP_EDGE,
  NUM_CELL,
  OPT_CELL,
  SUB,
  TITLE_CELL,
  TRACK_CELL,
  arrangeRows,
  compareLines,
  useIsOpenLine,
  type LayoutEntry,
  type SortKey,
} from "./offerTableModel";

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

/** Метка ручной ступени у подписи: действующая — «ручная», сохранённая, но не действующая — «ручная не действует». */
function manualMark(line: OurPriceLine, text: string | null): ReactNode {
  if (text === null) return null;
  return line.manual_rung?.active ? (
    <SourceMark icon={<Pencil />} text={text} />
  ) : (
    <ReasonTag tone="cat" icon={<AlertTriangle />} text={text} />
  );
}

/** Отступ строки дерева на ступень глубины, rem. */
export const INDENT_REM = 1.125;

/** Вид метки цели под расценкой. */
const TARGET_KIND: Record<string, TargetKind> = { freshest: "freshest", contractor: "contractor", analog: "pinned", reference: "target" };

/** Отступ строки под статьёй. */
const LINE_INDENT_REM = 2.125;

export interface LineRowProps {
  line: OurPriceLine;
  depth: number;
  vat: VatView;
  rateClass: string;
  canResolve: boolean;
  reference: boolean;
  path: string | undefined;
  onOpenLine: (positionItemId: number) => void;
  /** Строка-образец ширины колонок: не адресуется ни стрелками, ни возвратом фокуса. */
  sizer?: boolean;
}

/** Строка КП: работа, сумма, цены за единицу, отрезок к самой низкой и разница по строке. */
export const LineRow = memo(function LineRow({
  line,
  depth,
  vat,
  rateClass,
  canResolve,
  reference,
  path,
  onOpenLine,
  sizer = false,
}: LineRowProps) {
  const id = line.position_item_id;
  const cells = lineCells(line, vat, rateClass);
  const { noPrice, comparable, pct, agreed, diff, label, rung, fork } = cells;
  const { total, price, lowest, above, below, none } = cells.values;
  const { targetMark } = cells;
  const manual = manualMark(line, cells.manualMark);
  const muted = reference ? "text-fg-tertiary" : undefined;
  const open = useIsOpenLine(id);
  const current = open && !sizer;
  const tid = (name: string) => (sizer ? undefined : `${name}-${id}`);

  return (
    <TableRow
      role="row"
      data-testid={tid("line")}
      data-no-price={noPrice ? "true" : undefined}
      data-open={current ? "true" : undefined}
      className={cn(
        "cursor-pointer border-border-subtle hover:bg-surface-hover",
        current ? "bg-key" : "bg-section-header"
      )}
      onClick={() => onOpenLine(id)}
    >
      <TableCell role="cell" className={TITLE_CELL} style={{ paddingLeft: `${LINE_INDENT_REM + Math.max(0, depth - 1) * INDENT_REM}rem` }}>
        <div data-testid={tid("work")} className="leading-[1.35]">
          {/* Кнопка открытия панели: Enter и пробел дают щелчок, он всплывает к строке; фокус вернётся на неё. */}
          <button
            type="button"
            data-line-open={sizer ? undefined : id}
            className="line-clamp-3 cursor-pointer text-left font-medium text-fg [overflow-wrap:anywhere]"
            title={line.title}
          >
            {line.title}
          </button>
          {path !== undefined && (
            <span data-testid={tid("path")} className={SUB}>
              {path}
            </span>
          )}
          <span className={SUB}>
            {cells.quantity !== null && <span data-testid={tid("qty")}>{cells.quantity}</span>}
            {line.quantity !== null && line.family !== null && " · "}
            {line.family !== null && (
              <span data-testid={sizer ? undefined : "params-family"}>
                <FamilyLabel name={line.family} />
              </span>
            )}
          </span>
          <LineParamsCell inline family={null} params={line.params} basis={line.params_basis} />
        </div>
      </TableCell>
      <TableCell role="cell" data-testid={tid("sum")} className={cn(NUM_CELL, "font-medium")}>
        {total === null ? <Missing /> : <span title={formatMoney(total)}>{cells.total}</span>}
      </TableCell>
      <TableCell role="cell" data-testid={tid("kp")} className={NUM_CELL}>
        {price === null ? (
          <Missing />
        ) : (
          <>
            <span title={formatMoney(price)}>{cells.price}</span>
            <span className={SUB}>{cells.priceUnit}</span>
          </>
        )}
      </TableCell>
      <TableCell role="cell" data-testid={tid("ours")} className={cn(NUM_CELL, "text-fg-secondary")}>
        {lowest === null ? (
          <Missing />
        ) : (
          <>
            <span title={formatMoney(lowest)}>{cells.lowest}</span>
            {line.kind === "system" && <span className={SUB}>{cells.lowestUnit}</span>}
            <span className={SUB}>{TABLE_PRICE_LOWEST}</span>
          </>
        )}
        {(targetMark !== null || cells.allClasses !== null || agreed !== null) && (
          <span className="mt-1 flex flex-col items-end gap-1">
            {targetMark !== null && (
              <span data-testid={tid("target-mark")}>
                <TargetMark kind={line.target_kind === null ? "target" : (TARGET_KIND[line.target_kind] ?? "target")} label={targetMark} />
              </span>
            )}
            {cells.allClasses !== null && <ContextTag text={cells.allClasses} />}
            {agreed !== null && (
              <span data-testid={tid("agreed")}>
                <TargetMark kind="contractor" label={cells.agreedMark ?? undefined} />
              </span>
            )}
          </span>
        )}
      </TableCell>
      <TableCell role="cell" data-testid={tid("track")} className={TRACK_CELL}>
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
            <span data-testid={tid("rung")} className={cn(SUB, "line-clamp-2 leading-[1.35]")} title={rung.join(" · ")}>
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
            <span data-testid={tid("fork")} className={cn(SUB, "leading-[1.35]")}>
              {fork}
            </span>
          )}
          {comparable && label !== null && line.position !== null && (
            <span className="block">
              <PricePosition position={line.position === "in" ? "inside" : line.position} label={label} />
            </span>
          )}
          {cells.lumpCaption !== null && (
            <span data-testid={tid("lump-caption")} className={cn(SUB, "leading-[1.35]")}>
              {cells.lumpCaption}
            </span>
          )}
        </Track>
      </TableCell>
      <TableCell role="cell"
        data-testid={tid("to-ours")}
        data-reference={reference ? "true" : undefined}
        title={reference ? SECTION_REFERENCE_COLUMN : diff === null ? undefined : formatSigned(diff)}
        className={cn(NUM_CELL, muted)}
      >
        {pct !== null ? (
          <Pct pct={pct} neutral={reference} />
        ) : diff === null ? null : (
          <span className="text-fg-tertiary">{cells.toOurs}</span>
        )}
      </TableCell>
      <TableCell role="cell" data-testid={tid("above")} className={cn(NUM_CELL, GROUP_EDGE, muted ?? "text-delta-up")}>
        {above !== null && <span title={formatSigned(above)}>{cells.above}</span>}
      </TableCell>
      <TableCell role="cell" data-testid={tid("below")} className={cn(OPT_CELL, muted ?? "text-delta-down")}>
        {below !== null && (
          <span title={formatSigned(`-${absDecimal(below)}`)}>{cells.below}</span>
        )}
      </TableCell>
      <TableCell role="cell" data-testid={tid("none")} className={cn(OPT_CELL, muted ?? "text-fg-secondary")}>
        {none !== null && <span title={formatMoney(none)}>{cells.none}</span>}
      </TableCell>
    </TableRow>
  );
});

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

  const bodyRows: LayoutEntry[] =
    !treeMode || layout === undefined
      ? sorted.map((line) => ({ kind: "line", line, depth: 0 }))
      : arrangeRows(layout.entries, sort, vat);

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
