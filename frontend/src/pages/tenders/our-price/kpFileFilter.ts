import type { KpFileRow, KpFileSectionRow } from "@/types/domain";

export type KpFileFilter = "all" | "ours" | "comment";

/**
 * Строки, показанные при отборе. Отбор меняет только показ, порядок — книги. От разделов остаются те, до
 * которых от показанных строк можно подняться по `chapter_item_id`: по номеру и месту родителя не
 * восстановить, когда в смете несколько лотов. Строка с открытой правкой комментария видна при любом отборе.
 */
export function filterFileRows(rows: KpFileRow[], filter: KpFileFilter, editing: ReadonlySet<number>): KpFileRow[] {
  if (filter === "all") return rows;
  const sections = new Map<number, KpFileSectionRow>();
  for (const row of rows) {
    if (row.kind === "section") sections.set(row.position_item_id, row);
  }
  const shown = new Set<number>();
  for (const row of rows) {
    if (row.kind !== "line") continue;
    const matches = filter === "ours" ? row.ours !== null : row.comment !== null && row.comment !== "";
    if (!matches && !editing.has(row.position_item_id)) continue;
    shown.add(row.position_item_id);
    let parent = row.chapter_item_id;
    while (parent !== null && !shown.has(parent)) {
      shown.add(parent);
      parent = sections.get(parent)?.chapter_item_id ?? null;
    }
  }
  return rows.filter((row) => shown.has(row.position_item_id));
}
