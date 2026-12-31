/** Вкладка «Незнакомые слова»: слева слова группами, справа строки выбранного слова. */
import { memo, type KeyboardEvent, type RefObject } from "react";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

import { RowText, type TextRowData } from "./OutgoingText";
import {
  NO_WORDS,
  PICK_WORD,
  PLAIN_INVITE,
  WORDS_INTRO,
  WORD_GROUP,
  allRowsText,
  skipRowsText,
} from "./sheetCopy";
import { keyTarget, visibleWords, type SheetWordGroup, type WordItem, type WordSection } from "./wordsModel";

/** Сколько строк слова видно сразу. */
const WORD_ROWS = 20;

/** Номер, текст и под ним количество: колонка строк узкая. */
const ROW =
  "grid grid-cols-[40px_minmax(0,1fr)] items-start gap-x-2.5 border-b border-border-subtle px-3.5 py-2 min-[761px]:px-4.5 [&>*:nth-child(3)]:col-start-2 [&>*:nth-child(3)]:text-left [&>*:nth-child(3)]:text-sm [&>*:nth-child(3)]:text-fg-secondary";

/** Запоминается: стрелка не должна перерисовывать все слова. */
const Chip = memo(function Chip({
  word,
  count,
  name,
  pressed,
  onPick,
}: {
  word: string;
  count: number;
  name: boolean;
  pressed: boolean;
  onPick: (word: string) => void;
}) {
  return (
    <Button
      variant="ghost"
      data-word={word}
      aria-pressed={pressed}
      tabIndex={pressed ? 0 : -1}
      className={cn(
        "inline-block h-auto max-w-full shrink px-2 py-[3px] text-left text-base font-normal whitespace-normal [overflow-wrap:anywhere]",
        pressed
          ? "border-accent bg-accent-soft font-medium hover:bg-accent-soft dark:hover:bg-accent-soft"
          : name
            ? "border-warning-border bg-warning-soft hover:border-warning hover:bg-warning-soft dark:hover:bg-warning-soft"
            : "hover:bg-surface-hover dark:hover:bg-surface-hover"
      )}
      onClick={() => onPick(word)}
    >
      {word}
      {count > 1 && (
        <>
          {" "}
          <span className="text-xs font-normal text-fg-secondary">{count}</span>
        </>
      )}
    </Button>
  );
});

function Chips({
  group,
  items,
  selected,
  onPick,
}: {
  group: SheetWordGroup;
  items: WordItem[];
  selected: string | null;
  onPick: (word: string) => void;
}) {
  return (
    <ul className={cn("mt-2 flex flex-wrap gap-1", group !== "name" && "-mx-2")}>
      {items.map((item) => (
        <li key={item.word} className="max-w-full min-w-0">
          <Chip
            word={item.word}
            count={item.rows.length}
            name={group === "name"}
            pressed={item.word === selected}
            onPick={onPick}
          />
        </li>
      ))}
    </ul>
  );
}

export function UnfamiliarWords({
  sections,
  rows,
  selected,
  plainOpen,
  allRows,
  busy,
  rootRef,
  onPick,
  onPlainOpen,
  onAllRows,
  onHide,
  onSkip,
}: {
  sections: WordSection[];
  rows: Map<number, TextRowData>;
  /** Только видимое слово или `null`. */
  selected: string | null;
  plainOpen: boolean;
  allRows: boolean;
  busy: boolean;
  rootRef: RefObject<HTMLDivElement | null>;
  onPick: (word: string) => void;
  onPlainOpen: (open: boolean) => void;
  onAllRows: () => void;
  onHide: (item: WordItem) => void;
  onSkip: (item: WordItem) => void;
}) {
  if (sections.length === 0) return <p className="px-5 py-7 text-fg-secondary">{NO_WORDS}</p>;

  const visible = visibleWords(sections, plainOpen);
  const current = visible.find((i) => i.word === selected);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = (e.target as HTMLElement).dataset.word;
    const to = from === undefined ? null : keyTarget(visible, from, e.key);
    if (to === null) return;
    e.preventDefault();
    onPick(to);
    Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-word]"))
      .find((el) => el.dataset.word === to)
      ?.focus();
  };

  return (
    <div
      ref={rootRef}
      className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)_minmax(0,42%)] min-[761px]:grid-cols-[minmax(0,1fr)_400px] min-[761px]:grid-rows-[minmax(0,1fr)]"
    >
      <div
        className="min-w-0 overflow-auto px-3.5 pt-2.5 pb-4.5 min-[761px]:px-5 min-[761px]:pt-3 min-[761px]:pb-6"
        onKeyDown={onKeyDown}
      >
        <p className="max-w-[68ch] text-fg-secondary">{WORDS_INTRO}</p>
        {sections.map(({ group, items }) =>
          group === "plain" ? (
            <Collapsible key={group} className="mt-5" open={plainOpen} onOpenChange={onPlainOpen}>
              <CollapsibleTrigger
                render={<Button variant="outline" />}
                className="h-auto w-full shrink justify-start gap-2.5 px-3 py-2 text-left text-base font-normal whitespace-normal aria-expanded:bg-surface aria-expanded:hover:bg-surface-hover"
              >
                <ChevronRight className={cn("transition-transform motion-reduce:transition-none", plainOpen && "rotate-90")} />
                <span className="min-w-0 text-fg-secondary">
                  <b className="font-semibold text-fg">{WORD_GROUP.plain.title}</b> {items.length}. {PLAIN_INVITE}
                </span>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <Chips group={group} items={items} selected={selected} onPick={onPick} />
              </CollapsibleContent>
            </Collapsible>
          ) : (
            <section key={group} className="mt-5">
              <h3 className="flex items-baseline gap-2 font-semibold">
                {WORD_GROUP[group].title}
                <span className="font-normal text-fg-secondary">{items.length}</span>
              </h3>
              {WORD_GROUP[group].hint && <p className="mt-0.5 text-sm text-fg-secondary">{WORD_GROUP[group].hint}</p>}
              <Chips group={group} items={items} selected={selected} onPick={onPick} />
            </section>
          )
        )}
      </div>
      <aside
        aria-label="Строки слова"
        className="flex min-h-0 min-w-0 flex-col border-t border-border-subtle bg-section-header min-[761px]:border-t-0 min-[761px]:border-l"
      >
        {current ? (
          <WordRows
            item={current}
            rows={current.rows.map((no) => rows.get(no)!).filter(Boolean)}
            allRows={allRows}
            busy={busy}
            onAllRows={onAllRows}
            onHide={onHide}
            onSkip={onSkip}
          />
        ) : (
          <p className="px-5 py-7 text-fg-secondary">{PICK_WORD}</p>
        )}
      </aside>
    </div>
  );
}

function WordRows({
  item,
  rows,
  allRows,
  busy,
  onAllRows,
  onHide,
  onSkip,
}: {
  item: WordItem;
  rows: TextRowData[];
  allRows: boolean;
  busy: boolean;
  onAllRows: () => void;
  onHide: (item: WordItem) => void;
  onSkip: (item: WordItem) => void;
}) {
  return (
    <>
      <div className="grid gap-2 border-b border-border-subtle px-3.5 py-2.5 min-[761px]:gap-2.5 min-[761px]:px-4.5 min-[761px]:py-3.5">
        <h3 className="text-lg leading-snug font-semibold [overflow-wrap:anywhere]">{item.word}</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => onHide(item)}>
            Скрыть слово
          </Button>
          <Button
            variant="outline"
            className="h-auto min-h-8 shrink whitespace-normal"
            disabled={busy}
            onClick={() => onSkip(item)}
          >
            {skipRowsText(item.rows.length)}
          </Button>
        </div>
      </div>
      {/* Ключ: у другого слова список начинается сверху. */}
      <ul key={item.word} tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
        {(allRows ? rows : rows.slice(0, WORD_ROWS)).map((row) => (
          <li key={row.row_no} className={ROW}>
            <RowText row={row} spellings={item.spellings} />
          </li>
        ))}
        {!allRows && rows.length > WORD_ROWS && (
          <li>
            <Button
              variant="link"
              className="h-auto px-3.5 py-2.5 text-accent-text min-[761px]:px-4.5"
              onClick={(e) => {
                // Кнопка сейчас исчезнет: фокус остаётся на списке.
                e.currentTarget.closest("ul")?.focus();
                onAllRows();
              }}
            >
              {allRowsText(rows.length)}
            </Button>
          </li>
        )}
      </ul>
    </>
  );
}
