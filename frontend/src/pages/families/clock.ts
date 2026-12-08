/** Время для шапки «Предложений» и панели волны: местное, «ЧЧ:ММ», как в макете. */

export function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

/** «14:20» (местное время) из ISO-строки. */
export function clockOf(iso: string, withSeconds = false): string {
  const d = new Date(iso);
  return `${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}${withSeconds ? `:${twoDigits(d.getSeconds())}` : ""}`;
}

/** «04.12» (местная дата) из ISO-строки. */
export function dayMonthOf(iso: string): string {
  const d = new Date(iso);
  return `${twoDigits(d.getDate())}.${twoDigits(d.getMonth() + 1)}`;
}

export function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Срок продолжения из `until`: «в 03:00», не сегодня — «16.11 в 03:00»; с секундами — для «бюджета
 * на лету», у которого срок короткий. Своего таймера нет: статус перечитывается общим опросом.
 */
export function resumeAt(untilIso: string, withSeconds: boolean): string {
  const clock = clockOf(untilIso, withSeconds);
  return isSameDay(new Date(untilIso), new Date()) ? `в ${clock}` : `${dayMonthOf(untilIso)} в ${clock}`;
}

/** «сегодня, 14:20», не сегодня — «04.12, 14:20». */
export function dayClock(iso: string): string {
  const clock = clockOf(iso);
  return isSameDay(new Date(iso), new Date()) ? `сегодня, ${clock}` : `${dayMonthOf(iso)}, ${clock}`;
}
