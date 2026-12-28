import type { ReactNode } from "react";

import { exactMoney, formatPctValue } from "@/components/tenders/biddingModel";
import { ExactTip, Sum, Tag } from "@/components/tenders/cardParts";
import { TableCell } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type {
  CellState,
  MoneyPair,
  StageSummaryCell,
  StageSummaryChange,
  StageSummaryRow,
  StageSummaryTotalCell,
} from "@/types/domain";

import {
  ABSENT_TITLE,
  incomplete,
  KIND_LABEL,
  NO_VAT_BASE,
  notFinite,
  REASON_LABEL,
  STATE_LABEL,
  withoutPct,
} from "./cellCopy";
import { CELL_CLASS } from "./cellLayout";
import { pickAmount, printedView, type VatView } from "./moneyView";
import { changeRepeatsState, signClass, signedAmount, unitOfCells } from "./summaryModel";

/**
 * Клетки таблицы свода. Всё рисуется по своему полю ответа: состояние клетки, вид изменения и причина
 * недоступности суммы приходят порознь и друг из друга не выводятся.
 */

/** Значок изменения: процент, рубли без процента или слово. */
export function ChangeBadge({
  change,
  view = "gross",
  dashOnNone,
}: {
  change: StageSummaryChange;
  view?: VatView;
  dashOnNone?: boolean;
}) {
  let content: ReactNode;
  let toneClass: string | undefined;
  switch (change.kind) {
    case "percent": {
      const pct = change.pct === null ? null : formatPctValue(change.pct);
      content = pct?.text ?? "—";
      toneClass = pct?.tone ? signClass(pct.tone === "up" ? 1 : -1) : undefined;
      break;
    }
    case "abs_only": {
      const value = pickAmount(change.amount, view);
      if (value === null) {
        content = "—";
        break;
      }
      const amount = signedAmount(value);
      toneClass = signClass(amount.sign);
      content = (
        <ExactTip exact={exactMoney(value, printedView(change.amount, view))}>{withoutPct(amount.text)}</ExactTip>
      );
      break;
    }
    case "appeared":
    case "reappeared":
    case "disappeared":
      content = <Tag>{KIND_LABEL[change.kind]}</Tag>;
      break;
    case "removed":
      content = <Tag tone="warn">{KIND_LABEL.removed}</Tag>;
      break;
    case "none":
      content = dashOnNone ? "—" : null;
      break;
    default: {
      const exhaustive: never = change.kind;
      throw new Error(`Неизвестный вид изменения: ${String(exhaustive)}`);
    }
  }

  return (
    <span data-testid="change" className={toneClass} title={change.reason ? REASON_LABEL[change.reason] : undefined}>
      {content}
    </span>
  );
}

/** Сумма или слово на её месте. */
export function AmountValue({
  state,
  amount,
  unavailable,
  view,
  unit,
}: {
  state: CellState;
  amount: MoneyPair | null;
  unavailable: boolean;
  view: VatView;
  unit: MoneyUnit;
}) {
  if (state === "absent") {
    return (
      <span data-testid="cell-dash" className="font-normal text-fg-tertiary" title={ABSENT_TITLE}>
        {STATE_LABEL.absent}
      </span>
    );
  }
  if (state === "removed") return <Tag tone="warn">{STATE_LABEL.removed}</Tag>;
  if (state === "not_evaluated") {
    return <span className="font-normal text-fg-tertiary">{STATE_LABEL.not_evaluated}</span>;
  }
  // Неизвестная ставка гасит только число: состояние клетки от ставки не зависит.
  const value = unavailable ? null : pickAmount(amount, view);
  if (value === null) return <Tag>{NO_VAT_BASE}</Tag>;
  return <Sum amount={value} unit={unit} view={printedView(amount, view)} />;
}

function IncompleteMark({ rows }: { rows: StageSummaryCell["rows"] }) {
  if (rows.rows_with_amount >= rows.row_count) return null;
  const base = incomplete(rows.rows_with_amount, rows.row_count);
  const label = rows.rows_not_finite > 0 ? `${base}; ${notFinite(rows.rows_not_finite)}` : base;
  return (
    <Tooltip>
      <TooltipTrigger aria-label={label} className="mr-1 cursor-help text-warning-text">
        ◐
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

// Изменение под суммой — вторичным цветом; рост и падение значок красит сам.
const SUB_CLASS = "block text-sm font-normal text-fg-secondary";

export function SummaryCell({
  cell,
  view = "gross",
  unit,
  extra,
}: {
  cell: StageSummaryCell;
  view?: VatView;
  /** Общая на этапы строки; без неё — по самой клетке. */
  unit?: MoneyUnit;
  extra?: ReactNode;
}) {
  const { state, amount, amount_unavailable_reason, rows, change } = cell;
  const showChange =
    !amount_unavailable_reason && !changeRepeatsState(state, change) && change.kind !== "none";

  return (
    <TableCell
      className={CELL_CLASS}
      title={amount_unavailable_reason ? REASON_LABEL[amount_unavailable_reason] : undefined}
    >
      <IncompleteMark rows={rows} />
      <AmountValue
        state={state}
        amount={amount}
        unavailable={amount_unavailable_reason !== null}
        view={view}
        unit={unit ?? unitOfCells([cell])}
      />
      {extra && <span className={SUB_CLASS}>{extra}</span>}
      {showChange && (
        <span className={SUB_CLASS}>
          <ChangeBadge change={change} view={view} />
        </span>
      )}
    </TableCell>
  );
}

/** Клетка «Итого»: агрегат, у него нет состояний статьи — нулевой итог печатается числом. */
export function SummaryTotalCell({
  cell,
  view = "gross",
  unit,
  extra,
}: {
  cell: StageSummaryTotalCell;
  view?: VatView;
  unit?: MoneyUnit;
  extra?: ReactNode;
}) {
  const { amount, amount_unavailable_reason, rows, change } = cell;

  return (
    <TableCell
      className={CELL_CLASS}
      title={amount_unavailable_reason ? REASON_LABEL[amount_unavailable_reason] : undefined}
    >
      <IncompleteMark rows={rows} />
      <span className="text-md">
        <AmountValue
          state="amount"
          amount={amount}
          unavailable={amount_unavailable_reason !== null}
          view={view}
          unit={unit ?? unitOfCells([cell])}
        />
      </span>
      {!amount_unavailable_reason && change.kind !== "none" && (
        <span className={SUB_CLASS}>
          <ChangeBadge change={change} view={view} />
        </span>
      )}
      {extra && <span className={cn(SUB_CLASS, "whitespace-normal")}>{extra}</span>}
    </TableCell>
  );
}

/** Вклад в итог: полоска от середины и число. `max` — самый большой вклад статей таблицы, для длины полоски. */
export function ContributionValue({
  contribution,
  view = "gross",
  max,
  testId = "contribution-value",
}: {
  contribution: StageSummaryRow["contribution"];
  view?: VatView;
  max: number;
  testId?: string;
}) {
  const value = pickAmount(contribution.value, view);
  if (value === null) {
    return (
      <span
        data-testid={testId}
        className="font-normal text-fg-tertiary"
        title={contribution.reason ? REASON_LABEL[contribution.reason] : undefined}
      >
        —
      </span>
    );
  }
  const amount = signedAmount(value);
  // `Number` здесь — только доля полоски.
  const share = max > 0 ? Math.min(1, Math.abs(Number(value)) / max) * 50 : 0;
  return (
    <span className="inline-grid grid-cols-[120px_110px] items-center gap-2.5 max-[1340px]:grid-cols-[70px_100px]">
      <span
        aria-hidden
        className="relative block h-2 before:absolute before:-top-1.5 before:-bottom-1.5 before:left-1/2 before:w-px before:bg-border-default before:content-['']"
      >
        {amount.sign !== 0 && (
          <i
            data-bar={amount.sign > 0 ? "up" : "down"}
            style={{ width: `${share.toFixed(1)}%` }}
            className={cn(
              "absolute top-0 h-2 min-w-px",
              amount.sign > 0 ? "left-1/2 rounded-r-sm bg-delta-up-bar" : "right-1/2 rounded-l-sm bg-delta-down-bar",
            )}
          />
        )}
      </span>
      <span data-testid={testId} className={signClass(amount.sign)}>
        <ExactTip exact={exactMoney(value, printedView(contribution.value, view))}>{amount.text}</ExactTip>
      </span>
    </span>
  );
}
