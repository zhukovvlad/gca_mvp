import type { FindingKind, SheetFindingGroup, SheetFindingRow, SheetSection, SheetSectionCount } from "@/types/sheets";

/** `section` — `row_no` раздела верхнего уровня строкой: так он лежит в адресе. */
export interface FindingsFilter {
  kind: FindingKind | null;
  section: string | null;
}

export interface FindingsBlock {
  key: string;
  title: string;
  groups: SheetFindingGroup[];
}

const KIND_ORDER: Record<FindingKind, number> = { question: 0, article: 1, typo: 2 };

export const openRows = (group: SheetFindingGroup): SheetFindingRow[] => group.rows.filter((r) => !r.decision);

/** Замечание открыто, пока не решена хотя бы одна его строка. */
export const isOpen = (group: SheetFindingGroup): boolean => openRows(group).length > 0;

/** Открытые строки, где правка возможна: расчётную ячейку приложение не меняет. */
export const editableOpenRows = (group: SheetFindingGroup): SheetFindingRow[] =>
  openRows(group).filter((r) => r.editable);

/** Раздел, под которым замечание стоит в списке; вне разделов — `null`. */
function homeSection(group: SheetFindingGroup, section: string | null): number | null {
  const row = section === null ? group.rows[0] : group.rows.find((r) => String(r.section) === section);
  return row?.section ?? null;
}

const inSection = (group: SheetFindingGroup, section: number | string) =>
  group.rows.some((r) => String(r.section) === String(section));

const firstRow = (group: SheetFindingGroup) => group.rows[0].row_no;

/** Без отбора по виду вопросы вынесены наверх отдельным блоком, важные из них первыми. */
const onTop = (group: SheetFindingGroup, filter: FindingsFilter) => filter.kind === null && group.kind === "question";

/**
 * Замечания в том порядке, в каком они стоят на экране: вопросы (важные сверху), дальше по разделам —
 * вопросы, статьи, опечатки; внутри вида по порядку строк файла. «Дальше» идёт этим же порядком.
 */
export function visibleFindings(groups: SheetFindingGroup[], filter: FindingsFilter): SheetFindingGroup[] {
  const rank = (g: SheetFindingGroup): number[] =>
    onTop(g, filter)
      ? [0, g.important ? 0 : 1, 0, firstRow(g)]
      : [1, homeSection(g, filter.section) ?? Number.MAX_SAFE_INTEGER, KIND_ORDER[g.kind], firstRow(g)];
  return groups
    .filter((g) => (filter.kind === null || g.kind === filter.kind) && (filter.section === null || inSection(g, filter.section)))
    .map((group) => ({ group, key: rank(group) }))
    .sort((a, b) => a.key.map((v, i) => v - b.key[i]).find((d) => d !== 0) ?? 0)
    .map(({ group }) => group);
}

/** Название раздела без уточнения в скобках: в линию и заголовок оно не помещается. */
export const shortTitle = (title: string): string => title.split(" (")[0];

/** Уже отсортированный список, порезанный на блоки с заголовками. */
export function listBlocks(
  visible: SheetFindingGroup[],
  filter: FindingsFilter,
  sections: SheetSection[]
): FindingsBlock[] {
  const blocks: FindingsBlock[] = [];
  const hasTop = visible.some((g) => onTop(g, filter));
  for (const group of visible) {
    let key: string;
    let title: string;
    if (onTop(group, filter)) {
      key = "questions";
      title = "Сначала вопросы";
    } else {
      const section = sections.find((s) => s.row_no === homeSection(group, filter.section));
      key = section ? `s${section.row_no}` : "rest";
      if (section) title = [section.number, shortTitle(section.title)].filter(Boolean).join(" ");
      else if (sections.length > 0) title = "Вне разделов";
      else title = hasTop ? "Остальные замечания" : "Замечания";
    }
    const last = blocks.at(-1);
    if (last?.key === key) last.groups.push(group);
    else blocks.push({ key, title, groups: [group] });
  }
  return blocks;
}

export function sectionCounts(groups: SheetFindingGroup[], sections: SheetSection[]): SheetSectionCount[] {
  return sections.map((section) => {
    const own = groups.filter((g) => inSection(g, section.row_no));
    return { ...section, total: own.length, open: own.filter(isOpen).length };
  });
}

/** Следующее нерешённое после текущего, а дальше — с начала; нет других — `null`. */
export function nextOpen(groups: SheetFindingGroup[], currentId: string): string | null {
  const at = groups.findIndex((g) => g.id === currentId);
  const ordered = [...groups.slice(at + 1), ...groups.slice(0, Math.max(at, 0))];
  return ordered.find((g) => g.id !== currentId && isOpen(g))?.id ?? null;
}
