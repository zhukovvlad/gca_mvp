import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { OurPriceLine } from "@/types/domain";

import { KeepRowInPlace } from "./KeepRowInPlace";
import { widthSample } from "./longListSample";
import type { VatView } from "./money";
import { LineRow } from "./OfferLinesTable";
import type { SortKey } from "./offerTableModel";
import { OfferTableHead } from "./offerTableUi";
import type { SortState } from "./sorting";

/** Строк в одной пачке: браузер пропускает раскладку пачек за пределами окна. */
const BATCH = 50;
/** Высота строки до того, как пачку разложили; после браузер помнит настоящую. */
const ROW_HEIGHT = 96;

interface Columns {
  widths: number[];
  total: number;
}

interface RowsProps {
  vat: VatView;
  rateClass: string;
  canResolve: boolean;
  referenceIds: ReadonlySet<number>;
  paths: ReadonlyMap<number, string>;
  onOpenLine: (positionItemId: number) => void;
}

export interface LongLinesTableProps extends RowsProps {
  /** Уже отобранные и отсортированные строки. */
  lines: OurPriceLine[];
  sort: SortState<SortKey>;
  onSort: (key: SortKey) => void;
  oursLabel?: string;
  /** Колонки `.opt` спрятаны: рядом стоит панель. */
  narrow: boolean;
  /** Строка открытой панели. */
  openLine: number | null;
}

function renderRow(line: OurPriceLine, props: RowsProps, sizer = false) {
  const id = line.position_item_id;
  return (
    <LineRow
      key={id}
      line={line}
      depth={0}
      vat={props.vat}
      rateClass={props.rateClass}
      canResolve={props.canResolve}
      reference={props.referenceIds.has(id)}
      path={props.paths.get(id)}
      onOpenLine={props.onOpenLine}
      sizer={sizer}
    />
  );
}

const Batch = memo(function Batch({
  lines,
  columns,
  last,
  ...props
}: RowsProps & { lines: OurPriceLine[]; columns: Columns | null; last: boolean }) {
  return (
    <div
      className="[content-visibility:auto]"
      style={{ width: columns?.total, containIntrinsicSize: `auto ${lines.length * ROW_HEIGHT}px` }}
    >
      <table role="none" className={columns === null ? "w-full text-sm" : "w-full table-fixed text-sm"}>
        {columns !== null && (
          <colgroup>
            {columns.widths.map((width, index) => (
              <col key={index} style={{ width }} />
            ))}
          </colgroup>
        )}
        <tbody role="rowgroup" className={last ? "[&_tr:last-child]:border-0" : undefined}>
          {lines.map((line) => renderRow(line, props))}
        </tbody>
      </table>
    </div>
  );
});

/**
 * Длинный плоский список строк КП. Все строки лежат в странице — их находит поиск браузера, стрелки панели
 * и возврат фокуса, — но раскладываются только пачки рядом с окном. Колонки общие: их подбирает таблица с
 * шапкой по строкам-образцам, а пачки получают готовые ширины.
 */
export const LongLinesTable = memo(function LongLinesTable({
  lines,
  sort,
  onSort,
  oursLabel,
  narrow,
  openLine,
  ...props
}: LongLinesTableProps) {
  const headRef = useRef<HTMLTableElement>(null);
  const [columns, setColumns] = useState<Columns | null>(null);
  const sample = useMemo(
    () => widthSample(lines, props.vat, props.rateClass, props.paths),
    [lines, props.vat, props.rateClass, props.paths]
  );
  const batches = useMemo(() => {
    const out: OurPriceLine[][] = [];
    for (let from = 0; from < lines.length; from += BATCH) out.push(lines.slice(from, from + BATCH));
    return out;
  }, [lines]);

  useLayoutEffect(() => {
    const table = headRef.current;
    if (table === null) return;
    const cells = [...table.querySelectorAll<HTMLElement>("thead tr:last-child > th")];
    const read = () => {
      const widths = cells.map((cell) => cell.getBoundingClientRect().width).filter((width) => width > 0);
      const total = table.getBoundingClientRect().width;
      setColumns((prev) => {
        if (widths.length === 0) return null;
        return prev !== null && prev.total === total && prev.widths.join() === widths.join() ? prev : { widths, total };
      });
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    [table, ...cells].forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [narrow, sample]);

  return (
    <KeepRowInPlace narrow={narrow} openLine={openLine}>
      <div role="table" data-slot="table-container" className="relative w-full overflow-x-auto">
        <table ref={headRef} role="none" className="w-full text-sm">
          <OfferTableHead sort={sort} onSort={onSort} oursLabel={oursLabel} narrow={narrow} />
          <tbody aria-hidden="true" inert className="[visibility:collapse]">
            {sample.map((line) => renderRow(line, props, true))}
          </tbody>
        </table>
        {batches.map((batch, index) => (
          <Batch key={index} lines={batch} columns={columns} last={index === batches.length - 1} {...props} />
        ))}
      </div>
    </KeepRowInPlace>
  );
});
