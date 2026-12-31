/** Незнакомые слова: порядок групп на экране, выбор слова и переходы. */
import type { SheetWordGroup, WordItem } from "@/types/sheets";

export type { SheetWordGroup, WordItem };

export interface WordSection {
  group: SheetWordGroup;
  items: WordItem[];
}

const ORDER: SheetWordGroup[] = ["name", "other", "latin", "plain"];

/** Слово без известной группы остаётся на виду, среди остальных. */
export function wordSections(items: WordItem[]): WordSection[] {
  const groupOf = (i: WordItem) => (ORDER.includes(i.group) ? i.group : "other");
  return ORDER.map((group) => ({ group, items: items.filter((i) => groupOf(i) === group) })).filter(
    (s) => s.items.length > 0
  );
}

/** Слова, которые сейчас на экране: свёрнута только группа обычных слов. */
export function visibleWords(sections: WordSection[], plainOpen: boolean): WordItem[] {
  return sections.flatMap((s) => (s.group === "plain" && !plainOpen ? [] : s.items));
}

export function currentWord(visible: WordItem[], selected: string | null): string | null {
  return visible.some((i) => i.word === selected) ? selected : (visible[0]?.word ?? null);
}

/** Куда перейти после действия над словом: следующее, у последнего — предыдущее. */
export function afterAction(visible: WordItem[], selected: string): string | null {
  const at = visible.findIndex((i) => i.word === selected);
  if (at < 0) return null;
  return visible[at + 1]?.word ?? visible[at - 1]?.word ?? null;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/** Слово, на которое ведёт клавиша; на краях остаётся прежнее, прочие клавиши — `null`. */
export function keyTarget(visible: WordItem[], from: string, key: string): string | null {
  const at = visible.findIndex((i) => i.word === from);
  if (at < 0) return null;
  if (key === "Home") return visible[0].word;
  if (key === "End") return visible[visible.length - 1].word;
  return key in STEP ? (visible[at + STEP[key]]?.word ?? from) : null;
}
