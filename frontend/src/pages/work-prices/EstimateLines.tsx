import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiErrorDetail, useWorkPricesLines } from "@/services/queries";
import type { WorkPriceCardParams, WorkPriceTypeKey } from "@/types/domain";

import { quantityLabel, rub } from "./workPriceFormat";
import {
  LINE_HEAD_CONTRACT,
  LINE_HEAD_NAME,
  LINE_HEAD_QTY,
  LINE_HEAD_SECTION,
  linesSheetHead,
  LINES_LOAD_FAILED,
  POOL_CHANGED,
  pricePerUnit,
} from "./workPricesCopy";
import { type PoolGuard, usePoolGuard } from "./useWorkPricesCard";
import { workTypeColor } from "./workTypeColor";

const HEAD = "h-auto px-3 pt-1.5 pb-1 text-[11px] font-medium text-fg-tertiary";
const CELL = "border-b border-border-subtle px-3 py-[5px] text-xs text-fg-secondary";

/**
 * Третья ступень раскрытия (дизайн §6.4): строки смет контекста — вложенный лист с уголком-связкой, от дешёвой
 * к дорогой. Грузится при раскрытии контекста; ответ с другой версией пула перезапрашивает карточку целиком.
 */
export function EstimateLines({
  familyId,
  contextId,
  contextTitle,
  params,
  guard,
  unit,
  typeOrder,
  onVanished,
}: {
  familyId: number;
  contextId: number;
  contextTitle: string;
  params: WorkPriceCardParams;
  guard: PoolGuard;
  unit: string | null;
  typeOrder: readonly WorkPriceTypeKey[];
  onVanished: () => void;
}) {
  const linesQ = useWorkPricesLines(familyId, contextId, params);
  const { stale } = usePoolGuard(guard, linesQ, onVanished);
  const lines = linesQ.data?.lines;
  return (
    <div
      data-testid="estimate-lines"
      className="relative rounded-lg border border-border-default bg-surface shadow-[0_1px_0_var(--border-subtle)] before:absolute before:-top-3.5 before:-left-[18px] before:h-[30px] before:w-3 before:rounded-bl-lg before:border-b-2 before:border-l-2 before:border-rail-strong"
    >
      <div className="border-b border-border-subtle px-3 pt-[9px] pb-[7px] text-xs text-fg-secondary">
        {stale ? (
          <span role="alert">{POOL_CHANGED}</span>
        ) : lines !== undefined ? (
          <>
            <b className="font-semibold text-fg">{linesSheetHead(lines.length)}</b> в контексте «{contextTitle}», от
            дешёвой к дорогой
          </>
        ) : linesQ.isError ? (
          <span role="alert">{apiErrorDetail(linesQ.error) ?? LINES_LOAD_FAILED}</span>
        ) : (
          <Skeleton className="h-3.5 w-72" />
        )}
      </div>
      {lines === undefined && !linesQ.isError && !stale && (
        <div className="flex flex-col gap-2 p-3" data-testid="lines-skeleton">
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-full" />
        </div>
      )}
      {lines !== undefined && !stale && (
        <Table className="text-xs">
          <TableHeader>
            <TableRow className="border-0 hover:bg-transparent">
              <TableHead className={HEAD}>{LINE_HEAD_NAME}</TableHead>
              <TableHead className={HEAD}>{LINE_HEAD_CONTRACT}</TableHead>
              <TableHead className={HEAD}>{LINE_HEAD_SECTION}</TableHead>
              <TableHead className={`${HEAD} text-right`}>{LINE_HEAD_QTY}</TableHead>
              <TableHead className={`${HEAD} text-right`}>{pricePerUnit(unit)}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((line) => (
              <TableRow
                key={line.position_item_id}
                data-testid="estimate-line"
                className="border-0 hover:bg-surface-hover has-aria-expanded:bg-transparent"
              >
                <TableCell className={`${CELL} whitespace-normal text-fg`}>{line.title}</TableCell>
                <TableCell className={`${CELL} whitespace-nowrap`}>
                  <span
                    aria-hidden
                    className="mr-1.5 inline-block size-[7px] rounded-full align-[1px]"
                    style={{ background: workTypeColor(line.contract.work_type_id, typeOrder) }}
                  />
                  {line.contract.object_title}
                </TableCell>
                <TableCell className={`${CELL} whitespace-normal`}>{line.section ?? ""}</TableCell>
                <TableCell className={`${CELL} text-right tabular-nums`}>
                  {quantityLabel(line.quantity)}
                  {line.unit !== null ? `\u00a0${line.unit}` : ""}
                </TableCell>
                <TableCell className={`${CELL} text-right font-semibold tabular-nums text-fg`}>{rub(line.price)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
