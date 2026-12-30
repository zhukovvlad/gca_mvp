import type { CSSProperties } from "react";
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { FindingKind, SheetCheck, SheetSectionCount } from "@/types/sheets";

import { sectionCounts, shortTitle, type FindingsFilter } from "./findingsModel";
import { hyphenate } from "./hyphenate";
import { KIND_PLURAL, findingsWord } from "./sheetCopy";

const KINDS: { kind: FindingKind; count: "questions" | "typos" | "articles" }[] = [
  { kind: "question", count: "questions" },
  { kind: "typo", count: "typos" },
  { kind: "article", count: "articles" },
];

/** Сколько разделов помещается в одну линию, когда частей нет. */
const PER_LINE = 9;

function Station({
  section,
  pressed,
  first,
  last,
  onClick,
}: {
  section: SheetSectionCount;
  pressed: boolean;
  first: boolean;
  last: boolean;
  onClick: () => void;
}) {
  const { total, open } = section;
  const name = [section.number, shortTitle(section.title)].filter(Boolean).join(" ");
  const state = total === 0 ? "замечаний нет" : open > 0 ? `осталось ${open}` : "всё разобрано";
  return (
    <li className="relative min-w-0">
      <span
        aria-hidden
        className={cn("absolute top-[15px] h-[5px] bg-our max-md:hidden", first ? "left-[17px]" : "left-0", last ? "right-[calc(100%-17px)]" : "right-0")}
      />
      <Button
        variant="ghost"
        disabled={total === 0}
        aria-pressed={pressed}
        aria-label={`${name}: ${state}`}
        title={section.title}
        onClick={onClick}
        className="relative flex h-full min-h-[104px] w-full flex-col items-start justify-start gap-px px-1.5 py-1.5 whitespace-normal disabled:opacity-100 aria-pressed:bg-accent-soft"
      >
        {total === 0 ? (
          <span className="mt-[5px] mb-[9px] ml-[5px] size-[13px] rounded-full border-[3px] border-our bg-surface" />
        ) : (
          <span
            className={cn(
              "mb-1 grid h-[23px] w-max min-w-[23px] place-items-center rounded-full border-4 border-our px-1 text-xs leading-none font-semibold",
              open > 0 ? "bg-surface" : "bg-our text-surface"
            )}
          >
            {open > 0 ? open : <Check className="size-3" aria-hidden />}
          </span>
        )}
        <span
          className={cn(
            "line-clamp-3 w-full text-left text-xs leading-tight font-normal break-words hyphens-auto min-[1341px]:text-sm",
            total === 0 && "text-fg-secondary"
          )}
        >
          {hyphenate(name)}
        </span>
      </Button>
    </li>
  );
}

function Line({
  items,
  filter,
  onSection,
  columns,
}: {
  items: SheetSectionCount[];
  filter: FindingsFilter;
  onSection: (section: string) => void;
  columns?: number;
}) {
  return (
    <ol
      className={cn("grid max-md:!grid-cols-3", columns === undefined && "auto-cols-fr grid-flow-col max-md:grid-flow-row")}
      style={columns === undefined ? undefined : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {items.map((section, i) => (
        <Station
          key={section.row_no}
          section={section}
          pressed={filter.section === String(section.row_no)}
          first={i === 0}
          last={i === items.length - 1}
          onClick={() => onSection(String(section.row_no))}
        />
      ))}
    </ol>
  );
}

/** Линии разделов: по части на линию; без частей — одна общая, длинная переносится. */
function Lines(props: { sheet: SheetCheck; filter: FindingsFilter; onSection: (section: string) => void }) {
  const { sheet, filter, onSection } = props;
  const counts = sectionCounts(sheet.groups, sheet.sections);
  if (counts.length === 0) return null;

  const ways = [...sheet.parts, { row_no: null, title: "" }]
    .map((part) => ({ part, items: counts.filter((s) => (s.part ?? null) === part.row_no) }))
    .filter((way) => way.items.length > 0);

  return (
    <div role="group" aria-label="Разделы ведомости" className="mt-4 border-t border-border-subtle pt-3.5">
      {sheet.parts.length > 0 ? (
        <div
          className="grid gap-x-6 gap-y-3 min-[1101px]:[grid-template-columns:var(--ways)]"
          style={{ "--ways": ways.map((w) => `minmax(0, ${w.items.length}fr)`).join(" ") } as CSSProperties}
        >
          {ways.map(({ part, items }) => (
            <div key={part.row_no ?? "rest"} className="min-w-0">
              {part.title && <h3 className="mb-2 text-sm text-fg-secondary">{part.title}</h3>}
              <Line items={items} filter={filter} onSection={onSection} />
            </div>
          ))}
        </div>
      ) : (
        <div className="grid gap-2">
          {Array.from({ length: Math.ceil(counts.length / PER_LINE) }, (_, i) => (
            <Line
              key={i}
              items={counts.slice(i * PER_LINE, (i + 1) * PER_LINE)}
              filter={filter}
              onSection={onSection}
              columns={counts.length > PER_LINE ? PER_LINE : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function FindingsSummary({
  sheet,
  filter,
  onKind,
  onSection,
  bulk,
}: {
  sheet: SheetCheck;
  filter: FindingsFilter;
  onKind: (kind: FindingKind | null) => void;
  onSection: (section: string) => void;
  /** Массовое «принять»: только при отборе опечаток или статей. */
  bulk: { count: number; accept: () => void } | null;
}) {
  const total = sheet.groups.length;
  const left = sheet.counts.open;

  const card = (kind: FindingKind | null, title: string, sub: string) => (
    <Button
      key={title}
      variant="outline"
      aria-pressed={filter.kind === kind}
      onClick={() => onKind(kind)}
      className="h-auto min-w-32 flex-col items-start gap-px px-3 py-1.5 aria-pressed:border-accent aria-pressed:bg-accent-soft max-sm:min-w-0 max-sm:flex-[1_1_40%]"
    >
      <span className="text-base font-semibold">{title}</span>
      <span className="text-sm font-normal text-fg-secondary">{sub}</span>
    </Button>
  );

  return (
    <section aria-label="Сводка замечаний" className="rounded-lg border border-border-subtle bg-surface px-5 pt-4 pb-3.5">
      <div className="flex flex-wrap items-center gap-x-11 gap-y-3">
        <div className="min-w-56">
          <p className="text-3xl leading-tight font-medium">{left > 0 ? left : total > 0 ? "Всё разобрано" : "Замечаний нет"}</p>
          <p className="text-fg-secondary">
            {left > 0
              ? `осталось из ${total} ${total % 10 === 1 && total % 100 !== 11 ? "замечания" : "замечаний"}`
              : total > 0
                ? `${total} ${findingsWord(total)}, можно скачивать`
                : "можно скачивать"}
          </p>
        </div>
        <div role="group" aria-label="Вид замечаний" className="flex flex-wrap gap-1.5 max-sm:w-full">
          {card(null, "Все", `осталось ${left}`)}
          {KINDS.map(({ kind, count }) =>
            card(kind, KIND_PLURAL[kind], `осталось ${sheet.counts[count]} из ${sheet.groups.filter((g) => g.kind === kind).length}`)
          )}
        </div>
        {bulk && (
          <Button variant="outline" className="sm:ml-auto" onClick={bulk.accept}>
            <Check /> Принять все {filter.kind === "article" ? "статьи" : "опечатки"} ({bulk.count})
          </Button>
        )}
      </div>
      <Lines sheet={sheet} filter={filter} onSection={onSection} />
    </section>
  );
}
