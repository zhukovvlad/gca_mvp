import { ChevronRight } from "lucide-react";
import { Fragment, useEffect } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ZONE_LABEL } from "@/pages/families/labels";
import { apiErrorDetail, useWorkPricesContexts } from "@/services/queries";
import type { WorkPriceCardParams, WorkPriceFamilyHead, WorkPriceTypeKey } from "@/types/domain";

import { CompositionMenu } from "./CompositionMenu";
import { EstimateLines } from "./EstimateLines";
import type { SessionChanges } from "./sessionState";
import { monthLabel, rub, timesLabel } from "./workPriceFormat";
import {
  CTX_HEAD_CONTRACT,
  CTX_HEAD_LINES,
  CTX_HEAD_NAME,
  CTX_LOAD_FAILED,
  POOL_CHANGED,
  CTX_NO_SECTION,
  farNote,
  pricePerUnit,
  ROW_EXCLUDED,
  rowMoved,
  rowPending,
} from "./workPricesCopy";
import { type Expansion, type PoolGuard, usePoolGuard } from "./useWorkPricesCard";

/** Далеко от обычной цены вида: в два раза и больше в любую сторону (то же, что «рыжая» точка списка). */
const FAR = 2;

const HEAD = "h-auto border-b border-border-default bg-surface px-2.5 pt-2 pb-1.5 text-[11.5px] font-medium text-fg-secondary";
const CELL = "border-b border-border-subtle px-2.5 py-[7px] align-top text-[12.5px] whitespace-normal";

/** Пометка далёкой цены: «в 2,4 раза выше медианы»; `null` — цена в обычных пределах или обычной цены нет. */
function farLabel(ratio: string | null): string | null {
  if (ratio === null) return null;
  const n = Number(ratio);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > FAR) return farNote(timesLabel(n), true);
  if (n < 1 / FAR) return farNote(timesLabel(1 / n), false);
  return null;
}

/**
 * Вторая ступень раскрытия (дизайн §6.4): контексты варианта на светлом фоне с вертикальной направляющей —
 * как названо в смете, раздел, зона; договор с подрядчиком, номером и месяцем; цена договора в контексте и число
 * строк; далёкая цена помечена. Контекст раскрывается в строки смет (третья ступень). Грузится при раскрытии
 * варианта; контексты, которых в новом ответе нет, сворачиваются.
 */
export function ContextRows({
  familyId,
  variantId,
  params,
  guard,
  expansion,
  unit,
  typeOrder,
  id,
  family,
  session,
}: {
  familyId: number;
  variantId: number;
  params: WorkPriceCardParams;
  guard: PoolGuard;
  expansion: Expansion;
  unit: string | null;
  typeOrder: readonly WorkPriceTypeKey[];
  id: string;
  /** Семья карточки: меню правки состава — только при `family.can_edit`. */
  family: WorkPriceFamilyHead;
  /** Правки этой сессии: серая строка «в ожидании» и «ушёл» рисуется по ним. */
  session: SessionChanges;
}) {
  const contextsQ = useWorkPricesContexts(familyId, variantId, params);
  const { stale } = usePoolGuard(guard, contextsQ, () => expansion.vanishVariant(variantId));
  const contexts = contextsQ.data?.contexts;
  const settled = !contextsQ.isFetching;

  // Раскрытый контекст, которого в свежем ответе нет, сворачивается с пометкой.
  const { contexts: openContexts, vanishContext } = expansion;
  useEffect(() => {
    if (contexts === undefined || !settled) return;
    const present = new Set(contexts.map((c) => c.context_id));
    for (const [contextId, variant] of openContexts) {
      if (variant === variantId && !present.has(contextId)) vanishContext(contextId);
    }
  }, [contexts, settled, openContexts, variantId, vanishContext]);

  return (
    <div
      id={id}
      data-testid="context-rows"
      className="relative border-b border-border-default bg-level1 px-6 pr-6 pb-4 pl-14 before:absolute before:top-0 before:bottom-[18px] before:left-[31px] before:w-0.5 before:rounded-[1px] before:bg-rail"
    >
      {stale ? (
        <p role="alert" className="py-3 text-[13px] text-fg-secondary">
          {POOL_CHANGED}
        </p>
      ) : contexts === undefined ? (
        contextsQ.isError ? (
          <p role="alert" className="py-3 text-[13px] text-fg-secondary">
            {apiErrorDetail(contextsQ.error) ?? CTX_LOAD_FAILED}
          </p>
        ) : (
          <div className="flex flex-col gap-2 py-3" data-testid="contexts-skeleton">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        )
      ) : (
        <div className="overflow-hidden rounded-[10px] border border-border-default bg-surface">
          <Table className="border-separate border-spacing-0 text-[12.5px]">
            <TableHeader>
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead className={HEAD}>{CTX_HEAD_NAME}</TableHead>
                <TableHead className={HEAD}>{CTX_HEAD_CONTRACT}</TableHead>
                <TableHead className={`${HEAD} text-right`}>{pricePerUnit(unit)}</TableHead>
                <TableHead className={`${HEAD} text-right`}>{CTX_HEAD_LINES}</TableHead>
                {family.can_edit && <TableHead className={HEAD} />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {contexts.map((context) => {
                const open = openContexts.has(context.context_id);
                const change = session.byContext(context.context_id);
                const waiting = change?.kind === "moved" && change.pending !== null;
                const gone = change !== undefined && !waiting;
                return (
                  <Fragment key={context.context_id}>
                    {context.contracts.map((row, index) => {
                      const far = farLabel(row.ratio);
                      const ref = row.contract;
                      return (
                        <TableRow
                          key={row.contract_id}
                          data-testid="context-row"
                          data-context={context.context_id}
                          aria-expanded={open}
                          onClick={() => expansion.toggleContext(context.context_id, variantId)}
                          className={cn(
                            "cursor-pointer border-0 hover:bg-transparent has-aria-expanded:bg-transparent",
                            gone && "text-fg-tertiary"
                          )}
                        >
                          {index === 0 && (
                            <TableCell
                              rowSpan={context.contracts.length}
                              className={cn(
                                CELL,
                                "relative max-w-[420px] pl-[30px] font-medium",
                                open ? "bg-level2 shadow-[inset_3px_0_0_var(--rail-strong)]" : "hover:bg-surface-hover"
                              )}
                            >
                              <button
                                type="button"
                                aria-expanded={open}
                                aria-label={context.title}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  expansion.toggleContext(context.context_id, variantId);
                                }}
                                className="absolute top-2 left-[9px] size-3.5 cursor-pointer text-fg-tertiary"
                              >
                                <ChevronRight
                                  aria-hidden
                                  className={cn("size-3.5 transition-transform", open && "rotate-90 text-fg")}
                                />
                              </button>
                              <span className={cn(gone && "line-through decoration-fg-muted")}>{context.title}</span>
                              <small className="block font-normal text-fg-tertiary">
                                {context.section ?? CTX_NO_SECTION}
                                {context.zone !== null && (
                                  <span className="ml-1.5 inline-block rounded px-1.5 text-[11px] leading-[17px] whitespace-nowrap bg-neutral-soft text-neutral-text">
                                    {ZONE_LABEL[context.zone]}
                                  </span>
                                )}
                              </small>
                              {change !== undefined && (
                                <span
                                  data-testid="context-state"
                                  className={cn(
                                    "mt-1 block text-xs font-normal",
                                    waiting ? "text-info-text dark:text-info" : "text-fg-secondary"
                                  )}
                                >
                                  {change.kind === "excluded"
                                    ? ROW_EXCLUDED
                                    : waiting
                                      ? rowPending(change.toTitle ?? "")
                                      : rowMoved(change.toTitle ?? "")}
                                </span>
                              )}
                            </TableCell>
                          )}
                          <TableCell className={cn(CELL, open && "bg-level2")}>
                            {ref.object_title}
                            <small className="block text-fg-tertiary">
                              {[ref.contractor_title, ref.number, ref.month === null ? null : monthLabel(ref.month)]
                                .filter((part) => part !== null && part !== "")
                                .join(" · ")}
                            </small>
                          </TableCell>
                          <TableCell className={cn(CELL, "w-[150px] text-right tabular-nums", open && "bg-level2")}>
                            {rub(row.price)}
                            {far !== null && (
                              <span data-testid="context-far" className="block text-[11px] whitespace-nowrap text-delta-up">
                                {far}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className={cn(CELL, "text-right tabular-nums", open && "bg-level2")}>{row.lines}</TableCell>
                          {index === 0 && family.can_edit && (
                            <TableCell
                              rowSpan={context.contracts.length}
                              className={cn(CELL, "w-12 text-right", open && "bg-level2")}
                              onClick={(event) => event.stopPropagation()}
                            >
                              {change === undefined && (
                                <CompositionMenu
                                  contextId={context.context_id}
                                  contextTitle={context.title}
                                  family={family}
                                  session={session}
                                />
                              )}
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                    {open && (
                      <TableRow className="border-0 hover:bg-transparent has-aria-expanded:bg-transparent">
                        <TableCell
                          colSpan={family.can_edit ? 5 : 4}
                          className="border-b border-border-default bg-level2 p-0 pr-3 pb-3.5 pl-[30px] whitespace-normal"
                        >
                          <EstimateLines
                            familyId={familyId}
                            contextId={context.context_id}
                            contextTitle={context.title}
                            params={params}
                            guard={guard}
                            unit={unit}
                            typeOrder={typeOrder}
                            onVanished={() => expansion.vanishContext(context.context_id)}
                          />
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
