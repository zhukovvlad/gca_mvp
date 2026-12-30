import { useState, type Ref } from "react";
import { ChevronLeft, ChevronRight, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { SheetFindingGroup, SheetFindingRow } from "@/types/sheets";

import { DiffText, Inserted } from "./DiffText";
import { DecisionStatus } from "./FindingsList";
import { changeOf } from "./change";
import { editableOpenRows, isOpen, openRows } from "./findingsModel";
import {
  COLUMN_LABEL,
  FORMULA_NOTE,
  KIND_TITLE,
  answerLabel,
  explanation,
  formatNumber,
  hasOwnHeadline,
  headline,
} from "./sheetCopy";

/** Место в ведомости: сама строка и по две строки с каждой стороны. */
function Place({ row }: { row: SheetFindingRow }) {
  const cell = "px-1.5 py-1 align-top whitespace-normal [overflow-wrap:anywhere]";
  return (
    <Table className="table-fixed text-sm">
      <TableHeader>
        <TableRow>
          <TableHead className="h-auto w-11 px-1.5 py-1">№</TableHead>
          <TableHead className="h-auto px-1.5 py-1">Наименование</TableHead>
          <TableHead className="h-auto w-14 px-1.5 py-1">Ед.</TableHead>
          <TableHead className="h-auto w-[4.5rem] px-1.5 py-1 text-right">Кол-во</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {row.context.map((line) => {
          const hit = line.row_no === row.row_no;
          return (
            <TableRow key={line.row_no} aria-current={hit || undefined} className={cn(hit && "bg-key hover:bg-key", line.kind === "section" && "font-semibold")}>
              <TableCell className={cn(cell, "text-fg-secondary")}>{line.row_no}</TableCell>
              <TableCell className={cell}>
                <span className={cn(!hit && "line-clamp-3")}>
                  {line.number && `${line.number} `}
                  {line.title}
                </span>
                {line.comment && <span className="block font-normal text-fg-secondary">Комментарий: {line.comment}</span>}
                {hit && line.kind === "section" && line.article && (
                  <span className="block font-normal text-fg-secondary">Статья: {line.article}</span>
                )}
              </TableCell>
              <TableCell className={cell}>{line.unit}</TableCell>
              <TableCell className={cn(cell, "text-right")}>{line.quantity && formatNumber(line.quantity)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

export interface FindingPanelProps {
  group: SheetFindingGroup;
  /** Набранный ответ хранит страница: отказ сервера и переход по замечаниям его не стирают. */
  draft: string;
  onDraft: (value: string) => void;
  onAccept: () => void;
  onKeep: () => void;
  onFix: (value: string) => void;
  onUndo: () => void;
  position: { index: number; total: number };
  onStep: (step: 1 | -1) => void;
  inputRef: Ref<HTMLInputElement>;
}

export function FindingPanel(props: FindingPanelProps) {
  const { group, draft, onDraft, position, inputRef, onAccept, onKeep, onFix, onUndo, onStep } = props;
  const [picked, setPicked] = useState(0);
  const row = group.rows[Math.min(picked, group.rows.length - 1)];
  const change = changeOf(group, row);
  const open = isOpen(group);
  const fixable = editableOpenRows(group).length;
  const count = open ? openRows(group).length : group.rows.length;
  const inRows = count > 1 ? ` в ${count} строках` : "";
  const why = explanation(group);
  const answer = row.decision?.action === "answer" ? row.decision.value : null;

  const settled = (
    <>
      <DecisionStatus group={group} />
      <Button variant="outline" onClick={onUndo}>
        <Undo2 /> Вернуть
      </Button>
    </>
  );
  const keep = <Button type="button" variant="outline" onClick={onKeep}>Оставить как есть</Button>;

  return (
    <aside
      aria-label="Замечание"
      className="min-w-0 rounded-lg border border-border-default bg-surface max-[1100px]:order-first min-[1101px]:sticky min-[1101px]:top-16 min-[1101px]:max-h-[calc(100vh-76px)] min-[1101px]:overflow-auto"
    >
      <div className="border-b border-border-subtle px-5 pt-4 pb-3">
        <p className="mb-1 text-sm text-fg-secondary">
          {KIND_TITLE[group.kind]}, графа «{COLUMN_LABEL[group.column]}»
        </p>
        <h2 className="text-lg font-semibold text-balance [overflow-wrap:anywhere]">{headline(group)}</h2>
        {hasOwnHeadline(group) && <p className="mt-1.5 [overflow-wrap:anywhere]">{group.title}</p>}
        {why && <p className="mt-1.5 text-fg-secondary">{why}</p>}
      </div>

      <div className="px-5 pt-3 pb-4">
        {group.rows.length > 1 && (
          <div role="group" aria-label="Строка файла" className="mb-2 flex flex-wrap items-center gap-1">
            <span className="pr-1 text-sm text-fg-secondary">Строки</span>
            {group.rows.map((r, i) => (
              <Button
                key={r.key}
                variant="outline"
                size="sm"
                aria-pressed={r === row}
                className="aria-pressed:border-accent aria-pressed:bg-key aria-pressed:font-semibold aria-pressed:text-key-fg"
                onClick={() => setPicked(i)}
              >
                {r.row_no}
              </Button>
            ))}
          </div>
        )}

        {change ? (
          <>
            <dl className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-2.5 gap-y-1 [overflow-wrap:anywhere]">
              <dt className="text-sm text-fg-secondary">Было</dt>
              <dd className="whitespace-pre-line">{change.before || <span className="text-fg-tertiary">пусто</span>}</dd>
              <dt className="text-sm text-fg-secondary">Стало</dt>
              <dd className="whitespace-pre-line">
                <Inserted>{change.after}</Inserted>
              </dd>
            </dl>
            {group.kind === "question" && change.before !== "" && (
              <p className="mt-1 text-sm text-fg-secondary">
                <DiffText {...change} />
              </p>
            )}
            {!row.editable && <p className="mt-2 text-warning-text">{FORMULA_NOTE}</p>}
            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              {open ? (
                <>
                  <Button disabled={fixable === 0} onClick={onAccept}>Принять{inRows}</Button>
                  {keep}
                </>
              ) : (
                settled
              )}
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (open && fixable > 0 && draft.trim()) onFix(draft.trim());
            }}
          >
            {group.column === "article" ? (
              <>
                <Label htmlFor="sheet-answer" className="mb-1.5">{COLUMN_LABEL.article}</Label>
                {answer !== null ? (
                  <p id="sheet-answer"><Inserted>{answer}</Inserted></p>
                ) : (
                  <Select
                    items={row.choices.map((c) => ({ value: c.code, label: c.label }))}
                    value={draft || null}
                    onValueChange={(v) => onDraft((v as string | null) ?? "")}
                    disabled={!open || fixable === 0}
                  >
                    <SelectTrigger id="sheet-answer" className="w-full bg-surface data-[size=default]:h-auto data-[size=default]:min-h-9">
                      <SelectValue placeholder="Выберите статью" />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false}>
                      {row.choices.map((c) => (
                        <SelectItem key={c.code} value={c.code}>{c.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </>
            ) : (
              <>
                <Label htmlFor="sheet-answer" className="mb-1.5">{answerLabel(group, row.unit)}</Label>
                <Input
                  id="sheet-answer"
                  ref={inputRef}
                  className="h-9 bg-surface"
                  inputMode={group.column === "quantity" ? "decimal" : undefined}
                  placeholder="Впишите, что поставить в ведомость"
                  value={answer ?? draft}
                  disabled={!open || fixable === 0}
                  onChange={(e) => onDraft(e.target.value)}
                />
              </>
            )}
            {!row.editable && <p className="mt-2 text-warning-text">{FORMULA_NOTE}</p>}
            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              {open ? (
                <>
                  <Button type="submit" disabled={fixable === 0 || !draft.trim()}>Исправить{inRows}</Button>
                  {keep}
                </>
              ) : (
                settled
              )}
            </div>
          </form>
        )}
      </div>

      <div className="border-t border-border-subtle px-5 pt-3 pb-4">
        <h3 className="mb-1.5 text-base font-semibold">Место в ведомости</h3>
        <Place row={row} />
      </div>

      <div className="bottom-0 min-[1101px]:sticky flex items-center justify-between border-t border-border-subtle bg-surface px-5 py-2.5">
        <Button variant="outline" disabled={position.index <= 0} onClick={() => onStep(-1)}>
          <ChevronLeft /> Назад
        </Button>
        <span className="text-sm text-fg-secondary">{position.index + 1} из {position.total}</span>
        <Button variant="outline" disabled={position.index >= position.total - 1} onClick={() => onStep(1)}>
          Дальше <ChevronRight />
        </Button>
      </div>
    </aside>
  );
}
