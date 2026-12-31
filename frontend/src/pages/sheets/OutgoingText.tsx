/** Строка отправляемого текста: ровно то, что пришло в ответе, без дорисовки. */
import { memo, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface TextRowData {
  row_no: number;
  section: boolean;
  number: string;
  title: string;
  unit: string;
  quantity: string;
  comment: string;
}

/** Замены сервера (квадратные скобки) и искомое слово выделяются, сам текст не меняется. */
function marked(text: string, word?: string): ReactNode {
  const masks = "\\[объект\\]|\\[адрес\\]|\\[заказчик\\]|\\[скрыто\\]";
  const escaped = word?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pieces = text.split(new RegExp(`(${masks}${escaped ? `|${escaped}` : ""})`, "g"));
  return pieces.map((piece, i) => {
    if (i % 2 === 0) return piece;
    return piece === word ? (
      <mark key={i} className="rounded-sm bg-warning-soft px-0.5 font-semibold text-inherit">{piece}</mark>
    ) : (
      <span key={i} className="rounded-sm border border-dashed border-border-default bg-surface-sunken px-1">{piece}</span>
    );
  });
}

export const RowText = memo(function RowText({ row, word }: { row: TextRowData; word?: string }) {
  return (
    <>
      <span className="text-fg-secondary">{row.row_no}</span>
      <span className={cn("min-w-0 [overflow-wrap:anywhere]", row.section && "font-semibold")}>
        {row.number && `${row.number} `}
        {marked(row.title, word)}
        {row.comment && (
          <span className="block text-sm font-normal text-fg-secondary">Комментарий: {marked(row.comment, word)}</span>
        )}
      </span>
      <span className="text-right [overflow-wrap:anywhere]">
        {row.quantity} {word ? marked(row.unit, word) : row.unit}
      </span>
    </>
  );
});

/** Сетка строки: номер, текст, количество и, где есть, действие. */
export const ROW_GRID = "grid grid-cols-[34px_minmax(0,1fr)_70px] items-start gap-2.5 sm:grid-cols-[44px_minmax(0,1fr)_110px]";
