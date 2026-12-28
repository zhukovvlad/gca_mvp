/**
 * Классы клеток таблицы свода. Отдельный модуль: ими пользуются и таблица, и строки раскрытия,
 * а таблица импортирует раскрытие — общая константа в ней замкнула бы цикл.
 */

export const HEAD_CLASS =
  "h-auto border-b border-border-subtle px-2.5 py-[9px] text-right align-top text-sm leading-[1.3] font-medium whitespace-normal text-fg-secondary max-[1340px]:px-[7px]";

export const CELL_CLASS =
  "border-b border-border-subtle px-2.5 py-[9px] text-right align-top whitespace-nowrap group-hover:bg-surface-hover max-[1340px]:px-[7px] max-[1340px]:py-2";

/**
 * Первая колонка сжимается и переносит текст, остальные держат свою ширину; `whitespace-normal` обязателен,
 * иначе длинное имя работы раздувает колонку всей таблицы, а `max-width` в авторазметке не обязывает.
 */
export const FIRST_COL_CLASS =
  "sticky left-0 z-[1] min-w-[240px] max-w-[420px] text-left whitespace-normal [overflow-wrap:anywhere] max-[1000px]:min-w-[200px]";

/** Граница перед столбцом «Изменение». */
export const CHANGE_COL_CLASS = "border-l border-l-border-default";
