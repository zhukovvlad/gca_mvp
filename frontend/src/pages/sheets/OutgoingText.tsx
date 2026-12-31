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

/** Буква в том же смысле, что у сервера: вместе с «²», но без цифр. */
const LETTER = "[\\p{L}\\p{Nl}\\p{No}]";

/** Замены сервера (квадратные скобки) и написания слова, целиком, выделяются; сам текст не меняется. */
function marked(text: string, spellings: string[] = []): ReactNode {
  const masks = "\\[объект\\]|\\[адрес\\]|\\[заказчик\\]|\\[скрыто\\]";
  const words = spellings.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const pieces = text.split(new RegExp(`(${masks}${words && `|(?<!${LETTER})(?:${words})(?!${LETTER})`})`, "gu"));
  return pieces.map((piece, i) => {
    if (i % 2 === 0) return piece;
    return spellings.includes(piece) ? (
      <mark key={i} className="rounded-sm bg-warning-soft px-0.5 font-semibold text-inherit">{piece}</mark>
    ) : (
      <span key={i} className="rounded-sm border border-dashed border-border-default bg-surface-sunken px-1">{piece}</span>
    );
  });
}

export const RowText = memo(function RowText({ row, spellings }: { row: TextRowData; spellings?: string[] }) {
  return (
    <>
      <span className="text-fg-secondary">{row.row_no}</span>
      <span className={cn("min-w-0 [overflow-wrap:anywhere]", row.section && "font-semibold")}>
        {row.number && `${row.number} `}
        {marked(row.title, spellings)}
        {row.comment && (
          <span className="block text-sm font-normal text-fg-secondary">Комментарий: {marked(row.comment, spellings)}</span>
        )}
      </span>
      <span className="text-right [overflow-wrap:anywhere]">
        {row.quantity} {spellings ? marked(row.unit, spellings) : row.unit}
      </span>
    </>
  );
});

/** Сетка строки: номер, текст, количество и, где есть, действие. */
export const ROW_GRID = "grid grid-cols-[34px_minmax(0,1fr)_70px] items-start gap-2.5 sm:grid-cols-[44px_minmax(0,1fr)_110px]";
