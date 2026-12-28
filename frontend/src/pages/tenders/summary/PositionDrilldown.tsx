import { Tag } from "@/components/tenders/cardParts";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { apiErrorCode, useStagePositions } from "@/services/queries";
import type { StagePositionsRow, StageSummaryErrorCode } from "@/types/domain";

import { ERROR_LABEL, REASON_LABEL } from "./cellCopy";
import { CELL_CLASS, CHANGE_COL_CLASS, FIRST_COL_CLASS } from "./cellLayout";
import {
  AMBIGUOUS_PILL,
  DRILLDOWN_ERROR_LABEL,
  NO_ROWS_LABEL,
  RETRY_LABEL,
  UNMATCHED_HINT,
  UNMATCHED_PILL_LABEL,
  WORKS_LOADING,
  collapsedTitle,
  extraPill,
  restTitle,
  worksHeading,
} from "./drilldownCopy";
import { drilldownRowKey, estimateRowsChangedPerCell, showsLot } from "./drilldownData";
import { pickAmount, type VatView } from "./moneyView";
import { PositionCell } from "./PositionCell";
import { unitOfCells } from "./summaryModel";
import { ChangeBadge, ContributionValue } from "./SummaryCell";

/**
 * Раскрытие статьи — строки той же таблицы свода под строкой статьи: фрагмент из `<tr>`, поэтому вне
 * `<tbody>` не монтируется. Число на кнопке «Работы» берётся из свода, а не отсюда.
 */

/** Короткое имя вида строки для `data-testid` — используется тестами и
 *  приёмкой стенда, полные значения `StagePositionsRowKind` для разметки не
 *  годятся (длиннее и содержат подчёркивания там, где короче нагляднее). */
const ROW_TESTID: Record<StagePositionsRow["kind"], string> = {
  position: "position",
  additional_works: "extra",
  unmatched: "unmatched",
  collapsed_appeared_disappeared: "collapsed",
  rest: "rest",
};

/**
 * Наименование строки — обрезано двумя строками, полный текст в `title`
 * (§2.10). У свёрнутых строк (`collapsed_appeared_disappeared`, `rest`)
 * подпись не файловая, а сгенерированная (`collapsedTitle`/`restTitle` по
 * `group_count`), и приглушённым тоном (§2.3): `title` сервера у них пуст, и
 * показывать его во `title`-атрибуте нечем и незачем.
 */
function DrilldownRowTitle({ row }: { row: StagePositionsRow }) {
  if (row.kind === "collapsed_appeared_disappeared") {
    return <span className="line-clamp-2 text-fg-secondary">{collapsedTitle(row.group_count ?? 0)}</span>;
  }
  if (row.kind === "rest") {
    return <span className="line-clamp-2 text-fg-secondary">{restTitle(row.group_count ?? 0)}</span>;
  }
  return (
    <span className="line-clamp-2" title={row.title}>
      {row.title}
    </span>
  );
}

/** Пилюли строки — «несколько строк сметы», допработа (со ссылкой и, при
 *  нескольких лотах, лотом, §2.7) либо диагностическая подсказка (§2.7). */
function DrilldownRowPills({ row, lotShown }: { row: StagePositionsRow; lotShown: boolean }) {
  return (
    <>
      {row.ambiguous && <Tag>{AMBIGUOUS_PILL}</Tag>}
      {row.kind === "additional_works" && (
        <Tag>{extraPill(row.chapter_ref_raw ?? "", lotShown ? row.lot_key : null)}</Tag>
      )}
      {row.kind === "unmatched" && (
        <span title={UNMATCHED_HINT}>
          <Tag>{UNMATCHED_PILL_LABEL}</Tag>
        </span>
      )}
    </>
  );
}

/**
 * `rowKey` — вычислен ОДИН РАЗ вызывающей стороной (`drilldownRowKey(row)`) и
 * передан сюда как проп, а не пересчитан внутри: тот же локал идёт и в
 * React-`key` карты `.map` (недоступен внутри дочернего компонента — `key` не
 * попадает в `props`), и в `data-row-key` этой строки. Единое выражение —
 * не стиль, а гарантия: правка, поменявшая ключ, не может тихо оставить
 * атрибут со старым значением, потому что атрибуту неоткуда взять другое
 * число (находка ревью 31.08.2026 — компонентный тест на `showsLot`/`extraPill`
 * уже ловил ровно такой разрыв «функция правильна, вызов забыт»; `row_key`
 * был в той же слепой зоне: `key` React не наблюдаем тестом напрямую).
 */
function DrilldownRow({
  row,
  rowKey,
  lotShown,
  view,
  max,
}: {
  row: StagePositionsRow;
  rowKey: string;
  lotShown: boolean;
  view: VatView;
  max: number;
}) {
  // Полная трасса строки уже здесь (`row.cells`, все колонки этапов) — этого
  // достаточно, чтобы получить «число строк сметы сменилось с прошлого
  // присутствия» БЕЗ изменения контракта (`drilldownData.ts`, докстрок
  // `estimateRowsChangedPerCell`; закрывает бывший `docs/TECH_DEBT.md`,
  // пункт 26). Считается один раз на рендер строки, а не внутри `PositionCell`
  // — иначе каждой ячейке пришлось бы видеть соседние, которых у неё нет.
  const rowCountChanged = estimateRowsChangedPerCell(row.cells);
  const unit = unitOfCells(row.cells);
  return (
    <TableRow
      data-testid={`drill-row-${ROW_TESTID[row.kind]}`}
      data-row-key={rowKey}
      className="group border-0 text-sm hover:bg-transparent [&>td]:bg-surface-sunken"
    >
      <TableCell className={cn(CELL_CLASS, FIRST_COL_CLASS, "pl-[62px] max-[1340px]:pl-[62px] max-[1000px]:pl-3")}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-[3px]">
          <DrilldownRowTitle row={row} />
          <DrilldownRowPills row={row} lotShown={lotShown} />
        </div>
      </TableCell>
      {row.cells.map((cell, index) => (
        <PositionCell key={index} cell={cell} rowCountChanged={rowCountChanged[index]} view={view} unit={unit} />
      ))}
      <TableCell className={cn(CELL_CLASS, CHANGE_COL_CLASS)}>
        <ChangeBadge change={row.bargain} view={view} dashOnNone />
      </TableCell>
      <TableCell className={CELL_CLASS}>
        <ContributionValue contribution={row.contribution} view={view} max={max} testId="drill-contribution" />
      </TableCell>
    </TableRow>
  );
}

export interface PositionDrilldownProps {
  tenderId: number;
  workCategoryId: number;
  articleCode: string;
  offerIds: number[];
  /** Число выбранных колонок этапов — определяет `colSpan = columnsCount + 3`
   *  строк-заглушек (наименование + «Торг» + «Вклад»). */
  columnsCount: number;
  /**
   * Блок свёрнут своей кнопкой — строки не рисуются, но компонент остаётся
   * смонтированным (пока видима сама строка статьи, §2.1). Хук ниже НЕ
   * зависит от `open`: компонент монтируется только после первого раскрытия
   * (Task 11), и повторное сворачивание/раскрытие не должно посылать запрос
   * заново — эту работу делает `staleTime`/`gcTime: Infinity` хука (Task 8).
   */
  open: boolean;
  view?: VatView;
  /** Самый большой вклад статей свода — общий масштаб полосок; без него — по самим работам. */
  contributionMax?: number;
}

const rowsMax = (rows: StagePositionsRow[], view: VatView) =>
  // `Number` здесь — только доля полоски.
  Math.max(0, ...rows.map((row) => Math.abs(Number(pickAmount(row.contribution.value, view) ?? 0))));

export function PositionDrilldown({
  tenderId,
  workCategoryId,
  articleCode,
  offerIds,
  columnsCount,
  open,
  view = "gross",
  contributionMax,
}: PositionDrilldownProps) {
  const { data, isPending, isError, error, refetch } = useStagePositions(tenderId, workCategoryId, offerIds, true);

  if (!open) return null;

  const colSpan = columnsCount + 3;

  if (isPending) {
    return (
      <TableRow>
        <TableCell colSpan={colSpan} className="bg-surface-sunken pl-[62px]">
          <span role="status" aria-label={WORKS_LOADING} className="grid max-w-xl gap-2">
            {[0, 1, 2].map((bar) => (
              <i key={bar} className="block h-3 rounded-md bg-line-track opacity-60" />
            ))}
          </span>
        </TableCell>
      </TableRow>
    );
  }

  if (isError) {
    const code = apiErrorCode(error) as StageSummaryErrorCode | undefined;
    const reasonText = code && code in ERROR_LABEL ? ERROR_LABEL[code] : null;
    return (
      <TableRow>
        <TableCell colSpan={colSpan}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-secondary">
              {DRILLDOWN_ERROR_LABEL}
              {reasonText ? `: ${reasonText}` : ""}
            </span>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              {RETRY_LABEL}
            </Button>
          </div>
        </TableCell>
      </TableRow>
    );
  }

  if (!data) return null;

  if (data.reason === "no_rows_in_subtree") {
    return (
      <TableRow>
        <TableCell colSpan={colSpan} className="text-fg-tertiary">
          {NO_ROWS_LABEL}
        </TableCell>
      </TableRow>
    );
  }

  if (data.reason === "unknown_vat_base") {
    return (
      <TableRow>
        <TableCell colSpan={colSpan} className="text-fg-tertiary">
          {REASON_LABEL.unknown_vat_base}
        </TableCell>
      </TableRow>
    );
  }

  const lotShown = showsLot(data.rows);

  return (
    <>
      <TableRow data-testid="drill-heading" className="border-0 hover:bg-transparent">
        <TableCell
          colSpan={colSpan}
          className="border-b border-border-subtle bg-surface-sunken py-1.5 pl-[62px] text-sm whitespace-normal text-fg-secondary"
        >
          {worksHeading(articleCode)}
        </TableCell>
      </TableRow>
      {data.rows.map((row) => {
        // Единое вычисление — см. докстрок `DrilldownRow`: `rowKey` идёт и в
        // React-`key`, и в `data-row-key`, из ОДНОГО выражения.
        const rowKey = drilldownRowKey(row);
        return (
          <DrilldownRow
            key={rowKey}
            rowKey={rowKey}
            row={row}
            lotShown={lotShown}
            view={view}
            max={contributionMax ?? rowsMax(data.rows, view)}
          />
        );
      })}
    </>
  );
}
