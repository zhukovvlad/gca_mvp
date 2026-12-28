/** Целое положительное из адреса; всё остальное (включая пустую строку, `1e2`, `0x10`, ` 7`, `1.0`) — `null`. */
export function parseId(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return id > 0 ? id : null;
}

/**
 * Запись адреса из обработчика нажатия. Без `flushSync` роутер откладывает перерисовку, и второе быстрое
 * нажатие строит адрес от прежнего: первое теряется. В эффекте не применять — React это запрещает.
 */
export const URL_WRITE = { replace: true, flushSync: true } as const;
