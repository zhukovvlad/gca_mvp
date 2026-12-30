import type { SheetFindingGroup, SheetFindingRow } from "@/types/sheets";

/** Что станет с ячейкой, если принять замену; `null` — готовой замены нет. */
export function changeOf(group: SheetFindingGroup, row: SheetFindingRow): { before: string; after: string } | null {
  if (group.replacement === null) return null;
  const before = row.text ?? "";
  if (group.fragment === null) return { before, after: group.replacement };
  if (before.includes(group.fragment)) return { before, after: before.replace(group.fragment, () => group.replacement!) };
  // Сервер ищет фрагмент мягче, чем `includes`: тогда показываем саму замену.
  return { before: group.fragment, after: group.replacement };
}
