import type { ReactNode } from "react";

/** Слова запроса подсвечиваются подстрокой без учёта регистра, как их ищет сервер (лемма — только у сервера). */
export function highlight(text: string, words: string[]): ReactNode {
  const needles = words.map((w) => w.toLowerCase()).filter((w) => w !== "");
  if (needles.length === 0) return text;
  const low = text.toLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const needle of needles) {
    for (let at = low.indexOf(needle); at >= 0; at = low.indexOf(needle, at + 1)) {
      for (let k = at; k < at + needle.length; k += 1) marked[k] = true;
    }
  }
  const parts: ReactNode[] = [];
  let start = 0;
  for (let k = 1; k <= text.length; k += 1) {
    if (k === text.length || marked[k] !== marked[start]) {
      const chunk = text.slice(start, k);
      parts.push(marked[start] ? <mark key={start} className="rounded-[2px] bg-object-data-soft px-px text-inherit">{chunk}</mark> : chunk);
      start = k;
    }
  }
  return parts;
}
