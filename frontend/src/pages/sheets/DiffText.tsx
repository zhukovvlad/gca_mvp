const WORD = /[\p{L}\p{N},.]/u;

/** Общие начало и конец по целым словам; между ними — что убрано и что поставлено. */
function split(before: string, after: string) {
  let start = 0;
  let end = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  while (start > 0 && WORD.test(before[start - 1])) start--;
  while (end > 0 && WORD.test(before[before.length - end])) end--;
  return {
    head: before.slice(0, start),
    removed: before.slice(start, before.length - end),
    added: after.slice(start, after.length - end),
    tail: before.slice(before.length - end),
  };
}

const INS = "rounded-sm bg-delta-down-soft px-0.5 font-semibold text-delta-down no-underline";

export function Inserted({ children }: { children: React.ReactNode }) {
  return <ins className={INS}>{children}</ins>;
}

/** Правка в тексте ячейки: было зачёркнуто, стало выделено. `width` — сколько знаков контекста оставить. */
export function DiffText({ before, after, width = 40 }: { before: string; after: string; width?: number }) {
  if (!before) {
    return (
      <>
        <span className="text-fg-tertiary">пусто</span> → <Inserted>{after}</Inserted>
      </>
    );
  }
  const { head, removed, added, tail } = split(before, after);
  return (
    <>
      {head.length > width && "…"}
      {head.slice(-width)}
      {removed && <del className="text-delta-up">{removed}</del>} {added && <Inserted>{added}</Inserted>}
      {tail.slice(0, width)}
      {tail.length > width && "…"}
    </>
  );
}
