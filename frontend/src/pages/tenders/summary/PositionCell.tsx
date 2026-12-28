import { TableCell } from "@/components/ui/table";
import type { MoneyUnit } from "@/lib/moneyUnit";
import { cn } from "@/lib/utils";
import type { StagePositionsCell } from "@/types/domain";

import { REASON_LABEL } from "./cellCopy";
import { CELL_CLASS } from "./cellLayout";
import { estimateRowsLabel, QUANTITY_CHANGED_TITLE } from "./drilldownCopy";
import { formatQuantity } from "./drilldownData";
import type { VatView } from "./moneyView";
import { changeRepeatsState, unitOfCells } from "./summaryModel";
import { AmountValue, ChangeBadge } from "./SummaryCell";

/** Клетка работы раскрытия — три этажа: сумма или слово, строки сметы и объём, изменение к прошлому этапу. */
export function PositionCell({
  cell,
  rowCountChanged,
  view = "gross",
  unit,
}: {
  cell: StagePositionsCell;
  /** Число строк сметы группы сменилось с прошлой колонки присутствия (`estimateRowsChangedPerCell`). */
  rowCountChanged: boolean;
  view?: VatView;
  unit?: MoneyUnit;
}) {
  const { state, amount, amount_unavailable_reason, quantity, quantity_unit, quantity_changed, estimate_rows, change } =
    cell;
  const showChange =
    amount_unavailable_reason === null && !changeRepeatsState(state, change) && change.kind !== "none";
  // Счётчик строк печатается, когда их больше одной или число сменилось: иначе он ничего не говорит.
  const showsRowCount = estimate_rows > 0 && (estimate_rows > 1 || rowCountChanged);
  const formatted = formatQuantity(quantity);
  // Единица импортируется отдельно от количества и бывает неизвестной при известном числе.
  const quantityLabel =
    formatted === null ? null : quantity_unit === null ? formatted : `${formatted} ${quantity_unit}`;
  const tierText = [showsRowCount ? estimateRowsLabel(estimate_rows) : null, quantityLabel]
    .filter((part): part is string => part !== null)
    .join(" · ");

  return (
    <TableCell
      className={CELL_CLASS}
      title={amount_unavailable_reason ? REASON_LABEL[amount_unavailable_reason] : undefined}
    >
      <AmountValue
        state={state}
        amount={amount}
        unavailable={amount_unavailable_reason !== null}
        view={view}
        unit={unit ?? unitOfCells([cell])}
      />
      {tierText !== "" && (
        <span
          data-testid="cell-quantity"
          // Разные объёмы строк перечисляются через «+» и бывают длинными: этаж переносится, колонку не раздувает.
          className={cn(
            "block whitespace-normal",
            quantity_changed || rowCountChanged ? "text-warning-text" : "text-fg-secondary",
          )}
          title={quantity_changed ? QUANTITY_CHANGED_TITLE : undefined}
        >
          {tierText}
        </span>
      )}
      {showChange && (
        <span className="block text-fg-secondary">
          <ChangeBadge change={change} view={view} />
        </span>
      )}
    </TableCell>
  );
}
