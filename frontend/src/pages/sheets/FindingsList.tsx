import { memo, type ReactNode } from "react";
import { Check, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SheetFindingGroup } from "@/types/sheets";

import { DiffText, Inserted } from "./DiffText";
import { changeOf } from "./change";
import { editableOpenRows, isOpen, type FindingsBlock } from "./findingsModel";
import {
  COLUMN_LABEL,
  FORMULA_NOTE,
  KIND_ONE,
  explanation,
  findingsWord,
  hasOwnHeadline,
  headline,
  rowsWord,
} from "./sheetCopy";

/** Строк в пачке: браузер пропускает раскладку пачек за пределами окна. */
const BATCH = 50;
/** Высота замечания, пока пачку не разложили. */
const LINE_HEIGHT = 76;

export interface FindingActions {
  select: (id: string) => void;
  answer: (id: string) => void;
  accept: (group: SheetFindingGroup) => void;
  keep: (group: SheetFindingGroup) => void;
  undo: (group: SheetFindingGroup) => void;
}

/** Чем кончилось решённое замечание. */
export function DecisionStatus({ group }: { group: SheetFindingGroup }) {
  const actions = group.rows.map((r) => r.decision?.action);
  if (actions.every((a) => a === "keep")) return <span className="text-sm text-fg-secondary">Оставлено</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium text-delta-down">
      <Check className="size-4" aria-hidden /> {actions.includes("answer") ? "Исправлено" : "Принято"}
    </span>
  );
}

function rowNumbers(group: SheetFindingGroup): ReactNode {
  const rows = group.rows.map((r) => r.row_no);
  if (rows.length < 4) return rows.join(", ");
  return (
    <>
      {rows[0]}, {rows[1]}…
      <span className="block">{rows.length} {rowsWord(rows.length)}</span>
    </>
  );
}

function Body({ group, title }: { group: SheetFindingGroup; title: ReactNode }) {
  const row = group.rows[0];
  const change = changeOf(group, row);
  const answer = row.decision?.action === "answer" ? row.decision.value : null;
  const why = explanation(group);
  const typo = group.kind === "typo";
  return (
    <>
      {title}
      {typo && group.column !== "title" && (
        <p className="mt-0.5 text-sm text-fg-secondary [overflow-wrap:anywhere]">
          {COLUMN_LABEL[group.column].toLowerCase()} строки «{group.title}»
        </p>
      )}
      {hasOwnHeadline(group) && <p className="mt-0.5 line-clamp-2 [overflow-wrap:anywhere]">{group.title}</p>}
      {(!typo || answer !== null) && (answer !== null || change || why) && (
        <div className="mt-0.5 text-sm text-fg-secondary [overflow-wrap:anywhere]">
          {answer !== null ? (
            <Inserted>{answer}</Inserted>
          ) : (
            <>
              {why && <p>{why}</p>}
              {change && <p><DiffText {...change} width={30} /></p>}
            </>
          )}
        </div>
      )}
    </>
  );
}

const FindingLine = memo(function FindingLine({
  group,
  current,
  showKind,
  actions,
}: {
  group: SheetFindingGroup;
  current: boolean;
  showKind: boolean;
  actions: FindingActions;
}) {
  const open = isOpen(group);
  const change = changeOf(group, group.rows[0]);
  const editable = editableOpenRows(group).length > 0;
  const typoChange = group.kind === "typo" ? change : null;

  return (
    <div
      data-finding={group.id}
      onClick={() => actions.select(group.id)}
      className={cn(
        "grid scroll-mt-16 cursor-pointer items-start gap-x-3 gap-y-1 border-b border-border-subtle py-2.5 pr-3 pl-4 md:grid-cols-[66px_minmax(0,1fr)_150px] min-[1341px]:grid-cols-[86px_minmax(0,1fr)_176px]",
        current ? "bg-accent-soft" : "hover:bg-surface-hover"
      )}
    >
      <span className="pt-px text-sm text-fg-secondary">
        <span className="sr-only">Строка </span>
        {rowNumbers(group)}
      </span>
      <div className="min-w-0">
        <Body
          group={group}
          title={
            <Button
              variant="link"
              aria-current={current || undefined}
              className={cn(
                "block h-auto w-full p-0 text-left text-base whitespace-normal text-fg [overflow-wrap:anywhere]",
                !open && "font-normal text-fg-secondary"
              )}
            >
              {typoChange ? <DiffText {...typoChange} width={34} /> : headline(group)}
            </Button>
          }
        />
        {showKind &&
          (group.kind === "question" && group.important ? (
            <span className="text-sm font-medium text-warning-text">важный вопрос</span>
          ) : (
            <span className="block text-sm text-fg-secondary">{KIND_ONE[group.kind]}</span>
          ))}
        {open && change && !editable && <p className="text-sm text-warning-text">{FORMULA_NOTE}</p>}
      </div>
      {/* Кнопки живут своей жизнью: нажатие по ним не открывает замечание. */}
      <div className="flex min-h-8 items-center justify-end gap-1.5 max-md:justify-start" onClick={(e) => e.stopPropagation()}>
        {!open ? (
          <>
            <DecisionStatus group={group} />
            <Button variant="ghost" size="icon-sm" aria-label="Вернуть замечание" title="Вернуть" onClick={() => actions.undo(group)}>
              <Undo2 />
            </Button>
          </>
        ) : change ? (
          <>
            <Button variant="outline" disabled={!editable} onClick={() => actions.accept(group)}>Принять</Button>
            <Button variant="outline" title="Оставить как в файле" onClick={() => actions.keep(group)}>Нет</Button>
          </>
        ) : (
          <Button variant="outline" onClick={() => actions.answer(group.id)}>Ответить</Button>
        )}
      </div>
    </div>
  );
});

export function FindingsList({
  blocks,
  currentId,
  showKind,
  actions,
  onReset,
}: {
  blocks: FindingsBlock[];
  currentId: string | null;
  showKind: boolean;
  actions: FindingActions;
  onReset: () => void;
}) {
  return (
    <section aria-label="Замечания" className="min-w-0 overflow-hidden rounded-lg border border-border-subtle bg-surface">
      {blocks.length === 0 && (
        <div className="grid justify-items-start gap-2 px-6 py-9">
          <p className="font-semibold">Здесь замечаний нет</p>
          <Button variant="link" className="h-auto p-0 text-fg underline" onClick={onReset}>Показать все</Button>
        </div>
      )}
      {blocks.map((block) => (
        <div key={block.key}>
          <h2 className="flex justify-between gap-3 border-b border-border-subtle bg-surface-sunken px-4 py-2 text-base font-semibold">
            {block.title}
            <span className="text-sm font-normal whitespace-nowrap text-fg-secondary">
              {block.groups.length} {findingsWord(block.groups.length)}
            </span>
          </h2>
          {Array.from({ length: Math.ceil(block.groups.length / BATCH) }, (_, i) => {
            const batch = block.groups.slice(i * BATCH, (i + 1) * BATCH);
            return (
              <div key={i} data-batch className="[content-visibility:auto]" style={{ containIntrinsicSize: `auto ${batch.length * LINE_HEIGHT}px` }}>
                {batch.map((group) => (
                  <FindingLine key={group.id} group={group} current={group.id === currentId} showKind={showKind} actions={actions} />
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
