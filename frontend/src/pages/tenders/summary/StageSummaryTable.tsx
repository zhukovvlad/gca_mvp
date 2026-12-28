import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { exactMoney } from "@/components/tenders/biddingModel";
import { ExactTip } from "@/components/tenders/cardParts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { deltaUnit, formatInUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { Decimal, StageSummary, StageSummaryColumn, StageSummaryRow } from "@/types/domain";

import * as copy from "./cellCopy";
import { CELL_CLASS, CHANGE_COL_CLASS, FIRST_COL_CLASS, HEAD_CLASS } from "./cellLayout";
import { WORKS_BUTTON_LABEL } from "./drilldownCopy";
import { pickAmount, printedView, type VatView } from "./moneyView";
import { PositionDrilldown } from "./PositionDrilldown";
import { ChangeBadge, ContributionValue, SummaryCell, SummaryTotalCell } from "./SummaryCell";
import {
  hasAnyAmount,
  isChangedRow,
  isZeroAmount,
  orderedArticles,
  signClass,
  signedAmount,
  unitOfCells,
  type ArticleOrder,
} from "./summaryModel";

/**
 * Таблица свода по статьям: «Итого» сверху, статьи, «Без статьи» последней, под таблицей — остаток, сверка
 * с файлом и счётчики.
 */

interface WorksProps {
  tenderId: number;
  offerIds: number[];
  columnsCount: number;
  openIds: Set<number>;
  mountedIds: Set<number>;
  onToggle: (id: number) => void;
}

interface RowContext {
  view: VatView;
  max: number;
  litId: number | null;
  expandedIds: Set<number>;
  onToggle: (id: number) => void;
  works: WorksProps;
}

const CODE_CLASS = "mt-0.5 min-w-[26px] flex-none text-sm font-normal text-fg-tertiary";

const rowClass = "group border-0 hover:bg-transparent";

function CategoryRowGroup({ row, depth, context }: { row: StageSummaryRow; depth: number; context: RowContext }) {
  const { view, max, expandedIds, onToggle, works } = context;
  const id = row.work_category_id;
  const children = row.children.filter(hasAnyAmount);
  const isOpen = id !== null && expandedIds.has(id);
  // Кнопка «Работы» — по полю ответа, а не по детям: бывают работы без подстатей и подстатьи без своих строк.
  const showWorks = id !== null && row.has_drilldown_rows;
  const worksOpen = id !== null && works.openIds.has(id);
  const unit = unitOfCells(row.cells);
  const lit = id !== null && id === context.litId;

  return (
    <>
      <TableRow
        id={id === null ? undefined : `r${id}`}
        data-testid={`row-${id ?? row.code ?? "row"}`}
        data-lit={lit || undefined}
        className={cn(
          rowClass,
          depth === 0 ? "font-semibold" : "[&>td]:bg-section-header",
          lit && "[&>td]:bg-key",
        )}
      >
        <TableCell
          className={cn(
            CELL_CLASS,
            FIRST_COL_CLASS,
            "bg-surface",
            depth === 1 && "pl-[34px] max-[1340px]:pl-[34px] max-[1000px]:pl-3",
            depth > 1 && "pl-[62px] max-[1340px]:pl-[62px] max-[1000px]:pl-3",
          )}
        >
          <div className="flex items-start gap-1.5 max-[1000px]:flex-wrap">
            {children.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                aria-expanded={isOpen}
                aria-label={copy.expandLabel(isOpen, row.title)}
                onClick={() => id !== null && onToggle(id)}
                className="size-6 flex-none rounded-md border-0 p-0 text-fg-secondary hover:bg-key aria-expanded:bg-transparent aria-expanded:text-fg-secondary dark:hover:bg-key"
              >
                <ChevronDown aria-hidden className={cn("size-4 transition-transform", !isOpen && "-rotate-90")} />
              </Button>
            ) : (
              <span aria-hidden className="size-6 flex-none" />
            )}
            {row.code && (
              <span data-testid="row-code" className={CODE_CLASS}>
                {row.code}
              </span>
            )}
            <span data-testid="row-title" className="min-w-0 pt-px break-words text-fg">
              {row.title}
            </span>
            {showWorks && (
              <Button
                type="button"
                variant="outline"
                aria-expanded={worksOpen}
                onClick={() => works.onToggle(id)}
                className="h-auto min-h-6 flex-none cursor-pointer rounded-md border-border-default bg-surface px-2 py-px text-sm font-normal whitespace-nowrap text-fg-secondary hover:bg-key hover:text-key-fg aria-expanded:bg-key aria-expanded:text-key-fg dark:border-border-default dark:bg-surface dark:hover:bg-key"
              >
                {`${WORKS_BUTTON_LABEL} · ${row.drilldown_group_count}`}
              </Button>
            )}
          </div>
        </TableCell>
        {row.cells.map((cell, index) => (
          <SummaryCell key={index} cell={cell} view={view} unit={unit} />
        ))}
        <TableCell data-testid="bargain-cell" className={cn(CELL_CLASS, CHANGE_COL_CLASS, "font-semibold")}>
          <ChangeBadge change={row.bargain} view={view} dashOnNone />
        </TableCell>
        <TableCell data-testid="contribution-cell" className={cn(CELL_CLASS, "font-semibold")}>
          <ContributionValue contribution={row.contribution} view={view} max={max} />
        </TableCell>
      </TableRow>
      {isOpen &&
        children.map((child) => (
          <CategoryRowGroup
            key={child.work_category_id ?? child.code ?? "child"}
            row={child}
            depth={depth + 1}
            context={context}
          />
        ))}
      {/* Блок монтируется после первого раскрытия и остаётся ради кэша запроса. */}
      {id !== null && works.mountedIds.has(id) && (
        <PositionDrilldown
          tenderId={works.tenderId}
          workCategoryId={id}
          articleCode={row.code ?? ""}
          offerIds={works.offerIds}
          columnsCount={works.columnsCount}
          open={worksOpen}
          view={view}
          contributionMax={max}
        />
      )}
    </>
  );
}

/** Расхождение с файлом; копейки, не дотянувшие до рубля, называются точно, а не «0 ₽». */
function deltaText(delta: Decimal) {
  const rounded = formatInUnit(delta, deltaUnit(delta, null));
  return isZeroAmount(rounded) && !isZeroAmount(delta) ? exactMoney(delta) : rounded;
}

function ConvergenceMark({ convergence }: { convergence: StageSummaryColumn["convergence"] }) {
  if (convergence.converged === true) return null;
  return (
    <span data-testid="convergence" className="text-warning-text">
      {convergence.converged === false && convergence.delta !== null ? (
        <ExactTip exact={exactMoney(convergence.delta, "gross")}>{copy.diverged(deltaText(convergence.delta))}</ExactTip>
      ) : (
        copy.CANNOT_VERIFY
      )}
    </span>
  );
}

function TableNotes({ summary, view }: { summary: StageSummary; view: VatView }) {
  const { columns, remainder, kpi } = summary;
  const rest = pickAmount(remainder?.amount ?? null, view);
  const unallocated = pickAmount(remainder?.unallocated ?? null, view);
  const unchecked = columns.filter((column) => column.convergence.converged !== true);
  const empty = summary.rows.filter((row) => !hasAnyAmount(row)).map((row) => row.title);

  return (
    <div className="max-w-[110ch] space-y-1 px-0.5 pt-2 text-sm text-fg-secondary">
      {rest !== null && !isZeroAmount(rest) && (
        <p data-testid="remainder">
          {copy.remainderNote(
            signedAmount(rest).text,
            unallocated === null || isZeroAmount(unallocated) ? null : signedAmount(unallocated).text,
          )}
        </p>
      )}
      <p data-testid="notes">
        {unchecked.length === 0
          ? copy.ALL_CONVERGED
          : unchecked
              .map((column) =>
                column.convergence.converged === false && column.convergence.delta !== null
                  ? copy.divergedNote(column.stage_no, deltaText(column.convergence.delta))
                  : copy.cannotVerifyNote(column.stage_no),
              )
              .join(" ")}{" "}
        {copy.countsNote(
          kpi.last_stage_positions.toLocaleString("ru-RU"),
          kpi.categories_with_amount,
          kpi.categories_total,
        )}
        {empty.length > 0 && ` ${copy.noAmountsNote(empty)}`} {copy.NOMINAL_PRICE_CAPTION}
      </p>
    </div>
  );
}

export function StageSummaryTable({
  summary,
  tenderId,
  offerIds,
  allocateLink,
  view = "gross",
  order = "catalog",
  onlyChanged = false,
  litId = null,
}: {
  summary: StageSummary;
  tenderId: number;
  offerIds: number[];
  /**
   * Ссылка «разнести» строки «Без статьи», по `round_id` колонки: разнос принадлежит этапу. Обязательный
   * проп, чтобы кнопка не осталась неподключённой; таблица решает только, показывать ли её.
   */
  allocateLink: (roundId: number) => ReactNode;
  view?: VatView;
  order?: ArticleOrder;
  onlyChanged?: boolean;
  /** Статья, к которой только что перешли. */
  litId?: number | null;
}) {
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [openIds, setOpenIds] = useState<Set<number>>(() => new Set());
  const [mountedIds, setMountedIds] = useState<Set<number>>(() => new Set());

  const toggled = (set: Set<number>, id: number) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const { columns, unallocated, total, kpi } = summary;
  const shown = orderedArticles(summary, order).filter(hasAnyAmount);
  const rows = onlyChanged ? shown.filter(isChangedRow) : shown;
  // `Number` здесь — только масштаб полосок.
  const max = Math.max(1, ...shown.map((row) => Math.abs(Number(pickAmount(row.contribution.value, view) ?? 0))));
  const context: RowContext = {
    view,
    max,
    litId,
    expandedIds,
    onToggle: (id) => setExpandedIds((prev) => toggled(prev, id)),
    works: {
      tenderId,
      offerIds,
      columnsCount: columns.length,
      openIds,
      mountedIds,
      onToggle: (id) => {
        setMountedIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
        setOpenIds((prev) => toggled(prev, id));
      },
    },
  };

  const totalUnit = unitOfCells(total.cells);
  const unallocatedUnit = unitOfCells(unallocated.cells);
  const bargain = pickAmount(kpi.first_to_last.amount, view);
  const first = columns[0];
  const last = columns[columns.length - 1];

  return (
    <div>
      <div className="rounded-lg border border-border-subtle bg-surface">
        <Table className="text-base [&_tr:last-child>td]:border-b-0">
          <TableHeader>
            <TableRow className="border-0 hover:bg-transparent">
              <TableHead className={cn(HEAD_CLASS, FIRST_COL_CLASS, "bg-surface")}>{copy.ARTICLE_HEAD}</TableHead>
              {columns.map((column) => (
                <TableHead key={column.offer_id} className={cn(HEAD_CLASS, "min-w-[104px]")}>
                  {copy.stageName(column.stage_no)}
                  <span className="block font-normal">
                    {column.held_on ? formatDate(column.held_on) : copy.noDate}
                  </span>
                  {/* Не участвует в расчёте ширины: переносится внутри колонки, а не расширяет её. */}
                  {column.manual_overrides.count > 0 && (
                    <span className="block w-0 min-w-full font-normal">
                      {copy.manualOverrides(column.manual_overrides.count, formatDate(column.manual_overrides.last_at))}
                    </span>
                  )}
                </TableHead>
              ))}
              <TableHead className={cn(HEAD_CLASS, CHANGE_COL_CLASS, "min-w-[92px]")}>
                {copy.CHANGE_HEAD}
                <span className="block font-normal">{copy.changeHeadSub(first.stage_no, last.stage_no)}</span>
              </TableHead>
              <TableHead className={cn(HEAD_CLASS, "w-[270px] max-[1340px]:w-[200px]")}>
                {copy.CONTRIBUTION_HEAD}
                <span className="block font-normal">{copy.CONTRIBUTION_HEAD_SUB}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow data-testid="row-total" className={cn(rowClass, "font-semibold [&>td]:bg-surface-sunken")}>
              <TableCell className={cn(CELL_CLASS, FIRST_COL_CLASS)}>{copy.TOTAL_ROW}</TableCell>
              {total.cells.map((cell, index) => (
                <SummaryTotalCell
                  key={index}
                  cell={cell}
                  view={view}
                  unit={totalUnit}
                  extra={
                    columns[index].convergence.converged === true ? undefined : (
                      <ConvergenceMark convergence={columns[index].convergence} />
                    )
                  }
                />
              ))}
              <TableCell data-testid="total-change" className={cn(CELL_CLASS, CHANGE_COL_CLASS)}>
                <ChangeBadge change={kpi.first_to_last} view={view} dashOnNone />
              </TableCell>
              <TableCell data-testid="total-contribution" className={CELL_CLASS}>
                {bargain === null ? (
                  "—"
                ) : (
                  <span className={signClass(signedAmount(bargain).sign)}>
                    <ExactTip exact={exactMoney(bargain, printedView(kpi.first_to_last.amount, view))}>
                      {signedAmount(bargain).text}
                    </ExactTip>
                  </span>
                )}
              </TableCell>
            </TableRow>
            {rows.map((row) => (
              <CategoryRowGroup
                key={row.work_category_id ?? row.code ?? "row"}
                row={row}
                depth={0}
                context={context}
              />
            ))}
            <TableRow data-testid="row-unallocated" className={rowClass}>
              <TableCell className={cn(CELL_CLASS, FIRST_COL_CLASS, "bg-surface")}>
                <div className="flex items-start gap-1.5">
                  <span aria-hidden className="size-6 flex-none" />
                  <span data-testid="row-code" className={CODE_CLASS}>
                    —
                  </span>
                  <span className="min-w-0 pt-px font-semibold">
                    {copy.UNALLOCATED_TITLE}
                    <span className="block text-sm font-normal text-fg-secondary">{copy.UNALLOCATED_SUB}</span>
                  </span>
                </div>
              </TableCell>
              {unallocated.cells.map((cell, index) =>
                cell.rows.row_count > 0 ? (
                  <SummaryCell
                    key={index}
                    cell={cell}
                    view={view}
                    unit={unallocatedUnit}
                    extra={allocateLink(columns[index].round_id)}
                  />
                ) : (
                  <TableCell key={index} className={CELL_CLASS}>
                    <span className="text-fg-tertiary">{copy.NO_UNALLOCATED}</span>
                  </TableCell>
                ),
              )}
              <TableCell className={cn(CELL_CLASS, CHANGE_COL_CLASS)}>
                <span className="text-fg-tertiary" title={copy.REASON_LABEL.unallocated}>
                  {copy.NO_PERCENT_UNALLOCATED}
                </span>
              </TableCell>
              <TableCell className={CELL_CLASS}>
                <ContributionValue contribution={unallocated.contribution} view={view} max={max} />
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      <TableNotes summary={summary} view={view} />
    </div>
  );
}
