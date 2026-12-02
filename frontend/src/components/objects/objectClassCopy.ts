/**
 * Тексты правки класса объекта (спека «Класс — свойство объекта» §4.3, §5).
 */

/** Родительный падеж после числа: 1, 21, 101 — «тендера», остальное (в т. ч. 11) — «тендеров». */
function genitive(n: number, one: string, many: string): string {
  return n % 10 === 1 && n % 100 !== 11 ? one : many;
}

/**
 * Предупреждение о смене класса у объекта с тендерами и договорами. В тексте — только
 * числа, которые не ноль; оба ноль — предупреждения нет (`null`).
 */
export function objectClassChangeWarning(tenders: number, contracts: number): string | null {
  const parts: string[] = [];
  if (tenders > 0) parts.push(`${tenders} ${genitive(tenders, "тендера", "тендеров")}`);
  if (contracts > 0) parts.push(`${contracts} ${genitive(contracts, "договора", "договоров")}`);
  if (parts.length === 0) return null;
  return `Класс сменится у ${parts.join(" и ")} объекта — их сравнения пересчитаются по новому классу`;
}
