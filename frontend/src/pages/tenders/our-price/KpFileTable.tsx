import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { compareDecimalStrings } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { apiErrorDetail, isFieldRefusal, usePutComment } from "@/services/queries";
import type { KpFileHeader, KpFileLineRow, KpFilePreview, KpFileRow } from "@/types/domain";

import { filterFileRows, type KpFileFilter } from "./kpFileFilter";
import { formatMoney, formatPct, formatQuantity, formatShort } from "./money";
import { toneClass } from "./offerTableModel";
import {
  COMMENT_PLACEHOLDER,
  KP_FILE_CANCEL_LABEL,
  KP_FILE_COMMENT_COUNT_LABEL,
  KP_FILE_EDIT_COMMENT_LABEL,
  KP_FILE_EDIT_SHORT,
  KP_FILE_FILTER_EMPTY,
  KP_FILE_FILTER_GROUP,
  KP_FILE_FILTER_LABEL,
  KP_FILE_FORECAST_TAG,
  KP_FILE_OURS_COLUMNS,
  KP_FILE_OURS_COUNT_LABEL,
  KP_FILE_ROWS_TITLE,
  KP_FILE_YEAR_COLUMN,
  KP_FILE_YEARS_TITLE,
  kpFileCountOf,
  kpFileEditAria,
  kpFileLevelLine,
  kpFileSumLabel,
  OFFER_NO_SUM,
  SAVE_LABEL,
} from "./ourPriceCopy";

export interface KpFileTableProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  preview: KpFilePreview;
  /** Правка комментария в ячейке — только `admin`; у остальных тот же текст без кнопок. */
  canEdit: boolean;
  /** Список отправленных файлов: стоит в карточке итогов под подписями листа. */
  sent?: ReactNode;
}

/** Числовые столбцы листа: деньги печатаются строкой ответа с двумя знаками, объём - до трёх, как в книге. */
const MONEY_KEYS: ReadonlySet<string> = new Set(["kp_unit_price", "kp_total", "ours"]);
const NUMERIC_KEYS: ReadonlySet<string> = new Set([...MONEY_KEYS, "quantity", "deviation_pct"]);
/** Текстовые столбцы, которые переносятся по словам. */
const WRAPPED_KEYS: ReadonlySet<string> = new Set(["title", "source", "inflation", "comment"]);
const COLUMN_WIDTH: Partial<Record<string, string>> = {
  title: "min-w-[225px]",
  source: "min-w-[200px] text-sm",
  inflation: "min-w-[200px] text-sm",
  comment: "min-w-[280px] text-sm",
};
/** Отклонение меньше этого по модулю цветом не выделяется. */
const DEVIATION_TONE_FROM = "5";

const FILTERS: readonly KpFileFilter[] = ["all", "ours", "comment"];

/**
 * Текст ячейки по ключу столбца. Значение берётся из ответа как есть: деньги округляются строкой
 * до копеек (`formatMoney`), процент отклонения — общим `formatPct`, `null` - пустая ячейка.
 */
function cellText(row: KpFileLineRow, key: string): string {
  const value = (row as unknown as Record<string, unknown>)[key];
  if (typeof value !== "string" || value === "") return "";
  if (MONEY_KEYS.has(key)) return formatMoney(value, "");
  if (key === "quantity") return formatQuantity(value);
  if (key === "deviation_pct") return formatPct(value);
  return value;
}

function deviationClass(pct: string | null): string | undefined {
  if (pct === null) return undefined;
  if (compareDecimalStrings(pct, DEVIATION_TONE_FROM) !== -1) return toneClass("up");
  return compareDecimalStrings(pct, `-${DEVIATION_TONE_FROM}`) !== 1 ? toneClass("down") : undefined;
}

function Figure({ label, testId, title, children }: { label: string; testId: string; title?: string; children: ReactNode }) {
  return (
    <div data-testid={testId}>
      <span className="block text-fg-secondary">{label}</span>
      <b className="block text-[20px] font-semibold whitespace-nowrap" title={title}>
        {children}
      </b>
    </div>
  );
}

/** Итоги файла и подписи, стоящие над таблицей в книге. */
function FileSummary({ header, rows, sent }: { header: KpFileHeader; rows: KpFileRow[]; sent?: ReactNode }) {
  const lines = rows.filter((row) => row.kind === "line");
  const none = new Set<number>();
  const count = (filter: KpFileFilter) => filterFileRows(rows, filter, none).filter((row) => row.kind === "line").length;
  const total = header.kp_total;
  return (
    <section className="grid grid-cols-[auto_auto_auto_minmax(0,1fr)] items-start gap-x-10 gap-y-4 rounded-md border border-border-subtle bg-surface px-[22px] py-3.5">
      <Figure label={kpFileSumLabel(header.vat_rate)} testId="kp-file-sum" title={total === null ? undefined : formatMoney(total)}>
        {total === null ? OFFER_NO_SUM : `${formatShort(total, { sum: true })}\u00A0₽`}
      </Figure>
      <Figure label={KP_FILE_OURS_COUNT_LABEL} testId="kp-file-count-ours">
        {kpFileCountOf(count("ours"), lines.length)}
      </Figure>
      <Figure label={KP_FILE_COMMENT_COUNT_LABEL} testId="kp-file-count-comment">
        {count("comment")}
      </Figure>
      <div className="min-w-0 border-l border-border-subtle pl-7">
        <div data-testid="kp-file-sheet">
          <p className="text-fg-secondary">
            {header.tender} · {header.object}
          </p>
          <p>{header.vat_label}</p>
          <p>{header.source_label}</p>
          <p>{kpFileLevelLine(header.level_label)}</p>
        </div>
        {sent}
      </div>
    </section>
  );
}

/** Блок лет ИПЦ: в книге стоит над таблицей, на экране — под итогами. */
function InflationYears({ years }: { years: NonNullable<KpFileHeader["inflation_years"]> }) {
  const head = "h-auto px-2.5 py-[7px] text-sm font-medium text-fg-secondary";
  return (
    <section className="w-fit min-w-[360px] rounded-md border border-border-subtle bg-surface px-5 py-4">
      <h2 className="font-semibold text-fg">{KP_FILE_YEARS_TITLE}</h2>
      <Table data-testid="kp-file-years">
        <TableHeader>
          <TableRow className="border-border-subtle hover:bg-transparent">
            <TableHead className={head}>{KP_FILE_YEAR_COLUMN.year}</TableHead>
            <TableHead className={cn(head, "text-right")}>{KP_FILE_YEAR_COLUMN.coefficient}</TableHead>
            <TableHead className={head}>{KP_FILE_YEAR_COLUMN.source}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {years.map((year) => (
            <TableRow key={year.year} className="border-border-subtle hover:bg-transparent">
              <TableCell className="px-2.5 py-[7px]">
                {year.year}
                {year.is_forecast && (
                  <span className="ml-1.5 rounded-sm border border-warning-border bg-warning-soft px-1 text-xs text-warning-text">
                    {KP_FILE_FORECAST_TAG}
                  </span>
                )}
              </TableCell>
              <TableCell className="px-2.5 py-[7px] text-right tabular-nums">{year.coefficient.replace(".", ",")}</TableCell>
              <TableCell className="px-2.5 py-[7px]">{year.source}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

interface CommentCellProps {
  tenderId: number;
  roundId: number;
  offerId: number;
  row: KpFileLineRow;
  canEdit: boolean;
  onEditing: (positionItemId: number, editing: boolean) => void;
}

/**
 * Ячейка комментария: текст как в файле; у `admin` - ещё кнопка правки, по нажатию текст
 * становится полем. Сохранение - та же мутация, что у панели строки; отказ уровня поля
 * (слишком длинный текст) стоит здесь же, остальные отказы показывает тост мутации.
 */
function CommentCell({ tenderId, roundId, offerId, row, canEdit, onEditing }: CommentCellProps) {
  const put = usePutComment(tenderId, roundId, offerId);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = row.comment ?? "";
  const id = row.position_item_id;

  const close = () => {
    setDraft(null);
    onEditing(id, false);
  };
  const save = () => {
    if (draft === null || draft === saved || put.isPending) return;
    put.mutate(
      { positionItemId: id, text: draft },
      {
        onSuccess: close,
        onError: (failure) => {
          if (isFieldRefusal(failure)) setError(apiErrorDetail(failure) ?? "");
        },
      }
    );
  };

  if (draft === null) {
    return (
      <>
        <span className="whitespace-pre-wrap">{saved}</span>
        {canEdit && (
          <>
            {saved === "" ? "" : " "}
            <Button
              type="button"
              variant="link"
              data-testid={`comment-edit-${id}`}
              aria-label={kpFileEditAria(row.title)}
              className="h-auto rounded-sm p-0 align-baseline font-medium text-fg underline"
              onClick={() => {
                setError(null);
                setDraft(saved);
                onEditing(id, true);
              }}
            >
              {KP_FILE_EDIT_SHORT}
            </Button>
          </>
        )}
      </>
    );
  }

  return (
    <div className="space-y-2">
      <Textarea
        value={draft}
        placeholder={COMMENT_PLACEHOLDER}
        aria-label={KP_FILE_EDIT_COMMENT_LABEL}
        aria-invalid={error !== null || undefined}
        className="min-h-28 bg-surface"
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
      />
      {error !== null && (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="button" data-testid={`comment-save-${id}`} disabled={draft === saved || put.isPending} onClick={save}>
          {SAVE_LABEL}
        </Button>
        <Button type="button" variant="outline" onClick={close}>
          {KP_FILE_CANCEL_LABEL}
        </Button>
      </div>
    </div>
  );
}

const HEAD_CELL =
  "h-auto px-2.5 py-[7px] align-bottom text-sm leading-[1.3] font-medium whitespace-normal text-fg-secondary";
const OURS_CELL = "bg-surface-sunken";

/**
 * Итоги и таблица «как в файле»: столбцы и строки - из ответа предпросмотра. Раздел подрядчика - строка
 * на всю ширину; наши столбцы выделены фоном. Сортировок нет: порядок строк - порядок книги; отборы над
 * таблицей меняют только показ, выгружается всегда весь файл.
 */
export function KpFileTable({ tenderId, roundId, offerId, preview, canEdit, sent }: KpFileTableProps) {
  const { columns, rows, header } = preview;
  const [filter, setFilter] = useState<KpFileFilter>("all");
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const shown = filterFileRows(rows, filter, editing);
  const onEditing = (id: number, open: boolean) =>
    setEditing((previous) => {
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="space-y-3">
      <FileSummary header={header} rows={rows} sent={sent} />
      {header.inflation_years !== null && <InflationYears years={header.inflation_years} />}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5">
        <h2 className="text-lg font-semibold text-fg">{KP_FILE_ROWS_TITLE}</h2>
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={0}
          aria-label={KP_FILE_FILTER_GROUP}
          className="overflow-hidden rounded-sm border border-border-default bg-surface"
          value={[filter]}
          onValueChange={(value) => {
            // Нажатая кнопка не снимается: отбор всегда один из трёх.
            if (value.length > 0) setFilter(value[0] as KpFileFilter);
          }}
        >
          {FILTERS.map((item) => (
            <ToggleGroupItem
              key={item}
              value={item}
              className="rounded-none border-0 not-last:border-r not-last:border-border-default aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            >
              {KP_FILE_FILTER_LABEL[item]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {filter !== "all" && shown.length === 0 ? (
        <p
          data-testid="kp-file-filter-empty"
          className="rounded-md border border-border-subtle bg-surface px-5 py-4 text-fg-secondary"
        >
          {KP_FILE_FILTER_EMPTY[filter]}
        </p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border-subtle bg-surface">
          <Table data-testid="kp-file-table" className="text-base">
            <TableHeader>
              <TableRow className="border-border-subtle hover:bg-transparent">
                {columns.map((column) => {
                  const ours = KP_FILE_OURS_COLUMNS.has(column.key);
                  return (
                    <TableHead
                      key={column.key}
                      data-ours={ours ? "true" : undefined}
                      className={cn(HEAD_CELL, NUMERIC_KEYS.has(column.key) && "text-right", ours && OURS_CELL)}
                    >
                      {column.title}
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((row) =>
                row.kind === "section" ? (
                  <TableRow
                    key={row.position_item_id}
                    data-testid={`kp-section-${row.position_item_id}`}
                    className="border-border-subtle bg-surface-sunken hover:bg-surface-sunken"
                  >
                    <TableCell colSpan={columns.length} className="px-2.5 py-[7px] text-sm whitespace-normal text-fg-secondary">
                      {row.number !== null && row.number !== "" && <b className="font-semibold">{row.number} </b>}
                      {row.title}
                    </TableCell>
                  </TableRow>
                ) : (
                  <TableRow
                    key={row.position_item_id}
                    data-testid={`kp-line-${row.position_item_id}`}
                    className="border-border-subtle hover:bg-transparent"
                  >
                    {columns.map((column) => {
                      const ours = KP_FILE_OURS_COLUMNS.has(column.key);
                      return (
                        <TableCell
                          key={column.key}
                          data-testid={`cell-${row.position_item_id}-${column.key}`}
                          data-ours={ours ? "true" : undefined}
                          className={cn(
                            "px-2.5 py-[7px] align-top",
                            NUMERIC_KEYS.has(column.key) && "text-right tabular-nums",
                            // Текстовые столбцы переносятся: иначе «Источник» растягивает таблицу
                            // шире экрана и «Комментарий» уезжает за прокрутку.
                            WRAPPED_KEYS.has(column.key) && "whitespace-normal",
                            COLUMN_WIDTH[column.key],
                            column.key === "ours" && "font-semibold",
                            column.key === "deviation_pct" && deviationClass(row.deviation_pct),
                            ours && OURS_CELL
                          )}
                        >
                          {column.key === "comment" ? (
                            <CommentCell
                              tenderId={tenderId}
                              roundId={roundId}
                              offerId={offerId}
                              row={row}
                              canEdit={canEdit}
                              onEditing={onEditing}
                            />
                          ) : (
                            cellText(row, column.key)
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                )
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
